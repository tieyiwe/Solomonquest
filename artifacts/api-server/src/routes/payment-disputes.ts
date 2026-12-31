import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logPlatformAction } from "../lib/auditLog";
import { logger } from "../lib/logger";
import { invalidateCachedProfile } from "../lib/profileCache";
import { moveToWork, suspendedInSchool } from "../lib/memberSuspensions";
import { refuseOwnMoney } from "../lib/ownRecords";
import { disputesTableMissing, reasonKey, type DisputeRow } from "../lib/stripeDisputes";
import { isSchoolOwner, rolesHeldIn, rolesHeldInBy, tenantLookupFailed } from "../lib/tenant";

/**
 * Card payments disputed with the bank, for the school's admins (Accounting,
 * Disputes), and suspending the student in this school until it is settled: as a
 * student and parent. What they also teach or do here goes on (lib/memberSuspensions.ts).
 */
const router: IRouter = Router();
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_READY = { code: "setup_missing", error: "Run payment-disputes.sql in Supabase first." };
/** The sides of someone a school can close: their work here, and its owner, are left alone. */
const suspendable = (roles: readonly string[] | undefined): boolean => !!roles?.some((r) => r === "student" || r === "parent");

function adminOfSchool(req: AuthenticatedRequest, res: Response): string | null {
  if ((req.userRole !== "admin" && req.userRole !== "super_admin") || !req.schoolId) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return req.schoolId;
}

router.get("/accounting/disputes", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminOfSchool(req, res);
  if (!schoolId) return;
  const { data, error } = await supabaseAdmin.from("payment_disputes").select("*").eq("school_id", schoolId).order("opened_at", { ascending: false }).limit(1000);
  if (error) {
    if (disputesTableMissing(error)) res.json({ disputes: [], openCount: 0 });
    else {
      logger.error({ err: error.message }, "[disputes] list failed");
      res.status(500).json({ error: "Could not load the disputes. Try again in a moment." });
    }
    return;
  }
  const rows = (data ?? []) as DisputeRow[];
  const people = Array.from(new Set(rows.map((d) => d.student_id).filter((x): x is string => !!x)));
  try {
    const [suspended, roles] = await Promise.all([suspendedInSchool(schoolId), rolesHeldInBy(people, schoolId)]);
    const { data: school } = await supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle();
    const disputes = rows.map((d) => {
      return {
        id: d.id,
        kind: d.kind,
        personName: d.person_name,
        studentId: d.student_id,
        applicationId: d.application_id,
        amountCents: d.amount_cents,
        currency: d.currency,
        reason: reasonKey(d.reason),
        status: d.status,
        moneyTaken: d.money_taken,
        respondBy: d.respond_by,
        openedAt: d.opened_at,
        closedAt: d.closed_at,
        reference: d.stripe_dispute_id,
        suspended: !!d.student_id && suspended.has(d.student_id),
        canSuspend: !!d.student_id && d.student_id !== school?.owner_id && suspendable(roles.get(d.student_id)),
      };
    });
    res.json({ disputes, openCount: disputes.filter((d) => !d.closedAt).length });
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[disputes] list failed");
    res.status(500).json({ error: "Could not load the disputes. Try again in a moment." });
  }
});

// Closes the student out of THIS school until an admin lifts it. Their other schools stay open.
router.post("/accounting/disputes/:id/suspend", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminOfSchool(req, res);
  if (!schoolId) return;
  const id = one(req.params.id);
  const note = (req.body as { note?: unknown } | undefined)?.note;
  if (!UUID.test(id) || (note != null && (typeof note !== "string" || note.length > 1000))) {
    res.status(400).json({ error: "Keep the note under 1,000 characters." });
    return;
  }
  const { data: d, error } = await supabaseAdmin.from("payment_disputes").select("id, student_id, person_name").eq("id", id).eq("school_id", schoolId).maybeSingle();
  if (error) {
    res.status(disputesTableMissing(error) ? 503 : 500).json(disputesTableMissing(error) ? NOT_READY : { error: "Could not load this dispute. Try again in a moment." });
    return;
  }
  if (!d) {
    res.status(404).json({ error: "Dispute not found" });
    return;
  }
  const userId = d.student_id as string | null;
  let ok: boolean;
  try {
    ok = !!userId && suspendable(await rolesHeldIn(userId, schoolId)) && !(await isSchoolOwner(userId, schoolId));
  } catch {
    tenantLookupFailed(res);
    return;
  }
  if (userId && (await refuseOwnMoney(req, res, userId))) return;
  if (!userId || !ok) {
    res.status(409).json({ code: "not_suspendable", error: "Only a student or parent of your school can be suspended here." });
    return;
  }
  const { error: saveError } = await supabaseAdmin
    .from("school_member_suspensions")
    .upsert({ user_id: userId, school_id: schoolId, dispute_id: id, note: typeof note === "string" ? note.trim() || null : null, suspended_by: req.userId }, { onConflict: "user_id,school_id", ignoreDuplicates: true });
  if (saveError) {
    // Left the school a moment ago: there is nothing to close.
    const gone = saveError.code === "23503";
    res.status(gone ? 409 : 500).json(gone ? { code: "not_suspendable", error: "This person is no longer a member of your school." } : { error: "Could not suspend this person. Try again in a moment." });
    return;
  }
  invalidateCachedProfile(userId);
  await moveToWork(userId, schoolId).catch((err: Error) => logger.warn({ err: err.message }, "[disputes] suspended, but not moved to their work"));
  void logPlatformAction({ action: "user.suspended_in_school", performedBy: req.userId, targetType: "user", targetId: userId, targetName: (d.person_name as string) || undefined, schoolId, metadata: { disputeId: id } });
  res.json({ success: true });
});

router.post("/users/:id/lift-suspension", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminOfSchool(req, res);
  if (!schoolId) return;
  const userId = one(req.params.id);
  if (!UUID.test(userId)) {
    res.status(400).json({ error: "Invalid user" });
    return;
  }
  // Now that someone suspended can go on working here: not their own, nor their child's.
  if (await refuseOwnMoney(req, res, userId)) return;
  const { data, error } = await supabaseAdmin.from("school_member_suspensions").delete().eq("user_id", userId).eq("school_id", schoolId).select("user_id, dispute_id");
  if (error) {
    res.status(disputesTableMissing(error) ? 503 : 500).json(disputesTableMissing(error) ? NOT_READY : { error: "Could not lift the suspension. Try again in a moment." });
    return;
  }
  // Someone who isn't suspended here (another school's member included): the same answer, nothing changed.
  if (data?.length) {
    invalidateCachedProfile(userId);
    void logPlatformAction({ action: "user.suspension_lifted", performedBy: req.userId, targetType: "user", targetId: userId, schoolId, metadata: { disputeId: data[0].dispute_id ?? null } });
  }
  res.json({ success: true });
});

export default router;
