// Tests for SpeechDialog.svelte's state: what it asks the backend and shows. Run: node --test src/lib/
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deferred, loadComponent, settle } from "./fixtures/component-script.js";

const { fake, mount, store } = await loadComponent("SpeechDialog.svelte", { cache: "speech-dialog" });
const { upd } = await store("updates.svelte.js");
const { runs } = JSON.parse(readFileSync(new URL("./fixtures/mudhut-speech-packs.json", import.meta.url), "utf8"));
const answer = (name) => { const e = runs[name].events.at(-1); return e.event === "error" ? { ...e, ok: false } : e; };
const P = "/lab/A";
const req = { prefix: P, app: { id: "premiere", name: "Premiere Pro" }, row: { installed: { version: "26.5.2.5", year: 2026 } }, version: "2026" };
const EXPOSE = ["list", "result", "asking", "job", "locked", "run"];
const speech = () => fake.calls.filter((c) => c[0] === "speechPacks").map((c) => c[1]).map(({ action, langs, version }) => [action, langs ?? [], version]);

beforeEach(() => {
  fake.calls.length = 0; upd.jobs = {}; upd.prefixes = {}; upd.speechNotes = {};
  fake.on = { checkAdobeUpdates: () => ({ prefixes: [] }), speechPacks: ({ action }) => answer(action) };
});

test("it lists, adds for exactly the listed build, shows the wait, then lists again", async () => {
  const hold = deferred();
  const d = await mount({ req, prefixName: "A" }, EXPOSE);
  await settle();
  assert.equal(d.c.list.available.length, 16);
  fake.on.speechPacks = async ({ action, onEvent }) => {
    if (action === "list") return answer("list");
    runs["add-waiting"].events.forEach((e) => onEvent(e));
    await hold.promise;
    return answer("add");
  };
  const done = d.c.run("add", { lang: "pt", name: "Portuguese" });
  await settle();
  assert.deepEqual([d.c.job.stage, d.c.job.msg], ["waiting", "Speech to Text (Portuguese) is downloaded. Close Premiere Pro to finish."]);
  assert.match(d.c.locked, /Wait for the Speech to Text \(Portuguese\)/);
  await d.c.run("add", { lang: "en", name: "English" });
  hold.resolve(); await done;
  assert.deepEqual(speech(), [["list", [], "2026"], ["add", ["pt"], "26.5.2.5"], ["list", [], "2026"]], "a click during a job does nothing");
  assert.equal(d.c.result.state, "added");
  assert.equal(d.c.job, null);
  d.unmount();
});

test("removing, and each refusal, ends with its sentence and a fresh list", async () => {
  const d = await mount({ req, prefixName: "A" }, EXPOSE);
  await settle();
  for (const [name, state] of [["remove", "removed"], ["app-running", "refused"], ["not-installed", "refused"], ["install-failed", "refused"]]) {
    fake.on.speechPacks = ({ action }) => answer(action === "list" ? "list" : name);
    d.c.asking = "pt";
    await d.c.run("remove", { lang: "pt", name: "Portuguese" });
    assert.deepEqual([d.c.asking, d.c.result.state], [null, state], name);
    assert.ok(d.c.result.message);
  }
  d.unmount();
});

test("a list that cannot be read says why", async () => {
  fake.on.speechPacks = () => { throw new Error("mudhut speech-packs exited with code 2"); };
  const d = await mount({ req, prefixName: "A" }, EXPOSE);
  await settle();
  assert.match(d.c.list.block, /exited with code 2/);
  d.unmount();
});
