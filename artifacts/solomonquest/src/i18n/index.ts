/**
 * SolomonQuest translations.
 *
 * Strings live in `locales/<locale>/<namespace>.json`. Each file's contents sit
 * under its namespace, so `locales/en/student.json` = `{ "dashboard": { "title": "…" } }`
 * is read as `t("student.dashboard.title")`.
 *
 * - English is bundled (it's the fallback for any missing key).
 * - Other languages are fetched on demand, so English users download nothing extra.
 * - Interpolation: `t("x.greeting", { name })` with "Hello, {{name}}".
 * - Plurals: pass `count`; keys `foo_one` / `foo_other` (and `foo_zero`, `foo_many`
 *   where a language needs them) are chosen with Intl.PluralRules. `{{count}}` is
 *   formatted for the locale.
 * - Changing language remounts the app (see I18nProvider), so plain `t()` calls
 *   anywhere in render code pick up the new language. Don't call `t()` at module
 *   top level: that runs once, before the language is known.
 */

export type Locale = "en" | "pt" | "fr" | "es" | "sw";

/** Language picker entries. `ready: false` hides a language until its translation is complete. */
export const SUPPORTED_LANGUAGES: { code: Locale; label: string; nativeLabel: string; bcp47: string; ready: boolean }[] = [
  { code: "en", label: "English", nativeLabel: "English", bcp47: "en", ready: true },
  { code: "pt", label: "Portuguese", nativeLabel: "Português (Brasil)", bcp47: "pt-BR", ready: true },
  { code: "fr", label: "French", nativeLabel: "Français", bcp47: "fr", ready: true },
  { code: "es", label: "Spanish", nativeLabel: "Español", bcp47: "es", ready: true },
  { code: "sw", label: "Swahili", nativeLabel: "Kiswahili", bcp47: "sw", ready: true },
];

const STORAGE_KEY = "sq_locale";
type Tree = { [k: string]: string | Tree };

function byNamespace(mods: Record<string, unknown>): Tree {
  const out: Tree = {};
  for (const [path, mod] of Object.entries(mods)) {
    const ns = path.split("/").pop()!.replace(/\.json$/, "");
    out[ns] = ((mod as { default?: Tree }).default ?? mod) as Tree;
  }
  return out;
}

const EN: Tree = byNamespace(import.meta.glob("./locales/en/*.json", { eager: true }));
const LOADERS = import.meta.glob("./locales/*/*.json") as Record<string, () => Promise<{ default: Tree }>>;
const loaded: Partial<Record<Locale, Tree>> = { en: EN };

function isLocale(x: unknown): x is Locale {
  return typeof x === "string" && SUPPORTED_LANGUAGES.some((l) => l.code === x && l.ready);
}

function safeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

/**
 * The language to start in: the person's saved choice (this browser), else
 * the school's default, else English. The browser's own language is not used:
 * English is the default until someone picks a language (students do so
 * during onboarding; anyone can switch from the account menu or the footer).
 */
export function detectLocale(schoolDefault?: string | null): Locale {
  const stored = safeGet(STORAGE_KEY);
  if (isLocale(stored)) return stored;
  if (isLocale(schoolDefault)) return schoolDefault;
  return "en";
}

let currentLocale: Locale = "en";

async function loadLocale(locale: Locale): Promise<Tree> {
  if (loaded[locale]) return loaded[locale]!;
  const entries = Object.entries(LOADERS).filter(([p]) => p.startsWith(`./locales/${locale}/`));
  const mods = await Promise.all(entries.map(async ([p, load]) => [p, await load()] as const));
  const tree = byNamespace(Object.fromEntries(mods));
  loaded[locale] = tree;
  return tree;
}

function applyDocumentLang(locale: Locale) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = bcp47(locale);
}

/** Load the starting language before the first render (called from main.tsx). */
export async function initI18n(): Promise<Locale> {
  const locale = detectLocale();
  try {
    await loadLocale(locale);
    currentLocale = locale;
  } catch {
    currentLocale = "en";
  }
  applyDocumentLang(currentLocale);
  return currentLocale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function bcp47(locale: Locale = currentLocale): string {
  return SUPPORTED_LANGUAGES.find((l) => l.code === locale)?.bcp47 ?? "en";
}

/** Switch language. Remembers the choice in this browser; I18nProvider re-renders the app. */
export async function setLocale(locale: Locale, opts: { remember?: boolean } = {}): Promise<void> {
  if (!isLocale(locale)) return;
  await loadLocale(locale);
  currentLocale = locale;
  if (opts.remember !== false) {
    try { localStorage.setItem(STORAGE_KEY, locale); } catch { /* private mode */ }
  }
  applyDocumentLang(locale);
  window.dispatchEvent(new CustomEvent("localechange", { detail: locale }));
}

/**
 * At sign-out: the language stays on screen, but the choice no longer belongs
 * to this browser. On a shared computer it used to beat the next person's own
 * account language for good (LocaleFromProfile skips an explicit choice).
 */
export function forgetLocaleChoice(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* private mode */ }
}

/** True when the person picked a language explicitly in this browser. */
export function hasExplicitLocale(): boolean {
  return isLocale(safeGet(STORAGE_KEY));
}

function lookup(tree: Tree | undefined, key: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const part of key.split(".")) {
    if (!node || typeof node !== "object") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

const pluralRules: Partial<Record<Locale, Intl.PluralRules>> = {};
function pluralCategory(locale: Locale, n: number): string {
  pluralRules[locale] ??= new Intl.PluralRules(bcp47(locale));
  return pluralRules[locale]!.select(n);
}

export type TParams = Record<string, string | number | null | undefined>;

function resolve(locale: Locale, key: string, count: number | undefined): string | undefined {
  const tree = loaded[locale];
  if (count !== undefined) {
    if (count === 0) {
      const zero = lookup(tree, `${key}_zero`);
      if (zero !== undefined) return zero;
    }
    const byCat = lookup(tree, `${key}_${pluralCategory(locale, count)}`);
    if (byCat !== undefined) return byCat;
    const other = lookup(tree, `${key}_other`);
    if (other !== undefined) return other;
  }
  return lookup(tree, key);
}

const missingReported = new Set<string>();

export function t(key: string, params?: TParams): string {
  const count = typeof params?.count === "number" ? params.count : undefined;
  let value = resolve(currentLocale, key, count);
  if (value === undefined && currentLocale !== "en") value = resolve("en", key, count);
  if (value === undefined) {
    if (import.meta.env.DEV && !missingReported.has(key)) {
      missingReported.add(key);
      console.warn(`[i18n] missing key: ${key}`);
    }
    return key;
  }
  if (params) {
    value = value.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name: string) => {
      const v = params[name];
      if (v === undefined || v === null) return m;
      return typeof v === "number" ? new Intl.NumberFormat(bcp47()).format(v) : String(v);
    });
  }
  return value;
}

/** For tests/tools: does a key exist in English? */
export function hasKey(key: string): boolean {
  return lookup(EN, key) !== undefined;
}

/** The English text of a key (search matches English words in every language). */
export function tEn(key: string): string {
  return lookup(EN, key) ?? "";
}
