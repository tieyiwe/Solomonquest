import { missingTimeZone, readTimeZone } from "../lib/schoolDay";
import { refuseSchoolOwesMoney } from "../lib/moneyOwed";
import { forgetNextOpening, openAndTellSoon, OPENING_SETUP, OPENING_WHILE_OPEN, readOpening } from "../lib/scheduledOpenings";
import { appUrl, OWN_ORIGINS } from "../lib/appUrl";
import { Router, type IRouter } from "express";
import { randomBytes } from "crypto";
import { resolveTxt } from "dns/promises";
import { must } from "../lib/must";
import { likeExact } from "../lib/like";
import { supabaseAdmin } from "../lib/supabase";
import { insertAuditRow } from "../lib/auditLog";
import { platformStaffWith } from "../lib/platformPermissions";
import { isReservedSlug, slugOfAnother } from "../lib/reservedSlugs";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { newSchoolFeatures } from "../lib/platformControls";
import { schoolHeadcount } from "../lib/memberships";
import { callerHasSchoolRole, tenantLookupFailed } from "../lib/tenant";
import { requireAuth, optionalAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { notifyUsers } from "../lib/notifications";
import { submissionCopiesProblem } from "../lib/submissionCopies";
import { msg } from "../i18n";
import { isLibraryCover } from "../lib/coverLibrary";
import { requireOwnerPower, tellOwnerPowerUsed } from "../lib/ownerPowers";
import { publicCustomCss, validateBranding } from "../lib/brandingValidation";
import { publicSchoolVisible } from "../lib/publicSchool";
import { invalidateCachedProfilesForSchool } from "../lib/profileCache";
import { DOMAIN_CHANGED, SCHOOL_DELETED } from "../lib/schoolDoors";

const router: IRouter = Router();

// List all schools (public)
// Public directory (home page, "join a school"): only what those pages show.
// It used to return every column (owner id, custom CSS, custom domain,
// assignment routing, branding JSON) for every school to anyone.
function publicBannerUrl(s: Record<string, unknown>): string | null {
  const isHttps = (u: unknown): u is string => typeof u === "string" && /^https:\/\//i.test(u) && u.length <= 2048;
  const firstOf = (slides: unknown): string | null => {
    for (const slide of Array.isArray(slides) ? slides : []) {
      const url = (slide as { image_url?: unknown } | null)?.image_url;
      if (isHttps(url) || isLibraryCover(url)) return url;
    }
    return null;
  };
  // Branding saves the slides in the branding JSON; the banner_url and
  // banner_slides columns are only what a school had before that. Reading the
  // columns alone, a cover chosen in Branding never reached the home page.
  if (Array.isArray(s.saved_slides)) return firstOf(s.saved_slides);
  return isHttps(s.banner_url) ? s.banner_url : firstOf(s.banner_slides);
}

router.get("/schools", async (_req, res): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from("schools")
      .select("id, name, slug, logo_url, primary_color, tagline, is_active, applications_open, default_locale, created_at, banner_url, banner_slides, saved_slides:branding->banner_slides")
      .eq("is_active", true)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });

    if (error) {
      logger.error({ error }, "Supabase error listing schools");
      res.status(500).json({ error: error.message });
      return;
    }

    res.json(
      (data ?? []).map((s: Record<string, unknown>) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        logo_url: s.logo_url ?? null,
        logoUrl: s.logo_url ?? null,
        primary_color: s.primary_color ?? null,
        primaryColor: s.primary_color ?? null,
        tagline: s.tagline ?? null,
        // The home page slideshow shows each school's banner; it was read
        // here but left out of the reply, so banners never appeared. Schools
        // set their banner as Hero Banner slides (Branding), so the first
        // slide's image is used when there is no banner_url.
        bannerUrl: publicBannerUrl(s),
        isActive: s.is_active,
        applicationsOpen: s.applications_open ?? false,
        defaultLocale: s.default_locale ?? null,
        createdAt: s.created_at,
      }))
    );
  } catch (err: any) {
    logger.error({ err }, "Unhandled error listing schools");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get current user's school
router.get("/schools/my", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.schoolId) {
    res.status(404).json({ error: "No school associated" });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("*")
    .eq("id", req.schoolId)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "School not found" });
    return;
  }

  // The owner's account id, the staff chosen for submission copies and the
  // custom-domain request are for the school's admins (Settings, Danger
  // zone). Teachers, students, staff and parents got them too.
  if (req.userRole === "admin" || req.userRole === "super_admin") {
    res.json(mapSchool(data));
    return;
  }
  const { ownerId: _o, assignment_routing: _r, customDomain: _d, customDomainStatus: _ds, ...forMembers } = mapSchool(data);
  res.json(forMembers);
});

// Look up a school by its verified custom domain (public) — used by the
// frontend on boot when the hostname isn't the platform's own domain, so it
// knows which school's public page to render.
router.get("/schools/by-domain/:domain", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const domain = (Array.isArray(req.params.domain) ? req.params.domain[0] : req.params.domain).toLowerCase();

  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("*")
    .eq("custom_domain", domain)
    .eq("custom_domain_status", "verified")
    .is("deleted_at", null)
    .maybeSingle();

  if (error || !data) {
    res.status(404).json({ error: "No school found for this domain" });
    return;
  }
  // A suspended school: "temporarily unavailable" (platform staff may preview it).
  if (!(await publicSchoolVisible(req, res, data))) return;

  res.json(publicSchool(data));
});

// Slug availability check for the branding page's live "URL is available /
// taken" indicator. Must be registered before /schools/:slug — without this
// route the request fell through to that handler, 404'd ("school not
// found"), and the page read `available` as undefined, so every slug an
// admin typed showed as "taken".
router.get("/schools/slug-check", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const slug = String(req.query.slug ?? "").trim().toLowerCase();
  const exclude = typeof req.query.exclude === "string" ? req.query.exclude : "";

  if (!slug || !/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])$/.test(slug)) {
    res.json({ available: false, reason: "invalid" });
    return;
  }
  if (isReservedSlug(slug)) {
    res.json({ available: false, reason: "reserved" });
    return;
  }

  let query = supabaseAdmin.from("schools").select("id").eq("slug", slug);
  if (exclude) query = query.neq("id", exclude);
  const { data, error } = await query.maybeSingle();

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  res.json({ available: !data && !(await slugOfAnother(slug, exclude || null)) });
});

// Get school by slug (public)
router.get("/schools/:slug", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { slug } = req.params;

  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("*")
    .eq("slug", slug)
    .is("deleted_at", null)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  // A suspended school: "temporarily unavailable" (platform staff may preview it).
  if (!(await publicSchoolVisible(req, res, data))) return;

  res.json(publicSchool(data));
});

// Create school — super_admin only. Everyone else asks for a school through
// POST /school-requests, which a super admin approves. This older self-serve
// route was still open to any signed-in account (no frontend calls it), so
// anyone could skip that approval and make themselves a school admin — and a
// student or teacher calling it was moved out of their own school.
router.post("/schools/create", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "super_admin") {
    res.status(403).json({ error: "Request a new school from your account instead; a platform administrator approves it." });
    return;
  }

  const { name, slug, primaryColor, secondaryColor } = req.body;

  if (typeof name !== "string" || !name.trim() || typeof slug !== "string" || !slug) {
    res.status(400).json({ error: "name and slug are required" });
    return;
  }

  // Validate slug format
  if (!/^[a-z0-9-]+$/.test(slug)) {
    res.status(400).json({ error: "Slug must contain only lowercase letters, numbers, and hyphens." });
    return;
  }
  if (isReservedSlug(slug)) {
    res.status(400).json({ error: "That URL is reserved by the platform. Please choose a different one." });
    return;
  }

  // Enforce unique school name (case-insensitive)
  const nameConflict = must(await supabaseAdmin
    .from("schools")
    .select("id")
    .ilike("name", likeExact(name))
    .limit(1));

  if (nameConflict?.length) {
    res.status(409).json({ error: "A school with this name already exists. Please choose a different name." });
    return;
  }

  // Enforce unique slug
  const slugConflict = must(await supabaseAdmin
    .from("schools")
    .select("id")
    .eq("slug", slug)
    .maybeSingle());

  if (slugConflict || (await slugOfAnother(slug))) {
    res.status(409).json({ error: "This URL slug is already taken. Please choose a different one." });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("schools")
    .insert({
      name,
      slug,
      owner_id: req.userId,
      primary_color: primaryColor ?? "#141d33",
      secondary_color: secondaryColor ?? "#c9a054",
      is_active: true,
      ...(await newSchoolFeatures()),
    })
    .select()
    .single();

  if (error) {
    // DB-level unique constraint fallback
    if (error.code === "23505") {
      const msg = error.message.includes("name")
        ? "A school with this name already exists."
        : "This URL slug is already taken.";
      res.status(409).json({ error: msg });
      return;
    }
    res.status(400).json({ error: error.message });
    return;
  }


  const { data: superAdmins } = await supabaseAdmin.from("profiles").select("id").eq("role", "super_admin");
  const superAdminIds = (superAdmins ?? []).map((p) => p.id as string);
  if (superAdminIds.length > 0) {
    const { data: creator } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name, email")
      .eq("id", req.userId)
      .maybeSingle();
    const creatorName = creator ? [creator.first_name, creator.last_name].filter(Boolean).join(" ") : null;
    const creatorDescriptor = creatorName && creator?.email
      ? `${creatorName} (${creator.email})`
      : creator?.email ?? "an unknown user";

    notifyUsers({
      userIds: superAdminIds,
      type: "school_created",
      about: [req.userId],
      category: "platform",
      title: msg("notifications.school_created.title"),
      body: creatorName && creator?.email
        ? msg("notifications.school_created.body", { school: name, creator: creatorDescriptor })
        : creator?.email
        ? msg("notifications.school_created.body", { school: name, creator: creator.email })
        : msg("notifications.school_created.body_unknown", { school: name }),
      link: "/super_admin?section=schools",
    }).catch((err) => logger.error({ err }, "Failed to notify super admins of new school"));
  }

  res.status(201).json(mapSchool(data));
});

// Get school by slug (public, explicit path to avoid conflict with /:id)
router.get("/schools/slug/:slug", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { slug } = req.params;

  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("*")
    .eq("slug", slug)
    .is("deleted_at", null)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  // A suspended school: "temporarily unavailable" (platform staff may preview it).
  if (!(await publicSchoolVisible(req, res, data))) return;

  res.json(publicSchool(data));
});

// Update school branding (admin only)
router.put("/schools/:id/branding", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (req.userRole !== "super_admin") {
    if (req.userRole !== "admin" || req.schoolId !== id) {
      res.status(403).json({ error: "Not authorized to update this school's branding" });
      return;
    }
  }

  const raw = (req.body ?? {}) as Record<string, unknown>;
  // The page sends the web address with every save: an unchanged one (even
  // one made before the rule below) is left alone.
  const { data: slugRow } = await supabaseAdmin.from("schools").select("slug").eq("id", id).maybeSingle();
  const slug = raw.slug !== undefined && raw.slug !== slugRow?.slug ? raw.slug : undefined;
  // A new web address is the owner's to choose (or an admin they allow).
  if (slug !== undefined && !(await requireOwnerPower(req, res, id, "web_address"))) return;
  const checked = validateBranding(raw, id);
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  const body = checked.values;
  const { logo_url, tagline, primary_color, secondary_color } = body;

  // Validate slug if provided
  if (slug !== undefined) {
    // The same rule as a school request's web address: 2-50 characters, no
    // hyphen at either end (any length used to be stored).
    if (typeof slug !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])$/.test(slug)) {
      res.status(400).json({ error: "The web address can only use lowercase letters, numbers and hyphens (2 to 50 characters, not starting or ending with a hyphen)." });
      return;
    }
    if (isReservedSlug(slug)) {
      res.status(400).json({ error: "That URL is reserved by the platform. Please choose a different one." });
      return;
    }
    const slugConflict = must(await supabaseAdmin
      .from("schools")
      .select("id")
      .eq("slug", slug)
      .neq("id", id)
      .maybeSingle());
    if (slugConflict || (await slugOfAnother(slug, id))) {
      res.status(409).json({ error: "Slug is already taken" });
      return;
    }
  }

  // Only update columns guaranteed to exist in the base schema
  const coreUpdates: Record<string, unknown> = {};
  if (slug !== undefined) coreUpdates.slug = slug;
  if (logo_url !== undefined) coreUpdates.logo_url = logo_url;
  if (tagline !== undefined) coreUpdates.tagline = tagline;
  if (primary_color !== undefined) coreUpdates.primary_color = primary_color;
  if (secondary_color !== undefined) coreUpdates.secondary_color = secondary_color;

  // Fetch existing branding JSONB and merge the body into it — but only the
  // fields this JSONB blob is actually meant to hold, not the raw body
  // wholesale (that included things like `slug`/`logo_url` already handled
  // as real columns above, and would silently persist any other key an
  // admin's client happened to send).
  const BRANDING_KEYS = [
    "banner_slides", "hero_settings", "accent_color", "body_font",
    "heading_font", "heading_text_color", "border_radius", "stats_visible", "stats",
    "features", "testimonials", "show_announcement", "announcement_text",
    "announcement_bg_color", "social_website", "social_facebook", "social_twitter",
    "social_instagram", "social_linkedin", "social_youtube", "custom_css",
  ];
  const currentRow = must(await supabaseAdmin
    .from("schools").select("branding").eq("id", id).maybeSingle());
  const existingBranding = { ...((currentRow?.branding as Record<string, unknown>) ?? {}) };
  // Older saves copied the whole request body into this JSON, including
  // values that live in real columns (slug, logo, tagline, primary and
  // secondary colour). Readers prefer the JSON, so those stale copies
  // would shadow every later save. Drop them; the columns are the truth.
  for (const k of ["slug", "logo_url", "tagline", "primary_color", "secondary_color", "school_name", "name"]) {
    delete existingBranding[k];
  }
  const brandingPatch: Record<string, unknown> = {};
  for (const key of BRANDING_KEYS) {
    if (body[key] !== undefined) brandingPatch[key] = body[key];
  }
  const mergedBranding = { ...existingBranding, ...brandingPatch };

  // One update for the columns and the JSON. (This used to retry with the
  // columns alone when it failed, and still answer 200 — so a database
  // missing the `branding` column silently dropped slides, sections,
  // fonts and the rest while the admin was told it all saved.)
  const { data, error } = await supabaseAdmin
    .from("schools")
    .update({ ...coreUpdates, branding: mergedBranding })
    .eq("id", id)
    .select()
    .single();

  if (error || !data) {
    logger.error({ error }, "Error updating school branding");
    const missingColumn = error && /column .* does not exist|Could not find the .* column/i.test(error.message);
    res.status(500).json({
      error: missingColumn
        ? "Branding could not be saved: the database is missing a branding column. Run school-branding.sql in Supabase."
        : error?.message ?? "Update failed",
    });
    return;
  }

  if (slug !== undefined) {
    void logPlatformAction({ action: "school_web_address_changed", performedBy: req.userId, targetType: "school", targetId: id, metadata: { from: slugRow?.slug ?? null, to: slug } });
    tellOwnerPowerUsed({ schoolId: id, actorId: req.userId, kind: "web_address", detail: String(slug) });
  }
  res.json(mapSchool(data));
  } catch (err: any) {
    logger.error({ err }, "Unhandled error in PUT /schools/:id/branding");
    res.status(500).json({ error: err?.message ?? "Internal server error" });
  }
});

function platformHostname(): string {
  return new URL(appUrl()).hostname;
}

function canManageDomain(req: AuthenticatedRequest, schoolId: string): boolean {
  if (req.userRole === "super_admin") return true;
  return req.userRole === "admin" && req.schoolId === schoolId;
}

function dnsRecordsFor(domain: string, token: string) {
  return [
    { type: "CNAME", host: domain, value: platformHostname(), note: "Points your domain at SolomonQuest" },
    { type: "TXT", host: `_solomonquest-verify.${domain}`, value: token, note: "Proves you own this domain" },
  ];
}

// School admin submits a domain for the platform team to review. This does
// NOT connect anything yet — it just records the request and notifies every
// super_admin so they can add it in the hosting provider's domain settings
// (a manual step outside the app) before approving it.
router.post(
  "/schools/:id/custom-domain/request",
  requireAuth,
  requireSchoolFeature("custom_domain"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!canManageDomain(req, id)) {
      res.status(403).json({ error: "Not authorized to manage this school's domain" });
      return;
    }
    // The school's own domain is the owner's (or an admin they allow).
    if (!(await requireOwnerPower(req, res, id, "web_address"))) return;

    const { domain } = req.body as { domain?: string };
    if (!domain || typeof domain !== "string" || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain.trim())) {
      res.status(400).json({ error: "Enter a valid domain, e.g. school.edu" });
      return;
    }

    const normalizedDomain = domain.trim().toLowerCase();
    // The platform's own address can't become one school's.
    if ([appUrl(), ...OWN_ORIGINS].some((o) => { const h = new URL(o).hostname; return normalizedDomain === h || normalizedDomain.endsWith(`.${h}`); })) {
      res.status(400).json({ error: "Enter a valid domain, e.g. school.edu" });
      return;
    }

    const conflict = must(await supabaseAdmin
      .from("schools")
      .select("id")
      .eq("custom_domain", normalizedDomain)
      .neq("id", id)
      .maybeSingle());
    if (conflict) {
      res.status(409).json({ error: "That domain is already connected to another school" });
      return;
    }

    const { data: school, error } = await supabaseAdmin
      .from("schools")
      .update({
        custom_domain: normalizedDomain,
        custom_domain_status: "requested",
        custom_domain_token: null,
        custom_domain_requested_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("name")
      .single();

    if (error || !school) {
      res.status(500).json({ error: error?.message ?? "Failed to submit domain request" });
      return;
    }

    // Super admins, and supervisors allowed to handle domain requests.
    const superAdminIds = await platformStaffWith("domains.manage").catch(() => [] as string[]);
    if (superAdminIds.length > 0) {
      await notifyUsers({
        userIds: superAdminIds,
        type: "domain_request",
        category: "platform",
        title: msg("notifications.domain_request.title"),
        body: msg("notifications.domain_request.body", { school: school.name, domain: normalizedDomain }),
        // The super admin console (/super-admin/... isn't a page: it opened "school not found").
        link: "/super_admin?section=domain-requests",
      });
    }

    tellOwnerPowerUsed({ schoolId: id, actorId: req.userId, kind: "custom_domain", detail: normalizedDomain });
    res.json({ status: "requested", domain: normalizedDomain });
  }
);

// Check the TXT record and mark the domain verified once it matches. Only
// meaningful once a super-admin has approved the request and generated the
// DNS records (status "approved" or a previously "failed" verify attempt).
router.post(
  "/schools/:id/custom-domain/verify",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!canManageDomain(req, id)) {
      res.status(403).json({ error: "Not authorized to manage this school's domain" });
      return;
    }
    // The school's own domain is the owner's (or an admin they allow).
    if (!(await requireOwnerPower(req, res, id, "web_address"))) return;

    const { data: school, error } = await supabaseAdmin
      .from("schools")
      .select("custom_domain, custom_domain_token, custom_domain_status")
      .eq("id", id)
      .single();

    if (
      error ||
      !school?.custom_domain ||
      !school.custom_domain_token ||
      (school.custom_domain_status !== "approved" && school.custom_domain_status !== "failed")
    ) {
      res.status(400).json({ error: "This domain hasn't been approved yet" });
      return;
    }

    // The answer is about the address that was looked up. Another one put in
    // meanwhile was marked "verified": never approved, never proved.
    const save = async (status: "verified" | "failed") =>
      ((must(await supabaseAdmin.from("schools").update({ custom_domain_status: status })
        .eq("id", id).eq("custom_domain", school.custom_domain).eq("custom_domain_token", school.custom_domain_token).select("id"))) ?? []).length > 0;

    let found = false, answered = true;
    try {
      const records = await resolveTxt(`_solomonquest-verify.${school.custom_domain}`);
      found = records.some((chunks) => chunks.join("").trim() === school.custom_domain_token);
    } catch {
      answered = false;
    }
    if (!(await save(found ? "verified" : "failed"))) {
      res.status(409).json(DOMAIN_CHANGED);
      return;
    }
    if (found) {
      res.json({ verified: true, status: "verified" });
      return;
    }
    res.status(422).json({
      verified: false,
      error: answered
        ? "TXT record not found yet. DNS changes can take up to a few hours to propagate — try again shortly."
        : "Could not find that DNS record yet. Double-check it was added correctly, then try again.",
    });
  }
);

// Current domain status + (once approved) the DNS records to add.
router.get(
  "/schools/:id/custom-domain",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!canManageDomain(req, id)) {
      res.status(403).json({ error: "Not authorized to view this school's domain" });
      return;
    }

    const { data: school, error } = await supabaseAdmin
      .from("schools")
      .select("custom_domain, custom_domain_status, custom_domain_token")
      .eq("id", id)
      .single();

    if (error || !school) {
      res.status(404).json({ error: "School not found" });
      return;
    }

    const dnsRecords =
      school.custom_domain && school.custom_domain_token
        ? dnsRecordsFor(school.custom_domain, school.custom_domain_token)
        : [];

    res.json({
      domain: school.custom_domain,
      status: school.custom_domain_status,
      dnsRecords,
    });
  }
);

// Disconnect a custom domain.
router.delete(
  "/schools/:id/custom-domain",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!canManageDomain(req, id)) {
      res.status(403).json({ error: "Not authorized to manage this school's domain" });
      return;
    }
    // The school's own domain is the owner's (or an admin they allow).
    if (!(await requireOwnerPower(req, res, id, "web_address"))) return;

    const { error } = await supabaseAdmin
      .from("schools")
      .update({ custom_domain: null, custom_domain_status: "unset", custom_domain_token: null })
      .eq("id", id);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    tellOwnerPowerUsed({ schoolId: id, actorId: req.userId, kind: "custom_domain_removed" });
    res.sendStatus(204);
  }
);

// Update school
router.patch("/schools/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  // Only admin/super_admin of this school may update it
  if (req.userRole !== "super_admin") {
    if (req.userRole !== "admin" || req.schoolId !== id) {
      res.status(403).json({ error: "Not authorized to update this school" });
      return;
    }
  }
  const { name, primaryColor, secondaryColor, logoUrl, isActive, applicationsOpen, assignment_routing, defaultLocale, description, website, country } = req.body;
  if (description !== undefined && description !== null && (typeof description !== "string" || description.length > 2000)) {
    res.status(400).json({ error: "The description can be at most 2,000 characters" });
    return;
  }
  if (website !== undefined && website !== null && website !== "" && (typeof website !== "string" || !/^https?:\/\/\S+$/i.test(website.trim()) || website.length > 300)) {
    res.status(400).json({ error: "The website must be a full address starting with https://", field: "website" });
    return;
  }
  if (country !== undefined && country !== null && (typeof country !== "string" || country.length > 80)) {
    res.status(400).json({ error: "The country can be at most 80 characters" });
    return;
  }
  if (assignment_routing !== undefined) {
    const problem = await submissionCopiesProblem(assignment_routing, id);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
  }
  if (defaultLocale !== undefined && defaultLocale !== null && !["en", "pt", "fr", "es", "sw"].includes(defaultLocale)) {
    res.status(400).json({ error: "Unsupported language" });
    return;
  }
  // The school's day (lib/schoolDay.ts). null or "" goes back to UTC days.
  const { timeZone } = req.body as { timeZone?: unknown };
  const zone = readTimeZone(timeZone);
  if (timeZone !== undefined && timeZone !== null && timeZone !== "" && !zone) {
    res.status(400).json({ code: "time_zone_unknown", error: "Choose a time zone from the list.", field: "timeZone" });
    return;
  }
  const hex = /^#[0-9a-fA-F]{6}$/;
  if ((primaryColor !== undefined && !hex.test(primaryColor)) || (secondaryColor !== undefined && !hex.test(secondaryColor))) {
    res.status(400).json({ error: "Colours must look like #1a2b3c" });
    return;
  }
  // Suspending or reactivating a school is a platform decision (super admin
  // console, PATCH /super-admin/schools/:id/toggle-active). A school admin
  // sending isActive:false locked their whole school out with no way back,
  // since requireAuth then refuses everyone in it.
  if (isActive !== undefined && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Only a platform administrator can suspend or reactivate a school" });
    return;
  }
  if (isActive !== undefined && typeof isActive !== "boolean") {
    res.status(400).json({ error: "isActive must be true or false" });
    return;
  }
  if (applicationsOpen !== undefined && typeof applicationsOpen !== "boolean") {
    res.status(400).json({ error: "applicationsOpen must be true or false" });
    return;
  }
  // Applications that open by themselves later (lib/scheduledOpenings.ts).
  const opening = readOpening(req.body.applicationsOpenAt);
  if (!opening.ok) {
    res.status(400).json({ code: opening.code, error: opening.error });
    return;
  }
  if (logoUrl !== undefined && logoUrl !== null && logoUrl !== "" && !/^https?:\/\//i.test(String(logoUrl))) {
    res.status(400).json({ error: "Logo must be a web address starting with https://" });
    return;
  }
  if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 120)) {
    res.status(400).json({ error: "School name must be 1–120 characters" });
    return;
  }

  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (primaryColor !== undefined) updates.primary_color = primaryColor;
  if (secondaryColor !== undefined) updates.secondary_color = secondaryColor;
  if (logoUrl !== undefined) updates.logo_url = logoUrl;
  if (isActive !== undefined) updates.is_active = isActive;
  if (applicationsOpen !== undefined) updates.applications_open = applicationsOpen;
  if (assignment_routing !== undefined) updates.assignment_routing = assignment_routing;
  if (defaultLocale !== undefined) updates.default_locale = defaultLocale;
  if (timeZone !== undefined) updates.time_zone = zone;
  const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  if (description !== undefined) updates.description = blankToNull(description);
  if (website !== undefined) updates.website = blankToNull(website);
  if (country !== undefined) updates.country = blankToNull(country);

  if (applicationsOpen !== undefined || opening.at !== undefined) {
    const { data: now, error: nowError } = await supabaseAdmin.from("schools").select("*").eq("id", id).maybeSingle();
    if (nowError) {
      res.status(503).json({ code: "try_again", error: "Something went wrong. Please try again." });
      return;
    }
    if (opening.at && !(now && "applications_open_at" in now)) {
      res.status(503).json(OPENING_SETUP);
      return;
    }
    const willBeOpen = typeof applicationsOpen === "boolean" ? applicationsOpen : now?.applications_open === true;
    if (opening.at && willBeOpen) {
      res.status(409).json(OPENING_WHILE_OPEN);
      return;
    }
    // Open now: a date planned earlier has nothing left to do.
    if (now && "applications_open_at" in now && (willBeOpen || opening.at !== undefined)) updates.applications_open_at = willBeOpen ? null : opening.at;
    // Closed by hand without a new date: one left over from before doesn't open it again.
    else if (now?.applications_open === true && now.applications_open_at) updates.applications_open_at = null;
  }

  let change = supabaseAdmin.from("schools").update(updates).eq("id", id);
  // A date chosen in the moment somebody else opened applications would close nothing and plan nothing.
  if (opening.at && applicationsOpen === undefined) change = change.eq("applications_open", false);
  // A deleted school only comes back by being restored (super-admin.ts).
  if (isActive !== undefined) change = change.is("deleted_at", null);
  const { data, error } = await change.select().single();

  if (error?.code === "PGRST116" && (isActive !== undefined || (opening.at && applicationsOpen === undefined))) {
    // The school is there, and one of the two conditions above no longer held.
    const now = must(await supabaseAdmin.from("schools").select("deleted_at").eq("id", id).maybeSingle());
    if (now && (now.deleted_at ? isActive !== undefined : !!opening.at)) {
      res.status(409).json(now.deleted_at ? SCHOOL_DELETED : OPENING_WHILE_OPEN);
      return;
    }
  }
  if (missingTimeZone(error)) {
    res.status(503).json({ error: "The time zone can't be saved until the platform runs school-time-zone.sql.", code: "migration_missing" });
    return;
  }
  if (error && /description|website|country/.test(error.message ?? "") && /column|schema cache/i.test(error.message ?? "")) {
    // school-profile.sql not run yet: say so instead of "saved" (the text was being thrown away).
    res.status(503).json({ error: "This field can't be saved until the platform runs school-profile.sql.", code: "migration_missing" });
    return;
  }
  if (error?.code === "23505") {
    // School names are unique (schools_name_unique): this used to answer "School not found".
    res.status(409).json({ error: "Another school already has this name. Please choose a different one.", field: "name" });
    return;
  }
  if (error || !data) {
    res.status(404).json({ error: "School not found" });
    return;
  }

  if (isActive !== undefined) {
    // At once, not when each person's remembered profile runs out; and written
    // down like the console's own switch.
    invalidateCachedProfilesForSchool(id);
    void logPlatformAction({ action: isActive ? "school_activated" : "school_deactivated", performedBy: req.userId, targetType: "school", targetId: id, targetName: String(data.name ?? "") });
  }
  res.json(mapSchool(data));
  if (applicationsOpen !== undefined || opening.at !== undefined) forgetNextOpening();
  // Opened (or reactivated while open): the people who asked to be told hear it now.
  if (applicationsOpen === true || isActive === true) openAndTellSoon();
});

// Ownership moves only through routes/ownership-transfer.ts: the owner starts a
// transfer (password, confirmed email), the new owner accepts it with their
// own password and the school's transfer code. The old one-step
// POST /schools/:id/transfer-ownership (school name typed again) is gone.

// POST /schools/:id/request-deletion — school admin initiates deletion request
router.post("/schools/:id/request-deletion", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  // The caller is an admin of this school, working in it (from the request,
  // not a second read of their profile row).
  if (!callerHasSchoolRole(req, id, ["admin"], { superAdmin: false })) {
    res.status(403).json({ error: "You must be an admin of this school to request deletion." });
    return;
  }
  // Asking for the school to be deleted is the owner's (or an admin they allow).
  if (!(await requireOwnerPower(req, res, id, "deletion"))) return;

  // Fetch school record
  const { data: school, error: schoolErr } = await supabaseAdmin
    .from("schools")
    .select("id, name")
    .eq("id", id)
    .single();

  if (schoolErr || !school) {
    res.status(404).json({ error: "School not found." });
    return;
  }

  // Prerequisites 1 and 2: no students and no teachers, by membership.
  // Counting profiles.school_id missed everyone working in another of their
  // schools right now, so a school that still had people could be put up for
  // deletion.
  let headcount: Awaited<ReturnType<typeof schoolHeadcount>>;
  try {
    headcount = await schoolHeadcount(id);
  } catch {
    tenantLookupFailed(res);
    return;
  }
  const studentCount = headcount.student;
  if (studentCount > 0) {
    res.status(400).json({
      error: `Cannot request deletion: school has ${studentCount} active student${studentCount === 1 ? "" : "s"}. Please unenroll all students first.`,
    });
    return;
  }

  const teacherCount = headcount.teacher;
  if (teacherCount > 0) {
    res.status(400).json({
      error: `Cannot request deletion: school has ${teacherCount} teacher${teacherCount === 1 ? "" : "s"}. Please remove all teachers first.`,
    });
    return;
  }

  // Prerequisite 3: active courses
  const { count: courseCount, error: courseError } = await supabaseAdmin
    .from("courses")
    .select("id", { count: "exact", head: true })
    .eq("school_id", id);
  if (courseError) throw courseError;

  if ((courseCount ?? 0) > 0) {
    res.status(400).json({
      error: `Cannot request deletion: school has ${courseCount} active courses. Please delete all courses first.`,
    });
    return;
  }

  const { reason } = req.body;

  // One open request per school. A double click, two admins or a retry each
  // filed another one (ten at once made ten, and ten notices to the platform
  // team). Asking again while one is waiting answers with that one.
  const alreadyWaiting = async () => {
    const { data } = await supabaseAdmin
      .from("school_deletion_requests")
      .select("id")
      .eq("school_id", id)
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .limit(1);
    return (data?.[0]?.id as string | undefined) ?? null;
  };
  const waiting = await alreadyWaiting();
  if (waiting) {
    res.status(200).json({ message: "A deletion request for this school is already waiting for review.", request_id: waiting, already: true });
    return;
  }

  // The books go with the school: not while it owes or holds someone's money.
  if (await refuseSchoolOwesMoney(res, id, true)) return;

  // Insert deletion request
  const { data: deletionRequest, error: insertErr } = await supabaseAdmin
    .from("school_deletion_requests")
    .insert({
      school_id: id,
      school_name: school.name,
      requested_by: req.userId,
      reason: reason ?? null,
      status: "pending",
    })
    .select("id, status, created_at")
    .single();

  if (insertErr?.code === "23505") {
    // Filed by another request at the same moment (membership-lifecycle.sql: one pending per school).
    const theirs = await alreadyWaiting();
    if (theirs) {
      res.status(200).json({ message: "A deletion request for this school is already waiting for review.", request_id: theirs, already: true });
      return;
    }
  }
  if (insertErr || !deletionRequest) {
    logger.error({ error: insertErr }, "Failed to insert school_deletion_requests");
    res.status(500).json({ error: "Failed to create deletion request." });
    return;
  }

  // Audit log
  await insertAuditRow({
    action: "deletion_requested",
    target_type: "school",
    target_id: id,
    target_name: school.name,
    performed_by: req.userId,
    school_id: req.userRole === "super_admin" ? null : id,
  });

  // Notify super_admins
  // (and supervisors allowed to review deletion requests)
  const superAdmins = (await platformStaffWith("deletion_requests.review").catch(() => [] as string[])).map((id) => ({ id }));

  if (superAdmins.length > 0) {
    // In-app and e-mail (per their preferences), with a link to the console.
    notifyUsers({
      userIds: superAdmins.map((sa: { id: string }) => sa.id),
      type: "school_deletion_requested",
      category: "platform",
      title: msg("notifications.school_deletion.title"),
      body: msg("notifications.school_deletion.body", { school: school.name }),
      link: "/super_admin?section=deletion-requests",
      metadata: { school_id: id, request_id: deletionRequest.id },
      dedupeKey: `school_deletion_requested:${deletionRequest.id}`,
    }).catch((err) => logger.error({ err }, "Failed to notify super admins of school deletion request"));
  }

  tellOwnerPowerUsed({ schoolId: id, actorId: req.userId, kind: "deletion" });

  res.status(201).json({
    message: "Deletion request submitted. The platform team will review and contact you.",
    request_id: deletionRequest.id,
  });
});

// GET /schools/:id/deletion-status — check if a deletion request exists
router.get("/schools/:id/deletion-status", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (req.userRole !== "super_admin") {
    if (req.userRole !== "admin" || req.schoolId !== id) {
      res.status(403).json({ error: "Not authorized to view this school's deletion status" });
      return;
    }
  }

  const { data: request } = await supabaseAdmin
    .from("school_deletion_requests")
    .select("id, status, created_at, reason")
    .eq("school_id", id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  res.json({ request: request ?? null });
});

/**
 * A school as its public pages (and anyone signed out) see it: everything the
 * public page, apply and enroll pages draw, without the owner's account id,
 * the staff chosen for submission copies or the custom-domain request. Those
 * are for the school's own admins (GET /schools/my).
 */
function publicSchool(s: Record<string, unknown>) {
  const { ownerId: _o, assignment_routing: _r, customDomain: _d, customDomainStatus: _ds, ...rest } = mapSchool(s);
  // Custom CSS saved before images were limited to the school's own uploads:
  // any other image is dropped here (lib/brandingValidation.ts).
  const id = String(s.id ?? "");
  const css = publicCustomCss(s.custom_css, id);
  const branding = rest.branding && typeof rest.branding === "object" ? { ...(rest.branding as Record<string, unknown>) } : rest.branding;
  if (branding && typeof branding === "object" && "custom_css" in branding) (branding as Record<string, unknown>).custom_css = publicCustomCss((branding as Record<string, unknown>).custom_css, id);
  return { ...rest, custom_css: css, customCss: css, branding };
}

function mapSchool(s: Record<string, unknown>) {
  return {
    id: s.id,
    name: s.name,
    slug: s.slug,
    ownerId: s.owner_id,
    // Individual branding columns (used by SchoolPublicPage directly)
    default_locale: s.default_locale ?? null,
    primary_color: s.primary_color,
    secondary_color: s.secondary_color,
    accent_color: s.accent_color,
    logo_url: s.logo_url,
    heading_font: s.heading_font,
    heading_color: s.heading_color,
    body_font: s.body_font,
    border_radius: s.border_radius,
    tagline: s.tagline,
    description: s.description ?? null,
    website: s.website ?? null,
    country: s.country ?? null,
    /** undefined: school-time-zone.sql not run, so there is nothing to choose yet. */
    timeZone: "time_zone" in s ? (s.time_zone ?? null) : undefined,
    banner_url: s.banner_url,
    banner_slides: s.banner_slides ?? [],
    hero_animation: s.hero_animation,
    stats_visible: s.stats_visible ?? true,
    stats: s.stats ?? [],
    features_section: s.features_section ?? [],
    testimonials: s.testimonials ?? [],
    social_links: s.social_links ?? {},
    show_announcement: s.show_announcement ?? false,
    announcement_banner: s.announcement_banner,
    announcement_color: s.announcement_color,
    custom_css: s.custom_css,
    isActive: s.is_active,
    createdAt: s.created_at,
    customDomain: s.custom_domain ?? null,
    customDomainStatus: s.custom_domain_status ?? "unset",
    applicationsOpen: s.applications_open ?? false,
    /** When they open by themselves (null: not planned). */
    applicationsOpenAt: s.applications_open === true ? null : (s.applications_open_at ?? null),
    defaultLocale: s.default_locale ?? null,
    assignment_routing: s.assignment_routing ?? null,
    // Also expose camelCase aliases for backward compat
    primaryColor: s.primary_color,
    secondaryColor: s.secondary_color,
    logoUrl: s.logo_url,
    headingFont: s.heading_font,
    headingColor: s.heading_color,
    customCss: s.custom_css,
    // branding JSONB if present
    branding: (s.branding as Record<string, unknown>) ?? {},
  };
}

export default router;
