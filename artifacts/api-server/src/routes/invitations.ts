import { OWN_INVITE, ownSelves } from "../lib/ownRecords";
import { noticeExtraRole } from "../lib/roleNotices";
import { missingPrerequisites, PREREQUISITE_LOOKUP_FAILED, prerequisiteRefusal } from "../lib/prerequisites";
import { findAccountByEmail } from "../lib/guestApplications";
import { appUrl } from "../lib/appUrl";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";
import { sendEnhancedInvite, sendWelcomeEmail } from "../lib/email";
import { enrollUserInSchoolChannels } from "./chat";
import { enrollStudentInCourse } from "../lib/enrollment";
import { PROGRAM_CLOSED, anyClosed } from "../lib/closedPrograms";
import { claimNotificationEvent, notifyUsers } from "../lib/notifications";
import { has, localeForEmail, msg, recipientLocale, t } from "../i18n";
import { logPlatformAction } from "../lib/auditLog";
import { addMemberRole, heldRolesTable, setMemberRole, ensureMembership, getMembership, isMembershipRole, removeMembership, setActiveSchool, setMemberRoles, switchRole, type MembershipRole } from "../lib/memberships";
import { studentLimit, takeInvitation } from "../lib/platformLimits";
import { isSchoolOwner, schoolRoleOf, rolesHeldIn } from "../lib/tenant";
import { isClosedOutAs, MEMBER_SUSPENDED } from "../lib/memberSuspensions";
import { must, mustIfThere } from "../lib/must";
import { isHiddenProgram, PROGRAM_DELETED, withoutHiddenCourses } from "../lib/deletedPrograms";
import { claimPendingPriorGrades } from "../lib/priorGrades";
import { COURSES_REQUIRED, COURSES_TEACHER_ONLY, changeInviteCourse, COURSES_INVALID, coursesOf, coursesStillOffered, giveInvitedCourses, INVITE_NOT_OPEN, invitedCourseIds, openTeacherInvites, readInviteCourses, takeBackCourses, tellCoursesLeft, tellInvitedTeacher, writeInviteCourses, type GivenCourses } from "../lib/teacherInvites";
import { inTurn } from "../lib/checkoutGuard";
import { inviteTaken, invitesWaiting, takeInviteTurn } from "../lib/inviteAgain";
import { invitesToReview, keepInvites } from "../lib/inviteSenders";
import { callerOwnerPowers } from "../lib/ownerPowers";

const router: IRouter = Router();

/** One plain address: no spaces, commas, semicolons, angle brackets or quotes. */
const SINGLE_EMAIL_RX = /^[^\s@,;<>"'()]+@[^\s@,;<>"'()]+\.[^\s@,;<>"'()]+$/;

interface CreateInviteParams {
  email: string;
  role: string;
  programId?: string | null;
  studentId?: string | null;
  schoolId: string;
  invitedBy: string;
  /** CSV bulk import (routes/bulk-import.ts): pre-fills the accept form. */
  firstName?: string | null;
  lastName?: string | null;
  /** Courses already validated to this school: a student (CSV import) is enrolled in them on accept, a teacher teaches them (lib/teacherInvites.ts). */
  courseIds?: string[] | null;
  /** CSV bulk import lets a student be invited with courses but no program. */
  programOptional?: boolean;
  /**
   * false = create the invitation without emailing it yet (prior-grades.sql
   * invitations.email_status = 'held'); Send invitations emails it later
   * (POST /invitations/:id/send). Default true.
   */
  sendEmail?: boolean;
  /** CSV students import: parent/guardian emails to link or invite when the student accepts. */
  parentEmails?: string[] | null;
  /** The addresses of whoever is inviting (lib/ownRecords.ts ownSelves): nobody gives themselves a role. */
  ownEmails?: Set<string>;
}

const INVITE_DAYS = 7;

const SCHOOL_UNAVAILABLE = {
  code: "school_unavailable",
  error: "This school isn't taking new members right now, so the invitation can't be used. Contact the school.",
};

/** The school exists, isn't deleted (archived) and isn't suspended. */
async function schoolOpen(schoolId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", schoolId).maybeSingle();
  return !!data && data.is_active !== false && !data.deleted_at;
}
// A held invitation isn't emailed yet; it gets the usual 7 days from when it
// is sent. Until then it must not expire (or be pruned by retention).
const HELD_DAYS = 365;

const OWN_PARENT = { code: "own_parent", error: "This is the student's own email address. A parent needs an email address of their own." };

export type CreateInviteResult =
  | { ok: true; invitation: Record<string, unknown>; emailed: boolean | null }
  | { ok: false; email: string; error: string; code?: string; limit?: number; left?: number; resetAt?: string; retryAt?: string };

/**
 * Shared by the single-invite route and the CSV bulk-import route — same
 * validation, same invitation row, same email. Kept as one function so the
 * two entry points can't drift (e.g. bulk-import silently skipping the
 * program-required-for-students check a one-off invite enforces).
 */
export async function createInvitation(params: CreateInviteParams): Promise<CreateInviteResult> {
  const { role, programId, studentId, schoolId, invitedBy, firstName, lastName, courseIds, programOptional, parentEmails } = params;
  const sendEmail = params.sendEmail !== false;
  const email = typeof params.email === "string" ? params.email.trim().toLowerCase() : "";

  // Exactly one address. A value like "a@x.org, b@y.org" used to pass the
  // old "contains @" check and the mailer sent the invitation to every
  // address in it.
  if (!email || email.length > 254 || !SINGLE_EMAIL_RX.test(email)) {
    return { ok: false, email, error: "Missing or invalid email" };
  }

  if (params.ownEmails?.has(email)) return { ok: false, email, ...OWN_INVITE };

  const validRoles = ["teacher", "staff", "student", "parent"];
  if (!validRoles.includes(role)) {
    return { ok: false, email, error: `Invalid role "${role}"` };
  }

  if (role === "teacher" && !courseIds?.length) return { ok: false, email, ...COURSES_REQUIRED };

  if (programId && role !== "student") {
    return { ok: false, email, error: "programId only applies to student invitations" };
  }

  if (role === "student" && !programId && !programOptional) {
    return { ok: false, email, error: "A program is required to invite a student" };
  }

  if (studentId && role !== "parent") {
    return { ok: false, email, error: "studentId only applies to parent invitations" };
  }

  if (role === "parent" && !studentId) {
    return { ok: false, email, error: "A student must be selected to invite a parent/guardian" };
  }

  if (programId) {
    const { data: program } = await supabaseAdmin
      .from("programs")
      .select("id")
      .eq("id", programId)
      .eq("school_id", schoolId)
      .maybeSingle();
    if (!program) {
      return { ok: false, email, error: "Program not found" };
    }
    if (await isHiddenProgram(programId)) {
      return { ok: false, email, ...PROGRAM_DELETED };
    }
  }
  // Accepting would enrol them: not into a closed program, or a course of one.
  if (role === "student" && (await anyClosed({ programId, courseIds }))) return { ok: false, email, ...PROGRAM_CLOSED.enroll };
  // Inviting someone in is the school's own decision, so a prerequisite it may
  // waive doesn't stop it; one it said nobody may skip does (lib/prerequisites.ts).
  if (role === "student" && (programId || courseIds?.length)) {
    let refused: ReturnType<typeof prerequisiteRefusal>;
    try {
      refused = prerequisiteRefusal(await missingPrerequisites({ schoolId, programIds: [programId], courseIds: courseIds ?? [], studentId: (await findAccountByEmail(email))?.id ?? null }), true);
    } catch {
      return { ok: false, email, ...PREREQUISITE_LOOKUP_FAILED };
    }
    if (refused) return { ok: false, email, code: refused.body.code, error: refused.body.error };
  }

  if (studentId) {
    // A student of THIS school (school_memberships): the profile row is only
    // where they work right now, so a student busy in another of their
    // schools was "not found".
    const roleHere = await schoolRoleOf(studentId, schoolId, ["student"]).catch(() => null);
    if (roleHere !== "student") {
      return { ok: false, email, error: "Student not found" };
    }
    // The child signs in with this very address: accepting made the child its
    // own parent, and the student account was gone.
    if ((await findAccountByEmail(email).catch(() => null))?.id === studentId) return { ok: false, email, ...OWN_PARENT };
  }

  if (role === "student") {
    const full = await studentLimit(schoolId, { invited: true });
    if (full) return { ok: false, email, error: full.body.error, code: full.body.code };
  }

  // Sent to them a moment ago (and deleted since, or listed twice): not again yet (lib/inviteAgain.ts).
  const turn = sendEmail ? await takeInviteTurn({ school_id: schoolId, email, role, student_id: studentId }) : null;
  if (turn?.refused) return { ok: false, email, ...turn.refused };

  // One that isn't e-mailed yet counts on the day it is sent.
  const place = sendEmail ? await takeInvitation(schoolId) : null;
  if (place?.refused) {
    await turn?.giveBack();
    return { ok: false, email, ...place.refused };
  }

  const expiresAt = new Date(Date.now() + (sendEmail ? INVITE_DAYS : HELD_DAYS) * 24 * 60 * 60 * 1000).toISOString();

  const { data: invitation, error: insertError } = await supabaseAdmin
    .from("invitations")
    .insert({
      email,
      role,
      school_id: schoolId,
      // Nobody when that account is gone: the parents of an imported student
      // are invited when the student joins, whoever imported them.
      invited_by: invitedBy || null,
      status: "pending",
      expires_at: expiresAt,
      program_id: programId ?? null,
      student_id: studentId ?? null,
      // Only sent when set, so single invites keep working before
      // bulk-import.sql has added these columns.
      ...(firstName ? { first_name: firstName } : {}),
      ...(lastName ? { last_name: lastName } : {}),
      ...(courseIds && courseIds.length > 0 ? { course_ids: courseIds } : {}),
      // prior-grades.sql: only sent when used, like the columns above.
      ...(!sendEmail ? { email_status: "held" } : {}),
      ...(parentEmails && parentEmails.length > 0 ? { parent_emails: parentEmails } : {}),
    })
    .select()
    .single();

  if (insertError || !invitation) {
    console.error("[invitations] insert failed:", insertError?.message);
    if (place) await place.giveBack();
    await turn?.giveBack();
    return { ok: false, email, error: "Failed to create invitation" };
  }

  // One whose e-mail didn't leave waits like the held ones ("Not sent yet",
  // with its Send button). It was listed as sent, and the person never heard.
  const emailed = sendEmail ? await sendInvitationEmail(invitation, invitedBy) : null;
  if (emailed === false) {
    if (place) await place.giveBack();
    await turn?.giveBack();
    const { error } = await supabaseAdmin.from("invitations").update({ email_status: "held", expires_at: new Date(Date.now() + HELD_DAYS * 86_400_000).toISOString() }).eq("id", invitation.id as string);
    if (error) console.error("[invitations] could not mark as not sent:", error.message);
  }

  logPlatformAction({
    action: sendEmail ? "invitation.sent" : "invitation.created_held",
    performedBy: invitedBy,
    targetType: "invitation",
    targetId: invitation.id as string,
    targetName: email,
    metadata: { role, ...(sendEmail ? { emailed } : { held: true }) },
  });

  return { ok: true, invitation, emailed };
}

/** A student invitation that would enrol them in a closed program. */
async function invitedIntoClosed(invitation: Record<string, unknown>): Promise<boolean> {
  if (invitation.role !== "student") return false;
  const courseIds = Array.isArray(invitation.course_ids) ? (invitation.course_ids as unknown[]).map(String) : [];
  // One in Deleted programs is left out when they join, closed or not.
  const programId = (invitation.program_id as string | null) ?? null;
  return anyClosed({ programId: (await isHiddenProgram(programId)) ? null : programId, courseIds: (await withoutHiddenCourses(courseIds.map((id) => ({ id })), "id")).map((c) => c.id) });
}

/** Emails an invitation's link (never throws: the invitation row exists either way). */
export async function sendInvitationEmail(invitation: Record<string, unknown>, invitedBy: string): Promise<boolean> {
  const schoolId = invitation.school_id as string;
  const email = invitation.email as string;
  const role = invitation.role as string;
  const [schoolResult, profileResult] = await Promise.all([
    supabaseAdmin.from("schools").select("name, logo_url").eq("id", schoolId).single(),
    invitedBy ? supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", invitedBy).maybeSingle() : { data: null },
  ]);

  const schoolName = schoolResult.data?.name ?? "SolomonQuest School";
  const schoolLogoUrl = schoolResult.data?.logo_url ?? undefined;
  const inviter = [profileResult.data?.first_name, profileResult.data?.last_name].filter(Boolean).join(" ").trim();

  const inviteUrl = `${appUrl()}/invite/${invitation.token}`;

  try {
    // The invitee may not have an account yet: their profile's language if
    // they do, else the school's default.
    const locale = await localeForEmail(email, schoolId);
    const courses = (await coursesStillOffered(invitation).catch(() => [])).map((c) => c.title);
    await sendEnhancedInvite({ to: email, schoolName, schoolLogoUrl, inviterName: inviter || t(locale, "email.invite.an_admin"), inviteUrl, role, locale, courses });
    return true;
  } catch (emailError) {
    console.error("[invitations] email send error:", emailError);
    return false;
  }
}

/** failed: a look-up went wrong or today's invitations are used up, so nothing was done (importing the file again does it). */
export interface ParentOutcome { email: string; outcome: "linked" | "invited" | "already" | "skipped" | "failed"; error?: string; code?: string }

/**
 * A read that decides whether a parent is written to, asked a second time when
 * it fails: "no answer" was taken for "no such person" and "not invited yet",
 * and the parent was invited again.
 */
async function sure<T>(ask: () => PromiseLike<{ data: T; error: { message: string; code?: string } | null }>): Promise<T> {
  const first = await ask();
  if (!first.error) return first.data;
  await new Promise((r) => setTimeout(r, 300));
  return must(await ask());
}

/**
 * Parent/guardian emails from the students import, for a student who now
 * has an account: an existing parent of the school is linked at once; anyone
 * else gets a parent invitation for this student (emailed unless held).
 * Returns what was done per email.
 */
export async function linkOrInviteParents(opts: {
  studentId: string;
  schoolId: string;
  emails: string[];
  invitedBy: string;
  sendEmail: boolean;
  ownEmails?: Set<string>;
}): Promise<ParentOutcome[]> {
  const out: ParentOutcome[] = [];
  for (const raw of opts.emails) {
    const email = raw.trim().toLowerCase();
    if (!email || !SINGLE_EMAIL_RX.test(email)) { out.push({ email, outcome: "skipped", error: "invalid email" }); continue; }
    try {
      const parent = await sure(() => supabaseAdmin
        .from("profiles")
        .select("id, role, school_id")
        .eq("email", email)
        .maybeSingle());
      // Their role in THIS school (they may be working in another of their schools right now).
      const roleHere = parent ? await schoolRoleOf(parent.id as string, opts.schoolId, ["parent"]) : null;
      if (parent && roleHere === "parent") {
        const link = await sure(() => supabaseAdmin
          .from("parent_student_links")
          .select("id")
          .eq("parent_id", parent.id as string)
          .eq("student_id", opts.studentId)
          .maybeSingle());
        if (link) { out.push({ email, outcome: "already" }); continue; }
        const { error } = await supabaseAdmin
          .from("parent_student_links")
          .upsert({ parent_id: parent.id, student_id: opts.studentId }, { onConflict: "parent_id,student_id" });
        out.push(error ? { email, outcome: "skipped", error: error.message } : { email, outcome: "linked" });
        continue;
      }
      // Someone with another role here (a teacher whose child studies here) is
      // invited like anyone else: accepting adds the parent role to theirs.
      const pending = await sure(() => supabaseAdmin
        .from("invitations")
        .select("id")
        .eq("school_id", opts.schoolId)
        .eq("email", email)
        .eq("role", "parent")
        .eq("student_id", opts.studentId)
        .eq("status", "pending")
        // One that ran out opens nothing: they are invited again.
        .gt("expires_at", new Date().toISOString())
        .limit(1));
      if ((pending ?? []).length > 0) { out.push({ email, outcome: "already" }); continue; }
      const r = await createInvitation({
        email,
        role: "parent",
        studentId: opts.studentId,
        schoolId: opts.schoolId,
        invitedBy: opts.invitedBy,
        sendEmail: opts.sendEmail,
        ownEmails: opts.ownEmails,
      });
      out.push(r.ok ? { email, outcome: "invited" } : { email, outcome: r.code === "invitation_limit" || r.code === "invitation_too_soon" ? "failed" : "skipped", error: r.error, code: r.code });
    } catch (err) {
      console.warn("[invitations] parent not linked or invited, a look-up failed:", (err as Error).message);
      out.push({ email, outcome: "failed", error: "Could not be saved" });
    }
  }
  return out;
}

/** The parents named in the import, once their child is in. Their addresses go when each was seen to. */
async function inviteImportedParents(invitation: Record<string, unknown>, studentId: string): Promise<void> {
  const done = await linkOrInviteParents({
    studentId,
    schoolId: invitation.school_id as string,
    emails: ((invitation.parent_emails as unknown[] | null) ?? []).map(String),
    invitedBy: (invitation.invited_by as string | null) ?? "",
    sendEmail: true,
  });
  if (done.some((d) => d.outcome === "failed")) return;
  must(await supabaseAdmin.from("invitations").update({ parent_emails: null }).eq("id", invitation.id as string));
}

/**
 * The hourly job: a student who is in, whose parents were never seen to (the
 * server stopped between the two). The used invitation can't be opened again,
 * so nobody would have: neither the school nor the parent is told anything.
 * Someone already written to for this child isn't written to again. Only what
 * the acceptance itself marked as still to do: an invitation used before that
 * keeps its list for good, and a parent the school had removed since, or whose
 * invitation it had cancelled, would have been invited again.
 */
export async function finishImportedParents(now = Date.now()): Promise<number> {
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const { data, error } = await supabaseAdmin
    .from("invitations")
    .select("*")
    .eq("role", "student")
    .eq("status", "accepted")
    .not("parent_emails->todo", "is", null)
    .gte("accepted_at", ago(3 * 86_400_000))
    .lte("accepted_at", ago(10 * 60_000))
    .limit(200);
  // prior-grades.sql not run yet: there are none.
  if (error && /parent_emails/.test(error.message ?? "")) return 0;
  let finished = 0;
  for (const invitation of must({ data, error }) ?? []) {
    try {
      const todo = (invitation.parent_emails as { todo?: unknown } | null)?.todo;
      const emails = Array.isArray(todo) ? todo.map((e) => String(e).trim().toLowerCase()) : [];
      if (!emails.length || !(await schoolOpen(invitation.school_id as string))) continue;
      if (!(await claimNotificationEvent(`import_parents:${invitation.id as string}`, 1800))) continue; // another server is on it
      const student = must(await supabaseAdmin.from("profiles").select("id").eq("email", String(invitation.email).trim().toLowerCase()).maybeSingle());
      if (!student || (await schoolRoleOf(student.id as string, invitation.school_id as string, ["student"])) !== "student") continue;
      // Whatever became of an earlier one (it ran out, was used): that parent was written to.
      const sent = must(await supabaseAdmin.from("invitations").select("email").eq("school_id", invitation.school_id as string).eq("student_id", student.id as string).in("email", emails)) ?? [];
      const told = new Set(sent.map((r) => String(r.email).toLowerCase()));
      await inviteImportedParents({ ...invitation, parent_emails: emails.filter((e) => !told.has(e)) }, student.id as string);
      finished++;
    } catch (err) {
      console.warn("[invitations] imported parents not finished:", (err as Error).message);
    }
  }
  return finished;
}

// ─── POST /invitations — admin creates invite ─────────────────────────────────

router.post(
  "/invitations",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId, userId } = req;

      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }

      const { email, role = "teacher", programId, studentId, courseIds } = req.body as {
        email?: string;
        role?: string;
        programId?: string;
        studentId?: string;
        /** A teacher's: the courses they will teach once they accept. */
        courseIds?: unknown;
      };

      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }
      if (role !== "teacher" && Array.isArray(courseIds) && courseIds.length) {
        res.status(400).json(COURSES_TEACHER_ONLY);
        return;
      }
      const chosen = role === "teacher" ? await readInviteCourses(schoolId, typeof email === "string" ? email.trim().toLowerCase() : "", courseIds) : { ok: true as const, ids: [] };
      if (!chosen.ok) {
        res.status(chosen.status).json(chosen.body);
        return;
      }

      const result = await createInvitation({
        email: email ?? "",
        role,
        programId,
        studentId,
        courseIds: chosen.ids,
        schoolId,
        invitedBy: userId ?? "",
        ownEmails: (await ownSelves(req)).emails,
      });

      if (!result.ok) {
        if (result.code === PROGRAM_DELETED.code) {
          res.status(409).json(PROGRAM_DELETED);
          return;
        }
        if (result.code === PROGRAM_CLOSED.enroll.code) {
          res.status(409).json(PROGRAM_CLOSED.enroll);
          return;
        }
        if (result.code === "invitation_limit") {
          res.status(409).json({ error: result.error, code: result.code, limit: result.limit, left: result.left, resetAt: result.resetAt });
          return;
        }
        if (result.code === "invitation_too_soon") {
          res.status(409).json({ error: result.error, code: result.code, retryAt: result.retryAt });
          return;
        }
        const status = result.code === "student_limit" ? 409 : result.error === "Program not found" || result.error === "Student not found" ? 404 : 400;
        res.status(status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
        return;
      }

      res.status(201).json({ invitation: result.invitation, emailed: result.emailed });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in POST /invitations:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── POST /invitations/bulk — admin bulk-imports a roster (CSV parsed client-side) ───
// Accepts rows already parsed into JSON on the client (simpler and safer
// than parsing arbitrary uploaded CSV server-side) and creates one
// invitation per row via the same createInvitation() path as a single
// invite, so behavior can't drift between the two. Capped at 500 rows per
// request — this is a roster import, not a bulk-mail tool.
router.post(
  "/invitations/bulk",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId, userId } = req;

      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }

      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }

      const { rows } = req.body as {
        rows?: { email?: string; role?: string; programId?: string; studentId?: string; courseIds?: unknown }[];
      };

      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: "rows (a non-empty array) is required" });
        return;
      }
      if (rows.length > 500) {
        res.status(400).json({ error: "A single import is capped at 500 rows — split it into smaller batches" });
        return;
      }

      const results: { email: string; success: boolean; error?: string }[] = [];
      const ownEmails = (await ownSelves(req)).emails;

      // Sequential, not parallel — this can be dozens to hundreds of rows,
      // each doing its own inserts and sending an email; a burst of
      // concurrent sends is more likely to trip an email-provider rate
      // limit than a plain create-user route ever would.
      for (const given of rows) {
        // One bad row, or a moment without the database, is said of that row: the
        // whole list was answered "failed" with half of it sent, and sent again.
        const row = given && typeof given === "object" ? given : {};
        const email = typeof row.email === "string" ? row.email.trim().toLowerCase() : "";
        const role = row.role ?? "student";
        try {
          const chosen = role === "teacher" ? await readInviteCourses(schoolId, email, row.courseIds) : { ok: true as const, ids: undefined };
          if (!chosen.ok) {
            results.push({ email, success: false, ...chosen.body });
            continue;
          }
          const result = await createInvitation({
            email,
            role,
            programId: row.programId,
            studentId: row.studentId,
            courseIds: chosen.ids,
            schoolId,
            invitedBy: userId ?? "",
            ownEmails,
          });
          results.push(
            result.ok && result.emailed === false
              ? { email, success: false, error: "The invitation is saved, but its email could not be sent. Send it again from the list of invitations." }
              : result.ok ? { email, success: true } : { email, success: false, error: result.error, ...(result.code ? { code: result.code } : {}) }
          );
        } catch (err) {
          console.warn("[invitations] a row of a list failed:", (err as Error).message);
          results.push({ email, success: false, error: "Could not be saved. Try again in a moment." });
        }
      }

      const succeeded = results.filter((r) => r.success).length;
      res.status(207).json({
        total: results.length,
        succeeded,
        failed: results.length - succeeded,
        results,
      });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in POST /invitations/bulk:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── GET /invitations — list school invitations ───────────────────────────────

router.get(
  "/invitations",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId } = req;

      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }

      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }

      const list = (cols: string) =>
        supabaseAdmin
          .from("invitations")
          .select(cols)
          .eq("school_id", schoolId)
          .order("created_at", { ascending: false });
      const base = "id, email, role, status, created_at, expires_at, accepted_at, archived, program_id, student_id, programs(name)";
      // email_status (prior-grades.sql): 'held' = imported, not emailed yet.
      let { data: invitations, error } = await list(`${base}, email_status, course_ids`);
      if (error && /email_status/.test(error.message ?? "")) ({ data: invitations, error } = await list(base));

      if (error) {
        console.error("[invitations] list error:", error);
        res.status(500).json({ error: error.message ?? "Failed to fetch invitations" });
        return;
      }

      // What an open teacher invitation will give them, by name.
      const rows = (invitations ?? []) as unknown as Record<string, unknown>[];
      const waiting = rows.filter((inv) => inv.status === "pending");
      const titles = new Map((await coursesOf(schoolId, [...new Set(waiting.flatMap(invitedCourseIds))])).map((c) => [c.id, c]));
      const [waits, review, owner] = await Promise.all([
        invitesWaiting(schoolId, waiting),
        // null: it couldn't be told, and the page says so.
        invitesToReview(schoolId).catch((err) => {
          console.error("[invitations] open invitations of former admins could not be looked up:", (err as Error).message);
          return null;
        }),
        callerOwnerPowers(req, schoolId).then((c) => c.owner).catch(() => false),
      ]);
      res.json({
        // Open ones sent by somebody who is no longer an admin: for the owner to keep or cancel.
        review: review?.map(({ senderId: _senderId, ...r }) => r) ?? null,
        canKeep: owner,
        invitations: rows.map(({ course_ids, student_id, ...inv }) => ({
          ...inv,
          /** Sent less than ten minutes ago: when it may be sent again. */
          sendAgainAt: inv.status === "pending" ? waits({ email: inv.email, role: inv.role, student_id }) : null,
          courses: inv.role === "teacher" && inv.status === "pending"
            ? invitedCourseIds({ role: inv.role, course_ids }).flatMap((id) => (titles.has(id) ? [{ id, title: titles.get(id)!.title, hasTeacher: !!titles.get(id)!.teacher_id }] : []))
            : undefined,
          programName: (inv.programs as Record<string, unknown> | null)?.name ?? null,
          programs: undefined,
        })),
      });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in GET /invitations:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── POST /invitations/:id/send — email a held (or re-send a pending) invitation ─
// Imported students can be created without emailing them (Bulk import ->
// "Send invitations later"); this sends one. A fresh 7-day expiry starts
// now. Accepted invitations are refused. Bulk: POST /bulk/invitations/send.
router.post(
  "/invitations/:id/send",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId, userId } = req;
      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }
      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }
      const { data: invitation } = await supabaseAdmin
        .from("invitations")
        .select("*")
        .eq("id", req.params.id)
        .eq("school_id", schoolId)
        .maybeSingle();
      if (!invitation) {
        res.status(404).json({ error: "Invitation not found" });
        return;
      }
      // "expired": one that had run out when an SQL file closed those. It can be sent again too.
      if (invitation.status === "accepted") {
        res.status(409).json({ error: "This invitation has already been accepted", code: "already_accepted" });
        return;
      }
      if (await invitedIntoClosed(invitation)) {
        res.status(409).json(PROGRAM_CLOSED.enroll);
        return;
      }
      // One from before courses had to be chosen, or whose last one went to somebody else.
      if (invitation.role === "teacher" && !(await coursesStillOffered(invitation)).length) {
        res.status(400).json(COURSES_REQUIRED);
        return;
      }
      const turn = await takeInviteTurn(invitation);
      if (turn.refused) {
        res.status(409).json(turn.refused);
        return;
      }
      const place = await takeInvitation(schoolId);
      if (place.refused) {
        await turn.giveBack();
        res.status(409).json(place.refused);
        return;
      }
      const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const wasHeld = (invitation as Record<string, unknown>).email_status === "held";
      // Only over what was read: pressed twice (or by two admins) at once, one of
      // them sends it. Each press was an e-mail.
      const { data: mine, error: upError } = await supabaseAdmin
        .from("invitations")
        .update({ status: "pending", expires_at: expiresAt, ...(wasHeld ? { email_status: "sent" } : {}) })
        .eq("id", invitation.id)
        .eq("school_id", schoolId)
        .filter("expires_at", invitation.expires_at ? "eq" : "is", invitation.expires_at ?? null)
        .neq("status", "accepted")
        .select("id");
      if (upError) {
        await place.giveBack();
        await turn.giveBack();
        res.status(500).json({ error: "Failed to update the invitation" });
        return;
      }
      if (!mine?.length) {
        await place.giveBack();
        const now = must(await supabaseAdmin.from("invitations").select("status, expires_at").eq("id", invitation.id).eq("school_id", schoolId).maybeSingle());
        if (!now) res.status(404).json({ error: "Invitation not found" });
        else if (now.status === "accepted") res.status(409).json({ error: "This invitation has already been accepted", code: "already_accepted" });
        else if (new Date(now.expires_at as string).getTime() > Date.now()) res.json({ success: true, emailed: true, expiresAt: now.expires_at });
        else res.status(409).json({ error: "Failed to update the invitation" });
        return;
      }
      const sent = await sendInvitationEmail(invitation, userId ?? "");
      if (!sent && wasHeld) await supabaseAdmin.from("invitations").update({ email_status: "held" }).eq("id", invitation.id).eq("school_id", schoolId);
      logPlatformAction({
        action: wasHeld ? "invitation.sent" : "invitation.resent",
        performedBy: userId,
        targetType: "invitation",
        targetId: invitation.id as string,
        targetName: invitation.email as string,
        metadata: { role: invitation.role, held: wasHeld, emailed: sent },
      });
      if (!sent) {
        await place.giveBack();
        await turn.giveBack();
        res.status(502).json({ error: "The email could not be sent. Try again later.", code: "email_failed" });
        return;
      }
      res.json({ success: true, emailed: sent, expiresAt });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in POST /invitations/:id/send:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── POST /invitations/keep — the owner keeps those of a former admin ─────────
// The ones shown, by id: one that came up meanwhile wasn't looked at. (To
// cancel them: DELETE /invitations/:id and POST /bulk/invitations/delete, open
// to every admin as before.)

router.post(
  "/invitations/keep",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId, userId } = req;
      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }
      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }
      if (!(await callerOwnerPowers(req, schoolId)).owner) {
        res.status(403).json({ error: "Only the school's owner can keep these invitations.", code: "owner_only" });
        return;
      }
      const ids = (req.body as { ids?: unknown } | undefined)?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((id) => typeof id === "string")) {
        res.status(400).json({ error: "Choose the invitations from the list (500 at most)." });
        return;
      }
      const kept = await keepInvites(schoolId, ids as string[], userId!);
      for (const k of kept) logPlatformAction({ action: "invitation.kept", performedBy: userId, targetType: "invitation", targetId: k.id, targetName: k.email, metadata: { role: k.role, sentBy: k.senderId, senderWas: k.why } });
      res.json({ kept: kept.map((k) => k.id) });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in POST /invitations/keep:", err);
      res.status(500).json({ error: "Could not be saved. Try again in a moment." });
    }
  }
);

// ─── PUT /invitations/:id/courses — what an invited teacher will teach ─────────

router.put(
  "/invitations/:id/courses",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId, userId } = req;
      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }
      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }
      const id = String(req.params.id);
      await inTurn(`teacher-invites:${schoolId}`, async () => {
        const invitation = must(await supabaseAdmin.from("invitations").select("id, email, role, status").eq("id", id).eq("school_id", schoolId).maybeSingle());
        if (!invitation) {
          res.status(404).json({ error: "Invitation not found" });
          return;
        }
        if (invitation.role !== "teacher") {
          res.status(400).json(COURSES_TEACHER_ONLY);
          return;
        }
        if (invitation.status !== "pending") {
          res.status(409).json(INVITE_NOT_OPEN);
          return;
        }
        if ((await ownSelves(req)).emails.has(String(invitation.email).toLowerCase())) {
          res.status(403).json(OWN_INVITE);
          return;
        }
        const chosen = await readInviteCourses(schoolId, String(invitation.email), (req.body as { courseIds?: unknown } | undefined)?.courseIds ?? []);
        if (!chosen.ok) {
          res.status(chosen.status).json(chosen.body);
          return;
        }
        if (!chosen.ids.length) {
          res.status(400).json(COURSES_REQUIRED);
          return;
        }
        if (!(await writeInviteCourses(id, schoolId, chosen.ids))) {
          res.status(409).json(INVITE_NOT_OPEN);
          return;
        }
        logPlatformAction({ action: "invitation.courses_changed", performedBy: userId, targetType: "invitation", targetId: id, targetName: invitation.email as string, metadata: { courseIds: chosen.ids } });
        res.json({ courses: (await coursesOf(schoolId, chosen.ids)).map((c) => ({ id: c.id, title: c.title, hasTeacher: !!c.teacher_id })) });
      });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in PUT /invitations/:id/courses:", err);
      if (!res.headersSent) res.status(500).json({ error: "Could not be saved. Try again in a moment." });
    }
  }
);

// ─── PUT /courses/:id/invited-teacher — chosen in the course form ─────────────
// Somebody invited but not here yet: the course goes on their invitation (and
// off any other). `invitationId: null`: nobody invited is to teach it any more.

router.put(
  "/courses/:id/invited-teacher",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId, userId } = req;
      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }
      const invitationId = (req.body as { invitationId?: unknown } | undefined)?.invitationId ?? null;
      if (!schoolId || (invitationId !== null && typeof invitationId !== "string")) {
        res.status(400).json({ error: "Choose an invitation from the list." });
        return;
      }
      const courseId = String(req.params.id).toLowerCase();
      await inTurn(`teacher-invites:${schoolId}`, async () => {
        const open = await openTeacherInvites(schoolId);
        const to = invitationId === null ? null : open.find((i) => i.id === invitationId);
        if (to === undefined) {
          res.status(409).json(INVITE_NOT_OPEN);
          return;
        }
        if (to && (await ownSelves(req)).emails.has(String(to.email).toLowerCase())) {
          res.status(403).json(OWN_INVITE);
          return;
        }
        // Only this course is checked: another one on the invitation may have found a teacher since.
        const chosen = await readInviteCourses(schoolId, String(to?.email ?? ""), [courseId]);
        if (!chosen.ok && (to || chosen.status !== 409)) {
          res.status(chosen.status).json(chosen.body);
          return;
        }
        const put = to ? await changeInviteCourse(to.id as string, schoolId, courseId, true) : "done";
        if (put !== "done") {
          res.status(put === "full" ? 400 : 409).json(put === "full" ? COURSES_INVALID : INVITE_NOT_OPEN);
          return;
        }
        for (const other of open) {
          if (other.id !== to?.id && invitedCourseIds(other).includes(courseId)) await changeInviteCourse(other.id as string, schoolId, courseId, false);
        }
        logPlatformAction({ action: "invitation.courses_changed", performedBy: userId, targetType: "course", targetId: courseId, targetName: (to?.email as string | undefined) ?? undefined, metadata: { courseId, invitationId } });
        res.json({ success: true, email: to?.email ?? null });
      });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in PUT /courses/:id/invited-teacher:", err);
      if (!res.headersSent) res.status(500).json({ error: "Could not be saved. Try again in a moment." });
    }
  }
);

// ─── PATCH /invitations/:id/archive — archive/unarchive invitation ───────────

router.patch(
  "/invitations/:id/archive",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId } = req;
      const { id } = req.params;
      const { archived = true } = (req.body ?? {}) as { archived?: unknown };

      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }
      if (typeof archived !== "boolean") {
        res.status(400).json({ error: "archived must be true or false" });
        return;
      }

      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }

      const { data, error } = await supabaseAdmin
        .from("invitations")
        .update({ archived })
        .eq("id", id)
        .eq("school_id", schoolId)
        .select("id, archived")
        // An unknown id or another school's invitation matches no row: 404,
        // not a 500 ("JSON object requested, multiple (or no) rows returned").
        .maybeSingle();

      if (error) {
        console.error("[invitations] archive error:", error);
        res.status(500).json({ error: error.message ?? "Failed to update invitation" });
        return;
      }

      if (!data) {
        res.status(404).json({ error: "Invitation not found" });
        return;
      }

      res.json({ success: true, archived: data.archived });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in PATCH /invitations/:id/archive:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── DELETE /invitations/:id — cancel/delete invitation ──────────────────────

router.delete(
  "/invitations/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { userRole, schoolId } = req;
      const { id } = req.params;

      if (userRole !== "admin" && userRole !== "super_admin") {
        res.status(403).json({ error: "Forbidden: admin access required" });
        return;
      }

      if (!schoolId) {
        res.status(400).json({ error: "No school associated with this account" });
        return;
      }

      const { error, count } = await supabaseAdmin
        .from("invitations")
        .delete({ count: "exact" })
        .eq("id", id)
        .eq("school_id", schoolId);

      if (error) {
        console.error("[invitations] delete error:", error);
        res.status(500).json({ error: error.message ?? "Failed to delete invitation" });
        return;
      }

      if (count === 0) {
        res.status(404).json({ error: "Invitation not found" });
        return;
      }

      res.json({ success: true });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in DELETE /invitations/:id:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── GET /invitations/accept/:token — public: get invite details ──────────────

router.get(
  "/invitations/accept/:token",
  async (req, res: Response): Promise<void> => {
    try {
      const { token } = req.params;

      const { data: invitation, error } = await supabaseAdmin
        .from("invitations")
        .select("*")
        .eq("token", token)
        .single();

      if (error || !invitation) {
        res.status(404).json({ error: "Invitation not found" });
        return;
      }

      if (invitation.status === "accepted") {
        res.status(410).json({ error: "Invitation has already been accepted" });
        return;
      }

      if (new Date(invitation.expires_at) < new Date()) {
        res.status(410).json({ error: "Invitation has expired" });
        return;
      }

      // A school that was deleted (archived) or suspended takes nobody in:
      // accepting used to make it the person's active school, locked.
      if (!(await schoolOpen(invitation.school_id as string))) {
        res.status(410).json(SCHOOL_UNAVAILABLE);
        return;
      }

      // Said before they make an account for it.
      if (await invitedIntoClosed(invitation)) {
        res.status(409).json(PROGRAM_CLOSED.invited);
        return;
      }

      const { data: school } = await supabaseAdmin
        .from("schools")
        .select("name")
        .eq("id", invitation.school_id)
        .single();

      res.json({
        email: invitation.email,
        role: invitation.role,
        schoolName: school?.name ?? null,
        firstName: (invitation as Record<string, unknown>).first_name ?? null,
        lastName: (invitation as Record<string, unknown>).last_name ?? null,
        // Names only, of those still waiting for a teacher.
        courses: (await coursesOf(invitation.school_id as string, invitedCourseIds(invitation))).filter((c) => !c.teacher_id).map((c) => c.title),
      });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in GET /invitations/accept/:token:", err);
      res.status(500).json({ error: err?.message ?? "Internal server error" });
    }
  }
);

// ─── POST /invitations/accept/:token — accept invitation ─────────────────────

// requireAuthAnySchool: accepting is about the person's own account, not the
// school they are working in. Someone whose school is suspended or deleted
// (archived, up to 30 days) was refused here with "this school has been
// suspended", so they couldn't take up an invitation from another school.
router.post(
  "/invitations/accept/:token",
  requireAuthAnySchool,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { token } = req.params;
      const { userId } = req;

      const { data: invitation, error } = await supabaseAdmin
        .from("invitations")
        .select("*")
        .eq("token", token)
        .single();

      if (error || !invitation) {
        res.status(404).json({ error: "Invitation not found" });
        return;
      }

      if (invitation.status === "accepted") {
        // Accepted by this very person, whose answer was lost on the way back:
        // they are in, and pressing the button again says so. Anyone else, or
        // someone who has left or moved on since, gets the refusal.
        const mine = must(await supabaseAdmin.from("profiles").select("email, role, school_id").eq("id", userId!).maybeSingle());
        if (
          (mine?.email as string | null)?.toLowerCase().trim() === invitation.email.toLowerCase().trim() &&
          mine?.school_id === invitation.school_id &&
          (await rolesHeldIn(userId!, invitation.school_id as string)).includes(invitation.role) &&
          (await schoolOpen(invitation.school_id as string))
        ) {
          res.json({ success: true, role: invitation.role, schoolId: invitation.school_id });
          return;
        }
        res.status(410).json({ error: "Invitation has already been accepted" });
        return;
      }

      if (new Date(invitation.expires_at) < new Date()) {
        res.status(410).json({ error: "Invitation has expired" });
        return;
      }

      // A school that was deleted (archived) or suspended takes nobody in:
      // accepting used to make it the person's active school, locked.
      if (!(await schoolOpen(invitation.school_id as string))) {
        res.status(410).json(SCHOOL_UNAVAILABLE);
        return;
      }

      // Security: this endpoint grants the invitation's role + school to
      // whatever account is currently authenticated. If that ever isn't the
      // actual invited person — e.g. someone already signed in (an admin
      // testing/previewing an invite link, a stale session, a forged
      // request) hits this with someone else's token — their OWN account
      // would silently be overwritten with the invite's role and school.
      // Require the caller's email to match the invited email.
      // (A read that fails anywhere here stops: "not known" once read as "no
      // role yet" and "belongs nowhere", which wrote the invitation's role
      // over a platform admin's and dropped the school they were in.)
      const callerProfile = must(await supabaseAdmin
        .from("profiles")
        .select("email, role, school_id")
        .eq("id", userId!)
        .maybeSingle());
      const callerEmail = (callerProfile?.email as string | null)?.toLowerCase().trim();
      if (!callerEmail || callerEmail !== invitation.email.toLowerCase().trim()) {
        res.status(403).json({
          error: "This invitation was sent to a different email address than the account you're signed in as.",
        });
        return;
      }

      // An invitation can't demote a platform super admin.
      const callerRole = callerProfile;
      if (callerRole?.role === "super_admin" || callerRole?.role === "platform_supervisor") {
        res.status(409).json({
          error: "A platform admin account can't join a school. Sign up with a different email address.",
        });
        return;
      }

      if (invitation.role === "parent" && invitation.student_id === userId) {
        res.status(409).json(OWN_PARENT);
        return;
      }

      // One they sent themselves (a role for oneself is for another admin to give); the owner may.
      if (invitation.invited_by === userId && !(await isSchoolOwner(userId!, invitation.school_id as string))) {
        res.status(403).json(OWN_INVITE);
        return;
      }

      // Suspended by this school: it stays closed to them, and accepting would
      // make it the school they work in. Good again once the school lifts it.
      // (Invited to work here: only their student and parent sides are closed.)
      if (await isClosedOutAs(invitation.role, userId!, invitation.school_id as string)) {
        res.status(403).json(MEMBER_SUSPENDED);
        return;
      }

      // Its program closed since it was sent: refused before anything changes,
      // rather than let in without the program it was for.
      if (await invitedIntoClosed(invitation)) {
        res.status(409).json(PROGRAM_CLOSED.invited);
        return;
      }

      // A role they don't have here yet is ADDED to theirs (several-roles.sql):
      // a teacher invited as a parent, or a student who starts helping as
      // staff, keeps what they were and switches between the two.
      // Joining another school ADDS a membership (school-memberships.sql):
      // someone who already belongs to a school (an owner, a teacher who
      // teaches at two schools) keeps it and can switch back from the
      // school switcher. The invited school becomes their active one.
      const current = await getMembership(userId!, invitation.school_id);
      const heldBefore = await rolesHeldIn(userId!, invitation.school_id as string);
      // Refused before anything changes: the invitation stays open for when there is room.
      if (invitation.role === "student" && !heldBefore.includes("student")) {
        const full = await studentLimit(invitation.school_id as string, { accountId: userId });
        if (full) {
          res.status(full.status).json(full.body);
          return;
        }
      }
      // The role is added and becomes the one in use, in this school: one step
      // in the database, which also keeps the school they are in now.
      if (callerRole?.school_id && isMembershipRole(callerRole.role)) {
        await ensureMembership(userId!, callerRole.school_id as string, callerRole.role, { orThrow: true });
      }
      const given = await addMemberRole(userId!, invitation.school_id as string, invitation.role as MembershipRole, { use: true });
      if (!given) {
        res.status(409).json({
          error: "This account already belongs to another school. Ask the school to invite a different email address.",
        });
        return;
      }

      // Now, not at the end: a try that stops below is finished by the next one,
      // which finds the role held, and nobody told them of it.
      void noticeExtraRole(given, userId!, invitation.school_id as string, invitation.role as string);

      // Auto-enroll user in school's public chat channels (non-blocking)
      enrollUserInSchoolChannels(userId!, invitation.school_id, invitation.invited_by).catch((e) =>
        console.warn("[invitations] chat enroll error:", e)
      );

      // What the invitation is for comes before it is marked accepted, and a
      // failure is said: opening it again puts it right. It used to run on
      // the side: the person was "in", without their program, their bill or
      // their child, and the used invitation could not be opened again.
      //
      // A transferring student invited straight into a program gets enrolled
      // in every course of that program, same as the normal cascade-enroll
      // path. Not one deleted since the invitation was sent (Deleted
      // programs): it enrolled them in courses nobody can open, and billed
      // its tuition.
      const placeBefore = invitation.role === "student" ? await placeOf(userId!, invitation.school_id as string) : null;
      if (invitation.role === "student" && invitation.program_id && !(await isHiddenProgram(invitation.program_id))) {
        const [first] = must(await supabaseAdmin
          .from("courses")
          .select("id, teacher_id")
          .eq("program_id", invitation.program_id)
          .eq("school_id", invitation.school_id)
          .order("id"))?.filter((c) => c.teacher_id !== userId) ?? [];
        // One course brings in the whole program (but not what they teach themselves).
        if (first) await enrollStudentInCourse(first.id as string, userId!);
        const { data: program } = await supabaseAdmin.from("programs").select("name").eq("id", invitation.program_id).maybeSingle();
        notifyUsers({
          userIds: [userId!],
          type: "program_enrolled",
          category: "platform",
          title: msg("notifications.program_enrolled.title"),
          body: program?.name
            ? msg("notifications.program_enrolled.body", { program: program.name })
            : msg("notifications.program_enrolled.body_unnamed"),
          link: "/dashboard/student",
          schoolId: invitation.school_id,
          dedupeKey: `program_enrolled:invitation:${invitation.id}`,
        }).catch((e) => console.warn("[invitations] program notify error:", e));
      }

      // A CSV-imported student invitation can name specific courses
      // (bulk-import.sql's invitations.course_ids). Ids were validated against
      // the school at import time; re-check here in case a course moved.
      const inviteCourseIds = (invitation as Record<string, unknown>).course_ids;
      if (invitation.role === "student" && Array.isArray(inviteCourseIds) && inviteCourseIds.length > 0) {
        const inviteCourses = must(await supabaseAdmin
          .from("courses")
          .select("id, teacher_id")
          .eq("school_id", invitation.school_id)
          .in("id", (inviteCourseIds as unknown[]).map(String)))?.filter((c) => c.teacher_id !== userId);
        for (const course of await withoutHiddenCourses((inviteCourses ?? []) as Record<string, unknown>[], "id")) {
          await enrollStudentInCourse(course.id as string, userId!);
        }
      }

      // A teacher's classes, chosen when they were invited, are theirs from now
      // on: nobody has to come back and add them to each course.
      let classes: GivenCourses = { given: [], already: [], left: [] };
      if (invitation.role === "teacher") classes = await giveInvitedCourses(invitation, userId!);

      // Past grades imported for this email while the invitation was
      // pending (prior-grades.sql) now belong to the account.
      if (invitation.role === "student") {
        await claimPendingPriorGrades(userId!, invitation.email, [invitation.school_id]);
      }

      // A parent invitation links the new account to the student it was
      // sent for.
      //
      // Only while the child is still a student of the inviting school: the
      // invitation may be weeks old, and a student who has left since (removed,
      // or made a teacher) is no longer this school's to share. Leaving a
      // school ends its parent links (lib/memberships.ts endSchoolParentLinks);
      // an old invitation must not make one afterwards.
      let newLink = false;
      if (invitation.role === "parent" && invitation.student_id) {
        if ((await schoolRoleOf(invitation.student_id as string, invitation.school_id as string, ["student"])) === "student") {
          newLink = !!must(await supabaseAdmin
            .from("parent_student_links")
            .upsert(
              { parent_id: userId, student_id: invitation.student_id },
              { onConflict: "parent_id,student_id", ignoreDuplicates: true }
            )
            .select("id"))?.length;
        }
      }

      // Mark invitation as accepted. Only the request that moves it from
      // pending sends the welcome e-mail and tells the inviter: the same link
      // accepted twice at once (double tap, retry) used to send both twice.
      const { data: claimed, error: inviteUpdateError } = await supabaseAdmin
        .from("invitations")
        // The import's parents are marked as still to do in the same write (finishImportedParents).
        .update({ status: "accepted", accepted_at: new Date().toISOString(), ...(invitation.role === "student" && Array.isArray(invitation.parent_emails) && invitation.parent_emails.length ? { parent_emails: { todo: invitation.parent_emails } } : {}) })
        .eq("id", invitation.id)
        .neq("status", "accepted")
        // Still open: it is closed when the person is removed, or a role taken from them.
        .or(`expires_at.gt."${new Date().toISOString()}",expires_at.eq."${String(invitation.expires_at)}"`)
        .select("*");

      if (inviteUpdateError) {
        console.error("[invitations] status update error:", inviteUpdateError);
        res.status(500).json({ error: "Joining could not be finished. Open the invitation again in a moment." });
        return;
      }
      const firstAccept = (claimed ?? []).length > 0;
      // Not there to mark, or closed: an admin deleted it, removed the person or
      // took a role from them while it was being accepted, and was told so. What
      // was done above is taken back (they stayed in, or came back).
      if (!firstAccept && must(await supabaseAdmin.from("invitations").select("status").eq("id", invitation.id).maybeSingle())?.status !== "accepted") {
        await takeBackCourses(classes.given, userId!);
        if (newLink) must(await supabaseAdmin.from("parent_student_links").delete().eq("parent_id", userId!).eq("student_id", invitation.student_id));
        if (placeBefore) await takeBackPlace(userId!, invitation.school_id as string, placeBefore);
        await takeBackAccept(userId!, invitation.school_id as string, given === "added" ? (invitation.role as MembershipRole) : null, current?.role ?? null, (callerProfile?.school_id as string | null) ?? null);
        res.status(410).json({ code: "invitation_cancelled", error: "This invitation has been cancelled. Contact the school." });
        return;
      }
      // The courses were changed in the moment between: what the invitation said last counts.
      if (firstAccept && invitation.role === "teacher") {
        const last = invitedCourseIds(claimed![0] as Record<string, unknown>);
        if (last.join() !== invitedCourseIds(invitation).join()) {
          const off = classes.given.filter((c) => !last.includes(c.id));
          await takeBackCourses(off, userId!);
          const more = await giveInvitedCourses(claimed![0] as Record<string, unknown>, userId!);
          classes = { ...more, given: [...classes.given.filter((c) => !off.includes(c)), ...more.given], already: more.already.filter((c) => !classes.given.some((g) => g.id === c.id)) };
        }
        // Told also of those a try before this one had given them already.
        tellInvitedTeacher(invitation, userId!, [...classes.given, ...classes.already]);
        if (classes.left.length) {
          const p = must(await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", userId!).maybeSingle());
          tellCoursesLeft(invitation, [p?.first_name, p?.last_name].filter(Boolean).join(" ") || String(invitation.email), classes.left);
        }
      }
      // The parent emails from the import, linked or invited by one request only
      // (the same link accepted twice at once invited each parent twice).
      const parentEmails = (invitation as Record<string, unknown>).parent_emails;
      if (firstAccept && invitation.role === "student" && Array.isArray(parentEmails) && parentEmails.length > 0) {
        inviteImportedParents(invitation as Record<string, unknown>, userId!).catch((e) => console.warn("[invitations] parent invite error:", e));
      }
      if (firstAccept) inviteTaken(invitation);
      if (firstAccept) notifyInviterOfAcceptance(invitation as Record<string, unknown>, userId!, [...classes.given, ...classes.already].map((c) => c.title));

      // Send welcome email (non-blocking)
      if (firstAccept) try {
        const [profileRes, schoolRes] = await Promise.all([
          supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", userId!).single(),
          supabaseAdmin.from("schools").select("name").eq("id", invitation.school_id).single(),
        ]);
        // No name: the email greets them without one (in their language).
        const firstName = (profileRes.data as any)?.first_name ?? "";
        const schoolName = (schoolRes.data as any)?.name;
        const email = invitation.email;
        if (email) {
          recipientLocale(userId!)
            .then((locale) => sendWelcomeEmail({ to: email, firstName, schoolName, role: invitation.role, loginUrl: `${appUrl()}/auth/login`, locale }))
            .catch((e) => console.warn("[invitations] welcome email error:", e));
        }
      } catch (e) {
        console.warn("[invitations] Could not send welcome email:", e);
      }

      res.json({ success: true, role: invitation.role, schoolId: invitation.school_id });
    } catch (err: any) {
      console.error("[invitations] Unhandled error in POST /invitations/accept/:token:", err);
      res.status(500).json({ error: "Joining could not be finished. Open the invitation again in a moment." });
    }
  }
);

type Place = { classes: Map<string, string>; chats: Set<string>; charges: Set<string> };

/** The classes (with their status), program chats and charges someone has in a school. Throws when it can't be read. */
async function placeOf(userId: string, schoolId: string): Promise<Place> {
  const [classes, chats, charges] = await Promise.all([
    supabaseAdmin.from("course_enrollments").select("course_id, status, courses!inner(school_id)").eq("student_id", userId).eq("courses.school_id", schoolId).then(must),
    supabaseAdmin.from("chat_channel_members").select("channel_id, chat_channels!inner(school_id, type)").eq("user_id", userId).eq("chat_channels.school_id", schoolId).eq("chat_channels.type", "program").then(must),
    supabaseAdmin.from("tuition_payments").select("id").eq("student_id", userId).eq("school_id", schoolId).then(mustIfThere),
  ]);
  return { classes: new Map((classes ?? []).map((c) => [c.course_id as string, c.status as string])), chats: new Set((chats ?? []).map((c) => c.channel_id as string)), charges: new Set((charges ?? []).map((c) => c.id as string)) };
}

/**
 * Takes back the classes, program chat and bill that came with a student invitation
 * cancelled while it was being accepted. Someone who is staff or a student
 * here already stays in the school, so they stayed in those classes, owing for
 * them. What they had before, and a charge something was paid on, is left.
 */
async function takeBackPlace(userId: string, schoolId: string, before: Place): Promise<void> {
  const now = await placeOf(userId, schoolId);
  const fresh = [...now.classes.keys()].filter((id) => !before.classes.has(id));
  // Gone, not "dropped": only a first enrolment is billed, and they never had one.
  if (fresh.length) must(await supabaseAdmin.from("course_enrollments").delete().eq("student_id", userId).in("course_id", fresh));
  for (const [id, status] of before.classes) {
    if (now.classes.has(id) && now.classes.get(id) !== status) must(await supabaseAdmin.from("course_enrollments").update({ status }).eq("student_id", userId).eq("course_id", id));
  }
  const chats = [...now.chats].filter((id) => !before.chats.has(id));
  if (chats.length) must(await supabaseAdmin.from("chat_channel_members").delete().eq("user_id", userId).in("channel_id", chats));
  const charges = [...now.charges].filter((id) => !before.charges.has(id));
  if (!charges.length) return;
  const paid = new Set((mustIfThere(await supabaseAdmin.from("tuition_ledger_entries").select("payment_id").in("payment_id", charges)) ?? []).map((e) => e.payment_id as string));
  const unpaid = charges.filter((id) => !paid.has(id));
  if (unpaid.length) must(await supabaseAdmin.from("tuition_payments").delete().eq("student_id", userId).in("id", unpaid));
}

/** Takes back the role an invitation gave that was cancelled meanwhile, and only that: what else changed since stays as it is now. */
async function takeBackAccept(userId: string, schoolId: string, gave: MembershipRole | null, using: MembershipRole | null, schoolBefore: string | null): Promise<void> {
  // several-roles.sql not run: the one role they have was replaced, and is put back.
  if ((await heldRolesTable()) === "school_memberships") {
    if (gave && using) await setMemberRole(userId, schoolId, using);
    else if (gave) await removeMembership(userId, schoolId);
    await backToSchool(userId, schoolId, schoolBefore);
    return;
  }
  if (using) await switchRole(userId, schoolId, using);
  const now = gave ? await rolesHeldIn(userId, schoolId) : [];
  if (gave && now.includes(gave)) {
    const rest = now.filter((r) => r !== gave);
    if (rest.length) await setMemberRoles(userId, schoolId, rest);
    else await removeMembership(userId, schoolId);
  }
  await backToSchool(userId, schoolId, schoolBefore);
}

/** Back to the school they were working in. */
async function backToSchool(userId: string, schoolId: string, schoolBefore: string | null): Promise<void> {
  const was = schoolBefore && schoolBefore !== schoolId ? await getMembership(userId, schoolBefore) : null;
  if (was) await setActiveSchool(userId, was.schoolId, was.role);
}

/**
 * A staff invitation was accepted: the person who sent it hears that the
 * new admin / teacher / staff member has joined (in-app, and e-mail per their
 * "School & account updates" choice), if they still work at that school.
 * Student and parent invitations don't notify: a class imported from a
 * spreadsheet would send the admin one notice per student.
 */
function notifyInviterOfAcceptance(invitation: Record<string, unknown>, joinedUserId: string, teaches: string[] = []): void {
  const inviter = invitation.invited_by as string | null;
  const role = String(invitation.role ?? "");
  const schoolId = invitation.school_id as string | null;
  if (!inviter || inviter === joinedUserId || !schoolId || !["admin", "teacher", "staff"].includes(role)) return;
  void (async () => {
    const [{ data: person }, { data: school }] = await Promise.all([
      supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", joinedUserId).maybeSingle(),
      supabaseAdmin.from("schools").select("name").eq("id", schoolId).maybeSingle(),
    ]);
    const name = [person?.first_name, person?.last_name].filter(Boolean).join(" ") || String(invitation.email ?? "");
    const schoolName = (school?.name as string | null) ?? "";
    await notifyUsers({
      userIds: [inviter],
      type: "invitation_accepted",
      category: "platform",
      title: msg("notifications.invitation_accepted.title", { name, school: schoolName }),
      body: (l) => [
        t(l, "notifications.invitation_accepted.body", { name, role: has(l, `common.role.${role}`) ? t(l, `common.role.${role}`) : role }),
        ...(teaches.length ? [t(l, "notifications.invitation_accepted.teaches", { courses: teaches.join(", ") })] : []),
      ].join(" "),
      link: "/dashboard/admin/users",
      schoolId,
      membersOnly: ["admin"],
      about: [joinedUserId],
      metadata: { invitationId: invitation.id, userId: joinedUserId },
      dedupeKey: `invitation_accepted:${String(invitation.id)}`,
    });
  })().catch((err) => console.warn("[invitations] inviter notice failed:", err));
}

export default router;
