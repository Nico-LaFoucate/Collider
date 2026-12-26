// The text "Launch with log…" collects (LogWindow.svelte): every line the app and Wine print, kept in memory only
// until the user saves or copies it. A Wine trace prints thousands of lines a second, so the buffer has a ceiling
// (the oldest lines go first, and are counted) and the window shows only the newest lines.

export const LOG_KEEP_CHARS = 32 * 1024 * 1024;
export const LOG_SHOW_LINES = 2000;

export function createLogBuffer(limit = LOG_KEEP_CHARS) {
  return { lines: [], chars: 0, dropped: 0, limit };
}

/** Add lines; past the ceiling drop the oldest (never the newest line), counting them in `dropped`. */
export function appendLines(buf, lines) {
  for (const l of lines ?? []) {
    const s = String(l);
    buf.lines.push(s);
    buf.chars += s.length + 1;
  }
  let i = 0;
  while (buf.chars > buf.limit && i < buf.lines.length - 1) {
    buf.chars -= buf.lines[i].length + 1;
    i++;
  }
  if (i) {
    buf.lines.splice(0, i);
    buf.dropped += i;
  }
  return buf;
}

/** The newest `n` lines, for the window. */
export function tailText(buf, n = LOG_SHOW_LINES) {
  return buf.lines.slice(-n).join("\n");
}

/** Everything kept, for Copy and Save log…, with a first line saying when lines were dropped. */
export function fullText(buf, droppedNote = null) {
  const head = buf.dropped && droppedNote ? droppedNote + "\n" : "";
  return head + buf.lines.join("\n") + (buf.lines.length ? "\n" : "");
}

/** The name Save log… offers: `<app>-YYYYmmdd-HHMMSS.log`, the CLI's own log name minus the prefix. */
export function logFileName(appId, d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const safe = String(appId).replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${safe}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.log`;
}
