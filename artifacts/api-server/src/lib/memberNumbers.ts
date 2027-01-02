import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/**
 * MEMBER NUMBERS (member-numbers.sql)
 * ===================================
 * The visible ID a school gives a person ("AL-12345678", "T-AL-…" for a
 * teacher, "S-AL-…" for staff) is per school: school_member_numbers, one row
 * per (school, person), assigned once when they join that school and never
 * changed by a school switch. profiles.unique_student_id is the old single
 * ID of the account and is never shown any more: it flipped to whichever
 * school the person switched to last.
 *
 * Every route that shows a person's ID shows their number in the school the
 * request is about (req.schoolId, the report's or share's school) and never
 * another school's. Matching (bulk import, search) is within one school and
 * ignores the T-/S- prefix and letter case, so a promotion (which changes
 * the prefix) doesn't break a list printed before it.
 *
 * Read failures are logged and answer "no number": an ID is never worth
 * failing a page for, and never worth guessing.
 */

function missingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || (/school_member_numbers/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? ""));
}

let warnedMissing = false;
function readFailed(err: { code?: string; message?: string }, what: string): void {
  if (missingTable(err)) {
    if (!warnedMissing) {
      warnedMissing = true;
      logger.warn("[member-numbers] school_member_numbers table missing: run member-numbers.sql. IDs are not shown until then.");
    }
    return;
  }
  logger.warn({ err: err.message }, `[member-numbers] ${what} failed`);
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How numbers are compared: no T-/S- prefix, lower case, no spaces around. */
export function memberNumberKey(value: unknown): string {
  return String(value ?? "").trim().replace(/^[ts]-/i, "").toLowerCase();
}

/** Each person's number in `schoolId` (people without one are left out). */
export async function memberNumbersIn(schoolId: string | null | undefined, userIds: (string | null | undefined)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!schoolId || !UUID_SHAPE.test(schoolId)) return out;
  const ids = Array.from(new Set(userIds.filter((id): id is string => !!id && UUID_SHAPE.test(id))));
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from("school_member_numbers")
      .select("user_id, member_number")
      .eq("school_id", schoolId)
      .in("user_id", ids.slice(i, i + 200));
    if (error) {
      readFailed(error, "lookup");
      return out;
    }
    for (const r of (data ?? []) as { user_id: string; member_number: string }[]) out.set(r.user_id, r.member_number);
  }
  return out;
}

/** One person's number in `schoolId`, or null. */
export async function memberNumberOf(userId: string | null | undefined, schoolId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  return (await memberNumbersIn(schoolId, [userId])).get(userId) ?? null;
}

/** The person's own numbers, by school (their "Your schools" list). */
export async function myMemberNumbers(userId: string | null | undefined): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!userId || !UUID_SHAPE.test(userId)) return out;
  const { data, error } = await supabaseAdmin
    .from("school_member_numbers")
    .select("school_id, member_number")
    .eq("user_id", userId);
  if (error) {
    readFailed(error, "own numbers");
    return out;
  }
  for (const r of (data ?? []) as { school_id: string; member_number: string }[]) out.set(r.school_id, r.member_number);
  return out;
}

/**
 * Who in `schoolId` has these numbers, by memberNumberKey(): exact matches
 * only, within this school only, prefix and case ignored. The caller still
 * decides whether each person is a current member with the right role.
 */
export async function usersByMemberNumbers(schoolId: string | null | undefined, values: unknown[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!schoolId || !UUID_SHAPE.test(schoolId)) return out;
  const keys = new Set(values.map(memberNumberKey).filter((k) => k && k.length <= 64));
  if (keys.size === 0) return out;
  // The school's numbers, a page at a time, compared by key in memory: exact
  // whatever the case or prefix a number was stored or typed with.
  for (let from = 0; from < 200000; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from("school_member_numbers")
      .select("user_id, member_number")
      .eq("school_id", schoolId)
      .order("user_id", { ascending: true })
      .range(from, from + 999);
    if (error) {
      readFailed(error, "match");
      return out;
    }
    const rows = (data ?? []) as { user_id: string; member_number: string }[];
    for (const r of rows) {
      const k = memberNumberKey(r.member_number);
      if (keys.has(k)) out.set(k, r.user_id);
    }
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * People of `schoolId` whose number there contains `fragment` (search). The
 * fragment is reduced to letters, digits and dashes, so it can't change the
 * filter. Former members still have a row: the caller keeps current members.
 */
export async function usersWithMemberNumberLike(schoolId: string | null | undefined, fragment: string, limit = 50): Promise<string[]> {
  if (!schoolId || !UUID_SHAPE.test(schoolId)) return [];
  const q = fragment.replace(/[^\p{L}\p{N}-]/gu, "").slice(0, 64);
  if (q.length < 2) return [];
  const { data, error } = await supabaseAdmin
    .from("school_member_numbers")
    .select("user_id")
    .eq("school_id", schoolId)
    .ilike("member_number", `%${q}%`)
    .limit(limit);
  if (error) {
    readFailed(error, "search");
    return [];
  }
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}
