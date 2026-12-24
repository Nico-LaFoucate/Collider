// core/launch.rs
//
// The launch loop, generalized to ANY app in the Neutron catalog. Collider keeps
// one supervised session PER app (several apps can run at once). The flow:
//   1. prefix info         -> health gate
//   2. apply-display-fix   -> ensure DS.DisableDirectXDisplay (idempotent)
//   2b. decoration         -> dark caption + KWin home-position script (best-effort)
//   3. neutron launch <app> -> get the PID to supervise
//   ... app runs ...  4. on exit -> `neutron teardown --app <id>`
//
// NOTE (2026-08-06): step 4 used to be `hwmux start`, a daemon that finalized Premiere's exports.
// That daemon was a WORKAROUND for broken muxing and was retired from the engine when the native
// ucrtbase muxing fix landed (neutron commit 678cb60 "retire collider-hwmux"). Collider was never
// updated, so `neutron hwmux` returned an argparse error and every export-app launch reported
// Failed even though the app came up fine. The step is gone.

use serde::Serialize;
use std::time::{Duration, Instant};
use crate::core::prefix::PrefixInfo;
use crate::neutron::OpenCopy;

/// Where the launch loop is. The UI renders this directly as status.
/// (Variant/field names are still Premiere-flavored from the MVP; the frontend
/// maps them to a progress bar. P2 renames them generically when it touches the UI.)
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "step", content = "detail")]
pub enum LaunchStep {
    Idle,
    Resolving,                 // prefix info
    ApplyingDisplayFix,
    LaunchingPremiere,
    Running { premiere_pid: u32, display: String, neutron_wine: bool },
    Failed { at: String, reason: String },
    Stopped,
}

/// One supervised app session: the app id, its PID, and the prefix it runs in
/// (kept so exit can ask the engine for an app-scoped teardown).
pub struct LaunchSession {
    pub step: LaunchStep,
    pub app_id: String,
    pub pid: Option<u32>,
    prefix: String,
    /// What `pid` runs, and since when.
    exe: String,
    since: Option<Instant>,
    /// A helper that a program left running when it closed: not the program, whoever names it.
    leftover: Option<u32>,
}

/// One variable out of a live process's real environment (`/proc/<pid>/environ`).
/// Used when ADOPTING an app Collider did not start, so its reported state is observed rather
/// than guessed.
///
/// A process whose main thread has ended while others run on reads as empty there; the environment is
/// then read through one of its other threads, as the engine does.
fn proc_env(pid: u32, key: &str) -> Option<String> {
    let read = |p: std::path::PathBuf| std::fs::read(p).ok().filter(|d| !d.is_empty());
    let data = read(format!("/proc/{pid}/environ").into()).or_else(|| {
        std::fs::read_dir(format!("/proc/{pid}/task")).ok()?
            .flatten()
            .find_map(|t| read(t.path().join("environ")))
    })?;
    let want = format!("{key}=");
    data.split(|&b| b == 0)
        .filter_map(|e| std::str::from_utf8(e).ok())
        .find_map(|s| s.strip_prefix(want.as_str()).map(|v| v.to_string()))
}

/// Does `pid` run in `prefix`? By the WINEPREFIX in its own environment; the same folder reached by
/// another path (a symlinked home) counts. False when that cannot be read.
fn runs_in(pid: u32, prefix: &str) -> bool {
    let Some(own) = proc_env(pid, "WINEPREFIX") else { return false };
    own.trim_end_matches('/') == prefix.trim_end_matches('/')
        || matches!((std::fs::canonicalize(&own), std::fs::canonicalize(prefix)), (Ok(a), Ok(b)) if a == b)
}

impl LaunchSession {
    pub fn new() -> Self {
        Self { step: LaunchStep::Idle, app_id: String::new(), pid: None, prefix: String::new(),
               exe: String::new(), since: None, leftover: None }
    }

    /// Run the launch loop for `app_id`. Each failure records WHICH step failed and
    /// the engine's own reason so the UI can show it.
    pub fn launch(
        &mut self,
        app_id: &str,
        prefix: &str,
        project: Option<&str>,
    ) -> &LaunchStep {
        // Already open? Then watch that copy instead of starting a second one, which would hand
        // over to it and exit. With a project the launch goes ahead: the app opens the file.
        if project.is_none() && self.watch_open_copy(app_id, prefix) {
            return &self.step;
        }
        self.app_id = app_id.to_string();
        self.prefix = prefix.to_string();

        // 1. Resolve paths — also the prefix health gate (exit 2 = invalid).
        self.step = LaunchStep::Resolving;
        // The result is only a health gate now — documents_real was the hwmux watch target.
        let _info: PrefixInfo = match PrefixInfo::detect(&prefix.into()) {
            Ok(i) if i.valid => i,
            Ok(_) => return self.fail("resolving", "prefix is not valid"),
            Err(e) => return self.fail("resolving", &e.to_string()),
        };

        // 2. Display fix — idempotent, Premiere-specific, and BEST-EFFORT.
        //
        // This must never abort a launch. It used to: on a prefix where Premiere was installed
        // but had never been run, its Debug Database does not exist yet, the engine returned an
        // error, and this step failed — so NO app in that prefix could launch, because the fix
        // runs on the way into every launch regardless of which app it is. A build tester's
        // entire freshly-installed suite was unlaunchable (2026-08-08).
        //
        // A display preference is cosmetic next to "the application starts at all". If it can't
        // be applied, say so and carry on; the next launch will pick it up.
        self.step = LaunchStep::ApplyingDisplayFix;
        if let Err(e) = crate::neutron::apply_display_fix(prefix) {
            eprintln!("[collider] display fix skipped: {e}");
        }

        // 2b. Best-effort decoration (dark caption + home-position script). Cosmetic;
        //     never block a launch on it.
        let _ = crate::core::decoration::apply(prefix);

        // 3. Launch the app — get the PID to supervise. Scale resolved cockpit-side
        //    (primary monitor); None => the engine auto-detects.
        self.step = LaunchStep::LaunchingPremiere;
        let scale = crate::core::settings::effective_scale();
        let result = match crate::neutron::launch_app(app_id, prefix, project, scale) {
            Ok(r) => r,
            Err(e) => return self.fail("launch", &e.to_string()),
        };
        let pid = result.pid;
        let display = result.display;
        let neutron_wine = result.neutron_wine;
        self.leftover = None;
        self.watch(pid);

        self.step = LaunchStep::Running { premiere_pid: pid, display, neutron_wine };
        &self.step
    }

    fn watch(&mut self, pid: u32) {
        self.pid = Some(pid);
        self.exe = proc_exe(pid);
        self.since = proc_age(pid).and_then(|age| Instant::now().checked_sub(age));
    }

    /// Is the supervised process still alive? kill(pid, 0) — sends no signal, just
    /// checks existence. Returns false if there's no tracked PID.
    /// Adopt an app this session did not start — one launched from the APPLICATION MENU, or left
    /// running by a previous Collider run. Without this, an app started outside Collider is
    /// invisible to it: the card shows "Launch", and clicking would start a SECOND copy.
    ///
    /// Neutron's `apps` reports `running`/`pid` per app (matched on the exe's full path in
    /// /proc/<pid>/cmdline, never a loose name substring), so adopting is just recording that pid
    /// and moving the card to Running. Force quit and clean-exit then work exactly as they do for
    /// an app Collider launched itself.
    pub fn adopt(&mut self, app_id: &str, prefix: &str, pid: u32) -> &LaunchStep {
        // ⛔ REFUSE A DEAD PID. The caller's `running`/`pid` come from the last `apps` refresh and
        // go stale the moment the app exits — most sharply right after a FORCE QUIT. Adopting one
        // of those fabricated a Running card for a process that no longer exists, and since
        // /proc/<pid>/environ was gone with it, the card also claimed "X11" and "Neutron wine
        // missing". Every one of those was invented. If it is not alive, say nothing.
        if !pid_alive(pid) {
            return &self.step;
        }
        // The list names a program's leftover helper as the program for as long as the helper runs.
        if self.leftover == Some(pid) {
            return &self.step;
        }
        // ⛔ AND A PID OF ANOTHER PREFIX. The list it comes from can be the one of the prefix the
        // user just switched away from; Force quit on this card would then kill the other
        // prefix's app, with its unsaved work.
        if !runs_in(pid, prefix) {
            return &self.step;
        }
        self.app_id = app_id.to_string();
        self.prefix = prefix.to_string();
        self.watch(pid);
        // ⛔ ASK THE PROCESS, do not assume. The first cut filled these in with a placeholder
        // ("adopted", neutron_wine: true) — and the card renders
        // `display === "wayland" ? "Wayland" : "X11"`, so a placeholder displayed as a confident
        // "X11" for a session that was actually Wayland. A fabricated value shown as fact is
        // worse than no value: the user reported it immediately, and rightly.
        // /proc/<pid>/environ is the process's real environment, so it is the real answer.
        let display = if proc_env(pid, "WAYLAND_DISPLAY").is_some() {
            "wayland".to_string()
        } else if proc_env(pid, "DISPLAY").is_some() {
            "x11".to_string()
        } else {
            "unknown".to_string()
        };
        // Ours iff the running binary came out of a Neutron runtime.
        let neutron_wine = std::fs::read_link(format!("/proc/{pid}/exe"))
            .map(|p| p.to_string_lossy().contains("/neutron/runtimes/"))
            .unwrap_or(false)
            || proc_env(pid, "NEUTRON_WINE_VERSION").is_some();

        self.step = LaunchStep::Running { premiere_pid: pid, display, neutron_wine };
        &self.step
    }

    /// Is `app_id` open in `prefix`, by this session's own pid or by the engine's answer? If so
    /// this session watches it. When the engine cannot say, the answer is no; also when only something
    /// from a program's folder runs, which can be a helper: the program is started then.
    fn watch_open_copy(&mut self, app_id: &str, prefix: &str) -> bool {
        let watching = matches!(self.step, LaunchStep::Running { .. });
        if watching && self.app_id == app_id && self.prefix == prefix && self.is_alive() {
            return true;
        }
        match crate::neutron::running_copy(app_id, prefix) {
            Ok(Some(OpenCopy { pid, own_exe: true })) => {
                self.adopt(app_id, prefix, pid);
                self.pid == Some(pid)
            }
            _ => false,
        }
    }

    pub fn is_alive(&self) -> bool {
        match self.pid {
            Some(pid) => pid_alive(pid),
            None => false,
        }
    }

    /// The frontend's liveness poll found the watched process gone: reset to Idle so the button
    /// returns to "Launch", and let the engine clear away what the app left running.
    ///
    /// The watched process is not the app. A second copy hands over to the one already open and
    /// exits, a launcher starts the program and exits, an app restarts itself. The engine's
    /// teardown closes EVERY process of the app, and kills it when it does not close in time, save
    /// question or not. So the engine is asked first, for a few seconds: a copy that is open is
    /// watched from here on. The teardown runs only once the engine says the app is closed, and
    /// never when it cannot say. An app opened again after that answer is left alone by the engine
    /// (`--if-exited`), and watched.
    ///
    /// It never runs for a program: the engine takes a program to be everything run from its
    /// folder, and another program the user has open can share that folder.
    pub fn clean_exit(&mut self) -> &LaunchStep {
        if self.pid.is_none() || self.is_alive() {
            return &self.step;
        }
        let (app_id, prefix) = (self.app_id.clone(), self.prefix.clone());
        let mut closed = false;
        for check in 0..EXIT_CHECKS {
            if check > 0 {
                std::thread::sleep(EXIT_CHECK_WAIT);
            }
            match crate::neutron::running_copy(&app_id, &prefix) {
                Ok(Some(open)) if !self.is_the_program(open) => {
                    self.leftover = Some(open.pid);
                    closed = true;
                }
                Ok(Some(OpenCopy { pid, .. })) => {
                    self.adopt(&app_id, &prefix, pid);
                    if self.pid == Some(pid) {
                        return &self.step;
                    }
                    closed = false;
                }
                Ok(None) => closed = true,
                Err(e) => {
                    eprintln!("[collider] could not ask whether {app_id} is still open: {e}");
                    closed = false;
                }
            }
        }
        if closed && !app_id.starts_with("program-") && !prefix.is_empty() {
            if let Err(e) = crate::neutron::teardown_app(&app_id, &prefix, false) {
                eprintln!("[collider] teardown of {app_id} failed: {e}");
                if let Ok(Some(OpenCopy { pid, .. })) = crate::neutron::running_copy(&app_id, &prefix) {
                    self.adopt(&app_id, &prefix, pid);
                    if self.pid == Some(pid) {
                        return &self.step;
                    }
                }
            }
        }
        self.pid = None;
        self.step = LaunchStep::Idle;
        &self.step
    }

    /// The watched process has ended: is `open` the program still, or a helper it left? A process of
    /// the program's own exe is the program. One that only runs from its folder is the program when
    /// the watched process ran the same exe (it restarted), or was a launcher: that starts the program
    /// and ends within moments, while a program the user has closed was open for longer.
    fn is_the_program(&self, open: OpenCopy) -> bool {
        open.own_exe
            || (!self.exe.is_empty() && proc_exe(open.pid) == self.exe)
            || self.since.is_none_or(|t| t.elapsed() < LAUNCHER_LIFE)
    }

    /// Force quit: the process group has already been signalled, so the engine's graceful WM_CLOSE
    /// wait (up to 25 s) is skipped; there is nothing left to close politely.
    fn teardown(&mut self) -> &LaunchStep {
        // Ask the ENGINE to tear this app down, app-scoped. A bare kill_group(pid) — which is all
        // this used to do — leaves Adobe's per-app helpers behind, and those orphans accumulate
        // across launches and wedge the NEXT app (Lightroom deadlocks on ntdll's loader_section
        // behind them). The engine kills only what belongs to THIS app, so the other apps sharing
        // the prefix keep running, and it sweeps the shared daemons itself when the last one exits.
        if !self.prefix.is_empty() {
            if let Err(e) = crate::neutron::teardown_app(&self.app_id, &self.prefix, true) {
                eprintln!("[collider] teardown of {} failed: {e}", self.app_id);
            }
        }
        // Belt-and-suspenders: if the process somehow lingers, signal its group.
        if let Some(pid) = self.pid {
            if pid_alive(pid) {
                let _ = kill_group(pid);
            }
        }
        self.pid = None;
        self.step = LaunchStep::Idle;
        &self.step
    }

    /// The manual escape hatch: the app is hung and the user picked "Force quit".
    /// Kill the app's process group, then clean up.
    pub fn force_quit(&mut self) -> &LaunchStep {
        if let Some(pid) = self.pid {
            let _ = kill_group(pid);
        }
        self.teardown()
    }

    fn fail(&mut self, at: &str, reason: &str) -> &LaunchStep {
        self.step = LaunchStep::Failed { at: at.to_string(), reason: reason.to_string() };
        &self.step
    }
}

/// How often, and how far apart, clean_exit asks the engine before it takes an app as closed.
const EXIT_CHECKS: u32 = 3;
const EXIT_CHECK_WAIT: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 1000 });
/// A program's Start-menu launcher ends sooner than this (Filmora's, CapCut's: seconds).
const LAUNCHER_LIFE: Duration = Duration::from_secs(60);

/// The program `pid` runs, by the Windows path Wine puts first in its command line; "" when gone.
fn proc_exe(pid: u32) -> String {
    let line = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
    String::from_utf8_lossy(line.split(|&b| b == 0).next().unwrap_or_default()).replace('\\', "/").to_lowercase()
}

/// How long `pid` has been running.
fn proc_age(pid: u32) -> Option<Duration> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let started: f64 = stat.rsplit(')').next()?.split_whitespace().nth(19)?.parse().ok()?;
    let up: f64 = std::fs::read_to_string("/proc/uptime").ok()?.split_whitespace().next()?.parse().ok()?;
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) } as f64;
    Duration::try_from_secs_f64((up - started / ticks).max(0.0)).ok()
}

/// kill(pid, 0): no signal sent, just checks whether the process exists.
fn pid_alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

/// Kill the whole process group (negative PID) with SIGTERM so children — the
/// app process tree spawned detached via start_new_session — go down too.
fn kill_group(pid: u32) -> std::io::Result<()> {
    let r = unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGTERM) };
    if r == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

impl Default for LaunchSession {
    fn default() -> Self { Self::new() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::neutron::tests::FakeNeutron;
    use std::process::{Child, Command};

    /// A process that stands for an open app: `sleep` with the prefix in its environment.
    struct App(Child);
    impl App {
        fn open(prefix: &str) -> Self {
            let app = App(Command::new("sleep").arg("60").env("WINEPREFIX", prefix).spawn().unwrap());
            // spawn() can return a moment before the kernel shows the new process's environment.
            while proc_env(app.pid(), "WINEPREFIX").is_none() {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            app
        }
        fn pid(&self) -> u32 { self.0.id() }
        fn close(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    impl Drop for App {
        fn drop(&mut self) { self.close(); }
    }

    /// `neutron --json apps` answering with one app (or program) of `id`.
    fn apps_json(id: &str, pid: Option<u32>) -> String {
        let list = if id.starts_with("program-") { "programs" } else { "apps" };
        serde_json::json!({ "ok": true, list: [{ "id": id, "running": pid.is_some(), "pid": pid }] }).to_string()
    }
    fn answering(id: &str, pid: Option<u32>) -> FakeNeutron {
        FakeNeutron::new(&format!(
            "case \"$2\" in apps) echo '{}';; *) echo '{{\"ok\":true}}';; esac", apps_json(id, pid)))
    }
    fn torn_down(cli: &FakeNeutron) -> bool {
        cli.calls().iter().any(|c| c.contains("teardown"))
    }
    /// A session whose watched process has ended.
    fn ended(app_id: &str, prefix: &str) -> LaunchSession {
        let mut s = LaunchSession::new();
        let mut app = App::open(prefix);
        s.adopt(app_id, prefix, app.pid());
        assert!(matches!(s.step, LaunchStep::Running { .. }));
        app.close();
        assert!(!s.is_alive());
        s
    }

    #[test]
    fn the_watched_process_ending_does_not_close_the_copy_still_open() {
        // Photoshop opened from the app menu; a second copy started here handed over and exited.
        let open = App::open("/p/a");
        let cli = answering("photoshop", Some(open.pid()));
        let mut s = ended("photoshop", "/p/a");
        assert!(matches!(s.clean_exit(), LaunchStep::Running { premiere_pid, .. } if *premiere_pid == open.pid()));
        assert_eq!(s.pid, Some(open.pid()));
        assert!(!torn_down(&cli), "{:?}", cli.calls());
        assert!(pid_alive(open.pid()));
    }

    #[test]
    fn an_app_that_comes_back_a_moment_later_is_picked_up() {
        // The first answer says closed (a restart, or a launcher handing over), the next one open.
        let open = App::open("/p/a");
        let cli = FakeNeutron::new(&format!(
            "case \"$2\" in apps) if [ -e \"$dir/again\" ]; then echo '{}'; else : > \"$dir/again\"; echo '{}'; fi;; \
             *) echo '{{\"ok\":true}}';; esac",
            apps_json("photoshop", Some(open.pid())), apps_json("photoshop", None)));
        let mut s = ended("photoshop", "/p/a");
        assert!(matches!(s.clean_exit(), LaunchStep::Running { .. }));
        assert_eq!(s.pid, Some(open.pid()));
        assert!(!torn_down(&cli));
    }

    #[test]
    fn a_closed_adobe_app_is_cleaned_up_without_force() {
        let cli = answering("photoshop", None);
        let mut s = ended("photoshop", "/p/a");
        assert_eq!(*s.clean_exit(), LaunchStep::Idle);
        let calls = cli.calls();
        assert_eq!(calls.last().unwrap(), "--json teardown --app photoshop --prefix /p/a --if-exited");
        assert_eq!(s.pid, None);
    }

    #[test]
    fn nothing_is_closed_when_the_engine_cannot_say_or_nothing_is_watched() {
        let cli = FakeNeutron::new("echo '{\"ok\":false,\"reason\":\"busy\"}'; exit 1");
        let mut s = ended("photoshop", "/p/a");
        assert_eq!(*s.clean_exit(), LaunchStep::Idle);
        assert!(!torn_down(&cli), "{:?}", cli.calls());
        // Nothing watched: not even a question.
        let before = cli.calls().len();
        s.clean_exit();
        assert_eq!(cli.calls().len(), before);
        // Still open: it stays Running.
        let open = App::open("/p/a");
        s.adopt("photoshop", "/p/a", open.pid());
        assert!(matches!(s.clean_exit(), LaunchStep::Running { .. }));
        assert_eq!(cli.calls().len(), before);
    }

    #[test]
    fn a_helper_given_the_apps_path_is_not_the_app() {
        // An older CLI answers with the app's crash reporter, which is still up after the app closed.
        use std::os::unix::process::CommandExt;
        let exe = "/p/a/drive_c/Program Files/Adobe/Adobe Photoshop 2026/Photoshop.exe";
        let run = |argv0: &str| {
            let app = App(Command::new("sleep").arg0(argv0).arg("60").env("WINEPREFIX", "/p/a").spawn().unwrap());
            while proc_env(app.pid(), "WINEPREFIX").is_none() {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            app
        };
        let cli = |pid: u32| FakeNeutron::new(&format!(
            "case \"$2\" in apps) echo '{}';; *) echo '{{\"reason\":\"no\"}}'; exit 2;; esac",
            serde_json::json!({ "ok": true, "apps": [{ "id": "photoshop", "running": true, "pid": pid, "exe": exe }] })));
        let helper = run(r"C:\Program Files\Adobe\Adobe Photoshop 2026\Adobe Crash Processor.exe");
        let fake = cli(helper.pid());
        let mut s = ended("photoshop", "/p/a");
        assert_eq!(*s.clean_exit(), LaunchStep::Idle);
        assert!(!torn_down(&fake), "the app itself may be open too");
        // Launch is not held up by it (`prefix info` refuses here, so nothing is started).
        assert!(matches!(s.launch("photoshop", "/p/a", None), LaunchStep::Failed { at, .. } if at == "resolving"));
        drop(fake);
        let app = run(r"C:\Program Files\Adobe\Adobe Photoshop 2026\photoshop.exe");
        let _fake = cli(app.pid());
        assert!(matches!(s.launch("photoshop", "/p/a", None), LaunchStep::Running { .. }));
    }

    #[test]
    fn closing_a_program_leaves_the_programs_that_share_its_folder() {
        // Harmony and Play are run from one folder, and the engine's teardown takes the folder.
        let cli = answering("program-play", None);
        let mut s = ended("program-play", "/p/a");
        assert_eq!(*s.clean_exit(), LaunchStep::Idle);
        assert!(!torn_down(&cli), "{:?}", cli.calls());
        // Force quit still closes it.
        let open = App::open("/p/a");
        s.adopt("program-play", "/p/a", open.pid());
        s.force_quit();
        assert!(cli.calls().last().unwrap().contains("teardown --app program-play --prefix /p/a --force"));
    }

    #[test]
    fn an_app_opened_again_while_it_is_cleaned_up_is_watched() {
        // Closed, says the engine three times; then its teardown finds the app open again and refuses.
        let open = App::open("/p/a");
        let cli = FakeNeutron::new(&format!(
            "case \"$2\" in apps) if [ -e \"$dir/again\" ]; then echo '{}'; else echo '{}'; fi;; \
             *) : > \"$dir/again\"; echo '{{\"ok\":false,\"reason\":\"Photoshop.exe is open\"}}'; exit 3;; esac",
            apps_json("photoshop", Some(open.pid())), apps_json("photoshop", None)));
        let mut s = ended("photoshop", "/p/a");
        assert!(matches!(s.clean_exit(), LaunchStep::Running { premiere_pid, .. } if *premiere_pid == open.pid()));
        assert!(cli.calls().iter().any(|c| c.ends_with("--if-exited")), "{:?}", cli.calls());
        assert!(pid_alive(open.pid()));
    }

    #[test]
    fn a_cli_without_if_exited_still_cleans_up() {
        let cli = FakeNeutron::new(&format!(
            "case \"$*\" in *apps*) echo '{}';; *--if-exited) echo 'neutron: error: unrecognized arguments: --if-exited' >&2; \
             exit 2;; *) echo '{{\"ok\":true}}';; esac", apps_json("photoshop", None)));
        assert_eq!(*ended("photoshop", "/p/a").clean_exit(), LaunchStep::Idle);
        assert_eq!(cli.calls().last().unwrap(), "--json teardown --app photoshop --prefix /p/a");
    }

    #[test]
    fn a_helper_a_program_leaves_behind_is_not_the_program() {
        let helper = App::open("/p/a");
        let cli = FakeNeutron::new(&format!(
            "case \"$2\" in apps) echo '{}';; *) echo '{{\"reason\":\"no\"}}'; exit 2;; esac",
            serde_json::json!({ "ok": true, "programs":
                [{ "id": "program-x", "running": true, "pid": helper.pid(), "own_exe": false }] })));
        // The program was open for an hour, then the user closed it.
        let mut s = ended("program-x", "/p/a");
        s.exe = "c:/x/x.exe".into();
        s.since = Instant::now().checked_sub(Duration::from_secs(3600));
        assert_eq!(*s.clean_exit(), LaunchStep::Idle);
        assert!(!torn_down(&cli), "{:?}", cli.calls());
        // The list keeps naming the helper: the card stays on Launch, and Launch starts the program
        // (`prefix info` refuses here, so nothing is started).
        assert_eq!(*s.adopt("program-x", "/p/a", helper.pid()), LaunchStep::Idle);
        assert!(matches!(s.launch("program-x", "/p/a", None), LaunchStep::Failed { at, .. } if at == "resolving"));
        // A launcher ends moments after it started the program: that is watched from here on.
        let mut s = ended("program-x", "/p/a");
        s.exe = "c:/x/launcher.exe".into();
        assert!(matches!(s.clean_exit(), LaunchStep::Running { .. }));
        assert_eq!(s.pid, Some(helper.pid()));
        // So is a program that restarted itself, however long it was open.
        let mut s = ended("program-x", "/p/a");
        s.exe = proc_exe(helper.pid());
        s.since = Instant::now().checked_sub(Duration::from_secs(3600));
        assert!(matches!(s.clean_exit(), LaunchStep::Running { .. }));
    }

    #[test]
    fn the_age_of_a_process() {
        let app = App::open("/p/a");
        assert!(proc_age(app.pid()).unwrap() < Duration::from_secs(30));
        assert!(proc_age(1).unwrap() > proc_age(app.pid()).unwrap());
        assert_eq!(proc_exe(app.pid()), "sleep");
    }

    #[test]
    fn launch_shows_the_copy_that_is_already_open() {
        let open = App::open("/p/a");
        let cli = answering("photoshop", Some(open.pid()));
        let mut s = LaunchSession::new();
        assert!(matches!(s.launch("photoshop", "/p/a", None), LaunchStep::Running { .. }));
        assert_eq!(s.pid, Some(open.pid()));
        assert_eq!(cli.calls(), ["--json apps --prefix /p/a"]);
        // Asked again while that one is watched: nothing is started and nothing is asked.
        assert!(matches!(s.launch("photoshop", "/p/a", None), LaunchStep::Running { .. }));
        assert_eq!(cli.calls().len(), 1);
        // A launch that failed while the app was open is not the answer for the next one.
        s.fail("launch", "no");
        assert!(matches!(s.launch("photoshop", "/p/a", None), LaunchStep::Running { .. }));
        assert_eq!(s.pid, Some(open.pid()));
    }

    #[test]
    fn launch_goes_ahead_when_the_app_is_not_open() {
        // `prefix info` refuses here, so the launch stops at its first step and starts nothing.
        for apps in [format!("echo '{}'", apps_json("photoshop", None)), "exit 1".to_string()] {
            let cli = FakeNeutron::new(&format!(
                "case \"$2\" in apps) {apps};; *) echo '{{\"reason\":\"no\"}}'; exit 2;; esac"));
            let mut s = LaunchSession::new();
            assert!(matches!(s.launch("photoshop", "/p/a", None), LaunchStep::Failed { at, .. } if at == "resolving"));
            assert_eq!(cli.calls().last().unwrap(), "--json prefix info /p/a");
        }
    }

    #[test]
    fn a_process_of_another_prefix_is_not_adopted() {
        let a = App::open("/p/a");
        let mut s = LaunchSession::new();
        assert_eq!(*s.adopt("photoshop", "/p/b", a.pid()), LaunchStep::Idle);
        assert_eq!(s.pid, None);
        assert_eq!(*s.adopt("photoshop", "/p/a2", a.pid()), LaunchStep::Idle);
        assert!(matches!(s.adopt("photoshop", "/p/a/", a.pid()), LaunchStep::Running { .. }));
        // The same folder by another path (a symlinked home) is the same prefix.
        let tmp = std::env::temp_dir().join(format!("collider-adopt-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("real")).unwrap();
        std::os::unix::fs::symlink(tmp.join("real"), tmp.join("link")).unwrap();
        let real = App::open(tmp.join("real").to_str().unwrap());
        let mut s = LaunchSession::new();
        assert!(matches!(s.adopt("photoshop", tmp.join("link").to_str().unwrap(), real.pid()), LaunchStep::Running { .. }));
        std::fs::remove_dir_all(&tmp).ok();
    }
}
