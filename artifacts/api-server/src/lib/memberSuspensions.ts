import { supabaseAdmin } from "./supabase";

/**
 * A person suspended by one of their schools (payment-disputes.sql): closed
 * out of that school until an admin lifts it. Not profiles.is_suspended,
 * which is the platform's and closes the whole account in every school.
 */
const missing = (e: { code?: string } | null | undefined): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");

/** What someone the school has suspended is told when they try to come in. */
export const MEMBER_SUSPENDED = { error: "Your access to this school has been suspended. Contact the school.", code: "member_suspended" } as const;

/** Has this school suspended them? Throws when it can't be told. */
export async function isSuspendedIn(userId: string, schoolId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from("school_member_suspensions").select("user_id").eq("user_id", userId).eq("school_id", schoolId).maybeSingle();
  if (error && !missing(error)) throw new Error(error.message);
  return !error && !!data;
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
