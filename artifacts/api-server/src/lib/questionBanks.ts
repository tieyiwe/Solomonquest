import { randomInt } from "crypto";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";

export const QUESTION_TYPES = new Set(["multiple_choice", "true_false", "short_answer", "essay", "fill_blank"]);

/** Types marked automatically: they need a right answer. */
export const AUTO_GRADE_TYPES = new Set(["multiple_choice", "true_false", "fill_blank"]);

/**
 * What a question still lacks before students can be asked it, or null. A
 * quiz with such a question can't be published; one in a published quiz (the
 * builder saves a blank question first and fills it in as the teacher types)
 * or in a bank is left out until it is finished: nobody could get it right.
 */
export function questionProblem(q: Record<string, unknown>): "blank_question" | "missing_answer" | "missing_options" | null {
  if (!String(q.question ?? q.question_text ?? "").trim()) return "blank_question";
  const type = String(q.type ?? q.question_type ?? "");
  const answer = q.correct_answer;
  if (AUTO_GRADE_TYPES.has(type) && (answer === null || answer === undefined || String(answer).trim() === "")) return "missing_answer";
  if (type === "multiple_choice") {
    const opts = Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : [];
    if (opts.filter((o) => String(o?.text ?? "").trim()).length < 2) return "missing_options";
  }
  return null;
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Resolves a quiz's random-draw rules into concrete bank question ids for one
 * attempt. Called server-side when the attempt starts; the result is stored
 * on quiz_attempts.drawn_question_ids so grading uses exactly these. A rule
 * whose bank has fewer matching questions than requested draws all of them.
 * Returns [] when the quiz has no rules (or question-banks.sql isn't applied).
 */
export async function drawQuestionsForQuiz(quizId: string): Promise<string[]> {
  const { data: rules, error } = await supabaseAdmin
    .from("quiz_bank_draws")
    .select("id, bank_id, draw_count, tag")
    .eq("quiz_id", quizId)
    .order("created_at", { ascending: true });
  if (error) {
    // Table missing before the migration is run: behave like "no draws".
    // Anything else throws: the attempt would be stored without them for good.
    if (/does not exist|schema cache/i.test(error.message)) return [];
    throw new Error(error.message);
  }
  const chosen: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules ?? []) {
    let q = supabaseAdmin.from("question_bank_questions").select("id, type, question, options, correct_answer").eq("bank_id", rule.bank_id as string);
    if (rule.tag) q = q.contains("tags", [rule.tag as string]);
    const pool = must(await q.limit(5000));
    const candidates = (pool ?? []).filter((r) => !questionProblem(r)).map((r) => r.id as string).filter((id) => !seen.has(id));
    for (const id of shuffle(candidates).slice(0, Math.max(0, Number(rule.draw_count) || 0))) {
      seen.add(id);
      chosen.push(id);
    }
  }
  return chosen;
}

/**
 * Loads bank questions in the same row shape as quiz_questions, so the
 * existing grading and student-sanitizing code can treat them identically.
 * Keeps the given id order.
 */
export async function loadBankQuestionsAsQuizRows(ids: string[], quizId: string): Promise<Record<string, unknown>[]> {
  if (ids.length === 0) return [];
  // Never "no such questions" when they can't be read: attempts are marked with these.
  const data = must(await supabaseAdmin
    .from("question_bank_questions")
    .select("id, type, question, options, correct_answer, points")
    .in("id", ids));
  const byId = new Map((data ?? []).map((r) => [r.id as string, r]));
  return ids
    .map((id, i) => {
      const r = byId.get(id);
      if (!r) return null;
      return {
        id: r.id,
        quiz_id: quizId,
        type: r.type,
        question: r.question,
        options: r.options ?? null,
        correct_answer: r.correct_answer ?? null,
        points: r.points ?? 1,
        order_index: 100000 + i,
        from_bank: true,
      } as Record<string, unknown>;
    })
    .filter((r): r is Record<string, unknown> => r !== null);
}

/** Reads quiz_attempts.drawn_question_ids defensively (jsonb array of ids). */
export function drawnIdsOf(attempt: Record<string, unknown>): string[] {
  const raw = attempt.drawn_question_ids;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}
