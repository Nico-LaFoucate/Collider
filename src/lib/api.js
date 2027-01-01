// lib/api.js
//
// The frontend's single boundary to the Rust core. Every invoke() lives here so
// the UI never calls Tauri directly — mirrors the engine/cockpit discipline.
// Each function maps 1:1 to a #[tauri::command] in src-tauri/src/commands.rs.

import { invoke, Channel } from "@tauri-apps/api/core";

/** The prefix the UI should work in: the user's saved choice, else the ENGINE's default.
 *  Returns { prefix, valid, saved, home }. `valid:false` => nothing usable there yet, so the
 *  UI offers first-run setup instead of rendering an empty library. Never hardcode a prefix
 *  path in the frontend — the engine owns the default. */
export async function workingPrefix() {
  return await invoke("working_prefix");
}

// --- prefix registry -------------------------------------------------------------------
// Collider is multi-prefix by design (kickoff brief: "prefix registry"; README: run multiple
// Adobe versions side by side). Prefixes carry user-chosen NAMES — the path is a poor label
// when they're differently-named holdovers. The selected path is passed explicitly on every
// engine call, so Neutron's own DEFAULT_PREFIX never applies here.

/** The registry, re-validated. Returns { prefixes: [{name, path, valid, selected, apps}] }. */
export async function listPrefixes() {
  return await invoke("list_prefixes");
}

/** Prefixes on disk that aren't registered yet: { found: [{name, path}] }. */
export async function discoverPrefixes() {
  return await invoke("discover_prefixes");
}

/** The path to install into for a folder typed under "Install into": "~/x" comes back absolute, and a
 *  registered prefix as it is registered. Rejects with the reason when it is not a full path. */
export async function installTarget(path) {
  return await invoke("install_target", { path });
}

/** Register a prefix. Resolves with its path as registered: a typed "~/x" comes back absolute. */
export async function addPrefix(path, name = null) {
  return await invoke("add_prefix", { path, name });
}

export async function removePrefix(path) {
  return await invoke("remove_prefix", { path });
}

export async function renamePrefix(path, name) {
  return await invoke("rename_prefix", { path, name });
}

export async function selectPrefix(path) {
  return await invoke("select_prefix", { path });
}

/** Make a prefix Neutron-ready. Minutes-long (wineboot is the bulk), so it STREAMS progress:
 *  onEvent receives {event:"progress", stage, pct, msg} lines, then the terminal
 *  {event:"result", ...}. Cannot create a prefix from nothing — that's Mud Hut's job. */
export async function provisionPrefix(path, onEvent) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("provision_prefix", { path, onEvent: channel });
}

/** Where `neutron prefix create` would make a new prefix for other programs: {prefix} (the CLI picks it). */
export async function programsPrefixTarget() {
  return await invoke("programs_prefix_target");
}

/** A new, empty prefix for other Windows programs (`neutron prefix create`), registered and selected when it is
 *  made. Streams provisioning's progress events to onEvent; resolves with the result ({prefix, ...}). */
export async function createProgramsPrefix(onEvent) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("create_programs_prefix", { onEvent: channel });
}

/** Wine configuration ("winecfg") or the registry editor ("regedit") in a prefix, started by the CLI. */
export async function openPrefixTool(prefix, tool) {
  return await invoke("open_prefix_tool", { prefix, tool });
}

/** Forget a prefix whose folder is missing, here and in Neutron's own list. Resolves with false when only Collider's list
 *  changed (the folder is there, or an older Neutron). Rejects with the CLI's reason; then nothing changed. */
export async function forgetMissingPrefix(path) {
  return await invoke("forget_missing_prefix", { path });
}

/** Move a prefix to the trash (`neutron prefix remove`) and forget it here. Rejects with the CLI's reason. */
export async function trashPrefix(path) {
  return await invoke("trash_prefix", { path });
}

/** Resolve a prefix's paths. Returns the prefix info object (documents_real, etc). */
export async function prefixInfo(prefix) {
  return await invoke("prefix_info", { prefix });
}

/** Health check. Pass a prefix for prefix-specific checks, or omit for system-only. */
export async function doctor(prefix = null) {
  return await invoke("doctor", { prefix });
}

/** Plugins tab: `neutron plugins list` for a prefix -- {extensions, uxp, shared, vst3, programs, apps}, and
 *  `items` (each one with the id pluginsRemove takes) from a CLI that can remove them. */
export async function pluginsList(prefix) {
  return await invoke("plugins_list", { prefix });
}

/** Plugins tab: the folders each kind of plugin goes into -- {folders: {key: path}}. */
export async function pluginsFolders(prefix) {
  return await invoke("plugins_folders", { prefix });
}

/** Install plugin files/folders/.zxp/vendor installers; resolves to {ok, installed: [per-file], note}.
 *  `app` names the app a script (.jsx/.jsxbin) is for. Waits for a vendor installer to finish. */
export async function pluginsInstall(prefix, files, app = null) {
  return await invoke("plugins_install", { prefix, files, app });
}

/** Remove one plugin or vendor's program (`neutron plugins remove`): `id` from the `items` of pluginsList. Resolves
 *  to the CLI's answer, a refusal too ({ok: false, reason, installed_by?, running?}). `dryRun`: the same checks, and
 *  nothing changes ({ok, dry_run, action: "trash" | "uninstall", ...}). Waits for an uninstaller to finish. */
export async function pluginsRemove(prefix, id, dryRun = false) {
  return await invoke("plugins_remove", { prefix, id, dryRun });
}

/** Show a folder inside a prefix in the file manager (created first if it does not exist yet). */
/** All apps tab: run a program's installer (.exe/.msi) in the prefix; resolves to {ok, programs, note} once the
 *  installer has finished. The programs then come back from listApps() as `programs`. */
export async function programsInstall(prefix, file) {
  return await invoke("programs_install", { prefix, file });
}

/** All apps tab: add Microsoft .NET Framework 4.8 to the prefix (offered when a program's `needs_dotnet` is "4.8" and
 *  listApps()'s `dotnet48` is false). Resolves to {ok, status} after a few minutes. */
export async function programsDotnet(prefix) {
  return await invoke("programs_dotnet", { prefix });
}

export async function openPrefixFolder(path) {
  return await invoke("open_prefix_folder", { path });
}

/** Everything a bug report needs, as text ready to paste (`neutron report`), with the user's
 *  personal details already replaced by the CLI. Pass the selected prefix, or omit for all. */
export async function report(prefix = null) {
  return await invoke("report", { prefix });
}

/** Font verdict for a prefix (`neutron fonts check`): {status: good|warn|bad, summary, checks,
 *  repair, apps_running}. Read-only and fast; the engine never starts wine for it. */
export async function fontsCheck(prefix) {
  return await invoke("fonts_check", { prefix });
}

/** Repair a prefix's fonts (`neutron fonts repair`): {ok, before, steps, after}. Throws with the
 *  engine's reason when an Adobe app is running in the prefix or the runtime would re-stamp it. */
export async function fontsRepair(prefix) {
  return await invoke("fonts_repair", { prefix });
}

/** Close everything that runs in `prefix` (`neutron teardown`): {ok, killed, already_clean?}, or {ok: false, reason,
 *  still_alive?} when an app stayed open (it may be asking to save) or a setup runs there. Nothing is forced. */
export async function closePrefix(prefix) {
  return await invoke("close_prefix", { prefix });
}

/** Apply the DS.DisableDirectXDisplay fix. Idempotent. Throws on exit 3 (Premiere running). */
export async function applyDisplayFix(prefix) {
  return await invoke("apply_display_fix", { prefix });
}

// --- Generic per-app surface (multi-app widgets) -------------------------------
//
// Every session call carries BOTH the app id and the prefix: a session is one app in one prefix.
// (2026-09-18: it was keyed by app id alone, so Premiere 2025 and Premiere 2026 shared a slot and
// one card polled, and force-quit, the other prefix's process.) The old prefix-less
// launchPremiere/isPremiereAlive/cleanExit/forceQuit/currentStep wrappers are gone with it.

/** The app catalog + install status for a prefix.
 *  Returns { apps: [ { id, name, accent, export, installed, exe }, ... ], programs: [ same, kind: "program" ] }.
 *  A program's id (`program-<id>`) launches and closes through the same commands as an app's. */
export async function listApps(prefix) {
  return await invoke("list_apps", { prefix });
}

/** Launch an app by id. Returns a LaunchStep ({step, detail}). */
export async function launchApp(appId, prefix, project = null) {
  return await invoke("launch_app", { appId, prefix, project });
}

/** Poll whether app `appId` in `prefix` is still running. Called on a timer while Running. */
export async function isAppAlive(appId, prefix) {
  return await invoke("is_app_alive", { appId, prefix });
}

/** Adopt an app that is already running — started from the application menu, or left over from a
 *  previous Collider run. Without this the card would show "Launch" and clicking it would start a
 *  SECOND copy. `neutron apps` reports running/pid per app; this hands that pid to the session so
 *  force-quit and clean-exit work exactly as for an app Collider launched itself. */
export async function adoptApp(appId, prefix, pid) {
  return await invoke("adopt_app", { appId, prefix, pid });
}

/** "Launch with log…": launch an app with its output streamed until it closes (`neutron launch --console`,
 *  `--debug <channels>` when given). onEvent receives {event:"launched", pid, winedebug, ...} once it started,
 *  {event:"output", lines:[...]} batches, {event:"note", msg}; resolves with the terminal
 *  {event:"result", exited, exit_code} when the app has closed. Nothing is written to disk. */
export async function launchAppWithLog(appId, prefix, channels, onEvent) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("launch_app_with_log", { appId, prefix, channels: channels || null, onEvent: channel });
}

/** Write text to a file the user chose in the save dialog. */
export async function saveTextFile(path, text) {
  return await invoke("save_text_file", { path, text });
}

/** Auto-detected clean exit for `appId` in `prefix` (user closed it). Resets to idle. */
export async function cleanExitApp(appId, prefix) {
  return await invoke("clean_exit_app", { appId, prefix });
}

/** Manual force-quit for a hung `appId` in `prefix`. */
export async function forceQuitApp(appId, prefix) {
  return await invoke("force_quit_app", { appId, prefix });
}

/** Poll the current launch step for `appId` in `prefix`. */
export async function currentStepApp(appId, prefix) {
  return await invoke("current_step_app", { appId, prefix });
}

/** Read persisted settings (Preferences). Returns the full Settings object, incl.
 *  scale_mode/scale_value, theme/custom_colors and button_icon_set. */
export async function getSettings() {
  return await invoke("get_settings");
}

/** The folder the settings live in, as the Preferences page shows it ("~/.config/collider"), or
 *  null without HOME. Follows XDG_CONFIG_HOME, so it is not always ~/.config. */
export async function settingsLocation() {
  return await invoke("settings_location");
}

/** Persist settings from the Preferences tab. `settings` is merged onto the stored settings:
 *  a field left out keeps its stored value, and `prefixes`/`selected_prefix` are ignored (the
 *  Prefixes tab owns the registry). */
export async function setSettings(settings) {
  return await invoke("set_settings", { settings });
}

/** Built-in decoration themes for the Appearance panel.
 *  Returns [{ id, label, colors: { "<ColorKey>": "R G B", ... } }, ...]. */
export async function getThemePresets() {
  return await invoke("get_theme_presets");
}

/** Caption-button icon sets for the Appearance panel. Returns [{ id, label }, ...]
 *  ("none" = default glyphs; bundled sets; "custom" only if the user imported one). */
export async function getIconSets() {
  return await invoke("get_icon_sets");
}

/** Import a custom caption-icon set from a folder (close/min/max/restore .png/.ico/...).
 *  Returns the number of buttons imported. Caller then sets button_icon_set = "custom". */
export async function importIconSet(dir) {
  return await invoke("import_icon_set", { dir });
}

/** The desktop's display scale as the engine sees it (`neutron display`):
 *  { scale, output, source, dpi, windows_step, warning }. Throws if the CLI could not tell. */
export async function detectScale() {
  return await invoke("detect_scale");
}

// --- Neutron itself -------------------------------------------------------------

/** Every piece's version: { cli, neutron_wine, mudhut, collider, ... }. `cli: null` means the
 *  Neutron CLI is not installed yet. */
export async function versions() {
  return await invoke("versions");
}

/** `neutron setup` (update=false) or `neutron update` (update=true), streaming progress events
 *  to `onEvent` like provisioning. Resolves with the result; rejects with what failed. */
export async function neutronSetup(update, onEvent, installPrereqs = false) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("neutron_setup", { update, installPrereqs, onEvent: channel });
}

/** The AppImage this Collider runs from, or null when it isn't one. */
export async function appimagePath() {
  return await invoke("appimage_path");
}

/** What an uninstall would touch: { prefixes: [every prefix Neutron knows], ... }. Removes nothing. */
export async function neutronUninstallPlan() {
  return await invoke("neutron_uninstall_plan");
}

/** `neutron uninstall`, after moving `trashPrefixes` (the paths the user was shown) to the trash. Resolves with
 *  { ok, removed, failed, prefixes_not_removed, prefixes_trashed }; `ok:false` when `failed` stayed behind. */
export async function neutronUninstall(trashPrefixes = []) {
  return await invoke("neutron_uninstall", { trashPrefixes });
}

// --- Mud Hut installer: app catalog + streaming install ------------------------

/** The installable-app catalog (`mudhut apps`). Returns { apps: [ { id, name, sap,
 *  present, dir } ] }. Pass a `source` dir to also mark what's present there. */
export async function mudhutApps(source = null) {
  return await invoke("mudhut_apps", { source });
}

/** Install an app via Mud Hut, streaming progress. `onEvent(ev)` receives each
 *  event live: { event:"progress", stage, pct, msg } / { event:"note", msg } /
 *  the terminal { event:"result", ... }. Resolves with the terminal result (with `exit` when Mud
 *  Hut exited non-zero after it; `ok:false` is then a failure in Mud Hut's words), or rejects with
 *  the error message. `version` picks a yearly version (`--version MAJOR`; without it the newest), `speechPacks`
 *  adds all 16 Speech to Text languages, `noSpeechPack` leaves out the English one that Premiere Pro comes with
 *  (never both), `removePrevious` is the one older version to
 *  remove once this one is installed (the result's `removed_previous` says what happened to it). `dryRun` only asks for the
 *  plan: the build, and the `versions` Adobe offers. */
export async function installApp({ app, method, prefix, source = null, version = null,
                                   speechPacks = false, noSpeechPack = false, removePrevious = null, dryRun = false, onEvent }) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("install_app", { app, method, prefix, source, version, speechPacks, noSpeechPack,
                                       removePrevious, dryRun, onEvent: channel });
}

// --- Adobe app updates (Mud Hut) -----------------------------------------------

/** What Adobe app updates exist in `prefixes` (`mudhut check-updates`). Mud Hut's result verbatim
 *  plus `supported`: `{supported:false, reason:"too-old"|"missing"}` when Mud Hut cannot check.
 *  `maxAge` ("24h") lets Mud Hut's cache decide whether Adobe is contacted; `refresh` fetches now;
 *  `offline` never contacts Adobe (installed versions and update state are still re-read). */
export async function checkAdobeUpdates(prefixes, { maxAge = null, refresh = false, offline = false } = {}) {
  return await invoke("check_adobe_updates", { prefixes, maxAge, refresh, offline });
}

/** Update apps in one prefix (`mudhut update`), streaming every event to `onEvent`: progress
 *  ({app, stage, pct, msg}), note, app_result ({app, ok, from, to} or {app, ok:false, state,
 *  message, log}). Resolves with Mud Hut's terminal object as data whatever happened: the result
 *  ({ok, prefix, apps}, `exit` when non-zero) or the error ({event:"error", ok:false, code, exit,
 *  message, apps_running, prefix_changed}). Rejects only when Mud Hut could not run or said nothing. */
export async function updateAdobeApps({ prefix, apps, to = null, noSnapshot = false, onEvent }) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("update_adobe_apps", { prefix, apps, to, noSnapshot, onEvent: channel });
}

/** "Go back to …" in an app's menu: put back the copy `snapshot` Mud Hut kept before an update (`mudhut rollback`), streaming
 *  progress ({stage, pct, msg}) to `onEvent`. Resolves with Mud Hut's terminal object as data: the result ({ok, from, to,
 *  notes}) or the error ({ok:false, code, exit, message, apps_running, prefix_changed}). Rejects only when Mud Hut could not
 *  run or said nothing. */
export async function rollbackAdobeApp({ prefix, app, snapshot, onEvent }) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("rollback_adobe_app", { prefix, app, snapshot, onEvent: channel });
}

/** "Remove…" in an app's menu: remove one Adobe app from `prefix` with Adobe's own uninstaller
 *  (`mudhut remove`), streaming progress ({stage, pct, msg}) and note events to `onEvent`. `dryRun`:
 *  only what Mud Hut would remove ({ok, dry_run, would_remove:{version, year, dir}, settings_kept}),
 *  nothing changes. `version`: the card's year, when more than one version is installed. Resolves
 *  with Mud Hut's terminal object as data: the result ({ok, removed:[{version, year, left_in_place}],
 *  settings_kept, provisioned}) or the error ({ok:false, code, exit, message, apps_running,
 *  prefix_changed}). Rejects only when Mud Hut could not run or said nothing. */
export async function removeAdobeApp({ app, prefix, version = null, dryRun = false, onEvent }) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("remove_adobe_app", { app, prefix, version, dryRun, onEvent: channel });
}

/** Whether the installed Mud Hut has `speech-packs` (the language packs of an installed Premiere Pro or Media Encoder). */
export async function speechPacksSupported() {
  return await invoke("speech_packs_supported");
}

/** `mudhut speech-packs` for one app in `prefix`. `action`: "list" (reads; `langs` empty), "add" or "remove". `version`: the
 *  year or build, when more than one is installed. Streams progress events to `onEvent`; `waiting` names the apps to close.
 *  Resolves with Mud Hut's terminal object as data: list ({ok, apps:[{app, name, version, year, packs:[{lang, name,
 *  state:"installed"|"available"|"unrecorded", download_bytes, installed_bytes}], packs_complete}], copied_without_record}),
 *  add ({ok, added, already_installed, provisioned}), remove ({ok, removed, provisioned}), or the error ({ok:false, code, exit,
 *  message, prefix_changed}). Rejects only when Mud Hut could not run or said nothing. */
export async function speechPacks({ action, langs = [], prefix, app, version = null, onEvent }) {
  const channel = new Channel();
  channel.onmessage = (ev) => onEvent?.(ev);
  return await invoke("speech_packs", { action, langs, prefix, app, version, onEvent: channel });
}

/** Open a link (https: or mailto:) in the desktop's browser or mail app. Goes through Rust so the
 *  browser gets an activation token from this window and comes to the front (Collider#3). */
// A folder chosen in GTK's folder dialog, or null when cancelled. Not the dialog plugin's open(): see
// src-tauri/src/core/folder_picker.rs (a typed path got an extra letter from GTK's inline completion).
export async function chooseFolder(title) {
  return await invoke("choose_folder", { title });
}

export async function openLink(url) {
  return await invoke("open_link", { url });
}
