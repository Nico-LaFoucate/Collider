// Tests for the page's own state (routes/+page.svelte): prefix switching, running jobs, the close
// guard. Run: node --test src/lib/
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
    addPrefix: (p) => p, installTarget: (p) => p,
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
  upd.prefixes = {}; upd.jobs = {}; upd.outcomes = {}; upd.speech = false; upd.speechNotes = {};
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

test("opening All apps does not put an older answer over a newer refresh", async () => {
  const { c } = await start(["apps", "openApps", "refresh"]);
  const slow = deferred();
  fake.on.listApps = () => slow.promise;
  c.openApps(); await settle();
  fake.on.listApps = () => ({ apps: [photoshop({ running: true, pid: 7 })], programs: [] });
  await c.refresh();
  slow.resolve({ apps: [], programs: [] }); await settle();
  assert.equal(c.apps[0]?.pid, 7);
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

test("prefixes that went to the trash with an uninstall take their cards with them", async () => {
  const { c } = await start(["prefix", "prefixValid", "apps", "askUninstall", "runUninstall", "uninstallPrefixes", "busyJobs"], {
    neutronUninstallPlan: () => ({ prefixes: [A] }),
  });
  await c.askUninstall();
  c.uninstallPrefixes = true;
  const run = deferred(), list = deferred();
  fake.on.neutronUninstall = () => run.promise;
  const done = c.runUninstall();
  assert.match(c.busyJobs()[0], /being uninstalled/);
  // It stopped after A: B is the prefix in use now, and its apps are still being read.
  fake.on.workingPrefix = () => ({ prefix: B, valid: true });
  fake.on.listApps = () => list.promise;
  run.reject(new Error("Photoshop is open"));
  await settle();
  assert.deepEqual([c.prefix, c.apps.length], [B, 0], "no card of A under B");
  list.resolve({ apps: [photoshop({ pid: 9 })], programs: [] });
  await done;
  assert.equal(c.apps[0].pid, 9);
  // None is left, and the default folder has the same path as the one that is gone.
  fake.on.neutronUninstall = () => ({ ok: true, removed: 1, prefixes_trashed: [B] });
  fake.on.workingPrefix = () => ({ prefix: B, valid: false });
  await c.askUninstall();
  c.uninstallPrefixes = true;
  await c.runUninstall();
  assert.deepEqual([c.prefixValid, c.apps.length], [false, 0]);
});

const MH = ["view", "mhMethod", "mhInstall", "mhTarget", "openMudHut", "backToMethods", "openUpdates", "startInstall",
            "resetInstall", "openApps", "busyJobs", "prefixActive", "lockFor"];

test("a Mud Hut install stays in view, guarded and locked until it ends, and its failure is shown", async () => {
  const install = deferred();
  const { c, close } = await start(MH, { installApp: () => install.promise, installTarget: () => B });
  c.openMudHut(); c.mhMethod = "offline"; c.mhTarget = "~/Neutron-Prefixes/Adobe 2026";
  const done = c.startInstall({ id: "premiere", name: "Premiere Pro" });
  await settle();
  // The prefix is in use, by the path the Prefixes tab knows it by.
  assert.ok(c.prefixActive(B), "Provision, Remove and the rest wait");
  assert.equal(c.prefixActive(A), null);
  assert.match(c.lockFor(B), /Wait for the Premiere Pro install to finish/);
  for (const go of [c.openApps, c.openMudHut, c.backToMethods, c.openUpdates, c.resetInstall, c.openMudHut]) {
    go(); await settle();
    assert.equal(c.mhInstall.phase, "installing");
    assert.deepEqual(c.busyJobs().map((j) => /Premiere Pro is installing in “Adobe 2026”/.test(j)), [true]);
  }
  assert.equal(c.mhMethod, "offline", "Mud Hut opens on the running install");
  assert.equal(close(), true, "closing asks first");
  c.openApps();
  install.reject(new Error("disk full"));
  await done; await settle();
  assert.equal(c.prefixActive(B), null);
  assert.deepEqual(c.busyJobs(), []);
  c.openUpdates(); c.backToMethods();                 // not the place where the failure is shown
  c.openMudHut();
  assert.equal(c.mhInstall.phase, "error");
  assert.match(c.mhInstall.error, /disk full/);
  c.backToMethods();                                  // seen, and left
  assert.equal(c.mhInstall.phase, "pick");
});

test("an install is reported for the prefix and app it was started with", async () => {
  const install = deferred();
  const { c } = await start(MH, { installApp: () => install.promise });
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = B;
  const done = c.startInstall({ id: "premiere", name: "Premiere Pro" });
  await settle();
  c.mhTarget = "/home/u/other";
  await c.startInstall({ id: "photoshop", name: "Photoshop" });       // one at a time
  assert.equal(named("installApp").length, 1);
  install.resolve({ ok: true });
  await done; await settle();
  assert.deepEqual([c.mhInstall.phase, c.mhInstall.name, c.mhInstall.prefix], ["done", "Premiere Pro", B]);
  assert.deepEqual(named("addPrefix").map((x) => x[1]), [B]);
});

test("a folder that cannot be installed into is refused before anything starts", async () => {
  const { c } = await start(MH, { installTarget: () => { throw "Enter the full path of the folder."; } });
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = "rel/x";
  await c.startInstall({ id: "premiere", name: "Premiere Pro" });
  assert.deepEqual([c.mhInstall.phase, c.mhInstall.error], ["error", "Enter the full path of the folder."]);
  assert.equal(named("installApp").length, 0);
  assert.deepEqual(upd.jobs, {});
  c.resetInstall();
  assert.equal(c.mhTarget, "rel/x", "still there to correct");
});

test("\"Install into\" starts from the prefix in use, also after an install", async () => {
  const { c } = await start([...MH, "mhNew", "pickTarget", "useprefix"], { installApp: () => ({ ok: true }) });
  await c.useprefix(B);
  c.openMudHut();
  assert.equal(c.mhTarget, B);
  await c.useprefix(A);
  c.openMudHut();
  assert.equal(c.mhTarget, A);
  c.mhMethod = "download"; c.pickTarget("");
  const fresh = c.mhTarget;
  assert.ok(![A, B].includes(fresh));
  await c.startInstall({ id: "premiere", name: "Premiere Pro" });
  c.resetInstall();                                   // Install another
  assert.deepEqual([c.mhTarget, c.mhNew], [fresh, false], "the prefix just made is the one in use");
  await c.startInstall({ id: "photoshop", name: "Photoshop" });
  await c.useprefix(B);
  c.openMudHut();
  assert.equal(c.mhInstall.phase, "done");
  c.resetInstall();
  assert.equal(c.mhTarget, B, "the prefix was switched before Install another");
});

test("an install waits for the update running in its prefix", async () => {
  const update = deferred();
  const { c } = await start(MH, { updateAdobeApps: () => update.promise, installApp: () => ({ ok: true }) });
  const { runUpdate } = await store("updates.svelte.js");
  const running = runUpdate({ prefix: B, apps: ["photoshop"] });
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = B;
  await c.startInstall({ id: "premiere", name: "Premiere Pro" });
  assert.equal(named("installApp").length, 0);
  assert.equal(c.mhInstall.phase, "error");
  assert.match(c.mhInstall.error, /Wait for the .* update to finish/);
  update.resolve({ event: "result", ok: true, apps: [] });
  await running;
  assert.equal(upd.jobs[B], undefined);
});

test("closing Collider asks first while plugins are being installed", async () => {
  const job = deferred();
  const { c, close } = await start(["busyJobs", "closeGuard"], { pluginsInstall: () => job.promise });
  const { runPluginInstall } = await store("plugin-job.svelte.js");
  const done = runPluginInstall(B, ["/d/setup.exe"], null);
  assert.equal(c.busyJobs().length, 1);
  assert.match(c.busyJobs()[0], /“Adobe 2026”/);
  assert.equal(close(), true);
  job.resolve({ installed: [] });
  await done;
  assert.deepEqual(c.busyJobs(), []);
  assert.equal(close(), false);
});

test("closing Collider asks first while a prefix for other programs is being set up", async () => {
  const job = deferred();
  const { c, close } = await start(["busyJobs", "setUpProgramsPrefix", "prefix"], { createProgramsPrefix: () => job.promise });
  const done = c.setUpProgramsPrefix();
  await settle();
  assert.equal(c.busyJobs().length, 1);
  assert.match(c.busyJobs()[0], /prefix for other programs is being set up/);
  assert.equal(close(), true);
  job.resolve({ prefix: B });
  await done;
  assert.deepEqual(c.busyJobs(), []);
  assert.equal(c.prefix, B);
});

test("a note from the engine shows in the provision's progress and keeps the bar", async () => {
  // `neutron prefix provision`: "Still working. ..." two minutes into a slow first Wine start.
  const { c } = await start(["runProvision", "provProgress", "provisioning"]);
  const done = deferred();
  let say;
  fake.on.provisionPrefix = (_p, onEvent) => { say = onEvent; return done.promise; };
  const run = c.runProvision(A); await settle();
  say({ event: "progress", stage: "init", pct: 5, msg: "initialising the wine prefix" });
  say({ event: "note", stage: "init", msg: "Still working." });
  assert.deepEqual([c.provProgress.pct, c.provProgress.msg], [5, "Still working."]);
  done.resolve({ ok: true }); await run;
  assert.equal(c.provisioning, null);
});

test("Forget on a missing prefix clears both lists and says when only Collider's changed", async () => {
  for (const [answer, words] of [[true, /^Took \/p\/gone off the list/], [false, /Neutron's own list was not changed/]]) {
    const { c } = await start(["forgetPrefix", "prefixMsg"], { forgetMissingPrefix: () => answer });
    await c.forgetPrefix("/p/gone", true);
    assert.deepEqual(named("forgetMissingPrefix"), [["forgetMissingPrefix", "/p/gone"]]);
    assert.equal(named("removePrefix").length, 0);
    assert.match(c.prefixMsg, words);
    leave(); fake.calls.length = 0;
  }
});

test("Forget: a refusal keeps the prefix, and one whose folder is there leaves only Collider's list", async () => {
  const { c } = await start(["forgetPrefix", "prefixMsg"], { forgetMissingPrefix: () => { throw "programs from it are still running"; } });
  await c.forgetPrefix("/p/open", true);
  assert.match(c.prefixMsg, /still running/);
  await c.forgetPrefix(B);
  assert.deepEqual(named("removePrefix"), [["removePrefix", B]]);
  assert.equal(named("forgetMissingPrefix").length, 1);
});

// --- Speech to Text language packs --------------------------------------------------------------------------

const SPEECH = JSON.parse(readFileSync(new URL("./fixtures/mudhut-speech-packs.json", import.meta.url), "utf8")).runs;
const last = (name) => SPEECH[name].events.at(-1);
const WIZARD = [...MH, "pickInstall", "mhConfirm", "mhEnglish", "mhSpeech", "mhCatalog"];
const premiere = { id: "premiere", name: "Premiere Pro" };

test("installing Premiere Pro asks about English first, with the plan's size, on by default", async () => {
  const { c } = await start(WIZARD, { speechPacksSupported: () => true, installApp: ({ dryRun }) => (dryRun ? last("plan") : last("install")) });
  assert.equal(upd.speech, true, "asked at startup");
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = B;
  c.mhCatalog = [premiere];
  await c.pickInstall(c.mhCatalog[0]);
  assert.deepEqual(c.mhConfirm.english, { bytes: 910300674, out: false, code: null });
  assert.deepEqual([c.mhEnglish, c.mhSpeech], [true, false]);
});

test("a finished install says that the language pack is missing; nothing is added until the button is clicked", async () => {
  const { c } = await start(WIZARD, { installApp: ({ onEvent }) => { SPEECH["install-warning"].events.forEach((e) => onEvent(e)); return last("install-warning"); } });
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = B;
  await c.startInstall(premiere, { noSpeechPack: false }); await settle();
  assert.deepEqual([c.mhInstall.phase, c.mhInstall.note, c.mhInstall.build], ["done", null, "27.0.0.88"]);
  const { speechNoteFor } = await store("updates.svelte.js");
  assert.equal(speechNoteFor(B, "premiere", { installed: { version: c.mhInstall.build } }).state, "missing");
  assert.equal(named("speechPacks").length, 0);
});

test("the wizard's bar does not jump back while the language pack goes in", async () => {
  const seen = [];
  const { c } = await start(WIZARD, {});
  fake.on.installApp = ({ onEvent }) => { for (const e of SPEECH.install.events) { onEvent(e); seen.push([c.mhInstall.stage, c.mhInstall.pct]); } return last("install"); };
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = B;
  await c.startInstall(premiere, { noSpeechPack: true });
  assert.equal(named("installApp")[0][1].noSpeechPack, true);
  assert.deepEqual(seen.filter((s) => s[0] === "speech-packs").map((s) => s[1]), [null, null, null, 100]);
  assert.deepEqual(seen.at(-2), ["provision", 100]);
});

test("with an older Mud Hut the install asks only what it can do", async () => {
  const { speech_packs, ...oldPlan } = last("plan");
  const { c } = await start(WIZARD, { speechPacksSupported: () => false, installApp: () => oldPlan });
  assert.equal(upd.speech, false);
  c.openMudHut(); c.mhMethod = "download"; c.mhTarget = B;
  c.mhCatalog = [premiere];
  await c.pickInstall(c.mhCatalog[0]);
  assert.equal(c.mhConfirm.english, null);
});

test("closing Collider asks first while a language is being removed", async () => {
  const job = deferred();
  const { c, close } = await start(["busyJobs"], { speechPacks: () => job.promise });
  const { runSpeechPacks } = await store("updates.svelte.js");
  const done = runSpeechPacks({ prefix: B, action: "remove", app: "premiere", name: "Premiere Pro", version: "26.5.2.5", langs: ["pt"], names: ["Portuguese"] });
  assert.match(c.busyJobs()[0], /^Speech to Text \(Portuguese\) for Premiere Pro is being removed from “Adobe 2026”/);
  assert.equal(close(), true);
  job.resolve(last("remove")); await done;
  assert.equal(close(), false);
});

test("Close all asks first, closes that prefix and re-reads its fonts and cards", async () => {
  const { c } = await start(["confirmClose", "closing", "closeEverything", "prefixMsg", "prefixes", "openPrefixes"], { closePrefix: () => ({ ok: true, killed: 4 }) });
  c.openPrefixes(); await settle();
  const a = c.prefixes.find((p) => p.path === A);
  const fonts = named("fontsCheck").length, apps = named("listApps").length;
  await c.closeEverything(a); await settle();
  assert.deepEqual(named("closePrefix"), [["closePrefix", A]]);
  assert.equal(c.prefixMsg, "Everything in Adobe is closed.");
  assert.equal(c.closing, null);
  assert.ok(named("fontsCheck").length > fonts);
  assert.ok(named("listApps").length > apps);
});

test("Repair fonts waits for the apps: the Prefixes tab looks again until they are closed, and only then", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  const { c } = await start(["fonts", "openPrefixes", "view"]);
  let open = ["AfterFX.exe"];
  fake.on.fontsCheck = (p) => ({ status: "bad", apps_running: p === A ? open : [] });
  c.openPrefixes(); await settle();
  const asked = () => named("fontsCheck").filter((x) => x[1] === A).length;
  const first = asked();
  ctx.mock.timers.tick(3000); await settle();
  assert.equal(asked(), first + 1);
  assert.deepEqual(c.fonts[A].apps_running, ["AfterFX.exe"]);
  c.view = "apps"; await settle();
  ctx.mock.timers.tick(6000); await settle();
  assert.equal(asked(), first + 1, "not while another tab is open");
  c.view = "prefixes"; await settle();
  open = [];
  ctx.mock.timers.tick(3000); await settle();
  assert.deepEqual(c.fonts[A].apps_running, [], "the button is free");
  ctx.mock.timers.tick(9000); await settle();
  assert.equal(asked(), first + 2, "nothing left to wait for");
});

test("Close all: an app that stays open is named, a refusal keeps the engine's words", async () => {
  const { c } = await start(["closeEverything", "prefixMsg", "prefixes", "openPrefixes", "closing"]);
  c.openPrefixes(); await settle();
  const b = c.prefixes.find((p) => p.path === B);
  fake.on.closePrefix = () => ({ ok: false, still_alive: ["AfterFX.exe"], reason: "(--force ends it without saving.)" });
  await c.closeEverything(b);
  assert.equal(c.prefixMsg, "Still open in Adobe 2026: AfterFX.exe. If an app asks you to save your work, answer it, then try again.");
  fake.on.closePrefix = () => ({ ok: false, setup_running: true, reason: "This prefix is being set up." });
  await c.closeEverything(b);
  assert.equal(c.prefixMsg, "This prefix is being set up.");
  fake.on.closePrefix = () => ({ ok: true, already_clean: true, killed: 0 });
  await c.closeEverything(b);
  assert.equal(c.prefixMsg, "Nothing was running in Adobe 2026.");
  fake.on.closePrefix = () => { throw new Error("no CLI"); };
  await c.closeEverything(b);
  assert.match(c.prefixMsg, /no CLI/);
  assert.equal(c.closing, null);
});
