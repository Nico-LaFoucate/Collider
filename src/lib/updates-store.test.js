// Tests for lib/updates.svelte.js (the shared store). Run: node --test src/lib/
//
// The store uses Svelte runes, so the test compiles it with the project's own Svelte compiler and
// swaps `$lib/api.js` for a scripted fake that answers like Mud Hut does (CONTRACT.md shapes). The
// compiled copies go under node_modules/.cache, where `svelte/internal/client` resolves.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { compileModule } from "svelte/compiler";
import { mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cache = join(here, "../../node_modules/.cache/collider-store-test");
mkdirSync(cache, { recursive: true });

// The fake api: every call is recorded; answers come from `fake.*` set by each test.
writeFileSync(join(cache, "api.js"), `
  export const fake = { calls: [], check: null, update: null, install: null };
  export async function checkAdobeUpdates(prefixes, opts) { fake.calls.push(["check", prefixes, opts]); return fake.check(prefixes, opts); }
  export async function updateAdobeApps(args) { fake.calls.push(["update", args]); return fake.update(args); }
  export async function rollbackAdobeApp(args) { fake.calls.push(["rollback", args]); return fake.rollback(args); }
  export async function installApp(args) { fake.calls.push(["install", args]); return fake.install(args); }
  export async function speechPacksSupported() { fake.calls.push(["speechSupported"]); return fake.speechSupported(); }
  export async function speechPacks(args) { fake.calls.push(["speech", args]); return fake.speech(args); }
`);
// updates-logic.js imports the i18n helper relatively; copy it so the cached copy resolves.
cpSync(join(here, "i18n"), join(cache, "i18n"), { recursive: true });
for (const f of ["updates-logic.js", "speech-packs.js"]) writeFileSync(join(cache, f), readFileSync(join(here, f), "utf8"));
const src = readFileSync(join(here, "updates.svelte.js"), "utf8");
const js = compileModule(src, { filename: "updates.svelte.js", generate: "client" }).js.code
  .replaceAll('"$lib/api.js"', '"./api.js"').replaceAll('"$lib/updates-logic.js"', '"./updates-logic.js"')
  .replaceAll('"$lib/speech-packs.js"', '"./speech-packs.js"').replaceAll('"$lib/i18n"', '"./i18n/index.js"');
writeFileSync(join(cache, "updates.compiled.js"), js);

const store = await import(pathToFileURL(join(cache, "updates.compiled.js")).href);
const { fake } = await import(pathToFileURL(join(cache, "api.js")).href);
const { upd, ukey } = store;

const P = "/home/u/Neutron Prefixes/Adobe 2026";
const Q = "/home/u/.premiere2025";
const row = (id, name, extra = {}) => ({
  id, name, installed: { version: "26.3.0.12", year: 2026, managed_by: "hdpim" },
  update: { kind: "in_place", to: "26.5.2.3", label: "26.5.2", verified: true, download_bytes: 1, can_update: true },
  newer_unverified: null, new_major: null, related: [], ...extra,
});
const result = (prefixes, extra = {}) => ({ event: "result", ok: true, schema: 1, checked_at: "2026-10-16T14:02:11Z",
  online: true, feed_error: null, from_cache: false, supported: true, prefixes, ...extra });
const pobj = (prefix, apps, extra = {}) => ({ prefix, ok: true, apps_running: [], update_in_progress: null,
  last_update: null, apps, ...extra });

beforeEach(() => {
  fake.calls.length = 0;
  upd.supported = true; upd.unsupported = null; upd.failed = null; upd.lastNetwork = null; upd.lastReachedAt = null;
  upd.prefixes = {}; upd.jobs = {}; upd.outcomes = {}; upd.speech = false; upd.speechNotes = {}; upd.details = [];
  store.setUpdateHooks({ prefixChanged: () => {} });
});

test("a check keys rows by the prefix string Mud Hut echoes; two prefixes keep the same app apart", async () => {
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro")]),
                             pobj(Q, [row("premiere", "Premiere Pro", { update: null })])]);
  await store.check([P, Q]);
  assert.deepEqual(fake.calls[0], ["check", [P, Q], { maxAge: "24h", refresh: false, offline: false }]);
  assert.equal(store.rowFor(P, "premiere").update.to, "26.5.2.3");
  assert.equal(store.rowFor(Q, "premiere").update, null);
  assert.equal(upd.lastReachedAt, "2026-10-16T14:02:11Z");
});

test("Check now passes --refresh; an offline read never sets Last checked", async () => {
  fake.check = (_p, o) => result([pobj(P, [])], o.offline ? { online: false, checked_at: "2099-01-01T00:00:00Z" } : {});
  await store.check([P], { offline: true });
  assert.deepEqual(fake.calls[0][2], { maxAge: null, refresh: false, offline: true });
  assert.equal(upd.lastReachedAt, null);
  assert.equal(upd.lastNetwork, null);
  await store.checkNow([P]);
  assert.deepEqual(fake.calls[1][2], { maxAge: "24h", refresh: true, offline: false });
  assert.equal(upd.lastReachedAt, "2026-10-16T14:02:11Z");
});

test("Last checked is Mud Hut's feed.fetched_at, from any check, never the run time", async () => {
  fake.check = () => result([pobj(P, [])], { checked_at: "2026-10-16T18:30:00Z", from_cache: true,
                                             feed: { fetched_at: "2026-10-16T09:00:00Z", source: "cache" } });
  await store.check([P], { offline: true });
  assert.equal(upd.lastReachedAt, "2026-10-16T09:00:00Z", "an offline read reports when the list was fetched");
  fake.check = () => result([pobj(P, [])], { feed: { fetched_at: null, source: "cache" }, online: false });
  await store.check([P]);
  assert.equal(upd.lastReachedAt, "2026-10-16T09:00:00Z", "a check that could not reach Adobe keeps the last time");
  fake.check = () => result([pobj(P, [])], { feed: { fetched_at: "2026-10-15T00:00:00Z", source: "cache" } });
  await store.check([P]);
  assert.equal(upd.lastReachedAt, "2026-10-16T09:00:00Z", "never goes back in time");
});

test("the real Mud Hut result (3c6e464) loads into the store", async () => {
  const real = JSON.parse(readFileSync(join(here, "fixtures/check-updates-mudhut-3c6e464.json"), "utf8"));
  fake.check = () => ({ ...real, supported: true });
  await store.check(real.prefixes.map((p) => p.prefix), { offline: true });
  assert.equal(upd.lastReachedAt, "2026-10-17T02:15:08Z", "feed.fetched_at, not checked_at 03:23:48");
  assert.equal(store.rowFor("/lab/cr/AE2026", "premiere").update.download_bytes, 3955197627);
  assert.equal(upd.prefixes["/nonexistent/x"].ok, false);
  assert.deepEqual(store.followedPrefixes(), []);
});

test("offline is a quiet status; the rows stay", async () => {
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro")])], { online: false, feed_error: "Couldn't reach Adobe." });
  await store.check([P]);
  assert.equal(upd.lastNetwork.online, false);
  assert.equal(upd.lastNetwork.feed_error, "Couldn't reach Adobe.");
  assert.equal(upd.lastReachedAt, null);
  assert.ok(store.rowFor(P, "premiere"));
  assert.equal(upd.failed, null);
});

test("a Mud Hut too old to check stops the checks; a failed check is kept quietly", async () => {
  fake.check = () => ({ ok: true, supported: false, reason: "too-old" });
  await store.check([P]);
  assert.equal(upd.supported, false);
  assert.equal(upd.unsupported, "too-old");
  await store.check([P]);
  assert.equal(fake.calls.length, 1, "no more checks once unsupported");
  upd.supported = true;
  fake.check = () => { throw new Error("mudhut check-updates returned non-JSON (exit 101)."); };
  await store.check([P]);
  assert.match(upd.failed, /non-JSON/);
});

test("a partial read merges one prefix; a full check replaces the map", async () => {
  fake.check = () => result([pobj(P, []), pobj(Q, [])]);
  await store.check([P, Q]);
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro")])]);
  await store.check([P], { offline: true, partial: true });
  assert.ok(upd.prefixes[Q], "a partial read keeps the other prefix");
  await store.check([P]);
  assert.equal(upd.prefixes[Q], undefined, "a full check drops a prefix it no longer reports");
});

test("update: progress and per-app outcomes land in the store, the prefix is re-read, the page told", async () => {
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro"), row("aftereffects", "After Effects")])]);
  await store.check([P]);
  const changed = [];
  store.setUpdateHooks({ prefixChanged: (p) => changed.push(p) });
  let seenJob = null;
  fake.update = async ({ onEvent }) => {
    onEvent({ event: "progress", app: "premiere", stage: "download", pct: 42, msg: "Downloading" });
    seenJob = JSON.parse(JSON.stringify(upd.jobs[P]));
    onEvent({ event: "app_result", app: "premiere", ok: true, from: "26.3.0.12", to: "26.5.2.3" });
    onEvent({ event: "app_result", app: "aftereffects", ok: false, state: "rolled_back", message: "Adobe's installer stopped.", log: "/l" });
    return { event: "result", ok: false, prefix: P, apps: [], exit: 1 };
  };
  const r = await store.runUpdate({ prefix: P, apps: ["premiere", "aftereffects"], noSnapshot: true,
                                    labels: { premiere: "26.5.2", aftereffects: "26.5" } });
  assert.equal(r.exit, 1);
  assert.deepEqual(fake.calls[1][1].apps, ["premiere", "aftereffects"]);
  assert.equal(fake.calls[1][1].noSnapshot, true);
  assert.equal(fake.calls[1][1].to, null);
  assert.deepEqual([seenJob.kind, seenJob.app, seenJob.stage, seenJob.pct], ["update", "premiere", "download", 42]);
  assert.equal(upd.jobs[P], undefined, "the job is gone afterwards");
  const of = (id) => store.outcomeFor(P, id, store.rowFor(P, id));
  assert.equal(of("premiere").state, "updated");
  assert.equal(of("premiere").toLabel, "26.5.2");
  assert.equal(of("aftereffects").state, "rolled_back");
  assert.deepEqual(fake.calls[2], ["check", [P], { maxAge: null, refresh: false, offline: true }]);
  assert.ok(changed.includes(P));
});

test("update refused because an app runs: an outcome without failure, Mud Hut's sentence kept", async () => {
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro")])]);
  fake.update = async () => ({ event: "error", ok: false, code: "app-running", exit: 3, prefix_changed: false,
                               apps_running: ["Premiere Pro"], message: "Close Premiere Pro first." });
  await store.runUpdate({ prefix: P, apps: ["premiere"], to: "26.5.2.3" });
  assert.equal(fake.calls.find((c) => c[0] === "update")[1].to, "26.5.2.3");
  const o = store.outcomeFor(P, "premiere", store.rowFor(P, "premiere"));
  assert.equal(o.state, "refused");
  assert.equal(o.message, "Close Premiere Pro first.");
  assert.equal(o.prefixChanged, false);
});

test("update rolled back (exit 7) or not put back (exit 8) without per-app events", async () => {
  fake.check = () => result([pobj(P, [row("photoshop", "Photoshop")])]);
  for (const [exit, state] of [[7, "rolled_back"], [8, "incomplete"]]) {
    fake.update = async () => ({ event: "result", ok: false, prefix: P, apps: [], exit });
    await store.runUpdate({ prefix: P, apps: ["photoshop"] });
    assert.equal(upd.outcomes[ukey(P, "photoshop")].state, state);
  }
});

test("Mud Hut could not run at all: a failure with the reason, and the job is cleared", async () => {
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro")])]);
  fake.update = async () => { throw new Error("failed to spawn `mudhut`"); };
  await store.runUpdate({ prefix: P, apps: ["premiere"] });
  assert.equal(upd.outcomes[ukey(P, "premiere")].state, "failed");
  assert.match(upd.outcomes[ukey(P, "premiere")].message, /spawn/);
  assert.equal(store.anyJob(), false);
});

test("one job per prefix; a second prefix can run at the same time", { timeout: 5000 }, async () => {
  fake.check = () => result([]);
  let release;
  fake.update = () => new Promise((r) => { release = r; });
  const first = store.runUpdate({ prefix: P, apps: ["premiere"] });
  assert.equal(await store.runUpdate({ prefix: P, apps: ["aftereffects"] }), null, "the prefix is held");
  assert.equal(fake.calls.filter((c) => c[0] === "update").length, 1);
  const releaseP = release;
  const second = store.runUpdate({ prefix: Q, apps: ["premiere"] });
  assert.equal(fake.calls.filter((c) => c[0] === "update").length, 2, "another prefix is not held");
  assert.deepEqual(Object.keys(upd.jobs).sort(), [Q, P].sort());
  assert.equal(store.anyJob(), true);
  releaseP({ event: "result", ok: true, prefix: P, apps: [] });
  release({ event: "result", ok: true, prefix: Q, apps: [] });
  await first; await second;
  assert.equal(store.anyJob(), false);
  assert.equal(upd.outcomes[ukey(P, "premiere")].state, "updated");
  assert.equal(upd.outcomes[ukey(Q, "premiere")].state, "updated");
});

test("a Mud Hut up to 0.3.16 names its tested build: the store shows and updates to Adobe's newest", async () => {
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro", { newer_unverified: { to: "26.6.0.1", label: "26.6" } })])]);
  await store.check([P]);
  assert.deepEqual([upd.prefixes[P].apps[0].update.to, store.targetLabels(upd.prefixes[P].apps)], ["26.6.0.1", { premiere: "26.6" }]);
});

test("yearly install: an install job, version and choices passed, outcome installed", async () => {
  fake.check = () => result([]);
  fake.install = async ({ onEvent }) => { onEvent({ event: "progress", stage: "download", pct: 10, msg: "x" });
                                          return { event: "result", ok: true, version: "27.0.0.40",
                                                   removed_previous: [{ version: "26.3.0.12", removed: true }] }; };
  await store.runYearlyInstall({ prefix: P, app: "premiere", name: "Premiere Pro", version: "27", label: "Premiere Pro 2027",
                                 removePrevious: "26.3.0.12", speechPacks: false });
  const args = fake.calls.find((c) => c[0] === "install")[1];
  assert.deepEqual([args.app, args.method, args.prefix, args.version, args.removePrevious, args.speechPacks],
                   ["premiere", "download", P, "27", "26.3.0.12", false]);
  assert.deepEqual(store.outcomeFor(P, "premiere", { id: "premiere", installed: { version: "27.0.0.40" } }),
                   { state: "installed", label: "Premiere Pro 2027", message: "Removed Premiere Pro 26.3.0.12.", warn: false });
});

// Two yearly versions of one app side by side (Audition 2025 = 25.x, 2026 = 26.x): Mud Hut reports one row
// and one result per install, all under the same app id. Each row must show its OWN install's result.
const y25 = (extra = {}) => row("audition", "Audition", { installed: { version: "25.3.0.40", year: 2025, dir: "Adobe Audition 2025" },
  update: { kind: "in_place", to: "25.6.4.2", label: "25.6.4", verified: true, download_bytes: 1, can_update: true }, ...extra });
const y26 = (extra = {}) => row("audition", "Audition", { installed: { version: "26.1.0.1", year: 2026, dir: "Adobe Audition 2026" },
  update: { kind: "in_place", to: "26.2.0.9", label: "26.2", verified: true, download_bytes: 1, can_update: true }, ...extra });

test("two installed years, one run: each row shows its own install's result and label", async () => {
  fake.check = () => result([pobj(P, [y25(), y26()])]);
  await store.check([P]);
  fake.update = async ({ onEvent }) => {
    onEvent({ event: "app_result", app: "audition", ok: true, from: "25.3.0.40", to: "25.6.4.2" });
    onEvent({ event: "app_result", app: "audition", ok: false, state: "rolled_back", from: "26.1.0.1", to: "26.2.0.9",
              message: "Adobe's installer stopped." });
    return { event: "result", ok: false, prefix: P, apps: [], exit: 7 };
  };
  await store.runUpdate({ prefix: P, apps: ["audition"], labels: store.targetLabels([y25(), y26()]) });
  const o25 = store.outcomeFor(P, "audition", y25()), o26 = store.outcomeFor(P, "audition", y26());
  assert.equal(o25.state, "updated");
  assert.equal(o25.toLabel, "25.6.4", "the 2025 row's label is the build 2025 went to");
  assert.equal(o26.state, "rolled_back", "the 2026 row keeps its own result, not 2025's");
});

test("a run for one year (--to) is about that year only, and leaves the other year's earlier result", async () => {
  fake.check = () => result([pobj(P, [y25(), y26()])]);
  await store.check([P]);
  fake.update = async ({ onEvent }) => {
    onEvent({ event: "app_result", app: "audition", ok: true, from: "25.3.0.40", to: "25.6.4.2" });
    return { event: "result", ok: true, prefix: P, apps: [] };
  };
  await store.runUpdate({ prefix: P, apps: ["audition"], to: "25.6.4.2" });
  fake.update = async () => ({ event: "error", ok: false, code: "app-running", exit: 3, prefix_changed: false,
                               apps_running: ["Audition"], message: "Close Audition first." });
  await store.runUpdate({ prefix: P, apps: ["audition"], to: "26.2.0.9" });
  assert.equal(store.outcomeFor(P, "audition", y26()).state, "refused", "the refusal is about the 2026 run");
  assert.equal(store.outcomeFor(P, "audition", y25()).state, "updated", "2025's earlier result stays");
});

test("confirmed builds run one after another as one job, each with its own --to and result", async () => {
  fake.check = () => result([pobj(P, [y25(), y26(), row("mediaencoder", "Media Encoder")])]);
  await store.check([P]);
  const jobs = [];
  fake.update = async ({ apps, to, onEvent }) => {
    jobs.push([[...upd.jobs[P].apps], upd.jobs[P].later]);
    if (apps[0] === "audition") throw new Error("Mud Hut stopped.");
    onEvent({ event: "app_result", app: apps[0], ok: true, from: "26.3.0.12", to });
    return { event: "result", ok: true, prefix: P, apps: [] };
  };
  await store.runUpdate({ prefix: P, apps: ["audition", "mediaencoder"], noSnapshot: true,
                          runs: [{ app: "audition", to: "26.2.0.9" }, { app: "mediaencoder", to: "26.5.2.3" }] });
  const calls = fake.calls.filter((c) => c[0] === "update").map((c) => [c[1].apps, c[1].to, c[1].noSnapshot]);
  assert.deepEqual(calls, [[["audition"], "26.2.0.9", true], [["mediaencoder"], "26.5.2.3", true]]);
  assert.deepEqual(jobs, [[["audition", "mediaencoder"], 1], [["audition", "mediaencoder"], 0]], "one job for the whole confirmation");
  assert.equal(store.outcomeFor(P, "audition", y26()).state, "failed", "a failed app does not stop the next one");
  assert.equal(store.outcomeFor(P, "audition", y25()), undefined, "2025 was not part of it");
  assert.equal(store.outcomeFor(P, "mediaencoder", store.rowFor(P, "mediaencoder")).state, "updated");
  assert.equal(store.anyJob(), false);
  assert.equal(fake.calls.filter((c) => c[0] === "check").length, 2, "the prefix is re-read once, at the end");
});

test("a yearly install: success shows on the new year's row only; a failure shows on the app", async () => {
  fake.check = () => result([pobj(P, [y25(), y26()])]);   // the re-read after the install lists the new year
  fake.install = async () => ({ event: "result", ok: true, version: "26.0.0.30", removed_previous: [] });
  await store.runYearlyInstall({ prefix: P, app: "audition", name: "Audition", version: "26", label: "Audition 2026" });
  assert.equal(store.outcomeFor(P, "audition", y26()).state, "installed");
  assert.equal(store.outcomeFor(P, "audition", y25()), undefined, "the 2025 row was not installed");
  fake.check = () => result([pobj(P, [y25()])]);           // 2026 is not installed
  fake.install = async () => { throw new Error("no network"); };
  await store.runYearlyInstall({ prefix: P, app: "audition", name: "Audition", version: "26", label: "Audition 2026" });
  assert.equal(store.outcomeFor(P, "audition", y25()).state, "failed", "no 2026 row exists, so the app shows it");
});

test("an update left running by an earlier Collider: followed until it finishes, then the page is told", async () => {
  const changed = [];
  store.setUpdateHooks({ prefixChanged: (p) => changed.push(p) });
  const running = { pid: 4242, apps: ["premiere"], started_at: "2026-10-16T14:03:00Z", stage: "apply", log: "/p/.mudhut/update.log" };
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro")], { update_in_progress: running })]);
  await store.check([P], { offline: true });
  assert.deepEqual(store.followedPrefixes(), [P]);
  fake.check = () => result([pobj(P, [row("premiere", "Premiere Pro", { update: null })],
    { last_update: { ok: false, app: "premiere", state: "rolled_back", message: "m", at: "x" } })]);
  await store.check([P], { offline: true, partial: true });
  assert.deepEqual(store.followedPrefixes(), []);
  assert.deepEqual(changed, [P]);
  store.stopUpdateChecks();
});

// --- Speech to Text language packs (Mud Hut's --json from fixtures/mudhut-speech-packs.json) ---------------

const SPEECH = JSON.parse(readFileSync(join(here, "fixtures/mudhut-speech-packs.json"), "utf8")).runs;
/** Play a run: its events to `onEvent`, then its terminal object as the backend resolves it. */
const play = (name, onEvent, each = () => {}) => {
  for (const ev of SPEECH[name].events) { onEvent?.(ev); each(ev); }
  const last = SPEECH[name].events.at(-1);
  return last.event === "error" ? { ...last, ok: false } : last;
};
const pr26 = row("premiere", "Premiere Pro", { installed: { version: "26.5.2.5", year: 2026 }, update: null });
const pr27 = row("premiere", "Premiere Pro", { installed: { version: "27.0.0.88", year: 2027 }, update: null });
const addPt = { prefix: P, action: "add", app: "premiere", name: "Premiere Pro", version: "26.5.2.5", langs: ["pt"], names: ["Portuguese"] };

test("speech: an older Mud Hut, or none, hides everything about language packs", async () => {
  fake.speechSupported = () => true;
  await store.checkSpeechSupport();
  assert.equal(upd.speech, true);
  for (const no of [() => false, () => { throw new Error("no command"); }]) {
    fake.speechSupported = no;
    await store.checkSpeechSupport();
    assert.equal(upd.speech, false);
  }
});

test("speech: adding a language is a job that waits for the apps, then a note on that year's app", async () => {
  const changed = [];
  store.setUpdateHooks({ prefixChanged: (p) => changed.push(p) });
  fake.check = () => result([pobj(P, [pr26, pr27])]);
  const seen = [];
  fake.speech = async ({ onEvent }) => {
    play("add-waiting", onEvent, () => seen.push([upd.jobs[P].stage, upd.jobs[P].locked]));
    assert.equal(upd.jobs[P].msg, "Speech to Text (Portuguese) is downloaded. Close Premiere Pro to finish.");
    assert.equal((await store.runSpeechPacks(addPt)).state, "refused", "one job per prefix");
    return play("add", onEvent);
  };
  const o = await store.runSpeechPacks(addPt);
  assert.deepEqual(seen.at(-1), ["waiting", false], "Launch is not locked while it downloads and waits");
  assert.equal(o.state, "added");
  const { onEvent, ...args } = fake.calls.find((c) => c[0] === "speech")[1];
  assert.deepEqual(args, { action: "add", langs: ["pt"], prefix: P, app: "premiere", version: "26.5.2.5" });
  assert.equal(fake.calls.filter((c) => c[0] === "speech").length, 1);
  assert.equal(upd.jobs[P], undefined);
  assert.equal(store.speechNoteFor(P, "premiere", pr26).state, "added");
  assert.equal(store.speechNoteFor(P, "premiere", pr27), undefined, "2027 did not get it");
  assert.deepEqual(changed, [P]);
});

test("speech: a refusal, a failure and a crash end as a note with the reason; only an add can be tried again", async () => {
  fake.check = () => result([pobj(P, [pr26])]);
  for (const [name, action, text] of [["network", "add", /^Couldn't reach Adobe/], ["install-failed", "add", /^Adobe's installer couldn't add/],
                                      ["app-running", "remove", /^Close Premiere Pro first/]]) {
    fake.speech = async ({ onEvent }) => play(name, onEvent);
    const o = await store.runSpeechPacks({ ...addPt, action });
    assert.match(o.message, text);
    const n = store.speechNoteFor(P, "premiere", pr26);
    assert.deepEqual([n.state, n.action, n.message], ["failed", action, o.message]);
  }
  fake.speech = async () => { throw new Error("gone"); };
  assert.equal((await store.runSpeechPacks(addPt)).state, "failed");
  assert.ok(upd.details.some((d) => d.startsWith("Speech to Text add (install-failed): Adobe's installer did not add") && d.includes("182")), "for Copy details");
  assert.equal(store.anyJob(), false);
});

test("speech: an install without its pack leaves the note with Add on the new year, and adding clears it", async () => {
  fake.check = () => result([pobj(P, [pr26, pr27])]);
  fake.install = async ({ onEvent }) => play("install-warning", onEvent);
  await store.runYearlyInstall({ prefix: P, app: "premiere", name: "Premiere Pro", version: "27", label: "Premiere Pro 2027", noSpeechPack: false });
  assert.deepEqual(store.outcomeFor(P, "premiere", pr27), { state: "installed", label: "Premiere Pro 2027", message: null, warn: false });
  const n = store.speechNoteFor(P, "premiere", pr27);
  assert.deepEqual([n.state, n.langs, n.version], ["missing", ["en"], "27.0.0.88"]);
  assert.equal(store.speechNoteFor(P, "premiere", pr26), undefined);
  assert.equal(fake.calls.filter((c) => c[0] === "speech").length, 0, "nothing is added by itself");
  assert.ok(upd.details.some((d) => d.startsWith("Speech to Text pack left out (download-failed): its download failed (GET https://")), "for Copy details");
  fake.speech = async ({ onEvent }) => play("add", onEvent);
  await store.runSpeechPacks({ ...addPt, version: n.version, langs: n.langs, names: n.names });
  assert.equal(store.speechNoteFor(P, "premiere", pr27).state, "added");
});

test("speech: the choices of a yearly install reach Mud Hut", async () => {
  fake.check = () => result([]);
  fake.install = async ({ onEvent }) => play("install", onEvent);
  await store.runYearlyInstall({ prefix: P, app: "premiere", version: "27", label: "x", noSpeechPack: true });
  const args = fake.calls.find((c) => c[0] === "install")[1];
  assert.deepEqual([args.noSpeechPack, args.speechPacks], [true, false]);
  assert.equal(store.speechNoteFor(P, "premiere", pr27), undefined);
});

test("speech: an update says once that Premiere Pro has no pack, adds nothing, and the next update asks anew", async () => {
  fake.check = () => result([pobj(P, [pr26])]);
  await store.check([P]);
  fake.update = async ({ onEvent }) => play("update", onEvent);
  await store.runUpdate({ prefix: P, apps: ["premiere"], to: "26.5.2.5" });
  const n = store.speechNoteFor(P, "premiere", pr26);
  assert.deepEqual([n.state, n.label], ["none", "Premiere Pro 2026"]);
  assert.equal(fake.calls.filter((c) => c[0] === "speech").length, 0);
  assert.equal(store.outcomeFor(P, "premiere", pr26).state, "updated");
  fake.update = async () => ({ event: "result", ok: true, prefix: P, apps: [], without_speech_pack: [] });
  await store.runUpdate({ prefix: P, apps: ["premiere"] });
  assert.equal(store.speechNoteFor(P, "premiere", pr26), undefined);
});

test("speech: the install's own step has no percentage, so the card's bar does not jump back", async () => {
  fake.check = () => result([]);
  const pcts = [];
  fake.install = async ({ onEvent }) => play("install", onEvent, (ev) => { if (ev.event === "progress") pcts.push(upd.jobs[P]?.pct); });
  await store.runYearlyInstall({ prefix: P, app: "premiere", version: "27", label: "x" });
  const installed = pcts.indexOf(100, 1);
  assert.deepEqual(pcts.slice(-5), [null, null, null, 100, 100]);
  assert.ok(installed > 0);
});

test("going back runs as a job on the prefix; its outcome is that year's, and raw text goes to Copy details", async () => {
  const r26 = row("premiere", "Premiere Pro"), r27 = row("premiere", "Premiere Pro", { installed: { version: "27.0.1.4", year: 2027 } });
  upd.prefixes = { [P]: pobj(P, [r26, r27]) };
  fake.check = () => result([pobj(P, [r26, r27])]);
  let during = null;
  fake.rollback = ({ onEvent }) => {
    onEvent({ event: "progress", app: "premiere", stage: "rollback", pct: 5, msg: "putting back" });
    during = { ...upd.jobs[P] };
    return { event: "error", ok: false, code: "rollback-changed", exit: 1, message: "RAW TEXT", prefix_changed: false };
  };
  const a = { prefix: P, app: "premiere", snapshot: "S27", from: "27.0.1.4", to: "27.0.0.40", label: "27.0" };
  await store.runRollback(a);
  assert.deepEqual([during.kind, during.stage, during.pct, during.locked], ["rollback", "rollback", null, true]);
  const { onEvent, ...sent } = fake.calls.find((c) => c[0] === "rollback")[1];
  assert.deepEqual(sent, { prefix: P, app: "premiere", snapshot: "S27" });
  assert.equal(store.outcomeFor(P, "premiere", r27).code, "rollback-changed");
  assert.equal(store.outcomeFor(P, "premiere", r26), undefined, "2026 says nothing");
  assert.ok(upd.details.some((d) => d.includes("RAW TEXT")));
  assert.equal(upd.jobs[P], undefined);
  fake.rollback = () => ({ event: "result", ok: true, from: "27.0.1.4", to: "27.0.0.40", notes: [] });
  await store.runRollback(a);
  assert.equal(store.outcomeFor(P, "premiere", r27).state, "went-back");
  // Apps that go along: part of the job, and each says so on its own card, also when it stops partway.
  const ps = { app: "photoshop", name: "Photoshop", from: "28.0.1.9", to: "28.0.0.20", to_label: "28.0" }, ae = { app: "aftereffects", name: "After Effects" };
  fake.rollback = () => { during = [...upd.jobs[P].apps]; return { event: "error", ok: false, code: "rollback-failed", failed_app: "aftereffects", went_back: [ps], not_back: [ae, { app: "premiere", name: "Premiere Pro" }] }; };
  await store.runRollback({ ...a, along: ["photoshop", "aftereffects"] });
  assert.deepEqual(during, ["premiere", "photoshop", "aftereffects"]);
  const of = (id, version) => store.outcomeFor(P, id, row(id, id, { installed: { version, year: 2027 } }));
  assert.deepEqual([of("photoshop", "28.0.0.20").label, of("aftereffects", "27.0.1.2").code, of("premiere", "27.0.1.4").code], ["28.0", "rollback-failed", "rollback-failed"]);
  // Nothing runs while another job holds the prefix.
  upd.jobs[P] = { kind: "update", apps: ["photoshop"] };
  fake.calls.length = 0;
  assert.equal(await store.runRollback(a), null);
  assert.equal(fake.calls.length, 0);
});
