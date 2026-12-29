import type { NextFunction, Request, Response } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { deliver } from "./notifications";
import { memberIdsWithRole } from "./memberships";
import { dispatchWaitlistSoon } from "./applicationWaitlist";
import { t } from "../i18n";

/**
 * Applications that open by themselves at a time the school chose
 * (application-waitlist.sql): the whole school (schools.applications_open_at)
 * or one closed program (programs.opens_at).
 *
 * The opening is one conditional update, so it happens once however many
 * servers run it. Two things run it: the scheduled jobs (lib/scheduledJobs.ts)
 * and, because the server sleeps when nobody visits, the first request about
 * schools after the time has passed (openingsGate), which waits for it: a
 * visitor who arrives on the minute finds applications open.
 *
 * Opening by hand clears the date. A suspended or archived school doesn't
 * open; when it comes back, a date that has passed opens it then.
 */
type Problem = { code?: string; message?: string } | null | undefined;
export const openingSetupMissing = (e: Problem) => !!e && ["42703", "PGRST204"].includes(e.code ?? "") && /applications_open_at|opens_at/.test(e.message ?? "");
export const OPENING_SETUP = { code: "setup_missing", error: "Run application-waitlist.sql in the Supabase SQL editor first." } as const;

const LATEST_MS = 2 * 366 * 86_400_000;
const REFUSED = {
  opening_time_invalid: "That isn't a valid date and time.",
  opening_time_past: "Choose a date and time that hasn't passed yet.",
  opening_time_far: "Choose a date within the next two years.",
  opening_while_open: "Applications are already open. Close them first to choose when they open again.",
} as const;

/** An opening time as it arrives: undefined = not sent, null = none, else an ISO time in the future. */
export function readOpening(value: unknown, now = Date.now()): { ok: true; at: string | null | undefined } | { ok: false; code: keyof typeof REFUSED; error: string } {
  const no = (code: keyof typeof REFUSED) => ({ ok: false as const, code, error: REFUSED[code] });
  if (value === undefined) return { ok: true, at: undefined };
  if (value === null || value === "") return { ok: true, at: null };
  // With its time zone: "09:00" alone would be nine o'clock where the server is.
  const m = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(value) : null;
  const day = m ? new Date(`${m[1]}T00:00:00Z`) : null;
  const ms = m ? Date.parse(value as string) : NaN;
  if (Number.isNaN(ms) || !day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== m![1]) return no("opening_time_invalid");
  if (ms <= now) return no("opening_time_past");
  if (ms > now + LATEST_MS) return no("opening_time_far");
  return { ok: true, at: new Date(ms).toISOString() };
}
export const OPENING_WHILE_OPEN = { code: "opening_while_open", error: REFUSED.opening_while_open } as const;

interface Opened { schoolId: string; programId: string | null; programName: string | null; at: string }

/** Opens everything whose time has come. Returns how many opened. */
export async function openDueApplications(now = new Date()): Promise<number> {
  const at = now.toISOString();
  // What is due first, so the time that was chosen can be named; then each is
  // opened only if it is still closed and still planned for that same time.
  // All of them: with a limit, enough that can't be saved kept every other one shut.
  const [schools, programs] = await Promise.all([
    supabaseAdmin.from("schools").select("id, applications_open_at").lte("applications_open_at", at).eq("applications_open", false).eq("is_active", true).is("deleted_at", null),
    supabaseAdmin.from("programs").select("id, school_id, name, opens_at, schools!inner(id)").lte("opens_at", at).eq("is_active", false).is("deleted_at", null)
      .eq("schools.is_active", true).is("schools.deleted_at", null),
  ]);
  const error = schools.error ?? programs.error;
  if (error) {
    if (openingSetupMissing(error)) return 0;
    throw new Error(error.message);
  }
  const opened: Opened[] = [];
  // One that can't be saved doesn't hold up the others: it is tried again, and the failure still told.
  let failed: string | null = null;
  for (const s of schools.data ?? []) {
    const { data, error: e } = await supabaseAdmin.from("schools").update({ applications_open: true, applications_open_at: null })
      .eq("id", s.id).eq("applications_open", false).eq("applications_open_at", s.applications_open_at).select("id");
    if (e) failed ??= e.message;
    else if (data?.length) opened.push({ schoolId: s.id as string, programId: null, programName: null, at: s.applications_open_at as string });
  }
  for (const p of programs.data ?? []) {
    const { data, error: e } = await supabaseAdmin.from("programs").update({ is_active: true, opens_at: null, closed_at: null })
      .eq("id", p.id).eq("is_active", false).eq("opens_at", p.opens_at).is("deleted_at", null).select("id");
    if (e) failed ??= e.message;
    else if (data?.length) opened.push({ schoolId: p.school_id as string, programId: p.id as string, programName: p.name as string, at: p.opens_at as string });
  }
  if (opened.length) {
    logger.info({ schools: opened.filter((o) => !o.programId).length, programs: opened.filter((o) => o.programId).length }, "[openings] applications opened on schedule");
    void tellAdmins(opened);
    // Here, not only after the scheduled jobs: a visitor may be what opened it, and the server sleep again.
    dispatchWaitlistSoon();
  }
  if (failed) throw new Error(failed);
  return opened.length;
}

/** The school's admins hear that it happened; never in the way of the opening. */
async function tellAdmins(opened: Opened[]): Promise<void> {
  for (const o of opened) {
    try {
      const admins = await memberIdsWithRole(o.schoolId, "admin");
      if (!admins.length) continue;
      const key = `notifications.applications_opened.${o.programId ? "program" : "school"}`;
      await deliver({
        recipients: admins.map((userId) => ({ userId })),
        type: "applications_opened",
        category: "platform",
        title: (l) => t(l, `${key}_title`, { program: o.programName ?? "" }),
        body: (l) => t(l, `${key}_body`, { program: o.programName ?? "" }),
        link: o.programId ? "/dashboard/admin/programs" : "/dashboard/admin/admissions",
        schoolId: o.schoolId,
        membersOnly: ["admin"],
        dedupeKey: `applications_opened:${o.programId ?? o.schoolId}:${o.at}`,
      });
    } catch (err) {
      logger.warn({ err: (err as Error).message, schoolId: o.schoolId }, "[openings] admins not told");
    }
  }
}

// ─── The gate ───────────────────────────────────────────────────────────────
/** Short: another server may have been told a new date meanwhile. */
const KNOWN_MS = 10_000;
/** While application-waitlist.sql hasn't run. */
const NOT_SET_UP_MS = 60_000;
let known: { next: number | null; until: number } | null = null;
let looking: Promise<void> | null = null;

/** The next planned opening, remembered for a moment. Forgotten when one is changed here. */
export function forgetNextOpening(): void {
  known = null;
}
/** A school or program is back (reactivated, restored): a date that passed meanwhile opens it now, and the people waiting for it are told. */
export function openAndTellSoon(): void {
  forgetNextOpening();
  void openDueApplications()
    .catch((err) => logger.warn({ err: (err as Error).message }, "[openings] a planned opening could not be done now"))
    .then(dispatchWaitlistSoon);
}
async function look(): Promise<void> {
  const first = async (table: string, column: string) => {
    let q = supabaseAdmin.from(table).select(table === "schools" ? column : `${column}, schools!inner(id)`).not(column, "is", null).is("deleted_at", null);
    // A suspended school's date waits for it: it would keep the gate looking forever.
    if (table === "schools") q = q.eq("is_active", true).eq("applications_open", false);
    else q = q.eq("is_active", false).eq("schools.is_active", true).is("schools.deleted_at", null);
    const { data, error } = await q.order(column, { ascending: true }).limit(1);
    if (error) throw error;
    const v = (data?.[0] as unknown as Record<string, string> | undefined)?.[column];
    return v ? Date.parse(v) : null;
  };
  try {
    const [a, b] = await Promise.all([first("schools", "applications_open_at"), first("programs", "opens_at")]);
    known = { next: a === null ? b : b === null ? a : Math.min(a, b), until: Date.now() + KNOWN_MS };
  } catch (err) {
    // Never in the way of the request. A database that didn't answer is asked
    // again by the next one: "nothing planned" would keep a due opening shut.
    known = openingSetupMissing(err as Problem) ? { next: null, until: Date.now() + NOT_SET_UP_MS } : null;
  }
}
const lookOnce = () => (looking ??= look().finally(() => { looking = null; }));

const ABOUT_SCHOOLS = /^\/(schools|programs|courses\/public|applications|guest-applications|admissions|giving|sponsorships?)(\/|$)/i;

export async function openingsGate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  if (!ABOUT_SCHOOLS.test(req.path)) return next();
  try {
    // Waited for when it is old, too: after a quiet hour the first visitor is the one it is for.
    if (!known || known.until < Date.now()) await lookOnce();
    if (known?.next != null && known.next <= Date.now()) {
      await openDueApplications();
      await lookOnce();
    }
  } catch (err) {
    known = null;
    logger.warn({ err: (err as Error).message }, "[openings] a planned opening could not be done now");
  }
  next();
}
