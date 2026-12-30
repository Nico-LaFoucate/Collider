import { t as defaultTranslate } from "./i18n/index.js";
import { SPEECH_APPS, isTechnical, joinNames, pickRow } from "./updates-logic.js";
// lib/speech-packs.js
//
// "Speech to Text languages…" in Premiere Pro's and Media Encoder's menu: pure helpers, no Svelte runes and no Tauri, so
// `node --test` runs them (speech-packs.test.js). Mud Hut knows which packs there are, downloads them and has Adobe's
// installer add or remove them (`mudhut speech-packs`); these only turn its answers into what the window shows. Its error
// codes get sentences of our own, because Mud Hut's name command-line flags; any other failure is shown as Mud Hut wrote it.

/** Mud Hut's row for this card's install when the menu can offer the languages, else null. `supported`: this Mud Hut has
 *  the command. A copy without Adobe's records is offered too: the window says what to do about it. */
export function speechRow(app, rows, supported) {
  if (!supported || !app || app.kind === "program" || !SPEECH_APPS.includes(app.id)) return null;
  const row = pickRow(rows, app);
  return row?.installed ? row : null;
}

/** "921 MB", "1.2 GB"; null when Mud Hut gave no size. Decimal units, as everywhere in Collider. */
export function packSize(bytes) {
  if (typeof bytes !== "number" || !(bytes > 0)) return null;
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

// Without Adobe's list Mud Hut knows only the code ("en").
function languageName(p) {
  if (p.name) return p.name;
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(p.lang) ?? p.lang; } catch (_) { return p.lang; }
}

/** Mud Hut's terminal `error` object (or a thrown error) as one or two sentences. ctx = { name, names (languages), action }. */
export function speechError(r, { name, names = [], action = "add" }, t = defaultTranslate, err = null) {
  // Mud Hut's own words where they are a sentence for people; technical text is in "Copy details".
  const said = (s) => (s && !isTechnical(s) ? String(s) : t("Mud Hut couldn't finish this. Try again. “Copy details” has the technical reason."));
  if (err != null || !r) return said(err);
  const languages = joinNames(names.map((x) => t(x)), t);
  const nothing = r.prefix_changed === false ? ` ${t("Nothing was changed.")}` : "";
  switch (r.code) {
    case "ambiguous":
      return t("{name} is installed in more than one version here ({versions}). Close this window and open it from the version you want.",
               { name, versions: (r.versions ?? []).join(", ") }) + nothing;
    case "not-installed":
      // Mud Hut's code for a language that is not there (remove) and for an app that is not there.
      return (languages ? t("{languages} or {name} is no longer installed here.", { languages, name })
                        : t("{name} is no longer installed here.", { name })) + nothing;
    case "not-recorded":
      return t("This {name} was copied from Windows without Adobe's records, so languages can't be added yet. Update it with Mud Hut first, then try again.", { name });
    case "unknown-language":
      return t("Adobe has no {languages} language pack for this version of {name}.", { languages, name }) + nothing;
    case "network":
      return t("Couldn't reach Adobe. Check your internet connection and try again.") + nothing;
    case "download-failed":
      return t("The download from Adobe stopped. Try again: it continues where it stopped.") + nothing;
    case "already-installed":
      return t("{languages} is already installed.", { languages });
    case "install-failed":
      return (action === "remove" ? t("Adobe's uninstaller couldn't remove {languages}. Try again.", { languages })
                                  : t("Adobe's installer couldn't add {languages}. Try again.", { languages })) + nothing;
    case "disk-space":
      return t("There isn't enough disk space. Free some up, then try again.") + nothing;
    case "app-running":
      if (r.apps_running?.length) return t("Close {apps} first, then try again.", { apps: joinNames(r.apps_running, t) }) + nothing;
  }
  return said(r.message);
}

/** How `add` or `remove` ended -> { state: "added" | "removed" | "refused" | "failed", message }. */
export function speechOutcome(r, ctx, t = defaultTranslate, err = null) {
  if (err != null || r?.ok !== true) {
    const refused = r?.prefix_changed === false;
    return { state: refused ? "refused" : "failed", code: r?.code ?? null, message: speechError(r, ctx, t, err) };
  }
  const languages = joinNames((ctx.names ?? []).map((x) => t(x)), t);
  const parts = [];
  if (Array.isArray(r.removed)) parts.push(t("{languages} was removed.", { languages }));
  else if (!r.added?.length) parts.push(t("{languages} is already installed.", { languages }));
  else parts.push(t("{languages} was added. In {name}, choose that language in the Text panel and click Transcribe.", { languages, name: ctx.name }));
  if (r.provisioned === false) parts.push(t("Setting the prefix up again failed: click Provision on the Prefixes page before you open {name}.", { name: ctx.name }));
  return { state: Array.isArray(r.removed) ? "removed" : "added", message: parts.join(" "), warn: r.provisioned === false };
}

/**
 * What the window lists, from `mudhut speech-packs list` (or `err`, a thrown error).
 * -> { app: Mud Hut's app object or null, installed: [pack], available: [pack], incomplete, block }
 *    pack = { lang, name, size, action: "add" | "remove", note }
 * `block`: why there is nothing to list. `incomplete`: Adobe could not be asked, so only what is here is listed.
 */
export function speechList(r, { name }, t = defaultTranslate, err = null) {
  const m = { app: null, installed: [], available: [], incomplete: false, block: null };
  if (err != null || r?.ok !== true) { m.block = speechError(r, { name }, t, err); return m; }
  if (!r.apps?.length) {
    m.block = speechError({ code: r.copied_without_record?.length ? "not-recorded" : "not-installed" }, { name }, t);
    return m;
  }
  if (r.apps.length > 1) { m.block = speechError({ code: "ambiguous", versions: r.apps.map((a) => a.year ?? a.version) }, { name }, t); return m; }
  const a = m.app = r.apps[0];
  m.incomplete = a.packs_complete === false;
  for (const p of a.packs ?? []) {
    const label = languageName(p);
    const down = packSize(p.download_bytes);
    if (p.state === "installed") {
      m.installed.push({ lang: p.lang, name: label, size: packSize(p.installed_bytes), action: "remove", note: null });
    } else {
      // "unrecorded": its folder is there and Adobe's record does not have it; adding it makes it whole.
      m.available.push({ lang: p.lang, name: label, size: down, action: "add",
                         note: p.state === "unrecorded" ? t("Not complete. Add it again.") : null });
    }
  }
  if (!m.installed.length && !m.available.length) m.block = m.incomplete
    ? t("Couldn't reach Adobe for the list of languages, and none is installed here.")
    : t("Adobe has no language packs for this version of {name}.", { name });
  return m;
}
