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
    counted(() => supabaseAdmin.from("school_memberships").select("user_id", { count: "exact", head: true }).eq("school_id", schoolId).eq("role", "student")),
    o.invited
      ? counted(() => supabaseAdmin.from("invitations").select("id", { count: "exact", head: true }).eq("school_id", schoolId).eq("role", "student").eq("status", "pending").gt("expires_at", new Date().toISOString()))
      : 0,
  ]);
  if (members === null || members + (open ?? 0) < limit) return null;
  if (o.accountId && (await schoolRoleOf(o.accountId, schoolId).catch(() => "student")) === "student") return null;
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
