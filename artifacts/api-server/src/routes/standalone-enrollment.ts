import { isSuspendedIn, MEMBER_SUSPENDED, suspensionRefusal } from "../lib/memberSuspensions";
import { prerequisitesOf, publicPrerequisite } from "../lib/prerequisites";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, optionalAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { publicSchoolVisible } from "../lib/publicSchool";
import { isStripeConfigured } from "../lib/stripe";
import { loadZelleSettings } from "../lib/zellePayments";
import { studentLimit } from "../lib/platformLimits";
import { tenantLookupFailed } from "../lib/tenant";
import { applicationReference, cleanName, accountForProvedEmail, fullName, guestSetupMissing, GUEST_SETUP_ERROR, isTokenShaped, namesDiffer, sha256Hex } from "../lib/guestApplications";
import {
  ENROLL_SETUP_ERROR,
  checkEnrollingAccount,
  createEnrollmentRequest,
  hasStandaloneEnrollment,
  loadEnrollableCourse,
  publicPricing,
  standalonePricing,
  standalonePricings,
  type CompletionResult,
  type CreatedEnrollment,
  type EnrollableCourse,
} from "../lib/standaloneEnrollment";
import { isLocale, toLocale } from "../i18n";

/**
 * Enrolling in a stand-alone course from the school's public page
 * (standalone-enrollment.sql, lib/standaloneEnrollment.ts):
 *
 *   GET  /schools/:id/standalone-courses   public: the school's published stand-alone courses with how to pay
 *   POST /standalone-enrollments           signed in: { courseId }
 *   POST /guest-enrollments                no account: { verificationToken, firstName, lastName, courseId, locale? }
 *
 * The email code is POST /guest-applications/send-code with purpose "enroll"
 * (same limits). Paying what is due uses the application-fee checkout
 * (/applications/:id/fee-checkout, /guest-applications/fee-checkout) and the
 * status pages; admins see the request in Admissions.
 */

const router: IRouter = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Card on the school's own Stripe account; Zelle (US dollars only). */
async function paymentOptions(schoolId: string): Promise<{ card: boolean; zelle: boolean }> {
  const [{ data: school }, zelle] = await Promise.all([
    supabaseAdmin.from("schools").select("stripe_connect_account_id, stripe_connect_charges_enabled").eq("id", schoolId).maybeSingle(),
    loadZelleSettings(schoolId).then((z) => z.enabled).catch(() => false),
  ]);
  return { card: isStripeConfigured() && !!school?.stripe_connect_account_id && !!school?.stripe_connect_charges_enabled, zelle };
}

// ─── Public: the school's stand-alone courses ───────────────────────────────
router.get("/schools/:id/standalone-courses", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = String(req.params.id ?? "");
  if (!UUID.test(schoolId)) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  const { data: school } = await supabaseAdmin.from("schools").select("id, slug, is_active, deleted_at").eq("id", schoolId).maybeSingle();
  if (!school || school.deleted_at) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  // Suspended: hidden from the public, platform staff may preview it.
  if (!(await publicSchoolVisible(req, res, school))) return;
  const { data: rows, error } = await supabaseAdmin
    .from("courses")
    .select("*")
    .eq("school_id", schoolId)
    .eq("is_published", true)
    .is("program_id", null)
    .order("title")
    .limit(200);
  if (error) {
    res.status(500).json({ error: "Could not load the courses." });
    return;
  }
  const courses = rows ?? [];
  const teacherIds = Array.from(new Set(courses.map((c) => c.teacher_id as string | null).filter(Boolean))) as string[];
  const [pricing, options, { data: teachers }, enrollmentOpen] = await Promise.all([
    standalonePricings(schoolId, courses.map((c) => c.id as string)),
    paymentOptions(schoolId),
    teacherIds.length ? supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", teacherIds) : Promise.resolve({ data: [] as { id: string; first_name: string | null; last_name: string | null }[] }),
    hasStandaloneEnrollment(),
  ]);
  const needs = await prerequisitesOf("course", courses).catch(() => new Map());
  const teacherName = new Map((teachers ?? []).map((tc) => [tc.id as string, [tc.first_name, tc.last_name].filter(Boolean).join(" ") || null]));
  res.json({
    enrollmentOpen,
    paymentOptions: options,
    courses: courses.map((c) => ({
      id: c.id,
      title: c.title,
      code: c.code ?? null,
      description: c.description ?? null,
      term: c.term ?? null,
      teacherName: c.teacher_id ? teacherName.get(c.teacher_id as string) ?? null : null,
      pricing: publicPricing(pricing.get(c.id as string)!),
      prerequisite: publicPrerequisite(needs.get(c.id as string)),
    })),
  });
});

function answer(res: Response, course: EnrollableCourse, made: CreatedEnrollment, extra: Record<string, unknown> = {}): void {
  const c = made.completion;
  const enrolled = made.application.status === "approved" || c?.outcome === "enrolled" || c?.outcome === "already_enrolled";
  if (c && (c.outcome === "blocked" || c.outcome === "error")) {
    res.status(c.status).json({ code: c.code, error: c.error });
    return;
  }
  res.status(made.created ? 201 : 200).json({
    id: made.application.id,
    reference: applicationReference(made.application.id as string),
    statusToken: made.statusToken,
    status: enrolled ? "enrolled" : made.application.status === "rejected" ? "declined" : made.application.prerequisite_state === "waiting" ? "awaiting_approval" : "awaiting_payment",
    dueCents: enrolled ? 0 : made.dueCents,
    currency: made.currency,
    course: { id: course.id, title: course.title },
    school: { id: course.schoolId, name: course.schoolName, slug: course.schoolSlug },
    accountCreated: c?.outcome === "enrolled" ? c.accountCreated : false,
    emailSent: c?.outcome === "enrolled" ? c.email.status === "sent" : null,
    ...extra,
  });
}

/**
 * Already active in the course (the school enrolled them, or an earlier
 * request did): say so, without a new request, an "enrolled" e-mail or an
 * alert to the school.
 */
async function alreadyIn(res: Response, course: EnrollableCourse, extra: Record<string, unknown>): Promise<void> {
  const pricing = await standalonePricing(course.schoolId, course.id).catch(() => null);
  res.status(200).json({
    id: null,
    reference: null,
    statusToken: null,
    status: "enrolled",
    alreadyEnrolled: true,
    dueCents: 0,
    currency: pricing?.currency ?? "usd",
    course: { id: course.id, title: course.title },
    school: { id: course.schoolId, name: course.schoolName, slug: course.schoolSlug },
    accountCreated: false,
    emailSent: null,
    ...extra,
  });
}

// ─── Signed in: "Enroll" ────────────────────────────────────────────────────
router.post("/standalone-enrollments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!(await hasStandaloneEnrollment())) {
    res.status(503).json(ENROLL_SETUP_ERROR);
    return;
  }
  const loaded = await loadEnrollableCourse((req.body as { courseId?: unknown } | undefined)?.courseId);
  if (!loaded.ok) {
    res.status(loaded.status).json(loaded.body);
    return;
  }
  const course = loaded.course;
  let check: Awaited<ReturnType<typeof checkEnrollingAccount>>;
  try {
    // The school has closed them out: they would pay for a course they can't open.
    if (await isSuspendedIn(req.userId!, course.schoolId)) {
      res.status(403).json(MEMBER_SUSPENDED);
      return;
    }
    check = await checkEnrollingAccount(req.userId!, course.schoolId, course.id);
  } catch {
    tenantLookupFailed(res);
    return;
  }
  if (!check.ok) {
    res.status(check.status).json(check.body);
    return;
  }
  if (check.alreadyEnrolled) {
    await alreadyIn(res, course, { switchSchool: req.schoolId !== course.schoolId, paymentOptions: await paymentOptions(course.schoolId) });
    return;
  }
  // Before anything is asked or paid. Whoever has paid is enrolled whatever the limit.
  const full = await studentLimit(course.schoolId, { accountId: req.userId! });
  if (full) {
    res.status(full.status).json(full.body);
    return;
  }
  const made = await createEnrollmentRequest({ course, accountId: req.userId!, guest: null });
  if (!made.ok) {
    res.status(made.status).json(made.body);
    return;
  }
  // Active in another school right now: the course is there once they switch.
  answer(res, course, made, { switchSchool: req.schoolId !== course.schoolId, paymentOptions: await paymentOptions(course.schoolId) });
});

// ─── No account: verified email + name ──────────────────────────────────────
router.post("/guest-enrollments", async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as { verificationToken?: unknown; firstName?: unknown; lastName?: unknown; courseId?: unknown; locale?: unknown };
  if (!isTokenShaped(body.verificationToken)) {
    res.status(401).json({ code: "email_not_verified", error: "Confirm your email address with the code we sent you first." });
    return;
  }
  const firstName = cleanName(body.firstName);
  const lastName = cleanName(body.lastName);
  if (!firstName || !lastName) {
    res.status(400).json({ code: "invalid_name", error: "Enter your first and last name." });
    return;
  }
  if (!(await hasStandaloneEnrollment())) {
    res.status(503).json(ENROLL_SETUP_ERROR);
    return;
  }
  const nowIso = new Date().toISOString();
  const { data: ticket, error: ticketError } = await supabaseAdmin
    .from("application_email_codes")
    .select("id, email, school_id, verified_at")
    .eq("ticket_hash", sha256Hex(body.verificationToken))
    .is("consumed_at", null)
    .gt("ticket_expires_at", nowIso)
    .maybeSingle();
  if (ticketError && guestSetupMissing(ticketError)) {
    res.status(503).json(GUEST_SETUP_ERROR);
    return;
  }
  if (!ticket || !ticket.verified_at) {
    res.status(401).json({ code: "email_not_verified", error: "Your email confirmation has expired or was already used. Ask for a new code." });
    return;
  }
  const loaded = await loadEnrollableCourse(body.courseId);
  if (!loaded.ok) {
    res.status(loaded.status).json(loaded.body);
    return;
  }
  const course = loaded.course;
  if (ticket.school_id && ticket.school_id !== course.schoolId) {
    res.status(400).json({ code: "email_not_verified", error: "Confirm your email again for this school." });
    return;
  }
  const email = ticket.email as string;

  // Someone who already has an account enrols into it (they proved the email is theirs).
  let accountId: string | null = null;
  try {
    const account = await accountForProvedEmail(email);
    accountId = account?.id ?? null;
    if (accountId) {
      const closed = await suspensionRefusal(accountId, course.schoolId);
      if (closed) {
        res.status(403).json(closed);
        return;
      }
      const check = await checkEnrollingAccount(accountId, course.schoolId, course.id);
      if (!check.ok) {
        res.status(check.status).json(check.body);
        return;
      }
      if (check.alreadyEnrolled) {
        await alreadyIn(res, course, { accountExisted: true, paymentOptions: await paymentOptions(course.schoolId) });
        return;
      }
    }
    // Somebody else's (a brother or sister's, with the same parent's address):
    // said before anything is paid, not after the course is on their account.
    // (An account without a school may be a stranger's sign-up with this address: it stops nobody.)
    if (account?.school_id && namesDiffer(`${firstName} ${lastName}`, fullName(account))) {
      res.status(409).json({ code: "account_other_name", error: "This email address is already used by another student, in another name. Each student needs an email address of their own. If it is your account, enter the name it has." });
      return;
    }
  } catch {
    tenantLookupFailed(res);
    return;
  }

  const full = await studentLimit(course.schoolId, { accountId });
  if (full) {
    res.status(full.status).json(full.body);
    return;
  }

  // The confirmation is single-use: claim it first (two submits at once can't both use it).
  const { data: claimed } = await supabaseAdmin
    .from("application_email_codes")
    .update({ consumed_at: nowIso })
    .eq("id", ticket.id as string)
    .is("consumed_at", null)
    .select("id")
    .maybeSingle();
  if (!claimed) {
    res.status(401).json({ code: "email_not_verified", error: "Your email confirmation was already used. Ask for a new code." });
    return;
  }
  const locale = isLocale(body.locale) ? body.locale : toLocale(course.schoolLocale);
  // Let them try again without a new code.
  const giveBack = async () => { await supabaseAdmin.from("application_email_codes").update({ consumed_at: null }).eq("id", ticket.id as string); };
  let made: Awaited<ReturnType<typeof createEnrollmentRequest>>;
  try {
    made = await createEnrollmentRequest({
      course,
      accountId,
      guest: { email, firstName, lastName, locale, verifiedAt: ticket.verified_at as string },
    });
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!made.ok) {
    await giveBack();
    res.status(made.status).json(made.body);
    return;
  }
  const c: CompletionResult | null = made.completion;
  if (c && (c.outcome === "blocked" || c.outcome === "error")) {
    await giveBack();
  }
  answer(res, course, made, { accountExisted: !!accountId, paymentOptions: await paymentOptions(course.schoolId) });
});

export default router;
