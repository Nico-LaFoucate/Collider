// The "Launch with log…" windows of the whole page (LogHost.svelte shows them), one per app and prefix. They do not
// live in the app's card: the card is gone while another tab or prefix is open, and the log went with it.
// One window at a time: showing one turns the others into a small bar with a Show button.

const same = (s, prefix, appId) => s.prefix === prefix && s.app.id === appId;

export const logFor = (list, prefix, appId) => list.find((s) => same(s, prefix, appId)) ?? null;

/** Show `id`. Another window turns into a bar; one whose app was never started has nothing to keep and closes. */
export function showLog(list, id) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].id === id) list[i].hidden = false;
    else if (list[i].started) list[i].hidden = true;
    else list.splice(i, 1);
  }
}

/** The menu's "Launch with log…": the window of a launch that is still going, or a new, empty one. */
export function openLog(list, app, prefix, id) {
  const old = logFor(list, prefix, app.id);
  if (old?.live) { showLog(list, old.id); return old.id; }
  if (old) closeLog(list, old.id);
  list.push({ id, app: { id: app.id, name: app.name }, prefix, hidden: false, started: false, live: false, pid: null });
  showLog(list, id);
  return id;
}

export function closeLog(list, id) {
  const i = list.findIndex((s) => s.id === id);
  if (i >= 0) list.splice(i, 1);
}

export function hideLog(list, id) {
  const s = list.find((x) => x.id === id);
  if (s) s.hidden = true;
}

export function logStarted(list, id) {
  const s = list.find((x) => x.id === id);
  if (s) { s.started = true; s.live = true; s.pid = null; }
}

export function logLaunched(list, id, pid) {
  const s = list.find((x) => x.id === id);
  if (s) s.pid = pid;
}

/** The app closed or failed to start: its window comes back, unless the user is reading another one. */
export function logEnded(list, id) {
  const s = list.find((x) => x.id === id);
  if (!s) return;
  s.live = false;
  if (!list.some((x) => !x.hidden)) s.hidden = false;
}

/** The debug channels for the launch. Neutron leaves Wine's fixme messages out; `fixme` puts them back, before the
 *  user's own channels so that those still win. */
export function logChannels(channels, fixme) {
  const own = String(channels ?? "").trim();
  if (!fixme || /fixme/.test(own)) return own;
  return own ? `fixme+all,${own}` : "fixme+all";
}
