import { rolesHeldIn, rolesHeldInBy } from "../lib/tenant";
import { paymentRecordsOf } from "../lib/paymentRecords";
import { typedTitle } from "../lib/confirmPassword";
import { describePurgeError } from "../lib/purgeErrors";
import { owedBySchool, refuseSchoolOwesMoney } from "../lib/moneyOwed";
import { accountInSchools, forgetAddress, purgeAccount } from "../lib/deleteAccount";
import { filesOfPerson, removePersonFiles } from "../lib/personFiles";
import { verifiedFor } from "../lib/accountEmail";
import { Router, type IRouter, type Response } from "express";
import { TtlCache } from "../lib/ttlCache";
import { foldersOfSchool, removeSchoolFiles } from "../lib/schoolFiles";
import { randomBytes, randomUUID } from "crypto";
import { must } from "../lib/must";
import { namedUuid } from "../lib/namedUuid";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { openAndTellSoon } from "../lib/scheduledOpenings";
import { notifyUsers } from "../lib/notifications";
import { msg } from "../i18n";
import { becameOwner, gotAnotherRole, OWNS_SCHOOL, refuseOwnerDemotion, refuseParentRole, SEVERAL_ROLES } from "../lib/ownerRole";
import { suspendedInSchool } from "../lib/memberSuspensions";
import { invitesLeftBy, tellOwnersOfOpenInvites } from "../lib/inviteSenders";
import { clearTestMode, closeOpenInvitations, isMembershipRole, memberIdsWithRole, schoolHeadcount, sortRoles, setMemberRole, unassignFromSchoolCourses, onlyRole, heldRolesTable, countPeopleHolding } from "../lib/memberships";
import { invalidateCachedProfile, invalidateCachedProfilesForSchool } from "../lib/profileCache";
import { invalidateFeatureCache } from "../lib/featureFlags";
import { isMissingRelation } from "../lib/tuitionLedger";
import { estimateCostCents, roundCosts } from "../lib/usageTracking";
import { platformPermissionsFor, requirePlatformPermission, requireSuperAdmin, invalidateSupervisorPermissions } from "../lib/platformPermissions";
import { memberNumbersIn } from "../lib/memberNumbers";
import { DOMAIN_CHANGED, SCHOOL_DELETED } from "../lib/schoolDoors";

/** The per-school features the console can switch (lib/featureFlags.ts FeatureKey). */
const SCHOOL_FEATURE_KEYS: string[] = ["chat", "video_calls", "forum", "ai_agent", "custom_domain", "notes", "tuition"];

const router: IRouter = Router();

// Platform-wide aggregates (usage analytics) recomputed from every usage
// event on each load: cached 60s. Super-admin only, keyed by window/school.
const superAdminCache = new TtlCache<unknown>(60_000, 100);

// Route guards (requireSuperAdmin / requirePlatformPermission) and the
// permission catalogue live in lib/platformPermissions.ts.

// Helper: write to platform_audit_log
async function auditLog(params: {
  actorId?: string;
  /** The actor's role, recorded in details.actor_role (super_admin / platform_supervisor). */
  actorRole?: string;
  actorEmail?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  targetName?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
}): Promise<void> {
  await supabaseAdmin.from("platform_audit_log").insert({
    actor_id: params.actorId ?? null,
    actor_email: params.actorEmail ?? null,
    action: params.action,
    target_type: params.targetType ?? null,
    target_id: params.targetId ?? null,
    target_name: params.targetName ?? null,
    details: params.actorRole ? { ...(params.details ?? {}), actor_role: params.actorRole } : params.details ?? null,
    ip_address: params.ipAddress ?? null,
  });
}

// ─── Dashboard ────────────────────────────────────────────────────────────────
router.get(
  "/super-admin/dashboard",
  requireAuth,
  requirePlatformPermission("dashboard.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const now = new Date();
      const firstOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

      const [
        schoolsRes,
        usersRes,
        studentsRes,
        teachersRes,
        coursesRes,
        enrollmentsRes,
        applicationsRes,
        newSchoolsRes,
        newUsersRes,
        pendingDeletionRes,
        archiveRes,
        recentSignupsRes,
      ] = await Promise.all([
        // Archived (deleted) schools are counted separately (archivedSchools);
        // counting them here made a deleted school look like it was still there.
        supabaseAdmin.from("schools").select("id", { count: "exact", head: true }).is("deleted_at", null),
        supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }),
        // By the roles people hold: someone who also helps as staff is still a student while they do.
        countPeopleHolding("student"),
        countPeopleHolding("teacher"),
        // ...and so did its courses, enrolments and applications, which the Analytics page leaves out.
        supabaseAdmin.from("courses").select("id, schools!inner(id)", { count: "exact", head: true }).is("schools.deleted_at", null),
        supabaseAdmin.from("course_enrollments").select("student_id, courses!inner(schools!inner(id))", { count: "exact", head: true }).is("courses.schools.deleted_at", null),
        supabaseAdmin.from("student_applications").select("id, schools!inner(id)", { count: "exact", head: true }).is("schools.deleted_at", null),
        supabaseAdmin
          .from("schools")
          .select("id", { count: "exact", head: true })
          .is("deleted_at", null)
          .gte("created_at", firstOfMonth),
        supabaseAdmin
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .gte("created_at", firstOfMonth),
        supabaseAdmin
          .from("school_deletion_requests")
          .select("id", { count: "exact", head: true })
          .eq("status", "pending"),
        supabaseAdmin
          .from("school_archive")
          .select("id", { count: "exact", head: true })
          .is("restored_at", null)
          .is("permanently_deleted_at", null),
        supabaseAdmin
          .from("profiles")
          .select("id, first_name, last_name, role, school_id, created_at")
          .order("created_at", { ascending: false })
          .limit(10),
      ]);

      // Active schools: schools with at least 1 student, by membership (a
      // student working in another of their schools right now is one too).
      const { data: activeSchoolRows } = await supabaseAdmin
        .from(await heldRolesTable())
        .select("school_id")
        .eq("role", "student");

      // Only schools that still exist (not archived) count as active.
      const { data: liveSchoolRows } = await supabaseAdmin.from("schools").select("id").is("deleted_at", null);
      const liveSchoolIds = new Set((liveSchoolRows ?? []).map((r) => r.id as string));
      const activeSchoolIds = new Set(
        (activeSchoolRows ?? []).map((r) => r.school_id as string).filter((id) => liveSchoolIds.has(id)),
      );

      // Enrich recent signups with school name (one batched lookup, not one per row)
      const signupSchoolIds = Array.from(
        new Set((recentSignupsRes.data ?? []).map((p) => p.school_id as string | null).filter((id): id is string => !!id)),
      );
      const { data: signupSchools } = signupSchoolIds.length
        ? await supabaseAdmin.from("schools").select("id, name").in("id", signupSchoolIds)
        : { data: [] as { id: string; name: string | null }[] };
      const schoolNameById = new Map((signupSchools ?? []).map((sc) => [sc.id as string, (sc.name as string | null) ?? null]));
      const recentSignups = (recentSignupsRes.data ?? []).map((p) => {
          const schoolName: string | null = p.school_id ? schoolNameById.get(p.school_id as string) ?? null : null;
          return {
            id: p.id,
            name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
            role: p.role,
            school: schoolName,
            joined: p.created_at,
          };
        });

      // Field names match what SuperAdminDashboard.tsx's DashboardData
      // interface actually reads — this endpoint used to return snake_case
      // (total_schools, recent_signups, ...) while the frontend read
      // camelCase (totalSchools, recentSignups, ...), so every field came
      // back undefined and dashboardData.recentSignups.map() threw on
      // every single visit to the super admin dashboard's default tab.
      res.json({
        totalSchools: schoolsRes.count ?? 0,
        totalUsers: usersRes.count ?? 0,
        totalStudents: studentsRes.count ?? 0,
        totalTeachers: teachersRes.count ?? 0,
        activeCourses: coursesRes.count ?? 0,
        totalEnrollments: enrollmentsRes.count ?? 0,
        totalApplications: applicationsRes.count ?? 0,
        newSchoolsThisMonth: newSchoolsRes.count ?? 0,
        newUsersThisMonth: newUsersRes.count ?? 0,
        activeSchools: activeSchoolIds.size,
        pendingDeletions: pendingDeletionRes.count ?? 0,
        archivedSchools: archiveRes.count ?? 0,
        // People's names, pupils included: "users.view", as on a school's page.
        recentSignups: (await platformPermissionsFor(req.userId, req.userRole)).includes("users.view") ? recentSignups : [],
      });
    } catch (err) {
      console.error("Dashboard error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/** A school's row for a platform supervisor: not where its money goes, nor the code that proves its domain is its own. */
function withoutPrivateColumns(school: Record<string, unknown>, maySeeBilling: boolean): Record<string, unknown> {
  const { payment_instructions: _p, stripe_connect_account_id: _s, custom_domain_token: _t, assignment_routing: _r, billing_amount_cents, ...rest } = school;
  // What the school pays the platform is "subscriptions.view", as on the Subscriptions page.
  return maySeeBilling ? { ...rest, billing_amount_cents } : rest;
}

// ─── Schools List ─────────────────────────────────────────────────────────────
router.get(
  "/super-admin/schools",
  requireAuth,
  requirePlatformPermission("schools.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { status, search } = req.query as Record<string, string>;

      let query = supabaseAdmin
        .from("schools")
        .select(
          "id, name, slug, owner_id, is_active, created_at, deleted_at, plan, subscription_status, billing_amount_cents, trial_ends_at, enabled_features, custom_domain, custom_domain_status, stripe_connect_status, stripe_connect_charges_enabled"
        );

      if (status === "active") query = query.eq("is_active", true).is("deleted_at", null);
      else if (status === "inactive") query = query.eq("is_active", false).is("deleted_at", null);
      else if (status === "archived") query = query.not("deleted_at", "is", null);
      // Archived (deleted) schools live in the Archive tab, not the main list —
      // before, they showed up here as "inactive", so a delete looked like it
      // did nothing.
      else query = query.is("deleted_at", null);

      if (search) query = query.ilike("name", `%${search}%`);

      query = query.order("created_at", { ascending: false });

      const { data: schools, error } = await query;
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      // Batched lookups instead of 3 queries PER school — the old code ran
      // Promise.all([...]) inside a per-school .map(), so N schools meant up
      // to 3*N concurrent queries fired at once, which can exhaust the DB
      // connection pool and fail the whole request once there's more than a
      // handful of schools (the exact same N+1 pattern fixed on the Users
      // list route above).
      const schoolIds = (schools ?? []).map((s) => s.id as string);
      const ownerIds = Array.from(
        new Set((schools ?? []).map((s) => s.owner_id).filter((id): id is string => !!id))
      );

      // People by membership: counted by where they are working right now, a
      // school whose teachers and students were busy in another of theirs read
      // as empty, and offered the quick delete that is then refused. A read
      // that fails is an error, never "nobody".
      const [ownersRes, roleRows, courseRowsRes] = await Promise.all([
        ownerIds.length
          ? supabaseAdmin.from("profiles").select("*").in("id", ownerIds)
          : Promise.resolve({ data: [] as Record<string, unknown>[] }),
        schoolIds.length
          ? heldRolesTable().then((table) => supabaseAdmin.from(table).select("school_id, user_id, role").in("school_id", schoolIds)).then((x) => must(x) as { school_id: string; user_id: string; role: string }[] | null)
          : Promise.resolve([] as { school_id: string; user_id: string; role: string }[]),
        schoolIds.length
          ? supabaseAdmin.from("courses").select("school_id").in("school_id", schoolIds).then((x) => ({ data: must(x) }))
          : Promise.resolve({ data: [] as { school_id: string }[] }),
      ]);

      const ownerById = new Map(
        (ownersRes.data ?? []).map((o: any) => [o.id as string, o as { first_name?: string; last_name?: string; email?: string; email_verified_at?: string | null; email_verified_address?: string | null }])
      );

      const roleCountsBySchool = new Map<string, Record<string, number>>();
      const peopleBySchool = new Map<string, Set<string>>(); // someone with two roles is one person
      for (const row of roleRows ?? []) {
        if (!row.school_id) continue;
        const counts = roleCountsBySchool.get(row.school_id) ?? {};
        counts[row.role] = (counts[row.role] ?? 0) + 1;
        roleCountsBySchool.set(row.school_id, counts);
        peopleBySchool.set(row.school_id, (peopleBySchool.get(row.school_id) ?? new Set<string>()).add(row.user_id));
      }

      const courseCountBySchool = new Map<string, number>();
      for (const row of (courseRowsRes.data as { school_id: string }[] | null) ?? []) {
        courseCountBySchool.set(row.school_id, (courseCountBySchool.get(row.school_id) ?? 0) + 1);
      }

      const maySeeBilling = (await platformPermissionsFor(req.userId, req.userRole)).includes("subscriptions.view");
      const enriched = (schools ?? []).map((school) => {
        const owner = school.owner_id ? ownerById.get(school.owner_id as string) : null;
        const ownerEmail = owner?.email ?? null;
        const ownerName = owner ? `${owner.first_name ?? ""} ${owner.last_name ?? ""}`.trim() : null;

        const roleCounts = roleCountsBySchool.get(school.id as string) ?? {};
        const totalUsers = peopleBySchool.get(school.id as string)?.size ?? 0;

        return {
          id: school.id,
          name: school.name,
          slug: school.slug,
          // Field names the frontend table actually reads
          owner: ownerName || ownerEmail || "—",
          ownerId: owner ? (school.owner_id as string) : null,
          status: school.is_active ? "active" : "inactive",
          created: school.created_at,
          // Kept for any other consumer relying on the older shape
          owner_name: ownerName,
          owner_email: ownerEmail,
          // The owner confirmed their sign-in email with a code (school-request-email-codes.sql).
          ownerEmailVerified: owner ? verifiedFor(owner, ownerEmail) : null,
          students: roleCounts.student ?? 0,
          teachers: roleCounts.teacher ?? 0,
          courses: courseCountBySchool.get(school.id as string) ?? 0,
          // Aggregate role breakdown only — no per-user data included.
          totalUsers,
          roleCounts,
          is_active: school.is_active,
          created_at: school.created_at,
          stripeConnectStatus: school.stripe_connect_status ?? "not_connected",
          stripeChargesEnabled: school.stripe_connect_charges_enabled ?? false,
          details: {
            plan: school.plan ?? "free",
            subscription_status: school.subscription_status ?? "active",
            ...(maySeeBilling ? { billing_amount: `$${(((school.billing_amount_cents as number) ?? 0) / 100).toFixed(2)}/mo` } : {}),
            custom_domain: school.custom_domain ?? "none",
            custom_domain_status: school.custom_domain_status ?? "unset",
          },
        };
      });

      res.json(enriched);
    } catch (err) {
      console.error("Schools list error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Quick Delete (empty schools only) ───────────────────────────────────────
router.delete(
  "/super-admin/schools/:id/quick-delete",
  requireAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      const { data: school, error: schoolErr } = await supabaseAdmin
        .from("schools")
        .select("id, name")
        .eq("id", id)
        .single();

      if (schoolErr || !school) {
        res.status(404).json({ error: "School not found" });
        return;
      }

      // People by membership (schoolHeadcount): counting profiles.school_id
      // missed everyone working in another of their schools right now, so a
      // school with students and teachers looked empty and was deleted for good.
      const [headcount, coursesRes] = await Promise.all([
        schoolHeadcount(id).catch(() => null),
        supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("school_id", id),
      ]);

      // If any count query errored, refuse to delete rather than risk deleting a non-empty school
      if (!headcount || coursesRes.error) {
        res.status(500).json({ error: "Could not verify school is empty. Please try again." });
        return;
      }

      const students = headcount.student;
      const teachers = headcount.teacher;
      const courses = coursesRes.count ?? 0;

      if (students > 0 || teachers > 0 || courses > 0) {
        res.status(400).json({
          error: `School is not empty (${students} students, ${teachers} teachers, ${courses} courses). Use the standard deletion workflow.`,
        });
        return;
      }

      if (await refuseSchoolOwesMoney(res, id, true)) return;

      // An empty school has nothing to restore: delete it for good (before,
      // it was only marked deleted and kept showing in the list).
      const folders = await foldersOfSchool(id);
      const { error: purgeErr } = await supabaseAdmin.rpc("purge_school", { p_school: id });
      if (purgeErr) {
        logger.error({ err: purgeErr.message, schoolId: id }, "[super-admin] quick delete purge_school failed");
        const answer = describePurgeError(purgeErr, "purge_school", "school");
        res.status(answer.status).json({ error: answer.error, code: answer.code });
        return;
      }
      invalidateCachedProfilesForSchool(id);
      await removeSchoolFiles(folders, id);

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "school_quick_deleted",
        targetType: "school",
        targetId: id,
        targetName: school.name,
        details: { reason: "empty_school_quick_delete", permanent: true },
        ipAddress: req.ip,
      });

      res.json({ success: true });
    } catch (err) {
      logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[super-admin] quick delete failed");
      res.status(500).json({ error: "Could not delete the school. Nothing was changed." });
    }
  }
);

// ─── School Detail ────────────────────────────────────────────────────────────
router.get(
  "/super-admin/schools/:id",
  requireAuth,
  requirePlatformPermission("schools.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      // Every supervisor may open this one ("schools.view" comes with the
      // default permission). Who is in the school and what was done in it are
      // permissions of their own: everyone's name, pupils included, and the
      // audit log were handed out with it.
      const may = new Set(await platformPermissionsFor(req.userId, req.userRole));

      const [schoolRes, usersRes, coursesRes, recentActivityRes] = await Promise.all([
        supabaseAdmin.from("schools").select("*").eq("id", id).single(),
        // The school's members (by membership: also those working in another
        // of their schools right now), with their role and member number THERE.
        // It used to be every profile row active in the school, whole: e-mail,
        // phone and the account's old single ID with another school's letters.
        supabaseAdmin.from("school_memberships").select("user_id, role, created_at").eq("school_id", id).order("created_at", { ascending: false }),
        supabaseAdmin.from("courses").select("*").eq("school_id", id).order("created_at", { ascending: false }),
        supabaseAdmin
          .from("platform_audit_log")
          .select("*")
          .eq("target_id", id)
          .order("created_at", { ascending: false })
          .limit(20),
      ]);

      if (schoolRes.error || !schoolRes.data) {
        res.status(404).json({ error: "School not found" });
        return;
      }

      const members = (usersRes.data ?? []) as { user_id: string; role: string; created_at: string | null }[];
      const ids = members.map((m) => m.user_id);
      const held = await rolesHeldInBy(ids, id).catch(() => new Map<string, string[]>());
      const names = new Map<string, { first_name: string | null; last_name: string | null }>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data } = await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", ids.slice(i, i + 200));
        for (const p of data ?? []) names.set(p.id as string, { first_name: (p.first_name as string | null) ?? null, last_name: (p.last_name as string | null) ?? null });
      }
      const numbers = await memberNumbersIn(id, ids);
      res.json({
        school: req.userRole === "super_admin" ? schoolRes.data : withoutPrivateColumns(schoolRes.data as Record<string, unknown>, may.has("subscriptions.view")),
        users: !may.has("users.view") ? [] : members.map((m) => ({
          id: m.user_id,
          first_name: names.get(m.user_id)?.first_name ?? null,
          last_name: names.get(m.user_id)?.last_name ?? null,
          role: held.get(m.user_id)?.[0] ?? m.role,
          roles: held.get(m.user_id) ?? [m.role],
          member_number: numbers.get(m.user_id) ?? null,
          joined_at: m.created_at,
        })),
        courses: coursesRes.data ?? [],
        recent_activity: may.has("audit_log.view") ? recentActivityRes.data ?? [] : [],
      });
    } catch (err) {
      console.error("School detail error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Toggle School Active ─────────────────────────────────────────────────────
router.patch(
  "/super-admin/schools/:id/toggle-active",
  requireAuth,
  requirePlatformPermission("schools.toggle_active"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      const { data: school, error: fetchErr } = await supabaseAdmin
        .from("schools")
        .select("id, name, is_active, deleted_at")
        .eq("id", id)
        .single();

      if (fetchErr || !school) {
        res.status(404).json({ error: "School not found" });
        return;
      }
      // A deleted school only comes back by being restored: switched on from
      // an old list, its people worked in it until the 30 days ran out.
      if (school.deleted_at) {
        res.status(409).json(SCHOOL_DELETED);
        return;
      }

      // What the person asked for: "the other way round" opened a school again
      // that a colleague had suspended a moment before, or when they tried
      // again after an answer that never came, and said "deactivated".
      const wanted = (req.body as { isActive?: unknown } | undefined)?.isActive;
      const newActive = typeof wanted === "boolean" ? wanted : !school.is_active;
      const { data: switched, error: updateErr } = await supabaseAdmin
        .from("schools")
        .update({ is_active: newActive })
        .eq("id", id)
        .is("deleted_at", null)
        .select("id");

      if (updateErr) {
        res.status(500).json({ error: updateErr.message });
        return;
      }
      if (!switched?.length) {
        res.status(409).json(SCHOOL_DELETED);
        return;
      }

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: newActive ? "school_activated" : "school_deactivated",
        targetType: "school",
        targetId: id,
        targetName: school.name,
        ipAddress: req.ip,
      });

      // Suspension/reactivation must take effect immediately, not after the
      // profile cache's TTL expires — every cached user of this school is
      // forced to re-check on their very next request.
      invalidateCachedProfilesForSchool(id);

      res.json({ id, is_active: newActive });
      // Back: a date that passed meanwhile opens its applications, and the people waiting are told.
      if (newActive) openAndTellSoon();
    } catch (err) {
      console.error("Toggle active error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Subscriptions ──────────────────────────────────────────────────────────────
// No payment processor is wired up — plan/status/price are managed manually
// here until real billing is integrated. This is the sales/billing source
// of truth in the meantime.
router.get(
  "/super-admin/subscriptions",
  requireAuth,
  requirePlatformPermission("subscriptions.view"),
  async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { data, error } = await supabaseAdmin
        .from("schools")
        .select("id, name, slug, plan, subscription_status, billing_amount_cents, trial_ends_at, created_at")
        .is("deleted_at", null) // archived schools are no longer billed or counted
        .order("created_at", { ascending: false });

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      const schools = data ?? [];
      const activeOrTrialing = schools.filter((s) => s.subscription_status === "active" || s.subscription_status === "trialing");
      const mrrCents = activeOrTrialing.reduce((sum, s) => sum + ((s.billing_amount_cents as number) ?? 0), 0);

      const byPlan: Record<string, number> = { free: 0, basic: 0, pro: 0, enterprise: 0 };
      const byStatus: Record<string, number> = { trialing: 0, active: 0, past_due: 0, canceled: 0 };
      for (const s of schools) {
        byPlan[s.plan as string] = (byPlan[s.plan as string] ?? 0) + 1;
        byStatus[s.subscription_status as string] = (byStatus[s.subscription_status as string] ?? 0) + 1;
      }

      res.json({
        summary: {
          mrr_cents: mrrCents,
          total_schools: schools.length,
          by_plan: byPlan,
          by_status: byStatus,
        },
        schools: schools.map((s) => ({
          id: s.id,
          name: s.name,
          slug: s.slug,
          plan: s.plan,
          subscription_status: s.subscription_status,
          billing_amount_cents: s.billing_amount_cents,
          trial_ends_at: s.trial_ends_at,
          created_at: s.created_at,
        })),
      });
    } catch (err) {
      console.error("Subscriptions list error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

router.patch(
  "/super-admin/schools/:id/subscription",
  requireAuth,
  requirePlatformPermission("subscriptions.manage"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { plan, subscription_status, billing_amount_cents, trial_ends_at } = req.body as {
        plan?: string;
        subscription_status?: string;
        billing_amount_cents?: number;
        trial_ends_at?: string | null;
      };

      const updates: Record<string, unknown> = {};
      if (plan !== undefined) updates.plan = plan;
      if (subscription_status !== undefined) updates.subscription_status = subscription_status;
      if (billing_amount_cents !== undefined) updates.billing_amount_cents = billing_amount_cents;
      if (trial_ends_at !== undefined) updates.trial_ends_at = trial_ends_at;

      // An emptied amount arrives as null (NaN), and a minus one was stored
      // and taken off the platform's monthly total; the database's own words
      // used to be the answer to the rest, as "404".
      if (updates.billing_amount_cents !== undefined && !(Number.isInteger(billing_amount_cents) && billing_amount_cents! >= 0 && billing_amount_cents! <= 100_000_000)) {
        res.status(400).json({ error: "The amount must be a number, 0 or more." });
        return;
      }
      if (
        (plan !== undefined && !["free", "basic", "pro", "enterprise"].includes(plan)) ||
        (subscription_status !== undefined && !["trialing", "active", "past_due", "canceled"].includes(subscription_status)) ||
        (trial_ends_at != null && (typeof trial_ends_at !== "string" || Number.isNaN(Date.parse(trial_ends_at)))) ||
        !Object.keys(updates).length
      ) {
        res.status(400).json({ error: "Check the plan, the status and the trial date." });
        return;
      }

      const school = must(await supabaseAdmin.from("schools").update(updates).eq("id", id).select("id, name").maybeSingle());
      if (!school) {
        res.status(404).json({ error: "School not found" });
        return;
      }

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "subscription_updated",
        targetType: "school",
        targetId: id,
        targetName: school.name,
        details: updates,
        ipAddress: req.ip,
      });

      res.json({ success: true });
    } catch (err) {
      console.error("Update subscription error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Per-school feature flags ────────────────────────────────────────────────
router.patch(
  "/super-admin/schools/:id/features",
  requireAuth,
  requirePlatformPermission("schools.features"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { enabled_features } = req.body as { enabled_features?: Record<string, boolean> };

      if (!enabled_features || typeof enabled_features !== "object" || Array.isArray(enabled_features)) {
        res.status(400).json({ error: "enabled_features object is required" });
        return;
      }
      // Only the console's own switches, true or false: any other key or
      // value used to be stored as sent (the dialog sends back what it read,
      // so unknown ones are left out rather than refused).
      const known = Object.fromEntries(Object.entries(enabled_features).filter(([k, v]) => SCHOOL_FEATURE_KEYS.includes(k) && typeof v === "boolean"));

      const current = must(await supabaseAdmin.from("schools").select("enabled_features, name").eq("id", id).maybeSingle());
      if (!current) {
        res.status(404).json({ error: "School not found" });
        return;
      }
      const merged = { ...((current?.enabled_features as Record<string, boolean>) ?? {}), ...known };

      const { error } = await supabaseAdmin.from("schools").update({ enabled_features: merged }).eq("id", id);
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      invalidateFeatureCache(id);

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "feature_flags_updated",
        targetType: "school",
        targetId: id,
        targetName: current?.name,
        details: known,
        ipAddress: req.ip,
      });

      res.json({ success: true, enabled_features: merged });
    } catch (err) {
      console.error("Update feature flags error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Users List ───────────────────────────────────────────────────────────────
/** Letters or digits needed before anyone is shown, and how many people one search shows. */
const MIN_PEOPLE_SEARCH = 2;
const MAX_PEOPLE_FOUND = 100;

router.get(
  "/super-admin/users",
  requireAuth,
  requirePlatformPermission("users.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      // Nobody is listed until someone is looked for (owner's rule,
      // 2026-12-26): this page showed every account with its e-mail address
      // to whoever opened it. At least two letters or digits of a name or
      // address; anything else a search can't use is dropped (PostgREST's
      // .or() reads ',', '(' and ')' as syntax, and % and _ match anything).
      const words = String(req.query.search ?? "").replace(/[^\p{L}\p{N}\p{M}\s@.'’+_-]/gu, "").trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5);
      if ((words.join("").match(/[\p{L}\p{N}]/gu) ?? []).length < MIN_PEOPLE_SEARCH) {
        res.json({ users: [], needsSearch: true, more: false });
        return;
      }
      let query = supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, role, school_id, internal_email, email, created_at, is_suspended");
      // Every word somewhere in the name or address: "ana silva" finds her too.
      for (const w of words) {
        const like = `"%${w.replace(/[\\_]/g, (c) => `\\\\${c}`)}%"`;
        query = query.or(`first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like},internal_email.ilike.${like}`);
      }

      const { data: found, error } = await query.order("created_at", { ascending: false }).limit(MAX_PEOPLE_FOUND + 1);
      const profiles = (found ?? []).slice(0, MAX_PEOPLE_FOUND);
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      // One batched lookup for every school name instead of a query per
      // user — the old code ran one single-row query per profile, which is
      // an N+1 pattern that can exhaust the DB connection pool (and time
      // out the whole request) once there are more than a handful of users.
      const schoolIds = Array.from(
        new Set((profiles ?? []).map((p) => p.school_id).filter((id): id is string => !!id))
      );
      const { data: schoolsForUsers } = schoolIds.length
        ? await supabaseAdmin.from("schools").select("id, name").in("id", schoolIds)
        : { data: [] as { id: string; name: string }[] };
      const schoolNameById = new Map((schoolsForUsers ?? []).map((s) => [s.id, s.name as string]));

      // Everything each of them is in the school they work in (`role`: the one in use now).
      const heldRows = profiles.length
        ? must(await supabaseAdmin.from(await heldRolesTable()).select("user_id, school_id, role").in("user_id", profiles.map((p) => p.id as string))) as { user_id: string; school_id: string; role: string }[] | null
        : [];
      const rolesHere = (p: { id: unknown; school_id: unknown; role: unknown }) => {
        const held = (heldRows ?? []).filter((r) => r.user_id === p.id && r.school_id === p.school_id).map((r) => r.role).filter(isMembershipRole);
        return held.length && isMembershipRole(p.role as string) ? sortRoles(held) : [p.role as string];
      };

      const enriched = (profiles ?? []).map((p) => ({
        id: p.id,
        roles: rolesHere(p),
        name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
        email: p.email ?? null,
        internal_email: p.internal_email,
        role: p.role,
        school: p.school_id ? schoolNameById.get(p.school_id as string) ?? null : null,
        joined: p.created_at,
        suspended: p.is_suspended === true,
      }));

      res.json({ users: enriched, needsSearch: false, more: (found ?? []).length > MAX_PEOPLE_FOUND });
    } catch (err) {
      console.error("Users list error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Change User Role ─────────────────────────────────────────────────────────
router.patch(
  "/super-admin/users/:id/role",
  requireAuth,
  requirePlatformPermission("users.change_role"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const { role } = req.body as { role: string };

      const VALID_ROLES = ["super_admin", "admin", "teacher", "staff", "student"];
      if (role === "platform_supervisor") {
        res.status(400).json({ error: "Invite platform supervisors from Platform team." });
        return;
      }
      if (!role || !VALID_ROLES.includes(role)) {
        res.status(400).json({ error: `role must be one of: ${VALID_ROLES.join(", ")}` });
        return;
      }
      const bySupervisor = req.userRole === "platform_supervisor";
      // A supervisor can never make anyone a super admin.
      if (bySupervisor && role === "super_admin") {
        res.status(403).json({ error: "Only a super admin can make someone a super admin." });
        return;
      }

      // A super admin changing their own role (a misclick on the same row
      // they're using to manage everyone else) would lock them out of the
      // console that's the only place this can be undone.
      if (id === req.userId) {
        res.status(400).json({ error: "You cannot change your own role" });
        return;
      }

      const { data: profile, error: fetchErr } = await supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, role, school_id")
        .eq("id", id)
        .single();

      if (fetchErr || !profile) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      // ...nor change the role of a super admin or another supervisor.
      if (bySupervisor && (profile.role === "super_admin" || profile.role === "platform_supervisor")) {
        res.status(403).json({ error: "Only a super admin can change this person's role." });
        return;
      }

      // A live school's owner is never taken off admin from here, by a
      // supervisor or a super admin (lib/ownerRole.ts): ownership is handed
      // over first, or moved with the recorded override.
      if (await refuseOwnerDemotion(res, id, role, (profile.school_id as string | null) ?? null)) return;
      if (refuseParentRole(res, profile.role as string | null, role)) return;

      // A school role for someone who has one: changed in the school they
      // are working in, named, in one step (sq_set_member_role). The profile's
      // role used to be written without naming the school, so a switch at the
      // same moment changed their role in their other school.
      if (profile.school_id && isMembershipRole(role) && isMembershipRole(profile.role)) {
        let was: string | null;
        try {
          if ((await rolesHeldIn(id, profile.school_id as string)).length > 1) {
            res.status(409).json(SEVERAL_ROLES);
            return;
          }
          was = await setMemberRole(id, profile.school_id as string, role);
        } catch (err) {
          if (gotAnotherRole(err)) {
            res.status(409).json(SEVERAL_ROLES);
            return;
          }
          if (becameOwner(err)) {
            res.status(409).json(OWNS_SCHOOL);
            return;
          }
          logger.error({ err: (err as Error).message, userId: id }, "[super-admin] role change failed");
          res.status(500).json({ error: "The role could not be changed. Try again in a moment." });
          return;
        }
        if (was === null) {
          res.status(409).json({ error: "This person changed school just now. Reload and try again." });
          return;
        }
        if (role === "student" || role === "staff") await unassignFromSchoolCourses(id, profile.school_id as string);
      } else {
        const { error: updateErr } = await supabaseAdmin
          .from("profiles")
          .update({ role })
          .eq("id", id);

        if (updateErr) {
          logger.error({ err: updateErr.message, userId: id }, "[super-admin] role change failed");
          res.status(500).json({ error: "The role could not be changed. Try again in a moment." });
          return;
        }

        // Keep the active school's membership in step with the new role.
        if (profile.school_id && isMembershipRole(role)) await onlyRole(id, profile.school_id as string, role);
        if (profile.role !== role) await clearTestMode(id);
      }
      // A supervisor moved to another role loses their platform permissions.
      if (profile.role === "platform_supervisor") {
        await supabaseAdmin.from("platform_supervisor_permissions").delete().eq("user_id", id);
        invalidateSupervisorPermissions(id);
      }

      invalidateCachedProfile(id);
      if (role !== "admin") tellOwnersOfOpenInvites(id);

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "user_role_changed",
        targetType: "user",
        targetId: id,
        targetName: `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim(),
        details: { old_role: profile.role, new_role: role },
        ipAddress: req.ip,
      });

      res.json({ id, role });
    } catch (err) {
      console.error("Change role error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Suspend / Unsuspend User ─────────────────────────────────────────────────
router.patch(
  "/super-admin/users/:id/suspend",
  requireAuth,
  requirePlatformPermission("users.suspend"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const { suspended } = req.body as { suspended: boolean };
      if (typeof suspended !== "boolean") {
        res.status(400).json({ error: "suspended (boolean) is required" });
        return;
      }

      if (id === req.userId) {
        res.status(400).json({ error: "You cannot suspend your own account" });
        return;
      }

      const { data: profile, error: fetchErr } = await supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, role")
        .eq("id", id)
        .single();

      if (fetchErr || !profile) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      // Supervisors are suspended from Platform team, by a super admin only;
      // a supervisor can never suspend a super admin or another supervisor.
      if (req.userRole === "platform_supervisor" && (profile.role === "super_admin" || profile.role === "platform_supervisor")) {
        res.status(403).json({ error: "Only a super admin can suspend this person." });
        return;
      }

      const { error: updateErr } = await supabaseAdmin
        .from("profiles")
        .update({ is_suspended: suspended })
        .eq("id", id);

      if (updateErr) {
        res.status(500).json({ error: updateErr.message });
        return;
      }

      // requireAuth enforces is_suspended; drop the cached entry so the
      // lockout (or its lift) applies on the user's very next request.
      invalidateCachedProfile(id);
      if (suspended) tellOwnersOfOpenInvites(id);

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: suspended ? "user_suspended" : "user_unsuspended",
        targetType: "user",
        targetId: id,
        targetName: `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim(),
        ipAddress: req.ip,
      });

      res.json({ id, is_suspended: suspended });
    } catch (err) {
      console.error("Suspend user error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Delete User ──────────────────────────────────────────────────────────────
// What the delete box shows first: the schools it would remove them from, and
// what stands in the way.
router.get(
  "/super-admin/users/:id/delete-preview",
  requireAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id ?? "");
      if (!must(await supabaseAdmin.from("profiles").select("id").eq("id", id).maybeSingle())) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      res.json(await accountInSchools(id));
    } catch (err) {
      logger.error({ err: (err as Error)?.message }, "[super-admin] couldn't look an account up before a delete");
      res.status(500).json({ error: "Could not check this person's schools. Try again in a moment." });
    }
  }
);

router.delete(
  "/super-admin/users/:id",
  requireAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
        res.status(404).json({ error: "User not found" });
        return;
      }

      // Its address also ends the invitations still open to it (below): unread, one would let them back in.
      const profile = must(await supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, email")
        .eq("id", id)
        .maybeSingle());

      // It goes from every school. Not while they own one (transfer it, or
      // delete the school, first) or while money is open between them and a
      // school. An archived school doesn't block: it keeps its restore window
      // and loses its owner (on restore, its longest-standing admin becomes one).
      const before = await accountInSchools(id);
      if (before.schools.some((x) => x.owner && !x.archived)) {
        res.status(409).json({ code: "owns_school", error: "This person owns a school. Transfer ownership first, or delete the school.", schools: before.schools.filter((x) => x.owner && !x.archived).map((x) => ({ id: x.id, name: x.name })) });
        return;
      }
      if (before.owed.length) {
        res.status(409).json({ code: "money_owed", owed: before.owed, error: "Money is still owed between this person and a school. Settle it first, then delete the account." });
        return;
      }
      const archivedOwned = before.schools.filter((x) => x.owner);
      // Payments in any school's books go with the account (purge_user takes
      // the tuition account and the applications): ask first, as a school's
      // admin is asked, naming the schools. Before anything is deleted.
      if (req.query.confirmPayments !== "1") {
        const records = await paymentRecordsOf(id, null);
        if (!records.ok) {
          logger.error({ err: records.error, userId: id }, "[super-admin] couldn't count payment records before a delete");
          res.status(500).json({ error: "Could not check this person's payment records. Nothing was changed." });
          return;
        }
        if (records.count > 0) {
          const { data: where } = await supabaseAdmin.from("schools").select("id, name").in("id", records.schoolIds);
          res.status(409).json({
            code: "has_payment_records",
            count: records.count,
            schools: (where ?? []).map((w) => ({ id: w.id, name: w.name })),
            error: `This person has ${records.count} payment record(s) in Accounting. Deleting them also deletes these from the schools' books.`,
          });
          return;
        }
      }

      // An older invitation still in their mail would let them sign up and in again.
      // Before the account goes: afterwards nobody could finish it ("User not found").
      if (!(await closeOpenInvitations(profile?.email as string | null | undefined, null))) {
        res.status(500).json({ error: "Could not delete this user. Nothing was changed." });
        return;
      }

      // Archived schools they own: drop the ownership (only while still
      // archived and still theirs), so purge_user can remove the account.
      const archivedIds = archivedOwned.map((s) => s.id as string);
      if (archivedIds.length > 0) {
        const { error: clearErr } = await supabaseAdmin
          .from("schools")
          .update({ owner_id: null })
          .in("id", archivedIds)
          .eq("owner_id", id)
          .not("deleted_at", "is", null);
        if (clearErr) {
          logger.error({ err: clearErr.message, userId: id }, "[super-admin] clearing archived school owner failed");
          res.status(500).json({ error: "Could not delete this user. Nothing was changed." });
          return;
        }
      }

      // Remove the account and everything that belongs to it. A plain auth
      // delete fails as soon as the person has any activity (submissions,
      // messages, enrolments still point at them).
      const uploads = await filesOfPerson(id);
      const openInvites = await invitesLeftBy(id);
      const purgeErr = await purgeAccount(id);
      if (purgeErr) {
        // Put the archived schools' owner back: nothing changed after all.
        if (archivedIds.length > 0) {
          await Promise.resolve(
            supabaseAdmin.from("schools").update({ owner_id: id }).in("id", archivedIds).is("owner_id", null),
          ).catch(() => {});
        }
        logger.error({ err: purgeErr.message, code: purgeErr.code, userId: id }, "[super-admin] purge_user failed");
        const answer = describePurgeError(purgeErr, "purge_user", "user");
        res.status(answer.status).json({ error: answer.error, code: answer.code });
        return;
      }
      openInvites.tell();
      await removePersonFiles(uploads, id);
      await forgetAddress(profile?.email as string | null | undefined);
      // The SQL removed the auth row; this only cleans up if it didn't.
      await Promise.resolve()
    .then(() => supabaseAdmin.auth.admin.deleteUser(id))
    .catch(() => {});

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "user_permanently_deleted",
        targetType: "user",
        targetId: id,
        ...(archivedIds.length || before.schools.length ? { details: { removed_from: before.schools.map((x) => ({ id: x.id, name: x.name, roles: x.roles })), ...(archivedIds.length ? { archived_schools_kept_without_owner: archivedOwned.map((s) => ({ id: s.id, name: s.name })) } : {}) } } : {}),
        targetName: profile
          ? `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim()
          : id,
        ipAddress: req.ip,
      });

      res.json({ success: true, deleted_id: id, archivedSchoolsKept: archivedOwned.map((x) => ({ id: x.id, name: x.name })) });
    } catch (err) {
      logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[super-admin] delete user failed");
      res.status(500).json({ error: "Could not delete this user. Nothing was changed." });
    }
  }
);

// ─── Platform Analytics ───────────────────────────────────────────────────────
router.get(
  "/super-admin/analytics",
  requireAuth,
  requirePlatformPermission("analytics.view"),
  async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      // Build last 12 months array
      const months: string[] = [];
      const now = new Date();
      for (let i = 11; i >= 0; i--) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
        months.push(d.toISOString().slice(0, 7)); // "YYYY-MM"
      }

      const cached = superAdminCache.get("platform:analytics");
      if (cached) {
        res.json(cached);
        return;
      }

      // The independent platform-wide reads run in parallel (they used to
      // run one after another).
      // Archived (deleted) schools are left out everywhere, as on the
      // dashboard: their schools, enrolments and applications don't count.
      const [
        { data: schoolsData },
        { data: usersData },
        { data: enrollmentsDataAll },
        { data: allEnrollmentsAll },
        { data: allCourses },
        { data: allSchools },
        { data: appsDataAll },
        rolesHeld,
      ] = await Promise.all([
        supabaseAdmin.from("schools").select("created_at").is("deleted_at", null).gte("created_at", `${months[0]}-01`),
        supabaseAdmin.from("profiles").select("id, created_at, role").gte("created_at", `${months[0]}-01`),
        supabaseAdmin.from("course_enrollments").select("enrolled_at, course_id").gte("enrolled_at", `${months[0]}-01`),
        supabaseAdmin.from("course_enrollments").select("course_id"),
        supabaseAdmin.from("courses").select("id, school_id"),
        supabaseAdmin.from("schools").select("id, name").is("deleted_at", null),
        supabaseAdmin.from("student_applications").select("status, school_id"),
        heldRolesTable().then((table) => supabaseAdmin.from(table).select("user_id, role")).then((x) => (must(x) ?? []) as { user_id: string; role: string }[]),
      ]);
      const liveSchoolIds = new Set((allSchools ?? []).map((sc) => sc.id as string));
      const liveCourse = new Set((allCourses ?? []).filter((c) => liveSchoolIds.has(c.school_id as string)).map((c) => c.id as string));
      const enrollmentsData = (enrollmentsDataAll ?? []).filter((e) => liveCourse.has(e.course_id as string));
      const allEnrollments = (allEnrollmentsAll ?? []).filter((e) => liveCourse.has(e.course_id as string));
      const appsData = (appsDataAll ?? []).filter((a) => liveSchoolIds.has(a.school_id as string));

      // Schools growth: count schools created per month
      const schoolsGrowth = months.map((m) => ({
        month: m,
        count: (schoolsData ?? []).filter((s) => s.created_at.startsWith(m)).length,
      }));

      // Users growth per month per role: every role they hold, not the one in
      // use right now (switching moved them to another line, months back too).
      const heldBy = new Map<string, Set<string>>();
      for (const r of rolesHeld) heldBy.set(r.user_id, (heldBy.get(r.user_id) ?? new Set<string>()).add(r.role));
      const is = (p: { id: string; role: string | null }, role: string) => heldBy.get(p.id)?.has(role) ?? p.role === role;
      const usersGrowth = months.map((m) => {
        const monthUsers = (usersData ?? []).filter((u) => u.created_at.startsWith(m));
        return {
          month: m,
          students: monthUsers.filter((u) => is(u, "student")).length,
          teachers: monthUsers.filter((u) => is(u, "teacher")).length,
          admins: monthUsers.filter((u) => is(u, "admin") || u.role === "super_admin").length,
        };
      });

      // Enrollments by month
      const enrollmentsByMonth = months.map((m) => ({
        month: m,
        count: enrollmentsData.filter((e) => ((e.enrolled_at as string | null) ?? "").startsWith(m)).length,
      }));

      // Top 10 schools by enrollment (Map lookups; was a linear find per row)
      const schoolByCourse = new Map((allCourses ?? []).map((c) => [c.id as string, c.school_id as string | null]));
      const schoolNameById = new Map((allSchools ?? []).map((sc) => [sc.id as string, sc.name as string | null]));
      const schoolEnrollmentMap: Record<string, number> = {};
      for (const enrollment of allEnrollments) {
        const schoolId = schoolByCourse.get(enrollment.course_id as string);
        if (schoolId) {
          schoolEnrollmentMap[schoolId] = (schoolEnrollmentMap[schoolId] ?? 0) + 1;
        }
      }

      const topSchools = Object.entries(schoolEnrollmentMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([schoolId, count]) => {
          return { name: schoolNameById.get(schoolId) ?? schoolId, students: count };
        });

      // Application stats
      // student_applications.status is submitted / received / under_review /
      // finalizing / approved / rejected (supabase-schema-extended.sql). This
      // used to count "accepted"/"enrolled", which no row can have, so
      // Approved always showed 0 (and received/finalizing weren't pending).
      const applicationStats = {
        total: appsData.length,
        approved: appsData.filter((a) => a.status === "approved").length,
        rejected: appsData.filter((a) => a.status === "rejected").length,
        pending: appsData.filter((a) => ["submitted", "received", "under_review", "finalizing"].includes(a.status as string)).length,
      };

      // Same class of bug as the dashboard route: this used to return
      // snake_case while AnalyticsData in SuperAdminDashboard.tsx reads
      // camelCase, so analyticsData.topSchools was always undefined and
      // .map() threw the moment anyone opened the Analytics tab.
      const payload = {
        schoolsGrowth,
        usersGrowth,
        enrollmentsByMonth,
        topSchools,
        applicationStats,
        geographicDistribution: {},
      };
      superAdminCache.set("platform:analytics", payload);
      res.json(payload);
    } catch (err) {
      console.error("Analytics error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Audit Log ────────────────────────────────────────────────────────────────
router.get(
  "/super-admin/audit-log",
  requireAuth,
  requirePlatformPermission("audit_log.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { actor_id, action, target_type, from, to, page = "1", limit = "50" } = req.query as Record<string, string>;
      // parseInt of a non-numeric value is NaN, which survives Math.max/min
      // and produced an invalid .range().
      const pageNum = Math.max(1, parseInt(page, 10) || 1);
      const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
      const offset = (pageNum - 1) * limitNum;

      // platform_audit_log has two writer conventions: this file and
      // platform-settings.ts write actor_id/details, while lib/auditLog.ts
      // (invitations, schools, courses), impersonation.ts and
      // activityLog.ts write performed_by/metadata. Reading only
      // actor_id/details showed every row of the second kind with no actor
      // and no details — e.g. "View As" sessions had no visible performer.
      let query = supabaseAdmin
        .from("platform_audit_log")
        .select("id, actor_id, actor_email, performed_by, action, target_type, target_id, target_name, details, metadata, ip_address, created_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .order("id")
        .range(offset, offset + limitNum - 1);

      if (actor_id) {
        if (!/^[0-9a-f-]{36}$/i.test(actor_id)) {
          res.status(400).json({ error: "actor_id must be a uuid" });
          return;
        }
        query = query.or(`actor_id.eq.${actor_id},performed_by.eq.${actor_id}`);
      }
      if (action) query = query.eq("action", action);
      if (target_type) query = query.eq("target_type", target_type);
      if (from) query = query.gte("created_at", from);
      if (to) query = query.lte("created_at", to);

      const { data, error, count } = await query;
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      // Enrich with actor name from profiles (one batched lookup per page,
      // not one query per row)
      const entries = (data ?? []).map((row) => {
        const { performed_by, metadata, ...rest } = row as typeof row & { performed_by: string | null; metadata: unknown };
        return {
          ...rest,
          actor_id: rest.actor_id ?? performed_by ?? null,
          details: rest.details ?? metadata ?? null,
        };
      });
      const actorIds = Array.from(new Set(entries.map((e) => e.actor_id as string | null).filter((id): id is string => !!id)));
      const { data: actors } = actorIds.length
        ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", actorIds)
        : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };
      const actorNameById = new Map(
        (actors ?? []).map((p) => [p.id as string, `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim()]),
      );
      const enriched = entries.map((entry) => {
        const actorName = entry.actor_id ? actorNameById.get(entry.actor_id as string) ?? null : null;
        return { ...entry, actor_name: actorName ?? entry.actor_email };
      });

      // SuperAdminDashboard.tsx's fetchAuditLogs does setAuditLogs(await
      // res.json()) expecting a plain array (AuditLog[]) — this used to send
      // {data, total, page, limit} instead, so auditLogs.map() threw the
      // moment anyone opened the Audit Log tab. Pagination metadata goes in
      // a header instead of changing the body shape.
      res.set("X-Total-Count", String(count ?? 0));
      res.json(enriched);
    } catch (err) {
      console.error("Audit log error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Deletion Requests ────────────────────────────────────────────────────────
router.get(
  "/super-admin/deletion-requests",
  requireAuth,
  requirePlatformPermission("deletion_requests.review"),
  async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { data, error } = await supabaseAdmin
        .from("school_deletion_requests")
        .select("*, schools(name, slug), profiles!requested_by(first_name, last_name)")
        .order("status")
        .order("created_at", { ascending: false });

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      // Raw Supabase rows (with nested schools/profiles joins) were sent
      // directly — SuperAdminDashboard.tsx's DeletionRequest interface
      // reads flat camelCase fields (school, requester, requestedAt) that
      // never existed on this shape, so every row rendered blank names and
      // "Invalid Date".
      const mapped = (data ?? []).map((r: any) => ({
        id: r.id,
        schoolId: r.school_id,
        school: r.schools?.name ?? r.school_id,
        requester: r.profiles ? `${r.profiles.first_name ?? ""} ${r.profiles.last_name ?? ""}`.trim() : null,
        reason: r.reason,
        status: r.status,
        requestedAt: r.created_at,
        reviewNotes: r.review_notes ?? null,
      }));

      res.json(mapped);
    } catch (err) {
      console.error("Deletion requests error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/** Approves or rejects a request that is still waiting; false when somebody else already decided it. */
async function decideDeletion(id: string, decision: { status: "approved" | "rejected"; reviewed_by: string | undefined; review_notes?: string | null }): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("school_deletion_requests")
    .update({ ...decision, reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending")
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * The school's snapshot in school_archive, which the archived list and a
 * restore work from. Throws when it can't be written: a school was put in
 * the bin without it, on no list and with no way back.
 *
 * `renew`: the deletion itself, carried out some time after its approval. The
 * entry then tells of the school as it is now, and its 30 days start now: they
 * ran from the approval, and a school deleted a month later was gone for good
 * within the hour.
 */
async function archiveSchool(schoolId: string, deletedBy: string | undefined, requestId: string | null, renew = false): Promise<{ id: string; restore_deadline: string | null; byAnotherTry: boolean }> {
  const { data: school, error } = await supabaseAdmin.from("schools").select("*").eq("id", schoolId).single();
  if (error) throw error;
  // People by membership (also those working in another of their schools).
  const headcount = await schoolHeadcount(schoolId);
  const [coursesRes, enrollmentsRes] = await Promise.all([
    supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("school_id", schoolId),
    // course_enrollments has no school_id column: through the joined course.
    supabaseAdmin.from("course_enrollments").select("student_id, courses!inner(school_id)", { count: "exact", head: true }).eq("courses.school_id", schoolId),
  ]);
  must(coursesRes);
  must(enrollmentsRes);
  const snapshot = {
    school_data: school,
    stats_snapshot: { students: headcount.student ?? 0, teachers: headcount.teacher ?? 0, courses: coursesRes.count ?? 0, enrollments: enrollmentsRes.count ?? 0 },
    deleted_by: deletedBy,
  };
  if (renew && requestId) {
    const now = Date.now();
    const renewed = must(await supabaseAdmin
      .from("school_archive")
      .update({ ...snapshot, created_at: new Date(now).toISOString(), restore_deadline: new Date(now + RESTORE_MS).toISOString() })
      .eq("deletion_request_id", requestId)
      .is("restored_at", null)
      .is("permanently_deleted_at", null)
      .select("id, restore_deadline"));
    if (renewed?.length) return { id: renewed[0].id as string, restore_deadline: renewed[0].restore_deadline as string, byAnotherTry: false };
  }
  // One snapshot per request, however often its approval is tried again.
  const id = requestId ? namedUuid(`school-archive:${requestId}`) : randomUUID();
  const { data: written, error: archiveErr } = await supabaseAdmin
    .from("school_archive")
    .insert({
      id,
      school_id: schoolId,
      ...snapshot,
      deletion_request_id: requestId,
    })
    .select("restore_deadline")
    .single();
  // Written, and only the answer lost (or by another try at this moment)?
  const entry = written ?? must(await supabaseAdmin.from("school_archive").select("restore_deadline").eq("id", id).maybeSingle());
  if (!entry) throw archiveErr;
  return { id, restore_deadline: entry.restore_deadline as string | null, byAnotherTry: archiveErr?.code === "23505" };
}

const RESTORE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The school was just deleted: that is its one entry in the archive, and no
 * request about it is left to approve or carry out. An approval never carried
 * out left a second entry whose 30 days were over (the school was gone within
 * the hour); a request left waiting could be approved again. Throws when it
 * can't: deleting the school again finishes it.
 */
async function onlyThisDeletion(schoolId: string, entryId: string): Promise<void> {
  must(await supabaseAdmin.from("school_archive").delete().eq("school_id", schoolId).neq("id", entryId).is("restored_at", null).is("permanently_deleted_at", null));
  must(await supabaseAdmin.from("school_deletion_requests").update({ status: "completed" }).eq("school_id", schoolId).in("status", ["pending", "approved"]));
}

/** The entry of a school that is deleted already: the one that keeps it longest. */
async function standingEntry(schoolId: string): Promise<{ id: string; restore_deadline: string } | undefined> {
  const rows = must(await supabaseAdmin.from("school_archive").select("id, restore_deadline").eq("school_id", schoolId)
    .is("restored_at", null).is("permanently_deleted_at", null).order("restore_deadline", { ascending: false }).limit(1));
  return (rows ?? [])[0] as { id: string; restore_deadline: string } | undefined;
}

router.post(
  "/super-admin/deletion-requests/:id/approve",
  requireAuth,
  requirePlatformPermission("deletion_requests.review"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      const { data: request, error: fetchErr } = await supabaseAdmin
        .from("school_deletion_requests")
        .select("*")
        .eq("id", id)
        .single();

      if (fetchErr || !request) {
        res.status(404).json({ error: "Deletion request not found" });
        return;
      }

      // Approved, and the database failed before its archive was written (and
      // before it could be put back): approving again writes it.
      const unfinished = request.status === "approved" && !must(await supabaseAdmin.from("school_archive").select("id").eq("deletion_request_id", id).limit(1))?.length;
      if (request.status !== "pending" && !unfinished) {
        res.status(400).json({ error: "Request is not in pending status" });
        return;
      }

      // Deleted meanwhile (directly, or by another request): nothing left to
      // approve, and a second archive entry would outlive its restore.
      const about = must(await supabaseAdmin.from("schools").select("deleted_at").eq("id", request.school_id).maybeSingle());
      if (about?.deleted_at) {
        res.status(409).json({ error: "This school is already deleted", code: "already_deleted" });
        return;
      }

      // Its books go with it in 30 days: not while it owes or holds money.
      // (Names only for a super admin: a supervisor never saw them before.)
      if (await refuseSchoolOwesMoney(res, request.school_id as string, req.userRole === "super_admin")) return;

      // Whoever comes first decides: two people deciding at once both got
      // "done", the school archived twice or a rejected request approved.
      if (!unfinished && !(await decideDeletion(id, { status: "approved", reviewed_by: req.userId }))) {
        res.status(409).json({ error: "This request has already been decided.", code: "already_decided" });
        return;
      }
      let archived: Awaited<ReturnType<typeof archiveSchool>>;
      try {
        archived = await archiveSchool(request.school_id as string, req.userId, id);
      } catch (err) {
        // Not approved without its archive: that is what a restore works from.
        await supabaseAdmin.from("school_deletion_requests").update({ status: "pending", reviewed_by: null, reviewed_at: null }).eq("id", id).eq("status", "approved");
        throw err;
      }
      // Approving again finishes a half-done approval; pressed while the first
      // was still at work, only the one that wrote the archive says "done".
      if (archived.byAnotherTry) {
        res.status(409).json({ error: "This request has already been decided.", code: "already_decided" });
        return;
      }

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "deletion_request_approved",
        targetType: "school",
        targetId: request.school_id,
        targetName: request.school_name,
        ipAddress: req.ip,
      });

      res.json({ success: true, status: "approved" });
    } catch (err) {
      console.error("Approve deletion error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

router.post(
  "/super-admin/deletion-requests/:id/reject",
  requireAuth,
  requirePlatformPermission("deletion_requests.review"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const { review_notes } = req.body as { review_notes?: string };

      const { data: request, error: fetchErr } = await supabaseAdmin
        .from("school_deletion_requests")
        .select("*")
        .eq("id", id)
        .single();

      if (fetchErr || !request) {
        res.status(404).json({ error: "Deletion request not found" });
        return;
      }

      if (request.status !== "pending") {
        res.status(400).json({ error: "Request is not in pending status" });
        return;
      }

      if (!(await decideDeletion(id, { status: "rejected", reviewed_by: req.userId, review_notes: review_notes ?? null }))) {
        res.status(409).json({ error: "This request has already been decided.", code: "already_decided" });
        return;
      }

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "deletion_request_rejected",
        targetType: "school",
        targetId: request.school_id,
        targetName: request.school_name,
        details: { review_notes },
        ipAddress: req.ip,
      });

      res.json({ success: true, status: "rejected" });
    } catch (err) {
      console.error("Reject deletion error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Execute School Deletion (Soft Delete) ────────────────────────────────────
router.post(
  "/super-admin/schools/:id/execute-deletion",
  requireAuth,
  requirePlatformPermission("schools.archive"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      // Verify approved deletion request exists
      const { data: request, error: reqErr } = await supabaseAdmin
        .from("school_deletion_requests")
        .select("*")
        .eq("school_id", id)
        .eq("status", "approved")
        .order("reviewed_at", { ascending: false })
        .limit(1)
        .single();

      if (reqErr || !request) {
        res.status(400).json({ error: "No approved deletion request found for this school" });
        return;
      }

      if (await refuseSchoolOwesMoney(res, id, req.userRole === "super_admin")) return;

      // Its entry in the archive, as of now. Deleted already, and only the
      // rest failed: that deletion's entry stands, with its own 30 days.
      const now = must(await supabaseAdmin.from("schools").select("deleted_at").eq("id", id).maybeSingle());
      const entry = (now?.deleted_at ? await standingEntry(id) : undefined) ?? (await archiveSchool(id, req.userId, request.id as string, true));

      const deletedAt = (now?.deleted_at as string | null) ?? new Date().toISOString();

      // Soft-delete: mark school inactive and set deleted_at
      const { error: updateErr } = await supabaseAdmin
        .from("schools")
        .update({ is_active: false, deleted_at: deletedAt })
        .eq("id", id);

      if (updateErr) {
        res.status(500).json({ error: updateErr.message });
        return;
      }

      // Lock the deleted school's users out now, not when their cached
      // profile (which still says the school is active) expires.
      invalidateCachedProfilesForSchool(id);

      // Mark deletion request as completed
      must(await supabaseAdmin
        .from("school_deletion_requests")
        .update({ status: "completed" })
        .eq("id", request.id));
      await onlyThisDeletion(id, entry.id);

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "school_soft_deleted",
        targetType: "school",
        targetId: id,
        targetName: request.school_name,
        details: { deletion_request_id: request.id, deleted_at: deletedAt },
        ipAddress: req.ip,
      });

      res.json({ success: true, deleted_at: deletedAt, restore_deadline: entry.restore_deadline });
    } catch (err) {
      console.error("Execute deletion error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Direct School Deletion (super admin, no deletion request needed) ─────────
// The request -> approve -> execute pipeline above exists for a school's OWN
// admin to ask for deletion. A super admin needs to be able to delete any
// school directly (e.g. for a non-compliant or abandoned school) without
// waiting on that school's admin to request it first — this does the same
// archive-snapshot-then-soft-delete as execute-deletion, in one step, with
// the same 30-day restore window (school_archive.restore_deadline's DB
// default) so it's never an irreversible action.
router.post(
  "/super-admin/schools/:id/delete",
  requireAuth,
  requirePlatformPermission("schools.archive"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const { reason } = req.body as { reason?: string };

      const { data: school, error: schoolErr } = await supabaseAdmin
        .from("schools")
        .select("*")
        .eq("id", id)
        .single();

      if (schoolErr || !school) {
        res.status(404).json({ error: "School not found" });
        return;
      }

      if (school.deleted_at) {
        // An earlier try may have stopped before closing what was still open about it.
        const entry = await standingEntry(id);
        if (entry) await onlyThisDeletion(id, entry.id);
        res.status(400).json({ error: "This school is already deleted" });
        return;
      }

      if (await refuseSchoolOwesMoney(res, id, req.userRole === "super_admin")) return;

      // The school is open, so an entry made before now is of no deletion (an
      // earlier try that failed after writing it, an approval never carried
      // out): it was listed as a second deleted school, and its own 30 days
      // deleted this one early. Not one a colleague is writing at this moment.
      must(await supabaseAdmin.from("school_archive").delete().eq("school_id", id).is("restored_at", null).is("permanently_deleted_at", null).lt("created_at", new Date(Date.now() - 60_000).toISOString()));
      const archiveEntry = await archiveSchool(id, req.userId, null);

      const deletedAt = new Date().toISOString();
      const { data: gone, error: updateErr } = await supabaseAdmin
        .from("schools")
        .update({ is_active: false, deleted_at: deletedAt })
        .eq("id", id)
        .is("deleted_at", null)
        .select("id");

      if (updateErr) {
        res.status(500).json({ error: updateErr.message });
        return;
      }
      if (!gone?.length) {
        // Pressed twice, or a colleague was first: theirs is the entry. Kept
        // when it is the only one: a restore works from it.
        const theirs = must(await supabaseAdmin.from("school_archive").select("id").eq("school_id", id).neq("id", archiveEntry.id).is("restored_at", null).is("permanently_deleted_at", null).limit(1));
        if (theirs?.length) must(await supabaseAdmin.from("school_archive").delete().eq("id", archiveEntry.id));
        res.status(400).json({ error: "This school is already deleted" });
        return;
      }

      // Lock the deleted school's users out now, not when their cached
      // profile (which still says the school is active) expires.
      invalidateCachedProfilesForSchool(id);
      await onlyThisDeletion(id, archiveEntry.id);

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "school_deleted_directly",
        targetType: "school",
        targetId: id,
        targetName: school.name,
        details: { reason: reason ?? null, restore_deadline: archiveEntry?.restore_deadline },
        ipAddress: req.ip,
      });

      res.json({ success: true, deleted_at: deletedAt, restore_deadline: archiveEntry?.restore_deadline });
    } catch (err) {
      console.error("Direct school deletion error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Custom Domain Requests ─────────────────────────────────────────────────────
router.get(
  "/super-admin/domain-requests",
  requireAuth,
  requirePlatformPermission("domains.manage"),
  async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { data, error } = await supabaseAdmin
        .from("schools")
        .select("id, name, slug, custom_domain, custom_domain_status, custom_domain_requested_at")
        .not("custom_domain", "is", null)
        .order("custom_domain_requested_at", { ascending: false });

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      const statusOrder: Record<string, number> = { requested: 0, failed: 1, approved: 2, verified: 3 };
      const sorted = (data ?? []).slice().sort((a, b) => {
        const aOrder = statusOrder[a.custom_domain_status as string] ?? 99;
        const bOrder = statusOrder[b.custom_domain_status as string] ?? 99;
        return aOrder - bOrder;
      });

      res.json(
        sorted.map((s) => ({
          schoolId: s.id,
          schoolName: s.name,
          slug: s.slug,
          domain: s.custom_domain,
          status: s.custom_domain_status,
          requestedAt: s.custom_domain_requested_at,
        }))
      );
    } catch (err) {
      console.error("Domain requests list error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// One-click approve: called after the super-admin has manually added the
// domain in the hosting provider's domain settings. Generates the DNS
// records and notifies the school admin(s) to complete verification.
router.post(
  "/super-admin/schools/:id/custom-domain/approve",
  requireAuth,
  requirePlatformPermission("domains.manage"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      const { data: school, error: fetchErr } = await supabaseAdmin
        .from("schools")
        .select("id, name, custom_domain, custom_domain_status")
        .eq("id", id)
        .single();

      if (fetchErr || !school?.custom_domain) {
        res.status(404).json({ error: "No domain request found for this school" });
        return;
      }

      const token = randomBytes(16).toString("hex");
      // This address, not one the school put in meanwhile.
      const { data: approved, error: updateErr } = await supabaseAdmin
        .from("schools")
        .update({ custom_domain_status: "approved", custom_domain_token: token })
        .eq("id", id)
        .eq("custom_domain", school.custom_domain)
        .select("id");

      if (updateErr) {
        res.status(500).json({ error: updateErr.message });
        return;
      }
      if (!approved?.length) {
        res.status(409).json(DOMAIN_CHANGED);
        return;
      }

      // The school's admins by membership: read from profiles.school_id, the
      // owner of two schools working in the other one that day never heard
      // that this school's domain was approved. The notice carries the school,
      // so its link opens there.
      const adminIds = await memberIdsWithRole(String(id), "admin").catch(() => [] as string[]);
      if (adminIds.length > 0) {
        await notifyUsers({
          userIds: adminIds,
          type: "domain_approved",
          category: "platform",
          title: msg("notifications.domain_approved.title"),
          body: msg("notifications.domain_approved.body", { domain: school.custom_domain }),
          link: "/dashboard/admin/branding",
          schoolId: String(id),
          membersOnly: ["admin"],
        });
      }

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "custom_domain_approved",
        targetType: "school",
        targetId: id,
        targetName: school.name,
        details: { domain: school.custom_domain },
        ipAddress: req.ip,
      });

      res.json({ success: true, status: "approved" });
    } catch (err) {
      console.error("Approve custom domain error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Archive ──────────────────────────────────────────────────────────────────
router.get(
  "/super-admin/archive",
  requireAuth,
  requirePlatformPermission("archive.restore"),
  async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { data, error } = await supabaseAdmin
        .from("school_archive")
        .select("id, school_id, school_data, stats_snapshot, restore_deadline, restored_at, permanently_deleted_at, created_at")
        .is("restored_at", null)
        .is("permanently_deleted_at", null)
        .order("created_at", { ascending: false });

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      const now = Date.now();
      // The few past their deadline are still here for a reason: say it.
      const owing = new Set<string>();
      for (const e of data ?? []) {
        if (new Date(e.restore_deadline).getTime() < now && (await owedBySchool(e.school_id as string, false).catch(() => [])).length) owing.add(e.id as string);
      }
      const enriched = (data ?? []).map((entry) => {
        const deadline = new Date(entry.restore_deadline).getTime();
        const daysRemaining = Math.max(0, Math.ceil((deadline - now) / (1000 * 60 * 60 * 24)));
        const schoolData = entry.school_data as Record<string, unknown>;
        return {
          id: entry.id,
          schoolId: entry.school_id,
          schoolName: schoolData?.name ?? null,
          deletedAt: entry.created_at,
          daysRemaining: daysRemaining,
          expired: daysRemaining <= 0,
          owesMoney: owing.has(entry.id as string),
        };
      });

      res.json(enriched);
    } catch (err) {
      console.error("Archive list error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

router.post(
  "/super-admin/archive/:id/restore",
  requireAuth,
  requirePlatformPermission("archive.restore"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      const { data: archiveEntry, error: fetchErr } = await supabaseAdmin
        .from("school_archive")
        .select("*")
        .eq("id", id)
        .single();

      if (fetchErr || !archiveEntry) {
        res.status(404).json({ error: "Archive entry not found" });
        return;
      }

      if (archiveEntry.restored_at) {
        res.status(400).json({ error: "School already restored" });
        return;
      }

      const deadline = new Date(archiveEntry.restore_deadline).getTime();
      // Past its deadline and kept only because it owes or holds money: it can
      // be opened again, the only place where that can be settled.
      if (Date.now() > deadline && !(await owedBySchool(archiveEntry.school_id as string, false)).length) {
        res.status(400).json({ error: "Restore deadline has passed (30-day window expired)" });
        return;
      }

      // Open, unless it was suspended when it was deleted: a deletion and a
      // restore lifted the suspension, also for someone who may restore
      // schools but not lift one. (An entry made of a school that was deleted
      // already can't tell: open, as before.)
      const before = archiveEntry.school_data as { is_active?: boolean | null; deleted_at?: string | null } | null;
      const isActive = !(before?.is_active === false && !before.deleted_at);

      // Restore school: clear deleted_at. Only a school
      // that is still archived: when the expiry purge (or a permanent
      // delete) got there first, the row is gone and this must not answer
      // "restored".
      const { data: restoredRows, error: restoreErr } = await supabaseAdmin
        .from("schools")
        .update({ is_active: isActive, deleted_at: null })
        .eq("id", archiveEntry.school_id)
        .not("deleted_at", "is", null)
        .select("id");

      if (restoreErr) {
        res.status(500).json({ error: restoreErr.message });
        return;
      }
      if (!restoredRows || restoredRows.length === 0) {
        // Open again already, while its entry still says deleted: an earlier
        // try that failed half-way, finished now (it stayed on the list of
        // deleted schools for good). Not one whose deletion is approved and
        // not carried out yet.
        const open = must(await supabaseAdmin.from("schools").select("id").eq("id", archiveEntry.school_id).is("deleted_at", null).maybeSingle());
        const request = archiveEntry.deletion_request_id
          ? must(await supabaseAdmin.from("school_deletion_requests").select("status").eq("id", archiveEntry.deletion_request_id).maybeSingle())
          : null;
        if (!open || request?.status === "approved") {
          res.status(409).json({ error: "This school can no longer be restored: it has already been deleted or restored.", code: "not_restorable" });
          return;
        }
      }

      // Its people can work again now, not when this server's memory of
      // "their school is closed" runs out (they were refused as "suspended"
      // for up to 30 seconds after the restore).
      invalidateCachedProfilesForSchool(String(archiveEntry.school_id));
      // Its applications may have been due, and people waiting for them.
      openAndTellSoon();

      // A school whose owner was deleted while it was archived comes back
      // without an owner: its longest-standing admin becomes the owner.
      let ownerAssigned: string | null = null;
      let ownerMissing = false;
      const restoredSchool = must(await supabaseAdmin
        .from("schools").select("owner_id").eq("id", archiveEntry.school_id).maybeSingle());
      if (restoredSchool && !(restoredSchool as { owner_id: string | null }).owner_id) {
        const admins = must(await supabaseAdmin
          .from(await heldRolesTable())
          .select("user_id, created_at")
          .eq("school_id", archiveEntry.school_id)
          .eq("role", "admin")
          .order("created_at", { ascending: true })
          .limit(100)) as { user_id: string }[] | null;
        // Not somebody who can't open it (suspended by the platform), nor one who has joined the platform's team since.
        // Nor one the school suspended over a payment: they keep their work there, but nobody chose them to own it.
        const [able, out] = await Promise.all([
          supabaseAdmin.from("profiles").select("id, role, is_suspended").in("id", (admins ?? []).map((a) => a.user_id)).then(must),
          suspendedInSchool(String(archiveEntry.school_id)),
        ]);
        const fit = new Set((able ?? []).filter((p) => p.is_suspended !== true && p.role !== "super_admin" && p.role !== "platform_supervisor" && !out.has(p.id as string)).map((p) => p.id as string));
        const next = (admins ?? []).find((a) => fit.has(a.user_id));
        if (next) {
          must(await supabaseAdmin
            .from("schools").update({ owner_id: next.user_id })
            .eq("id", archiveEntry.school_id).is("owner_id", null));
          ownerAssigned = next.user_id;
        } else {
          ownerMissing = true;
        }
      }

      // The requests this deletion closed (its own, and any still open then):
      // an approval left behind could delete the restored school again.
      if (archiveEntry.deletion_request_id) {
        must(await supabaseAdmin
          .from("school_deletion_requests")
          .update({ status: "rejected", review_notes: "Restored by super admin" })
          .eq("id", archiveEntry.deletion_request_id));
      }
      must(await supabaseAdmin
        .from("school_deletion_requests")
        .update({ status: "rejected", review_notes: "Restored by super admin" })
        .eq("school_id", archiveEntry.school_id)
        .in("status", ["completed", "approved"]));

      // The entry last: until then restoring it again finishes the rest.
      const marked = must(await supabaseAdmin
        .from("school_archive")
        .update({ restored_at: new Date().toISOString() })
        .eq("id", id)
        .is("restored_at", null)
        .select("id"));
      if (!marked?.length) {
        res.status(409).json({ error: "This school can no longer be restored: it has already been deleted or restored.", code: "not_restorable" });
        return;
      }

      const schoolData = archiveEntry.school_data as Record<string, unknown>;
      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "school_restored",
        targetType: "school",
        targetId: String(archiveEntry.school_id),
        targetName: String(schoolData?.name ?? archiveEntry.school_id),
        details: { archive_id: id, ...(isActive ? {} : { suspended: true }), ...(ownerAssigned ? { owner_assigned: ownerAssigned } : {}), ...(ownerMissing ? { owner_missing: true } : {}) },
        ipAddress: req.ip,
      });

      res.json({ success: true, school_id: archiveEntry.school_id, isActive, ownerAssigned, ownerMissing });
    } catch (err) {
      console.error("Restore archive error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /super-admin/archive/:id/delete-permanently { confirmName }
// Permanently removes an archived school and everything that belongs to it
// (courses, assignments, submissions, chat, tuition records...), freeing its
// web address. Members keep their accounts without a school. Irreversible.
router.post(
  "/super-admin/archive/:id/delete-permanently",
  requireAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const confirmName = String((req.body as { confirmName?: unknown } | undefined)?.confirmName ?? "").trim();

      const { data: entry } = await supabaseAdmin
        .from("school_archive")
        .select("id, school_id, school_data, restored_at, permanently_deleted_at")
        .eq("id", id)
        .maybeSingle();
      if (!entry || entry.restored_at || entry.permanently_deleted_at) {
        res.status(404).json({ error: "Archive entry not found" });
        return;
      }

      const school = must(await supabaseAdmin
        .from("schools")
        .select("id, name, slug, deleted_at")
        .eq("id", entry.school_id)
        .maybeSingle());
      const name = String(school?.name ?? (entry.school_data as Record<string, unknown>)?.name ?? "");
      if (school && !school.deleted_at) {
        res.status(400).json({ error: "Only archived schools can be deleted permanently" });
        return;
      }
      if (!typedTitle(confirmName, name)) {
        res.status(400).json({ error: "Type the school's name exactly to confirm" });
        return;
      }

      let counts: unknown = null;
      if (school) {
        if (await refuseSchoolOwesMoney(res, school.id as string, true)) return;
        const folders = await foldersOfSchool(school.id as string);
        const { data, error } = await supabaseAdmin.rpc("purge_school", { p_school: school.id });
        if (error) {
          req.log?.error?.({ err: error.message }, "purge_school failed");
          const answer = describePurgeError(error, "purge_school", "school");
          res.status(answer.status).json({ error: answer.error, code: answer.code });
          return;
        }
        counts = data;
        // Its members were moved to another of their schools (or left
        // without one) by the database; drop their cached school.
        invalidateCachedProfilesForSchool(school.id as string);

        // Best-effort: remove the school's uploaded logo/branding images.
        try {
          const prefix = `school-logos/${school.id}`;
          const { data: files } = await supabaseAdmin.storage.from("school-assets").list(prefix, { limit: 1000 });
          if (files?.length) {
            await supabaseAdmin.storage.from("school-assets").remove(files.map((f) => `${prefix}/${f.name}`));
          }
        } catch {
          /* storage cleanup is optional */
        }
        await removeSchoolFiles(folders, school.id as string);
      }

      must(await supabaseAdmin
        .from("school_archive")
        .update({ permanently_deleted_at: new Date().toISOString() })
        .eq("id", id));

      await auditLog({
        actorId: req.userId,
        actorRole: req.userRole,
        action: "school_permanently_deleted",
        targetType: "school",
        targetId: String(entry.school_id),
        targetName: name,
        details: { archive_id: id, slug: school?.slug ?? null, rows: counts },
        ipAddress: req.ip,
      });

      res.json({ success: true });
    } catch (err) {
      console.error("Permanent delete error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// ─── Usage & Costs ──────────────────────────────────────────────────────────
// Per-school and per-user usage visibility (AI tokens/estimated cost, chat
// messages, forum posts, video calls) — for spotting where AI cost is
// coming from, informing a plan-upgrade conversation with a school, or
// deciding where to cap usage later.

router.get(
  "/super-admin/usage",
  requireAuth,
  requirePlatformPermission("usage.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const days = Math.min(365, Math.max(1, parseInt((req.query.days as string) ?? "30", 10) || 30));
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      // Aggregates every usage event in the window: cached 60s.
      const cacheKey = `platform:usage:${days}`;
      const cached = superAdminCache.get(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      const [{ data: events, error }, { data: schools }, ledgerRes, expenseRes] = await Promise.all([
        supabaseAdmin
          .from("usage_events")
          .select("school_id, event_type, ai_model, input_tokens, output_tokens")
          .gte("created_at", since),
        supabaseAdmin.from("schools").select("id, name"),
        // Tuition received as each school's own P&L counts it: the ledger's
        // payments less its refunds, by the day the money came (routes/accounting.ts).
        supabaseAdmin
          .from("tuition_ledger_entries")
          .select("school_id, amount_cents, currency, kind")
          .in("kind", ["payment", "refund"])
          .is("voided_at", null)
          .gte("paid_on", since.slice(0, 10)),
        supabaseAdmin
          .from("expenses")
          .select("school_id, amount_cents, currency")
          .gte("expense_date", since.slice(0, 10)),
      ]);

      // tuition-ledger.sql not run: the installments paid in the window.
      const paidRes = ledgerRes.error && isMissingRelation(ledgerRes.error)
        ? await supabaseAdmin.from("tuition_installments").select("amount_cents, tuition_payments!inner(school_id, currency)").eq("status", "paid").gte("paid_at", since)
        : null;
      const failed = error ?? (paidRes ? paidRes.error : ledgerRes.error) ?? expenseRes.error;
      if (failed) {
        res.status(500).json({ error: failed.message });
        return;
      }
      type MoneyRow = { school_id?: string; amount_cents?: number | null; currency?: string | null; kind?: string };
      const received: MoneyRow[] = paidRes
        ? (paidRes.data ?? []).map((p) => ({ ...(p.tuition_payments as unknown as MoneyRow), amount_cents: p.amount_cents as number }))
        : ((ledgerRes.data ?? []) as MoneyRow[]);

      const schoolNameById = new Map((schools ?? []).map((s) => [s.id as string, s.name as string]));

      const bySchool = new Map<
        string,
        {
          aiMessages: number;
          aiInputTokens: number;
          aiOutputTokens: number;
          estimatedCostCents: number;
          chatMessages: number;
          forumPosts: number;
          videoCalls: number;
          /** Per currency: amounts in different currencies are never added up. */
          money: Map<string, { tuitionRevenueCents: number; expensesCents: number }>;
        }
      >();

      const emptyRow = () => ({
        aiMessages: 0,
        aiInputTokens: 0,
        aiOutputTokens: 0,
        estimatedCostCents: 0,
        chatMessages: 0,
        forumPosts: 0,
        videoCalls: 0,
        money: new Map<string, { tuitionRevenueCents: number; expensesCents: number }>(),
      });

      for (const e of events ?? []) {
        const schoolId = e.school_id as string;
        const row = bySchool.get(schoolId) ?? emptyRow();

        if (e.event_type === "ai_chat") {
          const inputTokens = (e.input_tokens as number) ?? 0;
          const outputTokens = (e.output_tokens as number) ?? 0;
          row.aiMessages += 1;
          row.aiInputTokens += inputTokens;
          row.aiOutputTokens += outputTokens;
          row.estimatedCostCents += estimateCostCents(e.ai_model as string | null, inputTokens, outputTokens);
        } else if (e.event_type === "chat_message") {
          row.chatMessages += 1;
        } else if (e.event_type === "forum_post") {
          row.forumPosts += 1;
        } else if (e.event_type === "video_call") {
          row.videoCalls += 1;
        }

        bySchool.set(schoolId, row);
      }

      const addMoney = (r: MoneyRow, key: "tuitionRevenueCents" | "expensesCents", cents: number) => {
        if (!r.school_id) return;
        const row = bySchool.get(r.school_id) ?? emptyRow();
        const currency = String(r.currency || "usd").toLowerCase();
        const m = row.money.get(currency) ?? { tuitionRevenueCents: 0, expensesCents: 0 };
        m[key] += cents;
        row.money.set(currency, m);
        bySchool.set(r.school_id, row);
      };
      for (const r of received) addMoney(r, "tuitionRevenueCents", r.kind === "refund" ? -Math.abs(r.amount_cents ?? 0) : r.amount_cents ?? 0);
      for (const e of (expenseRes.data ?? []) as MoneyRow[]) addMoney(e, "expensesCents", e.amount_cents ?? 0);

      const result = Array.from(bySchool.entries())
        .map(([schoolId, stats]) => ({
          schoolId,
          schoolName: schoolNameById.get(schoolId) ?? "Unknown school",
          ...roundCosts(stats),
          money: Array.from(stats.money, ([currency, m]) => ({ currency, ...m, netCents: m.tuitionRevenueCents - m.expensesCents })).sort((a, b) => a.currency.localeCompare(b.currency)),
        }))
        .sort((a, b) => b.estimatedCostCents - a.estimatedCostCents);

      const payload = { days, schools: result };
      superAdminCache.set(cacheKey, payload);
      res.json(payload);
    } catch (err) {
      console.error("Usage summary error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

router.get(
  "/super-admin/usage/schools/:id/users",
  requireAuth,
  requirePlatformPermission("usage.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const schoolId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const days = Math.min(365, Math.max(1, parseInt((req.query.days as string) ?? "30", 10) || 30));
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const cacheKey = `${schoolId}:usage-users:${days}`;
      const cached = superAdminCache.get(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      const { data: events, error } = await supabaseAdmin
        .from("usage_events")
        .select("user_id, event_type, ai_model, input_tokens, output_tokens")
        .eq("school_id", schoolId)
        .gte("created_at", since);

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      const userIds = Array.from(new Set((events ?? []).map((e) => e.user_id).filter((id): id is string => !!id)));
      const { data: profiles } = userIds.length
        ? await supabaseAdmin.from("profiles").select("id, first_name, last_name, role").in("id", userIds)
        : { data: [] as { id: string; first_name: string | null; last_name: string | null; role: string }[] };
      const profileById = new Map((profiles ?? []).map((p) => [p.id as string, p]));
      const rolesHere = await rolesHeldInBy(userIds, schoolId); // what they are in this school, not the role in use somewhere now

      const byUser = new Map<
        string,
        {
          aiMessages: number;
          aiInputTokens: number;
          aiOutputTokens: number;
          estimatedCostCents: number;
          chatMessages: number;
          forumPosts: number;
          videoCalls: number;
        }
      >();

      for (const e of events ?? []) {
        if (!e.user_id) continue;
        const userId = e.user_id as string;
        const row =
          byUser.get(userId) ??
          { aiMessages: 0, aiInputTokens: 0, aiOutputTokens: 0, estimatedCostCents: 0, chatMessages: 0, forumPosts: 0, videoCalls: 0 };

        if (e.event_type === "ai_chat") {
          const inputTokens = (e.input_tokens as number) ?? 0;
          const outputTokens = (e.output_tokens as number) ?? 0;
          row.aiMessages += 1;
          row.aiInputTokens += inputTokens;
          row.aiOutputTokens += outputTokens;
          row.estimatedCostCents += estimateCostCents(e.ai_model as string | null, inputTokens, outputTokens);
        } else if (e.event_type === "chat_message") {
          row.chatMessages += 1;
        } else if (e.event_type === "forum_post") {
          row.forumPosts += 1;
        } else if (e.event_type === "video_call") {
          row.videoCalls += 1;
        }

        byUser.set(userId, row);
      }

      const result = Array.from(byUser.entries())
        .map(([userId, stats]) => {
          const profile = profileById.get(userId);
          return {
            userId,
            userName: profile ? `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim() || "Unknown user" : "Unknown user",
            role: rolesHere.get(userId)?.[0] ?? profile?.role ?? null,
            ...roundCosts(stats),
          };
        })
        .sort((a, b) => b.estimatedCostCents - a.estimatedCostCents);

      const payload = { days, users: result };
      superAdminCache.set(cacheKey, payload);
      res.json(payload);
    } catch (err) {
      console.error("Per-user usage error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

export default router;
