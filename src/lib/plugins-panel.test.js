// Tests for PluginsPanel.svelte: an install outlives the panel. Run: node --test src/lib/
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { deferred, loadComponent, settle } from "./fixtures/component-script.js";

const { fake, mount, store } = await loadComponent("PluginsPanel.svelte", { cache: "plugins-panel" });
const { plug } = await store("plugin-job.svelte.js");
const A = "/home/u/Neutron-Prefixes/Adobe";
const B = "/home/u/Neutron-Prefixes/Adobe 2026";
const EXPOSE = ["busy", "busyText", "results", "note", "install", "clearResults", "inv"];
const named = (name) => fake.calls.filter((c) => c[0] === name);

beforeEach(() => {
  fake.calls.length = 0;
  fake.on = { pluginsList: () => ({ extensions: [], shared: [], programs: [], apps: {} }), pluginsFolders: () => ({ folders: {} }) };
  plug.running = null; plug.results = {};
});

test("an install that fails after the user left the tab is there when they come back", async () => {
  const job = deferred();
  fake.on.pluginsInstall = () => job.promise;
  const first = await mount({ prefix: A }, EXPOSE);
  await settle();
  first.c.install(["/d/setup.exe"]);
  await settle();
  assert.match(first.c.busyText, /Running the installer/);
  first.unmount();
  // Another prefix's panel: busy, but not with something of its own.
  const other = await mount({ prefix: B }, EXPOSE);
  await settle();
  assert.equal(other.c.busy, true);
  assert.match(other.c.busyText, /another prefix/);
  await other.c.install(["/d/two.exe"]);
  assert.equal(named("pluginsInstall").length, 1, "one installer at a time");
  other.unmount();
  const again = await mount({ prefix: A }, EXPOSE);
  await settle();
  assert.equal(again.c.busy, true);
  const reads = named("pluginsList").length;
  job.reject(new Error("installer failed"));
  await settle();
  assert.equal(again.c.busy, false);
  assert.deepEqual(again.c.results.map((r) => [r.file, r.ok]), [["/d/setup.exe", false]]);
  assert.match(again.c.results[0].reason, /installer failed/);
  assert.equal(named("pluginsList").length, reads + 1, "what is installed is read again");
  again.unmount();
  const b = await mount({ prefix: B }, EXPOSE);
  assert.equal(b.c.results, null, "results belong to their prefix");
  b.unmount();
});

test("results add up and the note stays until Clear", async () => {
  fake.on.pluginsInstall = (_p, files) => ({ ok: true, installed: files.map((file) => ({ file, ok: true })), note: "Restart the app." });
  const p = await mount({ prefix: A }, EXPOSE);
  await settle();
  await p.c.install(["/d/a.aex"]);
  fake.on.pluginsInstall = (_p, files) => ({ ok: false, installed: files.map((file) => ({ file, ok: false, reason: "no" })), note: null });
  await p.c.install(["/d/b.aex"]);
  assert.deepEqual(p.c.results.map((r) => r.ok), [true, false]);
  assert.equal(p.c.note, "Restart the app.");
  p.c.clearResults();
  assert.deepEqual([p.c.results, p.c.note], [null, null]);
  p.unmount();
});
