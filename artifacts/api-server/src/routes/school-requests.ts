import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { isReservedSlug } from "../lib/reservedSlugs";
import { logger } from "../lib/logger";
import { invalidateCachedProfile } from "../lib/profileCache";
import { setActiveSchool, upsertMembership } from "../lib/memberships";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { notifyUsers } from "../lib/notifications";
import { msg } from "../i18n";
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
  const { data } = await supabaseAdmin.from("schools").select("id").eq("slug", slug).maybeSingle();
  return data ? "taken" : null;
}

async function nameTaken(name: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from("schools").select("id").ilike("name", name.replace(/[%_\\]/g, (c) => `\\${c}`)).limit(1);
  return (data ?? []).length > 0;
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

    const { data: existingPending } = await supabaseAdmin
      .from("school_creation_requests")
      .select("id")
      .eq("requester_id", req.userId)
      .eq("status", "pending")
      .maybeSingle();

    if (existingPending) {
      res.status(409).json({ error: "You already have a pending school request." });
      return;
    }

    // The web address and details need school-memberships.sql; without it
    // the request is still accepted with name + reason only.
    const details: Record<string, unknown> = {
      requested_slug: requestedSlug || slugify(suggestedSchoolName),
      country: country || null,
      website: website || null,
      expected_students: expectedStudents,
      default_locale: defaultLocale,
    };
    let { data: created, error } = await supabaseAdmin
      .from("school_creation_requests")
      .insert({
        requester_id: req.userId,
        requester_name: name,
        requester_email: requesterEmail,
        requester_phone: phone || null,
        suggested_school_name: suggestedSchoolName,
        reason: reason || null,
        status: "pending",
        ...details,
      })
      .select()
      .single();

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
        })
        .select()
        .single());
    }

    if (error || !created) {
      res.status(500).json({ error: error?.message ?? "Failed to submit request" });
      return;
    }

    // Super admins, and supervisors allowed to review school requests.
    const superAdminIds = await platformStaffWith("school_requests.review").catch(() => [] as string[]);
    if (superAdminIds.length > 0) {
      notifyUsers({
        userIds: superAdminIds,
        type: "school_request_created",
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

      // Atomically claim the request (pending -> approved) BEFORE creating
      // anything. The status check above alone is check-then-act: two
      // approve calls (double-click, two super admins) both passed it and
      // each created a school with the requester as owner.
      const { data: claimed, error: claimError } = await supabaseAdmin
        .from("school_creation_requests")
        .update({
          status: "approved",
          reviewed_by: req.userId,
          reviewed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();

      if (claimError || !claimed) {
        res.status(409).json({ error: "This request was already reviewed." });
        return;
      }

      const releaseClaim = async () => {
        await supabaseAdmin
          .from("school_creation_requests")
          .update({ status: "pending", reviewed_by: null, reviewed_at: null })
          .eq("id", id);
      };

      // The super admin may adjust the name / web address while approving;
      // otherwise the owner's requested ones are used. A taken address gets
      // a numeric suffix rather than failing the approval.
      const overrides = (req.body ?? {}) as { name?: unknown; slug?: unknown };
      const schoolName =
        typeof overrides.name === "string" && overrides.name.trim().length >= 2
          ? overrides.name.trim().slice(0, 120)
          : String(request.suggested_school_name ?? "").trim();
      if (await nameTaken(schoolName)) {
        await releaseClaim();
        res.status(409).json({ error: `A school named "${schoolName}" already exists. Approve it under a different name.`, field: "name" });
        return;
      }
      const explicitSlug = typeof overrides.slug === "string" && overrides.slug.trim() ? overrides.slug.trim().toLowerCase() : "";
      if (explicitSlug) {
        const problem = await slugProblem(explicitSlug);
        if (problem) {
          await releaseClaim();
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
        name: schoolName,
        slug,
        owner_id: request.requester_id,
        primary_color: "#141d33",
        secondary_color: "#c9a054",
        is_active: true,
      };
      if (typeof request.default_locale === "string" && LOCALES.includes(request.default_locale)) schoolRow.default_locale = request.default_locale;

      const { data: school, error: schoolError } = await supabaseAdmin.from("schools").insert(schoolRow).select().single();

      if (schoolError || !school) {
        await releaseClaim();
        const duplicate = schoolError?.code === "23505";
        res.status(duplicate ? 409 : 500).json({
          error: duplicate ? "A school with this name or web address already exists." : schoolError?.message ?? "Failed to create school",
        });
        return;
      }

      // The requester becomes the new school's admin. Someone who already
      // belongs to another school KEEPS that membership (they can switch
      // back any time); the new school becomes their active one so they land
      // in its setup.
      await upsertMembership(request.requester_id as string, school.id as string, "admin");
      let promoteError: unknown = null;
      try {
        await setActiveSchool(request.requester_id as string, school.id as string, "admin");
      } catch (err) {
        promoteError = err;
      }
      invalidateCachedProfile(request.requester_id as string);

      await supabaseAdmin.from("school_creation_requests").update({ school_id: school.id }).eq("id", id);
      await carryRequestIntoSchool(request as Record<string, unknown>, school.id as string);

      if (promoteError) {
        logger.error({ err: promoteError, schoolId: school.id }, "School created but failed to promote requester to admin");
        res.status(500).json({ error: "School was created but the requester could not be made its admin. Assign them from the school's settings." });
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
 * contact; their phone on their profile when it has none. Each step is
 * best-effort: the school exists either way.
 */
async function carryRequestIntoSchool(request: Record<string, unknown>, schoolId: string): Promise<void> {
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
    if (error) logger.warn({ err: error.message }, "[school-requests] school profile not copied (run school-profile.sql)");
  }
  const contact = {
    contact_name: str(request.requester_name, 120),
    contact_email: str(request.requester_email, 200),
    contact_phone: str(request.requester_phone, 50),
  };
  if (contact.contact_name || contact.contact_email || contact.contact_phone) {
    const { error } = await supabaseAdmin
      .from("school_admission_settings")
      .upsert({ school_id: schoolId, ...contact }, { onConflict: "school_id", ignoreDuplicates: true });
    if (error) logger.warn({ err: error.message }, "[school-requests] admissions contact not copied");
  }
  if (contact.contact_phone && typeof request.requester_id === "string") {
    await supabaseAdmin.from("profiles").update({ phone: contact.contact_phone }).eq("id", request.requester_id).is("phone", null);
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

      // Claimed like approval (pending -> rejected): a second reject, or a
      // reject racing an approve, used to pass the check above too, so the
      // requester was told twice, or told "refused" about a school that had
      // just been created.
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
