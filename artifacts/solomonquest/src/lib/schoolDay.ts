import { bcp47 } from "@/i18n";

/**
 * The day at the school (api-server lib/schoolDay.ts is the same on the
 * server). Whatever compares a YYYY-MM-DD with "today", or offers today's
 * date in a form about the school, uses schoolToday(): an admin travelling in
 * Tokyo records a payment on the school's day. A school that hasn't chosen a
 * time zone keeps the day of this device, as before.
 */
let zone: string | null = null;

/** Set from the profile (contexts/AuthContext.tsx) before any page shows. */
export function setSchoolZone(z: string | null | undefined): void {
  zone = z || null;
}

export const schoolZone = (): string | null => zone;

/** The calendar day (YYYY-MM-DD) of a moment in a time zone; without one, on this device. */
export function dayIn(z: string | null, at: Date = new Date()): string {
  if (z) {
    try {
      const p: Record<string, string> = {};
      for (const { type, value } of new Intl.DateTimeFormat("en-US", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at)) p[type] = value;
      return `${p.year.padStart(4, "0")}-${p.month}-${p.day}`;
    } catch {
      /* a zone this browser doesn't know: the day of the device */
    }
  }
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

export const schoolToday = (now: Date = new Date()): string => dayIn(zone, now);

/** The first day of the month `back` months before `day`'s. */
export function monthStart(day: string, back = 0): string {
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 10);
}

/** The time zone of this device ("" when the browser doesn't say). */
export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** Every time zone this browser knows, with `current` (saved elsewhere) first when it isn't among them. */
export function allTimeZones(current?: string | null): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  if (current && !zones.includes(current)) zones = [current, ...zones];
  return zones;
}

export const zoneLabel = (z: string): string => z.replace(/_/g, " ");

/** "Wed 30 Dec, 14:05" in a time zone; "" when this browser doesn't know it. */
export function nowIn(z: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat(bcp47(), { timeZone: z, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(now);
  } catch {
    return "";
  }
}
