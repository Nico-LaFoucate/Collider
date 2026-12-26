// The open "Launch with log…" windows (log-sessions.js has the rules, LogHost.svelte draws them).
import * as sessions from "$lib/log-sessions.js";

export const logs = $state({ list: [] });
let next = 1;

export const openLogFor = (app, prefix) => sessions.openLog(logs.list, app, prefix, next++);
