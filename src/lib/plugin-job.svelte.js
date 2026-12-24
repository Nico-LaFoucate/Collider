// lib/plugin-job.svelte.js
//
// The running plugin install and the results so far. They live here and not in the Plugins tab,
// which is gone while another tab is open: a vendor's installer can take minutes, and its failure
// has to be there when the user comes back. The page also reads it before Collider closes.

import { pluginsInstall } from "$lib/api.js";

export const plug = $state({
  running: null,   // null | { prefix, installer }: one install at a time (`installer`: a vendor's .exe or .msi)
  results: {},     // prefix -> { rows: the engine's per-file verdicts, note }, until the user clears them
});

/** Install `files` into `prefix`; the verdicts, or the reason for each file, end up in plug.results. */
export async function runPluginInstall(prefix, files, app) {
  if (plug.running) return;
  plug.running = { prefix, installer: files.some((p) => /\.(exe|msi)$/i.test(p)) };
  let rows, note = null;
  try {
    const r = await pluginsInstall(prefix, files, app);
    rows = r.installed ?? [];
    if (rows.some((x) => x.ok)) note = r.note;
  } catch (e) {
    rows = files.map((f) => ({ file: f, ok: false, reason: String(e) }));
  }
  const old = plug.results[prefix];
  plug.results[prefix] = { rows: [...(old?.rows ?? []), ...rows], note: note ?? old?.note ?? null };
  plug.running = null;
}
