import { STUDENT_LEFT, studentsNow } from "../lib/courseLeavers";
import { hasRubricScores, RUBRIC_SCORES_ERASED } from "../lib/gradingEngine";
import { Router, type IRouter, type Response } from "express";
import rateLimit from "express-rate-limit";
import { must } from "../lib/must";
import { isDevelopment } from "../lib/runMode";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { rolesHeldInBy, schoolRoleOf, schoolRolesOf, type SchoolRole } from "../lib/tenant";
import { SEVERAL_ROLES } from "../lib/ownerRole";
import { logPlatformAction } from "../lib/auditLog";
import { PROGRAM_CLOSED, anyClosed } from "../lib/closedPrograms";
import { invokeRoute, lazyRoute, type InvokeResult } from "../lib/bulkInvoke";
import usersRouter from "./users";
import programsRouter from "./programs";
import coursesRouter from "./courses";
import invitationsRouter from "./invitations";
import applicationsRouter from "./applications";
import submissionsRouter from "./submissions";
import lateWorkRouter from "./late-work";

/**
 * Bulk actions: one request applies the same action to many items.
 *
 *   POST /bulk/users/role              { ids, role }                       admin
 *   POST /bulk/users/delete            { ids, confirmCount }               admin   (max 100)
 *   POST /bulk/users/program           { ids, programId }                  admin
 *   POST /bulk/users/course            { ids, courseId }                   admin
 *   POST /bulk/invitations/archive     { ids, archived }                   admin
 *   POST /bulk/invitations/delete      { ids }                             admin
 *   POST /bulk/invitations/send        { ids }                             admin   (max 200: emails held / resends pending invitations)
 *   POST /bulk/applications/status     { ids, status, rejectionReason? }   admin   (approve: max 100)
 *   POST /bulk/courses/update          { ids, teacherId? | isPublished? }  admin
 *   POST /bulk/submissions/grade       { ids, grade, feedback? }           teacher (own courses) / admin
 *   POST /bulk/assignments/:id/extensions { studentIds, extendedDueAt, waivePenalty?, reason? }  teacher / admin
 *
 * Every item goes through the single-item route's own handler (see
 * lib/bulkInvoke.ts), after a scoping pass that loads the ids with the
 * caller's school as a filter: an id from another school is reported as
 * "not_found" and never reaches the handler. Items already in the requested
 * state are skipped, so a double submit changes nothing the second time.
 *
 * The answer is always 200 with one result per id:
 *   { action, total, succeeded, skipped, failed, results: [{ id, outcome: "done" | "skipped" | "failed", code?, error? }] }
 * "skipped" = a rule said no (or nothing to do); "failed" = an error.
 * Each request is written to the audit log once (bulk.<action>), on top of
 * whatever the single handler logs per item.
 */

const router: IRouter = Router();

const tooMany = { error: "Too many bulk actions. Please wait a few minutes and try again." };
// The client sends large selections in chunks of 50; 60 requests per 15
// minutes is ~3,000 items, far beyond a person's real work, far below abuse.
const bulkLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, message: tooMany, standardHeaders: true, legacyHeaders: false });
router.use("/bulk", bulkLimiter);

const DEFAULT_MAX = 500;
const ID_RX = /^[A-Za-z0-9_-]{1,64}$/;
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Outcome = "done" | "skipped" | "failed";
interface ItemResult {
  id: string;
  outcome: Outcome;
  code?: string;
  error?: string;
  /** Values for the client's translated reason (e.g. { max: 10 }). */
  params?: Record<string, unknown>;
  detail?: Record<string, unknown>;
}

// Same patterns app.ts withholds from clients in production: a per-item
// error must not leak table/column names either.
const RAW_DB_ERROR =
  /relation "|column "|violates (unique|foreign key|check|not-null)|duplicate key value|syntax error at or near|invalid input (syntax|value) for|PGRST\d|schema cache|permission denied for|could not find the .* (column|table|relation)|JSON object requested|Results contain \d+ rows/i;
function safeError(msg: unknown): string | undefined {
  if (typeof msg !== "string" || !msg) return undefined;
  if (!isDevelopment && RAW_DB_ERROR.test(msg)) return "That item could not be updated.";
  return msg.slice(0, 300);
}

// The single routes answer most refusals with an English sentence and no
// code. These give each one a stable code the client translates (with
// `params` for any number in it); anything unmatched keeps a generic code
// and the client shows the server's text.
const REASON_CODES: { rx: RegExp; code: string; params?: (m: RegExpMatchArray) => Record<string, unknown> }[] = [
  { rx: /owns a school/i, code: "owns_school" },
  { rx: /purge-tools\.sql/i, code: "setup_missing" },
  { rx: /database refused to delete/i, code: "blocked_by_database" },
  { rx: /Admins can't be deleted here/i, code: "is_admin" },
  { rx: /can't delete your own account|cannot change your own role/i, code: "self" },
  { rx: /super admin/i, code: "forbidden" },
  { rx: /Grade must be a number between 0 and (\d+(?:\.\d+)?)/i, code: "grade_range", params: (m) => ({ max: Number(m[1]) }) },
  { rx: /Grade must be a number/i, code: "grade_invalid" },
  { rx: /has no rubric/i, code: "no_rubric" },
  { rx: /not enrolled in this course/i, code: "not_enrolled" },
  { rx: /not in this course's school|not found in your school|not found/i, code: "not_found" },
  { rx: /changed while you were working/i, code: "changed" },
  { rx: /do not teach this course|You do not own this course/i, code: "forbidden" },
  { rx: /Could not (delete|remove)|Failed to/i, code: "error" },
];

/** A single route's answer → one bulk result. */
function fromInvoke(id: string, r: InvokeResult, detail?: Record<string, unknown>): ItemResult {
  if (r.status < 300) return { id, outcome: "done", ...(detail ? { detail } : {}) };
  const body = r.body ?? {};
  const msg = typeof body.error === "string" ? body.error : "";
  const known = typeof body.code === "string" ? null : REASON_CODES.map((x) => ({ x, m: msg.match(x.rx) })).find((y) => y.m);
  if (known) {
    return {
      id,
      outcome: r.status >= 500 ? "failed" : "skipped",
      code: known.x.code,
      error: safeError(msg),
      ...(known.x.params ? { params: known.x.params(known.m!) } : {}),
    };
  }
  const code =
    typeof body.code === "string"
      ? body.code
      : r.status === 404
        ? "not_found"
        : r.status === 403
          ? "forbidden"
          : r.status === 409
            ? "conflict"
            : r.status >= 500
              ? "error"
              : "invalid";
  return { id, outcome: r.status >= 500 ? "failed" : "skipped", code, error: safeError(body.error) };
}

const skip = (id: string, code: string, error: string): ItemResult => ({ id, outcome: "skipped", code, error });

/** ids[] → unique, well-formed, within the cap; or an error message. */
function readIds(raw: unknown, max: number): { ok: true; ids: string[] } | { ok: false; status: number; error: string; code: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, status: 400, error: "ids must be a non-empty array", code: "no_ids" };
  const ids = Array.from(new Set(raw.map((v) => (typeof v === "string" ? v.trim() : ""))));
  if (ids.some((id) => !ID_RX.test(id))) return { ok: false, status: 400, error: "Every id must be a valid id", code: "bad_id" };
  if (ids.length > max) return { ok: false, status: 400, error: `At most ${max} items per request. Split the selection into smaller batches.`, code: "too_many" };
  return { ok: true, ids };
}

const isAdmin = (req: AuthenticatedRequest) => req.userRole === "admin" || req.userRole === "super_admin";
const isStaffTeacher = (req: AuthenticatedRequest) => isAdmin(req) || req.userRole === "teacher";

// One bulk run per person and action at a time: a second click (or tab)
// while the first is still working is refused instead of racing it.
const running = new Set<string>();

type ParamError = string | { code: string; error: string };

interface BulkSpec {
  action: string;
  max?: number;
  /** Who may call it; schoolId is always required on top. */
  allow: (req: AuthenticatedRequest) => boolean;
  idsField?: string;
  /** Validate the parameters once; return an error message (or a code with one) to refuse the whole request. */
  params?: (req: AuthenticatedRequest) => Promise<ParamError | null> | ParamError | null;
  /** Per-id pre-check scoped to the caller's school: a result means "don't run". */
  scope: (req: AuthenticatedRequest, ids: string[]) => Promise<Map<string, ItemResult | null>>;
  run: (req: AuthenticatedRequest, id: string) => Promise<ItemResult>;
  auditParams?: (req: AuthenticatedRequest) => Record<string, unknown>;
}

function bulkRoute(path: string, spec: BulkSpec) {
  router.post(path, requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    if (!spec.allow(req)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (!req.schoolId) {
      res.status(403).json({ error: "Not associated with a school" });
      return;
    }
    const read = readIds((req.body ?? {})[spec.idsField ?? "ids"], spec.max ?? DEFAULT_MAX);
    if (!read.ok) {
      res.status(read.status).json({ error: read.error, code: read.code });
      return;
    }
    const paramError = spec.params ? await spec.params(req) : null;
    if (paramError) {
      if (typeof paramError === "string") res.status(400).json({ error: paramError, code: "invalid" });
      else res.status(409).json(paramError);
      return;
    }
    const lockKey = `${req.userId}:${spec.action}`;
    if (running.has(lockKey)) {
      res.status(409).json({ error: "This bulk action is already running. Wait for it to finish.", code: "busy" });
      return;
    }
    running.add(lockKey);
    try {
      // Database ids are uuids. A malformed id among them makes PostgREST
      // reject the whole in() list (read as "no rows"), which reported every
      // item of the batch as not found; such ids are left out of the lookup
      // (and so come back not_found on their own).
      const lookupIds = read.ids.some((id) => UUID_RX.test(id)) ? read.ids.filter((id) => UUID_RX.test(id)) : read.ids;
      const scoped = await spec.scope(req, lookupIds);
      const results: ItemResult[] = [];
      // Sequential on purpose: items can send email or run heavy SQL
      // (purge_user), and order makes the report predictable.
      for (const id of read.ids) {
        const pre = scoped.has(id) ? scoped.get(id) : skip(id, "not_found", "Not found, or not in your school");
        if (pre) {
          results.push(pre);
          continue;
        }
        try {
          results.push(await spec.run(req, id));
        } catch (err) {
          req.log?.warn?.({ err: (err as Error)?.message, action: spec.action }, "bulk item failed");
          results.push({ id, outcome: "failed", code: "error", error: "Something went wrong with this item." });
        }
      }
      const count = (o: Outcome) => results.filter((r) => r.outcome === o).length;
      const summary = { total: results.length, succeeded: count("done"), skipped: count("skipped"), failed: count("failed") };
      logPlatformAction({
        action: `bulk.${spec.action}`,
        performedBy: req.userId,
        targetType: "bulk",
        targetName: `${summary.succeeded} of ${summary.total}`,
        metadata: {
          schoolId: req.schoolId,
          ...summary,
          ...(spec.auditParams ? spec.auditParams(req) : {}),
          doneIds: results.filter((r) => r.outcome === "done").map((r) => r.id),
          notDone: results.filter((r) => r.outcome !== "done").map((r) => ({ id: r.id, code: r.code })),
        },
      });
      res.json({ action: spec.action, ...summary, results });
    } catch (err) {
      req.log?.error?.({ err: (err as Error)?.message, action: spec.action }, "bulk action failed");
      res.status(500).json({ error: "The bulk action could not be completed. Nothing more was changed." });
    } finally {
      running.delete(lockKey);
    }
  });
}

/** Rows of `table` with these ids in the caller's school, by id. */
async function inSchool<T extends Record<string, unknown>>(
  table: string,
  columns: string,
  ids: string[],
  schoolId: string
): Promise<Map<string, T>> {
  const { data, error } = await supabaseAdmin.from(table).select(columns).in("id", ids).eq("school_id", schoolId);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as unknown as T[]).map((r) => [r.id as string, r]));
}

/**
 * The members of the caller's school among these ids, with their role HERE
 * (someone working in another of their schools right now is still this
 * school's member, as in GET /users).
 */
async function peopleInSchool(ids: string[], schoolId: string, as: SchoolRole[] = []): Promise<Map<string, { id: string; role: string }>> {
  const roles = await schoolRolesOf(ids, schoolId, as);
  return new Map([...roles].map(([id, role]) => [id, { id, role }]));
}

const body = (req: AuthenticatedRequest) => (req.body ?? {}) as Record<string, unknown>;

// ─── Users ───────────────────────────────────────────────────────────────────

// Roles a bulk change may set. Granting admin, or changing an admin's role,
// stays a one-at-a-time decision in the table.
const BULK_ROLES = ["student", "teacher", "staff"];
const userRoleHandlers = lazyRoute(() => usersRouter, "patch", "/users/:id/role");
bulkRoute("/bulk/users/role", {
  action: "users.role",
  allow: isAdmin,
  params: (req) => (BULK_ROLES.includes(String(body(req).role)) ? null : `role must be one of ${BULK_ROLES.join(", ")}`),
  auditParams: (req) => ({ role: body(req).role }),
  async scope(req, ids) {
    const [rows, held] = await Promise.all([peopleInSchool(ids, req.schoolId!), rolesHeldInBy(ids, req.schoolId)]);
    const role = String(body(req).role);
    const out = new Map<string, ItemResult | null>();
    for (const [id, p] of rows) {
      if (id === req.userId) out.set(id, skip(id, "self", "You can't change your own role"));
      else if (p.role === "admin" || p.role === "super_admin") out.set(id, skip(id, "is_admin", "Change an admin's role one at a time"));
      // One new role would take the others away: theirs are changed one person at a time.
      else if ((held.get(id)?.length ?? 0) > 1) out.set(id, skip(id, "several_roles", SEVERAL_ROLES.error));
      else if (p.role === "parent") out.set(id, skip(id, "is_parent", "A parent account can't be given a staff or student role"));
      else if (p.role === role) out.set(id, skip(id, "already", "Already has this role"));
      else out.set(id, null);
    }
    return out;
  },
  run: async (req, id) => fromInvoke(id, await invokeRoute(userRoleHandlers(), req, { params: { id }, body: { role: body(req).role } })),
});

const DELETABLE = new Set(["student", "teacher", "parent", "staff"]);
const deleteUserHandlers = lazyRoute(() => usersRouter, "delete", "/users/:id");
bulkRoute("/bulk/users/delete", {
  action: "users.delete",
  max: 100,
  allow: isAdmin,
  // The client makes the admin type how many people they are deleting; the
  // count must match what was sent, so a stray call can't purge a list.
  params: (req) => {
    const n = Array.isArray(body(req).ids) ? new Set(body(req).ids as unknown[]).size : 0;
    return Number(body(req).confirmCount) === n ? null : "confirmCount must equal the number of people selected";
  },
  async scope(req, ids) {
    const rows = await peopleInSchool(ids, req.schoolId!);
    const out = new Map<string, ItemResult | null>();
    for (const [id, p] of rows) {
      if (id === req.userId) out.set(id, skip(id, "self", "You can't delete your own account here"));
      else if (!DELETABLE.has(String(p.role))) out.set(id, skip(id, "is_admin", "Admins can't be deleted here. Change their role first."));
      else out.set(id, null);
    }
    return out;
  },
  run: async (req, id) => {
    const r = await invokeRoute(deleteUserHandlers(), req, { params: { id } });
    return fromInvoke(id, r, r.status < 300 && r.body?.removedFromSchoolOnly ? { removedFromSchoolOnly: true } : undefined);
  },
});

const programEnrollHandlers = lazyRoute(() => programsRouter, "post", "/programs/:id/enroll-student");
bulkRoute("/bulk/users/program", {
  action: "users.program",
  allow: isAdmin,
  async params(req) {
    const programId = body(req).programId;
    if (typeof programId !== "string" || !ID_RX.test(programId)) return "programId is required";
    const data = must(await supabaseAdmin.from("programs").select("id, is_active").eq("id", programId).eq("school_id", req.schoolId!).maybeSingle());
    return !data ? "Program not found" : data.is_active === false ? PROGRAM_CLOSED.enroll : null;
  },
  auditParams: (req) => ({ programId: body(req).programId }),
  async scope(req, ids) {
    const programId = String(body(req).programId);
    const rows = await peopleInSchool(ids, req.schoolId!, ["student"]);
    const courses = must(await supabaseAdmin.from("courses").select("id").eq("program_id", programId).eq("school_id", req.schoolId!));
    const courseIds = (courses ?? []).map((c) => c.id as string);
    const enrolled = new Map<string, number>();
    if (courseIds.length) {
      const rowsEnr = must(await supabaseAdmin
        .from("course_enrollments")
        .select("student_id, course_id")
        .in("course_id", courseIds)
        .in("student_id", ids)
        .eq("status", "active"));
      for (const e of rowsEnr ?? []) enrolled.set(e.student_id as string, (enrolled.get(e.student_id as string) ?? 0) + 1);
    }
    const out = new Map<string, ItemResult | null>();
    for (const [id, p] of rows) {
      if (p.role !== "student") out.set(id, skip(id, "not_student", "Only students can be added to a program"));
      else if (courseIds.length > 0 && (enrolled.get(id) ?? 0) >= courseIds.length) out.set(id, skip(id, "already", "Already in every course of this program"));
      else out.set(id, null);
    }
    return out;
  },
  run: async (req, id) =>
    fromInvoke(id, await invokeRoute(programEnrollHandlers(), req, { params: { id: String(body(req).programId) }, body: { studentId: id } })),
});

const courseEnrollHandlers = lazyRoute(() => coursesRouter, "post", "/courses/:id/enroll");
bulkRoute("/bulk/users/course", {
  action: "users.course",
  allow: isAdmin,
  async params(req) {
    const courseId = body(req).courseId;
    if (typeof courseId !== "string" || !ID_RX.test(courseId)) return "courseId is required";
    const data = must(await supabaseAdmin.from("courses").select("id").eq("id", courseId).eq("school_id", req.schoolId!).maybeSingle());
    return !data ? "Course not found" : (await anyClosed({ courseIds: [courseId] })) ? PROGRAM_CLOSED.enroll : null;
  },
  auditParams: (req) => ({ courseId: body(req).courseId }),
  async scope(req, ids) {
    const courseId = String(body(req).courseId);
    const rows = await peopleInSchool(ids, req.schoolId!, ["student"]);
    const enr = must(await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", courseId)
      .in("student_id", ids)
      .eq("status", "active"));
    const already = new Set((enr ?? []).map((e) => e.student_id as string));
    const out = new Map<string, ItemResult | null>();
    for (const [id, p] of rows) {
      if (p.role !== "student") out.set(id, skip(id, "not_student", "Only students can be enrolled in a course"));
      else if (already.has(id)) out.set(id, skip(id, "already", "Already enrolled in this course"));
      else out.set(id, null);
    }
    return out;
  },
  run: async (req, id) =>
    fromInvoke(id, await invokeRoute(courseEnrollHandlers(), req, { params: { id: String(body(req).courseId) }, body: { studentId: id } })),
});

// ─── Invitations ─────────────────────────────────────────────────────────────

const archiveInviteHandlers = lazyRoute(() => invitationsRouter, "patch", "/invitations/:id/archive");
bulkRoute("/bulk/invitations/archive", {
  action: "invitations.archive",
  allow: isAdmin,
  params: (req) => (typeof body(req).archived === "boolean" ? null : "archived (true or false) is required"),
  auditParams: (req) => ({ archived: body(req).archived }),
  async scope(req, ids) {
    const rows = await inSchool<{ id: string; archived: boolean | null }>("invitations", "id, archived", ids, req.schoolId!);
    const want = body(req).archived === true;
    const out = new Map<string, ItemResult | null>();
    for (const [id, inv] of rows) out.set(id, !!inv.archived === want ? skip(id, "already", want ? "Already archived" : "Not archived") : null);
    return out;
  },
  run: async (req, id) =>
    fromInvoke(id, await invokeRoute(archiveInviteHandlers(), req, { params: { id }, body: { archived: body(req).archived === true } })),
});

const deleteInviteHandlers = lazyRoute(() => invitationsRouter, "delete", "/invitations/:id");
bulkRoute("/bulk/invitations/delete", {
  action: "invitations.delete",
  allow: isAdmin,
  async scope(req, ids) {
    const rows = await inSchool<{ id: string }>("invitations", "id", ids, req.schoolId!);
    return new Map(Array.from(rows.keys(), (id) => [id, null]));
  },
  run: async (req, id) => fromInvoke(id, await invokeRoute(deleteInviteHandlers(), req, { params: { id } })),
});

// Held invitations from a students import ("send later"), or a resend.
const sendInviteHandlers = lazyRoute(() => invitationsRouter, "post", "/invitations/:id/send");
bulkRoute("/bulk/invitations/send", {
  action: "invitations.send",
  max: 200,
  allow: isAdmin,
  async scope(req, ids) {
    const rows = await inSchool<{ id: string; status: string | null }>("invitations", "id, status", ids, req.schoolId!);
    const out = new Map<string, ItemResult | null>();
    for (const [id, inv] of rows) out.set(id, inv.status === "accepted" ? skip(id, "already_accepted", "Already accepted") : null);
    return out;
  },
  run: async (req, id) => fromInvoke(id, await invokeRoute(sendInviteHandlers(), req, { params: { id } })),
});

// ─── Admissions ──────────────────────────────────────────────────────────────

const BULK_APP_STATUSES = ["received", "under_review", "finalizing", "approved", "rejected"];
const appStatusHandlers = lazyRoute(() => applicationsRouter, "patch", "/applications/:id/status");
function appStatusMax(req: AuthenticatedRequest) {
  // Each approval enrols, bills and emails: a smaller batch per request.
  return body(req).status === "approved" ? 100 : DEFAULT_MAX;
}
bulkRoute("/bulk/applications/status", {
  action: "applications.status",
  allow: isAdmin,
  params: (req) => {
    const b = body(req);
    if (!BULK_APP_STATUSES.includes(String(b.status))) return `status must be one of ${BULK_APP_STATUSES.join(", ")}`;
    if (b.rejectionReason !== undefined && (typeof b.rejectionReason !== "string" || b.rejectionReason.length > 1000)) return "rejectionReason must be text of at most 1,000 characters";
    if (Array.isArray(b.ids) && b.ids.length > appStatusMax(req)) return `At most ${appStatusMax(req)} approvals per request`;
    return null;
  },
  auditParams: (req) => ({ status: body(req).status }),
  async scope(req, ids) {
    const rows = await inSchool<{ id: string; status: string }>("student_applications", "id, status", ids, req.schoolId!);
    const status = String(body(req).status);
    const out = new Map<string, ItemResult | null>();
    for (const [id, a] of rows) {
      if (a.status === status) out.set(id, skip(id, "already", "Already has this status"));
      else if (a.status === "approved") out.set(id, skip(id, "already_approved", "Already approved: the student is enrolled. Manage them from Users."));
      else out.set(id, null);
    }
    return out;
  },
  run: async (req, id) => {
    const b = body(req);
    const r = await invokeRoute(appStatusHandlers(), req, {
      params: { id },
      body: {
        status: b.status,
        ...(b.status === "rejected" && typeof b.rejectionReason === "string" && b.rejectionReason.trim() ? { rejectionReason: b.rejectionReason.trim() } : {}),
      },
    });
    const email = (r.body?.congratsEmail as { status?: string } | null | undefined)?.status;
    return fromInvoke(id, r, r.status < 300 && email ? { email } : undefined);
  },
});

// ─── Courses ─────────────────────────────────────────────────────────────────

const updateCourseHandlers = lazyRoute(() => coursesRouter, "patch", "/courses/:id");
bulkRoute("/bulk/courses/update", {
  action: "courses.update",
  allow: isAdmin,
  async params(req) {
    const b = body(req);
    const hasTeacher = b.teacherId !== undefined;
    const hasPublish = b.isPublished !== undefined;
    if (hasTeacher === hasPublish) return "Send exactly one of teacherId or isPublished";
    if (hasPublish && typeof b.isPublished !== "boolean") return "isPublished must be true or false";
    if (hasTeacher) {
      if (typeof b.teacherId !== "string" || !ID_RX.test(b.teacherId)) return "teacherId is required";
      // A teacher of this school by membership: one working in another of
      // their schools right now is still a teacher here.
      let roleHere: string | null = null;
      try {
        roleHere = await schoolRoleOf(b.teacherId, req.schoolId, ["teacher"]);
      } catch {
        return "Could not check the teacher right now. Please try again.";
      }
      if (roleHere !== "teacher") return "Teacher not found in your school";
    }
    return null;
  },
  auditParams: (req) => ({ teacherId: body(req).teacherId, isPublished: body(req).isPublished }),
  async scope(req, ids) {
    const rows = await inSchool<{ id: string; teacher_id: string | null; is_published: boolean | null }>(
      "courses",
      "id, teacher_id, is_published",
      ids,
      req.schoolId!
    );
    const b = body(req);
    const out = new Map<string, ItemResult | null>();
    for (const [id, c] of rows) {
      const same = b.teacherId !== undefined ? c.teacher_id === b.teacherId : !!c.is_published === b.isPublished;
      out.set(id, same ? skip(id, "already", "Nothing to change") : null);
    }
    return out;
  },
  run: async (req, id) => {
    const b = body(req);
    const patch = b.teacherId !== undefined ? { teacherId: b.teacherId } : { isPublished: b.isPublished };
    return fromInvoke(id, await invokeRoute(updateCourseHandlers(), req, { params: { id }, body: patch }));
  },
});

// ─── Grading ─────────────────────────────────────────────────────────────────

const gradeHandlers = lazyRoute(() => submissionsRouter, "patch", "/submissions/:id/grade");
bulkRoute("/bulk/submissions/grade", {
  action: "submissions.grade",
  allow: isStaffTeacher,
  params: (req) => {
    const b = body(req);
    if (typeof b.grade !== "number" || !Number.isFinite(b.grade) || b.grade < 0) return "grade must be a number of at least 0";
    if (b.feedback !== undefined && b.feedback !== null && (typeof b.feedback !== "string" || b.feedback.length > 5000)) return "feedback must be text of at most 5,000 characters";
    return null;
  },
  auditParams: (req) => ({ grade: body(req).grade, withFeedback: typeof body(req).feedback === "string" && !!body(req).feedback, erasesRubricScores: body(req).eraseRubricScores === true }),
  async scope(req, ids) {
    // Plain selects, no embedded relations: submissions → assignments → courses.
    const { data: subs, error } = await supabaseAdmin.from("submissions").select("*").in("id", ids);
    if (error) throw new Error(error.message);
    const assignmentIds = Array.from(new Set((subs ?? []).map((s) => s.assignment_id as string).filter(Boolean)));
    const { data: assignments, error: aErr } = assignmentIds.length
      ? await supabaseAdmin.from("assignments").select("id, course_id").in("id", assignmentIds)
      : { data: [] as { id: string; course_id: string }[], error: null };
    if (aErr) throw new Error(aErr.message);
    const courseIds = Array.from(new Set((assignments ?? []).map((a) => a.course_id as string).filter(Boolean)));
    const { data: courses, error: cErr } = courseIds.length
      ? await supabaseAdmin.from("courses").select("id, school_id, teacher_id").in("id", courseIds).eq("school_id", req.schoolId!)
      : { data: [] as { id: string; school_id: string; teacher_id: string }[], error: null };
    if (cErr) throw new Error(cErr.message);
    const courseById = new Map((courses ?? []).map((c) => [c.id as string, c]));
    const courseOfAssignment = new Map((assignments ?? []).map((a) => [a.id as string, a.course_id as string]));
    const b = body(req);
    const feedback = typeof b.feedback === "string" && b.feedback.trim() ? b.feedback.trim() : undefined;
    const now = await studentsNow(req.userRole, courseIds);
    const out = new Map<string, ItemResult | null>();
    for (const s of subs ?? []) {
      const id = s.id as string;
      const course = courseById.get(courseOfAssignment.get(s.assignment_id as string) ?? "");
      if (!course) continue; // another school's submission: reported as not found
      if (req.userRole === "teacher" && course.teacher_id !== req.userId) {
        out.set(id, skip(id, "forbidden", "You do not teach this course"));
        continue;
      }
      if (!now(course.id, s.student_id)) {
        out.set(id, skip(id, "student_left", STUDENT_LEFT.error));
        continue;
      }
      const current = (s.raw_grade ?? s.grade) as number | null | undefined;
      const sameFeedback = feedback === undefined || (s.feedback ?? "") === feedback;
      if (s.status === "graded" && current !== null && current !== undefined && Number(current) === b.grade && sameFeedback) {
        out.set(id, skip(id, "already", "Already has this grade"));
        continue;
      }
      // Marked with a rubric: left alone unless the teacher said to erase it.
      if (hasRubricScores(s) && Number(current) !== b.grade && b.eraseRubricScores !== true) {
        out.set(id, skip(id, RUBRIC_SCORES_ERASED.code, RUBRIC_SCORES_ERASED.error));
        continue;
      }
      out.set(id, null);
    }
    return out;
  },
  run: async (req, id) => {
    const b = body(req);
    const feedback = typeof b.feedback === "string" && b.feedback.trim() ? b.feedback.trim() : undefined;
    return fromInvoke(id, await invokeRoute(gradeHandlers(), req, { params: { id }, body: { grade: b.grade, eraseRubricScores: b.eraseRubricScores === true, ...(feedback !== undefined ? { feedback } : {}) } }));
  },
});

// ─── Extensions ──────────────────────────────────────────────────────────────

const extensionHandlers = lazyRoute(() => lateWorkRouter, "put", "/assignments/:id/extensions/:studentId");
bulkRoute("/bulk/assignments/:id/extensions", {
  action: "assignments.extensions",
  allow: isStaffTeacher,
  idsField: "studentIds",
  async params(req) {
    const b = body(req);
    if (typeof b.extendedDueAt !== "string" || Number.isNaN(Date.parse(b.extendedDueAt))) return "extendedDueAt must be a valid date";
    if (b.reason !== undefined && b.reason !== null && (typeof b.reason !== "string" || b.reason.length > 500)) return "reason must be text of at most 500 characters";
    return null;
  },
  auditParams: (req) => ({ assignmentId: req.params.id, extendedDueAt: body(req).extendedDueAt, waivePenalty: body(req).waivePenalty === true }),
  async scope(req, ids) {
    // The handler checks the caller manages this assignment and that each
    // student is enrolled; here only the course roster is used to skip
    // non-members and extensions that already say the same thing.
    const assignmentId = String(req.params.id ?? "");
    const assignment = must(await supabaseAdmin.from("assignments").select("id, course_id").eq("id", assignmentId).maybeSingle());
    const out = new Map<string, ItemResult | null>();
    if (!assignment) return out;
    const course = must(await supabaseAdmin
      .from("courses")
      .select("id, teacher_id")
      .eq("id", assignment.course_id as string)
      .eq("school_id", req.schoolId!)
      .maybeSingle());
    if (!course) return out;
    if (req.userRole === "teacher" && course.teacher_id !== req.userId) return out;
    const enr = must(await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", course.id as string)
      .in("student_id", ids)
      .eq("status", "active"));
    const existing = must(await supabaseAdmin
      .from("assignment_extensions")
      .select("student_id, extended_due_at, waive_penalty")
      .eq("assignment_id", assignmentId)
      .in("student_id", ids));
    const extBy = new Map((existing ?? []).map((e) => [e.student_id as string, e]));
    const b = body(req);
    const want = new Date(String(b.extendedDueAt)).getTime();
    for (const e of enr ?? []) {
      const id = e.student_id as string;
      const ext = extBy.get(id);
      if (ext && new Date(ext.extended_due_at as string).getTime() === want && !!ext.waive_penalty === (b.waivePenalty === true)) {
        out.set(id, skip(id, "already", "Already has this extension"));
      } else out.set(id, null);
    }
    return out;
  },
  run: async (req, id) => {
    const b = body(req);
    return fromInvoke(
      id,
      await invokeRoute(extensionHandlers(), req, {
        params: { id: String(req.params.id ?? ""), studentId: id },
        body: { extendedDueAt: b.extendedDueAt, waivePenalty: b.waivePenalty === true, reason: typeof b.reason === "string" ? b.reason : null },
      })
    );
  },
});

export default router;
