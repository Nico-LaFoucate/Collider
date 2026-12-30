import { t as defaultTranslate } from "./i18n/index.js";
// lib/updates-logic.js
//
// Pure helpers for the Adobe app updates UI: no Svelte runes and no Tauri, so `node --test` runs
// them (updates-logic.test.js). Everything here turns Mud Hut's answers into what a view shows; it
// decides nothing about updates itself. Mud Hut's own sentences (blocked_reason, message,
// apps_running) are shown as Mud Hut wrote them.

/** Store key for one app in one prefix. Never the app id alone: two prefixes can hold the same app. */
export const ukey = (prefix, id) => `${prefix}\u0000${id}`;
/** The key of one YEAR of an app in a prefix (`major` = "26" for 26.x): two installed years of one app
 *  each have their own update outcome. */
export const ykey = (prefix, id, major) => `${ukey(prefix, id)}\u0000${major}`;
/** A list key for one of Mud Hut's rows: one app can be installed in two yearly versions. */
export const rowKey = (row) => `${row?.id}\u0000${row?.installed?.dir ?? row?.installed?.year ?? ""}`;

/**
 * "up to 3.9 GB", "up to 187 MB"; null when Mud Hut gave no size. Decimal units, as Adobe and file
 * managers show them.
 *
 * For `update.download_bytes`, which is an UPPER BOUND: the whole build plus every dependency it
 * names, because Adobe's installer needs every package of the build in place (unchanged ones too).
 * Packages already on disk are reused, so the real download can be smaller, never larger. Rounded
 * UP so the figure never understates. `changed_bytes` (only what changed) is NOT a download size
 * and is never shown as one.
 */
export function upToSize(bytes, t = defaultTranslate) {
  if (typeof bytes !== "number" || !(bytes > 0)) return null;
  if (bytes > 1e9) return t("up to {n} GB", { n: trim(Math.ceil(bytes / 1e8) / 10) });
  if (bytes > 1e6) return t("up to {n} MB", { n: Math.ceil(bytes / 1e6) });
  return t("up to 1 MB");
}

/** A download's byte counts (Mud Hut's progress events carry bytes_done, bytes_total and, once
 *  measured, bytes_per_sec) -> "1.3 of 3.4 GB · 41 MB/s · 2 min left"; null when the event
 *  has none (an older Mud Hut, or a stage that is not a download). */
export function downloadDetail(ev, t = defaultTranslate) {
  const done = ev?.bytes_done, total = ev?.bytes_total, rate = ev?.bytes_per_sec;
  if (typeof done !== "number" || typeof total !== "number" || !(total > 0)) return null;
  const gb = total >= 1e9;
  const amount = (b) => (gb ? (b / 1e9).toFixed(1) : String(Math.round(b / 1e6)));
  const parts = [t("{a} of {b} {unit}", { a: amount(Math.min(done, total)), b: amount(total), unit: gb ? "GB" : "MB" })];
  if (typeof rate === "number" && rate > 0) {
    parts.push(`${rate >= 1e7 ? Math.round(rate / 1e6) : (rate / 1e6).toFixed(1)} MB/s`);
    const left = (total - done) / rate;
    if (left > 0) {
      const min = Math.ceil(left / 60);
      // Short enough for an app card (it showed "…less than a minut…" there).
      parts.push(left < 60 ? t("under 1 min left")
        : min < 60 ? t("{n} min left", { n: min })
        : t("{h} h{m} left", { h: Math.floor(min / 60), m: min % 60 ? ` ${min % 60} min` : "" }));
    }
  }
  return parts.join(" · ");
}
const trim = (n) => String(n).replace(/\.0$/, "");

/** "A", "A and B", "A, B and C". */
export function joinNames(names, t = defaultTranslate) {
  const n = (names ?? []).filter(Boolean);
  if (n.length <= 1) return n[0] ?? "";
  return t("{a} and {b}", { a: n.slice(0, -1).join(", "), b: n[n.length - 1] });
}

/** The installed version as Mud Hut reports it. */
export const installedLabel = (row) => row?.installed?.label ?? row?.installed?.version ?? "";
/** A target build as Mud Hut labels it. */
export const targetLabel = (t) => t?.label ?? t?.to ?? "";
/** The major number of a build ("27.0.0.40" -> "27"), for `mudhut install --version MAJOR`. */
export const majorOf = (build) => (typeof build === "string" && /^\d+/.test(build) ? build.match(/^\d+/)[0] : null);

/**
 * The row for one app card. Adobe installs yearly versions side by side; Neutron shows one card
 * per app, Mud Hut reports one row per installed year. Take the row of the card's own install (its
 * folder in the card's exe path, else its year), else the newest installed.
 */
export function pickRow(rows, card) {
  const same = (rows ?? []).filter((r) => r && r.id === card?.id);
  if (same.length <= 1) return same[0];
  const exe = String(card.exe ?? "").replace(/\\/g, "/").toLowerCase();
  const dir = (r) => String(r.installed?.dir ?? "").toLowerCase();
  return same.find((r) => dir(r) && exe.includes(`/${dir(r)}/`))
    ?? same.find((r) => r.installed?.year != null && String(r.installed.year) === String(card.version))
    ?? same.reduce((a, b) => (cmpBuild(b.installed?.version, a.installed?.version) > 0 ? b : a));
}
const cmpBuild = (x, y) => {
  const px = String(x ?? "").split(".").map(Number), py = String(y ?? "").split(".").map(Number);
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    const d = (px[i] || 0) - (py[i] || 0);
    if (d) return d;
  }
  return 0;
};

/** Is this app one of `list`? Mud Hut names running apps by display name and an update's apps by
 *  id, so both are accepted. */
export function listed(list, row) {
  return !!row && (list ?? []).some((x) => x === row.id || x === row.name);
}

/** The name Mud Hut gave an app id in this prefix (falls back to the id). */
export function nameIn(pstate, id) {
  return pstate?.apps?.find((a) => a.id === id || a.name === id)?.name ?? id;
}

/** Mud Hut's update stage tokens in words. An unknown token is shown as it is. */
const STAGE_KEYS = {
  starting: "Starting", preflight: "Checking", download: "Downloading", snapshot: "Backing up",
  apply: "Installing", provision: "Setting up", verify: "Checking the result", waiting: "Waiting for apps to close",
  rollback: "Putting the backup back", remove: "Removing the previous version",
  "speech-packs": "Adding Speech to Text",
};
export const stageLabel = (s, t = defaultTranslate) => (s ? (STAGE_KEYS[s] ? t(STAGE_KEYS[s]) : s) : null);

/**
 * What a job shows after one more progress event: { stage, pct, msg, speech }.
 *
 * The language packs of an install are a step of their own after "installed" (100 %). Adobe's installer runs a second time
 * for them and counts its own percentages from the start (stage "install", 25 to 90), so the bar would jump back. During
 * that step it shows no percentage (`pct` null: the moving bar), the step keeps its name, and after it the bar stays full.
 */
export function nextProgress(prev, ev) {
  const next = { stage: ev.stage || prev.stage, pct: typeof ev.pct === "number" ? ev.pct : prev.pct, msg: ev.msg || prev.msg,
                 speech: prev.speech ?? null };
  if (ev.stage === "speech-packs") {
    return next.pct === 100 ? { ...next, msg: prev.msg, speech: "done" } : { ...next, pct: null, speech: "running" };
  }
  if (next.speech === "running" && next.stage === "install") return { ...prev };
  if (next.speech) return { ...next, pct: 100, speech: "done" };
  return next;
}

/** The update running in a prefix: one this Collider started (`job`) first, else one Mud Hut
 *  reports (`update_in_progress`, e.g. left running when Collider was closed). */
export function activeUpdate(job, pstate) {
  if (job) {
    return { ours: true, kind: job.kind, apps: job.apps, app: job.app, stage: job.stage,
             pct: job.pct, msg: job.msg, label: job.label ?? null, bytes: job.bytes ?? null,
             locked: typeof job.locked === "boolean" ? job.locked : null };
  }
  const u = pstate?.update_in_progress;
  if (u) {
    const apps = u.apps ?? [];
    // Mud Hut 0.3.8+ records installs too (`command` "install", `label` "Animate": the app is not in
    // the prefix's list yet); older ones only record updates.
    return { ours: false, kind: u.command === "install" || u.command === "rollback" ? u.command : "update", apps, app: apps[0] ?? null,
             stage: u.stage ?? null, pct: typeof u.pct === "number" ? u.pct : null, msg: u.msg ?? null,
             startedAt: u.started_at ?? null, log: u.log ?? null, label: u.label ?? null,
             locked: typeof u.prefix_held === "boolean" ? u.prefix_held : null };
  }
  return null;
}

/** What the running job is called in a sentence: "Premiere Pro", or "Photoshop 2027" for an install. */
export function activeName(act, pstate) {
  if (!act) return "";
  return act.label ?? nameIn(pstate, act.app);
}

/** The sentence that locks Launch (and other updates) while a job runs in the prefix. */
export function waitSentence(act, pstate, t = defaultTranslate) {
  if (act.kind === "rollback") return t("Wait until {name} is back on its previous version.", { name: nameIn(pstate, act.apps?.[0] ?? act.app) });
  const what = t(act.kind === "install" ? "install" : act.kind === "remove" ? "removal" : "update");
  return t("Wait for the {name} {what} to finish.", { name: activeName(act, pstate), what });
}

/** One prefix of `mudhut check-updates`, with Adobe's newest build as every app's update. A Mud Hut up to 0.3.16 names the
 *  newest one Neutron had tested there and puts the newer one beside it (`newer_unverified`); a later one has only the
 *  newest. `exact`: an old Mud Hut left to itself would take the other build, so the run must name this one. */
export function newestBuilds(pstate) {
  if (!Array.isArray(pstate?.apps)) return pstate;
  return { ...pstate, apps: pstate.apps.map((row) => {
    const n = row?.newer_unverified;
    if (!n?.to || !row.update || n.to === row.update.to) return row;
    // Mud Hut sized only the other build.
    return { ...row, newer_unverified: null, update: { ...row.update, ...n, download_bytes: null, changed_bytes: null, exact: true } };
  }) };
}

/** An update Mud Hut says can run now. */
export const canUpdate = (row) => !!row?.update && row.update.can_update !== false;

/** The updates of one prefix: `include`, the ones that can run now, and `exclude`, the rest with Mud Hut's reason (`why`).
 *  New yearly versions are in neither. */
export function updateAllPlan(apps) {
  const rows = (apps ?? []).filter((r) => r.update);
  return { include: rows.filter(canUpdate),
           exclude: rows.filter((r) => !canUpdate(r)).map((row) => ({ row, why: row.update.blocked_reason ?? null })) };
}

/** The ones "Update apps" starts with: not a build the user went back from (Mud Hut's `went_back`, until a newer one is out). */
export const readyUpdates = (apps) => updateAllPlan(apps).include.filter((r) => !r.update.went_back);

/** What this install can go back to: { version, label, snapshot, updated_at, with: the apps updated after it, which go back too }, or null. Mud Hut names it only while its kept
 *  copy can really be put back; an older one does not name it. */
export const backTarget = (row) => (row?.installed?.rollback === true && row.installed.rollback_to?.snapshot ? row.installed.rollback_to : null);
/** "Go back to Premiere Pro 27.0.0", or null. */
export const backLabel = (row, t = defaultTranslate) => {
  const to = backTarget(row);
  return to ? t("Go back to {name} {v}", { name: row.name, v: to.label ?? to.version }) : null;
};

/** The newer versions of a row that have a known problem on Neutron, so they cannot be installed: one sentence each. */
export const blockedLines = (row, t = defaultTranslate) => (row?.blocked ?? []).map((b) =>
  t("{name} {v} has a known problem on Neutron and can't be installed: {reason}", { name: row.name, v: b.year ?? b.label ?? b.to, reason: b.reason ?? "" }));

/** The installed version itself has such a problem: { text, button (the way back, or null), why (there is none) }, else null. */
export function installedProblem(row, t = defaultTranslate) {
  const i = row?.installed;
  if (!i?.blocked_reason) return null;
  return { text: t("{name} {v} has a known problem on Neutron: {reason}", { name: row.name, v: installedLabel(row), reason: i.blocked_reason }),
           button: backLabel(row, t), why: backBlocked(row, t) };
}

// --- outcomes --------------------------------------------------------------------------------

/** One app's outcome from Mud Hut's per-app report (`app_result`, or an entry of the terminal
 *  result's `apps`). */
export function outcomeFromAppResult(ev) {
  if (ev?.ok === true) {
    return { state: "updated", from: ev.from ?? null, to: ev.to ?? null, message: ev.message ?? null };
  }
  return { state: ev?.state ?? "failed", message: ev?.message ?? null, log: ev?.log ?? null,
           from: ev?.from ?? null, to: ev?.to ?? null };
}

/** The outcome of a run for an app Mud Hut did not report on one by one, from the terminal object
 *  (`update_adobe_apps` returns it as data: the result, or the error with ok:false). */
export function outcomeFromTerminal(r) {
  if (r?.event === "error") {
    const refused = r.code === "app-running" || r.exit === 3;
    return { state: refused ? "refused" : "failed", message: r.message ?? null, code: r.code ?? null,
             prefixChanged: typeof r.prefix_changed === "boolean" ? r.prefix_changed : null,
             appsRunning: r.apps_running ?? [], log: r.log ?? null };
  }
  if (r?.ok === true) return { state: "updated", message: null };
  const state = r?.exit === 7 ? "rolled_back" : r?.exit === 8 ? "incomplete" : "failed";
  return { state, message: r?.message ?? null, log: r?.log ?? null };
}

/** How `mudhut rollback` ended, from its terminal object: { state: "went-back" | "not-back", from, to, label, code, apps, kept }.
 *  `others`: the apps that went back too, [{ app, name, from, to, to_label }]; `back` and `notBack`: names, when it stopped partway at `failed`.
 *  `kept`: the folder with files the user changed since the update. Mud Hut's own texts are for "Copy details" only. */
export function outcomeFromRollback(r, { from = null, to = null, label = null } = {}) {
  const base = { from: r?.from ?? from, to: r?.to ?? to, label };
  if (r?.ok === true) {
    const kept = (r.notes ?? []).map((n) => /files changed since the update are kept in (.+?) \(\d+\)/.exec(n)?.[1]).find(Boolean) ?? null;
    return { ...base, state: "went-back", kept, others: r.went_along ?? [] };
  }
  // The files are back, but the program file names another version.
  const code = r?.event !== "error" && r?.ok === false ? "other-version" : r?.code ?? null;
  const names = (list) => (list ?? []).map((x) => x.name ?? x.app);
  return { ...base, state: "not-back", code, apps: r?.apps_running ?? r?.apps ?? [], others: r?.went_back ?? r?.went_along ?? [],
           back: names(r?.went_back), notBack: names(r?.not_back), failedApp: r?.failed_app ?? null,
           failed: (r?.not_back ?? []).find((x) => x.app === r.failed_app)?.name ?? null };
}

/** Why an app is not back on its previous version, in words for Mud Hut's code. */
function backReason(o, name, t) {
  const v = o.label ?? o.to ?? "";
  switch (o.code) {
    case "app-running": case "prefix-busy": return o.apps?.length ? t("Close {apps} first, then try again.", { apps: joinNames(o.apps, t) })
      : t("Something in this prefix is still running. Close every Adobe app, then try again.");
    case "installer-running": return t("Adobe's installer is running in this prefix. Try again when it has finished.");
    case "update-running": return t("An update or install is running in this prefix. Try again when it has finished.");
    case "disk-space": return t("There isn't enough free disk space.");
    case "bad-prefix": return t("This prefix's folder is missing or damaged.");
    case "rollback-failed": return `${t("Going back stopped partway, and {name} may not open until it finishes.", { name: o.failed ?? name })} ${
      o.back?.length ? `${t("Already back: {apps}.", { apps: joinNames(o.back, t) })} ${t("Not yet: {apps}.", { apps: joinNames(o.notBack, t) })} ` : ""}${
      t("The copies are kept: choose “Go back to {name} {v}” again.", { name: o.name ?? name, v })}`;
    case "other-version": return t("The copy was put back, but {name} doesn't report version {v}. Start it once to check that it works.", { name, v });
    default: return cantGoBack(o.code, o.apps, t) ?? t("Going back to {v} didn't work. “Copy details” has the reason.", { v });
  }
}

/** Why Mud Hut cannot put an updated app's previous version back (`rollback_blocked`, and the same codes from the run). */
function cantGoBack(code, names, t) {
  const apps = joinNames(names ?? [], t);
  switch (code) {
    case "rollback-changed": return t("It can't go back, because of a later install or removal in this prefix: {apps}.", { apps });
    case "between-copies": return t("It can't go back, because {apps} had more than one update since then, and only the last one can be undone.", { apps });
    case "copy-missing": case "copy-damaged": return t("It can't go back, because the copy of {apps} is missing or damaged.", { apps });
    case "snapshot-linked": return t("It can't go back, because the folder of {apps} was a link when the copy was made.", { apps });
    case "no-copy": case "no-snapshot": return t("It can't go back, because there is no copy from before the update.");
    default: return null;
  }
}

/** Why this updated app has no way back, or null when it has one or never was updated here. */
export const backBlocked = (row, t = defaultTranslate) => {
  const b = !backTarget(row) && row?.installed?.rollback_blocked;
  return b ? cantGoBack(b.code, b.apps, t) ?? t("It can't go back to the previous version.") : null;
};

/** The other apps offered with `row`'s update. Mud Hut names an app once per installed year, so two years name it twice;
 *  each stands once, the one of `row`'s own year first. */
export const relatedRows = (row, apps) => [...new Set(row?.related ?? [])].flatMap((id) => {
  const can = (apps ?? []).filter((a) => a.id === id && canUpdate(a));
  return can.find((a) => a.installed?.year === row.installed?.year) ?? can[0] ?? [];
});

/** The apps that went back along with `o`'s app and have an update to bring them up again: Mud Hut's rows. */
export const againRows = (o, apps) => (o?.state === "went-back" ? o.others ?? [] : []).flatMap((x) =>
  readyUpdates(apps).filter((r) => r.id === x.app && majorOf(r.installed?.version) === majorOf(x.to)));

/**
 * The outcome of a yearly install from Mud Hut's terminal result. `removed_previous` lists each
 * older version it was asked to remove: `{version, removed: true}`, or `{version, removed: false,
 * message}` when Adobe's uninstaller failed or the older version was copied without Adobe's records
 * (then it is left in place). A version that stayed is reported; it is not a failed install.
 */
export function outcomeFromInstall(r, { label, name }, t = defaultTranslate) {
  if (r?.ok === false) return { state: "failed", message: r.message ?? r.reason ?? t("{label} didn't install.", { label }) };
  const parts = [];
  let warn = false;
  for (const p of Array.isArray(r?.removed_previous) ? r.removed_previous : []) {
    const v = p?.version ? `${name} ${p.version}` : t("The previous {name}", { name });
    if (p?.removed === true) parts.push(t("Removed {v}.", { v }));
    else { warn = true; parts.push(`${t("{v} was not removed.", { v })}${p?.message ? ` ${p.message}` : ""}`); }
  }
  const more = installNote(r);
  if (more) { warn = true; parts.push(more); }
  const speech = speechFromInstall(r, { label, name });
  return { state: "installed", label, message: parts.length ? parts.join(" ") : null, warn, ...(speech ? { speech } : {}) };
}

/** What Mud Hut says about an install that worked: the `message` of a run that ended with another exit code, and its
 *  `warning` (exit code 0), unless that is about a language pack `speechFromInstall` reports with a button. */
export function installNote(r) {
  const parts = [];
  if (r?.exit && (r.message ?? r.reason)) parts.push(r.message ?? r.reason);
  if (r?.warning && !speechFromInstall(r, { label: "", name: "" })) parts.push(r.warning);
  return parts.length ? parts.join(" ") : null;
}

// --- Speech to Text language packs: what is said about them outside their own window ---------------
//
// A note is { state, app, name, label, version, langs, names, code?, message? }: "missing" (an install was to bring the pack
// and did not; `code` is Mud Hut's reason_code), "not-offered" (Adobe has none for that version), "none" (an update found Premiere Pro without any), "added", "removed", "failed". `version` goes to
// `mudhut speech-packs --version`. Mud Hut never adds a pack by itself, and neither does Collider: the button does.

/** Why a language pack is missing, in words for Mud Hut's `reason_code`. Null for a code Collider does not know and for a Mud
 *  Hut that sends none: its `reason` is technical English (addresses, error numbers) and goes into "Copy details" only. */
export function speechReason(code, t = defaultTranslate) {
  switch (code) {
    case "network": return t("Adobe couldn't be reached");
    case "download-failed": return t("it couldn't be downloaded");
    case "disk-full": return t("there isn't enough disk space");
    case "install-failed": return t("Adobe's installer couldn't add it");
    case "offline-package": return t("it isn't in the offline package");
    case "not-offered": return t("Adobe doesn't offer it for this version");
    case "not-installed-with-app": return t("it wasn't installed with the app");
    default: return null;
  }
}

/** Text with an address in it is for a bug report, not for the window. */
export const isTechnical = (s) => /[a-z][a-z0-9+.-]*:\/\//i.test(String(s ?? ""));

/** A `note` event as the progress line: Mud Hut's words, a plain sentence for a retry it describes with the address, and
 *  otherwise the line stays (`prev`). */
export function progressNote(prev, msg, t = defaultTranslate) {
  if (!isTechnical(msg)) return msg;
  return /trying again/i.test(msg) ? t("The connection to Adobe was interrupted. Trying again…") : prev;
}

/** What "Copy details" adds from Mud Hut's technical texts, without the user's name in paths. "" when there are none. */
export function detailsText(details) {
  if (!details?.length) return "";
  const clean = (s) => String(s).replace(/\/home\/[^/\s"'()]+/g, "~").replace(/(\/(?:run\/)?media)\/[^/\s"'()]+/g, "$1/<user>");
  return ["", "== Mud Hut (since Collider was opened) ==", ...details.map((d) => `- ${clean(d)}`)].join("\n");
}

/** The packs an install left out (`speech_packs.not_added`, exit code 0) -> a "missing" note, else null. */
export function speechFromInstall(r, { label, name }) {
  const left = r?.speech_packs?.not_added ?? [];
  if (r?.ok === false) return null;
  if (!left.length && r?.speech_packs?.reason_code === "not-offered") {
    return { state: "not-offered", app: r.app ?? null, name, label, version: r.version ?? r.product_version ?? null, langs: ["en"], names: ["English"] };
  }
  if (!left.length) return null;
  return { state: "missing", app: r.app ?? null, name, label, version: r.version ?? r.product_version ?? null,
           langs: left.map((p) => p.lang), names: left.map((p) => p.name ?? p.lang), code: r.speech_packs.reason_code ?? null };
}

/** An entry of an update's `without_speech_pack` -> a "none" note. Without `lang` (an older Mud Hut) it is about English. */
export function speechFromUpdate(entry, name) {
  const version = entry.year ?? entry.version ?? null;
  return { state: "none", app: entry.app, name, label: version ? `${name} ${version}` : name,
           version: version === null ? null : String(version), langs: [entry.lang ?? "en"], names: [entry.name ?? "English"],
           build: entry.version ?? null, bytes: entry.download_bytes ?? null };
}

/** A note in words: { text, cls, button: label or null }. */
export function speechNoteView(n, t = defaultTranslate) {
  if (!n) return null;
  const languages = joinNames(n.names.map((x) => t(x)), t);
  const reason = speechReason(n.code, t);
  const add = t("Add {language}", { language: languages });
  switch (n.state) {
    case "missing": return { cls: "warn", button: add, text: reason
      ? t("{label} is installed, but its Speech to Text language pack ({languages}) is missing: {reason}.", { label: n.label, languages, reason })
      : t("{label} is installed, but its Speech to Text language pack ({languages}) is missing.", { label: n.label, languages }) };
    case "not-offered": return { cls: "", button: null, text: t("{label} is installed. Adobe doesn't offer {languages} Speech to Text for this version.", { label: n.label, languages }) };
    case "none": return { cls: "", button: add, title: n.bytes ? t("Downloads about {n} GB from Adobe", { n: (n.bytes / 1e9).toFixed(1) }) : null, text: t("{label} has no Speech to Text language, so it can't transcribe.", { label: n.label }) };
    case "added": return { cls: "", button: null, text: t("Speech to Text: {languages} added.", { languages }) };
    case "removed": return { cls: "", button: null, text: t("Speech to Text: {languages} removed.", { languages }) };
    default: return { cls: "warn", button: n.action === "add" ? t("Try again") : null, text: `${t("Speech to Text ({languages}):", { languages })} ${n.message ?? t("Mud Hut gave no reason.")}` };
  }
}

/** The major of the install an outcome is about ("26" from from/to 26.3 -> 26.5), or null when Mud Hut did not say. */
export const outcomeMajor = (o) => majorOf(o?.from ?? o?.to) ?? o?.major ?? null;

/** Can outcome `o` be about `row`'s install? Not when both name a year and they differ. */
export function sameYear(o, row) {
  const a = outcomeMajor(o), b = majorOf(row?.installed?.version);
  return !a || !b || a === b;
}

/**
 * The outcome to show for app `id` in `prefix` (`row`: Mud Hut's row for the install, when known).
 * Outcomes are stored per year (`ykey`) when Mud Hut said which install they are about, else per app
 * (`ukey`, e.g. "Close Premiere Pro first."), which then applies to every installed year.
 */
export function outcomeFor(outcomes, prefix, id, row, rows = null) {
  const m = majorOf(row?.installed?.version);
  const o = (m ? outcomes?.[ykey(prefix, id, m)] : undefined) ?? outcomes?.[ukey(prefix, id)];
  if (o || !rows) return o;
  // A new yearly version installed whose own row is not listed yet (the re-read has not come back, or
  // failed): its "installed" shows on the app rather than nowhere. `rows`: Mud Hut's rows for the prefix.
  const listedMajors = new Set(rows.filter((r) => r?.id === id).map((r) => majorOf(r.installed?.version)));
  const base = `${ukey(prefix, id)}\u0000`;
  for (const [k, v] of Object.entries(outcomes ?? {})) {
    if (k.startsWith(base) && v?.state === "installed" && !listedMajors.has(k.slice(base.length))) return v;
  }
  return undefined;
}

/** An update this Collider did not watch, from Mud Hut's `last_update`. Only a failure is kept: a
 *  success already shows as the new installed version. */
export function outcomeFromLastUpdate(lu) {
  if (!lu || lu.ok !== false) return null;
  return { state: lu.state ?? "failed", message: lu.message ?? null, at: lu.at ?? null, log: lu.log ?? null };
}

const FAILED = new Set(["unchanged", "rolled_back", "incomplete", "failed"]);
export const isFailure = (o) => !!o && FAILED.has(o.state);

/** The sentence(s) a card or row shows for an outcome. `fromLabel` is the version the app had. */
export function outcomeNote(o, name, fromLabel, t = defaultTranslate) {
  if (!o) return null;
  if (o.state === "went-back") {
    const said = [o.others?.length ? t("{apps} went back too.", { apps: joinNames(o.others.map((x) => x.name ?? x.app), t) }) : null,
                  o.kept ? t("Files you had changed in its folder are kept in {folder}.", { folder: o.kept }) : null].filter(Boolean);
    return said.length ? said.join(" ") : null;
  }
  if (o.state === "not-back") {
    const why = backReason(o, name, t);
    return ["rollback-failed", "other-version", null].includes(o.code) ? why : `${t("{name} wasn't changed.", { name })} ${why}`;
  }
  const parts = [];
  if (o.state === "unchanged") {
    parts.push(fromLabel ? t("{name} wasn't changed and still opens as {v}.", { name, v: fromLabel }) : t("{name} wasn't changed.", { name }));
  } else if (o.state === "rolled_back") {
    parts.push(t("The update didn't finish, so Neutron put back {name}{v}.", { name, v: fromLabel ? ` ${fromLabel}` : "" }));
  } else if (o.state === "incomplete") {
    parts.push(t("The update stopped partway, and {name} may not open until it finishes. Run the update again.", { name }));
  } else if (o.state === "failed" && !o.message) {
    parts.push(t("The update of {name} didn't finish.", { name }));
  }
  if (o.message) parts.push(o.message);
  if ((o.state === "failed" || o.state === "refused") && o.prefixChanged === false) {
    parts.push(t("Nothing was changed."));
  }
  return parts.length ? parts.join(" ") : null;
}

/** The short pill for an outcome. */
export function outcomePill(o, t = defaultTranslate) {
  switch (o?.state) {
    case "updated": return { text: o.toLabel ? t("Updated to {v}", { v: o.toLabel }) : t("Updated"), cls: "ok" };
    case "installed": return { text: o.label ? t("{label} installed", { label: o.label }) : t("Installed"), cls: "ok" };
    case "went-back": return { text: t("Back on {v}", { v: o.label ?? o.to }), cls: "ok" };
    case "not-back": return o.code === "rollback-failed" ? { text: t("Going back incomplete"), cls: "bad" }
      : o.code === "other-version" ? null : { text: t("Didn't go back"), cls: "warn" };
    case "unchanged": return { text: t("Not updated"), cls: "warn" };
    case "rolled_back": return { text: t("Update put back"), cls: "warn" };
    case "incomplete": return { text: t("Update incomplete"), cls: "bad" };
    case "failed": return { text: t("Update failed"), cls: "warn" };
    default: return null;   // "refused": nothing happened, so no failure styling
  }
}

// --- the app card ----------------------------------------------------------------------------

/**
 * Everything an app card shows about updates.
 *   row         Mud Hut's check row for this app in this prefix (or undefined)
 *   id, name    the card's app (used when Mud Hut has no row for it)
 *   pstate      Mud Hut's prefix object (apps_running, update_in_progress, last_update)
 *   job         the job this Collider runs in the prefix, if any
 *   outcome     how this Collider's last run for the app ended, if any
 *   appRunning  this card's app is running (the card's own, always fresh). It no longer blocks Update:
 *               Mud Hut 0.3.6+ downloads while the app runs and then waits for it to close (an older one
 *               reports can_update:false with its own reason while an app runs).
 *   neutronBusy a Neutron update is running
 * Returns { pills, outcomePill, progress, button, launchLock, launchWait (the same in a few words), note, noteCls, log, again: the label for updating the apps
 * that went back too (againRows), or null }.
 */
export function cardView({ row, id, name, pstate, job, outcome, appRunning = false, neutronBusy = false }, t = defaultTranslate) {
  const view = { pills: [], outcomePill: null, progress: null, button: null, launchLock: null, launchWait: null, note: null, noteCls: "", log: null, again: null };
  if (!row && !job && !pstate?.update_in_progress && !outcome) return view;
  const appName = row?.name ?? name;
  const act = activeUpdate(job, pstate);

  if (act) {
    // Launch is locked only while Mud Hut changes the prefix. Mud Hut 0.3.6+ says when that is
    // (`locked` false while it downloads: the apps stay usable, as with Creative Cloud); an older
    // one says nothing (null) and holds the prefix for the whole job.
    view.launchLock = act.locked === false ? null : waitSentence(act, pstate, t);
    view.launchWait = view.launchLock && t("Waiting for {name}", { name: nameIn(pstate, act.apps?.[0] ?? act.app) });
    if (listed(act.apps, row ?? { id, name: appName })) {
      const back = act.kind === "rollback";
      const doing = act.kind === "install" ? t("Installing…") : act.kind === "remove" ? t("Removing…") : back ? t("Going back…") : t("Updating…");
      view.pills.push({ key: "job", text: doing, cls: "warn pulse" });
      // Mud Hut's own sentence when it gave one ("Downloading Premiere Pro"), else the stage.
      view.progress = {
        pct: typeof act.pct === "number" ? act.pct : null,
        text: back && act.stage === "rollback" ? t("Putting back {name}…", { name: nameIn(pstate, act.app) }) : (!back && act.msg) || stageLabel(act.stage, t) || "",
        detail: downloadDetail(act.bytes, t),
        // Mud Hut waits for apps to close: its sentence says which, so it must be read whole.
        waiting: act.stage === "waiting",
      };
      view.button = { label: doing, disabled: true, reason: null, action: null };
      return view;
    }
  }

  const o = outcome ?? outcomeFromLastUpdate(listed([pstate?.last_update?.app], row) && sameYear(pstate.last_update, row)
    ? pstate.last_update : null);
  const op = outcomePill(o, t);
  if (op) view.pills.push(op);
  view.outcomePill = op;   // on its own too, for views that list the update itself in words
  if (o) {
    view.note = outcomeNote(o, appName, installedLabel(row) || o.from, t);
    view.noteCls = o.state === "incomplete" || (o.state === "not-back" && o.code === "rollback-failed") ? "bad" : o.state === "not-back" || isFailure(o) || o.state === "refused" || o.warn ? "warn" : "";
    view.log = isFailure(o) ? o.log ?? null : null;
    const again = act || neutronBusy ? [] : againRows(o, pstate?.apps);
    if (again.length) view.again = again.length === 1 ? t("Update {name} again…", { name: again[0].name }) : t("Update the others again…");
  }

  const u = row?.update;
  const nm = row?.new_major;
  if (u) {
    view.pills.push({ key: "update", text: t("Update {a} → {b}", { a: installedLabel(row), b: targetLabel(u) }), cls: "warn",
                      short: `${installedLabel(row)} → ${targetLabel(u)}` });   // the list view, where it stands beside Update
  }
  if (nm) {
    view.pills.push({ key: "yearly", text: t("{v} version available", { v: nm.label ?? nm.year }), cls: "",
                      title: t("{app} {v} is a new yearly version.", { app: appName, v: nm.label ?? nm.year }) });
  }

  if (o?.state === "incomplete") {
    view.button = { label: t("Finish update"), action: "finish" };
  } else if (u) {
    view.button = { label: isFailure(o) ? t("Try again") : t("Update"), action: "update" };
  } else if (nm) {
    view.button = { label: t("Install {v}…", { v: nm.label ?? nm.year }), action: "yearly" };
  }

  if (view.button) {
    const reason = act ? waitSentence(act, pstate, t)   // one Mud Hut job per prefix, downloading or not
      : neutronBusy ? t("Wait for the Neutron update to finish.")
      : view.button.action === "update" && u?.can_update === false
        ? (u.blocked_reason ?? t("Mud Hut can't update it right now."))
      : null;
    view.button.disabled = !!reason;
    view.button.reason = reason;
  }
  return view;
}

// --- the Prefixes tab line -------------------------------------------------------------------

/** The one-line Updates summary for a prefix. `outcomeOf(row)`: this Collider's outcome for that row's
 *  install (`outcomes`: { appId: outcome }, the older form, when it is not given). */
export function prefixSummary({ pstate, job, outcomes = {}, outcomeOf = (r) => outcomes[r.id] }, t = defaultTranslate) {
  const act = activeUpdate(job, pstate);
  if (act) {
    const pct = typeof act.pct === "number" ? ` ${act.pct}%` : "";
    if (act.kind === "rollback") return { dot: "warn", text: `${t("Putting back {name}…", { name: nameIn(pstate, act.app) })}${pct}`, action: null };
    const what = act.kind === "install" ? t("Installing") : act.kind === "remove" ? t("Removing") : t("Updating");
    return { dot: "warn", text: `${what} ${activeName(act, pstate)}…${pct}`, action: null };
  }
  if (!pstate) return { dot: "", text: t("Not checked yet"), action: null };
  if (pstate.ok === false) return { dot: "", text: prefixError(pstate, t), action: null };
  const apps = pstate.apps ?? [];
  const stuck = apps.find((r) => (outcomeOf(r) ?? outcomeFromLastUpdate(
    listed([pstate.last_update?.app], r) && sameYear(pstate.last_update, r) ? pstate.last_update : null))?.state === "incomplete");
  if (stuck) return { dot: "bad", text: t("The {name} update stopped partway. Run it again.", { name: stuck.name }),
                      action: { kind: "finish", id: stuck.id } };
  const { include: all, exclude } = updateAllPlan(apps);
  // Only a version the user went back from is left: still offered, without the dot that asks for attention.
  const ready = readyUpdates(apps), include = ready.length ? ready : all.slice(0, 1);
  if (include.length === 1) {
    const r = include[0];
    return { dot: ready.length ? "warn" : "", text: t("{name} {v} is available", { name: r.name, v: targetLabel(r.update) }),
             action: { kind: "update", id: r.id } };
  }
  if (include.length > 1) return { dot: "warn", text: t("{n} updates available", { n: include.length }), action: { kind: "all" } };
  const majors = apps.filter((r) => r.new_major);
  if (majors.length) {
    return { dot: "", text: majors.length === 1
               ? t("{name} {v} is available", { name: majors[0].name, v: majors[0].new_major.label ?? majors[0].new_major.year })
               : t("{n} new yearly versions are available", { n: majors.length }), action: { kind: "view" } };
  }
  if (exclude.length) return { dot: "", text: exclude[0].why ?? t("Updates are waiting."), action: { kind: "view" } };
  return { dot: "ok", text: t("Up to date"), action: null };
}

/** Mud Hut's sentence for a prefix it could not check (`error`; `message` accepted too). */
export const prefixError = (pstate, t = defaultTranslate) => pstate?.error ?? pstate?.message ?? t("Couldn't check this prefix.");

/** How many updates (`readyUpdates`) are ready across the given prefix objects (the nav count). */
export function readyCount(prefixStates) {
  let n = 0;
  for (const p of Object.values(prefixStates ?? {})) n += readyUpdates(p?.apps).length;
  return n;
}

// --- the update dialog -----------------------------------------------------------------------

function closedLine(prefixName, all, t = defaultTranslate) {
  return all
    ? t("Keep every Adobe app in “{prefix}” closed until all of them finish.", { prefix: prefixName })
    : t("Keep every Adobe app in “{prefix}” closed until it finishes.", { prefix: prefixName });
}
// Mud Hut 0.3.6+ downloads with the prefix free and then waits for its apps to close.
function workLine(prefixName, all, t = defaultTranslate) {
  return all
    ? t("You can keep using the apps in “{prefix}” while the updates download. They finish once every Adobe app there is closed.", { prefix: prefixName })
    : t("You can keep using the apps in “{prefix}” while it downloads. It finishes once every Adobe app there is closed.", { prefix: prefixName });
}
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** The dialog's rows by app: [{key, id, name, rows, back}]. `mudhut update` takes an app's id and updates every installed
 *  year of it that has an update, so two years of one app are one choice; one the user went back from (`back`) is its own. */
function appGroups(rows) {
  const out = new Map();
  for (const r of rows ?? []) {
    const back = !!r.update?.went_back, key = pickKey(r.id, back);
    if (!out.has(key)) out.set(key, { key, id: r.id, name: r.name, rows: [], back });
    out.get(key).rows.push(r);
  }
  return [...out.values()];
}
/** The key of an app's check box in the dialog's choices. Until the user touches it, it is checked, except for an update the
 *  user went back from. */
export const pickKey = (id, back = false) => `app:${id}${back ? ":back" : ""}`;
const pickedApps = (req, choices) => appGroups(req.rows).filter((a) => choices[a.key] ?? !a.back);
/** The names of apps Mud Hut ties together (`related`) when some of them are chosen and others that have an update here
 *  are not; else null. */
function linkedLeftOut(rows, chosen) {
  const ids = new Set(chosen.map((a) => a.id)), all = appGroups(rows).filter((a) => !a.back || ids.has(a.id));
  for (const a of chosen) {
    const group = all.filter((b) => b.id === a.id || a.rows.some((r) => (r.related ?? []).includes(b.id)));
    if (group.some((b) => !ids.has(b.id))) return group.map((b) => b.name);
  }
  return null;
}
function snapshotLine(snapshot, t = defaultTranslate) {
  return snapshot
    ? t("A backup copy is kept first and put back if the update fails.")
    : t("Backups are turned off in Preferences, so a failed update can't be put back automatically.");
}
// Mud Hut flags a Windows copy that Adobe's installer has no record of (`update.adopt`); it
// registers the copy first, so the run takes longer than a plain update.
const ADOPT_LINE = "This copy came from Windows, so Mud Hut first registers it with Adobe's installer, then updates it.";
// Speech to Text language packs. Mud Hut installs the English one with Premiere Pro unless `--no-speech-pack` says not to
// (its owner's decision, 2026-12-29); `--speech-packs` installs all 16, for Premiere Pro and Media Encoder (14.49 GB per app,
// measured). An older Mud Hut has only the second one, so the English option shows only when `speech-packs` is there.
// These exports are English keys: views translate them with `$tr(...)` so a language change is picked up.
export const SPEECH_APPS = ["premiere", "mediaencoder"];
export const SPEECH_LABEL = "All 16 languages (14.5 GB)";
export const SPEECH_HELP = "Speech to Text needs a language pack for each language people speak in your recordings.";
export const SPEECH_ENGLISH_HELP = "Speech to Text needs a language pack. You can add or remove languages later in the app's menu.";
/** Does an install of this app bring the English pack? */
export const englishComesWith = (id, supported) => !!supported && id === "premiere";
/** The English option's label. `bytes`: the download size from Mud Hut's dry run; without one, about 0.9 GB. */
export const speechEnglishLabel = (bytes, t = defaultTranslate) =>
  t("English Speech to Text (about {n} GB)", { n: (Math.max(bytes > 0 ? bytes : 0.9e9, 1e8) / 1e9).toFixed(1) });
/** The two choices as Mud Hut's flags. All languages include English, so the two never go together. */
export const speechFlags = ({ english = true, all = false }) => ({ speechPacks: !!all, noSpeechPack: !all && !english });

/**
 * The text of the one update dialog, for each request:
 *   { kind: "update", row, related: [rows] }  one app's update
 *   { kind: "all", rows, excluded }           the prefix's updates, each app with a check box; rows and excluded: updateAllPlan's
 *   { kind: "yearly", row }                   a new yearly version, installed next to this one
 *   { kind: "finish", row }                   run an update that stopped partway again
 *   { kind: "rollback", row, date }           put back the version before the last update (`date`: when that was, in words)
 * ctx = { prefixName, snapshot (the backup setting), appsRunning (fresh from Mud Hut), speech (Mud Hut has `speech-packs`) }.
 * Returns { title, lines, items, options, confirm, cancel, blockedBy }.
 */
export function dialogModel(req, { prefixName, snapshot = true, appsRunning = [], choices = {}, speech = false }, t = defaultTranslate) {
  const m = { title: "", lines: [], picks: [], options: [], confirm: t("Update"), cancel: t("Not now"), blockedBy: null,
              canConfirm: true };
  const row = req.row;
  const name = row?.name ?? "";
  const verb = req.kind === "yearly" ? t("Installing") : t("Updating");
  // Only finishing a cut-off update needs the prefix at once (it puts the backup back first); every
  // other run downloads with the apps open and then waits for them to close (Mud Hut 0.3.6+).
  if (appsRunning?.length && req.kind === "rollback") {
    m.blockedBy = t("Close {apps} first. Going back needs every Adobe app in “{prefix}” closed.", { apps: joinNames(appsRunning, t), prefix: prefixName });
  } else if (appsRunning?.length && req.kind === "finish") {
    m.blockedBy = t("Close {apps} first. {verb} needs every Adobe app in “{prefix}” closed.",
                    { apps: joinNames(appsRunning, t), verb, prefix: prefixName });
  }

  if (req.kind === "update") {
    const u = row.update;
    const size = upToSize(u?.download_bytes, t);
    m.title = t("Update {name}?", { name });
    m.lines.push(t("{name} {a} → {b}, downloaded from Adobe{s}.", { name, a: installedLabel(row), b: targetLabel(u), s: size ? t(" ({s})", { s: size }) : "" }));
    if (u?.went_back) m.lines.push(t("You went back from this version."));
    m.lines.push(...blockedLines({ ...row, blocked: (row.blocked ?? []).filter((b) => !b.year) }, t));
    if (u?.adopt === true) m.lines.push(t(ADOPT_LINE));
    m.lines.push(workLine(prefixName, false, t));
    m.lines.push(snapshotLine(snapshot, t));
    for (const r of req.related ?? []) {
      m.options.push({ key: `also:${r.id}`, label: t("Also update {name} ({a} → {b})", { name: r.name, a: installedLabel(r), b: targetLabel(r.update) }),
                       value: false });
    }
  } else if (req.kind === "all") {
    const chosen = pickedApps(req, choices);
    const rows = chosen.flatMap((a) => a.rows);
    const sizes = rows.map((r) => r.update?.download_bytes);
    // Each figure is that app's upper bound (apps can share components, so the sum overstates
    // further); still an honest "up to".
    const total = sizes.every((b) => typeof b === "number" && b > 0) ? upToSize(sizes.reduce((a, b) => a + b, 0), t) : null;
    m.title = t("Update apps in “{prefix}”?", { prefix: prefixName });
    m.picks = appGroups(req.rows).map((a) => ({
      key: a.key, checked: chosen.some((c) => c.key === a.key), ...(a.back ? { note: t("You went back from this version") } : {}),
      label: `${a.name} ${a.rows.map((r) => `${installedLabel(r)} → ${targetLabel(r.update)}`).join(", ")}`,
    }));
    if (!chosen.length) m.lines.push(t("Choose at least one app."));
    else if (rows.length === 1) m.lines.push(total ? t("{total} to download.", { total: capital(total) }) : t("It downloads from Adobe."));
    else m.lines.push(total ? t("They update one after another, {total} to download in total.", { total })
                            : t("They update one after another."));
    const apart = linkedLeftOut(req.rows, chosen);
    if (apart) m.lines.push(t("{apps} can share projects through Dynamic Link, so it's best to update them together.", { apps: joinNames(apart, t) }));
    m.lines.push(workLine(prefixName, true, t));
    m.lines.push(snapshotLine(snapshot, t));
    for (const e of req.excluded ?? []) {
      m.lines.push(t("Not included: {name}.", { name: e.row.name }) + (e.why ? ` ${e.why}` : ""));
    }
    m.canConfirm = chosen.length > 0;
    m.confirm = !chosen.length ? t("Update") : chosen.length === m.picks.length ? t("Update all")
      : chosen.length === 1 ? t("Update {name}", { name: chosen[0].name }) : t("Update {n} apps", { n: chosen.length });
  } else if (req.kind === "yearly") {
    const nm = row.new_major;
    const year = nm.label ?? String(nm.year);
    const have = row.installed?.year ? String(row.installed.year) : installedLabel(row);
    m.title = t("Install {name} {year}?", { name, year });
    m.lines.push(t("This is a new yearly version. It downloads from Adobe as a full install."));
    if (nm.side_by_side === false) {
      m.lines.push(t("It replaces {name} {have}.", { name, have }));
    } else {
      m.lines.push(t("It installs next to {name} {have}, which stays as it is unless you choose to remove it.", { name, have }));
      m.options.push({ key: "removePrevious", label: t("Remove {name} {have} after {year} installs", { name, have, year }), value: false });
    }
    m.lines.push(t("Projects saved in {name} {year} might not open in {have}.", { name, year, have }));
    m.lines.push(workLine(prefixName, false, t));
    if (englishComesWith(row.id, speech)) {
      // All languages include it: then it shows checked and cannot be changed.
      m.options.push({ key: "speechEnglish", label: speechEnglishLabel(null, t), help: t(SPEECH_ENGLISH_HELP), value: true, included: !!choices.speechPacks });
    }
    if (SPEECH_APPS.includes(row.id)) {
      m.options.push({ key: "speechPacks", label: t(SPEECH_LABEL), help: t(SPEECH_HELP), value: false });
    }
    m.confirm = t("Install {year}", { year });
  } else if (req.kind === "finish") {
    m.title = t("Finish updating {name}?", { name });
    m.lines.push(row.update
      ? t("The last update stopped partway. Mud Hut runs it again ({v}).", { v: targetLabel(row.update) })
      : t("The last update stopped partway. Mud Hut runs it again."));
    m.lines.push(closedLine(prefixName, false, t));
    m.lines.push(snapshotLine(snapshot, t));
    m.confirm = t("Finish update");
  } else if (req.kind === "rollback") {
    const a = installedLabel(row), to = backTarget(row), b = to?.label ?? to?.version ?? "";
    m.title = t("Go back to {name} {v}?", { name, v: b });
    m.lines.push(req.date ? t("{name} {a} → {b}, from the copy kept on this computer when it was updated ({date}). Nothing is downloaded.", { name, a, b, date: req.date })
      : t("{name} {a} → {b}, from the copy kept on this computer. Nothing is downloaded.", { name, a, b }));
    const along = to?.with ?? [];
    if (along.length) {
      // Two yearly versions of one app: the year tells them apart.
      const twice = (x) => x.year && (x.app === row.id || along.some((y) => y !== x && y.app === x.app));
      const called = (x) => (twice(x) ? `${x.name} ${x.year}` : x.name);
      const said = { apps: joinNames(along.map(called), t), name, versions: along.map((x) => `${called(x)} ${x.from_label ?? x.from} → ${x.to_label ?? x.to}`).join(", ") };
      m.lines.push(along.length === 1
        ? t("{apps} went to a newer version after {name}, so it goes back too ({versions}). You can update it again right after; it is then downloaded again.", said)
        : t("{apps} went to a newer version after {name}, so they go back too ({versions}). You can update them again right after; they are then downloaded again.", said));
    }
    m.lines.push(t("Your settings, sign-in and the plug-ins you added stay as they are now. {name} {b} may not read settings you changed in {a}.", { name, a, b }));
    m.lines.push(t("Projects are not touched, but projects saved in {name} {a} might not open in {b}.", { name, a, b }));
    m.lines.push(closedLine(prefixName, false, t));
    // A version with a known problem is not offered again anyway.
    if (!row.installed.blocked_reason) m.lines.push(t("“Update apps” then leaves {name} {a} out until a newer version is available. You can still update to it yourself.", { name, a }));
    m.confirm = t("Go back to {v}", { v: b });
    m.canConfirm = !!to;
  }
  return m;
}

/** What to run when the user confirms the dialog. `choices` = { optionKey: bool }; `installed` = Mud
 *  Hut's rows for the prefix, to tell another installed year of an app from the one confirmed.
 *  -> { op: "rollback", app, snapshot, from, to, label } | { op: "update", apps, to, runs? } | { op: "install", app, version, removePrevious: "26.3.0.12" | null, speechPacks, noSpeechPack } */
export function dialogAction(req, choices = {}, installed = []) {
  const row = req.row;
  if (req.kind === "rollback") {
    // The copy by its id: an app can be installed in two yearly versions, and each has its own.
    const to = backTarget(row);
    return to ? { op: "rollback", app: row.id, snapshot: to.snapshot, along: (to.with ?? []).map((x) => x.app), from: row.installed.version ?? null, to: to.version ?? null, label: to.label ?? to.version } : null;
  }
  // `mudhut update APP` updates every installed year of the app, and `--to` (which picks one) names one
  // app's build. So when an app has a year the user did not confirm, `runs` has one entry per
  // confirmed install, each with its build; otherwise one run takes them all. The same when an old Mud Hut
  // would take another build than the one shown (`exact`).
  const otherYear = (rows) => rows.some((r) => installed.filter((x) => x?.id === r.id).length > rows.filter((x) => x.id === r.id).length);
  const update = (rows) => ({
    op: "update", apps: [...new Set(rows.map((r) => r.id))], to: rows.length === 1 ? rows[0].update?.to ?? null : null,
    ...(rows.length > 1 && (otherYear(rows) || rows.some((r) => r.update?.exact)) ? { runs: rows.map((r) => ({ app: r.id, to: r.update?.to ?? null })) } : {}),
  });
  if (req.kind === "update") {
    return update([row, ...(req.related ?? []).filter((r) => choices[`also:${r.id}`])]);
  }
  if (req.kind === "all") {
    const chosen = pickedApps(req, choices);
    if (!chosen.length) return null;
    return update(chosen.flatMap((a) => a.rows));
  }
  if (req.kind === "finish") {
    // With no newer build listed, its own version still names the year to finish.
    return { op: "update", apps: [row.id], to: otherYear([row]) || row.update?.exact ? row.update?.to ?? row.installed?.version ?? null : null };
  }
  if (req.kind === "yearly") {
    const nm = row.new_major;
    // `--version` takes the MAJOR number (Photoshop 2027 is 28), never the year: Mud Hut's own
    // `major`, else the leading number of the build it named.
    const major = nm?.major ?? majorOf(nm?.to);
    return { op: "install", app: row.id, version: major === null || major === undefined ? null : String(major),
             label: `${row.name} ${nm?.label ?? nm?.year}`,
             // The version the option named, so an even older one the user keeps is left alone.
             removePrevious: choices.removePrevious ? row.installed?.version ?? String(row.installed?.year) : null,
             // Without the English option (an older Mud Hut, another app) nothing is left out.
             ...speechFlags({ english: choices.speechEnglish ?? true, all: choices.speechPacks }) };
  }
  return null;
}
