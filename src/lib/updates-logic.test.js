// Tests for lib/updates-logic.js. Run: node --test src/lib/
// Fixtures follow CONTRACT.md's check-updates and update shapes.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ukey, upToSize, downloadDetail, joinNames, majorOf, updateAllPlan, cardView, prefixSummary, readyCount,
  dialogModel, dialogAction, outcomeFromAppResult, outcomeFromTerminal, outcomeFromLastUpdate,
  outcomeFromInstall, outcomeNote, SPEECH_LABEL, SPEECH_HELP, pickRow, rowKey, ykey, outcomeFor, sameYear, newestBuilds, blockedLines, installedProblem,
  readyUpdates, backTarget, backLabel, outcomeFromRollback, outcomePill, backBlocked, againRows, relatedRows, activeUpdate, waitSentence, pickKey,
} from "./updates-logic.js";
import { readFileSync } from "node:fs";

// `mudhut --json check-updates --offline` as the finished Mud Hut (build 3c6e464) printed it for
// two lab copies and a bad path (lab paths shortened to /lab).
const REAL = JSON.parse(readFileSync(new URL("./fixtures/check-updates-mudhut-3c6e464.json", import.meta.url), "utf8"));

// A Premiere row: an update and a new yearly version (`verified` as Mud Hut up to 0.3.16 means it).
const premiere = () => ({
  id: "premiere", name: "Premiere Pro", sap: "PPRO",
  installed: { version: "26.3.0.12", base: "26.0", year: 2026, managed_by: "hdpim" },
  update: { kind: "in_place", to: "26.5.2.3", label: "26.5.2", verified: true, download_bytes: 187000000,
            can_update: true, blocked_reason: null },
  newer_unverified: null,
  new_major: { year: 2027, to: "27.0.0.40", label: "2027", verified: false },
  related: ["aftereffects", "mediaencoder"],
});
const aftereffects = () => ({
  id: "aftereffects", name: "After Effects", installed: { version: "26.3.0.5", year: 2026, managed_by: "windows-copy" },
  update: { kind: "in_place", to: "26.5.0.9", label: "26.5", verified: true, download_bytes: 2400000000, can_update: true },
  newer_unverified: null, new_major: null, related: ["premiere"],
});
const photoshop = () => ({
  id: "photoshop", name: "Photoshop", installed: { version: "27.0.1.4", year: 2026, managed_by: "hdpim" },
  update: { kind: "in_place", to: "27.1.0.3", label: "27.1", verified: false, download_bytes: 900000000, can_update: true },
  newer_unverified: null, new_major: null, related: [],
});
const upToDate = () => ({
  id: "illustrator", name: "Illustrator", installed: { version: "30.0.0.1", year: 2026, managed_by: "hdpim" },
  update: null, newer_unverified: null, new_major: null, related: [],
});
const pstate = (apps, extra = {}) => ({ prefix: "/p", ok: true, apps_running: [], update_in_progress: null,
                                        last_update: null, apps, ...extra });

test("keys are per prefix, never the app id alone", () => {
  assert.notEqual(ukey("/home/u/.premiere2025", "premiere"), ukey("/home/u/Adobe2026", "premiere"));
});

test("sizes and names read plainly", () => {
  // An upper bound, rounded UP so it never understates.
  assert.equal(upToSize(187000000), "up to 187 MB");
  assert.equal(upToSize(186100001), "up to 187 MB");
  assert.equal(upToSize(3100000000), "up to 3.1 GB");
  assert.equal(upToSize(3840000000), "up to 3.9 GB", "3.84 GB must not read as 3.8");
  assert.equal(upToSize(2000000000), "up to 2 GB");
  assert.equal(upToSize(null), null);
  assert.equal(joinNames(["Premiere Pro"]), "Premiere Pro");
  assert.equal(joinNames(["Premiere Pro", "After Effects"]), "Premiere Pro and After Effects");
  assert.equal(joinNames(["A", "B", "C"]), "A, B and C");
  assert.equal(majorOf("27.0.0.40"), "27");
});

test("update all covers every update that can run now, tested by Neutron or not", () => {
  const blocked = { ...aftereffects(), update: { ...aftereffects().update, can_update: false,
                                                 blocked_reason: "Update Neutron first." } };
  const plan = updateAllPlan([premiere(), blocked, photoshop(), upToDate()]);
  assert.deepEqual(plan.include.map((r) => r.id), ["premiere", "photoshop"]);
  assert.deepEqual(plan.exclude.map((e) => [e.row.id, e.why]), [["aftereffects", "Update Neutron first."]]);
});

test("a Mud Hut up to 0.3.16: the newest build is the update, and the run names it", () => {
  const old = { ...premiere(), newer_unverified: { to: "26.6.0.1", label: "26.6" } };
  const [row, ps] = newestBuilds(pstate([old, photoshop()])).apps;
  assert.deepEqual([row.update.to, row.update.label, row.update.can_update, row.newer_unverified], ["26.6.0.1", "26.6", true, null]);
  assert.equal(cardView({ row, pstate: pstate([row]) }).pills[0].text, "Update 26.3.0.12 → 26.6");
  assert.equal(dialogModel({ kind: "update", row }, { prefixName: "A" }).lines[0], "Premiere Pro 26.3.0.12 → 26.6, downloaded from Adobe.",
               "no size: Mud Hut sized the other build");
  assert.equal(dialogAction({ kind: "update", row }).to, "26.6.0.1");
  assert.equal(dialogAction({ kind: "finish", row }).to, "26.6.0.1");
  // Without --to that Mud Hut takes the build it tested, so several apps run one by one.
  assert.deepEqual(dialogAction({ kind: "all", rows: [row, ps] }).runs, [{ app: "premiere", to: "26.6.0.1" }, { app: "photoshop", to: "27.1.0.3" }]);
  assert.deepEqual(newestBuilds({ prefix: "/p", ok: false, error: "x" }), { prefix: "/p", ok: false, error: "x" });
});

test("a version with a known problem: its reason, never the update; an installed one has the way back", () => {
  const row = { ...premiere(), blocked: [{ to: "27.0.1.7", label: "27.0.1", year: 2027, reason: "No window." },
                                         { to: "26.6.0.1", label: "26.6", year: null, reason: "It crashes at start." }] };
  assert.deepEqual(blockedLines(row), ["Premiere Pro 2027 has a known problem on Neutron and can't be installed: No window.",
                                       "Premiere Pro 26.6 has a known problem on Neutron and can't be installed: It crashes at start."]);
  assert.deepEqual(blockedLines(premiere()), []);
  const m = dialogModel({ kind: "update", row }, { prefixName: "A" });
  assert.match(m.lines[0], /→ 26\.5\.2,/);
  assert.equal(m.lines[1], "Premiere Pro 26.6 has a known problem on Neutron and can't be installed: It crashes at start.");
  const on = (extra) => installedProblem({ ...row, installed: { ...row.installed, blocked_reason: "It crashes at start.", ...extra } });
  const text = "Premiere Pro 26.3.0.12 has a known problem on Neutron: It crashes at start.";
  assert.deepEqual(on({ rollback: true, rollback_to: BACK }), { text, button: "Go back to Premiere Pro 26.2.2", why: null });
  assert.deepEqual(on({ rollback: false }), { text, button: null, why: null });
  assert.match(on({ rollback: false, rollback_blocked: { code: "no-copy", apps: [] } }).why, /no copy from before the update/);
  assert.deepEqual(on({ rollback: true }), { text, button: null, why: null }, "a Mud Hut that does not name the version: no button");
  assert.equal(installedProblem(row), null);
});

const BACK = { version: "26.2.2.6", label: "26.2.2", snapshot: "20261228T1-PPRO-26.2.2.6", updated_at: "2026-12-28T20:00:00Z" };
const withBack = (extra = {}) => { const r = premiere(); r.installed = { ...r.installed, label: "26.3", rollback: true, rollback_to: BACK }; return { ...r, ...extra }; };

test("going back: offered only while Mud Hut names a copy it can put back", () => {
  assert.equal(backLabel(withBack()), "Go back to Premiere Pro 26.2.2");
  assert.equal(backLabel(premiere()), null);
  const off = withBack(); off.installed.rollback = false;
  assert.deepEqual([backTarget(off), backLabel(off), backTarget(undefined)], [null, null, null]);
});

test("going back: the window says what happens, waits for closed apps and names the copy by its id", () => {
  const req = { kind: "rollback", row: withBack(), date: "Dec 28, 3:00 PM" };
  const m = dialogModel(req, { prefixName: "Work" });
  assert.equal(m.title, "Go back to Premiere Pro 26.2.2?");
  assert.equal(m.lines[0], "Premiere Pro 26.3 → 26.2.2, from the copy kept on this computer when it was updated (Dec 28, 3:00 PM). Nothing is downloaded.");
  assert.match(m.lines.join(" "), /settings, sign-in and the plug-ins you added stay.*might not open in 26\.2\.2.*Keep every Adobe app in “Work” closed.*leaves Premiere Pro 26\.3 out/);
  assert.deepEqual([m.confirm, m.canConfirm, m.blockedBy], ["Go back to 26.2.2", true, null]);
  assert.equal(dialogModel(req, { prefixName: "Work", appsRunning: ["After Effects"] }).blockedBy,
    "Close After Effects first. Going back needs every Adobe app in “Work” closed.");
  const bad = withBack(); bad.installed.blocked_reason = "It crashes.";
  assert.ok(!dialogModel({ kind: "rollback", row: bad }, { prefixName: "Work" }).lines.some((l) => l.includes("Update apps")), "it can't be installed again");
  // Another yearly version is installed too: the copy's id says which one goes back.
  assert.deepEqual(dialogAction(req, {}, [withBack(), withBack()]),
    { op: "rollback", app: "premiere", snapshot: BACK.snapshot, along: [], from: "26.3.0.12", to: "26.2.2.6", label: "26.2.2" });
  assert.equal(dialogAction({ kind: "rollback", row: premiere() }), null);
});

test("going back: every way it ends is a plain sentence", () => {
  const seen = (r) => { const o = outcomeFromRollback(r, { from: "26.3.0.12", to: "26.2.2.6", label: "26.2.2" });
                        return [outcomePill(o)?.text ?? null, outcomeNote(o, "Premiere Pro", "26.3")]; };
  assert.deepEqual(seen({ event: "result", ok: true, notes: [] }), ["Back on 26.2.2", null]);
  assert.deepEqual(seen({ event: "result", ok: true, notes: ["files changed since the update are kept in /p/.mudhut/kept/x (2)"] })[1], "Files you had changed in its folder are kept in /p/.mudhut/kept/x.");
  const err = (code, extra = {}) => seen({ event: "error", ok: false, code, message: "RAW /home/u", ...extra });
  assert.deepEqual(err("app-running", { apps_running: ["After Effects", "Bridge"] }), ["Didn't go back", "Premiere Pro wasn't changed. Close After Effects and Bridge first, then try again."]);
  const codes = ["app-running", "prefix-busy", "installer-running", "update-running", "no-snapshot", "rollback-changed", "between-copies", "copy-damaged", "snapshot-linked", "disk-space", "bad-prefix"];
  const notes = codes.map((c) => err(c, { apps: ["Photoshop"] })[1]);
  assert.ok(notes.every((n) => n.startsWith("Premiere Pro wasn't changed. ")), notes.join("\n"));
  assert.ok(new Set(notes).size >= codes.length - 1);
  const partway = err("rollback-failed");
  assert.equal(partway[0], "Going back incomplete");
  assert.match(partway[1], /may not open until it finishes.*choose “Go back to Premiere Pro 26\.2\.2” again/);
  assert.match(seen({ event: "result", ok: false, exit: 1 })[1], /doesn't report version 26\.2\.2/);
  assert.match(err("new-code")[1], /“Copy details” has the reason/);
  assert.match(seen(null)[1], /didn't work/);
  assert.ok(![...notes, partway[1], err("new-code")[1]].some((n) => n.includes("RAW")), "Mud Hut's own text is for Copy details");
});

const AE = { app: "aftereffects", name: "After Effects", year: 2026, from: "26.5.2.9", to: "26.5.1.4", from_label: "26.5.2", to_label: "26.5.1" };
const PS = { app: "photoshop", name: "Photoshop", year: 2027, from: "28.0.1.9", to: "28.0.0.20", from_label: "28.0.1", to_label: "28.0" };
const withMore = (list) => { const r = withBack(); r.installed.rollback_to = { ...BACK, with: list }; return r; };

test("going back with later updates: the window names the apps that go along, two years by their year", () => {
  const line = (list) => dialogModel({ kind: "rollback", row: withMore(list) }, { prefixName: "W" }).lines[1];
  assert.equal(line([PS, AE]), "Photoshop and After Effects went to a newer version after Premiere Pro, so they go back too (Photoshop 28.0.1 → 28.0, After Effects 26.5.2 → 26.5.1). You can update them again right after; they are then downloaded again.");
  assert.equal(line([{ ...AE, app: "premiere", name: "Premiere Pro", year: 2027 }]), "Premiere Pro 2027 went to a newer version after Premiere Pro, so it goes back too (Premiere Pro 2027 26.5.2 → 26.5.1). You can update it again right after; it is then downloaded again.");
  assert.ok(!line([]).includes("go back too"));
  assert.deepEqual(dialogAction({ kind: "rollback", row: withMore([PS, AE]) }).along, ["photoshop", "aftereffects"]);
});

test("after going back with others: said, and they can be updated again together, not the chosen app", () => {
  const o = outcomeFromRollback({ event: "result", ok: true, notes: [], went_along: [PS, AE] }, { from: "26.3.0.12", to: "26.2.2.6", label: "26.2.2" });
  assert.equal(outcomeNote(o, "Premiere Pro", "26.2.2"), "Photoshop and After Effects went back too.");
  const at = (x, extra = {}) => ({ id: x.app, name: x.name, installed: { version: x.to, year: x.year }, update: { to: x.from, label: x.from_label, can_update: true, went_back: false }, ...extra });
  const pr = { ...premiere(), update: { ...premiere().update, went_back: true } }, other = at(PS); other.installed = { version: "27.1.0.3", year: 2026 };
  const apps = [pr, other, at(PS), at(AE)];
  assert.deepEqual(againRows(o, apps).map((r) => r.installed.version), ["28.0.0.20", "26.5.1.4"], "not the other year of Photoshop");
  assert.equal(cardView({ row: pr, id: "premiere", pstate: pstate(apps), outcome: o }).again, "Update the others again…");
  assert.equal(cardView({ row: pr, id: "premiere", pstate: pstate([pr, at(PS)]), outcome: o }).again, "Update Photoshop again…");
  assert.equal(cardView({ row: pr, id: "premiere", pstate: pstate([pr]), outcome: o }).again, null, "they are up to date again");
});

test("going back stopped partway: what is back, what is not, and how to finish", () => {
  const o = outcomeFromRollback({ event: "error", ok: false, code: "rollback-failed", exit: 8, message: "RAW", failed_app: "aftereffects", went_back: [PS], not_back: [AE, { app: "premiere", name: "Premiere Pro" }] }, { to: "26.2.2.6", label: "26.2.2" });
  assert.equal(outcomeNote(o, "Premiere Pro", "26.3"), "Going back stopped partway, and After Effects may not open until it finishes. Already back: Photoshop. Not yet: After Effects and Premiere Pro. The copies are kept: choose “Go back to Premiere Pro 26.2.2” again.");
  assert.deepEqual([o.others, o.failedApp], [[PS], "aftereffects"]);
});

test("two installed years: a related app is offered once, the one of the same year", () => {
  const me = (year) => ({ id: "mediaencoder", name: "Media Encoder", installed: { year }, update: { to: "1", can_update: true } });
  const row = { id: "premiere", installed: { year: 2026 }, related: ["mediaencoder", "mediaencoder", "audition"] };
  assert.deepEqual(relatedRows(row, [me(2027), me(2026)]).map((r) => r.installed.year), [2026]);
  assert.deepEqual(relatedRows(row, [me(2027)]).map((r) => r.installed.year), [2027]);
  assert.deepEqual(relatedRows({ id: "x" }, []), []);
});

test("an updated app that can't go back says why; one that never was updated says nothing", () => {
  const why = (b) => { const r = premiere(); r.installed.rollback_blocked = b; return backBlocked(r); };
  assert.equal(why({ code: "rollback-changed", apps: ["Audition"] }), "It can't go back, because of a later install or removal in this prefix: Audition.");
  assert.match(why({ code: "between-copies", apps: ["After Effects"] }), /After Effects had more than one update since then/);
  assert.match(why({ code: "something-new", apps: [] }), /^It can't go back to the previous version\.$/);
  assert.deepEqual([backBlocked(premiere()), backBlocked(withBack()), backBlocked(undefined)], [null, null, null]);
});

test("going back: progress in words, on the card and for the other apps, also when another Collider started it", () => {
  for (const [job, state] of [[{ kind: "rollback", apps: ["premiere"], app: "premiere", stage: "rollback", pct: null, msg: "putting back Premiere Pro 26.2.2.6", locked: true }, {}],
                              [undefined, { update_in_progress: { command: "rollback", apps: ["premiere"], stage: "rollback", prefix_held: true } }]]) {
    const ps = { ...pstate([withBack()]), ...state };
    const v = cardView({ row: withBack(), id: "premiere", pstate: ps, job });
    assert.deepEqual([v.pills[0].text, v.progress.text, v.progress.pct, v.button.disabled], ["Going back…", "Putting back Premiere Pro…", null, true]);
    assert.equal(waitSentence(activeUpdate(job, ps), ps), "Wait until Premiere Pro is back on its previous version.");
    assert.equal(prefixSummary({ pstate: ps, job }).text, "Putting back Premiere Pro…");
  }
});

test("an update the user went back from: a normal single update, but not counted and not ticked", () => {
  const gone = withBack(); gone.update = { ...gone.update, went_back: true };
  const ae = { ...premiere(), id: "aftereffects", name: "After Effects", related: ["premiere"] }, ps = premiere(); ps.id = "photoshop"; ps.name = "Photoshop";
  assert.equal(cardView({ row: gone, id: "premiere", pstate: pstate([gone]) }).button.label, "Update");
  assert.equal(readyCount({ a: pstate([gone]) }), 0);
  assert.deepEqual(readyUpdates([gone, ae, ps]).map((r) => r.id), ["aftereffects", "photoshop"]);
  assert.equal(prefixSummary({ pstate: pstate([gone]) }).dot, "");
  assert.match(dialogModel({ kind: "update", row: gone }, { prefixName: "A" }).lines[1], /^You went back from this version/);
  const req = { kind: "all", rows: [gone, ae, ps], excluded: [] };
  const m = dialogModel(req, { prefixName: "A" });
  assert.deepEqual(m.picks.map((p) => [p.checked, p.note]), [[false, "You went back from this version"], [true, undefined], [true, undefined]]);
  assert.ok(!m.lines.some((l) => l.includes("Dynamic Link")), "no advice to take it along");
  assert.deepEqual(dialogAction(req, {}, req.rows).apps, ["aftereffects", "photoshop"]);
  assert.deepEqual(dialogAction(req, { [pickKey("premiere", true)]: true }, req.rows).apps, ["premiere", "aftereffects", "photoshop"]);
  // Two yearly versions: only the one the user went back from is unticked, and the run names the other's build.
  const y27 = { ...gone, installed: { ...gone.installed, version: "27.0.0.40", year: 2027 }, update: { ...gone.update, to: "27.0.1.4" } };
  const two = { kind: "all", rows: [premiere(), y27], excluded: [] };
  assert.deepEqual(dialogModel(two, { prefixName: "A" }).picks.map((p) => p.checked), [true, false]);
  assert.deepEqual([dialogAction(two, {}, two.rows).apps, dialogAction(two, {}, two.rows).to], [["premiere"], "26.5.2.3"]);
});

test("card: an update shows the pill and an enabled Update button", () => {
  const v = cardView({ row: premiere(), id: "premiere", pstate: pstate([premiere()]) });
  assert.equal(v.pills[0].text, "Update 26.3.0.12 → 26.5.2");
  assert.equal(v.pills[0].cls, "warn");
  assert.equal(v.pills[1].text, "2027 version available");
  assert.deepEqual([v.button.label, v.button.action, v.button.disabled], ["Update", "update", false]);
  assert.equal(v.launchLock, null);
});

test("card: disabled reasons, in order, with Mud Hut's blocked_reason verbatim", () => {
  const row = premiere();
  assert.equal(cardView({ row, pstate: pstate([row]), appRunning: true }).button.reason, null,
               "an open app no longer stops its update from starting (Mud Hut 0.3.6 downloads, then waits)");
  assert.equal(cardView({ row, pstate: pstate([row]), neutronBusy: true }).button.reason,
               "Wait for the Neutron update to finish.");
  const blocked = { ...row, update: { ...row.update, can_update: false, blocked_reason: "Update Neutron first: this version needs a newer runtime." } };
  const v = cardView({ row: blocked, pstate: pstate([blocked]) });
  assert.equal(v.button.disabled, true);
  assert.equal(v.button.reason, "Update Neutron first: this version needs a newer runtime.");
});

test("card: an update of another app in the prefix locks Launch and Update", () => {
  const job = { kind: "update", apps: ["aftereffects"], app: "aftereffects", stage: "download", pct: 30, msg: "" };
  const p = pstate([premiere(), aftereffects()]);
  const v = cardView({ row: premiere(), pstate: p, job });
  assert.equal(v.launchLock, "Wait for the After Effects update to finish.");
  assert.equal(v.button.disabled, true);
  assert.equal(v.progress, null);
  const mine = cardView({ row: aftereffects(), pstate: p, job });
  assert.equal(mine.pills[0].text, "Updating…");
  assert.deepEqual(mine.progress, { pct: 30, text: "Downloading", detail: null, waiting: false }, "the stage when Mud Hut gave no sentence");
  const wait = cardView({ row: aftereffects(), pstate: p, job: { ...job, stage: "waiting", pct: 100,
    msg: "After Effects 26.5 is downloaded. Close Premiere Pro to finish.", locked: false } });
  assert.equal(wait.progress.waiting, true, "shown whole, never cut off");
  assert.equal(wait.progress.text, "After Effects 26.5 is downloaded. Close Premiere Pro to finish.");
  const bytes = { bytes_done: 0.4e9, bytes_total: 3.4e9, bytes_per_sec: 41e6 };
  assert.equal(cardView({ row: aftereffects(), pstate: p, job: { ...job, bytes } }).progress.detail,
               "0.4 of 3.4 GB · 41 MB/s · 2 min left");
  const said = cardView({ row: aftereffects(), pstate: p, job: { ...job, msg: "Downloading After Effects" } });
  assert.equal(said.progress.text, "Downloading After Effects", "Mud Hut's sentence, not the stage repeated");
  assert.equal(mine.button.label, "Updating…");
});

test("card: while Mud Hut 0.3.6+ downloads, Launch stays open; once it takes the prefix, it locks", () => {
  const p = pstate([premiere(), aftereffects()]);
  const job = { kind: "update", apps: ["aftereffects"], app: "aftereffects", stage: "download", pct: 30, msg: "", locked: false };
  const other = cardView({ row: premiere(), pstate: p, job });
  assert.equal(other.launchLock, null, "another app in the prefix can be used during the download");
  assert.equal(other.button.disabled, true, "but not updated: one Mud Hut job per prefix");
  assert.equal(cardView({ row: aftereffects(), pstate: p, job }).launchLock, null, "nor is the app being updated locked yet");
  const applying = { ...job, stage: "apply", locked: true };
  assert.equal(cardView({ row: premiere(), pstate: p, job: applying }).launchLock, "Wait for the After Effects update to finish.");
  const older = { ...job, locked: null };   // a Mud Hut before 0.3.6 never says: it holds the prefix throughout
  assert.equal(cardView({ row: premiere(), pstate: p, job: older }).launchLock, "Wait for the After Effects update to finish.");
  // The same from check-updates, for an update this Collider did not start.
  const dl = pstate([premiere()], { update_in_progress: { pid: 1, apps: ["premiere"], stage: "download", prefix_held: false } });
  assert.equal(cardView({ row: premiere(), pstate: dl }).launchLock, null);
  const ap = pstate([premiere()], { update_in_progress: { pid: 1, apps: ["premiere"], stage: "apply", prefix_held: true } });
  assert.equal(cardView({ row: premiere(), pstate: ap }).launchLock, "Wait for the Premiere Pro update to finish.");
});

test("card: an update left running by an earlier Collider (update_in_progress) locks the prefix", () => {
  const p = pstate([premiere()], { update_in_progress: { pid: 4242, apps: ["premiere"], started_at: "2026-10-16T14:03:00Z",
                                                          stage: "apply", log: "/p/.mudhut/update.log" } });
  const v = cardView({ row: premiere(), pstate: p });
  assert.equal(v.launchLock, "Wait for the Premiere Pro update to finish.");
  assert.equal(v.progress.text, "Installing");
  assert.equal(v.progress.pct, null);
});

test("card: an install Mud Hut reports (not started by this Collider) is called an install", () => {
  const p = pstate([premiere()], { update_in_progress: { pid: 7, command: "install", apps: ["animate"], label: "Animate",
                                                          stage: "install", prefix_held: true } });
  const v = cardView({ row: premiere(), pstate: p });
  assert.equal(v.launchLock, "Wait for the Animate install to finish.");
  assert.equal(v.button.reason, "Wait for the Animate install to finish.");   // Premiere's own update waits too
  // An older Mud Hut never says: an update, as before.
  const old = pstate([premiere()], { update_in_progress: { pid: 7, apps: ["premiere"], stage: "apply" } });
  assert.equal(cardView({ row: premiere(), pstate: old }).launchLock, "Wait for the Premiere Pro update to finish.");
});

test("card: a build Neutron never tested is an update like any other; a yearly version", () => {
  const v = cardView({ row: photoshop(), pstate: pstate([photoshop()]) });
  assert.equal(v.pills[0].text, "Update 27.0.1.4 → 27.1");
  assert.deepEqual([v.button.label, v.button.action], ["Update", "update"]);
  const yearlyOnly = { ...premiere(), update: null };
  const y = cardView({ row: yearlyOnly, pstate: pstate([yearlyOnly]) });
  assert.deepEqual([y.button.label, y.button.action], ["Install 2027…", "yearly"]);
});

test("card: outcomes (rolled back, unchanged, incomplete, refused, updated)", () => {
  const row = premiere();
  const p = pstate([row]);
  const rb = cardView({ row, pstate: p, outcome: { state: "rolled_back", message: "Adobe's installer stopped." } });
  assert.equal(rb.note, "The update didn't finish, so Neutron put back Premiere Pro 26.3.0.12. Adobe's installer stopped.");
  assert.equal(rb.button.label, "Try again");
  const un = cardView({ row, pstate: p, outcome: { state: "unchanged", message: null } });
  assert.equal(un.note, "Premiere Pro wasn't changed and still opens as 26.3.0.12.");
  const inc = cardView({ row, pstate: p, outcome: { state: "incomplete", message: null, log: "/p/.mudhut/update.log" } });
  assert.equal(inc.pills[0].text, "Update incomplete");
  assert.equal(inc.note, "The update stopped partway, and Premiere Pro may not open until it finishes. Run the update again.");
  assert.deepEqual([inc.button.label, inc.button.action], ["Finish update", "finish"]);
  assert.equal(inc.log, "/p/.mudhut/update.log");
  const ref = cardView({ row, pstate: p, outcome: outcomeFromTerminal({ event: "error", code: "app-running", exit: 3,
    prefix_changed: false, apps_running: ["After Effects"], message: "Close After Effects first.", ok: false }) });
  assert.equal(ref.pills[0].text, "Update 26.3.0.12 → 26.5.2", "a refusal gets no failure pill");
  assert.equal(ref.note, "Close After Effects first. Nothing was changed.");
  assert.equal(ref.button.label, "Update");
  const ok = cardView({ row: upToDate(), pstate: pstate([upToDate()]),
                        outcome: { state: "updated", toLabel: "30.1" } });
  assert.equal(ok.pills[0].text, "Updated to 30.1");
  assert.deepEqual(ok.outcomePill, { text: "Updated to 30.1", cls: "ok" }, "the outcome on its own, for the Updates view");
  const yr = cardView({ row: premiere(), pstate: p, outcome: { state: "installed", label: "Premiere Pro 2027", message: null } });
  assert.equal(yr.outcomePill.text, "Premiere Pro 2027 installed");
  assert.equal(ok.button, null);
});

test("card: Mud Hut's last_update shows a failure, never a stale success", () => {
  const row = premiere();
  const failed = pstate([row], { last_update: { ok: false, app: "premiere", state: "rolled_back", message: "m", at: "x" } });
  assert.equal(cardView({ row, pstate: failed }).pills[0].text, "Update put back");
  const okp = pstate([row], { last_update: { ok: true, app: "premiere", at: "x" } });
  assert.equal(cardView({ row, pstate: okp }).pills[0].text, "Update 26.3.0.12 → 26.5.2");
  const other = pstate([row], { last_update: { ok: false, app: "photoshop", state: "incomplete", at: "x" } });
  assert.equal(cardView({ row, pstate: other }).button.action, "update", "another app's failure is not this card's");
});

test("prefix summary line", () => {
  assert.equal(prefixSummary({ pstate: undefined }).text, "Not checked yet");
  assert.equal(prefixSummary({ pstate: { prefix: "/p", ok: false, error: "/p is not a Neutron prefix.", apps: [] } }).text,
               "/p is not a Neutron prefix.", "Mud Hut puts a failed prefix's sentence in `error`");
  assert.equal(prefixSummary({ pstate: pstate([upToDate()]) }).text, "Up to date");
  assert.deepEqual(prefixSummary({ pstate: pstate([premiere(), upToDate()]) }),
                   { dot: "warn", text: "Premiere Pro 26.5.2 is available", action: { kind: "update", id: "premiere" } });
  assert.equal(prefixSummary({ pstate: pstate([premiere(), aftereffects()]) }).text, "2 updates available");
  assert.equal(prefixSummary({ pstate: pstate([photoshop()]) }).text, "Photoshop 27.1 is available");
  assert.equal(prefixSummary({ pstate: pstate([premiere()]), outcomes: { premiere: { state: "incomplete" } } }).dot, "bad");
  const job = { kind: "update", apps: ["premiere"], app: "premiere", stage: "download", pct: 42 };
  assert.equal(prefixSummary({ pstate: pstate([premiere()]), job }).text, "Updating Premiere Pro… 42%");
  assert.equal(readyCount({ "/a": pstate([premiere(), aftereffects()]), "/b": pstate([premiere()]) }), 3);
});

test("dialog: one update", () => {
  const m = dialogModel({ kind: "update", row: premiere(), related: [aftereffects()] },
                        { prefixName: "Adobe 2026", snapshot: true });
  assert.equal(m.title, "Update Premiere Pro?");
  assert.equal(m.lines[0], "Premiere Pro 26.3.0.12 → 26.5.2, downloaded from Adobe (up to 187 MB).");
  assert.equal(m.lines[1], "You can keep using the apps in “Adobe 2026” while it downloads. It finishes once every Adobe app there is closed.");
  assert.equal(m.lines[2], "A backup copy is kept first and put back if the update fails.");
  assert.equal(m.options[0].label, "Also update After Effects (26.3.0.5 → 26.5)");
  assert.equal(m.blockedBy, null);
  const off = dialogModel({ kind: "update", row: premiere() }, { prefixName: "Adobe 2026", snapshot: false });
  assert.match(off.lines[2], /Backups are turned off/);
  const busy = dialogModel({ kind: "update", row: premiere() },
                           { prefixName: "Adobe 2026", appsRunning: ["Premiere Pro", "After Effects"] });
  assert.equal(busy.blockedBy, null, "open apps no longer stop an update from starting (Mud Hut 0.3.6 waits for them)");
  const finish = dialogModel({ kind: "finish", row: premiere() },
                             { prefixName: "Adobe 2026", appsRunning: ["Premiere Pro", "After Effects"] });
  assert.equal(finish.blockedBy, "Close Premiere Pro and After Effects first. Updating needs every Adobe app in “Adobe 2026” closed.");
  assert.ok(finish.lines.includes("Keep every Adobe app in “Adobe 2026” closed until it finishes."));
});

test("dialog: a Windows copy Mud Hut must register first says so", () => {
  const ae = { ...aftereffects(), update: { ...aftereffects().update, adopt: true } };
  const m = dialogModel({ kind: "update", row: ae }, { prefixName: "Adobe 2026" });
  assert.equal(m.lines[1], "This copy came from Windows, so Mud Hut first registers it with Adobe's installer, then updates it.");
  const plain = dialogModel({ kind: "update", row: aftereffects() }, { prefixName: "Adobe 2026" });
  assert.ok(!plain.lines.some((l) => l.includes("registers")), "only when Mud Hut flags it");
});

test("dialog: update all lists what it covers and what it leaves out", () => {
  const apps = [photoshop(), premiere(), aftereffects(),
                { ...premiere(), id: "blocked", name: "Blocked", update: { to: "2", verified: true, can_update: false, blocked_reason: "Update Neutron first." } }];
  const req = { kind: "all", rows: updateAllPlan(apps).include, excluded: updateAllPlan(apps).exclude };
  const m = dialogModel(req, { prefixName: "Adobe 2026" });
  assert.equal(m.title, "Update apps in “Adobe 2026”?");
  assert.deepEqual(m.picks, [{ key: "app:photoshop", checked: true, label: m.picks[0].label },
                             { key: "app:premiere", checked: true, label: "Premiere Pro 26.3.0.12 → 26.5.2" },
                             { key: "app:aftereffects", checked: true, label: "After Effects 26.3.0.5 → 26.5" }]);
  assert.match(m.picks[0].label, /^Photoshop .* → 27\.1$/);
  assert.equal(m.lines[0], "They update one after another, up to 3.5 GB to download in total.");
  assert.equal(m.lines[1], "You can keep using the apps in “Adobe 2026” while the updates download. They finish once every Adobe app there is closed.");
  assert.equal(m.lines[3], "Not included: Blocked. Update Neutron first.");
  assert.equal(m.confirm, "Update all");
  assert.deepEqual(dialogAction(req), { op: "update", apps: ["photoshop", "premiere", "aftereffects"], to: null });
});

test("dialog: update all with some apps left out", () => {
  const app = (id, name, related = [], more = {}) => ({ id, name, related, installed: { label: "1.0" },
    update: { to: `2.0.${id}`, label: "2.0", verified: true, download_bytes: 1.5e9 }, ...more });
  const req = { kind: "all", rows: [app("premiere", "Premiere Pro", ["aftereffects"]), app("aftereffects", "After Effects", ["premiere"]),
                                    app("photoshop", "Photoshop")] };
  const at = (choices) => dialogModel(req, { prefixName: "A", choices });
  const hint = "Premiere Pro and After Effects can share projects through Dynamic Link, so it's best to update them together.";

  const two = at({ "app:photoshop": false });
  assert.deepEqual(two.picks.map((p) => p.checked), [true, true, false]);
  assert.equal(two.lines[0], "They update one after another, up to 3 GB to download in total.", "only what is chosen counts");
  assert.equal(two.confirm, "Update 2 apps");
  assert.ok(!two.lines.includes(hint));
  assert.deepEqual(dialogAction(req, { "app:photoshop": false }),
                   { op: "update", apps: ["premiere", "aftereffects"], to: null });

  const one = at({ "app:premiere": false, "app:aftereffects": false });
  assert.deepEqual([one.confirm, one.lines[0]], ["Update Photoshop", "Up to 1.5 GB to download."]);
  assert.ok(!one.lines.includes(hint), "neither of the linked apps is chosen");
  assert.deepEqual(dialogAction(req, { "app:premiere": false, "app:aftereffects": false }),
                   { op: "update", apps: ["photoshop"], to: "2.0.photoshop" });

  assert.ok(at({ "app:aftereffects": false }).lines.includes(hint));
  const none = { "app:premiere": false, "app:aftereffects": false, "app:photoshop": false };
  assert.deepEqual([at(none).canConfirm, at(none).lines[0]], [false, "Choose at least one app."]);
  assert.equal(dialogAction(req, none), null, "nothing runs");
});

test("no dialog says anything about tested versions", () => {
  const rows = [premiere(), photoshop()];
  for (const req of [{ kind: "update", row: photoshop() }, { kind: "yearly", row: premiere() }, { kind: "finish", row: photoshop() }, { kind: "all", rows }]) {
    const m = dialogModel(req, { prefixName: "A", speech: true });
    assert.doesNotMatch(JSON.stringify(m), /tested|verified|recommend|anyway/i, req.kind);
  }
});

test("dialog: a yearly version, with remove-previous and (Premiere Pro, Media Encoder) speech packs", () => {
  const m = dialogModel({ kind: "yearly", row: premiere() }, { prefixName: "Adobe 2026" });
  assert.equal(m.title, "Install Premiere Pro 2027?");
  assert.equal(m.lines[1], "It installs next to Premiere Pro 2026, which stays as it is unless you choose to remove it.");
  assert.deepEqual(m.options.map((o) => [o.key, o.value]), [["removePrevious", false], ["speechPacks", false]]);
  assert.equal(m.options[1].label, SPEECH_LABEL);
  assert.equal(SPEECH_LABEL, "All 16 languages (14.5 GB)", "Mud Hut measured 14.49 GB per app");
  const me = { ...upToDate(), id: "mediaencoder", name: "Media Encoder",
               new_major: { year: 2027, to: "27.0.0.12", label: "2027", major: 27, verified: true } };
  const mm = dialogModel({ kind: "yearly", row: me }, { prefixName: "Adobe 2026" });
  const sp = mm.options.find((o) => o.key === "speechPacks");
  assert.deepEqual([sp.label, sp.help, sp.value], [SPEECH_LABEL, SPEECH_HELP, false], "Media Encoder: same wording, off");
  assert.ok(!SPEECH_HELP.includes("Premiere"), "one wording for both apps");
  assert.equal(dialogAction({ kind: "yearly", row: me }, { speechPacks: true }).speechPacks, true);
  assert.equal(m.confirm, "Install 2027");
  const lr = { ...upToDate(), id: "lightroom", name: "Lightroom Classic",
               new_major: { year: 2027, to: "16.0.0.1", label: "2027", verified: true, side_by_side: false } };
  const l = dialogModel({ kind: "yearly", row: lr }, { prefixName: "Adobe 2026" });
  assert.equal(l.lines[1], "It replaces Lightroom Classic 2026.");
  assert.equal(l.options.length, 0, "no remove-previous when it replaces, no speech packs outside Premiere Pro and Media Encoder");
});

test("dialog actions: what runs on confirm", () => {
  const row = premiere();
  assert.deepEqual(dialogAction({ kind: "update", row, related: [aftereffects()] }, {}),
                   { op: "update", apps: ["premiere"], to: "26.5.2.3" });
  assert.deepEqual(dialogAction({ kind: "update", row, related: [aftereffects()] }, { "also:aftereffects": true }),
                   { op: "update", apps: ["premiere", "aftereffects"], to: null });
  assert.deepEqual(dialogAction({ kind: "all", rows: [row, aftereffects()] }),
                   { op: "update", apps: ["premiere", "aftereffects"], to: null });
  assert.deepEqual(dialogAction({ kind: "yearly", row }, { removePrevious: true }),
                   { op: "install", app: "premiere", version: "27", label: "Premiere Pro 2027",
                     removePrevious: "26.3.0.12", speechPacks: false, noSpeechPack: false }, "the version the dialog named, never \"every older one\"");
  const y2025 = { ...premiere(), installed: { version: "25.6.0.5", year: 2025, managed_by: "hdpim" } };
  assert.equal(dialogAction({ kind: "yearly", row: y2025 }, { removePrevious: true }).removePrevious, "25.6.0.5");
  // Mud Hut's own `major` wins (Photoshop 2027 is major 28, never the year).
  const ps = { ...photoshop(), new_major: { year: 2027, to: "28.0.0.50", label: "2027", major: 28, verified: true } };
  assert.equal(dialogAction({ kind: "yearly", row: ps }).version, "28");
});

test("dialog actions: another installed year the dialog did not name is never part of the run", () => {
  const y2026 = premiere(), ae = aftereffects();
  const y2025 = { ...premiere(), installed: { version: "25.6.0.5", year: 2025, managed_by: "hdpim" },
                  update: { ...premiere().update, to: "25.6.4.2", label: "25.6.4" } };
  const req = { kind: "update", row: y2026, related: [ae] };
  const also = { "also:aftereffects": true };
  // `mudhut update premiere aftereffects` updates 2025 as well: one run per app, each with its build.
  assert.deepEqual(dialogAction(req, also, [y2025, y2026, ae]).runs,
                   [{ app: "premiere", to: "26.5.2.3" }, { app: "aftereffects", to: "26.5.0.9" }]);
  assert.equal(dialogAction(req, also, [y2026, ae]).runs, undefined, "one year of each app: one run, as before");
  // Update all: 2025 is held back (blocked), so it is listed as not included and must not run.
  assert.deepEqual(dialogAction({ kind: "all", rows: [y2026, ae] }, {}, [y2025, y2026, ae]).runs?.map((r) => r.to),
                   ["26.5.2.3", "26.5.0.9"]);
  assert.equal(dialogAction({ kind: "all", rows: [y2025, y2026, ae] }, {}, [y2025, y2026, ae]).runs, undefined,
               "every installed year was confirmed");
  // The check boxes and the other years together: one run per confirmed install, with its own build, and nothing of an
  // app that was not chosen.
  const ps = { ...photoshop(), update: { ...premiere().update, to: "28.0.0.50", label: "28.0", verified: false } };
  const mixed = dialogAction({ kind: "all", rows: [y2026, ae, ps] }, { "app:aftereffects": false, "app:photoshop": true },
                             [y2025, y2026, ae, ps]);
  assert.deepEqual(mixed, { op: "update", apps: ["premiere", "photoshop"], to: null,
                            runs: [{ app: "premiere", to: "26.5.2.3" }, { app: "photoshop", to: "28.0.0.50" }] });
  assert.deepEqual(dialogAction({ kind: "all", rows: [y2026, ae] }, { "app:aftereffects": false }, [y2025, y2026, ae]),
                   { op: "update", apps: ["premiere"], to: "26.5.2.3" }, "one install: its build is enough");
  // Finishing 2026's update names 2026's build, also when Mud Hut no longer lists an update for it.
  assert.equal(dialogAction({ kind: "finish", row: y2026 }, {}, [y2025, y2026]).to, "26.5.2.3");
  assert.equal(dialogAction({ kind: "finish", row: { ...y2026, update: null } }, {}, [y2025, y2026]).to, "26.3.0.12");
  assert.equal(dialogAction({ kind: "finish", row: y2026 }, {}, [y2026, ae]).to, null);
});

test("outcomes from Mud Hut's update events", () => {
  assert.equal(outcomeFromAppResult({ event: "app_result", app: "premiere", ok: true, from: "a", to: "b" }).state, "updated");
  assert.equal(outcomeFromAppResult({ event: "app_result", app: "premiere", ok: false, state: "rolled_back" }).state, "rolled_back");
  assert.equal(outcomeFromTerminal({ event: "error", code: "app-running", exit: 3, ok: false }).state, "refused");
  assert.equal(outcomeFromTerminal({ event: "error", code: "network", exit: 5, ok: false, prefix_changed: false }).prefixChanged, false);
  assert.equal(outcomeFromTerminal({ event: "result", ok: false, exit: 7 }).state, "rolled_back");
  assert.equal(outcomeFromTerminal({ event: "result", ok: false, exit: 8 }).state, "incomplete");
  assert.equal(outcomeFromTerminal({ event: "result", ok: true }).state, "updated");
  assert.equal(outcomeFromLastUpdate({ ok: true }), null);
  assert.equal(outcomeNote({ state: "failed", message: "Not enough disk space.", prefixChanged: false }, "Photoshop"),
               "Not enough disk space. Nothing was changed.");
});

test("yearly install outcome: removed_previous, as Mud Hut reports it", () => {
  const ok = outcomeFromInstall({ event: "result", ok: true, version: "27.0.0.40",
                                  removed_previous: [{ version: "26.3.0.12", removed: true }] },
                                { label: "Premiere Pro 2027", name: "Premiere Pro" });
  assert.deepEqual(ok, { state: "installed", label: "Premiere Pro 2027", message: "Removed Premiere Pro 26.3.0.12.", warn: false });
  const kept = outcomeFromInstall({ event: "result", ok: true, removed_previous: [{ version: "25.3.0.084", removed: false,
    dir: "C:/x", message: "This older version was copied without Adobe's records, so Adobe's uninstaller cannot remove it. It was left in place." }] },
    { label: "Premiere Pro 2026", name: "Premiere Pro" });
  assert.equal(kept.state, "installed", "a version left in place is not a failed install");
  assert.equal(kept.warn, true);
  assert.equal(kept.message, "Premiere Pro 25.3.0.084 was not removed. This older version was copied without Adobe's records, so Adobe's uninstaller cannot remove it. It was left in place.");
  assert.equal(outcomeFromInstall({ event: "result", ok: true }, { label: "X", name: "X" }).message, null);
  assert.equal(outcomeFromInstall({ event: "result", ok: false, message: "m" }, { label: "X", name: "X" }).state, "failed");
  const card = cardView({ row: upToDate(), pstate: pstate([upToDate()]), outcome: kept });
  assert.equal(card.noteCls, "warn");
});

test("the real Mud Hut output (3c6e464) renders: sizes are upper bounds, never changed_bytes", () => {
  const [ae, lrc, bad] = REAL.prefixes;
  const prem = ae.apps.find((a) => a.id === "premiere");
  assert.equal(prem.update.verified, false);
  const card = cardView({ row: prem, pstate: ae });
  assert.equal(card.pills[0].text, "Update 26.3 → 26.5.2");
  const unv = dialogModel({ kind: "update", row: prem }, { prefixName: "AE2026" });
  assert.ok(unv.lines.includes("Premiere Pro 26.3 → 26.5.2, downloaded from Adobe (up to 4 GB)."), unv.lines.join("|"));
  const lr = ae.apps.find((a) => a.id === "lightroom");
  const one = dialogModel({ kind: "update", row: lr }, { prefixName: "AE2026" });
  assert.equal(one.lines[0], "Lightroom Classic 15.4.1 → 15.6, downloaded from Adobe (up to 3.1 GB).");
  // changed_bytes is never shown as a size: premiere's 3.19 GB would read "3.2 GB".
  assert.ok(!JSON.stringify([unv, one]).includes("3.2 GB"));
  assert.deepEqual(updateAllPlan(ae.apps).include.map((r) => r.id),
                   ["premiere", "aftereffects", "illustrator", "animate", "lightroom", "mediaencoder"]);
  assert.equal(prefixSummary({ pstate: ae }).text, "6 updates available");
  assert.equal(outcomeFromLastUpdate(ae.last_update), null, "a successful last_update is not an outcome to show");
  // The copy without Adobe's records: adopt, and a new yearly version with Mud Hut's major.
  const lp = lrc.apps.find((a) => a.id === "premiere");
  assert.equal(lp.update.adopt, true);
  assert.ok(dialogModel({ kind: "update", row: lp }, { prefixName: "LrcRelease" }).lines.some((l) => l.includes("registers it")));
  assert.deepEqual(dialogAction({ kind: "yearly", row: lp }, {}),
                   { op: "install", app: "premiere", version: "26", label: "Premiere Pro 2026",
                     removePrevious: null, speechPacks: false, noSpeechPack: false });
  assert.equal(prefixSummary({ pstate: bad }).text, "This is not a prefix (it has no drive_c folder).");
});

test("a card takes the row of its own year when two yearly versions sit side by side", () => {
  // Audition 2025 and 2026 in one lab prefix, as Mud Hut 0.3.0 reported them.
  const r25 = { id: "audition", installed: { version: "25.6.6.005", year: 2025, dir: "Adobe Audition 2025" }, new_major: null };
  const r26 = { id: "audition", installed: { version: "26.5.0.82", year: 2026, dir: "Adobe Audition 2026" }, new_major: null };
  const pr = { id: "premiere", installed: { version: "26.3.0.12", year: 2026 } };
  const card = { id: "audition", version: "2026", exe: "/p/drive_c/Program Files/Adobe/Adobe Audition 2026/Adobe Audition.exe" };
  assert.equal(pickRow([r25, r26, pr], card), r26, "by the folder in the exe path");
  assert.equal(pickRow([r25, r26], { id: "audition", version: "2025" }), r25, "by year");
  assert.equal(pickRow([r25, r26], { id: "audition" }), r26, "else the newest installed");
  assert.equal(pickRow([pr], { id: "premiere" }), pr);
  assert.equal(pickRow([pr], { id: "audition" }), undefined);
  assert.equal(pickRow(undefined, card), undefined);
});

test("two yearly versions of one app get distinct list keys and one id in Update all", () => {
  const r25 = { id: "audition", installed: { year: 2025, dir: "Adobe Audition 2025" }, update: { to: "25.6.7.1", verified: true } };
  const r26 = { id: "audition", installed: { year: 2026, dir: "Adobe Audition 2026" }, update: { to: "26.6.0.3", verified: true } };
  assert.notEqual(rowKey(r25), rowKey(r26));
  assert.deepEqual(dialogAction({ kind: "all", rows: [r25, r26] }, {}).apps, ["audition"]);
  // One choice for both, and no build pinned: the run updates every installed year.
  assert.equal(dialogModel({ kind: "all", rows: [r25, r26] }, { prefixName: "A" }).picks.length, 1);
  assert.equal(dialogAction({ kind: "all", rows: [r25, r26] }, {}).to, null);
});

// --- two installed years of one app ---------------------------------------------------------------

const au = (version, year) => ({ id: "audition", name: "Audition", installed: { version, year, label: version },
                                 update: null, newer_unverified: null, new_major: null, related: [] });

test("outcomeFor: a row takes its own year's outcome, else the app's, never the other year's", () => {
  const outcomes = { [ykey("/p", "audition", "25")]: { state: "updated" }, [ukey("/q", "audition")]: { state: "refused" } };
  assert.equal(outcomeFor(outcomes, "/p", "audition", au("25.6.4.2", 2025)).state, "updated");
  assert.equal(outcomeFor(outcomes, "/p", "audition", au("26.1.0.1", 2026)), undefined);
  assert.equal(outcomeFor(outcomes, "/q", "audition", au("26.1.0.1", 2026)).state, "refused", "no year named: every year");
});

test("Mud Hut's last_update failure shows only on the year it was about", () => {
  const lu = { ok: false, app: "audition", state: "rolled_back", message: "Adobe's installer stopped.", from: "26.1.0.1", to: "26.2.0.9" };
  const ps = { prefix: "/p", ok: true, apps_running: [], update_in_progress: null, last_update: lu,
               apps: [au("25.3.0.40", 2025), au("26.1.0.1", 2026)] };
  assert.equal(cardView({ row: ps.apps[1], id: "audition", name: "Audition", pstate: ps }).outcomePill?.text, "Update put back");
  assert.equal(cardView({ row: ps.apps[0], id: "audition", name: "Audition", pstate: ps }).outcomePill, null);
  assert.equal(sameYear({ from: null, to: null }, ps.apps[0]), true, "a result with no versions can be about any year");
});

test("prefixSummary asks for each row's own outcome", () => {
  const ps = { prefix: "/p", ok: true, apps_running: [], update_in_progress: null, last_update: null,
               apps: [au("25.3.0.40", 2025), au("26.1.0.1", 2026)] };
  const outcomeOf = (r) => (r.installed.year === 2026 ? { state: "incomplete" } : undefined);
  assert.equal(prefixSummary({ pstate: ps, outcomeOf }).dot, "bad");
  assert.equal(prefixSummary({ pstate: ps, outcomeOf: () => undefined }).text, "Up to date");
});

test("outcomeFor: a new year's install shows on the app until its own row is listed", () => {
  const outcomes = { [ykey("/p", "audition", "26")]: { state: "installed", label: "Audition 2026" },
                     [ykey("/p", "audition", "24")]: { state: "updated" } };
  const only25 = [au("25.3.0.40", 2025)];
  assert.equal(outcomeFor(outcomes, "/p", "audition", only25[0], only25).state, "installed", "no 2026 row yet: on the app");
  const both = [au("25.3.0.40", 2025), au("26.0.0.30", 2026)];
  assert.equal(outcomeFor(outcomes, "/p", "audition", both[0], both), undefined, "the 2026 row is listed: only there");
  assert.equal(outcomeFor(outcomes, "/p", "audition", both[1], both).state, "installed");
});

test("download detail: sizes, speed and time left from Mud Hut's progress bytes", () => {
  // Mud Hut 0.3.6, live (2026-10-24): {"bytes_done":1264439438,"bytes_per_sec":40676185,"bytes_total":3417400760,...}
  assert.equal(downloadDetail({ bytes_done: 1264439438, bytes_total: 3417400760, bytes_per_sec: 40676185 }),
               "1.3 of 3.4 GB · 41 MB/s · under 1 min left");
  assert.equal(downloadDetail({ bytes_done: 0.5e9, bytes_total: 9.8e9, bytes_per_sec: 2.5e6 }),
               "0.5 of 9.8 GB · 2.5 MB/s · 1 h 2 min left");
  assert.equal(downloadDetail({ bytes_done: 2e9, bytes_total: 9.8e9, bytes_per_sec: 1.3e6 }),
               "2.0 of 9.8 GB · 1.3 MB/s · 1 h 40 min left");
  assert.equal(downloadDetail({ bytes_done: 12e6, bytes_total: 411e6, bytes_per_sec: 20e6 }),
               "12 of 411 MB · 20 MB/s · under 1 min left");
  assert.equal(downloadDetail({ bytes_done: 1e9, bytes_total: 3.4e9 }), "1.0 of 3.4 GB", "speed not measured yet");
  assert.equal(downloadDetail({ stage: "apply", pct: 70 }), null, "older Mud Hut, or not a download");
  assert.equal(downloadDetail(null), null);
});
