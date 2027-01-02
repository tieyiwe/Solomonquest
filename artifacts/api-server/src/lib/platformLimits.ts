import { heldRolesTable } from "./memberships";
import { giveBackDaily, nextUtcDay, takeDaily, usedDaily } from "./dailyUse";
import { controls } from "./platformControls";
import { outsideRequest } from "./dbFailures";
import { logger } from "./logger";
import { supabaseAdmin } from "./supabase";
import { schoolRoleOf } from "./tenant";

/**
 * The limits a super admin can set (Platform Settings): how many schools one
 * person may ask for, how many students and courses a school may have.
 *
 * They only ever refuse something NEW, and before anything is paid or
 * promised: a school already above the limit keeps everyone and everything,
 * and someone who has paid is always let in. When the count can't be read,
 * nothing is refused. Two things added at the same instant may both pass.
 */
export type LimitRefusal = { status: 409; body: { code: "student_limit" | "course_limit" | "school_limit"; limit: number; error: string } };

const refusal = (code: LimitRefusal["body"]["code"], limit: number, error: string): LimitRefusal => ({ status: 409, body: { code, limit, error } });

type Counted = PromiseLike<{ count: number | null; error: { message: string } | null }>;
async function counted(run: () => Counted): Promise<number | null> {
  try {
    const { count, error } = await outsideRequest(async () => await run());
    if (!error) return count ?? 0;
    logger.warn({ err: error.message }, "[limits] could not count; nothing is refused");
  } catch (err) {
    logger.warn({ err }, "[limits] could not count; nothing is refused");
  }
  return null;
}

/** `accountId`: who would become a student (someone who already is one takes no new place). `invited`: open student invitations count too. */
export async function studentLimit(schoolId: string, o: { accountId?: string | null; invited?: boolean } = {}): Promise<LimitRefusal | null> {
  const limit = (await controls()).maxStudentsPerSchool;
  if (!limit) return null;
  const [members, open] = await Promise.all([
    counted(async () => supabaseAdmin.from(await heldRolesTable()).select("user_id", { count: "exact", head: true }).eq("school_id", schoolId).eq("role", "student")),
    o.invited
      ? counted(() => supabaseAdmin.from("invitations").select("id", { count: "exact", head: true }).eq("school_id", schoolId).eq("role", "student").eq("status", "pending").gt("expires_at", new Date().toISOString()))
      : 0,
  ]);
  if (members === null || members + (open ?? 0) < limit) return null;
  if (o.accountId && (await schoolRoleOf(o.accountId, schoolId, ["student"]).catch(() => "student")) === "student") return null;
  return refusal("student_limit", limit, `This school has reached the most students a school can have on the platform (${limit}). Ask the platform team to raise it.`);
}

export async function courseLimit(schoolId: string): Promise<LimitRefusal | null> {
  const limit = (await controls()).maxCoursesPerSchool;
  if (!limit) return null;
  const n = await counted(() => supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("school_id", schoolId));
  if (n === null || n < limit) return null;
  return refusal("course_limit", limit, `This school has reached the most courses a school can have on the platform (${limit}). Ask the platform team to raise it.`);
}

/** Schools the person owns today. Schools handed over to them count, but handing over is never refused. */
export async function schoolLimit(ownerId: string): Promise<LimitRefusal | null> {
  const limit = (await controls()).maxSchoolsPerAdmin;
  if (!limit) return null;
  const n = await counted(() => supabaseAdmin.from("schools").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).is("deleted_at", null));
  if (n === null || n < limit) return null;
  return refusal("school_limit", limit, `One person can own at most ${limit} school(s) on the platform. Contact the platform team if you need more.`);
}

export interface InvitationLimit { code: "invitation_limit"; limit: number; left: number; resetAt: string; error: string }

/**
 * One invitation e-mail out of what the school may send today (a new one, one
 * sent again, a held one, an imported student's parents: all count alike).
 * `giveBack` when it didn't leave after all. Without the count nothing is refused.
 */
export async function takeInvitation(schoolId: string): Promise<{ refused: InvitationLimit } | { refused: null; giveBack: () => Promise<void> }> {
  const limit = (await controls()).maxInvitationsPerDay;
  const use = { schoolId, kind: "invitations" as const };
  if (!limit) return { refused: null, giveBack: async () => {} };
  const given = await takeDaily(use, 1, limit);
  if (given === null) return { refused: null, giveBack: async () => {} };
  if (given >= 1) return { refused: null, giveBack: () => giveBackDaily(use, 1) };
  return { refused: { code: "invitation_limit", limit, left: 0, resetAt: nextUtcDay(), error: `Your school has sent all the invitations it can send in one day (${limit}). There are 0 left today; the next ones can be sent from midnight (UTC).` } };
}

/** What the school may still send today, to say it before a long list is sent. Null: no limit, or not known. */
export async function invitationsLeft(schoolId: string): Promise<{ limit: number; left: number; resetAt: string } | null> {
  const limit = (await controls()).maxInvitationsPerDay;
  if (!limit) return null;
  const used = await usedDaily({ schoolId, kind: "invitations" });
  return used === null ? null : { limit, left: Math.max(0, limit - used), resetAt: nextUtcDay() };
}

/** One person's part of a daily allowance of the school; never less than one. */
export const personShare = (whole: number, percent: number): number => Math.max(1, Math.floor((whole * percent) / 100));
