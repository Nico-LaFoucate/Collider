// Tests for lib/plugin-remove.js (Remove on the Plugins page). Run: node --test src/lib/
// The answers are what `neutron --json plugins remove` prints.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemFor, appSections, pluginOutcome, pluginRemoveModel } from "./plugin-remove.js";

const T = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => (k in v ? String(v[k]) : `{${k}}`));
const AEX = { id: "shared:Glow.aex", kind: "shared", name: "Glow.aex", version: null, path: "/p/drive_c/MediaCore/Glow.aex" };
const PROG = { id: "program:HKLM\\GlowFX", kind: "program", name: "Glow FX 2.1", version: "2.1", path: null };
const FILTER = { id: "photoshop-plugins:F.8bf", kind: "app-plugin", name: "F.8bf", path: "/p/F.8bf", app: "photoshop" };
const inv = { extensions: [], shared: ["Glow.aex"], programs: [{ name: "Glow FX 2.1" }], items: [AEX, PROG, FILTER] };
const model = (over) => pluginRemoveModel({ item: AEX, prefixName: "Adobe", phase: "ready", ...over }, T);
const all = (m) => [m.title, ...m.lines, m.block].join(" ");

test("a row finds its item by path, id or program name", () => {
  assert.equal(itemFor(inv, { path: AEX.path }), AEX);
  assert.equal(itemFor(inv, { id: "shared:Glow.aex" }), AEX);
  assert.equal(itemFor(inv, { program: "Glow FX 2.1" }), PROG);
  assert.equal(itemFor(inv, { program: "Glow.aex" }), undefined, "a plugin's name is no program");
  assert.equal(itemFor(inv, { id: "shared:Other.aex" }), undefined);
});

test("a CLI without `plugins remove` gives no items: no row has Remove and no app section shows", () => {
  const { items, ...old } = inv;
  assert.equal(itemFor(old, { id: "shared:Glow.aex" }), undefined);
  assert.equal(itemFor(null, { id: "shared:Glow.aex" }), undefined);
  assert.deepEqual(appSections(old), []);
  // And the page draws the button only for an item.
  const page = readFileSync(new URL("./PluginsPanel.svelte", import.meta.url), "utf8");
  assert.match(page, /#snippet remove\(item\)\}\s*\{#if item\}/);
});

test("one app's own plugins and scripts are grouped under their folder's key", () => {
  const script = { id: "photoshop-scripts:S.jsx", kind: "app-script", name: "S.jsx", app: "photoshop" };
  assert.deepEqual(appSections({ items: [AEX, FILTER, script] }),
                   [["photoshop-plugins", [FILTER]], ["photoshop-scripts", [script]]]);
});

test("files: the confirmation names the plugin, its place and the trash", () => {
  const m = model({ dry: pluginOutcome({ ok: true, dry_run: true, action: "trash", link: false }) });
  assert.equal(m.title, "Remove Glow.aex?");
  assert.match(m.lines[0], /Glow\.aex moves from “Adobe” to the trash.*restore/);
  assert.deepEqual([m.confirm, m.canConfirm, m.path], ["Move to trash", true, AEX.path]);
});

test("a link says that its files stay", () => {
  const m = model({ dry: pluginOutcome({ ok: true, dry_run: true, action: "trash", link: true }) });
  assert.match(m.lines[0], /Only the link moves to the trash/);
});

test("a program says that its own uninstaller runs, and never mentions the trash", () => {
  const dry = pluginOutcome({ ok: true, dry_run: true, action: "uninstall", programs: ["Glow Hub"] });
  const m = model({ item: PROG, dry });
  assert.equal(m.confirm, "Uninstall");
  assert.match(all(m), /own uninstaller.*Glow Hub/);
  assert.doesNotMatch(all(m), /trash/i);
  const busy = model({ item: PROG, phase: "removing", dry });
  assert.deepEqual([busy.canCancel, busy.canConfirm, busy.busy], [false, false, true]);
  assert.doesNotMatch(all(busy), /trash/i);
  const done = model({ item: PROG, phase: "done", dry, result: pluginOutcome({ ok: true, action: "uninstall" }) });
  assert.doesNotMatch(all(done), /trash/i);
});

test("a plugin of a vendor's program cannot be confirmed and offers the program", () => {
  const owner = { id: PROG.id, name: PROG.name, removable: true };
  const m = model({ dry: pluginOutcome({ ok: false, reason: "belongs", installed_by: [owner] }) });
  assert.deepEqual([m.canConfirm, m.instead], [false, owner]);
  assert.match(m.block, /Glow FX 2\.1/);
  const not = model({ dry: pluginOutcome({ ok: false, reason: "belongs", installed_by: [{ ...owner, removable: false }] }) });
  assert.equal(not.instead, null, "a program the CLI would not uninstall is only named");
});

test("a program of the same name is pointed out, and the plugin can still go", () => {
  const m = model({ dry: pluginOutcome({ ok: true, dry_run: true, action: "trash", maybe_installed_by: [PROG] }) });
  assert.deepEqual([m.canConfirm, m.instead], [true, PROG]);
  assert.match(m.block, /If it put this plugin there/);
});

test("a refusal shows the CLI's reason, and an open app can be checked again", () => {
  const m = model({ dry: pluginOutcome({ ok: false, reason: "close Photoshop first", running: ["photoshop"] }) });
  assert.deepEqual([m.canConfirm, m.recheck, m.block], [false, true, "Close Photoshop first"]);
  assert.equal(model({ dry: pluginOutcome(null, "no CLI") }).block, "No CLI");
  assert.equal(model({ dry: pluginOutcome({ ok: false }) }).block, "Neutron gave no reason.");
});

test("nothing can be confirmed before the dry run came back", () => {
  assert.equal(model({ phase: "checking", dry: null }).canConfirm, false);
});

test("the outcome: in the trash, or not removed with the reason", () => {
  const dry = pluginOutcome({ ok: true, dry_run: true, action: "trash" });
  const ok = model({ phase: "done", dry, result: pluginOutcome({ ok: true, action: "trash", result: "trashed" }) });
  assert.deepEqual([ok.title, ok.canConfirm, ok.cancel], ["Glow.aex was removed", false, "Close"]);
  assert.match(ok.lines[0], /in the trash.*restore/);
  const no = model({ phase: "done", dry, result: pluginOutcome({ ok: false, reason: "the trash is not available" }) });
  assert.deepEqual([no.title, no.block], ["Glow.aex was not removed", "The trash is not available"]);
});
