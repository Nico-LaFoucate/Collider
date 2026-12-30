// Tests for the Speech to Text language packs (speech-packs.js, their parts of updates-logic.js and install-choice.js).
// Run: node --test src/lib/   The Mud Hut output comes from fixtures/mudhut-speech-packs.json, which the Rust tests play too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { speechRow, packSize, speechError, speechOutcome, speechList } from "./speech-packs.js";
import { englishOption } from "./install-choice.js";
import { dialogModel, dialogAction, speechFlags, speechEnglishLabel, outcomeFromInstall, installNote, speechFromInstall,
         speechFromUpdate, speechNoteView, speechReason, progressNote, isTechnical, detailsText, nextProgress, stageLabel, cardView, waitSentence, activeUpdate, prefixSummary,
         SPEECH_LABEL, SPEECH_HELP, SPEECH_ENGLISH_HELP } from "./updates-logic.js";
import { t, setLocale } from "./i18n/index.js";

const { runs } = JSON.parse(readFileSync(new URL("./fixtures/mudhut-speech-packs.json", import.meta.url), "utf8"));
/** What Collider's backend resolves with for a run: the terminal object, an error with ok:false. */
const answer = (name) => { const e = runs[name].events.at(-1); return e.event === "error" ? { ...e, ok: false } : e; };
const PR = { name: "Premiere Pro" };
const row = (id = "premiere", installed = {}) => ({ id, name: id === "premiere" ? "Premiere Pro" : "Media Encoder",
  installed: { version: "26.5.2.5", year: 2026, label: "26.5.2", managed_by: "hdpim", ...installed }, update: null,
  new_major: { year: 2027, to: "27.0.0.88", label: "2027", major: 27, verified: true } });

// --- 1. the install options ------------------------------------------------------------------------

test("fresh install: English is offered with the size from Mud Hut's dry run", () => {
  const o = englishOption(answer("plan"), "premiere", true);
  assert.deepEqual(o, { bytes: 910300674, out: false, code: null });
  assert.equal(speechEnglishLabel(o.bytes), "English Speech to Text (about 0.9 GB)");
  assert.equal(speechEnglishLabel(1.24e9), "English Speech to Text (about 1.2 GB)", "the plan's number, not a constant");
  assert.equal(speechEnglishLabel(null), "English Speech to Text (about 0.9 GB)", "no plan");
});

test("fresh install: English says why it would be left out, and is hidden where there is nothing to choose", () => {
  assert.deepEqual(englishOption(answer("plan-full-disk"), "premiere", true), { bytes: 910300674, out: true, code: "disk-full" });
  assert.equal(englishOption(answer("plan"), "mediaencoder", true), null, "Media Encoder comes without one");
  const { speech_packs, ...old } = answer("plan");
  assert.equal(englishOption(old, "premiere", false), null, "an older Mud Hut's plan has no speech_packs");
  assert.equal(englishOption(old, "premiere", true), null, "Adobe has no English pack for this version, or it is there already");
  assert.deepEqual(englishOption(null, "premiere", true), { bytes: null, out: false, code: null }, "the plan failed: Mud Hut can do it, size unknown");
  assert.equal(englishOption(null, "premiere", false), null);
});

test("--no-speech-pack and --speech-packs never go together", () => {
  for (const english of [true, false]) for (const all of [true, false]) {
    const f = speechFlags({ english, all });
    assert.ok(!(f.speechPacks && f.noSpeechPack));
    assert.deepEqual(f, { speechPacks: all, noSpeechPack: !all && !english });
  }
});

test("yearly install: English on by default, off passes noSpeechPack, all languages include it", () => {
  const req = { kind: "yearly", row: row() };
  const opts = (choices = {}, speech = true) => dialogModel(req, { prefixName: "A", speech, choices }).options.filter((o) => o.key.startsWith("speech"));
  assert.deepEqual(opts().map((o) => [o.key, o.label, o.value, !!o.included]),
    [["speechEnglish", "English Speech to Text (about 0.9 GB)", true, false], ["speechPacks", "All 16 languages (14.5 GB)", false, false]]);
  assert.equal(opts({ speechPacks: true })[0].included, true);
  assert.equal(dialogAction(req, {}).noSpeechPack, false);
  assert.equal(dialogAction(req, { speechEnglish: false }).noSpeechPack, true);
  const both = dialogAction(req, { speechEnglish: false, speechPacks: true });
  assert.deepEqual([both.speechPacks, both.noSpeechPack], [true, false]);
  assert.deepEqual(dialogModel({ kind: "yearly", row: row("mediaencoder") }, { prefixName: "A", speech: true }).options
    .filter((o) => o.key.startsWith("speech")).map((o) => o.key), ["speechPacks"]);
  assert.deepEqual(opts({}, false).map((o) => o.key), ["speechPacks"], "an older Mud Hut: only what it can do");
});

// --- 2. the install's warning ------------------------------------------------------------------------

test("an install without its pack: installed, the pack is missing, and a button that adds it", () => {
  const r = answer("install-warning");
  assert.deepEqual([r.ok, r.exit], [true, undefined], "exit code 0");
  const o = outcomeFromInstall(r, { label: "Premiere Pro 2027", name: "Premiere Pro" });
  assert.deepEqual([o.state, o.message, o.warn], ["installed", null, false], "the pill and note of a good install");
  assert.deepEqual([o.speech.langs, o.speech.version, o.speech.app], [["en"], "27.0.0.88", "premiere"]);
  const v = speechNoteView(o.speech);
  assert.equal(v.text, "Premiere Pro 2027 is installed, but its Speech to Text language pack (English) is missing: it couldn't be downloaded.");
  assert.deepEqual([v.button, v.cls], ["Add English", "warn"]);
  assert.ok(!v.text.includes("mudhut"), "no command to type: the button does it");
  const old = answer("install-warning"); delete old.speech_packs.reason_code;
  assert.equal(speechNoteView(speechFromInstall(old, { label: "Premiere Pro 2027", name: "Premiere Pro" })).text, "Premiere Pro 2027 is installed, but its Speech to Text language pack (English) is missing.");
  assert.equal(outcomeFromInstall(answer("install"), { label: "x", name: "x" }).speech, undefined, "nothing to say when it went in");
});

test("every reason_code is a plain sentence in both languages, and an unknown one a general sentence", () => {
  const codes = ["network", "download-failed", "disk-full", "install-failed", "offline-package", "not-offered", "not-installed-with-app"];
  const en = codes.map((c) => speechReason(c));
  assert.equal(new Set(en).size, codes.length);
  const base = { state: "missing", label: "Premiere Pro 2027", names: ["English"] };
  const general = "Premiere Pro 2027 is installed, but its Speech to Text language pack (English) is missing.";
  for (const c of [undefined, null, "sunspots"]) assert.equal(speechNoteView({ ...base, code: c }).text, general);
  assert.equal(speechNoteView({ ...base, code: "disk-full" }).text, general.replace("missing.", "missing: there isn't enough disk space."));
  setLocale("zh-CN");
  try {
    codes.forEach((c, i) => assert.notEqual(speechReason(c, t), en[i], c));
    assert.equal(speechNoteView({ ...base, code: "download-failed" }, t).text, "Premiere Pro 2027 已安装，但缺少语音转文本语言包（英语）：无法下载。");
  } finally { setLocale("en"); }
});

test("a version Adobe has no English pack for: said once, without a button that could not work", () => {
  const r = answer("install-not-offered");
  const o = outcomeFromInstall(r, { label: "Premiere Pro 2027", name: "Premiere Pro" });
  assert.deepEqual([o.message, o.warn], [null, false]);
  assert.deepEqual(speechNoteView(o.speech), { cls: "", button: null,
    text: "Premiere Pro 2027 is installed. Adobe doesn't offer English Speech to Text for this version." });
});

test("no address ever reaches the window: notes, errors, thrown errors", () => {
  const url = "x (GET https://cdn-ffc.oobesaas.adobe.com/en.zip: 404)";
  assert.equal(progressNote("a", "just a note"), "just a note");
  assert.equal(progressNote("a", `${url}; trying again in 4 s (2/8)`), "The connection to Adobe was interrupted. Trying again…");
  assert.equal(progressNote("a", `the Speech to Text download failed; going on without it ${url}`), "a");
  const general = "Mud Hut couldn't finish this. Try again. “Copy details” has the technical reason.";
  assert.equal(speechError({ code: "new-code", message: url }, PR), general);
  assert.equal(speechError(null, PR, t, new Error(url)), general);
  assert.equal(speechError({ code: "bad-prefix", message: "/p is not a prefix." }, PR), "/p is not a prefix.", "a sentence of Mud Hut's stays");
  for (const run of Object.keys(runs)) {
    const a = answer(run);
    if (a.ok === false) assert.ok(!isTechnical(speechOutcome(a, { ...PR, names: ["Portuguese"] }).message), run);
    const n = speechFromInstall(a, { label: "L", name: "N" });
    if (n) assert.ok(!isTechnical(speechNoteView(n).text), run);
    if (a.ok) assert.ok(!isTechnical(installNote(a)), run);
  }
});

test("\"Copy details\" has the technical text, without the user's name", () => {
  assert.equal(detailsText([]), "");
  const s = detailsText(["left out: GET https://x: 404", "writing /home/jane/.cache/mudhut/x and /run/media/jane/disk/y"]);
  assert.ok(s.includes("- left out: GET https://x: 404") && s.includes("~/.cache/mudhut/x") && s.includes("/run/media/<user>/disk/y"));
  assert.ok(!s.includes("jane"));
});

test("a warning about something else, and a failed provision's message, are shown as Mud Hut wrote them", () => {
  assert.equal(installNote({ ok: true, warning: "Adobe has no English pack." }), "Adobe has no English pack.");
  assert.equal(installNote({ ok: true, exit: 1, message: "Provision failed." }), "Provision failed.");
  assert.equal(installNote(answer("install-warning")), null, "said once, with its button");
  assert.equal(installNote({ ...answer("install-warning"), exit: 1, message: "Provision failed." }), "Provision failed.");
  assert.equal(installNote({ ok: true }), null);
  assert.equal(outcomeFromInstall({ ok: true, warning: "W" }, { label: "x", name: "x" }).warn, true);
  assert.equal(speechFromInstall({ ...answer("install-warning"), ok: false }, PR), null, "not installed is not \"installed, but\"");
});

// --- 3. the languages window --------------------------------------------------------------------------

test("the menu offers the languages for Premiere Pro and Media Encoder only, and only with a Mud Hut that has them", () => {
  const card = { id: "premiere", name: "Premiere Pro", version: "2026" };
  assert.equal(speechRow(card, [row()], true)?.id, "premiere");
  assert.equal(speechRow(card, [row()], false), null, "older Mud Hut");
  assert.equal(speechRow({ ...card, id: "photoshop" }, [{ ...row(), id: "photoshop" }], true), null);
  assert.equal(speechRow(card, [], true), null);
  assert.ok(speechRow(card, [row("premiere", { managed_by: "adopt-needed" })], true), "a copy: the window says what to do");
});

test("the list: installed and available languages with sizes (Mud Hut's real answer)", () => {
  const r = structuredClone(answer("list"));
  r.apps[0].packs.find((p) => p.lang === "pt").state = "installed";
  r.apps[0].packs.find((p) => p.lang === "da").state = "unrecorded";
  const m = speechList(r, PR);
  assert.equal(m.block, null);
  assert.deepEqual(m.installed, [{ lang: "pt", name: "Portuguese", size: "895 MB", action: "remove", note: null }]);
  assert.equal(m.available.length, 15);
  assert.deepEqual(m.available.find((p) => p.lang === "en"), { lang: "en", name: "English", size: "910 MB", action: "add", note: null });
  assert.equal(m.available.find((p) => p.lang === "da").note, "Not complete. Add it again.");
  assert.equal(m.app.version, "26.5.2.5");
  assert.deepEqual([packSize(1.24e9), packSize(3), packSize(null), packSize(0)], ["1.2 GB", "1 MB", null, null]);
});

test("the list without Adobe, of a copy, of two versions, and of nothing", () => {
  const off = speechList(answer("list-offline"), PR);
  assert.equal(off.incomplete, true);
  assert.deepEqual(off.available.map((p) => [p.name, p.size]), [["English", null]], "Mud Hut knows only the code \"en\" then");
  assert.match(speechList(answer("list-copied"), PR).block, /copied from Windows without Adobe's records.*Update it with Mud Hut first/);
  assert.match(speechList(answer("list-two-versions"), PR).block, /more than one version here \(2026, 2027\)/);
  assert.equal(speechList({ ok: true, apps: [] }, PR).block, "Premiere Pro is no longer installed here.");
  assert.match(speechList({ ok: true, apps: [{ packs: [], packs_complete: false }] }, PR).block, /^Couldn't reach Adobe for the list/);
  assert.match(speechList({ ok: true, apps: [{ packs: [], packs_complete: true }] }, PR).block, /^Adobe has no language packs/);
  assert.equal(speechList(null, PR, t, "failed to spawn").block, "failed to spawn");
});

test("every error code reads as a plain sentence, without command-line flags", () => {
  const ctx = { name: "Premiere Pro", names: ["Portuguese"] };
  const want = {
    "ambiguous": "Premiere Pro is installed in more than one version here (26.5.2.5, 27.0.0.88). Close this window and open it from the version you want. Nothing was changed.",
    "not-installed": "Portuguese or Premiere Pro is no longer installed here. Nothing was changed.",
    "not-recorded": "This Premiere Pro was copied from Windows without Adobe's records, so languages can't be added yet. Update it with Mud Hut first, then try again.",
    "unknown-language": "Adobe has no Portuguese language pack for this version of Premiere Pro. Nothing was changed.",
    "network": "Couldn't reach Adobe. Check your internet connection and try again. Nothing was changed.",
    "download-failed": "The download from Adobe stopped. Try again: it continues where it stopped. Nothing was changed.",
    "already-installed": "Portuguese is already installed.",
    "install-failed": "Adobe's installer couldn't add Portuguese. Try again. Nothing was changed.",
    "app-running": "Close Premiere Pro first, then try again. Nothing was changed.",
  };
  for (const [code, text] of Object.entries(want)) {
    const r = answer(code);
    assert.equal(r.code, code);
    assert.equal(speechError(r, ctx), text);
    assert.equal(speechOutcome(r, ctx).state, "refused", code);
    assert.ok(!/--|mudhut/.test(text));
  }
  const failed = speechOutcome({ ...answer("install-failed"), prefix_changed: true }, ctx);
  assert.equal(failed.state, "failed");
  assert.equal(failed.message, "Adobe's installer couldn't add Portuguese. Try again.");
  assert.equal(speechError({ code: "install-failed" }, { ...ctx, action: "remove" }), "Adobe's uninstaller couldn't remove Portuguese. Try again.");
  assert.match(speechError({ code: "disk-space", message: "needs 3 GB" }, ctx), /^There isn't enough disk space/);
  assert.equal(speechOutcome(null, ctx, t, "boom").message, "boom");
  assert.equal(speechError({ code: "x" }, ctx), "Mud Hut couldn't finish this. Try again. “Copy details” has the technical reason.");
});

test("added, already there, removed, and a prefix that was not set up again", () => {
  const ctx = { name: "Premiere Pro", names: ["Portuguese"] };
  assert.deepEqual(speechOutcome(answer("add"), ctx), { state: "added", warn: false,
    message: "Portuguese was added. In Premiere Pro, choose that language in the Text panel and click Transcribe." });
  assert.equal(speechOutcome(answer("add-already"), ctx).message, "Portuguese is already installed.");
  assert.deepEqual([speechOutcome(answer("remove"), ctx).state, speechOutcome(answer("remove"), ctx).message], ["removed", "Portuguese was removed."]);
  const p = speechOutcome({ ...answer("add"), provisioned: false }, ctx);
  assert.equal(p.warn, true);
  assert.match(p.message, /click Provision on the Prefixes page/);
});

test("adding and removing are jobs on the card, in the wait sentence and in the prefix line", () => {
  const job = (kind) => ({ kind, apps: ["premiere"], app: "premiere", stage: "waiting", pct: 100, msg: "Close Premiere Pro to finish.",
                           label: "Speech to Text (English) for Premiere Pro", locked: kind === "remove" });
  const ps = { ok: true, apps: [row()] };
  const add = cardView({ row: row(), pstate: ps, job: job("install") });
  assert.deepEqual([add.pills[0].text, add.progress.text, add.progress.waiting], ["Installing…", "Close Premiere Pro to finish.", true]);
  assert.equal(cardView({ row: row(), pstate: ps, job: job("remove") }).pills[0].text, "Removing…");
  assert.equal(waitSentence(activeUpdate(job("remove"), ps), ps), "Wait for the Speech to Text (English) for Premiere Pro removal to finish.");
  assert.match(prefixSummary({ pstate: ps, job: job("remove") }).text, /^Removing Speech to Text \(English\)/);
});

// --- 4. the update's hint --------------------------------------------------------------------------------

test("after an update: one quiet line for a Premiere Pro without any pack", () => {
  const n = speechFromUpdate(answer("update").without_speech_pack[0], "Premiere Pro");
  assert.deepEqual([n.langs, n.version, n.build], [["en"], "2026", "26.5.2.5"]);
  assert.deepEqual(speechNoteView(n), { cls: "", button: "Add English", title: "Downloads about 0.9 GB from Adobe", text: "Premiere Pro 2026 has no Speech to Text language, so it can't transcribe." });
});

// --- 5. the texts ------------------------------------------------------------------------------------------

test("the help texts are short, name no app, and no longer say what Creative Cloud does", () => {
  for (const s of [SPEECH_HELP, SPEECH_ENGLISH_HELP]) {
    assert.ok(!/Creative Cloud|Premiere/.test(s) && s.length < 100, s);
  }
  setLocale("zh-CN");
  try {
    for (const s of [SPEECH_HELP, SPEECH_ENGLISH_HELP, SPEECH_LABEL]) assert.notEqual(t(s), s);
    assert.equal(speechEnglishLabel(910300674, t), "英语语音转文本（约 0.9 GB）");
    assert.equal(speechNoteView({ state: "none", label: "Premiere Pro 2026", names: ["English"] }, t).button, "添加英语");
  } finally { setLocale("en"); }
});

// --- 6. the progress -----------------------------------------------------------------------------------------

test("the language pack is a step of its own and the bar never jumps back after \"installed\"", () => {
  let p = { stage: "starting", pct: 0, msg: "" };
  const seen = [];
  for (const ev of runs.install.events.filter((e) => e.event === "progress")) { p = nextProgress(p, ev); seen.push([p.stage, p.pct, p.msg]); }
  const from = seen.findIndex((s) => s[0] === "install" && s[1] === 100);
  assert.deepEqual(seen.slice(from + 1), [
    ["speech-packs", null, "adding Speech to Text (English) to Premiere Pro 2027 (27.0.0.88)"],   // null: the moving bar, full width
    ["speech-packs", null, "adding Speech to Text (English) to Premiere Pro 2027 (27.0.0.88)"],   // Adobe's installer at 25 % and 90 %
    ["speech-packs", null, "adding Speech to Text (English) to Premiere Pro 2027 (27.0.0.88)"],
    ["speech-packs", 100, "adding Speech to Text (English) to Premiere Pro 2027 (27.0.0.88)"],
    ["provision", 100, "neutron prefix provision"]]);
  assert.equal(stageLabel("speech-packs"), "Adding Speech to Text");
  // The pack failed (no "100"): what comes after it ends the step, and the bar stays full.
  const failed = nextProgress(nextProgress(p, { stage: "speech-packs", pct: 50, msg: "m" }), { stage: "provision", pct: 95, msg: "n" });
  assert.deepEqual([failed.stage, failed.pct], ["provision", 100]);
});

test("without a language pack step the progress is what Mud Hut sent", () => {
  const p = nextProgress({ stage: "download", pct: 100, msg: "a" }, { stage: "install", pct: 45 });
  assert.deepEqual([p.stage, p.pct, p.msg], ["install", 45, "a"]);
});
