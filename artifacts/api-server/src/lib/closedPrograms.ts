import { supabaseAdmin } from "./supabase";
import { must } from "./must";

/**
 * A CLOSED PROGRAM TAKES NOBODY NEW (owner's decision, 2026-12-26)
 * ===============================================================
 * Closed = an admin closed it (programs.is_active = false). A finish date
 * that has passed closes nothing by itself (lib/programReminders.ts).
 *
 * Refused while it is closed: applying to it or to any of its courses (signed
 * in, as a guest, as a sponsor), starting to pay for such an application that
 * the school hasn't decided yet, adding a student to it, and inviting or
 * joining someone into it. An application sent before it closed can still be
 * decided: approving one never comes through here.
 *
 * Every lookup throws when it can't be read: the caller answers "try again"
 * rather than guess "open".
 */
export const PROGRAM_CLOSED = {
  /** To an applicant. */
  apply: { code: "program_closed", error: "This program is closed, so it isn't taking applications." },
  /** To someone paying for an application the school hasn't decided. */
  pay: { code: "program_closed", error: "This program has closed since you applied, so there is nothing to pay now. Contact the school." },
  /** To someone paying for an enrollment that can't happen any more. */
  gone: { code: "no_longer_available", error: "This is no longer available, so there is nothing to pay now. Contact the school." },
  /** To the staff adding or inviting a student. */
  enroll: { code: "program_closed", error: "This program is closed. Open it again before adding students to it." },
  /** To the person invited into it. */
  invited: { code: "program_closed", error: "The program you were invited to has closed. Ask the school for a new invitation." },
} as const;

/** The closed ones among `programIds`. */
export async function closedAmong(programIds: readonly (string | null | undefined)[]): Promise<Set<string>> {
  const ids = [...new Set(programIds.filter(Boolean))] as string[];
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 150) {
    const rows = must(await supabaseAdmin.from("programs").select("id").in("id", ids.slice(i, i + 150)).eq("is_active", false));
    for (const p of rows ?? []) out.add(p.id as string);
  }
  return out;
}

/** The programs of these courses: course id -> program id (null: stand-alone). */
async function programsOf(courseIds: readonly string[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(courseIds.filter(Boolean))];
  const out = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 150) {
    const rows = must(await supabaseAdmin.from("courses").select("id, program_id").in("id", ids.slice(i, i + 150)));
    for (const c of rows ?? []) out.set(c.id as string, (c.program_id as string | null) ?? null);
  }
  return out;
}

/** True when the program, or the program of any of the courses, is closed. */
export async function anyClosed(target: { programId?: string | null; courseIds?: readonly string[] | null }): Promise<boolean> {
  const ofCourses = target.courseIds?.length ? [...(await programsOf(target.courseIds)).values()] : [];
  return (await closedAmong([target.programId, ...ofCourses])).size > 0;
}

/**
 * True when nothing can come of an application or an enrollment any more:
 * its school is suspended or archived, its program is in Deleted programs or
 * was deleted for good, or its course was deleted or moved into a program.
 * Whatever is paid for it could only be given back, so nobody starts paying,
 * also not when the school had already said yes.
 */
export async function applicationIsForGone(app: Record<string, unknown>): Promise<boolean> {
  if (app.status === "approved") return false;
  const school = must(await supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", app.school_id as string).maybeSingle());
  if (!school || school.is_active === false || school.deleted_at) return true;
  if (app.kind === "enrollment") {
    if (!app.enroll_course_id) return true;
    const course = must(await supabaseAdmin.from("courses").select("program_id").eq("id", app.enroll_course_id as string).maybeSingle());
    return !course || !!course.program_id;
  }
  // A program deleted for good leaves only its name behind.
  if (!app.program_id && app.program_name_snapshot) return true;
  let programs: (string | null)[] = [app.program_id as string | null];
  if (!app.program_id) {
    const picks = must(await supabaseAdmin.from("application_course_selections").select("course_id").eq("application_id", app.id as string));
    programs = [...(await programsOf((picks ?? []).map((p) => p.course_id as string))).values()];
  }
  // No program and no courses: an old application, or one whose courses were
  // deleted since (they leave no trace). Approving it still lets the person
  // into the school, so it stays payable.
  if (programs.length === 0 || programs.some((p) => !p)) return false;
  // "*": deleted_at may not be there yet (program-soft-delete.sql).
  const rows = must(await supabaseAdmin.from("programs").select("*").in("id", programs as string[]));
  return !(rows ?? []).some((p) => !p.deleted_at);
}

/** What someone is told who tries to pay for it, or null: they may pay. `accepted`: the school has said yes, so closing doesn't matter. */
export async function nothingToPayFor(app: Record<string, unknown>, accepted = false): Promise<{ code: string; error: string } | null> {
  if (await applicationIsForGone(app)) return app.kind === "enrollment" ? PROGRAM_CLOSED.gone : PROGRAM_CLOSED.pay;
  return !accepted && (await applicationIsForClosed(app)) ? PROGRAM_CLOSED.pay : null;
}

/**
 * True when everything the application is for has closed and the school hasn't
 * approved it: nobody should start paying for it. (One of two programs still
 * open: the application still stands.)
 */
export async function applicationIsForClosed(app: Record<string, unknown>): Promise<boolean> {
  if (app.status === "approved" || app.kind === "enrollment") return false;
  if (app.program_id) return (await closedAmong([app.program_id as string])).size > 0;
  const picks = must(await supabaseAdmin.from("application_course_selections").select("course_id").eq("application_id", app.id as string));
  const programs = [...(await programsOf((picks ?? []).map((p) => p.course_id as string))).values()];
  if (programs.length === 0 || programs.some((p) => !p)) return false;
  const closed = await closedAmong(programs);
  return programs.every((p) => closed.has(p as string));
}
