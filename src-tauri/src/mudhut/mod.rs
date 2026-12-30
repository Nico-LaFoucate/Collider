// mudhut/mod.rs
//
// The shell-out boundary to the Mud Hut CLI (the Adobe-app installer engine),
// mirroring neutron/mod.rs. Collider talks to Mud Hut only through here.
//
//   - `--json` is a TOP-LEVEL flag, before the subcommand: `mudhut --json <cmd>`
//   - stdout may be NDJSON (progress `note`s then a terminal object); the LAST
//     non-empty line is the terminal `result` (or `error`) object
//   - an `{"event":"error","message":..}` object (or non-zero exit) is a failure
//
// Every function here has a twin taking the binary explicitly (`*_with`), so the tests can run a
// fake `mudhut` script without changing PATH for the whole test process (tests run in parallel).

use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};

use anyhow::{anyhow, Context};
use serde_json::Value;

/// The Mud Hut CLI: `$MUDHUT_BIN` when set (a fake binary for tests and GUI checks, the same
/// convention as `NEUTRON_BIN` in core/decoration.rs), else `mudhut` on PATH (main.rs puts
/// ~/.local/bin on it).
fn mudhut_bin() -> String {
    match std::env::var("MUDHUT_BIN") {
        Ok(p) if !p.is_empty() => p,
        _ => "mudhut".to_string(),
    }
}

/// Build a `mudhut` command with a cleaned environment (same reasoning as the
/// neutron wrapper: a packaged AppImage's PYTHON*/LD_* vars break child tools).
fn clean_command(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    for var in [
        "PYTHONHOME", "PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "PYTHONNOUSERSITE",
        "LD_LIBRARY_PATH", "LD_PRELOAD", "GST_PLUGIN_SYSTEM_PATH",
        "GST_PLUGIN_SYSTEM_PATH_1_0", "GDK_PIXBUF_MODULE_FILE", "GDK_PIXBUF_MODULEDIR",
        // Startup-notification identity (as in neutron/mod.rs). Mud Hut never opens a window, but
        // if anything it starts ever did, it must not show up as Collider.
        "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN",
    ] {
        cmd.env_remove(var);
    }
    cmd
}

/// Start a long Mud Hut job (an install, an update) in its own session.
///
/// Closing Collider must not take the job with it. A job in Collider's session gets the hangup
/// when the terminal Collider was started from goes away; in its own session it does not. (The
/// other half, surviving the closed stdout pipe once Collider has exited, is Mud Hut's: its
/// `update` keeps going without a reader, per the update contract.)
fn own_session(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: setsid() is async-signal-safe, which is all pre_exec requires. It can only fail
    // for a process-group leader, which a freshly forked child never is; a failure is ignored
    // rather than failing the spawn.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
}

/// Run a Mud Hut CLI command expecting a terminal JSON object on stdout.
pub fn run_json(args: &[&str]) -> anyhow::Result<Value> {
    run_json_with(&mudhut_bin(), args)
}

fn run_json_with(bin: &str, args: &[&str]) -> anyhow::Result<Value> {
    let output = clean_command(bin)
        .arg("--json")
        .args(args)
        .output()
        .context("failed to spawn `mudhut` — is Mud Hut installed and on PATH?")?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let last = stdout.lines().rev().find(|l| !l.trim().is_empty());
    let json: Value = match last.and_then(|l| serde_json::from_str(l).ok()) {
        Some(v) => v,
        None => {
            let code = output.status.code().unwrap_or(-1);
            let err = String::from_utf8_lossy(&output.stderr);
            let e = err.trim();
            return Err(anyhow!(
                "mudhut returned non-JSON (exit {code}). stderr: {}",
                if e.is_empty() { "<empty>" } else { e }
            ));
        }
    };

    if json.get("event").and_then(|e| e.as_str()) == Some("error") {
        let msg = json.get("message").and_then(|m| m.as_str()).unwrap_or("unknown error");
        return Err(anyhow!("{msg}"));
    }
    Ok(json)
}

/// The installable-app catalog (`mudhut apps [--source]`). Returns
/// `{ apps: [ { id, name, sap, present, dir } ] }`.
pub fn apps(source: Option<&str>) -> anyhow::Result<Value> {
    match source {
        Some(s) => run_json(&["apps", "--source", s]),
        None => run_json(&["apps"]),
    }
}

/// How a `check-updates` run may get its answer.
#[derive(Debug, Default, Clone)]
pub struct CheckOpts {
    /// `--max-age DUR` (e.g. "24h"): reuse Adobe's feed if Mud Hut fetched it within this long.
    /// The CLI's cache decides whether Adobe is contacted, so a 30-minute tick is a local read
    /// most of the time and a restart does not refetch.
    pub max_age: Option<String>,
    /// `--refresh`: fetch the feed now ("Check now").
    pub refresh: bool,
    /// `--offline`: never touch the network; answer from the cached feed. Used for the startup
    /// read and for following an update that is already running (installed versions and the
    /// update state are re-read from the prefixes either way).
    pub offline: bool,
}

/// `mudhut --json check-updates --prefix P ...`: what can be updated in each prefix.
///
/// Read-only in the engine (it never runs wine or writes into a prefix, and is safe while apps
/// run), so Collider calls it on a timer. The result is returned as Mud Hut wrote it, plus
/// `supported: true`; every sentence in it is Mud Hut's and the page renders them verbatim.
///
/// A Mud Hut without `check-updates` (clap prints "unrecognized subcommand" to stderr, exits 2,
/// and writes nothing to stdout) or no Mud Hut at all is a state to render ("Update Neutron to
/// get Adobe update checks"), not an error: `{ok: true, supported: false, reason}`.
pub fn check_updates(prefixes: &[String], opts: &CheckOpts) -> anyhow::Result<Value> {
    check_updates_with(&mudhut_bin(), prefixes, opts)
}

fn check_args(prefixes: &[String], opts: &CheckOpts) -> Vec<String> {
    let mut args: Vec<String> = vec!["--json".into(), "check-updates".into()];
    for p in prefixes {
        // Exactly as registered: the CLI echoes each prefix string back, and Collider keys its
        // rows on that string (symlinked homes must not be resolved on either side).
        args.push("--prefix".into());
        args.push(p.clone());
    }
    if opts.offline {
        args.push("--offline".into());
    } else {
        if let Some(a) = &opts.max_age {
            args.push("--max-age".into());
            args.push(a.clone());
        }
        if opts.refresh {
            args.push("--refresh".into());
        }
    }
    args
}

fn check_updates_with(bin: &str, prefixes: &[String], opts: &CheckOpts) -> anyhow::Result<Value> {
    let output = match clean_command(bin).args(check_args(prefixes, opts)).output() {
        Ok(o) => o,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(serde_json::json!({ "ok": true, "supported": false, "reason": "missing" }));
        }
        Err(e) => return Err(anyhow!("failed to run `mudhut check-updates`: {e}")),
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let last = stdout.lines().rev().find(|l| !l.trim().is_empty());
    let Some(mut v) = last.and_then(|l| serde_json::from_str::<Value>(l).ok()) else {
        let err = String::from_utf8_lossy(&output.stderr);
        if err.contains("unrecognized subcommand") {
            return Ok(serde_json::json!({ "ok": true, "supported": false, "reason": "too-old" }));
        }
        let e = err.trim();
        return Err(anyhow!(
            "mudhut check-updates returned non-JSON (exit {}). stderr: {}",
            output.status.code().unwrap_or(-1),
            if e.is_empty() { "<empty>" } else { e }
        ));
    };
    if v.get("event").and_then(|e| e.as_str()) == Some("error") {
        let msg = v.get("message").and_then(|m| m.as_str()).unwrap_or("unknown error");
        return Err(anyhow!("{msg}"));
    }
    v["supported"] = Value::Bool(true);
    if output.status.code() != Some(0) {
        v["exit"] = output.status.code().map(Value::from).unwrap_or(Value::Null);
    }
    Ok(v)
}

/// What one streamed Mud Hut run produced: its terminal object (if any) and how it exited.
struct Streamed {
    /// The terminal `{"event":"result"}` (the LAST one: an install shells out to the engine for
    /// a dependency and can print an inner result first).
    result: Option<Value>,
    /// The terminal `{"event":"error"}`, kept whole: newer commands put machine fields on it
    /// (`code`, `exit`, `apps_running`, `prefix_changed`).
    error: Option<Value>,
    /// The process exit code; None when it was killed by a signal.
    exit: Option<i32>,
}

/// Run `mudhut --json <args>` and STREAM each NDJSON event to `on_event` as it arrives.
///
/// Bytes, not `lines()`: a child's output can be non-UTF-8 (Wine's `reg` on a French system
/// prints in code page 850), and `lines()` fails on it. That ended the read, closed the pipe, and
/// Mud Hut died on its next write ("Broken pipe") mid-install. Neutron#11. Non-JSON lines are
/// interleaved child output and are skipped.
fn stream_with(
    bin: &str,
    args: &[String],
    detach: bool,
    on_event: &mut dyn FnMut(Value),
) -> anyhow::Result<Streamed> {
    let mut cmd = clean_command(bin);
    cmd.arg("--json").args(args);
    // stdout = the NDJSON stream we parse; stderr = child noise -> inherit (not captured).
    cmd.stdout(Stdio::piped()).stderr(Stdio::inherit());
    if detach {
        own_session(&mut cmd);
    }
    let mut child = cmd.spawn().context("failed to spawn `mudhut` — is Mud Hut on PATH?")?;
    let stdout = child.stdout.take().context("mudhut produced no stdout")?;

    let mut out = Streamed { result: None, error: None, exit: None };
    read_ndjson(stdout, &mut out, on_event);
    let status = child.wait().context("waiting for mudhut")?;
    out.exit = status.code();
    Ok(out)
}

fn read_ndjson(stdout: impl Read, out: &mut Streamed, on_event: &mut dyn FnMut(Value)) {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        // A read error (not EOF) ends the stream; the caller still waits for the child, so it is
        // never left behind as a zombie.
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let line = String::from_utf8_lossy(&buf);
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue; // interleaved wine output — skip
        };
        match v.get("event").and_then(|e| e.as_str()) {
            Some("result") => out.result = Some(v.clone()),
            Some("error") => out.error = Some(v.clone()),
            _ => {}
        }
        on_event(v);
    }
}

fn exit_label(exit: Option<i32>) -> String {
    match exit {
        Some(c) => format!("code {c}"),
        None => "a signal".to_string(),
    }
}

/// Install an app, STREAMING each NDJSON event to `on_event` as it arrives (Mud
/// Hut's `install` emits many `progress`/`note` lines before the terminal object).
///
/// Returns the terminal `result` object, or an error (from an `error` event, or a non-zero exit
/// with no result). A run that reached its `result` reports through it EVEN ON A NON-ZERO EXIT:
/// the exit code is added as `exit`, and the page reads `ok`/`message` from it. (This used to
/// return "exited with code N" and drop the result, so the user never saw what Mud Hut said.)
/// Non-JSON lines (interleaved child-process output) are ignored.
pub fn install_stream(
    app: &str,
    method: &str,
    prefix: &str,
    source: Option<&str>,
    opts: &InstallOpts,
    mut on_event: impl FnMut(Value),
) -> anyhow::Result<Value> {
    install_stream_with(&mudhut_bin(), app, method, prefix, source, opts, &mut on_event)
}

/// Users get Adobe's newest build without a question about whether Neutron tested it (the owner's
/// decision, 2026-12-29). A Mud Hut up to 0.3.16 needs this flag for that; a later one ignores it.
const ANY_BUILD: &str = "--allow-unverified";

/// The install choices the user can make beyond app, method and target.
#[derive(Debug, Default, Clone)]
pub struct InstallOpts {
    /// `--version MAJOR`: a specific yearly version (e.g. the 2027 apps) instead of the newest.
    pub version: Option<String>,
    /// `--dry-run`: only the plan (which build, which versions Adobe offers); nothing is
    /// downloaded or installed.
    pub dry_run: bool,
    /// `--speech-packs`: also install all 16 Speech to Text languages (about 14.5 GB). Off unless
    /// the user asks (DECISIONS C70).
    pub speech_packs: bool,
    /// `--no-speech-pack`: Premiere Pro without the English pack Mud Hut otherwise installs with it.
    /// Mud Hut refuses it together with `--speech-packs`, which then wins.
    pub no_speech_pack: bool,
    /// The one older version to remove once the new one is installed ("26.3.0.12"), with
    /// `mudhut remove APP --version V`. Not `--remove-previous`: that removes EVERY older yearly
    /// version, and the dialog names one.
    pub remove_previous: Option<String>,
}

fn install_stream_with(
    bin: &str,
    app: &str,
    method: &str,
    prefix: &str,
    source: Option<&str>,
    opts: &InstallOpts,
    on_event: &mut dyn FnMut(Value),
) -> anyhow::Result<Value> {
    let prefix = &crate::core::prefixes::normalize_path(prefix).map_err(|e| anyhow!(e))?;
    let mut args: Vec<String> = vec![
        "install".into(), app.into(),
        "--method".into(), method.into(),
        "--prefix".into(), prefix.into(),
    ];
    if let Some(s) = source {
        args.push("--source".into());
        args.push(s.into());
    }
    if let Some(v) = &opts.version {
        args.push("--version".into());
        args.push(v.clone());
    }
    if method == "download" {
        args.push(ANY_BUILD.into());
    }
    if opts.speech_packs {
        args.push("--speech-packs".into());
    } else if opts.no_speech_pack {
        args.push("--no-speech-pack".into());
    }
    if opts.dry_run {
        args.push("--dry-run".into());
    }
    let s = stream_with(bin, &args, true, on_event)?;
    if let Some(e) = s.error {
        let msg = e.get("message").and_then(|m| m.as_str()).unwrap_or("unknown error");
        return Err(anyhow!("{msg}"));
    }
    if let Some(mut r) = s.result {
        if s.exit != Some(0) {
            r["exit"] = s.exit.map(Value::from).unwrap_or(Value::Null);
        } else if let (Some(old), false, true) = (&opts.remove_previous, opts.dry_run, r["ok"] == true) {
            r["removed_previous"] = Value::Array(vec![remove_version(bin, app, prefix, old, on_event)]);
        }
        return Ok(r);
    }
    if s.exit != Some(0) {
        return Err(anyhow!("mudhut install exited with {} and reported no result", exit_label(s.exit)));
    }
    Err(anyhow!("mudhut install finished without a result"))
}

/// Remove one installed version of an app (`mudhut remove APP --version V`, Adobe's own uninstaller,
/// settings kept) after the new yearly version installed. The answer is an entry of the install
/// result's `removed_previous`: a version that could not be removed stays, with the reason.
fn remove_version(bin: &str, app: &str, prefix: &str, version: &str, on_event: &mut dyn FnMut(Value)) -> Value {
    let args: Vec<String> = ["remove", app, "--prefix", prefix, "--version", version].map(String::from).to_vec();
    let why = match stream_with(bin, &args, true, on_event) {
        Err(e) => format!("{e:#}"),
        Ok(Streamed { error: Some(e), .. }) => {
            e.get("message").and_then(|m| m.as_str()).unwrap_or("unknown error").to_string()
        }
        Ok(Streamed { result: Some(r), .. }) if r["ok"] == true => {
            return serde_json::json!({ "version": version, "removed": true });
        }
        // clap's answer to a subcommand it does not know: exit 2 and nothing on stdout.
        Ok(Streamed { result: None, exit: Some(2), .. }) => {
            "Removing one version needs a newer Mud Hut. Update Neutron in Preferences.".to_string()
        }
        Ok(s) => format!("mudhut remove exited with {} and reported no result", exit_label(s.exit)),
    };
    serde_json::json!({ "version": version, "removed": false, "message": why })
}

/// The choices behind one `mudhut update` run, all made by the user in the update dialog.
#[derive(Debug, Default, Clone)]
pub struct UpdateOpts {
    /// `--to BUILD`: the exact build the user saw and chose (one app only).
    pub to: Option<String>,
    /// `--no-snapshot`: the user turned off "Keep a backup copy before updating".
    pub no_snapshot: bool,
}

fn update_args(prefix: &str, apps: &[String], opts: &UpdateOpts) -> Vec<String> {
    let mut args: Vec<String> = vec!["update".into(), "--prefix".into(), prefix.into()];
    args.extend(apps.iter().cloned());
    if let Some(t) = &opts.to {
        args.push("--to".into());
        args.push(t.clone());
    }
    args.push(ANY_BUILD.into());
    if opts.no_snapshot {
        args.push("--no-snapshot".into());
    }
    args
}

/// `mudhut --json update --prefix P APP ...`, STREAMED: every `progress` (with its `app`), `note`
/// and per-app `app_result` goes to `on_event` as it arrives.
///
/// Every outcome Mud Hut reports comes back as DATA, so the page can tell them apart:
/// - the terminal `result` (`{ok, prefix, apps}`), even on a non-zero exit (one app of several
///   failed: exit 1; failed and put back: 7; failed and could not be put back: 8), with `exit`
///   added when non-zero;
/// - the terminal `error` (refused because an app is running: exit 3; network: 5; disk: 6; ...)
///   with `ok:false` and `exit` added, keeping Mud Hut's `code`, `message`, `apps_running` and
///   `prefix_changed`, so "nothing happened, close Premiere Pro first" is not shown as a failure.
///
/// Only a run that produced neither (Mud Hut could not start, or died without a word) is an Err.
///
/// It runs in its own session, and Mud Hut's update keeps going if Collider is closed (it writes
/// its events to `<prefix>/.mudhut/update.log` and its state for `check-updates` to report).
/// Collider never passes `--all`: it lists the apps the user confirmed.
pub fn update_stream(
    prefix: &str,
    apps: &[String],
    opts: &UpdateOpts,
    mut on_event: impl FnMut(Value),
) -> anyhow::Result<Value> {
    update_stream_with(&mudhut_bin(), prefix, apps, opts, &mut on_event)
}

fn update_stream_with(
    bin: &str,
    prefix: &str,
    apps: &[String],
    opts: &UpdateOpts,
    on_event: &mut dyn FnMut(Value),
) -> anyhow::Result<Value> {
    if apps.is_empty() {
        return Err(anyhow!("no apps to update"));
    }
    terminal(stream_with(bin, &update_args(prefix, apps, opts), true, on_event)?, "update")
}

/// The terminal `result` or `error` of a run as data (see [`update_stream`]).
fn terminal(s: Streamed, command: &str) -> anyhow::Result<Value> {
    let exit = s.exit.map(Value::from).unwrap_or(Value::Null);
    if let Some(mut r) = s.result {
        if s.exit != Some(0) {
            r["exit"] = exit;
        }
        return Ok(r);
    }
    if let Some(mut e) = s.error {
        e["ok"] = Value::Bool(false);
        if e.get("exit").is_none() {
            e["exit"] = exit;
        }
        return Ok(e);
    }
    if s.exit != Some(0) {
        return Err(anyhow!("mudhut {command} exited with {} and reported no result", exit_label(s.exit)));
    }
    Err(anyhow!("mudhut {command} finished without a result"))
}

/// `mudhut --json rollback --prefix P --app APP --snapshot ID --with-later`, STREAMED: apps updated
/// after it go back first (the window named them). The copy is named by its id,
/// from `check-updates`, so with two yearly versions of an app the right one goes back. The outcome
/// comes back as data as in [`update_stream`], and like an update it goes on when Collider is closed.
pub fn rollback_stream(prefix: &str, app: &str, snapshot: &str, mut on_event: impl FnMut(Value)) -> anyhow::Result<Value> {
    rollback_stream_with(&mudhut_bin(), prefix, app, snapshot, &mut on_event)
}

fn rollback_stream_with(bin: &str, prefix: &str, app: &str, snapshot: &str, on_event: &mut dyn FnMut(Value)) -> anyhow::Result<Value> {
    if [prefix, app, snapshot].iter().any(|x| x.trim().is_empty()) {
        return Err(anyhow!("no prefix, app or kept copy to go back to"));
    }
    let args = ["rollback", "--prefix", prefix, "--app", app, "--snapshot", snapshot, "--with-later"].map(String::from);
    terminal(stream_with(bin, &args, true, on_event)?, "rollback")
}

/// `mudhut remove APP --prefix P [--version Y] [--dry-run]`: the argv after `--json`.
fn remove_args(app: &str, prefix: &str, version: Option<&str>, dry_run: bool) -> Vec<String> {
    let mut args: Vec<String> = vec!["remove".into(), app.into(), "--prefix".into(), prefix.into()];
    if let Some(v) = version.map(str::trim).filter(|v| !v.is_empty()) {
        args.push("--version".into());
        args.push(v.into());
    }
    if dry_run {
        args.push("--dry-run".into());
    }
    args
}

/// Remove one Adobe app from a prefix with Adobe's own uninstaller (`mudhut --json remove`, Mud Hut
/// 0.3.14+), STREAMING its `progress`/`note` events to `on_event`. Mud Hut does the work and makes
/// every decision: which version (`version` = the year the user picked, needed when more than one
/// is installed), refusing a copy without Adobe's records, refusing while any Adobe app in the
/// prefix is open (exit 3), keeping the user's settings, removing the menu entry. Collider only
/// passes the user's choice and shows the answer.
///
/// `dry_run`: what Mud Hut would remove (`would_remove`), changing nothing; the confirmation dialog
/// shows it before anything happens.
///
/// Every outcome comes back as DATA, like update_stream: the terminal `result` (`exit` added when
/// non-zero), or the terminal `error` with `ok:false` and `exit`, keeping Mud Hut's `code`,
/// `message`, `apps_running` and `prefix_changed` ("Close Photoshop first. ... Nothing was changed."
/// is a refusal, not a failure). Only a run that produced neither is an Err; a Mud Hut older than
/// 0.3.14 (no `remove` command) is one, with its own usage text.
///
/// The real removal runs in its own session: closing Collider must not cut Adobe's uninstaller off
/// halfway.
pub fn remove_stream(
    app: &str,
    prefix: &str,
    version: Option<&str>,
    dry_run: bool,
    mut on_event: impl FnMut(Value),
) -> anyhow::Result<Value> {
    remove_stream_with(&mudhut_bin(), app, prefix, version, dry_run, &mut on_event)
}

fn remove_stream_with(
    bin: &str,
    app: &str,
    prefix: &str,
    version: Option<&str>,
    dry_run: bool,
    on_event: &mut dyn FnMut(Value),
) -> anyhow::Result<Value> {
    if app.trim().is_empty() || prefix.trim().is_empty() {
        return Err(anyhow!("no app or prefix to remove from"));
    }
    let s = stream_with(bin, &remove_args(app, prefix, version, dry_run), !dry_run, on_event)?;
    let exit = s.exit.map(Value::from).unwrap_or(Value::Null);
    if let Some(mut r) = s.result {
        if s.exit != Some(0) {
            r["exit"] = exit;
        }
        return Ok(r);
    }
    if let Some(mut e) = s.error {
        e["ok"] = Value::Bool(false);
        if e.get("exit").is_none() {
            e["exit"] = exit;
        }
        return Ok(e);
    }
    Err(anyhow!(
        "mudhut remove exited with {} and reported no result. Removing an app needs Mud Hut 0.3.14 or newer.",
        exit_label(s.exit)
    ))
}

/// Whether the installed Mud Hut has `speech-packs`. An older one (clap: "unrecognized subcommand",
/// exit 2) and no Mud Hut at all are `false`, a state to render and not an error, as in
/// `check_updates`. `--help` is answered by the argument parser: no prefix is read, nothing is fetched.
pub fn speech_packs_supported() -> bool {
    speech_packs_supported_with(&mudhut_bin())
}

fn speech_packs_supported_with(bin: &str) -> bool {
    clean_command(bin).args(["--json", "speech-packs", "--help"]).output().is_ok_and(|o| o.status.success())
}

/// `mudhut speech-packs list|add|remove [LANG]... --prefix P --app A [--version V]`: the argv after `--json`.
fn speech_args(action: &str, langs: &[String], prefix: &str, app: &str, version: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = vec!["speech-packs".into(), action.into()];
    args.extend(langs.iter().cloned());
    args.extend(["--prefix".into(), prefix.into(), "--app".into(), app.into()]);
    if let Some(v) = version.map(str::trim).filter(|v| !v.is_empty()) {
        args.push("--version".into());
        args.push(v.into());
    }
    args
}

/// The Speech to Text language packs of an installed Premiere Pro or Media Encoder: list them, or add
/// or remove single languages, STREAMING `progress`/`note` events to `on_event`. Mud Hut does the work
/// and makes every decision (which packs there are, what it refuses, waiting until the apps are
/// closed); Collider passes the languages the user clicked.
///
/// Every outcome comes back as DATA, like remove_stream. Only a run that produced neither a result nor
/// an error is an Err; a Mud Hut without the command is one, which the page avoids by asking
/// `speech_packs_supported` first.
///
/// Adding and removing run in their own session: closing Collider must not cut Adobe's installer off.
pub fn speech_packs_stream(
    action: &str,
    langs: &[String],
    prefix: &str,
    app: &str,
    version: Option<&str>,
    mut on_event: impl FnMut(Value),
) -> anyhow::Result<Value> {
    speech_packs_stream_with(&mudhut_bin(), action, langs, prefix, app, version, &mut on_event)
}

fn speech_packs_stream_with(
    bin: &str,
    action: &str,
    langs: &[String],
    prefix: &str,
    app: &str,
    version: Option<&str>,
    on_event: &mut dyn FnMut(Value),
) -> anyhow::Result<Value> {
    let changes = match action {
        "list" => false,
        "add" | "remove" => true,
        _ => return Err(anyhow!("unknown speech-packs action: {action}")),
    };
    if app.trim().is_empty() || prefix.trim().is_empty() || langs.is_empty() == changes {
        return Err(anyhow!("speech-packs {action}: no app, prefix or language"));
    }
    if langs.iter().any(|l| l.trim().is_empty() || l.starts_with('-')) {
        return Err(anyhow!("not a language: {}", langs.join(" ")));
    }
    let s = stream_with(bin, &speech_args(action, langs, prefix, app, version), changes, on_event)?;
    let exit = s.exit.map(Value::from).unwrap_or(Value::Null);
    if let Some(mut r) = s.result {
        if s.exit != Some(0) {
            r["exit"] = exit;
        }
        return Ok(r);
    }
    if let Some(mut e) = s.error {
        e["ok"] = Value::Bool(false);
        if e.get("exit").is_none() {
            e["exit"] = exit;
        }
        return Ok(e);
    }
    Err(anyhow!("mudhut speech-packs exited with {} and reported no result", exit_label(s.exit)))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Create the executable `path` holding `content`, written by a child `sh` rather than by
    /// this process.
    ///
    /// The tests run on parallel threads, and each one forks to start its own fake. A fork that
    /// lands while this process has `path` open for writing hands the child a copy of that
    /// descriptor (O_CLOEXEC only closes it at the child's exec), and until the child gets there,
    /// executing `path` fails with ETXTBSY, "Text file busy". Writing a temp name and renaming it
    /// into place would not help: the leaked descriptor follows the inode, not the name. The
    /// `sh` below holds the only writable descriptor `path` ever has, nothing else can inherit it,
    /// and it has exited by the time this returns.
    pub(crate) fn write_executable(path: &Path, content: &str) {
        let st = Command::new("/bin/sh")
            .args(["-c", "printf '%s' \"$1\" > \"$0\""])
            .arg(path)
            .arg(content)
            .status()
            .unwrap();
        assert!(st.success(), "could not write {}", path.display());
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// A fake `mudhut` (a /bin/sh script) in its own temp dir. It records its argv, one argument
    /// per line, in `<dir>/args` before running `script`. Dropping it removes the dir.
    pub(crate) struct Fake {
        pub dir: PathBuf,
        pub bin: String,
    }
    impl Drop for Fake {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.dir).ok();
        }
    }
    fn fake_dir() -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "collider-fake-mudhut-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    /// The fake in `dir`, written once, whole (see `write_executable`).
    fn fake_in(dir: PathBuf, script: &str) -> Fake {
        let path = dir.join("mudhut");
        let args = dir.join("args");
        write_executable(
            &path,
            &format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\n{script}", args.display()),
        );
        Fake { bin: path.to_string_lossy().into_owned(), dir }
    }
    pub(crate) fn fake(script: &str) -> Fake {
        fake_in(fake_dir(), script)
    }
    /// A fake that prints `stdout` verbatim (from a data file, so JSON needs no shell quoting),
    /// writes `stderr` to stderr, and exits with `exit`.
    pub(crate) fn fake_output(stdout: &str, stderr: &str, exit: i32) -> Fake {
        let dir = fake_dir();
        std::fs::write(dir.join("out"), stdout).unwrap();
        std::fs::write(dir.join("err"), stderr).unwrap();
        let script = format!("cat '{0}/out'\ncat '{0}/err' >&2\nexit {exit}\n", dir.display());
        fake_in(dir, &script)
    }
    /// The argv the fake was called with.
    pub(crate) fn argv(f: &Fake) -> Vec<String> {
        std::fs::read_to_string(f.dir.join("args"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// A fake `mudhut` whose stdout carries the line Wine's `reg add` prints on a French
    /// system (GitHub Neutron#11): Windows code page 850, not UTF-8. Collider must skip it like
    /// any other non-JSON line and keep reading to the terminal `result`.
    #[test]
    fn install_stream_survives_non_utf8_child_output() {
        let f = fake(
            "echo '{\"event\":\"note\",\"message\":\"preparing the prefix\"}'\n\
             printf 'reg\\377: L'\"'\"'op\\202ration s'\"'\"'est termin\\202e avec succ\\212s\\r\\n'\n\
             echo '{\"event\":\"progress\",\"pct\":50}'\n\
             echo '{\"event\":\"result\",\"apps\":[\"lightroom\"]}'\n",
        );
        let mut seen = Vec::new();
        let r = install_stream_with(&f.bin, "lightroom", "iso", "/nonexistent", None, &InstallOpts::default(), &mut |v| {
            seen.push(v["event"].as_str().unwrap_or("").to_string())
        });
        let result = r.expect("install_stream must not fail on a non-UTF-8 line");
        assert_eq!(result["event"], "result");
        assert!(result.get("exit").is_none(), "a clean exit adds no `exit` field");
        assert_eq!(seen, ["note", "progress", "result"]);
    }

    /// The bug: a run that printed its terminal `result` and then exited non-zero came back as
    /// "exited with code 1", and what Mud Hut said was lost. The result must come back, with the
    /// exit code on it.
    #[test]
    fn install_stream_keeps_the_result_on_a_nonzero_exit() {
        let f = fake(
            "echo '{\"event\":\"progress\",\"stage\":\"apply\",\"pct\":90,\"msg\":\"x\"}'\n\
             echo '{\"event\":\"result\",\"ok\":false,\"message\":\"Premiere Pro installed, but the 2025 version could not be removed.\"}'\n\
             exit 1\n",
        );
        let r = install_stream_with(&f.bin, "premiere", "download", "/p", None, &InstallOpts::default(), &mut |_| {})
            .expect("a result on a non-zero exit is data, not an error");
        assert_eq!(r["ok"], false);
        assert_eq!(r["exit"], 1);
        assert!(r["message"].as_str().unwrap().contains("could not be removed"));
    }

    #[test]
    fn install_stream_error_event_is_the_message() {
        let f = fake(
            "echo '{\"event\":\"error\",\"code\":\"app-running\",\"exit\":3,\"message\":\"Close Premiere Pro first.\",\"apps_running\":[\"Premiere Pro\"]}'\n\
             exit 3\n",
        );
        let e = install_stream_with(&f.bin, "premiere", "download", "/p", None, &InstallOpts::default(), &mut |_| {})
            .expect_err("an error event is a failure");
        assert_eq!(e.to_string(), "Close Premiere Pro first.");
    }

    #[test]
    fn install_stream_nonzero_exit_without_result_is_an_error() {
        let f = fake("echo 'wine noise'\nexit 1\n");
        let e = install_stream_with(&f.bin, "premiere", "download", "/p", None, &InstallOpts::default(), &mut |_| {})
            .expect_err("no terminal object and exit 1");
        assert!(e.to_string().contains("code 1"), "{e}");
    }

    /// Long jobs run in their own session, so the hangup of the terminal Collider was started
    /// from does not reach them. The fake reports its pid and its session id (field 6 of
    /// /proc/<pid>/stat); after setsid() they are equal.
    #[test]
    fn install_runs_in_its_own_session() {
        let f = fake(
            "sid=$(cut -d' ' -f6 /proc/$$/stat)\n\
             echo \"{\\\"event\\\":\\\"result\\\",\\\"pid\\\":$$,\\\"sid\\\":$sid}\"\n",
        );
        let r = install_stream_with(&f.bin, "premiere", "download", "/p", None, &InstallOpts::default(), &mut |_| {}).unwrap();
        assert_eq!(r["pid"], r["sid"], "the install must lead its own session: {r}");
        let ours = std::fs::read_to_string("/proc/self/stat").unwrap();
        let our_sid: i64 = ours.rsplit(')').next().unwrap().split_whitespace().nth(3).unwrap().parse().unwrap();
        assert_ne!(r["sid"].as_i64().unwrap(), our_sid, "and not Collider's session");
    }

    #[test]
    fn install_argv_is_exact() {
        let f = fake("echo '{\"event\":\"result\",\"ok\":true}'\n");
        install_stream_with(&f.bin, "photoshop", "offline", "/home/u/My Prefix", Some("/m/disc.iso"), &InstallOpts::default(), &mut |_| {})
            .unwrap();
        assert_eq!(
            argv(&f),
            ["--json", "install", "photoshop", "--method", "offline", "--prefix", "/home/u/My Prefix",
             "--source", "/m/disc.iso"]
        );
    }

    /// "~/x" typed into "Install into" made Mud Hut fill a folder named "~" (no shell expands it).
    #[test]
    fn install_never_passes_a_tilde_or_a_relative_prefix() {
        let f = fake("echo '{\"event\":\"result\",\"ok\":true}'\n");
        let run = |p: &str| install_stream_with(&f.bin, "photoshop", "windows", p, Some("/m/c"), &InstallOpts::default(), &mut |_| {});
        run("~/Neutron-Prefixes/Adobe").unwrap();
        let want = format!("{}/Neutron-Prefixes/Adobe", std::env::var("HOME").unwrap());
        assert_eq!(argv(&f)[5..7], ["--prefix".to_string(), want]);
        std::fs::remove_file(f.dir.join("args")).unwrap();
        for bad in ["", " ", "rel/x"] {
            assert!(run(bad).is_err(), "{bad:?}");
        }
        assert!(argv(&f).is_empty(), "mudhut must not have run");
    }

    #[test]
    fn a_plan_is_a_dry_run_with_the_same_choices() {
        let f = fake("echo '{\"event\":\"result\",\"ok\":true,\"dry_run\":true}'\n");
        let o = InstallOpts { dry_run: true, ..InstallOpts::default() };
        install_stream_with(&f.bin, "premiere", "download", "/p", None, &o, &mut |_| {}).unwrap();
        assert_eq!(argv(&f), ["--json", "install", "premiere", "--method", "download", "--prefix", "/p",
                              "--allow-unverified", "--dry-run"]);
    }

    /// The `check-updates` terminal result exactly as CONTRACT.md writes it (one prefix,
    /// Premiere with a verified in-place update, a newer unverified build and a new yearly
    /// version), on one line as Mud Hut prints it.
    pub(crate) const CONTRACT_CHECK: &str = r#"{"event":"result","ok":true,"schema":1,"checked_at":"2026-10-16T14:02:11Z","online":true,"feed_error":null,"from_cache":false,"next_check_after":"2026-10-17T14:02:11Z","verified_list":{"source":"network","serial":1,"signature":"valid"},"prefixes":[{"prefix":"/home/u/Neutron Prefixes/Adobe 2026","ok":true,"apps_running":["Premiere Pro"],"update_in_progress":null,"last_update":null,"apps":[{"id":"premiere","name":"Premiere Pro","sap":"PPRO","installed":{"version":"26.3.0.12","base":"26.0","year":2026,"managed_by":"hdpim"},"update":{"kind":"in_place","to":"26.5.2.3","label":"26.5.2","verified":true,"download_bytes":187000000,"can_update":true,"blocked_reason":null},"newer_unverified":{"to":"26.6.0.1","label":"26.6"},"new_major":{"year":2027,"to":"27.0.0.40","label":"2027","verified":false},"related":["aftereffects","mediaencoder"]}]}]}"#;

    fn opts(max_age: Option<&str>, refresh: bool, offline: bool) -> CheckOpts {
        CheckOpts { max_age: max_age.map(str::to_string), refresh, offline }
    }

    #[test]
    fn check_passes_the_contract_shape_through_verbatim() {
        let f = fake_output(&format!("{CONTRACT_CHECK}\n"), "", 0);
        let p = "/home/u/Neutron Prefixes/Adobe 2026".to_string();
        let v = check_updates_with(&f.bin, std::slice::from_ref(&p), &opts(Some("24h"), false, false)).unwrap();
        assert_eq!(v["supported"], true);
        assert!(v.get("exit").is_none());
        assert_eq!(v["online"], true);
        let pre = &v["prefixes"][0];
        assert_eq!(pre["prefix"], p.as_str(), "the prefix comes back exactly as passed");
        assert_eq!(pre["apps_running"][0], "Premiere Pro");
        let app = &pre["apps"][0];
        assert_eq!(app["id"], "premiere");
        assert_eq!(app["installed"]["managed_by"], "hdpim");
        assert_eq!(app["update"]["to"], "26.5.2.3");
        assert_eq!(app["update"]["verified"], true);
        assert_eq!(app["update"]["download_bytes"], 187000000u64);
        assert_eq!(app["newer_unverified"]["label"], "26.6");
        assert_eq!(app["new_major"]["year"], 2027);
        assert_eq!(app["related"][1], "mediaencoder");
    }

    #[test]
    fn check_argv_for_a_tick_a_refresh_and_an_offline_read() {
        let f = fake_output(&format!("{CONTRACT_CHECK}\n"), "", 0);
        let ps = ["/a b/one".to_string(), "/home/u/two".to_string()];
        check_updates_with(&f.bin, &ps, &opts(Some("24h"), false, false)).unwrap();
        assert_eq!(argv(&f), ["--json", "check-updates", "--prefix", "/a b/one", "--prefix", "/home/u/two",
                              "--max-age", "24h"]);
        check_updates_with(&f.bin, &ps[..1], &opts(Some("24h"), true, false)).unwrap();
        assert_eq!(argv(&f), ["--json", "check-updates", "--prefix", "/a b/one", "--max-age", "24h", "--refresh"]);
        check_updates_with(&f.bin, &ps[..1], &opts(Some("24h"), true, true)).unwrap();
        assert_eq!(argv(&f), ["--json", "check-updates", "--prefix", "/a b/one", "--offline"],
                   "an offline read never asks for a refresh");
    }

    #[test]
    fn check_up_to_date() {
        let f = fake_output(
            r#"{"event":"result","ok":true,"schema":1,"checked_at":"2026-10-16T14:02:11Z","online":true,"feed_error":null,"from_cache":true,"prefixes":[{"prefix":"/p","ok":true,"apps_running":[],"update_in_progress":null,"last_update":null,"apps":[{"id":"photoshop","name":"Photoshop","sap":"PHSP","installed":{"version":"27.0.1.4","base":"27.0","year":2026,"managed_by":"windows-copy"},"update":null,"newer_unverified":null,"new_major":null,"related":[]}]}]}
"#, "", 0);
        let v = check_updates_with(&f.bin, &["/p".into()], &opts(Some("24h"), false, false)).unwrap();
        let app = &v["prefixes"][0]["apps"][0];
        assert!(app["update"].is_null());
        assert_eq!(app["installed"]["managed_by"], "windows-copy");
    }

    /// Offline is a status: exit 0, `online:false`, the cached rows still there.
    #[test]
    fn check_offline_is_status_not_error() {
        let f = fake_output(
            r#"{"event":"result","ok":true,"schema":1,"checked_at":"2026-10-14T09:00:00Z","online":false,"feed_error":"Couldn't reach Adobe.","from_cache":true,"prefixes":[]}
"#, "", 0);
        let v = check_updates_with(&f.bin, &["/p".into()], &opts(Some("24h"), false, false)).unwrap();
        assert_eq!(v["online"], false);
        assert_eq!(v["supported"], true);
    }

    /// A Mud Hut from before `check-updates` (0.2.x): clap's message on stderr, exit 2, nothing on
    /// stdout. Exactly what `mudhut --json check` printed in report D (F31).
    #[test]
    fn check_on_a_mudhut_too_old_is_unsupported() {
        let f = fake_output(
            "",
            "error: unrecognized subcommand 'check-updates'\n\nUsage: mudhut [OPTIONS] <COMMAND>\n\nFor more information, try '--help'.\n",
            2,
        );
        let v = check_updates_with(&f.bin, &["/p".into()], &opts(Some("24h"), false, false)).unwrap();
        assert_eq!(v, serde_json::json!({ "ok": true, "supported": false, "reason": "too-old" }));
    }

    #[test]
    fn check_without_mudhut_is_unsupported() {
        let v = check_updates_with("/nonexistent/mudhut", &["/p".into()], &opts(None, false, false)).unwrap();
        assert_eq!(v["supported"], false);
        assert_eq!(v["reason"], "missing");
    }

    #[test]
    fn check_error_event_is_an_error_with_its_message() {
        let f = fake_output(
            r#"{"event":"error","code":"bad-prefix","exit":2,"message":"/p is not a Neutron prefix."}
"#, "", 2);
        let e = check_updates_with(&f.bin, &["/p".into()], &opts(None, false, false)).unwrap_err();
        assert_eq!(e.to_string(), "/p is not a Neutron prefix.");
    }

    #[test]
    fn check_garbage_is_an_error_naming_stderr() {
        let f = fake_output("not json\n", "thread 'main' panicked", 101);
        let e = check_updates_with(&f.bin, &["/p".into()], &opts(None, false, false)).unwrap_err();
        let s = e.to_string();
        assert!(s.contains("exit 101") && s.contains("panicked"), "{s}");
    }

    /// A result that comes with a non-zero exit is still the answer; the code rides along.
    #[test]
    fn check_result_on_a_nonzero_exit_keeps_the_code() {
        let f = fake_output(&format!("{CONTRACT_CHECK}\n"), "", 5);
        let v = check_updates_with(&f.bin, &["/p".into()], &opts(None, false, false)).unwrap();
        assert_eq!(v["exit"], 5);
        assert_eq!(v["supported"], true);
    }

    // --- update ----------------------------------------------------------------------------

    fn upd_opts(to: Option<&str>, no_snapshot: bool) -> UpdateOpts {
        UpdateOpts { to: to.map(str::to_string), no_snapshot }
    }
    fn run_update(f: &Fake, apps: &[&str], o: &UpdateOpts) -> (anyhow::Result<Value>, Vec<Value>) {
        let apps: Vec<String> = apps.iter().map(|a| a.to_string()).collect();
        let mut seen = Vec::new();
        let r = update_stream_with(&f.bin, "/home/u/Neutron Prefixes/Adobe 2026", &apps, o, &mut |v| seen.push(v));
        (r, seen)
    }

    #[test]
    fn update_argv_is_exact() {
        let f = fake_output("{\"event\":\"result\",\"ok\":true,\"prefix\":\"p\",\"apps\":[]}\n", "", 0);
        run_update(&f, &["premiere"], &upd_opts(Some("26.6.0.1"), true)).0.unwrap();
        assert_eq!(argv(&f), ["--json", "update", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026", "premiere",
                              "--to", "26.6.0.1", "--allow-unverified", "--no-snapshot"]);
        run_update(&f, &["premiere", "aftereffects"], &upd_opts(None, false)).0.unwrap();
        assert_eq!(argv(&f), ["--json", "update", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026", "premiere",
                              "aftereffects", "--allow-unverified"], "no --all, no --to");
    }

    #[test]
    fn rollback_names_the_copy_and_returns_a_refusal_as_data() {
        let f = fake_output("{\"event\":\"error\",\"code\":\"app-running\",\"exit\":3,\"message\":\"m\",\"apps_running\":[\"Premiere Pro\"],\"prefix_changed\":false}\n", "", 3);
        let r = rollback_stream_with(&f.bin, "/home/u/Neutron Prefixes/Adobe 2026", "premiere", "20261229T1-PPRO-27.0.0.40", &mut |_| {}).unwrap();
        assert_eq!(argv(&f), ["--json", "rollback", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026", "--app", "premiere", "--snapshot", "20261229T1-PPRO-27.0.0.40", "--with-later"]);
        assert_eq!((&r["ok"], &r["code"], &r["exit"]), (&Value::Bool(false), &Value::from("app-running"), &Value::from(3)));
        assert!(rollback_stream_with(&f.bin, "/p", "premiere", "", &mut |_| {}).is_err(), "never without the copy's id");
    }

    #[test]
    fn update_with_no_apps_is_refused_without_running_mudhut() {
        let f = fake_output("", "", 0);
        let e = run_update(&f, &[], &UpdateOpts::default()).0.unwrap_err();
        assert_eq!(e.to_string(), "no apps to update");
        assert!(argv(&f).is_empty(), "mudhut must not have run");
    }

    #[test]
    fn update_success_streams_progress_then_app_result_then_result() {
        let f = fake_output(concat!(
            r#"{"event":"progress","app":"premiere","stage":"preflight","pct":0,"msg":"Checking"}"#, "\n",
            r#"{"event":"progress","app":"premiere","stage":"download","pct":42,"msg":"Downloading"}"#, "\n",
            "wine: some noise\n",
            r#"{"event":"progress","app":"premiere","stage":"snapshot","pct":60,"msg":"Backing up"}"#, "\n",
            r#"{"event":"app_result","app":"premiere","ok":true,"from":"26.3.0.12","to":"26.5.2.3"}"#, "\n",
            r#"{"event":"result","ok":true,"prefix":"/home/u/Neutron Prefixes/Adobe 2026","apps":[{"app":"premiere","ok":true,"from":"26.3.0.12","to":"26.5.2.3"}]}"#, "\n"),
            "", 0);
        let (r, seen) = run_update(&f, &["premiere"], &upd_opts(Some("26.5.2.3"), false));
        let r = r.unwrap();
        assert_eq!(r["ok"], true);
        assert!(r.get("exit").is_none());
        let kinds: Vec<&str> = seen.iter().map(|v| v["event"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["progress", "progress", "progress", "app_result", "result"]);
        assert_eq!(seen[1]["app"], "premiere");
        assert_eq!(seen[1]["pct"], 42);
        assert_eq!(seen[3]["to"], "26.5.2.3");
    }

    /// Update all with one app failed: the terminal result still arrives (exit 1) and is returned,
    /// so the page can report every app.
    #[test]
    fn update_all_with_one_failure_returns_the_result_and_exit_1() {
        let f = fake_output(concat!(
            r#"{"event":"app_result","app":"premiere","ok":true,"from":"26.3.0.12","to":"26.5.2.3"}"#, "\n",
            r#"{"event":"app_result","app":"aftereffects","ok":false,"state":"unchanged","message":"Adobe's download stopped.","log":"/p/.mudhut/update.log"}"#, "\n",
            r#"{"event":"result","ok":false,"prefix":"/p","apps":[{"app":"premiere","ok":true},{"app":"aftereffects","ok":false,"state":"unchanged"}]}"#, "\n"),
            "", 1);
        let (r, seen) = run_update(&f, &["premiere", "aftereffects"], &UpdateOpts::default());
        let r = r.expect("a result on exit 1 is data");
        assert_eq!(r["exit"], 1);
        assert_eq!(r["apps"][1]["state"], "unchanged");
        assert_eq!(seen.iter().filter(|v| v["event"] == "app_result").count(), 2);
    }

    #[test]
    fn update_refused_while_an_app_runs_is_data_not_failure() {
        let f = fake_output(
            r#"{"event":"error","code":"app-running","exit":3,"prefix_changed":false,"apps_running":["Premiere Pro","After Effects"],"message":"Close Premiere Pro and After Effects first."}
"#, "", 3);
        let r = run_update(&f, &["premiere"], &UpdateOpts::default()).0.unwrap();
        assert_eq!(r["ok"], false);
        assert_eq!(r["code"], "app-running");
        assert_eq!(r["exit"], 3);
        assert_eq!(r["prefix_changed"], false);
        assert_eq!(r["apps_running"][1], "After Effects");
    }

    /// Exits 4, 5 and 6 come as terminal error events; an event without an `exit` field gets the
    /// process's.
    #[test]
    fn update_error_exits_4_5_6_keep_code_and_exit() {
        for (code, exit) in [("needs-runtime", 4), ("network", 5), ("snapshot-space", 6)] {
            let f = fake_output(
                &format!("{{\"event\":\"error\",\"code\":\"{code}\",\"prefix_changed\":false,\"message\":\"m\"}}\n"),
                "", exit);
            let r = run_update(&f, &["photoshop"], &UpdateOpts::default()).0.unwrap();
            assert_eq!(r["code"], code);
            assert_eq!(r["exit"], exit);
            assert_eq!(r["ok"], false);
        }
    }

    #[test]
    fn update_rolled_back_exit_7_and_rollback_failed_exit_8() {
        for (state, exit) in [("rolled_back", 7), ("incomplete", 8)] {
            let f = fake_output(&format!(concat!(
                r#"{{"event":"progress","app":"photoshop","stage":"rollback","pct":95,"msg":"Putting back"}}"#, "\n",
                r#"{{"event":"app_result","app":"photoshop","ok":false,"state":"{0}","message":"m","log":"/p/.mudhut/update.log"}}"#, "\n",
                r#"{{"event":"result","ok":false,"prefix":"/p","apps":[{{"app":"photoshop","ok":false,"state":"{0}"}}]}}"#, "\n"),
                state), "", exit);
            let (r, seen) = run_update(&f, &["photoshop"], &UpdateOpts::default());
            let r = r.unwrap();
            assert_eq!(r["exit"], exit);
            assert_eq!(seen[1]["state"], state);
        }
    }

    #[test]
    fn update_survives_non_utf8_lines() {
        let f = fake(
            "printf 'reg\\377: termin\\202e\\r\\n'\n\
             echo '{\"event\":\"progress\",\"app\":\"premiere\",\"stage\":\"apply\",\"pct\":70,\"msg\":\"x\"}'\n\
             echo '{\"event\":\"result\",\"ok\":true,\"prefix\":\"p\",\"apps\":[]}'\n",
        );
        let (r, seen) = run_update(&f, &["premiere"], &UpdateOpts::default());
        assert_eq!(r.unwrap()["ok"], true);
        assert_eq!(seen.len(), 2);
    }

    #[test]
    fn update_without_a_terminal_object_is_an_error() {
        let f = fake_output(r#"{"event":"progress","app":"premiere","stage":"apply","pct":70,"msg":"x"}
"#, "", 1);
        let e = run_update(&f, &["premiere"], &UpdateOpts::default()).0.unwrap_err();
        assert!(e.to_string().contains("code 1"), "{e}");
    }

    #[test]
    fn update_runs_in_its_own_session() {
        let f = fake(
            "sid=$(cut -d' ' -f6 /proc/$$/stat)\n\
             echo \"{\\\"event\\\":\\\"result\\\",\\\"ok\\\":true,\\\"pid\\\":$$,\\\"sid\\\":$sid}\"\n",
        );
        let r = run_update(&f, &["premiere"], &UpdateOpts::default()).0.unwrap();
        assert_eq!(r["pid"], r["sid"], "{r}");
    }

    #[test]
    fn install_argv_with_yearly_and_speech_options() {
        let f = fake_output("{\"event\":\"result\",\"ok\":true}\n", "", 0);
        let o = InstallOpts { version: Some("27".into()), speech_packs: true, no_speech_pack: true, remove_previous: None, dry_run: false };
        install_stream_with(&f.bin, "premiere", "download", "/p", None, &o, &mut |_| {}).unwrap();
        assert_eq!(argv(&f), ["--json", "install", "premiere", "--method", "download", "--prefix", "/p",
                              "--version", "27", "--allow-unverified", "--speech-packs"],
                   "all languages win: Mud Hut refuses the two flags together");
        let o = InstallOpts { no_speech_pack: true, ..Default::default() };
        install_stream_with(&f.bin, "premiere", "download", "/p", None, &o, &mut |_| {}).unwrap();
        assert_eq!(argv(&f)[7..], ["--allow-unverified", "--no-speech-pack"]);
        install_stream_with(&f.bin, "premiere", "download", "/p", None, &InstallOpts::default(), &mut |_| {}).unwrap();
        assert_eq!(argv(&f), ["--json", "install", "premiere", "--method", "download", "--prefix", "/p", "--allow-unverified"],
                   "speech packs are off unless asked for");
    }

    /// A fake that records every call (one line of arguments each, in `<dir>/calls`) and answers
    /// `install` with `install` and `remove` with `remove` (shell).
    fn fake_install_remove(install: &str, remove: &str) -> Fake {
        let dir = fake_dir();
        let script = format!("echo \"$*\" >> '{}/calls'\ncase \"$2\" in\ninstall) {install} ;;\nremove) {remove} ;;\nesac\n",
                             dir.display());
        fake_in(dir, &script)
    }
    fn calls(f: &Fake) -> Vec<String> {
        std::fs::read_to_string(f.dir.join("calls")).unwrap_or_default().lines().map(str::to_string).collect()
    }
    const INSTALLED: &str = r#"echo '{"event":"result","ok":true,"version":"27.0.0.40","removed_previous":[]}'"#;
    fn yearly(version: &str, dry_run: bool) -> InstallOpts {
        InstallOpts { version: Some("27".into()), remove_previous: Some(version.into()), dry_run, ..InstallOpts::default() }
    }

    /// Premiere Pro 2025 and 2026 installed, 2027 installed with "Remove Premiere Pro 2026": only
    /// 26.3.0.12 may be named. `install --remove-previous` removes every older version.
    #[test]
    fn only_the_named_previous_version_is_removed() {
        let f = fake_install_remove(INSTALLED,
            r#"echo '{"event":"result","ok":true,"app":"premiere","removed":[{"version":"26.3.0.12","year":"2026","removed":true}]}'"#);
        let r = install_stream_with(&f.bin, "premiere", "download", "/p", None, &yearly("26.3.0.12", false), &mut |_| {}).unwrap();
        assert_eq!(calls(&f), ["--json install premiere --method download --prefix /p --version 27 --allow-unverified",
                               "--json remove premiere --prefix /p --version 26.3.0.12"]);
        assert_eq!(r["version"], "27.0.0.40", "the answer is still the install's");
        assert_eq!(r["removed_previous"], serde_json::json!([{"version": "26.3.0.12", "removed": true}]));
    }

    #[test]
    fn a_previous_version_that_stays_is_reported_with_the_reason() {
        let f = fake_install_remove(INSTALLED,
            r#"echo '{"event":"error","code":"not-removable","message":"It was copied without records."}'; exit 1"#);
        let r = install_stream_with(&f.bin, "premiere", "download", "/p", None, &yearly("26.3.0.12", false), &mut |_| {}).unwrap();
        assert_eq!(r["ok"], true, "the new version is installed");
        assert_eq!(r["removed_previous"], serde_json::json!([{"version": "26.3.0.12", "removed": false,
                                                             "message": "It was copied without records."}]));
        // A Mud Hut without `remove` (clap: usage error on stderr, exit 2, nothing on stdout).
        let f = fake_install_remove(INSTALLED, "exit 2");
        let r = install_stream_with(&f.bin, "premiere", "download", "/p", None, &yearly("26.3.0.12", false), &mut |_| {}).unwrap();
        assert_eq!(r["removed_previous"][0]["removed"], false);
        assert!(r["removed_previous"][0]["message"].as_str().unwrap().contains("newer Mud Hut"), "{r}");
    }

    #[test]
    fn nothing_is_removed_unless_the_new_version_installed() {
        for (install, dry_run) in [
            (r#"echo '{"event":"result","ok":false,"message":"m"}'; exit 1"#, false),
            (r#"echo '{"event":"error","message":"no network"}'; exit 5"#, false),
            (r#"echo '{"event":"result","ok":true}'; exit 1"#, false),
            (r#"echo '{"event":"result","ok":true,"dry_run":true}'"#, true),
        ] {
            let f = fake_install_remove(install, "echo '{}'");
            let _ = install_stream_with(&f.bin, "premiere", "download", "/p", None, &yearly("26.3.0.12", dry_run), &mut |_| {});
            assert_eq!(calls(&f).len(), 1, "{install}: only the install may run");
        }
    }

    /// What the finished Mud Hut (build 3c6e464) printed for `check-updates --offline` on two lab
    /// copies and a bad path (lab paths shortened to /lab), shared with the page's tests.
    const REAL_CHECK: &str = include_str!("../../../src/lib/fixtures/check-updates-mudhut-3c6e464.json");

    #[test]
    fn check_passes_the_real_mudhut_output_through() {
        let one_line: Value = serde_json::from_str(REAL_CHECK).unwrap();
        let f = fake_output(&format!("{one_line}\n"), "", 0);
        let ps: Vec<String> = ["/lab/cr/AE2026", "/lab/cr/LrcRelease", "/nonexistent/x"].map(String::from).to_vec();
        let v = check_updates_with(&f.bin, &ps, &opts(None, false, true)).unwrap();
        assert_eq!(v["supported"], true);
        assert_eq!(v["feed"]["fetched_at"], "2026-10-17T02:15:08Z");
        let prem = &v["prefixes"][0]["apps"][1];
        assert_eq!(prem["id"], "premiere");
        assert_eq!(prem["update"]["download_bytes"], 3955197627u64);
        assert_eq!(prem["update"]["changed_bytes"], 3188608272u64);
        assert_eq!(v["prefixes"][1]["apps"][0]["new_major"]["major"], 26);
        assert_eq!(v["prefixes"][2]["ok"], false);
        assert_eq!(v["prefixes"][2]["error"], "This is not a prefix (it has no drive_c folder).");
    }

    /// Collider's exact yearly-install argv against the REAL Mud Hut, with `--dry-run` appended
    /// by the wrapper, so nothing is downloaded or installed (the download path resolves the build
    /// from Adobe's feed, then returns before the lock, the busy check, staging and the installer).
    /// Run in the lab only:
    ///   COLLIDER_REAL_MUDHUT_WRAPPER=<script that sources the lab env and runs
    ///   `exec "$MUDHUT" "$@" --dry-run`> cargo test -- --ignored real_mudhut
    #[test]
    #[ignore]
    fn real_mudhut_takes_the_yearly_install_argv() {
        let bin = std::env::var("COLLIDER_REAL_MUDHUT_WRAPPER").expect("COLLIDER_REAL_MUDHUT_WRAPPER");
        let prefix = std::env::temp_dir().join("collider-real-mudhut-dry-run-prefix");
        let prefix = prefix.to_string_lossy();
        let o = InstallOpts { version: Some("25".into()), speech_packs: false, no_speech_pack: false, remove_previous: None, dry_run: false };
        let mut seen = Vec::new();
        let r = install_stream_with(&bin, "audition", "download", &prefix, None, &o, &mut |v| seen.push(v))
            .expect("the real Mud Hut must accept Collider's argv");
        println!("result: {r}");
        assert_eq!(r["ok"], true);
        assert_eq!(r["dry_run"], true);
        assert!(r["product_version"].as_str().unwrap().starts_with("25."), "{r}");
        assert!(!std::path::Path::new(prefix.as_ref()).exists(), "a dry run must not create the prefix");
    }

    fn run_remove(f: &Fake, version: Option<&str>, dry_run: bool) -> (anyhow::Result<Value>, Vec<Value>) {
        let mut seen = Vec::new();
        let r = remove_stream_with(&f.bin, "mediaencoder", "/home/u/Neutron Prefixes/Adobe 2026", version, dry_run,
                                   &mut |v| seen.push(v));
        (r, seen)
    }

    #[test]
    fn remove_argv_is_exact() {
        let f = fake_output("{\"event\":\"result\",\"ok\":true}\n", "", 0);
        run_remove(&f, None, true).0.unwrap();
        assert_eq!(argv(&f), ["--json", "remove", "mediaencoder", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026", "--dry-run"]);
        run_remove(&f, Some("2025"), true).0.unwrap();
        assert_eq!(argv(&f), ["--json", "remove", "mediaencoder", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026",
                              "--version", "2025", "--dry-run"]);
        run_remove(&f, Some("2026"), false).0.unwrap();
        assert_eq!(argv(&f), ["--json", "remove", "mediaencoder", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026",
                              "--version", "2026"]);
        // An empty year (Lightroom Classic's folder has none) is no --version at all.
        run_remove(&f, Some(" "), false).0.unwrap();
        assert_eq!(argv(&f), ["--json", "remove", "mediaencoder", "--prefix", "/home/u/Neutron Prefixes/Adobe 2026"]);
    }

    /// What the real Mud Hut 0.3.14 prints for `--json remove mediaencoder --dry-run` (cmd_remove).
    #[test]
    fn remove_dry_run_passes_what_it_would_remove_through() {
        let f = fake_output(concat!(
            r#"{"event":"result","ok":true,"dry_run":true,"app":"mediaencoder","prefix":"/p","would_remove":{"version":"26.5.2.2","codex":"26.5","year":"2026","dir":"C:\\Program Files\\Adobe\\Adobe Media Encoder 2026"},"settings_kept":true}"#, "\n"), "", 0);
        let r = run_remove(&f, None, true).0.unwrap();
        assert_eq!(r["dry_run"], true);
        assert_eq!(r["would_remove"]["year"], "2026");
        assert_eq!(r["would_remove"]["dir"], "C:\\Program Files\\Adobe\\Adobe Media Encoder 2026");
        assert_eq!(r["settings_kept"], true);
        assert!(r.get("exit").is_none());
    }

    #[test]
    fn remove_streams_progress_then_the_result() {
        let f = fake_output(concat!(
            r#"{"event":"progress","stage":"remove","pct":20,"msg":"removing Media Encoder 2026 (26.5.2.2) with Adobe's uninstaller (your settings stay)"}"#, "\n",
            "wine: some interleaved line\n",
            r#"{"event":"progress","stage":"provision","pct":80,"msg":"neutron prefix provision"}"#, "\n",
            r#"{"event":"result","ok":true,"app":"mediaencoder","prefix":"/p","removed":[{"version":"26.5.2.2","year":"2026","removed":true}],"settings_kept":true,"provisioned":true}"#, "\n"), "", 0);
        let (r, seen) = run_remove(&f, None, false);
        let r = r.unwrap();
        assert_eq!(r["removed"][0]["removed"], true);
        assert_eq!(r["provisioned"], true);
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[1]["stage"], "provision");
    }

    /// Mud Hut's refusals (an Adobe app is open: exit 3; a copied install, two versions and none
    /// named, not installed: exit 1) are data with its own sentence, never an Err.
    #[test]
    fn remove_refusals_are_data_with_mudhuts_message() {
        for (code, exit, extra) in [
            ("app-running", 3, r#","apps_running":["Photoshop"]"#),
            ("not-removable", 1, r#","dir":"/p/drive_c/Program Files/Adobe/Adobe Audition 2026""#),
            ("ambiguous", 1, r#","versions":["25.6.0.11","26.5.2.2"]"#),
            ("not-installed", 1, ""),
        ] {
            let f = fake_output(&format!(
                "{{\"event\":\"error\",\"code\":\"{code}\",\"exit\":{exit},\"prefix_changed\":false{extra},\"message\":\"Nothing was changed.\"}}\n"),
                "", exit);
            let r = run_remove(&f, None, true).0.unwrap();
            assert_eq!(r["ok"], false, "{code}");
            assert_eq!(r["code"], code);
            assert_eq!(r["exit"], exit);
            assert_eq!(r["prefix_changed"], false);
            assert_eq!(r["message"], "Nothing was changed.");
        }
        // An error event without its own `exit` gets the process's.
        let f = fake_output("{\"event\":\"error\",\"code\":\"bad-prefix\",\"message\":\"m\"}\n", "", 2);
        assert_eq!(run_remove(&f, None, true).0.unwrap()["exit"], 2);
    }

    /// A Mud Hut without `remove` (0.3.13 and older) prints clap's usage on stderr and exits 2.
    #[test]
    fn remove_on_an_older_mudhut_names_the_version_it_needs() {
        let f = fake_output("", "error: unrecognized subcommand 'remove'\n", 2);
        let e = run_remove(&f, None, true).0.unwrap_err();
        assert!(e.to_string().contains("code 2") && e.to_string().contains("0.3.14"), "{e}");
    }

    #[test]
    fn remove_without_an_app_or_prefix_runs_nothing() {
        let f = fake_output("{\"event\":\"result\",\"ok\":true}\n", "", 0);
        assert!(remove_stream_with(&f.bin, "", "/p", None, true, &mut |_| {}).is_err());
        assert!(remove_stream_with(&f.bin, "bridge", " ", None, false, &mut |_| {}).is_err());
        assert!(argv(&f).is_empty(), "mudhut must not have run");
    }

    /// The real removal runs in its own session (closing Collider must not stop Adobe's
    /// uninstaller); the dry run is a quick read and stays in Collider's.
    #[test]
    fn remove_runs_in_its_own_session_and_the_dry_run_does_not() {
        let f = fake(
            "sid=$(cut -d' ' -f6 /proc/$$/stat)\n\
             echo \"{\\\"event\\\":\\\"result\\\",\\\"ok\\\":true,\\\"pid\\\":$$,\\\"sid\\\":$sid}\"\n",
        );
        let r = run_remove(&f, None, false).0.unwrap();
        assert_eq!(r["pid"], r["sid"], "{r}");
        let r = run_remove(&f, None, true).0.unwrap();
        assert_ne!(r["pid"], r["sid"], "{r}");
    }

    /// Collider's remove argv against the REAL Mud Hut, dry run only (nothing changes): a prefix
    /// that is not one is refused as data. Run in the lab only:
    ///   COLLIDER_REAL_MUDHUT=<path to mudhut 0.3.14+> cargo test -- --ignored real_mudhut_remove
    #[test]
    #[ignore]
    fn real_mudhut_remove_dry_run() {
        let bin = std::env::var("COLLIDER_REAL_MUDHUT").expect("COLLIDER_REAL_MUDHUT");
        let prefix = std::env::temp_dir().join("collider-real-mudhut-remove-not-a-prefix");
        let r = remove_stream_with(&bin, "mediaencoder", &prefix.to_string_lossy(), Some("2026"), true, &mut |_| {})
            .expect("the real Mud Hut must accept Collider's remove argv");
        println!("result: {r}");
        assert_eq!(r["ok"], false);
        assert_eq!(r["code"], "bad-prefix");
        assert!(!prefix.exists());
    }

    fn run_speech(f: &Fake, action: &str, langs: &[&str], version: Option<&str>) -> (anyhow::Result<Value>, Vec<Value>) {
        let langs: Vec<String> = langs.iter().map(|l| l.to_string()).collect();
        let mut seen = Vec::new();
        let r = speech_packs_stream_with(&f.bin, action, &langs, "/home/u/Neutron Prefixes/A", "premiere", version, &mut |v| seen.push(v));
        (r, seen)
    }

    #[test]
    fn speech_packs_argv_is_exact() {
        let f = fake_output("{\"event\":\"result\",\"ok\":true}\n", "", 0);
        run_speech(&f, "list", &[], None).0.unwrap();
        assert_eq!(argv(&f), ["--json", "speech-packs", "list", "--prefix", "/home/u/Neutron Prefixes/A", "--app", "premiere"]);
        run_speech(&f, "add", &["en", "pt"], Some("27.0.0.88")).0.unwrap();
        assert_eq!(argv(&f), ["--json", "speech-packs", "add", "en", "pt", "--prefix", "/home/u/Neutron Prefixes/A",
                              "--app", "premiere", "--version", "27.0.0.88"]);
        run_speech(&f, "remove", &["pt"], Some("")).0.unwrap();
        assert_eq!(argv(&f), ["--json", "speech-packs", "remove", "pt", "--prefix", "/home/u/Neutron Prefixes/A", "--app", "premiere"]);
    }

    #[test]
    fn speech_packs_runs_nothing_for_a_call_without_sense() {
        let f = fake_output("{\"event\":\"result\",\"ok\":true}\n", "", 0);
        for (action, langs) in [("add", &[][..]), ("remove", &[][..]), ("list", &["en"][..]), ("install", &["en"][..]), ("add", &["--all"][..])] {
            assert!(run_speech(&f, action, langs, None).0.is_err(), "{action} {langs:?}");
        }
        assert!(argv(&f).is_empty(), "mudhut must not have run");
    }

    /// Adding waits for the apps to close (`waiting`); every refusal and failure is data with its code.
    #[test]
    fn speech_packs_progress_and_errors_are_data() {
        let f = fake_output(concat!(
            r#"{"event":"progress","stage":"waiting","pct":100,"msg":"Speech to Text (English) is downloaded. Close Premiere Pro to finish."}"#, "\n",
            r#"{"event":"result","ok":true,"app":"premiere","added":[{"lang":"en","name":"English"}],"already_installed":[],"provisioned":true}"#, "\n"), "", 0);
        let (r, seen) = run_speech(&f, "add", &["en"], None);
        assert_eq!(r.unwrap()["added"][0]["lang"], "en");
        assert_eq!(seen[0]["stage"], "waiting");
        for (code, exit) in [("ambiguous", 1), ("not-installed", 1), ("not-recorded", 1), ("unknown-language", 1), ("network", 5),
                             ("download-failed", 5), ("app-running", 3)] {
            let f = fake_output(&format!("{{\"event\":\"error\",\"code\":\"{code}\",\"prefix_changed\":false,\"message\":\"m\"}}\n"), "", exit);
            let r = run_speech(&f, "add", &["en"], None).0.unwrap();
            assert_eq!((r["ok"].clone(), r["code"].clone(), r["exit"].clone()), (false.into(), code.into(), exit.into()));
        }
    }

    /// Every run in the fixture the page's tests use too (some captured from the real Mud Hut 1093f76,
    /// see its `about`): each event is streamed, and the last one is the answer, a refusal as data.
    #[test]
    fn speech_packs_play_back_what_mudhut_prints() {
        let all: Value = serde_json::from_str(include_str!("../../../src/lib/fixtures/mudhut-speech-packs.json")).unwrap();
        let mut played = 0;
        for (name, run) in all["runs"].as_object().unwrap() {
            let events = run["events"].as_array().unwrap();
            let lines: String = events.iter().map(|e| format!("{e}\n")).collect();
            let f = fake_output(&lines, "", run["exit"].as_i64().unwrap() as i32);
            let args: Vec<&str> = run["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
            if args[0] != "speech-packs" || name == "add-waiting" {
                continue;   // an install or update; a run that is still waiting
            }
            let langs = if args[1] == "list" { &[][..] } else { &args[2..3] };
            let (r, seen) = run_speech(&f, args[1], langs, None);
            let r = r.unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(seen.len(), events.len(), "{name}");
            let last = events.last().unwrap();
            assert_eq!(r["ok"], last["event"] != "error", "{name}");
            assert_eq!(r["code"], last["code"], "{name}");
            assert_eq!(r["apps"], last["apps"], "{name}");
            played += 1;
        }
        assert!(played >= 14, "{played}");
    }

    /// The missing language pack is a `warning` on a good install (exit 0): the page needs it whole.
    #[test]
    fn install_keeps_the_speech_pack_warning() {
        let all: Value = serde_json::from_str(include_str!("../../../src/lib/fixtures/mudhut-speech-packs.json")).unwrap();
        let events = all["runs"]["install-warning"]["events"].as_array().unwrap();
        let f = fake_output(&events.iter().map(|e| format!("{e}\n")).collect::<String>(), "", 0);
        let r = install_stream_with(&f.bin, "premiere", "download", "/p", None, &InstallOpts::default(), &mut |_| {}).unwrap();
        assert_eq!(&r, events.last().unwrap());
        assert_eq!(r["speech_packs"]["not_added"][0]["lang"], "en");
    }

    #[test]
    fn speech_packs_support_is_asked_without_a_prefix() {
        let f = fake_output("Speech to Text language packs\n", "", 0);
        assert!(speech_packs_supported_with(&f.bin));
        assert_eq!(argv(&f), ["--json", "speech-packs", "--help"]);
        let old = fake_output("", "error: unrecognized subcommand 'speech-packs'\n", 2);
        assert!(!speech_packs_supported_with(&old.bin));
        assert!(run_speech(&old, "list", &[], None).0.is_err());
        assert!(!speech_packs_supported_with("/nonexistent/mudhut"));
    }

    /// Against the REAL Mud Hut (nothing changes: the folder is not a prefix). Run in the lab only:
    ///   COLLIDER_REAL_MUDHUT=<path to mudhut with speech-packs> cargo test -- --ignored real_mudhut_speech
    #[test]
    #[ignore]
    fn real_mudhut_speech_packs() {
        let bin = std::env::var("COLLIDER_REAL_MUDHUT").expect("COLLIDER_REAL_MUDHUT");
        assert!(speech_packs_supported_with(&bin));
        for (action, langs) in [("list", vec![]), ("add", vec!["en".to_string()]), ("remove", vec!["en".to_string()])] {
            let r = speech_packs_stream_with(&bin, action, &langs, "/nonexistent/p", "premiere", Some("2027"), &mut |_| {})
                .expect("the real Mud Hut must accept Collider's speech-packs argv");
            println!("{action}: {r}");
            assert_eq!((r["ok"].clone(), r["code"].clone()), (false.into(), "bad-prefix".into()));
        }
    }

    #[test]
    fn run_json_with_reads_the_last_line() {
        let f = fake("echo '{\"event\":\"note\",\"msg\":\"a\"}'\necho '{\"event\":\"result\",\"apps\":[]}'\n");
        let v = run_json_with(&f.bin, &["apps"]).unwrap();
        assert_eq!(v["event"], "result");
    }
}
