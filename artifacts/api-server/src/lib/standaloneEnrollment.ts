import { dayIn, schoolZone } from "./schoolDay";
import { getStripe } from "./stripe";
import { linkWithSchool } from "./notificationSchool";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must, mustIfThere } from "./must";
import { isFeatureEnabled } from "./featureFlags";
import { schoolRoleOf, otherSchoolsOf } from "./tenant";
import { ensureMembership, upsertMembership } from "./memberships";
import { invalidateCachedProfile } from "./profileCache";
import { ensureCourseTuitionPayment, isFlexiblePlan, type PlanRow } from "./programTuition";
import { ensureRegistrationCharge, loadRegistrationFees, resolveRegistrationFee } from "./enrollmentCharges";
import { accountLinkFor, APP_URL, closeApplicationCheckout, loadCoursePlan, markApplicationFeePaid, supabaseTuitionRepo } from "./admissionApproval";
import { isMissingRelation, LedgerUnavailableError, recordLedgerEntry, syncStudentStatuses, type LedgerRow } from "./tuitionLedger";
import { sendPaymentConfirmation } from "./paymentConfirmation";
import { ACCOUNT_OTHER_NAME, accountForProvedEmail, ensureApplicantAccount, fullName, namesDiffer, sha256Hex, statusTokenFor, statusUrlFor } from "./guestApplications";
import { sendCourseEnrolledEmail, sendEnrollmentDeclinedEmail, sendEnrollmentPendingEmail } from "./email";
import { moneyFor } from "./zellePayments";
import { alertAdmissions } from "./admissionsAlerts";
import { deliver } from "./notifications";
import { logPlatformAction } from "./auditLog";
import { inTurn } from "./checkoutGuard";
import { missingPrerequisites, PREREQUISITE_LOOKUP_FAILED, PREREQUISITE_SETUP, prerequisiteRefusal, prerequisiteSetupMissing, prerequisitesOf, publicPrerequisite, type Prerequisite } from "./prerequisites";
import { formatMoneyL, isLocale, recipientLocale, t, toLocale, type Locale } from "../i18n";

/**
 * Enrolling in a STAND-ALONE course (a course outside any program) straight
 * from the school's public page, with no admissions review
 * (standalone-enrollment.sql).
 *
 * How people pay is the course's own price and enrollment fee, set when the
 * course is created (or in Fees & tuition):
 *   free   no price, no fee                     -> enrolled at once
 *   price  a tuition plan, no fee               -> pay the whole price to enroll
 *   fee    an enrollment fee (the course's registration fee) + the rest of the
 *          tuition (fixed installments or flexible) -> pay the fee to enroll
 * The enrollment fee is the school's registration fee model (charged once
 * per student per school): a student who already paid one at this school is
 * enrolled without paying it again.
 *
 * An enrollment is a student_applications row with kind = 'enrollment', so it
 * reuses the guest machinery (email code, private status link, card checkout
 * on the school's Stripe account, Zelle with "Mark Zelle payment received")
 * and shows in Admissions. completeEnrollment() is the one place that turns a
 * paid (or free) request into an enrolment: claimed with a compare-and-set,
 * so a double click, a second tab, the webhook and an admin confirming Zelle
 * at the same moment enrol and charge exactly once.
 */

export type PricingMode = "free" | "price" | "fee";

export interface StandalonePricing {
  mode: PricingMode;
  currency: string;
  /** The course's tuition (its plan), 0 when it has none. */
  priceCents: number;
  /** The enrollment fee configured for the course (its registration-fee override, else the school default). */
  feeCents: number;
  feeCurrency: string;
  /** How the tuition is billed once enrolled. */
  installments: "none" | "fixed" | "flexible";
  installmentCount: number;
  payByDate: string | null;
  pricingNote: string | null;
}

export const ENROLL_SETUP_ERROR = {
  code: "enrollment_unavailable",
  error: "Enrolling from the school page isn't set up on this platform yet. Ask the school to enroll you.",
};

/** standalone-enrollment.sql hasn't run (the kind / enroll_course_id columns are missing). */
export function enrollSetupMissing(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (["42703", "PGRST204"].includes(err.code ?? "") && /kind|enroll_course_id/.test(err.message ?? "")) return true;
  return /\bkind\b|enroll_course_id/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? "");
}

let setupKnown: { ok: boolean; at: number } | null = null;
/** Whether standalone-enrollment.sql has run. A "yes" sticks; a "no" is re-checked after a minute. */
export async function hasStandaloneEnrollment(): Promise<boolean> {
  if (setupKnown && (setupKnown.ok || Date.now() - setupKnown.at < 60_000)) return setupKnown.ok;
  const { error } = await supabaseAdmin.from("student_applications").select("kind, enroll_course_id").limit(0);
  const ok = !error || !enrollSetupMissing(error);
  setupKnown = { ok, at: Date.now() };
  return ok;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Refusal = { status: number; body: Record<string, unknown> };

// ─── The course ─────────────────────────────────────────────────────────────

export interface EnrollableCourse {
  id: string;
  title: string;
  schoolId: string;
  schoolName: string;
  schoolSlug: string | null;
  schoolLocale: Locale;
}

/**
 * A course that can be enrolled in from the public page: published, outside
 * any program, in an active school that isn't deleted.
 */
export async function loadEnrollableCourse(courseId: unknown, opts: { forCompletion?: boolean } = {}): Promise<({ ok: true; course: EnrollableCourse }) | ({ ok: false } & Refusal)> {
  const notFound = { ok: false as const, status: 404, body: { code: "course_not_found", error: "Course not found" } };
  // The database didn't answer: not the same as "no such course" (someone who
  // has paid was told their course is gone, and Stripe wasn't asked to retry).
  const unavailable = { ok: false as const, status: 503, body: { code: "lookup_failed", error: "Couldn't load this course right now. Try again in a moment." } };
  if (typeof courseId !== "string" || !UUID.test(courseId)) return notFound;
  const { data: course, error: courseError } = await supabaseAdmin
    .from("courses")
    .select("id, title, school_id, program_id, is_published")
    .eq("id", courseId)
    .maybeSingle();
  if (courseError) return unavailable;
  if (!course) return notFound;
  const { data: school, error: schoolError } = await supabaseAdmin
    .from("schools")
    .select("id, name, slug, is_active, deleted_at, default_locale")
    .eq("id", course.school_id as string)
    .maybeSingle();
  if (schoolError) return unavailable;
  if (!school || school.deleted_at) return notFound;
  // A course inside a program is applied to (program tuition, admissions review).
  if (course.program_id) {
    return { ok: false, status: 409, body: { code: "program_course", error: "This course is part of a program. Apply to the program instead." } };
  }
  // Paid already: enrol even if the course was unpublished meanwhile, but
  // never into a suspended school (nobody there can sign in).
  if (school.is_active === false || (!opts.forCompletion && course.is_published !== true)) {
    return { ok: false, status: 409, body: { code: "not_open", error: "This course isn't open for enrollment right now." } };
  }
  return {
    ok: true,
    course: {
      id: course.id as string,
      title: (course.title as string) || "Course",
      schoolId: school.id as string,
      schoolName: (school.name as string) || "School",
      schoolSlug: (school.slug as string | null) ?? null,
      schoolLocale: toLocale(school.default_locale),
    },
  };
}

// ─── What it costs ──────────────────────────────────────────────────────────

function pricingOf(plan: PlanRow | null, fee: { amountCents: number; currency: string }, tuitionOn: boolean): StandalonePricing {
  const priceCents = tuitionOn && plan && plan.amount_cents > 0 ? plan.amount_cents : 0;
  const feeCents = tuitionOn ? fee.amountCents : 0;
  const flexible = !!plan && isFlexiblePlan(plan);
  // What the charge will be (lib/programTuition.ts): full payment wins when allowed.
  const installments: StandalonePricing["installments"] = !priceCents
    ? "none"
    : flexible
      ? "flexible"
      : plan!.allow_installments && !plan!.allow_full_payment
        ? "fixed"
        : "none";
  return {
    mode: feeCents > 0 ? "fee" : priceCents > 0 ? "price" : "free",
    currency: ((plan?.currency as string | null) || fee.currency || "usd").toLowerCase(),
    priceCents,
    feeCents,
    feeCurrency: (fee.currency || "usd").toLowerCase(),
    installments,
    installmentCount: installments === "fixed" ? Math.max(2, plan!.installment_count || 2) : 1,
    payByDate: flexible ? ((plan as unknown as { balance_due_date?: string | null }).balance_due_date ?? null) : null,
    pricingNote: priceCents ? (((plan as unknown as { pricing_note?: string | null }).pricing_note as string | null) ?? null) : null,
  };
}

/** The pricing of several stand-alone courses of one school (the public list). */
export async function standalonePricings(schoolId: string, courseIds: string[]): Promise<Map<string, StandalonePricing>> {
  const out = new Map<string, StandalonePricing>();
  if (!courseIds.length) return out;
  // A price that can't be read is not "free".
  const [tuitionOn, fees, plans] = await Promise.all([
    isFeatureEnabled(schoolId, "tuition"),
    loadRegistrationFees(schoolId),
    supabaseAdmin.from("tuition_plans").select("*").eq("school_id", schoolId).in("course_id", courseIds).then(mustIfThere),
  ]);
  const planByCourse = new Map(((plans ?? []) as PlanRow[]).map((p) => [p.course_id as string, p]));
  for (const id of courseIds) {
    const fee = resolveRegistrationFee(fees ?? [], { courseId: id });
    out.set(id, pricingOf(planByCourse.get(id) ?? null, fee, tuitionOn));
  }
  return out;
}

export async function standalonePricing(schoolId: string, courseId: string): Promise<StandalonePricing> {
  const [tuitionOn, fees, plan] = await Promise.all([isFeatureEnabled(schoolId, "tuition"), loadRegistrationFees(schoolId), loadCoursePlan(schoolId, courseId)]);
  return pricingOf(plan, resolveRegistrationFee(fees ?? [], { courseId }), tuitionOn);
}

/** Whether the student already has this school's (one-time) registration charge. */
async function hasRegistrationCharge(schoolId: string, studentId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("tuition_payments")
    .select("id")
    .eq("school_id", schoolId)
    .eq("student_id", studentId)
    .eq("charge_kind", "registration")
    .limit(1);
  // Not known is not "never": they were asked for the fee a second time. Only
  // without the column (registration-fees.sql not run) is there none to find.
  if (error && !["42703", "PGRST204"].includes(error.code ?? "")) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** What has to be paid now to enroll (0 = enrolled at once). */
export async function dueNow(p: StandalonePricing, schoolId: string, accountId: string | null): Promise<{ amountCents: number; currency: string; kind: "none" | "fee" | "price" }> {
  if (p.mode === "free") return { amountCents: 0, currency: p.currency, kind: "none" };
  if (p.mode === "fee") {
    // The enrollment fee is the registration fee: once per student per school.
    if (accountId && (await hasRegistrationCharge(schoolId, accountId))) return { amountCents: 0, currency: p.feeCurrency, kind: "none" };
    return { amountCents: p.feeCents, currency: p.feeCurrency, kind: "fee" };
  }
  return { amountCents: p.priceCents, currency: p.currency, kind: "price" };
}

// ─── Who is enrolling ───────────────────────────────────────────────────────

export type AccountState = "student_here" | "no_school" | "elsewhere";

/**
 * Whether this account may enroll itself in the course: platform staff never,
 * a teacher / admin / staff / parent of THIS school never (their one role
 * here would become "student"), someone already in the course is told so,
 * and someone the school dropped from it asks the school.
 */
export async function checkEnrollingAccount(
  accountId: string,
  schoolId: string,
  courseId: string,
): Promise<{ ok: true; state: AccountState; alreadyEnrolled: boolean } | ({ ok: false } & Refusal)> {
  const { data: profile, error } = await supabaseAdmin.from("profiles").select("id, role, school_id").eq("id", accountId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!profile) return { ok: false, status: 409, body: { code: "account_missing", error: "That account no longer exists." } };
  const role = String(profile.role ?? "");
  if (role === "super_admin" || role === "platform_supervisor") {
    return { ok: false, status: 409, body: { code: "platform_account", error: "Platform accounts can't enroll in a school's course. Use a different email address." } };
  }
  const roleHere = await schoolRoleOf(accountId, schoolId);
  if (roleHere && roleHere !== "student") {
    return {
      ok: false,
      status: 409,
      body: { code: "staff_here", error: "This account is a staff or parent account at this school, so it can't enroll as a student. Use a different email address, or ask the school." },
    };
  }
  const row = must(await supabaseAdmin
    .from("course_enrollments")
    .select("status")
    .eq("course_id", courseId)
    .eq("student_id", accountId)
    .maybeSingle());
  if (row && row.status !== "active") {
    return { ok: false, status: 409, body: { code: "previously_enrolled", error: "You were enrolled in this course before. Ask the school to enroll you again." } };
  }
  return { ok: true, state: roleHere === "student" ? "student_here" : !profile.school_id ? "no_school" : "elsewhere", alreadyEnrolled: !!row };
}

// ─── Creating the request ───────────────────────────────────────────────────

export interface CreatedEnrollment {
  application: Record<string, unknown>;
  created: boolean;
  statusToken: string;
  dueCents: number;
  currency: string;
  completion: CompletionResult | null;
}

/**
 * The request for one person and one course: created (or, for a double
 * click / second tab / the same person signed in and as a guest, the one that
 * already exists). Free, or nothing due for this person: completed at once.
 */
export async function createEnrollmentRequest(input: {
  course: EnrollableCourse;
  accountId: string | null;
  guest: { email: string; firstName: string; lastName: string; locale: Locale; verifiedAt: string } | null;
}): Promise<({ ok: true } & CreatedEnrollment) | ({ ok: false } & Refusal)> {
  const { course } = input;
  const pricing = await standalonePricing(course.schoolId, course.id);
  const due = await dueNow(pricing, course.schoolId, input.accountId);

  // The course's prerequisite. Where the school may let people in without it,
  // the request waits for its word, and nothing is asked or paid before that.
  let missing: Prerequisite[];
  try {
    missing = await missingPrerequisites({ schoolId: course.schoolId, courseIds: [course.id], studentId: input.accountId });
  } catch {
    return { ok: false, status: 503, body: PREREQUISITE_LOOKUP_FAILED };
  }

  // The person's request for this course, if there is one already.
  let existing = await findOpenRequest(course.id, input.accountId, input.guest?.email ?? null);
  const refused = prerequisiteRefusal(missing, true);
  // Not of someone who asked (and maybe paid) before the rule was there.
  if (refused && (!existing || existing.prerequisite_state === "waiting")) return { ok: false, ...refused };
  // Completed since they asked: no need to wait any more.
  if (existing?.prerequisite_state === "waiting" && !missing.length) {
    const released = await approveWaitingEnrollment(existing, { actorId: null, override: true });
    if (!released.ok && released.status >= 500) return released;
    existing = ((await supabaseAdmin.from("student_applications").select("*").eq("id", existing.id as string).maybeSingle()).data as Record<string, unknown> | null) ?? existing;
  }
  if (existing) {
    const token = statusTokenFor(existing.id as string);
    if (!existing.status_token_hash) {
      await supabaseAdmin.from("student_applications").update({ status_token_hash: sha256Hex(token) }).eq("id", existing.id as string).is("status_token_hash", null);
    }
    const completion = existing.status !== "approved" && existing.fee_status !== "awaiting_payment" ? await completeEnrollment(existing.id as string, {}) : null;
    const { data: fresh } = await supabaseAdmin.from("student_applications").select("*").eq("id", existing.id as string).maybeSingle();
    return {
      ok: true,
      application: (fresh as Record<string, unknown>) ?? existing,
      created: false,
      statusToken: token,
      dueCents: existing.fee_status === "awaiting_payment" ? Number(existing.fee_amount_cents ?? 0) : 0,
      currency: String(existing.fee_currency ?? due.currency),
      completion,
    };
  }

  const id = randomUUID();
  const token = statusTokenFor(id);
  const row: Record<string, unknown> = {
    id,
    kind: "enrollment",
    school_id: course.schoolId,
    enroll_course_id: course.id,
    applicant_id: input.accountId,
    status: "submitted",
    status_token_hash: sha256Hex(token),
  };
  if (input.guest) {
    Object.assign(row, {
      applicant_email: input.guest.email,
      applicant_first_name: input.guest.firstName,
      applicant_last_name: input.guest.lastName,
      applicant_locale: input.guest.locale,
      email_verified_at: input.guest.verifiedAt,
    });
  }
  const waiting = missing.length > 0;
  if (waiting) row.prerequisite_state = "waiting";
  if (due.amountCents > 0 && !waiting) {
    row.fee_status = "awaiting_payment";
    row.fee_amount_cents = due.amountCents;
    row.fee_currency = due.currency;
  }
  const { data: inserted, error } = await supabaseAdmin.from("student_applications").insert(row).select().single();
  if (error || !inserted) {
    if (error?.code === "23505") {
      // A concurrent request for the same person and course won: use it.
      const again = await findOpenRequest(course.id, input.accountId, input.guest?.email ?? null);
      if (again) return createEnrollmentRequest(input);
    }
    if (prerequisiteSetupMissing(error)) return { ok: false, status: 503, body: PREREQUISITE_SETUP };
    if (enrollSetupMissing(error)) return { ok: false, status: 503, body: ENROLL_SETUP_ERROR };
    logger.error({ err: error }, "[enroll] could not store the enrollment request");
    return { ok: false, status: 500, body: { error: "Could not start the enrollment. Try again in a moment." } };
  }
  // The course, as a pick, so every Admissions screen names it.
  await supabaseAdmin.from("application_course_selections").insert({ application_id: id, course_id: course.id });

  let completion: CompletionResult | null = null;
  if (waiting) {
    void notifyAdminsWaiting(inserted as Record<string, unknown>, course, missing[0]);
    if (input.guest) {
      // Their only way back to the request.
      sendEnrollmentPendingEmail({
        to: input.guest.email,
        studentName: `${input.guest.firstName} ${input.guest.lastName}`,
        schoolName: course.schoolName,
        courseTitle: course.title,
        amount: null,
        prerequisite: missing[0].name,
        statusUrl: statusUrlFor(id),
        locale: input.guest.locale,
      }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "[enroll] waiting email not sent"));
    }
  } else if (due.amountCents <= 0) {
    completion = await completeEnrollment(id, {});
  } else {
    void notifyAdminsPending(inserted as Record<string, unknown>, course, due);
    if (input.guest) {
      sendEnrollmentPendingEmail({
        to: input.guest.email,
        studentName: `${input.guest.firstName} ${input.guest.lastName}`,
        schoolName: course.schoolName,
        courseTitle: course.title,
        amount: formatMoneyL(due.amountCents, due.currency, input.guest.locale),
        statusUrl: statusUrlFor(id),
        locale: input.guest.locale,
      }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "[enroll] pending email not sent"));
    }
  }
  const { data: fresh } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle();
  return {
    ok: true,
    application: (fresh as Record<string, unknown>) ?? (inserted as Record<string, unknown>),
    created: true,
    statusToken: token,
    dueCents: waiting ? 0 : due.amountCents,
    currency: due.currency,
    completion,
  };
}

/**
 * The school lets in someone who hasn't completed the prerequisite (or they
 * have completed it since): what is due is asked for now, and they are told.
 * Once per request; with nothing due the caller enrols them.
 */
export async function approveWaitingEnrollment(
  app: Record<string, unknown>,
  opts: { actorId: string | null; override: boolean },
): Promise<{ ok: true; dueCents: number } | ({ ok: false } & Refusal)> {
  const loaded = await loadEnrollableCourse(app.enroll_course_id, { forCompletion: true });
  if (!loaded.ok) return loaded;
  const { course } = loaded;
  let accountId = (app.applicant_id as string | null) ?? null;
  let due: Awaited<ReturnType<typeof dueNow>>;
  try {
    if (!accountId && app.applicant_email) accountId = (await accountForProvedEmail(app.applicant_email as string))?.id ?? null;
    const refused = prerequisiteRefusal(await missingPrerequisites({ schoolId: course.schoolId, courseIds: [course.id], studentId: accountId }), opts.override);
    if (refused) return { ok: false, ...refused };
    due = await dueNow(await standalonePricing(course.schoolId, course.id), course.schoolId, accountId);
  } catch {
    return { ok: false, status: 503, body: PREREQUISITE_LOOKUP_FAILED };
  }
  const { data: claimed, error } = await supabaseAdmin
    .from("student_applications")
    .update({
      prerequisite_state: "approved",
      prerequisite_approved_by: opts.actorId,
      prerequisite_approved_at: new Date().toISOString(),
      ...(due.amountCents > 0 ? { fee_status: "awaiting_payment", fee_amount_cents: due.amountCents, fee_currency: due.currency } : {}),
    })
    .eq("id", app.id as string)
    .eq("prerequisite_state", "waiting")
    .not("status", "in", "(approved,rejected)")
    .select("*")
    .maybeSingle();
  if (error || !claimed) return { ok: false, status: error ? 503 : 409, body: { error: "This enrollment changed while you were working on it. Refresh and try again." } };
  if (due.amountCents > 0 && opts.actorId) void tellAllowedIn(claimed as Record<string, unknown>, course, due);
  return { ok: true, dueCents: due.amountCents };
}

/** "The school let you in: pay to enroll", to the address they applied with, or in the app. */
async function tellAllowedIn(app: Record<string, unknown>, course: EnrollableCourse, due: { amountCents: number; currency: string }): Promise<void> {
  try {
    if (app.applicant_email) {
      const locale = isLocale(app.applicant_locale) ? (app.applicant_locale as Locale) : course.schoolLocale;
      await sendEnrollmentPendingEmail({ to: app.applicant_email as string, studentName: await personName(app), schoolName: course.schoolName, courseTitle: course.title, amount: formatMoneyL(due.amountCents, due.currency, locale), statusUrl: statusUrlFor(app.id as string), locale });
    } else if (app.applicant_id) {
      await deliver({
        recipients: [{ userId: app.applicant_id as string }],
        type: "enrollment_allowed",
        category: "platform",
        transactional: true,
        title: (l: Locale) => t(l, "notifications.enrollment_allowed.title", { course: course.title }),
        body: (l: Locale) => t(l, "notifications.enrollment_allowed.body", { course: course.title, school: course.schoolName, amount: formatMoneyL(due.amountCents, due.currency, l) }),
        link: `/applications/${app.id as string}`,
        schoolId: course.schoolId,
        dedupeKey: `enrollment_allowed:${app.id as string}`,
      });
    }
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[enroll] could not tell them they were let in");
  }
}

async function findOpenRequest(courseId: string, accountId: string | null, email: string | null): Promise<Record<string, unknown> | null> {
  const base = () =>
    supabaseAdmin
      .from("student_applications")
      .select("*")
      .eq("kind", "enrollment")
      .eq("enroll_course_id", courseId)
      .neq("status", "rejected")
      .order("created_at", { ascending: true })
      .limit(1);
  if (accountId) {
    const data = must(await base().eq("applicant_id", accountId));
    if (data?.[0]) return data[0] as Record<string, unknown>;
  }
  if (email) {
    const data = must(await base().eq("applicant_email", email));
    if (data?.[0]) return data[0] as Record<string, unknown>;
  }
  return null;
}

async function notifyAdminsPending(app: Record<string, unknown>, course: EnrollableCourse, due: { amountCents: number; currency: string }): Promise<void> {
  const name = await personName(app);
  await alertAdmissions({
    schoolId: course.schoolId,
    applicationId: app.id as string,
    type: "enrollment_pending",
    titleKey: "notifications.enrollment_pending.title",
    bodyKey: "notifications.enrollment_pending.body",
    params: (locale) => ({ name, course: course.title, school: course.schoolName, amount: moneyFor(locale, due.amountCents, due.currency) }),
  });
}

async function notifyAdminsWaiting(app: Record<string, unknown>, course: EnrollableCourse, needed: Prerequisite): Promise<void> {
  const name = await personName(app);
  await alertAdmissions({
    schoolId: course.schoolId,
    applicationId: app.id as string,
    type: "enrollment_waiting",
    titleKey: "notifications.enrollment_waiting.title",
    bodyKey: "notifications.enrollment_waiting.body",
    params: () => ({ name, course: course.title, school: course.schoolName, prerequisite: needed.name }),
  });
}

async function personName(app: Record<string, unknown>): Promise<string> {
  if (app.applicant_id) {
    const { data } = await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", app.applicant_id as string).maybeSingle();
    const n = [data?.first_name, data?.last_name].filter(Boolean).join(" ");
    if (n) return n;
  }
  return [app.applicant_first_name, app.applicant_last_name].filter(Boolean).join(" ") || String(app.applicant_email ?? "");
}

// ─── Completing it ──────────────────────────────────────────────────────────

export interface EnrollmentPayment {
  amountCents: number;
  currency: string;
  method: "stripe" | "zelle";
  /** Stripe: the PaymentIntent (the ledger's replay key). Zelle: the reference the admin typed. */
  reference: string | null;
  paidOn?: string | null;
  recordedBy?: string | null;
}

export type CompletionResult =
  | { outcome: "enrolled"; studentId: string; accountCreated: boolean; ledgerEntryId: string | null; email: { status: "sent" | "failed"; accountKind: "sign_in" | "set_up" | null; error?: string } }
  | { outcome: "already_enrolled"; studentId: string | null; ledgerEntryId?: string | null }
  | { outcome: "awaiting_payment" }
  | { outcome: "awaiting_approval" }
  | { outcome: "declined" }
  | { outcome: "blocked"; status: number; code: string; error: string; accountName?: string }
  | { outcome: "error"; status: number; code: string; error: string };

/**
 * Turns a request into an enrolment once nothing is owed for it any more
 * (paid, waived, or free): makes or finds the account, makes them a student
 * of the school (never touching a role they have elsewhere), bills the
 * course's tuition and enrollment fee (idempotent), enrols them in this ONE
 * course, records the payment in the ledger and emails them. Runs once per
 * request (compare-and-set on the status); a second call says "already".
 */
export function completeEnrollment(applicationId: string, opts: { payment?: EnrollmentPayment | null; actorId?: string | null; samePerson?: boolean }): Promise<CompletionResult> {
  // One at a time per request on this instance: a caller arriving while
  // another is enrolling waits, then finds it done (and records its money).
  return inTurn(`enroll:${applicationId}`, () => completeEnrollmentNow(applicationId, opts));
}

const LOOKUP_FAILED: CompletionResult = { outcome: "error", status: 503, code: "lookup_failed", error: "Couldn't look up this enrollment right now. Try again in a moment." };

async function completeEnrollmentNow(applicationId: string, opts: { payment?: EnrollmentPayment | null; actorId?: string | null; samePerson?: boolean }): Promise<CompletionResult> {
  const { data: app, error: appError } = await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle();
  if (appError) return LOOKUP_FAILED;
  if (!app || app.kind !== "enrollment") return { outcome: "error", status: 404, code: "not_found", error: "Enrollment not found" };
  if (app.status === "approved") return paidForEnrolled(applicationId, opts.payment);
  if (app.status === "rejected") return { outcome: "declined" };
  if (app.fee_status === "awaiting_payment") return { outcome: "awaiting_payment" };
  if (app.prerequisite_state === "waiting") return { outcome: "awaiting_approval" };

  const loaded = await loadEnrollableCourse(app.enroll_course_id, { forCompletion: true });
  if (!loaded.ok && loaded.status === 503) return LOOKUP_FAILED;
  if (!loaded.ok || loaded.course.schoolId !== app.school_id) {
    return { outcome: "blocked", status: 409, code: "course_unavailable", error: "The course can't be enrolled in any more (it was removed, moved into a program, or the school is closed). Decline the enrollment and refund any payment." };
  }
  const course = loaded.course;

  // The account: the request's, or the one with the verified email.
  let accountId = (app.applicant_id as string | null) ?? null;
  if (!accountId && app.applicant_email) {
    try {
      const account = await accountForProvedEmail(app.applicant_email as string);
      accountId = account?.id ?? null;
      // Two children asked for with one address before either had an account.
      if (account?.school_id && !opts.samePerson && namesDiffer(fullName({ first_name: app.applicant_first_name, last_name: app.applicant_last_name }), fullName(account))) {
        return { outcome: "blocked", status: 409, code: "account_other_name", error: ACCOUNT_OTHER_NAME, accountName: fullName(account) };
      }
    } catch {
      return { outcome: "error", status: 503, code: "lookup_failed", error: "Couldn't check the student's account right now. Try again in a moment." };
    }
  }
  if (accountId) {
    let check: Awaited<ReturnType<typeof checkEnrollingAccount>>;
    try {
      check = await checkEnrollingAccount(accountId, course.schoolId, course.id);
    } catch {
      return { outcome: "error", status: 503, code: "lookup_failed", error: "Couldn't check the student's account right now. Try again in a moment." };
    }
    if (!check.ok) return { outcome: "blocked", status: check.status, code: String(check.body.code), error: String(check.body.error) };
  }

  // Claim it: only one caller gets past here.
  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await supabaseAdmin
    .from("student_applications")
    .update({ status: "approved", reviewed_by: opts.actorId ?? null, reviewed_at: now })
    .eq("id", applicationId)
    .not("status", "in", "(approved,rejected)")
    .neq("fee_status", "awaiting_payment")
    .select("id")
    .maybeSingle();
  if (claimError) return LOOKUP_FAILED;
  if (!claimed) {
    const { data: cur } = await supabaseAdmin.from("student_applications").select("status, applicant_id, fee_status").eq("id", applicationId).maybeSingle();
    if (cur?.status === "approved") return paidForEnrolled(applicationId, opts.payment);
    if (cur?.status === "rejected") return { outcome: "declined" };
    if (cur?.fee_status === "awaiting_payment") return { outcome: "awaiting_payment" };
    return { outcome: "error", status: 409, code: "changed", error: "This enrollment changed while you were working on it. Refresh and try again." };
  }
  const undo = async () => {
    await supabaseAdmin
      .from("student_applications")
      .update({ status: (app.status as string) || "submitted", reviewed_by: app.reviewed_by ?? null, reviewed_at: app.reviewed_at ?? null })
      .eq("id", applicationId)
      .eq("status", "approved");
  };

  try {
    // 1. The account (created now for someone new: unconfirmed, no password).
    let accountCreated = false;
    if (!accountId) {
      try {
        const made = await ensureApplicantAccount({
          email: app.applicant_email as string,
          firstName: (app.applicant_first_name as string | null) ?? null,
          lastName: (app.applicant_last_name as string | null) ?? null,
          locale: isLocale(app.applicant_locale) ? (app.applicant_locale as string) : null,
        });
        accountId = made.id;
        accountCreated = made.created;
      } catch (err) {
        logger.error({ err: String((err as Error)?.message ?? err) }, "[enroll] could not create the student's account");
        await undo();
        return { outcome: "error", status: 502, code: "account_create_failed", error: "The student's account could not be created. Try again in a moment." };
      }
      if (!accountCreated) {
        // Made a moment ago by someone else: the same rules apply to it.
        const check = await checkEnrollingAccount(accountId, course.schoolId, course.id);
        if (!check.ok) {
          await undo();
          return { outcome: "blocked", status: check.status, code: String(check.body.code), error: String(check.body.error) };
        }
      }
    }
    const studentId = accountId!;
    if (!app.applicant_id) {
      must(await supabaseAdmin.from("student_applications").update({ applicant_id: studentId }).eq("id", applicationId).is("applicant_id", null));
    }

    // 2. A student of this school. Someone with no school yet is made a
    // student here; anyone else keeps their active school and role and gets
    // a student membership here (they switch to it to study).
    const profile = must(await supabaseAdmin.from("profiles").select("school_id").eq("id", studentId).maybeSingle());
    if (!profile?.school_id) {
      must(await supabaseAdmin
        .from("profiles")
        .update({ role: "student", school_id: course.schoolId })
        .eq("id", studentId)
        .is("school_id", null)
        // PostgREST re-applies an or=() filter to the RETURNING rows, so role is selected.
        .or("role.is.null,role.not.in.(super_admin,platform_supervisor)")
        .select("id, role")
        .maybeSingle());
      await upsertMembership(studentId, course.schoolId, "student", { orThrow: true });
    } else {
      await ensureMembership(studentId, course.schoolId, "student", { orThrow: true });
    }
    invalidateCachedProfile(studentId);

    // 3. The charges: the course's tuition and, for the fee option, the
    // enrollment fee (both idempotent; the fee once per school).
    let tuitionPaymentId: string | null = null;
    let feePaymentId: string | null = null;
    let created = false;
    if (await isFeatureEnabled(course.schoolId, "tuition")) {
      const tuition = await ensureCourseTuitionPayment(supabaseTuitionRepo, { schoolId: course.schoolId, studentId, courseId: course.id });
      if (tuition.outcome === "created" || tuition.outcome === "existing") tuitionPaymentId = tuition.paymentId;
      if (tuition.outcome === "created") created = true;
      if (tuition.outcome === "error") throw new Error(tuition.message);
      const pricing = await standalonePricing(course.schoolId, course.id);
      if (pricing.feeCents > 0) {
        const reg = await ensureRegistrationCharge({ schoolId: course.schoolId, studentId, courseId: course.id });
        if (reg.outcome === "created" || reg.outcome === "existing") feePaymentId = reg.paymentId;
        if (reg.outcome === "created") created = true;
        if (reg.outcome === "error") throw new Error(reg.message);
      }
    }

    // 4. Enrolled in this one course (a stand-alone course has nothing to
    // cascade to). A row the school had dropped is made active again only
    // through here, which a self-service request never reaches (refused above).
    const { error: enrolError } = await supabaseAdmin
      .from("course_enrollments")
      .upsert({ course_id: course.id, student_id: studentId, status: "active" }, { onConflict: "course_id,student_id", ignoreDuplicates: true });
    if (enrolError) throw new Error(enrolError.message);
    must(await supabaseAdmin.from("course_enrollments").update({ status: "active" }).eq("course_id", course.id).eq("student_id", studentId).neq("status", "active"));
    if (created) await syncStudentStatuses(course.schoolId, studentId);
    if (tuitionPaymentId) await supabaseAdmin.from("student_applications").update({ tuition_payment_id: tuitionPaymentId }).eq("id", applicationId);

    // 5. The money, in the ledger, against what it paid for.
    let ledgerEntryId: string | null = null;
    // Money taken earlier, when the enrolment couldn't go through (the course
    // was closed, an account rule), and enrolled now by an admin: it used to
    // be recorded nowhere, and the student was billed as if nothing was paid.
    const pay = opts.payment ?? await heldPayment(app as Record<string, unknown>);
    if (pay && pay.amountCents > 0) {
      const target = feePaymentId ?? tuitionPaymentId;
      ledgerEntryId = (opts.payment ? null : await heldAlreadyBooked(app as Record<string, unknown>, studentId, pay, target)) ??
        (await recordEnrollmentPayment(course.schoolId, studentId, pay, target, "Enrollment payment"));
      // Part of it given back in Stripe, or taken back by the bank, while it
      // waited: recorded as refunds of this payment. A failure stops here (the
      // enrolment can be tried again): only logged, the books kept the money.
      if (!opts.payment && pay.method === "stripe" && pay.reference && Number(app.fee_refunded_cents) > 0) {
        const entry = must(await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("source", "stripe").eq("kind", "payment").eq("reference", pay.reference).maybeSingle()) as LedgerRow | null;
        const sc = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", course.schoolId).maybeSingle());
        const account = (sc?.stripe_connect_account_id as string | null) ?? null;
        if (account) {
          const { applyStripeRefund } = await import("./stripeRefunds");
          const list = await getStripe().refunds.list({ payment_intent: pay.reference, limit: 100 }, { stripeAccount: account });
          for (const r of list.data ?? []) await applyStripeRefund(account, r as unknown as Parameters<typeof applyStripeRefund>[1]);
        }
        if (entry) {
          const { carryDisputesToLedger } = await import("./stripeDisputes");
          await carryDisputesToLedger(entry);
        }
      }
    }

    // 6. Tell them (and the school).
    const email = await sendEnrolledEmail({ ...(app as Record<string, unknown>), applicant_id: studentId }, course, studentId, accountCreated, !!(tuitionPaymentId || feePaymentId));
    const name = await personName({ ...(app as Record<string, unknown>), applicant_id: studentId });
    await alertAdmissions({
      schoolId: course.schoolId,
      applicationId,
      type: "student_enrolled",
      titleKey: "notifications.enrollment_done.title",
      bodyKey: pay && pay.amountCents > 0 ? "notifications.enrollment_done.body_paid" : "notifications.enrollment_done.body",
      params: (locale) => ({ name, course: course.title, school: course.schoolName, amount: pay ? moneyFor(locale, pay.amountCents, pay.currency) : "" }),
    });
    // The enrollment fee is this school's one-time registration fee: other
    // requests of theirs here that are waiting for it (asked for before this
    // one was paid) owe nothing more, so they are enrolled too.
    if (feePaymentId) await releaseSettledEnrollmentFees(course.schoolId, studentId, (app.applicant_email as string | null) ?? null, applicationId);
    void logPlatformAction({
      action: "course.self_enrolled",
      performedBy: opts.actorId ?? studentId,
      targetType: "course",
      targetId: course.id,
      targetName: course.title,
      metadata: { schoolId: course.schoolId, applicationId, studentId, paidCents: pay?.amountCents ?? 0, method: pay?.method ?? null },
    });
    return { outcome: "enrolled", studentId, accountCreated, ledgerEntryId, email };
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), applicationId }, "[enroll] enrollment could not be completed");
    await undo();
    return { outcome: "error", status: 500, code: "enroll_failed", error: "The enrollment could not be completed. Try again in a moment." };
  }
}

/**
 * After a student's registration (enrollment) fee exists at a school: their
 * other open enrollment requests there that only wait for that fee are
 * settled (fee no longer required) and completed. Two fee courses asked for
 * before either was paid each asked for the fee, so the student paid it twice.
 */
async function releaseSettledEnrollmentFees(schoolId: string, studentId: string, email: string | null, doneId: string): Promise<void> {
  try {
    const open = () =>
      supabaseAdmin
        .from("student_applications")
        .select("*")
        .eq("kind", "enrollment")
        .eq("school_id", schoolId)
        .eq("fee_status", "awaiting_payment")
        .not("status", "in", "(approved,rejected)")
        .neq("id", doneId);
    const [{ data: byId }, { data: byEmail }] = await Promise.all([
      open().eq("applicant_id", studentId),
      email ? open().eq("applicant_email", email).is("applicant_id", null) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ]);
    const rows = new Map<string, Record<string, unknown>>();
    for (const r of [...(byId ?? []), ...(byEmail ?? [])]) rows.set(r.id as string, r as Record<string, unknown>);
    for (const r of rows.values()) {
      const pricing = await standalonePricing(schoolId, r.enroll_course_id as string).catch(() => null);
      if (!pricing || pricing.mode !== "fee") continue; // a course's price is still owed
      const { data: released } = await supabaseAdmin
        .from("student_applications")
        .update({ fee_status: "not_required" })
        .eq("id", r.id as string)
        .eq("fee_status", "awaiting_payment")
        .select("id")
        .maybeSingle();
      if (!released) continue;
      await closeApplicationCheckout(r);
      await completeEnrollment(r.id as string, {});
    }
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[enroll] could not settle the student's other enrollment requests");
  }
}

/**
 * Someone else finished the enrolment a moment ago (a card payment's
 * "finish it" step and an admin confirming Zelle, at once): the money this
 * caller brought is still recorded, against the same charges. The callers
 * that pass a payment are the one that marked the fee paid (once), or a
 * Stripe payment (recorded once per PaymentIntent whoever records it).
 */
async function paidForEnrolled(applicationId: string, payment: EnrollmentPayment | null | undefined): Promise<CompletionResult> {
  const app = must(await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle());
  const studentId = (app?.applicant_id as string | null) ?? null;
  let ledgerEntryId: string | null = null;
  if (app && studentId && payment && payment.amountCents > 0) {
    // (Without charge_kind there is no registration charge to find.)
    const reg = await again(async () => mustIfThere(await supabaseAdmin
      .from("tuition_payments")
      .select("id")
      .eq("school_id", app.school_id as string)
      .eq("student_id", studentId)
      .eq("charge_kind", "registration")
      .limit(1)));
    const pricing = await standalonePricing(app.school_id as string, app.enroll_course_id as string).catch(() => null);
    const target = pricing && pricing.feeCents > 0 && reg?.[0] ? (reg[0].id as string) : ((app.tuition_payment_id as string | null) ?? null);
    ledgerEntryId = await recordEnrollmentPayment(app.school_id as string, studentId, payment, target, "Enrollment payment");
  }
  return { outcome: "already_enrolled", studentId, ...(ledgerEntryId ? { ledgerEntryId } : {}) } as CompletionResult;
}

/** One payment toward the student's charges (a Stripe PaymentIntent is recorded once, whoever records it). */
/** What was paid for a request that is not enrolled yet (nothing of it is in the ledger). */
async function heldPayment(app: Record<string, unknown>): Promise<EnrollmentPayment | null> {
  const amount = Number(app.fee_amount_cents) || 0;
  if (app.fee_status !== "paid" || amount <= 0) return null;
  const byCard = !!app.fee_stripe_payment_intent_id;
  // A card payment is recorded whole (its refunds beside it); money in hand, less what went back.
  return {
    amountCents: amount,
    currency: String(app.fee_currency ?? "usd").toLowerCase(),
    method: byCard ? "stripe" : "zelle",
    reference: byCard ? (app.fee_stripe_payment_intent_id as string) : ((app.fee_payment_reference as string | null) ?? null),
    paidOn: typeof app.fee_paid_at === "string" ? dayIn(await schoolZone(app.school_id as string), app.fee_paid_at) : null,
  };
}

/** Money in hand that an enrolment cut off half-way had put in the ledger already (a card payment is recognised by its reference). */
async function heldAlreadyBooked(app: Record<string, unknown>, studentId: string, pay: EnrollmentPayment, paymentId: string | null): Promise<string | null> {
  if (pay.method === "stripe" || !app.created_at || !paymentId) return null;
  const rows = must(await supabaseAdmin
    .from("tuition_ledger_entries")
    .select("id")
    .eq("school_id", app.school_id as string)
    .eq("student_id", studentId)
    .eq("payment_id", paymentId)
    .eq("kind", "payment")
    .eq("method", "zelle")
    .eq("amount_cents", pay.amountCents)
    .gte("recorded_at", app.created_at as string)
    .is("voided_at", null)
    .limit(1));
  return (rows?.[0]?.id as string | undefined) ?? null;
}

async function recordEnrollmentPayment(schoolId: string, studentId: string, pay: EnrollmentPayment, paymentId: string | null, note: string): Promise<string | null> {
  try {
    if (pay.method === "stripe" && pay.reference) {
      // Already recorded (by the webhook or the redirect check): no second receipt.
      const { data: seen, error } = await supabaseAdmin.from("tuition_ledger_entries").select("id").eq("source", "stripe").eq("reference", pay.reference).maybeSingle();
      if (error && !isMissingRelation(error)) throw new Error(error.message);
      if (seen) return seen.id as string;
    }
    const entry: LedgerRow = await recordLedgerEntry({
      schoolId,
      studentId,
      kind: "payment",
      amountCents: pay.amountCents,
      currency: pay.currency,
      paymentId,
      method: pay.method === "stripe" ? "online" : "zelle",
      reference: pay.reference,
      note,
      paidOn: pay.paidOn ?? null,
      source: pay.method === "stripe" ? "stripe" : "manual",
      recordedBy: pay.recordedBy ?? null,
      receipt: true,
    });
    void sendPaymentConfirmation(entry);
    return entry.id;
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), studentId }, "[enroll] the enrollment payment could not be recorded in the ledger");
    if (err instanceof LedgerUnavailableError) return null; // tuition-ledger.sql not run yet
    // Money in no book must not look like a finished enrolment: the caller
    // undoes the approval, and Stripe (or the admin) tries again.
    throw err;
  }
}

async function sendEnrolledEmail(
  app: Record<string, unknown>,
  course: EnrollableCourse,
  studentId: string,
  accountCreated: boolean,
  hasCharges: boolean,
): Promise<{ status: "sent" | "failed"; accountKind: "sign_in" | "set_up" | null; error?: string }> {
  const { data: profile } = await supabaseAdmin.from("profiles").select("email, first_name, last_name").eq("id", studentId).maybeSingle();
  const to = ((profile?.email as string | null) ?? (app.applicant_email as string | null) ?? "").trim();
  const locale = isLocale(app.applicant_locale) ? (app.applicant_locale as Locale) : await recipientLocale(studentId);
  const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");
  // In-app, for when they sign in (the e-mail below is the one they need now).
  await deliver({
    recipients: [{ userId: studentId }],
    type: "course_enrolled",
    category: "enrollment",
    title: (l) => t(l, "notifications.course_enrolled.title", { course: course.title }),
    body: (l) => t(l, hasCharges ? "notifications.course_enrolled.body_tuition" : "notifications.course_enrolled.body", { school: course.schoolName }),
    link: hasCharges ? "/dashboard/student/tuition" : "/dashboard/student",
    schoolId: course.schoolId,
    membersOnly: true,
    email: false,
    dedupeKey: `course_enrolled:${app.id as string}`,
    metadata: { applicationId: app.id, courseId: course.id },
  }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "[enroll] in-app notice not stored"));
  let result: { status: "sent" | "failed"; accountKind: "sign_in" | "set_up" | null; error?: string };
  try {
    if (!to) throw new Error("The student has no email address on file");
    // A password set-up link signs the account in: only for an account that
    // belongs to no other school (whose admins have a say too).
    let elsewhere: string[] = [];
    try {
      elsewhere = await otherSchoolsOf(studentId, course.schoolId);
    } catch {
      elsewhere = ["unknown"];
    }
    const link = await accountLinkFor(studentId, to, { allowSetUp: elsewhere.length === 0 });
    await sendCourseEnrolledEmail({
      to,
      studentName: name,
      schoolName: course.schoolName,
      courseTitle: course.title,
      accountUrl: link.url,
      accountKind: link.kind,
      fallbackUrl: link.fallbackUrl,
      expiresInHours: link.expiresInHours,
      tuitionUrl: hasCharges ? `${APP_URL}${linkWithSchool("/dashboard/student/tuition", course.schoolId)}` : null,
      newAccount: accountCreated,
      locale,
    });
    result = { status: "sent", accountKind: link.kind };
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 300);
    logger.warn({ err: message }, "[enroll] enrolled email not sent");
    result = { status: "failed", accountKind: null, error: message };
  }
  await supabaseAdmin
    .from("student_applications")
    .update({ congrats_email_status: result.status, congrats_email_sent_at: result.status === "sent" ? new Date().toISOString() : null, congrats_email_error: result.error ?? null })
    .eq("id", app.id as string);
  return result;
}

// ─── Payments arriving ──────────────────────────────────────────────────────

/**
 * After a fee was marked paid by Zelle (Admissions "Mark Zelle payment
 * received", or a confirmed Zelle report): an enrollment is completed with
 * that money recorded in the ledger. Applications are left alone.
 */
export async function afterEnrollmentFeePaid(applicationId: string, payment: EnrollmentPayment | null, actorId: string | null): Promise<CompletionResult | null> {
  const { data: app, error } = await supabaseAdmin.from("student_applications").select("id, kind").eq("id", applicationId).maybeSingle();
  if (error || !app || app.kind !== "enrollment") return null;
  return completeEnrollment(applicationId, { payment, actorId });
}

/**
 * The hourly job: a course paid for by Zelle, and the server stopped between
 * "paid" and the enrolment. The report said "confirmed" and couldn't be
 * confirmed again, so the money was in no book, the student in no course, and
 * nobody was told (a card payment is sent again by Stripe). Once per server;
 * one that can't be enrolled is the admins' to decide, and they hear of it once.
 */
const paidTried = new Map<string, number>(); // when it may be tried again
export async function finishPaidEnrollments(now = Date.now()): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("student_applications")
    .select("*")
    .eq("kind", "enrollment")
    .eq("status", "submitted")
    .eq("fee_status", "paid")
    .eq("fee_payment_method", "zelle")
    .gt("created_at", new Date(now - 60 * 86_400_000).toISOString())
    .lt("updated_at", new Date(now - 10 * 60_000).toISOString())
    .limit(50);
  // standalone-enrollment.sql not run yet: there are none.
  if (error && ["42703", "PGRST204"].includes(error.code ?? "")) return 0;
  let finished = 0;
  for (const app of must({ data, error }) ?? []) {
    if ((paidTried.get(app.id as string) ?? 0) > now) continue;
    paidTried.set(app.id as string, Infinity);
    const done = await completeEnrollment(app.id as string, {});
    if (done.outcome === "enrolled" || done.outcome === "already_enrolled") finished++;
    // The database or the account service didn't answer: that is nobody's decision, so it is tried again (not every minute).
    else if (done.outcome === "error") paidTried.set(app.id as string, now + 30 * 60_000);
    else if (done.outcome === "blocked") await notifyStuck(app as Record<string, unknown>, Number(app.fee_amount_cents) || 0, String(app.fee_currency ?? "usd"), done);
  }
  return finished;
}

/** The kind of a row (null when standalone-enrollment.sql hasn't run, or no such row). */
export async function applicationKind(applicationId: string | null | undefined): Promise<string | null> {
  if (!applicationId || !UUID.test(applicationId)) return null;
  const { data, error } = await supabaseAdmin.from("student_applications").select("kind").eq("id", applicationId).maybeSingle();
  // Can't be read right now: thrown, so the webhook asks again instead of
  // taking an enrollment for an ordinary application (paid, never enrolled).
  if (error && !enrollSetupMissing(error)) throw new Error(error.message);
  if (error || !data) return null;
  return (data.kind as string | null) ?? null;
}

const piOf = (session: Stripe.Checkout.Session): string =>
  (typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id) ?? session.id;

/**
 * A completed Checkout Session for an enrollment (the webhook, and the
 * "back from Stripe" check). Every claim in its metadata is checked against
 * our row and the school's own Stripe account. The amount due is marked paid
 * once; a second, real payment (two tabs, or Zelle confirmed meanwhile) is
 * never dropped: it is recorded as credit on the student's account and the
 * school's admins are told to refund it or keep it.
 */
export async function onEnrollmentFeeSession(eventAccount: string | null | undefined, session: Stripe.Checkout.Session): Promise<string> {
  const meta = (session.metadata ?? {}) as Record<string, string>;
  const applicationId = meta.applicationId;
  if (meta.type !== "application_fee" || !applicationId || !UUID.test(applicationId)) return "ignored: missing metadata";
  const app = must(await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle());
  if (!app || app.kind !== "enrollment") return "ignored: not an enrollment";
  if (app.school_id !== meta.schoolId) return "ignored: school mismatch";
  const school = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", app.school_id as string).maybeSingle());
  const expected = (school?.stripe_connect_account_id as string | null) ?? null;
  if (!expected || eventAccount !== expected) return "ignored: account mismatch";
  if (session.payment_status !== "paid") return "ignored: not paid";
  const pi = piOf(session);
  const amount = typeof session.amount_total === "number" ? session.amount_total : 0;
  const currency = (session.currency ?? (app.fee_currency as string | null) ?? "usd").toLowerCase();
  if (amount <= 0) return "ignored: no amount";

  // Recorded already (a retried event, or the redirect check got here first).
  const { data: seen, error: seenError } = await supabaseAdmin.from("tuition_ledger_entries").select("id").eq("source", "stripe").eq("reference", pi).maybeSingle();
  if (seenError && !isMissingRelation(seenError)) throw new Error(seenError.message);
  const payment: EnrollmentPayment = { amountCents: amount, currency, method: "stripe", reference: pi };

  if (app.fee_status === "awaiting_payment") {
    if (amount !== Number(app.fee_amount_cents) || currency !== String(app.fee_currency ?? "").toLowerCase()) return "ignored: amount mismatch";
    const marked = await markApplicationFeePaid(applicationId, { method: "stripe", stripeSessionId: session.id, stripePaymentIntentId: pi, notifyAdmins: false });
    if (marked) {
      const done = await completeEnrollment(applicationId, { payment });
      if (done.outcome === "enrolled" || done.outcome === "already_enrolled") return "enrolled";
      // Paid but not enrolled (the course closed, an account rule): the admin decides.
      void notifyStuck(app as Record<string, unknown>, amount, currency, done);
      retryLater(done);
      return `paid, not enrolled: ${done.outcome}`;
    }
    // Lost the race to another payment: this one is a second payment (below).
  }
  if (seen) return "ignored: replay";
  const cur = must(await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle());
  if (!cur) return "ignored: gone";
  if (cur.fee_stripe_payment_intent_id === pi) {
    // This very payment marked it paid; finish what may not have finished.
    await reopenUnfinished(cur as Record<string, unknown>);
    const done = await completeEnrollment(applicationId, { payment });
    retryLater(done);
    return done.outcome === "enrolled" || done.outcome === "already_enrolled" ? "enrolled" : `paid, not enrolled: ${done.outcome}`;
  }
  // A second, real payment. Make sure the first finished (or wait for the
  // one in progress), then keep this one as credit.
  if (cur.status !== "rejected") retryLater(await completeEnrollment(applicationId, {}));
  let after = must(await supabaseAdmin.from("student_applications").select("applicant_id, status").eq("id", applicationId).maybeSingle());
  for (let i = 0; i < 10 && after?.status === "approved" && !after.applicant_id; i++) {
    // Being enrolled on another server right now: its account is attached in a moment.
    await new Promise((r) => setTimeout(r, 300));
    after = must(await supabaseAdmin.from("student_applications").select("applicant_id, status").eq("id", applicationId).maybeSingle());
  }
  const studentId = (after?.applicant_id as string | null) ?? null;
  let entryId: string | null = null;
  if (studentId && after?.status === "approved") {
    entryId = await recordEnrollmentPayment(app.school_id as string, studentId, payment, null, "Second card payment for an enrollment that was already paid: kept as credit");
  }
  const name = await personName(cur as Record<string, unknown>);
  const { data: c } = await supabaseAdmin.from("courses").select("title").eq("id", app.enroll_course_id as string).maybeSingle();
  await alertAdmissions({
    schoolId: app.school_id as string,
    applicationId,
    type: "enrollment_extra_payment",
    titleKey: "notifications.enrollment_extra_payment.title",
    bodyKey: entryId ? "notifications.enrollment_extra_payment.body_credit" : "notifications.enrollment_extra_payment.body_refund",
    params: (locale) => ({ name, course: (c?.title as string | undefined) ?? "", amount: moneyFor(locale, amount, currency), reference: pi }),
    // Money to refund or keep: sent whatever their choices, once per payment.
    category: "tuition",
    transactional: true,
    dedupeKey: `admissions:enrollment_extra_payment:${pi}`,
  });
  logger.warn({ applicationId, ledgerEntryId: entryId }, "[enroll] a second card payment arrived for an enrollment");
  return entryId ? "extra payment kept as credit" : "extra payment: admins asked to refund";
}

/**
 * Approved, paid, but the student never got into the course: the database
 * stopped answering halfway, and undoing the approval failed too. Put back so
 * it is done again (every step of it is safe to repeat). Only once nobody can
 * still be at it: until then Stripe is told to send the payment again.
 */
async function reopenUnfinished(app: Record<string, unknown>): Promise<void> {
  if (app.status !== "approved") return;
  const rows = app.applicant_id
    ? must(await supabaseAdmin.from("course_enrollments").select("student_id").eq("student_id", app.applicant_id as string).eq("course_id", app.enroll_course_id as string).limit(1))
    : [];
  if (rows?.length) return;
  const since = Date.parse(String(app.reviewed_at ?? ""));
  if (Date.now() - since < 2 * 60_000) throw new Error("[enroll] still being enrolled, or stopped a moment ago");
  must(await supabaseAdmin.from("student_applications").update({ status: "submitted", reviewed_by: null, reviewed_at: null }).eq("id", app.id as string).eq("status", "approved").eq("reviewed_at", app.reviewed_at as string).select("id"));
}

/** Something failed that may work in a moment (not a rule, which an admin decides): thrown, so Stripe sends the payment again. */
function retryLater(done: CompletionResult): void {
  if (done.outcome === "error" && done.status >= 500) throw new Error(`[enroll] ${done.code}`);
}

async function notifyStuck(app: Record<string, unknown>, amount: number, currency: string, done: CompletionResult): Promise<void> {
  const name = await personName(app);
  const { data: c } = await supabaseAdmin.from("courses").select("title").eq("id", app.enroll_course_id as string).maybeSingle();
  const reason = "error" in done ? (done as { error: string }).error : done.outcome;
  await alertAdmissions({
    schoolId: app.school_id as string,
    applicationId: app.id as string,
    type: "enrollment_needs_review",
    titleKey: "notifications.enrollment_stuck.title",
    bodyKey: "notifications.enrollment_stuck.body",
    params: (locale) => ({ name, course: (c?.title as string | undefined) ?? "", amount: moneyFor(locale, amount, currency), reason }),
    category: "tuition",
    transactional: true,
  });
}

// ─── Declining ──────────────────────────────────────────────────────────────

/** Admissions "Decline": the request is closed; a guest is emailed with their status link. */
export async function declineEnrollment(app: Record<string, unknown>, reason: string | null, actorId: string | null): Promise<Record<string, unknown> | null> {
  const { data: updated } = await supabaseAdmin
    .from("student_applications")
    .update({ status: "rejected", rejection_reason: reason, reviewed_by: actorId, reviewed_at: new Date().toISOString() })
    .eq("id", app.id as string)
    .not("status", "in", "(approved,rejected)")
    .select()
    .maybeSingle();
  if (!updated) return null;
  // Nothing is owed for a declined enrollment (it can't be re-opened: the
  // person asks again). The status page kept offering "Pay now" and Zelle,
  // the checkout opened, and an open checkout page could still take money.
  if (updated.fee_status === "awaiting_payment") {
    await supabaseAdmin.from("student_applications").update({ fee_status: "not_required" }).eq("id", app.id as string).eq("fee_status", "awaiting_payment");
    (updated as Record<string, unknown>).fee_status = "not_required";
  }
  await closeApplicationCheckout(updated as Record<string, unknown>);
  const { data: c } = await supabaseAdmin.from("courses").select("title").eq("id", app.enroll_course_id as string).maybeSingle();
  const { data: s } = await supabaseAdmin.from("schools").select("name").eq("id", app.school_id as string).maybeSingle();
  let to = (app.applicant_email as string | null) ?? null;
  let locale: Locale = isLocale(app.applicant_locale) ? (app.applicant_locale as Locale) : "en";
  if (!to && app.applicant_id) {
    const { data: p } = await supabaseAdmin.from("profiles").select("email").eq("id", app.applicant_id as string).maybeSingle();
    to = (p?.email as string | null) ?? null;
    locale = await recipientLocale(app.applicant_id as string);
  }
  if (to) {
    sendEnrollmentDeclinedEmail({
      to,
      studentName: await personName(app),
      schoolName: (s?.name as string | undefined) ?? "",
      courseTitle: (c?.title as string | undefined) ?? "",
      reason,
      paid: app.fee_status === "paid",
      statusUrl: app.status_token_hash ? statusUrlFor(app.id as string) : null,
      locale,
    }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "[enroll] declined email not sent"));
  }
  return updated as Record<string, unknown>;
}

/** What the status pages and Admissions show about an enrollment request. */
export async function describeEnrollment(app: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (app.kind !== "enrollment") return null;
  const courseId = (app.enroll_course_id as string | null) ?? null;
  const { data: c } = courseId ? await supabaseAdmin.from("courses").select("*").eq("id", courseId).maybeSingle() : { data: null };
  const pricing = courseId ? await standalonePricing(app.school_id as string, courseId).catch(() => null) : null;
  return {
    course: c ? { id: c.id as string, title: c.title as string } : null,
    enrolled: app.status === "approved",
    declined: app.status === "rejected",
    pricing: pricing ? publicPricing(pricing) : null,
    // Waiting for the school to let them in without the prerequisite.
    waitingApproval: app.prerequisite_state === "waiting" && app.status !== "approved" && app.status !== "rejected",
    prerequisite: c ? publicPrerequisite((await prerequisitesOf("course", [c]).catch(() => null))?.get(c.id as string)) : null,
  };
}

/** The pricing as the public page shows it. */
export function publicPricing(p: StandalonePricing) {
  return {
    mode: p.mode,
    currency: p.currency,
    priceCents: p.priceCents,
    feeCents: p.feeCents,
    feeCurrency: p.feeCurrency,
    installments: p.installments,
    installmentCount: p.installmentCount,
    payByDate: p.payByDate,
    pricingNote: p.pricingNote,
  };
}

/** For the Stripe line item: "Enrollment - Course title". */
export async function enrollmentLineName(app: Record<string, unknown>): Promise<string> {
  const { data: c } = await supabaseAdmin.from("courses").select("title").eq("id", app.enroll_course_id as string).maybeSingle();
  return `Enrollment - ${String((c?.title as string | undefined) ?? "Course").slice(0, 200)}`;
}
