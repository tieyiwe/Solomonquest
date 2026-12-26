import type { NextFunction, Request, Response } from "express";
import pt from "./errors/pt.json";
import fr from "./errors/fr.json";
import es from "./errors/es.json";
import sw from "./errors/sw.json";
import { bcp47, has, isLocale, LOCALES, t, type Locale } from "./core";

/**
 * What the server answers people with, in the language of the page.
 *
 * Routes answer in English ({ error: "…", code }): tests, other callers and
 * the pages that decide on `code` read that. A page asks for its own language
 * with the X-SQ-Lang header (web: src/lib/apiLanguage.ts, on every request),
 * and the text is put in that language here, on its way out. `code` and every
 * other field stay as they are, and without the header nothing changes.
 *
 * ./errors/<lang>.json holds the sentences by their English text; {{1}}, {{2}}
 * are the names and numbers in it. {{1:term}} says the value itself is a word
 * from "@terms" ("assignment"), {{1:date}} that it is a moment in time.
 *
 * A text that isn't in the files (a message of the database, the name of a
 * technical field) is never shown to someone reading another language: they
 * get the general sentence for that kind of failure ("@status").
 * scripts/error-texts-check.mjs fails when a new sentence isn't in the files.
 */
type Catalog = Record<string, unknown> & { "@terms": Record<string, string>; "@status": Record<string, string> };
export const ERROR_CATALOGS = { pt, fr, es, sw } as unknown as Record<Exclude<Locale, "en">, Catalog>;

/** The page's language and time zone (only used to write a time the reader understands). */
export const LANG_HEADER = "x-sq-lang";
export const ZONE_HEADER = "x-sq-zone";

const MAX_TEXT = 2000;

interface Pattern {
  key: string;
  /** The fixed pieces around the values: "{{1}} is taken" -> ["", " is taken"]. */
  parts: string[];
  names: string[];
  fixed: number;
}
function patternsOf(keys: string[]): Pattern[] {
  return keys
    .filter((k) => k.includes("{{"))
    .map((key) => {
      const pieces = key.split(/\{\{(\d+)\}\}/);
      const parts = pieces.filter((_, i) => i % 2 === 0);
      return { key, parts, names: pieces.filter((_, i) => i % 2 === 1), fixed: parts.join("").length };
    })
    // The most specific sentence first: "{{1}} must be a number from {{2}} to {{3}}" before "{{1}} must be a number".
    .sort((a, b) => b.fixed - a.fixed);
}

/** The values in `text` when it is this sentence, found piece by piece (no regular expression: the text holds what people typed). */
function valuesIn(p: Pattern, text: string): Record<string, string> | null {
  const first = p.parts[0];
  const last = p.parts[p.parts.length - 1];
  if (text.length < p.fixed || !text.startsWith(first) || !text.endsWith(last)) return null;
  const values: Record<string, string> = {};
  let at = first.length;
  const end = text.length - last.length;
  for (let i = 0; i < p.names.length; i++) {
    const next = i === p.names.length - 1 ? end : text.indexOf(p.parts[i + 1], at + 1);
    if (next <= at || next > end) return null;
    const value = text.slice(at, next);
    if (values[p.names[i]] !== undefined && values[p.names[i]] !== value) return null;
    values[p.names[i]] = value;
    at = next + (i === p.names.length - 1 ? 0 : p.parts[i + 1].length);
  }
  return values;
}

// The same sentences and terms in every file (the check sees to it), so one index serves all.
const SENTENCES = patternsOf(Object.keys(ERROR_CATALOGS.pt));
const TERMS = patternsOf(Object.keys(ERROR_CATALOGS.pt["@terms"]));

function fill(text: string, values: Record<string, string>, lang: Exclude<Locale, "en">, zone?: string): string {
  return text.replace(/\{\{(\d+)(?::(term|date))?\}\}/g, (_whole, n: string, kind?: string) => {
    const value = values[n] ?? "";
    if (kind === "term") return term(value, lang);
    if (kind === "date") return moment(value, lang, zone);
    return value;
  });
}

function term(value: string, lang: Exclude<Locale, "en">): string {
  const terms = ERROR_CATALOGS[lang]["@terms"];
  if (Object.hasOwn(terms, value)) return terms[value];
  for (const p of TERMS) {
    const v = valuesIn(p, value);
    if (v) return fill(terms[p.key], v, lang);
  }
  return value;
}

function moment(value: string, lang: Exclude<Locale, "en">, zone?: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(bcp47(lang), { dateStyle: "long", timeStyle: "short", timeZone: zone || "UTC" }).format(at) + (zone ? "" : " (UTC)");
  } catch {
    return moment(value, lang); // not a time zone
  }
}

/** `text` in `lang`, or null when it isn't one of our sentences. `exact`: no names or numbers in it. */
export function translateError(text: string, lang: Locale, opts: { zone?: string; exact?: boolean } = {}): string | null {
  if (lang === "en") return text;
  const catalog = ERROR_CATALOGS[lang];
  if (text.startsWith("@") || text.length > MAX_TEXT) return null;
  if (Object.hasOwn(catalog, text)) return catalog[text] as string;
  // Said in the account's own language already (lib/emailGate.ts): in the page's.
  if (LOCALES.some((l) => t(l, "errors.email_unverified") === text) && has(lang, "errors.email_unverified")) return t(lang, "errors.email_unverified");
  if (opts.exact) return null;
  for (const p of SENTENCES) {
    const values = valuesIn(p, text);
    if (values) return fill(catalog[p.key] as string, values, lang, opts.zone);
  }
  return null;
}

/** What someone is told when the text itself can't be shown in their language. */
function general(status: number, lang: Exclude<Locale, "en">): string {
  const by = ERROR_CATALOGS[lang]["@status"];
  return by[String(status)] ?? (status >= 500 ? by["500"] : by["400"]);
}

/** The language asked for, when it is one the texts have to be put in. */
export function errorLang(req: Pick<Request, "headers">): Exclude<Locale, "en"> | null {
  const h = req.headers[LANG_HEADER];
  return isLocale(h) && h !== "en" ? h : null;
}
const zoneOf = (req: Request): string | undefined => {
  const z = req.headers[ZONE_HEADER];
  return typeof z === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(z) ? z : undefined;
};

/** Keys holding what went wrong inside an answer that worked: one row of a bulk action, an e-mail that wasn't sent. */
const NOTES = new Set(["error", "emailError", "congratsEmailError"]);
const NOTE_LISTS = new Set(["errors", "warnings"]);

function translateNotes(body: unknown, say: (text: string) => string | null, depth = 0): unknown {
  if (depth > 6 || !body || typeof body !== "object") return body;
  if (Array.isArray(body)) return body.map((v) => translateNotes(v, say, depth + 1));
  const proto = Object.getPrototypeOf(body);
  if (proto !== Object.prototype && proto !== null) return body; // a Date, a Buffer
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => {
      if (typeof v === "string") return [k, NOTES.has(k) ? (say(v) ?? v) : v];
      if (NOTE_LISTS.has(k) && Array.isArray(v)) return [k, v.map((x) => (typeof x === "string" ? (say(x) ?? x) : translateNotes(x, say, depth + 1)))];
      return [k, translateNotes(v, say, depth + 1)];
    }),
  );
}

/** Mounted first under /api (app.ts), so that whatever answers after it (a guard, a rate limit, a route) goes through it. */
export function answersInTheReadersLanguage(req: Request, res: Response, next: NextFunction): void {
  const lang = errorLang(req);
  if (!lang) return next();
  const zone = zoneOf(req);
  const json = res.json.bind(res);
  res.json = (body: unknown) => json(inLanguage(body, res.statusCode, lang, { zone, wrote: req.method !== "GET", assistant: req.originalUrl.startsWith("/api/agent/") }));
  next();
}

export function inLanguage(body: unknown, status: number, lang: Exclude<Locale, "en">, o: { zone?: string; wrote: boolean; assistant: boolean }): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  const say = (text: string) => translateError(text, lang, { zone: o.zone });
  if (status >= 400) {
    const out = translateNotes(b, say) as Record<string, unknown>;
    if (typeof b.error === "string" && b.error) out.error = say(b.error) ?? general(status, lang);
    if (typeof b.message === "string" && b.message) out.message = say(b.message) ?? general(status, lang);
    return out;
  }
  if (!o.wrote) return body;
  const out = translateNotes(b, say) as Record<string, unknown>;
  // A row that was saved can hold a message someone wrote: only a whole sentence of ours is changed there.
  for (const k of ["message", "summary"]) {
    if (typeof b[k] === "string") out[k] = translateError(b[k] as string, lang, { zone: o.zone, exact: !(o.assistant && (k === "summary" || b.type === "navigate")) }) ?? b[k];
  }
  return out;
}
