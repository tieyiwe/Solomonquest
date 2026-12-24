import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logPlatformAction } from "../lib/auditLog";
import { notifyUsers } from "../lib/notifications";
import { memberIdsWithRole } from "../lib/memberships";
import { callerHasSchoolRole, schoolRoleOf, tenantLookupFailed } from "../lib/tenant";
import { callerOwnerPowers, isMissingGrantsTable, isOwnerPower, OWNER_POWERS, type OwnerPower } from "../lib/ownerPowers";
import { msg } from "../i18n";

const router: IRouter = Router();
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";

// GET /schools/:id/owner-powers — what the caller may do with the three
// owner's powers in this school (lib/ownerPowers.ts). The owner (and the
// super admin) also get the school's other admins with what each has been
// allowed; nobody else sees who holds what.
router.get("/schools/:id/owner-powers", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = one(req.params.id);
  if (!callerHasSchoolRole(req, id, ["admin"])) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  try {
    const mine = await callerOwnerPowers(req, id);
    if (!mine.owner) {
      res.json({ canGrant: false, powers: mine.powers });
      return;
    }
    const { data: school, error: schoolErr } = await supabaseAdmin.from("schools").select("owner_id").eq("id", id).maybeSingle();
    if (schoolErr) throw new Error(schoolErr.message);
    if (!school) {
      res.status(404).json({ error: "School not found" });
      return;
    }
    const adminIds = (await memberIdsWithRole(id, "admin")).filter((u) => u !== school.owner_id);
    const [profiles, grants] = await Promise.all([
      adminIds.length
        ? supabaseAdmin.from("profiles").select("id, first_name, last_name, email, is_suspended").in("id", adminIds)
        : Promise.resolve({ data: [], error: null }),
      supabaseAdmin.from("school_owner_power_grants").select("user_id, power, granted_at").eq("school_id", id),
    ]);
    if (profiles.error) throw new Error(profiles.error.message);
    if (grants.error && !isMissingGrantsTable(grants.error)) throw new Error(grants.error.message);
    const held = new Map<string, Set<string>>();
    for (const g of (grants.error ? [] : grants.data ?? []) as { user_id: string; power: string }[]) {
      if (!held.has(g.user_id)) held.set(g.user_id, new Set());
      held.get(g.user_id)!.add(g.power);
    }
    const admins = ((profiles.data ?? []) as { id: string; first_name?: string | null; last_name?: string | null; email?: string | null; is_suspended?: boolean | null }[])
      .filter((p) => p.is_suspended !== true)
      .map((p) => ({
        userId: p.id,
        name: [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "",
        email: p.email ?? null,
        powers: Object.fromEntries(OWNER_POWERS.map((k) => [k, held.get(p.id)?.has(k) === true])) as Record<OwnerPower, boolean>,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ canGrant: true, powers: mine.powers, ready: !grants.error, admins });
  } catch {
    tenantLookupFailed(res);
  }
});

// PUT /schools/:id/owner-powers/:userId  { power, allowed } — the owner of
// THIS school (or the super admin) allows or withdraws one power for one of
// its admins. Someone who was allowed a power can't pass it on, and nobody
// can allow themselves.
router.put("/schools/:id/owner-powers/:userId", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = one(req.params.id);
  const userId = one(req.params.userId);
  const { power, allowed } = (req.body ?? {}) as { power?: unknown; allowed?: unknown };
  if (!isOwnerPower(power) || typeof allowed !== "boolean") {
    res.status(400).json({ error: "power must be one of payouts, web_address, deletion or admission_payments, and allowed true or false" });
    return;
  }
  try {
    const mine = await callerOwnerPowers(req, id);
    if (!mine.owner) {
      res.status(403).json({ error: "Only the school's owner can allow or withdraw this.", code: "school_owner_only" });
      return;
    }
    if (userId === req.userId) {
      res.status(400).json({ error: "You can't allow this to yourself." });
      return;
    }
    const { data: school, error: schoolErr } = await supabaseAdmin.from("schools").select("name, owner_id").eq("id", id).maybeSingle();
    if (schoolErr) throw new Error(schoolErr.message);
    if (!school) {
      res.status(404).json({ error: "School not found" });
      return;
    }
    if (!school.owner_id) {
      res.status(409).json({ error: "This school has no owner yet, so nobody can be allowed this.", code: "no_owner" });
      return;
    }
    if (school.owner_id === userId) {
      res.status(400).json({ error: "The school's owner already has this." });
      return;
    }
    if (allowed) {
      const [role, target] = await Promise.all([
        schoolRoleOf(userId, id),
        supabaseAdmin.from("profiles").select("is_suspended").eq("id", userId).maybeSingle(),
      ]);
      if (role !== "admin" || target.data?.is_suspended === true) {
        res.status(400).json({ error: "This person is not an active admin of this school.", code: "not_admin" });
        return;
      }
      const { error } = await supabaseAdmin
        .from("school_owner_power_grants")
        .upsert({ school_id: id, user_id: userId, power, granted_by: req.userId ?? null }, { onConflict: "school_id,user_id,power", ignoreDuplicates: true });
      if (error) {
        if (isMissingGrantsTable(error)) {
          res.status(503).json({ error: "This can't be saved until the platform runs owner-powers.sql.", code: "migration_missing" });
          return;
        }
        // The database refuses a grant for someone who stopped being an admin a moment ago.
        if (error.code === "23514") {
          res.status(400).json({ error: "This person is not an active admin of this school.", code: "not_admin" });
          return;
        }
        throw new Error(error.message);
      }
    } else {
      const { error } = await supabaseAdmin.from("school_owner_power_grants").delete().eq("school_id", id).eq("user_id", userId).eq("power", power);
      if (error && !isMissingGrantsTable(error)) throw new Error(error.message);
    }
    void logPlatformAction({
      action: allowed ? "owner_power_granted" : "owner_power_revoked",
      performedBy: req.userId,
      targetType: "user",
      targetId: userId,
      metadata: { schoolId: id, power },
    });
    void notifyUsers({
      userIds: [userId],
      type: allowed ? "owner_power_granted" : "owner_power_revoked",
      category: "platform",
      transactional: true,
      title: msg(allowed ? "notifications.owner_power.granted_title" : "notifications.owner_power.revoked_title", { school: (school.name as string) ?? "" }),
      body: msg(`notifications.owner_power.${allowed ? "granted" : "revoked"}_${power}`, { school: (school.name as string) ?? "" }),
      link: power === "payouts" ? "/dashboard/admin/accounting?tab=settings" : power === "web_address" ? "/dashboard/admin/branding" : power === "admission_payments" ? "/dashboard/admin/tuition" : "/dashboard/admin/danger-zone",
      schoolId: id,
      metadata: { power, by: req.userId ?? null },
    }).catch(() => undefined);
    res.json({ userId, power, allowed });
  } catch {
    tenantLookupFailed(res);
  }
});

export default router;
