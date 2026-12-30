import { test } from "node:test";
import assert from "node:assert/strict";
import { cardStatus, fitPills } from "./card-status.js";

const uv = (o = {}) => ({ pills: [], outcomePill: null, progress: null, button: null, launchLock: null, note: null, noteCls: "", log: null, again: null, ...o });
const update = { key: "update", text: "Update 26.5 → 26.6", short: "26.5 → 26.6", cls: "warn" };
const yearly = { key: "yearly", text: "2027 version available", cls: "", title: "T" };
const keys = (o) => cardStatus(o).map((i) => i.key);

test("the most important pill is first, and Prefix valid shows only when there is nothing else", () => {
  assert.deepEqual(cardStatus({ uv: uv(), valid: true }).map((i) => i.text), ["Prefix valid"]);
  assert.deepEqual(cardStatus({ uv: uv() }).map((i) => i.text), ["Not checked"]);
  const problem = { text: "It has a known problem.", button: "Go back to Premiere Pro 26.5", why: null };
  const all = { uv: uv({ pills: [yearly, update], outcomePill: { text: "Not updated", cls: "warn" } }), problem, valid: true, displayFix: "pending" };
  assert.deepEqual(keys(all), ["problem", "outcome", "update", "fix", "yearly"]);
  assert.deepEqual(keys({ ...all, valid: false })[0], "prefix");
  assert.deepEqual(cardStatus({ ...all, backWait: "Wait." })[0].button, { label: problem.button, run: "back", disabled: true, title: "Wait." });
});

test("a job on this app is one pill with its bar, and another app's job says what Launch waits for", () => {
  const job = uv({ pills: [{ key: "job", text: "Updating…", cls: "warn" }], progress: { pct: 40, text: "Downloading Premiere Pro", detail: "1 of 2 GB", waiting: false }, launchLock: "Wait for it." });
  const [i, ...rest] = cardStatus({ uv: job, problem: { text: "x" }, speech: { text: "y", cls: "" }, locked: true, valid: true });
  assert.deepEqual([i.text, i.full, i.progress, rest], ["Downloading Premiere Pro", "Updating…", { pct: 40, detail: "1 of 2 GB" }, []]);
  const wait = cardStatus({ uv: uv({ progress: { pct: 64, text: "Premiere Pro is downloaded. Close After Effects to finish.", waiting: true } }) })[0];
  assert.deepEqual([wait.text, wait.detail], ["Close apps to finish", "Premiere Pro is downloaded. Close After Effects to finish."]);
  const [w] = cardStatus({ uv: uv({ launchLock: "Wait for Premiere Pro to finish.", launchWait: "Waiting for Premiere Pro" }), locked: true, valid: true });
  assert.deepEqual([w.key, w.text, w.detail], ["wait", "Waiting for Premiere Pro", "Wait for Premiere Pro to finish."]);
});

test("everything a card used to print is still there in the popover", () => {
  const items = cardStatus({ uv: uv({ pills: [update], note: "Media Encoder went back too.", outcomePill: { text: "Back on 26.5", cls: "ok" }, again: "Update the others again…", log: "/log" }),
    reason: "Mud Hut can't.", error: "RAW", speech: { cls: "warn", text: "No pack.", button: "Add English" }, run: { display: "x11", neutronWine: false }, valid: true });
  const of = (k) => items.find((i) => i.key === k);
  assert.deepEqual([of("error").detail, of("outcome").detail, of("outcome").log, of("outcome").button.run, of("speech").detail, of("update").detail], ["RAW", "Media Encoder went back too.", "/log", "again", "No pack.", "Mud Hut can't."]);
  assert.ok(of("x11").detail && of("wine").detail);
  // Nothing happened: the sentence is the pill.
  assert.equal(cardStatus({ uv: uv({ note: "Close After Effects first.", noteCls: "warn" }), valid: true })[0].text, "Close After Effects first.");
});

test("fitPills: all, or as many as leave room for +n, and never none", () => {
  assert.equal(fitPills([80, 90], 220, 26), 2);
  assert.equal(fitPills([80, 90, 100], 220, 26), 2);
  assert.equal(fitPills([80, 120, 100], 220, 26), 1);
  assert.equal(fitPills([400, 90], 220, 26), 1);
  assert.equal(fitPills([400], 220, 26), 1);
});
