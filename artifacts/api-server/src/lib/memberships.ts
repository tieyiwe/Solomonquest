import { must } from "./must";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { invalidateCachedProfile } from "./profileCache";

/**
 * School memberships (school-memberships.sql): one account can belong to
 * several schools, with a role in each. profiles.school_id / profiles.role
 * remain the ACTIVE school and role that every route scopes by; this module
 * keeps the membership rows in step and switches the active school.
 *
 * Every function here tolerates the table not existing yet (the migration
 * not run): the caller's single profile school then acts as their only
 * membership, exactly as before.
 */

export const MEMBERSHIP_ROLES = ["admin", "teacher", "staff", "student", "parent"] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export function isMembershipRole(role: unknown): role is MembershipRole {
  return typeof role === "string" && (MEMBERSHIP_ROLES as readonly string[]).includes(role);
}

export interface Membership {
  schoolId: string;
  role: MembershipRole;
  createdAt: string | null;
}

function missingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || /school_memberships/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? "");
}

let warnedMissing = false;
function warnMissing(): void {
  if (warnedMissing) return;
  warnedMissing = true;
  logger.warn("[memberships] school_memberships table missing: run school-memberships.sql. Falling back to one school per account.");
}

/**
 * SEVERAL ROLES IN ONE SCHOOL (several-roles.sql)
 * ================================================
 * school_member_roles has every role a person HOLDS in a school;
 * school_memberships.role is the one they are USING there, and profiles.role
 * the one they are using right now.
 *  - What the CALLER may do comes only from the role they are using
 *    (req.userRole): nothing of their other roles carries over.
 *  - A question about ANOTHER PERSON ("is she a student here?") is about the
 *    roles they hold (rolesHeldIn, lib/tenant.ts hasSchoolRole), whichever one
 *    they happen to be using.
 *
 * Both tables have the columns user_id, school_id and role. Until
 * several-roles.sql has run, everyone holds exactly the one of their membership.
 */
let rolesTableAt = 0;
let rolesTableThere = false;
export async function heldRolesTable(): Promise<"school_member_roles" | "school_memberships"> {
  if (!rolesTableThere && Date.now() - rolesTableAt > 30_000) {
    const { error } = await supabaseAdmin.from("school_member_roles").select("role").limit(1);
    if (!error) rolesTableThere = true;
    else if (error.code !== "42P01" && error.code !== "PGRST205") throw new Error(error.message);
    else {
      rolesTableAt = Date.now();
      logger.warn("[memberships] school_member_roles missing: run several-roles.sql. Everyone has one role per school until then.");
    }
  }
  return rolesTableThere ? "school_member_roles" : "school_memberships";
}

/** Most to least: which role is named first, and used when the one in use is taken away. */
export function sortRoles(roles: Iterable<MembershipRole>): MembershipRole[] {
  return [...new Set(roles)].sort((a, b) => MEMBERSHIP_ROLES.indexOf(a) - MEMBERSHIP_ROLES.indexOf(b));
}

/** Every role `userId` holds, per school. */
export async function rolesHeldBy(userId: string): Promise<Map<string, MembershipRole[]>> {
  const { data, error } = await supabaseAdmin.from(await heldRolesTable()).select("school_id, role").eq("user_id", userId);
  if (error) {
    if (!missingTable(error)) throw new Error(error.message);
    return new Map((await listMemberships(userId)).map((m) => [m.schoolId, [m.role]]));
  }
  const out = new Map<string, MembershipRole[]>();
  for (const r of (data ?? []) as { school_id: string; role: string }[]) {
    if (isMembershipRole(r.role)) out.set(r.school_id, sortRoles([...(out.get(r.school_id) ?? []), r.role]));
  }
  return out;
}

/**
 * Gives a role WITHOUT taking the ones they have (sq_add_member_role): an
 * invitation accepted, an application approved. `use`: they start using it
 * now, in this school. "held": they had it already. null: nobody to give it to
 * (platform staff). Throws when it failed.
 */
export async function addMemberRole(userId: string, schoolId: string, role: MembershipRole, opts: { use?: boolean } = {}): Promise<"added" | "held" | null> {
  const args = { p_user: userId, p_school: schoolId, p_role: role, p_use: opts.use === true };
  let { data, error } = await supabaseAdmin.rpc("sq_add_member_role", args);
  if (crossed(error)) ({ data, error } = await supabaseAdmin.rpc("sq_add_member_role", args));
  if (error && missingFunction(error, "sq_add_member_role")) {
    // several-roles.sql not run: one role per school, as before.
    const before = await getMembership(userId, schoolId);
    // A teacher admitted as a student stays the teacher: only what they chose
    // themselves (an invitation they accept) takes the place of the role they have.
    if (before && before.role !== role && !opts.use) return "held";
    if (before && before.role !== role) await endOldRole(userId, schoolId, role);
    await upsertMembership(userId, schoolId, role, { orThrow: true });
    if (opts.use) must(await supabaseAdmin.from("profiles").update({ role, school_id: schoolId }).eq("id", userId));
    invalidateCachedProfile(userId);
    return before?.role === role ? "held" : "added";
  }
  invalidateCachedProfile(userId);
  if (error) throw new Error(error.message);
  return data === "added" || data === "held" ? data : null;
}

/** The person uses another role they hold in the school they are working in (sq_switch_role). null: not one of theirs. */
export async function switchRole(userId: string, schoolId: string, role: MembershipRole): Promise<MembershipRole | null> {
  const args = { p_user: userId, p_school: schoolId, p_role: role };
  let { data, error } = await supabaseAdmin.rpc("sq_switch_role", args);
  if (crossed(error)) ({ data, error } = await supabaseAdmin.rpc("sq_switch_role", args));
  invalidateCachedProfile(userId);
  if (error) throw new Error(error.message);
  return isMembershipRole(data) ? data : null;
}

export type SetRolesResult =
  | { result: "ok"; before: MembershipRole[]; roles: MembershipRole[]; added: MembershipRole[]; removed: MembershipRole[]; using: MembershipRole; ended?: true }
  | { result: "not_member" }
  | { result: "changed"; roles: MembershipRole[] };

/**
 * Everything someone is in ONE school, with what was chosen for each role, in
 * one step (sq_set_member_roles), with what a role that goes had given: a
 * parent's links and open invitations too. Throws
 * "owns_school" when the school's owner would stop being its admin.
 */
export async function setMemberRoles(
  userId: string,
  schoolId: string,
  roles: MembershipRole[],
  opts: { expected?: string[]; privileges?: Record<string, Record<string, boolean>>; powers?: string[]; by?: string | null } = {},
): Promise<SetRolesResult> {
  const args = {
    p_user: userId,
    p_school: schoolId,
    p_roles: roles,
    p_expected: opts.expected ?? null,
    p_privileges: opts.privileges ?? null,
    p_powers: opts.powers ?? null,
    p_by: opts.by ?? null,
  };
  let { data, error } = await supabaseAdmin.rpc("sq_set_member_roles", args);
  if (crossed(error)) ({ data, error } = await supabaseAdmin.rpc("sq_set_member_roles", args));
  invalidateCachedProfile(userId);
  if (error) throw new Error(error.message);
  const r = data as SetRolesResult;
  // A several-roles.sql from before it did these itself ("ended").
  if (r.result === "ok" && !r.ended) {
    // Asked of what is true now, not of what this change took: a try that
    // stopped here is finished by doing it again.
    if (!r.roles.includes("parent")) await endSchoolParentLinks(userId, schoolId);
    if (r.removed.length) await closeOpenInvitationsOf(userId, schoolId);
  }
  return r;
}

/**
 * Someone who comes back from the platform's team has the school role they are
 * given now, and only that: those they held before it had stayed in the
 * database, and an admin's came back with a student's. Throws when it failed.
 */
export async function onlyRole(userId: string, schoolId: string, role: MembershipRole): Promise<void> {
  await upsertMembership(userId, schoolId, role, { orThrow: true });
  if (((await rolesHeldBy(userId)).get(schoolId)?.length ?? 0) > 1) await setMemberRoles(userId, schoolId, [role]);
}

/**
 * Adds (or updates the role of) a membership. Never touches the person's
 * active school. Returns false when the table is missing or the write failed
 * (logged; callers treat memberships as best-effort on top of the profile).
 */
export async function upsertMembership(userId: string, schoolId: string, role: string | null | undefined, opts: { orThrow?: boolean } = {}): Promise<boolean> {
  if (!userId || !schoolId || !isMembershipRole(role)) return false;
  const { error } = await supabaseAdmin
    .from("school_memberships")
    .upsert({ user_id: userId, school_id: schoolId, role }, { onConflict: "user_id,school_id" });
  if (error) {
    if (missingTable(error)) warnMissing();
    else {
      logger.error({ err: error.message, userId, schoolId }, "[memberships] upsert failed");
      if (opts.orThrow) throw new Error(error.message);
    }
    return false;
  }
  return true;
}

/** Adds a membership only if the person has none for that school (keeps an existing role). */
export async function ensureMembership(userId: string, schoolId: string, role: MembershipRole, opts: { orThrow?: boolean } = {}): Promise<boolean> {
  if (!userId || !schoolId) return false;
  const { error } = await supabaseAdmin
    .from("school_memberships")
    .upsert({ user_id: userId, school_id: schoolId, role }, { onConflict: "user_id,school_id", ignoreDuplicates: true });
  if (error) {
    if (missingTable(error)) warnMissing();
    else {
      logger.error({ err: error.message, userId, schoolId }, "[memberships] ensure failed");
      if (opts.orThrow) throw new Error(error.message);
    }
    return false;
  }
  return true;
}

/** The person's memberships. With the table missing: their profile school, if any. */
export async function listMemberships(userId: string): Promise<Membership[]> {
  const { data, error } = await supabaseAdmin
    .from("school_memberships")
    .select("school_id, role, created_at")
    .eq("user_id", userId);
  if (error) {
    if (!missingTable(error)) throw new Error(error.message);
    warnMissing();
    const { data: p } = await supabaseAdmin.from("profiles").select("school_id, role").eq("id", userId).maybeSingle();
    return p?.school_id && isMembershipRole(p.role) ? [{ schoolId: p.school_id as string, role: p.role, createdAt: null }] : [];
  }
  return ((data ?? []) as { school_id: string; role: string; created_at: string | null }[])
    .filter((r) => isMembershipRole(r.role))
    .map((r) => ({ schoolId: r.school_id, role: r.role as MembershipRole, createdAt: r.created_at ?? null }));
}

/** The person's membership in one school, or null. */
export async function getMembership(userId: string, schoolId: string): Promise<Membership | null> {
  const all = await listMemberships(userId);
  return all.find((m) => m.schoolId === schoolId) ?? null;
}

/** The database function isn't there yet (membership-lifecycle.sql not run). */
function missingFunction(err: { code?: string; message?: string } | null | undefined, name: string): boolean {
  if (!err) return false;
  return err.code === "PGRST202" || err.code === "42883" || (new RegExp(name).test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? ""));
}

let warnedLifecycle = false;
function warnLifecycle(): void {
  if (warnedLifecycle) return;
  warnedLifecycle = true;
  logger.warn("[memberships] sq_set_active_school / sq_set_member_role / sq_remove_membership missing: run membership-lifecycle.sql. Switching, role changes and removals fall back to two steps.");
}

/** Two requests for the same person crossed in the database (one is retried). */
const crossed = (err: { code?: string } | null | undefined) => err?.code === "40P01" || err?.code === "40001";

/**
 * Makes `schoolId` the person's active school, with the role their
 * membership there gives them, read and written in ONE step in the database
 * (sq_set_active_school, membership-lifecycle.sql). Before, the caller read
 * the membership and this wrote its role to the profile: a role change by
 * the school's admin landing in between was written back by the switch (the
 * profile trigger copies the profile's role into the membership), so someone
 * demoted while switching kept their old role. Returns the role they have
 * there. Throws when they are not a member (or the write failed). `role` is
 * only used on a database without the function. Invalidates the auth profile
 * cache so the very next request is scoped to the new school.
 */
export async function setActiveSchool(userId: string, schoolId: string, role: MembershipRole): Promise<MembershipRole> {
  let { data, error } = await supabaseAdmin.rpc("sq_set_active_school", { p_user: userId, p_school: schoolId });
  if (crossed(error)) ({ data, error } = await supabaseAdmin.rpc("sq_set_active_school", { p_user: userId, p_school: schoolId }));
  if (error && missingFunction(error, "sq_set_active_school")) {
    warnLifecycle();
    const { error: updateError } = await supabaseAdmin.from("profiles").update({ school_id: schoolId, role }).eq("id", userId);
    invalidateCachedProfile(userId);
    if (updateError) throw new Error(updateError.message);
    return role;
  }
  invalidateCachedProfile(userId);
  if (error) throw new Error(error.message);
  if (!isMembershipRole(data)) throw new Error("not a member of that school");
  return data;
}

/**
 * Changes the person's role in ONE school (sq_set_member_role): that school's
 * membership, and their active role only while it is the school they are
 * working in. Before, the role was written to the profile "of the school
 * they are working in": a switch landing between the check and the write
 * made that another school, so one school's admin changed the person's role
 * in a school they have no say in. Returns the role they had there before
 * ("" when none was recorded), or null when they are not a member of that
 * school (nothing changed). Throws when the write failed, or when they own
 * the school and would stop being its admin ("owns_school", lib/ownerRole.ts).
 */
export async function setMemberRole(userId: string, schoolId: string, role: MembershipRole): Promise<string | null> {
  if (!userId || !schoolId || !isMembershipRole(role)) return null;
  await endOldRole(userId, schoolId, role);
  const args = { p_user: userId, p_school: schoolId, p_role: role };
  let { data, error } = await supabaseAdmin.rpc("sq_set_member_role", args);
  if (crossed(error)) ({ data, error } = await supabaseAdmin.rpc("sq_set_member_role", args));
  if (error && missingFunction(error, "sq_set_member_role")) {
    warnLifecycle();
    // Two steps, in the safe order: the membership first, then the active
    // role only while this is still the school they are working in.
    const [{ data: p }, before] = await Promise.all([
      supabaseAdmin.from("profiles").select("role, school_id").eq("id", userId).maybeSingle(),
      getMembership(userId, schoolId).catch(() => null),
    ]);
    if (!p || p.role === "super_admin" || p.role === "platform_supervisor") return null;
    if (!before && p.school_id !== schoolId) return null;
    await upsertMembership(userId, schoolId, role);
    const { error: updateError } = await supabaseAdmin.from("profiles").update({ role }).eq("id", userId).eq("school_id", schoolId);
    invalidateCachedProfile(userId);
    if (updateError) throw new Error(updateError.message);
    if ((before?.role ?? p.role) !== role) await clearTestMode(userId);
    await closeOpenInvitationsOf(userId, schoolId);
    return before?.role ?? String(p.role ?? "");
  }
  invalidateCachedProfile(userId);
  if (error) throw new Error(error.message);
  if (typeof data === "string" && data !== role) await clearTestMode(userId);
  // Also when the role is this one already: the last try may have stopped here.
  if (typeof data === "string") await closeOpenInvitationsOf(userId, schoolId);
  return typeof data === "string" ? data : null;
}

/**
 * What the role they have now gave them ends BEFORE the new one is written. The
 * other way round, a server that stopped in between left a "student" who was
 * still the teacher of the school's courses, or a demoted admin with their Test
 * Mode: the screen already showed the new role, so nobody did it again.
 */
export async function endOldRole(userId: string, schoolId: string, role: MembershipRole): Promise<void> {
  const [current, profile, school] = await Promise.all([
    getMembership(userId, schoolId),
    supabaseAdmin.from("profiles").select("role, school_id").eq("id", userId).maybeSingle().then(must),
    supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle().then(must),
  ]);
  const had = current?.role ?? (profile?.school_id === schoolId ? (profile?.role as string | null) : null);
  // Not somebody here, or a change the database will refuse (the owner's, or
  // of someone with several roles): nothing is taken.
  if (!had || !isMembershipRole(had) || (school?.owner_id === userId && role !== "admin")) return;
  if (((await rolesHeldBy(userId)).get(schoolId)?.length ?? 0) > 1) return;
  if (role !== "admin" && role !== "teacher") await unassignFromSchoolCourses(userId, schoolId);
  if (had !== role) await clearTestMode(userId);
}

/**
 * Closes the school's open invitations to someone it has just removed,
 * deleted or given another role: a second link still in their mail (sent
 * twice, one per child, an older role) let them back in, or undid the
 * change, for as long as it was valid. They read as expired, and an admin can
 * send one again. `schoolId` null: every school's. Logged, not thrown.
 */
export async function closeOpenInvitations(email: string | null | undefined, schoolId: string | null): Promise<boolean> {
  const to = (email ?? "").trim().toLowerCase();
  if (!to) return true;
  let q = supabaseAdmin.from("invitations").update({ expires_at: new Date().toISOString() }).eq("email", to).eq("status", "pending");
  if (schoolId) q = q.eq("school_id", schoolId);
  const { error } = await q;
  if (error) logger.error({ err: error.message, schoolId }, "[memberships] closing open invitations failed");
  return !error;
}

async function closeOpenInvitationsOf(userId: string, schoolId: string): Promise<void> {
  const p = must(await supabaseAdmin.from("profiles").select("email").eq("id", userId).maybeSingle());
  if (!(await closeOpenInvitations(p?.email as string | null | undefined, schoolId))) throw new Error("open invitations could not be closed");
}

/**
 * Removes one membership. When it was the person's active school, they are
 * moved to another of their schools (first by name), or left without a
 * school if it was their only one. Returns the school they are now active in.
 *
 * What they had in the school ends first, and a step that fails stops here
 * (throws): once the membership is gone nobody can remove them again, and a
 * teacher whose courses could not be taken off kept their rosters and grades.
 */
export async function removeMembership(userId: string, schoolId: string): Promise<string | null> {
  // Asked before anything is taken away: the database refuses it at the end
  // too, but by then their courses and enrolments were gone.
  const { data: school, error: schoolError } = await supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle();
  if (schoolError) throw new Error(schoolError.message);
  if (school?.owner_id === userId) throw new Error("owns_school");
  await unassignFromSchoolCourses(userId, schoolId);
  await endSchoolEnrollments(userId, schoolId);
  await endSchoolParentLinks(userId, schoolId);
  await closeOpenInvitationsOf(userId, schoolId);
  // Through the database function (sq_remove_membership): it locks the
  // person's profile first, like a switch does. A plain delete locks the
  // membership and then (in its trigger) the profile; with the person
  // switching into this school at that moment the two waited on each other
  // and the removal failed. Retried once if they still cross; a plain
  // delete on a database without the function.
  const args = { p_user: userId, p_school: schoolId };
  let rpc = await supabaseAdmin.rpc("sq_remove_membership", args);
  if (crossed(rpc.error)) rpc = await supabaseAdmin.rpc("sq_remove_membership", args);
  let error: { code?: string; message?: string } | null = rpc.error;
  if (error && missingFunction(error, "sq_remove_membership")) {
    warnLifecycle();
    let del = await supabaseAdmin.from("school_memberships").delete().eq("user_id", userId).eq("school_id", schoolId);
    if (crossed(del.error)) del = await supabaseAdmin.from("school_memberships").delete().eq("user_id", userId).eq("school_id", schoolId);
    error = del.error;
  }
  if (error && !missingTable(error)) throw new Error(error.message);
  await clearTestMode(userId);
  const { data: p } = await supabaseAdmin.from("profiles").select("school_id, role").eq("id", userId).maybeSingle();
  if (p?.school_id && p.school_id !== schoolId) return p.school_id as string;
  const rest = error ? [] : await listMemberships(userId);
  if (rest.length > 0) {
    // An open school first, then a suspended one, then a deleted one (the
    // database trigger sq_membership_removed uses the same order).
    const { data: schools } = await supabaseAdmin.from("schools").select("id, name, is_active, deleted_at").in("id", rest.map((m) => m.schoolId));
    const info = new Map(((schools ?? []) as { id: string; name: string; is_active: boolean | null; deleted_at: string | null }[]).map((s) => [s.id, s]));
    const rank = (id: string) => { const s = info.get(id); return !s || s.deleted_at ? 2 : s.is_active === false ? 1 : 0; };
    rest.sort((a, b) => rank(a.schoolId) - rank(b.schoolId) || (info.get(a.schoolId)?.name ?? "").localeCompare(info.get(b.schoolId)?.name ?? ""));
    await setActiveSchool(userId, rest[0].schoolId, rest[0].role);
    return rest[0].schoolId;
  }
  if (p?.school_id === schoolId) {
    await supabaseAdmin.from("profiles").update({ school_id: null }).eq("id", userId);
  }
  invalidateCachedProfile(userId);
  return null;
}

/**
 * Someone removed from a school stops being a student of its courses and a
 * member of its chats. Their enrollments become "dropped" (history and grades
 * kept); before, they stayed active, so a removed person kept blocking course
 * deletion and stayed on rosters. Throws when it could not be done.
 */
export async function endSchoolEnrollments(userId: string, schoolId: string): Promise<void> {
  const courses = must(await supabaseAdmin.from("courses").select("id").eq("school_id", schoolId));
  const courseIds = (courses ?? []).map((c) => c.id as string);
  if (courseIds.length > 0) {
    must(await supabaseAdmin
      .from("course_enrollments")
      .update({ status: "dropped" })
      .eq("student_id", userId)
      .eq("status", "active")
      .in("course_id", courseIds));
  }
  const channels = must(await supabaseAdmin.from("chat_channels").select("id").eq("school_id", schoolId));
  const channelIds = (channels ?? []).map((c) => c.id as string);
  if (channelIds.length > 0) {
    must(await supabaseAdmin.from("chat_channel_members").delete().eq("user_id", userId).in("channel_id", channelIds));
  }
}

/**
 * Someone removed from a school stops being the linked parent of its
 * students. The link is what grade, attendance, digest and balance notices
 * follow (a parent hears about a child's school), so a parent the school had
 * removed kept receiving its students' grades by e-mail. A link is kept when
 * the child also studies in another school the parent still belongs to (the
 * link is between two people, not per school). Throws when it could not be
 * done.
 */
export async function endSchoolParentLinks(userId: string, schoolId: string): Promise<void> {
  const { data: links, error } = await supabaseAdmin.from("parent_student_links").select("id, student_id").eq("parent_id", userId);
  if (error) {
    if (!missingTable(error)) throw new Error(error.message);
    return;
  }
  const childIds = Array.from(new Set((links ?? []).map((l) => l.student_id as string).filter(Boolean)));
  if (childIds.length === 0) return;
  // The children's schools (memberships plus the school they are working in).
  const schoolsOf = new Map<string, Set<string>>(childIds.map((id) => [id, new Set<string>()]));
  const [{ data: ms, error: mErr }, { data: ps, error: pErr }] = await Promise.all([
    supabaseAdmin.from("school_memberships").select("user_id, school_id").in("user_id", childIds),
    supabaseAdmin.from("profiles").select("id, school_id").in("id", childIds),
  ]);
  if ((mErr && !missingTable(mErr)) || pErr) throw new Error((mErr ?? pErr)?.message);
  for (const m of ms ?? []) schoolsOf.get(m.user_id as string)?.add(m.school_id as string);
  for (const p of ps ?? []) if (p.school_id) schoolsOf.get(p.id as string)?.add(p.school_id as string);
  const stillIn = new Set((await listMemberships(userId)).map((m) => m.schoolId));
  stillIn.delete(schoolId);
  const drop = (links ?? [])
    .filter((l) => {
      const schools = schoolsOf.get(l.student_id as string) ?? new Set<string>();
      return schools.has(schoolId) && ![...schools].some((s) => s !== schoolId && stillIn.has(s));
    })
    .map((l) => l.id as string);
  if (drop.length === 0) return;
  must(await supabaseAdmin.from("parent_student_links").delete().in("id", drop));
}

/**
 * Takes the person off as teacher of record of this school's courses. Course
 * access checks trust courses.teacher_id wherever the teacher is working, so
 * someone removed from a school (or no longer staff there) who stays the
 * teacher of its courses would keep its rosters, grades and attendance while
 * active in another school. Deleting an account does the same (purge_user
 * clears "done by" links). Throws when it could not be done: doing the same
 * change again finishes it.
 */
export async function unassignFromSchoolCourses(userId: string, schoolId: string): Promise<void> {
  must(await supabaseAdmin.from("courses").update({ teacher_id: null }).eq("school_id", schoolId).eq("teacher_id", userId));
}

/**
 * Takes Test Mode off. It sits on the account but is granted by one school:
 * someone removed from a school must not keep a Test Mode it granted (with
 * admin access, it would open real sessions in the school they still belong
 * to, where nobody granted it). Nor does it outlive the role it was given
 * for: an admin or teacher who was demoted could open an admin's sign-in
 * with it. An admin can give it again. Logged, not thrown.
 */
export async function clearTestMode(userId: string): Promise<void> {
  const { error } = await supabaseAdmin.from("profiles").update({ test_mode_enabled: false, test_mode_admin_access: false }).eq("id", userId).or("test_mode_enabled.eq.true,test_mode_admin_access.eq.true");
  if (error && !/test_mode/.test(error.message ?? "")) logger.error({ err: error.message, userId }, "[memberships] clear test mode failed");
  invalidateCachedProfile(userId);
}

/** Ids of the schools the person administers (admin among the roles they hold there). */
export async function adminSchoolIds(userId: string): Promise<string[]> {
  return [...(await rolesHeldBy(userId))].filter(([, roles]) => roles.includes("admin")).map(([id]) => id);
}

/**
 * Everyone who belongs to the school, with every role they hold THERE
 * (several-roles.sql). Someone who belongs to several schools is counted (and
 * told) in each, whichever one they are working in right now;
 * profiles.school_id alone missed them. Whoever has it as their active school
 * without a membership row (older data) counts with their profile's role.
 * Throws when a lookup fails.
 */
export async function schoolMemberRoles(schoolId: string): Promise<Map<string, Set<MembershipRole>>> {
  const out = new Map<string, Set<MembershipRole>>();
  const PAGE = 1000;
  const table = await heldRolesTable();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select("user_id, role")
      .eq("school_id", schoolId)
      .order("user_id")
      .order("role")
      .range(from, from + PAGE - 1);
    if (error) {
      if (!missingTable(error)) throw new Error(error.message);
      warnMissing();
      break;
    }
    for (const r of data ?? []) {
      if (!isMembershipRole(r.role)) continue;
      const id = r.user_id as string;
      if (!out.has(id)) out.set(id, new Set());
      out.get(id)!.add(r.role);
    }
    if (!data || data.length < PAGE) break;
  }
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin.from("profiles").select("id, role").eq("school_id", schoolId).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const p of data ?? []) {
      if (!isMembershipRole(p.role)) out.delete(p.id as string); // platform staff / no role: not a member here
      else if (!out.has(p.id as string)) out.set(p.id as string, new Set([p.role]));
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** How many people on the platform hold this role in some school (each once), in the shape of a count query. */
export async function countPeopleHolding(role: MembershipRole): Promise<{ count: number | null; error: { message: string } | null }> {
  const table = await heldRolesTable();
  const people = new Set<string>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin.from(table).select("user_id").eq("role", role).order("user_id").order("school_id").range(from, from + PAGE - 1);
    if (error) return { count: null, error: { message: error.message } };
    for (const r of data ?? []) people.add(r.user_id as string);
    if (!data || data.length < PAGE) return { count: people.size, error: null };
  }
}

/**
 * How many people the school has per role (schoolMemberRoles). Someone with
 * two roles counts in both; `people` counts everyone once.
 */
export async function schoolHeadcount(schoolId: string): Promise<Record<MembershipRole | "people", number>> {
  const out = { admin: 0, teacher: 0, staff: 0, student: 0, parent: 0, people: 0 };
  for (const roles of (await schoolMemberRoles(schoolId)).values()) {
    out.people++;
    for (const role of roles) out[role]++;
  }
  return out;
}

/** The ids of everyone who holds `role` in the school (see schoolMemberRoles). */
export async function memberIdsWithRole(schoolId: string, role: MembershipRole): Promise<string[]> {
  return [...(await schoolMemberRoles(schoolId))].filter(([, roles]) => roles.has(role)).map(([id]) => id);
}

/**
 * Profile rows (the given columns) of everyone who holds `role` in the
 * school: also the members working in another of their schools, or in another
 * of their roles, right now. Throws when the lookup fails.
 */
export async function memberProfiles(schoolId: string, role: MembershipRole, columns: string): Promise<Record<string, unknown>[]> {
  const ids = (await memberIdsWithRole(schoolId, role)).sort();
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabaseAdmin.from("profiles").select(columns).in("id", ids.slice(i, i + 150)).order("id");
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as Record<string, unknown>[]));
  }
  return out;
}

/** How many people hold `role` in the school. */
export async function countMembersWithRole(schoolId: string, role: MembershipRole): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from(await heldRolesTable())
    .select("user_id", { count: "exact", head: true })
    .eq("school_id", schoolId)
    .eq("role", role);
  if (error) throw new Error(error.message);
  return count ?? 0;
}
