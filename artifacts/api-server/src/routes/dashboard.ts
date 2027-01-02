import { learnerIdOf } from "../lib/assistContext";
import { PENDING_APPLICATION_STATUSES } from "../lib/admissions";
import { firstKept, studentsNow } from "../lib/courseLeavers";
import { fetchAllIn } from "../lib/studentProgress";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { computeCourseGrade } from "../lib/gradingEngine";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { hiddenIndex, withoutHiddenCourses } from "../lib/deletedPrograms";
import { activeCourseIdsOf } from "../lib/courseAccess";
import { memberIdsWithRole, type MembershipRole } from "../lib/memberships";
import { callerMayUse } from "../lib/roleFeatures";
import { helperMaySee } from "../lib/helpSessions";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

/**
 * People with a role in the school, by membership (lib/memberships.ts
 * schoolMemberRoles): someone who belongs to several schools counts in each,
 * whichever one they are working in right now (counting profiles.school_id
 * missed them, and disagreed with "All my schools").
 */
async function membersWithRole(schoolId: string, role: MembershipRole): Promise<{ count: number | null }> {
  try {
    return { count: (await memberIdsWithRole(schoolId, role)).length };
  } catch {
    return { count: null };
  }
}

const router: IRouter = Router();

// Admin stats
router.get("/dashboard/admin/stats", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // Had no role check: any signed-in student/parent/teacher could read the
  // school's admin dashboard figures and recent admissions activity.
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const schoolId = req.schoolId ?? "";
  // A helper sees no figures about people before the admin allowed that area (null: the tile shows a dash).
  const peopleShown = await helperMaySee(req, "people");

  const [
    { count: totalStudents },
    { count: totalTeachers },
    { count: totalCourses },
    { count: pendingApplications },
    { count: activePrograms },
  ] = await Promise.all([
    membersWithRole(schoolId, "student"),
    membersWithRole(schoolId, "teacher"),
    supabaseAdmin.from("courses").select("*", { count: "exact", head: true }).eq("school_id", schoolId),
    supabaseAdmin.from("student_applications").select("*", { count: "exact", head: true }).eq("school_id", schoolId).in("status", PENDING_APPLICATION_STATUSES),
    supabaseAdmin.from("programs").select("*", { count: "exact", head: true }).eq("school_id", schoolId).eq("is_active", true),
  ]);

  // Recent activity: latest announcements + applications
  const { data: recentAnnouncements } = await supabaseAdmin
    .from("announcements")
    .select("id, title, created_at")
    .eq("school_id", schoolId)
    .order("created_at", { ascending: false })
    .limit(3);

  const { data: recentApplications } = await supabaseAdmin
    .from("student_applications")
    .select("id, status, created_at")
    .eq("school_id", schoolId)
    .order("created_at" as string, { ascending: false })
    .limit(3);

  const recentActivity = [
    ...(recentAnnouncements ?? []).map((a: Record<string, unknown>) => ({
      id: a.id as string,
      type: "announcement",
      description: `Announcement: ${a.title}`,
      createdAt: a.created_at as string,
    })),
    ...(peopleShown ? recentApplications ?? [] : []).map((a: Record<string, unknown>) => ({
      id: a.id as string,
      type: "application",
      description: `New application (${a.status})`,
      createdAt: a.created_at as string,
    })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 5);

  // Programs in "Deleted programs" and their courses don't count.
  let hiddenCourses = 0;
  let hiddenPrograms = 0;
  const hidden = await hiddenIndex();
  if (hidden.programIds.size > 0) {
    const ids = Array.from(hidden.programIds);
    const [{ count: hc }, { count: hp }] = await Promise.all([
      supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("school_id", schoolId).in("program_id", ids),
      supabaseAdmin.from("programs").select("id", { count: "exact", head: true }).eq("school_id", schoolId).eq("is_active", true).in("id", ids),
    ]);
    hiddenCourses = hc ?? 0;
    hiddenPrograms = hp ?? 0;
  }

  res.json({
    totalStudents: peopleShown ? totalStudents ?? 0 : null,
    totalTeachers: peopleShown ? totalTeachers ?? 0 : null,
    totalCourses: Math.max(0, (totalCourses ?? 0) - hiddenCourses),
    pendingApplications: peopleShown ? pendingApplications ?? 0 : null,
    activePrograms: Math.max(0, (activePrograms ?? 0) - hiddenPrograms),
    recentActivity,
  });
});

// Teacher stats
router.get("/dashboard/teacher/stats", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // For the teacher role: someone who teaches and is using another role
  // (staff, parent, student) got their students' latest work here.
  if (req.userRole !== "teacher" && req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const userId = req.userId ?? "";

  // The school they are working in (a teacher of two schools: one at a time).
  const { data: myCourses } = await supabaseAdmin
    .from("courses")
    .select("id")
    .eq("teacher_id", userId)
    .eq("school_id", req.schoolId ?? NO_SCHOOL);

  const courseIds = (await withoutHiddenCourses(myCourses ?? [], "id")).map((c: Record<string, unknown>) => c.id as string);
  const totalCourses = courseIds.length;

  let totalStudents = 0;
  let pendingGrading = 0;
  let dueThisWeek = 0;
  // Role Permissions: with Assignments switched off for the caller's role
  // the tiles say nothing about assignments (the pages are refused; these
  // figures were a way round).
  const assignmentsOn = await callerMayUse(req, "assignments");
  const recordsShown = await helperMaySee(req, "records");

  if (courseIds.length > 0) {
    // Someone who takes two of the courses is one student.
    const { data: taking } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .in("course_id", courseIds)
      .eq("status", "active");

    totalStudents = new Set((taking ?? []).map((e) => e.student_id as string)).size;
  }

  if (courseIds.length > 0 && assignmentsOn) {
    const { data: assignmentData } = await supabaseAdmin
      .from("assignments")
      .select("id, course_id")
      .in("course_id", courseIds);
    const courseOf = new Map((assignmentData ?? []).map((a) => [a.id as string, a.course_id as string]));

    const assignmentIds = (assignmentData ?? []).map((a: Record<string, unknown>) => a.id as string);

    if (assignmentIds.length > 0) {
      // Of the students who take the course now: nobody marks the work of one who left.
      const [waiting, now] = await Promise.all([
        fetchAllIn<{ assignment_id: string; student_id: string }>(assignmentIds, (part, from, to) =>
          supabaseAdmin.from("submissions").select("assignment_id, student_id").in("assignment_id", part).eq("status", "submitted").order("id").range(from, to)),
        studentsNow("teacher", courseIds),
      ]);
      pendingGrading = waiting.filter((s) => now(courseOf.get(s.assignment_id), s.student_id)).length;
    }

    const now = new Date();
    const weekAhead = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const { count: dueCount } = await supabaseAdmin
      .from("assignments")
      .select("id", { count: "exact", head: true })
      .in("course_id", courseIds)
      .gte("due_date", now.toISOString())
      .lte("due_date", weekAhead.toISOString());

    dueThisWeek = dueCount ?? 0;
  }

  // Recent activity
  const recentActivity = courseIds.length > 0 && assignmentsOn && recordsShown ? await (async () => {
    // Of the students who take the course now, like the figure to grade above.
    const now = await studentsNow("teacher", courseIds);
    const subs = await firstKept<Record<string, unknown>>(
      5,
      (from, to) => supabaseAdmin
        .from("submissions")
        .select("id, status, submitted_at, student_id, assignments:assignment_id!inner(course_id)")
        .in("assignments.course_id", courseIds)
        .order("submitted_at", { ascending: false, nullsFirst: false })
        .order("id")
        .range(from, to),
      (s) => now((s.assignments as { course_id?: string } | null)?.course_id, s.student_id)
    );

    return subs.map((s: Record<string, unknown>) => ({
      id: s.id as string,
      type: "submission",
      description: `New submission (${s.status})`,
      createdAt: s.submitted_at as string,
    }));
  })() : [];

  res.json({
    totalCourses,
    totalStudents,
    pendingGrading: recordsShown ? pendingGrading : null,
    dueThisWeek,
    recentActivity,
  });
});

// Student stats
router.get("/dashboard/student/stats", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const userId = req.userId ?? "";

  // The school they are working in (a student of two schools: one at a time).
  let courseIds: string[];
  try {
    courseIds = [...(await activeCourseIdsOf([userId], req.schoolId ?? null))];
  } catch {
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return;
  }
  const enrolledCourses = courseIds.length;

  let pendingAssignments = 0;
  let averageGrade: number | null = null;
  let quizzesWaiting = 0;
  // Role Permissions: no mark with Grades off, no assignment figures with
  // Assignments off (for the caller's role in this school).
  // Nor on a helper's screen before the student allowed "Grades and records".
  const [assignmentsOn, gradesOn] = await Promise.all([callerMayUse(req, "assignments"), Promise.all([callerMayUse(req, "grades"), helperMaySee(req, "records")]).then((x) => x.every(Boolean))]);

  if (courseIds.length > 0 && assignmentsOn) {
    const { data: assignments } = await supabaseAdmin
      .from("assignments")
      .select("id")
      .in("course_id", courseIds)
      .eq("is_published", true);

    const assignmentIds = (assignments ?? []).map((a: Record<string, unknown>) => a.id as string);

    if (assignmentIds.length > 0) {
      const { data: submitted } = await supabaseAdmin
        .from("submissions")
        .select("assignment_id, grade")
        .eq("student_id", learnerIdOf(userId))
        .in("assignment_id", assignmentIds);

      const submittedIds = new Set((submitted ?? []).map((s: Record<string, unknown>) => s.assignment_id as string));
      pendingAssignments = assignmentIds.filter((id) => !submittedIds.has(id)).length;

    }
  }

  if (courseIds.length > 0 && gradesOn) {
    // The mean of the courses' grades from the shared engine — the same
    // overall figure as the transcript. This used to average raw scores
    // (9/10 and 20/30 showed as "14.5%").
    // Held quiz scores don't count until the teacher releases them.
    const perCourse = await Promise.all(courseIds.map((cid) => computeCourseGrade(cid, userId, { heldQuizScores: "exclude" })));
    // Not in it yet: quizzes a teacher still has to mark.
    quizzesWaiting = perCourse.reduce((n, g) => n + g.quizzesWaiting, 0);
    const pcts = perCourse.map((g) => g.overallPercent).filter((p): p is number => p !== null);
    if (pcts.length > 0) {
      averageGrade = Math.round((pcts.reduce((sum, p) => sum + p, 0) / pcts.length) * 10) / 10;
    }
  }

  // Recent activity
  const { data: mySubmissions } = courseIds.length && assignmentsOn
    ? await supabaseAdmin
        .from("submissions")
        .select("id, status, submitted_at, assignments:assignment_id!inner(course_id)")
        .eq("student_id", learnerIdOf(userId))
        .in("assignments.course_id", courseIds)
        .order("submitted_at", { ascending: false, nullsFirst: false })
        .limit(5)
    : { data: [] as Record<string, unknown>[] };

  const recentActivity = (mySubmissions ?? []).map((s: Record<string, unknown>) => ({
    id: s.id as string,
    type: "submission",
    // "graded" tells them a mark exists: with Grades off it reads as handed in.
    description: `Assignment ${!gradesOn && s.status === "graded" ? "submitted" : s.status}`,
    createdAt: s.submitted_at as string,
  }));

  res.json({
    enrolledCourses,
    pendingAssignments,
    averageGrade,
    quizzesWaiting,
    recentActivity,
  });
});

export default router;
