import en from "./content/en.json";
import pt from "./content/pt.json";
import fr from "./content/fr.json";
import es from "./content/es.json";
import sw from "./content/sw.json";
import { DEFAULT_LOCALE, LOCALES, isLocale, type Locale } from "../i18n/core";

/**
 * Standard Operating Procedures for school staff (the "SOP hub").
 *
 * The content lives here, on the server, and only reaches a browser through
 * routes/sops.ts after the caller's role has been checked: admin-only SOPs
 * are never part of the frontend bundle, and a teacher or staff member can't
 * list or open them.
 *
 * content/en.json holds every SOP with its structure (audience, category,
 * minutes, links, related SOPs) and English text. The other languages hold
 * only text, keyed by SOP id, with the same number of steps, prerequisites,
 * checks and problems. A missing or mismatched translation falls back to
 * English for that SOP only. scripts/sop-check.mjs checks all of this.
 */

export const SOP_AUDIENCES = ["admin", "teacher", "staff", "all_staff", "owner", "super_admin"] as const;
export type SopAudience = (typeof SOP_AUDIENCES)[number];

export const SOP_CATEGORIES = [
  "setup", "people", "admissions", "finance", "academics", "teaching", "grading", "communication", "insights", "account", "security", "platform",
] as const;
export type SopCategory = (typeof SOP_CATEGORIES)[number];

export interface SopStep {
  action: string;
  /** Menu path in the app, e.g. "Accounting > Payment settings > Zelle". */
  where?: string;
  /** In-app path the step's page lives at (English file only). */
  link?: string;
  tip?: string;
  warning?: string;
}
export interface SopProblem { q: string; a: string }

export interface SopBase {
  id: string;
  category: SopCategory;
  audience: SopAudience;
  minutes: number;
  updated: string;
  title: string;
  summary: string;
  before: string[];
  steps: SopStep[];
  done: string[];
  problems: SopProblem[];
  related: string[];
}

/** One SOP's text in another language (no structure: that comes from English). */
export interface SopText {
  title: string;
  summary: string;
  before: string[];
  steps: { action: string; where?: string; tip?: string; warning?: string }[];
  done: string[];
  problems: SopProblem[];
}

const BASE: SopBase[] = (en as { sops: SopBase[] }).sops;
const BY_ID = new Map(BASE.map((s) => [s.id, s]));
const TEXT: Record<Exclude<Locale, "en">, Record<string, SopText>> = {
  pt: (pt as { sops: Record<string, SopText> }).sops,
  fr: (fr as { sops: Record<string, SopText> }).sops,
  es: (es as { sops: Record<string, SopText> }).sops,
  sw: (sw as { sops: Record<string, SopText> }).sops,
};

/** Who is reading, beyond the role: the owner of the school they're working in. */
export interface SopReader {
  isOwner?: boolean;
}

/**
 * Which audiences a role may read. Super admins read every SOP; admins read
 * every school SOP; teachers read teacher + all-staff ones; staff read staff
 * + all-staff ones. "owner" SOPs (handing the school over) are for the
 * school's owner and super admins only ("super_admin" SOPs, running the
 * platform: super admins only): another admin of the school doesn't
 * see them. Anyone else (students, parents, accounts without a role) reads
 * none: null.
 */
export function audiencesForRole(role: string | null | undefined, reader: SopReader = {}): ReadonlySet<SopAudience> | null {
  const withOwner = (set: Set<SopAudience>) => {
    if (reader.isOwner) set.add("owner");
    return set;
  };
  switch (role) {
    case "super_admin":
      return new Set(SOP_AUDIENCES);
    case "admin":
      return withOwner(new Set<SopAudience>(["admin", "teacher", "staff", "all_staff"]));
    case "teacher":
      return withOwner(new Set<SopAudience>(["teacher", "all_staff"]));
    case "staff":
      return withOwner(new Set<SopAudience>(["staff", "all_staff"]));
    default:
      return null;
  }
}

export function canReadSop(role: string | null | undefined, sop: Pick<SopBase, "audience">, reader: SopReader = {}): boolean {
  return audiencesForRole(role, reader)?.has(sop.audience) ?? false;
}

function sameShape(base: SopBase, text: SopText | undefined): text is SopText {
  if (!text || typeof text.title !== "string" || typeof text.summary !== "string") return false;
  if (!Array.isArray(text.before) || text.before.length !== base.before.length) return false;
  if (!Array.isArray(text.done) || text.done.length !== base.done.length) return false;
  if (!Array.isArray(text.problems) || text.problems.length !== base.problems.length) return false;
  if (!Array.isArray(text.steps) || text.steps.length !== base.steps.length) return false;
  return text.steps.every((s, i) => typeof s?.action === "string" && !!s.where === !!base.steps[i].where);
}

/** The SOP in `locale`, or in English when that translation is missing or doesn't match. */
function localized(base: SopBase, locale: Locale): SopBase & { lang: Locale } {
  if (locale === "en") return { ...base, lang: "en" };
  const text = TEXT[locale]?.[base.id];
  if (!sameShape(base, text)) return { ...base, lang: "en" };
  return {
    ...base,
    title: text.title,
    summary: text.summary,
    before: text.before,
    done: text.done,
    problems: text.problems,
    steps: base.steps.map((s, i) => {
      const t = text.steps[i];
      return {
        action: t.action,
        ...(s.where ? { where: t.where ?? s.where } : {}),
        ...(s.link ? { link: s.link } : {}),
        ...(s.tip ? { tip: t.tip ?? s.tip } : {}),
        ...(s.warning ? { warning: t.warning ?? s.warning } : {}),
      };
    }),
    lang: locale,
  };
}

export interface SopSummary {
  id: string;
  title: string;
  summary: string;
  category: SopCategory;
  audience: SopAudience;
  minutes: number;
  updated: string;
  stepCount: number;
  lang: Locale;
}

/** Every SOP the role may read, in the content's order. Empty for roles with no access. */
export function listSops(role: string | null | undefined, locale: Locale, reader: SopReader = {}): SopSummary[] {
  const allowed = audiencesForRole(role, reader);
  if (!allowed) return [];
  return BASE.filter((s) => allowed.has(s.audience)).map((s) => {
    const l = localized(s, locale);
    return {
      id: l.id, title: l.title, summary: l.summary, category: l.category, audience: l.audience,
      minutes: l.minutes, updated: l.updated, stepCount: l.steps.length, lang: l.lang,
    };
  });
}

export interface SopDetail extends Omit<SopBase, "related"> {
  lang: Locale;
  related: { id: string; title: string; audience: SopAudience }[];
}

/**
 * One SOP, or null when it doesn't exist or the role may not read it (the
 * route answers 404 either way, so its existence isn't revealed). Related
 * SOPs the role can't read are left out.
 */
export function getSop(role: string | null | undefined, id: string, locale: Locale, reader: SopReader = {}): SopDetail | null {
  const base = BY_ID.get(id);
  if (!base || !canReadSop(role, base, reader)) return null;
  const l = localized(base, locale);
  const related = base.related
    .map((rid) => BY_ID.get(rid))
    .filter((r): r is SopBase => !!r && canReadSop(role, r, reader))
    .map((r) => {
      const rl = localized(r, locale);
      return { id: rl.id, title: rl.title, audience: rl.audience };
    });
  return { ...l, related };
}

/** "pt-BR,pt;q=0.9,en;q=0.8" → "pt" (the first supported language, by weight). */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const tags = header
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { lang: tag.trim().toLowerCase().split("-")[0], weight: Number.isFinite(weight) ? weight : 0, i };
    })
    .filter((t) => t.lang && t.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.i - b.i);
  for (const t of tags) if (isLocale(t.lang)) return t.lang;
  return null;
}

export { DEFAULT_LOCALE, LOCALES };
