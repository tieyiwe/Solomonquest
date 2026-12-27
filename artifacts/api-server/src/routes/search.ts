import { studentsNow } from "../lib/courseLeavers";
import { Router, type IRouter } from "express";
import { featuresFor } from "../lib/roleFeatures";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { availableFromOf, isNotOpenYet } from "../lib/availability";
import { memberNumbersIn, usersWithMemberNumberLike } from "../lib/memberNumbers";

const router: IRouter = Router();

const USER_LIMIT = 8;
const COURSE_LIMIT = 8;
const SUBMISSION_LIMIT = 8;
/** Assignments, quizzes, programs, applications, announcements: a few each. */
const GROUP_LIMIT = 5;

// Candidate pool size fetched before in-memory filtering for submissions
// (see note below on why that search can't be done as a single PostgREST
// .or() filter across a joined table).
const SUBMISSION_CANDIDATE_LIMIT = 200;

// PostgREST's .or() filter string treats ',', '(', ')', and '.' as syntax
// (condition separators / grouping / operator delimiters) — stripping only
// quotes would leave those free for a search value to inject extra OR
// conditions or alter filter grouping. Strip anything that isn't a normal
// search character. Mirrors users.ts's GET /users/search sanitization —
// keep both in sync if this rule ever changes.
function sanitizeForOrFilter(raw: string): string {
  return raw.replace(/[^\p{L}\p{N}\s@._-]/gu, "").slice(0, 100);
}

interface UserResult {
  type: "user";
  id: string;
  title: string;
  subtitle: string;
  role: string;
}

interface CourseResult {
  type: "course";
  id: string;
  /** Same as id: lets the deleted-program gate scrub a course in the bin. */
  courseId: string;
  title: string;
  subtitle: string;
}

/** An assignment or quiz. Before its start date a student gets the title and opening time only. */
interface WorkResult {
  type: "assignment" | "quiz";
  id: string;
  title: string;
  courseId: string;
  courseTitle: string;
  dueDate: string | null;
  opensAt: string | null;
}

interface ProgramResult {
  type: "program";
  id: string;
  title: string;
  subtitle: string;
}

interface ApplicationResult {
  type: "application";
  id: string;
  title: string;
  status: string;
  programName: string | null;
}

interface AnnouncementResult {
  type: "announcement";
  id: string;
  title: string;
  courseId: string | null;
}

const isStaffRole = (role?: string) => role === "admin" || role === "super_admin" || role === "teacher";
const isAdminRole = (role?: string) => role === "admin" || role === "super_admin";
/** Students and staff-role users learn through enrollments (see assignments.ts isStudentViewer). */
const isLearner = (role?: string) => role === "student" || role === "staff";

/**
 * Courses of the school that belong to a program in Deleted programs. The
 * deleted-program gate scrubs these from every response too, but its index
 * is cached per instance; search filters them itself so a just-deleted
 * program never shows up here.
 */
async function deletedProgramCourseIds(schoolId: string): Promise<Set<string>> {
  const { data: gone, error } = await supabaseAdmin.from("programs").select("id").eq("school_id", schoolId).not("deleted_at", "is", null);
  const ids = error ? [] : (gone ?? []).map((p) => p.id as string);
  if (!ids.length) return new Set();
  const { data: courses } = await supabaseAdmin.from("courses").select("id").in("program_id", ids);
  return new Set((courses ?? []).map((c) => c.id as string));
}

/** Courses of the caller's school that the caller actively takes. */
async function enrolledCourseIds(req: AuthenticatedRequest): Promise<string[]> {
  const { data: enr } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("student_id", req.userId ?? "")
    .eq("status", "active");
  const ids = (enr ?? []).map((e) => e.course_id as string).filter(Boolean);
  if (!ids.length || !req.schoolId) return [];
  const { data: inSchool } = await supabaseAdmin.from("courses").select("id").eq("school_id", req.schoolId).in("id", ids);
  return (inSchool ?? []).map((c) => c.id as string);
}

/**
 * Courses whose assignments/quizzes the caller may search, mirroring
 * courseViewAccess (assignments.ts) and assertCourseAccess (quizzes.ts):
 * admins every course of their school (drafts too), teachers their own
 * courses (drafts too), students/staff their active enrollments (published
 * only). Parents and anyone without a school: nothing.
 */
async function workScope(req: AuthenticatedRequest): Promise<{ courses: Map<string, string>; drafts: boolean } | null> {
  if (!req.schoolId) return null;
  let q = supabaseAdmin.from("courses").select("id, title").eq("school_id", req.schoolId);
  let drafts = false;
  if (isAdminRole(req.userRole)) drafts = true;
  else if (req.userRole === "teacher") {
    q = q.eq("teacher_id", req.userId ?? "");
    drafts = true;
  } else if (isLearner(req.userRole)) {
    const ids = await enrolledCourseIds(req);
    if (!ids.length) return null;
    q = q.in("id", ids);
  } else return null;
  const [{ data }, hidden] = await Promise.all([q.limit(1000), deletedProgramCourseIds(req.schoolId)]);
  const courses = new Map((data ?? []).filter((c) => !hidden.has(c.id as string)).map((c) => [c.id as string, (c.title as string) ?? ""]));
  return courses.size ? { courses, drafts } : null;
}

async function searchWork(req: AuthenticatedRequest, q: string, table: "assignments" | "quizzes"): Promise<WorkResult[]> {
  const scope = await workScope(req);
  if (!scope) return [];
  // select("*"): tolerates a database without the start-date columns.
  let query = supabaseAdmin
    .from(table)
    .select("*")
    .in("course_id", Array.from(scope.courses.keys()))
    .ilike("title", `%${q}%`);
  if (!scope.drafts) query = query.eq("is_published", true);
  const { data, error } = await query.order("due_date", { ascending: true, nullsFirst: false }).limit(GROUP_LIMIT);
  if (error || !data) return [];
  return data.map((row: Record<string, unknown>) => {
    const notOpen = !scope.drafts && isNotOpenYet(row);
    return {
      type: table === "assignments" ? ("assignment" as const) : ("quiz" as const),
      id: row.id as string,
      title: (row.title as string) ?? "",
      courseId: row.course_id as string,
      courseTitle: scope.courses.get(row.course_id as string) ?? "",
      dueDate: (row.due_date as string | null) ?? null,
      // Students before the start: the title and when it opens, nothing else.
      opensAt: notOpen ? availableFromOf(row) : null,
    };
  });
}

/** Programs of the admin's school (not those in Deleted programs). */
async function searchPrograms(req: AuthenticatedRequest, q: string): Promise<ProgramResult[]> {
  if (!isAdminRole(req.userRole) || !req.schoolId) return [];
  const { data, error } = await supabaseAdmin
    .from("programs")
    .select("id, name, code, deleted_at")
    .eq("school_id", req.schoolId)
    .is("deleted_at", null)
    .or(`name.ilike.%${q}%,code.ilike.%${q}%`)
    .order("name")
    .order("id")
    .limit(GROUP_LIMIT);
  if (error || !data) return [];
  return data.map((p) => ({ type: "program" as const, id: p.id as string, title: (p.name as string) ?? "", subtitle: (p.code as string | null) ?? "" }));
}

/** Applications to the admin's school, by applicant name or email. */
async function searchApplications(req: AuthenticatedRequest, q: string): Promise<ApplicationResult[]> {
  if (!isAdminRole(req.userRole) || !req.schoolId) return [];
  // Asked from this school's applications: matching people platform-wide first
  // (at most 50 of them) let other schools' namesakes push out our applicant.
  const mine = (cols: string) => supabaseAdmin.from("student_applications").select(cols).eq("school_id", req.schoolId as string);
  const base = "id, status, program_name_snapshot, created_at";
  const [withAccount, guests] = await Promise.all([
    mine(`${base}, applicant:profiles!student_applications_applicant_id_fkey!inner(first_name, last_name, email)`)
      .or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,email.ilike.%${q}%`, { referencedTable: "applicant" })
      .order("created_at", { ascending: false })
      .limit(GROUP_LIMIT),
    // Applied without an account (apply-first-join.sql): their name and e-mail are on the application.
    mine(`${base}, first_name:applicant_first_name, last_name:applicant_last_name, email:applicant_email`)
      .is("applicant_id", null)
      .or(`applicant_first_name.ilike.%${q}%,applicant_last_name.ilike.%${q}%,applicant_email.ilike.%${q}%`)
      .order("created_at", { ascending: false })
      .limit(GROUP_LIMIT),
  ]);
  type Row = Record<string, string | null> & { applicant?: Record<string, string | null> };
  const rows = [withAccount, guests].flatMap((r) => (r.error || !r.data ? [] : (r.data as unknown as Row[])));
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return rows.slice(0, GROUP_LIMIT).map((a) => {
    const who = a.applicant ?? a;
    return {
      type: "application" as const,
      id: a.id as string,
      title: [who.first_name, who.last_name].filter(Boolean).join(" ") || who.email || "",
      status: a.status ?? "",
      programName: a.program_name_snapshot ?? null,
    };
  });
}

/** Announcements the caller can read (same rules as GET /announcements). */
async function searchAnnouncements(req: AuthenticatedRequest, q: string): Promise<AnnouncementResult[]> {
  if (!req.schoolId || req.userRole === "parent") return [];
  let query = supabaseAdmin
    .from("announcements")
    .select("id, title, course_id")
    .eq("school_id", req.schoolId)
    .ilike("title", `%${q}%`);
  if (!isStaffRole(req.userRole)) {
    const ids = await enrolledCourseIds(req);
    query = ids.length ? query.or(`course_id.is.null,course_id.in.(${ids.join(",")})`) : query.is("course_id", null);
  }
  const [{ data, error }, hidden] = await Promise.all([query.order("created_at", { ascending: false }).limit(GROUP_LIMIT), deletedProgramCourseIds(req.schoolId)]);
  if (error || !data) return [];
  return data.filter((a) => !a.course_id || !hidden.has(a.course_id as string)).map((a) => ({ type: "announcement" as const, id: a.id as string, title: (a.title as string) ?? "", courseId: (a.course_id as string | null) ?? null }));
}

interface SubmissionResult {
  type: "submission";
  id: string;
  title: string;
  subtitle: string;
  assignmentId: string;
  courseId: string | null;
}

async function searchUsers(req: AuthenticatedRequest, q: string): Promise<UserResult[]> {
  // Mirrors GET /users's own role gate (admin/super_admin/teacher) — a
  // plain student or staff caller gets no user results from global search,
  // rather than granting them directory access they don't have anywhere
  // else in the app.
  if (req.userRole !== "admin" && req.userRole !== "super_admin" && req.userRole !== "teacher") {
    return [];
  }

  // A school's members (by membership, with their role HERE), or for a super
  // admin the whole platform. The ID shown is the person's member number in
  // the caller's school: never another school's.
  const schoolId = req.userRole === "super_admin" ? null : req.schoolId;
  if (req.userRole !== "super_admin" && !schoolId) return [];
  const cols = schoolId
    ? "id, first_name, last_name, internal_email, school_memberships!inner(role, school_id)"
    : "id, first_name, last_name, internal_email, role, school_id";
  const base = () => {
    let query = supabaseAdmin.from("profiles").select(cols);
    if (schoolId) query = query.eq("school_memberships.school_id", schoolId);
    if (req.userId) query = query.neq("id", req.userId);
    return query;
  };
  const { data, error } = await base()
    .or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,internal_email.ilike.%${q}%`)
    .order("last_name")
    .order("first_name")
    .order("id")
    .limit(USER_LIMIT);
  if (error || !data) return [];
  const rows = data as unknown as Record<string, unknown>[];
  if (schoolId) {
    const seen = new Set(rows.map((r) => r.id as string));
    const ids = (await usersWithMemberNumberLike(schoolId, q, USER_LIMIT)).filter((id) => !seen.has(id) && id !== req.userId);
    if (ids.length > 0) {
      const { data: more } = await base().in("id", ids);
      rows.push(...((more ?? []) as unknown as Record<string, unknown>[]));
    }
  }
  const shown = rows.slice(0, USER_LIMIT);
  const roleOf = (p: Record<string, unknown>): string => {
    if (!schoolId) return (p.role as string | null) ?? "";
    const m = Array.isArray(p.school_memberships) ? p.school_memberships[0] : p.school_memberships;
    return ((m as { role?: string } | undefined)?.role) ?? "";
  };
  const numbers = new Map<string, string>();
  if (schoolId) {
    for (const [k, v] of await memberNumbersIn(schoolId, shown.map((p) => p.id as string))) numbers.set(k, v);
  } else {
    const bySchool = new Map<string, string[]>();
    for (const p of shown) if (p.school_id) bySchool.set(p.school_id as string, [...(bySchool.get(p.school_id as string) ?? []), p.id as string]);
    for (const [sid, ids] of bySchool) for (const [k, v] of await memberNumbersIn(sid, ids)) numbers.set(k, v);
  }

  return shown.map((p) => {
    const number = numbers.get(p.id as string);
    return {
      type: "user" as const,
      id: p.id as string,
      title: [p.first_name, p.last_name].filter(Boolean).join(" ") || (p.internal_email as string) || "Unknown user",
      subtitle: `${roleOf(p)}${number ? ` · ${number}` : ""}`,
      role: roleOf(p),
    };
  });
}

async function searchCourses(req: AuthenticatedRequest, q: string): Promise<CourseResult[]> {
  // Staff see the school's courses (same scoping as GET /courses). Students
  // and staff-role learners see only the courses they're actively enrolled
  // in; parents have no course pages, so no course results.
  if (!req.schoolId) return [];
  let query = supabaseAdmin
    .from("courses")
    .select("id, title, code")
    .eq("school_id", req.schoolId)
    .or(`title.ilike.%${q}%,code.ilike.%${q}%`);
  if (isLearner(req.userRole)) {
    const ids = await enrolledCourseIds(req);
    if (!ids.length) return [];
    query = query.in("id", ids);
  } else if (!isStaffRole(req.userRole)) {
    return [];
  }
  const [{ data, error }, hidden] = await Promise.all([query.order("title").order("id").limit(COURSE_LIMIT), deletedProgramCourseIds(req.schoolId)]);

  if (error || !data) return [];

  return data.filter((c) => !hidden.has(c.id as string)).map((c) => ({
    type: "course" as const,
    id: c.id as string,
    courseId: c.id as string,
    title: c.title as string,
    subtitle: (c.code as string | null) ?? "",
  }));
}

async function searchSubmissions(req: AuthenticatedRequest, q: string): Promise<SubmissionResult[]> {
  // Submissions search can't be done as a single .or() filter string the
  // way users/courses are: the match needs to span a joined assignment
  // title or student name, and the *authorization* scope (which
  // assignment/course ids the caller may see) differs entirely by role.
  // So: first resolve the authorized assignment/student scope exactly the
  // way submissions.ts's own routes do, fetch a bounded candidate pool
  // within that scope, then filter by the search text in memory. This
  // trades a little extra row-fetching for never having to build a
  // cross-table filter string from user input.
  let assignmentIds: string[] | null = null; // null = no assignment-id restriction (student path uses student_id instead)
  let studentIdFilter: string | null = null;

  if (req.userRole === "student") {
    studentIdFilter = req.userId ?? "";
  } else if (req.userRole === "teacher") {
    // Their courses in the ACTIVE school only: a teacher of two schools
    // doesn't see the other school's work while working in this one.
    if (!req.schoolId) return [];
    const { data: courses } = await supabaseAdmin
      .from("courses")
      .select("id")
      .eq("teacher_id", req.userId ?? "")
      .eq("school_id", req.schoolId);
    const courseIds = (courses ?? []).map((c) => c.id as string);
    if (courseIds.length === 0) return [];
    const { data: assignments } = await supabaseAdmin
      .from("assignments")
      .select("id")
      .in("course_id", courseIds);
    assignmentIds = (assignments ?? []).map((a) => a.id as string);
    if (assignmentIds.length === 0) return [];
  } else if (req.userRole === "admin" || req.userRole === "super_admin") {
    let courseQuery = supabaseAdmin.from("courses").select("id");
    if (req.userRole !== "super_admin") {
      if (!req.schoolId) return [];
      courseQuery = courseQuery.eq("school_id", req.schoolId);
    }
    const { data: courses } = await courseQuery;
    const courseIds = (courses ?? []).map((c) => c.id as string);
    if (courseIds.length === 0) return [];
    const { data: assignments } = await supabaseAdmin
      .from("assignments")
      .select("id")
      .in("course_id", courseIds);
    assignmentIds = (assignments ?? []).map((a) => a.id as string);
    if (assignmentIds.length === 0) return [];
  } else {
    // staff/parent/unknown role — no submission-listing route exists for
    // them elsewhere in the app either, so no search results.
    return [];
  }

  let submissionsQuery = supabaseAdmin
    .from("submissions")
    .select("id, assignment_id, student_id, grade, status, assignments(id, title, course_id, courses(id, title, school_id))")
    .order("submitted_at", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(SUBMISSION_CANDIDATE_LIMIT);

  if (studentIdFilter !== null) {
    submissionsQuery = submissionsQuery.eq("student_id", studentIdFilter);
  } else if (assignmentIds) {
    submissionsQuery = submissionsQuery.in("assignment_id", assignmentIds);
  }

  const { data: rows, error } = await submissionsQuery;
  if (error || !rows) return [];

  const studentIds = Array.from(new Set(rows.map((r) => r.student_id as string).filter(Boolean)));
  const { data: profiles } = studentIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", studentIds)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };
  const nameById = new Map(
    (profiles ?? []).map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ")])
  );

  const needle = q.toLowerCase();
  // A teacher finds the work of the students who take the course now.
  const now = await studentsNow(req.userRole, rows.map((r) => (r.assignments as unknown as { course_id?: string } | null)?.course_id ?? ""));

  const matches: SubmissionResult[] = [];
  for (const row of rows) {
    type CourseRel = { id: string; title: string; school_id?: string | null };
    const assignment = row.assignments as unknown as { id: string; title: string; course_id: string; courses: CourseRel | CourseRel[] | null } | null;
    if (!now(assignment?.course_id, row.student_id)) continue;
    const assignmentTitle = assignment?.title ?? "";
    const studentName = row.student_id ? nameById.get(row.student_id as string) ?? "" : "";
    const courseRel = Array.isArray(assignment?.courses) ? assignment?.courses[0] : assignment?.courses;
    const courseTitle = courseRel?.title ?? "";
    // A student of two schools sees only the active school's submissions.
    if (req.userRole !== "super_admin" && (courseRel?.school_id ?? null) !== (req.schoolId ?? null)) continue;

    if (
      !assignmentTitle.toLowerCase().includes(needle) &&
      !studentName.toLowerCase().includes(needle)
    ) {
      continue;
    }

    matches.push({
      type: "submission",
      id: row.id as string,
      title: assignmentTitle || "Untitled assignment",
      subtitle: [studentName, courseTitle].filter(Boolean).join(" · "),
      assignmentId: row.assignment_id as string,
      courseId: assignment?.course_id ?? courseRel?.id ?? null,
    });

    if (matches.length >= SUBMISSION_LIMIT) break;
  }

  return matches;
}

// GET /search?q=<query> — global quick-jump search across users, courses,
// submissions, assignments, quizzes, programs, applications and announcements. Each caller only ever sees results they'd already be
// authorized to see via the existing per-resource endpoints (see the
// per-section comments above) — supabaseAdmin bypasses RLS entirely, so
// this route self-enforces every bit of that scoping.
router.get("/search", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const raw = (req.query.q as string | undefined)?.trim() ?? "";

  const empty = { users: [], courses: [], submissions: [], assignments: [], quizzes: [], programs: [], applications: [], announcements: [] };
  if (raw.length < 2) {
    res.json(empty);
    return;
  }

  const q = sanitizeForOrFilter(raw);
  if (q.trim().length < 2) {
    res.json(empty);
    return;
  }

  const [users, courses, submissions, assignments, quizzes, programs, applications, announcements] = await Promise.all([
    searchUsers(req, q).catch(() => []),
    searchCourses(req, q).catch(() => []),
    searchSubmissions(req, q).catch(() => []),
    searchWork(req, q, "assignments").catch(() => []),
    searchWork(req, q, "quizzes").catch(() => []),
    searchPrograms(req, q).catch(() => []),
    searchApplications(req, q).catch(() => []),
    searchAnnouncements(req, q).catch(() => []),
  ]);

  // Lists are scrubbed of anything in a deleted program by deletedProgramGate
  // (every item carries its id / courseId).
  // Role Permissions: no results from a feature switched off for this role.
  const f = await featuresFor(req.schoolId, req.userRole).catch(() => null);
  const on = (k: "assignments" | "quizzes" | "announcements" | "applications" | "grades") => (f ? f[k] : false);
  res.json({
    users,
    courses,
    submissions: on("assignments") ? submissions : [],
    assignments: on("assignments") ? assignments : [],
    quizzes: on("quizzes") ? quizzes : [],
    programs,
    applications: on("applications") ? applications : [],
    announcements: on("announcements") ? announcements : [],
  });
});

export default router;
