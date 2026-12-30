// lib/updates.svelte.js
//
// One store for Adobe app updates, shared by every view that shows them (app cards, the Apps
// header, the Mud Hut "Update installed apps" view, the Prefixes tab, Preferences), so the state is
// the same wherever the user looks.
//
// Collider is the GUI for Mud Hut here and never the authority: whether an update exists, whether
// it can run now and how it is applied are all Mud Hut's answers
// (`mudhut check-updates`, `mudhut update`). Collider decides only WHEN to ask and WHAT the user
// clicked, and shows Mud Hut's sentences as Mud Hut wrote them.
//
// Rows are keyed per (prefix, app id), never by app id alone: two prefixes can hold the same app
// (the 2026-09-18 session bug class). Outcomes go one level further, per (prefix, app id, year): two
// yearly versions of one app sit side by side in a prefix, and one run can update both.

import { checkAdobeUpdates, updateAdobeApps, rollbackAdobeApp, installApp, speechPacks, speechPacksSupported } from "$lib/api.js";
import { ukey, ykey, majorOf, outcomeMajor, outcomeFor as pickOutcome, pickRow, outcomeFromAppResult, outcomeFromTerminal, outcomeFromRollback,
         outcomeFromInstall, speechFromInstall, speechFromUpdate, nextProgress, progressNote, isTechnical, joinNames, targetLabel, activeUpdate, waitSentence, newestBuilds } from "$lib/updates-logic.js";
import { speechOutcome } from "$lib/speech-packs.js";
import { t } from "$lib/i18n";

export const upd = $state({
  supported: true,     // false: Mud Hut cannot check (unsupported says why)
  unsupported: null,   // "too-old" | "missing"
  checking: false,     // a check is running (any kind)
  refreshing: false,   // a "Check now" is running
  // The last check that was allowed to contact Adobe: { checked_at, online, feed_error,
  // from_cache, verified_list }. Offline reads never replace it.
  lastNetwork: null,
  // When Mud Hut last got Adobe's product list, for "Last checked": its `feed.fetched_at`, which
  // every check reports (an offline read too: it is the time of the list it answered from).
  lastReachedAt: null,
  failed: null,        // a check that failed outright: its message (shown quietly, never as the Apps banner)
  prefixes: {},        // prefix -> Mud Hut's prefix object { ok, apps_running, update_in_progress, last_update, apps }
  jobs: {},            // prefix -> a job THIS Collider started (see runUpdate/runYearlyInstall)
  outcomes: {},        // ykey(prefix, id, major) -> how this Collider's last run for that install ended;
                       // ukey(prefix, id) when Mud Hut did not say which install (applies to every year)
  speech: false,       // Mud Hut has `speech-packs` (checkSpeechSupport); false hides everything about them
  details: [],         // Mud Hut's technical texts of this session, for "Copy details" (detailsText)
  speechNotes: {},     // keys as in outcomes -> what to say about that install's language packs (speechNoteView)
});

// The page tells the store what to re-read when a prefix's apps changed (an update finished).
let hooks = { prefixChanged: (_prefix) => {} };
export function setUpdateHooks(h) { hooks = { ...hooks, ...h }; }

// --- the check -------------------------------------------------------------------------------

let inflight = null;

/**
 * Ask Mud Hut what can be updated in `prefixes` (the registered, valid ones, passed explicitly).
 * - default: a timer tick; `--max-age 24h`, so Mud Hut's cache decides whether Adobe is contacted
 * - refresh: "Check now" (`--refresh`)
 * - offline: a local read (`--offline`): installed versions, running apps and update state are
 *   re-read from the prefixes, Adobe is not contacted
 * - partial: merge these prefixes' answers instead of replacing the whole map (following one prefix)
 * - skipIfBusy: a timer tick does nothing while another check runs; a click waits for it
 */
export async function check(prefixes, { refresh = false, offline = false, partial = false, skipIfBusy = false } = {}) {
  if (!upd.supported || !prefixes?.length) return;
  while (inflight) {
    if (skipIfBusy) return;
    try { await inflight; } catch (_) {}
  }
  inflight = runCheck(prefixes, { refresh, offline, partial });
  try { await inflight; } finally { inflight = null; }
}

async function runCheck(prefixes, { refresh, offline, partial }) {
  upd.checking = true;
  if (refresh) upd.refreshing = true;
  try {
    const r = await checkAdobeUpdates(prefixes, { maxAge: offline ? null : "24h", refresh, offline });
    if (r?.supported === false) {
      upd.supported = false;
      upd.unsupported = r.reason ?? "too-old";
      stopUpdateChecks();
      return;
    }
    upd.failed = null;
    if (!offline) {
      upd.lastNetwork = {
        checked_at: r.checked_at ?? null, online: r.online !== false, feed_error: r.feed_error ?? null,
        from_cache: !!r.from_cache, verified_list: r.verified_list ?? null,
      };
    }
    // "Last checked" = when Adobe's list was fetched: Mud Hut's `feed.fetched_at`, never its
    // `checked_at`, which is the time of this run (on a cached tick, not when Adobe was asked).
    // A Mud Hut without `feed` falls back to `checked_at` of a check that reached Adobe.
    const reached = r.feed ? r.feed.fetched_at
      : (!offline && r.online !== false ? r.checked_at : null);
    if (reached && !(Date.parse(upd.lastReachedAt) > Date.parse(reached))) upd.lastReachedAt = reached;
    const before = upd.prefixes;
    const next = partial ? { ...before } : {};
    for (const p of r.prefixes ?? []) next[p.prefix] = newestBuilds(p);
    upd.prefixes = next;
    noticeFinished(before, next);
    syncFollowing();
  } catch (e) {
    upd.failed = String(e);
  } finally {
    upd.checking = false;
    if (refresh) upd.refreshing = false;
  }
}

// An update this Collider did not start (one left running when Collider was closed) finished:
// its outcome comes from Mud Hut's `last_update`, and the page re-reads that prefix's apps.
function noticeFinished(before, next) {
  for (const [prefix, old] of Object.entries(before)) {
    if (!old?.update_in_progress) continue;
    const now = next[prefix];
    if (now === undefined || now.update_in_progress) continue;
    if (!upd.jobs[prefix]) hooks.prefixChanged(prefix);
  }
}

// --- following an update this Collider did not start -----------------------------------------

let followTimer = null;
let followed = [];

/** Prefixes with an update in progress that this Collider is not running itself. */
export function followedPrefixes() {
  return Object.entries(upd.prefixes)
    .filter(([p, s]) => s?.update_in_progress && !upd.jobs[p])
    .map(([p]) => p);
}

// While one runs, re-read just those prefixes every 10 s (offline: Adobe is not contacted).
function syncFollowing() {
  followed = followedPrefixes();
  if (followed.length && !followTimer) {
    followTimer = setInterval(() => {
      if (followed.length) check(followed, { offline: true, partial: true, skipIfBusy: true });
    }, 10_000);
  } else if (!followed.length && followTimer) {
    clearInterval(followTimer);
    followTimer = null;
  }
}

// --- the schedule ----------------------------------------------------------------------------

let firstTimer = null, tickTimer = null;

/**
 * Start the checks for this Collider run: a local read right away (badges, and an update left
 * running by a previous Collider shows at once), the first check that may contact Adobe about
 * 45 s after startup, then a tick every 30 minutes. Each tick passes `--max-age 24h`, so Adobe is
 * contacted at most about once a day and a laptop that slept through the day checks on its next
 * tick. Only while Collider is open (DECISIONS C70); `enabled()` is read on every tick, so turning
 * the setting off takes effect without a restart.
 */
export function startUpdateChecks(getPrefixes, enabled) {
  stopUpdateChecks();
  check(getPrefixes(), { offline: true });
  const tick = () => { if (enabled()) check(getPrefixes(), { skipIfBusy: true }); };
  firstTimer = setTimeout(tick, 45_000);
  tickTimer = setInterval(tick, 30 * 60_000);
}

export function stopUpdateChecks() {
  clearTimeout(firstTimer);
  clearInterval(tickTimer);
  firstTimer = tickTimer = null;
}

/** "Check now": contact Adobe now, for every registered prefix. */
export function checkNow(prefixes) {
  return check(prefixes, { refresh: true });
}

/** This Collider's outcome for app `id` in `prefix`, for `row`'s install when given (see outcomeFor). */
export const outcomeFor = (prefix, id, row) => pickOutcome(upd.outcomes, prefix, id, row, upd.prefixes[prefix]?.apps ?? []);

/** The row Mud Hut reported for `id` in `prefix` (for `card`'s own year when given), or undefined. */
export function rowFor(prefix, id, card) {
  return pickRow(upd.prefixes[prefix]?.apps, { ...card, id });
}

// --- running an update -----------------------------------------------------------------------

/** True while this Collider runs any Adobe update or yearly install (Neutron's own update waits). */
export const anyJob = () => Object.keys(upd.jobs).length > 0;

function track(prefix, ev) {
  const j = upd.jobs[prefix];
  if (!j) return;
  if (ev.app) j.app = ev.app;
  if (ev.event === "progress") {
    Object.assign(j, nextProgress(j, ev));
    j.bytes = typeof ev.bytes_total === "number" ? ev : null;   // only while a download runs
  } else if (ev.event === "note" && ev.msg) {
    j.msg = progressNote(j.msg, ev.msg, t);
    if (isTechnical(ev.msg)) noteDetail(ev.msg);
  } else if (ev.event === "prefix_lock") {
    j.locked = ev.held === true;   // Mud Hut 0.3.6+: false while it downloads, true once it changes the prefix
  } else if (ev.event === "app_result" && ev.app) {
    record(prefix, ev.app, outcomeFromAppResult(ev));
  }
}

// The target label the user saw goes on a success, so the card can say "Updated to 26.5.2": the label
// of the build Mud Hut reports it went to, from the rows the user saw (each year has its own), else
// the label passed for the app.
let shown = {};
function labelOf(prefix, id, build) {
  if (!build) return null;
  for (const r of upd.prefixes[prefix]?.apps ?? []) {
    if (r?.id !== id) continue;
    if (r.update?.to === build) return targetLabel(r.update);
  }
  return null;
}
// `major`: the year the run was for (`--to`), for an outcome Mud Hut gave without versions.
function record(prefix, id, o, major = null) {
  if (o.state === "updated" && !o.toLabel) o.toLabel = labelOf(prefix, id, o.to) ?? shown[ukey(prefix, id)] ?? null;
  const m = outcomeMajor(o) ?? major;
  upd.outcomes[m ? ykey(prefix, id, m) : ukey(prefix, id)] = o;
}
// A new run for `id` clears what the last one said: for the year it targets (`major`), or every year.
function clearOutcomes(prefix, id, major = null, maps = [upd.outcomes, upd.speechNotes]) {
  const base = ukey(prefix, id);
  for (const map of maps) {
    for (const k of Object.keys(map)) {
      if (k === base || (major ? k === ykey(prefix, id, major) : k.startsWith(`${base}\u0000`))) delete map[k];
    }
  }
}

// --- Speech to Text language packs -------------------------------------------------------------

/** Ask whether the installed Mud Hut has `speech-packs`: at startup, and after Neutron was updated. */
export async function checkSpeechSupport() {
  try { upd.speech = (await speechPacksSupported()) === true; } catch (_) { upd.speech = false; }
}

/** Keep a technical text for "Copy details": the last 20, a repeated one once. */
function noteDetail(text) {
  if (text && !upd.details.includes(text)) upd.details = [...upd.details, String(text)].slice(-20);
}
const packReason = (r) => noteDetail(r?.speech_packs?.reason ? `Speech to Text pack left out (${r.speech_packs.reason_code ?? "no code"}): ${r.speech_packs.reason}` : null);

function noteSpeech(prefix, id, note, build = note?.version) {
  if (!note) return;
  // A build ("27.0.0.40") names its year; a bare year or nothing does not, and then the note is about the app.
  const m = /^\d+\./.test(String(build ?? "")) ? majorOf(String(build)) : null;
  upd.speechNotes[m ? ykey(prefix, id, m) : ukey(prefix, id)] = note;
}

/** What to say about the language packs of `row`'s install of app `id` in `prefix`, or undefined. */
export const speechNoteFor = (prefix, id, row) => pickOutcome(upd.speechNotes, prefix, id, row);

/**
 * `mudhut speech-packs add|remove`: the user clicked Add or Remove for these languages. A job on the prefix like an install
 * (the download leaves the apps usable; then Mud Hut waits until they are closed). Resolves with how it ended
 * (speechOutcome) and leaves that as the note on the app, for a user who closed the window meanwhile.
 *   build   the installed build, which names the year the note is about
 */
export async function runSpeechPacks({ prefix, action, app, name, version = null, build = version, langs, names }) {
  if (upd.jobs[prefix]) return { state: "refused", message: waitSentence(activeUpdate(upd.jobs[prefix]), upd.prefixes[prefix], t) };
  const label = t("Speech to Text ({languages}) for {name}", { languages: joinNames(names.map((x) => t(x)), t), name });
  upd.jobs[prefix] = { kind: action === "add" ? "install" : "remove", apps: [app], app, stage: "starting", pct: 0, msg: "", label,
                       locked: action === "add" ? null : true, langs: [...langs] };
  let o;
  try {
    const r = await speechPacks({ action, langs, prefix, app, version, onEvent: (ev) => track(prefix, ev) });
    if (r?.ok !== true) noteDetail(`Speech to Text ${action} (${r?.code ?? "no code"}): ${r?.message ?? "no message"}`);
    o = speechOutcome(r, { name, names, action }, t);
  } catch (e) {
    noteDetail(`Speech to Text ${action}: ${e}`);
    o = speechOutcome(null, { name, names, action }, t, e);
  } finally {
    delete upd.jobs[prefix];
  }
  for (const k of [ukey(prefix, app), ...(majorOf(build) ? [ykey(prefix, app, majorOf(build))] : [])]) delete upd.speechNotes[k];
  const state = o.state === "added" || o.state === "removed" ? o.state : "failed";
  noteSpeech(prefix, app, { state, action, app, name, label: name, version, langs: [...langs], names: [...names], message: o.message }, build);
  await check([prefix], { offline: true, partial: true });
  hooks.prefixChanged(prefix);
  return o;
}

/**
 * Run `mudhut update` for the apps the user confirmed in `prefix`. Progress, per-app outcomes and
 * the final answer land in the store; the dialog closes as soon as this starts. Afterwards the
 * prefix is re-read (installed versions changed) and the page reloads its apps.
 *   apps            ids the user confirmed (never "all")
 *   to              the exact build the user saw (one app)
 *   runs            [{ app, to }] when each app needs its own `--to` (another year of one is installed
 *                   and was not confirmed): one Mud Hut run after another, shown as one job
 *   noSnapshot      the Preferences backup setting is off
 *   labels          { id: target label } for the success pills
 */
export async function runUpdate({ prefix, apps, to = null, runs = null, noSnapshot = false, labels = {} }) {
  if (upd.jobs[prefix] || !apps?.length) return null;
  const todo = runs ? runs.map((x) => ({ apps: [x.app], to: x.to })) : [{ apps, to }];
  for (const x of todo) {
    for (const id of x.apps) {
      clearOutcomes(prefix, id, majorOf(x.to));   // `--to` updates only the install of that build's year
      shown[ukey(prefix, id)] = labels[id] ?? null;
    }
  }
  upd.jobs[prefix] = { kind: "update", apps: [...apps], app: apps[0], stage: "starting", pct: 0, msg: "", label: null, locked: null };
  let r = null;
  try {
    for (const [i, x] of todo.entries()) {
      upd.jobs[prefix].later = todo.length - 1 - i;   // Mud Hut runs only this Collider starts (the close question says so)
      r = await runOne(prefix, { ...x, noSnapshot });
    }
  } finally {
    delete upd.jobs[prefix];
  }
  await check([prefix], { offline: true, partial: true });
  hooks.prefixChanged(prefix);
  return r;
}

// One `mudhut update` of a job: its events, then its answer, into the store.
async function runOne(prefix, { apps, to, noSnapshot }) {
  const major = majorOf(to);
  Object.assign(upd.jobs[prefix], { app: apps[0], stage: "starting", pct: 0, msg: "", bytes: null });
  try {
    const r = await updateAdobeApps({ prefix, apps, to, noSnapshot, onEvent: (ev) => track(prefix, ev) });
    if (r) settle(prefix, apps, r, major);
    for (const x of Array.isArray(r?.without_speech_pack) ? r.without_speech_pack : []) {
      noteSpeech(prefix, x.app, speechFromUpdate(x, nameOf(prefix, x.app)), x.version);
    }
    return r;
  } catch (e) {
    // Mud Hut could not run, or stopped without a word: nothing it reported, so say only that.
    for (const id of apps) {
      if (!reported(prefix, id, major)) record(prefix, id, { state: "failed", message: String(e) }, major);
    }
    return null;
  }
}

/**
 * "Go back to …" (`mudhut rollback`), confirmed by the user: a job on the prefix like an update, which Mud Hut holds from the
 * start. How it ended is that install's outcome; Mud Hut's own texts go into "Copy details".
 *   snapshot  the kept copy, so the right yearly version goes back
 *   along     ids of the apps updated later, which go back first
 *   from, to  the builds, and `label` the version the user saw
 */
export async function runRollback({ prefix, app, snapshot, along = [], from = null, to = null, label = null }) {
  if (upd.jobs[prefix] || !snapshot) return null;
  const major = majorOf(from ?? to);
  clearOutcomes(prefix, app, major);
  delete upd.outcomes[ukey(prefix, app)];
  upd.jobs[prefix] = { kind: "rollback", apps: [...new Set([app, ...along])], app, stage: "rollback", pct: null, msg: "", label: null, locked: true };
  let o;
  try {
    const r = await rollbackAdobeApp({ prefix, app, snapshot, onEvent: (ev) => { if (ev.event === "progress") track(prefix, { ...ev, pct: null }); } });
    if (r?.ok !== true) noteDetail(`Going back with ${app} (${r?.code ?? "no code"}): ${r?.message ?? "no message"}`);
    o = outcomeFromRollback(r, { from, to, label });
  } catch (e) {
    noteDetail(`Going back with ${app}: ${e}`);
    o = outcomeFromRollback(null, { from, to, label });
  } finally {
    delete upd.jobs[prefix];
  }
  // Each app that went back too says so on its own card, and so does the one it stopped at.
  for (const x of o.others ?? []) {
    clearOutcomes(prefix, x.app, majorOf(x.to));
    delete upd.outcomes[ukey(prefix, x.app)];
    record(prefix, x.app, { state: "went-back", from: x.from, to: x.to, label: x.to_label ?? x.to });
  }
  if (o.failedApp && o.failedApp !== app) record(prefix, o.failedApp, { ...o, name: nameOf(prefix, app), from: null, to: null });
  record(prefix, app, o, major);
  await check([prefix], { offline: true, partial: true });
  hooks.prefixChanged(prefix);
  return o;
}

const nameOf = (prefix, id) => upd.prefixes[prefix]?.apps?.find((a) => a?.id === id)?.name ?? id;

// Apps the run did not report on one by one take their outcome from the terminal object: the
// result's `apps` entry when there is one, else the result or error as a whole.
function settle(prefix, apps, r, major) {
  const perApp = Array.isArray(r.apps) ? r.apps : [];
  for (const id of apps) {
    // Every per-app entry for this id (one per installed year), unless it was already announced.
    const entries = perApp.filter((a) => a && typeof a === "object" && (a.app === id || a.id === id));
    for (const entry of entries) {
      const o = outcomeFromAppResult(entry);
      const m = outcomeMajor(o) ?? major;
      if (!(m ? upd.outcomes[ykey(prefix, id, m)] : upd.outcomes[ukey(prefix, id)])) record(prefix, id, o, major);
    }
    if (!entries.length && !reported(prefix, id, major)) record(prefix, id, outcomeFromTerminal(r), major);
  }
}
// Did this run already report on `id`? A run for one year (`major`) only about that year: the other
// year's result from an earlier run does not count.
function reported(prefix, id, major) {
  if (upd.outcomes[ukey(prefix, id)]) return true;
  if (major) return !!upd.outcomes[ykey(prefix, id, major)];
  return Object.keys(upd.outcomes).some((k) => k.startsWith(`${ukey(prefix, id)}\u0000`));
}

/**
 * Install a new yearly version (`mudhut install APP --method download --version MAJOR`), which
 * holds the prefix like an update does, so it is a job of the same kind on the card.
 */
export async function runYearlyInstall({ prefix, app, name = app, version, label,
                                         removePrevious = null, speechPacks = false, noSpeechPack = false }) {
  if (upd.jobs[prefix]) return null;
  const major = majorOf(String(version));   // the new year's own row shows how its install went
  clearOutcomes(prefix, app, major);
  upd.jobs[prefix] = { kind: "install", apps: [app], app, stage: "starting", pct: 0, msg: "", label, locked: null };
  let r = null;
  try {
    r = await installApp({ app, method: "download", prefix, version, removePrevious, speechPacks, noSpeechPack,
                           onEvent: (ev) => track(prefix, ev) });
    // Installed: on the new year's own row. Not installed: there is no such row, so on the app.
    packReason(r);
    const { speech, ...o } = outcomeFromInstall(r, { label, name });
    noteSpeech(prefix, app, speech, major ? `${major}.` : null);
    upd.outcomes[o.state === "installed" && major ? ykey(prefix, app, major) : ukey(prefix, app)] = o;
  } catch (e) {
    upd.outcomes[ukey(prefix, app)] = { state: "failed", message: String(e) };
  } finally {
    delete upd.jobs[prefix];
  }
  await check([prefix], { offline: true, partial: true });
  hooks.prefixChanged(prefix);
  return r;
}

/**
 * An install started from the Mud Hut page (any method). It holds the prefix like an update does, so
 * it is a job on that prefix too: Provision, Remove, Launch and other updates there wait for it, and
 * Collider asks before it closes. The page shows its progress (`onEvent`) and how it ended: resolves
 * with Mud Hut's result, rejects with the reason.
 */
export async function runWizardInstall({ prefix, app, name, onEvent, ...choices }) {
  if (upd.jobs[prefix]) throw waitSentence(activeUpdate(upd.jobs[prefix]), upd.prefixes[prefix]);
  upd.jobs[prefix] = { kind: "install", apps: [app], app, stage: "starting", pct: 0, msg: "", label: name, locked: null };
  clearOutcomes(prefix, app, null, [upd.speechNotes]);
  try {
    const r = await installApp({ app, prefix, ...choices, onEvent: (ev) => { track(prefix, ev); onEvent?.(ev); } });
    packReason(r);
    noteSpeech(prefix, app, speechFromInstall(r, { label: name, name }));
    return r;
  } finally {
    delete upd.jobs[prefix];
    // Mud Hut's own "in progress" may have been read during the install: read it again.
    check([prefix], { offline: true, partial: true });
  }
}

/** The labels to show on success, from the rows the user confirmed. */
export function targetLabels(rows) {
  const out = {};
  for (const r of rows ?? []) out[r.id] = targetLabel(r.update);
  return out;
}

export { ukey, ykey };
