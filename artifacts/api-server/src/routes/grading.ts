import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { recipientLocales, t } from "../i18n";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { gradeSubmission, computeCourseGrade, computeCourseGrades, percentToLetterGrade } from "../lib/gradingEngine";
import { loadArchivedCourseGrades } from "../lib/archivedGrades";
import { loadPriorGrades, priorTranscriptEntry, summarizeTranscript } from "../lib/priorGrades";
import { getMembership } from "../lib/memberships";

const router: IRouter = Router();

/** Verifies the caller teaches/administers this course before exposing grades for it. */
async function assertCourseTeacherOrAdmin(
  req: AuthenticatedRequest,
  courseId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (req.userRole !== "admin" && req.userRole !== "super_admin" && req.userRole !== "teacher") {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  const { data: course, error } = await supabaseAdmin
    .from("courses")
    .select("id, school_id, teacher_id")
    .eq("id", courseId)
    .single();

  if (error || !course) {
    return { ok: false, status: 404, error: "Course not found" };
  }

  if (req.userRole === "teacher" && course.teacher_id !== req.userId) {
    return { ok: false, status: 403, error: "You do not teach this course" };
  }

  if (req.userRole !== "super_admin" && course.school_id !== req.schoolId) {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  return { ok: true };
}

// GET /grading/submissions?course_id=X&assignment_id=Y
router.get("/submissions", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { course_id, assignment_id } = req.query;
    // Optional, all backward compatible:
    //   course_ids=a,b,c  several courses in one request (each access-checked)
    //   ungraded=1        only submissions without a grade
    //   limit=N           newest N (by submitted_at), 1-1000
    const courseIds =
      typeof req.query.course_ids === "string" && !course_id
        ? Array.from(new Set(req.query.course_ids.split(",").map((x) => x.trim()).filter(Boolean))).slice(0, 100)
        : course_id
          ? [course_id as string]
          : [];

    if (courseIds.length === 0) {
      res.status(400).json({ error: "course_id is required" });
      return;
    }

    const checks = await Promise.all(courseIds.map((id) => assertCourseTeacherOrAdmin(req, id)));
    const denied = checks.find((c) => !c.ok);
    if (denied && !denied.ok) {
      res.status(denied.status).json({ error: denied.error });
      return;
    }

    let query = supabaseAdmin
      .from("submissions")
      .select(`
        id,
        submitted_at,
        grade,
        feedback,
        graded_at,
        graded_by,
        student_id,
        assignment_id,
        profiles:student_id (
          id,
          first_name,
          last_name,
          email
        ),
        assignments:assignment_id!inner (
          id,
          title,
          course_id
        )
      `);

    // `!inner` is load-bearing: filtering on an embedded resource without
    // it doesn't drop non-matching parent rows in PostgREST — it just nulls
    // the embed. So this returned EVERY submission on the platform (with
    // student names and emails) to any teacher/admin, for any course_id.
    query = courseIds.length === 1
      ? query.eq("assignments.course_id", courseIds[0])
      : query.in("assignments.course_id", courseIds);
    if (assignment_id) {
      query = query.eq("assignment_id", assignment_id as string);
    }
    if (req.query.ungraded === "1" || req.query.ungraded === "true") {
      query = query.is("grade", null);
    }
    const parsedLimit = parseInt(String(req.query.limit ?? ""), 10);
    if (Number.isFinite(parsedLimit)) {
      query = query.order("submitted_at", { ascending: false }).limit(Math.min(Math.max(parsedLimit, 1), 1000));
    }

    const { data, error } = await query;

    if (error) throw error;

    const submissions = (data || []).map((s: any) => ({
      id: s.id,
      submitted_at: s.submitted_at,
      grade: s.grade,
      feedback: s.feedback,
      graded_at: s.graded_at,
      graded_by: s.graded_by,
      student_id: s.student_id,
      student_name: s.profiles ? [s.profiles.first_name, s.profiles.last_name].filter(Boolean).join(" ") || null : null,
      student_email: s.profiles?.email ?? null,
      assignment_id: s.assignment_id,
      assignment_title: s.assignments?.title ?? null,
    }));

    res.json({ submissions });
    return;
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /grading/submissions/:id
// Kept as an alias of PATCH /submissions/:id/grade (submissions.ts) — some
// older frontend code may still call this path — both now share the exact
// same gradeSubmission() implementation so grading never diverges between
// them again (previously this route also queried assignments.school_id
// and assignments.max_grade, neither of which exist, so it was silently
// broken every time it was hit).
router.put("/submissions/:id", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { grade, feedback, rubricScores } = req.body as {
      grade?: number;
      feedback?: string;
      rubricScores?: Record<string, number>;
    };
    const userRole = req.userRole;

    if (userRole !== "teacher" && userRole !== "admin" && userRole !== "super_admin") {
      return res.status(403).json({ error: "Access denied" });
    }

    const { data: submission, error: fetchError } = await supabaseAdmin
      .from("submissions")
      .select("id, assignment_id, assignments:assignment_id (course_id, courses:course_id (teacher_id, school_id))")
      .eq("id", id)
      .single();

    if (fetchError || !submission) {
      return res.status(404).json({ error: "Submission not found" });
    }

    const course = (submission.assignments as unknown as { courses: { teacher_id: string; school_id: string } | null })
      ?.courses;

    if (userRole === "teacher" && course?.teacher_id !== req.userId) {
      return res.status(403).json({ error: "Access denied: you do not own this course" });
    }
    if (userRole === "admin" && course?.school_id !== req.schoolId) {
      return res.status(403).json({ error: "Access denied" });
    }

    const result = await gradeSubmission({
      submissionId: id,
      grade,
      rubricScores,
      feedback,
      gradedBy: req.userId,
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    res.json({ submission: result.submission });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// GET /grading/transcript/:student_id
router.get("/transcript/:student_id", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { student_id } = req.params;
    const userId = req.user?.id;
    const userRole = req.userRole;

    if (userId !== student_id) {
      // Must be admin/super_admin of the same school, OR a teacher of a course the student is enrolled in
      if (userRole === "admin" || userRole === "super_admin") {
        // Verify same school as student
        const { data: studentProfile, error: studentProfileError } = await supabaseAdmin
          .from("profiles")
          .select("school_id")
          .eq("id", student_id)
          .single();

        if (studentProfileError || !studentProfile) {
          return res.status(404).json({ error: "Student not found" });
        }

        const { data: callerProfile, error: callerProfileError } = await supabaseAdmin
          .from("profiles")
          .select("school_id")
          .eq("id", userId)
          .single();

        if (callerProfileError || !callerProfile) {
          return res.status(403).json({ error: "Access denied" });
        }

        // A student of several schools may have another one active: a
        // membership in the caller's school counts too.
        if (studentProfile.school_id !== callerProfile.school_id) {
          const membership = callerProfile.school_id
            ? await getMembership(String(student_id), callerProfile.school_id as string)
            : null;
          if (membership?.role !== "student") {
            return res.status(403).json({ error: "Access denied: different school" });
          }
        }
      } else if (userRole === "teacher") {
        // Teacher must be the teacher of at least one course the student is enrolled in
        const { data: sharedCourses, error: sharedCoursesError } = await supabaseAdmin
          .from("course_enrollments")
          .select(`
            course_id,
            courses:course_id (
              teacher_id
            )
          `)
          .eq("student_id", student_id);

        if (sharedCoursesError) throw sharedCoursesError;

        const teachesStudent = (sharedCourses ?? []).some(
          (e: any) => e.courses?.teacher_id === userId
        );

        if (!teachesStudent) {
          return res.status(403).json({ error: "Access denied: you do not teach this student" });
        }
      } else {
        return res.status(403).json({ error: "Access denied" });
      }
    }

    const { data: studentProfile } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", student_id)
      .single();

    const studentName =
      [studentProfile?.first_name, studentProfile?.last_name].filter(Boolean).join(" ") ||
      "Student";

    const { data: transcriptRows, error } = await supabaseAdmin
      .from("transcripts")
      .select(`
        id,
        grade,
        feedback,
        graded_at,
        course_id,
        assignment_id,
        submission_id,
        school_id,
        assignments:assignment_id (
          id,
          title,
          points_possible,
          due_date
        ),
        courses:course_id (
          id,
          title,
          code,
          term,
          teacher_id,
          school_id
        )
      `)
      .eq("student_id", student_id)
      .order("graded_at", { ascending: false });

    if (error) throw error;

    // Someone else's transcript (admin, teacher) shows only the caller's
    // school: a student of several schools has records in each, and one
    // school's staff must not read another school's grades. The student
    // sees all of their own; a super admin sees everything.
    const scopeSchoolId = userId !== student_id && userRole !== "super_admin" ? req.schoolId ?? "" : null;
    const inScope = (schoolId: unknown) => scopeSchoolId === null || schoolId === scopeSchoolId;
    const transcripts = (transcriptRows ?? []).filter((t: any) => inScope(t.courses?.school_id ?? t.school_id));

    // transcripts.submission_id has no foreign key (it is only UNIQUE), so
    // PostgREST cannot embed submissions from it: the embed made this whole
    // route fail with "Could not find a relationship". Fetched separately.
    const submissionIds = Array.from(
      new Set((transcripts ?? []).map((t: any) => t.submission_id as string | null).filter((id): id is string => !!id))
    );
    const submissionById = new Map<string, { submitted_at: string | null; status: string | null }>();
    for (let i = 0; i < submissionIds.length; i += 200) {
      const { data: subs } = await supabaseAdmin
        .from("submissions")
        .select("id, submitted_at, status")
        .in("id", submissionIds.slice(i, i + 200));
      for (const s of subs ?? []) submissionById.set(s.id as string, s as { submitted_at: string | null; status: string | null });
    }

    // Look up teacher names for any courses involved
    const teacherIds = Array.from(
      new Set(
        (transcripts || [])
          .map((t: any) => t.courses?.teacher_id)
          .filter((id: unknown): id is string => !!id)
      )
    );
    const teacherMap = new Map<string, string>();
    if (teacherIds.length > 0) {
      const { data: teacherProfiles } = await supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name")
        .in("id", teacherIds);
      for (const p of teacherProfiles ?? []) {
        teacherMap.set(p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || "Teacher");
      }
    }

    // Organize by course
    const courseMap: Record<string, any> = {};

    for (const t of transcripts || []) {
      const course: any = (t as any).courses;
      const assignment: any = (t as any).assignments;
      const submission = t.submission_id ? submissionById.get(t.submission_id as string) ?? null : null;
      const courseId = t.course_id ?? "unknown";

      if (!courseMap[courseId]) {
        courseMap[courseId] = {
          id: courseId,
          title: course?.title ?? "Unknown Course",
          code: course?.code ?? null,
          term: course?.term ?? null,
          teacherName: course?.teacher_id ? teacherMap.get(course.teacher_id) ?? null : null,
          assignments: [],
          courseAverage: null,
        };
      }

      courseMap[courseId].assignments.push({
        id: t.assignment_id ?? t.id,
        title: assignment?.title ?? "Assignment",
        grade: t.grade != null ? parseFloat(t.grade) : null,
        pointsPossible: assignment?.points_possible ?? null,
        submittedAt: submission?.submitted_at ?? null,
        status: submission?.status ?? (t.grade != null ? "graded" : "pending"),
      });
    }

    // Courses graded only through quizzes have no transcripts rows (those are
    // written per graded assignment) and were missing from the transcript
    // although the gradebook counts them. Add the student's other courses;
    // the ones with no grade at all are dropped again below.
    const { data: enrolled } = await supabaseAdmin
      .from("course_enrollments")
      .select("course_id")
      .eq("student_id", student_id)
      .eq("status", "active");
    const extraIds = (enrolled ?? []).map((e: any) => e.course_id as string).filter((id) => id && !courseMap[id]);
    if (extraIds.length > 0) {
      const { data: extraCourses } = await supabaseAdmin
        .from("courses")
        .select("id, title, code, term, teacher_id, school_id")
        .in("id", extraIds);
      const missingTeachers = (extraCourses ?? []).map((c: any) => c.teacher_id as string).filter((id) => id && !teacherMap.has(id));
      if (missingTeachers.length > 0) {
        const { data: tp } = await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", missingTeachers);
        for (const p of tp ?? []) teacherMap.set(p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || "Teacher");
      }
      for (const c of extraCourses ?? []) {
        if (!inScope(c.school_id)) continue;
        courseMap[c.id as string] = {
          id: c.id,
          title: c.title ?? "Unknown Course",
          code: c.code ?? null,
          term: c.term ?? null,
          teacherName: c.teacher_id ? teacherMap.get(c.teacher_id as string) ?? null : null,
          assignments: [],
          courseAverage: null,
          quizOnly: true,
        };
      }
    }

    // Per-course grade — the shared engine, so this matches the gradebook
    // and every other grade display exactly, including quiz scores and
    // (where a course has set one) an attendance weighting.
    const courses = await Promise.all(
      Object.values(courseMap).map(async (c: any) => {
        // The student's own transcript: quiz scores the teacher holds back don't count yet.
        const breakdown = await computeCourseGrade(c.id, student_id as string, { heldQuizScores: userId === student_id ? "exclude" : "include" });
        c.courseAverage = breakdown.overallPercent;
        c.academicPercent = breakdown.academicPercent;
        c.attendancePercent = breakdown.attendancePercent;
        c.attendanceWeightPercent = breakdown.attendanceWeightPercent;
        c.letterGrade = percentToLetterGrade(breakdown.overallPercent);
        return c;
      })
    );

    const listed = courses.filter((c: any) => !c.quizOnly || c.courseAverage !== null);
    for (const c of listed) delete (c as any).quizOnly;

    // Courses that were permanently deleted (e.g. their program was purged
    // from Deleted programs): the grade kept at that moment, read-only.
    const archived = await loadArchivedCourseGrades(student_id as string, {
      schoolId: scopeSchoolId,
      excludeCourseIds: Object.keys(courseMap),
    });
    for (const a of archived) {
      listed.push({
        // Not the old course id: that id may still be in the deleted-programs
        // index for a few seconds after a purge, and the list scrub would
        // drop the entry.
        id: `archived-${a.id}`,
        title: a.title,
        code: a.code,
        term: a.term,
        teacherName: a.teacherName,
        assignments: a.assignments,
        courseAverage: a.finalPercent,
        academicPercent: a.academicPercent,
        attendancePercent: a.attendancePercent,
        attendanceWeightPercent: a.attendanceWeightPercent,
        letterGrade: a.letterGrade ?? percentToLetterGrade(a.finalPercent),
        archived: true,
        programName: a.programName,
        archivedAt: a.archivedAt,
      });
    }
    // Grades from before the school used SolomonQuest (prior-grades.sql):
    // listed first, oldest term first, and counted by the same rules.
    const prior = (await loadPriorGrades(student_id as string, { schoolId: scopeSchoolId })).map(priorTranscriptEntry);
    const all: any[] = [...prior, ...listed];
    const { overallPercent, gpa, creditsEarned } = summarizeTranscript(all);

    res.json({
      studentName,
      studentId: student_id,
      courses: all,
      overallPercent,
      gpa,
      creditsEarned,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// GET /grading/gradebook?course_id=X
router.get("/gradebook", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { course_id } = req.query;

    if (!course_id) {
      return res.status(400).json({ error: "course_id is required" });
    }

    const access = await assertCourseTeacherOrAdmin(req, course_id as string);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    // Get all assignments for the course
    const { data: assignments, error: assignmentsError } = await supabaseAdmin
      .from("assignments")
      .select("id, title, points_possible, due_date")
      .eq("course_id", course_id as string)
      .order("due_date", { ascending: true });

    if (assignmentsError) throw assignmentsError;

    // Get all enrollments for the course with student profiles
    const { data: enrollments, error: enrollmentsError } = await supabaseAdmin
      .from("course_enrollments")
      .select(`
        student_id,
        profiles:student_id (
          id,
          first_name,
          last_name,
          email
        )
      `)
      .eq("course_id", course_id as string)
      // Dropped students left the class; the course roster, at-risk report
      // and every other list only show active enrollments.
      .eq("status", "active");

    if (enrollmentsError) throw enrollmentsError;

    const studentIds = (enrollments || []).map((e: any) => e.student_id);

    if (studentIds.length === 0) {
      return res.json({ course_id, assignments, students: [] });
    }

    // Get all submissions for these students and assignments in the course
    const assignmentIds = (assignments || []).map((a: any) => a.id);

    const { data: submissions, error: submissionsError } = await supabaseAdmin
      .from("submissions")
      .select("id, student_id, assignment_id, grade, feedback, submitted_at, graded_at")
      .in("student_id", studentIds)
      .in("assignment_id", assignmentIds);

    if (submissionsError) throw submissionsError;

    // Index submissions by student_id + assignment_id
    const submissionMap: Record<string, any> = {};
    for (const s of submissions || []) {
      submissionMap[`${s.student_id}:${s.assignment_id}`] = s;
    }

    // Build gradebook rows — course_average uses the shared grading engine
    // (percentage-of-points, blending quizzes and any attendance weight
    // the course has set), not a plain mean of raw grade values.
    const breakdowns = await computeCourseGrades(course_id as string, studentIds);
    const students = await Promise.all(
      (enrollments || []).map(async (enrollment: any) => {
        const profile = enrollment.profiles;
        const studentId = enrollment.student_id;

        const grades: any[] = (assignments || []).map((assignment: any) => {
          const sub = submissionMap[`${studentId}:${assignment.id}`] ?? null;
          return {
            assignment_id: assignment.id,
            assignment_title: assignment.title,
            points_possible: assignment.points_possible,
            submission_id: sub?.id ?? null,
            submitted_at: sub?.submitted_at ?? null,
            grade: sub?.grade ?? null,
            feedback: sub?.feedback ?? null,
            graded_at: sub?.graded_at ?? null,
          };
        });

        const breakdown = breakdowns.get(studentId) ?? (await computeCourseGrade(course_id as string, studentId));

        return {
          student_id: studentId,
          student_name: profile ? [profile.first_name, profile.last_name].filter(Boolean).join(" ") || null : null,
          student_email: profile?.email ?? null,
          course_average: breakdown.overallPercent,
          grades,
        };
      })
    );

    res.json({
      course_id,
      assignments,
      students,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// POST /transcripts/release — admin sends transcript-available notifications to all students
router.post("/transcripts/release", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" }); return;
  }
  if (!req.schoolId) { res.status(403).json({ error: "No school" }); return; }

  const { semester, message } = req.body;

  // Get all students in school
  const { data: students } = await supabaseAdmin
    .from("profiles").select("id").eq("school_id", req.schoolId).eq("role", "student");

  if (students && students.length > 0) {
    const locales = await recipientLocales(students.map((s: { id: string }) => s.id));
    const notifications = students.map((s: { id: string }) => ({
      user_id: s.id,
      title: semester
        ? t(locales.get(s.id), "notifications.transcript.title_semester", { semester })
        : t(locales.get(s.id), "notifications.transcript.title"),
      // The admin's own message is sent as written.
      body: message || t(locales.get(s.id), "notifications.transcript.body"),
      link: "/dashboard/student/transcript",
      is_read: false,
    }));
    await supabaseAdmin.from("notifications").insert(notifications);
  }

  res.json({ success: true, notified: students?.length ?? 0 });
});

// POST /transcripts/verify (public) lives in transcript-shares.ts: it takes a
// share code the student handed out, not their email + student ID.

// ─── GET /grades/recent — the caller's own most recently graded work ────────
router.get("/grades/recent", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const limit = Math.min(20, Math.max(1, parseInt(String(req.query.limit ?? "5"), 10) || 5));

  const { data, error } = await supabaseAdmin
    .from("submissions")
    .select("id, grade, graded_at, assignments:assignment_id ( title, points_possible, courses:course_id ( title ) )")
    .eq("student_id", req.userId ?? "")
    .eq("status", "graded")
    .not("grade", "is", null)
    .order("graded_at", { ascending: false, nullsFirst: false })
    .limit(limit);

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  res.json(
    (data ?? []).map((s: any) => ({
      id: s.id,
      assignmentTitle: s.assignments?.title ?? "Assignment",
      courseTitle: s.assignments?.courses?.title ?? null,
      score: s.grade != null ? Number(s.grade) : null,
      maxScore: s.assignments?.points_possible ?? 100,
      gradedAt: s.graded_at,
    }))
  );
});

export default router;
