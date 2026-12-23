import { Router, type IRouter } from "express";
import { randomBytes } from "crypto";
import { resolveTxt } from "dns/promises";
import { supabaseAdmin } from "../lib/supabase";
import { insertAuditRow } from "../lib/auditLog";
import { platformStaffWith } from "../lib/platformPermissions";
import { isReservedSlug } from "../lib/reservedSlugs";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { invalidateCachedProfile } from "../lib/profileCache";
import { schoolHeadcount, setMemberRole } from "../lib/memberships";
import { assertSameSchool, callerHasSchoolRole, schoolRoleOf, tenantLookupFailed, type SchoolRole } from "../lib/tenant";
import { requireAuth, optionalAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { notifyUsers } from "../lib/notifications";
import { submissionCopiesProblem } from "../lib/submissionCopies";
import { msg } from "../i18n";
import { requireOwnerPower, tellOwnerPowerUsed } from "../lib/ownerPowers";
import { publicCustomCss, validateBranding } from "../lib/brandingValidation";
import { publicSchoolVisible } from "../lib/publicSchool";

const router: IRouter = Router();

// List all schools (public)
// Public directory (home page, "join a school"): only what those pages show.
// It used to return every column (owner id, custom CSS, custom domain,
// assignment routing, branding JSON) for every school to anyone.
function publicBannerUrl(s: Record<string, unknown>): string | null {
  const isHttps = (u: unknown): u is string => typeof u === "string" && /^https:\/\//i.test(u) && u.length <= 2048;
  if (isHttps(s.banner_url)) return s.banner_url;
  const slides = Array.isArray(s.banner_slides) ? s.banner_slides : [];
  for (const slide of slides) {
    const url = (slide as { image_url?: unknown } | null)?.image_url;
    if (isHttps(url)) return url;
  }
  return null;
}

router.get("/schools", async (_req, res): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from("schools")
      .select("id, name, slug, logo_url, primary_color, tagline, is_active, applications_open, default_locale, created_at, banner_url, banner_slides")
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

  res.json({ available: !data });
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

  if (!name || !slug) {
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
  const { data: nameConflict } = await supabaseAdmin
    .from("schools")
    .select("id")
    .ilike("name", name)
    .maybeSingle();

  if (nameConflict) {
    res.status(409).json({ error: "A school with this name already exists. Please choose a different name." });
    return;
  }

  // Enforce unique slug
  const { data: slugConflict } = await supabaseAdmin
    .from("schools")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();

  if (slugConflict) {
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
    const { data: slugConflict } = await supabaseAdmin
      .from("schools")
      .select("id")
      .eq("slug", slug)
      .neq("id", id)
      .maybeSingle();
    if (slugConflict) {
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
  const { data: currentRow } = await supabaseAdmin
    .from("schools").select("branding").eq("id", id).single();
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
  const url = process.env.APP_URL ?? process.env.FRONTEND_URL;
  if (!url) return "your-app-url.example.com";
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }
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

    const { data: conflict } = await supabaseAdmin
      .from("schools")
      .select("id")
      .eq("custom_domain", normalizedDomain)
      .neq("id", id)
      .maybeSingle();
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

    try {
      const records = await resolveTxt(`_solomonquest-verify.${school.custom_domain}`);
      const found = records.some((chunks) => chunks.join("").trim() === school.custom_domain_token);

      if (!found) {
        await supabaseAdmin.from("schools").update({ custom_domain_status: "failed" }).eq("id", id);
        res.status(422).json({
          verified: false,
          error: "TXT record not found yet. DNS changes can take up to a few hours to propagate — try again shortly.",
        });
        return;
      }

      await supabaseAdmin.from("schools").update({ custom_domain_status: "verified" }).eq("id", id);
      res.json({ verified: true, status: "verified" });
    } catch (err: any) {
      await supabaseAdmin.from("schools").update({ custom_domain_status: "failed" }).eq("id", id);
      res.status(422).json({
        verified: false,
        error: "Could not find that DNS record yet. Double-check it was added correctly, then try again.",
      });
    }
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
  if (applicationsOpen !== undefined && typeof applicationsOpen !== "boolean") {
    res.status(400).json({ error: "applicationsOpen must be true or false" });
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
  const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  if (description !== undefined) updates.description = blankToNull(description);
  if (website !== undefined) updates.website = blankToNull(website);
  if (country !== undefined) updates.country = blankToNull(country);

  const { data, error } = await supabaseAdmin
    .from("schools")
    .update(updates)
    .eq("id", id)
    .select()
    .single();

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

  res.json(mapSchool(data));
});

// POST /schools/:id/transfer-ownership — hand school ownership to another
// admin/staff/teacher in the same school. Only the current owner or a
// super_admin may initiate; the target is promoted to admin if needed.
router.post(
  "/schools/:id/transfer-ownership",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { newOwnerId, confirmSchoolName } = req.body as {
      newOwnerId?: string;
      confirmSchoolName?: string;
    };

    if (!newOwnerId) {
      res.status(400).json({ error: "newOwnerId is required" });
      return;
    }

    const { data: school, error: schoolError } = await supabaseAdmin
      .from("schools")
      .select("id, name, owner_id")
      .eq("id", id)
      .single();

    if (schoolError || !school) {
      res.status(404).json({ error: "School not found" });
      return;
    }

    const isCurrentOwner = school.owner_id === req.userId;
    const isSuperAdmin = req.userRole === "super_admin";
    // Owning a school is a tie to it wherever the owner is working: the
    // owner of Alpha and Beta, working at Beta, could hand Alpha to someone
    // from there. A school is given away from inside it.
    if (!isSuperAdmin && !assertSameSchool(req, id)) {
      res.status(404).json({ error: "School not found" });
      return;
    }
    if (!isCurrentOwner && !isSuperAdmin) {
      res.status(403).json({ error: "Only the current owner or a super admin can transfer ownership" });
      return;
    }

    // Require the caller to re-type the school's exact name as a final
    // confirmation step — mirrors the same pattern used for school deletion.
    if (
      !confirmSchoolName ||
      confirmSchoolName.trim().toLowerCase() !== (school.name ?? "").trim().toLowerCase()
    ) {
      res.status(400).json({ error: "School name confirmation does not match" });
      return;
    }

    if (newOwnerId === school.owner_id) {
      res.status(400).json({ error: "This user already owns the school" });
      return;
    }

    const { data: targetProfile, error: targetError } = await supabaseAdmin
      .from("profiles")
      .select("id, school_id, role, first_name, last_name")
      .eq("id", newOwnerId)
      .single();

    if (targetError || !targetProfile) {
      res.status(404).json({ error: "Target user not found" });
      return;
    }

    // Membership in THIS school (the person may currently be working in
    // another of their schools, so their active profile school can differ).
    let roleHere: SchoolRole | null;
    try {
      roleHere = await schoolRoleOf(newOwnerId, id);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    const targetMembership = roleHere ? { role: roleHere } : null;
    if (!targetMembership) {
      res.status(400).json({ error: "The new owner must already be a member of this school" });
      return;
    }

    if (targetMembership.role === "student" || targetMembership.role === "parent") {
      res.status(400).json({ error: "A student cannot become the school owner — promote them to staff or teacher first" });
      return;
    }

    // Claim the hand-over first: only while the school still has the owner
    // this request checked. Two transfers at the same moment (a double
    // click, two tabs) both passed the owner check above, so the second was
    // carried out for someone who no longer owned the school, and whoever
    // lost was left promoted to admin anyway.
    let claim = supabaseAdmin.from("schools").update({ owner_id: newOwnerId }).eq("id", id);
    claim = school.owner_id ? claim.eq("owner_id", school.owner_id as string) : claim.is("owner_id", null);
    const { data: claimedRows, error: updateError } = await claim.select();
    const updatedSchool = (claimedRows ?? [])[0];

    if (updateError) {
      logger.error({ err: updateError.message, schoolId: id }, "transfer ownership failed");
      res.status(500).json({ error: "Failed to transfer ownership" });
      return;
    }
    if (!updatedSchool) {
      res.status(409).json({ error: "This school's owner changed a moment ago. Reload the page.", code: "owner_changed" });
      return;
    }

    // The owner must hold admin rights in this school; promote if the
    // target is currently teacher/staff here (in this school only, and their
    // active role too when this is the school they're working in).
    if (targetMembership.role !== "admin") {
      let promoted: string | null = null;
      try {
        promoted = await setMemberRole(newOwnerId, id, "admin");
      } catch (err) {
        logger.error({ err: (err as Error).message, schoolId: id }, "promoting the new owner failed");
      }
      if (promoted === null) {
        // Not promoted (they left the school meanwhile, or the write failed):
        // the school goes back to the owner it had.
        await supabaseAdmin.from("schools").update({ owner_id: school.owner_id }).eq("id", id).eq("owner_id", newOwnerId);
        res.status(500).json({ error: "Failed to transfer ownership. Nothing was changed." });
        return;
      }
      invalidateCachedProfile(newOwnerId);
    }

    const newOwnerName =
      [targetProfile.first_name, targetProfile.last_name].filter(Boolean).join(" ") || "A new owner";

    // Both owners hear about it, in-app and by e-mail whatever their
    // notification choices (a change of who owns the school is a security
    // notice), with the school's name.
    notifyUsers({
      userIds: [newOwnerId],
      type: "ownership_transferred",
      category: "platform",
      transactional: true,
      title: msg("notifications.ownership.title"),
      body: msg("notifications.ownership.body_new", { school: school.name }),
      link: "/dashboard/admin",
      schoolId: id,
    }).catch((err) => logger.error({ err }, "Failed to notify the new owner of the ownership transfer"));
    if (school.owner_id && school.owner_id !== newOwnerId) {
      notifyUsers({
        userIds: [school.owner_id as string],
        type: "ownership_transferred",
        category: "platform",
        transactional: true,
        title: msg("notifications.ownership.title"),
        body: msg("notifications.ownership.body_old", { school: school.name, name: newOwnerName }),
        link: "/dashboard/admin",
        schoolId: id,
      }).catch((err) => logger.error({ err }, "Failed to notify the previous owner of the ownership transfer"));
    }

    res.json(mapSchool(updatedSchool));
  }
);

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
  const { count: courseCount } = await supabaseAdmin
    .from("courses")
    .select("id", { count: "exact", head: true })
    .eq("school_id", id);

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
