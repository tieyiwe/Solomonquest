import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { courseHere } from "../lib/courseAccess";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { sendResourceNotification } from "../lib/email";
import { recipientLocales, t } from "../i18n";
import { logger } from "../lib/logger";
import { optionalLink } from "../lib/safeUrl";

const router: IRouter = Router({ mergeParams: true });

function isTeacherOrAdmin(role?: string): boolean {
  return role === "teacher" || role === "admin" || role === "super_admin";
}

/**
 * Confirms the caller may modify resources on this course: a teacher must
 * own the course, an admin/super_admin must be in the same school (or be
 * super_admin, which spans schools). Previously there was no ownership
 * check at all here — any authenticated teacher/admin could add, edit, or
 * delete resources on ANY course in ANY school just by guessing/knowing its
 * id, a cross-tenant IDOR.
 */
async function assertCanManageCourseResources(
  courseId: string,
  userId: string,
  role: string | undefined,
  callerSchoolId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("teacher_id, school_id")
    .eq("id", courseId)
    .single();

  if (!course) return { ok: false, status: 404, error: "Course not found" };
  if (role === "super_admin") return { ok: true };
  if (role === "teacher") {
    if (course.teacher_id !== userId) return { ok: false, status: 403, error: "You do not teach this course" };
    // Their course in another of their schools: managed from that school.
    return !!callerSchoolId && callerSchoolId === course.school_id ? { ok: true } : { ok: false, status: 404, error: "Course not found" };
  }
  // admin: of the school the request acts in (req.schoolId), never re-read from the profile row.
  return role === "admin" && !!callerSchoolId && callerSchoolId === course.school_id
    ? { ok: true }
    : { ok: false, status: 403, error: "Forbidden" };
}

// GET /courses/:courseId/resources
router.get(
  "/courses/:courseId/resources",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const courseId = Array.isArray(req.params.courseId) ? req.params.courseId[0] : req.params.courseId;
    const { section } = req.query;

    // Previously unscoped: a teacher/admin from any school could view
    // another school's draft resources, and a student from any school could
    // view another school's published resources, just by knowing/guessing a
    // courseId. Teachers/admins must manage this specific course; students
    // must be actively enrolled in it.
    if (isTeacherOrAdmin(req.userRole)) {
      const access = await assertCanManageCourseResources(courseId, req.userId!, req.userRole, req.schoolId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
    } else {
      if (!(await courseHere(courseId, req))) {
        res.status(404).json({ error: "Course not found" });
        return;
      }
      const { data: enrollment } = await supabaseAdmin
        .from("course_enrollments")
        .select("course_id")
        .eq("course_id", courseId)
        .eq("student_id", req.userId ?? "")
        .eq("status", "active")
        .maybeSingle();
      if (!enrollment) {
        res.status(403).json({ error: "You are not enrolled in this course" });
        return;
      }
    }

    let query = supabaseAdmin
      .from("course_resources")
      .select("*")
      .eq("course_id", courseId)
      .order("created_at", { ascending: false });

    // Students only see published resources; teachers/admins see drafts too.
    if (!isTeacherOrAdmin(req.userRole)) {
      query = query.eq("is_published", true);
    }

    if (section) {
      query = query.eq("section", section as string);
    }

    const { data, error } = await query;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json(data ?? []);
  }
);

// POST /courses/:courseId/resources
router.post(
  "/courses/:courseId/resources",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (!isTeacherOrAdmin(role)) {
      res.status(403).json({ error: "Forbidden: teacher or admin only" });
      return;
    }

    const { courseId } = req.params;

    const access = await assertCanManageCourseResources(courseId, req.userId!, role, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const { title, description, resourceType, fileUrl, externalUrl, section, isPublished } =
      req.body;

    if (!title || !resourceType) {
      res.status(400).json({ error: "title and resourceType are required" });
      return;
    }
    // Students open these links (window.open runs a javascript: URL in the app's origin).
    if (!optionalLink(fileUrl).ok || !optionalLink(externalUrl).ok) {
      res.status(400).json({ error: "Links must be web addresses starting with https://" });
      return;
    }

    // Fetch course to get its title for notifications
    const { data: course, error: courseError } = await supabaseAdmin
      .from("courses")
      .select("id, title")
      .eq("id", courseId)
      .single();

    if (courseError || !course) {
      res.status(404).json({ error: "Course not found" });
      return;
    }

    const publishNow = isPublished === true;

    // Insert the resource
    const { data: resource, error: insertError } = await supabaseAdmin
      .from("course_resources")
      .insert({
        course_id: courseId,
        title,
        description: description ?? null,
        resource_type: resourceType,
        file_url: fileUrl ?? null,
        external_url: externalUrl ?? null,
        section: section ?? null,
        uploaded_by: req.userId,
        is_published: publishNow,
      })
      .select()
      .single();

    if (insertError) {
      res.status(400).json({ error: insertError.message });
      return;
    }

    if (publishNow) {
      await notifyStudentsOfResource(courseId, course.title as string, title, resourceType);
    }

    res.status(201).json(resource);
  }
);

// PATCH /courses/:courseId/resources/:id — edit or publish/unpublish a resource
router.patch(
  "/courses/:courseId/resources/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (!isTeacherOrAdmin(role)) {
      res.status(403).json({ error: "Forbidden: teacher or admin only" });
      return;
    }

    const { courseId, id } = req.params;

    const access = await assertCanManageCourseResources(courseId, req.userId!, role, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const { title, description, resourceType, fileUrl, externalUrl, section, isPublished } = req.body;
    if (!optionalLink(fileUrl).ok || !optionalLink(externalUrl).ok) {
      res.status(400).json({ error: "Links must be web addresses starting with https://" });
      return;
    }

    const { data: existing } = await supabaseAdmin
      .from("course_resources")
      .select("is_published")
      .eq("id", id)
      .single();

    const wasPublished = existing?.is_published === true;

    const updates: Record<string, unknown> = {};
    if (title !== undefined) updates.title = title;
    if (description !== undefined) updates.description = description;
    if (resourceType !== undefined) updates.resource_type = resourceType;
    if (fileUrl !== undefined) updates.file_url = fileUrl;
    if (externalUrl !== undefined) updates.external_url = externalUrl;
    if (section !== undefined) updates.section = section;
    if (isPublished !== undefined) updates.is_published = isPublished;

    const { data, error } = await supabaseAdmin
      .from("course_resources")
      .update(updates)
      .eq("id", id)
      .eq("course_id", courseId)
      .select()
      .single();

    if (error || !data) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }

    if (isPublished === true && !wasPublished) {
      const { data: course } = await supabaseAdmin
        .from("courses")
        .select("title")
        .eq("id", courseId)
        .single();

      await notifyStudentsOfResource(
        courseId,
        (course?.title as string) ?? "your course",
        data.title as string,
        data.resource_type as string
      );
    }

    res.json(data);
  }
);

async function notifyStudentsOfResource(
  courseId: string | string[],
  courseTitle: string,
  resourceTitle: string,
  resourceType: string
) {
  const { data: enrollments, error: enrollError } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id")
    .eq("course_id", courseId)
    .eq("status", "active");

  if (enrollError) {
    logger.error({ err: enrollError }, "[course-resources] Failed to fetch enrollments");
    return;
  }

  const studentIds = (enrollments ?? []).map((e) => e.student_id as string);
  if (studentIds.length === 0) return;

  const locales = await recipientLocales(studentIds);
  const notifications = studentIds.map((studentId) => ({
    user_id: studentId,
    title: t(locales.get(studentId), "notifications.resource.title", { course: courseTitle }),
    body: t(locales.get(studentId), "notifications.resource.body", { resource: resourceTitle }),
    link: `/dashboard/student/courses/${courseId}`,
  }));

  const { error: notifError } = await supabaseAdmin.from("notifications").insert(notifications);
  if (notifError) {
    logger.error({ err: notifError }, "[course-resources] Failed to insert notifications");
  }

  try {
    // Email is denormalized onto profiles (see supabase-perf-denormalize-email.sql)
    // specifically so this doesn't need to pull the entire school's user
    // directory (up to 1000 rows via listUsers) just to notify a handful
    // of enrolled students.
    const { data: profiles } = await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email")
      .in("id", studentIds);

    const profileMap = new Map<string, { email: string; name: string }>();
    for (const p of profiles ?? []) {
      const name = [p.first_name, p.last_name].filter(Boolean).join(" ");
      if (p.email) profileMap.set(p.id as string, { email: p.email as string, name: name || "Student" });
    }

    await Promise.allSettled(
      studentIds.map(async (studentId) => {
        const userInfo = profileMap.get(studentId);
        if (!userInfo?.email) return;

        const studentName = userInfo.name;

        await sendResourceNotification({
          to: userInfo.email,
          studentName,
          courseTitle,
          resourceTitle,
          resourceType,
          locale: locales.get(studentId),
        });
      })
    );
  } catch (err) {
    logger.error({ err }, "[course-resources] Email notification error");
  }
}

// DELETE /courses/:courseId/resources/:id
router.delete(
  "/courses/:courseId/resources/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (!isTeacherOrAdmin(role)) {
      res.status(403).json({ error: "Forbidden: teacher or admin only" });
      return;
    }

    const { courseId, id } = req.params;

    const access = await assertCanManageCourseResources(courseId, req.userId!, role, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const { error } = await supabaseAdmin
      .from("course_resources")
      .delete()
      .eq("id", id)
      .eq("course_id", courseId);

    if (error) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }

    res.sendStatus(204);
  }
);

export default router;
