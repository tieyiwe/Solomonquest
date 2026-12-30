import { schoolToday } from "./schoolDay";
import { appUrl } from "./appUrl";
import { linkWithSchool } from "./notificationSchool";
import type Stripe from "stripe";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must, mustIfThere } from "./must";
import { withoutHiddenCourses } from "./deletedPrograms";
import { enrollStudentInCourse } from "./enrollment";
import { ensureMembership, upsertMembership } from "./memberships";
import { invalidateCachedProfile } from "./profileCache";
import { isFeatureEnabled } from "./featureFlags";
import { escapeHtml, sendEmailOrThrow } from "./email";
import { logPlatformAction } from "./auditLog";
import { formatMoneyL, recipientLocale, t } from "../i18n";
import { renderAdmissionEmail, type RenderedEmail } from "./admissionEmail";
import {
  applyProgramOverride,
  detailsFromRow,
  evaluateApplicationFeeSession,
  type AdmissionDetails,
  type AdmissionProfilePlan,
  type NextStep,
  type SchoolFeeConfig,
} from "./admissions";
import { ensureProgramTuitionPayment, isFlexiblePlan, type EnsureTuitionResult, type PlanRow, type TuitionRepo } from "./programTuition";
import { ensureRegistrationCharge } from "./enrollmentCharges";
import { isMissingRelation, syncStudentStatuses } from "./tuitionLedger";
import { alertAdmissions } from "./admissionsAlerts";
import { getStripe, isStripeConfigured } from "./stripe";
import { closeOpenCheckout } from "./checkoutGuard";
import { finishCharge } from "./chargeInstallments";
import { deliver } from "./notifications";
import { schoolRoleOf } from "./tenant";
import { creditAdmissionPayment } from "./admissionPayments";
import { loadSponsor, onSponsoredApproval, sponsorName } from "./sponsorship";

/**
 * Database-side admissions work: what happens when an application is
 * approved (enrolment, tuition, the congratulations email, the bell
 * notification) and when Stripe reports an application fee paid. The rules
 * themselves live in ./admissions.ts and ./programTuition.ts.
 */

export const APP_URL = appUrl();

// ─── Settings loaders ────────────────────────────────────────────────────────

/** The school's admission settings row, or null (never configured, or the migration hasn't run). */
export async function loadSchoolAdmissionSettings(schoolId: string): Promise<Record<string, unknown> | null> {
  const data = mustIfThere(await supabaseAdmin
    .from("school_admission_settings")
    .select("*")
    .eq("school_id", schoolId)
    .maybeSingle());
  return (data as Record<string, unknown> | null) ?? null;
}

export async function loadProgramOverride(programId: string | null | undefined, schoolId: string): Promise<Record<string, unknown> | null> {
  if (!programId) return null;
  const data = mustIfThere(await supabaseAdmin
    .from("program_admission_settings")
    .select("*")
    .eq("program_id", programId)
    .eq("school_id", schoolId)
    .maybeSingle());
  return (data as Record<string, unknown> | null) ?? null;
}

export function feeConfigFromRow(row: Record<string, unknown> | null): SchoolFeeConfig | null {
  if (!row) return null;
  return {
    enabled: row.application_fee_enabled === true,
    amountCents: Number(row.application_fee_cents ?? 0),
    currency: String(row.application_fee_currency ?? "usd"),
  };
}

/**
 * The price of a program or course; null when it has none. Throws when it
 * can't be read: taken for "no price", a student was let in without a bill.
 */
export async function loadProgramPlan(schoolId: string, programId: string): Promise<PlanRow | null> {
  const { data, error } = await supabaseAdmin
    .from("tuition_plans")
    .select("*")
    .eq("school_id", schoolId)
    .eq("program_id", programId)
    .maybeSingle();
  if (error && !isMissingRelation(error)) throw new Error(`price lookup failed: ${error.message}`);
  return (data as PlanRow | null) ?? null;
}

export async function loadCoursePlan(schoolId: string, courseId: string): Promise<PlanRow | null> {
  const { data, error } = await supabaseAdmin
    .from("tuition_plans")
    .select("*")
    .eq("school_id", schoolId)
    .eq("course_id", courseId)
    .maybeSingle();
  if (error && !isMissingRelation(error)) throw new Error(`price lookup failed: ${error.message}`);
  return (data as PlanRow | null) ?? null;
}

// Ids from our own rows; checked anyway since they go into a PostgREST or() filter.
const ID_RE = /^[A-Za-z0-9_-]+$/;

export const supabaseTuitionRepo: TuitionRepo = {
  findProgramPlan: loadProgramPlan,
  today: (schoolId) => schoolToday(schoolId),
  findCoursePlan: loadCoursePlan,
  async findPayment(studentId, planId, scope) {
    // Same plan, or the same program / course under an earlier plan (a
    // replaced plan must not bill an enrolled student twice).
    const ors = [`tuition_plan_id.eq.${planId}`];
    if (scope?.programId && ID_RE.test(scope.programId)) ors.push(`program_id.eq.${scope.programId}`);
    else if (scope?.courseId && ID_RE.test(scope.courseId)) ors.push(`course_id.eq.${scope.courseId}`);
    const { data, error } = await supabaseAdmin
      .from("tuition_payments")
      .select("id, amount_cents, currency")
      .eq("student_id", studentId)
      .or(ors.join(","))
      .neq("status", "failed")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    // "Not billed yet" would bill them a second time: stop instead.
    if (error) throw new Error(`tuition lookup failed: ${error.message}`);
    if (data) await finishCharge(data.id as string);
    return (data as { id: string; amount_cents: number; currency: string | null } | null) ?? null;
  },
  async findIncludedRegistration(studentId, programId) {
    const { data, error } = await supabaseAdmin
      .from("tuition_payments")
      .select("amount_cents")
      .eq("student_id", studentId)
      .eq("charge_kind", "registration")
      .eq("part_of_program_id", programId)
      .neq("status", "failed")
      .maybeSingle();
    // Billing the full price on top of the fee would overcharge: stop instead.
    if (error) throw new Error(`registration lookup failed: ${error.message}`);
    return Number((data as { amount_cents?: number } | null)?.amount_cents ?? 0);
  },
  async insertPayment(row) {
    const { data, error } = await supabaseAdmin.from("tuition_payments").insert(row).select("id").single();
    if (error) logger.error({ err: error }, "[admissions] failed to create tuition payment");
    return (data as { id: string } | null) ?? null;
  },
  async insertInstallments(rows) {
    const { error } = await supabaseAdmin.from("tuition_installments").insert(rows);
    // 23505: another request found the charge without them and wrote them (finishCharge).
    if (!error || error.code === "23505") return true;
    logger.error({ err: error }, "[admissions] failed to create tuition installments");
    return false;
  },
  async deletePayment(id) {
    await supabaseAdmin.from("tuition_payments").delete().eq("id", id);
  },
};

// ─── Congratulations email ──────────────────────────────────────────────────

function overrideFromRow(row: Record<string, unknown> | null): { congratsMessage: string | null; nextSteps: NextStep[] | null } | null {
  if (!row) return null;
  return {
    congratsMessage: (row.congrats_message as string | null) ?? null,
    nextSteps: Array.isArray(row.next_steps) ? (row.next_steps as NextStep[]) : null,
  };
}

/** The details used for one program: the school's, with that program's overrides on top. */
export async function effectiveDetails(schoolId: string, programId: string | null | undefined): Promise<AdmissionDetails> {
  const [settings, override] = await Promise.all([loadSchoolAdmissionSettings(schoolId), loadProgramOverride(programId, schoolId)]);
  return applyProgramOverride(detailsFromRow(settings), overrideFromRow(override));
}

// ─── The account link in the email (the invitation) ─────────────────────────

/** Where an admitted student lands once signed in (their school's student dashboard). */
export const STUDENT_HOME = "/dashboard/student";

/**
 * How long a password set-up link lasts. Supabase sets this ("Email OTP
 * expiration", 1 hour by default, at most 24); set ACCOUNT_LINK_EXPIRY_HOURS
 * to the same value so the email states it correctly.
 */
export const ACCOUNT_LINK_EXPIRY_HOURS = Math.min(24 * 7, Math.max(1, Math.round(Number(process.env.ACCOUNT_LINK_EXPIRY_HOURS) || 1)));

export function signInUrl(home: string = STUDENT_HOME): string {
  return `${APP_URL}/auth/login?redirect=${encodeURIComponent(home)}`;
}

/** The sign-in page opened on "Forgot password?": always works, never expires. */
export function newLinkUrl(home: string = STUDENT_HOME): string {
  return `${APP_URL}/auth/login?reset=1&redirect=${encodeURIComponent(home)}`;
}

export interface AccountLink {
  kind: "sign_in" | "set_up";
  url: string;
  /** set_up only: where to get a new link once this one expires. */
  fallbackUrl: string | null;
  expiresInHours: number | null;
  /** Set when a set-up link was needed but couldn't be made (the sign-in link is used instead). */
  warning?: string;
}

const signInLink = (warning?: string, home?: string): AccountLink => ({
  kind: "sign_in",
  url: signInUrl(home),
  fallbackUrl: null,
  expiresInHours: null,
  ...(warning ? { warning } : {}),
});

/**
 * The account step for an applicant. Someone who has signed in before with a
 * confirmed email gets "Go to your student dashboard" (the sign-in page,
 * which then opens their dashboard). Someone who never signed in, or whose
 * email isn't confirmed (an account made for them, by invite or magic link),
 * gets a one-time Supabase recovery link to choose a password; opening it
 * also confirms their email. It lands on /auth/reset-password, which sends
 * them on to their student dashboard.
 *
 * Generating a recovery link replaces any earlier one for that account, so
 * each call (approval, Resend, Copy link) makes the previous link stop
 * working. `allowSetUp: false` never makes one (sign-in link only).
 */
export async function accountLinkFor(applicantId: string, email: string, opts: { allowSetUp?: boolean; home?: string } = {}): Promise<AccountLink> {
  const home = opts.home ?? STUDENT_HOME;
  type AuthInfo = { email?: string | null; email_confirmed_at?: string | null; last_sign_in_at?: string | null };
  let authUser = null as AuthInfo | null;
  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(applicantId);
    if (error) throw error;
    authUser = (data?.user as unknown as AuthInfo | null) ?? null;
  } catch (err) {
    logger.warn({ err }, "[admissions] could not check the applicant's sign-in state; using the sign-in link");
    return signInLink(undefined, home);
  }
  if (!authUser) return signInLink(undefined, home);
  const needsSetUp = !authUser.email_confirmed_at || !authUser.last_sign_in_at;
  if (!needsSetUp || opts.allowSetUp === false) return signInLink(undefined, home);

  try {
    const { data, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email: authUser.email || email,
      options: { redirectTo: `${APP_URL}/auth/reset-password?next=${encodeURIComponent(home)}` },
    });
    if (error) throw error;
    const url = data?.properties?.action_link;
    if (!url || !/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(url)) throw new Error("Supabase returned no usable link");
    return { kind: "set_up", url, fallbackUrl: newLinkUrl(home), expiresInHours: ACCOUNT_LINK_EXPIRY_HOURS };
  } catch (err: any) {
    logger.error({ err }, "[admissions] could not create a password set-up link; using the sign-in link");
    return signInLink(`Could not create a password set-up link (${String(err?.message ?? err).slice(0, 200)}). The student was sent the sign-in link; they can use "Forgot password?" there.`, home);
  }
}

// ─── Congratulations email ──────────────────────────────────────────────────

export interface CongratsEmailResult {
  status: "sent" | "failed";
  error?: string;
  sentAt?: string;
  /** Where it went (or would have gone). */
  to?: string | null;
  /** The language it was written in. */
  locale?: string;
  /** The account step it carried. */
  accountKind?: "sign_in" | "set_up";
  /** e.g. a set-up link couldn't be made, so the sign-in link was sent. */
  warning?: string;
}

interface BuiltEmail {
  rendered: RenderedEmail;
  to: string | null;
  locale: string;
  account: AccountLink;
}

/** The courses an application is about: the ones picked, else the program's. */
async function applicationCourseIds(app: Record<string, unknown>): Promise<string[]> {
  // Can't be read is not "chose none": the student was approved into no course.
  const selections = must(await supabaseAdmin
    .from("application_course_selections")
    .select("course_id")
    .eq("application_id", app.id as string));
  const ids = (selections ?? []).map((s) => s.course_id as string);
  if (ids.length === 0 && app.program_id) {
    const programCourses = must(await supabaseAdmin
      .from("courses")
      .select("id")
      .eq("program_id", app.program_id as string)
      .eq("school_id", app.school_id as string));
    return (programCourses ?? []).map((c) => c.id as string);
  }
  return ids;
}

/** The earliest current or upcoming term the application's courses belong to. */
async function termFor(schoolId: string, courseIds: string[]): Promise<{ name: string; startDate: string | null } | null> {
  if (courseIds.length === 0) return null;
  try {
    const { data: courses, error } = await supabaseAdmin.from("courses").select("term_id").eq("school_id", schoolId).in("id", courseIds);
    if (error) return null;
    const termIds = Array.from(new Set((courses ?? []).map((c) => (c as { term_id?: string | null }).term_id).filter(Boolean))) as string[];
    if (termIds.length === 0) return null;
    const { data: terms } = await supabaseAdmin
      .from("terms")
      .select("name, start_date, status")
      .eq("school_id", schoolId)
      .in("id", termIds)
      .order("start_date", { ascending: true });
    const current = (terms ?? []).filter((x) => x.status === "active" || x.status === "upcoming");
    const term = current[0] ?? null;
    return term ? { name: term.name as string, startDate: (term.start_date as string | null) ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * Builds the email for an approved application. `account: "preview"` never
 * creates a sign-in credential: it shows the step the student got, with a
 * link that is safe to display.
 */
async function buildCongratsEmail(app: Record<string, unknown>, opts: { account?: AccountLink | "preview" } = {}): Promise<BuiltEmail> {
  const schoolId = app.school_id as string;
  const programId = (app.program_id as string | null) ?? null;

  const [{ data: profile }, locale, { data: school }, { data: program }, details, plan, courseIds] = await Promise.all([
    supabaseAdmin.from("profiles").select("id, email, first_name, last_name").eq("id", app.applicant_id as string).maybeSingle(),
    recipientLocale(app.applicant_id as string),
    supabaseAdmin.from("schools").select("name, logo_url").eq("id", schoolId).maybeSingle(),
    programId
      ? supabaseAdmin.from("programs").select("*").eq("id", programId).maybeSingle()
      : Promise.resolve({ data: null as { name: string; start_date?: string | null } | null }),
    effectiveDetails(schoolId, programId),
    programId ? loadProgramPlan(schoolId, programId).catch(() => null) : Promise.resolve(null),
    applicationCourseIds(app),
  ]);
  const [term, sponsor] = await Promise.all([termFor(schoolId, courseIds), app.sponsored === true ? loadSponsor(app.id as string).catch(() => null) : null]);

  // Empty name: the template greets them without one, in their language.
  const studentName = profile ? [profile.first_name, profile.last_name].filter(Boolean).join(" ") : "";
  const email = ((profile?.email as string | null) ?? "").trim() || null;

  let tuition: Parameters<typeof renderAdmissionEmail>[0]["tuition"] = null;
  if (plan && plan.amount_cents > 0) {
    tuition = {
      amountCents: plan.amount_cents,
      currency: plan.currency || "usd",
      installmentCount: plan.allow_full_payment || !plan.allow_installments ? 1 : plan.installment_count,
      flexible: isFlexiblePlan(plan),
      pricingNote: ((plan as unknown as Record<string, unknown>).pricing_note as string | null) ?? null,
      // Opens in this school (?school=): an applicant who already works in another school lands on the right balance.
      url: `${APP_URL}${linkWithSchool("/dashboard/student/tuition", schoolId)}`,
    };
  }

  let account: AccountLink;
  if (opts.account === "preview") {
    const kind = app.congrats_email_account_kind === "set_up" ? "set_up" : "sign_in";
    account =
      kind === "set_up"
        ? { kind, url: newLinkUrl(), fallbackUrl: newLinkUrl(), expiresInHours: ACCOUNT_LINK_EXPIRY_HOURS }
        : signInLink();
  } else {
    account = opts.account ?? (email ? await accountLinkFor(app.applicant_id as string, email) : signInLink());
  }

  const rendered = renderAdmissionEmail({
    details,
    studentName,
    programName: (program?.name as string | undefined) ?? null,
    school: { name: (school?.name as string) ?? "Your school", logoUrl: (school?.logo_url as string | null) ?? null },
    tuition,
    term,
    programStartDate: (program?.start_date as string | null | undefined) ?? null,
    account: {
      kind: account.kind,
      url: account.url,
      fallbackUrl: account.fallbackUrl,
      expiresInHours: account.expiresInHours ?? undefined,
      email,
    },
    sponsor: sponsor && !sponsor.ended_at ? { name: sponsorName(sponsor), percent: sponsor.percent, hasAccess: !!sponsor.linked_student_id } : null,
    locale,
  });
  return { rendered, to: email, locale, account };
}

/** Replaces a one-time link with the always-safe "get a new link" page before the email is stored. */
function redactLink(text: string, url: string, replacement: string): string {
  if (!url) return text;
  return text.split(escapeHtml(url)).join(escapeHtml(replacement)).split(url).join(replacement);
}

/**
 * Sends the congratulations email for an approved application and records
 * the outcome on the application. Never throws: approval must not fail
 * because email did. Each call makes a fresh account link.
 */
export async function sendCongratulationsEmail(app: Record<string, unknown>): Promise<CongratsEmailResult> {
  let result: CongratsEmailResult;
  let built: BuiltEmail | null = null;
  try {
    built = await buildCongratsEmail(app);
    if (!built.to) throw new Error("The applicant has no email address on file");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(built.to)) throw new Error(`"${built.to}" is not a valid email address`);
    await sendEmailOrThrow(built.to, built.rendered.subject, built.rendered.html, built.rendered.text);
    result = { status: "sent", sentAt: new Date().toISOString() };
  } catch (err: any) {
    // Not written yet: the database, whose words say nothing to an admin. Else the mail service's own.
    const message = built ? String(err?.message ?? err ?? "Unknown error").slice(0, 500) : "The email could not be prepared. Send it again in a moment.";
    logger.error({ err, applicationId: app.id }, "[admissions] congratulations email could not be sent");
    result = { status: "failed", error: message };
  }
  if (built) {
    result.to = built.to;
    result.locale = built.locale;
    result.accountKind = built.account.kind;
    if (built.account.warning) result.warning = built.account.warning;
  }

  const { error } = await supabaseAdmin
    .from("student_applications")
    .update({
      congrats_email_status: result.status,
      congrats_email_sent_at: result.sentAt ?? null,
      congrats_email_error: result.error ?? null,
    })
    .eq("id", app.id as string);
  if (error) logger.warn({ err: error }, "[admissions] could not record congratulations email status");

  // What was sent, for the admin's "Preview email" (admissions-flow.sql). A
  // one-time set-up link is never stored: it's swapped for the "get a new
  // link" page. Separate update, so a database without these columns still
  // records the status above.
  if (built) {
    const safe = built.account.kind === "set_up" ? newLinkUrl() : built.account.url;
    const { error: storeError } = await supabaseAdmin
      .from("student_applications")
      .update({
        congrats_email_to: built.to,
        congrats_email_locale: built.locale,
        congrats_email_account_kind: built.account.kind,
        congrats_email_subject: built.rendered.subject,
        congrats_email_html: redactLink(built.rendered.html, built.account.url, safe),
      })
      .eq("id", app.id as string);
    if (storeError) logger.info({ err: storeError }, "[admissions] email copy not stored (run admissions-flow.sql)");
  }

  return result;
}

/** The email as the student got it (stored copy), or re-rendered when no copy was stored. */
export async function congratulationsEmailPreview(app: Record<string, unknown>): Promise<{ subject: string; html: string; stored: boolean; to: string | null; locale: string | null; accountKind: "sign_in" | "set_up" | null }> {
  if (typeof app.congrats_email_html === "string" && app.congrats_email_html) {
    return {
      subject: (app.congrats_email_subject as string | null) ?? "",
      html: app.congrats_email_html,
      stored: true,
      to: (app.congrats_email_to as string | null) ?? null,
      locale: (app.congrats_email_locale as string | null) ?? null,
      accountKind: (app.congrats_email_account_kind as "sign_in" | "set_up" | null) ?? null,
    };
  }
  const built = await buildCongratsEmail(app, { account: "preview" });
  return { subject: built.rendered.subject, html: built.rendered.html, stored: false, to: built.to, locale: built.locale, accountKind: null };
}

// ─── Approval side effects ──────────────────────────────────────────────────

/** What an admin sees after approving: who, where, and what happened. */
export interface AdmissionSummary {
  applicationId: string;
  status: string;
  student: { id: string; name: string; email: string | null; role: string | null };
  school: { id: string; name: string };
  program: { id: string; name: string } | null;
  enrolment: { courseCount: number; courses: { id: string; title: string }[] };
  tuition: { amountCents: number; currency: string; installmentCount: number | null; flexible?: boolean } | null;
  email: {
    status: "sent" | "failed" | null;
    sentAt: string | null;
    error: string | null;
    to: string | null;
    locale: string | null;
    accountKind: "sign_in" | "set_up" | null;
  };
}

export interface ApprovalOutcome {
  tuition: EnsureTuitionResult;
  congratsEmail: CongratsEmailResult;
  profile: { action: "make_student" | "keep_role" | "add_student"; role: string | null; movedFromOtherSchool: boolean };
  admission: AdmissionSummary;
}

/**
 * Reads where an approved applicant stands now (no side effects): the
 * courses of this application they're actively enrolled in, the tuition
 * record, and the congratulations email.
 */
export async function describeAdmission(app: Record<string, unknown>): Promise<AdmissionSummary> {
  const schoolId = app.school_id as string;
  const applicantId = (app.applicant_id as string | null) ?? null;
  const programId = (app.program_id as string | null) ?? null;
  const picked = await applicationCourseIds(app);

  // The application's courses, plus the rest of their programs (enrolment cascades).
  const { data: pickedCourses } = picked.length
    ? await supabaseAdmin.from("courses").select("id, program_id").eq("school_id", schoolId).in("id", picked)
    : { data: [] as { id: string; program_id: string | null }[] };
  const programIds = Array.from(
    new Set([programId, ...(pickedCourses ?? []).map((c) => (c as { program_id?: string | null }).program_id ?? null)].filter(Boolean))
  ) as string[];
  const { data: programCourses } = programIds.length
    ? await supabaseAdmin.from("courses").select("id").eq("school_id", schoolId).in("program_id", programIds)
    : { data: [] as { id: string }[] };
  const candidateIds = Array.from(new Set([...picked, ...(programCourses ?? []).map((c) => c.id as string)]));

  // A guest application (apply-first-join.sql) gets its account on approval:
  // until it is attached, the applicant is who the application names.
  const noAccount = Promise.resolve({ data: null });
  const [{ data: enrolled }, { data: profile }, { data: school }, { data: program }, { data: payment }] = await Promise.all([
    candidateIds.length && applicantId
      ? supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", applicantId).eq("status", "active").in("course_id", candidateIds)
      : Promise.resolve({ data: [] as { course_id: string }[] }),
    applicantId ? supabaseAdmin.from("profiles").select("id, first_name, last_name, email, role").eq("id", applicantId).maybeSingle() : noAccount,
    supabaseAdmin.from("schools").select("id, name").eq("id", schoolId).maybeSingle(),
    programId ? supabaseAdmin.from("programs").select("id, name").eq("id", programId).maybeSingle() : Promise.resolve({ data: null }),
    app.tuition_payment_id
      ? supabaseAdmin.from("tuition_payments").select("amount_cents, currency, installment_count, payment_method").eq("id", app.tuition_payment_id as string).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const enrolledIds = (enrolled ?? []).map((e) => e.course_id as string);
  const { data: courseRows } = enrolledIds.length
    ? await supabaseAdmin.from("courses").select("id, title").in("id", enrolledIds).order("title")
    : { data: [] as { id: string; title: string }[] };

  const p = profile as Record<string, unknown> | null;
  const pay = payment as Record<string, unknown> | null;
  return {
    applicationId: app.id as string,
    status: app.status as string,
    student: {
      id: applicantId ?? "",
      name: p ? [p.first_name, p.last_name].filter(Boolean).join(" ") : [app.applicant_first_name, app.applicant_last_name].filter(Boolean).join(" "),
      email: (p?.email as string | null) ?? (app.applicant_email as string | null | undefined) ?? null,
      role: (p?.role as string | null) ?? null,
    },
    school: { id: schoolId, name: (school?.name as string | undefined) ?? "" },
    program: program ? { id: (program as { id: string }).id, name: (program as { name: string }).name } : null,
    enrolment: {
      courseCount: enrolledIds.length,
      courses: (courseRows ?? []).slice(0, 50).map((c) => ({ id: c.id as string, title: c.title as string })),
    },
    tuition: pay
      ? {
          amountCents: Number(pay.amount_cents ?? 0),
          currency: ((pay.currency as string | null) || "usd").toLowerCase(),
          installmentCount: (pay.installment_count as number | null) ?? null,
          flexible: pay.payment_method === "flexible",
        }
      : null,
    email: {
      status: (app.congrats_email_status as "sent" | "failed" | null) ?? null,
      sentAt: (app.congrats_email_sent_at as string | null) ?? null,
      error: (app.congrats_email_error as string | null) ?? null,
      to: (app.congrats_email_to as string | null) ?? (p?.email as string | null) ?? (app.applicant_email as string | null | undefined) ?? null,
      locale: (app.congrats_email_locale as string | null) ?? null,
      accountKind: (app.congrats_email_account_kind as "sign_in" | "set_up" | null) ?? null,
    },
  };
}

/** The words an admin reads: never the database's. */
const NOT_BILLED: EnsureTuitionResult = { outcome: "error", message: "The tuition could not be created. Try again in a moment." };

/**
 * Runs once per approval (the caller makes sure the status actually changed
 * and has already checked the profile plan): enrols the student, makes them
 * a student of the school (never demoting staff), creates the program's
 * tuition record, notifies them in-app and emails them.
 *
 * Throws when any of the first three couldn't be done (the caller takes the
 * approval back, and approving again is safe): the admin was told "approved"
 * and the student stood outside the school, in no course or without a bill,
 * with nothing left that would put it right.
 */
export async function runApprovalSideEffects(app: Record<string, unknown>, plan: AdmissionProfilePlan, opts: { newAccount?: boolean } = {}): Promise<ApprovalOutcome> {
  const applicationId = app.id as string;
  const applicantId = app.applicant_id as string;
  const schoolId = app.school_id as string;

  // 1. Make them a student of this school first, so their language falls
  // back to this school's and the enrolments below sit in their school.
  let profileOutcome: ApprovalOutcome["profile"] = { action: "keep_role", role: null, movedFromOtherSchool: false };
  if (plan.action === "make_student") {
    // Guarded: only an account that is a student or has no role is changed,
    // whatever happened since the plan was made.
    const changed = must(await supabaseAdmin
      .from("profiles")
      .update({ role: "student", school_id: schoolId })
      .eq("id", applicantId)
      .or("role.is.null,role.eq.student")
      // PostgREST re-applies an or=() filter to the RETURNING rows, so the
      // column it tests must be selected (or the update fails with 42703).
      .select("id, role")
      .maybeSingle());
    // A student of another school keeps that membership too (they can
    // switch back); this school becomes their active one. A role they have
    // HERE other than student (an admin, the owner, a teacher) is never
    // overwritten: upsertMembership replaces the role.
    const roleHere = changed ? await schoolRoleOf(applicantId, schoolId) : null;
    if (changed && (!roleHere || roleHere === "student")) await upsertMembership(applicantId, schoolId, "student", { orThrow: true });
    invalidateCachedProfile(applicantId);
    profileOutcome = { action: changed ? "make_student" : "keep_role", role: changed ? "student" : null, movedFromOtherSchool: !!changed && plan.movedFromOtherSchool };
    if (changed && plan.movedFromOtherSchool) {
      logPlatformAction({
        action: "applications.student_moved_school",
        performedBy: (app.reviewed_by as string | undefined) ?? undefined,
        targetType: "user",
        targetId: applicantId,
        metadata: { applicationId, toSchoolId: schoolId },
      });
    }
  } else if (plan.action === "keep_role") {
    profileOutcome = { action: "keep_role", role: plan.role, movedFromOtherSchool: false };
  } else if (plan.action === "add_student") {
    // Staff, a teacher or a parent of another school: a student membership
    // here (never replacing a role they may have been given here meanwhile),
    // and their active school and roles elsewhere stay as they are. A role
    // with no school at all starts working here as a student.
    must(await supabaseAdmin
      .from("profiles")
      .update({ role: "student", school_id: schoolId })
      .eq("id", applicantId)
      .is("school_id", null)
      .or("role.is.null,role.not.in.(super_admin,platform_supervisor)")
      .select("id, role")
      .maybeSingle());
    await ensureMembership(applicantId, schoolId, "student", { orThrow: true });
    invalidateCachedProfile(applicantId);
    profileOutcome = { action: "add_student", role: "student", movedFromOtherSchool: false };
  }

  // 2. Tuition for a priced program + the registration fee (idempotent).
  // Before enrolment, so the enrolment step finds these charges in place.
  const tuition = await ensureTuitionForApplication(app);
  if (tuition.outcome === "error") throw new Error("the tuition could not be billed");
  // What was already paid to complete the admission comes off that bill.
  const { data: billed } = await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle();
  await creditAdmissionPayment((billed as Record<string, unknown> | null) ?? app);

  // 3. Enrol in the selected courses (each cascades to its program's other
  // courses; a stand-alone course's own price is charged there). Not in those
  // of a program in Deleted programs, when they chose from others as well.
  const courseIds = (await withoutHiddenCourses((await applicationCourseIds(app)).map((course_id) => ({ course_id })))).map((c) => c.course_id);
  for (const courseId of courseIds) await enrollStudentInCourse(courseId, applicantId);

  // 4. In-app notification.
  const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", schoolId).maybeSingle();
  // Through the shared delivery (lib/notifications.ts): the row carries the
  // school and its link opens in it (a student of several schools), once.
  // In-app only: the congratulations email below is the email.
  const owes = tuition.outcome === "created" || tuition.outcome === "existing";
  await deliver({
    recipients: [{ userId: applicantId }],
    type: "application_approved",
    category: "applications",
    transactional: true,
    email: false,
    title: (l) => t(l, "notifications.application_approved.title", { school: (school?.name as string) ?? t(l, "notifications.common.your_school") }),
    body: (l) => t(l, owes ? "notifications.application_approved.body_tuition" : "notifications.application_approved.body"),
    link: owes ? "/dashboard/student/tuition" : "/dashboard/student",
    schoolId,
    metadata: { applicationId },
    dedupeKey: `application_approved:${applicationId}`,
  }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "[applications] Failed to create approval notification"));

  // 5. A sponsored student's sponsor: their account, access and email. Before
  // the student's letter, which says what the sponsor can see.
  if (app.sponsored === true) await onSponsoredApproval(app, { newAccount: opts.newAccount === true });

  // 6. The school's congratulations email (with the account link).
  const congratsEmail = await sendCongratulationsEmail(app);

  const { data: refreshed } = await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle();
  const admission = await describeAdmission((refreshed as Record<string, unknown> | null) ?? app);
  return { tuition, congratsEmail, profile: profileOutcome, admission };
}

export async function ensureTuitionForApplication(app: Record<string, unknown>): Promise<EnsureTuitionResult> {
  const schoolId = app.school_id as string;
  if (!(await isFeatureEnabled(schoolId, "tuition"))) return { outcome: "free" };
  // The one-time registration fee (once per school; a no-op when none is set
  // or fees-and-tuition.sql hasn't run). First: when it is part of the
  // program's price, the tuition is what's left of that price.
  const registration = await ensureRegistrationCharge({
    schoolId,
    studentId: app.applicant_id as string,
    programId: (app.program_id as string | null) ?? null,
  }).catch((err) => ({ outcome: "error" as const, message: String((err as Error)?.message ?? err) }));
  if (registration.outcome === "error") {
    logger.error({ err: registration.message, applicationId: app.id }, "[applications] registration fee not created");
    return NOT_BILLED;
  }
  const result = await ensureProgramTuitionPayment(supabaseTuitionRepo, {
    schoolId,
    studentId: app.applicant_id as string,
    programId: (app.program_id as string | null) ?? null,
  }).catch((err): EnsureTuitionResult => ({ outcome: "error", message: String((err as Error)?.message ?? err) }));
  if ((result.outcome === "created" || result.outcome === "existing") && app.tuition_payment_id !== result.paymentId) {
    const { error } = await supabaseAdmin.from("student_applications").update({ tuition_payment_id: result.paymentId }).eq("id", app.id as string);
    if (error) return NOT_BILLED;
  }
  if (result.outcome === "error") {
    logger.error({ applicationId: app.id, message: result.message }, "[applications] tuition not created");
    return NOT_BILLED;
  }
  if (result.outcome === "created" || registration.outcome === "created") {
    await syncStudentStatuses(schoolId, app.applicant_id as string);
  }
  return result;
}

// ─── Application fee webhook ────────────────────────────────────────────────

/**
 * Handles a Checkout Session tagged `type: application_fee`. Returns a short
 * description of what happened (for logs/tests); never throws for a bad or
 * foreign session -- those are acknowledged and ignored.
 */
export async function handleApplicationFeeSession(
  eventAccount: string | null | undefined,
  session: Stripe.Checkout.Session
): Promise<string> {
  const applicationId = session.metadata?.applicationId;
  if (!applicationId) return "ignored: missing applicationId";

  // A failed read throws (Stripe asks again); it isn't "no such application".
  const application = must(await supabaseAdmin
    .from("student_applications")
    .select("id, school_id, fee_status, fee_amount_cents, fee_currency, fee_stripe_payment_intent_id")
    .eq("id", applicationId)
    .maybeSingle());

  const schoolId = (application?.school_id as string | undefined) ?? null;
  const school = schoolId
    ? must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", schoolId).maybeSingle())
    : null;

  const decision = evaluateApplicationFeeSession({
    eventAccount,
    session: {
      id: session.id,
      payment_status: session.payment_status,
      amount_total: session.amount_total,
      currency: session.currency,
      metadata: (session.metadata as Record<string, string>) ?? null,
    },
    application: application as never,
    schoolAccountId: (school?.stripe_connect_account_id as string | null) ?? null,
  });

  if (decision.action !== "mark_paid") {
    logger.warn({ applicationId, sessionId: session.id, reason: decision.reason }, "[stripe] application fee session ignored");
    // A real second payment (two tabs, or paid by Zelle meanwhile), not a
    // retried event: the money was taken, so the school must refund it.
    const pi = (typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id) ?? session.id;
    const secondPayment =
      application && schoolId && session.payment_status === "paid" && eventAccount && eventAccount === school?.stripe_connect_account_id &&
      (application.fee_status === "paid" || application.fee_status === "waived") && application.fee_stripe_payment_intent_id !== pi;
    if (secondPayment && typeof session.amount_total === "number") {
      // Told once per payment (dedupeKey), even when Stripe retries the event.
      void alertAdmissions({
        schoolId: schoolId!,
        applicationId,
        type: "application_fee_paid_twice",
        titleKey: "notifications.application_fee_paid_twice.title",
        bodyKey: "notifications.application_fee_paid_twice.body",
        params: (locale) => ({ amount: formatMoneyL(session.amount_total as number, (session.currency as string | null) ?? "usd", locale), reference: pi }),
        category: "tuition",
        transactional: true,
        dedupeKey: `admissions:application_fee_paid_twice:${pi}`,
      });
      return "ignored: second payment, admins told to refund";
    }
    return `ignored: ${decision.reason}`;
  }

  // Conditional on still awaiting payment, so two concurrent deliveries of
  // the same event can't both "pay" it (and paid_at never moves forward).
  const updated = await markApplicationFeePaid(applicationId, {
    method: "stripe",
    stripeSessionId: session.id,
    stripePaymentIntentId:
      typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
  });
  if (!updated) return "ignored: replay";

  logger.info({ applicationId, sessionId: session.id }, "[stripe] application fee recorded");
  return "paid";
}

/**
 * The one "application fee paid" path, shared by the Stripe webhook and a
 * school admin confirming a Zelle payment: a conditional update (only while
 * the fee is still awaiting payment, so two deliveries / two admins can't
 * both pay it), then the school's admins are told a paid application is
 * ready to review. Returns the updated row, or null when the fee was no
 * longer awaiting payment (already paid, waived, or not required).
 */
export async function markApplicationFeePaid(
  applicationId: string,
  opts: {
    method: "stripe" | "zelle";
    paidAt?: string;
    reference?: string | null;
    stripeSessionId?: string | null;
    stripePaymentIntentId?: string | null;
    /** Skip telling admins (e.g. an admin is the one confirming it). */
    notifyAdmins?: boolean;
  }
): Promise<{ id: string; applicant_id: string; school_id: string } | null> {
  const patch: Record<string, unknown> = { fee_status: "paid", fee_paid_at: opts.paidAt ?? new Date().toISOString(), updated_at: new Date().toISOString() };
  if (opts.stripeSessionId) patch.fee_stripe_session_id = opts.stripeSessionId;
  if (opts.method === "stripe") patch.fee_stripe_payment_intent_id = opts.stripePaymentIntentId ?? null;
  // zelle-payments.sql adds these; the Stripe path keeps working without it.
  const methodCols = { fee_payment_method: opts.method, fee_payment_reference: opts.reference ?? null };
  const run = (values: Record<string, unknown>) =>
    supabaseAdmin
      .from("student_applications")
      .update(values)
      .eq("id", applicationId)
      .eq("fee_status", "awaiting_payment")
      .select("id, applicant_id, school_id, fee_stripe_session_id")
      .maybeSingle();
  let { data: updated, error } = await run({ ...patch, ...methodCols });
  if (error && /fee_payment_(method|reference)/.test(error.message ?? "") && opts.method === "stripe") {
    ({ data: updated, error } = await run(patch));
  }
  if (error) {
    // Marked, and only the answer lost? Known by its own reference; the admin
    // was told "no longer awaiting payment: mark it not received or refund it".
    const now = must(await supabaseAdmin.from("student_applications").select("id, applicant_id, school_id, fee_status, fee_payment_reference, fee_stripe_payment_intent_id, fee_stripe_session_id").eq("id", applicationId).maybeSingle());
    const mine = now?.fee_status === "paid" && (opts.method === "stripe" ? !!opts.stripePaymentIntentId && now.fee_stripe_payment_intent_id === opts.stripePaymentIntentId : !!opts.reference && now.fee_payment_reference === opts.reference);
    if (!mine) throw error;
    updated = { id: now.id, applicant_id: now.applicant_id, school_id: now.school_id, fee_stripe_session_id: now.fee_stripe_session_id };
  }
  if (!updated) return null;
  // Paid another way: a card page left open could take it a second time.
  if (opts.method !== "stripe") await closeApplicationCheckout(updated);

  if (opts.notifyAdmins !== false) {
    // Every admin of THAT school and its owner, by membership, through the
    // shared delivery (lib/admissionsAlerts.ts). It used to go to the profiles
    // active in the school as admins only (an admin working in another of
    // their schools, and the owner, never heard), with no school name and a
    // link to the whole Admissions list.
    const { data: row } = await supabaseAdmin
      .from("student_applications")
      .select("applicant_id, applicant_first_name, applicant_last_name, applicant_email, fee_amount_cents, fee_currency")
      .eq("id", applicationId)
      .maybeSingle();
    let name = [row?.applicant_first_name, row?.applicant_last_name].filter(Boolean).join(" ");
    if (row?.applicant_id) {
      const { data: p } = await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", row.applicant_id as string).maybeSingle();
      name = [p?.first_name, p?.last_name].filter(Boolean).join(" ") || name;
    }
    name = name || String(row?.applicant_email ?? "");
    const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", updated.school_id as string).maybeSingle();
    await alertAdmissions({
      schoolId: updated.school_id as string,
      applicationId,
      type: "application_fee_paid",
      titleKey: "notifications.admissions_fee_paid.title",
      bodyKey: "notifications.admissions_fee_paid.body",
      params: (locale) => ({
        name,
        school: (school?.name as string | undefined) ?? "",
        amount: row?.fee_amount_cents != null ? formatMoneyL(Number(row.fee_amount_cents), String(row.fee_currency ?? "usd"), locale) : "",
      }),
    });
  }
  return updated as { id: string; applicant_id: string; school_id: string };
}

/**
 * A declined enrollment or a rejected application is no longer paid for: an
 * open card checkout for it is closed, so a page left open can't take money
 * (one completed meanwhile is recorded by the webhook, and the school told).
 */
export async function closeApplicationCheckout(app: Record<string, unknown>): Promise<void> {
  if (!app.fee_stripe_session_id || !isStripeConfigured()) return;
  const { data: school } = await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", app.school_id as string).maybeSingle();
  await closeOpenCheckout(app.fee_stripe_session_id as string, (school?.stripe_connect_account_id as string | null) ?? null);
}

/**
 * An application fee paid by card and refunded in the school's own Stripe
 * dashboard (application-fee-refunds.sql). The fee stays "paid" (the person
 * did pay, and approval is not held back), and what Stripe gave back is kept
 * beside it, so the P&L counts what the school still has. The total comes
 * from Stripe itself: partial refunds, replays and a refund that fails later
 * all end up right. True when the refund was an application fee's.
 */
export async function applyApplicationFeeRefund(
  account: string | null | undefined,
  refund: { payment_intent?: string | { id: string } | null }
): Promise<boolean> {
  const pi = (typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id) ?? null;
  if (!pi || !account) return false;
  const { data, error } = await supabaseAdmin
    .from("student_applications")
    .select("id, school_id, kind, fee_amount_cents, fee_refunded_cents")
    .eq("fee_stripe_payment_intent_id", pi)
    .limit(1)
    .maybeSingle();
  if (error) {
    // application-fee-refunds.sql hasn't run: as before.
    if (["42703", "PGRST204"].includes(error.code ?? "") || /fee_refunded_cents/.test(error.message ?? "")) return false;
    throw new Error(error.message);
  }
  // (An enrolled stand-alone enrollment's payment is in the ledger and never
  // gets here; one paid and not enrolled yet is held like a fee.)
  if (!data) return false;
  const school = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", data.school_id as string).maybeSingle());
  if (!school?.stripe_connect_account_id || school.stripe_connect_account_id !== account) return true;
  const list = await getStripe().refunds.list({ payment_intent: pi, limit: 100 }, { stripeAccount: account });
  const fee = Math.max(0, Number(data.fee_amount_cents) || 0);
  // Refunded by the school, or taken back by the payer's bank in a dispute.
  const { disputedCents } = await import("./stripeDisputes");
  const total = Math.min(fee, (list.data ?? []).filter((r) => r.status === "succeeded").reduce((n, r) => n + r.amount, 0) + (await disputedCents(pi)));
  if (total !== Number(data.fee_refunded_cents ?? 0)) {
    const { error: saveError } = await supabaseAdmin.from("student_applications").update({ fee_refunded_cents: total }).eq("id", data.id as string);
    if (saveError) throw new Error(saveError.message);
    logger.info({ applicationId: data.id, refundedCents: total }, "[stripe] application fee refund");
  }
  return true;
}
