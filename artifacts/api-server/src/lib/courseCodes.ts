import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { likeExact } from "./like";

/**
 * A course code is used once in a school (roles-decisions.sql: the database
 * refuses a second one, also when two are saved at the same moment). Here it
 * is asked first, to say which course has it. Courses that share a code from
 * before keep it: only a code that CHANGES is looked at.
 */
export const courseCodeKey = (code: unknown): string => String(code ?? "").normalize("NFC").trim().toLowerCase();

export interface CodeTaken { code: "course_code_taken"; error: string; courseId: string; courseTitle: string; inDeletedPrograms: boolean }

const written = async (code: string, other: { id: string; title: string | null; program_id: string | null }): Promise<CodeTaken> => {
  const title = other.title ?? "";
  const gone = !!other.program_id && !!must(await supabaseAdmin.from("programs").select("deleted_at").eq("id", other.program_id).maybeSingle())?.deleted_at;
  return {
    code: "course_code_taken",
    error: gone
      ? `The code "${code.trim()}" belongs to the course "${title}", which is in Deleted programs and can still be restored. Choose another code.`
      : `The code "${code.trim()}" is already used by the course "${title}". Choose another code.`,
    courseId: other.id, courseTitle: title, inDeletedPrograms: gone,
  };
};

/** The course of this school that has the code already, or null. Throws when it can't be told. */
export async function courseCodeTaken(schoolId: string | null | undefined, code: unknown, exceptId?: string): Promise<CodeTaken | null> {
  const key = courseCodeKey(code);
  if (!schoolId || !key) return null;
  const rows = must(await supabaseAdmin.from("courses").select("id, title, code, program_id").eq("school_id", schoolId)
    .ilike("code", `%${likeExact(key)}%`).order("created_at").order("id")) ?? [];
  const other = rows.find((c) => c.id !== exceptId && courseCodeKey(c.code) === key);
  return other ? written(String(code), other as { id: string; title: string | null; program_id: string | null }) : null;
}

/** The same, from the database's refusal of a course saved a moment too late. */
export async function courseCodeRefusal(err: { message?: string; details?: string | null } | null | undefined, code: unknown): Promise<CodeTaken | null> {
  if (err?.message !== "course_code_taken") return null;
  const other = must(await supabaseAdmin.from("courses").select("id, title, program_id").eq("id", err.details ?? "").maybeSingle());
  return written(String(code ?? ""), (other as { id: string; title: string | null; program_id: string | null } | null) ?? { id: String(err.details), title: "", program_id: null });
}
