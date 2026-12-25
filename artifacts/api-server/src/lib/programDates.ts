/**
 * A program's start and finish dates (program-dates.sql).
 *
 * New programs need both. A program made before the dates existed may stay
 * without them until an admin adds them, but dates that are set can be
 * changed, never removed, and there is never only one of the two.
 */
export type ProgramDatesResult =
  | { ok: true; updates: { start_date?: string; end_date?: string } }
  | { ok: false; code: "program_dates_required" | "program_dates_invalid" | "program_dates_order"; error: string };

const REFUSED = {
  program_dates_required: "Enter the program's start date and finish date.",
  program_dates_invalid: "That isn't a valid date.",
  program_dates_order: "The finish date can't be before the start date.",
} as const;

/** "YYYY-MM-DD" of a real day (not 2026-02-30), or null for empty, or undefined when it isn't a date. */
function readDay(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : undefined;
}

export function readProgramDates(body: { startDate?: unknown; endDate?: unknown }, current?: Record<string, unknown>): ProgramDatesResult {
  const no = (code: keyof typeof REFUSED): ProgramDatesResult => ({ ok: false, code, error: REFUSED[code] });
  if (current && body.startDate === undefined && body.endDate === undefined) return { ok: true, updates: {} };
  const start = readDay(body.startDate !== undefined ? body.startDate : current?.start_date);
  const end = readDay(body.endDate !== undefined ? body.endDate : current?.end_date);
  if (start === undefined || end === undefined) return no("program_dates_invalid");
  if (!start && !end && current && !current.start_date && !current.end_date) return { ok: true, updates: {} };
  if (!start || !end) return no("program_dates_required");
  if (end < start) return no("program_dates_order");
  return { ok: true, updates: { start_date: start, end_date: end } };
}

/** The columns aren't there yet: program-dates.sql hasn't been run. */
export const missingProgramDates = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === "PGRST204" || e.code === "42703") && /start_date|end_date/.test(e.message ?? "");
export const PROGRAM_DATES_SETUP = { code: "setup_missing", error: "Run program-dates.sql in the Supabase SQL editor first." } as const;
