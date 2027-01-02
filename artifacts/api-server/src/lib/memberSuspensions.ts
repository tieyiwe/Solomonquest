import { supabaseAdmin } from "./supabase";
import { switchRole, type MembershipRole } from "./memberships";
import { roleInUse, rolesHeldIn } from "./tenant";

/**
 * A person suspended by one of their schools (payment-disputes.sql): closed
 * out of that school, as a student and as a parent, until an admin lifts it.
 * Someone who also teaches or works there keeps that work (roles-decisions.sql
 * says the same in the database). Not profiles.is_suspended,
 * which is the platform's and closes the whole account in every school.
 */
const WORK = ["admin", "teacher", "staff"] as const;

/** Does a suspension by the school close this role? */
export const closesRole = (role: string | null | undefined): boolean => !(WORK as readonly string[]).includes(role ?? "");

/** The role someone suspended here can still use, of those they hold: the highest of their work, or none. */
export const workOf = (roles: readonly string[] | null | undefined): MembershipRole | null => WORK.find((r) => roles?.includes(r)) ?? null;
const missing = (e: { code?: string } | null | undefined): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");

/** What someone the school has suspended is told when they try to come in. */
export const MEMBER_SUSPENDED = { error: "Your access to this school has been suspended. Contact the school.", code: "member_suspended" } as const;

/** Has this school suspended them? Throws when it can't be told. */
export async function isSuspendedIn(userId: string, schoolId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from("school_member_suspensions").select("user_id").eq("user_id", userId).eq("school_id", schoolId).maybeSingle();
  if (error && !missing(error)) throw new Error(error.message);
  return !error && !!data;
}

/** Is this person closed out of the school in the role given? Throws when it can't be told. */
export async function isClosedOutAs(role: string | null | undefined, userId: string, schoolId: string): Promise<boolean> {
  return closesRole(role) && (await isSuspendedIn(userId, schoolId));
}

/**
 * Someone suspended who was using the student or parent profile goes on in
 * their work, if they have any here: that profile no longer opens. Returns the
 * role they are left in when it changed.
 */
export async function moveToWork(userId: string, schoolId: string): Promise<MembershipRole | null> {
  const using = await roleInUse(userId, schoolId);
  if (!using || !closesRole(using) || !(await isSuspendedIn(userId, schoolId))) return null;
  const work = workOf(await rolesHeldIn(userId, schoolId));
  return work ? await switchRole(userId, schoolId, work) : null;
}

/** What someone the platform has suspended is told, whichever way they come. */
export const ACCOUNT_SUSPENDED = { error: "This account has been suspended. Contact the platform administrator.", code: "account_suspended" } as const;

/**
 * For someone who isn't signed in but proved the address of an account: the
 * refusal signing in would have given them (suspended by the platform, or by
 * this school), or null. Throws when it can't be told.
 */
export async function suspensionRefusal(userId: string, schoolId: string): Promise<typeof ACCOUNT_SUSPENDED | typeof MEMBER_SUSPENDED | null> {
  const { data, error } = await supabaseAdmin.from("profiles").select("is_suspended").eq("id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.is_suspended === true) return ACCOUNT_SUSPENDED;
  return (await isSuspendedIn(userId, schoolId)) ? MEMBER_SUSPENDED : null;
}

/** The schools that have suspended this person. */
export async function schoolsSuspending(userId: string): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin.from("school_member_suspensions").select("school_id").eq("user_id", userId);
  if (error && !missing(error)) throw new Error(error.message);
  return new Set((error ? [] : data ?? []).map((r) => r.school_id as string));
}

/** The people this school has suspended. */
export async function suspendedInSchool(schoolId: string): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin.from("school_member_suspensions").select("user_id").eq("school_id", schoolId);
  if (error && !missing(error)) throw new Error(error.message);
  return new Set((error ? [] : data ?? []).map((r) => r.user_id as string));
}
