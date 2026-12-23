import { t as defaultTranslate, joinAnd } from "./i18n/index.js";
// lib/plugin-remove.js
//
// Remove on the Plugins page: pure helpers, no Svelte runes and no Tauri, so `node --test` runs them
// (plugin-remove.test.js). `neutron plugins remove` decides everything: what may be removed (its `items`
// in `plugins list`), whether files go to the trash or a program's own uninstaller runs, and what it
// refuses. These only find a row's item and choose how the CLI's answer reads. An answer Collider has no
// words for is shown in the CLI's own.

/** The `items` entry behind a row, or undefined: then the row has no Remove. A CLI without
 *  `plugins remove` gives no `items` at all, so none of its rows has one. */
export function itemFor(inv, { path = null, id = null, program = null }) {
  return (inv?.items ?? []).find((i) =>
    path ? i.path === path : id ? i.id === id : i.kind === "program" && i.name === program);
}

/** One app's own plugins and scripts, which only `items` has: [["photoshop-plugins", [item, ...]], ...],
 *  keyed as `plugins folder` names their folders. */
export function appSections(inv) {
  const out = new Map();
  for (const i of inv?.items ?? []) {
    if (!i.app) continue;
    const key = `${i.app}-${i.kind === "app-script" ? "scripts" : "plugins"}`;
    out.set(key, [...(out.get(key) ?? []), i]);
  }
  return [...out];
}

/** `neutron plugins remove`'s answer (or a thrown error) -> { state, ... }: "ready" (a dry run said what
 *  it would do), "removed", or "refused" (nothing changed, or an uninstaller did not finish). */
export function pluginOutcome(r, err = null) {
  if (err != null || !r) return { state: "refused", message: err != null ? String(err) : null, running: [], owners: [] };
  const say = { action: r.action, link: !!r.link, listed: !!r.registry?.length, maybe: r.maybe_installed_by ?? [],
                also: r.programs ?? [], note: r.note ?? null, trash: r.trash ?? null };
  if (r.ok) return { state: r.dry_run ? "ready" : "removed", ...say };
  return { state: "refused", message: r.reason ?? null, running: r.running ?? [], owners: r.installed_by ?? [] };
}

const sentence = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * What the dialog shows. ctx = { item, prefixName, phase: "checking" | "ready" | "removing" | "done",
 *   dry: pluginOutcome of the dry run, result: pluginOutcome of the removal }
 * Returns { title, lines, path, block, blockCls, instead, recheck, confirm, cancel, canConfirm, canCancel, busy }.
 * `instead`: the program to uninstall in its place ({id, name}), offered as a button.
 */
export function pluginRemoveModel({ item, prefixName, phase, dry, result }, t = defaultTranslate, lang = "en") {
  const name = item.name;
  const m = { title: t("Remove {name}?", { name }), lines: [], path: null, block: null, blockCls: "warn", instead: null,
              recheck: false, confirm: t("Remove"), cancel: t("Cancel"), canConfirm: false, canCancel: true, busy: false };
  const program = (dry?.action ?? (item.kind === "program" ? "uninstall" : "trash")) === "uninstall";

  if (phase === "checking") {
    m.lines.push(t("Checking what would be removed…"));
    m.busy = true;
    return m;
  }
  if (phase === "removing") {
    m.title = t("Removing {name}…", { name });
    m.lines.push(program ? t("Running its uninstaller. If it opens a window, follow it to the end; this waits until it is done.")
                         : t("Moving it to the trash…"));
    if (program) m.lines.push(t("Keep Collider open until it is done."));
    m.canCancel = false;
    m.busy = true;
    return m;
  }
  const answer = phase === "done" ? result : dry;
  if (answer?.state === "removed") {
    m.title = t("{name} was removed", { name });
    if (program) {
      m.lines.push(t("Its own uninstaller removed it."));
      if (answer.note) m.lines.push(answer.note);
    } else {
      m.lines.push(t("It is in the trash. You can restore it from your file manager's Trash until you empty it."));
      if (answer.listed) m.lines.push(t("Adobe's list of plugins no longer names it, and restoring does not change that: to have it again, install it again."));
    }
    m.cancel = t("Close");
    return m;
  }
  if (answer?.state !== "ready") {
    const owners = answer?.owners ?? [];
    m.title = phase === "done" ? t("{name} was not removed", { name })
      : owners.length ? t("{name} is part of a program", { name }) : t("{name} can't be removed now", { name });
    m.cancel = t("Close");
    if (owners.length) {
      m.block = t("It belongs to {program}, which has its own uninstaller. Uninstall that instead, so nothing of it is left behind.",
                  { program: joinAnd(owners.map((o) => o.name), lang) });
      if (owners.length === 1 && owners[0].removable) m.instead = owners[0];
    } else {
      m.block = sentence(answer?.message) ?? t("Neutron gave no reason.");
      m.recheck = phase === "ready" && !!answer?.running?.length;
    }
    return m;
  }
  // The dry run came back: nothing has changed yet.
  m.canConfirm = true;
  if (program) {
    m.lines.push(t("{name} is removed from “{prefix}” with its own uninstaller. If the uninstaller opens a window, follow it to the end.",
                   { name, prefix: prefixName }));
    if (answer.also.length) m.lines.push(t("It also takes out {programs}.", { programs: joinAnd(answer.also, lang) }));
    m.confirm = t("Uninstall");
    return m;
  }
  m.path = item.path;
  m.confirm = t("Move to trash");
  if (answer.link) {
    m.lines.push(t("{name} is a link. Only the link moves to the trash; the files it points to stay where they are.", { name }));
  } else {
    m.lines.push(t("{name} moves from “{prefix}” to the trash. You can restore it from your file manager's Trash until you empty the trash.",
                   { name, prefix: prefixName }));
  }
  if (answer.listed) m.lines.push(t("It is also taken out of Adobe's list of plugins, which restoring does not undo: to have it again, install it again."));
  if (answer.maybe.length) {
    m.block = t("{program} is installed here too. If it put this plugin there, uninstall it instead: that takes all of it out.",
                { program: joinAnd(answer.maybe.map((o) => o.name), lang) });
    if (answer.maybe.length === 1) m.instead = answer.maybe[0];
  }
  return m;
}
