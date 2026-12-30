import { dayIn, schoolZones, type Zone } from "./schoolDay";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { claimRecurringEvent, deliver, isSettled, releaseEvents } from "./notifications";
import { again } from "./must";
import { formatLongDateL, t, type Locale } from "../i18n";
import { memberIdsWithRole } from "./memberships";
import { mentionsHidden } from "./deletedPrograms";

/**
 * Reminders to a school's admins about a program's dates. Nothing ever
 * closes by itself (owner's rule, 2026-12-23): classes get postponed, and
 * only the school knows whether a program is really over.
 *
 *   finished    the finish date has passed and the program is still open:
 *               close it, or move the finish date. 1, 7, 14 and 28 days after.
 *   next_dates  it was closed after finishing and still has the old dates:
 *               set the next season's. 7, 30 and 60 days after closing, then
 *               no more (it may not run again).
 *
 * One notice per school listing all its programs. Exactly once per program,
 * finish date and step (claim_notification_event); moving the finish date
 * starts over, setting new dates or reopening ends it.
 */
const FINISHED_STEPS = [1, 7, 14, 28];
const NEXT_STEPS = [7, 30, 60];
/** A step missed for this long (nobody awake, SQL run late) is not sent any more. */
const LATEST_DAYS = 75;
const DAY = 86_400_000;

type Row = Record<string, unknown>;
type Kind = "finished" | "next_dates";

const stepFor = (steps: number[], days: number) => (days > LATEST_DAYS ? undefined : [...steps].reverse().find((s) => days >= s));

export async function dispatchProgramReminders(now = new Date()): Promise<number> {
  // The day after at the school (its time zone, once chosen). Otherwise from noon
  // UTC the day after, so nobody is told late in the evening of the last day itself.
  const todayAt = (zone: Zone) => (zone ? dayIn(zone, now) : dayIn(null, now.getTime() - DAY / 2));
  // Where the day changes first: each program is judged by its own school's day below.
  const first = dayIn("Pacific/Kiritimati", now);
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const { data, error } = await supabaseAdmin
    .from("programs")
    .select("*")
    .lt("end_date", first)
    // Only those a step can still be due for, and all of them: the newest 1,000 finish
    // dates of every school together left out one that was closed lately but ended long ago.
    .or(`end_date.gte.${ago(LATEST_DAYS + 1).slice(0, 10)},closed_at.gte.${ago(LATEST_DAYS + 1)}`);
  if (error) {
    // program-dates.sql not run yet: nothing to remind about.
    if (error.code !== "42703" && error.code !== "PGRST204") logger.warn({ err: error.message }, "[program-reminders] lookup failed");
    return 0;
  }

  const zones = await schoolZones([...new Set((data ?? []).map((p) => p.school_id as string).filter(Boolean))]);
  const due = new Map<string, { schoolId: string; kind: Kind; programs: Row[]; keys: string[] }>();
  for (const p of (data ?? []) as Row[]) {
    if (p.deleted_at || !p.school_id) continue;
    const end = String(p.end_date);
    const today = todayAt(zones.get(p.school_id as string) ?? null);
    if (end >= today) continue;
    const open = p.is_active !== false;
    if (!open && !p.closed_at) continue;
    const kind: Kind = open ? "finished" : "next_dates";
    const days = open
      ? Math.round((Date.parse(today) - Date.parse(end)) / DAY)
      : Math.floor((now.getTime() - Date.parse(String(p.closed_at))) / DAY);
    const step = stepFor(open ? FINISHED_STEPS : NEXT_STEPS, days);
    if (step === undefined) continue;
    const claimKey = `program_${kind}:${p.id as string}:${end}:${step}`;
    if (isSettled(claimKey) || (await mentionsHidden([p.id]))) continue;
    const key = `${p.school_id as string}:${kind}`;
    const g = due.get(key) ?? { schoolId: p.school_id as string, kind, programs: [], keys: [] };
    g.programs.push(p);
    g.keys.push(claimKey);
    due.set(key, g);
  }
  if (due.size === 0) return 0;

  const { data: schools, error: schoolsError } = await supabaseAdmin.from("schools").select("*").in("id", [...new Set([...due.values()].map((g) => g.schoolId))]);
  // Nothing claimed yet: the next run does it.
  if (schoolsError) throw new Error(schoolsError.message);
  const running = new Set((schools ?? []).filter((s) => s.is_active !== false && !s.deleted_at).map((s) => s.id as string));

  let notified = 0;
  for (const g of due.values()) {
    const { schoolId, kind } = g;
    // Claimed when the school's turn comes: all at once, a server that stopped halfway left the rest untold.
    const programs: Row[] = [];
    const keys: string[] = [];
    for (const [i, k] of g.keys.entries()) {
      if (!(await claimRecurringEvent(k))) continue;
      programs.push(g.programs[i]);
      keys.push(k);
    }
    if (programs.length === 0 || !running.has(schoolId)) continue;
    const key = `notifications.program_${kind}`;
    const name = String(programs[0].name ?? "");
    const line = (l: Locale, p: Row) => t(l, `${key}.line`, { program: String(p.name ?? ""), date: formatLongDateL(String(p.end_date), l) });
    try {
      const admins = await memberIdsWithRole(schoolId, "admin");
      if (admins.length === 0) continue;
      const r = await deliver({
        recipients: admins.map((userId) => ({ userId })),
        type: `program_${kind}`,
        category: "platform",
        title: (l) => (programs.length === 1 ? t(l, `${key}.title_single`, { program: name }) : t(l, `${key}.title_many`, { count: programs.length })),
        body: (l) => [...programs.map((p) => line(l, p)), t(l, `${key}.what`)].join("\n"),
        link: "/dashboard/admin/programs",
        schoolId,
        membersOnly: ["admin"],
        metadata: { programIds: programs.map((p) => p.id) },
        orThrow: true,
      });
      notified += r.inApp;
    } catch (err) {
      logger.error({ err: (err as Error).message, schoolId }, "[program-reminders] delivery failed");
      await again(() => releaseEvents(keys)).catch((e) => logger.error({ err: (e as Error).message, schoolId }, "[program-reminders] could not be given back"));
    }
  }
  return notified;
}
