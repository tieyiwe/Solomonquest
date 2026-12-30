import { must } from "./must";
import { supabaseAdmin } from "./supabase";

/**
 * A quiz waiting for a teacher's mark (owner's decision, 2026-12-30): the
 * student's latest handed-in attempt has a written answer nobody has marked.
 * Its points are not known yet, so the quiz is left out of every average (an
 * older attempt doesn't stand in for it) and is said to be waiting instead.
 *
 * "submitted" alone doesn't say so: until 2026-12-13 every attempt was stored
 * as "submitted", also those the computer had marked in full. The SQL side of
 * the same rule is in waiting-quizzes-and-video-length.sql.
 */
const UNMARKED = JSON.stringify([{ manual: true, score: null }]);

export function waitsForMark(attempt: { status?: unknown; graded_answers?: unknown }): boolean {
  return (
    attempt.status === "submitted" &&
    Array.isArray(attempt.graded_answers) &&
    (attempt.graded_answers as Record<string, unknown>[]).some((g) => g?.manual === true && (g.score === null || g.score === undefined))
  );
}

/**
 * Which of these attempts wait, for lists read without their answers: the
 * database looks inside, only at those that may. Throws when it can't be read.
 */
export async function waitingAmong(attempts: { id?: unknown; status?: unknown }[]): Promise<Set<string>> {
  const maybe = attempts.filter((a) => a.status === "submitted").map((a) => a.id as string);
  const out = new Set<string>();
  for (let i = 0; i < maybe.length; i += 150) {
    const rows = must(await supabaseAdmin.from("quiz_attempts").select("id").in("id", maybe.slice(i, i + 150)).contains("graded_answers", UNMARKED));
    for (const r of rows ?? []) out.add(r.id as string);
  }
  return out;
}

/** The quizzes this student's latest handed-in attempt at waits for a mark. Throws when it can't be read. */
export async function waitingQuizzesOf(studentId: string, quizIds: string[]): Promise<Set<string>> {
  if (!quizIds.length) return new Set();
  const tries = must(await supabaseAdmin
    .from("quiz_attempts")
    .select("id, quiz_id, status")
    .eq("student_id", studentId)
    .in("quiz_id", quizIds)
    .in("status", ["submitted", "graded"])
    .order("submitted_at", { ascending: false })) ?? [];
  const latest = new Map<string, { id: unknown; status: unknown }>();
  for (const a of tries) if (!latest.has(a.quiz_id as string)) latest.set(a.quiz_id as string, a);
  const waiting = await waitingAmong([...latest.values()]);
  return new Set([...latest].filter(([, a]) => waiting.has(a.id as string)).map(([quiz]) => quiz));
}
