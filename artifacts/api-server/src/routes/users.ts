import { Router, type IRouter } from "express";
import { attendancePercentOf, tallyAttendance } from "../lib/attendanceStats";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { sendPasswordResetEmail } from "../lib/email";
import { notifyUsers } from "../lib/notifications";
import { msg, recipientLocale } from "../i18n";
import { logPlatformAction } from "../lib/auditLog";
import { getMembership, listMemberships, removeMembership, upsertMembership } from "../lib/memberships";
import { invalidateCachedProfile } from "../lib/profileCache";
import { isWebUrl } from "../lib/safeUrl";

const router: IRouter = Router();

// List users in school — admin/teacher only
router.get("/users", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.schoolId) {
    res.status(403).json({ error: "Not associated with a school" });
    return;
  }

  if (req.userRole !== "admin" && req.userRole !== "super_admin" && req.userRole !== "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  let query = supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("school_id", req.schoolId);

  const role = req.query.role as string | undefined;
  if (role) {
    query = query.eq("role", role);
  }

  const { data, error } = await query;

  if (error) {
    res.status(500).json({ error: "Failed to fetch users" });
    return;
  }

  // Email is denormalized onto profiles (kept in sync by a DB trigger — see
  // supabase-perf-denormalize-email.sql) specifically so a list of users
  // doesn't cost one Auth Admin API call per row.
  const profiles = (data ?? []).map((p) => mapProfile(p, p.email as string | null));

  // Members of this school whose active school is another one right now
  // (school-memberships.sql), with their role here. They used to be missing
  // from this list, so the school couldn't see, demote or remove them.
  const listed = new Set(profiles.map((p) => p.id as string));
  let memberQuery = supabaseAdmin.from("school_memberships").select("user_id, role").eq("school_id", req.schoolId);
  if (role) memberQuery = memberQuery.eq("role", role);
  const { data: members, error: membersError } = await memberQuery;
  const elsewhere = membersError ? [] : (members ?? []).filter((m) => !listed.has(m.user_id as string));
  const roleOf = new Map(elsewhere.map((m) => [m.user_id as string, m.role as string]));
  const ids = Array.from(roleOf.keys());
  for (let i = 0; i < ids.length; i += 200) {
    const { data: more } = await supabaseAdmin.from("profiles").select("*").in("id", ids.slice(i, i + 200));
    for (const p of more ?? []) {
      if (p.role === "super_admin" || p.role === "platform_supervisor") continue;
      profiles.push({ ...mapProfile(p, p.email as string | null), schoolId: req.schoolId, role: roleOf.get(p.id as string) ?? null, activeElsewhere: true } as ReturnType<typeof mapProfile>);
    }
  }

  res.json(profiles);
});

// GET /users/me/notification-prefs - get current user's notification preferences
router.get("/users/me/notification-prefs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("notification_prefs")
    .eq("id", req.userId)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "Profile not found" });
    return;
  }

  res.json({ notification_prefs: data.notification_prefs ?? {} });
});

// PUT /users/me/notification-prefs - update current user's notification preferences
router.put("/users/me/notification-prefs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { in_app, email, chat, forum, assignments, grades, resources, applications, announcements, digest } = req.body;

  const notification_prefs: Record<string, unknown> = {};
  if (in_app !== undefined) notification_prefs.in_app = in_app;
  if (email !== undefined) notification_prefs.email = email;
  if (chat !== undefined) notification_prefs.chat = chat;
  if (forum !== undefined) notification_prefs.forum = forum;
  if (assignments !== undefined) notification_prefs.assignments = assignments;
  if (grades !== undefined) notification_prefs.grades = grades;
  if (resources !== undefined) notification_prefs.resources = resources;
  if (applications !== undefined) notification_prefs.applications = applications;
  if (announcements !== undefined) notification_prefs.announcements = announcements;
  // Parent progress digest (lib/parentDigest.ts); missing = on.
  if (digest !== undefined) notification_prefs.digest = digest;
  // Tuition balance reminders and receipts (missing = on).
  if (typeof req.body?.tuition === "boolean") notification_prefs.tuition = req.body.tuition;

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .update({ notification_prefs })
    .eq("id", req.userId)
    .select("notification_prefs")
    .single();

  if (error || !data) {
    res.status(500).json({ error: "Failed to update notification preferences" });
    return;
  }

  res.json({ notification_prefs: data.notification_prefs });
});

// PUT /users/me/join-school — link a newly registered student to a school
router.put("/users/me/join-school", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { schoolId } = req.body as { schoolId?: string };
  if (!schoolId) {
    res.status(400).json({ error: "schoolId is required" });
    return;
  }

  // Verify the school exists and is open: an archived (deleted) or suspended
  // school is no more joinable than a missing one (the public list hides
  // both, and joining one left the account stuck in a locked school).
  const { data: school, error: schoolErr } = await supabaseAdmin
    .from("schools")
    .select("id, name, is_active, deleted_at")
    .eq("id", schoolId)
    .single();

  if (schoolErr || !school || school.is_active === false || school.deleted_at) {
    res.status(404).json({ error: "School not found" });
    return;
  }

  // Only allow if user has no school yet (prevent school-hopping)
  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("school_id, role")
    .eq("id", req.userId!)
    .single();

  if (profile?.school_id) {
    res.status(409).json({ error: "You are already associated with a school" });
    return;
  }

  // This route makes the caller a student of the school. A school-less
  // super_admin would be silently demoted, and an admin must not be able
  // to self-attach to an arbitrary school, so both are refused.
  if (profile?.role === "super_admin" || profile?.role === "admin" || profile?.role === "platform_supervisor") {
    res.status(403).json({ error: "Admin accounts can't join a school as a student. Ask the platform administrator to assign you to a school." });
    return;
  }

  const { error: updateErr } = await supabaseAdmin
    .from("profiles")
    .update({ school_id: schoolId, role: "student" })
    .eq("id", req.userId!);

  if (updateErr) {
    res.status(500).json({ error: "Failed to join school" });
    return;
  }

  await upsertMembership(req.userId!, schoolId, "student");
  invalidateCachedProfile(req.userId!);

  // Auto-enroll in school's public chat channels
  try {
    const { enrollUserInSchoolChannels } = await import("./chat");
    await enrollUserInSchoolChannels(req.userId!, schoolId);
  } catch { /* non-fatal */ }

  res.json({ success: true, schoolId, schoolName: school.name });
});

// PUT /users/me/online - the app's presence heartbeat (every 4 minutes while
// a tab is visible). requireAuth already records presence + today's activity
// for every authenticated request (throttled, lib/userActivity.ts), so this
// route has nothing left to write: it exists so an idle-but-open tab still
// counts as online.
router.put("/users/me/online", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json({ success: true });
});

// PUT /users/me/locale - remember the signed-in user's language (used for emails too)
const LOCALES = ["en", "pt", "fr", "es", "sw"] as const;
router.put("/users/me/locale", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const locale = (req.body as { locale?: unknown } | undefined)?.locale;
  if (typeof locale !== "string" || !(LOCALES as readonly string[]).includes(locale)) {
    res.status(400).json({ error: "Unsupported language" });
    return;
  }
  const { error } = await supabaseAdmin.from("profiles").update({ locale }).eq("id", req.userId!);
  if (error) {
    // Column missing until i18n.sql is run: the choice still works in this browser.
    req.log?.warn?.({ err: error.message }, "could not save locale");
    res.status(202).json({ saved: false });
    return;
  }
  res.json({ saved: true });
});

// DELETE /users/:id - a school admin deletes a student, teacher, parent or
// staff member of their own school, with everything that belongs to them
// (purge_user in purge-tools.sql). Not admins, not the caller, not a school owner.
const DELETABLE_ROLES = new Set(["student", "teacher", "parent", "staff"]);
router.delete("/users/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Only school admins can delete users" });
    return;
  }
  const id = String(req.params.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    res.status(400).json({ error: "Invalid user" });
    return;
  }
  if (id === req.userId) {
    res.status(400).json({ error: "You can't delete your own account here" });
    return;
  }
  const { data: target } = await supabaseAdmin
    .from("profiles")
    .select("id, school_id, role, first_name, last_name, email")
    .eq("id", id)
    .maybeSingle();
  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  // A member of this school who is working in another of their schools right
  // now (their active school is elsewhere) is still this school's to remove:
  // their role HERE is the membership's. Before, they couldn't be removed at
  // all and kept their access to come back to. Anyone else from another
  // school looks the same as a missing user.
  let roleHere = target.role as string | null;
  if (role !== "super_admin" && target.school_id !== req.schoolId) {
    const here = req.schoolId ? await getMembership(id, req.schoolId).catch(() => null) : null;
    if (!here) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    roleHere = here.role;
  }
  if (!DELETABLE_ROLES.has(String(roleHere ?? ""))) {
    res.status(403).json({ error: "Admins can't be deleted here. Change their role first." });
    return;
  }

  // Someone who also belongs to other schools is only removed from this
  // one (their account, and their other schools' records, stay). A school
  // admin can never delete an account another school relies on.
  if (role !== "super_admin" && req.schoolId) {
    // Never purge an account on a failed lookup: it may belong to other schools.
    let memberships: Awaited<ReturnType<typeof listMemberships>>;
    try {
      memberships = await listMemberships(id);
    } catch {
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
      return;
    }
    // Active in another school right now: always this school only.
    if (target.school_id !== req.schoolId || memberships.some((m) => m.schoolId !== req.schoolId)) {
      try {
        await removeMembership(id, req.schoolId);
      } catch (err) {
        req.log?.warn?.({ err: (err as Error).message }, "remove membership failed");
        res.status(500).json({ error: "Could not remove this user from your school. Nothing was changed." });
        return;
      }
      logPlatformAction({
        action: "user.removed_from_school",
        performedBy: req.userId,
        targetType: "user",
        targetId: id,
        targetName: [target.first_name, target.last_name].filter(Boolean).join(" ") || String(target.email ?? id),
        metadata: { role: roleHere, schoolId: req.schoolId },
      });
      res.json({ success: true, removedFromSchoolOnly: true });
      return;
    }
  }

  // Money recorded in Accounting is the school's books, but purge_user takes
  // a student's ledger entries with them (and the dialog said shared records
  // stay): payments silently vanished from revenue and exports. Ask first;
  // the admin confirms with confirmPayments: true. Voided entries don't count.
  if (String(target.role) === "student" && (req.body as { confirmPayments?: unknown } | undefined)?.confirmPayments !== true) {
    const { count: payments, error: ledgerError } = await supabaseAdmin
      .from("tuition_ledger_entries")
      .select("id", { count: "exact", head: true })
      .eq("student_id", id)
      .eq("school_id", target.school_id ?? "")
      .in("kind", ["payment", "refund"])
      .is("voided_at", null);
    if (!ledgerError && (payments ?? 0) > 0) {
      res.status(409).json({
        code: "has_payment_records",
        count: payments,
        error: `This student has ${payments} payment record(s) in Accounting. Deleting the student also deletes them from your books.`,
      });
      return;
    }
  }

  const { data, error } = await supabaseAdmin.rpc("purge_user", { p_user: id });
  if (error) {
    const missing = /function .*purge_user|does not exist/i.test(error.message);
    const owner = /owns a school/i.test(error.message);
    req.log?.warn?.({ err: error.message }, "purge_user failed");
    res.status(missing ? 503 : owner ? 409 : 500).json({
      error: missing
        ? "Run purge-tools.sql in the Supabase SQL editor first."
        : owner
          ? "This person owns a school. Transfer ownership first."
          : "Could not delete this user. Nothing was changed.",
    });
    return;
  }
  // The SQL removed the auth row; this only cleans up if it didn't.
  await Promise.resolve()
    .then(() => supabaseAdmin.auth.admin.deleteUser(id))
    .catch(() => {});
  invalidateCachedProfile(id);

  logPlatformAction({
    action: "user.deleted",
    performedBy: req.userId,
    targetType: "user",
    targetId: id,
    targetName: [target.first_name, target.last_name].filter(Boolean).join(" ") || String(target.email ?? id),
    metadata: { role: target.role, schoolId: target.school_id, rows: (data as { rows?: unknown } | null)?.rows ?? null },
  });
  res.json({ success: true });
});

// GET /users/search - search users by name, email, or student ID
// Scoped to requester's school; all authenticated users can search within their school
router.get("/users/search", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const queryParam = (req.query.query as string | undefined)?.trim();

  // Always scope search to caller's school
  let dbQuery = supabaseAdmin
    .from("profiles")
    .select("id, first_name, last_name, unique_student_id, internal_email, avatar_url, role");

  if (req.userRole === "super_admin") {
    const school_id = req.query.school_id as string | undefined;
    if (school_id) {
      dbQuery = dbQuery.eq("school_id", school_id);
    }
  } else {
    if (!req.schoolId) {
      res.status(403).json({ error: "Not associated with a school" });
      return;
    }
    dbQuery = dbQuery.eq("school_id", req.schoolId);
  }

  if (req.userId) {
    dbQuery = dbQuery.neq("id", req.userId);
  }

  // No query yet: return everyone in the school, alphabetical by first name,
  // so the UI can show a browsable directory before the user types anything.
  if (queryParam) {
    // PostgREST's .or() filter string treats ',', '(', ')', and '.' as
    // syntax (condition separators / grouping / operator delimiters) —
    // stripping only quotes left those free for a search value to inject
    // extra OR conditions or alter filter grouping. Strip anything that
    // isn't a normal search character.
    const q = queryParam.replace(/[^\p{L}\p{N}\s@._-]/gu, "").slice(0, 100);
    dbQuery = dbQuery.or(
      `unique_student_id.ilike.%${q}%,first_name.ilike.%${q}%,last_name.ilike.%${q}%,internal_email.ilike.%${q}%`
    );
  }

  const { data, error } = await dbQuery
    .order("first_name", { ascending: true })
    .order("last_name", { ascending: true })
    .limit(queryParam ? 20 : 50);

  if (error) {
    res.status(500).json({ error: "Search failed" });
    return;
  }

  res.json(data ?? []);
});

// POST /users/me/avatar - update current user's avatar
router.post("/users/me/avatar", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { avatar_url, avatar_type, avatar_index } = req.body;

  let resolvedAvatarUrl: string | undefined;

  if (avatar_type === "default") {
    if (typeof avatar_index !== "number" || avatar_index < 0 || avatar_index > 7) {
      res.status(400).json({ error: "avatar_index must be a number between 0 and 7" });
      return;
    }
    resolvedAvatarUrl = `default:${avatar_index}`;
  } else if (avatar_url !== undefined) {
    if (typeof avatar_url !== "string" || avatar_url.trim() === "") {
      res.status(400).json({ error: "avatar_url must be a non-empty string" });
      return;
    }
    if (!isWebUrl(avatar_url.trim())) {
      res.status(400).json({ error: "avatar_url must be a web address starting with https://" });
      return;
    }
    resolvedAvatarUrl = avatar_url.trim();
  } else {
    res.status(400).json({ error: "Provide either avatar_url or { avatar_type: 'default', avatar_index: number }" });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .update({ avatar_url: resolvedAvatarUrl })
    .eq("id", req.userId)
    .select()
    .single();

  if (error || !data) {
    res.status(500).json({ error: "Failed to update avatar" });
    return;
  }

  res.json(mapProfile(data, data.email as string | null));
});

// Get single user — must be same school (or self), unless super_admin
router.get("/users/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  // super_admin can view any user; others must share school or be viewing themselves
  if (req.userRole !== "super_admin") {
    if (data.school_id !== req.schoolId && req.userId !== id) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
  }

  // Phone is personal contact info: only the user themselves and their
  // school's admins get it back (any same-school user can read this route).
  const canSeePhone = req.userId === id || req.userRole === "admin" || req.userRole === "super_admin";
  res.json({
    ...mapProfile(data, data.email as string | null),
    ...(canSeePhone ? { phone: (data.phone as string | null) ?? null } : {}),
  });
});

// Get a student's full profile (contact info, program/courses, attendance) for
// the admin/teacher "expandable student card" view. Admins always see
// everything; teachers only see students in a course they teach, and only
// the fields the school has enabled for teachers via role_permissions
// (features: student_contact_info, student_program_info, student_attendance).
router.get("/users/:id/detail", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data: student, error } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !student || student.role !== "student") {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";
  const isTeacher = req.userRole === "teacher";

  if (!isAdmin && !isTeacher) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (student.school_id !== req.schoolId && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Enrollments (course + program), needed both for the response and to
  // verify a teacher actually teaches this student before granting access.
  const { data: enrollments } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id, enrolled_at, courses(id, title, code, program_id, teacher_id, programs(id, name))")
    .eq("student_id", id)
    .eq("status", "active");

  const courseRows = (enrollments ?? [])
    .map((e: Record<string, unknown>) => e.courses as Record<string, unknown> | null)
    .filter((c): c is Record<string, unknown> => !!c);

  const earliestEnrolledAt = (enrollments ?? [])
    .map((e: Record<string, unknown>) => e.enrolled_at as string | null)
    .filter((d): d is string => !!d)
    .sort()[0];

  if (isTeacher) {
    const teachesStudent = courseRows.some((c) => c.teacher_id === req.userId);
    if (!teachesStudent) {
      res.status(403).json({ error: "You do not teach this student" });
      return;
    }
  }

  let allowedFields = { contact: true, program: true, attendance: true };
  if (isTeacher) {
    const { data: perms } = await supabaseAdmin
      .from("role_permissions")
      .select("feature, is_enabled")
      .eq("school_id", req.schoolId ?? "")
      .eq("role", "teacher")
      .in("feature", ["student_contact_info", "student_program_info", "student_attendance"]);

    const map = new Map((perms ?? []).map((p) => [p.feature, p.is_enabled]));
    allowedFields = {
      contact: map.get("student_contact_info") === true,
      program: map.get("student_program_info") === true,
      attendance: map.get("student_attendance") === true,
    };
  }

  const result: Record<string, unknown> = {
    id: student.id,
    firstName: student.first_name,
    lastName: student.last_name,
    avatarUrl: student.avatar_url,
    bio: student.bio,
    uniqueStudentId: student.unique_student_id,
    enrolledSince: earliestEnrolledAt ?? student.created_at ?? null,
  };

  if (allowedFields.contact) {
    result.email = student.email ?? null;
    result.phone = student.phone ?? null;
  }

  if (allowedFields.program) {
    const seenPrograms = new Map<string, { id: string; name: string }>();
    for (const c of courseRows) {
      const program = c.programs as Record<string, unknown> | null;
      if (program?.id) seenPrograms.set(program.id as string, { id: program.id as string, name: program.name as string });
    }
    result.programs = Array.from(seenPrograms.values());
    result.courses = courseRows.map((c) => ({ id: c.id, title: c.title, code: c.code }));
  }

  if (allowedFields.attendance) {
    const courseIds = courseRows.map((c) => c.id as string);
    let counts = tallyAttendance([]);
    if (courseIds.length > 0) {
      const { data: attendanceRows } = await supabaseAdmin
        .from("attendance")
        .select("status")
        .eq("student_id", id)
        .in("course_id", courseIds);
      counts = tallyAttendance(attendanceRows ?? []);
    }
    // Same definition as the at-risk list (lib/attendance.ts): late counts
    // as attended, excused is left out.
    const pct = attendancePercentOf(counts);
    result.attendance = {
      present: counts.present,
      absent: counts.absent,
      late: counts.late,
      excused: counts.excused,
      total: counts.total,
      attendanceRate: pct === null ? null : Math.round(pct),
    };
  }

  res.json(result);
});

router.get("/users/:id/teacher-detail", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { data: teacher, error } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !teacher || teacher.role !== "teacher") {
    res.status(404).json({ error: "Teacher not found" });
    return;
  }

  if (teacher.school_id !== req.schoolId && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { data: courses } = await supabaseAdmin
    .from("courses")
    .select("id, title, code")
    .eq("teacher_id", id);

  const courseIds = (courses ?? []).map((c) => c.id as string);

  let totalStudents = 0;
  if (courseIds.length > 0) {
    const { data: enrollments } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .in("course_id", courseIds)
      .eq("status", "active");

    totalStudents = new Set((enrollments ?? []).map((e) => e.student_id as string)).size;
  }

  res.json({
    id: teacher.id,
    firstName: teacher.first_name,
    lastName: teacher.last_name,
    avatarUrl: teacher.avatar_url,
    bio: teacher.bio,
    uniqueStudentId: teacher.unique_student_id,
    joinedSince: teacher.created_at ?? null,
    email: teacher.email ?? null,
    phone: teacher.phone ?? null,
    courses: (courses ?? []).map((c) => ({ id: c.id, title: c.title, code: c.code })),
    totalStudents,
  });
});

// Update user profile — self or admin of same school; role changes are never allowed here
router.patch("/users/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  // Ownership check: must be the user themselves OR an admin/super_admin
  const isSelf = req.userId === id;
  const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";

  if (!isSelf && !isAdmin) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Admins (non-super_admin) may only update users in the same school
  if (isAdmin && req.userRole !== "super_admin") {
    const { data: targetProfile } = await supabaseAdmin
      .from("profiles")
      .select("school_id")
      .eq("id", id)
      .single();

    if (!targetProfile || targetProfile.school_id !== req.schoolId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
  }

  // Only allow safe profile fields — never role
  const { firstName, lastName, avatarUrl, bio, phone } = req.body;

  const badText = (v: unknown, max: number) => v !== undefined && v !== null && (typeof v !== "string" || v.length > max);
  if (badText(firstName, 100) || badText(lastName, 100) || badText(bio, 2000)) {
    res.status(400).json({ error: "Names must be text of at most 100 characters, and the bio at most 2,000" });
    return;
  }
  if (
    avatarUrl !== undefined &&
    avatarUrl !== null &&
    avatarUrl !== "" &&
    !(typeof avatarUrl === "string" && (/^default:[0-7]$/.test(avatarUrl) || isWebUrl(avatarUrl)))
  ) {
    res.status(400).json({ error: "avatarUrl must be a web address starting with https://" });
    return;
  }

  const updates: Record<string, unknown> = {};
  if (firstName !== undefined) updates.first_name = firstName;
  if (lastName !== undefined) updates.last_name = lastName;
  if (avatarUrl !== undefined) updates.avatar_url = avatarUrl;
  if (bio !== undefined) updates.bio = bio;
  if (phone !== undefined) {
    if (phone !== null && (typeof phone !== "string" || phone.length > 40)) {
      res.status(400).json({ error: "phone must be a string of at most 40 characters" });
      return;
    }
    updates.phone = typeof phone === "string" && phone.trim() ? phone.trim() : null;
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .update(updates)
    .eq("id", id)
    .select()
    .single();

  if (error || !data) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.json({ ...mapProfile(data, data.email as string | null), phone: (data.phone as string | null) ?? null });
});

// Update user role — admin/super_admin only, same-school constraint for admin
router.patch("/users/:id/role", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { role } = req.body;

  if (!role) {
    res.status(400).json({ error: "role is required" });
    return;
  }

  const validRoles = ["super_admin", "admin", "teacher", "staff", "student"];
  if (!validRoles.includes(role)) {
    res.status(400).json({ error: "Invalid role" });
    return;
  }

  // Changing your own role (a misclick in the same table used to manage
  // everyone else) could lock you out of the only place this is undone.
  if (id === req.userId) {
    res.status(400).json({ error: "You cannot change your own role" });
    return;
  }

  // Admins (non-super_admin) may only change roles for users in the same
  // school, and can never grant super_admin — that would be a privilege
  // escalation to platform-wide access from a single-school role.
  if (req.userRole !== "super_admin") {
    if (role === "super_admin") {
      res.status(403).json({ error: "Only a super admin can grant super admin access" });
      return;
    }

    const { data: targetProfile } = await supabaseAdmin
      .from("profiles")
      .select("*")
      .eq("id", id)
      .single();

    // A member of this school whose active school is another one: their
    // role HERE is the membership's, and this school's admin can change it
    // (e.g. take an admin role away) without touching their other school.
    let membershipHere: Awaited<ReturnType<typeof getMembership>> = null;
    if (targetProfile && targetProfile.school_id !== req.schoolId && req.schoolId) {
      membershipHere = await getMembership(id, req.schoolId).catch(() => null);
    }
    if (!targetProfile || (targetProfile.school_id !== req.schoolId && !membershipHere)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    // Also block demoting/modifying an existing super_admin from a
    // regular admin account, for the same reason.
    if (targetProfile.role === "super_admin") {
      res.status(403).json({ error: "Only a super admin can change another super admin's role" });
      return;
    }

    // The school owner keeps their admin role: another admin demoting them
    // would take the school over without the owner's consent (ownership is
    // only ever handed over by the owner, POST /schools/:id/transfer-ownership).
    const { data: school } = await supabaseAdmin.from("schools").select("owner_id").eq("id", req.schoolId ?? "").maybeSingle();
    if (school?.owner_id && school.owner_id === id) {
      res.status(403).json({ error: "The school owner's role can't be changed. The owner can transfer ownership first.", code: "owner_role" });
      return;
    }

    if (id === req.userId) {
      res.status(403).json({ error: "You cannot change your own role" });
      return;
    }

    if (membershipHere) {
      if (membershipHere.role === "parent") {
        res.status(400).json({ error: "A parent account can't be given a staff or student role" });
        return;
      }
      if (!(await upsertMembership(id, req.schoolId!, role))) {
        res.status(500).json({ error: "Could not change the role. Nothing was changed." });
        return;
      }
      logPlatformAction({
        action: "user.role_changed",
        performedBy: req.userId,
        targetType: "user",
        targetId: id,
        targetName: [targetProfile.first_name, targetProfile.last_name].filter(Boolean).join(" ") || id,
        metadata: { newRole: role, oldRole: membershipHere.role, schoolId: req.schoolId, activeElsewhere: true },
      });
      res.json({ ...mapProfile(targetProfile, targetProfile.email as string | null), schoolId: req.schoolId, role });
      return;
    }
  }

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .update({ role })
    .eq("id", id)
    .select()
    .single();

  if (error || !data) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  // The role is the one they hold in their active school; keep that
  // school's membership in step (a super admin is never a member).
  if (data.school_id && role !== "super_admin") await upsertMembership(id, data.school_id as string, role);
  invalidateCachedProfile(id);

  logPlatformAction({
    action: "user.role_changed",
    performedBy: req.userId,
    targetType: "user",
    targetId: id,
    targetName: [data.first_name, data.last_name].filter(Boolean).join(" ") || id,
    metadata: { newRole: role },
  });

  res.json(mapProfile(data, data.email as string | null));
});

function mapProfile(p: Record<string, unknown>, email?: string | null) {
  return {
    id: p.id,
    schoolId: p.school_id,
    role: p.role,
    firstName: p.first_name,
    lastName: p.last_name,
    avatarUrl: p.avatar_url,
    bio: p.bio,
    email: email ?? null,
    internalEmail: p.internal_email ?? null,
    uniqueStudentId: p.unique_student_id ?? null,
    testModeEnabled: p.test_mode_enabled ?? false,
    testModeAdminAccess: p.test_mode_admin_access ?? false,
  };
}

// PATCH /users/:id/test-mode — admin/super_admin only, same-school scoped.
// Grants (or revokes) a user the ability to self-switch into other
// teacher/staff/student accounts via POST /admin/impersonate for testing,
// without needing an admin to trigger "View As" for them each time.
// Optionally also grants `adminAccess` — for specific, known testers an
// admin trusts to exercise the admin experience too (Test Mode is normally
// capped at same-or-lower role than the account's own, see impersonation.ts;
// this is an explicit, per-account exception to that cap, never automatic).
// super_admin is never a valid Test Mode target regardless of this flag.
router.patch("/users/:id/test-mode", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { enabled, adminAccess } = req.body as { enabled?: boolean; adminAccess?: boolean };

  if (typeof enabled !== "boolean") {
    res.status(400).json({ error: "enabled (boolean) is required" });
    return;
  }

  const { data: target } = await supabaseAdmin
    .from("profiles")
    .select("school_id")
    .eq("id", id)
    .single();

  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (target.school_id !== req.schoolId && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const updates: Record<string, unknown> = { test_mode_enabled: enabled };
  if (typeof adminAccess === "boolean") {
    updates.test_mode_admin_access = enabled ? adminAccess : false;
  }

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .update(updates)
    .eq("id", id)
    .select("id, test_mode_enabled, test_mode_admin_access")
    .single();

  if (error || !data) {
    const missingColumn = error?.message?.toLowerCase().includes("test_mode");
    res.status(500).json({
      error: missingColumn
        ? "Test Mode isn't set up on this database yet — run the latest supabase-schema-additions.sql and test-mode-admin-access.sql."
        : error?.message ?? "Failed to update test mode",
    });
    return;
  }

  if (enabled) {
    notifyUsers({
      userIds: [id],
      type: "test_mode_enabled",
      category: "platform",
      title: msg("notifications.test_mode.title"),
      body: msg("notifications.test_mode.body"),
    }).catch(() => {});
  }

  res.json({ id: data.id, testModeEnabled: data.test_mode_enabled, testModeAdminAccess: data.test_mode_admin_access });
});

// POST /users/:id/reset-password - admin sends password reset email to user
// POST /users/admin/reset-password - admin resets a user's password; same-school constraint
//
// Bug: this was registered AFTER /users/:id/reset-password below, and both
// are 3-segment paths (/users/<x>/reset-password) — Express matches routes
// in registration order, so every request here was actually caught by the
// :id route first with id="admin" (a profile lookup that never matches),
// silently 404ing instead of resetting anyone's password. Registering it
// first fixes that; the :id route still matches any real id since "admin"
// is no longer ambiguous once this specific path is checked first.
router.post("/users/admin/reset-password", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { user_id, new_password } = req.body;

  if (!user_id || !new_password) {
    res.status(400).json({ error: "user_id and new_password are required" });
    return;
  }
  if (typeof new_password !== "string" || new_password.length < 8 || new_password.length > 72) {
    res.status(400).json({ error: "The new password must be 8 to 72 characters" });
    return;
  }

  // Verify target user belongs to the same school (unless super_admin)
  if (req.userRole !== "super_admin") {
    const { data: targetProfile } = await supabaseAdmin
      .from("profiles")
      .select("school_id, role")
      .eq("id", user_id)
      .single();

    if (!targetProfile || targetProfile.school_id !== req.schoolId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    // Setting a password is a direct account takeover. PATCH /users/:id/role
    // already refuses to let a school admin touch a super_admin; without the
    // same guard here a school admin could set the password of a
    // super_admin attached to their school and log in with platform-wide
    // access.
    if (targetProfile.role === "super_admin") {
      res.status(403).json({ error: "Only a super admin can set a super admin's password" });
      return;
    }

    // The same takeover, one step removed: the school's owner, another
    // admin (only the owner may set an admin's password), or someone who
    // also belongs to another school (their password opens that school too,
    // where this admin has no say). They can still be sent a reset email
    // (POST /users/:id/reset-password).
    const { data: school } = await supabaseAdmin.from("schools").select("owner_id").eq("id", req.schoolId ?? "").maybeSingle();
    const callerIsOwner = !!school?.owner_id && school.owner_id === req.userId;
    if (school?.owner_id === user_id || (targetProfile.role === "admin" && !callerIsOwner)) {
      res.status(403).json({ error: "Only the school owner or a platform administrator can set this person's password. Send them a reset email instead.", code: "password_set_not_allowed" });
      return;
    }
    let memberships: Awaited<ReturnType<typeof listMemberships>>;
    try {
      memberships = await listMemberships(String(user_id));
    } catch {
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
      return;
    }
    if (memberships.some((m) => m.schoolId !== req.schoolId)) {
      res.status(403).json({ error: "This person also belongs to another school. Send them a reset email instead.", code: "password_set_not_allowed" });
      return;
    }
  }

  const { data, error } = await supabaseAdmin.auth.admin.updateUserById(user_id, {
    password: new_password,
  });

  if (error || !data) {
    res.status(500).json({ error: "Failed to reset password" });
    return;
  }

  logPlatformAction({
    action: "user.password_set_by_admin",
    performedBy: req.userId,
    targetType: "user",
    targetId: user_id,
  });

  res.json({ success: true });
});

router.post("/users/:id/reset-password", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Verify target user belongs to the same school (unless super_admin)
  const { data: targetProfile } = await supabaseAdmin
    .from("profiles")
    .select("school_id, first_name, last_name, email")
    .eq("id", id)
    .single();

  if (!targetProfile) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  if (req.userRole !== "super_admin" && targetProfile.school_id !== req.schoolId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const userEmail = targetProfile.email as string | null;

  if (!userEmail) {
    res.status(400).json({ error: "User has no email address" });
    return;
  }

  const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
    type: "recovery",
    email: userEmail,
  });

  if (linkError || !linkData) {
    res.status(500).json({ error: "Failed to generate reset link" });
    return;
  }

  const resetLink = linkData.properties?.action_link;

  if (!resetLink) {
    res.status(500).json({ error: "Failed to generate reset link" });
    return;
  }

  await sendPasswordResetEmail({
    to: userEmail,
    resetUrl: resetLink,
    locale: await recipientLocale(id),
  });

  logPlatformAction({
    action: "user.password_reset_sent",
    performedBy: req.userId,
    targetType: "user",
    targetId: id,
    targetName: [targetProfile.first_name, targetProfile.last_name].filter(Boolean).join(" ") || id,
  });

  res.json({ success: true, message: "Password reset email sent" });
});

export default router;
