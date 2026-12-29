import { firstKept, studentsNow } from "../lib/courseLeavers";
import { Router, type IRouter } from "express";
import { withoutHiddenCourses } from "../lib/deletedPrograms";
import { attendancePercentOf, tallyAttendance } from "../lib/attendanceStats";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { countMembersWithRole, memberProfiles } from "../lib/memberships";

const router: IRouter = Router();

/**
 * A mark as a percentage of what the work was worth. The pages show these
 * figures with a "%" and grade letters: the raw points were averaged, so
 * 18 out of 20 counted as 18%. Null when the work is worth no points.
 */
function percentOf(grade: unknown, pointsPossible: unknown): number | null {
  const possible = Number(pointsPossible ?? 0);
  return grade === null || grade === undefined || !(possible > 0) ? null : (Number(grade) / possible) * 100;
}

// ─── GET /analytics/admin ────────────────────────────────────────────────────

router.get("/analytics/admin", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const schoolId = req.schoolId ?? "";

  try {
    // ── Enrollments over time (last 12 months) ──────────────────────────────
    // Counted from the 1st of this month: "today minus N months" on the
    // 29th-31st lands in the wrong month (31 March minus one month is "31
    // February" = 3 March), so months went missing from the chart.
    const today = new Date();
    const monthStart = (back: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1));
    const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const twelveMonthsAgo = monthStart(11);

    const { data: enrollmentRows } = await supabaseAdmin
      .from("course_enrollments")
      .select("course_id, enrolled_at, courses!inner(school_id)")
      .eq("courses.school_id", schoolId)
      .gte("enrolled_at", twelveMonthsAgo.toISOString())
      .eq("status", "active");

    // Bucket by YYYY-MM
    const buckets: Record<string, number> = {};
    // Pre-fill all 12 months with 0
    for (let i = 11; i >= 0; i--) buckets[monthKey(monthStart(i))] = 0;
    for (const row of await withoutHiddenCourses((enrollmentRows ?? []) as Record<string, unknown>[])) {
      const key = monthKey(new Date((row as any).enrolled_at));
      if (key in buckets) buckets[key]++;
    }
    const enrollments_over_time = Object.entries(buckets)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, count]) => ({ month, count }));

    // ── Application funnel ──────────────────────────────────────────────────
    const [
      { count: submitted },
      { count: under_review },
      { count: approved },
      { count: rejected },
    ] = await Promise.all([
      supabaseAdmin.from("student_applications").select("*", { count: "exact", head: true }).eq("school_id", schoolId).eq("status", "submitted"),
      supabaseAdmin.from("student_applications").select("*", { count: "exact", head: true }).eq("school_id", schoolId).eq("status", "under_review"),
      supabaseAdmin.from("student_applications").select("*", { count: "exact", head: true }).eq("school_id", schoolId).eq("status", "approved"),
      supabaseAdmin.from("student_applications").select("*", { count: "exact", head: true }).eq("school_id", schoolId).eq("status", "rejected"),
    ]);
    const application_funnel = {
      submitted: submitted ?? 0,
      under_review: under_review ?? 0,
      approved: approved ?? 0,
      rejected: rejected ?? 0,
    };

    // ── Top 5 courses ───────────────────────────────────────────────────────
    const { data: courseRows } = await supabaseAdmin
      .from("courses")
      .select("id, title")
      .eq("school_id", schoolId);

    // Not the courses of a program in Deleted programs, here and below.
    const courseList = await withoutHiddenCourses(courseRows ?? [], "id");
    const courseIds = courseList.map((c: any) => c.id as string);

    let top_courses: { course_id: string; name: string; enrolled_count: number; avg_grade: number | null }[] = [];

    if (courseIds.length > 0) {
      // Enrollment counts per course
      const { data: enrollData } = await supabaseAdmin
        .from("course_enrollments")
        .select("course_id")
        .in("course_id", courseIds)
        .eq("status", "active");

      const enrollCount: Record<string, number> = {};
      for (const e of enrollData ?? []) {
        enrollCount[(e as any).course_id] = (enrollCount[(e as any).course_id] ?? 0) + 1;
      }

      // Avg grades per course via submissions -> assignments
      const { data: assignRows } = await supabaseAdmin
        .from("assignments")
        .select("id, course_id, points_possible")
        .eq("is_published", true)
        .in("course_id", courseIds);

      const assignToCourse: Record<string, string> = {};
      const pointsOf = new Map<string, unknown>();
      for (const a of assignRows ?? []) {
        pointsOf.set(a.id as string, a.points_possible);
        assignToCourse[(a as any).id] = (a as any).course_id;
      }

      const assignIds = Object.keys(assignToCourse);
      const gradesByCourse: Record<string, number[]> = {};

      if (assignIds.length > 0) {
        const { data: subRows } = await supabaseAdmin
          .from("submissions")
          .select("assignment_id, grade")
          .in("assignment_id", assignIds)
          .not("grade", "is", null);

        for (const s of subRows ?? []) {
          const cid = assignToCourse[(s as any).assignment_id];
          const percent = percentOf(s.grade, pointsOf.get(s.assignment_id as string));
          if (percent === null) continue;
          if (!gradesByCourse[cid]) gradesByCourse[cid] = [];
          gradesByCourse[cid].push(percent);
        }
      }

      top_courses = courseList
        .map((c: any) => {
          const grades = gradesByCourse[c.id] ?? [];
          const avg_grade = grades.length > 0 ? grades.reduce((a, b) => a + b, 0) / grades.length : null;
          return {
            course_id: c.id as string,
            name: c.title as string,
            enrolled_count: enrollCount[c.id] ?? 0,
            avg_grade: avg_grade !== null ? Math.round(avg_grade * 10) / 10 : null,
          };
        })
        .sort((a: any, b: any) => b.enrolled_count - a.enrolled_count)
        .slice(0, 5);
    }

    // ── Student activity ────────────────────────────────────────────────────
    const oneWeekAgo = new Date();
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

    // Scoped to this school's assignments — previously counted every
    // submission on the platform, so the number leaked (and was wrong for)
    // every other school's activity.
    let active_this_week: number | null = 0;
    if (courseIds.length > 0) {
      const { data: weekAssigns } = await supabaseAdmin
        .from("assignments")
        .select("id")
        .in("course_id", courseIds);
      const weekAssignIds = (weekAssigns ?? []).map((a: any) => a.id as string);
      if (weekAssignIds.length > 0) {
        const { count } = await supabaseAdmin
          .from("submissions")
          .select("student_id", { count: "exact", head: true })
          .in("assignment_id", weekAssignIds)
          .gte("submitted_at", oneWeekAgo.toISOString());
        active_this_week = count;
      }
    }

    // Avg assignments submitted per student
    let avg_assignments_submitted = 0;
    // By membership: a student working in another of their schools right now is still a student here.
    const totalStudentsCount = schoolId ? await countMembersWithRole(schoolId, "student") : 0;

    if ((totalStudentsCount ?? 0) > 0 && courseIds.length > 0) {
      const allAssignIds: string[] = [];
      const { data: allAssigns } = await supabaseAdmin
        .from("assignments")
        .select("id")
        .in("course_id", courseIds);
      allAssignIds.push(...(allAssigns ?? []).map((a: any) => a.id as string));

      if (allAssignIds.length > 0) {
        const { count: totalSubs } = await supabaseAdmin
          .from("submissions")
          .select("*", { count: "exact", head: true })
          .in("assignment_id", allAssignIds);

        avg_assignments_submitted = Math.round(((totalSubs ?? 0) / (totalStudentsCount ?? 1)) * 10) / 10;
      }
    }

    const student_activity = {
      active_this_week: active_this_week ?? 0,
      avg_assignments_submitted,
    };

    // ── Teacher performance ─────────────────────────────────────────────────
    const teacherList = schoolId ? await memberProfiles(schoolId, "teacher", "id, first_name, last_name") : [];
    let teacher_performance: { teacher_id: string; name: string; courses: number; avg_student_grade: number | null }[] = [];

    if (teacherList.length > 0) {
      const teacherIds = teacherList.map((t: any) => t.id as string);

      const { data: teacherCourses } = await supabaseAdmin
        .from("courses")
        .select("id, teacher_id")
        .eq("school_id", schoolId)
        .in("teacher_id", teacherIds);

      const coursesByTeacher: Record<string, string[]> = {};
      for (const c of await withoutHiddenCourses(teacherCourses ?? [], "id")) {
        if (!coursesByTeacher[(c as any).teacher_id]) coursesByTeacher[(c as any).teacher_id] = [];
        coursesByTeacher[(c as any).teacher_id].push((c as any).id as string);
      }

      // Grades per teacher
      const gradesByTeacher: Record<string, number[]> = {};
      const allTeacherCourseIds = Object.values(coursesByTeacher).flat();

      if (allTeacherCourseIds.length > 0) {
        const { data: tAssigns } = await supabaseAdmin
          .from("assignments")
          .select("id, course_id, points_possible")
          .eq("is_published", true)
          .in("course_id", allTeacherCourseIds);

        const tAssignToCourse: Record<string, string> = {};
        const tPointsOf = new Map<string, unknown>();
        for (const a of tAssigns ?? []) {
          tPointsOf.set(a.id as string, a.points_possible);
          tAssignToCourse[(a as any).id] = (a as any).course_id;
        }

        const tAssignIds = Object.keys(tAssignToCourse);
        if (tAssignIds.length > 0) {
          const { data: tSubs } = await supabaseAdmin
            .from("submissions")
            .select("assignment_id, grade")
            .in("assignment_id", tAssignIds)
            .not("grade", "is", null);

          // Map course -> teacher
          const courseToTeacher: Record<string, string> = {};
          for (const [tid, cids] of Object.entries(coursesByTeacher)) {
            for (const cid of cids) courseToTeacher[cid] = tid;
          }

          for (const s of tSubs ?? []) {
            const cid = tAssignToCourse[(s as any).assignment_id];
            const tid = courseToTeacher[cid];
            const percent = percentOf(s.grade, tPointsOf.get(s.assignment_id as string));
            if (tid && percent !== null) {
              if (!gradesByTeacher[tid]) gradesByTeacher[tid] = [];
              gradesByTeacher[tid].push(percent);
            }
          }
        }
      }

      teacher_performance = teacherList.map((t: any) => {
        const name = t.full_name ?? (`${t.first_name ?? ""} ${t.last_name ?? ""}`.trim() || "Unknown");
        const grades = gradesByTeacher[t.id] ?? [];
        const avg = grades.length > 0 ? Math.round((grades.reduce((a, b) => a + b, 0) / grades.length) * 10) / 10 : null;
        return {
          teacher_id: t.id as string,
          name,
          courses: (coursesByTeacher[t.id] ?? []).length,
          avg_student_grade: avg,
        };
      });
    }

    res.json({
      enrollments_over_time,
      application_funnel,
      top_courses,
      student_activity,
      teacher_performance,
    });
  } catch (err: any) {
    console.error("[analytics/admin]", err);
    res.status(500).json({ error: err?.message ?? "Internal server error" });
  }
});

// ─── GET /analytics/teacher ──────────────────────────────────────────────────

router.get("/analytics/teacher", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (role !== "teacher" && role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const userId = req.userId ?? "";
  const schoolId = req.schoolId ?? "";

  try {
    // Teacher's courses
    const { data: myCourseRows } = await supabaseAdmin
      .from("courses")
      .select("id, title")
      .eq("school_id", schoolId)
      .eq("teacher_id", userId);

    // Not the courses of a program in Deleted programs.
    const myCourses = await withoutHiddenCourses((myCourseRows ?? []) as Record<string, unknown>[], "id");
    const myCourseIds = myCourses.map((c: any) => c.id as string);

    // ── Per-course stats ────────────────────────────────────────────────────
    let courses: {
      course_id: string;
      name: string;
      enrolled_count: number;
      avg_grade: number | null;
      assignment_completion_rate: number | null;
      attendance_rate: number | null;
      quiz_avg_score: number | null;
    }[] = [];

    if (myCourseIds.length > 0) {
      // Enrollment counts
      const { data: enrollData } = await supabaseAdmin
        .from("course_enrollments")
        .select("course_id, student_id")
        .in("course_id", myCourseIds)
        .eq("status", "active");

      const enrollByCourse: Record<string, string[]> = {};
      for (const e of enrollData ?? []) {
        if (!enrollByCourse[(e as any).course_id]) enrollByCourse[(e as any).course_id] = [];
        enrollByCourse[(e as any).course_id].push((e as any).student_id as string);
      }

      // Assignments
      const { data: assignData } = await supabaseAdmin
        .from("assignments")
        .select("id, course_id, points_possible")
        .eq("is_published", true)
        .in("course_id", myCourseIds);

      const assignByCourse: Record<string, string[]> = {};
      const assignToCourse: Record<string, string> = {};
      const pointsOf = new Map<string, unknown>();
      for (const a of assignData ?? []) {
        pointsOf.set(a.id as string, a.points_possible);
        if (!assignByCourse[(a as any).course_id]) assignByCourse[(a as any).course_id] = [];
        assignByCourse[(a as any).course_id].push((a as any).id as string);
        assignToCourse[(a as any).id] = (a as any).course_id;
      }

      const allAssignIds = Object.keys(assignToCourse);
      // The figures are about the students who take the course now.
      const now = await studentsNow("teacher", myCourseIds);
      let subRows: any[] = [];
      if (allAssignIds.length > 0) {
        const { data } = await supabaseAdmin
          .from("submissions")
          .select("assignment_id, student_id, grade, submitted_at")
          .in("assignment_id", allAssignIds);
        subRows = (data ?? []).filter((s) => now(assignToCourse[s.assignment_id as string], s.student_id));
      }

      // Submissions grouped by course
      const subsByCourse: Record<string, typeof subRows> = {};
      for (const s of subRows) {
        const cid = assignToCourse[s.assignment_id];
        if (!subsByCourse[cid]) subsByCourse[cid] = [];
        subsByCourse[cid].push(s);
      }

      // Attendance
      const { data: attendanceData } = await supabaseAdmin
        .from("attendance")
        .select("course_id, student_id, status, session_date")
        .in("course_id", myCourseIds);

      const attendByCourse: Record<string, any[]> = {};
      for (const a of attendanceData ?? []) {
        if (!attendByCourse[(a as any).course_id]) attendByCourse[(a as any).course_id] = [];
        attendByCourse[(a as any).course_id].push(a);
      }

      // Quiz scores
      const { data: quizAttempts } = await supabaseAdmin
        .from("quiz_attempts")
        .select("quiz_id, student_id, score, quizzes!inner(course_id, is_published)")
        .in("quizzes.course_id", myCourseIds)
        // An unpublished quiz (or assignment) counts in no average.
        .eq("quizzes.is_published", true)
        // Unfinished attempts have no score yet.
        .in("status", ["submitted", "graded"]);

      const quizScoresByCourse: Record<string, number[]> = {};
      for (const qa of quizAttempts ?? []) {
        const cid = (qa as any).quizzes?.course_id;
        if (cid && now(cid, (qa as any).student_id)) {
          if (!quizScoresByCourse[cid]) quizScoresByCourse[cid] = [];
          quizScoresByCourse[cid].push((qa as any).score as number);
        }
      }

      courses = myCourses.map((c: any) => {
        const enrolled = enrollByCourse[c.id] ?? [];
        const enrolledCount = enrolled.length;
        const courseAssigns = assignByCourse[c.id] ?? [];
        const courseSubs = subsByCourse[c.id] ?? [];

        // Avg grade
        const grades = courseSubs.map((s) => percentOf(s.grade, pointsOf.get(s.assignment_id))).filter((p): p is number => p !== null);
        const avg_grade = grades.length > 0 ? Math.round((grades.reduce((a, b) => a + b, 0) / grades.length) * 10) / 10 : null;

        // Assignment completion rate: % of enrolled students who submitted each assignment on avg
        let assignment_completion_rate: number | null = null;
        if (courseAssigns.length > 0 && enrolledCount > 0) {
          const submittedPerAssign = courseAssigns.map((aid) => {
            const uniq = new Set(courseSubs.filter((s) => s.assignment_id === aid).map((s) => s.student_id));
            return uniq.size;
          });
          const avgSubmitted = submittedPerAssign.reduce((a, b) => a + b, 0) / courseAssigns.length;
          assignment_completion_rate = Math.round((avgSubmitted / enrolledCount) * 1000) / 10;
        }

        // Attendance rate
        // Same definition as the at-risk list and progress reports
        // (lib/attendance.ts): present + late attended, excused and
        // unmarked sessions not counted.
        let attendance_rate: number | null = null;
        const attendRecords = attendByCourse[c.id] ?? [];
        if (attendRecords.length > 0 && enrolledCount > 0) {
          const pct = attendancePercentOf(tallyAttendance(attendRecords));
          attendance_rate = pct === null ? null : Math.round(pct * 10) / 10;
        }

        // Quiz avg score
        const qScores = quizScoresByCourse[c.id] ?? [];
        const quiz_avg_score = qScores.length > 0 ? Math.round((qScores.reduce((a, b) => a + b, 0) / qScores.length) * 10) / 10 : null;

        return {
          course_id: c.id as string,
          name: c.title as string,
          enrolled_count: enrolledCount,
          avg_grade,
          assignment_completion_rate,
          attendance_rate,
          quiz_avg_score,
        };
      });
    }

    // ── Grade distribution (across all teacher's courses) ──────────────────
    const allAssignIdsForDist: string[] = [];
    for (const c of myCourses) {
      // already computed above, but re-derive from myCourseIds
    }

    let allGrades: number[] = [];
    if (myCourseIds.length > 0) {
      const { data: dAssigns } = await supabaseAdmin
        .from("assignments")
        .select("id, course_id, points_possible")
        .eq("is_published", true)
        .in("course_id", myCourseIds);
      const dAssignIds = (dAssigns ?? []).map((a: any) => a.id as string);
      const dPointsOf = new Map((dAssigns ?? []).map((a) => [a.id as string, a.points_possible as unknown]));

      if (dAssignIds.length > 0) {
        const { data: dSubs } = await supabaseAdmin
          .from("submissions")
          .select("assignment_id, student_id, grade")
          .in("assignment_id", dAssignIds)
          .not("grade", "is", null);
        const now = await studentsNow("teacher", myCourseIds);
        const dCourseOf = new Map((dAssigns ?? []).map((a) => [a.id as string, a.course_id as string]));

        allGrades = (dSubs ?? []).filter((s) => now(dCourseOf.get(s.assignment_id as string), s.student_id)).map((s) => percentOf(s.grade, dPointsOf.get(s.assignment_id as string))).filter((p): p is number => p !== null);
      }
    }

    const grade_distribution = { A: 0, B: 0, C: 0, D: 0, F: 0 };
    for (const g of allGrades) {
      if (g >= 90) grade_distribution.A++;
      else if (g >= 80) grade_distribution.B++;
      else if (g >= 70) grade_distribution.C++;
      else if (g >= 60) grade_distribution.D++;
      else grade_distribution.F++;
    }

    // ── Recent submissions ──────────────────────────────────────────────────
    let recent_submissions: { student_name: string; assignment_title: string; submitted_at: string; grade: number | null }[] = [];

    if (myCourseIds.length > 0) {
      const { data: rAssigns } = await supabaseAdmin
        .from("assignments")
        .select("id, title, course_id, points_possible")
        .in("course_id", myCourseIds);
      const rCourseOf = new Map((rAssigns ?? []).map((a) => [a.id as string, a.course_id as string]));

      const assignIdToTitle: Record<string, string> = {};
      const rPointsOf = new Map<string, unknown>();
      for (const a of rAssigns ?? []) {
        assignIdToTitle[(a as any).id] = (a as any).title as string;
        rPointsOf.set(a.id as string, a.points_possible);
      }

      const rAssignIds = Object.keys(assignIdToTitle);
      if (rAssignIds.length > 0) {
        const now = await studentsNow("teacher", myCourseIds);
        const rSubs = await firstKept<any>(
          10,
          (from, to) => supabaseAdmin
            .from("submissions")
            // profiles has no full_name column — selecting it made PostgREST
            // reject the whole query, so recent_submissions was always [].
            .select("assignment_id, student_id, submitted_at, grade, profiles:student_id(first_name, last_name), assignments:assignment_id!inner(course_id)")
            .in("assignments.course_id", myCourseIds)
            .order("submitted_at", { ascending: false, nullsFirst: false })
            .order("id")
            .range(from, to),
          (s) => now(rCourseOf.get(s.assignment_id), s.student_id)
        );

        recent_submissions = rSubs.map((s: any) => {
          const profile = Array.isArray(s.profiles) ? s.profiles[0] : s.profiles;
          const name = `${profile?.first_name ?? ""} ${profile?.last_name ?? ""}`.trim() || "Unknown";
          const percent = percentOf(s.grade, rPointsOf.get(s.assignment_id));
          return {
            student_name: name,
            assignment_title: assignIdToTitle[s.assignment_id] ?? "Unknown",
            submitted_at: s.submitted_at as string,
            grade: percent === null ? null : Math.round(percent * 10) / 10,
          };
        });
      }
    }

    res.json({
      courses,
      grade_distribution,
      recent_submissions,
    });
  } catch (err: any) {
    console.error("[analytics/teacher]", err);
    res.status(500).json({ error: err?.message ?? "Internal server error" });
  }
});

// ─── GET /analytics/admin/teacher-activity ───────────────────────────────────
// A ranking of every teacher's platform activity — forum posts/replies, quizzes
// created, chat messages sent, resources uploaded, and login history — so an
// admin can see who's actually using the platform vs. who's dormant.

router.get(
  "/analytics/admin/teacher-activity",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (role !== "admin" && role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const schoolId = req.schoolId ?? "";

    try {
      // The school's teachers by membership (also those working in another
      // of their schools right now). Everything counted below is what they
      // did in THIS school: someone who teaches in two schools used to bring
      // their forum replies, uploads, chat messages and sign-ins from the
      // other school into this school's ranking.
      const teachers = schoolId ? await memberProfiles(schoolId, "teacher", "id, first_name, last_name, avatar_url, online_at") : [];
      if (teachers.length === 0) {
        res.json({ teachers: [] });
        return;
      }
      const teacherIds = teachers.map((t) => t.id as string);

      const { data: courseRows } = await supabaseAdmin
        .from("courses")
        .select("id, teacher_id")
        .eq("school_id", schoolId)
        .in("teacher_id", teacherIds);

      const courseIds = (courseRows ?? []).map((c) => c.id as string);
      const teacherByCourse: Record<string, string> = {};
      for (const c of courseRows ?? []) {
        teacherByCourse[c.id as string] = c.teacher_id as string;
      }

      const countByTeacher = () => new Map(teacherIds.map((id) => [id, 0]));

      // Forum posts (topics) — attributable directly to the author, school-wide.
      // forum.ts writes the author to `posted_by`; `author_id` is a legacy
      // column from the original schema that nothing populates, so counting
      // on it reported 0 forum activity for every teacher.
      const forumPosts = countByTeacher();
      const { data: topicRows } = await supabaseAdmin
        .from("forum_topics")
        .select("posted_by")
        .eq("school_id", schoolId)
        .in("posted_by", teacherIds);
      for (const t of topicRows ?? []) {
        const id = t.posted_by as string;
        forumPosts.set(id, (forumPosts.get(id) ?? 0) + 1);
      }

      // Forum replies (comments) — comments don't carry school_id directly,
      // so scope by author being one of this school's teachers.
      const forumReplies = countByTeacher();
      const { data: commentRows } = await supabaseAdmin
        .from("forum_comments")
        .select("posted_by, forum_topics!inner(school_id)")
        .eq("forum_topics.school_id", schoolId)
        .in("posted_by", teacherIds);
      for (const c of commentRows ?? []) {
        const id = c.posted_by as string;
        forumReplies.set(id, (forumReplies.get(id) ?? 0) + 1);
      }

      // Quizzes created — scoped to their own courses.
      const quizzesCreated = countByTeacher();
      if (courseIds.length > 0) {
        const { data: quizRows } = await supabaseAdmin
          .from("quizzes")
          .select("created_by, course_id")
          .in("course_id", courseIds);
        for (const q of quizRows ?? []) {
          const id = (q.created_by as string) ?? teacherByCourse[q.course_id as string];
          if (id && quizzesCreated.has(id)) quizzesCreated.set(id, (quizzesCreated.get(id) ?? 0) + 1);
        }
      }

      // Resources uploaded — course resources they own.
      const resourcesUploaded = countByTeacher();
      const { data: resourceRows } = await supabaseAdmin
        .from("course_resources")
        .select("uploaded_by, courses!inner(school_id)")
        .eq("courses.school_id", schoolId)
        .in("uploaded_by", teacherIds);
      for (const r of resourceRows ?? []) {
        const id = r.uploaded_by as string;
        resourcesUploaded.set(id, (resourcesUploaded.get(id) ?? 0) + 1);
      }

      // Chat messages sent — how much they're actually talking to students.
      const chatMessages = countByTeacher();
      const { data: messageRows } = await supabaseAdmin
        .from("chat_messages")
        .select("sender_id, chat_channels!inner(school_id)")
        .eq("chat_channels.school_id", schoolId)
        .in("sender_id", teacherIds);
      for (const m of messageRows ?? []) {
        const id = m.sender_id as string;
        chatMessages.set(id, (chatMessages.get(id) ?? 0) + 1);
      }

      // Login history — count + most recent, from the activity log (see
      // POST /activity-log, called on every client-side sign-in).
      const loginCount = countByTeacher();
      const lastLogin = new Map<string, string | null>(teacherIds.map((id) => [id, null]));
      const { data: loginRows } = await supabaseAdmin
        .from("platform_audit_log")
        .select("performed_by, created_at")
        .eq("action", "login")
        .in("performed_by", teacherIds)
        .order("created_at", { ascending: false });
      for (const l of loginRows ?? []) {
        const id = l.performed_by as string;
        loginCount.set(id, (loginCount.get(id) ?? 0) + 1);
        if (!lastLogin.get(id)) lastLogin.set(id, l.created_at as string);
      }

      const result = teachers
        .map((t) => {
          const id = t.id as string;
          const name = `${t.first_name ?? ""} ${t.last_name ?? ""}`.trim() || "Unknown";
          const activity = {
            forumPosts: forumPosts.get(id) ?? 0,
            forumReplies: forumReplies.get(id) ?? 0,
            quizzesCreated: quizzesCreated.get(id) ?? 0,
            resourcesUploaded: resourcesUploaded.get(id) ?? 0,
            chatMessages: chatMessages.get(id) ?? 0,
            loginCount: loginCount.get(id) ?? 0,
          };
          const activityScore =
            activity.forumPosts * 3 +
            activity.forumReplies * 2 +
            activity.quizzesCreated * 5 +
            activity.resourcesUploaded * 4 +
            activity.chatMessages * 1 +
            activity.loginCount * 1;
          return {
            teacherId: id,
            name,
            avatarUrl: t.avatar_url as string | null,
            lastOnlineAt: (t.online_at as string) ?? null,
            lastLoginAt: lastLogin.get(id) ?? null,
            ...activity,
            activityScore,
          };
        })
        .sort((a, b) => b.activityScore - a.activityScore)
        .map((t, i) => ({ ...t, rank: i + 1 }));

      res.json({ teachers: result });
    } catch (err: any) {
      console.error("[analytics/admin/teacher-activity]", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

export default router;
