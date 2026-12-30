import { supabaseAdmin } from "./supabase";
import { localParts, zonedTimeToUtc } from "./digestSchedule";

/**
 * The calendar day at a school (school-time-zone.sql: schools.time_zone).
 *
 * "Overdue", "this month", "today's payment" are about the school's day, not
 * the UTC one: in Los Angeles a payment due on the 5th read "overdue" from
 * four in the afternoon of the 5th. Whatever compares or fills in a
 * YYYY-MM-DD for a school asks here. A school that hasn't chosen a time zone
 * (zone null) keeps the UTC day, exactly as before.
 *
 * Not for exact times (deadlines of assignments, openings, throttles): those
 * are instants and the same everywhere. A course's own meeting_timezone and
 * the parent digest's own zone come first where they are set.
 */
export type Zone = string | null;

/** The zone as it is kept ("America/Los_Angeles"), or null when it isn't one the server knows. Only names: "+05:00" has no summer time. */
export function readTimeZone(v: unknown): Zone {
  if (typeof v !== "string") return null;
  const name = v.trim();
  if (name.length > 64 || !/^(UTC|[A-Za-z]+(\/[A-Za-z0-9_+-]+){1,2})$/i.test(name)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** school-time-zone.sql hasn't been run: every school is as it was before. */
export const missingTimeZone = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === "PGRST204" || e.code === "42703") && /time_zone/.test(e.message ?? "");

/** Each school's zone. Throws when the database can't say: a guess would call a payment overdue a day early. */
export async function schoolZones(ids: string[]): Promise<Map<string, Zone>> {
  const out = new Map<string, Zone>(ids.map((id) => [id, null]));
  const wanted = [...out.keys()].filter(Boolean);
  for (let i = 0; i < wanted.length; i += 200) {
    const read = () => supabaseAdmin.from("schools").select("id, time_zone").in("id", wanted.slice(i, i + 200));
    let { data, error } = await read();
    // One request that didn't get through is asked again: the day is read in the middle of thank-yous and receipts.
    if (error && !missingTimeZone(error)) ({ data, error } = await read());
    if (missingTimeZone(error)) return out;
    if (error) throw new Error(error.message);
    for (const s of data ?? []) out.set(s.id as string, readTimeZone(s.time_zone));
  }
  return out;
}

export async function schoolZone(schoolId: string | null | undefined): Promise<Zone> {
  return schoolId ? ((await schoolZones([schoolId])).get(schoolId) ?? null) : null;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The calendar day (YYYY-MM-DD) of an instant at a school. */
export function dayIn(zone: Zone, at: Date | string | number = new Date()): string {
  const d = at instanceof Date ? at : new Date(at);
  if (!zone) return d.toISOString().slice(0, 10);
  const p = localParts(d, zone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Today at this school. */
export async function schoolToday(schoolId: string | null | undefined, now: Date = new Date()): Promise<string> {
  return dayIn(await schoolZone(schoolId), now);
}

/** The instant a day begins at a school (its first moment, where the clocks change at midnight). */
export function dayStart(zone: Zone, day: string): string {
  if (!zone) return `${day}T00:00:00.000Z`;
  const [y, m, d] = day.split("-").map(Number);
  return zonedTimeToUtc(y, m, d, 0, 0, zone).toISOString();
}

/** The instant kept for something known only by its day: noon there (noon UTC is already tomorrow in Auckland). */
export const dayNoon = (zone: Zone, day: string): string => new Date(Date.parse(dayStart(zone, day)) + 12 * 3600_000).toISOString();

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The first day of the month `back` months before `day`'s. */
export function monthStart(day: string, back = 0): string {
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 10);
}

/** The latest day a payment can be dated: the school's today, or today anywhere for a school without a time zone. */
export const latestPaidOn = (zone: Zone, now = Date.now()): string => (zone ? dayIn(zone, now) : new Date(now + 36 * 3600_000).toISOString().slice(0, 10));
