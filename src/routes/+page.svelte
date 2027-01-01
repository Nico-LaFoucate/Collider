<script>
  import { t, tr, locale, setLocale, resolveLocale, systemLocale, LOCALE_LABELS, listSeparator, joinComma, joinAnd, splitPlaceholder } from "$lib/i18n";
  import { prefixInfo, doctor, listApps,
           getSettings, setSettings, settingsLocation, detectScale, getThemePresets, getIconSets,
           importIconSet, versions, neutronSetup, neutronUninstall, neutronUninstallPlan, appimagePath,
           mudhutApps, installApp, installTarget, workingPrefix,
           listPrefixes, discoverPrefixes, addPrefix, removePrefix, renamePrefix,
           selectPrefix, provisionPrefix, fontsCheck, fontsRepair, closePrefix, programsInstall, programsDotnet, chooseFolder,
           programsPrefixTarget, createProgramsPrefix, openPrefixTool, trashPrefix, forgetMissingPrefix } from "$lib/api.js";
  import AppCard from "$lib/AppCard.svelte";
  import LogHost from "$lib/LogHost.svelte";
  import PrefixSwitcher from "$lib/PrefixSwitcher.svelte";
  import { shortPath } from "$lib/prefix-path.js";
  import { versionChoice, englishOption, mudHutTarget, newPrefixPath } from "$lib/install-choice.js";
  import { updateSummary, shouldUpdateAgain, uninstallSummary } from "$lib/neutron-logic.js";
  import UpdateDialog from "$lib/UpdateDialog.svelte";
  import RemoveDialog from "$lib/RemoveDialog.svelte";
  import SpeechDialog from "$lib/SpeechDialog.svelte";
  import SpeechNote from "$lib/SpeechNote.svelte";
  import ReportDialog from "$lib/ReportDialog.svelte";
  import PluginsPanel from "$lib/PluginsPanel.svelte";
  import SupportPanel from "$lib/SupportPanel.svelte";
  import { upd, startUpdateChecks, stopUpdateChecks, setUpdateHooks, check, checkNow,
           runUpdate, runRollback, runYearlyInstall, runWizardInstall, targetLabels, anyJob, outcomeFor, checkSpeechSupport, ukey } from "$lib/updates.svelte.js";
  import { plug } from "$lib/plugin-job.svelte.js";
  import { updateAllPlan, readyUpdates, canUpdate, blockedLines, installedProblem, prefixSummary, readyCount, activeUpdate, waitSentence,
           cardView, joinNames, installedLabel, targetLabel, upToSize, downloadDetail, prefixError,
           SPEECH_APPS, SPEECH_LABEL, SPEECH_HELP, SPEECH_ENGLISH_HELP, speechEnglishLabel, speechFlags, speechReason, progressNote, installNote,
           nextProgress, stageLabel, rowKey, backTarget, againRows, relatedRows } from "$lib/updates-logic.js";
  import { open } from "@tauri-apps/plugin-dialog";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { onMount, onDestroy } from "svelte";

  // --- window chrome ---
  // Collider draws its own title bar (DECISIONS C34, option A): the window is undecorated, the
  // empty strip along the top drags it (double-click maximizes, via data-tauri-drag-region), and
  // the three buttons at its right are ours. `maximized` picks the restore glyph and hides the
  // resize handles while there is nothing to resize.
  const win = getCurrentWindow();
  let maximized = $state(false);
  onMount(() => {
    let unlisten = null;
    const sync = () => win.isMaximized().then((m) => (maximized = m)).catch(() => {});
    sync();
    win.onResized(sync).then((u) => (unlisten = u)).catch(() => {});
    return () => { if (unlisten) unlisten(); };
  });

  // --- close guard ---
  // Closing the window ends Collider, and with it the reading end of every running job's output.
  // `neutron` stops at its next write when that happens (it treats a closed pipe as "the reader
  // left", bin/neutron main()), so a Neutron update or a provision stops partway. Ask first.
  // Every way of closing (our button, the compositor's close, Alt+F4) arrives here: with a
  // listener registered, Tauri holds the close and this handler decides (`destroy()` needs
  // core:window:allow-destroy, granted in capabilities/default.json).
  let closeGuard = $state(null);   // null, or the busyJobs() list shown in the dialog
  onMount(() => {
    let unlisten = null;
    win.onCloseRequested((e) => {
      const jobs = busyJobs();
      if (jobs.length) { e.preventDefault(); closeGuard = jobs; }
    }).then((u) => (unlisten = u)).catch(() => {});
    return () => { if (unlisten) unlisten(); };
  });
  function closeAnyway() { closeGuard = null; win.destroy().catch(() => {}); }

  // What would be cut off by closing now, one plain sentence each.
  function busyJobs() {
    const jobs = [];
    for (const [p, j] of Object.entries(upd.jobs)) {
      const pname = prefixes.find((x) => x.path === p)?.name ?? p;
      if (j.kind === "install") {
        jobs.push(t("{app} is installing in “{prefix}”. If you close Collider now, the install can stop partway, and you would need to start it again.",
                   { app: j.label, prefix: pname }));
      } else if (j.kind === "remove") {
        jobs.push(t("{app} is being removed from “{prefix}”. Close Collider after that finishes.", { app: j.label, prefix: pname }));
      } else if (j.kind === "rollback") {
        jobs.push(t("{app} is going back to its previous version in “{prefix}”. If you close Collider, that keeps going.",
                   { app: upd.prefixes[p]?.apps?.find((a) => a.id === j.apps[0])?.name ?? j.apps[0], prefix: pname }));
      } else {
        const names = joinNames(j.apps.map((id) => upd.prefixes[p]?.apps?.find((a) => a.id === id)?.name ?? id));
        if (j.later) {
          jobs.push(t("{apps} are updating in “{prefix}”, one after another. If you close Collider, the one in progress keeps going, and the others are not updated.",
                     { apps: names, prefix: pname }));
        } else jobs.push(j.apps.length === 1
          ? t("{app} is updating in “{prefix}”. If you close Collider, the update keeps going, and Collider shows it again when you open it.",
              { app: names, prefix: pname })
          : t("{apps} are updating in “{prefix}”. If you close Collider, the update keeps going, and Collider shows it again when you open it.",
              { apps: names, prefix: pname }));
      }
    }
    if (nrun.phase === "running") {
      jobs.push(nrun.kind === "update"
        ? t("Neutron is updating. If you close Collider now, the update stops partway.")
        : t("Neutron is being set up. If you close Collider now, setup stops partway."));
    }
    if (uninstalling) {
      jobs.push(t("Neutron is being uninstalled. If you close Collider now, it can stop partway."));
    }
    if (progInstall.running) {
      jobs.push(t("{program} is installing a program. Close Collider after its installer finishes.",
                  { program: progInstall.name }));
    }
    if (plug.running) {
      const at = plug.running.prefix;
      jobs.push(t("Plugins are being installed in “{prefix}”. Close Collider after that finishes.",
                  { prefix: prefixes.find((p) => p.path === at)?.name ?? at }));
    }
    if (dotnetJob.running) {
      jobs.push(t("Microsoft .NET Framework 4.8 is being added to this prefix. If you close Collider now, it stops partway."));
    }
    if (progPrefix.running) {
      jobs.push(t("A prefix for other programs is being set up. If you close Collider now, it stops partway, and you would need to set it up again."));
    }
    if (provisioning) {
      const name = prefixes.find((p) => p.path === provisioning)?.name ?? provisioning;
      jobs.push(t("“{prefix}” is being provisioned. If you close Collider now, provisioning stops partway; run Provision again afterward.",
                  { prefix: name }));
    }
    return jobs;
  }
  // An undecorated GTK window has no resize border of its own (tao's edge hit-test sits on the GTK
  // window, under the webview), so thin handles along the page edge start the compositor's resize
  // for the matching direction. [css class, Tauri ResizeDirection]
  const EDGES = [
    ["n", "North"], ["s", "South"], ["e", "East"], ["w", "West"],
    ["nw", "NorthWest"], ["ne", "NorthEast"], ["sw", "SouthWest"], ["se", "SouthEast"],
  ];
  function resizeFrom(direction) {
    return (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      win.startResizeDragging(direction).catch(() => {});
    };
  }

  // --- state ---
  // The working prefix is RESOLVED AT STARTUP, never hardcoded: the user's saved choice if
  // they have one, else whatever the engine's default resolves to ($HOME/.premiere2025).
  // This was previously a literal "~/.premiere2025", which meant that on anyone
  // else's machine Collider opened against a nonexistent path and showed an empty library
  // with no way to fix it. null = not resolved yet.
  let prefix = $state(null);
  let prefixValid = $state(true);   // false => show first-run setup instead of an empty library
  let defaultNewPrefix = $state(""); // where a NEW prefix should go, per the backend

  // --- prefix registry (Prefixes tab) ---
  let prefixes = $state([]);         // [{ name, path, valid, selected, apps }]
  let discovered = $state([]);       // [{ name, path }] found on disk, not registered
  let renaming = $state(null);       // path currently being renamed
  let renameText = $state("");
  let provisioning = $state(null);   // path currently provisioning
  let provProgress = $state({ pct: 0, msg: "" });
  // Fonts row per prefix: path -> the engine's verdict ({status, summary, checks, ...}) or
  // null while unknown. Filled by loadFonts() after the registry loads; the engine's check is
  // read-only and never starts wine, so running it for every prefix on tab open is free.
  let fonts = $state({});
  let repairingFonts = $state(null);   // path whose fonts are being repaired
  // First run without Adobe: `neutron prefix create` makes an empty prefix for other programs. The CLI picks the
  // folder (programsTarget, from its --dry-run) and does all the work; Collider shows its progress.
  let programsTarget = $state("");
  let progPrefix = $state({ running: false, pct: 0, msg: "", err: null });
  // Prefixes tab: the prefix whose Remove is being confirmed, and one being removed.
  let confirmTrash = $state(null);
  let trashing = $state(null);
  let confirmForget = $state(null);   // a prefix whose folder is missing
  let confirmClose = $state(null);    // the prefix whose Close all is being confirmed
  let closing = $state(null);         // path of the prefix being closed
  let prefixMsg = $state(null);
  let info = $state(null);        // prefix info result (shared across cards)
  let health = $state(null);      // doctor result
  let error = $state(null);
  let apps = $state([]);          // installed apps from listApps() → one card each
  // The other Windows programs in the prefix (`neutron programs`), shown beneath the Adobe apps (C166).
  let programs = $state([]);
  let progInstall = $state({ running: false, name: null, msg: null, err: null });
  // Microsoft .NET Framework 4.8, added to the prefix only when asked (C169): offered when a program needs it.
  let dotnet48 = $state(false);
  let dotnetJob = $state({ running: false, msg: null, err: null });
  let dotnetNeeded = $derived(dotnet48 ? [] : programs.filter((p) => p.needs_dotnet === "4.8").map((p) => p.name));
  let refreshing = $state(false); // header Refresh button state
  // `apps`, `programs` and `dotnet48` belong to ONE prefix, `listedPrefix`; the page shows them only while that is the
  // prefix in use. A card adopts the running app it is given, so the last prefix's list under the new one would show
  // an app Running that is not open there.
  let listedPrefix = $state(null);    // the prefix they were read from (showApps())
  const listed = $derived(listedPrefix !== null && listedPrefix === prefix);
  let refreshRun = 0;             // the newest refresh; an older one's answers are dropped

  // --- view switching + Preferences (settings) ---
  let view = $state("apps");                    // "apps" | "plugins" | "prefixes" | "mudhut" | "preferences" | "support"

  // --- Mud Hut installer ---
  // Which install method the user picked in the Mud Hut tab. null = show the menu. No method
  // needs an Adobe sign-in; licensing happens inside the app on first launch.
  let mhMethod = $state(null);   // null | "windows" | "offline" | "download"

  // --- Mud Hut install wizard ---
  let mhCatalog = $state([]);       // installable apps from mudhutApps()
  // The catalog request: phase loading | done | error. Without it a failed `mudhut apps` left
  // "Loading catalog…" on screen for good.
  let mhCatalogLoad = $state({ phase: "loading", error: null });
  let mhTarget = $state("");  // install target prefix: the one in use unless the user picks another (resetTarget)
  let mhNew = $state(false);  // "New prefix…" chosen under "Install into": the path field shows
  // phase: pick | installing | done | error. One install at a time; `prefix`, `name` and `method` are
  // the ones it was started with. It is also a job on its prefix (upd.jobs).
  let mhInstall = $state({ phase: "pick", app: null, name: null, method: null, prefix: null, stage: "", pct: 0, msg: "", error: null });

  // --- windows / offline source picker ---
  // The source dir the user points Mud Hut at: a Windows install root (drive_c /
  // mounted C: / copied tree) for "windows", or an offline package dir for
  // "offline". Scanning runs `mudhut apps --source` — the CLI reports which apps
  // are present AND what kind of source it found (source_kind: windows|offline).
  let mhSource = $state("");
  // phase: idle | scanning | done | error
  let mhScan = $state({ phase: "idle", apps: [], kind: null, error: null });
  // Scanned fine, but the source kind doesn't match the chosen method (e.g. the
  // user picked "offline" but pointed at a Windows tree) — installing would fail.
  const mhKindMismatch = $derived(
    mhScan.phase === "done" && mhScan.kind !== null &&
    (mhMethod === "windows" || mhMethod === "offline") && mhScan.kind !== mhMethod);

  // Mud Hut opens on the running install, or on how the last one ended until the user leaves that
  // card; otherwise on the menu.
  function openMudHut() {
    view = "mudhut"; mhConfirm = null; mhPlanning = null; resetSource();
    mhMethod = mhInstall.phase === "pick" ? null : mhInstall.method;
    if (mhInstall.phase === "pick") resetTarget();
  }
  function backToMethods() {
    if (mhMethod !== "updates") resetInstall();   // the Updates view does not show how it ended
    mhMethod = null; mhConfirm = null; mhPlanning = null; resetSource();
  }
  function resetTarget() { mhNew = false; mhTarget = mudHutTarget(prefix, prefixValid, defaultNewPrefix); }
  function pickTarget(path) {
    mhNew = !path;
    mhTarget = path || newPrefixPath(defaultNewPrefix, [...prefixes, ...discovered].map((p) => p.path));
  }
  // The user is done with this install's card. A running install is never forgotten. After one that
  // worked the next starts from the prefix in use; after a failure the folder stays as it was chosen.
  function resetInstall() {
    if (mhInstall.phase === "installing") return;
    if (mhInstall.phase === "done") resetTarget();
    mhInstall = { phase: "pick", app: null, name: null, method: null, prefix: null, stage: "", pct: 0, msg: "", error: null };
  }
  function resetSource() {
    mhSource = "";
    mhScan = { phase: "idle", apps: [], kind: null, error: null };
  }

  async function loadCatalog() {
    mhCatalogLoad = { phase: "loading", error: null };
    try {
      mhCatalog = (await mudhutApps())?.apps ?? [];
      mhCatalogLoad = { phase: "done", error: null };
    } catch (e) {
      mhCatalog = [];
      mhCatalogLoad = { phase: "error", error: String(e) };
    }
  }

  async function browseSource() {
    let dir;
    try {
      dir = await chooseFolder(mhMethod === "windows"
        ? t("Choose the Windows install root (a drive_c, mounted C:, or copied tree)")
        : t("Choose the offline package folder"));
    } catch (_) { return; }
    if (!dir) return;
    mhSource = dir;
    await scanSource();
  }

  // Offline only: pick a disc image directly. Mud Hut mounts it read-only for the
  // scan and again for the install, and unmounts afterwards — nothing is extracted
  // and nothing is copied, so there is no reason to make the user do it by hand.
  async function browseSourceIso() {
    let file;
    try {
      file = await open({ directory: false, multiple: false, title: t("Choose an Adobe disc image"),
                          filters: [{ name: t("Disc image"), extensions: ["iso", "img"] }] });
    } catch (_) { return; }
    if (!file) return;
    mhSource = typeof file === "string" ? file : file?.path ?? "";
    if (!mhSource) return;
    await scanSource();
  }

  async function scanSource() {
    const src = mhSource.trim();
    if (!src) return;
    mhScan = { phase: "scanning", apps: [], kind: null, error: null };
    try {
      const r = await mudhutApps(src);
      mhScan = { phase: "done", apps: r?.apps ?? [], kind: r?.source_kind ?? null, error: null };
    } catch (e) {
      mhScan = { phase: "error", apps: [], kind: null, error: String(e) };
    }
  }

  // The Speech to Text languages are a choice, so Premiere Pro and Media Encoder stop at a confirm step first: English comes
  // with Premiere Pro unless it is unchecked, all 16 are off by default.
  // A download install also offers a choice of version when Adobe has more than one: the newest is preselected, and one with
  // a known problem is shown with its reason. Mud Hut's plan (a dry run, nothing downloaded) says which there are.
  let mhConfirm = $state(null);      // the catalog app awaiting a choice, with `choice` (install-choice.js)
  let mhSpeech = $state(false);      // all 16 languages
  let mhEnglish = $state(true);      // the English pack Premiere Pro comes with
  let mhVersion = $state("");        // a row's `value` of install-choice.js: "" = the newest
  let mhPlanning = $state(null);     // the app whose plan is being fetched
  async function pickInstall(app) {
    if (mhMethod !== "download") { startInstall(app); return; }
    mhPlanning = app;
    let choice = null;
    let plan = null;
    try {
      plan = await installApp({ app: app.id, method: "download", prefix: mhTarget, dryRun: true });
      choice = versionChoice(plan);
      // The newest is installed and an earlier year preselected: what comes with that one.
      if (choice?.value) plan = await installApp({ app: app.id, method: "download", prefix: mhTarget, version: choice.value, dryRun: true });
    } catch {
      plan = null;
      // An older Mud Hut without the plan, or a network hiccup: it installs as before, and the install itself reports a
      // real problem in Mud Hut's words.
    }
    if (mhPlanning !== app) return;        // the user left the screen meanwhile
    mhPlanning = null;
    if (choice || SPEECH_APPS.includes(app.id)) {
      mhConfirm = { ...app, choice, english: englishOption(plan, app.id, upd.speech) };
      mhSpeech = false;
      mhEnglish = true;
      mhVersion = choice ? choice.value ?? "none" : "";
    } else startInstall(app);
  }

  async function startInstall(app, { speechPacks = false, noSpeechPack = false, version = null } = {}) {
    if (mhInstall.phase === "installing") return;
    mhConfirm = null;
    const method = mhMethod;
    // download resolves from Adobe; windows/offline install from the scanned source.
    const source = method === "download" ? null : mhSource.trim();
    mhInstall = { phase: "installing", app: app.id, name: app.name, method, prefix: mhTarget, stage: "starting", pct: 0, msg: "", error: null };
    try {
      // The path the Prefixes tab knows the folder by, also when it was typed as "~/..." or through
      // a link: the install's job is found by it.
      const target = await installTarget(mhTarget);
      mhInstall.prefix = target;
      const r = await runWizardInstall({
        app: app.id, name: app.name, method, prefix: target, source, version, speechPacks, noSpeechPack,
        onEvent: (ev) => {
          if (ev.event === "progress") {
            Object.assign(mhInstall, nextProgress(mhInstall, ev));
            mhInstall.detail = downloadDetail(ev);
          } else if (ev.event === "note" && ev.msg) {
            mhInstall.msg = progressNote(mhInstall.msg, ev.msg, t);
          }
        },
      });
      // A run can end with its result AND a non-zero exit (`exit` is then set on it). `ok:false`
      // is a failure in Mud Hut's own words; anything else installed, possibly with a note.
      if (r?.ok === false) {
        mhInstall = { ...mhInstall, phase: "error",
                      error: r.message ?? r.reason ?? t("The install did not finish.") };
        return;
      }
      mhInstall = { ...mhInstall, phase: "done",
                    note: installNote(r), build: r?.version ?? r?.product_version ?? null };
      // Point the Apps view at the freshly-installed prefix AND persist it — an install into a
      // non-default location used to be forgotten on restart, leaving the library empty.
      await adoptPrefix(target);
    } catch (e) {
      mhInstall = { ...mhInstall, phase: "error", error: String(e) };
    }
  }

  // Where the settings live (core/xdg.rs): ~/.config/collider unless XDG_CONFIG_HOME moves it.
  let settingsDir = $state(null);
  let settings = $state({ scale_mode: "auto", scale_value: 1.5,
                          theme: "dark", custom_colors: null, button_icon_set: "none",
                          language: null, apps_view: "tiles" });
  let iconSets = $state([]);                                  // [{ id, label }] from the backend
  let detectedScale = $state(null);                           // `neutron display`: { scale, dpi, windows_step, warning, ... }
  // The Windows scale steps (DECISIONS C21): Adobe's UI is laid out for these, and anything in
  // between renders slightly off.
  const SCALE_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];
  const pct = (s) => Math.round(s * 100) + "%";

  // --- Neutron itself: versions, set up, update, uninstall ---
  let vers = $state(null);              // { cli, neutron_wine, mudhut, collider }
  let neutronReady = $derived(!!(vers?.cli && vers?.neutron_wine));
  // phase: idle | running | done | error; kind: setup | update; result: the engine's result
  // ({ ok, steps: [{ step, ok, detail? }] }) once it has finished.
  let nrun = $state({ phase: "idle", kind: null, stage: "", msg: "", error: null, result: null, prereqs: null });
  // What a first run found missing, joined the way the active locale lists things.
  let prereqWhat = $derived(joinAnd(nrun.prereqs?.missing ?? [], $locale));
  // After a first setup from a downloaded AppImage: setup put Collider in its own folder and the app menu,
  // so the downloaded copy can go.
  let downloadedCopy = $state(null);
  let confirmUninstall = $state(false);
  let uninstallPrefixes = $state(false);
  let uninstallPlan = $state(null);     // what it would touch ({ prefixes }) or { error }; null while asking
  let uninstalling = $state(false);
  let uninstalled = $state(null);       // the uninstall result, once it has run
  let uninstallError = $state(null);
  let prefError = $state(null);         // a setting or icon import that failed, shown on the Preferences page

  async function loadVersions() {
    checkSpeechSupport();   // of the Mud Hut that is installed now
    try { vers = await versions(); } catch (_) { vers = { cli: null }; }
  }

  // Set up (first run) or Update: the engine does the work and streams its progress.
  // installPrereqs: the user clicked "Install and continue" under the packages a first run reported missing
  // (the CLI's `prereqs` plan, shown with its command); setup installs them through the password dialog.
  async function runNeutron(kind, installPrereqs = false) {
    nrun = { phase: "running", kind, stage: "starting", msg: "", error: null, result: null, prereqs: null };
    const before = vers?.cli;
    try {
      const onEvent = (ev) => {
        if (ev.event === "progress") {
          if (ev.stage) nrun.stage = ev.stage;
          if (ev.msg) nrun.msg = ev.msg;
        } else if (ev.event === "note" && ev.msg) {
          nrun.msg = ev.msg;
        } else if (ev.ok === false && ev.prereqs?.missing?.length) {
          nrun.prereqs = ev.prereqs;
        }
      };
      let result = await neutronSetup(kind === "update", onEvent, installPrereqs);
      // The runtime needed a newer Neutron, and this update has just installed it: once more, now with that one.
      if (kind === "update" && shouldUpdateAgain(result, before)) result = await neutronSetup(true, onEvent);
      nrun = { ...nrun, phase: "done", result };
      if (kind === "setup") {
        const installed = result?.steps?.find((st) => st.step === "collider")?.path;
        const me = await appimagePath().catch(() => null);
        if (installed && me && me !== installed) downloadedCopy = me;
      }
      await loadVersions();
      await loadPrefixes();
      if (prefixValid) await refresh();
    } catch (e) {
      nrun = { ...nrun, phase: "error", error: String(e) };
    }
  }

  // The dialog names every prefix Neutron knows, also ones that are not in Collider's list, before the user
  // decides about them.
  async function askUninstall() {
    confirmUninstall = true; uninstallPrefixes = false; uninstallPlan = null; uninstallError = null; uninstalled = null;
    try { uninstallPlan = await neutronUninstallPlan(); }
    catch (e) { uninstallPlan = { error: String(e) }; }
  }

  async function runUninstall() {
    const trash = uninstallPrefixes ? uninstallPlan?.prefixes ?? [] : [];
    confirmUninstall = false; uninstalling = true;
    try { uninstalled = await neutronUninstall(trash); }
    catch (e) { uninstallError = String(e); }
    uninstalling = false;
    await loadVersions();
    if (!trash.length) return;
    // Prefixes went to the trash, also when it stopped partway: leave the ones that are gone.
    await loadPrefixes();
    try {
      const wp = await workingPrefix();
      setPrefix(wp.prefix, wp.valid);
    } catch (_) {}
    if (prefixValid) await refresh(); else loadProgramsTarget();
  }

  // --- Appearance / decoration theme ---
  // Theme color groups shown in the Appearance editor. Keys are Control Panel color
  // names (what the wine frame reads); values live in settings.custom_colors as
  // "R G B" strings. Close-hover red is hardcoded in the wine patch (not editable).
  let themePresets = $state([]);            // [{ id, label, colors }] from the backend
  let importing = $state(false);            // caption-icon import in progress
  // Labels are English keys translated in the template, so switching language updates them.
  const COLOR_GROUPS = [
    // The caption buttons (_ □ X) follow this group: their glyph is TitleText and their
    // hover/pressed shades are derived from ActiveTitle by the wine patch. They used to have
    // their own swatches wired to the classic ButtonText/ButtonHilight/ButtonShadow, which is
    // why those had to be dark -- and that darkened COLOR_BTNFACE for every app, making
    // Lightroom's About labels black on near-black. Those keys now stay at Windows' values.
    { label: "Title bar & buttons", keys: [
      ["ActiveTitle", "Background"], ["TitleText", "Text / glyph"], ["InactiveTitle", "Inactive bg"] ] },
    { label: "Menu bar", keys: [
      ["MenuBar", "Background"], ["MenuText", "Text"], ["MenuHilight", "Highlight"] ] },
    { label: "Window", keys: [
      ["Window", "Background"], ["WindowText", "Text"], ["WindowFrame", "Frame edge"] ] },
    // Message boxes, common dialogs, and any control an app doesn't draw itself. Since the
    // chrome moved off this group (neutron-wine zzzzzzzzzp/q/r) these are safe to theme freely.
    { label: "Dialogs & controls", keys: [
      ["ButtonFace", "Background"], ["ButtonText", "Text"], ["ButtonShadow", "Edge"] ] },
  ];

  // "R G B" <-> "#rrggbb" so we can use native <input type=color>.
  function rgbToHex(rgb) {
    const p = String(rgb ?? "").trim().split(/\s+/).map(Number);
    if (p.length !== 3 || p.some((n) => Number.isNaN(n))) return "#000000";
    return "#" + p.map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0")).join("");
  }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
    if (!m) return "0 0 0";
    return [1, 2, 3].map((i) => parseInt(m[i], 16)).join(" ");
  }
  // Relative luminance (0..1) for the contrast guard.
  function luminance(rgb) {
    const [r, g, b] = String(rgb ?? "0 0 0").trim().split(/\s+/).map(Number);
    const f = (c) => { c = (c || 0) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function contrastRatio(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  const dimById = (id) => themePresets.find((p) => p.id === id);

  // The color map currently in effect for the editors: custom overrides merged onto
  // Dark, or the named preset's colors.
  function activeColors() {
    const dark = dimById("dark")?.colors ?? {};
    if (settings.theme === "custom") return { ...dark, ...(settings.custom_colors ?? {}) };
    return dimById(settings.theme)?.colors ?? dark;
  }

  // Switch preset. Choosing "custom" seeds the editable map from whatever's showing.
  function setTheme(id) {
    if (id === "custom" && !settings.custom_colors) settings.custom_colors = { ...activeColors() };
    settings.theme = id;
    saveSettings();
  }
  // Edit one color (auto-switches to custom, seeding from the current colors).
  function setColor(key, hex) {
    if (settings.theme !== "custom") {
      settings.custom_colors = { ...activeColors() };
      settings.theme = "custom";
    }
    settings.custom_colors = { ...settings.custom_colors, [key]: hexToRgb(hex) };
    saveSettings();
  }
  function resetToDark() {
    settings.theme = "dark";
    settings.custom_colors = null;
    saveSettings();
  }

  // Import a custom button-icon set from a folder of close/min/max/restore images.
  async function importIcons() {
    let dir;
    try {
      dir = await chooseFolder(t("Choose a folder with close / min / max / restore icons"));
    } catch (_) { return; }
    if (!dir) return;
    importing = true; prefError = null;
    try {
      await importIconSet(dir);
      iconSets = await getIconSets();          // now includes "custom"
      settings.button_icon_set = "custom";
      await saveSettings();
    } catch (e) { prefError = String(e); }
    importing = false;
  }
  // Title-bar + menu text-on-bg contrast warnings (WCAG-ish; < 4.5 is low).
  const lowContrast = $derived.by(() => {
    const c = activeColors();
    const warns = [];
    if (contrastRatio(c.TitleText, c.ActiveTitle) < 4.5) warns.push("title bar");
    if (contrastRatio(c.MenuText, c.MenuBar) < 4.5) warns.push("menu bar");
    if (contrastRatio(c.ButtonText, c.ButtonFace) < 4.5) warns.push("dialogs");
    return warns;
  });

  onMount(async () => {
    try { settings = await getSettings(); } catch (_) {}
    applyLanguageSetting();
    try { settingsDir = await settingsLocation(); } catch (_) {}
    await loadVersions();

    // Resolve WHERE we're working before asking anything about it.
    try {
      const wp = await workingPrefix();
      prefix = wp.prefix;
      prefixValid = wp.valid;
      defaultNewPrefix = wp.default_new ?? "";
      resetTarget();
      await loadPrefixes();
      if (!wp.valid) loadProgramsTarget();
    } catch (e) {
      error = String(e);
      prefixValid = false;
    }

    // Only load the library if there's a prefix to load it from; otherwise the first-run
    // panel takes over and a failed refresh would just add a confusing error on top of it.
    if (prefixValid) await refresh();

    // Adobe app updates: after the library, so the check never delays it. Every registered,
    // valid prefix, passed explicitly, read fresh on each tick (a prefix added later is
    // included). The setting is read on every tick too.
    setUpdateHooks({
      // An update finished (ours, or one left running by an earlier Collider): its apps changed.
      prefixChanged: async (p) => { await loadPrefixes(); if (p === prefix) await refresh(); },
    });
    startUpdateChecks(validPrefixPaths, () => settings.adobe_update_check !== false);
  });
  onDestroy(stopUpdateChecks);

  const validPrefixPaths = () => prefixes.filter((p) => p.valid).map((p) => p.path);

  // --- Adobe app updates: the dialog and its entry points --------------------------------------
  // Every entry point (card, Apps header, Mud Hut's Updates view, the Prefixes line) builds a
  // request and opens the ONE dialog; confirming runs Mud Hut through the shared store.
  let udReq = $state(null);
  let rmReq = $state(null);          // "Remove…" from an app card: { prefix, app, row, version } (RemoveDialog)
  let spReq = $state(null);          // "Speech to Text languages…": { prefix, app, row, version } (SpeechDialog)
  let reportOpen = $state(false);   // "Copy details" (ReportDialog): `neutron report` for the selected prefix
  const prefixName = (p) => prefixes.find((x) => x.path === p)?.name ?? p;
  const neutronBusy = $derived(nrun.phase === "running");

  /** Open the dialog for `action` on `row` in prefix `p`:
   *  update | yearly | finish | rollback | again (the apps that went back along with `row`) | all. */
  function openUpdate(p, action, row = null) {
    const apps = upd.prefixes[p]?.apps ?? [];
    if (action !== "all" && !row) return;   // Mud Hut no longer reports that app here
    if (action === "all") {
      const { include, exclude } = updateAllPlan(apps);
      if (!include.length) return;
      udReq = { kind: "all", prefix: p, rows: include, excluded: exclude };
    } else if (action === "update") {
      udReq = { kind: "update", prefix: p, row, related: relatedRows(row, apps) };
    } else if (action === "yearly" || action === "finish") {
      udReq = { kind: action, prefix: p, row };
    } else if (action === "again") {
      const rows = againRows(outcomeFor(p, row.id, row), apps);
      if (rows.length) udReq = { kind: "all", prefix: p, rows, excluded: [] };
    } else if (action === "rollback" && backTarget(row)) {
      udReq = { kind: action, prefix: p, row, date: when(backTarget(row).updated_at) };
    }
  }

  function onUpdateConfirm(a) {
    const req = udReq;
    udReq = null;
    if (!req || !a) return;
    if (a.op === "rollback") {
      runRollback({ prefix: req.prefix, ...a });
      return;
    }
    if (a.op === "install") {
      runYearlyInstall({ prefix: req.prefix, app: a.app, name: req.row.name, version: a.version, label: a.label,
                         removePrevious: a.removePrevious, speechPacks: a.speechPacks, noSpeechPack: a.noSpeechPack });
      return;
    }
    const rows = req.kind === "all" ? req.rows.filter((r) => a.apps.includes(r.id))
      : [req.row, ...(req.related ?? []).filter((r) => a.apps.includes(r.id))];
    runUpdate({ prefix: req.prefix, apps: a.apps, to: a.to, runs: a.runs,
                noSnapshot: settings.adobe_update_snapshot === false,
                labels: targetLabels(rows) });
  }

  // The Apps header's "Update apps": the selected prefix's updates, when there are two or more
  // (one is the card's own button) and nothing already holds the prefix.
  const updatable = $derived(prefix ? readyUpdates(upd.prefixes[prefix]?.apps) : []);
  const prefixActive = (p) => activeUpdate(upd.jobs[p], upd.prefixes[p]);
  // The nav count: updates ready across every registered prefix.
  const readyN = $derived(upd.supported ? readyCount(upd.prefixes) : 0);
  // Mud Hut's own per-prefix sentence on the Prefixes tab.
  const summaryFor = (p) => prefixSummary({
    pstate: upd.prefixes[p], job: upd.jobs[p],
    outcomeOf: (r) => outcomeFor(p, r.id, r),
  }, $tr);
  function onSummaryAction(p, act) {
    if (!act) return;
    if (act.kind === "view") { openUpdates(); return; }
    const row = act.id ? upd.prefixes[p]?.apps?.find((a) => a.id === act.id) : null;
    openUpdate(p, act.kind, row);
  }
  function openUpdates() {
    view = "mudhut"; mhMethod = "updates"; mhConfirm = null; resetSource();
    if (mhInstall.phase === "pick") resetTarget();
  }

  // "Last checked Oct 16, 2:02 PM".
  function when(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    // Chinese uses zh-CN date ordering; every other language keeps the system's format, as before.
    const dateLocale = $locale === "zh-CN" ? $locale : undefined;
    return d.toLocaleString(dateLocale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  // A card closed its app: what is open in that prefix changed, so re-read it (locally).
  const onAppExit = () => { if (prefix) check([prefix], { offline: true, partial: true, skipIfBusy: true }); };

  // One app's line in Mud Hut's Updates view (Mud Hut's facts, in words).
  function rowStatus(row) {
    const u = row.update;
    if (u) {
      const size = upToSize(u.download_bytes, $tr);   // an upper bound (see upToSize)
      return $tr("Update to {v}{size}", { v: targetLabel(u), size: size ? ` · ${size}` : "" });
    }
    return $tr("Up to date");
  }
  // What else a row offers besides its main button: a new yearly version, and
  // the versions that cannot be installed.
  function rowExtras(row) {
    const out = [];
    const year = row.new_major ? (row.new_major.label ?? row.new_major.year) : null;
    if (row.new_major && row.update) {
      out.push({ text: $tr("{name} {v} is available, a new yearly version", { name: row.name, v: year }),
                 label: $tr("Install {v}…", { v: year }), action: "yearly" });
    } else if (row.new_major) {
      out.push({ text: $tr("{name} {v} is available, a new yearly version", { name: row.name, v: year }),
                 label: null, action: null });
    }
    for (const text of blockedLines(row, $tr)) out.push({ text, label: null, action: null });
    return out;
  }
  const lockFor = (p) => {
    const act = prefixActive(p);
    return act ? waitSentence(act, upd.prefixes[p], $tr) : neutronBusy ? $tr("Wait for the Neutron update to finish.") : null;
  };

  async function setUpdateSetting(key, value) {
    settings[key] = value;
    await saveSettings();
    // Turned back on: check now rather than at the next tick (Mud Hut's cache still decides
    // whether Adobe is contacted).
    if (key === "adobe_update_check" && value) check(validPrefixPaths(), { skipIfBusy: true });
  }

  // --- prefix registry actions ---------------------------------------------------------
  async function loadPrefixes() {
    try {
      prefixes = (await listPrefixes())?.prefixes ?? [];
      discovered = (await discoverPrefixes())?.found ?? [];
    } catch (e) { prefixMsg = String(e); }
    loadFonts();   // not awaited: the rows render first, the verdicts fill in
  }

  // One `neutron fonts check` per valid prefix. Advisory, like doctor: a failure to check must
  // never take the Prefixes tab down with it, so a throw leaves that row's verdict unknown.
  async function loadFonts() {
    for (const p of prefixes) {
      if (!p.valid) continue;
      try { fonts[p.path] = await fontsCheck(p.path); }
      catch (e) { fonts[p.path] = null; }
    }
  }

  function fontsDot(v) {
    return v?.status === "good" ? "ok" : v?.status === "warn" ? "warn" : "bad";
  }

  // The per-check details, one per line, for the row's tooltip.
  function fontsTitle(v) {
    if (!v) return "";
    const lines = (v.checks ?? []).map((c) => `${c.status.toUpperCase()}  ${c.name}: ${c.detail}`);
    if (v.note) lines.push(`note: ${v.note}`);
    return lines.join("\n");
  }

  // Repair = `neutron fonts repair`. Seconds normally; up to a minute when the Microsoft core
  // fonts have to be fetched. The engine refuses while an Adobe app runs in that prefix, and
  // its reason is what we show.
  async function runFontsRepair(path) {
    repairingFonts = path; prefixMsg = null;
    try {
      const r = await fontsRepair(path);
      fonts[path] = r.after ?? (await fontsCheck(path));
      prefixMsg = r.ok
        ? t("Fonts repaired in {path} — apps read fonts at startup, so restart any that are open", { path })
        : (r.reason ?? t("Fonts are still not right after the repair"));
      if (path === prefix) await refresh();   // the sidebar doctor lines include the font checks
    } catch (e) { prefixMsg = String(e); }
    finally { repairingFonts = null; }
  }

  async function recheckFonts(path) {
    try { fonts[path] = await fontsCheck(path); }
    catch (e) { prefixMsg = String(e); }
  }

  // Repair waits for the apps to be closed: while one is open, look again, or the button stays gray after the user has
  // closed it. Only while the tab shows it, and not under an action that reads the fonts itself.
  const waitingForApps = $derived(view === "prefixes" && prefixes.some((p) => p.valid && fonts[p.path]?.apps_running?.length));
  $effect(() => {
    if (!waitingForApps) return;
    let asking = false;
    const timer = setInterval(async () => {
      if (asking) return;
      asking = true;
      for (const { path, valid } of prefixes) {
        if (!valid || !fonts[path]?.apps_running?.length) continue;
        try {
          const now = await fontsCheck(path);
          if (!repairingFonts && !closing && !provisioning) fonts[path] = now;
        } catch (_) { /* the next look may work */ }
      }
      asking = false;
    }, 3000);
    return () => clearInterval(timer);
  });

  // Close all: the engine asks the apps first and leaves one open that is still asking to save; Collider says which.
  async function closeEverything(p) {
    confirmClose = null; closing = p.path; prefixMsg = null;
    try {
      const r = await closePrefix(p.path);
      prefixMsg = r.ok
        ? (r.already_clean ? t("Nothing was running in {name}.", { name: p.name }) : t("Everything in {name} is closed.", { name: p.name }))
        : r.still_alive?.length && !r.setup_running
          ? t("Still open in {name}: {apps}. If an app asks you to save your work, answer it, then try again.",
              { name: p.name, apps: joinComma(r.still_alive, $locale) })
          : (r.reason ?? t("Not everything in {name} could be closed.", { name: p.name }));
      await recheckFonts(p.path);              // its Repair waits for the apps to be closed
      if (p.path === prefix) await refresh();  // so do the cards
    } catch (e) { prefixMsg = String(e); }
    finally { closing = null; }
  }

  function openPrefixes() { view = "prefixes"; prefixMsg = null; loadPrefixes(); }

  // Register `dir` and, if nothing was selected, start using it. Used by the first-run panel,
  // the Prefixes tab, and after a Mud Hut install — which can land a prefix somewhere other
  // than the default, a pointer that used to be held in memory only and lost on restart.
  // Resolves with its path as registered, or nothing when it was refused (the message is shown).
  async function adoptPrefix(dir, name = null) {
    prefixMsg = null; error = null;
    try {
      const at = await addPrefix(dir, name);
      await useprefix(at);
      return at;
    } catch (e) { prefixMsg = String(e); error = String(e); }
  }

  async function loadProgramsTarget() {
    try { programsTarget = (await programsPrefixTarget())?.prefix ?? ""; } catch (_) { programsTarget = ""; }
  }

  // First run: an empty prefix for other Windows programs, no Adobe apps (`neutron prefix create`). The backend
  // registers and selects it once the CLI has made it.
  async function setUpProgramsPrefix() {
    progPrefix = { running: true, pct: 0, msg: t("starting…"), err: null };
    try {
      const r = await createProgramsPrefix((ev) => {
        if (ev.event === "progress") {
          if (typeof ev.pct === "number") progPrefix.pct = ev.pct;
          if (ev.msg) progPrefix.msg = ev.msg;
        } else if (ev.event === "note" && ev.msg) {
          progPrefix.msg = ev.msg;
        }
      });
      progPrefix = { running: false, pct: 0, msg: "", err: null };
      if (r?.prefix) {
        setPrefix(r.prefix, true);
        await loadPrefixes();
        await refresh();
      }
    } catch (e) {
      progPrefix = { running: false, pct: 0, msg: "", err: String(e) };
      loadProgramsTarget();
    }
  }

  // Prefixes tab: Wine configuration / Registry editor, started by the CLI.
  async function prefixTool(path, tool) {
    prefixMsg = null;
    try { await openPrefixTool(path, tool); } catch (e) { prefixMsg = String(e); }
  }

  // Prefixes tab: Remove = the CLI moves the prefix to the trash (after the confirm dialog), then Collider forgets it.
  async function removeToTrash(path) {
    confirmTrash = null; trashing = path; prefixMsg = null;
    try {
      const r = await trashPrefix(path);
      prefixMsg = t("Moved {path} to the trash. You can restore it from your file manager's Trash until you empty it.",
                    { path });
      await loadPrefixes();
      const wp = await workingPrefix();
      setPrefix(wp.prefix, wp.valid);
      if (prefixValid) await refresh(); else loadProgramsTarget();
      return r;
    } catch (e) { prefixMsg = String(e); }
    finally { trashing = null; }
  }

  async function chooseExistingPrefix() {
    let dir;
    try {
      dir = await chooseFolder(t("Choose an existing Neutron wine prefix"));
    } catch (_) { return; }
    if (dir) await adoptPrefix(dir);
  }

  // Every change of the working prefix goes through here. What was read from the old one leaves the
  // screen at once: a card of the old prefix's app under the new prefix's path would take up, and
  // could force quit, the app open in the old prefix.
  function setPrefix(path, valid) {
    if (path !== prefix || !valid) {
      refreshRun++;   // an answer still on its way is about the old prefix, or one that is gone
      refreshing = false;
      apps = []; programs = []; dotnet48 = false; listedPrefix = null;
      info = null; health = null;
      if (!progInstall.running) progInstall = { running: false, name: null, msg: null, err: null };
      if (!dotnetJob.running) dotnetJob = { running: false, msg: null, err: null };
    }
    prefix = path;
    prefixValid = valid;
  }

  // Switch the whole app over to `path` (the Prefixes tab, or the prefix menu on the Apps page).
  async function useprefix(path) {
    try {
      await selectPrefix(path);
      setPrefix(path, true);
      await loadPrefixes();
      await refresh();
    } catch (e) { prefixMsg = String(e); if (view === "apps") error = String(e); }
  }

  // Forget a prefix. Registry entry only — never the 100 GB of Adobe installs on disk. One whose folder is missing also
  // leaves Neutron's own list, after the question (it can be on a drive that is not plugged in).
  async function forgetPrefix(path, missing = false) {
    confirmForget = null; prefixMsg = null;
    try {
      if (!missing) await removePrefix(path);
      else prefixMsg = await forgetMissingPrefix(path)
        ? t("Took {path} off the list. No prefix files were deleted.", { path })
        : t("Collider forgot {path}. Neutron's own list was not changed.", { path });
      await loadPrefixes();
      const wp = await workingPrefix();
      setPrefix(wp.prefix, wp.valid);
      if (prefixValid) await refresh(); else loadProgramsTarget();
    } catch (e) { prefixMsg = String(e); }
  }

  function startRename(p) { renaming = p.path; renameText = p.name; }
  async function commitRename() {
    const path = renaming, name = renameText.trim();
    renaming = null;
    if (!path || !name) return;
    try { await renamePrefix(path, name); await loadPrefixes(); }
    catch (e) { prefixMsg = String(e); }
  }

  // Minutes-long — wineboot is the bulk of it — so show the engine's own progress stream rather
  // than a spinner that's indistinguishable from a hang.
  async function runProvision(path) {
    provisioning = path; prefixMsg = null;
    provProgress = { pct: 0, msg: t("starting…") };
    try {
      await provisionPrefix(path, (ev) => {
        if (ev.event === "progress") {
          if (typeof ev.pct === "number") provProgress.pct = ev.pct;
          if (ev.msg) provProgress.msg = ev.msg;
        } else if (ev.event === "note" && ev.msg) {
          provProgress.msg = ev.msg;
        }
      });
      prefixMsg = t("Provisioned {path}", { path });
      await loadPrefixes();
      if (path === prefix) await refresh();
    } catch (e) { prefixMsg = String(e); }
    finally { provisioning = null; provProgress = { pct: 0, msg: "" }; }
  }

  async function openPreferences() {
    view = "preferences"; prefError = null;
    loadVersions();
    try { detectedScale = await detectScale(); } catch (_) { detectedScale = null; }
    try { themePresets = await getThemePresets(); } catch (_) { themePresets = []; }
    try { iconSets = await getIconSets(); } catch (_) { iconSets = []; }
  }

  // The scale dropdown: "auto" or one of the steps. A manual value from an older Collider that is
  // not a step stays selectable rather than silently changing.
  function setScale(v) {
    if (v === "auto") settings.scale_mode = "auto";
    else { settings.scale_mode = "manual"; settings.scale_value = Number(v); }
    saveSettings();
  }

  // Persist on any change. "auto unless overridden": engine uses scale_value only
  // when scale_mode === "manual".
  // Every Preferences field goes, so a new setting needs no entry here (the old explicit list
  // reset any field it did not name). The backend merges onto the stored settings, and the
  // prefix registry is the Prefixes tab's, so this page's possibly stale copy is left out.
  async function saveSettings() {
    try {
      const { prefixes: _registry, selected_prefix: _selected, ...prefs } = settings;
      await setSettings(prefs);
      prefError = null;
    } catch (e) { prefError = String(e); }
  }

  // The Apps page's view: tiles (the default) or a list. Kept in Collider's settings.
  const listView = $derived(settings.apps_view === "list");
  function setAppsView(v) {
    if (settings.apps_view === v) return;
    settings.apps_view = v;
    saveSettings();
  }

  // Language comes from Collider's settings (config.json → language). null/empty follows the
  // desktop's language; an explicit value is the user's choice from Preferences → Language.
  function applyLanguageSetting() {
    setLocale(resolveLocale(settings.language) ?? systemLocale());
  }
  async function changeLanguage(value) {
    settings.language = value || null;
    applyLanguageSetting();
    await saveSettings();
  }

  // All apps → Programs → "Install a program…": `neutron programs install` with the chosen installer. The engine
  // waits for the installer's own window, so this stays busy until the user has finished it there.
  async function installProgram() {
    const picked = await open({ multiple: false, directory: false, title: t("Choose a program's Windows installer"),
                                filters: [{ name: t("Windows installers"), extensions: ["exe", "msi", "EXE", "MSI"] }] });
    const file = Array.isArray(picked) ? picked[0] : picked;
    if (!file) return;
    progInstall = { running: true, name: file.split("/").pop(), msg: null, err: null };
    try {
      const r = await programsInstall(prefix, file);
      const names = (r.programs ?? []).map((x) => x.name);
      progInstall = { running: false, name: null, err: null,
                      msg: (names.length === 1 ? t("{name} is installed.", { name: names[0] })
                           : t("{names} are installed.", { names: joinNames(names, t) }))
                           + (r.note ? ` ${r.note}` : "") };
    } catch (e) {
      progInstall = { running: false, name: null, msg: null, err: String(e) };
    } finally {
      await refresh();
    }
  }

  // All apps → Programs → "Add .NET Framework 4.8": `neutron programs dotnet`. Microsoft's installers run silently,
  // so there is nothing to click; it takes a few minutes.
  async function addDotnet() {
    dotnetJob = { running: true, msg: null, err: null };
    try {
      await programsDotnet(prefix);
      dotnetJob = { running: false, err: null, msg: t("Microsoft .NET Framework 4.8 is now in this prefix.") };
    } catch (e) {
      dotnetJob = { running: false, msg: null, err: String(e) };
    } finally {
      await refresh();
    }
  }

  function showApps(cat, p) {
    apps = (cat?.apps ?? []).filter((a) => a.installed);
    programs = cat?.programs ?? [];
    dotnet48 = cat?.dotnet48 ?? false;
    listedPrefix = p;
  }

  // All apps: re-read what is installed and open (an app may have been started from the app menu
  // since the last refresh). Quiet: a read that fails keeps the cards that are there.
  async function openApps() {
    view = "apps";
    if (!prefix || !prefixValid || refreshing) return;
    const p = prefix, run = refreshRun;
    try {
      const cat = await listApps(p);
      if (run === refreshRun) showApps(cat, p);   // a refresh or another prefix since then has the newer answer
    } catch (_) {}
  }

  async function refresh() {
    const p = prefix, run = ++refreshRun;
    const current = () => run === refreshRun;   // switched (setPrefix), or refreshed again, meanwhile: drop the answer
    error = null;
    refreshing = true;
    try {
      const i = await prefixInfo(p);
      if (!current()) return;
      info = i;
      // Health is ADVISORY — never let it block the library. A build tester's Apps view rendered
      // completely empty because doctor threw here and listApps below never ran (2026-08-08).
      // Whatever is wrong with a prefix, the user should still see and be able to launch the apps
      // that are installed in it.
      // It runs beside the list, so the apps do not wait for it.
      const checks = doctor(p).catch(() => null).then((h) => { if (current()) health = h; });
      const cat = await listApps(p);          // the app catalog + install status
      if (!current()) return;
      showApps(cat, p);
      // Re-read what Mud Hut says about this prefix too (locally, Adobe is not contacted): which
      // apps are open decides whether Update is offered, and an app closed outside Collider
      // would otherwise keep "Close … first" until the next scheduled check.
      check([p], { offline: true, partial: true, skipIfBusy: true });
      await checks;
    } catch (e) {
      if (!current()) return;
      error = String(e);
      info = null;
      health = null;
    } finally {
      if (current()) refreshing = false;
    }
  }

</script>

<div class="app">
  <!-- Title strip: not a bar of its own, just the empty top of the page. The bare attribute makes
       the strip itself (not its children) the drag region; the buttons are drawn here so they
       match the rest of the UI. -->
  <div class="titlebar" data-tauri-drag-region>
    <div class="win-controls">
      <button class="win-btn" title={$tr('Minimize')} aria-label={$tr('Minimize')} onclick={() => win.minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 5.5h8" /></svg>
      </button>
      <button class="win-btn" title={$tr(maximized ? "Restore" : "Maximize")}
              aria-label={$tr(maximized ? "Restore" : "Maximize")} onclick={() => win.toggleMaximize()}>
        {#if maximized}
          <svg width="10" height="10" viewBox="0 0 10 10"><path d="M3.5 3.5v-2h5v5h-2" /><rect x="1.5" y="3.5" width="5" height="5" /></svg>
        {:else}
          <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" /></svg>
        {/if}
      </button>
      <button class="win-btn close" title={$tr('Close')} aria-label={$tr('Close')} onclick={() => win.close()}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 2l6 6M8 2l-6 6" /></svg>
      </button>
    </div>
  </div>
  {#if !maximized}
    {#each EDGES as [cls, dir]}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="resize-handle {cls}" onmousedown={resizeFrom(dir)}></div>
    {/each}
  {/if}

  <div class="shell">
  <aside>
    <div class="brand">
      <div class="logo" aria-hidden="true"></div>
      <div>
        <div class="brand-name">Collider</div>
        <div class="brand-by">{$tr('by Nico LaFoucate')}</div>
      </div>
    </div>
    <nav>
      <div class="nav-section">{$tr('Library')}</div>
      <div class="nav-item" class:active={view === "apps"} role="button" tabindex="0"
           onclick={openApps}>{$tr('All apps')}</div>
      <div class="nav-item" class:active={view === "plugins"} role="button" tabindex="0"
           onclick={() => (view = "plugins")}>{$tr('Plugins')}</div>
      <div class="nav-section">{$tr('Tools')}</div>
      <div class="nav-item" class:active={view === "mudhut"} role="button" tabindex="0"
           onclick={openMudHut}>Mud Hut
        {#if readyN}<span class="nav-count" title={$tr('Adobe app updates ready to install')}>{readyN}</span>{/if}
      </div>
      <div class="nav-item" class:active={view === "prefixes"} role="button" tabindex="0"
           onclick={openPrefixes}>{$tr('Prefixes')}</div>
      <div class="nav-item" class:active={view === "preferences"} role="button" tabindex="0"
           onclick={openPreferences}>{$tr('Preferences')}</div>
      <div class="nav-item" class:active={view === "support"} role="button" tabindex="0"
           onclick={() => (view = "support")}>{$tr('Support')}</div>
    </nav>

    <div class="sys">
      <div class="nav-section">{$tr('System')}</div>
      {#if health}
        <div class="sys-list">
          {#each health.checks as c}
            <div class="sys-row" title={c.detail ?? ""}>
              <span class="dot {!c.ok ? 'bad' : c.warning ? 'warn' : 'ok'}"></span>
              <span class="sys-name">{c.name}</span>
            </div>
          {/each}
        </div>
      {:else}
        <div class="sys-empty">{refreshing ? $tr('checking…') : $tr('Not checked — hit Refresh')}</div>
      {/if}
      <button class="sys-btn" onclick={() => (reportOpen = true)}
              title={$tr('Everything a bug report needs, with your personal details replaced')}>{$tr('Copy details')}</button>
    </div>

  </aside>

  <main>
  {#if view === "apps"}
    <header>
      <div>
        <div class="title">{$tr('All apps')}</div>
        <div class="subtitle apps-sub">
          {#if prefixValid}
            <PrefixSwitcher {prefixes} {prefix} onuse={useprefix} onmanage={openPrefixes} />
            <span class="subtitle-path" title={prefix}>{shortPath(prefix)}</span>
            {#if info}<span class="subtitle-state">· {info.valid ? $tr("valid") : $tr("invalid")}</span>{/if}
          {:else}
            {$tr("No prefix selected")}
          {/if}
        </div>
      </div>
      <div class="head-actions">
        {#if prefixValid && updatable.length > 1 && !prefixActive(prefix)}
          <button class="ghost upd-all" disabled={neutronBusy}
                  title={neutronBusy ? $tr("Wait for the Neutron update to finish.") : $tr("Update every app, or choose some")}
                  onclick={() => openUpdate(prefix, "all")}>{$tr("Update apps ({n})…", { n: updatable.length })}</button>
        {/if}
        <div class="view-switch" role="group" aria-label={$tr('View')}>
          <button title={$tr('Tiles')} aria-label={$tr('Tiles')} aria-pressed={!listView} onclick={() => setAppsView("tiles")}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="1" y="1" width="5" height="5" rx="1" /><rect x="8" y="1" width="5" height="5" rx="1" /><rect x="1" y="8" width="5" height="5" rx="1" /><rect x="8" y="8" width="5" height="5" rx="1" /></svg>
          </button>
          <button title={$tr('List')} aria-label={$tr('List')} aria-pressed={listView} onclick={() => setAppsView("list")}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="1" y="2" width="12" height="2" rx="1" /><rect x="1" y="6" width="12" height="2" rx="1" /><rect x="1" y="10" width="12" height="2" rx="1" /></svg>
          </button>
        </div>
        <button class="ghost" onclick={refresh} disabled={refreshing}>{$tr('↻ Refresh')}</button>
      </div>
    </header>

    <div class="scroll">
    {#if error}
      <div class="banner err">{error}</div>
    {/if}

    {#if vers && !neutronReady}
      <!-- First run: nothing set up yet. `neutron setup` downloads everything; the CLI itself is
           fetched first when it is missing (the Collider AppImage on its own). -->
      <section class="setup">
        <div class="setup-title">{$tr('Set up Neutron')}</div>
        <div class="setup-body">
          {$tr("Neutron downloads its Wine runtime and the Mud Hut installer from GitHub, Microsoft's Visual C++ runtimes and GDI+ from Microsoft, Microsoft's core fonts and d3dcompiler_47 from public copies of Microsoft's original files (each checked against a pinned checksum), and Adobe's Creative Cloud package from Adobe. You may be asked for your password: to install the system packages Neutron needs, if any are missing, and to turn on ntsync, which makes the apps much faster.")}
        </div>
        {#if nrun.phase === "running"}
          <div class="install-stage">{nrun.stage}</div>
          <div class="install-msg">{nrun.msg}</div>
        {:else if nrun.phase === "error" && nrun.prereqs?.can_install}
          <div class="prereq">
            <div class="prereq-h">{$tr('Neutron needs {what} from your system', { what: prereqWhat })}</div>
            <div class="prereq-d">
              {$tr(nrun.prereqs.missing.length > 1
                ? 'Collider can install them now{ntsync}. Your system will ask for your password once, then setup carries on. It runs:'
                : 'Collider can install it now{ntsync}. Your system will ask for your password once, then setup carries on. It runs:',
                { ntsync: nrun.prereqs.ntsync ? $tr(', and turn on ntsync, which makes the apps much faster') : "" })}
            </div>
            <code class="prereq-cmd">{nrun.prereqs.command}</code>
            {#if nrun.prereqs.failed}
              {@const failWhy = nrun.prereqs.failed}
              {@const failPeriod = ".?!".includes(String(failWhy).slice(-1)) ? "" : $tr('.')}
              <div class="prereq-fail">{$tr("The last try didn't finish: {why}{period}", { why: failWhy, period: failPeriod })}</div>
            {/if}
          </div>
        {:else if nrun.phase === "error" && nrun.prereqs?.how}
          <div class="banner err">
            {$tr('Neutron needs {what} from your system. To finish: {how}.', { what: prereqWhat, how: nrun.prereqs.how })}
          </div>
        {:else if nrun.phase === "error"}
          <div class="banner err">{nrun.error}</div>
        {/if}
        <div class="setup-actions">
          {#if nrun.phase === "error" && nrun.prereqs?.can_install}
            <button class="primary" onclick={() => runNeutron("setup", true)}>{$tr('Install and continue')}</button>
          {:else}
            <button class="primary" onclick={() => runNeutron("setup")} disabled={nrun.phase === "running"}>
              {nrun.phase === "running" ? $tr("Setting up…") : nrun.phase === "error" ? $tr("Try again") : $tr("Set up")}
            </button>
          {/if}
        </div>
      </section>
    {:else if !prefixValid}
      <!-- First run, or every registered prefix has gone missing. Showing an empty library here
           would be a dead end: it reads as "no apps installed" when the real problem is that
           Collider doesn't know where to look. -->
      <section class="setup">
        <div class="setup-title">{$tr('No Neutron prefix yet')}</div>
        {#if downloadedCopy}
          <div class="banner ok-note">
            {$tr('Neutron is set up, and Collider is now in your app menu. You can delete the file you downloaded:')}
            <code>{downloadedCopy}</code>
          </div>
        {/if}
        <div class="setup-body">
          {$tr('Collider runs apps from a wine prefix. Point it at one you already have, let Mud Hut build one with Adobe apps at')}
          <code>{defaultNewPrefix}</code>{$tr(', or set up an empty prefix for other Windows programs')}{#if programsTarget}{$tr(' at ')}<code>{programsTarget}</code>{/if}{$tr('.')}
        </div>
        {#if progPrefix.running}
          <div class="prov">
            <div class="prov-bar"><div class="prov-fill" style="width: {progPrefix.pct}%"></div></div>
            <div class="prov-msg">{progPrefix.pct}% · {progPrefix.msg}</div>
          </div>
        {:else if progPrefix.err}
          <div class="banner err">{progPrefix.err}</div>
        {/if}
        <div class="setup-actions">
          <button class="primary" onclick={chooseExistingPrefix} disabled={progPrefix.running}>{$tr('Choose existing…')}</button>
          <button class="ghost" onclick={openMudHut} disabled={progPrefix.running}>{$tr('Set one up with Mud Hut')}</button>
          <button class="ghost" onclick={setUpProgramsPrefix} disabled={progPrefix.running}
                  title={$tr('An empty prefix, no Adobe apps: install other Windows programs into it. Takes a few minutes.')}>
            {progPrefix.running ? $tr("Setting up…") : $tr("Set up a prefix for other programs")}</button>
        </div>
        {#if discovered.length}
          <div class="setup-found">
            <div class="setup-found-label">{$tr('Found on this machine:')}</div>
            {#each discovered as d (d.path)}
              <button class="found-row" onclick={() => adoptPrefix(d.path, d.name)}>
                <span class="found-name">{d.name}</span>
                <span class="found-path">{d.path}</span>
              </button>
            {/each}
          </div>
        {/if}
      </section>
    {:else}
    {#if info?.kind === "programs" && listed && apps.length === 0}
      <!-- A prefix with no Adobe app (`neutron prefix create` made it, or its apps were removed): the CLI's prefix
           info says kind "programs". No empty Adobe grid above the Programs; Mud Hut can still add Adobe apps. -->
      {@const noAdobe = splitPlaceholder($tr('No Adobe apps in this prefix. Install other Windows programs below, or add Adobe apps with {mudhut}.'), 'mudhut')}
      <div class="programs-note no-adobe">{noAdobe[0]}<button class="linkish" onclick={openMudHut}>Mud Hut</button>{noAdobe[1]}</div>
    {:else}
    <section class="grid" class:list={listView} class:empty={!listed || apps.length === 0}>
      <!-- One widget per installed app, tinted to its brand color: a tile, or a row in the list view. Keyed by prefix
           too, so a card and its launch state never carry over to the same app in another prefix. -->
      {#each listed ? apps : [] as app (ukey(prefix, app.id))}
        <AppCard {app} {prefix} {info} {neutronBusy} row={listView}
                 onupdate={(action, row) => openUpdate(prefix, action, row)} onexit={onAppExit}
                 onremove={(row, version) => (rmReq = { prefix, app: { id: app.id, name: row.name ?? app.name }, row, version })}
                 onspeech={(row, version) => (spReq = { prefix, app: { id: app.id, name: row.name ?? app.name }, row, version })} />
      {/each}
      {#if !listed}
        {#if refreshing}<div class="empty-apps">{$tr('Loading apps…')}</div>{/if}
      {:else if apps.length === 0}
        <div class="empty-apps">{$tr('No apps detected in this prefix — hit ↻ Refresh.')}</div>
      {/if}
    </section>
    {/if}
    <!-- The other Windows programs in this prefix, in their own section beneath the Adobe apps (C166). Each card
         launches and closes its program the way an app's card does. -->
    <section class="programs">
      <div class="programs-head">
        <div class="programs-title">{$tr('Programs')}</div>
        <button class="ghost" onclick={installProgram} disabled={progInstall.running}>
          {progInstall.running ? $tr("Installing…") : $tr("Install a program…")}</button>
      </div>
      {#if progInstall.running}
        <div class="programs-note">{$tr("Running {name}. Finish it in its own window; this waits until it is done.", { name: progInstall.name })}</div>
      {:else if progInstall.err}
        <div class="banner err">{progInstall.err}</div>
      {:else if progInstall.msg}
        <div class="programs-note ok">{progInstall.msg}</div>
      {/if}
      {#if dotnetJob.running}
        <div class="programs-note">{$tr('Adding Microsoft .NET Framework 4.8. This takes a few minutes; keep Collider open.')}</div>
      {:else if dotnetJob.err}
        <div class="banner err">{dotnetJob.err}</div>
      {:else if dotnetJob.msg}
        <div class="programs-note ok">{dotnetJob.msg}</div>
      {/if}
      {#if listed && dotnetNeeded.length && !dotnetJob.running}
        {@const dotnetNames = dotnetNeeded.length > 3
          ? $tr('{names} and {n} more', { names: joinComma(dotnetNeeded.slice(0, 2), $locale), n: dotnetNeeded.length - 2 })
          : joinNames(dotnetNeeded, $tr)}
        <div class="programs-dotnet">
          <span>{$tr(dotnetNeeded.length === 1
                 ? '{name} needs Microsoft .NET Framework 4.8, which Windows has built in. Add it to this prefix: about 120 MB from Microsoft, a few minutes.'
                 : '{names} need Microsoft .NET Framework 4.8, which Windows has built in. Add it to this prefix: about 120 MB from Microsoft, a few minutes.',
                 dotnetNeeded.length === 1 ? { name: dotnetNames } : { names: dotnetNames })}</span>
          <button class="ghost" onclick={addDotnet}>{$tr('Add .NET Framework 4.8')}</button>
        </div>
      {/if}
      {#if listed && programs.length}
        <div class="grid" class:list={listView}>
          {#each programs as app (ukey(prefix, app.id))}
            <AppCard {app} {prefix} {info} {neutronBusy} row={listView} onexit={onAppExit} />
          {/each}
        </div>
      {:else if listed && !progInstall.running}
        <div class="programs-empty">{$tr('No other programs in this prefix yet.')}</div>
      {/if}
    </section>
    {/if}
    </div>
  {:else if view === "plugins"}
    <header>
      <div>
        <div class="title">{$tr('Plugins')}</div>
        <div class="subtitle">
          {#if prefixValid}
            {prefixes.find((p) => p.selected)?.name ?? $tr("Neutron prefix")} · {prefix}
          {:else}
            {$tr("No prefix selected")}
          {/if}
        </div>
      </div>
    </header>
    <div class="scroll">
      {#if prefixValid}
        {#key prefix}<PluginsPanel {prefix} prefixName={prefixName(prefix)} />{/key}
      {:else}
        <div class="banner">{$tr('Select a prefix on the Prefixes tab first.')}</div>
      {/if}
    </div>
  {:else if view === "prefixes"}
    <header>
      <div>
        <div class="title">{$tr('Prefixes')}</div>
        <div class="subtitle">
          {$tr('Every prefix Collider knows about. The selected one is what the Apps tab launches into.')}
        </div>
      </div>
      <button class="ghost" onclick={chooseExistingPrefix}>{$tr('+ Add existing…')}</button>
    </header>

    <div class="scroll">
    {#if prefixMsg}
      <div class="banner">{prefixMsg}</div>
    {/if}

    <section class="plist">
      {#each prefixes as p (p.path)}
        {@const sm = summaryFor(p.path)}
        {@const plock = prefixActive(p.path) ? waitSentence(prefixActive(p.path), upd.prefixes[p.path], $tr) : null}
        <div class="prow" class:sel={p.selected} class:bad={!p.valid}>
          <div class="pmain">
            {#if renaming === p.path}
              <!-- svelte-ignore a11y_autofocus -->
              <input class="pname-edit" bind:value={renameText} autofocus
                     onblur={commitRename}
                     onkeydown={(e) => { if (e.key === "Enter") commitRename();
                                         if (e.key === "Escape") renaming = null; }} />
            {:else}
              <div class="pname">
                {p.name}
                {#if p.selected}<span class="pill ok">{$tr('in use')}</span>{/if}
                {#if !p.valid}<span class="pill bad">{$tr('missing')}</span>{/if}
              </div>
            {/if}
            <div class="ppath">{p.path}</div>
            {#if provisioning === p.path}
              <div class="prov">
                <div class="prov-bar"><div class="prov-fill" style="width: {provProgress.pct}%"></div></div>
                <div class="prov-msg">{provProgress.pct}% · {provProgress.msg}</div>
              </div>
            {/if}
            <div class="papps">
              {#if p.apps.length}{p.apps.length === 1 ? $tr("1 app") : $tr("{n} apps", { n: p.apps.length })} ·
                {p.apps.join(", ")}
              {:else}{$tr("no Adobe apps detected")}{/if}
            </div>
            {#if p.valid}
              <div class="pfonts" title={fontsTitle(fonts[p.path])}>
                <span class="dot {fonts[p.path] ? fontsDot(fonts[p.path]) : ''}"></span>
                <span class="pfonts-label">{$tr('Fonts')}</span>
                <span class="pfonts-msg">
                  {#if fonts[p.path] === undefined}{$tr("checking…")}
                  {:else if fonts[p.path] === null}{$tr('could not check — see the Neutron CLI (`neutron fonts check`)')}
                  {:else}{fonts[p.path].summary}{/if}
                </span>
              </div>
              {#if upd.supported}
                <div class="pfonts">
                  <span class="dot {sm.dot}"></span>
                  <span class="pfonts-label">{$tr('Updates')}</span>
                  <span class="pfonts-msg">{sm.text}</span>
                </div>
              {/if}
            {/if}
          </div>
          <div class="pacts">
            {#if !p.selected && p.valid}
              <button class="primary sm" onclick={() => useprefix(p.path)}>{$tr('Use')}</button>
            {/if}
            <button class="ghost sm" onclick={() => startRename(p)}>{$tr('Rename')}</button>
            {#if p.valid && upd.supported && sm.action}
              <button class="ghost sm" disabled={neutronBusy && sm.action.kind !== "view"}
                      title={neutronBusy ? $tr("Wait for the Neutron update to finish.") : ""}
                      onclick={() => onSummaryAction(p.path, sm.action)}>
                {sm.action.kind === "all" ? $tr("Update apps…") : sm.action.kind === "update" ? $tr("Update")
                  : sm.action.kind === "finish" ? $tr("Finish update") : $tr("View updates")}
              </button>
            {/if}
            <button class="ghost sm" disabled={provisioning !== null || !p.valid || !!plock}
                    title={plock ?? $tr("Run the Neutron provisioning recipe (wineboot, registry, fonts, DXVK). Takes a few minutes.")}
                    onclick={() => runProvision(p.path)}>
              {provisioning === p.path ? $tr("Provisioning…") : $tr("Provision")}
            </button>
            {#if p.valid && fonts[p.path] && fonts[p.path].status !== "good"}
              <button class="ghost sm" disabled={repairingFonts !== null || provisioning !== null || !!plock
                                                 || (fonts[p.path].apps_running?.length ?? 0) > 0}
                      title={(fonts[p.path].apps_running?.length ?? 0) > 0
                               ? $tr('Close {apps} first — apps read fonts at startup', { apps: joinComma(fonts[p.path].apps_running, $locale) })
                               : $tr('Repair: {repair}. Then re-verify.', { repair: (fonts[p.path].repair ?? []).join("; ") })}
                      onclick={() => runFontsRepair(p.path)}>
                {repairingFonts === p.path ? $tr("Repairing…") : $tr("Repair fonts")}
              </button>
            {:else if p.valid}
              <button class="ghost sm" disabled={repairingFonts !== null || provisioning !== null}
                      title={$tr('Re-run the font verification for this prefix (read-only)')}
                      onclick={() => recheckFonts(p.path)}>{$tr('Check fonts')}</button>
            {/if}
            {#if p.valid}
              <button class="ghost sm" disabled={closing !== null || provisioning !== null || repairingFonts !== null || trashing !== null || !!plock}
                      title={plock ?? $tr("Close every app and background program in this prefix")}
                      onclick={() => (confirmClose = p)}>{closing === p.path ? $tr("Closing…") : $tr("Close all")}</button>
              <button class="ghost sm" disabled={!!plock || trashing !== null}
                      title={plock ?? $tr("Wine's own settings for this prefix (winecfg)")}
                      onclick={() => prefixTool(p.path, "winecfg")}>{$tr('Wine configuration')}</button>
              <button class="ghost sm" disabled={!!plock || trashing !== null}
                      title={plock ?? $tr("Wine's registry editor for this prefix (regedit)")}
                      onclick={() => prefixTool(p.path, "regedit")}>{$tr('Registry editor')}</button>
            {/if}
            <button class="ghost sm danger" onclick={() => (p.valid ? forgetPrefix(p.path) : (confirmForget = p))}
                    title={$tr('Remove from this list. Does NOT delete the prefix on disk.')}>{$tr('Forget')}</button>
            {#if p.valid}
              <button class="ghost sm danger" disabled={provisioning !== null || trashing !== null || !!plock}
                      title={plock ?? $tr("Move this prefix and everything in it to the trash")}
                      onclick={() => (confirmTrash = p)}>{trashing === p.path ? $tr("Removing…") : $tr("Remove")}</button>
            {/if}
          </div>
        </div>
      {/each}

      {#if prefixes.length === 0}
        <div class="empty-apps">{$tr('No prefixes registered yet.')}</div>
      {/if}

      {#if discovered.length}
        <div class="disc">
          <div class="disc-label">{$tr('Found on this machine, not yet added')}</div>
          {#each discovered as d (d.path)}
            <div class="prow ghost-row">
              <div class="pmain">
                <div class="pname">{d.name}</div>
                <div class="ppath">{d.path}</div>
              </div>
              <div class="pacts">
                <button class="primary sm" onclick={() => adoptPrefix(d.path, d.name)}>{$tr('Add')}</button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </section>
    </div>
  {:else if view === "mudhut"}
    <header>
      <div>
        <div class="title">Mud Hut</div>
        <div class="subtitle">
          {#if mhMethod === null}{$tr('Install Adobe apps · choose how to install')}
          {:else if mhMethod === "updates"}{$tr('Update installed apps')}
          {:else if mhMethod === "download"}{$tr('Download from Adobe')}
          {:else if mhMethod === "windows"}{$tr('Copy from a Windows install')}
          {:else}{$tr('Install from an offline package')}{/if}
        </div>
      </div>
    </header>
    <div class="scroll">
      {#if mhMethod === null}
        <!-- Method picker. None of the three needs an Adobe sign-in. -->
        <section class="mh-methods">
          <button class="method-card" onclick={() => (mhMethod = "windows")}>
            <div class="method-h">{$tr('Copy from an existing Windows install')}</div>
            <div class="method-d">{$tr('Point Mud Hut at a licensed Windows Adobe install and copy it in.')} <b>{$tr('No Adobe sign-in needed.')}</b></div>
          </button>
          <button class="method-card" onclick={() => (mhMethod = "offline")}>
            <div class="method-h">{$tr('Install from an offline package')}</div>
            <div class="method-d">{$tr('Use a pre-downloaded Adobe offline installer / package.')} <b>{$tr('No Adobe sign-in needed.')}</b></div>
          </button>
          <button class="method-card" onclick={() => { mhMethod = "download"; loadCatalog(); }}>
            <div class="method-h">{$tr('Download from Adobe')}</div>
            <div class="method-d">{$tr('Fetch genuine app files straight from Adobe.')} <b>{$tr('No sign-in to install')}</b>{$tr(' — you sign in inside the app, the same as on Windows.')}</div>
          </button>
          <button class="method-card" onclick={openUpdates}>
            <div class="method-h">{$tr('Update installed apps')}{readyN ? ` (${readyN})` : ""}</div>
            <div class="method-d">{$tr('See which of your Adobe apps have newer versions, and update them.')} <b>{$tr('Nothing updates until you choose to.')}</b></div>
          </button>
        </section>
      {:else if mhMethod === "updates"}
        <!-- Mud Hut's check, prefix by prefix. Every fact and sentence here is Mud Hut's
             (`mudhut check-updates`); the buttons open the one update dialog. -->
        <section class="mudhut">
          <button class="link-back" onclick={backToMethods}>{$tr('← Back to install options')}</button>
          <div class="updv">
            <div class="updv-head">
              {#if !upd.supported}
                <div class="updv-quiet">{upd.unsupported === "missing"
                  ? $tr("Set up Neutron to get Adobe update checks.")
                  : $tr("Update Neutron to get Adobe update checks.")}</div>
              {:else}
                <div class="updv-quiet">
                  {#if upd.refreshing}{$tr('Checking with Adobe…')}
                  {:else if upd.lastReachedAt}{$tr('Last checked {when}', { when: when(upd.lastReachedAt) })}
                  {:else}{$tr('Not checked with Adobe yet')}{/if}
                </div>
                <button class="ghost sm" disabled={upd.refreshing || !validPrefixPaths().length}
                        onclick={() => checkNow(validPrefixPaths())}>{$tr('Check now')}</button>
              {/if}
            </div>
            {#if upd.supported && upd.lastNetwork && !upd.lastNetwork.online}
              <div class="updv-quiet">{upd.lastNetwork.feed_error ?? $tr("Couldn't reach Adobe.")} {$tr('This shows what Mud Hut last knew.')}</div>
            {/if}
            {#if upd.supported && upd.failed}
              <div class="updv-quiet">{$tr('Update check failed: {error}', { error: upd.failed })}</div>
            {/if}

            {#if upd.supported}
              {#each prefixes.filter((x) => x.valid) as p (p.path)}
                {@const ps = upd.prefixes[p.path]}
                {@const act = prefixActive(p.path)}
                {@const choices = readyUpdates(ps?.apps)}
                {@const lock = lockFor(p.path)}
                <div class="updv-prefix">
                  <div class="updv-pname">{p.name} <span class="updv-ppath">{p.path}</span></div>
                  {#if !ps}
                    <div class="updv-quiet">{$tr('Not checked yet')}</div>
                  {:else if ps.ok === false}
                    <div class="updv-quiet">{prefixError(ps, $tr)}</div>
                  {:else}
                    {#if act && !act.ours}
                      <div class="updv-quiet">
                        {$tr('An update is running')}{act.startedAt ? $tr(' (started {when})', { when: when(act.startedAt) }) : ""}{$tr('. Collider follows it until it finishes.')}
                        {#if act.log}{$tr('Log:')} <span class="sel">{act.log}</span>{/if}
                      </div>
                    {/if}
                    {#each ps.apps ?? [] as row (rowKey(row))}
                      {@const cv = cardView({ row, id: row.id, name: row.name, pstate: ps, job: upd.jobs[p.path],
                                               outcome: outcomeFor(p.path, row.id, row), neutronBusy }, $tr)}
                      {@const problem = installedProblem(row, $tr)}
                      <div class="updv-row">
                        <div class="updv-main">
                          <div class="updv-name">{row.name} <span class="updv-ver">{installedLabel(row)}</span>
                            {#if cv.outcomePill}<span class="updv-pill {cv.outcomePill.cls}">{cv.outcomePill.text}</span>{/if}
                          </div>
                          {#if cv.progress}
                            <div class="prov">
                              <div class="prov-bar"><div class="prov-fill" style="width: {cv.progress.pct ?? 100}%"></div></div>
                              <div class="prov-msg">{cv.progress.pct !== null ? `${cv.progress.pct}% · ` : ""}{cv.progress.text}</div>
                            </div>
                          {:else}
                            <div class="updv-status">{rowStatus(row)}</div>
                            {#each rowExtras(row) as x}
                              <div class="updv-status muted">{x.text}</div>
                            {/each}
                          {/if}
                          {#if cv.button?.reason && row.update?.can_update === false}
                            <div class="updv-note">{cv.button.reason}</div>
                          {/if}
                          {#if cv.note}<div class="updv-note {cv.noteCls}">{cv.note}{#if cv.again}<br /><button class="ghost sm updv-back"
                                    onclick={() => openUpdate(p.path, "again", row)}>{cv.again}</button>{/if}</div>{/if}
                          {#if problem}<div class="updv-note warn">{problem.text}{#if problem.why}{" "}{problem.why}{/if}{#if problem.button && !cv.progress}<br /><button class="ghost sm updv-back" disabled={!!lock} title={lock ?? ""}
                                    onclick={() => openUpdate(p.path, "rollback", row)}>{problem.button}</button>{/if}</div>{/if}
                          {#if cv.log}<div class="updv-note">{$tr('Log:')} <span class="sel">{cv.log}</span></div>{/if}
                          {#if !cv.progress}<SpeechNote prefix={p.path} id={row.id} {row} />{/if}
                        </div>
                        <div class="updv-acts">
                          {#if cv.button}
                            <button class="ghost sm" disabled={cv.button.disabled} title={cv.button.reason ?? ""}
                                    onclick={() => openUpdate(p.path, cv.button.action, row)}>{cv.button.label}</button>
                          {/if}
                          {#if !cv.progress}
                            {#each rowExtras(row) as x}
                              {#if x.label}
                                <button class="ghost sm" disabled={!!lock} title={lock ?? ""}
                                        onclick={() => openUpdate(p.path, x.action, row)}>{x.label}</button>
                              {/if}
                            {/each}
                          {/if}
                        </div>
                      </div>
                    {/each}
                    {#if !(ps.apps ?? []).length}
                      <div class="updv-quiet">{$tr('No Adobe apps that Mud Hut can update were found here.')}</div>
                    {/if}
                    {#if choices.length > 1 && !act}
                      <div class="updv-all">
                        <button class="primary sm" disabled={!!lock} title={lock ?? ""}
                                onclick={() => openUpdate(p.path, "all")}>{$tr("Update apps in {name} ({n})…", { name: p.name, n: choices.length })}</button>
                      </div>
                    {/if}
                  {/if}
                </div>
              {/each}
              {#if !prefixes.some((x) => x.valid)}
                <div class="updv-quiet">{$tr('No prefixes yet. Install an app first.')}</div>
              {/if}
            {/if}
          </div>
        </section>
      {:else}
        <!-- download / windows / offline — the install phases (progress / done /
             error) are shared; only the pick step differs per method.
             No sign-in here: downloads come from Adobe's public servers, and
             windows/offline install from local files. You sign in inside the app,
             the same as on Windows. -->
        <section class="mudhut">
          <button class="link-back" onclick={backToMethods}>{$tr('← Back to install options')}</button>
          <!-- The registered prefixes, and "New prefix…" with its folder as an explicit choice. -->
          {#snippet installInto()}
            {@const known = prefixes.filter((p) => p.valid)}
            {@const picked = !mhNew && known.some((p) => p.path === mhTarget)}
            <div class="mh-target">
              <label for="mh-into">{$tr('Install into')}</label>
              {#if known.length}
                <select id="mh-into" class="scale-select" value={picked ? mhTarget : ""}
                        onchange={(e) => pickTarget(e.currentTarget.value)}>
                  {#each known as p (p.path)}
                    <option value={p.path}>{p.name} · {p.path}</option>
                  {/each}
                  <option value="">{$tr('New prefix…')}</option>
                </select>
              {/if}
              {#if !picked}
                <input bind:value={mhTarget} spellcheck="false" aria-label={$tr('Install into')} />
              {/if}
            </div>
          {/snippet}
          {#if mhInstall.phase === "installing"}
            <div class="signin-card">
              <div class="signin-h">{$tr("Installing {name}…", { name: mhInstall.name })}</div>
              <div class="install-stage" class:named={mhInstall.stage === "speech-packs"}>{mhInstall.stage === "speech-packs"
                ? stageLabel(mhInstall.stage, $tr) : mhInstall.stage || $tr("starting")}</div>
              <div class="progress"><div class="bar" class:indet={mhInstall.pct === null} style="width: {mhInstall.pct ?? 100}%"></div></div>
              <!-- Waiting for apps to close: Mud Hut's sentence names them, so it is shown whole. -->
              <div class="install-msg" class:install-wait={mhInstall.stage === "waiting"}>{mhInstall.msg}</div>
              {#if mhInstall.detail}<div class="install-msg">{mhInstall.detail}</div>{/if}
              <div class="signin-d">
                {#if mhInstall.method === "download"}{$tr('Downloading + installing genuine {name} from Adobe.', { name: mhInstall.name })}
                {:else if mhInstall.method === "windows"}{$tr('Copying {name} from your Windows install and provisioning the prefix.', { name: mhInstall.name })}
                {:else}{$tr('Installing {name} from the offline package.', { name: mhInstall.name })}{/if}
                {$tr('This takes a while — safe to leave running.')}
              </div>
            </div>
          {:else if mhInstall.phase === "done"}
            <div class="signin-card">
              <div class="signin-h">✓ {$tr("{name} installed", { name: mhInstall.name })}</div>
              <div class="signin-d">{$tr('Installed into')} {mhInstall.prefix}{$tr('. It now appears in')} <b>{$tr('Apps')}</b>{$tr(' — launch it there and sign in inside the app, the same as on Windows.')}</div>
              {#if mhInstall.note}<div class="signin-d warn">{mhInstall.note}</div>{/if}
              <div class="mh-speech"><SpeechNote prefix={mhInstall.prefix} id={mhInstall.app} progress
                row={mhInstall.build ? { id: mhInstall.app, installed: { version: mhInstall.build } } : null} /></div>
              <button class="primary" onclick={() => { resetInstall(); openApps(); }}>{$tr('Go to Apps')}</button>
              <button class="ghost" onclick={resetInstall}>{$tr('Install another')}</button>
            </div>
          {:else if mhInstall.phase === "error"}
            <div class="signin-card">
              <div class="banner err">{mhInstall.error}</div>
              <button class="primary" onclick={resetInstall}>{$tr('Back to apps')}</button>
            </div>
          {:else if mhPlanning}
            <div class="signin-card">
              <div class="signin-h">{$tr("Install {name}", { name: mhPlanning.name })}</div>
              <div class="signin-d">{$tr('Checking which versions Adobe offers…')}</div>
              <button class="ghost" onclick={() => (mhPlanning = null)}>{$tr('Back')}</button>
            </div>
          {:else if mhConfirm}
            <div class="signin-card">
              <div class="signin-h">{$tr("Install {name}", { name: mhConfirm.name })}</div>
              {#if mhConfirm.choice}
                {#each mhConfirm.choice.rows as v, i}
                  <label class="speech-opt" class:off={v.reason || v.installed}>
                    <input type="radio" bind:group={mhVersion} value={v.value} disabled={v.value === null} />
                    <span>{$tr("Version {v}", { v: v.label })}{#if v.value === "" && i === 0}{" "}<span class="speech-help inline">{$tr('Newest')}</span>{/if}{#if v.installed}{" "}<span class="speech-help inline">{$tr('Installed')}</span>{/if}
                      {#if v.reason}<span class="speech-help warn">{$tr("Can't be installed. It has a known problem on Neutron: {reason}", { reason: v.reason })}</span>{/if}
                    </span>
                  </label>
                {/each}
              {/if}
              {#if mhConfirm.choice?.none}
                <div class="signin-d">{$tr("This prefix already has every version that can be installed.")}
                  {#if SPEECH_APPS.includes(mhConfirm.id) && upd.speech}{$tr("You can add Speech to Text languages in the app's menu.")}{/if}</div>
              {:else}
              {#if mhConfirm.english}
                <label class="speech-opt">
                  <!-- All languages include it: then it is checked and cannot be changed. -->
                  <input type="checkbox" checked={mhEnglish || mhSpeech} disabled={mhSpeech}
                         onchange={(e) => (mhEnglish = e.currentTarget.checked)} />
                  <span>{speechEnglishLabel(mhConfirm.english.bytes, $tr)}
                    <span class="speech-help" class:warn={mhConfirm.english.out}>{!mhConfirm.english.out ? $tr(SPEECH_ENGLISH_HELP)
                      : speechReason(mhConfirm.english.code, $tr) ? $tr("It would be left out now: {reason}.", { reason: speechReason(mhConfirm.english.code, $tr) })
                      : $tr("It would be left out now. You can add it later in the app's menu.")}</span>
                  </span>
                </label>
              {/if}
              {#if SPEECH_APPS.includes(mhConfirm.id)}
                <label class="speech-opt">
                  <input type="checkbox" bind:checked={mhSpeech} />
                  <span>{$tr(SPEECH_LABEL)}
                    <span class="speech-help">{$tr(SPEECH_HELP)}</span>
                  </span>
                </label>
              {/if}
              <button class="primary" onclick={() => startInstall(mhConfirm, { ...speechFlags({ english: !mhConfirm.english || mhEnglish, all: mhSpeech }), version: mhVersion || null })}>{$tr('Install')}</button>
              {/if}
              <button class="ghost" onclick={() => (mhConfirm = null)}>{$tr('Back')}</button>
            </div>
          {:else if mhMethod === "download"}
            <div class="signin-card">
              <div class="signin-h">{$tr('Choose an app to install')}</div>
              <div class="signin-d">{$tr('Genuine Adobe files download straight from Adobe — no sign-in needed to install. You sign in inside the app, the same as on Windows.')}</div>
              {@render installInto()}
              <div class="mh-applist">
                {#each mhCatalog as a}
                  <button class="mh-app" onclick={() => pickInstall(a)}>
                    <span class="mh-app-badge">{a.sap}</span>
                    <span class="mh-app-name">{a.name}</span>
                    <span class="mh-app-go">{$tr('Install →')}</span>
                  </button>
                {/each}
                {#if mhCatalogLoad.phase === "error"}
                  <div class="banner err mh-banner">{$tr("Could not load the app list: {error}", { error: mhCatalogLoad.error })}</div>
                {:else if mhCatalogLoad.phase === "loading"}
                  <div class="signin-d">{$tr('Loading catalog…')}</div>
                {/if}
              </div>
            </div>
          {:else}
            <!-- windows / offline — source picker, then the apps found in it. -->
            <div class="signin-card">
              <div class="signin-h">
                {mhMethod === "windows" ? $tr("Choose the Windows install") : $tr("Choose the offline package")}
              </div>
              <div class="signin-d">
                {#if mhMethod === "windows"}
                  {$tr('Point at a Windows install root — a Wine')} <b>drive_c</b>{$tr(', a mounted Windows')}
                  <b>C:</b>{$tr(' drive, or a copied tree (anything containing')}
                  <b>Program&nbsp;Files/Adobe</b>{$tr('). No Adobe sign-in needed.')}
                {:else}
                  {$tr('Point at an offline package — either a folder in the layout')} <b>mudhut download</b>{$tr(' stages (per-app folders with')}
                  <b>Application.json</b>{$tr(' + payload files), or an')} <b>.iso</b>{$tr(' disc image, which is mounted and installed from directly. No extracting, no copying, no Adobe sign-in needed.')}
                {/if}
              </div>
              <div class="mh-target">
                <label>{mhMethod === "windows" ? $tr("Windows install root") : $tr("Package folder or .iso")}</label>
                <div class="mh-source-row">
                  <input bind:value={mhSource} spellcheck="false"
                         placeholder={mhMethod === "windows" ? "/path/to/drive_c or mounted C:" : "/path/to/package/products or /path/to/disc.iso"}
                         onkeydown={(e) => { if (e.key === "Enter") scanSource(); }} />
                  <button class="ghost" onclick={browseSource}>{$tr('Browse…')}</button>
                  {#if mhMethod === "offline"}
                    <button class="ghost" onclick={browseSourceIso}>{$tr('Choose ISO…')}</button>
                  {/if}
                  <button class="ghost" onclick={scanSource}
                          disabled={!mhSource.trim() || mhScan.phase === "scanning"}>
                    {mhScan.phase === "scanning" ? $tr("Scanning…") : $tr("Scan")}
                  </button>
                </div>
              </div>
              {#if mhScan.phase === "error"}
                <div class="banner err mh-banner">{mhScan.error}</div>
              {:else if mhScan.phase === "done"}
                {#if mhKindMismatch}
                  <div class="banner err mh-banner">
                    {mhScan.kind === "windows"
                      ? $tr("That folder is a Windows install, not an offline package — go back and pick “Copy from an existing Windows install”.")
                      : $tr("That folder is an offline package, not a Windows install — go back and pick “Install from an offline package”.")}
                  </div>
                {:else}
                  {@render installInto()}
                  <div class="mh-applist">
                    {#each mhScan.apps as a}
                      {#if a.present}
                        <button class="mh-app" onclick={() => startInstall(a)}>
                          <span class="mh-app-badge">{a.sap}</span>
                          <span class="mh-app-name">{a.name}</span>
                          <span class="mh-app-go">{$tr('Install →')}</span>
                        </button>
                      {:else}
                        <div class="mh-app absent">
                          <span class="mh-app-badge">{a.sap}</span>
                          <span class="mh-app-name">{a.name}</span>
                          <span class="mh-app-go">{$tr('not found')}</span>
                        </div>
                      {/if}
                    {/each}
                    {#if !mhScan.apps.some((a) => a.present)}
                      <div class="signin-d">{$tr('No installable Adobe apps found in this source.')}</div>
                    {/if}
                  </div>
                {/if}
              {/if}
            </div>
          {/if}
        </section>
      {/if}
    </div>
  {:else if view === "support"}
    <header>
      <div>
        <div class="title">{$tr('Support')}</div>
        <div class="subtitle">{$tr('Help keep Neutron going')}</div>
      </div>
    </header>
    <div class="scroll"><SupportPanel /></div>
  {:else if view === "preferences"}
    <header>
      <div>
        <div class="title">{$tr('Preferences')}</div>
        <div class="subtitle">{$tr('Collider settings')}{settingsDir ? $tr(' · stored in {dir}', { dir: settingsDir }) : ""}</div>
      </div>
    </header>
    <!-- Above the scrolling part: it is seen wherever the user is on the page. -->
    {#if prefError}
      <div class="banner err">{prefError}</div>
    {/if}
    <div class="scroll">
      <section class="prefs">
        <div class="pref-group">
          <div class="pref-label">{$tr('Language')}</div>
          <div class="pref-desc">{$tr('Choose the language shown in Collider.')}</div>
          <div class="pref-row">
            <select class="scale-select" value={settings.language ?? ""}
                    onchange={(e) => changeLanguage(e.currentTarget.value)}>
              <option value="">{$tr('System (follow system language)')}</option>
              {#each Object.entries(LOCALE_LABELS) as [code, label]}
                <option value={code}>{label}</option>
              {/each}
            </select>
          </div>
        </div>

        <div class="pref-group">
          <div class="pref-label">{$tr('Display scale')}</div>
          <div class="pref-desc">
            {$tr('How large the app UI renders.')} <b>{$tr('Auto')}</b> {$tr("matches your desktop's scale. Best results: set the same scale in your desktop's display settings.")}
          </div>
          <div class="pref-row">
            <select class="scale-select"
                    value={settings.scale_mode === "manual" && settings.scale_value ? String(settings.scale_value) : "auto"}
                    onchange={(e) => setScale(e.currentTarget.value)}>
              <option value="auto">{$tr("Auto (match desktop)")}{detectedScale?.scale ? ` — ${pct(detectedScale.scale)}` : ""}</option>
              {#each SCALE_STEPS as st}
                <option value={String(st)}>{pct(st)}</option>
              {/each}
              {#if settings.scale_mode === "manual" && settings.scale_value && !SCALE_STEPS.includes(settings.scale_value)}
                <option value={String(settings.scale_value)}>{pct(settings.scale_value)} {$tr("(not a Windows step)")}</option>
              {/if}
            </select>
          </div>
          {#if detectedScale?.warning && settings.scale_mode !== "manual"}
            <div class="pref-desc warn">⚠ {detectedScale.warning}</div>
          {/if}
        </div>

        <div class="pref-group">
          <div class="pref-label">{$tr('Window decoration theme')}</div>
          <div class="pref-desc">
            {$tr('Colors for the title bar, menu bar and window buttons Neutron draws around every app in the prefix, and for the dialogs Wine draws. Pick a preset or edit any color to make a custom theme.')}
            {$tr('Applied to the prefix on launch —')} <b>{$tr('restart the app to see changes')}</b>{$tr('.')}
          </div>
          <div class="pref-row">
            {#each [...themePresets, { id: "custom", label: $tr("Custom") }] as p}
              <label class="radio">
                <input type="radio" name="theme" value={p.id}
                       checked={settings.theme === p.id}
                       onchange={() => setTheme(p.id)} />
                {$tr(p.label)}
              </label>
            {/each}
          </div>

          <div class="theme-editor">
            {#each COLOR_GROUPS as group}
              <div class="theme-col">
                <div class="theme-col-label">{$tr(group.label)}</div>
                {#each group.keys as [key, label]}
                  <label class="swatch-row">
                    <input type="color" class="swatch"
                           value={rgbToHex(activeColors()[key])}
                           oninput={(e) => setColor(key, e.currentTarget.value)} />
                    <span>{$tr(label)}</span>
                  </label>
                {/each}
              </div>
            {/each}
          </div>

          {#if lowContrast.length}
            <div class="pref-desc warn">
              ⚠ {$tr("Low contrast in the {names} — text may be hard to read.", { names: joinAnd(lowContrast.map((x) => $tr(x)), $locale) })}
            </div>
          {/if}

          <div class="theme-col-label" style="margin-top:18px;">{$tr('Window buttons (_ □ X)')}</div>
          <div class="icon-grid">
            {#each iconSets as s}
              <button class="icon-card" class:sel={settings.button_icon_set === s.id}
                      onclick={() => { settings.button_icon_set = s.id; saveSettings(); }}>
                {#if s.preview}
                  <img class="icon-thumb" src={s.preview} alt={s.label} />
                {:else}
                  <span class="icon-thumb placeholder">_&nbsp;□&nbsp;✕</span>
                {/if}
                <span class="icon-card-label">{$tr(s.label)}</span>
              </button>
            {/each}
            <button class="icon-card" onclick={importIcons} disabled={importing}>
              <span class="icon-thumb placeholder">{importing ? "…" : "+"}</span>
              <span class="icon-card-label">{importing ? $tr("Importing…") : $tr("Import…")}</span>
            </button>
          </div>
          <div class="pref-desc muted">
            {$tr('Pick a style or import your own — a folder with')} <b>{$tr('close')}</b>{listSeparator($locale)}<b>{$tr('min')}</b>{listSeparator($locale)}<b>{$tr('max')}</b>{listSeparator($locale)}<b>{$tr('restore')}</b>
            {$tr('images (.png or .ico). Restart the app to apply; the close button still highlights red on hover.')}
          </div>

          <div class="pref-row" style="margin-top:12px;">
            <button class="ghost-btn" onclick={resetToDark} disabled={settings.theme === "dark"}>
              {$tr('Reset to Dark')}
            </button>
            <span class="muted">{$tr('Close-button hover stays red on every theme (by design).')}</span>
          </div>
        </div>

        <div class="pref-group">
          <div class="pref-label">{$tr('Adobe app updates')}</div>
          <div class="pref-desc">
            {$tr('While it is open, Collider checks with Adobe about once a day which versions of your Adobe apps are available. It sends no account or file information. Nothing installs until you choose to update.')}
          </div>
          {#if !upd.supported}
            <div class="pref-desc warn">{upd.unsupported === "missing"
              ? $tr("Set up Neutron to get Adobe update checks.")
              : $tr("Update Neutron to get Adobe update checks.")}</div>
          {:else}
            <label class="radio">
              <input type="checkbox" checked={settings.adobe_update_check !== false}
                     onchange={(e) => setUpdateSetting("adobe_update_check", e.currentTarget.checked)} />
              {$tr('Check for Adobe app updates')}
            </label>
            <div class="pref-row" style="margin-top:10px;">
              <span class="muted pref-small">
                {#if upd.refreshing}{$tr('Checking with Adobe…')}
                {:else if upd.lastReachedAt}{$tr('Last checked {when}', { when: when(upd.lastReachedAt) })}
                {:else}{$tr('Not checked with Adobe yet')}{/if}
              </span>
              <button class="ghost-btn" disabled={upd.refreshing || !validPrefixPaths().length}
                      onclick={() => checkNow(validPrefixPaths())}>{$tr('Check now')}</button>
            </div>
            {#if upd.lastNetwork && !upd.lastNetwork.online}
              <div class="pref-desc muted" style="margin:8px 0 0;">{upd.lastNetwork.feed_error ?? $tr("Couldn't reach Adobe.")}
                {$tr('Collider shows what Mud Hut last knew.')}</div>
            {/if}
            {#if upd.failed}
              <div class="pref-desc muted" style="margin:8px 0 0;">{$tr('Update check failed: {error}', { error: upd.failed })}</div>
            {/if}
          {/if}
          <label class="radio" style="margin-top:14px;">
            <input type="checkbox" checked={settings.adobe_update_snapshot !== false}
                   onchange={(e) => setUpdateSetting("adobe_update_snapshot", e.currentTarget.checked)} />
            {$tr('Keep a backup copy before updating (uses disk space)')}
          </label>
          <div class="pref-desc muted" style="margin:6px 0 0;">
            {$tr('If an update fails, the backup copy is put back automatically.')}
          </div>
        </div>

        <div class="pref-group">
          <div class="pref-label">Neutron</div>
          <div class="pref-desc">
            {#if vers?.cli}
              CLI {vers.cli} · neutron-wine {vers.neutron_wine ?? $tr('not installed')} ·
              Mud Hut {vers.mudhut ?? $tr('not installed')} · Collider {vers.collider}
            {:else}
              {$tr('The Neutron CLI is not installed. Use')} <b>{$tr('Set up')}</b> {$tr('on the Apps page.')}
            {/if}
          </div>
          {#if nrun.phase === "running" && nrun.kind === "update"}
            <div class="pref-desc">{$tr('Updating')} · {nrun.stage} {nrun.msg}</div>
          {:else if nrun.phase === "done" && nrun.kind === "update"}
            {#each updateSummary(nrun.result, $tr) as line}
              <div class="pref-desc" class:warn={line.warn}>{line.text}</div>
            {/each}
          {:else if nrun.phase === "error" && nrun.kind === "update"}
            <div class="pref-desc warn">⚠ {nrun.error}</div>
          {/if}
          {#if uninstalling}
            <div class="pref-desc">{$tr('Uninstalling Neutron…')}</div>
          {:else if uninstallError}
            <div class="pref-desc warn">⚠ {uninstallError}</div>
          {:else if uninstalled}
            {#each uninstallSummary(uninstalled, $tr) as line}
              <div class="pref-desc" class:warn={line.warn} style="overflow-wrap:anywhere;">{line.text}</div>
            {/each}
          {/if}
          <div class="pref-row">
            <!-- "Update Neutron", not "Update": Adobe app updates have their own buttons. The two
                 never run together here (Neutron's update re-provisions prefixes); Mud Hut's prefix
                 lock is what keeps them apart for real. -->
            <button class="ghost-btn" onclick={() => runNeutron("update")}
                    disabled={!vers?.cli || nrun.phase === "running" || uninstalling || anyJob()}
                    title={anyJob() ? $tr("Wait for the Adobe app update to finish.") : ""}>
              {nrun.phase === "running" && nrun.kind === "update" ? $tr("Updating…") : $tr("Update Neutron")}
            </button>
            <button class="ghost-btn" onclick={askUninstall}
                    disabled={!vers?.cli || nrun.phase === "running" || uninstalling}>{$tr('Uninstall…')}</button>
          </div>
          {#if confirmUninstall}
            <div class="confirm">
              <div>{$tr("This removes Neutron's runtime, downloads, logs, menu entries and icons, file associations, the KWin script and rule, the neutron command, Mud Hut, and Collider itself with its settings. ntsync stays on.")}</div>
              {#if !uninstallPlan}
                <div class="muted">{$tr("Looking for Neutron's prefixes…")}</div>
              {:else if uninstallPlan.error}
                <div class="pref-desc warn" style="margin:0;">⚠ {uninstallPlan.error}</div>
              {:else if uninstallPlan.prefixes.length}
                <label class="radio">
                  <input type="checkbox" bind:checked={uninstallPrefixes} />
                  {$tr('Also move my prefixes to the trash (the Adobe apps and their settings)')}
                </label>
                <div class="muted">{$tr("These are all of Neutron's prefixes, also any that are not in Collider's list. You can restore them from your file manager's Trash until you empty it.")}</div>
                <ul class="sel" style="margin:0; padding-left:18px;">
                  {#each uninstallPlan.prefixes as p}<li>{p}</li>{/each}
                </ul>
              {/if}
              <div class="pref-row">
                <button class="ghost-btn danger" onclick={runUninstall}>{$tr('Uninstall')}</button>
                <button class="ghost-btn" onclick={() => (confirmUninstall = false)}>{$tr('Cancel')}</button>
              </div>
            </div>
          {/if}
        </div>
      </section>
    </div>
  {/if}

    <footer>
      {#if vers?.cli}
        <span class="dot ok"></span>
        {$tr('Neutron CLI')} {vers.cli}
      {:else if vers}
        <span class="dot bad"></span>
        {$tr('Neutron CLI not installed')}
      {/if}
    </footer>
  </main>
  </div>

  {#if udReq}
    <UpdateDialog req={udReq} prefixName={prefixName(udReq.prefix)}
                  snapshot={settings.adobe_update_snapshot !== false}
                  onconfirm={onUpdateConfirm} oncancel={() => (udReq = null)} />
  {/if}

  {#if rmReq}
    <!-- "Remove…" from an Adobe app's menu: Mud Hut removes it; the app list is re-read behind the
         dialog once it has, and the dialog stays with the outcome until closed. -->
    <RemoveDialog req={rmReq} prefixName={prefixName(rmReq.prefix)}
                  onremoved={() => { if (rmReq?.prefix === prefix) refresh(); }}
                  onclose={() => (rmReq = null)} />
  {/if}

  {#if spReq}
    <SpeechDialog req={spReq} prefixName={prefixName(spReq.prefix)} onclose={() => (spReq = null)} />
  {/if}

  <LogHost />

  {#if reportOpen}
    <ReportDialog prefix={prefixValid ? prefix : null} onclose={() => (reportOpen = false)} />
  {/if}

  {#if confirmTrash}
    <div class="modal-back">
      <div class="modal" role="alertdialog" aria-labelledby="trash-h">
        <div class="modal-h" id="trash-h">{$tr('Remove {name}?', { name: confirmTrash.name })}</div>
        <div class="modal-p">
          {$tr('The prefix')} <code>{confirmTrash.path}</code> {$tr('moves to the trash with everything in it')}{confirmTrash.apps.length
            ? $tr(', including {apps}', { apps: joinComma(confirmTrash.apps, $locale) }) : ""}{$tr(": its programs, their settings and their files. Its menu entries are removed. You can restore it from your file manager's Trash until you empty the trash.")}
        </div>
        <div class="modal-p">{$tr('Close every app and program in it first.')}</div>
        <div class="modal-actions">
          <button class="ghost-btn danger" onclick={() => removeToTrash(confirmTrash.path)}>{$tr('Move to trash')}</button>
          <button class="primary" onclick={() => (confirmTrash = null)}>{$tr('Cancel')}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if confirmClose}
    <div class="modal-back">
      <div class="modal" role="alertdialog" aria-labelledby="close-all-h">
        <div class="modal-h" id="close-all-h">{$tr('Close everything in {name}?', { name: confirmClose.name })}</div>
        <div class="modal-p">{$tr("Open apps are asked to close first, so you can save your work. Then everything still running in the background is closed too, including renders and plugin helpers.")}</div>
        <div class="modal-actions">
          <button class="primary" onclick={() => closeEverything(confirmClose)}>{$tr('Close all')}</button>
          <button class="ghost-btn" onclick={() => (confirmClose = null)}>{$tr('Cancel')}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if confirmForget}
    <div class="modal-back">
      <div class="modal" role="alertdialog" aria-labelledby="forget-h">
        <div class="modal-h" id="forget-h">{$tr('Forget {name}?', { name: confirmForget.name })}</div>
        <div class="modal-p">{$tr('The folder of this prefix is missing:')} <code>{confirmForget.path}</code></div>
        <div class="modal-p">{$tr("It may have been deleted, or be on a drive that is not plugged in. Forget takes it off the list in Collider and in Neutron and removes its menu entries. No prefix files are deleted.")}</div>
        <div class="modal-actions">
          <button class="ghost-btn danger" onclick={() => forgetPrefix(confirmForget.path, true)}>{$tr('Forget')}</button>
          <button class="primary" onclick={() => (confirmForget = null)}>{$tr('Cancel')}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if closeGuard}
    <div class="modal-back">
      <div class="modal" role="alertdialog" aria-labelledby="close-guard-h">
        <div class="modal-h" id="close-guard-h">{$tr('Collider is still working')}</div>
        {#each closeGuard as line}
          <div class="modal-p">{line}</div>
        {/each}
        <div class="modal-actions">
          <button class="primary" onclick={() => (closeGuard = null)}>{$tr('Keep Collider open')}</button>
          <button class="ghost-btn danger" onclick={closeAnyway}>{$tr('Close anyway')}</button>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .app { display: flex; flex-direction: column; height: 100vh; overflow: hidden; font-family: system-ui, sans-serif; color: #e8e8ec; }
  .shell { display: flex; flex: 1; min-height: 0; }

  /* Title strip + window controls (DECISIONS C34). The strip is the page's own background, no
     border, no title; the buttons follow .ghost (dim glyphs, 6px radius) and .dot.bad for close. */
  .titlebar { flex-shrink: 0; height: 36px; display: flex; align-items: center; justify-content: flex-end; padding: 0 8px; }
  .win-controls { display: flex; gap: 4px; }
  .win-btn { width: 28px; height: 24px; padding: 0; border: none; border-radius: 6px; background: transparent; color: rgba(255,255,255,0.6); display: flex; align-items: center; justify-content: center; cursor: default; transition: background .12s, color .12s; }
  .win-btn:hover { background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.85); }
  .win-btn:active { background: rgba(255,255,255,0.14); }
  .win-btn.close { background: rgba(226,75,74,0.18); color: #ff9b9b; }
  .win-btn.close:hover { background: rgba(226,75,74,0.32); color: #ffb3b3; }
  .win-btn.close:active { background: rgba(226,75,74,0.45); }
  .win-btn svg { fill: none; stroke: currentColor; stroke-width: 1; }
  /* Resize handles along the window edge; the corners win over the sides. */
  .resize-handle { position: fixed; z-index: 100; }
  .resize-handle.n { top: 0; left: 8px; right: 8px; height: 4px; cursor: n-resize; }
  .resize-handle.s { bottom: 0; left: 8px; right: 8px; height: 4px; cursor: s-resize; }
  .resize-handle.e { right: 0; top: 8px; bottom: 8px; width: 4px; cursor: e-resize; }
  .resize-handle.w { left: 0; top: 8px; bottom: 8px; width: 4px; cursor: w-resize; }
  .resize-handle.nw { top: 0; left: 0; width: 8px; height: 8px; cursor: nw-resize; }
  .resize-handle.ne { top: 0; right: 0; width: 8px; height: 8px; cursor: ne-resize; }
  .resize-handle.sw { bottom: 0; left: 0; width: 8px; height: 8px; cursor: sw-resize; }
  .resize-handle.se { bottom: 0; right: 0; width: 8px; height: 8px; cursor: se-resize; }

  aside { width: 200px; flex-shrink: 0; padding: 20px 14px; border-right: 1px solid rgba(255,255,255,0.06); display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .brand { display: flex; align-items: center; gap: 9px; padding: 0 6px 22px; }
  /* One copy per scale, each the exact pixel size it is drawn at. CSS picks it, not srcset:
     WebKit re-checks resolution media queries when the window moves to a monitor with another
     scale, but keeps the srcset choice it made at first paint. */
  .logo { width: 44px; height: 44px; display: block; flex-shrink: 0; background: url(/collider-logo-44.png) 0 0 / 44px 44px no-repeat; }
  @media (-webkit-min-device-pixel-ratio: 1.5), (min-resolution: 1.5dppx) { .logo { background-image: url(/collider-logo-88.png); } }
  @media (-webkit-min-device-pixel-ratio: 2.5), (min-resolution: 2.5dppx) { .logo { background-image: url(/collider-logo-132.png); } }
  @media (-webkit-min-device-pixel-ratio: 3.5), (min-resolution: 3.5dppx) { .logo { background-image: url(/collider-logo-176.png); } }
  .brand-name { font-size: 17px; font-weight: 700; }
  .brand-by { font-size: 9.5px; color: rgba(255,255,255,0.35); }
  .nav-section { flex-shrink: 0; font-size: 9.5px; text-transform: uppercase; letter-spacing: 1.2px; color: rgba(255,255,255,0.3); padding: 14px 8px 6px; }
  .nav-item { padding: 7px 10px; border-radius: 8px; font-size: 13px; color: rgba(255,255,255,0.6); cursor: pointer; }
  .nav-item.active { color: #fff; background: rgba(154,92,245,0.16); }
  .nav-item.disabled { color: rgba(255,255,255,0.25); cursor: default; }
  .nav-item.disabled:hover { background: transparent; }

  main { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
  header { flex-shrink: 0; padding: 16px 22px; border-bottom: 1px solid rgba(255,255,255,0.06); display: flex; align-items: center; justify-content: space-between; }
  .scroll { flex: 1; overflow-y: auto; min-height: 0; }
  header > div:first-child { min-width: 0; }
  .apps-sub { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .subtitle-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .subtitle-state { flex-shrink: 0; }
  .view-switch { display: flex; border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; overflow: hidden; background: rgba(255,255,255,0.04); }
  .view-switch button { width: 32px; padding: 0; border: none; background: transparent; color: rgba(255,255,255,0.45); display: flex; align-items: center; justify-content: center; cursor: pointer; }
  .view-switch button:hover { color: rgba(255,255,255,0.8); }
  .view-switch button[aria-pressed="true"] { background: rgba(154,92,245,0.22); color: #fff; }
  .view-switch svg { fill: currentColor; }
  .title { font-size: 16px; font-weight: 600; }
  .subtitle { font-size: 11.5px; color: rgba(255,255,255,0.4); margin-top: 2px; }

  /* appearance:none: WebKitGTK otherwise draws the closed select with the desktop's GTK theme and
     ignores this background, so a light theme put our light text on white (unreadable). */
  .scale-select { appearance: none; -webkit-appearance: none; color-scheme: dark; background: rgba(255,255,255,0.06) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='rgba(255,255,255,0.6)' stroke-width='1.5'/%3E%3C/svg%3E") no-repeat right 9px center; color: inherit; border: 1px solid rgba(255,255,255,0.12); border-radius: 6px; padding: 5px 26px 5px 8px; font-size: 12.5px; }
  .scale-select option { background: #1c1c1f; color: #e6e6e6; }
  .confirm { margin-top: 10px; padding: 12px 14px; border-radius: 8px; background: rgba(226,75,74,0.08); border: 1px solid rgba(226,75,74,0.25); font-size: 12.5px; display: flex; flex-direction: column; gap: 8px; }
  .banner { margin: 14px 22px 0; padding: 10px 14px; border-radius: 8px; font-size: 12.5px; }
  .banner.err { background: rgba(226,75,74,0.14); color: #ff9b9b; border: 1px solid rgba(226,75,74,0.3); }
  .banner.ok-note { margin: 0; background: rgba(46,182,115,0.12); color: #9fe3bd; border: 1px solid rgba(46,182,115,0.3);
                    line-height: 1.5; }
  .banner.ok-note code { overflow-wrap: anywhere; }   /* the path may break anywhere; the sentence only between words */
  .prereq { width: 100%; display: flex; flex-direction: column; gap: 8px; text-align: left; padding: 12px 14px;
            border-radius: 10px; background: rgba(239,159,39,0.08); border: 1px solid rgba(239,159,39,0.28); }
  .prereq-h { font-size: 13px; font-weight: 600; color: #f2c374; }
  .prereq-fail { font-size: 12px; line-height: 1.5; color: #ff9b9b; overflow-wrap: anywhere; }
  .prereq-d { font-size: 12px; line-height: 1.5; color: rgba(255,255,255,0.65); }
  .prereq-cmd { display: block; padding: 7px 10px; border-radius: 7px; background: rgba(0,0,0,0.35);
                font-size: 11.5px; color: #e8e8ec; word-break: break-all; user-select: text; }

  .grid { padding: 22px; display: grid; grid-template-columns: repeat(auto-fill, 250px); gap: 14px; justify-content: start; }
  /* The list view: the same cards as rows (AppCard's `row`), in one box. */
  .grid.list { display: block; margin: 16px 22px 22px; padding: 0; border-radius: 12px; overflow: hidden;
               border: 1px solid rgba(255,255,255,0.07); background: rgba(255,255,255,0.02); }
  .programs .grid.list { margin: 14px 0 0; padding: 0; }
  .grid.list.empty { border: none; background: none; }
  .empty-apps { padding: 22px; color: rgba(255,255,255,0.4); font-size: 12.5px; }
  /* Programs: their own section beneath the Adobe apps. */
  .programs-note.no-adobe { margin: 22px 22px 16px; }
  .programs { margin: 0 22px 22px; padding-top: 18px; border-top: 1px solid rgba(255,255,255,0.06); }
  .programs-head { display: flex; align-items: center; gap: 12px; }
  .programs-title { flex: 1; font-size: 13px; font-weight: 600; color: rgba(255,255,255,0.75); }
  .programs .grid { padding: 14px 0 0; }
  .programs .banner { margin: 10px 0 0; }
  .programs-note { margin-top: 10px; font-size: 11.5px; color: rgba(255,255,255,0.55); line-height: 1.45; }
  .programs-note.ok { color: #6fe3b0; }
  .programs-empty { margin-top: 10px; font-size: 12px; color: rgba(255,255,255,0.4); }
  .programs-dotnet { margin-top: 10px; display: flex; align-items: center; gap: 12px; padding: 10px 12px;
    border-radius: 8px; background: rgba(255,255,255,0.04); font-size: 11.5px; color: rgba(255,255,255,0.7);
    line-height: 1.45; }
  .programs-dotnet span { flex: 1; }
  /* The app-card styles (card / badge / pills / launch button / force-quit menu)
     now live in src/lib/AppCard.svelte, tinted per app. */

  .ghost { padding: 7px 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: #ccc; font-size: 12px; cursor: pointer; }

  .sys { margin-top: 18px; display: flex; flex-direction: column; min-height: 0; flex: 1; }
  .sys-list { display: flex; flex-direction: column; gap: 2px; overflow-y: auto; min-height: 0; }
  .sys-row { display: flex; align-items: center; gap: 8px; padding: 4px 10px; border-radius: 6px; font-size: 11.5px; flex-shrink: 0; }
  .sys-row:hover { background: rgba(255,255,255,0.04); }
  .sys-name { color: rgba(255,255,255,0.6); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sys-empty { padding: 4px 10px; font-size: 11px; color: rgba(255,255,255,0.3); }
  .sys-btn { margin: 8px 10px 0; padding: 6px 10px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.14);
             background: rgba(255,255,255,0.04); color: rgba(255,255,255,0.75); font-size: 11.5px; text-align: left;
             cursor: pointer; flex-shrink: 0; }
  .sys-btn:hover { background: rgba(255,255,255,0.08); color: #f0f0f2; }
  .dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; background: rgba(255,255,255,0.3); }
  .dot.ok { background: #3ce08c; }
  .dot.bad { background: #e24b4a; }
  .dot.warn { background: #f0b232; }

  footer { flex-shrink: 0; padding: 10px 22px; border-top: 1px solid rgba(255,255,255,0.06); display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: rgba(255,255,255,0.4); }

  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }

  /* Preferences view */
  .prefs { padding: 22px; max-width: 560px; display: flex; flex-direction: column; gap: 16px; }
  .pref-group { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.07); border-radius: 12px; padding: 16px 18px; }
  .pref-label { font-size: 14px; font-weight: 600; color: #e8e8ec; margin-bottom: 4px; }
  .pref-desc { font-size: 11.5px; color: rgba(255,255,255,0.45); line-height: 1.5; margin-bottom: 14px; }
  .pref-row { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
  .radio { display: flex; align-items: center; gap: 7px; font-size: 12.5px; color: rgba(255,255,255,0.8); cursor: pointer; }
  .radio input { accent-color: #9a5cf5; }
  .muted { color: rgba(255,255,255,0.4); }
  /* Appearance / theme editor */
  .theme-editor { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px 22px; margin-top: 14px; }
  .theme-col-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.8px; color: rgba(255,255,255,0.35); margin-bottom: 7px; }
  .swatch-row { display: flex; align-items: center; gap: 9px; font-size: 12px; color: rgba(255,255,255,0.75); margin-bottom: 6px; cursor: pointer; }
  .swatch { width: 26px; height: 18px; padding: 0; border: 1px solid rgba(255,255,255,0.18); border-radius: 5px; background: none; cursor: pointer; }
  .swatch::-webkit-color-swatch { border: none; border-radius: 4px; }
  .swatch::-webkit-color-swatch-wrapper { padding: 0; }
  .warn { color: #f0b84a; }
  .ghost-btn { padding: 6px 12px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 12px; cursor: pointer; }
  .ghost-btn:disabled { opacity: 0.4; cursor: default; }
  .icon-grid { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .icon-card { display: flex; flex-direction: column; align-items: center; gap: 6px; width: 88px; padding: 8px 6px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.10); background: rgba(255,255,255,0.03); color: rgba(255,255,255,0.7); cursor: pointer; transition: border-color .12s, background .12s; }
  .icon-card:hover { border-color: rgba(255,255,255,0.22); background: rgba(255,255,255,0.06); }
  .icon-card.sel { border-color: #9a5cf5; background: rgba(154,92,245,0.12); color: #e8e8ec; }
  .icon-card:disabled { opacity: 0.6; cursor: default; }
  .icon-thumb { height: 22px; width: auto; border-radius: 4px; background: #2b2b2b; image-rendering: auto; }
  .icon-thumb.placeholder { display: flex; align-items: center; justify-content: center; width: 66px; height: 22px; font-size: 12px; color: rgba(255,255,255,0.55); letter-spacing: 1px; }
  .icon-card-label { font-size: 11px; text-align: center; line-height: 1.2; }

  /* Mud Hut — install method picker */
  .mh-methods { padding: 22px; display: flex; flex-direction: column; gap: 12px; max-width: 560px; }
  .method-card { text-align: left; padding: 16px 18px; border-radius: 12px; cursor: pointer;
    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); color: inherit;
    display: flex; flex-direction: column; gap: 5px; transition: background 0.12s, border-color 0.12s; }
  .method-card:hover { background: rgba(255,255,255,0.06); border-color: rgba(49,168,255,0.4); }
  .method-h { font-size: 14px; font-weight: 600; color: #f0f0f2; }
  .method-d { font-size: 12.5px; color: rgba(255,255,255,0.6); line-height: 1.5; }
  .method-d b { color: #8fd0ff; font-weight: 600; }
  .link-back { align-self: flex-start; margin: 4px 0 14px; background: none; border: none;
    color: rgba(255,255,255,0.6); font-size: 12.5px; cursor: pointer; padding: 0; }
  .link-back:hover { color: #cfcfd4; }

  /* Mud Hut — Adobe sign-in */
  .mudhut { padding: 22px; }
  .signin-card { max-width: 420px; margin: 8px auto; padding: 24px; border-radius: 12px;
    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08);
    display: flex; flex-direction: column; align-items: center; gap: 14px; text-align: center; }
  .signin-h { font-size: 15px; font-weight: 600; color: #f0f0f2; }
  .signin-d { font-size: 12.5px; color: rgba(255,255,255,0.6); line-height: 1.5; }
  .primary { padding: 9px 18px; border-radius: 9px; border: 1px solid rgba(49,168,255,0.4);
    background: rgba(49,168,255,0.16); color: #8fd0ff; font-size: 13px; font-weight: 600; cursor: pointer; }
  .primary:hover { background: rgba(49,168,255,0.24); }

  /* --- Mud Hut install wizard --- */
  .install-stage { font-size: 12px; text-transform: capitalize; color: #8fd0ff; font-weight: 600; }
  .install-stage.named { text-transform: none; }
  .install-msg { font-size: 11.5px; color: rgba(255,255,255,0.5); min-height: 1.2em;
    max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .install-msg.install-wait { white-space: normal; color: #f2c374; line-height: 1.45; }
  .progress { width: 100%; height: 8px; border-radius: 6px; overflow: hidden;
    background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.08); }
  .progress .bar { height: 100%; background: linear-gradient(90deg, #2f7fd6, #31a8ff);
    transition: width 0.3s ease; }
  .progress .bar.indet { animation: barpulse 1.6s infinite; }
  @keyframes barpulse { 0%,100% { opacity: 0.75; } 50% { opacity: 0.35; } }
  .mh-speech { align-self: stretch; }
  .mh-target { display: flex; flex-direction: column; gap: 5px; width: 100%; text-align: left; }
  .mh-target label { font-size: 11px; color: rgba(255,255,255,0.5); }
  .mh-target select { width: 100%; box-sizing: border-box; }
  .mh-target input { width: 100%; box-sizing: border-box; padding: 7px 10px; border-radius: 8px;
    border: 1px solid rgba(255,255,255,0.1); background: rgba(0,0,0,0.25); color: #cfcfd4; font-size: 12px; }
  /* windows / offline — source picker row + apps-not-in-source rows */
  .mh-source-row { display: flex; gap: 6px; width: 100%; }
  .mh-source-row input { flex: 1; min-width: 0; box-sizing: border-box; padding: 7px 10px;
    border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); background: rgba(0,0,0,0.25);
    color: #cfcfd4; font-size: 12px; }
  .mh-source-row .ghost { flex-shrink: 0; }
  .mh-source-row .ghost:disabled { opacity: 0.45; cursor: default; }
  .mh-banner { width: 100%; box-sizing: border-box; margin: 0; text-align: left; }
  .mh-app.absent { opacity: 0.4; cursor: default; }
  .mh-app.absent:hover { background: rgba(255,255,255,0.03); border-color: rgba(255,255,255,0.08); }
  .mh-applist { display: flex; flex-direction: column; gap: 6px; width: 100%; }
  .mh-app { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left;
    padding: 9px 12px; border-radius: 9px; cursor: pointer;
    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); color: #e8e8ea; }
  .mh-app:hover { background: rgba(49,168,255,0.1); border-color: rgba(49,168,255,0.4); }
  .mh-app-badge { font-size: 10px; font-weight: 700; letter-spacing: 0.5px; padding: 2px 6px;
    border-radius: 5px; background: rgba(49,168,255,0.18); color: #8fd0ff; }
  .mh-app-name { flex: 1; font-size: 13px; }
  .mh-app-go { font-size: 11.5px; color: rgba(255,255,255,0.4); }
  .mh-app:hover .mh-app-go { color: #8fd0ff; }
  /* --- Prefixes tab ------------------------------------------------------------------ */
  .plist { display: flex; flex-direction: column; gap: 10px; }
  /* Narrow windows: the action row wraps below the prefix card once the card would get less than
     its 300 px basis, and its buttons wrap among themselves when one line of them is wider than the
     row (the .pref-row pattern). It used to stay on the card's line, never shrinking, and left the
     card ~100-250 px at 1100 px and nothing at the 760 px minimum. */
  .prow { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 13px 15px; border-radius: 11px;
          border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.03); }
  .prow.sel { border-color: rgba(255,255,255,0.28); background: rgba(255,255,255,0.06); }
  .prow.bad { opacity: 0.6; }
  .prow.ghost-row { background: transparent; border-style: dashed; }
  .pmain { flex: 1 1 300px; min-width: 0; }
  .pname { font-size: 13.5px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
  .pname-edit { font-size: 13.5px; font-weight: 600; background: rgba(0,0,0,0.35); color: inherit;
                border: 1px solid rgba(255,255,255,0.25); border-radius: 6px; padding: 3px 7px; width: 260px; }
  .ppath { font-size: 11px; color: rgba(255,255,255,0.45); margin-top: 2px;
           overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .papps { font-size: 10.5px; color: rgba(255,255,255,0.32); margin-top: 3px;
           overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pfonts { display: flex; align-items: center; gap: 7px; margin-top: 5px; font-size: 10.5px;
            color: rgba(255,255,255,0.55); min-width: 0; }
  .pfonts-label { color: rgba(255,255,255,0.32); font-size: 9.5px; letter-spacing: 0.05em;
                  text-transform: uppercase; flex-shrink: 0; }
  .pfonts-msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pacts { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
  .pacts button { white-space: nowrap; }   /* a label never breaks inside its button ("Repair fonts") */
  button.sm { padding: 5px 10px; font-size: 11.5px; }
  button.danger:hover:not(:disabled) { color: #ff6b6b; border-color: rgba(255,107,107,0.4); }
  .disc { margin-top: 18px; }
  .disc-label { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.07em;
                color: rgba(255,255,255,0.3); margin-bottom: 8px; }

  /* --- first-run setup panel --------------------------------------------------------- */
  .setup { max-width: 560px; padding: 26px; border-radius: 14px;
           border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.03); }
  .setup-title { font-size: 16px; font-weight: 700; margin-bottom: 8px; }
  .setup-body { font-size: 12.5px; color: rgba(255,255,255,0.55); line-height: 1.55; }
  .setup-body code { background: rgba(0,0,0,0.35); padding: 1px 6px; border-radius: 5px; font-size: 11.5px; }
  .setup-actions { display: flex; gap: 9px; margin-top: 18px; }
  .setup-found { margin-top: 22px; border-top: 1px solid rgba(255,255,255,0.07); padding-top: 15px; }
  .setup-found-label { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.07em;
                       color: rgba(255,255,255,0.3); margin-bottom: 8px; }
  .found-row { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%;
               text-align: left; padding: 9px 12px; margin-bottom: 6px; border-radius: 9px;
               border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.02);
               color: inherit; cursor: pointer; }
  .found-row:hover { background: rgba(255,255,255,0.06); }
  .found-name { font-size: 12.5px; font-weight: 600; }
  .found-path { font-size: 10.5px; color: rgba(255,255,255,0.42); }

  /* --- Adobe app updates ------------------------------------------------------------- */
  .head-actions { display: flex; flex-shrink: 0; gap: 8px; align-items: stretch; margin-left: 16px; }
  .ghost.upd-all { border-color: rgba(239,159,39,0.35); color: #f2c374; background: rgba(239,159,39,0.08); }
  .ghost:disabled { opacity: 0.45; cursor: default; }
  .nav-count { display: inline-block; min-width: 16px; margin-left: 6px; padding: 0 5px; border-radius: 9px;
               font-size: 10px; line-height: 16px; text-align: center; font-weight: 600;
               background: rgba(239,159,39,0.2); color: #f2c374; }
  .updv { max-width: 640px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
  .updv-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .updv-quiet { font-size: 11.5px; color: rgba(255,255,255,0.45); line-height: 1.5; }
  .updv-prefix { padding: 13px 15px; border-radius: 11px; border: 1px solid rgba(255,255,255,0.08);
                 background: rgba(255,255,255,0.03); display: flex; flex-direction: column; gap: 8px; }
  .updv-pname { font-size: 13.5px; font-weight: 600; }
  .updv-ppath { font-size: 11px; font-weight: 400; color: rgba(255,255,255,0.4); margin-left: 6px; }
  .updv-row { display: flex; align-items: center; gap: 12px; padding: 8px 0;
              border-top: 1px solid rgba(255,255,255,0.05); }
  .updv-main { flex: 1; min-width: 0; }
  .updv-name { font-size: 12.5px; font-weight: 600; }
  .updv-ver { font-weight: 400; color: rgba(255,255,255,0.4); margin-left: 4px; font-size: 11.5px; }
  .updv-status { font-size: 11.5px; color: rgba(255,255,255,0.65); margin-top: 2px; }
  .updv-pill { font-size: 10px; font-weight: 400; padding: 2px 7px; margin-left: 6px; border-radius: 20px;
               background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.5); border: 1px solid rgba(255,255,255,0.08); }
  .updv-pill.ok { background: rgba(60,200,140,0.12); color: #6fe3b0; border-color: rgba(60,200,140,0.25); }
  .updv-pill.warn { background: rgba(239,159,39,0.12); color: #f2c374; border-color: rgba(239,159,39,0.25); }
  .updv-pill.bad { background: rgba(226,75,74,0.12); color: #ff9b9b; border-color: rgba(226,75,74,0.25); }
  .updv-status.muted { color: rgba(255,255,255,0.4); }
  .updv-note { font-size: 11px; color: rgba(255,255,255,0.5); margin-top: 3px; line-height: 1.45; }
  .updv-back { margin-top: 5px; }
  .updv-note.warn { color: #f2c374; }
  .updv-note.bad { color: #ff9b9b; }
  .updv-acts { display: flex; flex-direction: column; gap: 6px; align-items: flex-end; flex-shrink: 0; }
  .updv-acts button { white-space: nowrap; }
  .updv-all { display: flex; justify-content: flex-end; padding-top: 4px; }
  .sel { user-select: text; -webkit-user-select: text; color: rgba(255,255,255,0.65); word-break: break-all; }
  .signin-d.warn { color: #f0b84a; }
  .pref-small { font-size: 12px; }
  .speech-opt { display: flex; align-items: flex-start; gap: 8px; text-align: left; font-size: 12.5px; align-self: stretch;
                color: rgba(255,255,255,0.85); cursor: pointer; line-height: 1.45; }
  .speech-opt input { accent-color: #9a5cf5; margin-top: 3px; }
  .speech-help { display: block; font-size: 11.5px; color: rgba(255,255,255,0.45); }
  .speech-help.inline { display: inline; margin-left: 6px; }
  .speech-opt.off { color: rgba(255,255,255,0.5); cursor: default; }
  .speech-help.warn { color: #f0b84a; }

  /* --- modal dialogs (close guard) --------------------------------------------------- */
  .modal-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.55);
                display: flex; align-items: center; justify-content: center; padding: 24px; }
  .modal { width: 100%; max-width: 440px; padding: 20px 22px; border-radius: 12px;
           background: #17171c; border: 1px solid rgba(255,255,255,0.12);
           box-shadow: 0 18px 48px -12px rgba(0,0,0,0.8);
           display: flex; flex-direction: column; gap: 10px; }
  .modal-h { font-size: 15px; font-weight: 600; color: #f0f0f2; }
  .modal-p { font-size: 12.5px; color: rgba(255,255,255,0.7); line-height: 1.5; }
  .modal-actions { display: flex; gap: 9px; margin-top: 8px; }
  .linkish { background: none; border: none; padding: 0; color: inherit; text-decoration: underline; cursor: pointer; font: inherit; }

  .prov { margin-top: 7px; }
  .prov-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .prov-fill { height: 100%; background: rgba(255,255,255,0.6); transition: width 0.35s ease; }
  .prov-msg { font-size: 10.5px; color: rgba(255,255,255,0.5); margin-top: 4px;
              overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
