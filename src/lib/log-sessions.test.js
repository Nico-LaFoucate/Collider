import test from "node:test";
import assert from "node:assert/strict";
import { openLog, showLog, hideLog, closeLog, logFor, logStarted, logLaunched, logEnded, logChannels } from "./log-sessions.js";

const ps = { id: "photoshop", name: "Photoshop" }, ai = { id: "illustrator", name: "Illustrator" };
const visible = (l) => l.filter((s) => !s.hidden).map((s) => s.id);

test("a hidden log stays in the list and can be shown again", () => {
  const l = [];
  openLog(l, ps, "/p", 1); logStarted(l, 1); logLaunched(l, 1, 42); hideLog(l, 1);
  assert.deepEqual(visible(l), []);
  assert.equal(logFor(l, "/p", "photoshop").pid, 42);
  showLog(l, 1);
  assert.deepEqual(visible(l), [1]);
});

test("the menu brings back the window of a running launch, and starts afresh after it ended", () => {
  const l = [];
  openLog(l, ps, "/p", 1); logStarted(l, 1); hideLog(l, 1);
  assert.equal(openLog(l, ps, "/p", 2), 1);
  logEnded(l, 1);
  assert.equal(openLog(l, ps, "/p", 3), 3);
  assert.deepEqual(l.map((s) => s.id), [3]);
});

test("one window at a time: a started one becomes a bar, an unstarted one closes", () => {
  const l = [];
  openLog(l, ps, "/p", 1); logStarted(l, 1);
  openLog(l, ai, "/p", 2);
  assert.deepEqual(visible(l), [2]);
  assert.equal(l.length, 2);
  showLog(l, 1);
  assert.deepEqual(l.map((s) => s.id), [1]);
});

test("the same app in another prefix has its own log", () => {
  const l = [];
  openLog(l, ps, "/a", 1); logStarted(l, 1);
  openLog(l, ps, "/b", 2);
  assert.equal(logFor(l, "/a", "photoshop").id, 1);
  assert.equal(logFor(l, "/b", "photoshop").id, 2);
  assert.equal(logFor(l, "/c", "photoshop"), null);
});

test("an ended log comes back by itself, but not over the one being read", () => {
  const l = [];
  openLog(l, ps, "/p", 1); logStarted(l, 1); hideLog(l, 1); logEnded(l, 1);
  assert.deepEqual(visible(l), [1]);
  const m = [];
  openLog(m, ps, "/p", 1); logStarted(m, 1);
  openLog(m, ai, "/p", 2); logStarted(m, 2);
  logEnded(m, 1);
  assert.deepEqual(visible(m), [2]);
  assert.equal(m[0].live, false);
  closeLog(m, 1);
  assert.deepEqual(m.map((s) => s.id), [2]);
});

test("channels: Wine's fixme messages are added first, once, and only when asked for", () => {
  assert.equal(logChannels("", false), "");
  assert.equal(logChannels(" +tooltips ", false), "+tooltips");
  assert.equal(logChannels("", true), "fixme+all");
  assert.equal(logChannels("+tooltips,-fixme", true), "+tooltips,-fixme");
  assert.equal(logChannels("+tooltips", true), "fixme+all,+tooltips");
});
