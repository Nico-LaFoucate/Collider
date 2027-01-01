// commands.rs
//
// The Tauri IPC surface — the functions Svelte can call via invoke(). These are
// thin: they call into core/ and neutron/ and return JSON-serializable results.
// Errors are converted to strings so the frontend gets the engine's `reason`
// (e.g. "Premiere is running; cannot edit prefs") rather than a Rust panic.
//
// Shared mutable state (the active launch session) lives behind a Mutex in
// Tauri's managed state so multiple IPC calls don't race.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use serde_json::Value;
use crate::core::launch::{LaunchSession, LaunchStep};
use crate::core::settings::Settings;

/// The identity of one supervised session: `(prefix, app_id)`.
///
/// 🚨 2026-09-18: this used to be the app id ALONE, with the prefix passed separately. Two
/// prefixes holding the same app (Premiere 2025 in ~/.premiere2025, Premiere 2026 in
/// ~/Neutron-Prefixes/Adobe2026) therefore shared ONE slot: launching 2026 overwrote 2025's
/// pid and prefix in place, the 2025 card's liveness poll then answered for the 2026 process,
/// and a Force quit from either card tore down whichever prefix had been written LAST. Same bug
/// class as the engine's `_app_running_pid`: per-app where it must be per-app-PER-PREFIX. Two
/// exes at two paths are two programs; Windows does not group them by filename either.
pub type SessionKey = (String, String);

fn session_key(prefix: &str, app_id: &str) -> SessionKey {
    (prefix.to_string(), app_id.to_string())
}

/// App-wide state Tauri manages and injects into commands. One supervised launch
/// session PER (prefix, app id) (several apps, in several prefixes, can run at once),
/// created on demand.
#[derive(Default)]
pub struct AppState {
    /// Arc so a launch can be moved onto a worker thread. See launch_app().
    pub sessions: Arc<Sessions>,
}

/// The launch sessions, each behind its own lock. One lock over all of them made every card wait,
/// also in other prefixes, while one app was being cleaned up after: Force quit of a hung app did
/// nothing for as long as that took.
#[derive(Default)]
pub struct Sessions {
    by_key: Mutex<HashMap<SessionKey, Arc<Mutex<LaunchSession>>>>,
    /// One per prefix, held by what starts apps in it or ends its Wine session: a launch still waits
    /// until the cleanup after the last app is done. Taken before the session's own lock.
    turns: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl Sessions {
    fn with<T>(&self, key: SessionKey, f: impl FnOnce(&mut LaunchSession) -> T) -> Result<T, String> {
        let session = {
            let mut map = self.by_key.lock().map_err(|_| "session lock poisoned".to_string())?;
            map.entry(key).or_insert_with(|| Arc::new(Mutex::new(LaunchSession::new()))).clone()
        };
        let mut s = session.lock().map_err(|_| "session lock poisoned".to_string())?;
        Ok(f(&mut s))
    }

    /// `with`, one at a time per prefix.
    fn in_turn<T>(&self, key: SessionKey, f: impl FnOnce(&mut LaunchSession) -> T) -> Result<T, String> {
        let turn = self.turns.lock().map_err(|_| "session lock poisoned".to_string())?
            .entry(key.0.trim_end_matches('/').to_string()).or_default().clone();
        let _turn = turn.lock().unwrap_or_else(|e| e.into_inner());
        self.with(key, f)
    }
}

/// Run a launch OFF the main thread.
///
/// 🚨 WHY THIS IS NOT A PLAIN `#[tauri::command] fn`. In Tauri v2 a SYNCHRONOUS command runs on
/// the MAIN THREAD, so it blocks the event loop for its whole duration. `launch()` shells out to
/// the `neutron` CLI via `Command::output()`, which waits for the child to exit and reads its
/// stdout to EOF — many seconds. The entire Collider window froze for that whole time: no
/// repaint, no input, the "Launching…" button not even animating. That is the freeze the user
/// reported ("Collider freezes when launching an app until the app actually begins launching").
///
/// An `async` command is polled on Tauri's runtime instead, and the blocking work goes to
/// `spawn_blocking`, so the main thread stays free to paint and accept input.
///
/// The session's lock is held for the duration of one launch — that is deliberate and
/// correct, since two concurrent launches of the SAME app must not interleave. It no longer costs
/// anything visible, because the lock is now held on a worker rather than on the main thread.
/// Run any blocking work OFF the main thread.
///
/// 🚨 In Tauri v2 a SYNCHRONOUS `#[tauri::command]` runs on the MAIN THREAD. Every command here
/// either shells out to the `neutron` CLI (`Command::output()` — waits for the child and drains
/// its stdout) or takes the session mutex, which a launch may already hold. Either one blocks the
/// event loop, and the whole window stops painting and accepting input.
///
/// The user hit this twice: first on Launch, and — after I fixed only launch — again on Force
/// quit. Fixing the instance instead of the class just moved the freeze to the next button.
/// Anything that can block belongs here.
async fn off_main<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("task failed: {e}"))?
}

/// Run a closure against the (created-on-demand) session for `(prefix, app_id)`, off the main
/// thread.
async fn with_session_off_main<T, F>(
    sessions: Arc<Sessions>,
    prefix: &str,
    app_id: &str,
    f: F,
) -> Result<T, String>
where
    F: FnOnce(&mut LaunchSession) -> T + Send + 'static,
    T: Send + 'static,
{
    let key = session_key(prefix, app_id);
    off_main(move || sessions.with(key, f)).await
}

async fn launch_off_main(
    sessions: Arc<Sessions>,
    app_id: String,
    prefix: String,
    project: Option<String>,
) -> Result<LaunchStep, String> {
    tauri::async_runtime::spawn_blocking(move || {
        sessions.in_turn(session_key(&prefix, &app_id),
                         |s| s.launch(&app_id, &prefix, project.as_deref()).clone())
    })
    .await
    .map_err(|e| format!("launch task failed: {e}"))?
}

/// Convert any error into a string the frontend can display.
fn estr<E: std::fmt::Display>(e: E) -> String { e.to_string() }

#[tauri::command]
pub async fn prefix_info(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::prefix_info(Some(&prefix)).map_err(estr)).await
}

/// The prefix the UI should work in, plus everything first-run setup needs to offer a way
/// forward when there isn't one. `prefix: null` => nothing usable is registered; the UI shows
/// setup rather than an empty library.
/// Open a link in the desktop's browser or mail app, with an activation token from this window
/// so the browser comes to the front (Collider#3). SYNCHRONOUS on purpose: it runs on the main
/// thread, which GTK needs, and only spawns xdg-open (it does not wait for it).
#[tauri::command]
pub fn open_link(window: tauri::WebviewWindow, url: String) -> Result<(), String> {
    crate::core::links::open_link(&window, &url)
}

/// Choose a folder (GTK's folder dialog with the location bar's inline completion stopped, so a typed path
/// is taken as typed). Synchronous, so Tauri runs it on the main thread, which GTK needs.
#[tauri::command]
pub fn choose_folder(window: tauri::WebviewWindow, title: String) -> Option<String> {
    crate::core::folder_picker::choose_folder(&window, &title)
}

#[tauri::command]
pub fn working_prefix() -> Result<Value, String> {
    // First run only: a setup has just created a prefix and recorded it in the Neutron CLI's own
    // registry. Register those before answering, so the page doesn't show the empty-setup screen
    // while a working prefix sits on disk.
    crate::core::prefixes::import_from_cli();
    let selected = crate::core::prefixes::selected();
    Ok(serde_json::json!({
        "prefix": selected,
        "valid": selected.is_some(),
        "default_new": crate::core::prefixes::default_new_prefix_path(),
    }))
}

/// The registry, re-validated, for the Prefixes tab.
#[tauri::command]
pub fn list_prefixes() -> Result<Value, String> {
    Ok(serde_json::json!({ "prefixes": crate::core::prefixes::list() }))
}

/// Prefixes found on disk that aren't registered yet, each with a suggested label.
#[tauri::command]
pub fn discover_prefixes() -> Result<Value, String> {
    let found: Vec<Value> = crate::core::prefixes::discover()
        .into_iter()
        .map(|p| serde_json::json!({ "name": crate::core::prefixes::suggest_name(&p), "path": p }))
        .collect();
    Ok(serde_json::json!({ "found": found }))
}

/// The folder typed under "Install into", as the path the rest of Collider uses for it.
#[tauri::command]
pub async fn install_target(path: String) -> Result<String, String> {
    off_main(move || crate::core::prefixes::install_target(&path)).await
}

/// Resolves with the path as registered ("~/x" is stored as the absolute path).
#[tauri::command]
pub fn add_prefix(path: String, name: Option<String>) -> Result<String, String> {
    crate::core::prefixes::add(&path, name.as_deref())
}

#[tauri::command]
pub fn remove_prefix(path: String) -> Result<(), String> {
    crate::core::prefixes::remove(&path)
}

#[tauri::command]
pub fn rename_prefix(path: String, name: String) -> Result<(), String> {
    crate::core::prefixes::rename(&path, &name)
}

#[tauri::command]
pub fn select_prefix(path: String) -> Result<(), String> {
    crate::core::prefixes::select(&path)
}

/// Make a prefix Neutron-ready (`neutron prefix provision`). Minutes-long — wineboot alone is the
/// bulk of it — so it runs off the UI thread and streams NDJSON progress events back over a
/// Channel, the same way the Mud Hut installer does. Without the stream the user would watch an
/// indeterminate spinner for several minutes on the one operation a first-time tester runs.
/// It CANNOT create a prefix from nothing: the engine rejects anything without a drive_c.
/// Creating one is Mud Hut's job.
#[tauri::command]
pub async fn provision_prefix(
    path: String,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let v = crate::neutron::provision_stream(&path, |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)?;
        crate::core::prefixes::provisioned(&path);
        Ok(v)
    })
    .await
    .map_err(estr)?
}

/// First run: where `neutron prefix create` would put a new prefix for other programs, or the one
/// whose setup stopped partway (create_programs_prefix finishes it).
#[tauri::command]
pub async fn programs_prefix_target() -> Result<Value, String> {
    off_main(|| match crate::core::prefixes::unfinished() {
        Some(p) => Ok(serde_json::json!({ "ok": true, "prefix": p })),
        None => crate::neutron::programs_prefix_target().map_err(estr),
    })
    .await
}

/// First run: make a new, empty prefix for other Windows programs (`neutron prefix create`), streaming the same
/// progress events as provisioning, then register and select it so the Programs section opens on it.
#[tauri::command]
pub async fn create_programs_prefix(on_event: tauri::ipc::Channel<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let v = crate::core::prefixes::create_programs(|ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)?;
        if let Some(p) = v.get("prefix").and_then(|p| p.as_str()) {
            crate::core::prefixes::add(p, None)?;
            crate::core::prefixes::select(p)?;
        }
        Ok(v)
    })
    .await
    .map_err(estr)?
}

/// Prefixes tab: Wine configuration / Registry editor for a prefix (`neutron prefix winecfg|regedit`).
#[tauri::command]
pub async fn open_prefix_tool(prefix: String, tool: String) -> Result<Value, String> {
    off_main(move || crate::neutron::prefix_tool(&prefix, &tool).map_err(estr)).await
}

/// Prefixes tab: Remove = `neutron prefix remove` (to the trash), then forget it in Collider's own list. The
/// confirmation is the UI's. Nothing is forgotten when the CLI refuses.
#[tauri::command]
pub async fn trash_prefix(path: String) -> Result<Value, String> {
    off_main(move || {
        let v = crate::neutron::prefix_remove(&path).map_err(estr)?;
        crate::core::prefixes::remove(&path)?;
        Ok(v)
    })
    .await
}

/// Prefixes tab: Forget on a prefix whose folder is missing. Off Neutron's list first, then off Collider's own. Resolves
/// with whether Neutron's list was cleared too. Nothing is forgotten when the CLI refuses.
#[tauri::command]
pub async fn forget_missing_prefix(path: String) -> Result<bool, String> {
    off_main(move || {
        let both = crate::neutron::prefix_forget(&path).map_err(estr)?;
        crate::core::prefixes::remove(&path)?;
        Ok(both)
    })
    .await
}

#[tauri::command]
pub async fn doctor(prefix: Option<String>) -> Result<Value, String> {
    off_main(move || crate::neutron::doctor(prefix.as_deref()).map_err(estr)).await
}

/// "Copy details" in the sidebar: `neutron report` for the selected prefix, as text.
#[tauri::command]
pub async fn report(prefix: Option<String>) -> Result<String, String> {
    off_main(move || crate::neutron::report(prefix.as_deref()).map_err(estr)).await
}

/// Plugins tab: the engine's inventory of a prefix's third-party plugins, verbatim.
#[tauri::command]
pub async fn plugins_list(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::plugins_list(&prefix).map_err(estr)).await
}

/// Plugins tab: where each kind of plugin goes, for the "Open folder" buttons.
#[tauri::command]
pub async fn plugins_folders(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::plugins_folders(&prefix).map_err(estr)).await
}

/// Plugins tab: install what the user picked or dropped; per-file verdicts come back verbatim.
#[tauri::command]
pub async fn plugins_install(prefix: String, files: Vec<String>, app: Option<String>) -> Result<Value, String> {
    off_main(move || crate::neutron::plugins_install(&prefix, &files, app.as_deref()).map_err(estr)).await
}

/// Plugins tab: remove one plugin (to the trash) or a vendor's program (its own uninstaller), or with `dry_run` only
/// say what would happen; the engine's answer comes back verbatim, a refusal too.
#[tauri::command]
pub async fn plugins_remove(prefix: String, id: String, dry_run: bool) -> Result<Value, String> {
    off_main(move || crate::neutron::plugins_remove(&prefix, &id, dry_run).map_err(estr)).await
}

/// All apps tab: install a Windows program into the prefix; waits for its installer to finish.
#[tauri::command]
pub async fn programs_install(prefix: String, file: String) -> Result<Value, String> {
    off_main(move || crate::neutron::programs_install(&prefix, &file).map_err(estr)).await
}

/// All apps tab: add Microsoft .NET Framework 4.8 to the prefix; runs for a few minutes.
#[tauri::command]
pub async fn programs_dotnet(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::programs_dotnet(&prefix).map_err(estr)).await
}

#[tauri::command]
pub async fn open_prefix_folder(path: String) -> Result<(), String> {
    off_main(move || crate::neutron::open_prefix_folder(&path).map_err(estr)).await
}

#[tauri::command]
pub async fn apply_display_fix(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::apply_display_fix(&prefix).map_err(estr)).await
}

/// Fonts row on the Prefixes tab: the engine's verdict, verbatim.
#[tauri::command]
pub async fn fonts_check(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::fonts_check(&prefix).map_err(estr)).await
}

/// The Repair button. Seconds normally; longer when the Microsoft core fonts have to be
/// downloaded first.
#[tauri::command]
pub async fn fonts_repair(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::fonts_repair(&prefix).map_err(estr)).await
}

/// Close everything that runs in a prefix. Up to half a minute while the apps save.
#[tauri::command]
pub async fn close_prefix(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::prefix_close(&prefix).map_err(estr)).await
}

// ---------------------------------------------------------------------------
// Generic per-app launch surface — Collider's multi-app widgets call these.
// ---------------------------------------------------------------------------

/// The app catalog + install status for a prefix — powers the per-app widgets.
#[tauri::command]
pub async fn list_apps(prefix: String) -> Result<Value, String> {
    off_main(move || crate::neutron::apps(&prefix).map_err(estr)).await
}

/// Run the launch loop for `app_id`. Returns the resulting LaunchStep so the UI
/// can render exactly where it landed (Running, or Failed with the step + reason).
#[tauri::command]
pub async fn launch_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
    prefix: String,
    project: Option<String>,
) -> Result<LaunchStep, String> {
    launch_off_main(state.sessions.clone(), app_id, prefix, project).await
}

/// "Launch with log…": launch `app_id` in `prefix` with its output streamed to `on_event` until it closes
/// (`neutron launch --console`, optionally `--debug <channels>`). The same steps before the launch as launch_app
/// (display fix and decoration, best-effort; the primary monitor's scale). The page adopts the pid from the
/// `launched` event, so the card shows Running and Force quit works as for a plain launch. Resolves with the
/// CLI's `result` when the app has closed. Nothing is written to disk here.
#[tauri::command]
pub async fn launch_app_with_log(
    app_id: String,
    prefix: String,
    channels: Option<String>,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = crate::neutron::apply_display_fix(&prefix) {
            eprintln!("[collider] display fix skipped: {e}");
        }
        let _ = crate::core::decoration::apply(&prefix);
        let scale = crate::core::settings::effective_scale();
        crate::neutron::launch_console_stream(&app_id, &prefix, channels.as_deref(), scale, |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

/// Write `text` to `path`, a file the user picked in the save dialog ("Save log…" in the log window). The only
/// place a launch's log reaches the disk from Collider.
#[tauri::command]
pub async fn save_text_file(path: String, text: String) -> Result<(), String> {
    off_main(move || std::fs::write(&path, text).map_err(|e| format!("could not save {path}: {e}"))).await
}

/// Adopt an already-running app (started from the application menu, or left over from a previous
/// Collider run) so the GUI can supervise and force-quit it. The frontend calls this when
/// `list_apps` reports `running: true` for an app it has no session for.
#[tauri::command]
pub async fn adopt_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
    prefix: String,
    pid: u32,
) -> Result<LaunchStep, String> {
    let id = app_id.clone();
    let p = prefix.clone();
    with_session_off_main(state.sessions.clone(), &prefix, &app_id,
        move |s| s.adopt(&id, &p, pid).clone()).await
}

/// Poll whether `app_id` in `prefix` is still alive (a single kill(pid,0) syscall).
#[tauri::command]
pub async fn is_app_alive(
    state: tauri::State<'_, AppState>,
    app_id: String,
    prefix: String,
) -> Result<bool, String> {
    with_session_off_main(state.sessions.clone(), &prefix, &app_id, |s| s.is_alive()).await
}

/// Auto-detected clean exit for `app_id` in `prefix` — the user closed it normally.
#[tauri::command]
pub async fn clean_exit_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
    prefix: String,
) -> Result<LaunchStep, String> {
    let (sessions, key) = (state.sessions.clone(), session_key(&prefix, &app_id));
    off_main(move || sessions.in_turn(key, |s| s.clean_exit().clone())).await
}

/// Manual "Force quit" for a hung `app_id` in `prefix`.
#[tauri::command]
pub async fn force_quit_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
    prefix: String,
) -> Result<LaunchStep, String> {
    with_session_off_main(state.sessions.clone(), &prefix, &app_id, |s| s.force_quit().clone()).await
}

/// Poll the current launch step for `app_id` in `prefix`.
#[tauri::command]
pub async fn current_step_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
    prefix: String,
) -> Result<LaunchStep, String> {
    with_session_off_main(state.sessions.clone(), &prefix, &app_id, |s| s.step.clone()).await
}

// The Premiere-compat wrappers (`launch_premiere`, `is_premiere_alive`, `clean_exit`,
// `force_quit`, `current_step`) that used to live here were removed 2026-09-18. Nothing in the
// frontend called them any more (AppCard.svelte uses the generic surface), and each one was a
// hard-wired global "premiere" session with no prefix at all -- the exact shape of the bug the
// SessionKey change fixes. Dead code that embeds a known bug is not worth keeping for "compat".

/// Read persisted settings (Preferences). Defaults if no file yet.
#[tauri::command]
pub fn get_settings() -> Result<Settings, String> {
    Ok(crate::core::settings::load())
}

/// Where the settings live, for the Preferences page ("~/.config/collider", or the custom
/// XDG_CONFIG_HOME folder). None without HOME.
#[tauri::command]
pub fn settings_location() -> Option<String> {
    crate::core::settings::location()
}

/// Persist settings from the Preferences tab.
///
/// The page's object is MERGED onto the stored settings (core::settings::merge_patch): a field it
/// leaves out keeps its stored value, and the prefix registry is never written from here. Before
/// this, the page sent an explicit field list and every setting missing from it was reset to its
/// default whenever the user touched any preference.
#[tauri::command]
pub fn set_settings(settings: Value) -> Result<(), String> {
    let merged = crate::core::settings::merge_patch(&crate::core::settings::load(), &settings)?;
    crate::core::settings::save(&merged).map_err(estr)?;
    Ok(())
}

/// The desktop's display scale as the engine sees it (`neutron display`), for the Preferences
/// "Auto" readout: `{scale, output, source, dpi, windows_step, warning}`.
#[tauri::command]
pub async fn detect_scale() -> Result<Value, String> {
    off_main(|| crate::neutron::display().map_err(estr)).await
}

// ---------------------------------------------------------------------------
// Neutron itself: set up / update / uninstall / versions (the engine does the work).
// ---------------------------------------------------------------------------

/// `neutron setup` (or `neutron update`), streaming progress over `on_event`. Minutes: it
/// downloads neutron-wine, Microsoft's components, Mud Hut and Adobe's ACCCx. May show the
/// desktop's password dialog: once to turn on ntsync, and with `install_prereqs` once more to
/// install the system packages setup reported missing (the user saw the command first).
#[tauri::command]
pub async fn neutron_setup(update: bool, install_prereqs: Option<bool>, on_event: tauri::ipc::Channel<Value>)
    -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::neutron::setup_stream(update, install_prereqs.unwrap_or(false), |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

/// The AppImage this Collider runs from ($APPIMAGE), so the UI can tell the user they may delete
/// a downloaded copy once setup has put Collider in its own folder and the app menu.
#[tauri::command]
pub fn appimage_path() -> Option<String> {
    std::env::var("APPIMAGE").ok().filter(|p| !p.is_empty())
}

/// What an uninstall would touch, for its confirmation: `prefixes` is every prefix Neutron knows.
#[tauri::command]
pub async fn neutron_uninstall_plan() -> Result<Value, String> {
    off_main(|| crate::neutron::uninstall_plan().map_err(estr)).await
}

/// `neutron uninstall`; the confirmation (and the separate prefixes question) is the UI's.
/// `trash_prefixes`: the prefixes it listed, moved to the trash first and forgotten here.
#[tauri::command]
pub async fn neutron_uninstall(trash_prefixes: Vec<String>) -> Result<Value, String> {
    off_main(move || {
        crate::neutron::uninstall(&trash_prefixes, |p| {
            let _ = crate::core::prefixes::remove(p);
        })
        .map_err(estr)
    })
    .await
}

/// Every piece's version, plus Collider's own. `cli: null` means the CLI is not installed.
#[tauri::command]
pub async fn versions() -> Result<Value, String> {
    off_main(|| {
        let mut v = crate::neutron::version().unwrap_or_else(|_| serde_json::json!({ "cli": null }));
        v["collider"] = serde_json::json!(env!("CARGO_PKG_VERSION"));
        Ok(v)
    })
    .await
}

/// Built-in decoration themes for the Appearance panel: each entry is
/// { id, label, colors } where colors maps Control Panel color keys to "R G B".
/// The frontend uses these to populate the preset dropdown and to seed the color
/// editors when the user switches to "custom".
#[tauri::command]
pub fn get_theme_presets() -> Result<Value, String> {
    use crate::core::theme;
    let presets: Vec<Value> = theme::PRESET_IDS
        .iter()
        .filter_map(|id| {
            theme::preset(id).map(|colors| {
                serde_json::json!({
                    "id": id,
                    "label": theme::preset_label(id),
                    "colors": colors,
                })
            })
        })
        .collect();
    Ok(Value::Array(presets))
}

/// Available caption-button icon sets for the Appearance panel: [{ id, label }, ...]
/// ("none" = Wine's default glyphs; bundled sets; "custom" if the user imported one).
#[tauri::command]
pub fn get_icon_sets() -> Result<Value, String> {
    use crate::core::caption_icons;
    let mut ids: Vec<&str> = caption_icons::SET_IDS.to_vec();
    // Offer "custom" only when the user has imported icons.
    if caption_icons::custom_set_dir().map(|d| d.join("close.ico").exists()).unwrap_or(false) {
        ids.push("custom");
    }
    let sets: Vec<Value> = ids
        .iter()
        .map(|id| {
            serde_json::json!({
                "id": id,
                "label": caption_icons::label(id),
                "preview": caption_icons::preview_data_uri(id),  // null for "none"
            })
        })
        .collect();
    Ok(Value::Array(sets))
}

/// Import a custom caption-icon set from a folder containing close/min/max/restore
/// images (.png/.jpg/.bmp/.ico). Re-encodes to .ico under the Collider config; the
/// caller then sets button_icon_set = "custom". Returns the number of buttons imported.
#[tauri::command]
pub fn import_icon_set(dir: String) -> Result<u32, String> {
    crate::core::caption_icons::import_set(&dir)
}

// ---------------------------------------------------------------------------
// Mud Hut installer. No sign-in anywhere: Adobe's feed and CDN are public, and licensing happens
// inside the app on first launch.
// ---------------------------------------------------------------------------

/// The installable-app catalog (`mudhut apps [--source]`). Powers the install
/// wizard's app picker.
///
/// Off the main thread: with `--source` Mud Hut scans a Windows tree or mounts a disc image,
/// which takes seconds, and a synchronous command would freeze the window for all of it (see
/// off_main).
#[tauri::command]
pub async fn mudhut_apps(source: Option<String>) -> Result<Value, String> {
    off_main(move || crate::mudhut::apps(source.as_deref()).map_err(estr)).await
}

/// What Adobe app updates exist in `prefixes` (`mudhut check-updates`). Read-only in the engine and
/// safe while apps run; Collider calls it on a timer. Returns Mud Hut's result verbatim plus
/// `supported`; `supported:false` (Mud Hut too old, or missing) is a state for the page to show,
/// not an error. `max_age` is a duration string ("24h"); `offline` never contacts Adobe.
#[tauri::command]
pub async fn check_adobe_updates(
    prefixes: Vec<String>,
    max_age: Option<String>,
    refresh: bool,
    offline: bool,
) -> Result<Value, String> {
    off_main(move || {
        let opts = crate::mudhut::CheckOpts { max_age, refresh, offline };
        crate::mudhut::check_updates(&prefixes, &opts).map_err(estr)
    })
    .await
}

/// Install an app via Mud Hut, streaming progress to the frontend over `on_event`
/// (each Mud Hut `progress`/`note`/`result`/`error` NDJSON event). Runs on a
/// blocking thread so the (minutes-long) install never freezes the UI. Resolves
/// with the terminal `result` object (with `exit` added if Mud Hut exited non-zero after it), or
/// rejects with the error message.
///
/// `version` installs a specific yearly version (`--version MAJOR`), `speech_packs` adds Premiere
/// Pro's speech-to-text languages, `remove_previous` names the one older version to remove after
/// the new one installs. All are the user's choices in the dialog; absent means off.
// One argument per field the page sends: a Tauri command's parameters ARE its IPC shape.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn install_app(
    app: String,
    method: String,
    prefix: String,
    source: Option<String>,
    version: Option<String>,
    speech_packs: Option<bool>,
    no_speech_pack: Option<bool>,
    remove_previous: Option<String>,
    dry_run: Option<bool>,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let opts = crate::mudhut::InstallOpts {
        version,
        speech_packs: speech_packs.unwrap_or(false),
        no_speech_pack: no_speech_pack.unwrap_or(false),
        remove_previous,
        dry_run: dry_run.unwrap_or(false),
    };
    tauri::async_runtime::spawn_blocking(move || {
        crate::mudhut::install_stream(&app, &method, &prefix, source.as_deref(), &opts, |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

/// "Remove…" in an app's menu: remove one Adobe app from `prefix` with Adobe's own uninstaller
/// (`mudhut remove`, see mudhut::remove_stream), streaming its events to `on_event`. The dialog
/// calls it first with `dry_run` (what Mud Hut would remove, nothing changes), then without it
/// once the user confirms. `version`: the year of the card's install, passed when Mud Hut lists
/// more than one installed version of the app. Resolves with Mud Hut's terminal object as data
/// (`result`, or `error` with `ok:false`: refused because an app is open, a copy without Adobe's
/// records, ...); rejects only when Mud Hut could not run or said nothing.
#[tauri::command]
pub async fn remove_adobe_app(
    app: String,
    prefix: String,
    version: Option<String>,
    dry_run: bool,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::mudhut::remove_stream(&app, &prefix, version.as_deref(), dry_run, |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

/// "Go back to …" in an app's menu: put back the copy `snapshot` Mud Hut kept before an update
/// (`mudhut rollback`, see mudhut::rollback_stream), streaming its events to `on_event`. Resolves with
/// Mud Hut's terminal object as data (`result`, or `error` with `ok:false`).
#[tauri::command]
pub async fn rollback_adobe_app(
    prefix: String,
    app: String,
    snapshot: String,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::mudhut::rollback_stream(&prefix, &app, &snapshot, |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

/// Whether the installed Mud Hut has `speech-packs`; `false` hides everything about language packs.
#[tauri::command]
pub async fn speech_packs_supported() -> Result<bool, String> {
    off_main(|| Ok(crate::mudhut::speech_packs_supported())).await
}

/// The Speech to Text language packs of an installed Premiere Pro or Media Encoder (`mudhut
/// speech-packs`, see mudhut::speech_packs_stream), streaming events to `on_event`. `action`: "list",
/// "add" or "remove"; `langs`: the languages the user clicked. Resolves with Mud Hut's terminal object
/// as data (`result`, or `error` with `ok:false`).
#[tauri::command]
pub async fn speech_packs(
    action: String,
    langs: Vec<String>,
    prefix: String,
    app: String,
    version: Option<String>,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::mudhut::speech_packs_stream(&action, &langs, &prefix, &app, version.as_deref(), |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

/// Update Adobe apps in one prefix (`mudhut update`), streaming every event to `on_event`.
/// Resolves with Mud Hut's terminal object AS DATA whatever the outcome (see
/// mudhut::update_stream): the `result` (`exit` added when non-zero), or the `error` with
/// `ok:false` (refused because an app is running, no network, no disk space, ...). Rejects only
/// when Mud Hut could not be run or said nothing at all.
///
/// `apps` are the ones the user confirmed (never `--all`); `to` is the exact build they chose (one
/// app); `no_snapshot` follows the Preferences
/// backup setting.
#[tauri::command]
pub async fn update_adobe_apps(
    prefix: String,
    apps: Vec<String>,
    to: Option<String>,
    no_snapshot: bool,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let opts = crate::mudhut::UpdateOpts { to, no_snapshot };
    tauri::async_runtime::spawn_blocking(move || {
        crate::mudhut::update_stream(&prefix, &apps, &opts, |ev| {
            let _ = on_event.send(ev);
        })
        .map_err(estr)
    })
    .await
    .map_err(estr)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    #[test]
    fn one_app_being_cleaned_up_does_not_hold_up_the_others() {
        let sessions = Arc::new(Sessions::default());
        let ((started, is_started), (finish, finished)) = (channel(), channel::<()>());
        let s = sessions.clone();
        let cleanup = std::thread::spawn(move || s.in_turn(session_key("/p/a", "photoshop"), |_| {
            started.send(()).unwrap();
            finished.recv().unwrap();
        }));
        is_started.recv().unwrap();
        let answers = |key: SessionKey, in_turn: bool| {
            let (s, (tx, rx)) = (sessions.clone(), channel());
            std::thread::spawn(move || {
                let _ = if in_turn { s.in_turn(key, |_| ()) } else { s.with(key, |_| ()) };
                let _ = tx.send(());
            });
            rx
        };
        let soon = Duration::from_secs(10);
        // Force quit and the alive checks of other apps, and a launch in another prefix, go ahead.
        assert!(answers(session_key("/p/a", "premiere"), false).recv_timeout(soon).is_ok());
        assert!(answers(session_key("/p/b", "photoshop"), true).recv_timeout(soon).is_ok());
        // The same app, and a launch into the prefix that is being closed, wait.
        let same = answers(session_key("/p/a", "photoshop"), false);
        let launch = answers(session_key("/p/a", "premiere"), true);
        assert!(same.recv_timeout(Duration::from_millis(200)).is_err());
        assert!(launch.recv_timeout(Duration::from_millis(200)).is_err());
        finish.send(()).unwrap();
        cleanup.join().unwrap().unwrap();
        assert!(same.recv_timeout(soon).is_ok() && launch.recv_timeout(soon).is_ok());
    }
}
