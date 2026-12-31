import { callerMayUse } from "../lib/roleFeatures";
import { learnerIdOf } from "../lib/assistContext";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { msg } from "../i18n";
import { dispatch, schoolMemberIds } from "../lib/notifications";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { gradeSubmission, computeCourseGrade, computeCourseGrades, resultsNotCounted, percentToLetterGrade } from "../lib/gradingEngine";
import { loadArchivedCourseGrades } from "../lib/archivedGrades";
import { hiddenIndex } from "../lib/deletedPrograms";
import { loadPriorGrades, priorTranscriptEntry, summarizeTranscript } from "../lib/priorGrades";
import { LEAVER_GRADES_DAYS, firstKept, leaversOf, studentsNow } from "../lib/courseLeavers";
import { schoolRoleOf, type SchoolRole } from "../lib/tenant";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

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

    const list = () => {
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
            last_name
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
      return query;
    };

    // A teacher's list is about the students who take the course now.
    const now = await studentsNow(req.userRole, courseIds);
    const shown = (s: any) => now(s.assignments?.course_id, s.student_id);
    const parsedLimit = parseInt(String(req.query.limit ?? ""), 10);
    let rows: any[];
    if (Number.isFinite(parsedLimit)) {
      rows = await firstKept(
        Math.min(Math.max(parsedLimit, 1), 1000),
        (from, to) => list().order("submitted_at", { ascending: false, nullsFirst: false }).order("id").range(from, to),
        shown
      );
    } else {
      const { data, error } = await list();
      if (error) throw error;
      rows = (data ?? []).filter(shown);
    }
    const submissions = rows.map((s: any) => ({
      id: s.id,
      submitted_at: s.submitted_at,
      grade: s.grade,
      feedback: s.feedback,
      graded_at: s.graded_at,
      graded_by: s.graded_by,
      student_id: s.student_id,
      student_name: s.profiles ? [s.profiles.first_name, s.profiles.last_name].filter(Boolean).join(" ") || null : null,
      assignment_id: s.assignment_id,
      assignment_title: s.assignments?.title ?? null,
    }));

    res.json({ submissions });
    return;
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /submissions/:id: removed (alias; the web app grades with PATCH /submissions/:id/grade).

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

        // A school admin: a member of their school (a student of several
        // schools may have another one active; the records shown below are
        // this school's only). A super admin: anyone.
        if (userRole === "admin") {
          let roleHere: SchoolRole | null;
          try {
            roleHere = await schoolRoleOf(String(student_id), req.schoolId);
          } catch {
            return res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
          }
          if (!roleHere) {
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
              teacher_id,
              school_id
            )
          `)
          .eq("student_id", student_id)
          // Taking the course now: a student who dropped it is no longer theirs.
          .eq("status", "active");

        if (sharedCoursesError) throw sharedCoursesError;

        // A course they teach in the school they are working in.
        const teachesStudent = (sharedCourses ?? []).some(
          (e: any) => e.courses?.teacher_id === userId && e.courses?.school_id === req.schoolId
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

    // Only the caller's school: a student of several schools has records in
    // each, and one school's staff must not read another school's grades.
    // The student sees each school's transcript while working in it (the
    // header names the school); a super admin sees everything.
    const scopeSchoolId = userRole !== "super_admin" ? req.schoolId ?? "" : null;
    const inScope = (schoolId: unknown) => scopeSchoolId === null || schoolId === scopeSchoolId;
    // Courses of a program in "Deleted programs" are dropped from the answer
    // (lib/deletedPrograms.ts), so they can't be in its overall grade and GPA
    // either: those were worked out with courses the page didn't show.
    const hidden = (await hiddenIndex()).courseIds;
    // A teacher reads their own courses here, as on the progress report and the
    // attendance page: not the student's marks with every other teacher.
    const asTeacher = userId !== student_id && userRole === "teacher";
    const theirs = (teacherId: unknown) => !asTeacher || teacherId === userId;
    const transcripts = (transcriptRows ?? []).filter((t: any) => inScope(t.courses?.school_id ?? t.school_id) && theirs(t.courses?.teacher_id) && !hidden.has(t.course_id));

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
    const extraIds = (enrolled ?? []).map((e: any) => e.course_id as string).filter((id) => id && !courseMap[id] && !hidden.has(id));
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
        if (!inScope(c.school_id) || !theirs(c.teacher_id)) continue;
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
        c.quizzesWaiting = breakdown.quizzesWaiting;
        return c;
      })
    );

    const listed = courses.filter((c: any) => !c.quizOnly || c.courseAverage !== null || c.quizzesWaiting > 0);
    for (const c of listed) delete (c as any).quizOnly;

    // Courses that were permanently deleted (e.g. their program was purged
    // from Deleted programs): the grade kept at that moment, read-only.
    const archived = asTeacher ? [] : await loadArchivedCourseGrades(student_id as string, {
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
    const prior = (asTeacher ? [] : await loadPriorGrades(student_id as string, { schoolId: scopeSchoolId })).map(priorTranscriptEntry);
    const all: any[] = [...prior, ...listed];
    const { overallPercent, gpa, creditsEarned } = summarizeTranscript(all);
    // Role Permissions: with attendance off for the reader's role, neither it
    // nor what it can be worked out from (the grade without it).
    if (!(await callerMayUse(req, "attendance"))) for (const c of all) Object.assign(c, { attendancePercent: null, academicPercent: null, attendanceWeightPercent: 0 });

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
          last_name
        )
      `)
      .eq("course_id", course_id as string)
      // Dropped students left the class; the course roster, at-risk report
      // and every other list only show active enrollments.
      .eq("status", "active");

    if (enrollmentsError) throw enrollmentsError;

    const studentIds = (enrollments || []).map((e: any) => e.student_id);

    // Unpublished quizzes with results: in no average below, and the page says so.
    const unpublished_quizzes = await resultsNotCounted(course_id as string);

    if (studentIds.length === 0) {
      return res.json({ course_id, assignments, students: [], unpublished_quizzes });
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
          course_average: breakdown.overallPercent,
          quizzes_waiting: breakdown.quizzesWaiting,
          grades,
        };
      })
    );

    res.json({
      course_id,
      assignments,
      students,
      unpublished_quizzes,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// GET /gradebook/left?course_id=X — the students who left the course in the
// past year, with their grades as they were that day: a kept copy
// (course-leavers.sql), so nothing done since shows and nothing can be changed.
router.get("/gradebook/left", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const courseId = typeof req.query.course_id === "string" ? req.query.course_id : "";
    if (!courseId) {
      return res.status(400).json({ error: "course_id is required" });
    }
    const access = await assertCourseTeacherOrAdmin(req, courseId);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }
    const [students, attendanceOn] = await Promise.all([leaversOf(courseId), callerMayUse(req, "attendance")]);
    return res.json({ days: LEAVER_GRADES_DAYS, students: attendanceOn ? students : students.map((s) => ({ ...s, grades: s.grades && { ...s.grades, attendance: null } })) });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST /transcripts/release — admin sends transcript-available notifications to all students
router.post("/transcripts/release", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" }); return;
  }
  if (!req.schoolId) { res.status(403).json({ error: "No school" }); return; }

  const { semester, message } = req.body;

  // Every student of the school by membership (one working in another of
  // their schools right now is still a student here), through the shared
  // delivery: their "grades" choice, language, the school's name, e-mail.
  let students: string[];
  try {
    students = await schoolMemberIds(req.schoolId, ["student"]);
  } catch {
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return;
  }
  const semesterText = typeof semester === "string" ? semester.trim().slice(0, 100) : "";
  const note = typeof message === "string" ? message.trim().slice(0, 2000) : "";
  if (students.length > 0) {
    dispatch({
      recipients: students.map((userId) => ({ userId })),
      type: "transcript_released",
      category: "grades",
      title: semesterText ? msg("notifications.transcript.title_semester", { semester: semesterText }) : msg("notifications.transcript.title"),
      // The admin's own message is sent as written.
      body: note || msg("notifications.transcript.body"),
      link: "/dashboard/student/transcript",
      schoolId: req.schoolId,
      // Pressing Release twice doesn't notify twice.
      dedupeKey: `transcripts_released:${req.schoolId}:${semesterText}`,
      dedupeWindowSeconds: 600,
    });
  }

  res.json({ success: true, notified: students.length });
});

// POST /transcripts/verify (public) lives in transcript-shares.ts: it takes a
// share code the student handed out, not their email + student ID.

// ─── GET /grades/recent — the caller's own most recently graded work ────────
router.get("/grades/recent", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const limit = Math.min(20, Math.max(1, parseInt(String(req.query.limit ?? "5"), 10) || 5));

  // Work in the school they are working in (a student of two schools sees
  // each school's grades there).
  const { data, error } = await supabaseAdmin
    .from("submissions")
    .select("id, grade, graded_at, assignments:assignment_id!inner ( title, points_possible, courses:course_id!inner ( title, school_id ) )")
    .eq("student_id", learnerIdOf(req.userId))
    .eq("status", "graded")
    .eq("assignments.courses.school_id", req.schoolId ?? NO_SCHOOL)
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
      // No maximum: no percentage (18 was shown as 18/100). It doesn't count towards averages either (lib/gradingEngine).
      maxScore: s.assignments?.points_possible ?? null,
      gradedAt: s.graded_at,
    }))
  );
});

export default router;
