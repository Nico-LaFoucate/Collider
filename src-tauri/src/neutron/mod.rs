// neutron/mod.rs
//
// The shell-out boundary to the Neutron CLI. This is the ONLY place Collider
// talks to the engine (ADR-003). Everything goes through here so the contract
// stays in one spot and is easy to mock in tests.
//
// Reconciled against the shipped CLI (COLLIDER_INTEGRATION_HANDOFF.md):
//   - `--json` is a TOP-LEVEL flag, before the subcommand: `neutron --json <cmd>`
//   - stdout = exactly one JSON object (parse); stderr = `[neutron] ...` logs (ignore)
//   - non-zero exits ALSO return a JSON error object with `error_code` + `reason`
//   - software mode is an honest v0 gap (exit 4); we do not offer it
//   - `hwmux` is GONE (engine commit 678cb60) — the muxing workaround it drove was replaced by a
//     real fix in Wine. Do not reintroduce a call to it.

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use serde_json::Value;
use anyhow::{Context, anyhow};

/// A Neutron CLI failure carrying the engine's structured error detail.
#[derive(Debug)]
pub struct NeutronError {
    pub code: i32,
    pub reason: String,
}
impl std::fmt::Display for NeutronError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "neutron error {}: {}", self.code, self.reason)
    }
}
impl std::error::Error for NeutronError {}

/// Run a Neutron CLI command expecting JSON on stdout. Prepends the top-level
/// `--json` flag. On non-zero exit, parses the error object so the UI can show
/// the engine's own `reason` (e.g. "Premiere is running; cannot edit prefs")
/// rather than a generic message.
/// Build a `neutron` command with a CLEANED environment.
///
/// When Collider runs as a packaged AppImage, the bundle sets variables that
/// point Python and the dynamic linker at the AppImage's own internals
/// (PYTHONHOME, PYTHONPATH, LD_LIBRARY_PATH, ...). `neutron` is a Python script,
/// so an inherited PYTHONHOME makes its interpreter look for the standard
/// library in the wrong place and die at startup with "No module named
/// 'encodings'". We remove these so the child uses the SYSTEM Python and
/// libraries — exactly as it would if the user ran `neutron` in their shell.
fn clean_command() -> Command {
    clean_command_for(&neutron_bin())
}

/// The CLI this boundary runs: `neutron` on PATH (main.rs puts ~/.local/bin on it).
#[cfg(not(test))]
fn neutron_bin() -> String {
    "neutron".to_string()
}

/// Under test: the fake this thread set (`tests::FakeNeutron`), and never a real CLI.
#[cfg(test)]
fn neutron_bin() -> String {
    tests::fake_neutron_bin()
}

fn clean_command_for(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    for var in [
        "PYTHONHOME",
        "PYTHONPATH",
        "PYTHONDONTWRITEBYTECODE",
        "PYTHONNOUSERSITE",
        "LD_LIBRARY_PATH",
        "LD_PRELOAD",
        "GST_PLUGIN_SYSTEM_PATH",
        "GST_PLUGIN_SYSTEM_PATH_1_0",
        "GDK_PIXBUF_MODULE_FILE",
        "GDK_PIXBUF_MODULEDIR",
        // NEUTRON: startup-notification identity. Without these the launched Adobe app inherits
        // COLLIDER's activation token, so the compositor attributes the new window to Collider and
        // it shows Collider's icon in the dock. The window should stand on its own identity (Wine
        // advertises the lowercased exe basename as the Wayland app_id) and be matched to its own
        // .desktop file, not inherit ours.
        "DESKTOP_STARTUP_ID",
        "XDG_ACTIVATION_TOKEN",
    ] {
        cmd.env_remove(var);
    }
    cmd
}

pub fn run_json(args: &[&str]) -> anyhow::Result<Value> {
    run_json_inner(args, true)
}

/// Like `run_json`, but a non-zero exit is NOT automatically a failure.
///
/// Some commands report STATUS through the exit code rather than failure. `doctor` returns 1 for
/// "unhealthy" — a health check that ran fine and found problems — and its payload carries
/// `healthy` + `checks`. Treating that as a command failure is what blanked Collider's ENTIRE
/// Apps view for build testers on 2026-08-08: `refresh()` threw at the doctor call, so
/// `listApps` never ran and the library rendered empty behind an opaque
/// "neutron error 1: unknown neutron failure".
///
/// A payload carrying a structured error (`reason`) is still surfaced as an error.
fn run_json_status(args: &[&str]) -> anyhow::Result<Value> {
    run_json_inner(args, false)
}

fn run_json_inner(args: &[&str], nonzero_is_failure: bool) -> anyhow::Result<Value> {
    let (code, json) = run_json_verdict(args)?;
    match code {
        Some(0) => Ok(json),
        Some(code) => {
            // Exit codes (stable, finalized in the handoff):
            //   1 generic | 2 bad prefix | 3 Premiere running
            //   4 dependency missing OR feature not available in v0
            let reason = json.get("reason").and_then(|r| r.as_str());
            // A status-carrying exit code with a real payload is not a failure — see
            // run_json_status.
            if !nonzero_is_failure && reason.is_none() {
                return Ok(json);
            }
            Err(NeutronError {
                code,
                reason: reason.unwrap_or("unknown neutron failure").to_string(),
            }
            .into())
        }
        None => Err(anyhow!("neutron terminated by signal")),
    }
}

/// The CLI's exit code and its JSON object, whatever the code says: for a command whose refusal carries more than a
/// reason (`plugins remove` names the program a plugin belongs to).
fn run_json_verdict(args: &[&str]) -> anyhow::Result<(Option<i32>, Value)> {
    let output = clean_command()
        .arg("--json")
        .args(args)
        .output()
        .context("failed to spawn `neutron` — is the Neutron CLI installed and on PATH?")?;

    // The CLI emits a JSON object on stdout for BOTH success and failure.
    // If parsing fails, surface exactly what we got — the exit code, the raw
    // stdout, and the stderr — so a failure is diagnosable instead of opaque.
    let json: Value = match serde_json::from_slice(&output.stdout) {
        Ok(v) => v,
        Err(_) => {
            let code = output.status.code().unwrap_or(-1);
            let out = String::from_utf8_lossy(&output.stdout);
            let err = String::from_utf8_lossy(&output.stderr);
            let out_snip = out.trim();
            let err_snip = err.trim();
            return Err(anyhow!(
                "neutron returned non-JSON (exit {code}). stdout: {}. stderr: {}",
                if out_snip.is_empty() { "<empty>" } else { out_snip },
                if err_snip.is_empty() { "<empty>" } else { err_snip },
            ));
        }
    };

    Ok((output.status.code(), json))
}

/// Result of a launch: the PID to supervise, plus the engine's reported display
/// path (`wayland`/`x11`) and whether the patched Neutron wine was used. The
/// latter two are advisory (for UI badges / a misconfig warning).
#[derive(Debug, Clone)]
pub struct LaunchResult {
    pub pid: u32,
    pub display: String,
    pub neutron_wine: bool,
}

/// Launch any app in the catalog by id (GPU is the only mode in v0) and return
/// its PID so the session (and, for export apps, the daemon) can be tied to it.
/// `scale` (the primary monitor's display scale, detected cockpit-side) is passed
/// to the engine, which turns it into the right LogPixels; None => engine
/// auto-detects. We never pass `--software` — an honest v0 gap (exit 4).
pub fn launch_app(
    app_id: &str,
    prefix: &str,
    project: Option<&str>,
    scale: Option<f64>,
) -> anyhow::Result<LaunchResult> {
    let scale_str: String;
    let mut args = vec!["launch", app_id, "--prefix", prefix];
    if let Some(p) = project {
        // Project paths are Windows-style inside the prefix, e.g.
        // C:\users\nuck\Documents\test.prproj — Collider passes them through verbatim.
        args.push("--project");
        args.push(p);
    }
    if let Some(s) = scale {
        scale_str = format!("{s}");
        args.push("--scale");
        args.push(&scale_str);
    }
    let v = run_json(&args)?;
    Ok(LaunchResult {
        pid: pid_from(&v)?,
        display: v.get("display").and_then(|d| d.as_str()).unwrap_or("unknown").to_string(),
        neutron_wine: v.get("neutron_wine").and_then(|n| n.as_bool()).unwrap_or(false),
    })
}

/// Launch an app (or a program) with its output shown live: `neutron --json --progress launch <app> --prefix <p>
/// --console [--debug <channels>] [--scale <s>]`. Blocks until the app closes. The CLI streams NDJSON events:
/// `{event:"launched", pid, display, neutron_wine, log, winedebug}` once it started (the pid is supervised as a plain
/// launch's, by adopting it), `{event:"output", lines:[...]}` batches, `{event:"note", msg}`, and the terminal
/// `{event:"result", exited, exit_code}` (or `detached`). Nothing is written to disk: no `--log` is passed.
///
/// ⚠️ The reader must keep reading to the end even when nobody shows the lines any more: the app writes into the
/// CLI's pipe and the CLI into ours, and a full pipe would stall the app on its next write. run_stream reads to EOF.
pub fn launch_console_stream(
    app_id: &str,
    prefix: &str,
    channels: Option<&str>,
    scale: Option<f64>,
    on_event: impl FnMut(Value),
) -> anyhow::Result<Value> {
    let scale_str: String;
    let mut args = vec!["launch", app_id, "--prefix", prefix, "--console"];
    if let Some(c) = channels.map(str::trim).filter(|c| !c.is_empty()) {
        args.push("--debug");
        args.push(c);
    }
    if let Some(s) = scale {
        scale_str = format!("{s}");
        args.push("--scale");
        args.push(&scale_str);
    }
    run_stream(&args, on_event).map_err(|e| {
        if e.to_string().contains("unrecognized arguments: --console") {
            anyhow!("This needs a newer Neutron. Update Neutron in Preferences, then try again.")
        } else {
            e
        }
    })
}

/// The app catalog + install status for a prefix (`neutron apps`). Returns the
/// raw JSON object `{ "apps": [ { id, name, accent, export, installed, exe }, … ] }`
/// that powers Collider's per-app widget grid. Pure detection — launches nothing.
pub fn apps(prefix: &str) -> anyhow::Result<Value> {
    run_json(&["apps", "--prefix", prefix])
}

/// A copy of an app or program that is open, as `neutron apps` names it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OpenCopy {
    pub pid: u32,
    /// False when the process only runs from a program's folder: the program that a launcher entry
    /// started, or a helper the program left behind. True from a CLI that does not say.
    pub own_exe: bool,
}

/// The open copy of `app_id` (an app, or a `program-<id>`) in `prefix` as the engine sees it NOW, or None
/// when it is not open. An error means the engine did not say: a failed run, an id it does not list,
/// or a helper named in the app's place. Callers must not read that as "closed".
pub fn running_copy(app_id: &str, prefix: &str) -> anyhow::Result<Option<OpenCopy>> {
    let v = apps(prefix)?;
    let entry = ["apps", "programs"].iter()
        .filter_map(|k| v.get(k).and_then(|l| l.as_array()))
        .flatten()
        .find(|a| a.get("id").and_then(|i| i.as_str()) == Some(app_id))
        .ok_or_else(|| anyhow!("`neutron apps` does not list {app_id}"))?;
    match entry.get("running").and_then(|r| r.as_bool()) {
        Some(true) => {
            let pid = pid_from(entry)?;
            let exe = entry.get("exe").and_then(|e| e.as_str()).unwrap_or("");
            if !app_id.starts_with("program-") && is_other_program(pid, exe) {
                return Err(anyhow!("`neutron apps` names a helper (pid {pid}) for {app_id}"));
            }
            let own_exe = entry.get("own_exe").and_then(|o| o.as_bool()).unwrap_or(true);
            Ok(Some(OpenCopy { pid, own_exe }))
        }
        Some(false) => Ok(None),
        None => Err(anyhow!("`neutron apps` does not say whether {app_id} is open")),
    }
}

/// Is `pid` a Windows program other than `exe`? CLIs up to 1.0.0-beta.59 also take a process for the
/// app that is only given the app's path, such as its crash reporter, which can outlive the app: its
/// card would then say Running with nothing to launch. Wine puts the program's own path first in the
/// command line. False when that says nothing (Wine's loader is still starting it).
fn is_other_program(pid: u32, exe: &str) -> bool {
    let base = |p: &str| p.rsplit(['/', '\\']).next().unwrap_or("").to_lowercase();
    let Ok(cmdline) = std::fs::read(format!("/proc/{pid}/cmdline")) else { return false };
    let own = base(&String::from_utf8_lossy(cmdline.split(|&b| b == 0).next().unwrap_or_default()));
    own.ends_with(".exe") && !exe.is_empty() && own != base(exe)
}

/// Resolve a prefix's paths. Pass None to let the ENGINE resolve its own default
/// ($HOME/.premiere2025) — every prefix argument in the CLI is `nargs="?"` with that
/// default, so Collider never has to know the path. Do not hardcode a default here:
/// a second copy of the engine's default is a source of truth that drifts.
///
/// On a path with no drive_c the CLI still returns JSON — `{valid:false, reason,
/// error_code:2}` — and exits 0, so callers get a structured answer, not an error.
pub fn prefix_info(prefix: Option<&str>) -> anyhow::Result<Value> {
    match prefix {
        Some(p) => run_json(&["prefix", "info", p]),
        None => run_json(&["prefix", "info"]),
    }
}

/// Apply the DS.DisableDirectXDisplay fix. Idempotent. Exit 3 if Premiere runs.
pub fn apply_display_fix(prefix: &str) -> anyhow::Result<Value> {
    run_json(&["prefix", "apply-display-fix", prefix])
}

/// Health surface. Render `checks` generically in the UI — do NOT hardcode the
/// list (it's provisional until the minimal-stack cleanup lands).
pub fn doctor(prefix: Option<&str>) -> anyhow::Result<Value> {
    // run_json_STATUS: doctor exits 1 to mean "unhealthy", which is information to render, not a
    // failure to propagate.
    match prefix {
        Some(p) => run_json_status(&["doctor", "--prefix", p]),
        None => run_json_status(&["doctor"]),
    }
}

/// Everything a bug report needs, as text ready to paste (`neutron report`): the bug form's fields,
/// each prefix's apps and runtime, the display scale and the end of the newest app log. The CLI has
/// already replaced the user name, home folder, computer name, email addresses and sign-in tokens;
/// Collider only shows and copies the text.
pub fn report(prefix: Option<&str>) -> anyhow::Result<String> {
    let mut args = vec!["report"];
    if let Some(p) = prefix {
        args.push("--prefix");
        args.push(p);
    }
    let v = run_json(&args).map_err(|e| {
        if e.to_string().contains("invalid choice: 'report'") {
            anyhow!("This needs Neutron 1.0.0-beta.27 or newer. Update Neutron in Preferences, then try again.")
        } else {
            e
        }
    })?;
    v.get("report")
        .and_then(|r| r.as_str())
        .map(str::to_string)
        .ok_or_else(|| anyhow!("`neutron report` returned no report"))
}

/// `neutron plugins` arrived in Neutron 1.0.0-beta.29; an older CLI rejects the subcommand in argparse.
fn needs_plugins_cli(e: anyhow::Error) -> anyhow::Error {
    if e.to_string().contains("invalid choice: 'plugins'") {
        anyhow!("This needs Neutron 1.0.0-beta.29 or newer. Update Neutron in Preferences, then try again.")
    } else {
        e
    }
}

/// Plugins tab: what third-party plugins a prefix holds (`neutron plugins list`), verbatim:
/// `{extensions: [{id, name, version, path}], shared: [names], vst3: [names],
///   programs: [{name, publisher, version}], apps: {app_id: {plugins, scripts}}}`, and from a CLI that can
/// remove them `items: [{id, kind, name, version, path, app?}]`.
pub fn plugins_list(prefix: &str) -> anyhow::Result<Value> {
    run_json(&["plugins", "list", "--prefix", prefix]).map_err(needs_plugins_cli)
}

/// The Linux folders each kind of plugin goes into (`neutron plugins folder`): `{folders: {key: path}}`.
pub fn plugins_folders(prefix: &str) -> anyhow::Result<Value> {
    run_json(&["plugins", "folder", "--prefix", prefix]).map_err(needs_plugins_cli)
}

/// Install plugin files, folders, extension packages or vendor installers (`neutron plugins install`).
/// The engine decides where each goes and answers per file (`installed: [{file, type, ok, to|reason,
/// replaced, note}]`); exit 1 with that list means some were not installed, which is a verdict to show,
/// not a failure -- run_json_status. A vendor installer runs in the prefix and this waits for it.
pub fn plugins_install(prefix: &str, files: &[String], app: Option<&str>) -> anyhow::Result<Value> {
    let mut args = vec!["plugins", "install", "--prefix", prefix];
    if let Some(a) = app {
        args.push("--app");
        args.push(a);
    }
    args.extend(files.iter().map(String::as_str));
    run_json_status(&args).map_err(needs_plugins_cli)
}

/// Remove one plugin or vendor's program (`neutron plugins remove`): `id` is the item's in `plugins list`. The answer
/// comes back as the CLI gives it, a refusal too: `{ok: false, reason, installed_by?, running?}`. Collider offers this
/// only when the list has `items`, so the CLI knows the command.
pub fn plugins_remove(prefix: &str, id: &str, dry_run: bool) -> anyhow::Result<Value> {
    let mut args = vec!["plugins", "remove", "--prefix", prefix];
    if dry_run {
        args.push("--dry-run");
    }
    args.extend(["--", id]);
    Ok(run_json_verdict(&args)?.1)
}

/// All apps tab: run a program's installer in the prefix (`neutron programs install`). The engine waits for the
/// installer, then records each program it put in the Start menu and gives it a menu entry: `{ok, programs: [{id,
/// name, ...}], note?}`. Nothing added comes back as an error carrying the engine's reason. The programs then show in
/// `apps` (`programs: [...]`), where they launch and close like an app.
pub fn programs_install(prefix: &str, file: &str) -> anyhow::Result<Value> {
    run_json_status(&["programs", "install", "--prefix", prefix, file]).map_err(|e| {
        if e.to_string().contains("invalid choice: 'programs'") {
            anyhow!("This needs Neutron 1.0.0-beta.44 or newer. Update Neutron in Preferences, then try again.")
        } else {
            e
        }
    })
}

/// All apps tab: add Microsoft .NET Framework 4.8 to the prefix (`neutron programs dotnet`, C169), offered when a program
/// in it needs it (`apps` gives `needs_dotnet` per program and `dotnet48` for the prefix). Downloads about 120 MB from
/// Microsoft and runs for a few minutes: `{ok, status: "installed"|"present", ...}`; a failure comes back as an
/// error carrying the engine's reason (the Adobe apps or a program still open, a failed download or install).
pub fn programs_dotnet(prefix: &str) -> anyhow::Result<Value> {
    run_json_status(&["programs", "dotnet", "--prefix", prefix]).map_err(|e| {
        if e.to_string().contains("invalid choice: 'dotnet'") {
            anyhow!("This needs Neutron 1.0.0-beta.44 or newer. Update Neutron in Preferences, then try again.")
        } else {
            e
        }
    })
}

/// Open a folder of a Neutron prefix in the file manager, creating it first (a plugin folder exists only
/// once something was installed into it). Only folders inside a prefix's drive_c are opened.
pub fn open_prefix_folder(path: &str) -> anyhow::Result<()> {
    let p = std::path::Path::new(path);
    if !p.is_absolute() || !path.contains("/drive_c/") || path.split('/').any(|c| c == "..") {
        return Err(anyhow!("not a folder inside a Neutron prefix: {path}"));
    }
    std::fs::create_dir_all(p).with_context(|| format!("could not create {path}"))?;
    clean_command_for("xdg-open")
        .arg(p)
        .spawn()
        .context("could not start xdg-open to show the folder")?;
    Ok(())
}

/// Font verdict for a prefix (`neutron fonts check`). Read-only in the engine — it never starts
/// wine — so it is safe to run for every registered prefix on the Prefixes tab. Returns the raw
/// object `{status: good|warn|bad, summary, checks, repair, apps_running, note?}`; render
/// `summary` and colour by `status`. Exit 1 means "bad", which is a verdict, not a failure —
/// hence run_json_status, the same convention as doctor.
pub fn fonts_check(prefix: &str) -> anyhow::Result<Value> {
    run_json_status(&["fonts", "check", "--prefix", prefix])
}

/// Repair a prefix's fonts (`neutron fonts repair`): restore genuine Microsoft core fonts,
/// register everything staged in windows/Fonts, invalidate CoolType's cache, re-verify. The
/// engine refuses (exit 3, `reason`) while an Adobe app is running in the prefix, and (exit 1)
/// through a runtime that would re-stamp it — both surface as the engine's own reason. Collider
/// owns none of this logic; it is a button.
pub fn fonts_repair(prefix: &str) -> anyhow::Result<Value> {
    run_json(&["fonts", "repair", "--prefix", prefix])
}

/// Prefixes tab, Close all: `neutron teardown --prefix <p>` asks the open apps to close, so they can save, then ends
/// what is left running. The answer comes back as the CLI gives it, a refusal too: `{ok: false, reason, still_alive?,
/// setup_running?}` names an app that is still open, maybe asking to save; nothing is killed then. Never --force here.
pub fn prefix_close(prefix: &str) -> anyhow::Result<Value> {
    Ok(run_json_verdict(&["teardown", "--prefix", prefix])?.1)
}

/// Provision a prefix, streaming progress.
///
/// `neutron --json --progress prefix provision <p>` emits newline-delimited events
/// ({event:progress|note|error|result}) — the same NDJSON contract Mud Hut uses, so this reader is
/// the twin of mudhut::install_stream. The terminal object is tagged `event:"result"`.
///
/// ⚠️ `--progress` is OPT-IN in the engine and must stay that way: Mud Hut shells out to
/// `neutron prefix provision` with INHERITED stdout, so streaming by default would inject these
/// lines into Mud Hut's own event stream and this app would read our result as Mud Hut's.
pub fn provision_stream(prefix: &str, on_event: impl FnMut(Value)) -> anyhow::Result<Value> {
    run_stream(&["prefix", "provision", prefix], on_event)
}

/// The message for a CLI from before `prefix create` / `winecfg` / `regedit` / `remove` (argparse names the subcommand).
fn needs_prefix_commands(e: anyhow::Error, sub: &str) -> anyhow::Error {
    if e.to_string().contains(&format!("invalid choice: '{sub}'")) {
        anyhow!("This needs a newer Neutron. Update Neutron in Preferences, then try again.")
    } else {
        e
    }
}

/// Where `neutron prefix create` would make a new prefix for other programs (`--dry-run`): the CLI picks the folder
/// (~/Neutron-Prefixes/Programs, or the next free Programs-N), so the first-run screen can say where it goes.
pub fn programs_prefix_target() -> anyhow::Result<Value> {
    run_json(&["prefix", "create", "--dry-run"]).map_err(|e| needs_prefix_commands(e, "create"))
}

/// `neutron prefix create PATH`: a new, empty prefix for other Windows programs, provisioned like an Adobe prefix and
/// recorded in `prefix list`. Streams provision's progress events; the result carries the new prefix's path.
pub fn create_prefix_stream(path: &str, on_event: impl FnMut(Value)) -> anyhow::Result<Value> {
    run_stream(&["prefix", "create", path], on_event).map_err(|e| needs_prefix_commands(e, "create"))
}

/// `neutron prefix winecfg|regedit <prefix>`: Wine's configuration or registry editor, started by the CLI the way it
/// starts a program. Returns at once with the launch result.
pub fn prefix_tool(prefix: &str, tool: &str) -> anyhow::Result<Value> {
    if tool != "winecfg" && tool != "regedit" {
        return Err(anyhow!("unknown prefix tool: {tool}"));
    }
    run_json(&["prefix", tool, prefix]).map_err(|e| needs_prefix_commands(e, tool))
}

/// `neutron prefix remove <prefix>`: the CLI moves the prefix to the desktop's trash, removes its menu entries and
/// takes it out of `prefix list`; it refuses (with the reason) while anything in it is open.
pub fn prefix_remove(prefix: &str) -> anyhow::Result<Value> {
    run_json(&["prefix", "remove", prefix]).map_err(|e| needs_prefix_commands(e, "remove"))
}

/// Prefixes tab, Forget on a prefix whose folder is missing: `neutron prefix remove --if-missing` takes it off Neutron's
/// list. The option makes the CLI change nothing when the folder is there again (a drive plugged in since the page was
/// drawn); a plain `prefix remove` would move the prefix to the trash. Ok(false): Neutron's list was not changed, because
/// the folder is there or the CLI is too old or not there; Collider's own list can still drop it.
pub fn prefix_forget(prefix: &str) -> anyhow::Result<bool> {
    let too_old = |s: &str| s.contains("unrecognized arguments") || s.contains("invalid choice: 'remove'");
    match run_json_verdict(&["prefix", "remove", "--if-missing", "--yes", prefix]) {
        Ok((Some(0), _)) => Ok(true),
        Ok((_, v)) => {
            let reason = v.get("reason").and_then(|r| r.as_str()).unwrap_or("unknown neutron failure");
            if v.get("missing") == Some(&Value::Bool(false)) || too_old(reason) {
                Ok(false)
            } else {
                Err(anyhow!("{reason}"))
            }
        }
        Err(e) if too_old(&e.to_string()) || e.to_string().starts_with("failed to spawn") => Ok(false),
        Err(e) => Err(e),
    }
}

/// `neutron prefix list`: Neutron's own prefixes (recorded by `prefix provision`, plus any prefix a
/// Neutron menu entry launches). Collider treats the CLI as the source of truth for what exists and
/// asks for this list instead of reading the CLI's internal `prefixes.json`.
pub fn prefix_list() -> anyhow::Result<Value> {
    run_json(&["prefix", "list"]).map_err(|e| needs_prefix_commands(e, "list"))
}

/// `neutron setup` / `neutron update`, streaming progress: the same NDJSON contract as provision.
/// Setup may show the desktop's password dialog (pkexec) once, to turn on ntsync. With
/// `install_prereqs` (after the user saw the command a first run reported), setup first installs
/// the missing system packages through the same dialog. When the CLI is not installed yet (a first
/// run from the Collider AppImage alone), it is fetched first.
pub fn setup_stream(update: bool, install_prereqs: bool, on_event: impl FnMut(Value)) -> anyhow::Result<Value> {
    let bin = if update { "neutron".to_string() } else { bootstrap_cli()? };
    let mut args = vec![if update { "update" } else { "setup" }];
    if install_prereqs {
        args.push("--install-prereqs");
    }
    run_stream_with(&bin, &args, on_event)
}

/// Download `url` to `out` with Python 3, retrying a failed attempt twice. Not curl: Ubuntu's
/// desktop install has no curl (26.04's package manifests, 2026-10-27), so a fresh Ubuntu stopped
/// at "curl is needed"; the CLI is a Python program, so Python 3 is there whenever Neutron can run.
fn fetch(url: &str, out: &std::path::Path) -> anyhow::Result<()> {
    const GET: &str = r#"import sys, time, urllib.request
for attempt in range(3):
    try:
        req = urllib.request.Request(sys.argv[1], headers={"User-Agent": "neutron-collider"})
        with urllib.request.urlopen(req, timeout=60) as r, open(sys.argv[2], "wb") as f:
            while True:
                b = r.read(1 << 16)
                if not b:
                    break
                f.write(b)
        sys.exit(0)
    except Exception as e:
        err = e
        if attempt < 2:
            time.sleep(2)
sys.exit(str(err))
"#;
    let o = fetch_command(GET, url, out).output()
        .context("Python 3 is needed to run Neutron: install it with your distribution's package manager")?;
    if !o.status.success() {
        let why = String::from_utf8_lossy(&o.stderr).trim().lines().last().unwrap_or("").to_string();
        return Err(anyhow!("could not download {url}: {why}"));
    }
    Ok(())
}

/// The system's python3 with the AppImage's environment removed: inside Collider's AppImage,
/// PYTHONHOME points into the image and the system python3 died at startup ("<no Python frame>",
/// Ubuntu 26.04 VM, 2026-10-27).
fn fetch_command(script: &str, url: &str, out: &std::path::Path) -> Command {
    let mut cmd = clean_command_for("python3");
    cmd.args(["-c", script, url]).arg(out);
    cmd
}

/// The CLI to run setup with: `neutron` on PATH, else the CLI from the neutron repo's latest
/// GitHub release, downloaded to $XDG_DATA_HOME/neutron/bin/neutron and checked against that
/// release's SHA256SUMS. `neutron setup` then links it onto PATH.
///
/// The release's SHA256SUMS is fetched first, and a CLI already at that path with the listed
/// checksum is used as it is. Without that, "Install and continue" (setup again, after a first run
/// stopped on missing system packages, before setup linked the CLI onto PATH) downloaded the same
/// CLI a second time (Fedora 45 and Ubuntu 26.04 VMs, 2026-11-29).
fn bootstrap_cli() -> anyhow::Result<String> {
    let on_path = Command::new("sh").args(["-c", "command -v neutron"]).output()
        .map(|o| o.status.success()).unwrap_or(false);
    if on_path {
        return Ok("neutron".into());
    }
    let dir = crate::core::xdg::data_home().context("no HOME")?.join("neutron/bin");
    let dest = cli_from_release("https://github.com/Nico-LaFoucate/neutron/releases/latest/download", &dir)?;
    Ok(dest.to_string_lossy().into_owned())
}

/// `<dir>/neutron`, the CLI of the release at `base`: kept when it already has the checksum the
/// release's SHA256SUMS lists, else downloaded and checked.
fn cli_from_release(base: &str, dir: &std::path::Path) -> anyhow::Result<std::path::PathBuf> {
    std::fs::create_dir_all(dir)?;
    let sums = dir.join("SHA256SUMS.part");
    fetch(&format!("{base}/SHA256SUMS"), &sums)?;
    let want = cli_checksum(&std::fs::read_to_string(&sums)?)
        .context("the release lists no checksum for the CLI")?;
    let _ = std::fs::remove_file(&sums);
    let dest = dir.join("neutron");
    if sha256_of(&dest).as_deref() == Some(want.as_str()) {
        return Ok(dest);
    }
    let part = dir.join("neutron.part");
    fetch(&format!("{base}/neutron"), &part)?;
    if sha256_of(&part).as_deref() != Some(want.as_str()) {
        let _ = std::fs::remove_file(&part);
        return Err(anyhow!("the downloaded Neutron CLI failed its checksum"));
    }
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o755))?;
    std::fs::rename(&part, &dest)?;
    Ok(dest)
}

/// The CLI's checksum (lowercase hex) from a release's SHA256SUMS text.
fn cli_checksum(sums: &str) -> Option<String> {
    sums.lines()
        .filter_map(|l| l.split_once(char::is_whitespace))
        .find(|(_, n)| n.trim().trim_start_matches('*') == "neutron")
        .map(|(h, _)| h.to_lowercase())
}

/// sha256sum of a file, or None when it is missing or unreadable.
fn sha256_of(path: &std::path::Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let o = clean_command_for("sha256sum").arg(path).output().ok()?;
    if !o.status.success() {
        return None;
    }
    String::from_utf8_lossy(&o.stdout).split_whitespace().next().map(str::to_string)
}

/// What `neutron uninstall` would touch: the CLI answers `uninstall` without `--yes` with its plan
/// (and removes nothing). `prefixes` is every prefix Neutron knows, also the ones that are not in
/// Collider's own list, so the dialog can name each one.
pub fn uninstall_plan() -> anyhow::Result<Value> {
    let o = clean_command().args(["--json", "uninstall"]).output()
        .context("failed to spawn `neutron`")?;
    let v: Value = serde_json::from_slice(&o.stdout).context("neutron uninstall gave no plan")?;
    if v.get("prefixes").is_some_and(Value::is_array) {
        return Ok(v);
    }
    Err(anyhow!("{}", v.get("reason").and_then(|r| r.as_str()).unwrap_or("neutron uninstall gave no plan")))
}

/// Move `prefixes` (the ones the dialog listed) to the trash with `neutron prefix remove`, then
/// `neutron uninstall --yes`. Never `--delete-prefixes`, which erases them for good. A prefix that
/// cannot be moved (an app is open in it) stops everything before Neutron itself is touched.
/// `on_trashed` is told each prefix as it goes. The result is the CLI's plus `prefixes_trashed`;
/// `ok:false` with `failed` when some files stayed.
pub fn uninstall(prefixes: &[String], mut on_trashed: impl FnMut(&str)) -> anyhow::Result<Value> {
    let mut trashed: Vec<&str> = Vec::new();
    let stopped = |e: anyhow::Error, trashed: &[&str]| {
        let why = e.downcast_ref::<NeutronError>().map(|n| n.reason.clone()).unwrap_or_else(|| e.to_string());
        let moved = if trashed.is_empty() { String::new() } else { format!(" Already in the trash: {}.", trashed.join(", ")) };
        anyhow!("Neutron was not uninstalled: {why}{}{moved}", if why.ends_with('.') { "" } else { "." })
    };
    for p in prefixes {
        run_json(&["prefix", "remove", p])
            .map_err(|e| stopped(needs_prefix_commands(e, "remove"), &trashed))?;
        trashed.push(p);
        on_trashed(p);
    }
    let mut r = run_json_status(&["uninstall", "--yes"]).map_err(|e| stopped(e, &trashed))?;
    r["prefixes_trashed"] = serde_json::json!(trashed);
    Ok(r)
}

/// Every piece's version (`neutron --version`), for Preferences and bug reports.
pub fn version() -> anyhow::Result<Value> {
    run_json(&["--version"])
}

/// The desktop's display scale as the engine sees it (`neutron display`): `{scale, output,
/// source, dpi, windows_step, warning}`. Collider has no detection of its own (DECISIONS C4b).
pub fn display() -> anyhow::Result<Value> {
    run_json(&["display"])
}

/// Install a window-button icon set (a folder of close/min/max/restore .ico) into a prefix, or
/// turn custom icons off with `dir = None`.
pub fn caption_icons(prefix: &str, dir: Option<(&str, &str)>) -> anyhow::Result<Value> {
    match dir {
        Some((path, name)) => run_json(&["theme", "icons", "--prefix", prefix, "--from", path,
                                         "--name", name]),
        None => run_json(&["theme", "icons", "--prefix", prefix, "--off"]),
    }
}

/// Run `neutron --json --progress <args>` and stream its NDJSON events to `on_event`. Returns the
/// terminal `result` object.
fn run_stream(args: &[&str], on_event: impl FnMut(Value)) -> anyhow::Result<Value> {
    run_stream_with(&neutron_bin(), args, on_event)
}

fn run_stream_with(bin: &str, args: &[&str], mut on_event: impl FnMut(Value)) -> anyhow::Result<Value> {
    let mut cmd = clean_command_for(bin);
    cmd.arg("--json").arg("--progress").args(args);
    // stdout = the NDJSON stream; stderr = wineboot/child noise -> inherit, never parsed.
    cmd.stdout(Stdio::piped()).stderr(Stdio::inherit());

    let mut child = cmd.spawn().context("failed to spawn `neutron`")?;
    let stdout = child.stdout.take().context("neutron produced no stdout")?;

    let mut terminal: Option<Value> = None;
    let mut error_msg: Option<String> = None;
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
        // Bytes, not `lines()`: interleaved child output can be non-UTF-8 (Wine prints in the
        // Windows code page of the user's language), and `lines()` fails on it -- ending the read
        // and breaking the pipe under the child. Same fix as mudhut/mod.rs (Neutron#11).
        buf.clear();
        if reader.read_until(b'\n', &mut buf).context("reading neutron output")? == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buf);
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue; // interleaved child output — not ours to interpret
        };
        match v.get("event").and_then(|e| e.as_str()) {
            Some("result") => terminal = Some(v.clone()),
            Some("error") => {
                error_msg = Some(
                    v.get("reason").or_else(|| v.get("message"))
                        .and_then(|m| m.as_str()).unwrap_or("unknown error").to_string(),
                );
            }
            // A command that stops before it starts (e.g. a missing prerequisite) prints a plain
            // `{ok: false, reason}` object rather than a tagged event.
            None if v.get("ok") == Some(&Value::Bool(false)) => {
                if let Some(r) = v.get("reason").and_then(|m| m.as_str()) {
                    error_msg = Some(r.to_string());
                }
            }
            _ => {}
        }
        on_event(v);
    }

    let status = child.wait().context("waiting for neutron")?;
    if let Some(msg) = error_msg {
        return Err(anyhow!("{msg}"));
    }
    if !status.success() {
        // A failed run still ends with a result object naming what failed.
        if let Some(t) = &terminal {
            let failed: Vec<String> = t.get("steps").and_then(|s| s.as_array())
                .map(|steps| steps.iter()
                    .filter(|st| st.get("ok") == Some(&Value::Bool(false)))
                    .map(|st| format!("{}: {}",
                        st.get("step").and_then(|v| v.as_str()).unwrap_or("?"),
                        st.get("detail").and_then(|v| v.as_str()).unwrap_or("failed")))
                    .collect())
                .unwrap_or_default();
            if !failed.is_empty() {
                return Err(anyhow!("{}", failed.join("; ")));
            }
            if let Some(r) = t.get("reason").and_then(|v| v.as_str()) {
                return Err(anyhow!("{r}"));
            }
        }
        return Err(anyhow!("neutron {} exited with code {}", args.join(" "),
                           status.code().unwrap_or(-1)));
    }
    terminal.ok_or_else(|| anyhow!("neutron {} finished without a result", args.join(" ")))
}

/// Close ONE app cleanly, leaving every other app in the prefix running.
///
/// All seven apps share a single wine prefix, and closing/reopening apps mid-project is normal —
/// so a full-prefix teardown (wineserver is per-prefix, so `-k` takes down EVERYTHING) is the
/// wrong tool here. The engine kills only processes under this app's install directory, and when
/// the last app exits it sweeps Adobe's shared daemons itself.
///
/// This matters beyond tidiness: orphaned Adobe daemons accumulate across launches and wedge the
/// NEXT app (Lightroom deadlocks on ntdll's loader_section behind them). Collider used to only
/// `kill_group(pid)`, which left them behind.
pub fn teardown_app(app_id: &str, prefix: &str, force: bool) -> anyhow::Result<Value> {
    // `force` maps to the engine's --force, which SKIPS the graceful WM_CLOSE step.
    //
    // ⏱ That step waits up to --grace seconds (default 25) for the app to close itself and write
    // its preferences. Correct for a normal exit; wrong for a FORCE QUIT, where we have already
    // SIGTERMed the process group and are now waiting 25 s for a graceful close that can never
    // arrive. That is the "hangs on the quitting phase for too long" the user reported.
    //
    // The trade is the engine's own: --force means the app loses unsaved preferences. That is
    // precisely what the user asked for by choosing Force quit, and it is NOT applied to the
    // clean-exit path, which still gives the app its full grace period to save.
    //
    // Without `force` the app has closed by itself: --if-exited clears away only what it left, and
    // nothing when the user has opened it again in the meantime (the engine then refuses). A CLI that
    // does not know the option is asked the way it always was.
    let args = ["teardown", "--app", app_id, "--prefix", prefix];
    let with = |option: &'static str| [&args[..], &[option][..]].concat();
    if force {
        return run_json(&with("--force"));
    }
    match run_json(&with("--if-exited")) {
        Err(e) if e.to_string().contains("unrecognized arguments: --if-exited") => run_json(&args),
        r => r,
    }
}

fn pid_from(v: &Value) -> anyhow::Result<u32> {
    v.get("pid")
        .and_then(|p| p.as_u64())
        .map(|p| p as u32)
        .ok_or_else(|| anyhow!("neutron did not return a pid"))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::mudhut::tests::write_executable;
    use std::cell::RefCell;
    use std::path::PathBuf;

    thread_local! { static FAKE: RefCell<Option<String>> = const { RefCell::new(None) }; }

    pub(crate) fn fake_neutron_bin() -> String {
        FAKE.with(|f| f.borrow().clone()).unwrap_or_else(|| "/nonexistent/neutron".to_string())
    }

    /// A fake `neutron` for the current test thread: a /bin/sh script in its own folder (`$dir` in
    /// the script). Each run's arguments go to `<dir>/calls`, one run per line. Dropping it removes it.
    pub(crate) struct FakeNeutron {
        pub dir: PathBuf,
    }
    impl FakeNeutron {
        pub(crate) fn new(script: &str) -> Self {
            static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("collider-neutron-cli-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let bin = dir.join("neutron");
            write_executable(&bin, &format!(
                "#!/bin/sh\ndir='{}'\necho \"$*\" >> \"$dir/calls\"\n{script}\n", dir.display()));
            FAKE.with(|f| *f.borrow_mut() = Some(bin.to_string_lossy().into_owned()));
            Self { dir }
        }
        pub(crate) fn calls(&self) -> Vec<String> {
            std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default()
                .lines().map(str::to_string).collect()
        }
    }
    impl Drop for FakeNeutron {
        fn drop(&mut self) {
            FAKE.with(|f| *f.borrow_mut() = None);
            std::fs::remove_dir_all(&self.dir).ok();
        }
    }

    #[test]
    fn prefix_tool_runs_only_winecfg_or_regedit() {
        // The UI passes the tool name through; anything else never reaches the CLI.
        let err = prefix_tool("/nonexistent", "cmd").unwrap_err();
        assert!(err.to_string().contains("unknown prefix tool"), "{err}");
    }

    #[test]
    fn an_older_cli_without_prefix_create_asks_for_an_update() {
        let e = needs_prefix_commands(anyhow!("neutron: error: argument subcmd: invalid choice: 'create' (choose from list)"),
                                      "create");
        assert!(e.to_string().contains("needs a newer Neutron"), "{e}");
        let e = needs_prefix_commands(anyhow!("refused: Photoshop is open"), "remove");
        assert_eq!(e.to_string(), "refused: Photoshop is open");
    }

    /// Forget on a missing prefix: never a plain `prefix remove`, which would move a prefix that is back to the trash.
    /// A folder that is there again and an older CLI leave Neutron's list alone; any other refusal is an error.
    #[test]
    fn forget_asks_the_cli_only_for_a_missing_prefix() {
        let cli = FakeNeutron::new(r#"case "$*" in
*"/p/gone") echo '{"ok":true,"missing":true,"record_removed":true}' ;;
*"/p/back") echo '{"ok":false,"missing":false,"reason":"the folder is there again"}'; exit 2 ;;
*"/p/open") echo '{"ok":false,"missing":true,"reason":"programs from it are still running"}'; exit 3 ;;
*"/p/old") echo 'neutron: error: unrecognized arguments: --if-missing' >&2; exit 2 ;;
*"/p/older") echo "neutron prefix: error: argument subcmd: invalid choice: 'remove'" >&2; exit 2 ;;
esac"#);
        assert!(prefix_forget("/p/gone").unwrap());
        for p in ["/p/back", "/p/old", "/p/older"] {
            assert!(!prefix_forget(p).unwrap(), "{p}");
        }
        assert!(prefix_forget("/p/open").unwrap_err().to_string().contains("still running"));
        assert!(cli.calls().iter().all(|c| c.starts_with("--json prefix remove --if-missing --yes /p/")), "{:?}", cli.calls());
    }

    /// Close all: never --force, and a refusal comes back with the apps that are still open.
    #[test]
    fn close_everything_never_forces_and_hands_a_refusal_on() {
        let cli = FakeNeutron::new(r#"case "$*" in
"--json teardown --prefix /p/A") echo '{"ok":true,"torn_down":true,"killed":3}' ;;
"--json teardown --prefix /p/open") echo '{"ok":false,"still_alive":["AfterFX.exe"],"reason":"AfterFX.exe is still open."}'; exit 3 ;;
*) exit 9 ;;
esac"#);
        assert_eq!(prefix_close("/p/A").unwrap()["ok"], true);
        let open = prefix_close("/p/open").unwrap();
        assert_eq!((open["ok"].as_bool(), open["still_alive"][0].as_str()), (Some(false), Some("AfterFX.exe")));
        assert_eq!(cli.calls(), ["--json teardown --prefix /p/A", "--json teardown --prefix /p/open"]);
    }

    /// A fake `neutron` that answers like the CLI: `uninstall` without --yes is refused with the plan,
    /// `prefix remove /p/open` is refused, everything else works.
    fn fake_uninstaller(uninstalled: &str) -> FakeNeutron {
        FakeNeutron::new(&format!(r#"case "$*" in
"--json uninstall") echo '{{"ok":false,"reason":"pass --yes to uninstall","remove":["/x"],"prefixes":["/p/A","/p/B"]}}'; exit 1 ;;
"--json prefix remove /p/open") echo '{{"ok":false,"reason":"close what is open in this prefix first: Photoshop.exe"}}'; exit 3 ;;
"--json prefix remove "*) echo '{{"ok":true}}' ;;
"--json uninstall --yes") {uninstalled} ;;
*) exit 9 ;;
esac"#))
    }

    /// Every prefix the CLI knows is in the plan, whatever Collider's own list holds, and asking
    /// removes nothing.
    #[test]
    fn the_uninstall_plan_lists_every_prefix_the_cli_knows() {
        let cli = fake_uninstaller("exit 9");
        assert_eq!(uninstall_plan().unwrap()["prefixes"], serde_json::json!(["/p/A", "/p/B"]));
        assert_eq!(cli.calls(), ["--json uninstall"]);
        // Mud Hut is working: a refusal without a plan is its reason.
        drop(cli);
        let _cli = FakeNeutron::new(r#"echo '{"ok":false,"reason":"Mud Hut is working in /p/A."}'; exit 3"#);
        assert_eq!(uninstall_plan().unwrap_err().to_string(), "Mud Hut is working in /p/A.");
    }

    #[test]
    fn uninstall_moves_the_shown_prefixes_to_the_trash_and_never_deletes_them() {
        let cli = fake_uninstaller(r#"echo '{"ok":true,"removed":7,"failed":[],"prefixes_not_removed":[]}'"#);
        let mut gone = Vec::new();
        let r = uninstall(&["/p/A".into(), "/p/B".into()], |p| gone.push(p.to_string())).unwrap();
        assert_eq!(cli.calls(), ["--json prefix remove /p/A", "--json prefix remove /p/B", "--json uninstall --yes"]);
        assert_eq!(gone, ["/p/A", "/p/B"]);
        assert_eq!(r["prefixes_trashed"], serde_json::json!(["/p/A", "/p/B"]));
    }

    #[test]
    fn a_prefix_that_cannot_be_moved_stops_the_uninstall_before_anything_else_goes() {
        let cli = fake_uninstaller("exit 9");
        let e = uninstall(&["/p/A".into(), "/p/open".into(), "/p/B".into()], |_| {}).unwrap_err().to_string();
        assert_eq!(cli.calls(), ["--json prefix remove /p/A", "--json prefix remove /p/open"]);
        assert!(e.contains("not uninstalled") && e.contains("Photoshop.exe"), "{e}");
        assert!(e.contains("/p/A") && !e.contains("/p/B"), "names what already is in the trash: {e}");
    }

    #[test]
    fn an_uninstall_that_left_files_returns_them() {
        let cli = fake_uninstaller(r#"echo '{"ok":false,"removed":6,"failed":["/x: Permission denied"]}'; exit 1"#);
        let r = uninstall(&[], |_| {}).expect("a partly finished uninstall is an answer, not a failure");
        assert_eq!(r["failed"][0], "/x: Permission denied");
        assert_eq!(cli.calls(), ["--json uninstall --yes"]);
    }

    #[test]
    fn the_cli_is_downloaded_once_and_reused_while_the_release_is_the_same() {
        // Fedora 45 + Ubuntu 26.04 VMs (2026-11-29): "Install and continue" downloaded the CLI again.
        let tmp = std::env::temp_dir().join(format!("collider-cli-once-{}", std::process::id()));
        let (rel, dir) = (tmp.join("release"), tmp.join("bin"));
        std::fs::create_dir_all(&rel).unwrap();
        let publish = |body: &[u8]| {
            std::fs::write(rel.join("neutron"), body).unwrap();
            let sum = sha256_of(&rel.join("neutron")).unwrap();
            std::fs::write(rel.join("SHA256SUMS"), format!("{sum}  neutron\n")).unwrap();
        };
        let base = format!("file://{}", rel.display());
        publish(b"cli one");
        let dest = cli_from_release(&base, &dir).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"cli one");
        // The second run only reads SHA256SUMS: with the CLI gone from the release it still works.
        std::fs::remove_file(rel.join("neutron")).unwrap();
        assert_eq!(cli_from_release(&base, &dir).unwrap(), dest);
        // A new release (another checksum) is downloaded.
        publish(b"cli two");
        cli_from_release(&base, &dir).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"cli two");
        // A CLI that does not match is replaced, and a download that does not match is refused.
        std::fs::write(&dest, b"tampered").unwrap();
        cli_from_release(&base, &dir).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"cli two");
        std::fs::write(rel.join("SHA256SUMS"), format!("{}  neutron\n", "0".repeat(64))).unwrap();
        std::fs::remove_file(&dest).unwrap();
        let err = cli_from_release(&base, &dir).unwrap_err();
        assert!(err.to_string().contains("failed its checksum"), "{err}");
        assert_eq!(cli_checksum("ABC  *neutron\ndef  mudhut\n").as_deref(), Some("abc"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn fetch_downloads_without_curl_and_names_a_failure() {
        let dir = std::env::temp_dir().join(format!("collider-fetch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src");
        std::fs::write(&src, b"neutron cli").unwrap();
        let out = dir.join("out");
        fetch(&format!("file://{}", src.display()), &out).unwrap();
        assert_eq!(std::fs::read(&out).unwrap(), b"neutron cli");
        let err = fetch(&format!("file://{}", dir.join("missing").display()), &dir.join("out2")).unwrap_err();
        assert!(err.to_string().starts_with("could not download file://"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fetch_runs_python_without_the_appimage_environment() {
        let cmd = fetch_command("pass", "file:///x", std::path::Path::new("/tmp/y"));
        let removed: Vec<_> = cmd.get_envs().filter(|(_, v)| v.is_none()).map(|(k, _)| k.to_owned()).collect();
        for var in ["PYTHONHOME", "PYTHONPATH", "LD_LIBRARY_PATH"] {
            assert!(removed.iter().any(|k| k == var), "{var} must not reach the system python3");
        }
    }

    /// A fake `neutron` whose stdout carries a line in Windows code page 850, as Wine prints it on
    /// a French system (Neutron#11). The stream must skip it and still reach the `result`.
    #[test]
    fn run_stream_survives_non_utf8_child_output() {
        let dir = std::env::temp_dir().join(format!("collider-fake-neutron-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("neutron");
        // Written by a child process: see `write_executable` for the ETXTBSY race it avoids.
        write_executable(
            &fake,
            "#!/bin/sh\n\
             echo '{\"event\":\"progress\",\"step\":\"wineboot\"}'\n\
             printf 'reg\\377: le syst\\212me n'\"'\"'a pas pu trouver la valeur\\r\\n'\n\
             echo '{\"event\":\"result\",\"ok\":true}'\n",
        );

        let mut seen = Vec::new();
        let r = run_stream_with(fake.to_str().unwrap(), &["prefix", "provision"], |v| {
            seen.push(v["event"].as_str().unwrap_or("").to_string())
        });
        std::fs::remove_dir_all(&dir).ok();
        let result = r.expect("run_stream must not fail on a non-UTF-8 line");
        assert_eq!(result["ok"], true);
        assert_eq!(seen, ["progress", "result"]);
    }
}
