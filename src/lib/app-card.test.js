// Tests for AppCard.svelte's state: what a card shows and asks the backend. Run: node --test src/lib/
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { loadComponent, settle } from "./fixtures/component-script.js";

const { fake, mount } = await loadComponent("AppCard.svelte", { cache: "app-card" });
const P = "/home/u/Neutron Prefixes/Adobe 2026";
const running = (pid) => ({ step: "Running", detail: { premiere_pid: pid, display: "wayland", neutron_wine: true } });
const idle = { step: "Idle" };
const app = (extra = {}) => ({ id: "photoshop", name: "Photoshop", accent: "#31a8ff", installed: true, running: false, pid: null, ...extra });
const EXPOSE = ["step", "running", "buttonLabel", "onLaunch", "onForceQuit"];
const named = (name) => fake.calls.filter((c) => c[0] === name);

beforeEach(() => { fake.calls.length = 0; fake.on = { currentStepApp: () => idle }; });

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
