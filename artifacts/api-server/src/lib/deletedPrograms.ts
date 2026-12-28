import type { Request, Response, NextFunction } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/**
 * Deleted programs (program-soft-delete.sql).
 *
 * A program with people or records in it is not deleted right away: it gets
 * programs.deleted_at / purge_after (now + 10 days) and nothing else
 * changes. Enrollments, submissions, grades, tuition, applications and chat
 * all stay where they are, so a restore (clearing deleted_at) gives every
 * student and teacher their access back with no further work.
 *
 * While deleted, the program, its courses and everything in them must
 * vanish for everyone. Rather than editing every route's access check, this
 * module is the single source of truth, applied once in app.ts in front of
 * every route:
 *
 *   1. hiddenIndex(): the ids of every deleted program and of the courses,
 *      assignments, quizzes, modules, module items, lessons, announcements,
 *      chat channels, live sessions, forum topics, resources and submissions
 *      that belong to them. Few programs are ever in the bin, so this is
 *      small; it is cached for HIDDEN_TTL_MS per instance and refreshed at once on
 *      this instance after a delete/restore (other instances follow within
 *      the TTL).
 *   2. deletedProgramGate (middleware):
 *      - a request that names a hidden id in its path, its query string or
 *        its JSON body (keys ending in "id"/"Id"/"ids") gets 404 with code
 *        "program_deleted": course pages, assignments, quiz attempts,
 *        submissions, modules, chat channels, attendance, live classes, ...
 *      - on GET, list responses are scrubbed: any array element whose id is
 *        hidden, or whose courseId / course_id / course.id is a hidden
 *        course, is removed (course lists, pending work, calendar, chat
 *        channel lists, gradebooks, program pickers on the admissions form).
 *   3. isHiddenCourse()/mentionsHidden() for background work that has no
 *      request (notifications, reminders, "now open" notices, digests).
 *
 * Money and admissions records are never hidden: tuition, accounting,
 * Zelle, Stripe and application routes are exempt (GATE_EXEMPT /
 * SCRUB_EXEMPT), so balances, statements and receipts keep working for
 * admins and for the students and parents who owe or paid. Issued
 * certificates stay visible and verifiable too.
 *
 * If program-soft-delete.sql has not been run, the deleted_at column is
 * missing; the index is then empty and nothing is hidden (and the delete
 * route falls back to the old "archive instead" behaviour).
 */

/** The refusal for acting on a program in the bin (approve, invite, enroll). */
export const PROGRAM_DELETED = {
  code: "program_deleted",
  error: "This program is in Deleted programs. Restore it first.",
} as const;

/** Approving someone whose program was deleted for good: there is nothing left to let them into. */
export const PROGRAM_GONE = {
  code: "program_gone",
  error: "The program this person applied for was deleted for good, so approving would enroll them in nothing. Reject the application, or invite them to another program.",
} as const;

const HIDDEN_TTL_MS = 15_000;
const MISSING_TTL_MS = 5 * 60_000;
const CHUNK = 150;

export interface HiddenIndex {
  /** False when program-soft-delete.sql has not been run. */
  available: boolean;
  programIds: Set<string>;
  courseIds: Set<string>;
  /** Every hidden id (programs, courses and everything in them). */
  ids: Set<string>;
}

const EMPTY: HiddenIndex = { available: false, programIds: new Set(), courseIds: new Set(), ids: new Set() };

let cached: { at: number; ttl: number; value: HiddenIndex } | null = null;
let inflight: Promise<HiddenIndex> | null = null;
let generation = 0;
/** Non-zero while the list could not be loaded and there is no earlier one to use. */
let unknownSince = 0;

/** True when an error is about the program-soft-delete.sql columns being absent. */
export function isMissingSoftDeleteColumn(message: string | null | undefined): boolean {
  return !!message && /deleted_at|purge_after|deleted_by|program_name_snapshot/.test(message);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** ids of `table` rows whose `col` is one of `values` (a missing table counts as none). */
async function idsWhereIn(table: string, col: string, values: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const part of chunk(values, CHUNK)) {
    const { data, error } = await supabaseAdmin.from(table).select("id").in(col, part);
    if (error) {
      // Only a table this database doesn't have counts as "none". Any other
      // failure used to give a list with a hole in it (say, no assignments),
      // remembered as complete: the load fails instead, and the last good
      // list keeps being used.
      if (error.code === "42P01" || error.code === "PGRST205") return out;
      throw new Error(`${table}: ${error.message}`);
    }
    for (const r of data ?? []) out.push(String((r as { id: unknown }).id));
  }
  return out;
}

async function loadIndex(): Promise<HiddenIndex> {
  const { data: progs, error } = await supabaseAdmin.from("programs").select("id").not("deleted_at", "is", null);
  if (error) {
    if (isMissingSoftDeleteColumn(error.message)) return EMPTY;
    throw error;
  }
  const programIds = (progs ?? []).map((p) => String((p as { id: unknown }).id));
  if (programIds.length === 0) return { available: true, programIds: new Set(), courseIds: new Set(), ids: new Set() };

  const courseIds = await idsWhereIn("courses", "program_id", programIds);
  const ids = new Set<string>([...programIds, ...courseIds]);
  const byProgram = await Promise.all([
    idsWhereIn("chat_channels", "program_id", programIds),
    idsWhereIn("forum_topics", "program_id", programIds),
  ]);
  const byCourse = courseIds.length
    ? await Promise.all(
        ["assignments", "quizzes", "course_modules", "course_module_items", "announcements", "chat_channels", "video_sessions", "forum_topics", "course_resources", "attendance_sessions", "course_lessons"].map(
          (t) => idsWhereIn(t, "course_id", courseIds)
        )
      )
    : [];
  for (const list of [...byProgram, ...byCourse]) for (const id of list) ids.add(id);
  // Submissions are reached by their own id (/submissions/:id/...).
  const assignmentIds = byCourse[0] ?? [];
  if (assignmentIds.length) for (const id of await idsWhereIn("submissions", "assignment_id", assignmentIds)) ids.add(id);
  return { available: true, programIds: new Set(programIds), courseIds: new Set(courseIds), ids };
}

/** The current hidden ids (cached; never throws: on a database error the last list is used, and the gate refuses when there is none). */
export async function hiddenIndex(): Promise<HiddenIndex> {
  const now = Date.now();
  if (cached && now - cached.at < cached.ttl) return cached.value;
  if (inflight) return inflight;
  const startedAt = generation;
  inflight = loadIndex()
    .then((value) => {
      unknownSince = 0;
      if (generation === startedAt) cached = { at: Date.now(), ttl: value.available ? HIDDEN_TTL_MS : MISSING_TTL_MS, value };
      return value;
    })
    .catch((err) => {
      logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[deleted-programs] index load failed");
      unknownSince = cached ? 0 : Date.now();
      return cached?.value ?? EMPTY;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Drop the cache (after a delete or restore on this instance). */
export function invalidateHiddenIndex(): void {
  generation++;
  cached = null;
}

/** Test hook: the scenario runner resets caches between scenarios. */
(globalThis as { __resetDeletedPrograms?: () => void }).__resetDeletedPrograms = invalidateHiddenIndex;

export async function isHiddenCourse(courseId: string | null | undefined): Promise<boolean> {
  if (!courseId) return false;
  return (await hiddenIndex()).courseIds.has(courseId);
}

export async function isHiddenProgram(programId: string | null | undefined): Promise<boolean> {
  if (!programId) return false;
  return (await hiddenIndex()).programIds.has(programId);
}

/** Keeps the rows whose course (row[key]) is not in a deleted program. */
export async function withoutHiddenCourses<T extends Record<string, unknown>>(rows: T[], key = "course_id"): Promise<T[]> {
  const idx = await hiddenIndex();
  if (idx.courseIds.size === 0) return rows;
  return rows.filter((r) => !idx.courseIds.has(String(r[key] ?? "")));
}

const UUID_RX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** True when any of these strings (links, ids, metadata) names hidden content. */
export async function mentionsHidden(values: unknown[]): Promise<boolean> {
  const idx = await hiddenIndex();
  if (idx.ids.size === 0) return false;
  for (const v of values) {
    if (typeof v !== "string" || !v) continue;
    if (idx.ids.has(v)) return true;
    for (const m of v.match(UUID_RX) ?? []) if (idx.ids.has(m.toLowerCase()) || idx.ids.has(m)) return true;
  }
  return false;
}

// ── request gate ────────────────────────────────────────────────────────────

/** Never refused: program management itself, money, admissions records, ops. */
const GATE_EXEMPT = [
  "/programs",
  "/tuition",
  "/accounting",
  "/zelle",
  "/stripe",
  "/super-admin",
  "/internal",
  "/healthz",
  "/activity-log",
  "/certificates/verify",
];
/** Never scrubbed: the above plus records people must keep seeing. */
const SCRUB_EXEMPT = [...GATE_EXEMPT, "/applications", "/certificates"];

const startsWithAny = (path: string, list: string[]) => list.some((p) => path === p || path.startsWith(p + "/") || path.startsWith(p + "-") || path.startsWith(p + "?"));

function namesHiddenId(value: unknown, ids: Set<string>, depth = 0): boolean {
  if (typeof value === "string") return ids.has(value);
  if (Array.isArray(value)) return value.some((v) => typeof v === "string" && ids.has(v));
  if (depth === 0 && value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(id|ids)$/i.test(k) && namesHiddenId(v, ids, depth + 1)) return true;
    }
  }
  return false;
}

function isHiddenRow(x: unknown, idx: HiddenIndex): boolean {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  if (typeof o.id === "string" && idx.ids.has(o.id)) return true;
  // A row that only names the work it is about: a parent's "recent grades"
  // went on listing the marks of a deleted program's courses.
  for (const k of ["submissionId", "submission_id", "assignmentId", "assignment_id", "quizId", "quiz_id"]) if (typeof o[k] === "string" && idx.ids.has(o[k] as string)) return true;
  const c = o.courseId ?? o.course_id ?? (o.course && typeof o.course === "object" ? (o.course as { id?: unknown }).id : undefined);
  return typeof c === "string" && idx.courseIds.has(c);
}

function scrub(v: unknown, idx: HiddenIndex, depth = 0): unknown {
  if (depth > 6 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    const kept = v.filter((x) => !isHiddenRow(x, idx));
    for (let i = 0; i < kept.length; i++) kept[i] = scrub(kept[i], idx, depth + 1);
    return kept;
  }
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    const child = o[k];
    if (child && typeof child === "object") o[k] = scrub(child, idx, depth + 1);
  }
  return o;
}

/**
 * Mounted on /api after body parsing (app.ts). Refuses requests that name
 * content of a deleted program and removes such rows from GET list
 * responses. When the index can't be loaded the last one is used; with none, 503.
 */
export function deletedProgramGate(req: Request, res: Response, next: NextFunction): void {
  const path = req.path;
  if (startsWithAny(path, GATE_EXEMPT)) {
    next();
    return;
  }
  hiddenIndex()
    .then((idx) => {
      // Not known at all (the load failed and this server has no earlier
      // list): letting the request through showed everyone the content of
      // every deleted program. Ask to try again; the next request reloads.
      if (unknownSince) {
        res.setHeader("Retry-After", "5");
        res.status(503).json({ code: "try_again", error: "The server is busy. Try again in a moment." });
        return;
      }
      if (idx.ids.size === 0) return next();
      const ids = idx.ids;
      const hit =
        path.split("/").some((seg) => seg.length > 0 && ids.has(seg)) ||
        namesHiddenId(req.query as Record<string, unknown>, ids) ||
        (req.method !== "GET" && namesHiddenId(req.body as unknown, ids));
      if (hit) {
        // Naming the deleted program itself (invite into it, admissions
        // settings for it, ...): 409 saying why. Its contents: plain 404.
        const programs = idx.programIds;
        const namesProgram =
          path.split("/").some((seg) => programs.has(seg)) ||
          namesHiddenId(req.query as Record<string, unknown>, programs) ||
          (req.method !== "GET" && namesHiddenId(req.body as unknown, programs));
        if (namesProgram) res.status(409).json(PROGRAM_DELETED);
        else res.status(404).json({ error: "Not found", code: "program_deleted" });
        return;
      }
      if (req.method === "GET" && !startsWithAny(path, SCRUB_EXEMPT)) {
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(res.statusCode < 300 ? scrub(body, idx) : body);
      }
      next();
    })
    .catch(() => next());
}
