import { must } from "./must";
import { supabaseAdmin } from "./supabase";
import { schoolRoleOf, whoHasSchoolRole } from "./tenant";

/**
 * Which school's books a parent reads for a linked child. A parent link is
 * between two people, not a school, so a parent linked by one school (Beta)
 * to a child who also studies at another (Alpha) must not read Alpha's
 * balance, receipts or reminders. The rule, the same everywhere a parent sees
 * money (statement, Zelle, receipts, receipt and reminder e-mails):
 *   - a parent working in a school reads THAT school's books, for a child
 *     who belongs to it;
 *   - a parent with no school at all reads the child's active school.
 */
export async function parentBooksSchool(parentSchoolId: string | null | undefined, studentId: string): Promise<string | null> {
  if (parentSchoolId) return (await schoolRoleOf(studentId, parentSchoolId)) ? parentSchoolId : null;
  const data = must(await supabaseAdmin.from("profiles").select("school_id").eq("id", studentId).maybeSingle());
  return (data?.school_id as string | null | undefined) ?? null;
}

/**
 * Of each child's parents, those who may hear about `schoolId`'s money for
 * that child: parents of that school (not someone who only works there since the
 * parent role was taken away), and parents with no school when it is
 * the child's active school. (Sending is from the school's side, so a parent
 * who belongs to the school counts even while working in another of their
 * schools.) One lookup for the whole batch.
 */
export async function parentsForSchoolMany(links: ReadonlyMap<string, readonly string[]>, schoolId: string): Promise<Map<string, string[]>> {
  const parentIds = Array.from(new Set(Array.from(links.values()).flat().filter(Boolean)));
  const out = new Map<string, string[]>();
  if (!parentIds.length) return out;
  const studentIds = Array.from(links.keys());
  const members = await whoHasSchoolRole(parentIds, schoolId, ["parent"]);
  const activeSchool = new Map<string, string | null>();
  const everyone = [...parentIds, ...studentIds];
  for (let i = 0; i < everyone.length; i += 200) {
    const data = must(await supabaseAdmin.from("profiles").select("id, school_id").in("id", everyone.slice(i, i + 200)));
    for (const r of data ?? []) activeSchool.set(r.id as string, (r.school_id as string | null) ?? null);
  }
  for (const [sid, pids] of links) {
    const childHere = activeSchool.get(sid) === schoolId;
    out.set(sid, Array.from(new Set(pids)).filter((pid) => members.has(pid) || (childHere && activeSchool.has(pid) && activeSchool.get(pid) === null)));
  }
  return out;
}

export async function parentsForSchool(parentIds: readonly string[], studentId: string, schoolId: string): Promise<string[]> {
  return (await parentsForSchoolMany(new Map([[studentId, parentIds]]), schoolId)).get(studentId) ?? [];
}
