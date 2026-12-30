// The version choice of a fresh download install. His call (2026-10-24): "users should still be able
// to download an untested version if they choose to do so as long as they're aware that it's
// untested". Mud Hut installs the newest build Neutron has tested; its plan (`install --dry-run`)
// also names Adobe's newest build when that is another one, which the user may choose instead.

export const UNTESTED_HELP = "Not yet tested by Neutron. There may be issues we are currently unaware of.";

/** Mud Hut's plan -> null when there is nothing to choose (the planned build is Adobe's newest, or
 *  Neutron has never tested the app, as with the experimental ones), else
 *  { tested: { label }, newest: { label } }. */
export function versionChoice(plan) {
  if (!plan || plan.ok === false || plan.verified !== true || !plan.newest) return null;
  return {
    tested: { label: plan.label ?? plan.product_version },
    newest: { label: plan.newest_label ?? plan.newest },
  };
}

/** A plan that failed because Adobe offers no build Neutron has tested (Mud Hut's error event with
 *  `code: "unverified"`; matched by code, so rewording the sentence cannot break it)
 *  -> { tested: null, newest: { label: null } }: the only choice is the untested build.
 *  Any other failure -> null (shown as an error). */
export function untestedOnlyChoice(error) {
  return error?.code === "unverified" ? { tested: null, newest: { label: null } } : null;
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
