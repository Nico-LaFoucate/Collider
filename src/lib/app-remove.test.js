// Tests for lib/app-remove.js ("Remove…" in an Adobe app's menu). Run: node --test src/lib/
// Rows follow Mud Hut's check-updates shape; terminal objects are what `mudhut --json remove`
// (0.3.14, src/remove.rs) prints.

import { test } from "node:test";
import assert from "node:assert/strict";
import { removableRow, removeVersion, versionLabel, stageText, removeOutcome, removeDialogModel } from "./app-remove.js";

const ame = (year = 2026, extra = {}) => ({
  id: "mediaencoder", name: "Media Encoder",
  installed: { version: `${year - 2000}.5.2.2`, base: `${year - 2000}.0`, label: `${year - 2000}.5.2`, year,
               dir: `Adobe Media Encoder ${year}`, managed_by: "hdpim", ...extra },
});
const card = (over = {}) => ({ id: "mediaencoder", name: "Media Encoder", version: "2026",
  exe: "/p/drive_c/Program Files/Adobe/Adobe Media Encoder 2026/Adobe Media Encoder.exe", installed: true, ...over });
const T = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => (k in v ? String(v[k]) : `{${k}}`));

test("Remove is offered on an Adobe app card that Mud Hut lists in the prefix", () => {
  assert.equal(removableRow(card(), [ame()])?.id, "mediaencoder");
  // A copy from Windows WITH Adobe's records is removable (Mud Hut removes what the record lists).
  assert.ok(removableRow(card(), [ame(2026, { managed_by: "windows-copy" })]));
});

test("Remove is never offered for a program, an app Mud Hut does not list, or a copy without Adobe's records", () => {
  assert.equal(removableRow(card({ id: "program-notepadpp", kind: "program" }), [ame()]), null);
  assert.equal(removableRow(card(), []), null);
  assert.equal(removableRow(card(), undefined), null, "no check-updates answer yet (or no Mud Hut)");
  assert.equal(removableRow(card(), [{ ...ame(), id: "bridge" }]), null);
  assert.equal(removableRow(card(), [ame(2026, { managed_by: "adopt-needed" })]), null);
  assert.equal(removableRow(card(), [{ id: "mediaencoder", name: "Media Encoder", installed: null }]), null);
  assert.equal(removableRow(null, [ame()]), null);
});

test("two installed years: the card's own year is the row, and it is passed as --version", () => {
  const rows = [ame(2025), ame(2026)];
  const row25 = removableRow(card({ version: "2025",
    exe: "/p/drive_c/Program Files/Adobe/Adobe Media Encoder 2025/Adobe Media Encoder.exe" }), rows);
  assert.equal(row25.installed.year, 2025);
  assert.equal(removeVersion(rows, row25), "2025");
  assert.equal(removeVersion(rows, removableRow(card(), rows)), "2026");
});

test("one installed version: no --version (Mud Hut picks the only one)", () => {
  const rows = [ame(), { ...ame(), id: "photoshop" }];
  assert.equal(removeVersion(rows, removableRow(card(), rows)), null);
  // A folder without a year (Lightroom Classic) beside a second record: the build is passed.
  const lr = (v) => ({ id: "lightroom", installed: { version: v, year: null, managed_by: "hdpim" } });
  assert.equal(removeVersion([lr("14.5.1"), lr("15.0.0")], lr("15.0.0")), "15.0.0");
});

test("the dialog names the year Mud Hut's dry run reports, else the build", () => {
  assert.equal(versionLabel({ year: "2026", version: "26.5.2.2" }, ame()), "2026");
  assert.equal(versionLabel({ year: null, version: "15.0.1.3" }, null), "15.0.1.3");
  assert.equal(versionLabel(null, ame(2025)), "2025");
});

test("Mud Hut's remove stages read as words; an unknown stage keeps its own message", () => {
  assert.equal(stageText({ event: "progress", stage: "remove", pct: 20, msg: "removing …" }, T), "Removing it with Adobe's uninstaller…");
  assert.equal(stageText({ event: "progress", stage: "provision", pct: 80 }, T), "Updating the menu entries…");
  assert.equal(stageText({ event: "note", msg: "closing Adobe's background helpers (CCXProcess)" }, T),
               "closing Adobe's background helpers (CCXProcess)");
  assert.equal(stageText({ event: "progress", stage: "later", msg: "x" }, T), "x");
});

const DRY = { event: "result", ok: true, dry_run: true, app: "mediaencoder", prefix: "/p", settings_kept: true,
  would_remove: { version: "26.5.2.2", codex: "26.5", year: "2026", dir: "C:\\Program Files\\Adobe\\Adobe Media Encoder 2026" } };

test("outcomes: dry run, removed, refused (nothing changed), failed", () => {
  assert.equal(removeOutcome(DRY).state, "ready");
  assert.equal(removeOutcome(DRY).would.dir, "C:\\Program Files\\Adobe\\Adobe Media Encoder 2026");
  const done = removeOutcome({ event: "result", ok: true, app: "mediaencoder", settings_kept: true, provisioned: true,
    removed: [{ version: "26.5.2.2", year: "2026", removed: true, left_in_place: "/p/drive_c/Program Files/Adobe/Adobe Media Encoder 2026" }] });
  assert.equal(done.state, "removed");
  assert.equal(done.provisioned, true);
  assert.match(done.leftInPlace, /Media Encoder 2026$/);
  const busy = removeOutcome({ event: "error", ok: false, code: "app-running", exit: 3, prefix_changed: false,
    apps_running: ["Photoshop"], message: "Close Photoshop first. This needs every Adobe app in this prefix closed. Nothing was changed." });
  assert.equal(busy.state, "refused");
  assert.deepEqual(busy.appsRunning, ["Photoshop"]);
  assert.equal(removeOutcome({ event: "error", ok: false, code: "not-removable", exit: 1, prefix_changed: false, message: "m" }).state, "refused");
  assert.equal(removeOutcome({ event: "error", ok: false, code: "uninstall-failed", exit: 1, message: "m" }).state, "failed");
  assert.equal(removeOutcome(null, "mudhut remove exited with code 2").state, "failed");
});

const ctx = (over = {}) => ({ name: "Media Encoder", prefixName: "Adobe 2026", row: ame(), phase: "ready",
  dry: removeOutcome(DRY), appsRunning: [], ...over });

test("the confirmation names the app, year, prefix, folder, and that settings stay", () => {
  const m = removeDialogModel(ctx(), T);
  assert.equal(m.title, "Remove Media Encoder 2026?");
  assert.match(m.lines[0], /Media Encoder 2026 \(26\.5\.2\.2\) from “Adobe 2026”/);
  assert.equal(m.folder, "C:\\Program Files\\Adobe\\Adobe Media Encoder 2026");
  assert.ok(m.lines.includes("Your settings, presets and plug-ins stay."));
  assert.equal(m.canConfirm, true);
  assert.equal(m.block, null);
});

test("an open Adobe app in the prefix blocks the confirmation with the update dialog's sentence", () => {
  const m = removeDialogModel(ctx({ appsRunning: ["Photoshop", "Bridge"] }), T);
  assert.equal(m.canConfirm, false);
  assert.equal(m.block, "Close Photoshop and Bridge first. Removing needs every Adobe app in “Adobe 2026” closed.");
});

test("a dry run Mud Hut refuses shows its sentence and nothing to confirm", () => {
  const dry = removeOutcome({ event: "error", ok: false, code: "ambiguous", exit: 1, prefix_changed: false,
    message: "Media Encoder is installed more than once here: 2025 (25.6.0.11), 2026 (26.5.2.2). Say which with --version (e.g. --version 2025). Nothing was changed." });
  const m = removeDialogModel(ctx({ dry }), T);
  assert.equal(m.canConfirm, false);
  assert.match(m.block, /installed more than once/);
  assert.equal(m.cancel, "Close");
});

test("while checking and removing: no confirm; while removing, no cancel either", () => {
  const c = removeDialogModel(ctx({ phase: "checking", dry: null }), T);
  assert.equal(c.canConfirm, false);
  assert.equal(c.canCancel, true);
  const r = removeDialogModel(ctx({ phase: "removing", progress: "Updating the menu entries…" }), T);
  assert.equal(r.canConfirm, false);
  assert.equal(r.canCancel, false);
  assert.equal(r.title, "Removing Media Encoder 2026…");
  assert.equal(r.lines[0], "Updating the menu entries…");
});

test("done: removed, refused at the start, failed", () => {
  const ok = removeDialogModel(ctx({ phase: "done", result: { state: "removed", provisioned: false, leftInPlace: "/x" } }), T);
  assert.equal(ok.title, "Media Encoder 2026 was removed");
  assert.equal(ok.lines.length, 3);
  assert.equal(ok.cancel, "Close");
  const no = removeDialogModel(ctx({ phase: "done", result: { state: "refused", message: "Close Photoshop first." } }), T);
  assert.equal(no.title, "Media Encoder 2026 was not removed");
  assert.equal(no.blockCls, "warn");
  const bad = removeDialogModel(ctx({ phase: "done", result: { state: "failed", message: "HDPIM said 3" } }), T);
  assert.equal(bad.blockCls, "bad");
  assert.equal(bad.block, "HDPIM said 3");
});

test("with another version left (--version passed), the menu entry is not promised away", () => {
  const one = removeDialogModel(ctx(), T);
  assert.ok(one.lines.includes("Its menu entry is removed too. Other apps in this prefix are not touched."));
  const two = removeDialogModel(ctx({ version: "2026" }), T);
  assert.ok(two.lines.includes("Its other versions and the other apps in this prefix are not touched."));
  assert.ok(!two.lines.some((l) => l.startsWith("Its menu entry")));
});
