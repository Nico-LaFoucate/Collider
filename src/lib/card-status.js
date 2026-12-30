// The one status line of an app card. Every card has the same height whatever it has to say: one line of pills, the most
// important first, what doesn't fit behind a "+2" pill, and all of it in full in a popover (AppCard.svelte).
import { t as defaultTranslate } from "./i18n/index.js";

/**
 * The pills of a card, most important first: { key, text, cls, title, full, detail, detailCls, button, log, progress }.
 *   text    what the pill says; `full` (else `text`) heads the entry in the popover
 *   detail  the sentence that belongs to it; a pill with one opens the popover
 *   button  { label, run: "back" | "again", disabled, title }
 *   progress { pct, detail }: a job on this app, drawn as a bar in the pill
 * uv: cardView's answer. problem: installedProblem's. speech: speechNoteView's. locked: Launch waits for another job.
 * valid: the prefix (true, false, null = not checked). displayFix: "applied" | "pending" | null. run: what a running app reports.
 */
export function cardStatus({ uv, problem = null, speech = null, locked = false, reason = null, error = null, backWait = null,
                             valid = null, displayFix = null, run = null }, t = defaultTranslate) {
  const out = [];
  const add = (key, text, cls, more = {}) => out.push({ key, text, cls, ...more });
  const pill = (key) => uv.pills.find((p) => p.key === key);

  if (valid === false) add("prefix", t("Invalid prefix"), "bad");
  if (run?.neutronWine === false) add("wine", t("⚠ Neutron wine missing"), "bad", { detail: t("Neutron wine not found — playback/HiDPI fixes are inactive") });
  if (error) add("error", t("Launch problem"), "bad", { detail: error, detailCls: "bad" });
  // While a job works on this app, its known problem is what the job is about to change.
  if (problem && !uv.progress) {
    add("problem", t("Known problem"), "warn", { detail: [problem.text, problem.why].filter(Boolean).join(" "),
      button: problem.button ? { label: problem.button, run: "back", disabled: !!backWait, title: backWait } : null });
  }
  if (uv.progress) {
    const p = uv.progress, doing = pill("job")?.text ?? "";
    // It waits for the user: what to do, in words short enough to be read whole; which apps, in the popover.
    add("job", p.waiting ? t("Close apps to finish") : p.text || doing, p.waiting ? "warn" : "", { full: doing, detail: p.text || null, progress: { pct: p.pct, detail: p.detail } });
  } else if (locked && uv.launchLock) {
    add("wait", uv.launchWait ?? uv.launchLock, "", { full: t("Launch waits"), detail: uv.launchLock });
  }
  if (uv.outcomePill || uv.note) {
    // Nothing happened ("Close After Effects first."): there is no name for it, so the sentence itself, cut off if need be.
    const o = uv.outcomePill ?? { text: uv.note, cls: uv.noteCls };
    add("outcome", o.text, o.cls, { detail: uv.outcomePill ? uv.note : null, detailCls: uv.noteCls, log: uv.log,
                                    button: uv.again ? { label: uv.again, run: "again", disabled: false, title: null } : null });
  }
  if (speech && !uv.progress) {
    add("speech", speech.button ? t("No Speech to Text language") : t("Speech to Text"), speech.cls, { detail: speech.text });
  }
  const up = pill("update"), year = pill("yearly");
  if (up) add("update", up.short ?? up.text, up.cls, { full: up.text, detail: reason });
  if (run?.display === "x11") add("x11", "X11", "warn", { detail: t("X11 session: X11 support is experimental, and Neutron's Wayland fixes are off.") });
  if (displayFix === "pending") add("fix", t("Display fix pending"), "quiet", { title: t("Applied automatically before Premiere launches") });
  if (year) add("yearly", year.text, year.cls, { title: year.title });
  if (run?.display === "wayland") add("wayland", "Wayland", "ok quiet");
  if (displayFix === "applied") add("fix", t("Display fix"), "ok quiet", { title: t("Applied automatically before Premiere launches") });
  // Only when there is nothing else to say. `valid` says the prefix exists; its health is doctor's, in the sidebar.
  if (!out.length) add("prefix", valid ? t("Prefix valid") : t("Not checked"), valid ? "ok quiet" : "quiet");
  return out;
}

/** How many of the pills (their natural `widths`) stand in `room` pixels, with a "+n" pill of `more` pixels when some
 *  don't. Always at least one: the first is cut off with an ellipsis when it is too long. */
export function fitPills(widths, room, more, gap = 6) {
  const sum = (n) => widths.slice(0, n).reduce((a, w) => a + w, 0) + gap * Math.max(0, n - 1);
  if (sum(widths.length) <= room) return widths.length;
  let n = widths.length - 1;
  while (n > 1 && sum(n) + gap + more > room) n--;
  return Math.max(1, n);
}
