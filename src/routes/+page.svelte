<script>
  import { t, tr, locale, setLocale, resolveLocale, systemLocale, LOCALE_LABELS, listSeparator, joinComma, joinAnd, splitPlaceholder } from "$lib/i18n";
  import { prefixInfo, doctor, listApps,
           getSettings, setSettings, settingsLocation, detectScale, getThemePresets, getIconSets,
           importIconSet, versions, checkNeutronUpdates, neutronSetup, neutronUninstall, appimagePath,
           mudhutApps, installApp, workingPrefix,
           listPrefixes, discoverPrefixes, addPrefix, removePrefix, renamePrefix,
           selectPrefix, provisionPrefix, fontsCheck, fontsRepair, programsInstall, programsDotnet, chooseFolder,
           programsPrefixTarget, createProgramsPrefix, openPrefixTool, trashPrefix } from "$lib/api.js";
  import AppCard from "$lib/AppCard.svelte";
  import { versionChoice, untestedOnlyChoice, UNTESTED_HELP } from "$lib/install-choice.js";
  import UpdateDialog from "$lib/UpdateDialog.svelte";
  import RemoveDialog from "$lib/RemoveDialog.svelte";
  import ReportDialog from "$lib/ReportDialog.svelte";
  import PluginsPanel from "$lib/PluginsPanel.svelte";
  import SupportPanel from "$lib/SupportPanel.svelte";
  import { upd, startUpdateChecks, stopUpdateChecks, setUpdateHooks, check, checkNow,
           runUpdate, runYearlyInstall, targetLabels, anyJob, outcomeFor } from "$lib/updates.svelte.js";
  import { updateAllPlan, hasVerifiedUpdate, prefixSummary, readyCount, activeUpdate, waitSentence,
           cardView, joinNames, installedLabel, targetLabel, upToSize, downloadDetail, prefixError,
           SPEECH_APPS, SPEECH_LABEL, SPEECH_HELP, rowKey } from "$lib/updates-logic.js";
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
      } else {
        const names = joinNames(j.apps.map((id) => upd.prefixes[p]?.apps?.find((a) => a.id === id)?.name ?? id));
        jobs.push(j.apps.length === 1
          ? t("{app} is updating in “{prefix}”. If you close Collider, the update keeps going, and Collider shows it again when you open it.",
              { app: names, prefix: pname })
          : t("{apps} are updating in “{prefix}”. If you close Collider, the update keeps going, and Collider shows it again when you open it.",
              { apps: names, prefix: pname }));
      }
    }
    if (mhInstall.phase === "installing") {
      jobs.push(t("{app} is installing. If you close Collider now, the install can stop partway, and you would need to start it again.",
                  { app: mhInstall.name }));
    }
    if (nrun.phase === "running") {
      jobs.push(nrun.kind === "update"
        ? t("Neutron is updating. If you close Collider now, the update stops partway.")
        : t("Neutron is being set up. If you close Collider now, setup stops partway."));
    }
    if (progInstall.running) {
      jobs.push(t("{program} is installing a program. Close Collider after its installer finishes.",
                  { program: progInstall.name }));
    }
    if (dotnetJob.running) {
      jobs.push(t("Microsoft .NET Framework 4.8 is being added to this prefix. If you close Collider now, it stops partway."));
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
  // Mud Hut names apps by Adobe's four-letter SAP codes; the tiles show the two letters of Adobe's icons.
  const SAP_BADGES = { AEFT: "Ae", PHSP: "Ps", PPRO: "Pr", ILST: "Ai", AME: "Me", LTRM: "Lr", LRCC: "Lr", FLPR: "An",
                       AUDT: "Au", IDSN: "Id", DRWV: "Dw", ACR: "Cr", KBRG: "Br", CHAR: "Ch" };
  const sapBadge = (a) => SAP_BADGES[a?.sap] ?? (a?.name ?? a?.sap ?? "").slice(0, 2);
  // Header-bar menus (Debug, main menu): the one open, or null.
  let menu = $state(null);
  function toggleMenu(name) { menu = menu === name ? null : name; }
  function go(v) { menu = null; view = v; }
  // The settings gear: Preferences, and pressed again on Preferences it goes back Home.
  function toggleSettings() { menu = null; if (view === "preferences") view = "apps"; else openPreferences(); }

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
  let mhTarget = $state("");  // install target prefix (editable); seeded from $HOME at startup
  // phase: pick | installing | done | error
  let mhInstall = $state({ phase: "pick", app: null, name: null, stage: "", pct: 0, msg: "", error: null });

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

  function openMudHut() { view = "mudhut"; mhMethod = null; mhConfirm = null; mhPlanning = null; resetInstall(); resetSource(); }
  function backToMethods() { mhMethod = null; mhConfirm = null; mhPlanning = null; resetInstall(); resetSource(); }
  function resetInstall() {
    mhInstall = { phase: "pick", app: null, name: null, stage: "", pct: 0, msg: "", error: null };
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

  // The speech-to-text languages (Premiere Pro and Media Encoder, about 14.5 GB) are a choice,
  // off by default as in Creative Cloud (DECISIONS C70), so those downloads stop at a confirm
  // step first.
  // A download install also offers a choice of version when Adobe has a newer build than the newest
  // one Neutron has tested (his call, 2026-10-24): the tested one is the default, the newer one is
  // the user's informed choice. Mud Hut's plan (a dry run, nothing downloaded) says which applies.
  let mhConfirm = $state(null);      // the catalog app awaiting a choice, with `choice` (install-choice.js)
  let mhSpeech = $state(false);
  let mhVersion = $state("tested");  // "tested" | "newest"
  let mhPlanning = $state(null);     // the app whose plan is being fetched
  async function pickInstall(app) {
    if (mhMethod !== "download") { startInstall(app); return; }
    mhPlanning = app;
    let choice = null;
    let refusal = null;   // Mud Hut's error event, if the plan fails
    try {
      choice = versionChoice(await installApp({ app: app.id, method: "download", prefix: mhTarget, dryRun: true,
                                                onEvent: (ev) => { if (ev.event === "error") refusal = ev; } }));
    } catch {
      // Only Mud Hut's "nothing tested is offered" changes the flow. Any other failure (an older
      // Mud Hut without the plan's fields, a network hiccup) installs as before; the install
      // itself reports a real problem in Mud Hut's words.
      choice = untestedOnlyChoice(refusal);
    }
    if (mhPlanning !== app) return;        // the user left the screen meanwhile
    mhPlanning = null;
    if (choice || SPEECH_APPS.includes(app.id)) {
      mhConfirm = { ...app, choice };
      mhSpeech = false;
      mhVersion = choice?.tested ? "tested" : "newest";
    } else startInstall(app);
  }

  async function startInstall(app, { speechPacks = false, allowUnverified = false } = {}) {
    mhConfirm = null;
    const method = mhMethod;
    // download resolves from Adobe; windows/offline install from the scanned source.
    const source = method === "download" ? null : mhSource.trim();
    mhInstall = { phase: "installing", app: app.id, name: app.name, stage: "starting", pct: 0, msg: "", error: null };
    try {
      const r = await installApp({
        app: app.id, method, prefix: mhTarget, source, speechPacks, allowUnverified,
        onEvent: (ev) => {
          if (ev.event === "progress") {
            if (ev.stage) mhInstall.stage = ev.stage;
            if (typeof ev.pct === "number") mhInstall.pct = ev.pct;
            if (ev.msg) mhInstall.msg = ev.msg;
            mhInstall.detail = downloadDetail(ev);
          } else if (ev.event === "note" && ev.msg) {
            mhInstall.msg = ev.msg;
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
                    note: r?.exit ? (r.message ?? r.reason ?? null) : null };
      // Point the Apps view at the freshly-installed prefix AND persist it — an install into a
      // non-default location used to be forgotten on restart, leaving the library empty.
      await adoptPrefix(mhTarget);
    } catch (e) {
      mhInstall = { ...mhInstall, phase: "error", error: String(e) };
    }
  }

  // Where the settings live (core/xdg.rs): ~/.config/collider unless XDG_CONFIG_HOME moves it.
  let settingsDir = $state(null);
  let settings = $state({ scale_mode: "auto", scale_value: 1.5,
                          theme: "dark", custom_colors: null, button_icon_set: "none",
                          app_theme: "very-dark", app_accent: "lavender", language: null });

  // --- Collider's own look (Preferences → Appearance) ---
  // Not the window-decoration theme below it, which is what Neutron draws around the apps. Applied as
  // data-theme / data-accent on <html> (app.css), and kept in localStorage so app.html applies it before the
  // first paint next time.
  const APP_THEMES = [
    { id: "very-dark", label: "Very dark", swatch: ["#0b0b0d", "#16161a"] },
    { id: "dark", label: "Dark", swatch: ["#222226", "#36363a"] },
    { id: "light", label: "Light", swatch: ["#fafafb", "#ffffff"] },
  ];
  const ACCENTS = [
    { id: "lavender", label: "Lavender", color: "#9999ff" }, { id: "blue", label: "Blue", color: "#3584e4" },
    { id: "teal", label: "Teal", color: "#2190a4" }, { id: "green", label: "Green", color: "#3a944a" },
    { id: "orange", label: "Orange", color: "#e66100" }, { id: "pink", label: "Pink", color: "#d56199" },
    { id: "slate", label: "Slate", color: "#6f8396" },
  ];
  // "ae" is lavender's old name, from settings saved before it was renamed.
  const accentOf = (s) => (!s.app_accent || s.app_accent === "ae" ? "lavender" : s.app_accent);
  let appearanceLoaded = $state(false);   // until the settings are read, app.html's copy stays as it is
  $effect(() => {
    if (!appearanceLoaded) return;
    const theme = settings.app_theme || "very-dark", accent = accentOf(settings);
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.accent = accent;
    try { localStorage.setItem("collider-appearance", JSON.stringify({ theme, accent })); } catch {}
  });
  function setAppearance(key, value) { settings[key] = value; saveSettings(); }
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
  // `neutron update` succeeds even when it skips a prefix with an app running in it; its
  // `prefixes` step then names the skipped prefixes in `detail`.
  const updatePrefixesNote = $derived(
    nrun.result?.steps?.find((st) => st.step === "prefixes")?.detail ?? null);
  // "Check for updates" (Preferences → Neutron): what `neutron update` would bring, nothing changed. null until
  // checked; { checking } while asking GitHub; then the backend's answer, or { error }.
  let nupd = $state(null);
  async function checkNeutron() {
    nupd = { checking: true };
    try { nupd = { ...(await checkNeutronUpdates()), checkedAt: new Date().toISOString() }; }
    catch (e) { nupd = { error: String(e) }; }
  }
  const PIECE_STATUS = { update: "Update available", current: "Up to date", newer: "Newer than the latest release",
                         missing: "Not installed", unknown: "Couldn't check" };
  let confirmUninstall = $state(false);
  let uninstallPrefixes = $state(false);
  let uninstalled = $state(null);       // the uninstall result, once it has run

  async function loadVersions() {
    try { vers = await versions(); } catch (_) { vers = { cli: null }; }
  }

  // Set up (first run) or Update: the engine does the work and streams its progress.
  // installPrereqs: the user clicked "Install and continue" under the packages a first run reported missing
  // (the CLI's `prereqs` plan, shown with its command); setup installs them through the password dialog.
  async function runNeutron(kind, installPrereqs = false) {
    nrun = { phase: "running", kind, stage: "starting", msg: "", error: null, result: null, prereqs: null };
    try {
      const result = await neutronSetup(kind === "update", (ev) => {
        if (ev.event === "progress") {
          if (ev.stage) nrun.stage = ev.stage;
          if (ev.msg) nrun.msg = ev.msg;
        } else if (ev.event === "note" && ev.msg) {
          nrun.msg = ev.msg;
        } else if (ev.ok === false && ev.prereqs?.missing?.length) {
          nrun.prereqs = ev.prereqs;
        }
      }, installPrereqs);
      nrun = { ...nrun, phase: "done", result };
      if (kind === "setup") {
        const installed = result?.steps?.find((st) => st.step === "collider")?.path;
        const me = await appimagePath().catch(() => null);
        if (installed && me && me !== installed) downloadedCopy = me;
      }
      await loadVersions();
      if (kind === "update" && nupd && !nupd.checking) checkNeutron();
      await loadPrefixes();
      if (prefixValid) await refresh();
    } catch (e) {
      nrun = { ...nrun, phase: "error", error: String(e) };
    }
  }

  async function runUninstall() {
    confirmUninstall = false;
    try { uninstalled = await neutronUninstall(uninstallPrefixes); }
    catch (e) { error = String(e); }
    await loadVersions();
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
    importing = true;
    try {
      await importIconSet(dir);
      iconSets = await getIconSets();          // now includes "custom"
      settings.button_icon_set = "custom";
      await saveSettings();
    } catch (e) { error = String(e); }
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
    appearanceLoaded = true;
    applyLanguageSetting();
    try { settingsDir = await settingsLocation(); } catch (_) {}
    await loadVersions();

    // Resolve WHERE we're working before asking anything about it.
    try {
      const wp = await workingPrefix();
      prefix = wp.prefix;
      prefixValid = wp.valid;
      defaultNewPrefix = wp.default_new ?? "";
      if (!mhTarget) mhTarget = defaultNewPrefix;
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
  let reportOpen = $state(false);   // "Copy details" (ReportDialog): `neutron report` for the selected prefix
  const prefixName = (p) => prefixes.find((x) => x.path === p)?.name ?? p;
  const neutronBusy = $derived(nrun.phase === "running");

  /** Open the dialog for `action` on `row` in prefix `p`:
   *  update | unverified | unverified-newer | yearly | finish | all. */
  function openUpdate(p, action, row = null) {
    const apps = upd.prefixes[p]?.apps ?? [];
    if (action !== "all" && !row) return;   // Mud Hut no longer reports that app here
    if (action === "all") {
      const plan = updateAllPlan(apps);
      if (!plan.include.length) return;
      udReq = { kind: "all", prefix: p, rows: plan.include, excluded: plan.exclude };
    } else if (action === "update") {
      const related = (row.related ?? []).map((id) => apps.find((a) => a.id === id))
        .filter((r) => r && hasVerifiedUpdate(r));
      udReq = { kind: "update", prefix: p, row, related };
    } else if (action === "unverified") {
      udReq = { kind: "unverified", prefix: p, row, target: row.update?.verified === true ? row.newer_unverified : row.update };
    } else if (action === "unverified-newer") {
      udReq = { kind: "unverified", prefix: p, row, target: row.newer_unverified };
    } else if (action === "yearly" || action === "finish") {
      udReq = { kind: action, prefix: p, row };
    }
  }

  function onUpdateConfirm(a) {
    const req = udReq;
    udReq = null;
    if (!req || !a) return;
    if (a.op === "install") {
      runYearlyInstall({ prefix: req.prefix, app: a.app, name: req.row.name, version: a.version, label: a.label,
                         allowUnverified: a.allowUnverified, removePrevious: a.removePrevious,
                         speechPacks: a.speechPacks });
      return;
    }
    const rows = req.kind === "all" ? req.rows
      : [req.row, ...(req.related ?? []).filter((r) => a.apps.includes(r.id))];
    runUpdate({ prefix: req.prefix, apps: a.apps, to: a.to, allowUnverified: a.allowUnverified,
                noSnapshot: settings.adobe_update_snapshot === false,
                labels: targetLabels(rows, req.kind === "unverified" ? req.target : null) });
  }

  // The Apps header's "Update all": the selected prefix's verified point updates, when there are
  // two or more (one is the card's own button) and nothing already holds the prefix.
  const allPlan = $derived(prefix ? updateAllPlan(upd.prefixes[prefix]?.apps) : { include: [], exclude: [] });
  const prefixActive = (p) => activeUpdate(upd.jobs[p], upd.prefixes[p]);
  // The nav count: verified point updates ready across every registered prefix.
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
  function openUpdates() { view = "mudhut"; mhMethod = "updates"; mhConfirm = null; resetInstall(); resetSource(); }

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
    if (u && u.verified === true) {
      const size = upToSize(u.download_bytes, $tr);   // an upper bound (see upToSize)
      return $tr("Update to {v}{size}", { v: targetLabel(u), size: size ? ` · ${size}` : "" });
    }
    if (u) return $tr("{v} is available · not yet tested by Neutron", { v: targetLabel(u) });
    return $tr("Up to date");
  }
  // What else a row offers besides its main button: a newer build Neutron has not verified, and a
  // new yearly version.
  function rowExtras(row) {
    const out = [];
    if (row.newer_unverified && row.update?.to !== row.newer_unverified.to) {
      out.push({ text: $tr("Also available: {v}, not yet tested by Neutron", { v: targetLabel(row.newer_unverified) }),
                 label: $tr("Update to {v}…", { v: targetLabel(row.newer_unverified) }), action: "unverified-newer" });
    }
    const year = row.new_major ? (row.new_major.label ?? row.new_major.year) : null;
    if (row.new_major && row.update) {
      out.push({ text: $tr("{name} {v} is available, a new yearly version", { name: row.name, v: year }),
                 label: $tr("Install {v}…", { v: year }), action: "yearly" });
    } else if (row.new_major) {
      out.push({ text: $tr("{name} {v} is available, a new yearly version", { name: row.name, v: year }),
                 label: null, action: null });
    }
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

  function openPrefixes() { view = "prefixes"; prefixMsg = null; loadPrefixes(); }

  // Register `dir` and, if nothing was selected, start using it. Used by the first-run panel,
  // the Prefixes tab, and after a Mud Hut install — which can land a prefix somewhere other
  // than the default, a pointer that used to be held in memory only and lost on restart.
  async function adoptPrefix(dir, name = null) {
    prefixMsg = null; error = null;
    try {
      await addPrefix(dir, name);
      await useprefix(dir);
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
        prefix = r.prefix;
        prefixValid = true;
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
      prefix = wp.prefix; prefixValid = wp.valid;
      if (prefixValid) await refresh(); else { info = null; health = null; loadProgramsTarget(); }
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

  // Switch the whole app over to `path`.
  async function useprefix(path) {
    try {
      await selectPrefix(path);
      prefix = path;
      prefixValid = true;
      await loadPrefixes();
      await refresh();
    } catch (e) { prefixMsg = String(e); }
  }

  // Forget a prefix. Registry entry only — never the 100 GB of Adobe installs on disk.
  async function forgetPrefix(path) {
    try {
      await removePrefix(path);
      await loadPrefixes();
      const wp = await workingPrefix();
      prefix = wp.prefix; prefixValid = wp.valid;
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
    view = "preferences";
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
    } catch (e) { error = String(e); }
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

  async function refresh() {
    error = null;
    refreshing = true;
    try {
      info = await prefixInfo(prefix);
      // Health is ADVISORY — never let it block the library. A build tester's Apps view rendered
      // completely empty because doctor threw here and listApps below never ran (2026-08-08).
      // Whatever is wrong with a prefix, the user should still see and be able to launch the apps
      // that are installed in it.
      try { health = await doctor(prefix); } catch (e) { health = null; }
      const cat = await listApps(prefix);          // the app catalog + install status
      apps = (cat?.apps ?? []).filter((a) => a.installed);
      programs = cat?.programs ?? [];
      dotnet48 = cat?.dotnet48 ?? false;
      // Re-read what Mud Hut says about this prefix too (locally, Adobe is not contacted): which
      // apps are open decides whether Update is offered, and an app closed outside Collider
      // would otherwise keep "Close … first" until the next scheduled check.
      check([prefix], { offline: true, partial: true, skipIfBusy: true });
    } catch (e) {
      error = String(e);
      info = null;
      health = null;
    } finally {
      refreshing = false;
    }
  }

</script>

<svelte:window onclick={(e) => { if (menu && !e.target.closest?.(".menu-anchor")) menu = null; }}
               onkeydown={(e) => { if (e.key === "Escape") menu = null; }} />

<!-- Switch the whole app to another registered prefix (the same as Use on the Prefixes page). -->
{#snippet prefixBar(extra)}
  <div class="clamp bar">
    <div class="prefix-bar">
      <label class="prefix-pick" title={prefix ?? ""}>
        <span class="caption-heading faint">{$tr("Prefix")}</span>
        <select class="dropdown" value={prefix ?? ""} onchange={(e) => useprefix(e.currentTarget.value)}>
          {#each prefixes.filter((p) => p.valid || p.path === prefix) as p (p.path)}
            <option value={p.path}>{p.name}</option>
          {/each}
          {#if prefix && !prefixes.some((p) => p.path === prefix)}<option value={prefix}>{prefix}</option>{/if}
        </select>
      </label>
      {#if info}<span class="tag {info.valid ? 'ok' : 'bad'}">{info.valid ? $tr("valid") : $tr("invalid")}</span>{/if}
      <span class="prefix-path dim">{prefix}</span>
      {@render extra?.()}
    </div>
  </div>
{/snippet}

<div class="app">
  <!-- No title bar: the window is undecorated, the sidebar holds the navigation, and its empty space drags the
       window (the bare attribute makes the element itself, not its children, the drag region; double-click
       maximizes). The buttons sit in the sidebar's own colour and only show a tint on hover or when active. -->
  <aside class="sidebar" data-tauri-drag-region>
    <div class="brand" data-tauri-drag-region>
      <div class="logo" aria-hidden="true"></div>
      <div class="brand-text" data-tauri-drag-region>
        <div class="brand-name">Collider</div>
        <div class="brand-by">{$tr("Adobe apps on Linux")}</div>
      </div>
    </div>

    <nav class="nav" data-tauri-drag-region>
      <button class="nav-item" class:on={view === "apps"} onclick={() => go("apps")}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5h-3v-4h-4v4H3a.5.5 0 0 1-.5-.5z" /></svg><span>{$tr("Home")}</span></button>
      <button class="nav-item" class:on={view === "plugins"} onclick={() => go("plugins")}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5h4v2a1.5 1.5 0 0 0 3 0v-.5h.5v4H12a1.5 1.5 0 0 0 0 3h1.5v3h-11v-11H6z" /></svg><span>{$tr("Plugins")}</span></button>
      <button class="nav-item" class:on={view === "mudhut"} onclick={() => { menu = null; openMudHut(); }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m0 0L5 7m3 3 3-3M2.5 11v2.5h11V11" /></svg><span>Mud Hut</span>
        {#if readyN}<span class="count" title={$tr("Adobe app updates ready to install")}>{readyN}</span>{/if}</button>
      <button class="nav-item" class:on={view === "prefixes"} onclick={() => { menu = null; openPrefixes(); }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" /></svg><span>{$tr("Prefixes")}</span></button>
    </nav>

    <div class="nav-spacer" data-tauri-drag-region></div>

    <nav class="nav">
      <div class="menu-anchor">
        <button class="nav-item" class:on={menu === "debug"} onclick={() => toggleMenu("debug")}
                title={$tr("Health checks, logs and details for a bug report")}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14A5.5 5.5 0 1 0 8 3a5.5 5.5 0 0 0 0 11zM8 5.5V8.5M8 10.5v.5" /></svg>
          <span>{$tr("Debug")}</span>
          {#if health && health.checks?.some((c) => !c.ok)}<span class="dot bad"></span>
          {:else if health && health.checks?.some((c) => c.warning)}<span class="dot warn"></span>{/if}
        </button>
        {#if menu === "debug"}
          <div class="popover debug-pop">
            <div class="popover-label">{$tr("System")}{prefixValid ? ` · ${prefixes.find((p) => p.selected)?.name ?? $tr("Neutron prefix")}` : ""}</div>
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
              <div class="sys-empty dim">{$tr("Not checked. Refresh to check.")}</div>
            {/if}
            <div class="popover-sep"></div>
            <button class="popover-item" disabled={!prefixValid || refreshing} onclick={() => { menu = null; refresh(); }}>
              {refreshing ? $tr("Checking…") : $tr("Check again")}</button>
            <button class="popover-item" title={$tr("Everything a bug report needs, with your personal details replaced")}
                    onclick={() => { menu = null; reportOpen = true; }}>{$tr("Copy details for a bug report…")}</button>
          </div>
        {/if}
      </div>
      <button class="nav-item" class:on={view === "support"} onclick={() => go("support")}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13.5S2.5 10.2 2.5 6.3A2.8 2.8 0 0 1 8 5a2.8 2.8 0 0 1 5.5 1.3c0 3.9-5.5 7.2-5.5 7.2z" /></svg>
        <span>{$tr("Support")}</span></button>
      <button class="nav-item gear" class:on={view === "preferences"} onclick={toggleSettings}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.6 1.5h2.8l.4 1.9 1.3.7 1.8-.7 1.4 2.4-1.5 1.3v1.6l1.5 1.3-1.4 2.4-1.8-.7-1.3.7-.4 1.9H6.6l-.4-1.9-1.3-.7-1.8.7-1.4-2.4 1.5-1.3V7.1L1.7 5.8l1.4-2.4 1.8.7 1.3-.7z" /><circle cx="8" cy="8" r="2.2" /></svg>
        <span>{$tr("Preferences")}</span>
        {#if nupd?.updates}<span class="dot accent-dot" title={$tr("A Neutron update is available")}></span>{/if}</button>
    </nav>

    <div class="cli-line" data-tauri-drag-region>
      {#if vers?.cli}<span class="dot ok"></span> Neutron {vers.cli}
      {:else if vers}<span class="dot bad"></span> {$tr("Neutron not installed")}{/if}
    </div>
  </aside>

  {#if !maximized}
    {#each EDGES as [cls, dir]}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="resize-handle {cls}" onmousedown={resizeFrom(dir)}></div>
    {/each}
  {/if}

  <main>
  <!-- The top edge of the page drags the window too; the window buttons float at its right, faint until hovered. -->
  <div class="drag-strip" data-tauri-drag-region></div>
  <div class="win-controls">
    <button class="win-btn" title={$tr("Minimize")} aria-label={$tr("Minimize")} onclick={() => win.minimize()}>
      <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 5h7" /></svg>
    </button>
    <button class="win-btn" title={maximized ? $tr("Restore") : $tr("Maximize")}
            aria-label={maximized ? $tr("Restore") : $tr("Maximize")} onclick={() => win.toggleMaximize()}>
      {#if maximized}
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M3.5 3.5v-2h5v5h-2" /><rect x="1.5" y="3.5" width="5" height="5" /></svg>
      {:else}
        <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" /></svg>
      {/if}
    </button>
    <button class="win-btn close" title={$tr("Close")} aria-label={$tr("Close")} onclick={() => win.close()}>
      <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 2l6 6M8 2l-6 6" /></svg>
    </button>
  </div>
  {#key view}
  <div class="scroll">
  {#if view === "apps"}
    {#if vers && !neutronReady}
      <!-- First run: nothing set up yet. `neutron setup` downloads everything; the CLI itself is fetched
           first when it is missing (the Collider AppImage on its own). -->
      <section class="status-page">
        <div class="app-mark enter" aria-hidden="true"></div>
        <div class="title-1 enter-1">{$tr("Set up Neutron")}</div>
        <div class="body enter-1">
          {$tr("Neutron downloads its Wine runtime and the Mud Hut installer from GitHub, Microsoft's Visual C++ runtimes and GDI+ from Microsoft, Microsoft's core fonts and d3dcompiler_47 from public copies of Microsoft's original files (each checked against a pinned checksum), and Adobe's Creative Cloud package from Adobe. You may be asked for your password: to install the system packages Neutron needs, if any are missing, and to turn on ntsync, which makes the apps much faster.")}
        </div>
        {#if nrun.phase === "running"}
          <div class="run-line"><span class="spinner"></span><span class="run-stage">{nrun.stage}</span></div>
          <div class="caption dim ellipsis-line">{nrun.msg}</div>
        {:else if nrun.phase === "error" && nrun.prereqs?.can_install}
          <div class="card prereq">
            <div class="heading t-warning">{$tr("Neutron needs {what} from your system", { what: prereqWhat })}</div>
            <div class="caption dim">
              {$tr(nrun.prereqs.missing.length > 1
                ? "Collider can install them now{ntsync}. Your system will ask for your password once, then setup carries on. It runs:"
                : "Collider can install it now{ntsync}. Your system will ask for your password once, then setup carries on. It runs:",
                { ntsync: nrun.prereqs.ntsync ? $tr(", and turn on ntsync, which makes the apps much faster") : "" })}
            </div>
            <code class="prereq-cmd selectable">{nrun.prereqs.command}</code>
            {#if nrun.prereqs.failed}
              {@const failWhy = nrun.prereqs.failed}
              {@const failPeriod = ".?!".includes(String(failWhy).slice(-1)) ? "" : $tr(".")}
              <div class="caption t-error">{$tr("The last try didn't finish: {why}{period}", { why: failWhy, period: failPeriod })}</div>
            {/if}
          </div>
        {:else if nrun.phase === "error" && nrun.prereqs?.how}
          <div class="banner err"><span>{$tr("Neutron needs {what} from your system. To finish: {how}.", { what: prereqWhat, how: nrun.prereqs.how })}</span></div>
        {:else if nrun.phase === "error"}
          <div class="banner err"><span>{nrun.error}</span></div>
        {/if}
        <div class="button-row enter-2">
          {#if nrun.phase === "error" && nrun.prereqs?.can_install}
            <button class="btn pill suggested" onclick={() => runNeutron("setup", true)}>{$tr("Install and continue")}</button>
          {:else}
            <button class="btn pill suggested" onclick={() => runNeutron("setup")} disabled={nrun.phase === "running"}>
              {nrun.phase === "running" ? $tr("Setting up…") : nrun.phase === "error" ? $tr("Try again") : $tr("Set up")}
            </button>
          {/if}
        </div>
      </section>
    {:else if !prefixValid}
      <!-- First run, or every registered prefix has gone missing. Showing an empty library here would be a
           dead end: it reads as "no apps installed" when the real problem is that Collider doesn't know where
           to look. -->
      <section class="status-page">
        <div class="app-mark enter" aria-hidden="true"></div>
        <div class="title-1 enter-1">{$tr("No Neutron prefix yet")}</div>
        {#if downloadedCopy}
          <div class="banner ok"><span>{$tr("Neutron is set up, and Collider is now in your app menu. You can delete the file you downloaded:")} <code>{downloadedCopy}</code></span></div>
        {/if}
        <div class="body enter-1">
          {$tr("Collider runs Adobe apps from a wine prefix. Point it at one you already have, let Mud Hut build one with Adobe apps at")} <code>{defaultNewPrefix}</code>{$tr(", or set up an empty prefix for other Windows programs")}{#if programsTarget}{$tr(" at ")}<code>{programsTarget}</code>{/if}{$tr(".")}
        </div>
        {#if progPrefix.running}
          <div class="prog-block">
            <div class="progress"><div style="width: {progPrefix.pct}%"></div></div>
            <div class="caption dim ellipsis-line">{progPrefix.pct}% · {progPrefix.msg}</div>
          </div>
        {:else if progPrefix.err}
          <div class="banner err"><span>{progPrefix.err}</span></div>
        {/if}
        <div class="button-row enter-2">
          <button class="btn pill suggested" onclick={openMudHut} disabled={progPrefix.running}>{$tr("Install Adobe apps")}</button>
          <button class="btn pill" onclick={chooseExistingPrefix} disabled={progPrefix.running}>{$tr("Choose existing…")}</button>
        </div>
        <button class="btn flat enter-3" onclick={setUpProgramsPrefix} disabled={progPrefix.running}
                title={$tr("An empty prefix, no Adobe apps: install other Windows programs into it. Takes a few minutes.")}>
          {progPrefix.running ? $tr("Setting up…") : $tr("Set up a prefix for other programs")}</button>
        {#if discovered.length}
          <div class="found enter-3">
            <div class="caption-heading faint found-label">{$tr("Found on this machine")}</div>
            <div class="boxed-list">
              {#each discovered as d (d.path)}
                <button class="row activatable" onclick={() => adoptPrefix(d.path, d.name)}>
                  <div class="row-main">
                    <div class="row-title">{d.name}</div>
                    <div class="row-sub ellipsis">{d.path}</div>
                  </div>
                  <span class="btn sm suggested">{$tr("Use")}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </section>
    {:else}
      {#snippet homeExtra()}
        <div class="bar-end">
          {#if allPlan.include.length > 1 && !prefixActive(prefix)}
            <button class="btn sm warning" disabled={neutronBusy}
                    title={neutronBusy ? $tr("Wait for the Neutron update to finish.") : $tr("Update every app that has a tested update")}
                    onclick={() => openUpdate(prefix, "all")}>{$tr("Update all ({n})", { n: allPlan.include.length })}</button>
          {/if}
          <button class="btn sm flat" onclick={refresh} disabled={refreshing} title={$tr("Check the prefix and its apps again")}>
            <svg class="icon" class:spin={refreshing} viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5" /></svg>
            {$tr("Refresh")}</button>
        </div>
      {/snippet}
      {@render prefixBar(homeExtra)}
      <div class="clamp">
        {#if error}
          <div class="banner err"><span>{error}</span></div>
        {/if}

        <!-- One card per installed Adobe app, tinted to its brand colour. -->
        <section class="group enter-1">
          <div class="group-head">
            <div><div class="group-title">{$tr("Adobe apps")}</div></div>
            <button class="btn sm" onclick={openMudHut}>{$tr("Install with Mud Hut…")}</button>
          </div>
          {#if apps.length}
            <div class="stack">
              {#each apps as app (app.id)}
                <AppCard {app} {prefix} {info} {neutronBusy}
                         onupdate={(action, row) => openUpdate(prefix, action, row)} onexit={onAppExit}
                         onremove={(row, version) => (rmReq = { prefix, app: { id: app.id, name: row.name ?? app.name }, row, version })} />
              {/each}
            </div>
          {:else}
            <!-- A prefix with no Adobe app (`neutron prefix create` made it, or its apps were removed). -->
            <div class="boxed-list"><div class="row"><div class="row-main">
              <div class="row-sub">{$tr("No Adobe apps in this prefix.")}{#if info?.kind === "programs"} {$tr("It is set up for other Windows programs.")}{/if} {$tr("Install them with Mud Hut: from Adobe, an offline package or .iso, or a Windows install.")}</div>
            </div></div></div>
          {/if}
        </section>

        <!-- The other Windows programs in this prefix, in their own section beneath the Adobe apps (C166). Each
             card launches and closes its program the way an app's card does. -->
        <section class="group enter-3">
          <div class="group-head">
            <div>
              <div class="group-title">{$tr("Programs")}</div>
              <div class="group-desc">{$tr("Other Windows programs in this prefix.")}</div>
            </div>
            <button class="btn sm" onclick={installProgram} disabled={progInstall.running}>
              {progInstall.running ? $tr("Installing…") : $tr("Install a program…")}</button>
          </div>
          {#if progInstall.running}
            <div class="banner"><span class="spinner"></span><span>{$tr("Running {name}. Finish it in its own window; this waits until it is done.", { name: progInstall.name })}</span></div>
          {:else if progInstall.err}
            <div class="banner err"><span>{progInstall.err}</span></div>
          {:else if progInstall.msg}
            <div class="banner ok"><span>{progInstall.msg}</span></div>
          {/if}
          {#if dotnetJob.running}
            <div class="banner"><span class="spinner"></span><span>{$tr("Adding Microsoft .NET Framework 4.8. This takes a few minutes; keep Collider open.")}</span></div>
          {:else if dotnetJob.err}
            <div class="banner err"><span>{dotnetJob.err}</span></div>
          {:else if dotnetJob.msg}
            <div class="banner ok"><span>{dotnetJob.msg}</span></div>
          {/if}
          {#if dotnetNeeded.length && !dotnetJob.running}
            {@const dotnetNames = dotnetNeeded.length > 3
              ? $tr("{names} and {n} more", { names: joinComma(dotnetNeeded.slice(0, 2), $locale), n: dotnetNeeded.length - 2 })
              : joinNames(dotnetNeeded, $tr)}
            <div class="banner warn">
              <span>{$tr(dotnetNeeded.length === 1
                ? "{name} needs Microsoft .NET Framework 4.8, which Windows has built in. Add it to this prefix: about 120 MB from Microsoft, a few minutes."
                : "{names} need Microsoft .NET Framework 4.8, which Windows has built in. Add it to this prefix: about 120 MB from Microsoft, a few minutes.",
                dotnetNeeded.length === 1 ? { name: dotnetNames } : { names: dotnetNames })}</span>
              <button class="btn sm" onclick={addDotnet}>{$tr("Add .NET Framework 4.8")}</button>
            </div>
          {/if}
          {#if programs.length}
            <div class="stack">
              {#each programs as app (app.id)}
                <AppCard {app} {prefix} {info} {neutronBusy} onexit={onAppExit} />
              {/each}
            </div>
          {:else if !progInstall.running}
            <div class="boxed-list"><div class="row"><div class="row-sub">{$tr("No other programs in this prefix yet.")}</div></div></div>
          {/if}
        </section>
      </div>
    {/if}

  {:else if view === "plugins"}
    {#if prefixValid}
      {@render prefixBar()}
      {#key prefix}<PluginsPanel {prefix} />{/key}
    {:else}
      <section class="status-page">
        <div class="app-mark enter" aria-hidden="true"></div>
        <div class="title-2">{$tr("No prefix selected")}</div>
        <div class="body">{$tr("Select a prefix on the Prefixes page first.")}</div>
        <div class="button-row"><button class="btn pill" onclick={openPrefixes}>{$tr("Prefixes")}</button></div>
      </section>
    {/if}

  {:else if view === "prefixes"}
    <div class="clamp wide">
      <section class="group">
        <div class="group-head">
          <div>
            <div class="title-2">{$tr("Prefixes")}</div>
            <div class="group-desc">{$tr("Every prefix Collider knows about. The one in use is what Home launches into.")}</div>
          </div>
          <button class="btn" onclick={chooseExistingPrefix}>{$tr("Add existing…")}</button>
        </div>
        {#if prefixMsg}
          <div class="banner"><span>{prefixMsg}</span></div>
        {/if}
      </section>

      {#each prefixes as p (p.path)}
        {@const sm = summaryFor(p.path)}
        {@const plock = prefixActive(p.path) ? waitSentence(prefixActive(p.path), upd.prefixes[p.path], $tr) : null}
        <section class="boxed-list prefix" class:sel={p.selected} class:bad={!p.valid}>
          <div class="row">
            <div class="row-main">
              {#if renaming === p.path}
                <!-- svelte-ignore a11y_autofocus -->
                <input class="entry pname-edit" bind:value={renameText} autofocus
                       onblur={commitRename}
                       onkeydown={(e) => { if (e.key === "Enter") commitRename();
                                           if (e.key === "Escape") renaming = null; }} />
              {:else}
                <div class="row-title pname">
                  <span class="title-4">{p.name}</span>
                  {#if p.selected}<span class="tag accent">{$tr("in use")}</span>{/if}
                  {#if !p.valid}<span class="tag bad">{$tr("missing")}</span>{/if}
                </div>
              {/if}
              <div class="row-sub ellipsis selectable">{p.path}</div>
            </div>
            {#if !p.selected && p.valid}
              <button class="btn suggested pill sm-pill" onclick={() => useprefix(p.path)}>{$tr("Use")}</button>
            {/if}
          </div>
          {#if provisioning === p.path}
            <div class="row vertical">
              <div class="progress"><div style="width: {provProgress.pct}%"></div></div>
              <div class="caption dim ellipsis-line">{provProgress.pct}% · {provProgress.msg}</div>
            </div>
          {/if}
          <div class="row info-row">
            <span class="info-k caption-heading faint">{$tr("Apps")}</span>
            <span class="info-v">{#if p.apps.length}{joinComma(p.apps, $locale)}{:else}<span class="dim">{$tr("no Adobe apps detected")}</span>{/if}</span>
          </div>
          {#if p.valid}
            <div class="row info-row" title={fontsTitle(fonts[p.path])}>
              <span class="info-k caption-heading faint">{$tr("Fonts")}</span>
              <span class="dot {fonts[p.path] ? fontsDot(fonts[p.path]) : ''}"></span>
              <span class="info-v">
                {#if fonts[p.path] === undefined}{$tr("checking…")}
                {:else if fonts[p.path] === null}{$tr("could not check — see the Neutron CLI (`neutron fonts check`)")}
                {:else}{fonts[p.path].summary}{/if}
              </span>
            </div>
            {#if upd.supported}
              <div class="row info-row">
                <span class="info-k caption-heading faint">{$tr("Updates")}</span>
                <span class="dot {sm.dot}"></span>
                <span class="info-v">{sm.text}</span>
              </div>
            {/if}
          {/if}
          <div class="row actions">
            <button class="btn flat sm" onclick={() => startRename(p)}>{$tr("Rename")}</button>
            {#if p.valid && upd.supported && sm.action}
              <button class="btn flat sm accent" disabled={neutronBusy && sm.action.kind !== "view"}
                      title={neutronBusy ? $tr("Wait for the Neutron update to finish.") : ""}
                      onclick={() => onSummaryAction(p.path, sm.action)}>
                {sm.action.kind === "all" ? $tr("Update all") : sm.action.kind === "update" ? $tr("Update")
                  : sm.action.kind === "finish" ? $tr("Finish update") : $tr("View updates")}
              </button>
            {/if}
            <button class="btn flat sm" disabled={provisioning !== null || !p.valid || !!plock}
                    title={plock ?? $tr("Run the Neutron provisioning recipe (wineboot, registry, fonts, DXVK). Takes a few minutes.")}
                    onclick={() => runProvision(p.path)}>
              {provisioning === p.path ? $tr("Provisioning…") : $tr("Provision")}
            </button>
            {#if p.valid && fonts[p.path] && fonts[p.path].status !== "good"}
              <button class="btn flat sm" disabled={repairingFonts !== null || provisioning !== null || !!plock
                                                 || (fonts[p.path].apps_running?.length ?? 0) > 0}
                      title={(fonts[p.path].apps_running?.length ?? 0) > 0
                               ? $tr('Close {apps} first — apps read fonts at startup', { apps: joinComma(fonts[p.path].apps_running, $locale) })
                               : $tr('Repair: {repair}. Then re-verify.', { repair: (fonts[p.path].repair ?? []).join("; ") })}
                      onclick={() => runFontsRepair(p.path)}>
                {repairingFonts === p.path ? $tr("Repairing…") : $tr("Repair fonts")}
              </button>
            {:else if p.valid}
              <button class="btn flat sm" disabled={repairingFonts !== null || provisioning !== null}
                      title={$tr("Re-run the font verification for this prefix (read-only)")}
                      onclick={() => recheckFonts(p.path)}>{$tr("Check fonts")}</button>
            {/if}
            {#if p.valid}
              <button class="btn flat sm" disabled={!!plock || trashing !== null}
                      title={plock ?? $tr("Wine's own settings for this prefix (winecfg)")}
                      onclick={() => prefixTool(p.path, "winecfg")}>{$tr("Wine configuration")}</button>
              <button class="btn flat sm" disabled={!!plock || trashing !== null}
                      title={plock ?? $tr("Wine's registry editor for this prefix (regedit)")}
                      onclick={() => prefixTool(p.path, "regedit")}>{$tr("Registry editor")}</button>
            {/if}
            <span class="grow"></span>
            <button class="btn flat sm danger" onclick={() => forgetPrefix(p.path)}
                    title={$tr("Remove from this list. Does NOT delete the prefix on disk.")}>{$tr("Forget")}</button>
            {#if p.valid}
              <button class="btn flat sm danger" disabled={provisioning !== null || trashing !== null || !!plock}
                      title={plock ?? $tr("Move this prefix and everything in it to the trash")}
                      onclick={() => (confirmTrash = p)}>{trashing === p.path ? $tr("Removing…") : $tr("Remove")}</button>
            {/if}
          </div>
        </section>
      {/each}

      {#if prefixes.length === 0}
        <div class="boxed-list"><div class="row"><div class="row-sub">{$tr("No prefixes registered yet.")}</div></div></div>
      {/if}

      {#if discovered.length}
        <section class="group">
          <div class="group-head"><div><div class="group-title">{$tr("Found on this machine, not yet added")}</div></div></div>
          <div class="boxed-list">
            {#each discovered as d (d.path)}
              <div class="row">
                <div class="row-main">
                  <div class="row-title">{d.name}</div>
                  <div class="row-sub ellipsis">{d.path}</div>
                </div>
                <button class="btn sm suggested" onclick={() => adoptPrefix(d.path, d.name)}>{$tr("Add")}</button>
              </div>
            {/each}
          </div>
        </section>
      {/if}
    </div>

  {:else if view === "mudhut"}
    <div class="clamp">
      {#if mhMethod === null}
        <!-- Method picker. None of the three needs an Adobe sign-in. -->
        <section class="status-page mh-head">
          <div class="app-mark enter" aria-hidden="true"></div>
          <div class="title-1 enter-1">{$tr("Install Adobe apps")}</div>
          <div class="body enter-1">{$tr("Mud Hut installs the Adobe apps from genuine Adobe files. None of these needs an Adobe sign-in to install.")}</div>
        </section>
        <div class="boxed-list enter-2">
          <button class="row activatable method" onclick={() => { mhMethod = "download"; loadCatalog(); }}>
            <svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" /></svg>
            <div class="row-main">
              <div class="row-title">{$tr("Download from Adobe")}</div>
              <div class="row-sub">{$tr("Fetch genuine app files straight from Adobe.")} <b>{$tr("No sign-in to install")}</b>{$tr(" — you sign in inside the app, the same as on Windows.")}</div>
            </div>
            <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <button class="row activatable method" onclick={() => (mhMethod = "offline")}>
            <svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2" /></svg>
            <div class="row-main">
              <div class="row-title">{$tr("Install from an offline package")}</div>
              <div class="row-sub">{$tr("Use a pre-downloaded Adobe offline installer / package, or an .iso.")} <b>{$tr("No Adobe sign-in needed.")}</b></div>
            </div>
            <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <button class="row activatable method" onclick={() => (mhMethod = "windows")}>
            <svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.5" /><path d="M9 19h6" /></svg>
            <div class="row-main">
              <div class="row-title">{$tr("Copy from an existing Windows install")}</div>
              <div class="row-sub">{$tr("Point Mud Hut at a licensed Windows Adobe install and copy it in.")} <b>{$tr("No Adobe sign-in needed.")}</b></div>
            </div>
            <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>
        <div class="boxed-list enter-3">
          <button class="row activatable method" onclick={openUpdates}>
            <svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.1-5M19 5v3.5h-3.5" /></svg>
            <div class="row-main">
              <div class="row-title">{$tr("Update installed apps")}</div>
              <div class="row-sub">{$tr("See which of your Adobe apps have newer versions, and update them.")} <b>{$tr("Nothing updates until you choose to.")}</b></div>
            </div>
            {#if readyN}<span class="count">{readyN}</span>{/if}
            <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>

      {:else if mhMethod === "updates"}
        <!-- Mud Hut's check, prefix by prefix. Every fact and sentence here is Mud Hut's
             (`mudhut check-updates`); the buttons open the one update dialog. -->
        <button class="btn flat back" onclick={backToMethods}>
          <svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>{$tr("Install options")}</button>
        <section class="group">
          <div class="group-head">
            <div>
              <div class="title-2">{$tr("Update installed apps")}</div>
              {#if !upd.supported}
                <div class="group-desc">{upd.unsupported === "missing"
                  ? $tr("Set up Neutron to get Adobe update checks.")
                  : $tr("Update Neutron to get Adobe update checks.")}</div>
              {:else}
                <div class="group-desc">
                  {#if upd.refreshing}{$tr("Checking with Adobe…")}
                  {:else if upd.lastReachedAt}{$tr("Last checked {when}", { when: when(upd.lastReachedAt) })}
                  {:else}{$tr("Not checked with Adobe yet")}{/if}
                </div>
              {/if}
            </div>
            {#if upd.supported}
              <button class="btn" disabled={upd.refreshing || !validPrefixPaths().length}
                      onclick={() => checkNow(validPrefixPaths())}>{$tr("Check now")}</button>
            {/if}
          </div>
          {#if upd.supported && upd.lastNetwork && !upd.lastNetwork.online}
            <div class="banner warn"><span>{upd.lastNetwork.feed_error ?? $tr("Couldn't reach Adobe.")} {$tr("This shows what Mud Hut last knew.")}</span></div>
          {/if}
          {#if upd.supported && upd.failed}
            <div class="banner err"><span>{$tr("Update check failed: {error}", { error: upd.failed })}</span></div>
          {/if}
        </section>

        {#if upd.supported}
          {#each prefixes.filter((x) => x.valid) as p (p.path)}
            {@const ps = upd.prefixes[p.path]}
            {@const act = prefixActive(p.path)}
            {@const plan = updateAllPlan(ps?.apps)}
            {@const lock = lockFor(p.path)}
            <section class="group">
              <div class="group-head">
                <div>
                  <div class="group-title">{p.name}</div>
                  <div class="group-desc ellipsis-line">{p.path}</div>
                </div>
                {#if ps && ps.ok !== false && plan.include.length > 1 && !act}
                  <button class="btn sm suggested" disabled={!!lock} title={lock ?? ""}
                          onclick={() => openUpdate(p.path, "all")}>{$tr("Update all ({n})", { n: plan.include.length })}</button>
                {/if}
              </div>
              <div class="boxed-list">
                {#if !ps}
                  <div class="row"><div class="row-sub">{$tr("Not checked yet")}</div></div>
                {:else if ps.ok === false}
                  <div class="row"><div class="row-sub">{prefixError(ps, $tr)}</div></div>
                {:else}
                  {#if act && !act.ours}
                    <div class="row"><div class="row-sub">
                      {$tr("An update is running")}{act.startedAt ? $tr(" (started {when})", { when: when(act.startedAt) }) : ""}{$tr(". Collider follows it until it finishes.")}
                      {#if act.log}{$tr("Log:")} <span class="selectable">{act.log}</span>{/if}
                    </div></div>
                  {/if}
                  {#each ps.apps as row (rowKey(row))}
                    {@const cv = cardView({ row, id: row.id, name: row.name, pstate: ps, job: upd.jobs[p.path],
                                             outcome: outcomeFor(p.path, row.id, row), neutronBusy }, $tr)}
                    <div class="row upd-row">
                      <div class="row-main">
                        <div class="row-title">{row.name} <span class="dim upd-ver">{installedLabel(row)}</span>
                          {#if cv.outcomePill}<span class="tag {cv.outcomePill.cls}">{cv.outcomePill.text}</span>{/if}
                        </div>
                        {#if cv.progress}
                          <div class="prog-block left">
                            <div class="progress"><div class:indet={cv.progress.pct === null} style="width: {cv.progress.pct ?? 100}%"></div></div>
                            <div class="caption dim ellipsis-line">{cv.progress.pct !== null ? `${cv.progress.pct}% · ` : ""}{cv.progress.text}</div>
                          </div>
                        {:else}
                          <div class="row-sub">{rowStatus(row)}</div>
                          {#each rowExtras(row) as x}
                            <div class="row-sub faint">{x.text}</div>
                          {/each}
                        {/if}
                        {#if cv.button?.reason && row.update?.can_update === false}
                          <div class="row-sub">{cv.button.reason}</div>
                        {/if}
                        {#if cv.note}<div class="row-sub {cv.noteCls === 'warn' ? 't-warning' : cv.noteCls === 'bad' ? 't-error' : ''}">{cv.note}</div>{/if}
                        {#if cv.log}<div class="row-sub">{$tr("Log:")} <span class="selectable">{cv.log}</span></div>{/if}
                      </div>
                      <div class="upd-acts">
                        {#if cv.button}
                          <button class="btn sm" disabled={cv.button.disabled} title={cv.button.reason ?? ""}
                                  onclick={() => openUpdate(p.path, cv.button.action, row)}>{cv.button.label}</button>
                        {/if}
                        {#if !cv.progress}
                          {#each rowExtras(row) as x}
                            {#if x.label}
                              <button class="btn sm flat" disabled={!!lock} title={lock ?? ""}
                                      onclick={() => openUpdate(p.path, x.action, row)}>{x.label}</button>
                            {/if}
                          {/each}
                        {/if}
                      </div>
                    </div>
                  {/each}
                  {#if !(ps.apps ?? []).length}
                    <div class="row"><div class="row-sub">{$tr("No Adobe apps that Mud Hut can update were found here.")}</div></div>
                  {/if}
                {/if}
              </div>
            </section>
          {/each}
          {#if !prefixes.some((x) => x.valid)}
            <div class="boxed-list"><div class="row"><div class="row-sub">{$tr("No prefixes yet. Install an app first.")}</div></div></div>
          {/if}
        {/if}

      {:else}
        <!-- download / windows / offline — the install phases (progress / done / error) are shared; only the
             pick step differs per method. No sign-in here: downloads come from Adobe's public servers, and
             windows/offline install from local files. You sign in inside the app, the same as on Windows. -->
        {#if mhInstall.phase !== "installing"}
          <button class="btn flat back" onclick={backToMethods}>
            <svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>{$tr("Install options")}</button>
        {/if}
        {#if mhInstall.phase === "installing"}
          <section class="status-page">
            <div class="big-glyph pulse-soft">{sapBadge(mhCatalog.find((a) => a.id === mhInstall.app) ?? mhScan.apps.find((a) => a.id === mhInstall.app) ?? { name: mhInstall.name })}</div>
            <div class="title-2">{$tr("Installing {name}…", { name: mhInstall.name })}</div>
            <div class="run-stage">{mhInstall.stage || $tr("starting")}</div>
            <div class="prog-block">
              <div class="progress"><div style="width: {mhInstall.pct}%"></div></div>
              <div class="title-3">{Math.round(mhInstall.pct)}%</div>
            </div>
            <!-- Waiting for apps to close: Mud Hut's sentence names them, so it is shown whole. -->
            <div class="caption" class:ellipsis-line={mhInstall.stage !== "waiting"} class:t-warning={mhInstall.stage === "waiting"}
                 class:dim={mhInstall.stage !== "waiting"}>{mhInstall.msg}</div>
            {#if mhInstall.detail}<div class="caption dim">{mhInstall.detail}</div>{/if}
            <div class="body">
              {#if mhMethod === "download"}{$tr("Downloading + installing genuine {name} from Adobe.", { name: mhInstall.name })}
              {:else if mhMethod === "windows"}{$tr("Copying {name} from your Windows install and provisioning the prefix.", { name: mhInstall.name })}
              {:else}{$tr("Installing {name} from the offline package.", { name: mhInstall.name })}{/if}
              {$tr("This takes a while — safe to leave running.")}
            </div>
          </section>
        {:else if mhInstall.phase === "done"}
          <section class="status-page">
            <div class="done-mark enter">✓</div>
            <div class="title-1 enter-1">{$tr("{name} installed", { name: mhInstall.name })}</div>
            <div class="body enter-1">{$tr("Installed into")} <code>{mhTarget}</code>{$tr(". Launch it from Home and sign in inside the app, the same as on Windows.")}</div>
            {#if mhInstall.note}<div class="banner warn"><span>{mhInstall.note}</span></div>{/if}
            <div class="button-row enter-2">
              <button class="btn pill suggested" onclick={() => { view = "apps"; }}>{$tr("Go to Home")}</button>
              <button class="btn pill" onclick={resetInstall}>{$tr("Install another")}</button>
            </div>
          </section>
        {:else if mhInstall.phase === "error"}
          <section class="status-page">
            <div class="title-2">{$tr("The install didn't finish")}</div>
            <div class="banner err"><span>{mhInstall.error}</span></div>
            <div class="button-row"><button class="btn pill suggested" onclick={resetInstall}>{$tr("Back to apps")}</button></div>
          </section>
        {:else if mhPlanning}
          <section class="status-page">
            <div class="spinner big"></div>
            <div class="title-2">{$tr("Install {name}", { name: mhPlanning.name })}</div>
            <div class="body">{$tr("Checking which versions Adobe offers…")}</div>
            <div class="button-row"><button class="btn pill" onclick={() => (mhPlanning = null)}>{$tr("Back")}</button></div>
          </section>
        {:else if mhConfirm}
          <section class="group">
            <div class="group-head"><div>
              <div class="title-2">{$tr("Install {name}", { name: mhConfirm.name })}</div>
              <div class="group-desc">{$tr("Install into")} <code>{mhTarget}</code></div>
            </div></div>
            {#if mhConfirm.choice}
              <div class="boxed-list">
                {#if mhConfirm.choice.tested}
                  <label class="row activatable opt">
                    <input class="radio-btn" type="radio" bind:group={mhVersion} value="tested" />
                    <div class="row-main">
                      <div class="row-title">{$tr("Version {v}", { v: mhConfirm.choice.tested.label })} <span class="tag ok">{$tr("Recommended")}</span></div>
                      <div class="row-sub">{$tr("Tested by Neutron. Recommended.")}</div>
                    </div>
                  </label>
                {/if}
                <label class="row activatable opt">
                  <input class="radio-btn" type="radio" bind:group={mhVersion} value="newest" />
                  <div class="row-main">
                    <div class="row-title">{mhConfirm.choice.newest.label ? $tr("Version {v}", { v: mhConfirm.choice.newest.label }) : $tr("Adobe's newest version")}</div>
                    <div class="row-sub">{$tr(UNTESTED_HELP)}</div>
                  </div>
                </label>
              </div>
            {/if}
            {#if SPEECH_APPS.includes(mhConfirm.id)}
              <div class="boxed-list">
                <label class="row activatable opt">
                  <div class="row-main">
                    <div class="row-title">{$tr(SPEECH_LABEL)}</div>
                    <div class="row-sub">{$tr(SPEECH_HELP)}</div>
                  </div>
                  <input class="switch" type="checkbox" bind:checked={mhSpeech} />
                </label>
              </div>
            {/if}
            <div class="button-row end">
              <button class="btn pill" onclick={() => (mhConfirm = null)}>{$tr("Back")}</button>
              <button class="btn pill suggested" onclick={() => startInstall(mhConfirm, { speechPacks: mhSpeech, allowUnverified: mhVersion === "newest" })}>{$tr("Install")}</button>
            </div>
          </section>
        {:else if mhMethod === "download"}
          <section class="group">
            <div class="group-head"><div>
              <div class="title-2">{$tr("Download from Adobe")}</div>
              <div class="group-desc">{$tr("Genuine Adobe files download straight from Adobe — no sign-in needed to install. You sign in inside the app, the same as on Windows.")}</div>
            </div></div>
            <div class="boxed-list">
              <label class="row vertical target">
                <span class="caption-heading faint">{$tr("Install into")}</span>
                <input class="entry" bind:value={mhTarget} spellcheck="false" />
              </label>
            </div>
          </section>
          <section class="group">
            <div class="group-head"><div><div class="group-title">{$tr("Choose an app to install")}</div></div></div>
            <div class="boxed-list">
              {#each mhCatalog as a}
                <button class="row activatable" onclick={() => pickInstall(a)}>
                  <span class="sap" title={a.sap}>{sapBadge(a)}</span>
                  <div class="row-main"><div class="row-title">{a.name}</div></div>
                  <span class="btn sm">{$tr("Install")}</span>
                </button>
              {/each}
              {#if mhCatalogLoad.phase === "error"}
                <div class="row"><div class="row-sub t-error">{$tr("Could not load the app list: {error}", { error: mhCatalogLoad.error })}</div></div>
              {:else if mhCatalogLoad.phase === "loading"}
                <div class="row"><span class="spinner"></span><div class="row-sub">{$tr("Loading catalog…")}</div></div>
              {/if}
            </div>
          </section>
        {:else}
          <!-- windows / offline — source picker, then the apps found in it. -->
          <section class="group">
            <div class="group-head"><div>
              <div class="title-2">{mhMethod === "windows" ? $tr("Copy from a Windows install") : $tr("Install from an offline package")}</div>
              <div class="group-desc">
                {#if mhMethod === "windows"}
                  {$tr("Point at a Windows install root — a Wine")} <b>drive_c</b>{$tr(", a mounted Windows")} <b>C:</b>{$tr(" drive, or a copied tree (anything containing")} <b>Program&nbsp;Files/Adobe</b>{$tr("). No Adobe sign-in needed.")}
                {:else}
                  {$tr("Point at an offline package — either a folder in the layout")} <b>mudhut download</b>{$tr(" stages (per-app folders with")} <b>Application.json</b>{$tr(" + payload files), or an")} <b>.iso</b>{$tr(" disc image, which is mounted and installed from directly. No extracting, no copying, no Adobe sign-in needed.")}
                {/if}
              </div>
            </div></div>
            <div class="boxed-list">
              <div class="row vertical target">
                <span class="caption-heading faint">{mhMethod === "windows" ? $tr("Windows install root") : $tr("Package folder or .iso")}</span>
                <div class="source-row">
                  <input class="entry" bind:value={mhSource} spellcheck="false"
                         placeholder={mhMethod === "windows" ? "/path/to/drive_c or mounted C:" : "/path/to/package/products or /path/to/disc.iso"}
                         onkeydown={(e) => { if (e.key === "Enter") scanSource(); }} />
                  <button class="btn" onclick={browseSource}>{$tr("Browse…")}</button>
                  {#if mhMethod === "offline"}
                    <button class="btn" onclick={browseSourceIso}>{$tr("Choose ISO…")}</button>
                  {/if}
                  <button class="btn suggested" onclick={scanSource}
                          disabled={!mhSource.trim() || mhScan.phase === "scanning"}>
                    {mhScan.phase === "scanning" ? $tr("Scanning…") : $tr("Scan")}
                  </button>
                </div>
              </div>
            </div>
          </section>
          {#if mhScan.phase === "error"}
            <div class="banner err"><span>{mhScan.error}</span></div>
          {:else if mhScan.phase === "done"}
            {#if mhKindMismatch}
              <div class="banner err"><span>
                {mhScan.kind === "windows"
                  ? $tr("That folder is a Windows install, not an offline package — go back and pick “Copy from an existing Windows install”.")
                  : $tr("That folder is an offline package, not a Windows install — go back and pick “Install from an offline package”.")}
              </span></div>
            {:else}
              <section class="group">
                <div class="boxed-list">
                  <label class="row vertical target">
                    <span class="caption-heading faint">{$tr("Install into")}</span>
                    <input class="entry" bind:value={mhTarget} spellcheck="false" />
                  </label>
                </div>
                <div class="group-head"><div><div class="group-title">{$tr("Found in this source")}</div></div></div>
                <div class="boxed-list">
                  {#each mhScan.apps as a}
                    {#if a.present}
                      <button class="row activatable" onclick={() => startInstall(a)}>
                        <span class="sap" title={a.sap}>{sapBadge(a)}</span>
                        <div class="row-main"><div class="row-title">{a.name}</div></div>
                        <span class="btn sm">{$tr("Install")}</span>
                      </button>
                    {:else}
                      <div class="row absent">
                        <span class="sap" title={a.sap}>{sapBadge(a)}</span>
                        <div class="row-main"><div class="row-title">{a.name}</div></div>
                        <span class="row-sub">{$tr("not found")}</span>
                      </div>
                    {/if}
                  {/each}
                  {#if !mhScan.apps.some((a) => a.present)}
                    <div class="row"><div class="row-sub">{$tr("No installable Adobe apps found in this source.")}</div></div>
                  {/if}
                </div>
              </section>
            {/if}
          {/if}
        {/if}
      {/if}
    </div>

  {:else if view === "support"}
    <SupportPanel />

  {:else if view === "preferences"}
    <div class="clamp">
      <div class="group-head">
        <div>
          <div class="title-2">{$tr("Preferences")}</div>
          <div class="group-desc">{$tr("Collider settings")}{settingsDir ? $tr(" · stored in {dir}", { dir: settingsDir }) : ""}</div>
        </div>
      </div>

      <section class="group">
        <div class="group-head"><div>
          <div class="group-title">{$tr("Appearance")}</div>
          <div class="group-desc">{$tr("How Collider itself looks. The apps' own windows are themed under Window decoration theme.")}</div>
        </div></div>
        <div class="boxed-list">
          <div class="row vertical">
            <div class="row-title">{$tr("Theme")}</div>
            <div class="theme-picks">
              {#each APP_THEMES as t}
                <button class="theme-pick" class:sel={(settings.app_theme || "very-dark") === t.id}
                        onclick={() => setAppearance("app_theme", t.id)} aria-pressed={(settings.app_theme || "very-dark") === t.id}>
                  <span class="theme-prev" style="background: {t.swatch[0]};">
                    <span class="tp-side" style="background: {t.swatch[0]};"></span>
                    <span class="tp-card" style="background: {t.swatch[1]};"></span>
                    <span class="tp-accent"></span>
                  </span>
                  <span class="theme-label">{$tr(t.label)}</span>
                </button>
              {/each}
            </div>
          </div>
          <div class="row">
            <div class="row-main"><div class="row-title">{$tr("Accent colour")}</div>
              <div class="row-sub">{$tr(ACCENTS.find((a) => a.id === accentOf(settings))?.label ?? "")}</div></div>
            <div class="accents">
              {#each ACCENTS as a}
                <button class="accent-pick" class:sel={accentOf(settings) === a.id} style="--c: {a.color};"
                        title={$tr(a.label)} aria-label={$tr(a.label)} onclick={() => setAppearance("app_accent", a.id)}></button>
              {/each}
            </div>
          </div>
          <div class="row">
            <div class="row-main"><div class="row-title">{$tr("Language")}</div>
              <div class="row-sub">{$tr("Choose the language shown in Collider.")}</div></div>
            <select class="dropdown" value={settings.language ?? ""} onchange={(e) => changeLanguage(e.currentTarget.value)}>
              <option value="">{$tr("System (follow system language)")}</option>
              {#each Object.entries(LOCALE_LABELS) as [code, label]}
                <option value={code}>{label}</option>
              {/each}
            </select>
          </div>
        </div>
      </section>

      <section class="group">
        <div class="group-head"><div><div class="group-title">{$tr("Display")}</div></div></div>
        <div class="boxed-list">
          <div class="row">
            <div class="row-main">
              <div class="row-title">{$tr("Display scale")}</div>
              <div class="row-sub">{$tr("How large the Adobe apps' UI renders.")} <b>{$tr("Auto")}</b> {$tr("matches your desktop's scale. Best results: set the same scale in your desktop's display settings.")}</div>
            </div>
            <select class="dropdown"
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
            <div class="row"><div class="row-sub t-warning">{detectedScale.warning}</div></div>
          {/if}
        </div>
      </section>

      <section class="group">
        <div class="group-head"><div>
          <div class="group-title">{$tr("Window decoration theme")}</div>
          <div class="group-desc">{$tr("Colors for the title bar, menu bar and window buttons Neutron draws around every app in the prefix, and for the dialogs Wine draws. Pick a preset or edit any color to make a custom theme.")} {$tr("Applied to the prefix on launch —")} <b>{$tr("restart the app to see changes")}</b>{$tr(".")}</div>
        </div></div>
        <div class="boxed-list">
          <div class="row">
            <div class="row-main"><div class="row-title">{$tr("Theme")}</div></div>
            <div class="linked">
              {#each [...themePresets, { id: "custom", label: "Custom" }] as p}
                <button class="btn sm" class:on={settings.theme === p.id} onclick={() => setTheme(p.id)}>{$tr(p.label)}</button>
              {/each}
            </div>
          </div>
          <div class="row vertical">
            <div class="theme-editor">
              {#each COLOR_GROUPS as group}
                <div class="theme-col">
                  <div class="caption-heading faint">{$tr(group.label)}</div>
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
              <div class="row-sub t-warning">{$tr("Low contrast in the {names} — text may be hard to read.", { names: joinAnd(lowContrast.map((x) => $tr(x)), $locale) })}</div>
            {/if}
          </div>
          <div class="row vertical">
            <div class="row-title">{$tr("Window buttons (_ □ X)")}</div>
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
            <div class="row-sub">{$tr("Pick a style or import your own — a folder with")} <b>{$tr("close")}</b>{listSeparator($locale)}<b>{$tr("min")}</b>{listSeparator($locale)}<b>{$tr("max")}</b>{listSeparator($locale)}<b>{$tr("restore")}</b> {$tr("images (.png or .ico). Restart the app to apply; the close button still highlights red on hover.")}</div>
          </div>
          <div class="row">
            <div class="row-main"><div class="row-sub">{$tr("Close-button hover stays red on every theme (by design).")}</div></div>
            <button class="btn sm" onclick={resetToDark} disabled={settings.theme === "dark"}>{$tr("Reset to Dark")}</button>
          </div>
        </div>
      </section>

      <section class="group">
        <div class="group-head"><div>
          <div class="group-title">{$tr("Adobe app updates")}</div>
          <div class="group-desc">{$tr("While it is open, Collider checks with Adobe about once a day which versions of your Adobe apps are available. It sends no account or file information. Nothing installs until you choose to update.")}</div>
        </div></div>
        <div class="boxed-list">
          {#if !upd.supported}
            <div class="row"><div class="row-sub t-warning">{upd.unsupported === "missing"
              ? $tr("Set up Neutron to get Adobe update checks.")
              : $tr("Update Neutron to get Adobe update checks.")}</div></div>
          {:else}
            <label class="row activatable">
              <div class="row-main"><div class="row-title">{$tr("Check for Adobe app updates")}</div></div>
              <input class="switch" type="checkbox" checked={settings.adobe_update_check !== false}
                     onchange={(e) => setUpdateSetting("adobe_update_check", e.currentTarget.checked)} />
            </label>
            <div class="row">
              <div class="row-main">
                <div class="row-sub">
                  {#if upd.refreshing}{$tr("Checking with Adobe…")}
                  {:else if upd.lastReachedAt}{$tr("Last checked {when}", { when: when(upd.lastReachedAt) })}
                  {:else}{$tr("Not checked with Adobe yet")}{/if}
                </div>
                {#if upd.lastNetwork && !upd.lastNetwork.online}
                  <div class="row-sub">{upd.lastNetwork.feed_error ?? $tr("Couldn't reach Adobe.")} {$tr("Collider shows what Mud Hut last knew.")}</div>
                {/if}
                {#if upd.failed}<div class="row-sub t-error">{$tr("Update check failed: {error}", { error: upd.failed })}</div>{/if}
              </div>
              <button class="btn sm" disabled={upd.refreshing || !validPrefixPaths().length}
                      onclick={() => checkNow(validPrefixPaths())}>{$tr("Check now")}</button>
            </div>
          {/if}
          <label class="row activatable">
            <div class="row-main">
              <div class="row-title">{$tr("Keep a backup copy before updating")}</div>
              <div class="row-sub">{$tr("Uses disk space. If an update fails, the backup copy is put back automatically. Neutron recommends the versions it has tested; newer ones show as “not yet tested”, and you can still update to them.")}</div>
            </div>
            <input class="switch" type="checkbox" checked={settings.adobe_update_snapshot !== false}
                   onchange={(e) => setUpdateSetting("adobe_update_snapshot", e.currentTarget.checked)} />
          </label>
        </div>
      </section>

      <section class="group">
        <div class="group-head"><div><div class="group-title">Neutron</div></div></div>
        <div class="boxed-list">
          <div class="row">
            <div class="row-main">
              {#if vers?.cli}
                <div class="row-title">CLI {vers.cli}</div>
                <div class="row-sub">neutron-wine {vers.neutron_wine ?? $tr("not installed")} · Mud Hut {vers.mudhut ?? $tr("not installed")} · Collider {vers.collider}</div>
              {:else}
                <div class="row-title">{$tr("The Neutron CLI is not installed")}</div>
                <div class="row-sub">{$tr("Use")} <b>{$tr("Set up")}</b> {$tr("on Home.")}</div>
              {/if}
              {#if nrun.phase === "running" && nrun.kind === "update"}
                <div class="row-sub">{$tr("Updating")} · {nrun.stage} {nrun.msg}</div>
              {:else if nrun.phase === "done" && nrun.kind === "update"}
                {#if updatePrefixesNote}
                  <div class="row-sub t-warning">{$tr("Update finished. Prefixes:")} {updatePrefixesNote}</div>
                {:else}
                  <div class="row-sub t-success">{$tr("Up to date. Prefixes were moved to the newest runtime.")}</div>
                {/if}
              {:else if nrun.phase === "error" && nrun.kind === "update"}
                <div class="row-sub t-error">{nrun.error}</div>
              {/if}
              {#if uninstalled}
                <div class="row-sub">{$tr("Neutron was uninstalled ({n} items removed).", { n: uninstalled.removed })}
                  {#if uninstalled.prefixes_not_removed?.length}{$tr("Your prefixes were kept.")}{/if}</div>
              {/if}
            </div>
          </div>
          {#if nupd && !nupd.checking}
            {#if nupd.error}
              <div class="row"><div class="row-sub t-error">{$tr("Couldn't check: {error}", { error: nupd.error })}</div></div>
            {:else}
              {#each nupd.pieces ?? [] as pc (pc.id)}
                <div class="row piece">
                  <span class="dot {pc.status === 'update' || pc.status === 'missing' ? 'warn' : pc.status === 'unknown' ? 'bad' : 'ok'}"></span>
                  <div class="row-main">
                    <div class="row-title">{pc.name}</div>
                    <div class="row-sub">
                      {$tr(PIECE_STATUS[pc.status] ?? pc.status)}{#if pc.status === "update"}: {pc.installed} → {pc.latest}
                      {:else if pc.installed}{" "}· {pc.installed}{/if}{#if pc.error}{" "}· {pc.error}{/if}
                    </div>
                  </div>
                </div>
              {/each}
            {/if}
          {/if}
          <div class="row">
            <!-- "Update Neutron", not "Update": Adobe app updates have their own buttons. The two never run together
                 here (Neutron's update re-provisions prefixes); Mud Hut's prefix lock is what keeps them apart for real. -->
            <button class="btn" onclick={checkNeutron} disabled={!vers?.cli || nupd?.checking || nrun.phase === "running"}
                    title={$tr("Ask GitHub for the latest releases of Neutron, neutron-wine, Mud Hut and Collider. Nothing is installed.")}>
              {#if nupd?.checking}<span class="spinner"></span> {$tr("Checking…")}{:else}{$tr("Check for updates")}{/if}
            </button>
            <button class="btn {nupd?.updates ? 'suggested' : ''}" onclick={() => runNeutron("update")}
                    disabled={!vers?.cli || nrun.phase === "running" || anyJob()}
                    title={anyJob() ? $tr("Wait for the Adobe app update to finish.") : ""}>
              {nrun.phase === "running" && nrun.kind === "update" ? $tr("Updating…")
                : nupd?.updates ? `${$tr("Update Neutron")} (${nupd.updates})` : $tr("Update Neutron")}
            </button>
            {#if nupd && !nupd.checking && !nupd.error && !nupd.updates}
              <span class="row-sub t-success">{$tr("Everything is up to date.")}</span>
            {/if}
            <span class="grow"></span>
            <button class="btn flat danger" onclick={() => { confirmUninstall = true; uninstallPrefixes = false; }}
                    disabled={!vers?.cli || nrun.phase === "running"}>{$tr("Uninstall…")}</button>
          </div>
          {#if confirmUninstall}
            <div class="row vertical uninstall">
              <div class="row-sub">{$tr("This removes Neutron's runtime, downloads, logs, menu entries and icons, file associations, the KWin script and rule, the neutron command, Mud Hut, and Collider itself with its settings. ntsync stays on.")}</div>
              <label class="check-row">
                <input class="check" type="checkbox" bind:checked={uninstallPrefixes} />
                {$tr("Also delete my prefixes (the Adobe apps and their settings)")}
              </label>
              <div class="button-row start">
                <button class="btn destructive" onclick={runUninstall}>{$tr("Uninstall")}</button>
                <button class="btn" onclick={() => (confirmUninstall = false)}>{$tr("Cancel")}</button>
              </div>
            </div>
          {/if}
        </div>
      </section>
    </div>
  {/if}
  </div>
  {/key}
  </main>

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

  {#if reportOpen}
    <ReportDialog prefix={prefixValid ? prefix : null} onclose={() => (reportOpen = false)} />
  {/if}

  {#if confirmTrash}
    <div class="dialog-back">
      <div class="dialog" role="alertdialog" aria-labelledby="trash-h">
        <div class="dialog-h" id="trash-h">{$tr("Remove {name}?", { name: confirmTrash.name })}</div>
        <div class="dialog-p">
          {$tr("The prefix")} <code>{confirmTrash.path}</code> {$tr("moves to the trash with everything in it")}{confirmTrash.apps.length
            ? $tr(", including {apps}", { apps: joinComma(confirmTrash.apps, $locale) }) : ""}{$tr(": its programs, their settings and their files. Its menu entries are removed. You can restore it from your file manager's Trash until you empty the trash.")}
        </div>
        <div class="dialog-p">{$tr("Close every app and program in it first.")}</div>
        <div class="dialog-actions">
          <button class="btn" onclick={() => (confirmTrash = null)}>{$tr("Cancel")}</button>
          <button class="btn destructive" onclick={() => removeToTrash(confirmTrash.path)}>{$tr("Move to trash")}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if closeGuard}
    <div class="dialog-back">
      <div class="dialog" role="alertdialog" aria-labelledby="close-guard-h">
        <div class="dialog-h" id="close-guard-h">{$tr("Collider is still working")}</div>
        {#each closeGuard as line}
          <div class="dialog-p">{line}</div>
        {/each}
        <div class="dialog-actions">
          <button class="btn destructive" onclick={closeAnyway}>{$tr("Close anyway")}</button>
          <button class="btn suggested" onclick={() => (closeGuard = null)}>{$tr("Keep Collider open")}</button>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  /* --- sidebar: navigation in the window's own colour, buttons that only tint on hover / when active ---------- */
  .sidebar { width: 212px; flex-shrink: 0; display: flex; flex-direction: column; gap: 2px; padding: 14px 10px 12px;
             background: var(--sidebar-bg); min-height: 0; position: relative; z-index: 70; }
  .brand { display: flex; align-items: center; gap: 10px; padding: 4px 8px 18px; }
  /* One copy per scale, each the exact pixel size it is drawn at. CSS picks it, not srcset: WebKit re-checks
     resolution media queries when the window moves to a monitor with another scale, but keeps the srcset
     choice it made at first paint. */
  .logo { width: 30px; height: 30px; flex-shrink: 0; background: url(/collider-logo-44.png) 0 0 / 30px 30px no-repeat; }
  @media (-webkit-min-device-pixel-ratio: 1.5), (min-resolution: 1.5dppx) { .logo { background-image: url(/collider-logo-88.png); } }
  @media (-webkit-min-device-pixel-ratio: 2.5), (min-resolution: 2.5dppx) { .logo { background-image: url(/collider-logo-132.png); } }
  .brand-name { font-size: 15px; font-weight: 800; }
  .brand-by { font-size: 11.5px; color: var(--faint); }
  .nav { display: flex; flex-direction: column; gap: 1px; }
  .nav-spacer { flex: 1; min-height: 16px; }
  .nav-item { display: flex; align-items: center; gap: 11px; width: 100%; height: 36px; padding: 0 11px; border: none;
              border-radius: 9px; background: transparent; color: var(--fg); font-size: 14px; font-weight: 600;
              text-align: left; cursor: pointer; opacity: 0.55;
              transition: background-color 180ms ease, opacity 180ms ease; }
  .nav-item > span:not(.dot):not(.count) { flex: 1; }
  .nav-item:hover { opacity: 0.9; background: var(--hover); }
  .nav-item.on { opacity: 1; background: var(--active); }
  .nav-item svg { width: 16px; height: 16px; flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 1.5;
                  stroke-linejoin: round; stroke-linecap: round; }
  /* The gear only turns a little. */
  .gear svg { transition: transform 420ms var(--ease); }
  .gear:hover svg { transform: rotate(60deg); }
  .accent-dot { background: var(--accent); }
  .menu-anchor { position: relative; }
  .debug-pop { left: calc(100% + 8px); bottom: 0; width: 300px; }
  .sys-list { display: flex; flex-direction: column; max-height: 46vh; overflow-y: auto; }
  .sys-row { display: flex; align-items: center; gap: 10px; padding: 5px 12px; border-radius: 7px; font-size: 13.5px; }
  .sys-row:hover { background: var(--hover); }
  .sys-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sys-empty { padding: 4px 12px 6px; font-size: 13px; }
  .cli-line { display: flex; align-items: center; gap: 8px; padding: 12px 11px 2px; font-size: 12px; color: var(--faint); }

  /* Window buttons: no bar, they float at the page's top right, faint until the pointer comes near. */
  .drag-strip { position: absolute; top: 0; left: 0; right: 0; height: 30px; z-index: 40; }
  .win-controls { position: absolute; top: 9px; right: 12px; z-index: 60; display: flex; gap: 10px; opacity: 0.45;
                  transition: opacity 180ms ease; }
  .win-controls:hover { opacity: 1; }
  .win-btn { width: 22px; height: 22px; padding: 0; border: none; border-radius: 50%; background: var(--btn-bg);
             color: var(--fg); display: flex; align-items: center; justify-content: center; cursor: default;
             transition: background-color 120ms ease; }
  .win-btn:hover { background: var(--btn-hover); }
  .win-btn.close:hover { background: var(--error-bg); color: #fff; }
  .win-btn svg { fill: none; stroke: currentColor; stroke-width: 1.3; }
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

  /* --- pages ------------------------------------------------------------------------------------- */
  .scroll { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; padding-top: 18px;
            animation: page-in 300ms var(--ease); }
  @keyframes page-in { from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: none; } }
  .icon { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .icon.spin { animation: spin 0.9s linear infinite; }
  .grow { flex: 1; }
  .stack { display: flex; flex-direction: column; gap: 12px; }
  .ellipsis-line { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .back { align-self: flex-start; margin: -10px 0 -14px -8px; }

  .clamp.bar { padding-bottom: 0; }
  .prefix-bar { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .prefix-pick { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .prefix-pick .dropdown { max-width: 220px; }
  .prefix-path { flex: 1; min-width: 0; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bar-end { display: flex; gap: 6px; flex-shrink: 0; }


  .run-line { display: flex; align-items: center; gap: 10px; }
  .run-stage { font-size: 14px; font-weight: 700; text-transform: capitalize; color: var(--accent); }
  .prog-block { width: 100%; max-width: 420px; display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .prog-block.left { max-width: none; align-items: stretch; margin-top: 4px; }
  .prereq { width: 100%; display: flex; flex-direction: column; gap: 8px; text-align: left; }
  .prereq-cmd { display: block; padding: 8px 10px; border-radius: 8px; word-break: break-all; }
  .found { width: 100%; text-align: left; margin-top: 8px; }
  .found-label { padding: 0 2px 8px; }
  .done-mark { width: 64px; height: 64px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
               font-size: 32px; font-weight: 800; color: #fff; background: var(--success-bg); }
  .pulse-soft { animation: pulse 2s infinite; }

  /* Prefixes */
  .prefix.sel { box-shadow: 0 0 0 2px rgba(var(--accent-rgb), 0.45); }
  .prefix.bad { opacity: 0.65; }
  .pname { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .pname-edit { max-width: 320px; font-weight: 700; }
  .sm-pill { padding: 5px 18px; min-height: 32px; }
  .info-row { min-height: 40px; padding-top: 7px; padding-bottom: 7px; gap: 10px; }
  .info-k { width: 64px; flex-shrink: 0; }
  .info-v { flex: 1; min-width: 0; font-size: 13.5px; color: rgba(var(--fg-rgb),0.8); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .actions { flex-wrap: wrap; gap: 2px; min-height: 0; padding: 6px 8px; }

  /* Mud Hut */
  .mh-head { padding: 8px 0 0; }
  .method { min-height: 72px; }
  .method .row-sub b { color: var(--accent); font-weight: 700; }
  .m-icon { width: 26px; height: 26px; flex-shrink: 0; fill: none; stroke: var(--accent); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .target { min-height: 0; gap: 6px; }
  .source-row { display: flex; gap: 6px; }
  .source-row .entry { flex: 1; min-width: 0; }
  .sap { width: 34px; height: 34px; border-radius: 8px; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
         font-size: 13px; font-weight: 800; background: rgba(var(--fg-rgb),0.08); color: var(--dim); }
  .absent { opacity: 0.45; }
  .opt { cursor: pointer; }
  .upd-row { align-items: flex-start; padding-top: 11px; padding-bottom: 11px; }
  .upd-ver { font-size: 13px; margin-left: 4px; }
  .upd-row .tag { margin-left: 6px; vertical-align: 1px; }
  .upd-acts { display: flex; flex-direction: column; gap: 6px; align-items: flex-end; flex-shrink: 0; }

  /* Preferences */
  .linked { display: flex; flex-shrink: 0; border-radius: 8px; overflow: hidden; }
  .linked .btn { border-radius: 0; }
  .linked .btn + .btn { box-shadow: inset 1px 0 rgba(0,0,0,0.25); }
  .linked .btn.on { background: var(--accent-bg); color: #fff; }
  .theme-editor { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px 22px; }
  .theme-col { display: flex; flex-direction: column; gap: 7px; }
  .swatch-row { display: flex; align-items: center; gap: 10px; font-size: 13.5px; cursor: pointer; }
  .swatch { width: 30px; height: 20px; padding: 0; border: none; border-radius: 6px; background: none; cursor: pointer;
            box-shadow: 0 0 0 1px rgba(var(--fg-rgb),0.2); }
  .swatch::-webkit-color-swatch { border: none; border-radius: 6px; }
  .swatch::-webkit-color-swatch-wrapper { padding: 0; }
  .icon-grid { display: flex; flex-wrap: wrap; gap: 8px; }
  .icon-card { display: flex; flex-direction: column; align-items: center; gap: 6px; width: 92px; padding: 9px 6px; border-radius: 10px;
               border: none; background: var(--btn-bg); color: var(--fg); cursor: pointer;
               transition: background-color .12s, box-shadow .12s; }
  .icon-card:hover { background: var(--btn-hover); }
  .icon-card.sel { box-shadow: inset 0 0 0 2px var(--accent-bg); background: rgba(var(--accent-rgb), 0.16); }
  .icon-card:disabled { opacity: 0.6; cursor: default; }
  .icon-thumb { height: 22px; width: auto; border-radius: 4px; background: #2b2b2b; }
  .icon-thumb.placeholder { display: flex; align-items: center; justify-content: center; width: 66px; height: 22px; font-size: 12px; color: var(--dim); letter-spacing: 1px; }
  .icon-card-label { font-size: 12px; text-align: center; line-height: 1.2; }
  .theme-picks { display: flex; gap: 12px; flex-wrap: wrap; }
  .theme-pick { display: flex; flex-direction: column; align-items: center; gap: 7px; padding: 0; border: none;
                background: none; color: var(--fg); cursor: pointer; }
  .theme-prev { position: relative; width: 116px; height: 72px; border-radius: 10px; overflow: hidden;
                box-shadow: 0 0 0 1px var(--border); transition: box-shadow 160ms ease; }
  .theme-pick:hover .theme-prev { box-shadow: 0 0 0 2px var(--btn-hover); }
  .theme-pick.sel .theme-prev { box-shadow: 0 0 0 3px var(--accent-bg); }
  .tp-side { position: absolute; left: 0; top: 0; bottom: 0; width: 30px; filter: brightness(1.15); }
  .tp-card { position: absolute; left: 40px; right: 10px; top: 14px; height: 22px; border-radius: 5px;
             box-shadow: 0 0 0 1px rgba(127,127,127,0.18); }
  .tp-accent { position: absolute; left: 40px; top: 46px; width: 36px; height: 12px; border-radius: 6px; background: var(--accent-bg); }
  .theme-label { font-size: 13px; font-weight: 600; }
  .theme-pick.sel .theme-label { color: var(--accent); }
  .accents { display: flex; gap: 8px; flex-shrink: 0; }
  .accent-pick { width: 26px; height: 26px; padding: 0; border: none; border-radius: 50%; background: var(--c);
                 cursor: pointer; transition: transform 160ms var(--ease), box-shadow 160ms ease; }
  .accent-pick:hover { transform: scale(1.12); }
  .accent-pick.sel { box-shadow: 0 0 0 2px var(--window-bg), 0 0 0 4px var(--c); }
  .piece { min-height: 44px; }
  .check-row { display: flex; align-items: center; gap: 9px; font-size: 14px; cursor: pointer; }
  .uninstall { background: rgba(192, 28, 40, 0.1); }
</style>
