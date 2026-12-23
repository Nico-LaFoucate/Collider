// Collider i18n — a small, dependency-free translation layer.
//
// Design
//   - English is the source language and the fallback: the key IS the English
//     text, so there is no English dictionary file to keep in sync. A key
//     missing from the active dictionary is shown as-is.
//   - Templates use the reactive store form `{$tr("Some text")}` (or pass `$tr`
//     into helpers); plain JS uses `t("Some text")` at call time.
//   - `{name}` placeholders are interpolated in a single pass, so a value that
//     itself contains braces is never re-substituted. Unknown placeholders stay
//     as written.
//   - The initial locale follows the desktop's language (`systemLocale()`).
//     The user's explicit choice is stored in Collider's own settings
//     (config.json → `language`); this module only holds the active locale, so
//     the choice lives with the rest of Collider's preferences.
//   - `document.documentElement.lang` follows the active locale so font
//     fallback, hyphenation and screen readers see the right language.
//
// Adding a string: wrap it with `t("…")`/`$tr("…")` and add the same English
// text as a key in every locale file. `src/lib/i18n.test.js` checks that every
// key used in the source exists in zh-CN and that `{placeholders}` match.
// Adding a language: copy `locales/zh-CN.js`, translate the values, register it
// in DICTIONARIES and LOCALE_LABELS below.

import { writable, derived, get } from "svelte/store";
import zhCN from "./locales/zh-CN.js";
import zhCNLocal from "./locales/zh-CN.local.js";   // strings only this Collider's interface has

export const DICTIONARIES = {
  en: {},                 // source language: key === displayed text
  "zh-CN": { ...zhCN, ...zhCNLocal },
};

export const LOCALE_LABELS = {
  en: "English",
  "zh-CN": "简体中文",
};

export const DEFAULT_LOCALE = "en";

/**
 * Map one BCP 47 tag onto an available locale, or null when it is not one we
 * ship. Simplified Chinese tags map to zh-CN; Traditional Chinese tags are not
 * claimed by Simplified and return null so the next preferred language wins.
 */
export function resolveLocale(tag, available = Object.keys(DICTIONARIES)) {
  const raw = String(tag ?? "").trim().replace(/_/g, "-").toLowerCase();
  if (!raw) return null;
  const exact = available.find((code) => code.toLowerCase() === raw);
  if (exact) return exact;
  // zh, zh-CN, zh-Hans, zh-Hans-CN, zh-SG, zh-SG-… → Simplified Chinese.
  if (/^zh(?:-(?:hans|cn|sg)(?:-|$)|$)/.test(raw)) {
    return available.includes("zh-CN") ? "zh-CN" : null;
  }
  // Any other English variant (en, en-US, en-GB, …) is the source language.
  if (/^en(?:-|$)/.test(raw)) return available.includes("en") ? "en" : null;
  return null;
}

/** Choose the first preferred tag we can display, else the default locale. */
export function pickLocale(preferences = [], available = Object.keys(DICTIONARIES)) {
  for (const tag of preferences ?? []) {
    const hit = resolveLocale(tag, available);
    if (hit) return hit;
  }
  return available.includes(DEFAULT_LOCALE) ? DEFAULT_LOCALE : available[0];
}

/**
 * The locale for the desktop's language, used until the user picks one
 * explicitly. In Node (tests and the build) there is no document, so the
 * source language is used there.
 */
export function systemLocale() {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const langs = Array.isArray(nav?.languages) && nav.languages.length
    ? nav.languages
    : (nav?.language ? [nav.language] : []);
  return pickLocale(langs);
}

export const locale = writable(systemLocale());

function applyDocumentLocale(value) {
  if (typeof document === "undefined") return;
  try {
    document.documentElement.lang = value;
    document.documentElement.dir = "ltr";
  } catch (_) { /* ignore */ }
}

// Keep <html lang> in sync (initial value included).
locale.subscribe(applyDocumentLocale);

/**
 * Change the active locale. Persistence belongs to the caller (Collider stores
 * the user's choice in config.json); this only updates the in-memory store.
 * Returns false for a locale we do not ship.
 */
export function setLocale(value) {
  if (!DICTIONARIES[value]) return false;
  locale.set(value);
  return true;
}

/**
 * Translate `key` for `lang`. Missing keys fall back to the key itself
 * (English). Placeholders are `{name}` and are replaced in one pass.
 */
const warnedMissing = new Set();

export function translate(lang, key, params) {
  const table = DICTIONARIES[lang] || {};
  const found = Object.prototype.hasOwnProperty.call(table, key);
  // In development, surface a mistyped or untranslated key once instead of silently falling back.
  if (!found && lang !== "en" && import.meta.env?.DEV) {
    const id = `${lang}\u0000${key}`;
    if (!warnedMissing.has(id)) {
      warnedMissing.add(id);
      console.warn(`[i18n] missing ${lang} translation for: ${key}`);
    }
  }
  const text = found ? table[key] : key;
  if (!params) return text;
  return String(text).replace(/\{(\w+)\}/g, (m, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m);
}

/** Imperative translation in the active locale (JS modules, event handlers). */
export function t(key, params) {
  return translate(get(locale), key, params);
}

/** Reactive translator for Svelte templates: `{$tr("Some text")}`. */
export const tr = derived(locale, ($locale) => (key, params) => translate($locale, key, params));

/**
 * Locale-aware list formatting via Intl.ListFormat:
 *   formatList(["A", "B"], { locale: "en" })            -> "A and B"
 *   formatList(["A", "B"], { locale: "zh-CN", type: "unit" }) -> "A、B"
 * Falls back to a plain comma join when Intl.ListFormat is unavailable.
 */
export function listSeparator(loc = "en") {
  return /^zh(?:-|$)/i.test(loc) ? "、" : ", ";
}

/**
 * Join items as a plain list: "A, B, C" in English (matching the old
 * `.join(", ")` behaviour), "A、B、C" in Chinese.
 */
export function joinComma(items, loc = "en") {
  const list = (items ?? []).map(String);
  return /^zh(?:-|$)/i.test(loc) ? list.join("、") : list.join(", ");
}

/**
 * Join items as a conjunction. English keeps the old `.join(" and ")`
 * output exactly ("A and B", "A and B and C"); Chinese uses Intl.ListFormat.
 */
export function joinAnd(items, loc = "en") {
  const list = (items ?? []).map(String);
  if (/^zh(?:-|$)/i.test(loc)) return formatList(list, { locale: loc });
  return list.join(" and ");
}

/**
 * Split a translated string around one `{name}` placeholder so a component
 * (a button, bold text, etc.) can be rendered in its place. The placeholder
 * can move anywhere in a translation, which lets each language use its own
 * word order and spacing.
 */
export function splitPlaceholder(text, name) {
  const marker = `{${name}}`;
  const str = String(text ?? "");
  const i = str.indexOf(marker);
  if (i < 0) return [str, ""];
  return [str.slice(0, i), str.slice(i + marker.length)];
}

export function formatList(items, { locale: loc = "en", type = "conjunction", style = "long" } = {}) {
  const list = (items ?? []).map(String);
  // A bare enumeration ("unit") is written with ideographic commas in Chinese; some ICU builds
  // emit no separator at all for zh + "unit", so do it explicitly.
  if (type === "unit" && /^zh(?:-|$)/i.test(loc)) return list.join("、");
  if (typeof Intl !== "undefined" && typeof Intl.ListFormat === "function") {
    try {
      return new Intl.ListFormat(loc, { type, style }).format(list);
    } catch (_) { /* fall through */ }
  }
  return list.join(", ");
}
