// Tests for AppCard.svelte's state: what a card shows and asks the backend. Run: node --test src/lib/
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { deferred, loadComponent, settle } from "./fixtures/component-script.js";

const { fake, mount, store } = await loadComponent("AppCard.svelte", { cache: "app-card" });
const P = "/home/u/Neutron Prefixes/Adobe 2026";
const running = (pid) => ({ step: "Running", detail: { premiere_pid: pid, display: "wayland", neutron_wine: true } });
const idle = { step: "Idle" };
const app = (extra = {}) => ({ id: "photoshop", name: "Photoshop", accent: "#31a8ff", installed: true, running: false, pid: null, ...extra });
const EXPOSE = ["step", "running", "buttonLabel", "onLaunch", "onForceQuit"];
const named = (name) => fake.calls.filter((c) => c[0] === name);

const { takeBack } = await store("app-watch.js");
beforeEach(() => { takeBack("photoshop", P); fake.calls.length = 0; fake.on = { currentStepApp: () => idle }; });

test("the watched process ended but the app is still open: the card stays Running and keeps watching", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  let exits = 0, alive = true;
  fake.on = { ...fake.on, launchApp: () => running(10), isAppAlive: () => alive, cleanExitApp: () => running(11) };
  const card = await mount({ app: app(), prefix: P, onexit: () => exits++ }, EXPOSE);
  await settle();
  await card.c.onLaunch();
  alive = false;
  ctx.mock.timers.tick(1500); await settle();
  assert.equal(card.c.step.detail.premiere_pid, 11);
  assert.equal(card.c.buttonLabel, "Running");
  assert.equal(exits, 0, "nothing closed");
  // That one is watched now, and its end is a real one.
  fake.on.cleanExitApp = () => idle;
  ctx.mock.timers.tick(1500); await settle();
  assert.equal(card.c.buttonLabel, "Launch");
  assert.equal(exits, 1);
  ctx.mock.timers.tick(6000); await settle();
  assert.equal(named("cleanExitApp").length, 2, "no poll is left");
  card.unmount();
});

test("a card shown again takes up the app it launched before", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  let session = idle;
  fake.on = { currentStepApp: () => session, launchApp: () => (session = running(10)), isAppAlive: () => true,
              adoptApp: () => running(99) };
  const first = await mount({ app: app(), prefix: P }, EXPOSE);
  await settle();
  await first.c.onLaunch();
  first.unmount();                                    // the user opens another tab
  ctx.mock.timers.tick(1500); await settle();
  assert.equal(named("isAppAlive").length, 1, "the app is still watched, once");
  // Back: the app list still says "not running", from before the launch.
  const again = await mount({ app: app(), prefix: P }, EXPOSE);
  await settle();
  assert.deepEqual(named("currentStepApp").at(-1), ["currentStepApp", "photoshop", P]);
  assert.equal(again.c.buttonLabel, "Running");
  ctx.mock.timers.tick(1500); await settle();
  assert.equal(named("isAppAlive").length, 2, "by the card alone");
  assert.equal(named("adoptApp").length, 0);
  again.unmount();
});

test("an app closed while another tab is open is still cleaned up after, once (Collider issue 9)", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  let alive = true, next = running(11);
  fake.on = { ...fake.on, launchApp: () => running(10), isAppAlive: () => alive, cleanExitApp: () => next };
  const card = await mount({ app: app(), prefix: P }, EXPOSE);
  await settle();
  await card.c.onLaunch();
  card.unmount();                                     // Prefixes is opened
  ctx.mock.timers.tick(1500); await settle();
  assert.equal(named("cleanExitApp").length, 0, "it is open");
  alive = false;
  ctx.mock.timers.tick(1500); await settle();
  assert.deepEqual(named("cleanExitApp"), [["cleanExitApp", "photoshop", P]]);
  next = idle;                                        // the copy that took over is closed too
  ctx.mock.timers.tick(1500); await settle();
  ctx.mock.timers.tick(9000); await settle();
  assert.equal(named("cleanExitApp").length, 2, "then nothing is left to watch");
});

test("a card that never ran its app hands nothing over", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  const card = await mount({ app: app(), prefix: P }, EXPOSE);
  await settle(); card.unmount();
  ctx.mock.timers.tick(3000); await settle();
  assert.equal(named("isAppAlive").length, 0);
});

test("a card closed during its launch: the app is watched without it", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  const launch = deferred();
  fake.on = { ...fake.on, launchApp: () => launch.promise, isAppAlive: () => true };
  const card = await mount({ app: app(), prefix: P }, EXPOSE);
  await settle();
  const done = card.c.onLaunch();
  card.unmount();
  launch.resolve(running(10));
  await done;
  ctx.mock.timers.tick(1500); await settle();
  assert.equal(named("isAppAlive").length, 1);
});

test("with no session of its own, a card still takes up the app the list says is open", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setInterval"] });
  fake.on = { currentStepApp: () => { throw new Error("no"); }, adoptApp: () => running(42) };
  const card = await mount({ app: app({ running: true, pid: 42 }), prefix: P }, EXPOSE);
  await settle();
  assert.deepEqual(named("adoptApp"), [["adoptApp", "photoshop", P, 42]]);
  assert.equal(card.c.buttonLabel, "Running");
  card.unmount();
});

test("\"Speech to Text languages…\" opens for the card's own year, and is not there with an older Mud Hut", async () => {
  const { upd } = await store("updates.svelte.js");
  const row = (version, year) => ({ id: "premiere", name: "Premiere Pro", installed: { version, year, dir: `Adobe Premiere Pro ${year}` } });
  upd.prefixes[P] = { ok: true, apps: [row("26.5.2.5", 2026), row("27.0.0.88", 2027)] };
  const opened = [];
  const card = await mount({ app: app({ id: "premiere", name: "Premiere Pro", version: "2027" }), prefix: P,
                             onspeech: (r, version) => opened.push([r.installed.version, version]) }, ["speechOf", "openSpeech"]);
  await settle();
  assert.equal(card.c.speechOf, null, "upd.speech is false until Mud Hut said it can");
  card.c.openSpeech();
  upd.speech = true;
  card.c.openSpeech();
  assert.deepEqual(opened, [["27.0.0.88", "2027"]]);
  card.unmount();
  upd.speech = false; delete upd.prefixes[P];
});
