/**
 * Help content translations.
 *
 * The guides (src/help/guides/*.ts) and the in-app help drawer
 * (src/components/help/helpData.ts) are written in English, in TypeScript.
 * Translations are plain dictionaries from the English text to the
 * translated text, one per language and part:
 *
 *   src/help/locales/<lang>/guides.json   guide prose, keywords and every
 *                                         label drawn inside the mock screens
 *   src/help/locales/<lang>/drawer.json   the help drawer's articles
 *
 * They are fetched on demand (only when the Help Center or drawer opens in
 * that language), so English visitors download nothing extra. Text with no
 * entry (sample names, course names, numbers, or a sentence edited in English
 * since it was translated) is shown in English.
 *
 * After editing English help text, run `node scripts/help-i18n-check.mjs`
 * to list what needs translating.
 */
import { useEffect, useState } from "react";
import { getLocale, type Locale } from "@/i18n";

export type HelpPart = "guides" | "drawer";
type Dict = Record<string, string>;

const LOADERS = import.meta.glob<{ default: Dict }>("./locales/*/*.json");
const loaded: Partial<Record<Locale, Partial<Record<HelpPart, Dict>>>> = {};
const merged: Partial<Record<Locale, Dict>> = {};

function isLoaded(locale: Locale, part: HelpPart): boolean {
  return locale === "en" || !!loaded[locale]?.[part];
}

async function loadPart(locale: Locale, part: HelpPart): Promise<void> {
  if (isLoaded(locale, part)) return;
  const load = LOADERS[`./locales/${locale}/${part}.json`];
  let dict: Dict = {};
  if (load) {
    try { dict = (await load()).default; } catch { /* offline: fall back to English */ }
  }
  (loaded[locale] ??= {})[part] = dict;
  merged[locale] = { ...merged[locale], ...dict };
}

/** Loads the help translations for the current language; false until they are ready. */
export function useHelpContent(part: HelpPart): boolean {
  const locale = getLocale();
  const [ready, setReady] = useState(() => isLoaded(locale, part));
  useEffect(() => {
    if (ready) return;
    let alive = true;
    void loadPart(locale, part).then(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [locale, part, ready]);
  return ready;
}

/** Translate one piece of English help text (returns it unchanged when there's no translation). */
export function ht(s: string): string;
export function ht(s: string | undefined): string | undefined;
export function ht(s: string | undefined): string | undefined {
  if (!s) return s;
  const locale = getLocale();
  if (locale === "en") return s;
  return merged[locale]?.[s] ?? s;
}
