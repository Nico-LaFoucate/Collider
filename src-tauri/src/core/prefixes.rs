// core/prefixes.rs
//
// The prefix registry: which wine prefixes Collider knows about, and which one is selected.
//
// Why a registry and not a single path. Collider used to hardcode "~/.premiere2025",
// which meant that on anyone else's machine it opened against a nonexistent prefix and rendered
// an empty library with no way to fix it. But one settable path is still the wrong shape — the
// documented scope is multi-prefix (kickoff brief: "app library, profiles, prefix registry";
// README: "run multiple Adobe versions side by side", "import from existing Proton prefix"), and
// a real setup already has several. `.premiere2025` in particular is a holdover from before the
// project covered the whole suite, so prefixes carry USER-CHOSEN NAMES; the path is not the label.
//
// Collider passes the selected path EXPLICITLY on every engine call, so Neutron's own
// DEFAULT_PREFIX never applies to the GUI and we don't have to change the CLI's behaviour.

use serde::Serialize;
use std::path::{Path, PathBuf};

use crate::core::settings::{self, PrefixEntry};

/// Where a brand-new prefix should go. Namespaced so sibling prefixes (side-by-side versions,
/// imports) have somewhere obvious to live, and so it doesn't collide with an existing ~/Adobe.
///
/// ⚠️ NOT `~/Neutron` -- that was the default until 2026-09-14 and it is a trap. The name differs
/// from the engine's own directory only by case, so `~/Neutron` (prefixes) sits next to `~/neutron`
/// (the source tree on a dev box) and to `~/.local/share/neutron` (the shipped runtime): confusing
/// to read, and an outright collision on a case-insensitive filesystem. Operator, 2026-09-14:
/// "we would have two folders with the same name except one is the actual shipped runtime and the
/// other is the prefix directory". `-Prefixes` says what it holds and cannot collide.
pub fn default_new_prefix_path() -> String {
    home().map(|h| h.join("Neutron-Prefixes/Adobe").to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// A wine prefix is identified by drive_c. Cheap, local, and the same test the engine uses
/// (`resolve_prefix` returns None without it) — so this never disagrees with the CLI.
pub fn is_prefix(path: &Path) -> bool {
    path.join("drive_c").is_dir()
}

/// Adobe applications installed in a prefix. Counted from the filesystem rather than via
/// `neutron apps` because this renders a LIST — several prefixes at once, on every open — and
/// a CLI round-trip each would make the tab sluggish. The Apps view still uses the engine as
/// the authority for what is actually launchable.
fn app_names(path: &Path) -> Vec<String> {
    let dir = path.join("drive_c/Program Files/Adobe");
    let Ok(rd) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut out: Vec<String> = rd
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().into_string().ok())
        // "Common" is Adobe's shared-components directory, not an application.
        .filter(|n| n != "Common" && n != "Common Files")
        .collect();
    out.sort();
    out
}

#[derive(Debug, Clone, Serialize)]
pub struct PrefixView {
    pub name: String,
    pub path: String,
    pub valid: bool,
    pub selected: bool,
    pub apps: Vec<String>,
}

/// The registry as the UI should render it. Validity is re-checked on every call so a prefix
/// that was deleted or unmounted shows as broken instead of silently failing at launch.
pub fn list() -> Vec<PrefixView> {
    let s = settings::load();
    s.prefixes
        .iter()
        .map(|e| {
            let p = PathBuf::from(&e.path);
            PrefixView {
                name: e.name.clone(),
                path: e.path.clone(),
                valid: is_prefix(&p),
                selected: s.selected_prefix.as_deref() == Some(e.path.as_str()),
                apps: app_names(&p),
            }
        })
        .collect()
}

/// Prefixes present on disk that aren't registered yet, and that actually contain Adobe apps.
///
/// Scans only places a prefix plausibly lives — $HOME's immediate children, ~/Neutron-Prefixes,
/// ~/Neutron (the pre-2026-09-14 default, kept so existing installs are not orphaned), and the
/// XDG data dir beside the runtimes. Deliberately NOT a deep filesystem walk: $HOME can be huge,
/// and a slow scan on every tab open would be worse than missing an exotic location the user can
/// still add by hand.
///
/// ⚠️ Requires at least one Adobe app. A bare drive_c test is far too loose: this machine has 12
/// wine prefixes under $HOME and only 5 hold Adobe installs — the rest are `.wine`, a games
/// prefix, and throwaway test prefixes. Suggesting those as somewhere to launch Photoshop from
/// is worse than suggesting nothing. Anything unusual can still be added by hand.
pub fn discover() -> Vec<String> {
    let Some(h) = home() else { return Vec::new() };
    let known: Vec<String> = settings::load().prefixes.into_iter().map(|e| e.path).collect();

    // ⚠️ `Neutron-Prefixes` is the current default; `Neutron` is kept because it WAS the default
    // until 2026-09-14 and existing installs have prefixes there. Dropping it would orphan them --
    // discovery is the only thing standing between a user and "no wine prefix found".
    let mut roots = vec![
        h.clone(),
        h.join("Neutron-Prefixes"),
        h.join("Neutron"),
    ];
    roots.extend(crate::core::xdg::data_home().map(|d| d.join("neutron/prefixes")));
    roots.retain(|r| r.is_dir());

    let mut found = Vec::new();
    for root in roots {
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        for e in rd.filter_map(Result::ok) {
            let p = e.path();
            if !p.is_dir() || !is_prefix(&p) || app_names(&p).is_empty() {
                continue;
            }
            let s = p.to_string_lossy().into_owned();
            if !known.contains(&s) && !found.contains(&s) {
                found.push(s);
            }
        }
    }
    found.sort();
    found
}

/// A reasonable label for a newly discovered/added prefix: the directory name, minus a leading
/// dot so `.premiere2025` reads as "premiere2025" rather than looking like a hidden file.
pub fn suggest_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().trim_start_matches('.').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| path.to_string())
}

/// Register the prefixes the Neutron CLI already knows about — once, and only when Collider
/// itself knows none.
///
/// A first setup creates a prefix (for example ~/Neutron-Prefixes/Programs) and records it with
/// the Neutron CLI. Collider keeps a separate registry that starts empty, and `discover()`
/// deliberately reports only prefixes holding ADOBE apps — so right after a setup the user saw
/// the empty-setup page while a perfectly good prefix sat on disk. The CLI is the source of truth
/// for what exists (`neutron prefix list`, through `neutron::prefix_list`); taking its list on
/// first run only means a prefix the user later removed from Collider (its registry is no longer
/// empty) is never put back.
///
/// Returns the paths it registered (empty when it had nothing to do, or when the CLI is not
/// available yet).
pub fn import_from_cli() -> Vec<String> {
    if !settings::load().prefixes.is_empty() {
        return Vec::new();
    }
    let Ok(list) = crate::neutron::prefix_list() else { return Vec::new() };
    let mut added = Vec::new();
    for path in importable(&list, unfinished().as_deref()) {
        if add(&path, None).is_ok() {
            added.push(path);              // `add` selects the first one when nothing is selected
        }
    }
    added
}

/// The CLI's prefixes that can be opened. Left out: one that is gone, and one whose setup stopped
/// partway (`unfinished`, or no registry: Wine never got to the end). The CLI records a prefix when
/// it starts on it, so its list alone does not say that a prefix is finished.
fn importable(list: &serde_json::Value, unfinished: Option<&str>) -> Vec<String> {
    cli_prefix_paths(list)
        .into_iter()
        .filter(|p| is_prefix(Path::new(p)) && Path::new(p).join("system.reg").is_file()
                    && !unfinished.is_some_and(|u| same_folder(p, u)))
        .collect()
}

/// The same path, or the same folder by another path (a symlinked home).
fn same_folder(a: &str, b: &str) -> bool {
    a == b || matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// The note of a prefix Collider is setting up: its path, written before the work starts and removed
/// when it is done. When Collider closes in between, the CLI stops at its next step, and this is
/// how the next start knows.
fn unfinished_note() -> Option<PathBuf> {
    crate::core::xdg::collider_config_dir().map(|d| d.join("unfinished-prefix"))
}

fn unfinished_in(note: &Path) -> Option<String> {
    let p = std::fs::read_to_string(note).ok()?;
    is_prefix(Path::new(&p)).then_some(p)
}

/// The prefix for other programs whose setup stopped partway, while it is still there.
pub fn unfinished() -> Option<String> {
    unfinished_in(&unfinished_note()?)
}

/// `path` was provisioned to the end: when it is the noted one, it is finished now.
pub fn provisioned(path: &str) {
    if let Some(note) = unfinished_note() {
        provisioned_in(&note, path);
    }
}

fn provisioned_in(note: &Path, path: &str) {
    if unfinished_in(note).is_some_and(|u| same_folder(&u, path)) {
        let _ = std::fs::remove_file(note);
    }
}

/// First run: a new, empty prefix for other Windows programs, or the rest of the setup of one that
/// stopped partway. The result carries the prefix's path.
pub fn create_programs(on_event: impl FnMut(serde_json::Value)) -> anyhow::Result<serde_json::Value> {
    let note = unfinished_note().ok_or_else(|| anyhow::anyhow!("no HOME"))?;
    create_programs_with(&note, on_event)
}

fn create_programs_with(note: &Path, on_event: impl FnMut(serde_json::Value)) -> anyhow::Result<serde_json::Value> {
    let path = match unfinished_in(note) {
        Some(p) => p,
        None => crate::neutron::programs_prefix_target()?
            .get("prefix").and_then(|p| p.as_str()).map(str::to_string)
            .ok_or_else(|| anyhow::anyhow!("`neutron prefix create` named no folder"))?,
    };
    let noted = note.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(note, &path));
    if let Err(e) = noted {
        eprintln!("[collider] could not note the unfinished prefix: {e}");
    }
    // `prefix create` takes a new folder; once Wine has made a registry there it is `provision`'s.
    let mut v = if Path::new(&path).join("system.reg").is_file() {
        crate::neutron::provision_stream(&path, on_event)?
    } else {
        crate::neutron::create_prefix_stream(&path, on_event)?
    };
    if v.get("prefix").and_then(|p| p.as_str()).is_none() {
        v["prefix"] = path.into();
    }
    let _ = std::fs::remove_file(note);
    Ok(v)
}

/// The paths in `neutron --json prefix list` (the CLI's `{"ok": true, "prefixes": [{path, ...}]}`).
fn cli_prefix_paths(list: &serde_json::Value) -> Vec<String> {
    list.get("prefixes")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| p.get("path").and_then(serde_json::Value::as_str))
        .map(str::to_string)
        .collect()
}

fn save(mut f: impl FnMut(&mut settings::Settings)) -> Result<(), String> {
    let mut s = settings::load();
    f(&mut s);
    settings::save(&s).map_err(|e| e.to_string())
}

/// The absolute path of a prefix folder the user typed. No shell sees it, so `~/x` would be a folder
/// named "~" in the current one: a leading `~` is HOME here, and anything that is not a full path is
/// refused with a message to show.
pub fn normalize_path(typed: &str) -> Result<String, String> {
    normalize(typed, home().as_deref())
}

fn normalize(typed: &str, home: Option<&Path>) -> Result<String, String> {
    // A folder chosen in the dialog exists: its name is taken as it is.
    if Path::new(typed).is_absolute() && Path::new(typed).is_dir() {
        return Ok(typed.to_string());
    }
    let p = typed.trim();
    if p.is_empty() {
        return Err("Enter the folder for the prefix first.".into());
    }
    let full = match (p.strip_prefix('~'), home) {
        (Some(""), Some(h)) => h.to_path_buf(),
        (Some(rest), Some(h)) if rest.starts_with('/') => h.join(rest.trim_start_matches('/')),
        _ => PathBuf::from(p),
    };
    if !full.is_absolute() {
        return Err(format!("Enter the full path of the folder, starting with / or ~/ (not {p})."));
    }
    Ok(full.to_string_lossy().into_owned())
}

/// The path an install into the folder the user typed goes by: absolute, and for a registered prefix
/// the one it is registered with, also when it was typed through a link or with a slash at the end.
/// The page locks a prefix by that path while something works in it.
pub fn install_target(typed: &str) -> Result<String, String> {
    Ok(as_registered(normalize_path(typed)?, &settings::load().prefixes))
}

fn as_registered(path: String, known: &[PrefixEntry]) -> String {
    let bare = |p: &str| p.trim_end_matches('/').to_string();
    known.iter().find(|e| bare(&e.path) == bare(&path))
        .or_else(|| known.iter().find(|e| same_folder(&e.path, &path)))
        .map_or(path, |e| e.path.clone())
}

/// Register a prefix. Idempotent on path; selects it if nothing is selected yet, so adding your
/// first prefix doesn't then require a second click to use it. Returns the path as registered
/// (`normalize_path`), which is the one to use from then on.
pub fn add(path: &str, name: Option<&str>) -> Result<String, String> {
    let path = normalize_path(path)?;
    let path = path.as_str();
    if !is_prefix(Path::new(path)) {
        return Err(format!("not a wine prefix (no drive_c): {path}"));
    }
    save(|s| register(s, path, name))?;
    Ok(path.to_string())
}

/// A prefix that is already registered keeps the name the user gave it unless `name` is a new one.
fn register(s: &mut settings::Settings, path: &str, name: Option<&str>) {
    if let Some(e) = s.prefixes.iter_mut().find(|e| e.path == path) {
        if let Some(n) = name {
            e.name = n.to_string();
        }
    } else {
        let name = name.map(str::to_string).unwrap_or_else(|| suggest_name(path));
        s.prefixes.push(PrefixEntry { name, path: path.to_string() });
    }
    if s.selected_prefix.is_none() {
        s.selected_prefix = Some(path.to_string());
    }
}

/// Forget a prefix. Removes the registry entry ONLY — never touches the prefix on disk, which
/// may hold a 119 GB Adobe install. If it was selected, fall back to the first remaining entry.
pub fn remove(path: &str) -> Result<(), String> {
    save(|s| {
        s.prefixes.retain(|e| e.path != path);
        if s.selected_prefix.as_deref() == Some(path) {
            s.selected_prefix = s.prefixes.first().map(|e| e.path.clone());
        }
    })
}

pub fn rename(path: &str, name: &str) -> Result<(), String> {
    save(|s| {
        if let Some(e) = s.prefixes.iter_mut().find(|e| e.path == path) {
            e.name = name.to_string();
        }
    })
}

pub fn select(path: &str) -> Result<(), String> {
    save(|s| s.selected_prefix = Some(path.to_string()))
}

/// The prefix the UI should work in: the selected entry if it's still valid, else the first
/// valid registered one. None means first-run setup — there is nothing usable to open.
pub fn selected() -> Option<String> {
    let s = settings::load();
    let valid = |p: &String| is_prefix(Path::new(p));
    s.selected_prefix
        .filter(|p| valid(p))
        .or_else(|| s.prefixes.iter().map(|e| e.path.clone()).find(valid))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_prefix_path_is_made_absolute_or_refused() {
        let home = Path::new("/home/u");
        let n = |p: &str| normalize(p, Some(home));
        assert_eq!(n("~/Neutron-Prefixes/Adobe").unwrap(), "/home/u/Neutron-Prefixes/Adobe");
        assert_eq!(n("  ~/My Prefix \n").unwrap(), "/home/u/My Prefix");
        assert_eq!(n("~").unwrap(), "/home/u");
        assert_eq!(n("/mnt/big/Adobe 2026").unwrap(), "/mnt/big/Adobe 2026");
        for bad in ["", "   ", "rel/x", "./x", "~other/x", "$HOME/x"] {
            assert!(n(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(n("rel/x").unwrap_err().contains("rel/x"), "the message names what was typed");
        assert!(normalize("~/x", None).is_err(), "no HOME: never a folder named ~");
    }

    /// A folder chosen in the dialog keeps its exact name, a trailing space included.
    #[test]
    fn an_existing_folder_is_taken_as_it_is() {
        let dir = std::env::temp_dir().join(format!("collider-prefix {} ", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.to_string_lossy().into_owned();
        assert_eq!(normalize(&p, None).unwrap(), p);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_typed_another_way_goes_by_its_registered_path() {
        let dir = std::env::temp_dir().join(format!("collider-target-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("real")).unwrap();
        std::os::unix::fs::symlink(dir.join("real"), dir.join("link")).unwrap();
        let at = |p: &str| dir.join(p).to_string_lossy().into_owned();
        let entry = |p: String| PrefixEntry { name: "x".into(), path: p };
        let known = [entry(at("real")), entry("/mnt/gone/Adobe".into())];
        assert_eq!(as_registered(at("link"), &known), at("real"));
        assert_eq!(as_registered("/mnt/gone/Adobe/".into(), &known), "/mnt/gone/Adobe");
        assert_eq!(as_registered(at("new"), &known), at("new"));
        // Registered both ways: the one that was asked for.
        let both = [entry(at("real")), entry(at("link"))];
        assert_eq!(as_registered(at("link"), &both), at("link"));
        assert!(install_target("rel/x").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Every Mud Hut install registers its target again: that must not undo the user's name for it.
    #[test]
    fn registering_a_known_prefix_again_keeps_its_name() {
        let mut s = settings::Settings::default();
        register(&mut s, "/mnt/big/Adobe", None);
        assert_eq!((s.prefixes[0].name.as_str(), s.selected_prefix.as_deref()), ("Adobe", Some("/mnt/big/Adobe")));
        register(&mut s, "/mnt/big/Adobe", Some("Client work"));
        register(&mut s, "/mnt/big/Adobe", None);
        assert_eq!(s.prefixes.len(), 1);
        assert_eq!(s.prefixes[0].name, "Client work");
    }

    /// Not a prefix, so nothing is written to the settings; the message shows the expanded path.
    #[test]
    fn adding_a_tilde_path_looks_at_the_expanded_one() {
        let e = add("~/collider-no-such-prefix", None).unwrap_err();
        let want = home().unwrap().join("collider-no-such-prefix");
        assert!(e.ends_with(&want.to_string_lossy().into_owned()), "{e}");
    }

    #[test]
    fn cli_prefix_list_paths_come_from_the_cli_payload() {
        let list = serde_json::json!({
            "ok": true,
            "prefixes": [
                { "path": "/p/one", "valid": true, "recorded": true, "menu_entries": 2, "mudhut_busy": false },
                { "path": "/p/two", "valid": false, "recorded": false, "menu_entries": 0, "mudhut_busy": false },
                { "valid": true }
            ]
        });
        assert_eq!(cli_prefix_paths(&list), vec!["/p/one".to_string(), "/p/two".to_string()]);
        assert!(cli_prefix_paths(&serde_json::json!({ "ok": true })).is_empty());
        assert!(cli_prefix_paths(&serde_json::json!({ "ok": true, "prefixes": null })).is_empty());
    }

    use crate::neutron::tests::FakeNeutron;

    /// `prefix create` in the fake makes the folder, reports its first step, and then either stops
    /// there (as the CLI does when Collider closes) or, once `<dir>/go` exists, finishes.
    fn fake_create() -> FakeNeutron {
        FakeNeutron::new(
            r#"p="$dir/Programs"
case "$*" in
  *"create --dry-run") [ -e "$p" ] && p="$dir/Programs-2"; echo "{\"ok\":true,\"prefix\":\"$p\"}";;
  *"prefix create "*|*"prefix provision "*)
    for last; do :; done
    mkdir -p "$last/drive_c"; echo '{"event":"progress","pct":38}'
    [ -e "$dir/go" ] || { : > "$last/system.reg"; exit 0; }
    echo "{\"event\":\"result\",\"ok\":true}";;
esac"#)
    }

    #[test]
    fn a_prefix_whose_setup_stopped_is_finished_and_not_opened() {
        let cli = fake_create();
        let note = cli.dir.join("cfg/unfinished-prefix");
        let made = cli.dir.join("Programs").to_string_lossy().into_owned();
        assert!(create_programs_with(&note, |_| {}).is_err());
        assert_eq!(unfinished_in(&note).as_deref(), Some(made.as_str()));
        // The CLI lists it, but the next start does not take it for a good one.
        let other = cli.dir.join("Adobe");
        std::fs::create_dir_all(other.join("drive_c")).unwrap();
        std::fs::write(other.join("system.reg"), "").unwrap();
        let other = other.to_string_lossy().into_owned();
        let list = serde_json::json!({ "prefixes": [{ "path": made }, { "path": other }] });
        assert_eq!(importable(&list, unfinished_in(&note).as_deref()), [other.clone()]);
        // Setting one up again finishes that one instead of making a second.
        std::fs::write(cli.dir.join("go"), "").unwrap();
        let v = create_programs_with(&note, |_| {}).unwrap();
        assert_eq!(v["prefix"], made);
        assert!(cli.calls().last().unwrap().ends_with(&format!("prefix provision {made}")), "{:?}", cli.calls());
        assert_eq!(unfinished_in(&note), None);
        assert_eq!(importable(&list, None), [made, other]);
    }

    #[test]
    fn provisioning_the_unfinished_prefix_finishes_it() {
        // The user opened it with "Choose existing" and clicked Provision on the Prefixes tab.
        let cli = fake_create();
        let note = cli.dir.join("cfg/unfinished-prefix");
        assert!(create_programs_with(&note, |_| {}).is_err());
        provisioned_in(&note, &cli.dir.join("Adobe").to_string_lossy());
        assert!(unfinished_in(&note).is_some(), "another prefix");
        std::os::unix::fs::symlink(&cli.dir, cli.dir.join("link")).unwrap();
        provisioned_in(&note, &cli.dir.join("link/Programs").to_string_lossy());
        assert_eq!(unfinished_in(&note), None);
    }

    #[test]
    fn a_prefix_wine_never_finished_is_not_opened() {
        let cli = fake_create();
        let half = cli.dir.join("half");
        std::fs::create_dir_all(half.join("drive_c")).unwrap();
        assert!(importable(&serde_json::json!({ "prefixes": [{ "path": half }] }), None).is_empty());
    }
}
