import { noteFamilyMark, OWN_RECORD, ownSelves } from "../lib/ownRecords";
import { courseCodeRefusal } from "../lib/courseCodes";
import { fullName, namesDiffer } from "../lib/guestApplications";
import { missingPrerequisites, PREREQUISITE_LOOKUP_FAILED, prerequisiteRefusal } from "../lib/prerequisites";
import { Router, type IRouter, type Response } from "express";
import { must, mustIfThere } from "../lib/must";
import { hiddenIndex } from "../lib/deletedPrograms";
import { supabaseAdmin } from "../lib/supabase";
import { memberIdsWithRole } from "../lib/memberships";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { createInvitation, linkOrInviteParents } from "./invitations";
import { invitationsLeft } from "../lib/platformLimits";
import { courseLimit } from "../lib/platformLimits";
import { schoolRolesOf } from "../lib/tenant";
import { memberNumberKey, usersByMemberNumbers } from "../lib/memberNumbers";
import { logPlatformAction } from "../lib/auditLog";
import { enrollStudentInCourse } from "../lib/enrollment";
import { closedAmong } from "../lib/closedPrograms";
import {
  addressPrint,
  readdressPending,
  checkPriorFields,
  courseKey,
  isMissingPriorTable,
  priorRowValues,
  studentKey,
  termKey,
  type Issue,
} from "../lib/priorGrades";

// ---------------------------------------------------------------------------
// CSV bulk import (Admin → Bulk import). The browser parses the CSV and
// sends rows as JSON; every row is (re)validated here against the admin's
// OWN school — /validate returns the per-row preview, /commit re-runs the
// same validation and only writes rows that pass.
//
//   students → one invitation per row through the existing invitation flow
//              (createInvitation: invitation row + emailed link). No auth
//              users or passwords are created here. `sendInvitations: false`
//              creates them without emailing ("held", prior-grades.sql);
//              POST /bulk/invitations/send emails them later. Re-importing
//              is safe: a row matching a pending invitation (by email) or a
//              student of the school (by email or student ID) updates it
//              instead of adding a second one. `parentNames` (optional) is only
//              compared with the accounts the parent addresses already have:
//              a different name is a warning, nothing of it is stored.
//   courses  → course rows, like POST /courses.
//   prior-grades → past grades (prior-grades.sql) for students of the
//              school or people with a pending invitation; same student +
//              course + term again = update. Up to 10,000 rows.
//
// Row problems come back both as English text (errors / warnings) and as
// codes with values (errorCodes / warningCodes) the page translates.
// ---------------------------------------------------------------------------

const router: IRouter = Router();
const MAX_ROWS = 500;
const MAX_PRIOR_ROWS = 10000;
const EMAIL_RX = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");
const s = (v: unknown, max = 500) => String(v ?? "").trim().slice(0, max);
// NFC: a file made on a Mac can hold "ã" as two characters; the school's own list holds one.
const key = (v: string) => v.normalize("NFC").trim().toLowerCase();

function guard(req: AuthenticatedRequest, res: Response): string | null {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Admin access required" });
    return null;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "No school associated with this account" });
    return null;
  }
  return req.schoolId;
}

function rowsOf(req: AuthenticatedRequest, res: Response): Record<string, unknown>[] | null {
  const rows = (req.body ?? {}).rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: "rows (a non-empty array) is required" });
    return null;
  }
  const max = one(req.params.kind) === "prior-grades" ? MAX_PRIOR_ROWS : MAX_ROWS;
  if (rows.length > max) {
    res.status(400).json({ error: `A single import is capped at ${max} rows. Split the file into smaller batches.`, code: "too_many_rows", max });
    return null;
  }
  return rows.map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}));
}

/** Collects a row problem as English text plus a code the page translates. */
class RowIssues {
  errors: string[] = [];
  warnings: string[] = [];
  errorCodes: Issue[] = [];
  warningCodes: Issue[] = [];
  error(code: string, message: string, params?: Issue["params"]) { this.errors.push(message); this.errorCodes.push({ code, message, params }); }
  warn(code: string, message: string, params?: Issue["params"]) { this.warnings.push(message); this.warningCodes.push({ code, message, params }); }
  add(list: Issue[], kind: "error" | "warn") { for (const i of list) this[kind](i.code, i.message, i.params); }
  out() { return { errors: this.errors, warnings: this.warnings, errorCodes: this.errorCodes, warningCodes: this.warningCodes }; }
}

/** "a; b | c" → ["a","b","c"] */
function splitList(v: string): string[] {
  return v.split(/[;|]/).map((x) => x.trim()).filter(Boolean);
}

/** A row's parents as written: each address with the name in the same place ("a@x; b@x" and "Ana; João"). */
function parentPairs(r: Record<string, unknown>): { email: string; name: string }[] {
  const names = s(r.parentNames ?? r.parent_names, 2000).split(/[;|]/).map((x) => x.trim());
  const emails = s(r.parentEmails ?? r.parent_emails, 2000).replace(/,/g, ";").split(/[;|]/).map((x) => x.trim());
  // Addresses between commas, names too: "Ana Silva, João Silva" (one address: "Silva, Ana" is one name).
  const list = names.length === 1 && emails.length > 1 && names[0].split(",").length === emails.length ? names[0].split(",").map((x) => x.trim()) : names;
  return emails.map((email, i) => ({ email, name: list[i] ?? "" }));
}

// Every lookup of an import must be answered (must): "not known" read as "not
// here yet" made a second course of the same code, and invited everybody again.

async function programLookup(schoolId: string) {
  const [data, hidden] = await Promise.all([supabaseAdmin.from("programs").select("id, name, code, is_active").eq("school_id", schoolId).then(must), hiddenIndex()]);
  const map = new Map<string, { id: string; name: string; closed: boolean }>();
  // Last season's (closed) never stands in for this season's of the same name.
  const put = (k: string, v: { id: string; name: string; closed: boolean }) => {
    if (!v.closed || (map.get(k)?.closed ?? true)) map.set(k, v);
  };
  for (const p of data ?? []) {
    // One in Deleted programs isn't there to join: a new program with the
    // same name was passed over for it, and the students went into the bin.
    if (hidden.programIds.has(p.id as string)) continue;
    const v = { id: p.id as string, name: p.name as string, closed: p.is_active === false };
    if (p.name) put(key(p.name as string), v);
    if (p.code) put(key(p.code as string), v);
  }
  return map;
}

// ─── Students ───────────────────────────────────────────────────────────────

type StudentAction = "invite" | "update_invitation" | "update_member";

interface StudentRowResult {
  row: number;
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  studentId: string;
  program: string;
  courses: string;
  parentEmails: string;
  programId: string | null;
  programName: string | null;
  courseIds: string[];
  courseTitles: string[];
  parents: string[];
  /** What the commit will do: a new invitation, update the pending one, or update the existing student. */
  action: StudentAction | null;
  invitationId: string | null;
  profileId: string | null;
  errors: string[];
  warnings: string[];
  errorCodes: Issue[];
  warningCodes: Issue[];
}

interface PendingInvite { id: string; role: string; email: string; email_status?: string | null; parent_emails?: unknown; course_ids?: unknown; program_id?: string | null; first_name?: string | null; last_name?: string | null }
interface FoundProfile { id: string; email: string | null; school_id: string | null; role: string | null; first_name?: string | null; last_name?: string | null }

/** Students of this school among the given profiles (active school or a student membership). */
async function studentsOfSchool(schoolId: string, profiles: FoundProfile[]): Promise<Set<string>> {
  const roles = await schoolRolesOf(profiles.map((p) => p.id), schoolId, ["student"]);
  return new Set(profiles.filter((p) => roles.get(p.id) === "student").map((p) => p.id));
}

async function profilesBy(column: "email" | "id", values: string[]): Promise<FoundProfile[]> {
  const out: FoundProfile[] = [];
  for (let i = 0; i < values.length; i += 200) {
    const data = must(await supabaseAdmin
      .from("profiles")
      .select("id, email, school_id, role, first_name, last_name")
      .in(column, values.slice(i, i + 200)));
    out.push(...((data ?? []) as FoundProfile[]));
  }
  return out;
}

/**
 * The people whose member number IN THIS SCHOOL is one of `values`
 * (member-numbers.sql), keyed by memberNumberKey(): the T-/S- prefix and
 * letter case don't matter, and another school's numbers never match. It
 * used to match the account's single ID, which carried the letters of
 * whichever school the person had switched to last.
 */
async function profilesByNumberHere(schoolId: string, values: string[]): Promise<Map<string, FoundProfile>> {
  const ids = await usersByMemberNumbers(schoolId, values);
  const byId = new Map((await profilesBy("id", Array.from(new Set(ids.values())))).map((p) => [p.id, p]));
  const out = new Map<string, FoundProfile>();
  for (const [k, id] of ids) {
    const p = byId.get(id);
    if (p) out.set(k, p);
  }
  return out;
}

async function pendingInvitesBy(schoolId: string, emails: string[], withExtra: boolean): Promise<Map<string, PendingInvite>> {
  const out = new Map<string, PendingInvite>();
  const now = Date.now();
  for (let i = 0; i < emails.length; i += 200) {
    const chunk = emails.slice(i, i + 200);
    const q = (cols: string) =>
      supabaseAdmin.from("invitations").select(cols).eq("school_id", schoolId).eq("status", "pending").in("email", chunk);
    let data = mustIfThere(await q(withExtra ? "id, email, role, expires_at, email_status, parent_emails, course_ids, program_id, first_name, last_name" : "id, email, role, expires_at"));
    // prior-grades.sql not run yet: no held invitations or parent emails.
    if (!data && withExtra) data = must(await q("id, email, role, expires_at, course_ids, program_id, first_name, last_name"));
    for (const inv of (data ?? []) as unknown as (PendingInvite & { expires_at: string | null })[]) {
      if (inv.email && (!inv.expires_at || Date.parse(inv.expires_at) > now)) out.set(key(inv.email), inv);
    }
  }
  return out;
}

async function validateStudents(schoolId: string, rows: Record<string, unknown>[]): Promise<StudentRowResult[]> {
  const programs = await programLookup(schoolId);
  const courseRows = must(await supabaseAdmin.from("courses").select("id, title, code, program_id").eq("school_id", schoolId));
  const courseByKey = new Map<string, { id: string; title: string; closed: boolean }[]>();
  const closedPrograms = await closedAmong((courseRows ?? []).map((c) => c.program_id as string | null));
  const hiddenCourses = (await hiddenIndex()).courseIds;
  for (const c of courseRows ?? []) {
    if (hiddenCourses.has(c.id as string)) continue;
    const v = { id: c.id as string, title: c.title as string, closed: closedPrograms.has(String(c.program_id ?? "")) };
    for (const k of [c.code, c.title]) {
      if (!k) continue;
      const kk = key(k as string);
      courseByKey.set(kk, [...(courseByKey.get(kk) ?? []), v]);
    }
  }

  const emails = Array.from(new Set(rows.map((r) => key(s(r.email, 320))).filter((e) => EMAIL_RX.test(e))));
  const sids = Array.from(new Set(rows.map((r) => s(r.studentId ?? r.student_id, 64)).filter(Boolean)));
  const [byEmailList, bySid, pendingInvites] = await Promise.all([
    profilesBy("email", emails),
    profilesByNumberHere(schoolId, sids),
    pendingInvitesBy(schoolId, emails, true),
  ]);
  const bySidList = Array.from(bySid.values());
  const byEmail = new Map(byEmailList.filter((p) => p.email).map((p) => [key(p.email as string), p]));
  const students = await studentsOfSchool(schoolId, [...byEmailList, ...bySidList]);
  // Everyone already in this school, with their role here (they may be working in another of their schools right now).
  const rolesHere = await schoolRolesOf(byEmailList.map((m) => m.id), schoolId);
  const memberRoleByEmail = new Map(
    byEmailList.filter((m) => m.email && rolesHere.has(m.id)).map((m) => [key(m.email as string), String(rolesHere.get(m.id) ?? "member")])
  );

  // Whose account a parent's address opens, when the file names the parent: they
  // see the child the moment the address is linked. Someone who isn't in this
  // school stays unnamed (another school's list is not ours to read out).
  const named = Array.from(new Set(rows.flatMap((r) => parentPairs(r).filter((p) => p.name).map((p) => key(p.email))).filter((e) => EMAIL_RX.test(e))));
  const parentAccounts = await profilesBy("email", named);
  const parentRoles = await schoolRolesOf(parentAccounts.map((p) => p.id), schoolId);
  const parentByEmail = new Map(parentAccounts.filter((p) => p.email).map((p) => [key(p.email as string), { name: fullName(p), here: parentRoles.has(p.id) }]));

  const seen = new Map<string, number>();
  return rows.map((r, i) => {
    const iss = new RowIssues();
    let firstName = s(r.firstName ?? r.first_name, 100);
    let lastName = s(r.lastName ?? r.last_name, 100);
    const name = s(r.name, 200) || `${firstName} ${lastName}`.trim();
    if (!firstName && !lastName && name) {
      const parts = name.split(/\s+/);
      firstName = parts[0] ?? "";
      lastName = parts.slice(1).join(" ");
    }
    let email = key(s(r.email, 320));
    const studentId = s(r.studentId ?? r.student_id, 64);
    const program = s(r.program, 200);
    const courses = s(r.courses, 2000);
    const parentEmails = s(r.parentEmails ?? r.parent_emails, 2000);

    let action: StudentAction | null = null;
    let invitationId: string | null = null;
    let profileId: string | null = null;

    // An existing student, found by their student ID and/or email.
    const sidProfile = studentId ? bySid.get(memberNumberKey(studentId)) : undefined;
    if (studentId && (!sidProfile || !students.has(sidProfile.id))) {
      iss.error("unknown_student_id", `No student with ID ${studentId} in your school`, { id: studentId });
    }
    const sidMember = sidProfile && students.has(sidProfile.id) ? sidProfile : undefined;
    if (sidMember && !email) email = key(sidMember.email ?? "");

    if (!email && !studentId) iss.error("email_required", "Email is required");
    else if (email && !EMAIL_RX.test(email)) iss.error("bad_email", `"${email}" is not a valid email`, { email });
    else if (email) {
      const dupKey = sidMember ? `id:${sidMember.id}` : email;
      if (seen.has(dupKey) || seen.has(email)) iss.error("duplicate_row", `Duplicate of row ${seen.get(dupKey) ?? seen.get(email)} in this file`, { row: seen.get(dupKey) ?? seen.get(email) ?? 0 });
      else { seen.set(dupKey, i + 2); seen.set(email, i + 2); }

      const existing = byEmail.get(email);
      if (sidMember && existing && existing.id !== sidMember.id) {
        iss.error("id_email_mismatch", `Student ID ${studentId} belongs to a different email`, { id: studentId });
      } else if (sidMember || (existing && students.has(existing.id))) {
        action = "update_member";
        profileId = (sidMember ?? existing)!.id;
      } else if (memberRoleByEmail.has(email)) {
        iss.error("other_role", `Already in your school as ${memberRoleByEmail.get(email)}`, { role: memberRoleByEmail.get(email) ?? "" });
      } else if (pendingInvites.has(email)) {
        const inv = pendingInvites.get(email)!;
        if (inv.role !== "student") iss.error("pending_other_role", `Has a pending ${inv.role} invitation`, { role: inv.role });
        else { action = "update_invitation"; invitationId = inv.id; }
      } else {
        action = "invite";
        if (existing) iss.warn("other_school", "Has a SolomonQuest account at another school; accepting adds your school to it");
      }
    }
    // Two children with one parent's address: the second went into the first one's account, or took over the invitation.
    const other = action === "update_member" ? fullName(sidMember ?? byEmail.get(email)) : action === "update_invitation" ? fullName(pendingInvites.get(email)) : "";
    if (namesDiffer(name, other)) iss.warn("other_name", `This address belongs to ${other} here. For a brother or sister, use another email address`, { name: other });
    if (!name && action === "invite") iss.error("name_required", "Name is required");

    let programId: string | null = null;
    let programName: string | null = null;
    if (program) {
      const p = programs.get(key(program));
      if (!p) iss.error("unknown_program", `Unknown program "${program}"`, { value: program });
      else if (p.closed) iss.error("program_closed", `The program "${p.name}" is closed. Open it again before adding students to it.`, { value: p.name });
      else { programId = p.id; programName = p.name; }
    }

    const courseIds: string[] = [];
    const courseTitles: string[] = [];
    for (const c of splitList(courses)) {
      const all = courseByKey.get(key(c)) ?? [];
      const open = all.filter((m) => !m.closed);
      const matches = open.length ? open : all;
      if (matches.length === 0) iss.error("unknown_course", `Unknown course "${c}"`, { value: c });
      else if (matches.length > 1) iss.error("ambiguous_course", `"${c}" matches ${matches.length} courses; use the course code`, { value: c, count: matches.length });
      else if (matches[0].closed) iss.error("program_closed", `"${matches[0].title}" is in a closed program. Open the program again before adding students to it.`, { value: matches[0].title });
      else if (!courseIds.includes(matches[0].id)) { courseIds.push(matches[0].id); courseTitles.push(matches[0].title); }
    }

    const parents: string[] = [];
    const pairs = parentPairs(r);
    for (const { email: pe, name: parentName } of pairs) {
      if (!pe) continue;
      const e = key(pe);
      if (!EMAIL_RX.test(e)) iss.error("bad_parent_email", `"${pe}" is not a valid parent email`, { email: pe });
      else if (e === email) iss.error("parent_is_student", "A parent email can't be the student's own email");
      else if (!parents.includes(e)) {
        parents.push(e);
        // Two parents written in the other order are still these two.
        const account = parentName ? parentByEmail.get(e) : undefined;
        if (account && pairs.every((p) => !p.name || namesDiffer(p.name, account.name))) {
          if (account.here) iss.warn("parent_other_name", `The file says ${parentName}, but ${e} is ${account.name}'s account. Check the address: that person will see this student`, { file: parentName, email: e, name: account.name });
          else iss.warn("parent_other_account", `The file says ${parentName}, but ${e} already has an account in another name. Check the address: that person will be asked to join as a parent`, { file: parentName, email: e });
        }
      }
    }
    if (parents.length > 4) iss.error("too_many_parents", "At most 4 parent emails per student", { max: 4 });

    if (action === "invite" && !programId && courseIds.length === 0 && iss.errors.length === 0) {
      iss.warn("no_enrolment", "No program or course: they will join the school without any enrolments");
    }
    if (action === "update_invitation") iss.warn("updates_invitation", "Already invited: the pending invitation is updated, not sent twice");
    if (action === "update_member") iss.warn("updates_member", "Already a student of your school: only new enrolments and parent links are added");
    if (iss.errors.length) action = null;

    return {
      row: i + 2, name, firstName, lastName, email, studentId, program, courses, parentEmails,
      programId, programName, courseIds, courseTitles, parents, action, invitationId, profileId, ...iss.out(),
    };
  });
}

type CommitRow = { row: number; label: string; success: boolean; skipped?: boolean; error?: string; code?: string; id?: string; action?: string; invitationId?: string; held?: boolean };

async function commitStudents(req: AuthenticatedRequest, schoolId: string, rows: Record<string, unknown>[], sendEmail: boolean): Promise<CommitRow[]> {
  const validated = await validateStudents(schoolId, rows);
  const results: CommitRow[] = [];
  const invitedBy = req.userId ?? "";
  const ownEmails = (await ownSelves(req)).emails;
  // Sequential on purpose: each row can send an email (see /invitations/bulk).
  for (const v of validated) {
    const label = v.email || v.studentId || v.name;
    if (v.errors.length > 0 || !v.action) { results.push({ row: v.row, label, success: false, skipped: true, error: v.errors.join("; ") }); continue; }

    if (v.action === "invite") {
      const r = await createInvitation({
        email: v.email,
        role: "student",
        programId: v.programId,
        schoolId,
        invitedBy,
        firstName: v.firstName || null,
        lastName: v.lastName || null,
        courseIds: v.courseIds,
        programOptional: true,
        sendEmail,
        parentEmails: v.parents,
        ownEmails,
      });
      results.push(r.ok
        ? { row: v.row, label, success: true, id: r.invitation.id as string, invitationId: r.invitation.id as string, action: "invited", held: !sendEmail || r.emailed === false }
        : { row: v.row, label, success: false, error: r.error, ...(r.code ? { code: r.code } : {}) });
      continue;
    }

    if (v.action === "update_invitation" && v.invitationId) {
      const inv = must(await supabaseAdmin.from("invitations").select("*").eq("id", v.invitationId).eq("school_id", schoolId).maybeSingle());
      if (!inv) { results.push({ row: v.row, label, success: false, error: "Invitation not found" }); continue; }
      const rec = inv as Record<string, unknown>;
      const prevCourses = Array.isArray(rec.course_ids) ? (rec.course_ids as unknown[]).map(String) : [];
      const prevParents = Array.isArray(rec.parent_emails) ? (rec.parent_emails as unknown[]).map(String) : [];
      const patch: Record<string, unknown> = {};
      if (v.firstName) patch.first_name = v.firstName;
      if (v.lastName) patch.last_name = v.lastName;
      if (v.programId) patch.program_id = v.programId;
      const mergedCourses = Array.from(new Set([...prevCourses, ...v.courseIds]));
      if (mergedCourses.length !== prevCourses.length) patch.course_ids = mergedCourses;
      const mergedParents = Array.from(new Set([...prevParents, ...v.parents])).slice(0, 4);
      if (mergedParents.length !== prevParents.length) patch.parent_emails = mergedParents;
      if (Object.keys(patch).length) {
        const { data: kept, error } = await supabaseAdmin.from("invitations").update(patch).eq("id", v.invitationId).eq("school_id", schoolId).eq("status", "pending").select("id");
        if (error) { results.push({ row: v.row, label, success: false, error: "Failed to update the invitation" }); continue; }
        // Accepted or cancelled meanwhile: nobody would have read it any more. Importing again reaches the student.
        if (!kept?.length) { results.push({ row: v.row, label, success: false, code: "invitation_used", error: "This invitation was used or cancelled in the meantime. Import the file again to add this to the student." }); continue; }
      }
      const held = rec.email_status === "held";
      results.push({ row: v.row, label, success: true, id: v.invitationId, invitationId: v.invitationId, action: Object.keys(patch).length ? "invitation_updated" : "unchanged", held });
      continue;
    }

    if (v.action === "update_member" && v.profileId) {
      // New enrolments only: the program's courses and the listed courses the
      // student isn't in yet (enrollStudentInCourse is what a manual enrol does).
      let added = 0;
      let notAdded = 0;
      const programCourses: string[] = [];
      if (v.programId) {
        const pc = must(await supabaseAdmin.from("courses").select("id").eq("program_id", v.programId).eq("school_id", schoolId));
        for (const c of pc ?? []) programCourses.push(c.id as string);
      }
      const wanted = Array.from(new Set([...v.courseIds, ...programCourses]));
      // As for an invitation: only a prerequisite nobody may skip stops it.
      const missing = wanted.length ? await missingPrerequisites({ schoolId, programIds: [v.programId], courseIds: v.courseIds, studentId: v.profileId }).catch(() => null) : [];
      const refused = missing ? prerequisiteRefusal(missing, true) : { body: PREREQUISITE_LOOKUP_FAILED };
      if (refused) { results.push({ row: v.row, label, success: false, code: refused.body.code, error: refused.body.error }); continue; }
      if (wanted.length) {
        const current = must(await supabaseAdmin.from("course_enrollments").select("course_id, status").eq("student_id", v.profileId).in("course_id", wanted));
        const active = new Set((current ?? []).filter((e) => e.status === "active").map((e) => e.course_id as string));
        // One course of the program is enough: enrolment cascades to the rest.
        const firstProgramCourse = programCourses.find((c) => !active.has(c));
        const todo = Array.from(new Set([...(firstProgramCourse ? [firstProgramCourse] : []), ...v.courseIds.filter((c) => !active.has(c))]));
        for (const cid of todo) {
          try { await enrollStudentInCourse(cid, v.profileId); added++; } catch { notAdded++; }
        }
      }
      const parents = v.parents.length
        ? await linkOrInviteParents({ studentId: v.profileId, schoolId, emails: v.parents, invitedBy, sendEmail, ownEmails })
        : [];
      // Said, and importing the file again puts it right (it was reported as "unchanged").
      const over = parents.find((p) => p.code === "invitation_limit" || p.code === "invitation_too_soon");
      if (notAdded || parents.some((p) => p.outcome === "failed" && p.code !== "invitation_limit" && p.code !== "invitation_too_soon")) { results.push({ row: v.row, label, success: false, error: "Could not be saved", id: v.profileId }); continue; }
      if (over) { results.push({ row: v.row, label, success: false, code: over.code, error: over.error, id: v.profileId }); continue; }
      const changed = added > 0 || parents.some((p) => p.outcome === "linked" || p.outcome === "invited");
      results.push({ row: v.row, label, success: true, id: v.profileId, action: changed ? "student_updated" : "unchanged" });
    }
  }
  return results;
}

// ─── Prior grades ───────────────────────────────────────────────────────────

interface PriorRowResult {
  row: number;
  student: string;
  course: string;
  courseCode: string;
  term: string;
  schoolYear: string;
  percent: string;
  letter: string;
  credits: string;
  completed: string;
  sourceInstitution: string;
  note: string;
  studentName: string | null;
  /** The student's account, or null while they only have a pending invitation. */
  studentProfileId: string | null;
  pendingEmail: string | null;
  action: "create" | "update" | null;
  values: ReturnType<typeof priorRowValues> | null;
  errors: string[];
  warnings: string[];
  errorCodes: Issue[];
  warningCodes: Issue[];
}

async function validatePriorGrades(req: AuthenticatedRequest, schoolId: string, rows: Record<string, unknown>[]): Promise<PriorRowResult[]> {
  const own = await ownSelves(req);
  // Who each row is for: an email or a SolomonQuest student ID, in either
  // the student / student_email / student_id column.
  const ref = (r: Record<string, unknown>) => {
    const email = key(s(r.studentEmail, 320));
    const sid = s(r.studentId, 64);
    const any = s(r.student, 320);
    if (email || sid) return { email, sid };
    return any.includes("@") ? { email: key(any), sid: "" } : { email: "", sid: any };
  };
  const refs = rows.map(ref);
  const emails = Array.from(new Set(refs.map((x) => x.email).filter((e) => EMAIL_RX.test(e))));
  const sids = Array.from(new Set(refs.map((x) => x.sid).filter(Boolean)));
  const [byEmailList, bySidHere, pending] = await Promise.all([
    profilesBy("email", emails),
    profilesByNumberHere(schoolId, sids),
    pendingInvitesBy(schoolId, emails, false),
  ]);
  const bySidList = Array.from(bySidHere.values());
  const students = await studentsOfSchool(schoolId, [...byEmailList, ...bySidList]);
  const byEmail = new Map(byEmailList.filter((p) => p.email && students.has(p.id)).map((p) => [key(p.email as string), p]));
  const bySid = new Map(Array.from(bySidHere).filter(([, p]) => students.has(p.id)));
  const names = new Map<string, string>();
  const ids = Array.from(new Set([...byEmail.values(), ...bySid.values()].map((p) => p.id)));
  for (let i = 0; i < ids.length; i += 200) {
    const data = must(await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", ids.slice(i, i + 200)));
    for (const p of data ?? []) names.set(p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" "));
  }

  // Rows already saved for these students: same course + term = update.
  // (Grades that waited more than a year carry a fingerprint of the address.)
  const printed = new Map(Array.from(pending.keys()).map((e) => [studentKey(null, addressPrint(schoolId, e)), studentKey(null, e)]));
  const keys = Array.from(new Set([...ids, ...printed.values(), ...printed.keys()]));
  const existing = new Set<string>();
  let tableMissing = false;
  for (let i = 0; i < keys.length && !tableMissing; i += 100) {
    const { data, error } = await supabaseAdmin
      .from("prior_course_grades")
      .select("student_key, course_key, term_key")
      .eq("school_id", schoolId)
      .in("student_key", keys.slice(i, i + 100))
      .limit(20000);
    if (error) { tableMissing = isMissingPriorTable(error); if (!tableMissing) throw new Error(error.message); break; }
    for (const r of data ?? []) existing.add(`${printed.get(r.student_key as string) ?? r.student_key}\u0001${r.course_key}\u0001${r.term_key}`);
  }

  const seen = new Map<string, number>();
  return rows.map((r, i) => {
    const iss = new RowIssues();
    const who = refs[i];
    let studentProfileId: string | null = null;
    let pendingEmail: string | null = null;
    let studentName: string | null = null;
    const label = who.email || who.sid;

    if (!who.email && !who.sid) iss.error("student_required", "Student email or student ID is required");
    else if (who.email && !EMAIL_RX.test(who.email)) iss.error("bad_email", `"${who.email}" is not a valid email`, { email: who.email });
    else {
      const bySidHit = who.sid ? bySid.get(memberNumberKey(who.sid)) : undefined;
      const byEmailHit = who.email ? byEmail.get(who.email) : undefined;
      if (bySidHit && byEmailHit && bySidHit.id !== byEmailHit.id) iss.error("id_email_mismatch", `Student ID ${who.sid} belongs to a different email`, { id: who.sid });
      else if (bySidHit || byEmailHit) {
        studentProfileId = (bySidHit ?? byEmailHit)!.id;
        studentName = names.get(studentProfileId) || null;
      } else if (who.email && pending.get(who.email)?.role === "student") {
        pendingEmail = who.email;
        studentName = fullName(pending.get(who.email)) || null;
        iss.warn("pending_student", "Invited, not joined yet: the grade is attached when they accept");
      } else if (who.sid && !who.email) iss.error("unknown_student_id", `No student with ID ${who.sid} in your school`, { id: who.sid });
      else iss.error("unknown_student", `No student or pending student invitation for ${label} in your school`, { student: label });
      if ((studentProfileId && own.ids.has(studentProfileId)) || (pendingEmail && own.emails.has(pendingEmail))) iss.error(OWN_RECORD.code, OWN_RECORD.error);
      // The file says whose grades these are: not this person's (a brother's or sister's address, a slip by one row).
      const nameInFile = s(r.nameInFile, 200);
      if (studentName && namesDiffer(nameInFile, studentName)) iss.warn("grade_other_name", `The file says ${nameInFile}, but this address or student ID is ${studentName}'s`, { file: nameInFile, name: studentName });
    }

    const { fields, errors, warnings } = checkPriorFields(r);
    iss.add(errors, "error");
    iss.add(warnings, "warn");

    let action: "create" | "update" | null = null;
    let values: ReturnType<typeof priorRowValues> | null = null;
    if ((studentProfileId || pendingEmail) && iss.errors.length === 0) {
      values = priorRowValues(fields, { studentId: studentProfileId, pendingEmail });
      const k = `${values.student_key}\u0001${values.course_key}\u0001${values.term_key}`;
      if (seen.has(k)) iss.error("duplicate_row", `Same student, course and term as row ${seen.get(k)}`, { row: seen.get(k) ?? 0 });
      else {
        seen.set(k, i + 2);
        action = existing.has(k) ? "update" : "create";
        if (action === "update") iss.warn("updates_grade", "Already imported: this row updates that grade");
      }
    }
    if (iss.errors.length) { action = null; values = null; }

    return {
      row: i + 2,
      student: label,
      course: s(r.course, 200),
      courseCode: s(r.courseCode, 50),
      term: s(r.term, 120),
      schoolYear: s(r.schoolYear, 40),
      percent: s(r.percent, 20),
      letter: s(r.letter, 5),
      credits: s(r.credits, 20),
      completed: s(r.completed, 20),
      sourceInstitution: s(r.sourceInstitution, 200),
      note: s(r.note, 500),
      studentName,
      studentProfileId,
      pendingEmail,
      action,
      values,
      ...iss.out(),
    };
  });
}

async function commitPriorGrades(req: AuthenticatedRequest, schoolId: string, rows: Record<string, unknown>[]): Promise<CommitRow[]> {
  const validated = await validatePriorGrades(req, schoolId, rows);
  const results: CommitRow[] = [];
  const good = validated.filter((v) => v.values && v.action);
  for (const v of validated) {
    if (!v.values || !v.action) results.push({ row: v.row, label: v.student, success: false, skipped: true, error: v.errors.join("; ") });
  }
  const waiting = Array.from(new Set(good.map((v) => v.pendingEmail).filter((e): e is string => !!e)));
  if (waiting.length) await readdressPending(schoolId, waiting);
  const userId = req.userId ?? null;
  // New rows and updates go separately so an update never overwrites who
  // first created the row. Upsert on the unique key either way: a row that
  // appeared since the check is updated rather than duplicated.
  for (const group of [good.filter((v) => v.action === "create"), good.filter((v) => v.action === "update")]) {
    for (let i = 0; i < group.length; i += 500) {
      const batch = group.slice(i, i + 500);
      const payload = batch.map((v) => ({
        school_id: schoolId,
        ...v.values!,
        source: "import",
        updated_by: userId,
        updated_at: new Date().toISOString(),
        ...(v.action === "create" ? { created_by: userId } : {}),
      }));
      // One order for everyone, so two imports at once don't block each other.
      const orderOf = (r: Record<string, unknown>) => `${r.student_key}\u0001${r.course_key}\u0001${r.term_key}`;
      payload.sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1));
      const { data, error } = await supabaseAdmin
        .from("prior_course_grades")
        .upsert(payload, { onConflict: "school_id,student_key,course_key,term_key" })
        .select("id, student_key, course_key, term_key");
      if (error) {
        if (isMissingPriorTable(error)) throw Object.assign(new Error("Past grades aren't set up yet (run prior-grades.sql)"), { status: 503 });
        for (const v of batch) results.push({ row: v.row, label: v.student, success: false, error: "Could not be saved" });
        continue;
      }
      await noteFamilyMark(req, batch.map((v) => String(v.values!.student_id ?? "")).filter(Boolean), "prior_grade", { byFile: true });
      const idByKey = new Map((data ?? []).map((d) => [`${d.student_key}\u0001${d.course_key}\u0001${d.term_key}`, d.id as string]));
      for (const v of batch) {
        const id = idByKey.get(`${v.values!.student_key}\u0001${v.values!.course_key}\u0001${v.values!.term_key}`);
        results.push({ row: v.row, label: v.student, success: true, id, action: v.action === "create" ? "created" : "updated" });
      }
    }
  }
  return results.sort((a, b) => a.row - b.row);
}

router.post("/bulk-import/:kind/validate", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = guard(req, res);
  if (!schoolId) return;
  const rows = rowsOf(req, res);
  if (!rows) return;
  try {
    const kind = one(req.params.kind);
    if (kind === "students") { res.json({ rows: await validateStudents(schoolId, rows), invitations: await invitationsLeft(schoolId) }); return; }
    if (kind === "courses") { res.json({ rows: await validateCourses(schoolId, rows) }); return; }
    if (kind === "prior-grades") {
      // `values` is internal (what the commit writes).
      res.json({ rows: (await validatePriorGrades(req, schoolId, rows)).map(({ values: _v, ...r }) => r) });
      return;
    }
    res.status(404).json({ error: "Unknown import type" });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Validation failed" });
  }
});

router.post("/bulk-import/:kind/commit", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = guard(req, res);
  if (!schoolId) return;
  const rows = rowsOf(req, res);
  if (!rows) return;
  const kind = one(req.params.kind);
  try {
    let results: CommitRow[] = [];

    if (kind === "students") {
      const sendEmail = (req.body ?? {}).sendInvitations !== false;
      results = await commitStudents(req, schoolId, rows, sendEmail);
      logPlatformAction({
        action: "bulk_import.students",
        performedBy: req.userId,
        targetType: "school",
        targetId: schoolId,
        metadata: {
          rows: results.length,
          invited: results.filter((r) => r.action === "invited").length,
          updated: results.filter((r) => r.action === "invitation_updated" || r.action === "student_updated").length,
          skipped: results.filter((r) => r.skipped).length,
          held: !sendEmail,
        },
      });
    } else if (kind === "prior-grades") {
      results = await commitPriorGrades(req, schoolId, rows);
      logPlatformAction({
        action: "bulk_import.prior_grades",
        performedBy: req.userId,
        targetType: "school",
        targetId: schoolId,
        metadata: {
          rows: results.length,
          created: results.filter((r) => r.action === "created").length,
          updated: results.filter((r) => r.action === "updated").length,
          skipped: results.filter((r) => r.skipped).length,
          failed: results.filter((r) => !r.success && !r.skipped).length,
        },
      });
    } else if (kind === "courses") {
      const validated = await validateCourses(schoolId, rows);
      for (const v of validated) {
        if (v.errors.length > 0) { results.push({ row: v.row, label: v.code || v.title, success: false, skipped: true, error: v.errors.join("; ") }); continue; }
        const full = await courseLimit(schoolId);
        if (full) { results.push({ row: v.row, label: v.code || v.title, success: false, error: full.body.error, code: full.body.code }); continue; }
        const { data, error } = await supabaseAdmin
          .from("courses")
          .insert({
            school_id: schoolId,
            title: v.title,
            code: v.code || null,
            description: v.description || null,
            teacher_id: v.teacherId,
            program_id: v.programId,
            term: v.termName ?? (v.term || null),
            term_id: v.termId,
            term_start_date: v.termStartDate,
            term_end_date: v.termEndDate,
            is_published: false,
            created_by: req.userId ?? null,
          })
          .select("id")
          .single();
        // Made by somebody else since the check.
        const late = await courseCodeRefusal(error, v.code);
        if (late) { results.push({ row: v.row, label: v.code || v.title, success: false, error: late.error, code: late.code }); continue; }
        if (error || !data) { results.push({ row: v.row, label: v.code || v.title, success: false, error: "Could not be saved" }); continue; }
        supabaseAdmin
          .from("course_audit_log")
          .insert({ course_id: data.id, action: "created", performed_by: req.userId ?? null, new_teacher_id: v.teacherId })
          .then(({ error: logError }) => { if (logError) console.warn("[bulk-import] audit log error:", logError); });
        results.push({ row: v.row, label: v.code || v.title, success: true, id: data.id as string });
      }
    } else {
      res.status(404).json({ error: "Unknown import type" });
      return;
    }

    const succeeded = results.filter((r) => r.success).length;
    const skipped = results.filter((r) => r.skipped).length;
    res.json({ total: results.length, succeeded, failed: results.length - succeeded - skipped, skipped, results });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: err?.message ?? "Import failed" });
  }
});

// ─── Courses ────────────────────────────────────────────────────────────────

interface CourseRowResult {
  row: number;
  title: string;
  code: string;
  description: string;
  teacherEmail: string;
  program: string;
  term: string;
  teacherId: string | null;
  teacherName: string | null;
  programId: string | null;
  programName: string | null;
  termId: string | null;
  termName: string | null;
  termStartDate: string | null;
  termEndDate: string | null;
  errors: string[];
  warnings: string[];
}

type TeacherRow = { id: string; email: string | null; first_name: string | null; last_name: string | null };
/** The school's teachers by membership (also those working in another of their schools right now). */
async function schoolTeachers(schoolId: string): Promise<{ data: TeacherRow[] }> {
  const ids = await memberIdsWithRole(schoolId, "teacher");
  if (ids.length === 0) return { data: [] };
  const out: TeacherRow[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const data = must(await supabaseAdmin.from("profiles").select("id, email, first_name, last_name").in("id", ids.slice(i, i + 150)));
    out.push(...((data ?? []) as TeacherRow[]));
  }
  return { data: out };
}

async function validateCourses(schoolId: string, rows: Record<string, unknown>[]): Promise<CourseRowResult[]> {
  const [programs, courses, teachersRes, termRows] = await Promise.all([
    programLookup(schoolId),
    supabaseAdmin.from("courses").select("title, code").eq("school_id", schoolId).then(must),
    schoolTeachers(schoolId),
    supabaseAdmin.from("terms").select("id, name, start_date, end_date").eq("school_id", schoolId).then(must),
  ]);
  const existingCodes = new Set((courses ?? []).map((c) => (c.code ? key(c.code as string) : "")).filter(Boolean));
  const existingTitles = new Set((courses ?? []).map((c) => key((c.title as string) ?? "")));
  const teachers = new Map(
    (teachersRes.data ?? []).filter((t) => t.email).map((t) => [key(t.email as string), { id: t.id as string, name: `${t.first_name ?? ""} ${t.last_name ?? ""}`.trim() }])
  );
  const terms = new Map(
    (termRows ?? []).map((t) => [key(t.name as string), { id: t.id as string, name: t.name as string, start: (t.start_date as string | null) ?? null, end: (t.end_date as string | null) ?? null }])
  );

  const seenCodes = new Map<string, number>();
  return rows.map((r, i) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const title = s(r.title, 200);
    const code = s(r.code, 50);
    const description = s(r.description, 5000);
    const teacherEmail = key(s(r.teacherEmail ?? r.teacher_email, 320));
    const program = s(r.program, 200);
    const term = s(r.term, 120);

    if (!title) errors.push("Title is required");
    if (code) {
      const k = key(code);
      if (existingCodes.has(k)) errors.push(`A course with code "${code}" already exists`);
      if (seenCodes.has(k)) errors.push(`Duplicate code; also on row ${seenCodes.get(k)}`);
      else seenCodes.set(k, i + 2);
    } else if (title && existingTitles.has(key(title))) {
      warnings.push("A course with this title already exists");
    }

    let teacherId: string | null = null;
    let teacherName: string | null = null;
    if (teacherEmail) {
      if (!EMAIL_RX.test(teacherEmail)) errors.push(`"${teacherEmail}" is not a valid email`);
      else {
        const t = teachers.get(teacherEmail);
        if (!t) errors.push(`No teacher with email ${teacherEmail} in your school`);
        else { teacherId = t.id; teacherName = t.name; }
      }
    }

    let programId: string | null = null;
    let programName: string | null = null;
    if (program) {
      const p = programs.get(key(program));
      if (!p) errors.push(`Unknown program "${program}"`);
      else { programId = p.id; programName = p.name; }
    }

    let termId: string | null = null;
    let termName: string | null = null;
    let termStartDate: string | null = null;
    let termEndDate: string | null = null;
    if (term) {
      const t = terms.get(key(term));
      if (t) { termId = t.id; termName = t.name; termStartDate = t.start; termEndDate = t.end; }
      else warnings.push(`No term named "${term}"; it will be saved as a text label`);
    }

    return {
      row: i + 2, title, code, description, teacherEmail, program, term,
      teacherId, teacherName, programId, programName, termId, termName, termStartDate, termEndDate,
      errors, warnings,
    };
  });
}

export default router;
