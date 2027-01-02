import { missingTimeZone, readTimeZone } from "../lib/schoolDay";
import { Router, type IRouter, type Response } from "express";
import { controls, newSchoolFeatures } from "../lib/platformControls";
import { schoolLimit } from "../lib/platformLimits";
import { must } from "../lib/must";
import { namedUuid } from "../lib/namedUuid";
import { likeExact } from "../lib/like";
import { supabaseAdmin } from "../lib/supabase";
import { isReservedSlug, slugOfAnother } from "../lib/reservedSlugs";
import { logger } from "../lib/logger";
import { invalidateCachedProfile } from "../lib/profileCache";
import { setActiveSchool, upsertMembership } from "../lib/memberships";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { notifyUsers } from "../lib/notifications";
import { msg } from "../i18n";
import { requesterKey } from "../lib/guestApplications";
import {
  ACCOUNT_CODE_SETUP_ERROR,
  CODE_TTL_MINUTES,
  RESEND_SECONDS,
  claimAccountCode,
  hasAccountEmailCodes,
  isAccountVerified,
  markAccountVerified,
  sendAccountCode,
  signInEmailOf,
} from "../lib/accountEmail";
import { logPlatformAction } from "../lib/auditLog";
import { platformStaffWith, requirePlatformPermission } from "../lib/platformPermissions";

const router: IRouter = Router();

function mapRequest(r: Record<string, unknown>) {
  return {
    id: r.id,
    requesterId: r.requester_id,
    requesterName: r.requester_name,
    requesterEmail: r.requester_email,
    requesterPhone: r.requester_phone,
    suggestedSchoolName: r.suggested_school_name,
    reason: r.reason,
    status: r.status,
    reviewedBy: r.reviewed_by,
    reviewedAt: r.reviewed_at,
    reviewNotes: r.review_notes,
    schoolId: r.school_id,
    requestedSlug: r.requested_slug ?? null,
    country: r.country ?? null,
    website: r.website ?? null,
    expectedStudents: r.expected_students ?? null,
    defaultLocale: r.default_locale ?? null,
    // The requester confirmed their sign-in email with a code (school-request-email-codes.sql).
    emailVerifiedAt: r.email_verified_at ?? null,
    createdAt: r.created_at,
  };
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
const LOCALES = ["en", "pt", "fr", "es", "sw"];

/** "Lincoln Academy!" -> "lincoln-academy" */
export function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "")
      .slice(0, 50)
      .replace(/-+$/g, "") || "school"
  );
}

/** Why a web address can't be used, or null if it's free. A permanently deleted school's address is free again. */
async function slugProblem(slug: string): Promise<"invalid" | "reserved" | "taken" | null> {
  if (!SLUG_RE.test(slug)) return "invalid";
  if (isReservedSlug(slug)) return "reserved";
  const data = must(await supabaseAdmin.from("schools").select("id").eq("slug", slug).maybeSingle());
  return data || (await slugOfAnother(slug)) ? "taken" : null;
}

async function nameTaken(name: string): Promise<boolean> {
  const data = must(await supabaseAdmin.from("schools").select("id").ilike("name", likeExact(name)).limit(1));
  return (data ?? []).length > 0;
}

/** Platform Settings: no new schools for now, or this person owns as many as one may. Requests already sent can still be approved. */
async function refuseNewSchool(userId: string, res: Response): Promise<boolean> {
  if (!(await controls()).allowSchoolRegistration) {
    res.status(403).json({ code: "registration_closed", error: "New schools can't be requested at the moment." });
    return true;
  }
  const full = await schoolLimit(userId);
  if (full) res.status(full.status).json(full.body);
  return !!full;
}

const SLUG_ERRORS = {
  invalid: "The web address can only use lowercase letters, numbers and hyphens (2 to 50 characters).",
  reserved: "That web address is reserved by the platform. Please choose another.",
  taken: "That web address is already used by another school. Please choose another.",
} as const;

// POST /school-requests — a signed-in, school-less user asks to have a
// school created for them. Replaces instant self-serve creation: a super
// admin now has to approve first (and, once payment plans exist, the
// requester picks a plan at approval time instead of a school appearing
// immediately).
// ─── Confirming the requester's email (lib/accountEmail.ts) ─────────────────
// The same 6-digit codes as applying without an account: same length, expiry
// and tries, the per-address-and-requester limits, sent to the account's
// SIGN-IN email, usable once and only by that account.

// POST /school-requests/send-code { suggestedSchoolName?, locale? }: emails a
// code to the signed-in account's sign-in email. "Resend code" calls it again.
router.post("/school-requests/send-code", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const body = (req.body ?? {}) as { suggestedSchoolName?: unknown; locale?: unknown };
    const me = must(await supabaseAdmin.from("profiles").select("role").eq("id", req.userId).maybeSingle());
    if (me?.role === "super_admin" || me?.role === "platform_supervisor") {
      res.status(400).json({ error: "Platform admins create schools directly from the platform console." });
      return;
    }
    const pending = must(await supabaseAdmin
      .from("school_creation_requests")
      .select("id")
      .eq("requester_id", req.userId)
      .eq("status", "pending")
      .maybeSingle());
    if (pending) {
      res.status(409).json({ error: "You already have a pending school request." });
      return;
    }
    if (await refuseNewSchool(req.userId!, res)) return;
    const schoolName = typeof body.suggestedSchoolName === "string" ? body.suggestedSchoolName.trim().slice(0, 120) : "";
    const sent = await sendAccountCode(req.userId!, requesterKey(req.ip), { kind: "school", schoolName, locale: body.locale });
    if (!sent.ok) {
      if (sent.refusal.retryAfter) res.setHeader("Retry-After", String(sent.refusal.retryAfter));
      res.status(sent.refusal.status).json(sent.refusal.body);
      return;
    }
    res.json({ sent: true, email: sent.email, expiresInMinutes: CODE_TTL_MINUTES, resendAfterSeconds: RESEND_SECONDS });
  } catch (err) {
    logger.error({ err }, "Failed to send a school request code");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/school-requests", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const body = (req.body ?? {}) as {
      name?: unknown;
      phone?: unknown;
      suggestedSchoolName?: unknown;
      reason?: unknown;
      requestedSlug?: unknown;
      country?: unknown;
      website?: unknown;
      expectedStudents?: unknown;
      defaultLocale?: unknown;
      timeZone?: unknown;
    };
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    const name = text(body.name, 120);
    const phone = text(body.phone, 40);
    const suggestedSchoolName = text(body.suggestedSchoolName, 120);
    const reason = text(body.reason, 2000);
    const country = text(body.country, 80);
    const website = text(body.website, 200);
    const requestedSlug = text(body.requestedSlug, 60).toLowerCase();
    const defaultLocale = typeof body.defaultLocale === "string" && LOCALES.includes(body.defaultLocale) ? body.defaultLocale : null;
    const expectedRaw = body.expectedStudents;
    const expectedStudents =
      expectedRaw === undefined || expectedRaw === null || expectedRaw === ""
        ? null
        : Number.isInteger(Number(expectedRaw)) && Number(expectedRaw) >= 0 && Number(expectedRaw) <= 1_000_000
          ? Number(expectedRaw)
          : NaN;

    if (!name || suggestedSchoolName.length < 2) {
      res.status(400).json({ error: "Your name and a suggested school name are required." });
      return;
    }
    if (Number.isNaN(expectedStudents)) {
      res.status(400).json({ error: "Expected number of students must be a whole number." });
      return;
    }
    if (website && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(website)) {
      res.status(400).json({ error: "The website must be a full address starting with https://" });
      return;
    }
    if (requestedSlug) {
      const problem = await slugProblem(requestedSlug);
      if (problem) {
        res.status(problem === "taken" ? 409 : 400).json({ error: SLUG_ERRORS[problem], field: "requestedSlug", reason: problem });
        return;
      }
    }
    if (await nameTaken(suggestedSchoolName)) {
      res.status(409).json({ error: "A school with this name already exists. Please choose a different name.", field: "suggestedSchoolName" });
      return;
    }

    const { data: requesterProfile } = await supabaseAdmin
      .from("profiles")
      .select("email, school_id, role")
      .eq("id", req.userId)
      .single();

    // requester_email is required: fall back to the sign-in email for an
    // account whose profile has none yet.
    let requesterEmail = (requesterProfile?.email as string | null | undefined) ?? null;
    if (!requesterEmail) {
      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(req.userId!);
      requesterEmail = authUser?.user?.email ?? null;
    }
    if (!requesterEmail) {
      res.status(400).json({ error: "Your account has no email address. Add one to your profile first." });
      return;
    }

    // Anyone may ask for a school, including someone who already belongs to
    // one (an owner opening a second school, a teacher starting their own):
    // approval ADDS a membership, it never takes their current school away.
    // A platform admin creates schools directly instead.
    if (requesterProfile?.role === "super_admin" || requesterProfile?.role === "platform_supervisor") {
      res.status(400).json({ error: "Platform admins create schools directly from the platform console." });
      return;
    }

    const existingPending = must(await supabaseAdmin
      .from("school_creation_requests")
      .select("id")
      .eq("requester_id", req.userId)
      .eq("status", "pending")
      .maybeSingle());

    if (existingPending) {
      res.status(409).json({ error: "You already have a pending school request." });
      return;
    }
    if (await refuseNewSchool(req.userId!, res)) return;

    // The sign-in email, confirmed with a code (school-request-email-codes.sql):
    // a made-up or mistyped address can't make a request.
    if (!(await hasAccountEmailCodes())) {
      res.status(503).json(ACCOUNT_CODE_SETUP_ERROR);
      return;
    }
    const signInEmail = await signInEmailOf(req.userId!);
    if (!signInEmail) {
      res.status(400).json({ code: "no_email", error: "Your account has no email address. Add one to your profile first." });
      return;
    }
    const emailCode = typeof (req.body as { emailCode?: unknown })?.emailCode === "string" ? ((req.body as { emailCode: string }).emailCode).replace(/\s+/g, "") : "";
    if (!/^\d{6}$/.test(emailCode)) {
      res.status(400).json({ code: "email_code_required", error: "Confirm your email address with the 6-digit code we send you first." });
      return;
    }
    const claim = await claimAccountCode(req.userId!, signInEmail, emailCode, requesterKey(req.ip));
    if (!claim.ok) {
      res.status(claim.status).json(claim.body);
      return;
    }
    requesterEmail = signInEmail;
    const releaseCode = () =>
      supabaseAdmin.from("application_email_codes").update({ verified_at: null, consumed_at: null }).eq("id", claim.codeId);

    // The web address and details need school-memberships.sql; without it
    // the request is still accepted with name + reason only.
    const details: Record<string, unknown> = {
      requested_slug: requestedSlug || slugify(suggestedSchoolName),
      country: country || null,
      website: website || null,
      expected_students: expectedStudents,
      default_locale: defaultLocale,
      // Shown on the form, filled in with the browser's; one the server doesn't know is left out.
      time_zone: readTimeZone(body.timeZone),
    };
    const store = () => supabaseAdmin
      .from("school_creation_requests")
      .insert({
        requester_id: req.userId,
        requester_name: name,
        requester_email: requesterEmail,
        requester_phone: phone || null,
        suggested_school_name: suggestedSchoolName,
        reason: reason || null,
        status: "pending",
        email_verified_at: claim.verifiedAt,
        ...details,
      })
      .select()
      .single();
    let { data: created, error } = await store();
    if (missingTimeZone(error)) {
      // school-time-zone.sql not run yet: everything else is kept.
      delete details.time_zone;
      ({ data: created, error } = await store());
    }

    if (error && /requested_slug|country|website|expected_students|default_locale/.test(error.message ?? "")) {
      for (const k of Object.keys(details)) delete details[k];
      ({ data: created, error } = await supabaseAdmin
        .from("school_creation_requests")
        .insert({
          requester_id: req.userId,
          requester_name: name,
          requester_email: requesterEmail,
          requester_phone: phone || null,
          suggested_school_name: suggestedSchoolName,
          reason: reason || null,
          status: "pending",
          email_verified_at: claim.verifiedAt,
        })
        .select()
        .single());
    }

    if (error || !created) {
      // Not stored: the code can be used again for the next try.
      await releaseCode();
      res.status(500).json({ error: error?.message ?? "Failed to submit request" });
      return;
    }
    // The account's sign-in email is confirmed too (the owner banner won't ask again).
    await markAccountVerified(req.userId!, signInEmail, claim.verifiedAt);

    // Super admins, and supervisors allowed to review school requests.
    const superAdminIds = await platformStaffWith("school_requests.review").catch(() => [] as string[]);
    if (superAdminIds.length > 0) {
      notifyUsers({
        userIds: superAdminIds,
        type: "school_request_created",
        about: [req.userId],
        category: "platform",
        title: msg("notifications.school_request.title"),
        body: requesterEmail
          ? msg("notifications.school_request.body", { name, email: requesterEmail, school: suggestedSchoolName })
          : msg("notifications.school_request.body_no_email", { name, school: suggestedSchoolName }),
        // Straight to the requests waiting for review (the console opens that section).
        link: "/super_admin?section=school-requests",
      }).catch((err) => logger.error({ err }, "Failed to notify super admins of new school request"));
    }

    res.status(201).json(mapRequest(created));
  } catch (err) {
    logger.error({ err }, "Failed to create school request");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /school-requests/mine — lets the requester check their own request's
// status (pending/approved/rejected) after logging back in.
router.get("/school-requests/mine", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from("school_creation_requests")
      .select("*")
      .eq("requester_id", req.userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json(data ? mapRequest(data) : null);
  } catch (err) {
    logger.error({ err }, "Failed to fetch own school request");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /school-requests — super admin review queue.
router.get(
  "/school-requests",
  requireAuth,
  requirePlatformPermission("school_requests.review"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    try {
      const { status } = req.query as { status?: string };
      let query = supabaseAdmin.from("school_creation_requests").select("*").order("created_at", { ascending: false });
      if (status) query = query.eq("status", status);

      const { data, error } = await query;
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      res.json((data ?? []).map(mapRequest));
    } catch (err) {
      logger.error({ err }, "Failed to list school requests");
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /school-requests/:id/send-code — the console's "Send code" for a
// pending request whose requester hasn't confirmed their email (sent before
// codes existed). Emails the requester a code and a link to the page where
// they enter it. A double click sends one (once a minute per request), and
// the per-address-and-requester limits apply.
router.post(
  "/school-requests/:id/send-code",
  requireAuth,
  requirePlatformPermission("school_requests.review"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const { data: request } = await supabaseAdmin
        .from("school_creation_requests")
        .select("id, requester_id, status, email_verified_at")
        .eq("id", id)
        .maybeSingle();
      if (!request) {
        res.status(404).json({ error: "Request not found" });
        return;
      }
      if (request.status !== "pending") {
        res.status(409).json({ error: `This request was already ${request.status}.` });
        return;
      }
      if (request.email_verified_at) {
        res.status(409).json({ code: "already_verified", error: "The requester has already confirmed their email." });
        return;
      }
      const sent = await sendAccountCode(request.requester_id as string, requesterKey(req.ip), {
        kind: "account",
        onceKey: `account_email:request:${id}`,
        onceWindowSeconds: 60,
      });
      if (!sent.ok) {
        if (sent.refusal.retryAfter) res.setHeader("Retry-After", String(sent.refusal.retryAfter));
        res.status(sent.refusal.status).json(sent.refusal.body);
        return;
      }
      logPlatformAction({
        action: "school_request.email_code_sent",
        performedBy: req.userId,
        targetType: "school_request",
        targetId: id,
        metadata: { sent: sent.sent },
      });
      res.json({ sent: sent.sent, email: sent.email });
    } catch (err) {
      logger.error({ err }, "Failed to send a code for a school request");
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /school-requests/:id/approve — creates the school, promotes the
// requester to admin, and marks the request approved. This is the future
// hook point for payment-plan selection: once plans exist, this becomes
// "requester picks a plan" instead of an immediate free creation.
router.post(
  "/school-requests/:id/approve",
  requireAuth,
  requirePlatformPermission("school_requests.review"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      const { data: request, error: fetchError } = await supabaseAdmin
        .from("school_creation_requests")
        .select("*")
        .eq("id", id)
        .single();

      if (fetchError || !request) {
        res.status(404).json({ error: "Request not found" });
        return;
      }

      if (request.status !== "pending") {
        res.status(409).json({ error: `This request was already ${request.status}.` });
        return;
      }

      // The requester's email must be confirmed first (a request sent before
      // codes existed has none): the console offers "Send code". A requester
      // who confirmed their account's email since counts too.
      if (!request.email_verified_at) {
        const requesterId = request.requester_id as string;
        const verified = (await hasAccountEmailCodes()) && (await isAccountVerified(requesterId).catch(() => false));
        if (!verified) {
          res.status(409).json({ code: "email_not_verified", error: "The requester hasn't confirmed their email yet. Send them a code from this list, then approve once they have entered it." });
          return;
        }
        await supabaseAdmin.from("school_creation_requests").update({ email_verified_at: new Date().toISOString() }).eq("id", id).is("email_verified_at", null);
      }

      // Who the requester is NOW, not when they asked: someone who has since
      // joined the platform team was made the new school's admin by the
      // approval (their platform role overwritten), and a deleted account
      // left a school without an owner. Platform staff belong to no school.
      const { data: requesterNow } = await supabaseAdmin
        .from("profiles")
        .select("id, role")
        .eq("id", request.requester_id as string)
        .maybeSingle();
      if (!requesterNow) {
        res.status(409).json({ code: "requester_missing", error: "The account that asked for this school no longer exists. Reject the request instead." });
        return;
      }
      if (requesterNow.role === "super_admin" || requesterNow.role === "platform_supervisor") {
        res.status(409).json({
          code: "requester_platform_staff",
          error: "This person is now on the platform team, and platform staff don't belong to a school. Reject the request, or remove them from the platform team first.",
        });
        return;
      }

      // The school's id is made of the request's, and the request is marked
      // approved last. Two approvals at once (a double click, two super
      // admins) make one school; one that stopped half-way leaves the request
      // waiting, and approving it again finishes that same school. It used to
      // be marked first: when the database failed after that, it stayed
      // "approved" with no school, or its name was "already taken" by the
      // school it had just made.
      const newId = namedUuid(`school-request:${id}`);
      let school = must(await supabaseAdmin.from("schools").select("*").eq("id", newId).maybeSingle());

      // The super admin may adjust the name / web address while approving;
      // otherwise the owner's requested ones are used. A taken address gets
      // a numeric suffix rather than failing the approval.
      if (!school) {
        const full = await schoolLimit(request.requester_id as string);
        if (full) {
          res.status(409).json({ code: "requester_school_limit", limit: full.body.limit, error: `This person already owns ${full.body.limit} school(s), the most one person can. Raise "Max Schools Per Admin" in Platform Settings first.` });
          return;
        }
      }
      const overrides = (req.body ?? {}) as { name?: unknown; slug?: unknown };
      const schoolName =
        typeof overrides.name === "string" && overrides.name.trim().length >= 2
          ? overrides.name.trim().slice(0, 120)
          : String(request.suggested_school_name ?? "").trim();
      if (!school && (await nameTaken(schoolName))) {
        res.status(409).json({ error: `A school named "${schoolName}" already exists. Approve it under a different name.`, field: "name" });
        return;
      }
      const explicitSlug = typeof overrides.slug === "string" && overrides.slug.trim() ? overrides.slug.trim().toLowerCase() : "";
      if (!school && explicitSlug) {
        const problem = await slugProblem(explicitSlug);
        if (problem) {
          res.status(problem === "taken" ? 409 : 400).json({ error: SLUG_ERRORS[problem], field: "slug", reason: problem });
          return;
        }
      }
      const baseSlug = explicitSlug || (typeof request.requested_slug === "string" && SLUG_RE.test(request.requested_slug) ? request.requested_slug : slugify(schoolName));

      let slug = baseSlug;
      for (let attempt = 0; attempt < 25; attempt++) {
        if (!(await slugProblem(slug))) break;
        slug = `${baseSlug.slice(0, 44)}-${Math.floor(1000 + Math.random() * 9000)}`;
      }

      const schoolRow: Record<string, unknown> = {
        id: newId,
        name: schoolName,
        slug,
        owner_id: request.requester_id,
        primary_color: "#141d33",
        secondary_color: "#c9a054",
        is_active: true,
        ...(await newSchoolFeatures()),
      };
      if (typeof request.default_locale === "string" && LOCALES.includes(request.default_locale)) schoolRow.default_locale = request.default_locale;

      let schoolError: { code?: string; message?: string } | null = null;
      if (!school) {
        ({ data: school, error: schoolError } = await supabaseAdmin.from("schools").insert(schoolRow).select().single());
        // Made by another approval at this moment, or made and only the answer lost.
        if (schoolError) school = must(await supabaseAdmin.from("schools").select("*").eq("id", newId).maybeSingle());
      }

      if (!school) {
        const duplicate = schoolError?.code === "23505";
        res.status(duplicate ? 409 : 500).json({
          error: duplicate ? "A school with this name or web address already exists." : "The school could not be created. Try again in a moment.",
        });
        return;
      }
      // Refused by someone else meanwhile: no school then (nobody is in it yet).
      // A refusal that saw this school steps back within a moment; giving way to
      // it at once as well left the request undecided by both.
      const statusNow = async () => must(await supabaseAdmin.from("school_creation_requests").select("status").eq("id", id).maybeSingle());
      let meanwhile = await statusNow();
      for (let i = 0; i < 6 && meanwhile?.status === "rejected"; i++) {
        await new Promise((r) => setTimeout(r, 250));
        meanwhile = await statusNow();
      }
      if (meanwhile?.status !== "pending") {
        if (meanwhile?.status === "rejected") must(await supabaseAdmin.from("schools").delete().eq("id", newId));
        res.status(409).json({ error: "This request was already reviewed." });
        return;
      }

      // The requester becomes the new school's admin. Someone who already
      // belongs to another school KEEPS that membership (they can switch
      // back any time); the new school becomes their active one so they land
      // in its setup.
      await upsertMembership(request.requester_id as string, school.id as string, "admin");
      await setActiveSchool(request.requester_id as string, school.id as string, "admin");
      invalidateCachedProfile(request.requester_id as string);
      await carryRequestIntoSchool(request as Record<string, unknown>, school.id as string);

      const reviewedAt = new Date();
      const { data: marked, error: markError } = await supabaseAdmin
        .from("school_creation_requests")
        .update({ status: "approved", reviewed_by: req.userId, reviewed_at: reviewedAt.toISOString(), school_id: school.id })
        .eq("id", id)
        // "rejected": a refusal that is putting itself back, having seen the school (below).
        .in("status", ["pending", "rejected"])
        .select("id")
        .maybeSingle();
      if (markError) {
        // Marked, and only the answer lost? Otherwise it still waits, to be approved again.
        const now = must(await supabaseAdmin.from("school_creation_requests").select("status, reviewed_at").eq("id", id).maybeSingle());
        if (now?.status !== "approved" || new Date(now.reviewed_at as string).getTime() !== reviewedAt.getTime()) throw new Error(markError.message);
      } else if (!marked) {
        res.status(409).json({ error: "This request was already reviewed." });
        return;
      }

      notifyUsers({
        userIds: [request.requester_id as string],
        type: "school_request_approved",
        category: "platform",
        // A decision on their own request: sent whatever their notification settings.
        transactional: true,
        title: msg("notifications.school_request_approved.title"),
        body: msg("notifications.school_request_approved.body_setup", { school: school.name }),
        link: "/dashboard/admin",
        schoolId: school.id as string,
      }).catch((err) => logger.error({ err }, "Failed to notify requester of approval"));

      logPlatformAction({
        action: "school_request_approved",
        performedBy: req.userId,
        targetType: "school",
        targetId: school.id as string,
        targetName: school.name as string,
        metadata: { request_id: id, actor_role: req.userRole },
      });

      res.json({ id, status: "approved", school: mapSchoolBrief(school) });
    } catch (err) {
      logger.error({ err }, "Failed to approve school request");
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * What the requester already told us goes into their new school, so they
 * don't type it again: the description (their "about the school"), website
 * and country on the school; their name, e-mail and phone as the admissions
 * contact; their phone on their profile when it has none. A database that
 * lacks a column goes without that part; one that doesn't answer throws, and
 * the approval is tried again (it was skipped in silence, and never copied).
 */
async function carryRequestIntoSchool(request: Record<string, unknown>, schoolId: string): Promise<void> {
  const settle = (error: { code?: string; message: string } | null, what: string) => {
    if (!error) return;
    if (!/^(PGRST20\d|42P01|42703)$/.test(error.code ?? "")) throw new Error(error.message);
    logger.warn({ err: error.message }, `[school-requests] ${what}`);
  };
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const website = str(request.website, 300);
  const profile = {
    description: str(request.reason, 2000),
    website: website && /^https?:\/\/\S+$/i.test(website) ? website : null,
    country: str(request.country, 80),
  };
  const filled = Object.fromEntries(Object.entries(profile).filter(([, v]) => v !== null));
  if (Object.keys(filled).length) {
    const { error } = await supabaseAdmin.from("schools").update(filled).eq("id", schoolId);
    settle(error, "school profile not copied (run school-profile.sql)");
  }
  const zone = readTimeZone(request.time_zone);
  if (zone) settle((await supabaseAdmin.from("schools").update({ time_zone: zone }).eq("id", schoolId)).error, "time zone not copied (run school-time-zone.sql)");
  const contact = {
    contact_name: str(request.requester_name, 120),
    contact_email: str(request.requester_email, 200),
    contact_phone: str(request.requester_phone, 50),
  };
  if (contact.contact_name || contact.contact_email || contact.contact_phone) {
    const { error } = await supabaseAdmin
      .from("school_admission_settings")
      .upsert({ school_id: schoolId, ...contact }, { onConflict: "school_id", ignoreDuplicates: true });
    settle(error, "admissions contact not copied");
  }
  if (contact.contact_phone && typeof request.requester_id === "string") {
    settle((await supabaseAdmin.from("profiles").update({ phone: contact.contact_phone }).eq("id", request.requester_id).is("phone", null)).error, "phone not copied");
  }
}

// POST /school-requests/:id/reject
router.post(
  "/school-requests/:id/reject",
  requireAuth,
  requirePlatformPermission("school_requests.review"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const rawNotes = (req.body as { notes?: unknown } | undefined)?.notes;
      const notes = typeof rawNotes === "string" ? rawNotes.slice(0, 2000) : undefined;

      const { data: request, error: fetchError } = await supabaseAdmin
        .from("school_creation_requests")
        .select("*")
        .eq("id", id)
        .single();

      if (fetchError || !request) {
        res.status(404).json({ error: "Request not found" });
        return;
      }

      if (request.status !== "pending") {
        res.status(409).json({ error: `This request was already ${request.status}.` });
        return;
      }

      // An approval that is under way, or stopped half-way, has made the
      // school already: it is finished, not refused.
      const schoolMade = async () => !!must(await supabaseAdmin.from("schools").select("id").eq("id", namedUuid(`school-request:${id}`)).maybeSingle());
      const halfApproved = () => res.status(409).json({ code: "school_made", error: "The school for this request has already been created. Approve the request again to finish it; you can delete the school afterwards." });
      if (await schoolMade()) {
        halfApproved();
        return;
      }

      // Claimed (pending -> rejected): a second reject used to pass the check
      // above too, so the requester was told twice.
      const { data: claimed, error: updateError } = await supabaseAdmin
        .from("school_creation_requests")
        .update({
          status: "rejected",
          reviewed_by: req.userId,
          reviewed_at: new Date().toISOString(),
          review_notes: notes?.trim() || null,
        })
        .eq("id", id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();

      if (updateError) {
        logger.error({ err: updateError.message }, "Failed to reject school request");
        res.status(500).json({ error: "The request could not be refused. Please try again." });
        return;
      }
      if (!claimed) {
        res.status(409).json({ error: "This request was already reviewed." });
        return;
      }
      // An approval at this very moment: it made the school before it read the request, so one of the two sees the other.
      if (await schoolMade()) {
        must(await supabaseAdmin.from("school_creation_requests").update({ status: "pending", reviewed_by: null, reviewed_at: null, review_notes: null }).eq("id", id).eq("status", "rejected"));
        halfApproved();
        return;
      }

      notifyUsers({
        userIds: [request.requester_id as string],
        type: "school_request_rejected",
        category: "platform",
        // A decision on their own request: sent whatever their notification settings.
        transactional: true,
        title: msg("notifications.school_request_rejected.title"),
        body: notes?.trim()
          ? msg("notifications.school_request_rejected.body_notes", { school: request.suggested_school_name, notes: notes.trim() })
          : msg("notifications.school_request_rejected.body", { school: request.suggested_school_name }),
      }).catch((err) => logger.error({ err }, "Failed to notify requester of rejection"));

      logPlatformAction({
        action: "school_request_rejected",
        performedBy: req.userId,
        targetType: "school_request",
        targetId: id,
        targetName: String(request.suggested_school_name ?? ""),
        metadata: { actor_role: req.userRole },
      });

      res.json({ id, status: "rejected" });
    } catch (err) {
      logger.error({ err }, "Failed to reject school request");
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

function mapSchoolBrief(s: Record<string, unknown>) {
  return { id: s.id, name: s.name, slug: s.slug };
}

export default router;
