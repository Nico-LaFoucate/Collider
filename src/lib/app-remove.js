import { t as defaultTranslate } from "./i18n/index.js";
import { pickRow, joinNames } from "./updates-logic.js";
// lib/app-remove.js
//
// "Remove…" in an Adobe app's menu (Neutron Discussion #73): pure helpers, no Svelte runes and no
// Tauri, so `node --test` runs them (app-remove.test.js). Mud Hut removes the app (`mudhut remove`,
// Adobe's own uninstaller, settings kept) and decides everything: which version, what it refuses.
// These only choose when the menu offers it, what Collider passes, and how Mud Hut's answers read.
// Mud Hut's own sentences (`message`) are shown as Mud Hut wrote them.

/**
 * The Mud Hut row of this card's install when "Remove…" can be offered, else null.
 * - Adobe app cards only: a Windows program card is not Mud Hut's (its own uninstaller removes it).
 * - Mud Hut must list the app in this prefix (its check-updates rows): no row means Mud Hut does not
 *   know this install (or is missing or too old), so there is nothing it could remove.
 * - Not a copy Mud Hut marks `adopt-needed` (copied without Adobe's records): Adobe's uninstaller
 *   cannot remove it and Mud Hut refuses it.
 */
export function removableRow(app, rows) {
  if (!app || app.kind === "program") return null;
  const row = pickRow(rows, app);
  if (!row?.installed) return null;
  if (row.installed.managed_by === "adopt-needed") return null;
  return row;
}

/** `--version` for the card's install: its year (else its build), only when Mud Hut lists more than
 *  one installed version of the app here. With one, Mud Hut picks it and Collider names nothing. */
export function removeVersion(rows, row) {
  const same = (rows ?? []).filter((r) => r?.id === row?.id && r.installed);
  if (same.length <= 1) return null;
  const v = row.installed.year ?? row.installed.version;
  return v == null || v === "" ? null : String(v);
}

/** The version the dialog names: the year Mud Hut's dry run reports ("2026"), else its build. */
export function versionLabel(would, row) {
  const y = would?.year ?? row?.installed?.year;
  if (y != null && y !== "") return String(y);
  return String(would?.version ?? row?.installed?.label ?? row?.installed?.version ?? "");
}

/** Mud Hut's remove stages in words; an unknown token shows Mud Hut's own message. */
const STAGE_KEYS = {
  remove: "Removing it with Adobe's uninstaller…",
  provision: "Updating the menu entries…",
};
export function stageText(ev, t = defaultTranslate) {
  if (ev?.event === "note") return ev.msg ?? null;
  const key = STAGE_KEYS[ev?.stage];
  return key ? t(key) : (ev?.msg ?? null);
}

/** Mud Hut's terminal object (or a thrown error) -> { state, message, ... }.
 *  state: "ready" (dry run said what it would remove), "removed", "refused" (Mud Hut changed
 *  nothing: an Adobe app is open, a copy without records, ...), "failed". */
export function removeOutcome(r, err = null) {
  if (err != null || !r) return { state: "failed", message: err != null ? String(err) : null, prefixChanged: null };
  if (r.ok === true && r.dry_run === true) {
    return { state: "ready", would: r.would_remove ?? {}, settingsKept: r.settings_kept !== false };
  }
  if (r.ok === true) {
    const one = (r.removed ?? [])[0] ?? {};
    return { state: "removed", removed: one, leftInPlace: one.left_in_place ?? null,
             provisioned: r.provisioned !== false, settingsKept: r.settings_kept !== false };
  }
  const refused = r.prefix_changed === false || r.exit === 3 || r.code === "app-running";
  return { state: refused ? "refused" : "failed", message: r.message ?? null, code: r.code ?? null,
           appsRunning: r.apps_running ?? [], prefixChanged: r.prefix_changed ?? null };
}

/**
 * What the dialog shows. ctx = {
 *   name, prefixName, row,
 *   version: the --version Collider passes (set only when more than one version is installed),
 *   phase: "checking" | "ready" | "removing" | "done",
 *   dry:   removeOutcome of the dry run (when it came back),
 *   result: removeOutcome of the removal (phase "done"),
 *   appsRunning: Mud Hut's fresh list of open Adobe apps in the prefix,
 *   progress: the latest stage text while removing }
 * Returns { title, lines, folder, block, blockCls, confirm, cancel, canConfirm, canCancel, busy }.
 */
export function removeDialogModel(ctx, t = defaultTranslate) {
  const { name, prefixName, row, phase, dry, result, appsRunning = [], progress = null, version: picked = null } = ctx;
  const would = dry?.state === "ready" ? dry.would : null;
  const version = versionLabel(would, row);
  const m = { title: t("Remove {name} {version}?", { name, version }), lines: [], folder: null, block: null,
              blockCls: "warn", confirm: t("Remove"), cancel: t("Cancel"), canConfirm: false, canCancel: true, busy: false };

  if (phase === "checking") {
    m.lines.push(t("Asking Mud Hut what it would remove…"));
    m.busy = true;
    return m;
  }
  if (phase === "removing") {
    m.title = t("Removing {name} {version}…", { name, version });
    m.lines.push(progress ?? t("Removing it with Adobe's uninstaller…"));
    m.lines.push(t("Keep Collider open until it is done."));
    m.canCancel = false;
    m.busy = true;
    return m;
  }
  if (phase === "done" && result) {
    if (result.state === "removed") {
      m.title = t("{name} {version} was removed", { name, version });
      m.lines.push(t("Your settings, presets and plug-ins stay."));
      if (result.leftInPlace) m.lines.push(t("Adobe's uninstaller left some files in its folder; Mud Hut does not delete them: {dir}", { dir: result.leftInPlace }));
      if (!result.provisioned) m.lines.push(t("Its menu entry may remain: updating the menu entries failed."));
    } else {
      m.title = result.state === "refused" ? t("{name} {version} was not removed", { name, version })
        : t("Removing {name} {version} failed", { name, version });
      m.block = result.message ?? t("Mud Hut gave no reason.");
      m.blockCls = result.state === "refused" ? "warn" : "bad";
    }
    m.cancel = t("Close");
    return m;
  }
  // phase "ready": the dry run came back.
  if (!would) {
    // Mud Hut refused even the dry run (a copy without Adobe's records, two versions, not installed,
    // ...): its sentence says why, and nothing can be confirmed.
    m.title = t("{name} {version} can't be removed here", { name, version });
    m.block = dry?.message ?? t("Mud Hut gave no reason.");
    m.blockCls = dry?.state === "refused" ? "warn" : "bad";
    m.cancel = t("Close");
    return m;
  }
  m.lines.push(t("Adobe's uninstaller removes {name} {version} ({build}) from “{prefix}”, as Creative Cloud's Remove does.",
                 { name, version, build: would.version ?? "", prefix: prefixName }));
  m.folder = would.dir ?? null;
  if (dry.settingsKept) m.lines.push(t("Your settings, presets and plug-ins stay."));
  // With another version left, the app keeps its menu entry (it now opens that version).
  m.lines.push(picked ? t("Its other versions and the other apps in this prefix are not touched.")
    : t("Its menu entry is removed too. Other apps in this prefix are not touched."));
  if (appsRunning.length) {
    m.block = t("Close {apps} first. {verb} needs every Adobe app in “{prefix}” closed.",
                { apps: joinNames(appsRunning, t), verb: t("Removing"), prefix: prefixName });
  }
  m.canConfirm = !appsRunning.length;
  return m;
}
