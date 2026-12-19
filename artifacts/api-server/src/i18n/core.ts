import en from "./locales/en.json";
import pt from "./locales/pt.json";
import fr from "./locales/fr.json";
import es from "./locales/es.json";
import sw from "./locales/sw.json";

/**
 * Server-side translations for platform-written emails and in-app
 * notifications. Keys are dotted paths into the JSON catalogs in ./locales;
 * `{{name}}` placeholders are filled from `params`. Plurals follow the
 * frontend's convention: pass a numeric `count` and the catalog holds
 * `key_one`, `key_other` (and optionally `key_many`, ...), chosen with
 * Intl.PluralRules for the language.
 *
 * Catalog text is trusted (we write it). Parameter values are inserted as
 * given: callers building HTML must escape them first (see email.ts).
 */

export const LOCALES = ["en", "pt", "fr", "es", "sw"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function toLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** BCP 47 tag for `<html lang>` and Intl formatters. */
const BCP47: Record<Locale, string> = { en: "en", pt: "pt-BR", fr: "fr", es: "es", sw: "sw" };
export function bcp47(locale: Locale | undefined): string {
  return BCP47[locale ?? DEFAULT_LOCALE] ?? "en";
}

type Catalog = { [key: string]: string | Catalog };
const CATALOGS: Record<Locale, Catalog> = {
  en: en as Catalog,
  pt: pt as Catalog,
  fr: fr as Catalog,
  es: es as Catalog,
  sw: sw as Catalog,
};

function lookup(catalog: Catalog, key: string): string | undefined {
  let node: string | Catalog | undefined = catalog;
  for (const part of key.split(".")) {
    if (!node || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

const pluralRules = new Map<Locale, Intl.PluralRules>();
function pluralCategory(locale: Locale, count: number): string {
  let rules = pluralRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(bcp47(locale));
    pluralRules.set(locale, rules);
  }
  return rules.select(count);
}

function find(locale: Locale, key: string, count: number | undefined): string | undefined {
  const catalog = CATALOGS[locale];
  if (typeof count === "number") {
    return lookup(catalog, `${key}_${pluralCategory(locale, count)}`) ?? lookup(catalog, `${key}_other`) ?? lookup(catalog, key);
  }
  return lookup(catalog, key);
}

export type Params = Record<string, string | number | null | undefined>;

export function interpolate(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => {
    const v = params[name];
    return v === undefined || v === null ? whole : String(v);
  });
}

/** Translate `key` into `locale`, falling back to English, then to the key itself. */
export function t(locale: Locale | undefined, key: string, params?: Params): string {
  const loc = locale ?? DEFAULT_LOCALE;
  const count = typeof params?.count === "number" ? params.count : undefined;
  const text = find(loc, key, count) ?? (loc === DEFAULT_LOCALE ? undefined : find(DEFAULT_LOCALE, key, count));
  return text === undefined ? key : interpolate(text, params);
}

/** True when the catalog (or English) has this key; for optional lookups such as role names. */
export function has(locale: Locale | undefined, key: string): boolean {
  return lookup(CATALOGS[locale ?? DEFAULT_LOCALE], key) !== undefined || lookup(CATALOGS.en, key) !== undefined;
}

/**
 * Text that is either fixed (user-written, the same for everyone) or built
 * per recipient language. Notification helpers accept either.
 */
export type Localized = string | ((locale: Locale) => string);

export function localize(value: Localized, locale: Locale): string {
  return typeof value === "function" ? value(locale) : value;
}

/** Shorthand for a per-language message: `msg("notifications.<event>.title", { name })`. */
export function msg(key: string, params?: Params): (locale: Locale) => string {
  return (locale) => t(locale, key, params);
}

