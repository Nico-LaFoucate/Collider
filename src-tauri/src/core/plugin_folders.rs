// core/plugin_folders.rs
//
// Plugins tab: importing a FOLDER. `neutron plugins install` takes plugin files, packages (.zxp, .ccx),
// installers, and a folder only when it holds effect plugins (.aex, .prm, .8bf, .aip): a plugin's own
// folder (Element 3D, Trapcode) is copied whole. Two kinds of folder people download don't fit that:
//
//   - an UNPACKED extension panel: a folder with CSXS/manifest.xml (Flow, Motion Bro, most panels shared as
//     a zip of the folder). On Windows it is copied into Common Files\Adobe\CEP\extensions by hand and
//     PlayerDebugMode turned on ("Add Keys.reg"). Neutron's .zxp path checks META-INF/signatures.xml and
//     refuses an extension whose signed files were edited, which these folders almost always are.
//   - a download folder holding SEVERAL things: a few extension folders, .zxp packages, scripts, a plugin.
//
// `expand` says what a picked or dropped folder holds, so the panel can send each part on its way: an
// extension folder to `install_cep_folder` here, everything else to `neutron plugins install` as before.
// Installers (.exe/.msi) inside a folder are never run on their own: they are listed as skipped, and the
// user can pick one by hand.

use std::path::{Path, PathBuf};
use serde_json::{json, Value};
use gio::prelude::*;

/// Files Neutron places by type (its PLUGIN_TYPES, minus installers).
const NEUTRON_FILES: &[&str] = &["aex", "prm", "8bf", "8li", "8ba", "8bi", "8be", "8bx", "8by", "8bs", "aip",
                                 "jsx", "jsxbin", "zxp", "ccx"];
/// What makes a folder an effect plugin's own folder for Neutron (`_plugin_kind`).
const EFFECT_FILES: &[&str] = &["aex", "prm", "8bf", "8li", "aip"];
const INSTALLERS: &[&str] = &["exe", "msi"];

fn ext_is(p: &Path, list: &[&str]) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| list.iter().any(|x| e.eq_ignore_ascii_case(x)))
}

fn is_cep(dir: &Path) -> bool {
    dir.join("CSXS").join("manifest.xml").is_file()
}

/// Entries of `dir`, sorted, without hidden ones and macOS' zip leftovers.
fn entries(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let n = e.file_name();
            let n = n.to_string_lossy();
            !n.starts_with('.') && n != "__MACOSX"
        })
        .map(|e| e.path())
        .collect();
    v.sort();
    v
}

/// An effect plugin file somewhere in `dir`, at most `depth` folders down.
fn has_effect(dir: &Path, depth: u32) -> bool {
    entries(dir).iter().any(|p| if p.is_dir() { depth > 0 && has_effect(p, depth - 1) } else { ext_is(p, EFFECT_FILES) })
}

/// An extension folder or a package somewhere in `dir`, at most `depth` folders down.
fn has_panels(dir: &Path, depth: u32) -> bool {
    entries(dir).iter().any(|p| {
        if p.is_dir() { is_cep(p) || (depth > 0 && has_panels(p, depth - 1)) } else { ext_is(p, &["zxp", "ccx"]) }
    })
}

/// Walk `dir` (up to `depth` folders down) collecting what to install.
fn collect(dir: &Path, depth: u32, items: &mut Vec<Value>, skipped: &mut Vec<String>) {
    for p in entries(dir) {
        let s = p.display().to_string();
        if p.is_dir() {
            if is_cep(&p) {
                items.push(json!({"path": s, "how": "cep"}));
            } else if ext_is(&p, &["vst3"]) || (has_effect(&p, 3) && !has_panels(&p, 2)) {
                // A VST3 bundle, or one effect plugin's own folder: Neutron copies it whole.
                items.push(json!({"path": s, "how": "neutron"}));
            } else if depth > 0 {
                collect(&p, depth - 1, items, skipped);
            }
        } else if ext_is(&p, NEUTRON_FILES) {
            items.push(json!({"path": s, "how": "neutron"}));
        } else if ext_is(&p, INSTALLERS) {
            skipped.push(s);
        }
    }
}

/// What a picked or dropped path holds: `{items: [{path, how: "cep"|"neutron"}], skipped: [installer paths]}`.
/// A file, an extension folder or one plugin's folder is one item; any other folder is looked through,
/// three levels down. A folder with nothing recognisable goes to Neutron as it is, so its reason is shown.
pub fn expand(path: &str) -> Value {
    let p = Path::new(path.trim_end_matches('/'));
    if !p.is_dir() {
        return json!({"items": [{"path": path, "how": "neutron"}], "skipped": []});
    }
    if is_cep(p) {
        return json!({"items": [{"path": p.display().to_string(), "how": "cep"}], "skipped": []});
    }
    if ext_is(p, &["vst3"]) || (has_effect(p, 3) && !has_panels(p, 3)) {
        return json!({"items": [{"path": p.display().to_string(), "how": "neutron"}], "skipped": []});
    }
    let (mut items, mut skipped) = (Vec::new(), Vec::new());
    collect(p, 3, &mut items, &mut skipped);
    if items.is_empty() && skipped.is_empty() {
        items.push(json!({"path": p.display().to_string(), "how": "neutron"}));
    }
    json!({"items": items, "skipped": skipped})
}

/// One attribute of the manifest's root element, `ExtensionBundleId="…"` or with single quotes.
fn attr(manifest: &str, key: &str) -> Option<String> {
    let rest = &manifest[manifest.find(key)? + key.len()..];
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    let q = rest.chars().next().filter(|c| *c == '"' || *c == '\'')?;
    Some(rest[1..].split(q).next()?.trim().to_string())
}

fn copy_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        let (from, to) = (e.path(), dst.join(e.file_name()));
        let ft = e.file_type()?;
        if ft.is_dir() {
            copy_recursive(&from, &to)?;
        } else if ft.is_symlink() {
            // A link inside a download points into the user's files; copy what it points at.
            if from.is_dir() { copy_recursive(&from, &to)?; } else { std::fs::copy(&from, &to)?; }
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// The CSXS versions with PlayerDebugMode=1 in the prefix's user.reg.
fn debug_mode_versions(prefix: &Path) -> Vec<u32> {
    let reg = std::fs::read_to_string(prefix.join("user.reg")).unwrap_or_default();
    let mut out = Vec::new();
    let mut current: Option<u32> = None;
    for line in reg.lines() {
        if let Some(k) = line.strip_prefix('[') {
            current = k.split(']').next()
                .and_then(|k| k.strip_prefix("Software\\\\Adobe\\\\CSXS."))
                .and_then(|v| v.parse().ok());
        } else if line.trim() == "\"PlayerDebugMode\"=\"1\"" {
            if let Some(v) = current { out.push(v); }
        }
    }
    out
}

/// CSXS versions the Adobe apps Neutron runs use (CEP 9 in 2019 up to CEP 12 today, with room).
const CSXS: std::ops::RangeInclusive<u32> = 9..=13;

/// Turn on PlayerDebugMode for every CSXS version, so CEP loads an extension whose signature doesn't
/// match. Skipped when the prefix already has it, so wine isn't started for nothing.
fn enable_debug_mode(prefix: &Path) -> Result<(), String> {
    let on = debug_mode_versions(prefix);
    if CSXS.clone().all(|v| on.contains(&v)) {
        return Ok(());
    }
    let mut body = String::from("REGEDIT4\r\n");
    for v in CSXS {
        body.push_str(&format!("\r\n[HKEY_CURRENT_USER\\Software\\Adobe\\CSXS.{v}]\r\n\"PlayerDebugMode\"=\"1\"\r\n"));
    }
    let tmp = prefix.join("drive_c/windows/temp");
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let file = tmp.join("collider-cep-debug.reg");
    std::fs::write(&file, body).map_err(|e| e.to_string())?;
    let r = crate::neutron::wine_reg_import(&prefix.display().to_string(), "C:\\windows\\temp\\collider-cep-debug.reg");
    let _ = std::fs::remove_file(&file);
    r.map_err(|e| e.to_string())
}

/// Install an unpacked extension folder: copied into the prefix's CEP extensions folder under its
/// bundle id (swapped in by rename, so an app that has it open never reads half a copy), then
/// PlayerDebugMode on. Answers in the shape of one `neutron plugins install` verdict.
pub fn install_cep_folder(prefix: &str, dir: &str) -> Value {
    let fail = |reason: String| json!({"file": dir, "type": "extension panel", "ok": false, "reason": reason});
    let src = Path::new(dir);
    let manifest = match std::fs::read_to_string(src.join("CSXS/manifest.xml")) {
        Ok(m) => m,
        Err(e) => return fail(format!("could not read CSXS/manifest.xml: {e}")),
    };
    let Some(id) = attr(&manifest, "ExtensionBundleId")
        .filter(|i| !i.is_empty() && i.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)))
    else {
        return fail("its CSXS/manifest.xml has no usable ExtensionBundleId".into());
    };
    let name = attr(&manifest, "ExtensionBundleName").filter(|n| !n.is_empty()).unwrap_or_else(|| id.clone());
    let version = attr(&manifest, "ExtensionBundleVersion");
    let folders = match crate::neutron::plugins_folders(prefix) {
        Ok(v) => v,
        Err(e) => return fail(e.to_string()),
    };
    let Some(ext) = folders["folders"]["extensions"].as_str().map(PathBuf::from) else {
        return fail("Neutron did not say where this prefix keeps extension panels".into());
    };
    let pfx = Path::new(prefix);
    if !ext.starts_with(pfx) {
        return fail("the extensions folder is outside the prefix".into());
    }
    let (tmp, old, fin) = (ext.join(format!(".collider-new-{id}")), ext.join(format!(".collider-old-{id}")), ext.join(&id));
    if fin.starts_with(src) || src.starts_with(&fin) {
        return fail("that folder is already this extension's installed copy".into());
    }
    let copied = (|| -> std::io::Result<bool> {
        std::fs::create_dir_all(&ext)?;
        let _ = std::fs::remove_dir_all(&tmp);
        copy_recursive(src, &tmp)?;
        let replaced = fin.exists();
        if replaced {
            let _ = std::fs::remove_dir_all(&old);
            std::fs::rename(&fin, &old)?;
        }
        std::fs::rename(&tmp, &fin)?;
        if replaced {
            let _ = std::fs::remove_dir_all(&old);
        }
        Ok(replaced)
    })();
    let replaced = match copied {
        Ok(r) => r,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&tmp);
            return fail(format!("could not copy the extension: {e}"));
        }
    };
    let note = match enable_debug_mode(pfx) {
        Ok(()) => format!("{name}: find it under Window > Extensions"),
        Err(e) => format!("{name}: PlayerDebugMode could not be turned on, so it may not load ({e})"),
    };
    json!({"file": dir, "type": "extension panel", "ok": true, "to": fin.display().to_string(), "id": id,
           "name": name, "version": version, "replaced": replaced, "note": note})
}

/// Where a plugin may be removed from: the folders `neutron plugins folder` names for this prefix, plus the
/// all-users UXP folder `neutron plugins list` also reads. Only an entry directly inside one of them.
fn removable_roots(prefix: &str) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = crate::neutron::plugins_folders(prefix)
        .ok()
        .and_then(|v| v["folders"].as_object().cloned())
        .map(|m| m.values().filter_map(|v| v.as_str().map(PathBuf::from)).collect())
        .unwrap_or_default();
    roots.push(Path::new(prefix).join("drive_c/Program Files/Common Files/Adobe/UXP/Plugins/External"));
    roots.into_iter().filter_map(|r| r.canonicalize().ok()).collect()
}

/// Is `target` (canonical) one entry right inside one of `roots`, and inside `drive_c`?
fn may_remove(target: &Path, roots: &[PathBuf], drive_c: &Path) -> bool {
    target.starts_with(drive_c) && target.parent().is_some_and(|p| roots.iter().any(|r| r == p))
}

/// Plugins tab → Remove: take one plugin out of the prefix. `path` is the plugin's file or folder (an effect, an
/// extension panel's folder, a UXP plugin's folder, a VST3 bundle), as the list shows it. It goes to the desktop's
/// Trash, so a wrong click can be undone; where the Trash can't take it, into `drive_c/.collider-removed/`. Only an
/// entry right inside one of the prefix's plugin folders is accepted. Answers `{ok, name, to: "trash"|<folder>}`.
pub fn remove(prefix: &str, path: &str) -> Result<Value, String> {
    let drive_c = Path::new(prefix).join("drive_c").canonicalize().map_err(|_| "not a wine prefix (no drive_c)".to_string())?;
    let given = Path::new(path);
    // A symlink is judged by where it sits, not where it points (it is the link that goes).
    let target = match (given.parent().and_then(|p| p.canonicalize().ok()), given.file_name()) {
        (Some(dir), Some(name)) => dir.join(name),
        _ => return Err(format!("no such plugin: {path}")),
    };
    if target.symlink_metadata().is_err() {
        return Err(format!("{} is not there any more", target.display()));
    }
    if !may_remove(&target, &removable_roots(prefix), &drive_c) {
        return Err(format!("{} is not in one of this prefix's plugin folders, so Collider won't remove it", target.display()));
    }
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let file = gio::File::for_path(&target);
    if file.trash(gio::Cancellable::NONE).is_ok() {
        return Ok(json!({"ok": true, "name": name, "to": "trash"}));
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let keep = drive_c.join(".collider-removed");
    std::fs::create_dir_all(&keep).map_err(|e| e.to_string())?;
    let dest = keep.join(format!("{stamp}-{name}"));
    std::fs::rename(&target, &dest).map_err(|e| format!("could not remove {name}: {e}"))?;
    Ok(json!({"ok": true, "name": name, "to": dest.display().to_string()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(files: &[&str]) -> PathBuf {
        let root = std::env::temp_dir().join(format!("collider-pf-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        for f in files {
            let p = root.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        root
    }
    fn hows(v: &Value) -> Vec<(String, String)> {
        v["items"].as_array().unwrap().iter().map(|i| {
            let p = i["path"].as_str().unwrap();
            (p.rsplit('/').next().unwrap().to_string(), i["how"].as_str().unwrap().to_string())
        }).collect()
    }

    #[test]
    fn one_extension_folder() {
        let r = tree(&["Flow/CSXS/manifest.xml", "Flow/index.html"]);
        let v = expand(&r.join("Flow").display().to_string());
        assert_eq!(hows(&v), vec![("Flow".into(), "cep".into())]);
    }

    #[test]
    fn plugin_folder_goes_whole() {
        let r = tree(&["Element/Element.aex", "Element/data/lib.dll"]);
        let v = expand(&r.join("Element").display().to_string());
        assert_eq!(hows(&v), vec![("Element".into(), "neutron".into())]);
    }

    #[test]
    fn download_folder_is_split() {
        let r = tree(&["Pack/Panel A/CSXS/manifest.xml", "Pack/wrap/Panel B/CSXS/manifest.xml", "Pack/b.zxp",
                       "Pack/scripts/tool.jsx", "Pack/Setup.exe", "Pack/readme.txt", "Pack/Fx/Fx.aex"]);
        let v = expand(&r.join("Pack").display().to_string());
        let mut h = hows(&v);
        h.sort();
        assert_eq!(h, vec![("Fx".into(), "neutron".into()), ("Panel A".into(), "cep".into()),
                           ("Panel B".into(), "cep".into()), ("b.zxp".into(), "neutron".into()),
                           ("tool.jsx".into(), "neutron".into())]);
        assert_eq!(v["skipped"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn manifest_attributes() {
        let m = r#"<ExtensionManifest Version="7.0" ExtensionBundleId = 'com.x.flow' ExtensionBundleVersion="1.4">"#;
        assert_eq!(attr(m, "ExtensionBundleId").as_deref(), Some("com.x.flow"));
        assert_eq!(attr(m, "ExtensionBundleVersion").as_deref(), Some("1.4"));
        assert_eq!(attr(m, "ExtensionBundleName"), None);
    }

    #[test]
    fn reads_debug_mode() {
        let r = tree(&[]);
        std::fs::create_dir_all(&r).unwrap();
        std::fs::write(r.join("user.reg"), "[Software\\\\Adobe\\\\CSXS.11] 1700000000\n\"PlayerDebugMode\"=\"1\"\n\n[Software\\\\Adobe\\\\CSXS.12] 1\n\"Other\"=\"1\"\n").unwrap();
        assert_eq!(debug_mode_versions(&r), vec![11]);
    }

    #[test]
    fn remove_only_inside_plugin_folders() {
        let r = tree(&["drive_c/MediaCore/Fx.aex", "drive_c/MediaCore/Sub/x.aex", "drive_c/windows/system32/k.dll"]);
        let drive = r.join("drive_c").canonicalize().unwrap();
        let roots = vec![drive.join("MediaCore")];
        assert!(may_remove(&drive.join("MediaCore/Fx.aex"), &roots, &drive));
        assert!(may_remove(&drive.join("MediaCore/Sub"), &roots, &drive));
        assert!(!may_remove(&drive.join("MediaCore/Sub/x.aex"), &roots, &drive));
        assert!(!may_remove(&drive.join("MediaCore"), &roots, &drive));
        assert!(!may_remove(&drive.join("windows/system32/k.dll"), &roots, &drive));
    }
}
