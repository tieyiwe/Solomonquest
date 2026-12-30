import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must } from "./must";
import { notifyUsers } from "./notifications";
import { msg } from "../i18n";
import { callerHasSchoolRole } from "./tenant";
import type { AuthenticatedRequest } from "../middlewares/auth";

/**
 * THE OWNER'S POWERS (owner-powers.sql)
 * =====================================
 * Four things are the school OWNER's, not every admin's:
 *   payouts      where the school's money goes (Zelle recipient, Stripe
 *                account, payment instructions)
 *   web_address  the school's web address (slug) and its own domain
 *   deletion     asking for the school to be deleted
 *   admission_payments  what applicants and sponsors pay to complete an
 *                admission, and the sponsorship settings
 * The owner can allow each one, separately, to another admin of the school
 * (school_owner_power_grants). Nobody has one by default.
 *
 * ONE check, used by every route that does any of these:
 *   requireOwnerPower(req, res, schoolId, power)
 * Who passes:
 *   - the super admin, also in School assist (in the school they assist only);
 *   - the school's owner, working in that school as its admin;
 *   - an admin working in that school who holds the grant for THAT power.
 * Who never does: anyone in a "View school (read only)" tab or helping
 * someone in a help session, a platform
 * supervisor (their own permission rules apply on their own routes), an admin
 * of another school, a school with no owner (super admin only).
 * The grant and the owner are read from the database on every call: a
 * revoke, a demotion or a new owner counts on the very next request.
 */

export const OWNER_POWERS = ["payouts", "web_address", "deletion", "admission_payments"] as const;
export type OwnerPower = (typeof OWNER_POWERS)[number];

export function isOwnerPower(v: unknown): v is OwnerPower {
  return typeof v === "string" && (OWNER_POWERS as readonly string[]).includes(v);
}

export const OWNER_POWER_CODE = "owner_power_required";

export function isMissingGrantsTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || (/school_owner_power_grants/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? ""));
}

/** The powers `userId` has been granted in `schoolId` (not counting ownership). Throws when the lookup fails. */
export async function grantedPowers(userId: string, schoolId: string): Promise<OwnerPower[]> {
  const { data, error } = await supabaseAdmin.from("school_owner_power_grants").select("power").eq("school_id", schoolId).eq("user_id", userId);
  if (error) {
    // owner-powers.sql not run yet: nobody has been granted anything.
    if (isMissingGrantsTable(error)) return [];
    throw new Error(error.message);
  }
  return ((data ?? []) as { power: string }[]).map((r) => r.power).filter(isOwnerPower);
}

/**
 * Which of them the caller may use in `schoolId` right now.
 * `owner` is true for the school's owner (and the super admin): they may
 * also grant and revoke. Throws when a lookup fails.
 */
export async function callerOwnerPowers(req: AuthenticatedRequest, schoolId: string | null | undefined): Promise<{ owner: boolean; powers: Record<OwnerPower, boolean> }> {
  const powersWhere = (has: (p: OwnerPower) => boolean) => Object.fromEntries(OWNER_POWERS.map((p) => [p, has(p)])) as Record<OwnerPower, boolean>;
  const none = powersWhere(() => false);
  const all = powersWhere(() => true);
  // Nor a helper in the owner's account (lib/helpSessions.ts): these are the owner's own to use.
  if (!schoolId || !req.userId || req.viewSession || req.helpSession) return { owner: false, powers: none };
  if (req.userRole === "super_admin" || (req.assistSession && req.schoolId === schoolId)) return { owner: true, powers: all };
  if (!callerHasSchoolRole(req, schoolId, ["admin"], { superAdmin: false })) return { owner: false, powers: none };
  const { data: school, error } = await supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle();
  if (error) throw new Error(error.message);
  // A school with no owner: nobody in it holds these (super admin only).
  if (!school?.owner_id) return { owner: false, powers: none };
  if (school.owner_id === req.userId) return { owner: true, powers: all };
  const granted = await grantedPowers(req.userId, schoolId);
  return { owner: false, powers: powersWhere((p) => granted.includes(p)) };
}

/**
 * The shared check. Answers the request itself (403 `owner_power_required`,
 * or 503 when it couldn't tell) and returns false.
 */
export async function requireOwnerPower(req: AuthenticatedRequest, res: Response, schoolId: string | null | undefined, power: OwnerPower): Promise<boolean> {
  let ok: boolean;
  try {
    ok = (await callerOwnerPowers(req, schoolId)).powers[power];
  } catch (err) {
    logger.error({ err: (err as Error)?.message, schoolId, power }, "[owner-powers] lookup failed");
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return false;
  }
  if (ok) return true;
  res.status(403).json({ error: "Only the school owner, or an admin they allow, can change this.", code: OWNER_POWER_CODE, power });
  return false;
}

/**
 * A grantee (not the owner) used one of the powers: the owner is told at
 * once, in the app and by e-mail whatever their notification choices.
 * Payouts have their own, more detailed notice (lib/payoutNotice.ts).
 * Never throws: the change itself has already been saved.
 */
export function tellOwnerPowerUsed(opts: { schoolId: string; actorId: string | null | undefined; kind: "web_address" | "custom_domain" | "custom_domain_removed" | "deletion" | "admission_payments"; detail?: string | null }): void {
  void (async () => {
    const school = await again(async () => must(await supabaseAdmin.from("schools").select("name, owner_id").eq("id", opts.schoolId).maybeSingle()));
    const ownerId = (school?.owner_id as string | null | undefined) ?? null;
    if (!ownerId || ownerId === opts.actorId) return;
    const { data: actor } = opts.actorId
      ? await supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", opts.actorId).maybeSingle()
      : { data: null };
    const name = [actor?.first_name, actor?.last_name].filter(Boolean).join(" ") || (actor?.email as string | null | undefined) || "—";
    const schoolName = (school?.name as string | null | undefined) ?? "";
    await notifyUsers({
      userIds: [ownerId],
      type: opts.kind === "deletion" ? "school_deletion_requested_by_admin" : opts.kind === "admission_payments" ? "admission_payment_rules_changed" : "school_web_address_changed",
      category: "platform",
      transactional: true,
      title: msg(opts.kind === "deletion" ? "notifications.owner_power_used.title_deletion" : opts.kind === "admission_payments" ? "notifications.owner_power_used.title_admission_payments" : "notifications.owner_power_used.title_web_address", { school: schoolName }),
      body: msg(`notifications.owner_power_used.body_${opts.kind}`, { name, school: schoolName, detail: opts.detail ?? "" }),
      link: opts.kind === "deletion" ? "/dashboard/admin/danger-zone" : opts.kind === "admission_payments" ? "/dashboard/admin/tuition" : "/dashboard/admin/branding",
      schoolId: opts.schoolId,
      about: [opts.actorId],
      metadata: { kind: opts.kind, changedBy: opts.actorId ?? null },
    });
  })().catch((err) => logger.error({ err: (err as Error)?.message }, "[owner-powers] owner notice failed"));
}
