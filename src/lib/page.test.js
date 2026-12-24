// Tests for the page's own state (routes/+page.svelte): prefix switching, running jobs, the close
// guard. Run: node --test src/lib/
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { deferred, loadComponent, settle } from "./fixtures/component-script.js";

const { fake, mount, store } = await loadComponent("../routes/+page.svelte", { cache: "page" });
const { upd, stopUpdateChecks } = await store("updates.svelte.js");
const A = "/home/u/Neutron-Prefixes/Adobe";
const B = "/home/u/Neutron-Prefixes/Adobe 2026";
const photoshop = (extra = {}) => ({ id: "photoshop", name: "Photoshop", accent: "#31a8ff", installed: true, running: false, pid: null, ...extra });
const named = (name) => fake.calls.filter((c) => c[0] === name);

let page = null;
/** The page after startup, working in prefix A. */
async function start(expose, on = {}) {
  let selected = A;
  fake.on = {
    getSettings: () => ({ language: "en" }), versions: () => ({ cli: "1", neutron_wine: "1" }),
    workingPrefix: () => ({ prefix: selected, valid: true, default_new: A }),
    listPrefixes: () => ({ prefixes: [A, B].map((path) => ({ path, name: path.split("/").pop(), valid: true, selected: path === selected, apps: [] })) }),
    discoverPrefixes: () => ({ found: [] }), selectPrefix: (p) => { selected = p; }, fontsCheck: () => ({ status: "good" }),
    prefixInfo: (p) => ({ valid: true, wineprefix: p }), doctor: () => ({ checks: [] }),
    listApps: () => ({ apps: [photoshop()], programs: [] }),
    checkAdobeUpdates: (prefixes) => ({ prefixes: prefixes.map((prefix) => ({ prefix, ok: true, apps: [] })) }),
    ...on,
  };
  page = await mount({}, expose);
  await settle(); await settle();
  return page;
}

const leave = () => { page?.unmount(); page = null; stopUpdateChecks(); };
after(leave);
beforeEach(() => {
  leave();
  fake.calls.length = 0;
  upd.prefixes = {}; upd.jobs = {}; upd.outcomes = {};
});

test("opening All apps re-reads which apps are open", async () => {
  const { c } = await start(["view", "apps", "openApps", "openPrefixes", "error"]);
  assert.equal(c.apps[0].running, false);
  c.openPrefixes();
  fake.on.listApps = () => ({ apps: [photoshop({ running: true, pid: 7 })], programs: [] });   // started from the app menu
  c.openApps(); await settle();
  assert.equal(c.view, "apps");
  assert.equal(c.apps[0].pid, 7);
  // A read that fails keeps what is there.
  fake.on.listApps = () => { throw new Error("no"); };
  c.openApps(); await settle();
  assert.equal(c.apps.length, 1);
  assert.equal(c.error, null);
});

test("switching prefix takes the old prefix's cards off the screen at once", async () => {
  const { c } = await start(["prefix", "apps", "programs", "info", "health", "dotnet48", "useprefix", "refreshing", "error"], {
    listApps: () => ({ apps: [photoshop({ running: true, pid: 7 })], programs: [{ id: "program-x", name: "X" }], dotnet48: true }),
  });
  assert.equal(c.apps.length, 1);
  const list = deferred();
  fake.on.listApps = () => list.promise;
  const done = c.useprefix(B);
  await settle();
  assert.equal(c.prefix, B);
  assert.deepEqual([c.apps.length, c.programs.length, c.dotnet48], [0, 0, false], "nothing of the old prefix under the new one");
  list.reject(new Error("no answer"));
  await done;
  assert.deepEqual([c.apps.length, c.refreshing], [0, false]);
  assert.match(c.error, /no answer/);
});

test("a slow answer about the old prefix is dropped after a switch", async () => {
  const slow = deferred();
  const { c } = await start(["prefix", "apps", "info", "health", "refresh", "useprefix", "refreshing"]);
  fake.on.listApps = (p) => (p === A ? slow.promise : { apps: [photoshop({ pid: 2, running: true })], programs: [] });
  const old = c.refresh();
  await settle();
  await c.useprefix(B);
  slow.resolve({ apps: [photoshop({ pid: 1, running: true })], programs: [] });
  await old;
  assert.equal(c.apps[0].pid, 2);
  assert.equal(c.info.wineprefix, B);
  assert.equal(c.refreshing, false);
});

test("an old prefix's failed answer says nothing about the new one", async () => {
  const slow = deferred();
  const { c } = await start(["apps", "info", "refresh", "useprefix", "error"]);
  fake.on.prefixInfo = (p) => (p === A ? slow.promise : { valid: true, wineprefix: p });
  const old = c.refresh();
  await settle();
  await c.useprefix(B);
  slow.reject(new Error("old prefix"));
  await old;
  assert.equal(c.error, null);
  assert.equal(c.info.wineprefix, B);
});
