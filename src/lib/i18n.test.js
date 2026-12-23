// Tests for the Collider i18n layer and the zh-CN dictionary.
// Run with: npm test  (node --test src/lib/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { get } from "svelte/store";
import {
  DICTIONARIES, LOCALE_LABELS, locale, t, tr, translate,
  resolveLocale, pickLocale, setLocale, systemLocale, formatList, listSeparator,
  joinComma, joinAnd, splitPlaceholder,
} from "./i18n/index.js";

const zh = DICTIONARIES["zh-CN"];

// Keys looked up dynamically (labels returned by the Rust backend or placed in data arrays), so
// the static scanner below cannot see them. Keep this list in sync with those call sites.
const DYNAMIC_KEYS = [
  // +page APP_THEMES, ACCENTS, PIECE_STATUS
  "Very dark", "Lavender", "Blue", "Teal", "Green", "Orange", "Pink", "Slate", "Update available", "Up to date", "Newer than the latest release", "Not installed", "Couldn't check",
  // SupportPanel WAYS
  "Monthly support through Patreon.", "Become a patron",
  "Sponsor directly through GitHub, one-time or recurring.", "Sponsor on GitHub",
  "Donate through Ko-fi, one-time or monthly.", "Support on Ko-fi",
  // PluginsPanel FOLDER_LABELS
  "After Effects, Premiere Pro and Media Encoder plugins", "Extension panels", "UXP plugins",
  "VST3 audio plugins", "After Effects only plugins", "After Effects scripts (ScriptUI panels)",
  "Photoshop plugins", "Photoshop scripts", "Illustrator plugins", "Illustrator scripts",
  // PluginsPanel result fallbacks
  "installed", "not installed", ", replaced the one that was there",
  // +page COLOR_GROUPS
  "Title bar & buttons", "Menu bar", "Window", "Dialogs & controls",
  "Background", "Text / glyph", "Inactive bg", "Text", "Highlight", "Frame edge", "Edge",
  // theme preset and caption icon labels (from the Rust backend)
  "Dark", "Light", "Custom", "Default glyphs", "macOS", "Windows 11", "Minimal", "Adobe flat",
  "Custom (imported)",
  // +page low-contrast warning and window buttons
  "title bar", "menu bar", "dialogs", "Restore", "Maximize",
  // updates-logic.js STAGE_KEYS / dynamic labels
  "Starting", "Checking", "Downloading", "Backing up", "Installing", "Setting up",
  "Checking the result", "Waiting for apps to close", "Putting the backup back",
  "install", "update", "Updating",
  // app-remove.js STAGE_KEYS
  "Removing it with Adobe's uninstaller…", "Updating the menu entries…",
  "Speech-to-text languages (about 14.5 GB)",
  "They turn speech into text for captions. Creative Cloud doesn't install them by default either.",
  "This copy came from Windows, so Mud Hut first registers it with Adobe's installer, then updates it.",
  "Not yet tested by Neutron. There may be issues we are currently unaware of.",
  // +page: strings selected by ternaries passed to $tr()
  "{name} needs Microsoft .NET Framework 4.8, which Windows has built in. Add it to this prefix: about 120 MB from Microsoft, a few minutes.",
  "{names} need Microsoft .NET Framework 4.8, which Windows has built in. Add it to this prefix: about 120 MB from Microsoft, a few minutes.",
  "Collider can install it now{ntsync}. Your system will ask for your password once, then setup carries on. It runs:",
  "Collider can install them now{ntsync}. Your system will ask for your password once, then setup carries on. It runs:",
  "Microsoft .NET Framework 4.8 is now in this prefix.",
  "Microsoft .NET Framework 4.8 is being added to this prefix. If you close Collider now, it stops partway.",
];

// In upstream's zh-CN.js, but worded differently or not shown in this interface. Its file is kept whole so that pulling
// upstream changes stays simple; anything else unused is still reported as stale.
const UPSTREAM_ONLY = new Set([
  "by Nico LaFoucate",
  "Choose the offline package",
  "Choose the Windows install",
  "Library",
  "Not checked — hit Refresh",
  "Tools",
  "Collider runs apps from a wine prefix. Point it at one you already have, let Mud Hut build one with Adobe apps at",
  "Found on this machine:",
  "No apps detected in this prefix — hit ↻ Refresh.",
  "Set one up with Mud Hut",
  "↻ Refresh",
  "+ Add existing…",
  "1 app",
  "Every prefix Collider knows about. The selected one is what the Apps tab launches into.",
  "Neutron CLI",
  "No Adobe apps in this prefix. Install other Windows programs below, or add Adobe apps with {mudhut}.",
  " — launch it there and sign in inside the app, the same as on Windows.",
  ". It now appears in",
  "Go to Apps",
  "Install Adobe apps · choose how to install",
  "Install →",
  "Update all in {name} ({n})",
  "Use a pre-downloaded Adobe offline installer / package.",
  "← Back to install options",
  "{n} apps",
  "Select a prefix on the Prefixes tab first.",
  "All apps",
  "Choose a folder…",
  "Choose a plugin folder (a .vst3 bundle, or a folder of .aex, .prm, .8bf or .aip files)",
  "Drop plugin files, VST3 plugins, UXP plugins (.ccx), extension packages (.zxp), scripts or a vendor's installer here, or choose them. Neutron puts each where its Windows installer would. Close the Adobe apps before running an installer, and restart an app to load what you added. A whole program goes in from All apps, under Programs.",
  "Open folder",
  "How large the app UI renders.",
  "If an update fails, the backup copy is put back automatically. Neutron recommends the versions it has tested; newer ones show as “not yet tested”, and you can still update to them.",
  "Keep a backup copy before updating (uses disk space)",
  "Neutron CLI not installed",
  "on the Apps page.",
  "The Neutron CLI is not installed. Use",
  "Help keep Neutron going",
  "Copy details",
]);

function sourceFiles() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "i18n") continue;
        walk(p);
      } else if (/\.(svelte|js)$/.test(e.name) && !/\.test\.js$/.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(root);
  return out;
}

function staticKeys(files) {
  const keys = new Set();
  // t("…"), tr("…"), $tr("…") — single or double quoted, possibly multiline.
  const call = /(?<![$\w.])(?:\$tr|tr|t)\(\s*(["'])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  for (const { text } of files) {
    let m;
    while ((m = call.exec(text))) keys.add(m[2].replace(/\\(["'\\])/g, "$1"));
  }
  return keys;
}

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

// --- translator ---------------------------------------------------------------------------------

test("translate: English is the source table, missing keys fall back to the key", () => {
  assert.equal(translate("en", "All apps"), "All apps");
  assert.equal(translate("en", "Not a key"), "Not a key");
  assert.equal(translate("zh-CN", "All apps"), "所有应用");
  assert.equal(translate("zh-CN", "Not a key at all"), "Not a key at all");
  assert.equal(translate("xx", "All apps"), "All apps");
});

test("translate: {name} interpolation is single-pass and leaves unknown placeholders", () => {
  assert.equal(translate("zh-CN", "Update {name}?", { name: "Photoshop" }), "更新 Photoshop？");
  // A value that itself contains {b} must not be substituted by a later parameter.
  assert.equal(
    translate("en", "{a} and {b}", { a: "X {b}", b: "Y" }),
    "X {b} and Y",
  );
  // Unknown placeholder stays as written; null/undefined params are left alone.
  assert.equal(translate("en", "{a} {missing}", { a: 1 }), "1 {missing}");
  assert.equal(translate("en", "{a}", { a: 0 }), "0");
});

test("t() follows the active locale; tr store recomputes", () => {
  const before = get(locale);
  try {
    assert.equal(setLocale("zh-CN"), true);
    assert.equal(t("All apps"), "所有应用");
    assert.equal(get(tr)("All apps"), "所有应用");
    assert.equal(setLocale("en"), true);
    assert.equal(t("All apps"), "All apps");
    assert.equal(setLocale("fr-FR"), false, "unknown locales are rejected");
    assert.equal(get(locale), "en", "an unknown locale leaves the active one alone");
  } finally {
    setLocale(before);
  }
});

test("setLocale only changes the active locale; persistence belongs to Collider's settings", () => {
  const calls = [];
  globalThis.window = {};
  globalThis.localStorage = { getItem: () => null, setItem: (...a) => calls.push(a) };
  try {
    const before = get(locale);
    assert.equal(setLocale("zh-CN"), true);
    assert.equal(get(locale), "zh-CN");
    assert.equal(setLocale("xx"), false);
    assert.equal(get(locale), "zh-CN");
    assert.deepEqual(calls, [], "the i18n layer must not write to localStorage");
    setLocale(before);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});

test("systemLocale falls back to English where there is no browser document", () => {
  assert.equal(systemLocale(), "en");
});

// --- locale negotiation -------------------------------------------------------------------------

test("resolveLocale maps Simplified Chinese tags to zh-CN and does not claim Traditional", () => {
  for (const tag of ["zh", "zh-CN", "zh-cn", "zh_CN", "zh-Hans", "zh-Hans-CN", "zh-SG"]) {
    assert.equal(resolveLocale(tag), "zh-CN", tag);
  }
  for (const tag of ["zh-TW", "zh-HK", "zh-Hant", "zh-MO"]) {
    assert.equal(resolveLocale(tag), null, tag);
  }
  assert.equal(resolveLocale("en"), "en");
  assert.equal(resolveLocale("en-US"), "en");
  assert.equal(resolveLocale("fr"), null);
  assert.equal(resolveLocale(""), null);
  assert.equal(resolveLocale(null), null);
});

test("pickLocale takes the first supported preference, else the default locale", () => {
  assert.equal(pickLocale(["zh-CN", "en-US"]), "zh-CN");
  assert.equal(pickLocale(["zh-TW", "en-US"]), "en", "Traditional falls through to the next choice");
  assert.equal(pickLocale(["zh-TW", "zh-CN"]), "zh-CN");
  assert.equal(pickLocale(["fr-FR", "de"]), "en");
  assert.equal(pickLocale([]), "en");
  assert.equal(pickLocale(undefined), "en");
});

test("formatList uses the locale's list formatting", () => {
  assert.equal(formatList(["A", "B"], { locale: "en" }), "A and B");
  assert.equal(formatList(["A", "B", "C"], { locale: "en" }), "A, B, and C");
  assert.equal(formatList(["A", "B"], { locale: "zh-CN", type: "unit" }), "A、B");
  assert.equal(formatList([], { locale: "en" }), "");
  assert.equal(listSeparator("en"), ", ");
  assert.equal(listSeparator("zh-CN"), "、");
});

test("joinComma/joinAnd keep the old English output and localize Chinese lists", () => {
  assert.equal(joinComma(["A", "B", "C"], "en"), "A, B, C");
  assert.equal(joinComma(["A", "B"], "zh-CN"), "A、B");
  assert.equal(joinAnd(["A", "B"], "en"), "A and B");
  assert.equal(joinAnd(["A", "B", "C"], "en"), "A and B and C");
  assert.equal(joinAnd(["A", "B"], "zh-CN"), formatList(["A", "B"], { locale: "zh-CN" }));
});

test("splitPlaceholder keeps a component's position in any language's word order", () => {
  assert.deepEqual(splitPlaceholder("No apps, add with {mudhut}.", "mudhut"), ["No apps, add with ", "."]);
  assert.deepEqual(splitPlaceholder("用 {mudhut} 添加应用。", "mudhut"), ["用 ", " 添加应用。"]);
  assert.deepEqual(splitPlaceholder("no marker", "mudhut"), ["no marker", ""]);
});

test("LOCALE_LABELS covers every registered dictionary", () => {
  assert.deepEqual(Object.keys(LOCALE_LABELS).sort(), Object.keys(DICTIONARIES).sort());
  for (const label of Object.values(LOCALE_LABELS)) assert.ok(label && typeof label === "string");
});

// --- zh-CN dictionary audit ---------------------------------------------------------------------

test("zh-CN: every key used in the source has a non-empty translation", () => {
  const files = sourceFiles().map((p) => ({ path: p, text: readFileSync(p, "utf8") }));
  const required = new Set([...staticKeys(files), ...DYNAMIC_KEYS]);
  const missing = [...required].filter((k) => typeof zh[k] !== "string" || !zh[k].trim());
  assert.deepEqual(missing, [], `missing zh-CN entries: ${missing.map((k) => JSON.stringify(k)).join(", ")}`);
});

test("zh-CN: no stale entries that the source never asks for", () => {
  const files = sourceFiles().map((p) => ({ path: p, text: readFileSync(p, "utf8") }));
  const required = new Set([...staticKeys(files), ...DYNAMIC_KEYS]);
  const stale = Object.keys(zh).filter((k) => !required.has(k) && !UPSTREAM_ONLY.has(k));
  assert.deepEqual(stale, [], `unused zh-CN entries: ${stale.map((k) => JSON.stringify(k)).join(", ")}`);
});

test("zh-CN: placeholders match the English keys exactly", () => {
  const bad = Object.entries(zh).filter(([k, v]) => placeholders(k) !== placeholders(v));
  assert.deepEqual(bad, [], `placeholder mismatch: ${bad.map(([k]) => JSON.stringify(k)).join(", ")}`);
});

test("zh-CN: proper nouns are the only values left in English", () => {
  const allowed = new Set([
    "Mud Hut", "Collider", "ntsync", "macOS", "Windows 11", "…", ".", "？",
    "Nico LaFoucate", "Adobe Photoshop", "GitHub", "{a} of {b} {unit}",
  ]);
  const cjk = /[\u3400-\u9fff\uf900-\ufaff]/;
  const leftovers = Object.entries(zh)
    .filter(([k, v]) => !cjk.test(v) && !allowed.has(v) && !allowed.has(k) && /[A-Za-z]{2,}/.test(v))
    .map(([k]) => k);
  assert.deepEqual(leftovers, [], `values without Chinese text: ${leftovers.map((k) => JSON.stringify(k)).join(", ")}`);
});

test("Svelte templates use the reactive $tr(), never the imperative t()", () => {
  // t() in markup would freeze the string at the current locale until a full reload. Svelte script
  // blocks may use t() in event handlers; templates must use $tr().
  const bad = [];
  for (const p of sourceFiles().filter((p) => p.endsWith(".svelte"))) {
    const src = readFileSync(p, "utf8");
    const after = src.split("</script>")[1];
    if (!after) continue;
    const markup = after.split("<style>")[0];
    markup.split("\n").forEach((line, i) => {
      if (/(?<![$\w.])t\(/.test(line)) bad.push(`${p}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, [], `direct t() in template markup:\n${bad.join("\n")}`);
});
