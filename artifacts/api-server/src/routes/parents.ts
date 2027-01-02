import { addDays, schoolToday } from "../lib/schoolDay";
import { Router, type IRouter } from "express";
import { attendancePercentOf, tallyAttendance } from "../lib/attendanceStats";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { schoolRoleOf, schoolRolesOf, tenantLookupFailed } from "../lib/tenant";
import { callerMayUse } from "../lib/roleFeatures";
import { memberNumbersIn } from "../lib/memberNumbers";

const router: IRouter = Router();

/** Confirms the caller (a parent) is actually linked to this student. */
async function assertParentOfStudent(parentId: string, studentId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("parent_student_links")
    .select("id")
    .eq("parent_id", parentId)
    .eq("student_id", studentId)
    .maybeSingle();
  return !!data;
}

// ─── GET /parents/my-children ────────────────────────────────────────────────
router.get("/parents/my-children", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "parent") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { data: links, error } = await supabaseAdmin
    .from("parent_student_links")
    .select("student_id, profiles:student_id (id, first_name, last_name, avatar_url)")
    .eq("parent_id", req.userId ?? "");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // Only the children who are students of the school the parent is working
  // in: a parent in two schools (a child in each) sees each child under
  // their own school's name.
  const linked = (links ?? [])
    .map((l) => l.profiles as unknown as Record<string, unknown> | null)
    .filter((p): p is Record<string, unknown> => !!p);
  let studentsHere: Map<string, string>;
  try {
    studentsHere = await schoolRolesOf(linked.map((p) => p.id as string), req.schoolId, ["student"]);
  } catch {
    tenantLookupFailed(res);
    return;
  }
  const here = linked.filter((p) => studentsHere.get(p.id as string) === "student");
  // The child's number in the school the parent is viewing, and that school
  // (never the one the child happens to be working in right now).
  const numbers = await memberNumbersIn(req.schoolId, here.map((p) => p.id as string));
  const children = here.map((p) => ({
    id: p.id,
    firstName: p.first_name,
    lastName: p.last_name,
    avatarUrl: p.avatar_url,
    uniqueStudentId: numbers.get(p.id as string) ?? null,
    schoolId: req.schoolId ?? null,
  }));

  res.json(children);
});

// ─── GET /parents/children/:studentId/overview ───────────────────────────────
// Read-only summary a parent can see for one of their linked children:
// recent grades, attendance rate over the last 30 days, and tuition status.
// Every query below is scoped to studentId, which is only reachable after
// the parent_student_links check — a parent can never pass an arbitrary
// student id and see someone else's child.
router.get(
  "/parents/children/:studentId/overview",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (req.userRole !== "parent") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const studentId = Array.isArray(req.params.studentId) ? req.params.studentId[0] : req.params.studentId;

    const isMyChild = await assertParentOfStudent(req.userId ?? "", studentId);
    if (!isMyChild) {
      res.status(403).json({ error: "You are not linked to this student" });
      return;
    }
    // ... and still a student of this school, as in the list of children.
    try {
      if ((await schoolRoleOf(studentId, req.schoolId, ["student"])) !== "student") {
        res.status(404).json({ error: "Student not found" });
        return;
      }
    } catch {
      tenantLookupFailed(res);
      return;
    }

    const thirtyDaysAgo = addDays(await schoolToday(req.schoolId), -30);

    // Only the parent's active school: a child who also studies at another
    // school has records there that this school (which linked the parent)
    // has no say over. A parent of the child at that school switches to it.
    const schoolId = req.schoolId ?? "00000000-0000-0000-0000-000000000000";
    const { data: schoolCourses } = await supabaseAdmin
      .from("course_enrollments")
      .select("course_id, courses!inner(school_id)")
      .eq("student_id", studentId)
      .eq("courses.school_id", schoolId);
    const courseIds = Array.from(new Set((schoolCourses ?? []).map((c) => c.course_id as string)));
    const none = Promise.resolve({ data: [] as Record<string, unknown>[] });

    // What the school keeps from parents (Role Permissions) is not sent, only named as closed.
    const [gradesOn, attendanceOn] = await Promise.all([callerMayUse(req, "grades"), callerMayUse(req, "attendance")]);
    const [gradesRes, attendanceRes, tuitionRes] = await Promise.all([
      !gradesOn ? none : supabaseAdmin
        .from("submissions")
        .select("id, grade, feedback, graded_at, status, assignment_id, assignments:assignment_id!inner (title, points_possible, course_id, courses:course_id!inner (title, school_id))")
        .eq("student_id", studentId)
        .eq("assignments.courses.school_id", schoolId)
        .not("grade", "is", null)
        .order("graded_at", { ascending: false, nullsFirst: false })
        .limit(10),
      courseIds.length && attendanceOn
        ? supabaseAdmin
            .from("attendance")
            .select("status, session_date")
            .eq("student_id", studentId)
            .in("course_id", courseIds)
            .gte("session_date", thirtyDaysAgo)
        : none,
      supabaseAdmin
        .from("tuition_payments")
        .select("id, amount_cents, currency, status, payment_method, created_at")
        .eq("student_id", studentId)
        .eq("school_id", schoolId)
        .order("created_at", { ascending: false }),
    ]);

    const recentGrades = (gradesRes.data ?? []).map((s: any) => ({
      submissionId: s.id,
      grade: s.grade,
      feedback: s.feedback ?? null,
      gradedAt: s.graded_at ?? null,
      pointsPossible: s.assignments?.points_possible ?? null,
      assignmentTitle: s.assignments?.title ?? "Assignment",
      courseTitle: s.assignments?.courses?.title ?? null,
    }));

    // Same definition as the at-risk list (lib/attendance.ts).
    const counts = tallyAttendance(attendanceRes.data ?? []);
    const pct = attendancePercentOf(counts);
    const attendanceSummary = { ...counts, percent: pct === null ? null : Math.round(pct * 10) / 10 };

    const tuition = (tuitionRes.data ?? []).map((t) => ({
      id: t.id,
      amountCents: t.amount_cents,
      currency: t.currency,
      status: t.status,
      paymentMethod: t.payment_method,
      createdAt: t.created_at,
    }));

    res.json({ recentGrades, attendanceSummary, tuition, closed: { grades: !gradesOn, attendance: !attendanceOn } });
  }
);

// POST /admin/parent-links: removed (parents are linked by parent invitations).

// DELETE /admin/parent-links: removed (never called by the web app).

// GET /admin/parent-links: removed (never called by the web app).

export default router;
