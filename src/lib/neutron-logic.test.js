// Tests for lib/neutron-logic.js. Run: node --test src/lib/
// The results follow what `neutron --json update` prints (bin/neutron cmd_setup).

import { test } from "node:test";
import assert from "node:assert/strict";
import { updateSummary, shouldUpdateAgain, uninstallSummary } from "./neutron-logic.js";

const NEEDS = { ok: false, min_cli: "1.0.0-beta.70", reason: "neutron-wine 11.10-300 needs Neutron CLI 1.0.0-beta.70 or newer (this is 1.0.0-beta.59)",
                hint: "Run `neutron update` again: it updates the CLI first" };
const steps = (cli, wine, prefixes = {}) => [
  { step: "cli", ok: true, version: "1.0.0-beta.59", ...cli },
  { step: "neutron-wine", ok: true, version: "11.10-256", status: "installed", ...wine },
  { step: "prefixes", ok: true, moved: ["/p"], skipped: [], failed: [], left: [], ...prefixes },
];
const KEPT = { status: "kept", note: `kept: ${NEEDS.reason}. ${NEEDS.hint}` };

test("an update that installed everything says so", () => {
  assert.deepEqual(updateSummary({ ok: true, steps: steps() }),
                   [{ text: "Up to date. Prefixes were moved to the newest runtime.", warn: false }]);
});

test("a runtime that was not installed is never 'Up to date', and the reason and hint are shown", () => {
  const s = updateSummary({ ok: true, steps: steps({}, KEPT), needs_newer_cli: NEEDS });
  assert.ok(s.every((l) => !l.text.includes("Up to date")), JSON.stringify(s));
  assert.equal(s[0].warn, true);
  assert.ok(s[0].text.includes(NEEDS.reason) && s[0].text.includes(NEEDS.hint), s[0].text);
  // The step alone says it too.
  const byStep = updateSummary({ ok: true, steps: steps({}, KEPT) });
  assert.ok(byStep[0].warn && byStep[0].text.includes(NEEDS.hint) && !byStep[0].text.includes("Up to date"));
});

test("a Neutron from a distribution package that is behind names the package manager's command", () => {
  const note = "1.0.0-beta.70 is out; update the aur package (neutron-collider-bin) with: paru -Syu neutron-collider-bin";
  const s = updateSummary({ ok: true, steps: steps({ status: "package", note }) });
  assert.deepEqual(s, [{ text: note, warn: true }]);
  // One that is not behind has a note too: nothing to do, so it is "Up to date".
  const managed = "managed by the aur package (neutron-collider-bin); update it with: paru -Syu neutron-collider-bin";
  assert.deepEqual(updateSummary({ ok: true, steps: steps({ status: "package", note: managed }) }),
                   [{ text: "Up to date. Prefixes were moved to the newest runtime.", warn: false }]);
});

test("prefixes that were not moved are still named, beside a kept runtime too", () => {
  const detail = "not moved while an app runs in them: /p (photoshop).";
  const s = updateSummary({ ok: true, steps: steps({}, KEPT, { detail }), needs_newer_cli: NEEDS });
  assert.equal(s.length, 2);
  assert.deepEqual(s[1], { text: `Update finished. Prefixes: ${detail}`, warn: true });
});

test("the update runs again by itself only when it just installed the newer Neutron it needs", () => {
  const r = (cli) => ({ ok: true, steps: steps(cli, KEPT), needs_newer_cli: NEEDS });
  assert.equal(shouldUpdateAgain(r({ version: "1.0.0-beta.70" }), "1.0.0-beta.59"), true);
  assert.equal(shouldUpdateAgain(r({}), "1.0.0-beta.59"), false, "the CLI did not change: it would end the same way");
  assert.equal(shouldUpdateAgain(r({ status: "package" }), "1.0.0-beta.58"), false, "the package manager updates it");
  assert.equal(shouldUpdateAgain({ ok: true, steps: steps({ version: "1.0.0-beta.70" }) }, "1.0.0-beta.59"), false);
  assert.equal(shouldUpdateAgain(r({ version: "1.0.0-beta.70" }), null), false);
});

test("uninstall: what was removed, and where the prefixes are", () => {
  assert.deepEqual(uninstallSummary({ ok: true, removed: 12, failed: [], prefixes_not_removed: ["/p"], prefixes_trashed: [] }),
                   [{ text: "Neutron was uninstalled (12 items removed). Your prefixes were kept.", warn: false }]);
  assert.deepEqual(uninstallSummary({ ok: true, removed: 12, failed: [], prefixes_not_removed: [], prefixes_trashed: ["/p"] }),
                   [{ text: "Neutron was uninstalled (12 items removed). Your prefixes are in the trash.", warn: false }]);
});

test("an uninstall that left something behind is not reported as done, and names each path", () => {
  const s = uninstallSummary({ ok: false, removed: 11, failed: ["/a: Permission denied", "/b: busy"], prefixes_not_removed: [] });
  assert.deepEqual(s.map((l) => l.warn), [true, true, true]);
  assert.ok(!s[0].text.includes("was uninstalled"), s[0].text);
  assert.deepEqual(s.slice(1).map((l) => l.text), ["/a: Permission denied", "/b: busy"]);
});
