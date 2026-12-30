import { learnerIdOf } from "../lib/assistContext";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { courseHere } from "../lib/courseAccess";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { dispatchNotifications } from "../lib/notifyAudience";
import { msg } from "../i18n";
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
        .eq("student_id", learnerIdOf(req.userId))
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

/**
 * Text of a sensible size, for a new resource and an edited one: an object or
 * a megabyte of title was stored as sent (an edit wasn't checked at all, so a
 * title could also be emptied). Only the fields that are there are looked at.
 */
function resourceProblem(b: Record<string, unknown>): string | null {
  const text = (v: unknown, max: number) => v === undefined || v === null || (typeof v === "string" && v.length <= max);
  const needed = (v: unknown, max: number) => v === undefined || (typeof v === "string" && !!v.trim() && v.length <= max);
  return needed(b.title, 300) && needed(b.resourceType, 40) && text(b.description, 5000) && text(b.section, 200) && text(b.fileUrl, 2000) && text(b.externalUrl, 2000)
    ? null
    : "The title can have at most 300 characters, the description 5000 and the section 200.";
}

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
    const problem = resourceProblem(req.body);
    if (problem) {
      res.status(400).json({ error: problem });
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
      void notifyStudentsOfResource(courseId, course.title as string, resource.id as string, title);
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

    const { title, description, resourceType, fileUrl, externalUrl, section, isPublished } = req.body ?? {};
    const problem = resourceProblem(req.body ?? {});
    if (problem || (isPublished !== undefined && typeof isPublished !== "boolean")) {
      res.status(400).json({ error: problem ?? "isPublished must be true or false" });
      return;
    }
    if (!optionalLink(fileUrl).ok || !optionalLink(externalUrl).ok) {
      res.status(400).json({ error: "Links must be web addresses starting with https://" });
      return;
    }

    const { data: existing } = await supabaseAdmin
      .from("course_resources")
      .select("is_published")
      .eq("id", id)
      .eq("course_id", courseId)
      .maybeSingle();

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

      void notifyStudentsOfResource(courseId, (course?.title as string) ?? "", data.id as string, data.title as string);
    }

    res.json(data);
  }
);

/**
 * "New resource" for the course's actively enrolled students, through the
 * shared delivery (lib/notifications.ts): their preferences ("resources"),
 * language, the school's name, students still in the school only, and once
 * per resource. This used to write the rows and send its own e-mail to every
 * student whatever their preferences, with no link, held the response until
 * every e-mail was out, and notified again each time the resource was
 * unpublished and published again (or published from two tabs at once).
 */
async function notifyStudentsOfResource(courseId: string | string[], courseTitle: string, resourceId: string, resourceTitle: string) {
  const cid = Array.isArray(courseId) ? courseId[0] : courseId;
  const { data: enrollments, error: enrollError } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id")
    .eq("course_id", cid)
    .eq("status", "active");

  if (enrollError) {
    logger.error({ err: enrollError }, "[course-resources] Failed to fetch enrollments");
    return;
  }
  const studentIds = (enrollments ?? []).map((e) => e.student_id as string);
  if (studentIds.length === 0) return;

  dispatchNotifications({
    recipients: studentIds.map((userId) => ({ userId, link: `/dashboard/student/courses/${cid}?tab=resources` })),
    type: "resource_published",
    category: "resources",
    title: msg("notifications.resource.title", { course: courseTitle }),
    body: msg("notifications.resource.body", { resource: resourceTitle }),
    metadata: { courseId: cid, resourceId },
    courseId: cid,
    membersOnly: true,
    dedupeKey: `resource:${resourceId}`,
  });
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
