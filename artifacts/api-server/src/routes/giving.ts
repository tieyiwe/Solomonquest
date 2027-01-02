import { refuseOwnAdmission, refuseOwnApplication } from "../lib/ownRecords";
import { rowIdFor } from "../lib/namedUuid";
import { must } from "../lib/must";
import { Router, type IRouter, type Response } from "express";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "../lib/supabase";
import { optionalAuth, requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { publicSchoolVisible } from "../lib/publicSchool";
import { logger } from "../lib/logger";
import { getStripe } from "../lib/stripe";
import { closeOpenCheckout } from "../lib/checkoutGuard";
import { getSchoolPaymentInfo } from "../lib/tuitionLedger";
import { loadZelleSettings, publicZelle } from "../lib/zellePayments";
import { loadRegistrationFees } from "../lib/enrollmentCharges";
import { cleanName, normalizeEmail } from "../lib/guestApplications";
import { hiddenIndex } from "../lib/deletedPrograms";
import { APP_URL } from "../lib/admissionApproval";
import type { PlanRow } from "../lib/programTuition";
import {
  GIVING_SETUP_ERROR,
  MAX_DONATION_CENTS,
  MESSAGE_MAX,
  MIN_DONATION_CENTS,
  cleanPhone,
  givingTableMissing,
  loadGivingSettings,
  minPercentFor,
  parseGivingSettings,
  validPercent,
  type GivingSettings,
} from "../lib/givingSettings";
import { connectSponsor, emailSponsorApproved, endSponsorship, mapSponsor, sponsorLocale, sponsorName, tuitionWithoutRegistration, type SponsorRow } from "../lib/sponsorship";
import { sendSponsorShareChanged } from "../lib/givingEmails";
import { confirmDonationSession, mapDonation, newReference, tellSchoolOfDonation, thankDonor, type DonationRow } from "../lib/donations";
import { requireOwnerPower, tellOwnerPowerUsed } from "../lib/ownerPowers";
import { requireConfirmedEmail } from "../lib/emailGate";
import { tellOwnerPayoutChanged } from "../lib/payoutNotice";
import { logPlatformAction } from "../lib/auditLog";
import { isLocale } from "../i18n";

/**
 * Giving: sponsoring a student and donating to a school
 * (sponsorship-donations.sql).
 *
 *   GET   /schools/:id/giving/public              public: what the school page and apply form show
 *   POST  /schools/:id/donations                  public: a gift (card checkout, Zelle or the school's own way)
 *   POST  /schools/:id/donations/confirm          public: re-check a card gift after Stripe
 *   GET   /giving/settings                        admin
 *   PUT   /giving/settings                        admin
 *   GET   /giving/sponsorships                    admin: every sponsor of the school's applications
 *   PATCH /giving/sponsorships/:applicationId     admin: confirmed with them / the agreed share
 *   POST  /giving/sponsorships/:applicationId/access  admin: let them follow the student (after approval)
 *   POST  /giving/sponsorships/:applicationId/email   admin: send their "admitted" email again
 *   POST  /giving/sponsorships/:applicationId/end     admin: end it and take back that access
 *   GET   /giving/donations                       admin
 *   PATCH /giving/donations/:id                   admin: received / not received / undo
 *
 * A sponsored application itself is submitted with POST /applications or
 * POST /guest-applications (routes/applications.ts).
 */

const router: IRouter = Router();
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function param(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function requireSchoolAdmin(req: AuthenticatedRequest, res: Response): string | null {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "You are not associated with a school" });
    return null;
  }
  return req.schoolId;
}

function fail(res: Response, err: unknown, what: string): void {
  if (givingTableMissing(err as { code?: string; message?: string })) {
    res.status(503).json(GIVING_SETUP_ERROR);
    return;
  }
  logger.error({ err: String((err as Error)?.message ?? err) }, `[giving] ${what}`);
  res.status(500).json({ error: "Something went wrong. Try again in a moment." });
}

type Method = DonationRow["method"];

/** How a gift can be paid at this school now. */
async function donationMethods(schoolId: string, s: Pick<GivingSettings, "currency" | "donationInstructions">) {
  const [payment, zelleSettings] = await Promise.all([getSchoolPaymentInfo(schoolId), loadZelleSettings(schoolId).catch(() => null)]);
  const zelle = zelleSettings && s.currency === "usd" ? publicZelle(zelleSettings) : null;
  const methods: Method[] = [...(payment.onlinePayments ? (["card"] as const) : []), ...(zelle ? (["zelle"] as const) : []), ...(s.donationInstructions ? (["other"] as const) : [])];
  return { methods, zelle };
}

async function visibleSchool(req: AuthenticatedRequest, res: Response): Promise<{ id: string; name: string; slug: string | null; applicationsOpen: boolean } | null> {
  const id = param(req.params.id);
  const { data: school } = UUID_RX.test(id)
    ? await supabaseAdmin.from("schools").select("id, name, slug, is_active, applications_open").eq("id", id).is("deleted_at", null).maybeSingle()
    : { data: null };
  if (!school) {
    res.status(404).json({ error: "School not found" });
    return null;
  }
  if (!(await publicSchoolVisible(req, res, school))) return null;
  return { id: school.id as string, name: (school.name as string | null) ?? "", slug: (school.slug as string | null) ?? null, applicationsOpen: school.applications_open === true };
}

// ─── Public ─────────────────────────────────────────────────────────────────

router.get("/schools/:id/giving/public", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const school = await visibleSchool(req, res);
  if (!school) return;
  try {
    const s = await loadGivingSettings(school.id);
    const sponsoring = s.sponsorshipEnabled && school.applicationsOpen;
    const [{ data: programs }, { data: plans }, fees, hidden, give] = await Promise.all([
      sponsoring ? supabaseAdmin.from("programs").select("id, is_active").eq("school_id", school.id) : Promise.resolve({ data: [] }),
      sponsoring ? supabaseAdmin.from("tuition_plans").select("*").eq("school_id", school.id).not("program_id", "is", null) : Promise.resolve({ data: [] }),
      sponsoring ? loadRegistrationFees(school.id) : Promise.resolve(null),
      sponsoring ? hiddenIndex().then((h) => h.programIds) : Promise.resolve(new Set<string>()),
      s.donationsEnabled ? donationMethods(school.id, s) : Promise.resolve({ methods: [] as Method[], zelle: null }),
    ]);
    const planOf = new Map(((plans ?? []) as unknown as PlanRow[]).map((p) => [p.program_id as string, p]));
    res.json({
      sponsorship: sponsoring
        ? {
            message: s.sponsorshipMessage,
            minPercent: s.minPercent,
            programs: ((programs ?? []) as { id: string; is_active: boolean | null }[])
              .filter((p) => p.is_active !== false && !hidden.has(p.id))
              .map((p) => {
                const plan = planOf.get(p.id);
                const tuition = plan && plan.amount_cents > 0 ? tuitionWithoutRegistration(plan, fees, p.id) : null;
                return { id: p.id, minPercent: minPercentFor(s, p.id), tuition };
              }),
          }
        : null,
      donations: s.donationsEnabled && give.methods.length ? { message: s.donationMessage, amounts: s.amounts, currency: s.currency, methods: give.methods } : null,
    });
  } catch (err) {
    fail(res, err, "public settings not loaded");
  }
});

router.post("/schools/:id/donations", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const school = await visibleSchool(req, res);
  if (!school) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const bad = (code: string, error: string) => void res.status(400).json({ code, error });
  const name = cleanName(b.name);
  if (!name) return bad("invalid_name", "Enter your name.");
  const email = normalizeEmail(b.email);
  if (!email) return bad("invalid_email", "Enter a valid email address.");
  const hasPhone = typeof b.phone === "string" && !!b.phone.trim();
  const phone = hasPhone ? cleanPhone(b.phone) : null;
  if (hasPhone && !phone) return bad("invalid_phone", "Enter a valid phone number, or leave it empty.");
  if (b.message !== undefined && b.message !== null && (typeof b.message !== "string" || b.message.length > MESSAGE_MAX)) return bad("invalid_message", `The message can have at most ${MESSAGE_MAX} characters.`);
  const message = typeof b.message === "string" ? b.message.trim() || null : null;
  const amount = b.amountCents;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < MIN_DONATION_CENTS || amount > MAX_DONATION_CENTS) return bad("invalid_amount", "Enter an amount from 1.00 to 100,000.00.");

  try {
    const s = await loadGivingSettings(school.id);
    const give = s.donationsEnabled ? await donationMethods(school.id, s) : { methods: [] as Method[], zelle: null };
    if (!give.methods.length) {
      res.status(s.tableMissing ? 503 : 409).json(s.tableMissing ? GIVING_SETUP_ERROR : { code: "donations_off", error: "This school isn't taking donations here right now." });
      return;
    }
    if (typeof b.method !== "string" || !(give.methods as string[]).includes(b.method)) return bad("invalid_method", "Choose how you would like to give.");
    const method = b.method as Method;

    const same = (d: DonationRow) => d.donor_email === email && d.amount_cents === amount && d.method === method;
    let id = rowIdFor(`donation:${school.id}`, b.requestId);
    let row: DonationRow | null = null;
    let before: DonationRow | null = null;
    for (let i = 0; i < 5 && !row && !before; i++) {
      const { data, error } = await supabaseAdmin
        .from("donations")
        .insert({
          id, school_id: school.id, donor_name: name, donor_email: email, donor_phone: phone, message,
          locale: isLocale(b.locale) ? b.locale : null, amount_cents: amount, currency: s.currency, method, reference: newReference(),
        })
        .select()
        .single();
      row = (data as DonationRow | null) ?? null;
      if (!error) continue;
      const there = must(await supabaseAdmin.from("donations").select("*").eq("id", id).maybeSingle()) as DonationRow | null;
      if (error.code !== "23505") {
        // Written, and only the database's answer lost: carry on with it.
        if (!there) throw error;
        row = there;
      } else if (there && same(there)) before = there; // the donor lost our answer and pressed again
      else if (there) id = randomUUID();
      // else: two gifts drew the same reference: draw again.
    }
    if (before) {
      if (method !== "card") {
        void tellSchoolOfDonation(before, "promised"); // once per gift, whoever asks
        res.status(201).json({ reference: before.reference, zelle: method === "zelle" ? give.zelle : null, instructions: method === "other" ? s.donationInstructions : null });
        return;
      }
      const sessionId = before.stripe_session_id;
      if (!sessionId) {
        res.status(409).json({ code: "in_progress", error: "This gift is being prepared. Try again in a moment." });
        return;
      }
      const acct = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", school.id).maybeSingle());
      const session = await getStripe().checkout.sessions.retrieve(sessionId, {}, { stripeAccount: acct?.stripe_connect_account_id as string });
      // The same payment page, or where paying it leads: never a second one to pay.
      res.status(201).json({ reference: before.reference, url: session.url ?? session.success_url?.replace("{CHECKOUT_SESSION_ID}", session.id) });
      return;
    }
    if (!row) throw new Error("no free reference");

    if (method === "card") {
      const { data: acct } = await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", school.id).maybeSingle();
      const back = `${APP_URL}/${school.slug ? encodeURIComponent(school.slug) : `schools/${school.id}`}/donate`;
      const meta = { type: "donation", donationId: row.id, schoolId: school.id };
      try {
        const session = await getStripe().checkout.sessions.create(
          {
            mode: "payment",
            submit_type: "donate",
            customer_email: email,
            line_items: [{ price_data: { currency: s.currency, product_data: { name: `Donation - ${school.name.slice(0, 200) || "School"}` }, unit_amount: amount }, quantity: 1 }],
            client_reference_id: row.id,
            metadata: meta,
            payment_intent_data: { metadata: meta },
            success_url: `${back}?checkout=success&session={CHECKOUT_SESSION_ID}`,
            cancel_url: `${back}?checkout=cancelled`,
          },
          { stripeAccount: acct?.stripe_connect_account_id as string }
        );
        const { error } = await supabaseAdmin.from("donations").update({ stripe_session_id: session.id }).eq("id", row.id);
        if (error) {
          // Without the session on the row its payment couldn't be recorded: don't let it be paid.
          await closeOpenCheckout(session.id, acct?.stripe_connect_account_id as string);
          throw error;
        }
        res.status(201).json({ reference: row.reference, url: session.url });
      } catch (err) {
        await supabaseAdmin.from("donations").delete().eq("id", row.id).is("stripe_payment_intent_id", null);
        logger.error({ err: String((err as Error)?.message ?? err) }, "[giving] donation checkout not started");
        res.status(502).json({ code: "card_unavailable", error: "The card payment could not be started. Try again, or give another way." });
      }
      return;
    }

    void tellSchoolOfDonation(row, "promised");
    res.status(201).json({
      reference: row.reference,
      zelle: method === "zelle" ? give.zelle : null,
      instructions: method === "other" ? s.donationInstructions : null,
    });
  } catch (err) {
    fail(res, err, "donation not stored");
  }
});

router.post("/schools/:id/donations/confirm", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const school = await visibleSchool(req, res);
  if (!school) return;
  const sessionId = (req.body as { sessionId?: unknown } | undefined)?.sessionId;
  if (typeof sessionId !== "string" || !/^cs_[A-Za-z0-9_]{8,200}$/.test(sessionId)) {
    res.status(404).json({ error: "Donation not found" });
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("donations").select("*").eq("school_id", school.id).eq("stripe_session_id", sessionId).maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(404).json({ error: "Donation not found" });
      return;
    }
    const d = data as DonationRow;
    res.json({ received: (await confirmDonationSession(d)) === "received", amountCents: d.amount_cents, currency: d.currency, reference: d.reference });
  } catch (err) {
    fail(res, err, "donation not confirmed");
  }
});

// ─── Admin: settings ────────────────────────────────────────────────────────

async function settingsView(schoolId: string) {
  const s = await loadGivingSettings(schoolId);
  const [{ data: programs }, hidden, { data: school }, give] = await Promise.all([
    supabaseAdmin.from("programs").select("id, name, is_active").eq("school_id", schoolId).order("name"),
    hiddenIndex().then((h) => h.programIds),
    supabaseAdmin.from("schools").select("applications_open, slug").eq("id", schoolId).maybeSingle(),
    donationMethods(schoolId, s),
  ]);
  return {
    available: !s.tableMissing,
    slug: (school?.slug as string | null | undefined) ?? null,
    sponsorshipEnabled: s.sponsorshipEnabled,
    minPercent: s.minPercent,
    sponsorshipMessage: s.sponsorshipMessage,
    donationsEnabled: s.donationsEnabled,
    donationMessage: s.donationMessage,
    donationInstructions: s.donationInstructions,
    amounts: s.amounts,
    currency: s.currency,
    methods: give.methods,
    applicationsOpen: school?.applications_open === true,
    programs: (programs ?? [])
      .filter((p) => !hidden.has(p.id as string))
      .map((p) => ({ id: p.id, name: p.name, isActive: p.is_active !== false, minPercent: s.programMinimums.get(p.id as string) ?? null })),
  };
}

router.get("/giving/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  try {
    res.json(await settingsView(schoolId));
  } catch (err) {
    fail(res, err, "settings not loaded");
  }
});

router.put("/giving/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const parsed = parseGivingSettings(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error, field: parsed.field });
    return;
  }
  try {
    const before = await loadGivingSettings(schoolId);
    if (before.tableMissing) {
      res.status(503).json(GIVING_SETUP_ERROR);
      return;
    }
    // The sponsorship part is the owner's, and the admins they allow. Any
    // admin may still save the donation part.
    const wanted = new Map(parsed.programMinimums.map((p) => [p.programId, p.minPercent]));
    const sponsorshipChanged =
      parsed.row.sponsorship_enabled !== before.sponsorshipEnabled ||
      parsed.row.sponsor_min_percent !== before.minPercent ||
      parsed.row.sponsorship_message !== before.sponsorshipMessage ||
      wanted.size !== before.programMinimums.size ||
      Array.from(wanted).some(([id, min]) => before.programMinimums.get(id) !== min);
    if (sponsorshipChanged && !(await requireOwnerPower(req, res, schoolId, "admission_payments"))) return;
    // How donors are told to give is where the money goes: the same rule as
    // the payment instructions families see (tuition-ledger.ts).
    const instructionsChanged = ((parsed.row.donation_instructions as string | null) ?? null) !== (before.donationInstructions || null);
    if (instructionsChanged && !((await requireOwnerPower(req, res, schoolId, "payouts")) && (await requireConfirmedEmail(req, res)))) return;
    // Only this school's own programs.
    const { data: programs } = await supabaseAdmin.from("programs").select("id").eq("school_id", schoolId);
    const mine = new Set((programs ?? []).map((p) => p.id as string));
    if (parsed.programMinimums.some((p) => !mine.has(p.programId))) {
      res.status(400).json({ error: "One of the programs isn't in your school", field: "programMinimums" });
      return;
    }
    if (parsed.row.donations_enabled === true) {
      const { methods } = await donationMethods(schoolId, { currency: parsed.row.donation_currency as string, donationInstructions: parsed.row.donation_instructions as string | null });
      if (!methods.length) {
        res.status(409).json({ code: "no_way_to_give", field: "donationInstructions", error: "Donors need a way to give. Connect Stripe or turn on Zelle in Accounting > Settings, or write how to give another way." });
        return;
      }
    }
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from("school_giving_settings")
      .upsert({ school_id: schoolId, ...parsed.row, updated_by: req.userId ?? null, updated_at: now }, { onConflict: "school_id" });
    if (error) throw error;
    if (instructionsChanged) {
      void logPlatformAction({ action: "donation_instructions_updated", performedBy: req.userId, targetType: "school", targetId: schoolId });
      tellOwnerPayoutChanged({ schoolId, actorId: req.userId, kind: "donations" });
    }
    const keep = Array.from(new Map(parsed.programMinimums.map((p) => [p.programId, p])).values()).sort((a, b) => (a.programId < b.programId ? -1 : 1));
    if (keep.length) {
      const { error: e } = await supabaseAdmin
        .from("program_sponsor_minimums")
        .upsert(keep.map((p) => ({ program_id: p.programId, school_id: schoolId, min_percent: p.minPercent, updated_at: now })), { onConflict: "program_id" });
      if (e) throw e;
    }
    const { data: have, error: haveError } = await supabaseAdmin.from("program_sponsor_minimums").select("program_id").eq("school_id", schoolId);
    if (haveError) throw haveError;
    const gone = (have ?? []).map((r) => r.program_id as string).filter((id) => !keep.some((p) => p.programId === id));
    if (gone.length) {
      const { error: e } = await supabaseAdmin.from("program_sponsor_minimums").delete().eq("school_id", schoolId).in("program_id", gone);
      if (e) throw e;
    }
    if (sponsorshipChanged) tellOwnerPowerUsed({ schoolId, actorId: req.userId, kind: "admission_payments" });
    res.json(await settingsView(schoolId));
  } catch (err) {
    fail(res, err, "settings not saved");
  }
});

// ─── Admin: sponsorships ────────────────────────────────────────────────────

/** The sponsor of one of this school's applications, with the application; answers 404 itself. */
async function loadForAdmin(req: AuthenticatedRequest, res: Response): Promise<{ s: SponsorRow; app: Record<string, unknown> } | null> {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return null;
  const id = param(req.params.applicationId);
  const { data: s, error } = UUID_RX.test(id)
    ? await supabaseAdmin.from("application_sponsors").select("*").eq("application_id", id).eq("school_id", schoolId).maybeSingle()
    : { data: null, error: null };
  if (error) {
    fail(res, error, "sponsor not loaded");
    return null;
  }
  const { data: app } = s ? await supabaseAdmin.from("student_applications").select("*").eq("id", id).eq("school_id", schoolId).maybeSingle() : { data: null };
  if (!s || !app) {
    res.status(404).json({ error: "Sponsorship not found" });
    return null;
  }
  return { s: s as SponsorRow, app: app as Record<string, unknown> };
}

const studentNameOf = (app: Record<string, unknown>) => [app.applicant_first_name, app.applicant_last_name].filter(Boolean).join(" ");

router.get("/giving/sponsorships", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  try {
    const { data, error } = await supabaseAdmin.from("application_sponsors").select("*").eq("school_id", schoolId).order("created_at", { ascending: false });
    if (error) {
      if (givingTableMissing(error)) {
        res.json({ sponsorships: [] });
        return;
      }
      throw error;
    }
    const rows = (data ?? []) as SponsorRow[];
    const apps = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < rows.length; i += 100) {
      const { data: part, error: e } = await supabaseAdmin
        .from("student_applications")
        .select("id, status, applicant_id, applicant_first_name, applicant_last_name, applicant_email, program_id")
        .eq("school_id", schoolId)
        .in("id", rows.slice(i, i + 100).map((r) => r.application_id));
      if (e) throw e;
      for (const a of part ?? []) apps.set(a.id as string, a);
    }
    const { data: programs } = await supabaseAdmin.from("programs").select("id, name").eq("school_id", schoolId);
    const programName = new Map((programs ?? []).map((p) => [p.id as string, p.name as string]));
    res.json({
      sponsorships: rows.flatMap((s) => {
        const a = apps.get(s.application_id);
        return a
          ? [{ ...mapSponsor(s), status: a.status, studentId: a.applicant_id ?? null, studentName: studentNameOf(a), studentEmail: a.applicant_email, programName: programName.get(a.program_id as string) ?? null }]
          : [];
      }),
    });
  } catch (err) {
    fail(res, err, "sponsorships not loaded");
  }
});

/**
 * An admin's own sponsorship, as the sponsor or as the student: what they
 * promised to pay, whether the school confirmed it, the access to the student
 * (which makes them a parent here) and its end are for another admin, or the owner.
 * So is somebody else's sponsorship of their own child.
 */
async function refuseOwnSponsorship(req: AuthenticatedRequest, res: Response, s: SponsorRow, app: Record<string, unknown>): Promise<boolean> {
  return (await refuseOwnApplication(req, res, app)) || (await refuseOwnApplication(req, res, { applicant_id: s.sponsor_id, applicant_email: s.email })) || (await refuseOwnAdmission(req, res, app));
}

router.patch("/giving/sponsorships/:applicationId", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadForAdmin(req, res);
  if (!loaded || (await refuseOwnSponsorship(req, res, loaded.s, loaded.app))) return;
  const { s, app } = loaded;
  const b = (req.body ?? {}) as { contacted?: unknown; percent?: unknown };
  if (s.ended_at) {
    res.status(409).json({ code: "sponsorship_ended", error: "This sponsorship has ended." });
    return;
  }
  const patch: Record<string, unknown> = {};
  if (b.contacted !== undefined) {
    if (typeof b.contacted !== "boolean") {
      res.status(400).json({ error: "contacted must be true or false" });
      return;
    }
    if (b.contacted !== !!s.contacted_at) Object.assign(patch, { contacted_at: b.contacted ? new Date().toISOString() : null, contacted_by: b.contacted ? req.userId ?? null : null });
  }
  if (b.percent !== undefined) {
    if (!validPercent(b.percent)) {
      res.status(400).json({ error: "Choose a share from 5% to 100%, in steps of 5" });
      return;
    }
    if (b.percent !== s.percent) patch.percent = b.percent;
  }
  if (!Object.keys(patch).length) {
    res.json(mapSponsor(s));
    return;
  }
  const { data, error } = await supabaseAdmin
    .from("application_sponsors")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", s.id)
    .is("ended_at", null)
    .select()
    .maybeSingle();
  if (error) return fail(res, error, "sponsor not saved");
  if (!data) {
    res.status(409).json({ code: "sponsorship_ended", error: "This sponsorship has ended." });
    return;
  }
  const saved = data as SponsorRow;
  // The share is what they agreed to pay: they are told when it changes.
  if (patch.percent !== undefined) {
    void (async () => {
      const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", s.school_id).maybeSingle();
      await sendSponsorShareChanged({ to: saved.email, sponsorName: sponsorName(saved), studentName: studentNameOf(app), schoolName: (school?.name as string | undefined) ?? "", percent: saved.percent, locale: await sponsorLocale(saved) });
    })().catch((err) => logger.warn({ err: String((err as Error)?.message ?? err) }, "[giving] share email not sent"));
  }
  res.json(mapSponsor(saved));
});

/** After approval only: before it there is no student account to follow. */
function approvedOrRefuse(res: Response, s: SponsorRow, app: Record<string, unknown>): boolean {
  if (s.ended_at) {
    res.status(409).json({ code: "sponsorship_ended", error: "This sponsorship has ended." });
    return false;
  }
  if (app.status !== "approved" || !app.applicant_id) {
    res.status(409).json({ code: "not_approved", error: "Approve the application first." });
    return false;
  }
  return true;
}

router.post("/giving/sponsorships/:applicationId/access", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadForAdmin(req, res);
  if (!loaded || (await refuseOwnSponsorship(req, res, loaded.s, loaded.app)) || !approvedOrRefuse(res, loaded.s, loaded.app)) return;
  try {
    res.json(mapSponsor(await connectSponsor(loaded.s, loaded.app.applicant_id as string, { allowAccess: true })));
  } catch (err) {
    fail(res, err, "sponsor access not given");
  }
});

router.post("/giving/sponsorships/:applicationId/email", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadForAdmin(req, res);
  if (!loaded || !approvedOrRefuse(res, loaded.s, loaded.app)) return;
  const { app } = loaded;
  let s = loaded.s;
  try {
    // The account may never have been made (it failed at approval): made now, without access to the student.
    if (!s.sponsor_id) s = await connectSponsor(s, app.applicant_id as string, { allowAccess: false });
  } catch (err) {
    return fail(res, err, "sponsor account not made");
  }
  try {
    await emailSponsorApproved(app, s, studentNameOf(app));
    res.json({ sent: true });
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[giving] sponsor email not sent");
    res.status(502).json({ code: "email_unavailable", error: "The email could not be sent. Try again later." });
  }
});

router.post("/giving/sponsorships/:applicationId/end", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadForAdmin(req, res);
  if (!loaded || (await refuseOwnSponsorship(req, res, loaded.s, loaded.app)) || !approvedOrRefuse(res, loaded.s, loaded.app)) return;
  try {
    const ended = await endSponsorship(loaded.s, req.userId ?? null);
    if (!ended) {
      res.status(409).json({ code: "sponsorship_ended", error: "This sponsorship has ended." });
      return;
    }
    res.json(mapSponsor(ended));
  } catch (err) {
    fail(res, err, "sponsorship not ended");
  }
});

// ─── Admin: donations ───────────────────────────────────────────────────────

router.get("/giving/donations", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const { data, error } = await supabaseAdmin.from("donations").select("*").eq("school_id", schoolId).order("created_at", { ascending: false });
  if (error) {
    if (givingTableMissing(error)) res.json({ donations: [] });
    else fail(res, error, "donations not loaded");
    return;
  }
  // A card checkout that was opened and never paid isn't a gift.
  res.json({ donations: ((data ?? []) as DonationRow[]).filter((d) => !(d.method === "card" && d.status === "pending")).map(mapDonation) });
});

router.patch("/giving/donations/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const id = param(req.params.id);
  const b = (req.body ?? {}) as { status?: unknown; amountCents?: unknown };
  if (b.status !== "received" && b.status !== "cancelled" && b.status !== "pending") {
    res.status(400).json({ error: "status must be received, cancelled or pending" });
    return;
  }
  const amount = b.amountCents;
  if (amount !== undefined && (b.status !== "received" || typeof amount !== "number" || !Number.isInteger(amount) || amount < MIN_DONATION_CENTS || amount > MAX_DONATION_CENTS)) {
    res.status(400).json({ error: "Enter an amount from 1.00 to 100,000.00." });
    return;
  }
  const { data: found, error: findError } = UUID_RX.test(id)
    ? await supabaseAdmin.from("donations").select("*").eq("id", id).eq("school_id", schoolId).maybeSingle()
    : { data: null, error: null };
  if (findError) return fail(res, findError, "donation not loaded");
  const d = found as DonationRow | null;
  if (!d) {
    res.status(404).json({ error: "Donation not found" });
    return;
  }
  // Their own gift: that it arrived is for another admin to say, or the owner.
  if (await refuseOwnApplication(req, res, { applicant_email: d.donor_email })) return;
  if (d.method === "card") {
    res.status(409).json({ code: "card_donation", error: "Stripe confirms card donations. To give one back, refund it in Stripe." });
    return;
  }
  if (d.status === b.status) {
    // Marked received by a try whose answer never came: the donor is still to be thanked.
    if (d.status === "received" && !d.thanked_at) void thankDonor(d);
    res.json(mapDonation(d));
    return;
  }
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from("donations")
    .update({
      status: b.status,
      received_at: b.status === "received" ? now : null,
      confirmed_by: b.status === "received" ? req.userId ?? null : null,
      ...(amount !== undefined ? { amount_cents: amount } : {}),
      updated_at: now,
    })
    .eq("id", d.id)
    .eq("status", d.status)
    .select()
    .maybeSingle();
  if (error) return fail(res, error, "donation not saved");
  if (!data) {
    res.status(409).json({ error: "This donation changed while you were working on it. Refresh and try again." });
    return;
  }
  const saved = data as DonationRow;
  const thanked = b.status === "received" && !saved.thanked_at ? await thankDonor(saved) : false;
  res.json({ ...mapDonation(saved), ...(thanked ? { thankedAt: now } : {}), thanked });
});

export default router;
