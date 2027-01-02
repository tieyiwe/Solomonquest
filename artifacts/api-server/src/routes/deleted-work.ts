import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { peopleExported } from "../lib/peopleWatch";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { hiddenAnswers, type HiddenAnswers } from "../lib/quizAnswers";
import { DELETED_WORK_DAYS, deletedWorkOver } from "../lib/deletedWork";
import { signPaths, storedPathIn, SUBMISSIONS_BUCKET } from "../lib/privateFiles";
import { callerHasSchoolRole } from "../lib/tenant";
import { toCsvCell } from "../lib/tuitionLedgerCore";

/**
 * Copies of deleted quizzes and assignments with the students' work on them
 * (deleted-graded-work.sql). The admins and owner of that school only: not its
 * teachers, students or parents, and no other school. For a year: the daily
 * clean-up removes them, and a copy past its year is not shown on the day
 * (or days, when the clean-up fails) before it does.
 */
const router: IRouter = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = "id, school_id, kind, item_id, title, course_title, teacher_name, students, graded, source, deleted_by_name, deleted_at";
const notThere = (e: { code?: string } | null) => !!e && ["42P01", "PGRST205"].includes(e.code ?? "");
type Obj = Record<string, unknown>;

/** The school whose copies this request may see: the one its admin works in. */
function adminSchool(req: AuthenticatedRequest, res: Response): string | null {
  if (req.schoolId && callerHasSchoolRole(req, req.schoolId, ["admin"], { superAdmin: false })) return req.schoolId;
  res.status(403).json({ error: "Only the school's admins can see deleted work." });
  return null;
}

const show = (w: Obj) => ({
  id: w.id, kind: w.kind, title: w.title, courseTitle: w.course_title, teacherName: w.teacher_name, students: w.students, graded: w.graded,
  source: w.source, deletedByName: w.deleted_by_name, deletedAt: w.deleted_at,
  keptUntil: new Date(Date.parse(String(w.deleted_at)) + DELETED_WORK_DAYS * 86_400_000).toISOString(),
});

const failed = (res: Response, err: unknown) => {
  logger.error({ err: (err as Error)?.message }, "reading deleted work failed");
  res.status(500).json({ error: "Could not load the deleted work. Try again in a moment." });
};

router.get("/deleted-work", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  try {
    const { data, error } = await supabaseAdmin.from("deleted_graded_work").select(COLS).eq("school_id", schoolId).gte("deleted_at", deletedWorkOver()).order("deleted_at", { ascending: false }).limit(500);
    if (error && !notThere(error)) throw new Error(error.message);
    res.json((data ?? []).map((w) => show(w as Obj)));
  } catch (err) {
    failed(res, err);
  }
});

/** An answer as people read it: a multiple-choice one is stored as the option's id. */
function textOf(q: Obj | undefined, v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  const opt = Array.isArray(q?.options) ? (q!.options as Obj[]).find((o) => o && typeof o === "object" && String(o.id) === String(v)) : undefined;
  if (opt) return String(opt.text ?? "");
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

interface StudentWork { studentName: string; tries: { submittedAt: unknown; grade: unknown; outOf: unknown; feedback: unknown; content: unknown; filePath: string | null; fileName: unknown; answers: { question: string; answer: string; right: string; hidden: boolean; score: unknown; outOf: unknown }[] }[] }

async function open(id: string, schoolId: string, closed: HiddenAnswers): Promise<{ work: Obj; questions: { question: string; right: string; hidden: boolean; points: unknown }[]; students: StudentWork[] } | null> {
  if (!UUID_RE.test(id)) return null;
  const { data, error } = await supabaseAdmin.from("deleted_graded_work").select(`${COLS}, content`).eq("id", id).eq("school_id", schoolId).gte("deleted_at", deletedWorkOver()).maybeSingle();
  if (error && !notThere(error)) throw new Error(error.message);
  if (!data) return null;
  const work = data as unknown as Obj;
  const rows: Obj[] = [];
  for (let from = 0; ; from += 500) {
    const { data: part, error: e } = await supabaseAdmin.from("deleted_graded_work_students").select("student_id, student_name, data").eq("work_id", id).order("student_name").order("id").range(from, from + 499);
    if (e) throw new Error(e.message);
    rows.push(...((part ?? []) as Obj[]));
    if ((part ?? []).length < 500) break;
  }
  const content = (work.content ?? {}) as Obj;
  const item = (content.item ?? {}) as Obj;
  const list = (v: unknown) => (Array.isArray(v) ? (v as Obj[]) : []);
  const fixed = list(content.questions);
  const byId = new Map([...fixed, ...list(content.drawn)].map((q) => [String(q.id), q]));
  const words = (q: Obj | undefined) => String(q?.question ?? q?.question_text ?? "");
  const students = rows.map((r): StudentWork => {
    const d = (r.data ?? {}) as Obj;
    return {
      studentName: String(r.student_name),
      tries: work.kind === "quiz"
        ? list(d.attempts).map((a) => {
            const saved = (a.answers ?? {}) as Obj;
            // Not handed in yet: what they had answered so far.
            const marks = a.status !== "in_progress" && list(a.graded_answers).length ? list(a.graded_answers) : Object.keys(saved).map((k): Obj => ({ question_id: k, submitted_answer: saved[k], score: null }));
            return {
              submittedAt: a.submitted_at ?? null, grade: a.score ?? null, outOf: a.score === null || a.score === undefined ? null : 100, feedback: null, content: null, filePath: null, fileName: null,
              answers: marks.map((g) => {
                const q = byId.get(String(g.question_id));
                const hidden = closed.question(q);
                return { question: words(q), answer: hidden ? "" : textOf(q, g.submitted_answer), right: hidden ? "" : textOf(q, q?.correct_answer), hidden, score: hidden ? null : g.score ?? null, outOf: g.max_score ?? q?.points ?? null };
              }),
            };
          })
        : list(d.submissions).map((s) => ({
            submittedAt: s.submitted_at ?? null, grade: s.grade ?? null, outOf: item.points_possible ?? null, feedback: s.feedback ?? null, content: s.content ?? null,
            // Only this student's own upload to this assignment is ever signed.
            filePath: storedPathIn(s.file_url, SUBMISSIONS_BUCKET, `${String(work.item_id)}/${String(r.student_id)}/`), fileName: s.file_name ?? null, answers: [],
          })),
    };
  });
  return { work, questions: fixed.map((q) => ({ question: words(q), right: closed.question(q) ? "" : textOf(q, q.correct_answer), hidden: closed.question(q), points: q.points ?? null })), students };
}

router.get("/deleted-work/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  try {
    const w = await open(String(req.params.id ?? ""), schoolId, await hiddenAnswers(req));
    if (!w) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const urls = await signPaths(SUBMISSIONS_BUCKET, w.students.flatMap((s) => s.tries.map((x) => x.filePath).filter((p): p is string => !!p)));
    const item = ((w.work.content as Obj | null)?.item ?? {}) as Obj;
    res.json({
      ...show(w.work),
      instructions: [item.description, item.instructions].filter((x) => typeof x === "string" && x).join("\n\n") || null,
      questions: w.questions,
      work: w.students.map((s) => ({ studentName: s.studentName, tries: s.tries.map(({ filePath, ...x }) => ({ ...x, fileUrl: filePath ? urls.get(filePath) ?? null : null })) })),
    });
  } catch (err) {
    failed(res, err);
  }
});

/** In the file, for the answers to a question this admin still has to take in another quiz. */
const HIDDEN = "Hidden: you still have to take a quiz with this question";

router.get("/deleted-work/:id/export", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  try {
    const w = await open(String(req.params.id ?? ""), schoolId, await hiddenAnswers(req));
    if (!w) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const rows: (string | number | null)[][] = [["Student", "Handed in", "Grade", "Out of", "Feedback", "Question", "Answer", "Right answer", "Points", "Points possible", "File"]];
    const c = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "number" ? v : String(v));
    for (const s of w.students) for (const x of s.tries) {
      const head = [s.studentName, c(x.submittedAt), c(x.grade), c(x.outOf), c(x.feedback)];
      if (x.answers.length) for (const a of x.answers) rows.push([...head, a.question, ...(a.hidden ? [HIDDEN, HIDDEN] : [a.answer, a.right]), c(a.score), c(a.outOf), ""]);
      else rows.push([...head, "", c(x.content), "", "", "", c(x.fileName)]);
    }
    peopleExported(res, w.students.map((s) => s.studentName));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="deleted-${String(w.work.kind)}-${String(w.work.deleted_at).slice(0, 10)}.csv"`);
    res.send("\ufeff" + rows.map((r) => r.map(toCsvCell).join(",")).join("\r\n"));
  } catch (err) {
    failed(res, err);
  }
});

export default router;
