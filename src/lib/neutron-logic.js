import { t as defaultTranslate } from "./i18n/index.js";
// lib/neutron-logic.js
//
// Pure helpers for Preferences > Neutron (update and uninstall): no Svelte and no Tauri, so
// `node --test` runs them (neutron-logic.test.js). They turn the CLI's answers into what the page
// shows; reasons and hints are shown as the CLI wrote them.

// The `cli` step of a Neutron from a distribution package always has a note: "managed by ...; update it
// with: ...", and "<version> is out; update ... with: ..." only when that package is behind.
const packageBehind = (cli) => cli?.status === "package" && / is out; /.test(cli.note ?? "");

const stepOf = (result, name) => result?.steps?.find((s) => s.step === name);

/**
 * What a finished `neutron update` says: [{ text, warn }]. A step can be ok and still not have
 * updated anything: a runtime that needs a newer CLI is "kept" (`needs_newer_cli` has the reason and
 * what to do), a CLI from a distribution package that is behind only names the newer version, and a prefix with an
 * app open in it is skipped (the `prefixes` step's `detail`). "Up to date" only when none of these.
 */
export function updateSummary(result, t = defaultTranslate) {
  const out = [];
  const runtime = stepOf(result, "neutron-wine"), cli = stepOf(result, "cli");
  const needs = result?.needs_newer_cli;
  if (needs || runtime?.status === "kept") {
    const why = needs ? [needs.reason, needs.hint].filter(Boolean).join(". ") : runtime.note ?? "";
    out.push({ text: `${t("The newest runtime was not installed.")} ${why}`.trim(), warn: true });
  }
  if (packageBehind(cli)) out.push({ text: cli.note, warn: true });
  const prefixes = stepOf(result, "prefixes")?.detail;
  if (prefixes) out.push({ text: `${t("Update finished. Prefixes:")} ${prefixes}`, warn: true });
  if (!out.length) out.push({ text: t("Up to date. Prefixes were moved to the newest runtime."), warn: false });
  return out;
}

/** The runtime needs a newer CLI and this update just installed one (`before`: the version it ran
 *  as): running the update once more gets the runtime. */
export function shouldUpdateAgain(result, before) {
  const cli = stepOf(result, "cli");
  return !!(result?.needs_newer_cli && before && cli?.version && cli.version !== before && cli.status !== "package");
}

/** What a finished uninstall says: [{ text, warn }]. `ok:false`: what is in `failed` is still there. */
export function uninstallSummary(result, t = defaultTranslate) {
  const n = result?.removed ?? 0;
  const failed = result?.failed ?? [];
  const partly = result?.ok === false || failed.length > 0;
  const parts = [partly ? t("Neutron is only partly uninstalled ({n} items removed). These could not be removed:", { n })
                        : t("Neutron was uninstalled ({n} items removed).", { n })];
  const prefixes = result?.prefixes_trashed?.length ? t("Your prefixes are in the trash.")
    : result?.prefixes_not_removed?.length ? t("Your prefixes were kept.") : null;
  if (prefixes) parts[partly ? "unshift" : "push"](prefixes);
  return [{ text: parts.join(" "), warn: partly }, ...failed.map((f) => ({ text: String(f), warn: true }))];
}
