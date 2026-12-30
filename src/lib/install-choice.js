// The version choice of a fresh download install. Mud Hut installs Adobe's newest build that has no known problem on Neutron
// (the owner's decision, 2026-12-29); its plan (`install --dry-run`) lists what else Adobe offers (`versions`).

/** Mud Hut's plan -> null when there is nothing to choose or to say (one version, or a Mud Hut up to 0.3.16, which lists
 *  none), else { rows: [{ value, label, reason }], value }. `value`: "" for the version the plan is for, which is preselected,
 *  else the major `--version` takes; null for one with a known problem (`reason`), which cannot be chosen. */
export function versionChoice(plan) {
  const all = plan && plan.ok !== false && Array.isArray(plan.versions) ? plan.versions : [];
  if (all.length < 2) return null;
  return { value: "", rows: all.map((v) => ({
    value: v.blocked_reason ? null : v.build === plan.product_version ? "" : String(v.major),
    label: v.label ?? v.build, reason: v.blocked_reason ?? null })) };
}

/** The English Speech to Text option of a fresh install, from Mud Hut's plan: { bytes, out, code } or null when there is nothing to
 *  choose (another app, an older Mud Hut, no English pack for this version, or the pack is installed already).
 *  `out`: Mud Hut would leave it out now, `code` says why (a full disk). Without a plan (it failed) `supported` decides, without a size. */
export function englishOption(plan, id, supported) {
  if (id !== "premiere") return null;
  const sp = plan?.speech_packs;
  const pack = [...(sp?.would_add ?? []), ...(sp?.not_added ?? [])].find((p) => p.lang === "en");
  if (pack && plan.dry_run === true) return { bytes: pack.download_bytes ?? null, out: !sp.would_add?.includes(pack), code: sp.reason_code ?? null };
  return !plan && supported ? { bytes: null, out: false, code: null } : null;
}

/** Where "Install into" starts: the prefix in use, so an app joins the user's other apps. The default
 *  folder for a new prefix only when no prefix is in use (`valid`: its folder is there). */
export const mudHutTarget = (selected, valid, defaultNew) => (valid && selected ? selected : defaultNew);

/** The folder suggested for a new prefix: the default, or "<default>-2", "-3", ... when a known prefix
 *  (`taken`: their paths) is already there. */
export function newPrefixPath(defaultNew, taken) {
  if (!defaultNew) return "";
  let path = defaultNew;
  for (let n = 2; taken.includes(path); n++) path = `${defaultNew}-${n}`;
  return path;
}
