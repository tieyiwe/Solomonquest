import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { DEFAULT_LOCALE, isLocale, type Locale } from "./core";

/**
 * Which language to write to someone in: their own choice
 * (profiles.locale), else their school's default (schools.default_locale),
 * else English.
 *
 * Both columns come from i18n.sql, which may not have been run yet. When a
 * lookup fails because a column doesn't exist, that fact is remembered for a
 * while (so we don't query and log on every notification) and everyone gets
 * English, exactly as before the columns existed. Any other lookup error
 * also falls back to English: a language lookup must never stop an email or
 * notification from going out.
 */

const RECHECK_MS = 10 * 60_000;
const CHUNK = 200;
let profileColumnMissingUntil = 0;
let schoolColumnMissingUntil = 0;

function isMissingColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "42703" || err.code === "PGRST204") return true;
  const m = err.message ?? "";
  return /locale/i.test(m) && /does not exist|schema cache|could not find/i.test(m);
}

/** schools.default_locale for each school id (missing / unset ones are left out). */
export async function schoolDefaultLocales(schoolIds: (string | null | undefined)[]): Promise<Map<string, Locale>> {
  const out = new Map<string, Locale>();
  const ids = Array.from(new Set(schoolIds.filter((x): x is string => typeof x === "string" && x.length > 0)));
  if (ids.length === 0 || Date.now() < schoolColumnMissingUntil) return out;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabaseAdmin.from("schools").select("id, default_locale").in("id", ids.slice(i, i + CHUNK));
    if (error) {
      if (isMissingColumn(error)) {
        schoolColumnMissingUntil = Date.now() + RECHECK_MS;
        logger.info("schools.default_locale is not there yet (run i18n.sql); school emails stay in English");
      } else {
        logger.warn({ err: error }, "school language lookup failed; using English");
      }
      return out;
    }
    for (const s of (data ?? []) as { id: string; default_locale?: unknown }[]) {
      if (isLocale(s.default_locale)) out.set(s.id, s.default_locale);
    }
  }
  return out;
}

/** The default language of one school (English when unset or unknown). */
export async function schoolLocale(schoolId: string | null | undefined): Promise<Locale> {
  if (!schoolId) return DEFAULT_LOCALE;
  return (await schoolDefaultLocales([schoolId])).get(schoolId) ?? DEFAULT_LOCALE;
}

/**
 * Each person's language, in one query per 200 people (plus one for their
 * schools' defaults). Every requested id is in the result.
 */
export async function recipientLocales(userIds: (string | null | undefined)[]): Promise<Map<string, Locale>> {
  const ids = Array.from(new Set(userIds.filter((x): x is string => typeof x === "string" && x.length > 0)));
  const out = new Map<string, Locale>(ids.map((id) => [id, DEFAULT_LOCALE]));
  if (ids.length === 0 || Date.now() < profileColumnMissingUntil) return out;

  const needSchool = new Map<string, string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const read = () => supabaseAdmin.from("profiles").select("id, locale, school_id").in("id", ids.slice(i, i + CHUNK));
    let { data, error } = await read();
    // Once more before an e-mail goes out in the wrong language.
    if (error && !isMissingColumn(error)) ({ data, error } = await read());
    if (error) {
      if (isMissingColumn(error)) {
        profileColumnMissingUntil = Date.now() + RECHECK_MS;
        logger.info("profiles.locale is not there yet (run i18n.sql); emails and notifications stay in English");
      } else {
        logger.warn({ err: error }, "recipient language lookup failed; using English");
      }
      return out;
    }
    for (const p of (data ?? []) as { id: string; locale?: unknown; school_id?: string | null }[]) {
      if (isLocale(p.locale)) out.set(p.id, p.locale);
      else if (p.school_id) needSchool.set(p.id, p.school_id);
    }
  }
  if (needSchool.size) {
    const defaults = await schoolDefaultLocales(Array.from(needSchool.values()));
    for (const [userId, schoolId] of needSchool) {
      const l = defaults.get(schoolId);
      if (l) out.set(userId, l);
    }
  }
  return out;
}

/**
 * One person's language. Accepts a profile id, or a profile row you already
 * have (uses its `locale` / `school_id` when present, so no extra query is
 * needed when the row was selected with those columns).
 */
export async function recipientLocale(
  profileOrId: string | { id?: string | null; locale?: unknown; school_id?: string | null } | null | undefined
): Promise<Locale> {
  if (!profileOrId) return DEFAULT_LOCALE;
  if (typeof profileOrId === "string") return (await recipientLocales([profileOrId])).get(profileOrId) ?? DEFAULT_LOCALE;
  if (isLocale(profileOrId.locale)) return profileOrId.locale;
  if ("locale" in profileOrId && profileOrId.school_id) return schoolLocale(profileOrId.school_id);
  if (profileOrId.id) return recipientLocale(profileOrId.id);
  return schoolLocale(profileOrId.school_id);
}

/**
 * The language for someone known only by email (e.g. an invitee): their
 * profile's language if they already have an account, else the school's
 * default, else English.
 */
export async function localeForEmail(email: string | null | undefined, schoolId?: string | null): Promise<Locale> {
  if (email && Date.now() >= profileColumnMissingUntil) {
    const { data, error } = await supabaseAdmin.from("profiles").select("id, locale, school_id").eq("email", email.trim().toLowerCase()).limit(1);
    if (error) {
      if (isMissingColumn(error)) profileColumnMissingUntil = Date.now() + RECHECK_MS;
    } else {
      const p = (data ?? [])[0] as { locale?: unknown } | undefined;
      if (p && isLocale(p.locale)) return p.locale;
    }
  }
  return schoolLocale(schoolId);
}

/**
 * Builds one notification row per recipient in that recipient's language
 * (one batched language lookup for all of them).
 */
export async function rowsInRecipientLanguages<T>(userIds: string[], build: (userId: string, locale: Locale) => T): Promise<T[]> {
  const locales = await recipientLocales(userIds);
  return userIds.map((id) => build(id, locales.get(id) ?? DEFAULT_LOCALE));
}
