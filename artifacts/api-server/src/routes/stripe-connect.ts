import { appUrl } from "../lib/appUrl";
import { saveStripeAccountState } from "../lib/stripeAccountState";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { must } from "../lib/must";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireOwnerPower } from "../lib/ownerPowers";
import { tellOwnerPayoutChanged } from "../lib/payoutNotice";
import {
  isStripeConfigured,
  createConnectAccount,
  createConnectOnboardingLink,
  createConnectLoginLink,
  getConnectAccountStatus,
} from "../lib/stripe";
import { logger } from "../lib/logger";
import { isViewOnly } from "../lib/viewSession";
import { inTurn } from "../lib/checkoutGuard";
import { requireConfirmedEmail } from "../lib/emailGate";

const router: IRouter = Router();

function canManageConnect(req: AuthenticatedRequest, schoolId: string): boolean {
  if (req.userRole === "super_admin") return true;
  return req.userRole === "admin" && req.schoolId === schoolId;
}

// GET /schools/:id/stripe/status — current Connect status for a school.
// Re-checks live with Stripe (not just the cached DB status) so the admin
// always sees the true current state, and refreshes the cache while here.
router.get("/schools/:id/stripe/status", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!canManageConnect(req, id)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { data: school, error } = await supabaseAdmin
    .from("schools")
    .select("stripe_connect_account_id, stripe_connect_status, stripe_connect_details_submitted, stripe_connect_charges_enabled")
    .eq("id", id)
    .single();

  if (error || !school) {
    res.status(404).json({ error: "School not found" });
    return;
  }

  // platformReady: whether card payments exist on this platform at all (the
  // platform's Stripe key). Until then the school's card option is "coming soon".
  if (!school.stripe_connect_account_id) {
    res.json({ status: "not_connected", detailsSubmitted: false, chargesEnabled: false, platformReady: isStripeConfigured() });
    return;
  }

  if (!isStripeConfigured()) {
    res.json({
      platformReady: false,
      status: school.stripe_connect_status,
      detailsSubmitted: school.stripe_connect_details_submitted,
      chargesEnabled: school.stripe_connect_charges_enabled,
    });
    return;
  }

  try {
    const live = await getConnectAccountStatus(school.stripe_connect_account_id as string);
    // A read-only "View school" tab shows the live status without storing it.
    if (!isViewOnly(req)) {
      await supabaseAdmin
        .from("schools")
        .update({
          stripe_connect_status: live.status,
          stripe_connect_details_submitted: live.detailsSubmitted,
          stripe_connect_charges_enabled: live.chargesEnabled,
        })
        .eq("id", id);
    }
    res.json({ ...live, platformReady: true });
  } catch (err) {
    // Stripe says this platform may no longer use the account (the school
    // disconnected it in its Stripe settings, or the account is gone): card
    // payments are off, and the pay pages stop offering them. The cached
    // "connected" used to be shown for good.
    const e = err as { statusCode?: number; code?: string };
    if (e?.statusCode === 403 || e?.statusCode === 404 || e?.code === "account_invalid" || e?.code === "resource_missing") {
      if (!isViewOnly(req)) {
        await saveStripeAccountState({ schoolId: id }, { status: "restricted", detailsSubmitted: false, chargesEnabled: false }).catch((e2) => logger.warn({ err: e2 }, "[stripe-connect] couldn't store the account's state"));
      }
      res.json({ status: "restricted", detailsSubmitted: false, chargesEnabled: false, platformReady: true, disconnected: true });
      return;
    }
    logger.warn({ err }, "[stripe-connect] Failed to refresh live account status, returning cached");
    res.json({
      platformReady: true,
      status: school.stripe_connect_status,
      detailsSubmitted: school.stripe_connect_details_submitted,
      chargesEnabled: school.stripe_connect_charges_enabled,
    });
  }
});

// POST /schools/:id/stripe/connect — start (or resume) onboarding. Creates
// the Connect account on first call; every call returns a fresh onboarding
// link since Stripe's account links expire quickly.
router.post("/schools/:id/stripe/connect", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!canManageConnect(req, id)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  // The account the school is paid into is the owner's (or an admin they allow).
  if (!(await requireOwnerPower(req, res, id, "payouts"))) return;
  // Payout details: only once the person confirmed their email (lib/emailGate.ts).
  if (!(await requireConfirmedEmail(req, res))) return;

  if (!isStripeConfigured()) {
    res.status(503).json({ error: "Stripe isn't connected on this platform yet. Contact the platform administrator." });
    return;
  }

  const { data: school, error } = await supabaseAdmin
    .from("schools")
    .select("id, name, stripe_connect_account_id")
    .eq("id", id)
    .single();

  if (error || !school) {
    res.status(404).json({ error: "School not found" });
    return;
  }

  try {
    // One Stripe account per school. A double click (or two admins) used to
    // create one account each, the last one overwriting the first, so the
    // account someone was onboarding stopped being the school's. Requests for
    // the same school run one after the other here, and the account is only
    // stored where none is yet (across server instances too).
    const accountId = await inTurn(`stripe-connect:${id}`, async () => {
      const fresh = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", id).maybeSingle());
      const existing = (fresh?.stripe_connect_account_id as string | null | undefined) ?? null;
      if (existing) return existing;
      // The Stripe account is the school's: from School assist it is opened
      // with the owner's email, never the platform administrator's.
      let contactId = req.userId ?? "";
      if (req.assistSession) {
        const s = must(await supabaseAdmin.from("schools").select("owner_id").eq("id", id).maybeSingle());
        contactId = (s?.owner_id as string | null | undefined) ?? "";
      }
      const { data: owner } = contactId ? await supabaseAdmin.from("profiles").select("email").eq("id", contactId).maybeSingle() : { data: null };
      const created = await createConnectAccount(school.name as string, (owner?.email as string | null | undefined) ?? null);
      const { data: stored } = await supabaseAdmin
        .from("schools")
        .update({ stripe_connect_account_id: created, stripe_connect_status: "pending" })
        .eq("id", id)
        .is("stripe_connect_account_id", null)
        .select("stripe_connect_account_id")
        .maybeSingle();
      if (stored) {
        // A new account to be paid into, started by someone other than the owner: the owner is told.
        tellOwnerPayoutChanged({ schoolId: id, actorId: req.userId, kind: "stripe" });
        return created;
      }
      // Another server stored one first: use the school's, leave this one unused.
      logger.warn({ schoolId: id, unused: created }, "[stripe-connect] a second Stripe account was created at the same moment; keeping the school's");
      const winner = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", id).maybeSingle());
      return (winner?.stripe_connect_account_id as string | null | undefined) ?? created;
    });

    const site = appUrl();
    // Card payments are set up with the other payment options (Accounting > Settings).
    const returnUrl = `${site}/dashboard/admin/accounting?tab=settings&stripe_connect=return`;
    const refreshUrl = `${site}/dashboard/admin/accounting?tab=settings&stripe_connect=refresh`;
    const url = await createConnectOnboardingLink(accountId, refreshUrl, returnUrl);

    res.json({ url });
  } catch (err: any) {
    logger.error({ err }, "[stripe-connect] Failed to start onboarding");
    res.status(500).json({ error: err?.message ?? "Failed to start Stripe onboarding" });
  }
});

// POST /schools/:id/stripe/dashboard-link — a login link into the school's
// own Stripe dashboard (only works once onboarding is complete).
router.post("/schools/:id/stripe/dashboard-link", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!canManageConnect(req, id)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  // The account the school is paid into is the owner's (or an admin they allow).
  if (!(await requireOwnerPower(req, res, id, "payouts"))) return;
  // The Stripe dashboard is where the bank account and payout details are changed.
  if (!(await requireConfirmedEmail(req, res))) return;
  if (!isStripeConfigured()) {
    res.status(503).json({ error: "Stripe isn't connected on this platform yet." });
    return;
  }

  const { data: school } = await supabaseAdmin
    .from("schools")
    .select("stripe_connect_account_id")
    .eq("id", id)
    .single();

  if (!school?.stripe_connect_account_id) {
    res.status(400).json({ error: "This school hasn't connected a Stripe account yet." });
    return;
  }

  try {
    const url = await createConnectLoginLink(school.stripe_connect_account_id as string);
    res.json({ url });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to create dashboard link" });
  }
});

export default router;
