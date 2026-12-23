// core/settings.rs
//
// Persisted Collider settings ($XDG_CONFIG_HOME/collider/config.json, see core/xdg.rs). Loaded at the
// start of a launch and editable from the Preferences tab. Designed to grow:
// the neutron path, export-folder persistence, GPU mode, etc. land here later.
//
// Robustness contract: load() NEVER panics — a missing or corrupt file yields
// defaults, so a bad config can never wedge the app.
//
// One bad value must not cost the user every other setting. load() reads the file field by field
// (parse_lenient): a field with the wrong JSON type, or a value this version does not know, falls
// back to ITS default and every other field loads. A whole-file serde parse used to fail on one
// bad field ("theme": 5) and return all defaults, and the first-run import of the CLI's prefixes
// (prefixes::import_from_cli, run by working_prefix on every start) then saved those defaults
// over the file: theme, icon set and prefix list gone. A NEW FIELD NEEDS NOTHING EXTRA here: the
// loader tries each key of the file against the struct itself, so a new field is type-checked like
// the others; add it to `sanitize` only if it has a fixed set of allowed values.
//
// A file that is not a JSON object at all (truncated, hand-edited into invalid JSON) is never
// written over: save() first keeps it aside as config.json.broken-<date> (keep_aside).
//
// Keys this struct no longer has are ignored on load (serde's default; do NOT add
// `deny_unknown_fields`). Collider 0.1.0 wrote `home_window_fix`, `home_window_y` and
// `settings_migration` for the Premiere home-screen position setting, removed in 0.1.1;
// a config that still carries them must load with every other setting intact, or the
// fallback to defaults would forget the user's prefixes. The test below holds that.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    /// "auto" => detect the display scale; "manual" => use `scale_value`.
    pub scale_mode: String,
    /// The manual display-scale override (used only when scale_mode == "manual").
    pub scale_value: Option<f64>,

    /// Window-decoration color theme: a built-in preset id ("dark" | "light") or
    /// "custom". Drives the .reg written into the prefix on launch (core/theme.rs +
    /// core/decoration.rs). Default "dark" (the Neutron default chrome).
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Custom color overrides (Control Panel color key -> "R G B"), used only when
    /// theme == "custom". Missing keys fall back to the Dark preset.
    #[serde(default)]
    pub custom_colors: Option<BTreeMap<String, String>>,

    /// Window-button (caption) icon set: "none" (Wine's default glyphs), a bundled set
    /// id ("macos" | "win11" | "minimal" | "adobe-flat"), or "custom" (imported). Drives
    /// HKCU\Software\Neutron\Caption + the per-button .ico files copied into the prefix
    /// on launch (core/caption_icons.rs + core/decoration.rs). Default "none".
    #[serde(default = "default_button_icon_set")]
    pub button_icon_set: String,

    /// Known wine prefixes. Collider is explicitly multi-prefix (kickoff brief: "app library,
    /// profiles, prefix registry"; README: run multiple Adobe versions side by side, import an
    /// existing prefix) — a real setup here already has four. Empty on first run; populated by
    /// discovery, by the user adding one, or by a Mud Hut install.
    #[serde(default)]
    pub prefixes: Vec<PrefixEntry>,

    /// Path of the selected entry. Collider passes this EXPLICITLY on every engine call, so the
    /// CLI's own DEFAULT_PREFIX never applies to the GUI — "it needs to launch whatever prefix
    /// you point it at". None = nothing chosen yet, which is what triggers first-run setup.
    #[serde(default)]
    pub selected_prefix: Option<String>,

    /// Ask Mud Hut which Adobe app updates exist: about 45 s after Collider starts, then on a
    /// 30-minute tick that lets Mud Hut's own cache contact Adobe at most once a day. Only while
    /// Collider is open; nothing is ever installed without the user choosing to. Default on
    /// (DECISIONS C70).
    #[serde(default = "default_true")]
    pub adobe_update_check: bool,

    /// Let Mud Hut keep a backup copy of the app before it updates it, so a failed update is put
    /// back automatically. Off passes `--no-snapshot` (the copy can cost disk space where the
    /// filesystem cannot share it). Default on (DECISIONS C70).
    #[serde(default = "default_true")]
    pub adobe_update_snapshot: bool,

    /// UI language id ("en", "zh-CN", ...). None (the default) follows the desktop's language;
    /// an explicit value is what the user chose under Preferences → Language. Stored here with the
    /// rest of Collider's settings instead of the webview's localStorage.
    #[serde(default)]
    pub language: Option<String>,

    /// Collider's own look (Preferences → Appearance), not the apps' window decoration above:
    /// "very-dark" | "dark" | "light". Default "very-dark".
    #[serde(default = "default_app_theme")]
    pub app_theme: String,
    /// Collider's accent colour: "lavender" | "blue" | "teal" | "green" | "orange" |
    /// "pink" | "slate". Default "lavender" ("ae" is its old name).
    #[serde(default = "default_app_accent")]
    pub app_accent: String,
}

/// One registered prefix. `name` is the user's label — the path alone is a poor identifier
/// when several prefixes are differently named holdovers (`.premiere2025` predates the suite).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrefixEntry {
    pub name: String,
    pub path: String,
}

fn default_theme() -> String { "dark".into() }
fn default_app_theme() -> String { "very-dark".into() }
fn default_app_accent() -> String { "lavender".into() }
fn default_button_icon_set() -> String { "none".into() }
fn default_true() -> bool { true }

impl Default for Settings {
    fn default() -> Self {
        Self {
            scale_mode: "auto".into(),
            scale_value: None,
            theme: default_theme(),
            custom_colors: None,
            button_icon_set: default_button_icon_set(),
            prefixes: Vec::new(),
            selected_prefix: None,
            adobe_update_check: true,
            adobe_update_snapshot: true,
            language: None,
            app_theme: default_app_theme(),
            app_accent: default_app_accent(),
        }
    }
}

/// The settings folder as the Preferences page shows it ("~/.config/collider"; a custom
/// XDG_CONFIG_HOME shows its own path). The page used to say ~/.config/collider unconditionally.
pub fn location() -> Option<String> {
    let dir = crate::core::xdg::collider_config_dir()?;
    Some(tilde(&dir, std::env::var_os("HOME").map(PathBuf::from).as_deref()))
}

fn tilde(dir: &std::path::Path, home: Option<&std::path::Path>) -> String {
    match home.and_then(|h| dir.strip_prefix(h).ok()) {
        Some(rest) if !rest.as_os_str().is_empty() => format!("~/{}", rest.display()),
        _ => dir.display().to_string(),
    }
}

fn config_path() -> Option<PathBuf> {
    Some(crate::core::xdg::collider_config_dir()?.join("config.json"))
}

/// Load settings; defaults if the file is absent or unreadable/corrupt (never panics).
pub fn load() -> Settings {
    let Some(p) = config_path() else { return Settings::default() };
    match std::fs::read_to_string(&p) {
        Ok(s) => parse(&s),
        Err(_) => Settings::default(),
    }
}

/// The stored JSON as Settings: per field, see parse_lenient. Defaults if it is not a JSON object.
fn parse(json: &str) -> Settings {
    let (settings, fell_back) = match serde_json::from_str::<serde_json::Value>(json) {
        Ok(v) => parse_lenient(&v),
        Err(e) => (Settings::default(), vec![format!("the whole file ({e})")]),
    };
    for what in &fell_back {
        eprintln!("[collider] settings: {what} in config.json is not valid; using the default");
    }
    settings
}

/// Settings from a parsed config, one field at a time. Returns the settings and the fields that
/// fell back to their default (for the log).
///
/// Every key of the file is tried against the struct on its own, on top of what has been accepted
/// so far (starting from the defaults): a key whose value serde refuses keeps its default, and the
/// others are unaffected. Keys the struct does not have are ignored, as serde always did. Nested
/// values get the same treatment one level down (`repair_nested`): one bad prefix entry or color
/// does not cost the rest of the list.
fn parse_lenient(v: &serde_json::Value) -> (Settings, Vec<String>) {
    let mut fell_back = Vec::new();
    let Some(obj) = v.as_object() else {
        return (Settings::default(), vec!["the whole file (not a JSON object)".into()]);
    };
    let mut settings = match serde_json::from_value::<Settings>(v.clone()) {
        Ok(s) => s, // the normal case: nothing to repair
        Err(_) => {
            let mut accepted = serde_json::to_value(Settings::default()).unwrap_or_default();
            for (k, val) in obj {
                let mut candidate = accepted.clone();
                candidate[k] = repair_nested(k, val, &mut fell_back);
                if serde_json::from_value::<Settings>(candidate.clone()).is_ok() {
                    accepted = candidate;
                } else {
                    fell_back.push(format!("\"{k}\""));
                }
            }
            serde_json::from_value(accepted).unwrap_or_default()
        }
    };
    sanitize(&mut settings, &mut fell_back);
    (settings, fell_back)
}

/// The per-entry fallback for the fields that hold lists: keep the entries that are valid instead
/// of losing the whole field to one bad entry.
fn repair_nested(key: &str, val: &serde_json::Value, fell_back: &mut Vec<String>) -> serde_json::Value {
    use serde_json::Value;
    match (key, val) {
        ("prefixes", Value::Array(items)) => Value::Array(
            items
                .iter()
                .filter_map(|item| {
                    if serde_json::from_value::<PrefixEntry>(item.clone()).is_ok() {
                        return Some(item.clone());
                    }
                    // An entry is its path; a bad label gets the name Collider would suggest.
                    let path = item.get("path").and_then(Value::as_str);
                    fell_back.push(match path {
                        Some(p) => format!("the name of prefix {p}"),
                        None => "a prefix entry without a path".into(),
                    });
                    let path = path?;
                    Some(serde_json::json!({
                        "name": crate::core::prefixes::suggest_name(path),
                        "path": path,
                    }))
                })
                .collect(),
        ),
        ("custom_colors", Value::Object(map)) => Value::Object(
            map.iter()
                .filter(|(c, v)| {
                    let ok = v.is_string();
                    if !ok {
                        fell_back.push(format!("custom color {c}"));
                    }
                    ok
                })
                .map(|(c, v)| (c.clone(), v.clone()))
                .collect(),
        ),
        _ => val.clone(),
    }
}

/// Values of the right type that this version does not know fall back to the field's default:
/// an unknown theme would silently apply the engine default anyway, and an unknown icon set makes
/// every launch fail to install the window buttons.
fn sanitize(s: &mut Settings, fell_back: &mut Vec<String>) {
    let d = Settings::default();
    if !matches!(s.scale_mode.as_str(), "auto" | "manual") {
        fell_back.push(format!("\"scale_mode\" value {:?}", s.scale_mode));
        s.scale_mode = d.scale_mode;
    }
    if let Some(v) = s.scale_value {
        if !(v.is_finite() && v > 0.0) {
            fell_back.push(format!("\"scale_value\" value {v}"));
            s.scale_value = d.scale_value;
        }
    }
    if !matches!(s.theme.as_str(), "dark" | "light" | "custom") {
        fell_back.push(format!("\"theme\" value {:?}", s.theme));
        s.theme = d.theme;
    }
    if !matches!(s.app_theme.as_str(), "very-dark" | "dark" | "light") {
        fell_back.push(format!("\"app_theme\" value {:?}", s.app_theme));
        s.app_theme = d.app_theme;
    }
    if !matches!(s.app_accent.as_str(), "lavender" | "ae" | "blue" | "teal" | "green" | "orange" | "pink" | "slate") {
        fell_back.push(format!("\"app_accent\" value {:?}", s.app_accent));
        s.app_accent = d.app_accent;
    }
    let set = s.button_icon_set.as_str();
    if set != "custom" && !crate::core::caption_icons::SET_IDS.contains(&set) {
        fell_back.push(format!("\"button_icon_set\" value {:?}", s.button_icon_set));
        s.button_icon_set = d.button_icon_set;
    }
}

/// Persist settings, creating the settings folder if needed.
pub fn save(s: &Settings) -> std::io::Result<()> {
    let Some(p) = config_path() else {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "no HOME directory"));
    };
    save_to(&p, s)
}

fn save_to(p: &std::path::Path, s: &Settings) -> std::io::Result<()> {
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_string_pretty(s)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    // Atomic: the new settings go to config.json.tmp in the same folder and are synced to disk,
    // then renamed over config.json. A crash or a full disk mid-write can no longer leave a
    // truncated config.json (std::fs::write truncated the file first, then wrote); on any write
    // error the old file is untouched and the error is returned.
    let tmp = tmp_path(p);
    if let Err(e) = write_synced(&tmp, json.as_bytes()) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    let kept = match keep_aside(p) {
        Ok(k) => k,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    };
    if let Some(kept) = kept {
        eprintln!("[collider] settings: {} could not be read as settings; kept it as {} \
                   and wrote a new one", p.display(), kept.display());
    }
    if let Err(e) = std::fs::rename(&tmp, p) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    // The rename itself reaches the disk with the folder's metadata; best effort.
    if let Some(dir) = p.parent() {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

/// config.json -> config.json.tmp (same folder, so the rename never crosses filesystems).
fn tmp_path(p: &std::path::Path) -> PathBuf {
    let mut name = p.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".tmp");
    p.with_file_name(name)
}

fn write_synced(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut f = std::fs::File::create(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Before a save: a config file that is not a JSON object (invalid JSON, a truncated write, the
/// wrong shape) is renamed to config.json.broken-<local date and time>, so the user's file is
/// never written over. Ok(None) when there is nothing to keep (no file, empty, or a JSON object:
/// a readable object was loaded field by field, so the save carries what it held).
fn keep_aside(p: &std::path::Path) -> std::io::Result<Option<PathBuf>> {
    let bytes = match std::fs::read(p) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    if matches!(serde_json::from_slice::<serde_json::Value>(&bytes), Ok(serde_json::Value::Object(_))) {
        return Ok(None);
    }
    let base = format!("{}.broken-{}", p.display(), local_stamp());
    let mut kept = PathBuf::from(&base);
    let mut n = 2;
    while kept.exists() {
        kept = PathBuf::from(format!("{base}-{n}"));
        n += 1;
    }
    std::fs::rename(p, &kept)?;
    Ok(Some(kept))
}

/// "2026-12-15-213045" in local time (for the kept-aside file name).
fn local_stamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as libc::time_t)
        .unwrap_or(0);
    // SAFETY: localtime_r writes only into `tm`, which outlives the call.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    if unsafe { libc::localtime_r(&now, &mut tm) }.is_null() {
        return now.to_string();
    }
    format!("{:04}-{:02}-{:02}-{:02}{:02}{:02}",
            tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec)
}

/// Apply a save from the Preferences tab onto the stored settings.
///
/// The page sends the fields it owns. It used to send an explicit list, and `set_settings` wrote
/// the whole struct, so any setting missing from that list (every new one, until someone
/// remembered the list) was reset to its default the moment the user touched any preference.
/// Merging onto what is stored makes an omitted field keep its value instead.
///
/// `prefixes` and `selected_prefix` belong to the prefix registry (core/prefixes.rs), never to
/// Preferences: a page's copy of them can be stale, so they are ignored here.
pub fn merge_patch(stored: &Settings, patch: &serde_json::Value) -> Result<Settings, String> {
    let mut base = serde_json::to_value(stored).map_err(|e| e.to_string())?;
    let (Some(b), Some(p)) = (base.as_object_mut(), patch.as_object()) else {
        return Err("settings must be a JSON object".into());
    };
    for (k, v) in p {
        if k == "prefixes" || k == "selected_prefix" {
            continue;
        }
        b.insert(k.clone(), v.clone());
    }
    serde_json::from_value(base).map_err(|e| format!("invalid settings: {e}"))
}

/// The display scale to pass to the engine: the manual override when set, else None, and
/// `neutron launch` detects the desktop's scale itself (the one detector, DECISIONS C4b).
pub fn effective_scale() -> Option<f64> {
    let s = load();
    if s.scale_mode == "manual" {
        if let Some(v) = s.scale_value {
            if v > 0.0 {
                return Some(v);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn location_shows_home_as_tilde() {
        let home = std::path::Path::new("/home/u");
        assert_eq!(tilde(std::path::Path::new("/home/u/.config/collider"), Some(home)), "~/.config/collider");
        assert_eq!(tilde(std::path::Path::new("/srv/cfg/collider"), Some(home)), "/srv/cfg/collider");
        assert_eq!(tilde(std::path::Path::new("/home/user2/collider"), Some(home)), "/home/user2/collider");
    }

    // A config written by Collider 0.1.0, which still had the Premiere home-screen position
    // setting. Its keys are gone from Settings; the file must still load as the user's settings,
    // not fall back to defaults (which would drop the registered prefixes).
    const CONFIG_0_1_0: &str = r#"{
  "scale_mode": "manual",
  "scale_value": 1.75,
  "home_window_fix": true,
  "home_window_y": 82,
  "settings_migration": 2,
  "theme": "light",
  "custom_colors": null,
  "button_icon_set": "win11",
  "prefixes": [
    { "name": "Adobe 2025", "path": "/data/prefixes/adobe-2025" }
  ],
  "selected_prefix": "/data/prefixes/adobe-2025"
}"#;

    #[test]
    fn config_with_removed_home_screen_keys_loads() {
        let s: Settings = serde_json::from_str(CONFIG_0_1_0)
            .expect("a 0.1.0 config with the removed home-screen keys must deserialize");
        assert_eq!(s.scale_mode, "manual");
        assert_eq!(s.scale_value, Some(1.75));
        assert_eq!(s.theme, "light");
        assert_eq!(s.button_icon_set, "win11");
        assert_eq!(s.prefixes.len(), 1);
        assert_eq!(s.prefixes[0].name, "Adobe 2025");
        assert_eq!(s.selected_prefix.as_deref(), Some("/data/prefixes/adobe-2025"));

        // A config from before the Adobe update settings gets their defaults (both on).
        assert!(s.adobe_update_check);
        assert!(s.adobe_update_snapshot);

        // A config from before the language setting follows the system language (None).
        assert_eq!(s.language, None);

        // load() goes through parse(), which must keep the same settings rather than defaults.
        let p = parse(CONFIG_0_1_0);
        assert_eq!(p.prefixes.len(), 1);
        assert_eq!(p.theme, "light");

        // Saving writes the current keys only, so the old ones drop out of the file.
        let out = serde_json::to_string(&s).unwrap();
        for gone in ["home_window_fix", "home_window_y", "settings_migration"] {
            assert!(!out.contains(gone), "{gone} should not be written any more");
        }
    }

    /// The Preferences save trap: a save that does not mention a setting must keep it, not
    /// reset it to its default.
    #[test]
    fn a_preferences_save_keeps_what_it_does_not_mention() {
        let stored = parse(CONFIG_0_1_0);
        let patch = serde_json::json!({ "theme": "dark" });
        let s = merge_patch(&stored, &patch).unwrap();
        assert_eq!(s.theme, "dark", "the field it sent changes");
        assert_eq!(s.button_icon_set, "win11", "a field it left out keeps its stored value");
        assert_eq!(s.scale_mode, "manual");
        assert_eq!(s.scale_value, Some(1.75));
        assert_eq!(s.prefixes.len(), 1);
    }

    /// The page's copy of the registry can be stale (a prefix added since it loaded settings), so
    /// a save never writes it, empty or not.
    #[test]
    fn a_preferences_save_never_touches_the_prefix_registry() {
        let stored = parse(CONFIG_0_1_0);
        for patch in [
            serde_json::json!({ "prefixes": [], "selected_prefix": null }),
            serde_json::json!({ "prefixes": [{ "name": "Old", "path": "/old" }], "selected_prefix": "/old" }),
        ] {
            let s = merge_patch(&stored, &patch).unwrap();
            assert_eq!(s.prefixes.len(), 1);
            assert_eq!(s.prefixes[0].path, "/data/prefixes/adobe-2025");
            assert_eq!(s.selected_prefix.as_deref(), Some("/data/prefixes/adobe-2025"));
        }
    }

    /// The update settings are the first ones added since the trap was fixed: turning one off
    /// must survive a later save of an unrelated preference.
    #[test]
    fn update_settings_survive_an_unrelated_save() {
        let stored = merge_patch(&parse(CONFIG_0_1_0),
                                 &serde_json::json!({ "adobe_update_snapshot": false })).unwrap();
        assert!(!stored.adobe_update_snapshot);
        let s = merge_patch(&stored, &serde_json::json!({ "theme": "dark", "scale_mode": "auto" })).unwrap();
        assert!(!s.adobe_update_snapshot, "an unrelated save must not reset it to on");
        assert!(s.adobe_update_check);
    }

    /// The language choice is saved with the other preferences, survives later saves of
    /// unrelated fields, and can be cleared back to "follow the system language".
    #[test]
    fn language_setting_survives_an_unrelated_save_and_can_be_cleared() {
        let stored = merge_patch(&parse(CONFIG_0_1_0), &serde_json::json!({ "language": "zh-CN" })).unwrap();
        assert_eq!(stored.language.as_deref(), Some("zh-CN"));
        let s = merge_patch(&stored, &serde_json::json!({ "theme": "dark" })).unwrap();
        assert_eq!(s.language.as_deref(), Some("zh-CN"), "an unrelated save must keep the language");
        let cleared = merge_patch(&s, &serde_json::json!({ "language": null })).unwrap();
        assert_eq!(cleared.language, None, "null returns to following the system language");
        assert!(merge_patch(&s, &serde_json::json!({ "language": 42 })).is_err());
    }

    #[test]
    fn a_save_with_a_wrong_type_is_refused() {
        let stored = parse(CONFIG_0_1_0);
        assert!(merge_patch(&stored, &serde_json::json!({ "scale_value": "big" })).is_err());
        assert!(merge_patch(&stored, &serde_json::json!(["not", "an", "object"])).is_err());
    }

    // ---- one bad value must not cost the other settings -------------------------------------

    /// A config as the current version writes it, every field set away from its default.
    const CONFIG_FULL: &str = r#"{
  "scale_mode": "manual",
  "scale_value": 1.75,
  "theme": "custom",
  "custom_colors": {
    "ActiveTitle": "10 20 30",
    "Window": "40 50 60"
  },
  "button_icon_set": "win11",
  "prefixes": [
    {
      "name": "Adobe 2025",
      "path": "/data/prefixes/adobe-2025"
    },
    {
      "name": "Programs",
      "path": "/data/prefixes/programs"
    }
  ],
  "selected_prefix": "/data/prefixes/programs",
  "adobe_update_check": false,
  "adobe_update_snapshot": false,
  "language": "zh-CN",
  "app_theme": "light",
  "app_accent": "teal"
}"#;

    fn full() -> serde_json::Value { serde_json::from_str(CONFIG_FULL).unwrap() }

    /// Every field of the loaded settings except `skip` equals the full config's.
    fn assert_others_kept(s: &Settings, skip: &str) {
        let got = serde_json::to_value(s).unwrap();
        let want = full();
        for (k, v) in want.as_object().unwrap() {
            if k != skip {
                assert_eq!(&got[k], v, "{k} must keep its value when only {skip} is bad");
            }
        }
    }

    #[test]
    fn a_valid_file_round_trips_unchanged() {
        let (s, fell_back) = parse_lenient(&full());
        assert!(fell_back.is_empty(), "{fell_back:?}");
        assert_eq!(serde_json::to_value(&s).unwrap(), full());
        // and through the text path load() uses, byte for byte as save() writes it
        assert_eq!(serde_json::to_string_pretty(&parse(CONFIG_FULL)).unwrap(), CONFIG_FULL);
    }

    /// Each field given a value of the wrong JSON type falls back to its own default and keeps
    /// every other field. This is the bug: "theme": 5 used to reset the whole file.
    #[test]
    fn each_field_with_a_wrong_type_keeps_the_others() {
        let d = serde_json::to_value(Settings::default()).unwrap();
        let fields: Vec<String> = full().as_object().unwrap().keys().cloned().collect();
        assert_eq!(fields.len(), d.as_object().unwrap().len(), "the test covers every field");
        for field in &fields {
            for bad in [serde_json::json!(5), serde_json::json!("x"), serde_json::json!([1]),
                        serde_json::json!({ "a": 1 }), serde_json::json!(true)] {
                let mut v = full();
                if v[field] == bad { continue; }
                v[field] = bad.clone();
                let (s, _) = parse_lenient(&v);
                let got = serde_json::to_value(&s).unwrap();
                // A value that happens to be the right type is kept; anything else is the default.
                let accepted = serde_json::from_value::<Settings>({
                    let mut one = d.clone();
                    one[field] = bad.clone();
                    one
                }).is_ok();
                if field == "custom_colors" && bad.is_object() {
                    // a map whose only color is bad keeps the (empty) map, not the bad color
                    assert_eq!(got[field], serde_json::json!({}));
                } else if !accepted {
                    assert_eq!(got[field], d[field], "{field} = {bad} must fall back to its default");
                }
                assert_others_kept(&s, field);
            }
        }
    }

    /// The language setting (PR #7) gets the same fallback with no code of its own: a wrong type
    /// is None (follow the desktop's language) and every other setting loads. An id this version
    /// has no locale for is kept: the page's resolveLocale() already falls back to the desktop's
    /// language for it, and a newer Collider's choice survives a run of this one.
    #[test]
    fn language_with_a_wrong_type_follows_the_system_and_keeps_the_others() {
        for bad in [serde_json::json!(42), serde_json::json!(["zh-CN"]), serde_json::json!({ "id": "zh-CN" })] {
            let mut v = full();
            v["language"] = bad.clone();
            let (s, fell_back) = parse_lenient(&v);
            assert_eq!(s.language, None, "language = {bad}");
            assert_eq!(fell_back, ["\"language\""]);
            assert_others_kept(&s, "language");
        }
        let mut v = full();
        v["language"] = "ja".into();
        assert_eq!(parse_lenient(&v).0.language.as_deref(), Some("ja"));
    }

    #[test]
    fn null_for_a_field_that_cannot_be_null_falls_back() {
        let mut v = full();
        v["theme"] = serde_json::Value::Null;
        v["adobe_update_check"] = serde_json::Value::Null;
        let (s, fell_back) = parse_lenient(&v);
        assert_eq!(s.theme, "dark");
        assert!(s.adobe_update_check);
        assert_eq!(s.prefixes.len(), 2);
        assert_eq!(fell_back.len(), 2, "{fell_back:?}");
    }

    #[test]
    fn unknown_values_fall_back_to_the_fields_default() {
        for (field, bad, default) in [
            ("theme", serde_json::json!("purple"), serde_json::json!("dark")),
            ("button_icon_set", serde_json::json!("aqua"), serde_json::json!("none")),
            ("app_theme", serde_json::json!("purple"), serde_json::json!("very-dark")),
            ("app_accent", serde_json::json!("beige"), serde_json::json!("lavender")),
            ("scale_mode", serde_json::json!("sometimes"), serde_json::json!("auto")),
            ("scale_value", serde_json::json!(-2.0), serde_json::Value::Null),
            ("scale_value", serde_json::json!(0), serde_json::Value::Null),
        ] {
            let mut v = full();
            v[field] = bad.clone();
            let (s, fell_back) = parse_lenient(&v);
            assert_eq!(serde_json::to_value(&s).unwrap()[field], default, "{field} = {bad}");
            assert_eq!(fell_back.len(), 1, "{fell_back:?}");
            assert_others_kept(&s, field);
        }
        // The values the app offers all load as they are.
        for theme in ["dark", "light", "custom"] {
            let mut v = full();
            v["theme"] = theme.into();
            assert_eq!(parse_lenient(&v).0.theme, theme);
        }
        for set in crate::core::caption_icons::SET_IDS.iter().chain(["custom"].iter()) {
            let mut v = full();
            v["button_icon_set"] = (*set).into();
            assert_eq!(parse_lenient(&v).0.button_icon_set, *set);
        }
    }

    /// One bad prefix entry or color keeps the rest of its list.
    #[test]
    fn a_bad_entry_in_a_list_keeps_the_rest() {
        let mut v = full();
        v["prefixes"] = serde_json::json!([
            { "name": "Adobe 2025", "path": "/data/prefixes/adobe-2025" },
            { "name": 7, "path": "/data/prefixes/.programs" },
            { "name": "no path" },
            "not an entry",
        ]);
        v["custom_colors"] = serde_json::json!({ "ActiveTitle": "10 20 30", "Window": 5 });
        let (s, fell_back) = parse_lenient(&v);
        let paths: Vec<&str> = s.prefixes.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["/data/prefixes/adobe-2025", "/data/prefixes/.programs"]);
        assert_eq!(s.prefixes[0].name, "Adobe 2025");
        assert_eq!(s.prefixes[1].name, "programs", "a bad label gets the suggested name");
        let colors = s.custom_colors.unwrap();
        assert_eq!(colors.len(), 1);
        assert_eq!(colors["ActiveTitle"], "10 20 30");
        assert_eq!(s.theme, "custom");
        assert_eq!(s.selected_prefix.as_deref(), Some("/data/prefixes/programs"));
        assert_eq!(fell_back.len(), 4, "{fell_back:?}");
    }

    /// Unknown keys behave as before: ignored on load (with or without a bad field next to them)
    /// and not written back.
    #[test]
    fn unknown_keys_are_still_ignored() {
        let mut v = full();
        v["from_the_future"] = serde_json::json!({ "x": 1 });
        let (s, fell_back) = parse_lenient(&v);
        assert!(fell_back.is_empty());
        assert_others_kept(&s, "from_the_future");
        v["theme"] = 5.into();
        let (s, _) = parse_lenient(&v);
        assert_others_kept(&s, "theme");
        assert!(!serde_json::to_string(&s).unwrap().contains("from_the_future"));
    }

    #[test]
    fn a_file_that_is_not_an_object_gives_defaults() {
        for bad in ["[1, 2]", "\"dark\"", "5", "null", "{ \"theme\": \"light\", ", ""] {
            let s = parse(bad);
            assert_eq!(serde_json::to_value(&s).unwrap(),
                       serde_json::to_value(Settings::default()).unwrap(), "{bad:?}");
        }
    }

    // ---- never save over a file that could not be read ----------------------------------------

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join(format!("collider-settings-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn kept_files(dir: &std::path::Path) -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(dir).unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("config.json.broken-"))
            .collect();
        v.sort();
        v
    }

    #[test]
    fn invalid_json_is_kept_aside_before_a_save() {
        let dir = scratch("broken");
        let p = dir.join("config.json");
        let broken = "{\n  \"theme\": \"light\",\n  \"prefixes\": [ { \"name\": \"A\", \"pa";
        std::fs::write(&p, broken).unwrap();
        // load() of it gives defaults, then the first-run import saves: the old file must survive.
        let s = parse(&std::fs::read_to_string(&p).unwrap());
        save_to(&p, &s).unwrap();
        let kept = kept_files(&dir);
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(std::fs::read_to_string(&kept[0]).unwrap(), broken, "kept byte for byte");
        let name = kept[0].file_name().unwrap().to_string_lossy().into_owned();
        let stamp = name.trim_start_matches("config.json.broken-");
        assert_eq!(stamp.len(), "2026-12-15-213045".len(), "{name}");
        assert!(stamp.chars().all(|c| c.is_ascii_digit() || c == '-'), "{name}");
        // the new file is a valid config
        let new: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert!(new.is_object());
        // a second broken file in the same second gets its own name, not written over
        std::fs::write(&p, "not json").unwrap();
        save_to(&p, &s).unwrap();
        std::fs::write(&p, "[]").unwrap();
        save_to(&p, &s).unwrap();
        assert_eq!(kept_files(&dir).len(), 3);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A save that cannot write leaves the old file byte-identical and returns the error; nothing
    /// is left behind. (config.json.tmp made a directory: creating the temp file fails, the same
    /// point a full disk or a read-only folder fails.)
    #[test]
    fn a_failed_write_leaves_the_old_file_untouched() {
        let dir = scratch("atomic-fail");
        let p = dir.join("config.json");
        std::fs::write(&p, CONFIG_FULL).unwrap();
        std::fs::create_dir(dir.join("config.json.tmp")).unwrap();
        assert!(save_to(&p, &Settings::default()).is_err(), "the error is returned");
        assert_eq!(std::fs::read_to_string(&p).unwrap(), CONFIG_FULL, "old file byte-identical");
        // the same for a broken old file: it is neither replaced nor moved aside
        std::fs::write(&p, "{ broken").unwrap();
        assert!(save_to(&p, &Settings::default()).is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{ broken");
        assert!(kept_files(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A normal save goes through config.json.tmp and leaves only config.json, which reads back
    /// as the same settings.
    #[test]
    fn an_atomic_save_round_trips_and_leaves_no_temp_file() {
        let dir = scratch("atomic-ok");
        let p = dir.join("config.json");
        std::fs::write(&p, "{\"theme\": \"light\"}").unwrap(); // an older, shorter file
        let s = parse(CONFIG_FULL);
        save_to(&p, &s).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), CONFIG_FULL);
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["config.json"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_readable_or_missing_file_is_saved_in_place() {
        let dir = scratch("inplace");
        let p = dir.join("config.json");
        save_to(&p, &Settings::default()).unwrap(); // no file yet
        let mut v = full();
        v["theme"] = 5.into(); // valid JSON, one bad field: loaded field by field, saved in place
        std::fs::write(&p, v.to_string()).unwrap();
        let s = parse(&std::fs::read_to_string(&p).unwrap());
        save_to(&p, &s).unwrap();
        std::fs::write(&p, "  \n").unwrap(); // empty: nothing to keep
        save_to(&p, &s).unwrap();
        assert!(kept_files(&dir).is_empty());
        let back = parse(&std::fs::read_to_string(&p).unwrap());
        assert_eq!(back.prefixes.len(), 2);
        assert_eq!(back.theme, "dark");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
