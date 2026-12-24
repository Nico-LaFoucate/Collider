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
