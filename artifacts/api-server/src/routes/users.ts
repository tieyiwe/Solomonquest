import { notifyRoleChanged } from "../lib/roleNotices";
import { invitesLeftBy, tellOwnersOfOpenInvites } from "../lib/inviteSenders";
import { appUrl } from "../lib/appUrl";
import { accountInSchools, forgetAddress, purgeAccount } from "../lib/deleteAccount";
import { callerMayUse, featureOffBody, studentDetails } from "../lib/roleFeatures";
import { filesOfPerson, removePersonFiles } from "../lib/personFiles";
import { suspendedInSchool } from "../lib/memberSuspensions";
import { paymentRecordsOf } from "../lib/paymentRecords";
import { RECORDED_ROLES, recordPresence } from "../lib/schoolChangeLog";
import { describePurgeError } from "../lib/purgeErrors";
import { Router, type IRouter } from "express";
import { attendancePercentOf, tallyAttendance } from "../lib/attendanceStats";
import { must } from "../lib/must";
import { withoutHiddenCourses } from "../lib/deletedPrograms";
import { supabaseAdmin } from "../lib/supabase";
import { seesStudentContact } from "../lib/studentContact";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { sendPasswordResetEmail } from "../lib/email";
import { viewerIdOf } from "../lib/viewAs";
import { mailErrorName } from "../lib/healthLog";
import { chatEmailOn, notifyUsers } from "../lib/notifications";
import { logger } from "../lib/logger";
import { msg, recipientLocale } from "../i18n";
import { logPlatformAction } from "../lib/auditLog";
import { becameOwner, gotAnotherRole, OWNS_SCHOOL, refuseOwnerDemotion, refuseParentRole, SEVERAL_ROLES, refuseAdminTakenAway } from "../lib/ownerRole";
import { clearTestMode, closeOpenInvitations, rolesHeldBy, isMembershipRole, removeMembership, setMemberRole, unassignFromSchoolCourses, onlyRole, schoolMemberRoles, sortRoles, type MembershipRole } from "../lib/memberships";
import { studentLimit } from "../lib/platformLimits";
import { otherSchoolsOf, refuseIfOwnerAccount, schoolRoleOf, schoolRolesOf, holdsNow, tenantLookupFailed, type SchoolRole, rolesHeldIn, rolesHeldInBy } from "../lib/tenant";
import { invalidateCachedProfile } from "../lib/profileCache";
import { memberNumberOf, memberNumbersIn, usersWithMemberNumberLike } from "../lib/memberNumbers";
import { isWebUrl } from "../lib/safeUrl";

const router: IRouter = Router();

/**
 * The students a teacher teaches in a school: active enrolments in the
 * courses they are the teacher of there, who are students of that school.
 * Throws when a lookup fails.
 */
async function ownStudentIds(teacherId: string, schoolId: string): Promise<string[]> {
  const { data: courses, error } = await supabaseAdmin.from("courses").select("id").eq("teacher_id", teacherId).eq("school_id", schoolId);
  if (error) throw new Error(error.message);
  // Not those of a program in Deleted programs: its courses are gone for its teachers.
  const courseIds = (await withoutHiddenCourses((courses ?? []) as Record<string, unknown>[], "id")).map((c) => c.id as string);
  if (!courseIds.length) return [];
  const { data: enrolled, error: enrolledError } = await supabaseAdmin.from("course_enrollments").select("student_id").in("course_id", courseIds).eq("status", "active");
  if (enrolledError) throw new Error(enrolledError.message);
  const ids = [...new Set((enrolled ?? []).map((e) => e.student_id as string))];
  const roles = await schoolRolesOf(ids, schoolId, ["student"]);
  return ids.filter((id) => roles.get(id) === "student");
}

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

  // A teacher gets the students of their own courses in this school, nobody
  // else: the whole list (every student, parent, admin and colleague, with
  // e-mail addresses) is for the school's admins. No teacher screen used more.
  if (req.userRole === "teacher") {
    const wanted = req.query.role as string | undefined;
    if (wanted && wanted !== "student") {
      res.json([]);
      return;
    }
    let ids: string[];
    try {
      ids = await ownStudentIds(req.userId ?? "", req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    const own: Record<string, unknown>[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const { data: rows, error: rowsError } = await supabaseAdmin.from("profiles").select("*").in("id", ids.slice(i, i + 200));
      if (rowsError) {
        res.status(500).json({ error: "Failed to fetch users" });
        return;
      }
      own.push(...((rows ?? []) as Record<string, unknown>[]));
    }
    const [numbers, contact] = await Promise.all([memberNumbersIn(req.schoolId, ids), seesStudentContact(req)]);
    res.json(own.map((p) => ({
      ...mapProfile(p, contact ? (p.email as string | null) : null),
      schoolId: req.schoolId,
      role: "student",
      roles: ["student"],
      testModeEnabled: false,
      testModeAdminAccess: false,
      isSuspended: p.is_suspended === true,
      uniqueStudentId: numbers.get(p.id as string) ?? null,
    })));
    return;
  }

  // Everyone who belongs to the school, whichever of their schools they are
  // working in right now, with every role they hold HERE (several-roles.sql):
  // `roles`, and `role`: the one asked for, else the highest. Someone who
  // studies and helps as staff is listed under both.
  const wanted = typeof req.query.role === "string" ? req.query.role : "";
  const profiles: (ReturnType<typeof mapProfile> & { isSuspended: boolean; roles: string[] })[] = [];
  try {
    const held = await schoolMemberRoles(req.schoolId);
    const ids = [...held].filter(([, roles]) => !wanted || roles.has(wanted as MembershipRole)).map(([id]) => id);
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 150) chunks.push(ids.slice(i, i + 150));
    // Email is denormalized onto profiles (kept in sync by a DB trigger, see
    // supabase-perf-denormalize-email.sql) so a list doesn't cost one Auth
    // Admin API call per row.
    const found = await Promise.all(chunks.map(async (part) => must(await supabaseAdmin.from("profiles").select("*").in("id", part)) ?? []));
    for (const p of found.flat() as Record<string, unknown>[]) {
      if (p.role === "super_admin" || p.role === "platform_supervisor") continue;
      const roles = sortRoles(held.get(p.id as string) ?? []);
      // isSuspended: a super admin suspended the account (it can't sign in),
      // so the list doesn't offer to message it.
      profiles.push({ ...mapProfile(p, p.email as string | null), isSuspended: p.is_suspended === true, schoolId: req.schoolId, role: wanted || roles[0], roles });
    }
  } catch (err) {
    req.log?.error?.({ err: (err as Error).message }, "users list failed");
    res.status(500).json({ error: "Failed to fetch users" });
    return;
  }

  // By name: in the order the database keeps them, a row moved each time its person was seen online.
  const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true }).compare;
  const nameOf = (p: (typeof profiles)[number]) => [p.firstName, p.lastName].filter(Boolean).join(" ") || String(p.email ?? "");
  profiles.sort((a, b) => byName(nameOf(a), nameOf(b)) || String(a.id).localeCompare(String(b.id)));

  // Suspended by this school (lib/memberSuspensions.ts): shown on their row, with the way to lift it.
  const closedOut = await suspendedInSchool(req.schoolId).catch(() => new Set<string>());
  for (const p of profiles) (p as { suspendedHere?: boolean }).suspendedHere = closedOut.has(p.id as string);

  // Each person's number in THIS school (member-numbers.sql), never the one
  // their account carries from whichever school they switched to last.
  const numbers = await memberNumbersIn(req.schoolId, profiles.map((p) => p.id as string));
  for (const p of profiles) p.uniqueStudentId = numbers.get(p.id as string) ?? null;

  res.json(profiles);
});

// The switches on Settings > Notifications: delivery (in_app, email), then one
// per kind of notification (lib/notifications.ts categories; "digest" is the
// parent progress digest, "tuition" balance reminders).
const NOTIFICATION_PREF_KEYS = [
  "in_app", "email", "chat", "chat_email", "forum", "assignments", "grades", "resources", "applications",
  "announcements", "digest", "tuition", "attendance", "platform",
] as const;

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

  // chat_email is off unless they chose it: the page shows what the server does.
  res.json({ notification_prefs: { ...((data.notification_prefs as Record<string, unknown> | null) ?? {}), chat_email: chatEmailOn(data.notification_prefs) } });
});

// PUT /users/me/notification-prefs - update current user's notification preferences
router.put("/users/me/notification-prefs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  // Known switches only, booleans only (a string like "no" used to be stored
  // and read as "on"), merged into what is saved: a key this page doesn't
  // send is kept, not wiped. A missing key means on (lib/notifications.ts),
  // except chat_email: written down as it was before this save, so a page
  // from before it existed, sending "chat: true" with the rest, doesn't switch it on.
  const body = (req.body ?? {}) as Record<string, unknown>;
  const current = must(await supabaseAdmin.from("profiles").select("notification_prefs").eq("id", req.userId).maybeSingle());
  const saved = ((current?.notification_prefs as Record<string, unknown> | null) ?? {});
  const notification_prefs: Record<string, boolean> = { chat_email: chatEmailOn(saved) };
  for (const key of NOTIFICATION_PREF_KEYS) {
    if (typeof body[key] === "boolean") notification_prefs[key] = body[key] as boolean;
    else if (typeof saved[key] === "boolean") notification_prefs[key] = saved[key] as boolean;
  }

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

// PUT /users/me/join-school — retired (apply-first-join.sql). It used to make
// any signed-up account a student of any open school at once, with no say
// from the school. Students now apply from the school's page (the school
// approves, and approval adds the membership) or accept an invitation.
// Nothing here changes the account.
router.put("/users/me/join-school", requireAuth, async (_req: AuthenticatedRequest, res): Promise<void> => {
  res.status(410).json({
    code: "join_school_retired",
    error: "Schools now admit students by application. Find your school and apply from its page, or ask the school for an invitation.",
  });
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
  // An admin's or staff member's page, for a super admin assisting their
  // school (routes/assist-live.ts). Nobody else's is kept.
  const page = (req.body as { page?: unknown } | undefined)?.page;
  if (typeof page === "string" && req.schoolId && RECORDED_ROLES.has(req.userRole ?? "") && !req.assistSession) {
    await recordPresence(req.userId, req.schoolId, "school", page);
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
  if (role !== "super_admin") {
    let here: SchoolRole | null;
    try {
      here = await schoolRoleOf(id, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (!here) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    roleHere = here;
  } else {
    // The platform's takes them out of every school: an admin of any of them,
    // whichever role they are using now.
    try {
      if ([...(await rolesHeldBy(id)).values()].some((roles) => roles.includes("admin"))) roleHere = "admin";
    } catch {
      tenantLookupFailed(res);
      return;
    }
  }
  if (!DELETABLE_ROLES.has(String(roleHere ?? ""))) {
    res.status(403).json({ error: "Admins can't be deleted here. Change their role first." });
    return;
  }

  // Someone who also belongs to other schools is only removed from this
  // one (their account, and their other schools' records, stay). A school
  // admin can never delete an account another school relies on.
  const removeFromThisSchool = async (): Promise<void> => {
    try {
      await removeMembership(id, req.schoolId!);
      tellOwnersOfOpenInvites(id);
    } catch (err) {
      req.log?.warn?.({ err: (err as Error).message }, "remove membership failed");
      // They became this school's owner a moment ago (a transfer accepted meanwhile).
      if (/owns_school/.test((err as Error).message ?? "")) {
        res.status(409).json({ code: "owns_school", error: "This person owns a school. Transfer ownership first." });
        return;
      }
      res.status(500).json({ error: "This user could not be removed from your school. Try again in a moment." });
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
    notifyRemovedFromSchool(id, req.schoolId!);
    res.json({ success: true, removedFromSchoolOnly: true });
  };
  if (role !== "super_admin" && req.schoolId) {
    // Never purge an account on a failed lookup: it may belong to other schools.
    let elsewhere: string[];
    try {
      elsewhere = await otherSchoolsOf(id, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    // A member of another school, or not active here right now: this school only.
    const activeHere = target.school_id === req.schoolId;
    if (elsewhere.length > 0 || !activeHere) {
      await removeFromThisSchool();
      return;
    }
  }

  // The platform's delete takes the account out of every school: the same
  // refusals as the console's (routes/super-admin.ts).
  if (role === "super_admin") {
    try {
      const { schools, owed } = await accountInSchools(id);
      const owns = schools.filter((x) => x.owner);
      if (owns.length || owed.length) {
        res.status(409).json(owns.length
          ? { code: "owns_school", error: "This person owns a school. Transfer ownership first.", schools: owns.map((x) => ({ id: x.id, name: x.name })) }
          : { code: "money_owed", owed, error: "Money is still owed between this person and a school. Settle it first, then delete the account." });
        return;
      }
    } catch (err) {
      req.log?.warn?.({ err: (err as Error).message }, "delete user: couldn't check their schools");
      res.status(500).json({ error: "Could not check this person's schools. Nothing was changed." });
      return;
    }
  }

  // Money recorded in Accounting is the school's books, but purge_user takes
  // a student's ledger entries with them (and the dialog said shared records
  // stay): payments silently vanished from revenue and exports. Ask first;
  // the admin confirms with confirmPayments: true. Voided entries don't count.
  // An application fee the person paid is in the books too (the P&L reads it
  // from their application, which goes with the account), whatever their role.
  // A school's admin is asked about this school's books; the platform, about
  // every school's (its purge empties them all, and someone with no school,
  // or with payments at another school, used to be deleted without asking).
  if ((req.body as { confirmPayments?: unknown } | undefined)?.confirmPayments !== true) {
    const records = await paymentRecordsOf(id, role === "super_admin" ? null : req.schoolId ?? "00000000-0000-0000-0000-000000000000");
    if (!records.ok) {
      req.log?.warn?.({ err: records.error }, "delete user: couldn't count payment records");
      res.status(500).json({ error: "Could not check this person's payment records. Nothing was changed." });
      return;
    }
    if (records.count > 0) {
      res.status(409).json({
        code: "has_payment_records",
        count: records.count,
        error: `This person has ${records.count} payment record(s) in Accounting. Deleting them also deletes these from your books.`,
      });
      return;
    }
  }

  // A school's admin purges through sq_purge_member: the "belongs to no other
  // school" check and the purge in one step, under a lock on the person. With
  // two steps, someone another school took in between them (an invitation
  // accepted at that moment) was deleted for good. A database without the
  // function (membership-lifecycle.sql not run yet) keeps the two steps.
  let data: unknown = null;
  let error: { code?: string; message?: string; details?: string } | null = null;
  // An older invitation still in their mail would let them sign up and in again.
  // Before the account goes: afterwards nobody could finish it ("User not found").
  if (!(await closeOpenInvitations(target.email as string | null, role === "super_admin" ? null : req.schoolId ?? null))) {
    res.status(500).json({ error: "This user could not be deleted. Try again in a moment." });
    return;
  }
  // Where their own uploads are: nothing says so once the account is gone.
  const uploads = await filesOfPerson(id);
  const openInvites = await invitesLeftBy(id);
  if (role !== "super_admin" && req.schoolId) {
    const guarded = await supabaseAdmin.rpc("sq_purge_member", { p_user: id, p_school: req.schoolId });
    const missing = !!guarded.error && (guarded.error.code === "PGRST202" || guarded.error.code === "42883" || /sq_purge_member/.test(guarded.error.message ?? "") && /does not exist|schema cache|Could not find/i.test(guarded.error.message ?? ""));
    if (missing) {
      ({ data, error } = await supabaseAdmin.rpc("purge_user", { p_user: id }));
    } else if ((guarded.data as { elsewhere?: boolean } | null)?.elsewhere === true) {
      await removeFromThisSchool();
      return;
    } else {
      ({ data, error } = guarded);
    }
  } else {
    error = await purgeAccount(id);
  }
  if (error) {
    const answer = describePurgeError(error, "purge_user", "user");
    req.log?.warn?.({ err: error.message, code: error.code, details: error.details }, "purge_user failed");
    res.status(answer.status).json({ error: answer.error, code: answer.code });
    return;
  }
  openInvites.tell();
  await removePersonFiles(uploads, id);
  await forgetAddress(target.email as string | null);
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

// GET /users/search - search users by name, internal email or member number.
// A school's members only (by membership: someone working in another of
// their schools right now is still found here), each with their role and
// member number HERE, never another school's. A super admin searches the
// whole platform (or one school with ?school_id=).
router.get("/users/search", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const queryParam = (req.query.query as string | undefined)?.trim();
  // PostgREST's .or() filter string treats ',', '(', ')', and '.' as
  // syntax (condition separators / grouping / operator delimiters) —
  // stripping only quotes left those free for a search value to inject
  // extra OR conditions or alter filter grouping. Strip anything that
  // isn't a normal search character.
  const q = queryParam ? queryParam.replace(/[^\p{L}\p{N}\s@._-]/gu, "").slice(0, 100) : "";
  const limit = q ? 20 : 50;
  const isSuper = req.userRole === "super_admin";
  const superSchool = isSuper && typeof req.query.school_id === "string" && /^[0-9a-f-]{36}$/i.test(req.query.school_id) ? req.query.school_id : null;
  if (!isSuper && !req.schoolId) {
    res.status(403).json({ error: "Not associated with a school" });
    return;
  }
  const schoolId = isSuper ? superSchool : req.schoolId!;
  // The people picker of chat, messages and notes. With all three switched
  // off for the caller's role (Settings, Role Permissions) there is nobody to
  // pick: it went on listing everyone of the school, by name, address and number.
  if (!isSuper) {
    const uses = await Promise.all((["chat", "messages", "notes"] as const).map((f) => callerMayUse(req, f)));
    if (!uses.some(Boolean)) {
      res.status(403).json(featureOffBody("messages"));
      return;
    }
  }

  type Row = { id: string; first_name: string | null; last_name: string | null; internal_email: string | null; avatar_url: string | null; role: string | null; school_id?: string | null };
  const base = (cols: string) => {
    let query = supabaseAdmin.from("profiles").select(cols);
    if (schoolId) query = query.eq("school_memberships.school_id", schoolId);
    if (req.userId) query = query.neq("id", req.userId);
    return query;
  };
  // Members of the school with their role there (an inner embed: only people
  // with a membership row for it); a super admin without a school: everyone.
  const cols = schoolId
    ? "id, first_name, last_name, internal_email, avatar_url, school_memberships!inner(role, school_id)"
    : "id, first_name, last_name, internal_email, avatar_url, role, school_id";
  const toRow = (p: Record<string, unknown>): Row => {
    const m = Array.isArray(p.school_memberships) ? (p.school_memberships[0] as { role?: string } | undefined) : (p.school_memberships as { role?: string } | undefined);
    return {
      id: p.id as string,
      first_name: (p.first_name as string | null) ?? null,
      last_name: (p.last_name as string | null) ?? null,
      internal_email: (p.internal_email as string | null) ?? null,
      avatar_url: (p.avatar_url as string | null) ?? null,
      role: schoolId ? (m?.role ?? null) : ((p.role as string | null) ?? null),
      school_id: schoolId ?? ((p.school_id as string | null) ?? null),
    };
  };

  let byName = base(cols);
  // The platform opening its people picker: the schools' admins (owners among
  // them) are whom it writes to, not the first 50 people of the alphabet.
  if (isSuper && !schoolId && !q) byName = byName.eq("role", "admin");
  if (q) byName = byName.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,internal_email.ilike.%${q}%`);
  const { data, error } = await byName.order("first_name", { ascending: true }).order("last_name", { ascending: true }).limit(limit);
  if (error) {
    res.status(500).json({ error: "Search failed" });
    return;
  }
  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map(toRow);

  // By member number: this school's numbers only (a super admin needs a school for it).
  if (q && schoolId) {
    const seen = new Set(rows.map((r) => r.id));
    const ids = (await usersWithMemberNumberLike(schoolId, q, limit)).filter((id) => !seen.has(id) && id !== req.userId);
    if (ids.length > 0) {
      const { data: more } = await base(cols).in("id", ids);
      rows.push(...((more ?? []) as unknown as Record<string, unknown>[]).map(toRow));
    }
  }
  // The embed has the role they are using right now: shown is what they are here.
  const heldHere: Map<string, string[]> = schoolId ? await rolesHeldInBy(rows.map((r) => r.id), schoolId).catch(() => new Map()) : new Map();
  for (const r of rows) r.role = heldHere.get(r.id)?.[0] ?? r.role;
  rows.sort((a, b) => (a.first_name ?? "").localeCompare(b.first_name ?? "") || (a.last_name ?? "").localeCompare(b.last_name ?? ""));
  const shown = rows.slice(0, limit);

  // The number in the school searched (a super admin without one: each person's active school).
  const numbers = new Map<string, string>();
  if (schoolId) {
    for (const [k, v] of await memberNumbersIn(schoolId, shown.map((r) => r.id))) numbers.set(k, v);
  } else {
    const bySchool = new Map<string, string[]>();
    for (const r of shown) if (r.school_id) bySchool.set(r.school_id, [...(bySchool.get(r.school_id) ?? []), r.id]);
    for (const [sid, ids] of bySchool) for (const [k, v] of await memberNumbersIn(sid, ids)) numbers.set(k, v);
  }
  // The platform searches every school at once: which one, and whether they own it.
  const places = new Map<string, { school_name: string; is_owner: boolean }>();
  if (isSuper && shown.length > 0) {
    const schoolIds = [...new Set(shown.map((r) => r.school_id).filter((x): x is string => !!x))];
    const ownersOf = shown.map((r) => r.id);
    const [{ data: active }, { data: owned }] = await Promise.all([
      schoolIds.length ? supabaseAdmin.from("schools").select("id, name").in("id", schoolIds) : Promise.resolve({ data: [] }),
      supabaseAdmin.from("schools").select("id, name, owner_id").in("owner_id", ownersOf).is("deleted_at", null),
    ]);
    const nameOfSchool = new Map(((active ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]));
    for (const r of shown) {
      const own = ((owned ?? []) as { id: string; name: string; owner_id: string }[]).filter((x) => x.owner_id === r.id);
      const at = own.find((x) => x.id === r.school_id) ?? own[0];
      const school_name = at?.name ?? (r.school_id ? nameOfSchool.get(r.school_id) : undefined);
      if (school_name) places.set(r.id, { school_name, is_owner: !!at });
    }
  }
  res.json(shown.map(({ school_id: _s, ...r }) => ({ ...r, ...(heldHere.has(r.id) ? { roles: heldHere.get(r.id) } : {}), unique_student_id: numbers.get(r.id) ?? null, ...(places.get(r.id) ?? {}) })));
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

  res.json({ ...mapProfile(data, data.email as string | null), uniqueStudentId: await memberNumberOf(req.userId, req.schoolId) });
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

  // super_admin can view any user; others must be viewing themselves or a
  // member of their school (who may be working in another of their schools
  // right now: then they are shown with their role HERE, like GET /users).
  let roleHere: SchoolRole | null = null;
  if (req.userRole !== "super_admin" && req.userId !== id) {
    try {
      roleHere = await schoolRoleOf(id, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (!roleHere) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
  }
  const mapped = mapProfile(data, data.email as string | null);
  if (roleHere) Object.assign(mapped, { schoolId: req.schoolId, role: roleHere });
  // Their number in the school asking (a super admin: the person's active school).
  mapped.uniqueStudentId = await memberNumberOf(id, req.userRole === "super_admin" ? (data.school_id as string | null) : req.schoolId);

  // Phone is personal contact info: only the user themselves and their
  // school's admins get it back (any same-school user can read this route).
  const canSeePhone = req.userId === id || req.userRole === "admin" || req.userRole === "super_admin";
  // So is the email address. Students and parents read this route for a
  // chat sender's name and avatar; handing them every member's email let
  // anyone in the school collect the addresses of all its students and
  // parents (ids come from GET /users/search). Staff who list the school's
  // users (GET /users: admins, teachers) still get it.
  // A teacher: their colleagues (the school's admins, teachers and staff) and,
  // when the school allows it, the students of their own courses.
  let teacherMaySee = false;
  if (!canSeePhone && req.userRole === "teacher" && req.schoolId) {
    const theirRole = roleHere ?? (data.role as string | null);
    try {
      teacherMaySee = theirRole === "admin" || theirRole === "teacher" || theirRole === "staff" || (theirRole === "student" && (await seesStudentContact(req)) && (await ownStudentIds(req.userId ?? "", req.schoolId)).includes(id));
    } catch {
      tenantLookupFailed(res);
      return;
    }
  }
  const canSeeEmail = canSeePhone || teacherMaySee;
  res.json({
    ...mapped,
    ...(canSeeEmail ? {} : { email: null }),
    // Who holds Test Mode (and admin test access): the person and their admins only.
    ...(canSeePhone ? {} : { testModeEnabled: false, testModeAdminAccess: false }),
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

  if (error || !student) {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  const isSuper = req.userRole === "super_admin";
  const isAdmin = req.userRole === "admin" || isSuper;
  const isTeacher = req.userRole === "teacher";

  // A student of THIS school (they may be working in another of their
  // schools right now); a super admin sees anyone who is a student.
  let roleHere: SchoolRole | null = null;
  if (!isSuper) {
    try {
      roleHere = await schoolRoleOf(id, req.schoolId, ["student"]);
    } catch {
      tenantLookupFailed(res);
      return;
    }
  }
  if (isSuper ? !(await holdsNow(student, "student")) : (roleHere ?? student.role) !== "student") {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  if (!isAdmin && !isTeacher) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (!isSuper && roleHere !== "student") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Enrollments (course + program), needed both for the response and to
  // verify a teacher actually teaches this student before granting access.
  // Only this school's courses: a student of two schools has enrollments in
  // both, and the other school's courses, programs and attendance are not
  // this school's to see.
  const { data: enrollments } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id, enrolled_at, courses(id, title, code, program_id, teacher_id, school_id, programs(id, name))")
    .eq("student_id", id)
    .eq("status", "active");

  const inScope = (e: Record<string, unknown>) => {
    const c = e.courses as Record<string, unknown> | null;
    return !!c && (isSuper || c.school_id === req.schoolId);
  };
  const scopedEnrollments = ((enrollments ?? []) as Record<string, unknown>[]).filter(inScope);
  const courseRows = scopedEnrollments
    .map((e: Record<string, unknown>) => e.courses as Record<string, unknown> | null)
    .filter((c): c is Record<string, unknown> => !!c);

  const earliestEnrolledAt = scopedEnrollments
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
    // As the school set it, or as an admin chose for this teacher.
    const details = await studentDetails(req.schoolId ?? "", req.userId).catch(() => null);
    allowedFields = {
      contact: details?.student_contact_info === true,
      program: details?.student_program_info === true,
      attendance: details?.student_attendance === true,
    };
  }

  const result: Record<string, unknown> = {
    id: student.id,
    firstName: student.first_name,
    lastName: student.last_name,
    avatarUrl: student.avatar_url,
    bio: student.bio,
    uniqueStudentId: await memberNumberOf(id, isSuper ? (student.school_id as string | null) : req.schoolId),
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

  if (error || !teacher) {
    res.status(404).json({ error: "Teacher not found" });
    return;
  }

  // A teacher of THIS school (who may teach at another school too); a super
  // admin sees anyone who is a teacher.
  const isSuper = req.userRole === "super_admin";
  let roleHere: SchoolRole | null = null;
  if (!isSuper) {
    try {
      roleHere = await schoolRoleOf(id, req.schoolId, ["teacher"]);
    } catch {
      tenantLookupFailed(res);
      return;
    }
  }
  if (isSuper ? !(await holdsNow(teacher, "teacher")) : (roleHere ?? teacher.role) !== "teacher") {
    res.status(404).json({ error: "Teacher not found" });
    return;
  }
  if (!isSuper && roleHere !== "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Only this school's courses (a teacher of two schools has courses in both).
  let coursesQuery = supabaseAdmin
    .from("courses")
    .select("id, title, code")
    .eq("teacher_id", id);
  if (!isSuper) coursesQuery = coursesQuery.eq("school_id", req.schoolId ?? "");
  const { data: courses } = await coursesQuery;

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
    uniqueStudentId: await memberNumberOf(id, isSuper ? (teacher.school_id as string | null) : req.schoolId),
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

  // Admins (non-super_admin) may only update members of their school. The
  // profile (name, photo, phone) is the same in every school the person
  // belongs to, so someone who also belongs to another school changes it
  // themselves: one school's admin doesn't rewrite how they appear in another.
  if (isAdmin && req.userRole !== "super_admin" && !isSelf) {
    let roleHere: SchoolRole | null;
    let elsewhere: string[];
    try {
      [roleHere, elsewhere] = await Promise.all([schoolRoleOf(id, req.schoolId), otherSchoolsOf(id, req.schoolId)]);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (!roleHere) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (elsewhere.length > 0) {
      res.status(403).json({ error: "This person also belongs to another school, so only they can change their profile.", code: "other_school_member" });
      return;
    }
    // Nor the school owner's: another admin renamed the owner and changed their phone.
    if (!(await refuseIfOwnerAccount(req, res, id))) return;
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

  res.json({ ...mapProfile(data, data.email as string | null), uniqueStudentId: await memberNumberOf(id, req.userRole === "super_admin" ? (data.school_id as string | null) : req.schoolId), phone: (data.phone as string | null) ?? null });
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
  // Nor through somebody else's account: a tester trusted to look around as an
  // admin made themselves one for good.
  if (id === req.userId || id === (await viewerIdOf(req))) {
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
    const activeHere = !!targetProfile && targetProfile.school_id === req.schoolId;
    let membershipHere: { role: SchoolRole } | null = null;
    if (targetProfile && !activeHere) {
      let roleHere: SchoolRole | null;
      try {
        roleHere = await schoolRoleOf(id, req.schoolId);
      } catch {
        tenantLookupFailed(res);
        return;
      }
      membershipHere = roleHere ? { role: roleHere } : null;
    }
    if (!targetProfile || (!activeHere && !membershipHere)) {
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
    // only ever handed over by the owner, routes/ownership-transfer.ts).
    const school = must(await supabaseAdmin.from("schools").select("owner_id").eq("id", req.schoolId ?? "").maybeSingle());
    if (school?.owner_id && school.owner_id === id) {
      res.status(403).json({ error: "The school owner's role can't be changed. The owner can transfer ownership first.", code: "owner_role" });
      return;
    }

    if (id === req.userId) {
      res.status(403).json({ error: "You cannot change your own role" });
      return;
    }

    // A parent account stays a parent, wherever they are working right now
    // (this was only refused for a parent active in another school, so a
    // parent working here could be made a teacher and keep their child links).
    const roleBefore: string = membershipHere?.role ?? String(targetProfile.role ?? "");
    if (roleBefore === "admin" && role !== "admin" && (await refuseAdminTakenAway(req, res))) return;
    if (refuseParentRole(res, membershipHere?.role ?? (activeHere ? targetProfile.role : null), role)) return;

    // Their role in THIS school, in one step in the database
    // (sq_set_member_role): the membership, and the active role only while
    // they work here. Before, someone working here had profiles.role written
    // without naming the school, so a switch landing between the check above
    // and the write changed their role in the OTHER school.
    if (role === "student" && membershipHere?.role !== "student") {
      const full = await studentLimit(req.schoolId!, { accountId: id });
      if (full) {
        res.status(full.status).json(full.body);
        return;
      }
    }
    // This changes "the" role: with several, it would silently take the others
    // away. The dialog on the Users page sets them all (PUT /users/:id/roles).
    try {
      if ((await rolesHeldIn(id, req.schoolId)).length > 1) {
        res.status(409).json(SEVERAL_ROLES);
        return;
      }
    } catch {
      tenantLookupFailed(res);
      return;
    }
    let changedFrom: string | null;
    try {
      changedFrom = await setMemberRole(id, req.schoolId!, role);
    } catch (err) {
      // Became the owner a moment ago (a transfer accepted just now).
      if (gotAnotherRole(err)) {
        res.status(409).json(SEVERAL_ROLES);
        return;
      }
      if (becameOwner(err)) {
        res.status(403).json({ error: "The school owner's role can't be changed. The owner can transfer ownership first.", code: "owner_role" });
        return;
      }
      req.log?.warn?.({ err: (err as Error).message }, "role change failed");
      res.status(500).json({ error: "The role could not be changed. Try again in a moment." });
      return;
    }
    if (changedFrom === null) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    // No longer staff here: not the teacher of this school's courses either
    // (course access trusts the course's teacher wherever they are working).
    // This used to be skipped for someone working here, who stayed teacher
    // of record after being made a student.
    if (role === "student" || role === "staff") await unassignFromSchoolCourses(id, req.schoolId!);
    const oldRole = changedFrom || roleBefore;
    logPlatformAction({
      action: "user.role_changed",
      performedBy: req.userId,
      targetType: "user",
      targetId: id,
      targetName: [targetProfile.first_name, targetProfile.last_name].filter(Boolean).join(" ") || id,
      metadata: { newRole: role, oldRole, schoolId: req.schoolId, ...(activeHere ? {} : { activeElsewhere: true }) },
    });
    if (oldRole === "admin" && role !== "admin") tellOwnersOfOpenInvites(id);
    if (oldRole !== role) notifyRoleChanged(id, req.schoolId!, [role]);
    const { data: after } = await supabaseAdmin.from("profiles").select("*").eq("id", id).maybeSingle();
    const shown = after ?? targetProfile;
    res.json({ ...mapProfile(shown, shown.email as string | null), schoolId: req.schoolId, role, uniqueStudentId: await memberNumberOf(id, req.schoolId) });
    return;
  }

  // A super admin (not tied to a school): the role in the school the person
  // is working in. A school role goes through the same one-step change, named
  // for that school, so a switch at the same moment can't move it elsewhere.
  const before = must(await supabaseAdmin.from("profiles").select("role, school_id").eq("id", id).maybeSingle());
  if (await refuseOwnerDemotion(res, id, role, (before?.school_id as string | null) ?? null)) return;
  if (refuseParentRole(res, before?.role as string | null | undefined, role)) return;
  if (before?.school_id && isMembershipRole(role) && isMembershipRole(before.role)) {
    try {
      if ((await rolesHeldIn(id, before.school_id as string)).length > 1) {
        res.status(409).json(SEVERAL_ROLES);
        return;
      }
      const was = await setMemberRole(id, before.school_id as string, role);
      if (was === null) {
        res.status(409).json({ error: "This person changed school just now. Reload and try again." });
        return;
      }
    } catch (err) {
      if (gotAnotherRole(err)) {
        res.status(409).json(SEVERAL_ROLES);
        return;
      }
      if (becameOwner(err)) {
        res.status(409).json(OWNS_SCHOOL);
        return;
      }
      res.status(500).json({ error: "The role could not be changed. Try again in a moment." });
      return;
    }
    if (role === "student" || role === "staff") await unassignFromSchoolCourses(id, before.school_id as string);
    const { data: now } = await supabaseAdmin.from("profiles").select("*").eq("id", id).maybeSingle();
    if (!now) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    if (before.role === "admin" && role !== "admin") tellOwnersOfOpenInvites(id);
    if (before.role !== role) notifyRoleChanged(id, before.school_id as string, [role]);
    logPlatformAction({
      action: "user.role_changed",
      performedBy: req.userId,
      targetType: "user",
      targetId: id,
      targetName: [now.first_name, now.last_name].filter(Boolean).join(" ") || id,
      metadata: { newRole: role, oldRole: before.role, schoolId: before.school_id },
    });
    res.json({ ...mapProfile(now, now.email as string | null), schoolId: before.school_id, role, uniqueStudentId: await memberNumberOf(id, before.school_id as string) });
    return;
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
  if (before?.role !== role && data.school_id && role !== "super_admin") notifyRoleChanged(id, data.school_id as string, [role]);

  // The role is the one they hold in their active school; keep that
  // school's membership in step (a super admin is never a member).
  if (data.school_id && isMembershipRole(role)) await onlyRole(id, data.school_id as string, role);
  // No longer teaching staff there: not the teacher of that school's courses
  // either (the same as for a member working elsewhere, above). They stayed
  // the teacher of record: named on the course, sent its teacher notices.
  if (data.school_id && (role === "student" || role === "staff")) await unassignFromSchoolCourses(id, data.school_id as string);
  if (before?.role !== role) await clearTestMode(id);
  invalidateCachedProfile(id);
  if (before?.role === "admin" && role !== "admin") tellOwnersOfOpenInvites(id);

  logPlatformAction({
    action: "user.role_changed",
    performedBy: req.userId,
    targetType: "user",
    targetId: id,
    targetName: [data.first_name, data.last_name].filter(Boolean).join(" ") || id,
    metadata: { newRole: role },
  });

  const changed = before?.role === role ? data : { ...data, test_mode_enabled: false, test_mode_admin_access: false };
  res.json({ ...mapProfile(changed, data.email as string | null), uniqueStudentId: await memberNumberOf(id, data.school_id as string | null) });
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
    // The school's member number is added by the caller (memberNumbersIn):
    // profiles.unique_student_id is the account's old single ID, never shown.
    uniqueStudentId: null as string | null,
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
  // A tester's own Test Mode is given by an admin, not taken while viewing one.
  if (id === (await viewerIdOf(req))) {
    res.status(403).json({ error: "You can't change your own Test Mode while viewing as someone else.", code: "own_test_mode" });
    return;
  }

  const { data: target } = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", id)
    .single();

  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (req.userRole !== "super_admin") {
    let roleHere: SchoolRole | null;
    try {
      roleHere = await schoolRoleOf(id, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (!roleHere) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    // The owner's account is the owner's: another admin doesn't set flags on it.
    if (!(await refuseIfOwnerAccount(req, res, id))) return;
    // Test Mode sits on the account but is granted by ONE school. For
    // someone who also belongs to another school it would carry over there
    // (or, once they leave this school, work in the other one where nobody
    // granted it). Impersonation already refuses multi-school testers; don't
    // hand the flag out either. Turning it off always works.
    if (enabled) {
      // Nor for someone with several roles here: it is given for one of them.
      try {
        if ((await rolesHeldIn(id, req.schoolId)).length > 1) {
          res.status(409).json({ error: "Test Mode is only for someone with one role in the school.", code: "test_mode_several_roles" });
          return;
        }
      } catch {
        tenantLookupFailed(res);
        return;
      }
      let elsewhere: string[];
      try {
        elsewhere = await otherSchoolsOf(id, req.schoolId);
      } catch {
        tenantLookupFailed(res);
        return;
      }
      if (elsewhere.length > 0) {
        res.status(409).json({ error: "Test Mode only works for an account that belongs to one school.", code: "test_mode_multi_school" });
        return;
      }
    }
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
      schoolId: req.schoolId ?? null,
      transactional: true,
    }).catch(() => {});
  }

  res.json({ id: data.id, testModeEnabled: data.test_mode_enabled, testModeAdminAccess: data.test_mode_admin_access });
});

// POST /users/:id/reset-password - an admin sends a member of their school a
// password reset email (the person sets the new password themselves).
//
// POST /users/admin/reset-password (an admin typing someone else's new
// password) was removed: the web app never called it, and it was a direct
// account-takeover path that needed owner/admin/multi-school guards to stay
// safe. A request to it now reaches the route below with id "admin" and
// answers 404.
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

  // A member of this school (who may be working in another of their schools
  // right now). The email goes to the person, who sets the password.
  if (req.userRole !== "super_admin") {
    let roleHere: SchoolRole | null;
    try {
      roleHere = await schoolRoleOf(id, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (!roleHere) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    // Not the owner (docs/SECURITY_REVIEW.md 2): they use "Forgot password" themselves.
    if (!(await refuseIfOwnerAccount(req, res, id))) return;
  }

  const userEmail = targetProfile.email as string | null;

  if (!userEmail) {
    res.status(400).json({ error: "User has no email address" });
    return;
  }

  const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
    type: "recovery",
    email: userEmail,
    // The page where a new password is chosen. Without it the link opened the
    // site's front page, signed in, and never asked for a password.
    options: { redirectTo: `${appUrl()}/auth/reset-password` },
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

  // It used to say "sent" whether or not it left.
  try {
    await sendPasswordResetEmail({
      to: userEmail,
      resetUrl: resetLink,
      locale: await recipientLocale(id),
    });
  } catch (err) {
    logger.error({ err: mailErrorName(err) }, "password reset e-mail not sent");
    res.status(502).json({ code: "email_unavailable", error: "We can't send emails right now. Try again in a few minutes." });
    return;
  }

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

/** Told whatever their notification choices, like a changed role (lib/roleNotices.ts). */
function notifyRemovedFromSchool(userId: string, schoolId: string | null | undefined): void {
  if (!schoolId) return;
  void (async () => {
    const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", schoolId).maybeSingle();
    const schoolName = (school?.name as string | null) ?? "";
    // No school on the row: they can no longer open anything there.
    await notifyUsers({
      userIds: [userId],
      type: "removed_from_school",
      category: "platform",
      transactional: true,
      title: msg("notifications.removed_from_school.title", { school: schoolName }),
      body: msg("notifications.removed_from_school.body", { school: schoolName }),
      link: "/notifications",
      metadata: { removedSchoolId: schoolId },
    });
  })().catch((err) => logger.error({ err }, "removal notice failed"));
}
