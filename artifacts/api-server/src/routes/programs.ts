import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { enrollStudentInCourse } from "../lib/enrollment";
import { notifyUsers } from "../lib/notifications";
import { msg } from "../i18n";
import { logger } from "../lib/logger";

const router: IRouter = Router();

router.get("/programs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { data, error } = await supabaseAdmin
    .from("programs")
    .select("*")
    .eq("school_id", req.schoolId ?? "")
    .order("name");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  res.json((data ?? []).map(mapProgram));
});

router.post("/programs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { name, code, description, level } = req.body;

  if (!name) {
    res.status(400).json({ error: "name is required" });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("programs")
    .insert({
      school_id: req.schoolId,
      name,
      code: code ?? null,
      description: description ?? null,
      level: level ?? null,
      is_active: true,
    })
    .select()
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  res.status(201).json(mapProgram(data));
});

router.get("/programs/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  let query = supabaseAdmin.from("programs").select("*").eq("id", id);
  if (req.userRole !== "super_admin") {
    query = query.eq("school_id", req.schoolId ?? "");
  }

  const { data, error } = await query.single();

  if (error || !data) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  res.json(mapProgram(data));
});

// ─── GET /programs/:id/students — every student enrolled in any of the
// program's courses, deduplicated, with a per-course breakdown ──────────────
router.get("/programs/:id/students", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  let programQuery = supabaseAdmin.from("programs").select("id, school_id").eq("id", id);
  if (req.userRole !== "super_admin") {
    programQuery = programQuery.eq("school_id", req.schoolId ?? "");
  }
  const { data: program } = await programQuery.maybeSingle();
  if (!program) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  const { data: courses } = await supabaseAdmin
    .from("courses")
    .select("id, title, code")
    .eq("program_id", id)
    .eq("school_id", program.school_id as string);

  const courseIds = (courses ?? []).map((c) => c.id as string);
  if (courseIds.length === 0) {
    res.json([]);
    return;
  }

  const { data: enrollments, error } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id, course_id")
    .in("course_id", courseIds)
    .eq("status", "active");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const courseById = new Map((courses ?? []).map((c) => [c.id, c]));
  const studentMap = new Map<string, { studentId: string; courses: { id: string; title: string; code: string | null }[] }>();
  for (const e of enrollments ?? []) {
    const entry = studentMap.get(e.student_id as string) ?? { studentId: e.student_id as string, courses: [] };
    const c = courseById.get(e.course_id as string);
    if (c) entry.courses.push({ id: c.id as string, title: c.title as string, code: (c.code as string) ?? null });
    studentMap.set(e.student_id as string, entry);
  }

  const studentIds = Array.from(studentMap.keys());
  if (studentIds.length === 0) {
    res.json([]);
    return;
  }

  const { data: profiles } = await supabaseAdmin.from("profiles").select("*").in("id", studentIds);

  res.json(
    (profiles ?? []).map((p) => ({
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
      avatarUrl: p.avatar_url,
      courses: studentMap.get(p.id as string)?.courses ?? [],
    }))
  );
});

router.patch("/programs/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { name, code, description, level, isActive } = req.body;

  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (code !== undefined) updates.code = code;
  if (description !== undefined) updates.description = description;
  if (level !== undefined) updates.level = level;
  if (isActive !== undefined) updates.is_active = isActive;

  let query = supabaseAdmin.from("programs").update(updates).eq("id", id);
  if (req.userRole !== "super_admin") {
    query = query.eq("school_id", req.schoolId ?? "");
  }

  const { data, error } = await query.select().single();

  if (error || !data) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  res.json(mapProgram(data));
});

router.delete("/programs/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const detachCourses = req.query.detachCourses === "1" || req.query.detachCourses === "true";

  try {
    let lookup = supabaseAdmin.from("programs").select("id, school_id, name").eq("id", id);
    if (req.userRole !== "super_admin") lookup = lookup.eq("school_id", req.schoolId ?? "");
    const { data: program, error: lookupErr } = await lookup.maybeSingle();
    if (lookupErr && !/invalid input syntax/i.test(lookupErr.message ?? "")) throw lookupErr;
    if (!program) {
      res.status(404).json({ error: "Program not found" });
      return;
    }
    const schoolId = program.school_id as string;

    // Deleting a program cascades to its tuition plans and their student
    // charges/payments, and its chat channel. Never destroy that history:
    // a program with applications, tuition records or chat messages is
    // archived instead. Courses can be kept (detached) on request.
    const count = async (q: PromiseLike<{ count: number | null; error: { message?: string } | null }>) => {
      const { count: n, error } = await q;
      if (error) throw error;
      return n ?? 0;
    };
    const { data: plans, error: plansErr } = await supabaseAdmin.from("tuition_plans").select("id").eq("program_id", id);
    if (plansErr) throw plansErr;
    const planIds = (plans ?? []).map((p) => p.id as string);
    const { data: channels, error: chErr } = await supabaseAdmin.from("chat_channels").select("id").eq("program_id", id);
    if (chErr) throw chErr;
    const channelIds = (channels ?? []).map((c) => c.id as string);

    const [courses, applications, paymentsByProgram, paymentsByPlan, chatMessages] = await Promise.all([
      count(supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("program_id", id)),
      count(supabaseAdmin.from("student_applications").select("id", { count: "exact", head: true }).eq("program_id", id)),
      count(supabaseAdmin.from("tuition_payments").select("id", { count: "exact", head: true }).eq("program_id", id)),
      planIds.length
        ? count(supabaseAdmin.from("tuition_payments").select("id", { count: "exact", head: true }).in("tuition_plan_id", planIds))
        : Promise.resolve(0),
      channelIds.length
        ? count(supabaseAdmin.from("chat_messages").select("id", { count: "exact", head: true }).in("channel_id", channelIds))
        : Promise.resolve(0),
    ]);
    const tuitionRecords = Math.max(paymentsByProgram, paymentsByPlan);

    if (applications > 0 || tuitionRecords > 0 || chatMessages > 0) {
      res.status(409).json({
        code: "program_has_history",
        error: "This program has applications, tuition records or chat history, so it can't be deleted. Archive it instead to hide it.",
        counts: { courses, applications, tuitionRecords, chatMessages },
      });
      return;
    }
    if (courses > 0 && !detachCourses) {
      res.status(409).json({
        code: "program_has_courses",
        error: `This program still has ${courses} course(s).`,
        counts: { courses, applications, tuitionRecords, chatMessages },
      });
      return;
    }
    if (courses > 0) {
      const { error: detachErr } = await supabaseAdmin
        .from("courses")
        .update({ program_id: null })
        .eq("program_id", id)
        .eq("school_id", schoolId);
      if (detachErr) throw detachErr;
    }

    const { error } = await supabaseAdmin.from("programs").delete().eq("id", id).eq("school_id", schoolId);
    if (error) throw error;
    res.sendStatus(204);
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err), programId: id }, "[programs] delete failed");
    res.status(500).json({ error: "Couldn't delete the program. Try again, or archive it instead." });
  }
});

// ─── POST /programs/:id/enroll-student ────────────────────────────────────────
// Retroactively places a student into a program -- e.g. a transferring
// student invited without a program picked at invite time. Enrolls them in
// every course currently in the program via the normal cascade helper.
router.post(
  "/programs/:id/enroll-student",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (req.userRole !== "admin" && req.userRole !== "super_admin" && req.userRole !== "teacher") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { studentId } = req.body as { studentId?: string };

    if (!studentId) {
      res.status(400).json({ error: "studentId is required" });
      return;
    }

    const { data: program } = await supabaseAdmin
      .from("programs")
      .select("id, name")
      .eq("id", id)
      .eq("school_id", req.schoolId ?? "")
      .maybeSingle();
    if (!program) {
      res.status(404).json({ error: "Program not found" });
      return;
    }

    const { data: student } = await supabaseAdmin
      .from("profiles")
      .select("id, role, school_id")
      .eq("id", studentId)
      .maybeSingle();
    if (!student || student.school_id !== req.schoolId || student.role !== "student") {
      res.status(404).json({ error: "Student not found in your school" });
      return;
    }

    const { data: courses, error: coursesError } = await supabaseAdmin
      .from("courses")
      .select("id")
      .eq("program_id", id)
      .eq("school_id", req.schoolId ?? "");

    if (coursesError) {
      res.status(500).json({ error: coursesError.message });
      return;
    }

    for (const course of courses ?? []) {
      await enrollStudentInCourse(course.id as string, studentId);
    }

    notifyUsers({
      userIds: [studentId],
      type: "program_enrolled",
      category: "enrollment",
      title: msg("notifications.program_enrolled.title"),
      body: msg("notifications.program_enrolled.body", { program: program.name }),
      link: "/dashboard/student",
    }).catch((err) => logger.error({ err }, "Failed to notify student of program enrollment"));

    res.json({ success: true, enrolledCourses: (courses ?? []).length });
  }
);

function mapProgram(p: Record<string, unknown>) {
  return {
    id: p.id,
    schoolId: p.school_id,
    name: p.name,
    code: p.code,
    description: p.description,
    level: p.level,
    isActive: p.is_active,
  };
}

export default router;
