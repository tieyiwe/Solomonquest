import { refuseOwnRecord } from "../lib/ownRecords";
import { missingPrerequisites, PREREQUISITE_LOOKUP_FAILED, prerequisiteRefusal, type Prerequisite } from "../lib/prerequisites";
import { PROGRAM_CLOSED, closedAmong } from "../lib/closedPrograms";
import { Router, type IRouter, type Response } from "express";
import { rowIdFor } from "../lib/namedUuid";
import { must } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { sendApplicationCodeEmail, sendApplicationReceivedEmail, sendApplicationStatusUpdate } from "../lib/email";
import { formatMoneyL, isLocale, recipientLocale, schoolLocale, t, toLocale, type Locale } from "../i18n";
import {
  GUEST_CODE_MAX_ATTEMPTS,
  GUEST_CODE_RESEND_SECONDS,
  GUEST_CODE_TTL_MINUTES,
  GUEST_CODES_PER_ADDRESS_PER_HOUR,
  GUEST_CODE_MAX_FOREIGN_ATTEMPTS,
  codeSendLimit,
  dropDuplicateCode,
  hasSchoolRequestCodes,
  hasRequesterLimits,
  requesterKey,
  GUEST_SETUP_ERROR,
  GUEST_TICKET_TTL_MINUTES,
  applicationReference,
  cleanName,
  deleteNewAccount,
  ensureApplicantAccount,
  findAccountByEmail,
  ACCOUNT_OTHER_NAME,
  fullName,
  namesDiffer,
  lockUnprovenAccount,
  guestSetupMissing,
  hashCode,
  isTokenShaped,
  newCode,
  newTicket,
  normalizeEmail,
  pruneOldCodes,
  sameDigest,
  sha256Hex,
  statusTokenFor,
  statusUrlFor,
} from "../lib/guestApplications";
import { inTurn } from "../lib/checkoutGuard";
import { invokeRoute, routeHandlers } from "../lib/bulkInvoke";
import {
  acceptPendingPayment,
  adminPayment,
  creditAdmissionPayment,
  admissionPaymentsBySchool,
  confirmAdmissionCheckout,
  isSettled,
  loadAdmissionPayment,
  onApplicationDeclined,
  onApplicationReopened,
  paymentRowFor,
  publicPayment,
  quoteForApplication,
  totalOf,
  undoWaiver,
  waivePayment,
  withdrawAcceptance,
  type AdmissionPaymentRow,
  type PaymentQuote,
} from "../lib/admissionPayments";
import { confirmFeeCheckout } from "./admissions";
import { canApproveApplication, planAdmissionProfile, resolveApplicationFee, type AdmissionProfilePlan } from "../lib/admissions";
import {
  describeAdmission,
  closeApplicationCheckout,
  ensureTuitionForApplication,
  feeConfigFromRow,
  loadProgramOverride,
  loadSchoolAdmissionSettings,
  runApprovalSideEffects,
} from "../lib/admissionApproval";
import { isHiddenProgram, PROGRAM_DELETED, PROGRAM_GONE, withoutHiddenCourses } from "../lib/deletedPrograms";
import { alertAdmissions } from "../lib/admissionsAlerts";
import { checkSponsorship, loadSponsor, mapSponsor, sponsorLocale, sponsorName, sponsorsBySchool, type CleanSponsorship } from "../lib/sponsorship";
import { GIVING_SETUP_ERROR, givingTableMissing } from "../lib/givingSettings";
import { sendSponsorStatus, sendSponsorThankYou } from "../lib/givingEmails";
import { deliver } from "../lib/notifications";
import { studentLimit } from "../lib/platformLimits";
import { schoolRoleOf, tenantLookupFailed } from "../lib/tenant";
import { isSuspendedIn, MEMBER_SUSPENDED, suspensionRefusal } from "../lib/memberSuspensions";
import { approveWaitingEnrollment, completeEnrollment, declineEnrollment, describeEnrollment, hasStandaloneEnrollment, loadEnrollableCourse } from "../lib/standaloneEnrollment";

const router: IRouter = Router();

const VALID_STATUSES = [
  "submitted",
  "received",
  "under_review",
  "finalizing",
  "approved",
  "rejected",
] as const;

type ApplicationStatus = (typeof VALID_STATUSES)[number];

const MAX_FORM_RESPONSES = 100;
const MAX_ANSWER_CHARS = 5000;
const MAX_COURSE_SELECTIONS = 50;

/** A column rc-functional-fixes.sql adds is not there yet. */
const missingColumn = (err: { message?: string } | null | undefined, column: string) =>
  !!err && new RegExp(`${column}`, "i").test(err.message ?? "") && /column|schema cache|does not exist/i.test(err.message ?? "");

/** Answers with the question's wording (field_label, rc-functional-fixes.sql); the old select before it has run. */
const RESPONSES_WITH_LABEL = "application_form_responses ( field_id, value, field_label, application_form_fields ( id, label, field_type, sort_order ) )";
const RESPONSES_PLAIN = "application_form_responses ( field_id, value, application_form_fields ( id, label, field_type, sort_order ) )";

// ─── Helper: format a single application row ──────────────────────────────────

/**
 * The application's answers in the form's order: the question as it reads
 * now, or as it read when answered if it has since been removed from the
 * form (field_label, rc-functional-fixes.sql).
 */
export function formAnswers(a: Record<string, unknown>): { fieldId: string | null; question: string; type: string | null; value: string }[] {
  type Row = { field_id?: string | null; value?: string | null; field_label?: string | null; application_form_fields?: { label?: string | null; field_type?: string | null; sort_order?: number | null } | null };
  const rows = (a.application_form_responses as Row[] | null | undefined) ?? [];
  return rows
    .map((r) => ({
      fieldId: r.field_id ?? null,
      question: r.application_form_fields?.label ?? r.field_label ?? "",
      type: r.application_form_fields?.field_type ?? null,
      value: r.value ?? "",
      order: r.application_form_fields?.sort_order ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((x, y) => x.order - y.order)
    .map(({ order: _order, ...rest }) => rest);
}

function formatApplication(a: Record<string, unknown>) {
  return {
    id: a.id,
    schoolId: a.school_id,
    applicantId: a.applicant_id,
    status: a.status,
    notes: a.notes,
    rejectionReason: a.rejection_reason,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
    programId: a.program_id ?? null,
    kind: (a.kind as string | undefined) ?? "application",
    enrollCourseId: (a.enroll_course_id as string | null | undefined) ?? null,
    prerequisiteState: (a.prerequisite_state as string | null | undefined) ?? null,
    ...formatFee(a),
  };
}

// Application fee + approval email fields (admissions-pricing.sql). Absent
// columns (migration not run yet) read as "free", which is today's flow.
export function formatFee(a: Record<string, unknown>) {
  return {
    feeStatus: (a.fee_status as string | undefined) ?? "not_required",
    feeAmountCents: (a.fee_amount_cents as number | null | undefined) ?? null,
    feeCurrency: (a.fee_currency as string | null | undefined) ?? null,
    feePaidAt: a.fee_paid_at ?? null,
    // What was given back in Stripe (application-fee-refunds.sql).
    feeRefundedCents: Number(a.fee_refunded_cents) || 0,
    feeWaivedAt: a.fee_waived_at ?? null,
    feeWaivedBy: a.fee_waived_by ?? null,
    feeWaiverReason: a.fee_waiver_reason ?? null,
    congratsEmailStatus: a.congrats_email_status ?? null,
    congratsEmailSentAt: a.congrats_email_sent_at ?? null,
    congratsEmailError: a.congrats_email_error ?? null,
    tuitionPaymentId: a.tuition_payment_id ?? null,
  };
}

// ─── Submitting an application (shared by POST /applications and guests) ────

interface SubmissionBody {
  schoolId?: string;
  courseIds?: string[];
  formResponses?: { fieldId: string; value: string }[];
  programId?: string | null;
  message?: unknown;
  /** Someone applying on behalf of a student they sponsor (lib/sponsorship.ts). */
  sponsorship?: unknown;
  /** One per filled-in form, the same when it is sent again after the answer was lost (lib/namedUuid.ts). */
  requestId?: unknown;
}

interface PreparedSubmission {
  schoolId: string;
  schoolName: string | null;
  applicationsOpen: boolean;
  courseIds: string[];
  responses: { fieldId: string; value: string }[];
  fieldLabels: Map<string, string>;
  chosenProgramId: string | null;
  applicantMessage: string | null;
  fee: ReturnType<typeof resolveApplicationFee>;
}

type Refusal = { status: number; body: Record<string, unknown> };

/**
 * Checks an application before anything is written: the school, the answers
 * (only this school's own questions), the courses (only this school's), the
 * program, and fixes the application fee. Returns what to store, or the
 * refusal to send.
 */
async function prepareSubmission(raw: SubmissionBody): Promise<{ ok: true; prepared: PreparedSubmission } | ({ ok: false } & Refusal)> {
  const refuse = (status: number, body: Record<string, unknown>) => ({ ok: false as const, status, body });
  const { schoolId, courseIds: rawCourseIds, formResponses, programId, message } = raw;
  if (message !== undefined && message !== null && (typeof message !== "string" || message.length > MAX_ANSWER_CHARS)) {
    return refuse(400, { error: `The message must be text of at most ${MAX_ANSWER_CHARS} characters` });
  }
  const applicantMessage = typeof message === "string" && message.trim() ? message.trim() : null;

  if (!schoolId || typeof schoolId !== "string") return refuse(400, { error: "schoolId is required" });

  // Only an existing, active school can be applied to.
  const targetSchool = must(await supabaseAdmin
    .from("schools")
    .select("id, name, is_active, deleted_at, applications_open")
    .eq("id", schoolId)
    .maybeSingle());
  if (!targetSchool || targetSchool.is_active === false || targetSchool.deleted_at) {
    return refuse(404, { error: "School not found" });
  }

  if (formResponses !== undefined && !Array.isArray(formResponses)) return refuse(400, { error: "formResponses must be a list" });
  let responses = (formResponses ?? []) as { fieldId?: unknown; value?: unknown }[];
  if (responses.length > MAX_FORM_RESPONSES) return refuse(400, { error: "Too many form answers" });
  if (responses.some((r) => !r || typeof r.fieldId !== "string" || (r.value != null && typeof r.value !== "string") || String(r.value ?? "").length > MAX_ANSWER_CHARS)) {
    return refuse(400, { error: `Each answer must be text of at most ${MAX_ANSWER_CHARS} characters` });
  }
  // One answer per question (the last one given).
  responses = [...new Map(responses.map((r) => [r.fieldId, r])).values()];
  const fieldLabels = new Map<string, string>();
  // Answers may only be attached to this school's own application-form fields,
  // and the ones it must have are asked for here too: a page that could not
  // load the questions (or an old one) sent an application without them.
  const fields = must(await supabaseAdmin.from("application_form_fields").select("id, label, is_required").eq("school_id", schoolId).order("sort_order"));
  for (const f of fields ?? []) fieldLabels.set(f.id as string, String(f.label ?? ""));
  if (responses.some((r) => !fieldLabels.has(r.fieldId as string))) return refuse(400, { error: "One or more answers are for a question this school doesn't ask" });
  const answered = new Set(responses.filter((r) => typeof r.value === "string" && r.value.trim() && r.value !== "false").map((r) => r.fieldId));
  const missing = (fields ?? []).find((f) => f.is_required === true && !answered.has(f.id));
  if (missing) return refuse(400, { code: "answer_required", question: missing.label, error: `Answer the school's question: ${missing.label}` });

  // Applying to a program can stand on its own (its courses are enrolled
  // on approval); otherwise at least one course is still required.
  // Each once: one named twice broke the save (one row per course).
  const courseIds = Array.isArray(rawCourseIds) ? Array.from(new Set(rawCourseIds)) : [];
  if (courseIds.length > MAX_COURSE_SELECTIONS || courseIds.some((c) => typeof c !== "string")) {
    return refuse(400, { error: "Too many courses selected" });
  }
  if (courseIds.length === 0 && !programId) return refuse(400, { error: "courseIds must be a non-empty array" });

  let chosenProgramId: string | null = null;
  if (programId) {
    const program = must(await supabaseAdmin
      .from("programs")
      .select("id, is_active")
      .eq("id", programId)
      .eq("school_id", schoolId)
      .maybeSingle());
    if (!program || (await isHiddenProgram(program.id as string))) {
      return refuse(400, { error: "That program isn't open for applications at this school" });
    }
    if (program.is_active === false) return refuse(409, PROGRAM_CLOSED.apply);
    chosenProgramId = program.id as string;
  }

  // Every selected course must actually belong to the school being
  // applied to — otherwise a caller could attach another school's course
  // ids to this application, corrupting that school's admissions data
  // and course-selection reporting cross-tenant.
  const { data: validCourses, error: courseCheckError } = courseIds.length
    ? await supabaseAdmin
        .from("courses")
        .select("id, program_id")
        .eq("school_id", schoolId)
        // Only courses the apply page offers (GET /courses/public lists published
        // ones): a draft reached by its id used to be accepted, and approval
        // then enrolled the student in it.
        .eq("is_published", true)
        .in("id", courseIds)
    : { data: [] as { id: string; program_id: string | null }[], error: null };

  if (courseCheckError) return refuse(500, { error: courseCheckError.message });

  const validCourseIds = new Set((validCourses ?? []).map((c) => c.id as string));
  if (courseIds.some((id) => !validCourseIds.has(id))) return refuse(400, { error: "One or more selected courses do not belong to this school" });
  // A course of a closed program is closed with it: picked on its own, it
  // used to be accepted while the program itself was refused.
  if ((await closedAmong((validCourses ?? []).map((c) => c.program_id as string | null))).size) return refuse(409, PROGRAM_CLOSED.apply);

  // Courses that all sit in one program count as applying to it, so the
  // program's price and fee apply to the plain course-picking flow too.
  if (!chosenProgramId && validCourses && validCourses.length > 0) {
    const programIds = new Set(validCourses.map((c) => (c as { program_id?: string | null }).program_id ?? null));
    const only = programIds.size === 1 ? Array.from(programIds)[0] : null;
    if (only) chosenProgramId = only;
  }

  // Application fee: free unless the school turned it on (and the program
  // doesn't override it to 0). The amount is fixed here, at submission, and
  // is what Checkout charges and the webhook checks against.
  const settingsRow = await loadSchoolAdmissionSettings(schoolId);
  const overrideRow = await loadProgramOverride(chosenProgramId, schoolId);
  const fee = resolveApplicationFee(
    feeConfigFromRow(settingsRow),
    (overrideRow?.application_fee_cents as number | null | undefined) ?? null
  );

  return {
    ok: true,
    prepared: {
      schoolId,
      schoolName: (targetSchool.name as string | null) ?? null,
      applicationsOpen: targetSchool.applications_open === true,
      courseIds,
      responses: responses as { fieldId: string; value: string }[],
      fieldLabels,
      chosenProgramId,
      applicantMessage,
      fee,
    },
  };
}

/**
 * Writes the application, its course picks and its answers, then tells the
 * school. `applicant` is the signed-in account, or a guest's verified
 * details (apply-first-join.sql). `id` is the application's: the same form
 * sent twice has the same one, and the second gets what the first made.
 */
type Stored = { ok: true; application: Record<string, unknown>; payment: AdmissionPaymentRow | null; before?: boolean } | ({ ok: false } & Refusal);
function storeApplication(id: string, p: PreparedSubmission, applicant: { applicantId: string } | { guest: Record<string, unknown> }, sponsorship?: CleanSponsorship): Promise<Stored> {
  // One after the other: the second finds the first complete, not half written.
  return inTurn(`apply:${id}`, async () => (await storedBefore(id)) ?? storeApplicationNow(id, p, applicant, sponsorship));
}

/** The application this very form made already, or null. */
async function storedBefore(id: string): Promise<Stored | null> {
  try {
    const application = must(await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle());
    return application ? { ok: true, application, payment: await loadAdmissionPayment(id), before: true } : null;
  } catch {
    return { ok: false, status: 503, body: { error: "Your application could not be saved right now. Try again in a moment." } };
  }
}

/** The id of the application one filled-in form makes: this person's, for these choices only. */
function applicationIdFor(who: string, p: Pick<PreparedSubmission, "schoolId" | "chosenProgramId" | "courseIds">, requestId: unknown): string {
  return rowIdFor(`application:${who}:${p.schoolId}:${p.chosenProgramId ?? ""}:${[...p.courseIds].sort().join()}`, requestId);
}

/** What a signed-in person's form was answered when it went in before, or null when it didn't. */
async function sentByThisForm(userId: string, body: SubmissionBody): Promise<Record<string, unknown> | null> {
  const { schoolId, courseIds: raw, programId, requestId } = body;
  if (!isRequestId(requestId) || typeof schoolId !== "string") return null;
  const courseIds = Array.isArray(raw) ? [...new Set(raw)].filter((c): c is string => typeof c === "string").slice(0, MAX_COURSE_SELECTIONS) : [];
  // The program as prepareSubmission reads it: the one named, or the only one of the courses.
  let chosenProgramId = typeof programId === "string" && programId ? programId : null;
  if (!chosenProgramId && courseIds.length) {
    const of = new Set((must(await supabaseAdmin.from("courses").select("program_id").eq("school_id", schoolId).in("id", courseIds)) ?? []).map((c) => (c.program_id as string | null) ?? null));
    if (of.size === 1) chosenProgramId = [...of][0];
  }
  const sponsored = body.sponsorship !== undefined;
  const id = applicationIdFor(sponsored ? `sponsor:${userId}` : userId, { schoolId, chosenProgramId, courseIds }, requestId);
  const app = must(await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle());
  if (!app) return null;
  return {
    ...formatApplication(app),
    ...submittedPayment(await loadAdmissionPayment(id), app.fee_status === "awaiting_payment"),
    ...(sponsored ? { statusToken: statusTokenFor(id), reference: applicationReference(id) } : {}),
  };
}

async function storeApplicationNow(
  applicationId: string,
  p: PreparedSubmission,
  applicant: { applicantId: string } | { guest: Record<string, unknown> },
  sponsorship?: CleanSponsorship
): Promise<Stored> {
  // 0. What this person must pay to complete their admission
  // (lib/admissionPayments.ts), worked out before anything is written. Its
  // amount and terms are fixed here, at submission.
  let quote: PaymentQuote | null;
  try {
    const known = sponsorship
      ? null
      : "applicantId" in applicant
        ? applicant.applicantId
        : ((await findAccountByEmail(String(applicant.guest.applicant_email ?? "")))?.id ?? null);
    quote = await quoteForApplication({ schoolId: p.schoolId, programId: p.chosenProgramId, payer: sponsorship ? "sponsor" : "applicant", studentId: known });
  } catch (err) {
    console.error("[applications] admission payment not worked out:", (err as Error)?.message);
    return { ok: false, status: 503, body: { error: "Your application could not be saved right now. Try again in a moment." } };
  }

  // 1. Create the application record. Fee columns are only written when a
  // fee applies, so a database without admissions-pricing.sql keeps
  // working exactly as before for free applications.
  const insertRow: Record<string, unknown> = {
    id: applicationId,
    school_id: p.schoolId,
    applicant_id: "applicantId" in applicant ? applicant.applicantId : null,
    status: "submitted",
  };
  if ("guest" in applicant) Object.assign(insertRow, applicant.guest);
  if (p.chosenProgramId) insertRow.program_id = p.chosenProgramId;
  if (p.fee.required) {
    insertRow.fee_status = "awaiting_payment";
    insertRow.fee_amount_cents = p.fee.amountCents;
    insertRow.fee_currency = p.fee.currency;
  }
  // The optional "Message" on the apply page used to be dropped.
  if (p.applicantMessage) insertRow.applicant_message = p.applicantMessage;
  let { data: application, error: appError } = await supabaseAdmin
    .from("student_applications")
    .insert(insertRow)
    .select()
    .single();
  if (appError && p.applicantMessage && missingColumn(appError, "applicant_message")) {
    // Before rc-functional-fixes.sql: keep the application, as before.
    delete insertRow.applicant_message;
    ({ data: application, error: appError } = await supabaseAdmin.from("student_applications").insert(insertRow).select().single());
  }

  // They submit again if this fails, so a half-stored application is removed
  // rather than left behind (a signed-in applicant's stayed, without its
  // courses or answers, and sending it again made a second one).
  const failed = async (status: number, body: Record<string, unknown>) => {
    await supabaseAdmin.from("student_applications").delete().eq("id", applicationId);
    return { ok: false as const, status, body };
  };

  if (appError || !application) {
    // The same form, sent to two servers at once: the other one is storing it.
    if (appError?.code === "23505") return { ok: false, status: 409, body: { code: "try_again", error: "Please try again." } };
    // Stored after all, and only the database's answer lost: without what is
    // due and the courses, the school could have approved it as it was.
    if (!appError?.code || /^(XX|57|08)/.test(appError.code)) return failed(500, { error: "Your application could not be saved. Try again in a moment." });
    if (sponsorship && givingTableMissing(appError)) return { ok: false, status: 503, body: GIVING_SETUP_ERROR };
    if ("guest" in applicant && guestSetupMissing(appError)) return { ok: false, status: 503, body: GUEST_SETUP_ERROR };
    return { ok: false, status: 400, body: { error: appError?.message ?? "Failed to create application" } };
  }

  // What they owe. Before anything is announced: without this row the school
  // could approve an application that hasn't been paid.
  let payment: AdmissionPaymentRow | null = null;
  if (quote) {
    let payer = { name: guestName(application), email: (application.applicant_email as string | null | undefined) ?? null };
    const studentIs = payer.name;
    if (sponsorship) payer = { name: sponsorship.sponsorFullName, email: sponsorship.sponsorEmail };
    else if ("applicantId" in applicant) {
      const { data: me } = await supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", applicant.applicantId).maybeSingle();
      payer = { name: [me?.first_name, me?.last_name].filter(Boolean).join(" "), email: (me?.email as string | null | undefined) ?? null };
    }
    const { data: saved, error: payError } = await supabaseAdmin
      .from("admission_payments")
      .insert(paymentRowFor(quote, { schoolId: p.schoolId, applicationId, payer: sponsorship ? "sponsor" : "applicant", payerName: payer.name, payerEmail: payer.email, studentName: studentIs || payer.name }))
      .select()
      .single();
    if (payError || !saved) return failed(500, { error: "Your application could not be saved. Try again in a moment." });
    payment = saved as AdmissionPaymentRow;
  }

  // Who sponsors them. Before anything is announced: without this row the
  // school would not know who applied.
  if (sponsorship) {
    const { error: sponsorError } = await supabaseAdmin.from("application_sponsors").insert({ ...sponsorship.row, application_id: applicationId });
    if (sponsorError) return failed(500, { error: "Your application could not be saved. Try again in a moment." });
  }

  // 2. Insert course selections
  const courseSelections = p.courseIds.map((courseId) => ({
    application_id: applicationId,
    course_id: courseId,
  }));

  const { error: courseSelErr } = courseSelections.length
    ? await supabaseAdmin.from("application_course_selections").insert(courseSelections)
    : { error: null };

  if (courseSelErr) return failed(500, { error: courseSelErr.message });

  // 3. Insert form responses (if provided)
  if (p.responses.length > 0) {
    // Each answer keeps the question's wording, so removing the question
    // from the form later doesn't take the answer with it.
    const responseRows = p.responses.map((r) => ({
      application_id: applicationId,
      field_id: r.fieldId,
      value: r.value,
      field_label: p.fieldLabels.get(r.fieldId) ?? null,
    }));

    let { error: responseErr } = await supabaseAdmin
      .from("application_form_responses")
      .insert(responseRows);
    if (responseErr && missingColumn(responseErr, "field_label")) {
      ({ error: responseErr } = await supabaseAdmin
        .from("application_form_responses")
        .insert(responseRows.map(({ field_label: _label, ...row }) => row)));
    }

    if (responseErr) return failed(500, { error: responseErr.message });
  }

  // 4. The applicant's name for the school's notification
  let studentName = "A student";
  if ("applicantId" in applicant) {
    const { data: applicantProfile } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", applicant.applicantId)
      .single();
    if (applicantProfile) studentName = [applicantProfile.first_name, applicantProfile.last_name].filter(Boolean).join(" ");
  } else {
    studentName = guestName(application) || studentName;
  }

  await notifySchoolOfApplication(p.schoolId, studentName, application as Record<string, unknown>, p, sponsorship);
  return { ok: true, application: application as Record<string, unknown>, payment };
}

/**
 * In-app notification + email about a new application to every admin of the
 * school and its owner (lib/admissionsAlerts.ts), in their language, in an
 * admin's words, with a link to the application in Admissions. It used to
 * reach one admin only, in the applicant's wording ("Your application has
 * been updated").
 */
async function notifySchoolOfApplication(schoolId: string, studentName: string, application: Record<string, unknown>, p: PreparedSubmission, sponsorship?: CleanSponsorship): Promise<void> {
  let what: string | null = null;
  if (p.chosenProgramId) {
    const { data: program } = await supabaseAdmin.from("programs").select("name").eq("id", p.chosenProgramId).eq("school_id", schoolId).maybeSingle();
    what = (program?.name as string | undefined) ?? null;
  }
  if (!what && p.courseIds.length) {
    const { data: courses } = await supabaseAdmin.from("courses").select("title").eq("school_id", schoolId).in("id", p.courseIds.slice(0, 10));
    what = (courses ?? []).map((c) => c.title as string).filter(Boolean).join(", ") || null;
  }
  await alertAdmissions({
    schoolId,
    applicationId: application.id as string,
    type: "application_received",
    titleKey: sponsorship ? "notifications.admissions_sponsored.title" : "notifications.admissions_application.title",
    bodyKey: `notifications.${sponsorship ? "admissions_sponsored" : "admissions_application"}.${what ? "body" : "body_general"}`,
    params: () => ({ name: studentName, school: p.schoolName ?? "", what: what ?? "", sponsor: sponsorship?.sponsorFullName ?? "", percent: sponsorship?.percent ?? "" }),
  });
}

/** What the apply page needs to know about money right after submitting. */
function submittedPayment(payment: AdmissionPaymentRow | null, feeRequired: boolean) {
  return {
    // The application fee. A payment that completes the admission is paid on the status page.
    requiresPayment: feeRequired,
    admissionPayment: payment ? publicPayment(payment, "submitted") : null,
  };
}

/** A guest application's applicant name ("" when none). */
function guestName(a: Record<string, unknown>): string {
  return [a.applicant_first_name, a.applicant_last_name].filter(Boolean).join(" ");
}

/** What completes their admission when it is due with the application, formatted for an email ("$100.00"). */
function depositText(payment: AdmissionPaymentRow | null, locale: Locale): string | null {
  return payment?.due_when === "application" ? formatMoneyL(totalOf(payment), payment.currency, locale) : null;
}

/** What the applicant has to pay at submission, formatted for an email ("$25.00"). */
function feeText(a: Record<string, unknown>, locale: Locale): string | null {
  if (a.fee_status !== "awaiting_payment" || a.fee_amount_cents == null) return null;
  return formatMoneyL(Number(a.fee_amount_cents), String(a.fee_currency ?? "usd"), locale);
}

// ─── POST /applications ───────────────────────────────────────────────────────
// Student: submit a new application
router.post(
  "/applications",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId!;
    const checked = await prepareSubmission((req.body ?? {}) as SubmissionBody);
    // The apply page refuses a school that takes no applications; so does the
    // API now (it used to store the application and alert every admin).
    const refusal: Refusal | null = !checked.ok ? checked : checked.prepared.applicationsOpen ? null : { status: 409, body: APPLICATIONS_CLOSED };
    if (!checked.ok || refusal) {
      // Closed since this very form went in and its answer got lost: it is in.
      const sent = await sentByThisForm(userId, (req.body ?? {}) as SubmissionBody);
      if (sent) res.status(201).json(sent);
      else res.status(refusal!.status).json(refusal!.body);
      return;
    }
    // Sponsoring someone: the application is the student's, and the signed-in
    // person is its sponsor.
    if ((req.body as SubmissionBody).sponsorship !== undefined) {
      const { data: me } = await supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle();
      const email = normalizeEmail(me?.email);
      if (!email) {
        res.status(409).json({ code: "no_email", error: "Your account has no email address, so the school couldn't write to you. Add one in your profile first." });
        return;
      }
      const named = ((req.body as SubmissionBody).sponsorship ?? {}) as { firstName?: unknown; lastName?: unknown };
      await submitSponsored(res, checked.prepared, {
        raw: (req.body as SubmissionBody).sponsorship,
        firstName: cleanName(me?.first_name) ?? cleanName(named.firstName),
        lastName: cleanName(me?.last_name) ?? cleanName(named.lastName),
        email,
        accountId: userId,
        locale: await recipientLocale(userId),
        applicationId: applicationIdFor(`sponsor:${userId}`, checked.prepared, (req.body as SubmissionBody).requestId),
      });
      return;
    }
    // Suspended by this very school: the school lifts that first (they would pay the fee for a place they can't use).
    try {
      if (await isSuspendedIn(userId, checked.prepared.schoolId)) {
        res.status(403).json(MEMBER_SUSPENDED);
        return;
      }
    } catch {
      tenantLookupFailed(res);
      return;
    }
    const needed = await prerequisiteFor(checked.prepared, userId);
    if (needed) {
      res.status(needed.status).json(needed.body);
      return;
    }
    const stored = await storeApplication(applicationIdFor(userId, checked.prepared, (req.body as SubmissionBody).requestId), checked.prepared, { applicantId: userId });
    if (!stored.ok) {
      res.status(stored.status).json(stored.body);
      return;
    }
    res.status(201).json({ ...formatApplication(stored.application), ...submittedPayment(stored.payment, checked.prepared.fee.required) });
  }
);

/**
 * The prerequisite someone applying hasn't completed, when the school doesn't
 * let anyone in without it (it may otherwise approve them after a talk, so
 * the application goes in and the reviewer is told). Not asked of a sponsor:
 * the answer would tell them what a stranger's address has completed.
 */
async function prerequisiteFor(p: PreparedSubmission, studentId: string | null): Promise<Refusal | null> {
  try {
    return prerequisiteRefusal(await missingPrerequisites({ schoolId: p.schoolId, programIds: [p.chosenProgramId], courseIds: p.courseIds, studentId }), true);
  } catch {
    return { status: 503, body: PREREQUISITE_LOOKUP_FAILED };
  }
}

/** What the person of this application still has to complete. */
export async function missingForApplication(app: Record<string, unknown>, accountId: string | null): Promise<Prerequisite[]> {
  const picks = must(await supabaseAdmin.from("application_course_selections").select("course_id").eq("application_id", app.id as string));
  return missingPrerequisites({ schoolId: app.school_id as string, programIds: [app.program_id as string | null], courseIds: (picks ?? []).map((c) => c.course_id as string), studentId: accountId });
}

/**
 * Stores an application made by a sponsor (lib/sponsorship.ts) and thanks
 * them on the school's behalf. The application is for the student they name
 * and carries the student's address; nothing is sent there before approval.
 * Answers the request itself. When nothing was stored, `onRefused` runs
 * before the answer (the e-mail code is good again by the time they know).
 */
async function submitSponsored(
  res: Response,
  prepared: PreparedSubmission,
  sponsor: { raw: unknown; firstName: string | null; lastName: string | null; email: string; accountId: string | null; locale: Locale; applicationId: string },
  onRefused: () => PromiseLike<unknown> = async () => {},
): Promise<void> {
  let checked: Awaited<ReturnType<typeof checkSponsorship>>;
  try {
    checked = await checkSponsorship(sponsor.raw, sponsor, { schoolId: prepared.schoolId, programId: prepared.chosenProgramId });
  } catch {
    await onRefused();
    res.status(503).json({ error: "Could not check the sponsorship right now. Try again in a moment." });
    return;
  }
  if (!checked.ok) {
    await onRefused();
    res.status(checked.status).json(checked.body);
    return;
  }
  const { sponsorship } = checked;
  const { applicationId } = sponsor;
  const stored = await storeApplication(
    applicationId,
    prepared,
    {
      guest: {
        sponsored: true,
        applicant_email: sponsorship.student.email,
        applicant_first_name: sponsorship.student.firstName,
        applicant_last_name: sponsorship.student.lastName,
        applicant_locale: sponsor.locale,
        status_token_hash: sha256Hex(statusTokenFor(applicationId)),
      },
    },
    sponsorship
  );
  if (!stored.ok) {
    await onRefused();
    res.status(stored.status).json(stored.body);
    return;
  }
  if (!stored.before) void (async () => {
    const { data: program } = prepared.chosenProgramId
      ? await supabaseAdmin.from("programs").select("name").eq("id", prepared.chosenProgramId).maybeSingle()
      : { data: null };
    await sendSponsorThankYou({
      to: sponsorship.sponsorEmail,
      sponsorName: sponsorship.sponsorFullName,
      studentName: `${sponsorship.student.firstName} ${sponsorship.student.lastName}`,
      schoolName: prepared.schoolName ?? "",
      programName: (program?.name as string | undefined) ?? null,
      percent: sponsorship.percent,
      statusUrl: statusUrlFor(applicationId),
      feeAmount: feeText(stored.application, sponsor.locale),
      depositAmount: depositText(stored.payment, sponsor.locale),
      locale: sponsor.locale,
    });
  })().catch((err) => console.error("[applications] Failed to send the sponsor's thank-you email:", (err as Error)?.message));
  res.status(201).json({
    ...formatApplication(stored.application),
    ...submittedPayment(stored.payment, prepared.fee.required),
    statusToken: statusTokenFor(applicationId),
    reference: applicationReference(applicationId),
  });
}

// ─── Applying without an account (apply-first-join.sql) ─────────────────────
//   POST /guest-applications/send-code    { email, schoolId, locale? }  -> emails a 6-digit code
//   POST /guest-applications/verify-code  { email, code }               -> { verificationToken }
//   POST /guest-applications              { verificationToken, firstName, lastName, schoolId, ... }
// Nothing here creates an account: that happens when the school approves.
// Per-IP limits sit in app.ts; the per-email limits below live in the database.

const APPLICATIONS_CLOSED = {
  code: "applications_closed",
  error: "This school isn't accepting applications right now. Join the waiting list on the school's page to be told when they open.",
};

/** The school a guest is applying to, if it takes applications now. */
async function openSchool(schoolId: unknown): Promise<{ ok: true; school: { id: string; name: string; default_locale: string | null } } | ({ ok: false } & Refusal)> {
  if (typeof schoolId !== "string" || !/^[0-9a-f-]{36}$/i.test(schoolId)) return { ok: false, status: 400, body: { error: "schoolId is required" } };
  const { data: school } = await supabaseAdmin
    .from("schools")
    .select("id, name, is_active, deleted_at, applications_open, default_locale")
    .eq("id", schoolId)
    .maybeSingle();
  if (!school || school.is_active === false || school.deleted_at) return { ok: false, status: 404, body: { error: "School not found" } };
  if (school.applications_open !== true) {
    return { ok: false, status: 409, body: APPLICATIONS_CLOSED };
  }
  return { ok: true, school: { id: school.id as string, name: (school.name as string) ?? "", default_locale: (school.default_locale as string | null) ?? null } };
}

router.post("/guest-applications/send-code", async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as { email?: unknown; schoolId?: unknown; locale?: unknown; purpose?: unknown; courseId?: unknown };
  const email = normalizeEmail(body.email);
  if (!email) {
    res.status(400).json({ code: "invalid_email", error: "Enter a valid email address." });
    return;
  }
  // Enrolling in a stand-alone course (standalone-enrollment.sql): the code
  // is for that course's school, whether or not it takes applications.
  const enrolling = body.purpose === "enroll";
  let school: { id: string; name: string; default_locale: string | null };
  if (enrolling) {
    if (!(await hasStandaloneEnrollment())) {
      res.status(503).json({ code: "enrollment_unavailable", error: "Enrolling from the school page isn't set up on this platform yet. Ask the school to enroll you." });
      return;
    }
    const course = await loadEnrollableCourse(body.courseId);
    if (!course.ok) {
      res.status(course.status).json(course.body);
      return;
    }
    if (typeof body.schoolId === "string" && body.schoolId && body.schoolId !== course.course.schoolId) {
      res.status(404).json({ code: "course_not_found", error: "Course not found" });
      return;
    }
    school = { id: course.course.schoolId, name: course.course.schoolName, default_locale: course.course.schoolLocale };
  } else {
    const opened = await openSchool(body.schoolId);
    if (!opened.ok) {
      res.status(opened.status).json(opened.body);
      return;
    }
    school = opened.school;
  }

  // Per address AND requester, with a higher cap per address alone
  // (lib/guestApplications.ts codeSendLimit, email-code-limits.sql).
  const requester = requesterKey(req.ip);
  const limit = await codeSendLimit(email, requester);
  if (!limit.ok) {
    if (limit.refusal.retryAfter) res.setHeader("Retry-After", String(limit.refusal.retryAfter));
    res.status(limit.refusal.status).json(limit.refusal.body);
    return;
  }
  const perRequester = limit.perRequester;

  const code = newCode();
  const { data: row, error: insertError } = await supabaseAdmin
    .from("application_email_codes")
    .insert({
      email,
      school_id: school.id,
      code_hash: hashCode(email, code),
      expires_at: new Date(Date.now() + GUEST_CODE_TTL_MINUTES * 60 * 1000).toISOString(),
      ...(perRequester ? { requester_hash: requester } : {}),
    })
    .select("id")
    .single();
  if (insertError || !row) {
    if (guestSetupMissing(insertError)) res.status(503).json(GUEST_SETUP_ERROR);
    else res.status(500).json({ error: "Could not send a code right now. Try again in a moment." });
    return;
  }
  const twice = await dropDuplicateCode(row.id as string, email, requester, perRequester);
  if (twice) {
    if (twice.retryAfter) res.setHeader("Retry-After", String(twice.retryAfter));
    res.status(twice.status).json(twice.body);
    return;
  }

  const locale = isLocale(body.locale) ? body.locale : toLocale(school.default_locale);
  try {
    await sendApplicationCodeEmail({ to: email, code, schoolName: school.name, expiresInMinutes: GUEST_CODE_TTL_MINUTES, locale, purpose: enrolling ? "enroll" : "apply" });
  } catch (err) {
    // Nothing usable was sent: drop the code so it doesn't count against them.
    await supabaseAdmin.from("application_email_codes").delete().eq("id", row.id as string);
    req.log?.warn?.({ err: (err as Error)?.message }, "[guest-applications] code email not sent");
    res.status(503).json({ code: "email_unavailable", error: "We couldn't send the email right now. Try again later, or ask the school for an invitation." });
    return;
  }
  void pruneOldCodes();
  res.json({ sent: true, expiresInMinutes: GUEST_CODE_TTL_MINUTES, resendAfterSeconds: GUEST_CODE_RESEND_SECONDS });
});

router.post("/guest-applications/verify-code", async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as { email?: unknown; code?: unknown };
  const email = normalizeEmail(body.email);
  const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
  if (!email || !/^\d{6}$/.test(code)) {
    res.status(400).json({ code: "invalid_code", error: "Enter the 6-digit code from the email." });
    return;
  }
  // The newest code THIS requester asked for counts (asking again replaces
  // it); someone checking from elsewhere (another network, or a stranger) is
  // matched to the address's newest code, with its own small budget of tries
  // (foreign_attempts), so a stranger can neither replace nor burn the code
  // the person who asked for it is about to type (email-code-limits.sql).
  // Before that migration: the newest code for the address, as before.
  const perRequester = await hasRequesterLimits();
  const requester = requesterKey(req.ip);
  // Only codes for applying / enrolling (a school request's code is checked by
  // POST /school-requests for its own account, school-request-email-codes.sql).
  let codesQuery = supabaseAdmin
    .from("application_email_codes")
    .select(perRequester ? "id, school_id, code_hash, attempts, foreign_attempts, requester_hash, expires_at, verified_at" : "id, school_id, code_hash, attempts, expires_at, verified_at")
    .eq("email", email);
  if (await hasSchoolRequestCodes()) codesQuery = codesQuery.is("purpose", null);
  const { data: rows, error } = await codesQuery
    .order("created_at", { ascending: false })
    .limit(perRequester ? GUEST_CODES_PER_ADDRESS_PER_HOUR + 1 : 1);
  if (error) {
    if (guestSetupMissing(error)) res.status(503).json(GUEST_SETUP_ERROR);
    else res.status(500).json({ error: "Could not check the code right now. Try again in a moment." });
    return;
  }
  type CodeRow = { id: string; school_id: string | null; code_hash: string; attempts: number; foreign_attempts?: number; requester_hash?: string | null; expires_at: string; verified_at: string | null };
  const list = (rows ?? []) as unknown as CodeRow[];
  const own = perRequester ? list.find((x) => x.requester_hash === requester) : undefined;
  const r = own ?? list[0];
  const foreign = perRequester && !!r && r.requester_hash !== requester;
  const counter: "attempts" | "foreign_attempts" = foreign ? "foreign_attempts" : "attempts";
  const maxTries = foreign ? GUEST_CODE_MAX_FOREIGN_ATTEMPTS : GUEST_CODE_MAX_ATTEMPTS;
  if (!r || r.verified_at) {
    res.status(400).json({ code: "no_code", error: "Ask for a new code first." });
    return;
  }
  if (new Date(r.expires_at).getTime() <= Date.now()) {
    res.status(400).json({ code: "code_expired", error: "This code has expired. Ask for a new one." });
    return;
  }
  const tries = Number(r[counter] ?? 0);
  if (tries >= maxTries) {
    res.status(429).json({ code: "too_many_attempts", error: "Too many wrong codes. Ask for a new one." });
    return;
  }
  // Each try is counted with a compare-and-set on its counter, so parallel
  // guesses can't share one count.
  if (!sameDigest(hashCode(email, code), r.code_hash)) {
    const { data: counted } = await supabaseAdmin
      .from("application_email_codes")
      .update({ [counter]: tries + 1 })
      .eq("id", r.id)
      .eq(counter, tries)
      .select(counter)
      .maybeSingle();
    if (!counted) {
      res.status(409).json({ code: "try_again", error: "Please try again." });
      return;
    }
    const left = Math.max(0, maxTries - Number((counted as Record<string, unknown>)[counter]));
    if (left === 0) {
      res.status(429).json({ code: "too_many_attempts", error: "Too many wrong codes. Ask for a new one." });
      return;
    }
    res.status(400).json({ code: "wrong_code", attemptsLeft: left, error: `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` });
    return;
  }
  const ticket = newTicket();
  const { data: verified } = await supabaseAdmin
    .from("application_email_codes")
    .update({
      verified_at: new Date().toISOString(),
      ticket_hash: sha256Hex(ticket),
      ticket_expires_at: new Date(Date.now() + GUEST_TICKET_TTL_MINUTES * 60 * 1000).toISOString(),
    })
    .eq("id", r.id)
    .eq(counter, tries)
    .is("verified_at", null)
    .select("id")
    .maybeSingle();
  if (!verified) {
    res.status(409).json({ code: "try_again", error: "Please try again." });
    return;
  }
  res.json({ verified: true, email, verificationToken: ticket, expiresInMinutes: GUEST_TICKET_TTL_MINUTES });
});

/** A confirmation makes one application: its id comes from both, so the same form sent again finds it. */
const guestScope = (ticketHash: string) => `guest-application:${ticketHash}`;
const isRequestId = (v: unknown) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

router.post("/guest-applications", async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as SubmissionBody & { verificationToken?: unknown; firstName?: unknown; lastName?: unknown; locale?: unknown };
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
  const ticketHash = sha256Hex(body.verificationToken);
  const nowIso = new Date().toISOString();
  const { data: ticket, error: ticketError } = await supabaseAdmin
    .from("application_email_codes")
    .select("id, email, school_id, verified_at")
    .eq("ticket_hash", ticketHash)
    .is("consumed_at", null)
    .gt("ticket_expires_at", nowIso)
    .maybeSingle();
  if (ticketError && guestSetupMissing(ticketError)) {
    res.status(503).json(GUEST_SETUP_ERROR);
    return;
  }
  if (!ticket || !ticket.verified_at) {
    // Their application went in and the answer got lost: the same form again
    // gets it (only whoever holds the confirmation it was sent with).
    const sent = isRequestId(body.requestId) ? must(await supabaseAdmin.from("student_applications").select("*").eq("id", rowIdFor(guestScope(ticketHash), body.requestId)).maybeSingle()) : null;
    if (sent) {
      const payment = await loadAdmissionPayment(sent.id as string);
      res.status(201).json({
        ...formatApplication(sent),
        ...submittedPayment(payment, sent.fee_status === "awaiting_payment"),
        statusToken: statusTokenFor(sent.id as string),
        reference: applicationReference(sent.id as string),
      });
      return;
    }
    res.status(401).json({ code: "email_not_verified", error: "Your email confirmation has expired or was already used. Ask for a new code." });
    return;
  }
  if (ticket.school_id && ticket.school_id !== body.schoolId) {
    res.status(400).json({ code: "email_not_verified", error: "Confirm your email again for this school." });
    return;
  }
  const opened = await openSchool(body.schoolId);
  if (!opened.ok) {
    res.status(opened.status).json(opened.body);
    return;
  }
  const checked = await prepareSubmission(body);
  if (!checked.ok) {
    res.status(checked.status).json(checked.body);
    return;
  }

  if (body.sponsorship === undefined) {
    const account = await findAccountByEmail(ticket.email as string).then((a) => ({ id: a?.id ?? null }), () => null);
    // Their account is suspended: the same answer as signed in (POST /applications).
    try {
      const closed = account?.id ? await suspensionRefusal(account.id, checked.prepared.schoolId) : null;
      if (closed) {
        res.status(403).json(closed);
        return;
      }
    } catch {
      tenantLookupFailed(res);
      return;
    }
    const needed = account ? await prerequisiteFor(checked.prepared, account.id) : { status: 503, body: PREREQUISITE_LOOKUP_FAILED };
    if (needed) {
      res.status(needed.status).json(needed.body);
      return;
    }
  }

  // The ticket is single-use: claim it before writing (two submits at once can't both use it).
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

  const email = ticket.email as string;
  const locale = isLocale(body.locale) ? body.locale : toLocale(opened.school.default_locale);
  const applicationId = rowIdFor(guestScope(ticketHash), body.requestId);
  // Sponsoring someone: the confirmed address and name are the sponsor's.
  if (body.sponsorship !== undefined) {
    await submitSponsored(res, checked.prepared, { raw: body.sponsorship, firstName, lastName, email, accountId: null, locale, applicationId },
      () => supabaseAdmin.from("application_email_codes").update({ consumed_at: null }).eq("id", ticket.id as string));
    return;
  }
  const stored = await storeApplication(applicationId, checked.prepared, {
    guest: {
      applicant_email: email,
      applicant_first_name: firstName,
      applicant_last_name: lastName,
      applicant_locale: locale,
      email_verified_at: ticket.verified_at,
      status_token_hash: sha256Hex(statusTokenFor(applicationId)),
    },
  });
  if (!stored.ok) {
    // Let them fix it and submit again without a new code.
    await supabaseAdmin.from("application_email_codes").update({ consumed_at: null }).eq("id", ticket.id as string);
    res.status(stored.status).json(stored.body);
    return;
  }
  const app = stored.application;
  sendApplicationReceivedEmail({
    to: email,
    studentName: `${firstName} ${lastName}`,
    schoolName: opened.school.name,
    statusUrl: statusUrlFor(applicationId),
    feeAmount: feeText(app, locale),
    depositAmount: depositText(stored.payment, locale),
    locale,
  }).catch((err) => console.error("[guest-applications] Failed to send the application received email:", err));

  res.status(201).json({
    ...formatApplication(app),
    ...submittedPayment(stored.payment, checked.prepared.fee.required),
    statusToken: statusTokenFor(applicationId),
    reference: applicationReference(applicationId),
  });
});

// ─── GET /applications ────────────────────────────────────────────────────────
// Admin: all applications for their school (with course selections + form responses)
// Student: their own applications with status
router.get(
  "/applications",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId!;
    const isAdmin =
      req.userRole === "admin" || req.userRole === "super_admin";

    if (isAdmin) {
      const schoolId = req.schoolId;
      if (!schoolId) {
        res.status(400).json({ error: "Admin is not associated with a school" });
        return;
      }

      const list = async (responses: string) =>
        (await supabaseAdmin
          .from("student_applications")
          .select(`*, application_course_selections ( course_id, courses ( id, title ) ), ${responses}` as "*")
          .eq("school_id", schoolId)
          .order("created_at", { ascending: false })) as { data: Record<string, unknown>[] | null; error: { message: string } | null };
      let { data, error } = await list(RESPONSES_WITH_LABEL);
      if (missingColumn(error, "field_label")) ({ data, error } = await list(RESPONSES_PLAIN));

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      // The raw rows stay as they were (snake_case + nested selections);
      // camelCase fields the Admissions page reads are added alongside.
      const rows = (data ?? []) as Record<string, unknown>[];
      const applicantIds = Array.from(new Set(rows.map((r) => r.applicant_id as string).filter(Boolean)));
      const programIds = Array.from(new Set(rows.map((r) => r.program_id as string).filter(Boolean)));
      const [{ data: applicants }, { data: programs }, sponsors, payments] = await Promise.all([
        applicantIds.length
          ? supabaseAdmin.from("profiles").select("id, first_name, last_name, email").in("id", applicantIds)
          : Promise.resolve({ data: [] as Record<string, unknown>[] }),
        programIds.length
          ? supabaseAdmin.from("programs").select("id, name").in("id", programIds).eq("school_id", schoolId)
          : Promise.resolve({ data: [] as Record<string, unknown>[] }),
        sponsorsBySchool(schoolId),
        admissionPaymentsBySchool(schoolId),
      ]);
      const applicantById = new Map((applicants ?? []).map((p) => [p.id as string, p as Record<string, unknown>]));
      const programNameById = new Map((programs ?? []).map((p) => [p.id as string, p.name as string]));

      res.json(
        rows.map((raw) => {
          const { status_token_hash: _statusToken, ...r } = raw;
          const p = applicantById.get(r.applicant_id as string);
          const selections = (r.application_course_selections as { courses?: { title?: string } | null }[] | undefined) ?? [];
          const courseTitles = selections.map((sel) => sel.courses?.title).filter(Boolean) as string[];
          return {
            ...r,
            ...formatApplication(r),
            applicantName: (p ? [p.first_name, p.last_name].filter(Boolean).join(" ") : guestName(r)) || null,
            applicantEmail: (p?.email as string | undefined) ?? (r.applicant_email as string | null | undefined) ?? null,
            // Applied without an account (apply-first-join.sql): who they said
            // they are, with the email they proved they own.
            guestApplicant: !!r.applicant_email,
            // Made by a sponsor on their behalf (sponsorship-donations.sql).
            sponsor: sponsors.has(r.id as string) ? mapSponsor(sponsors.get(r.id as string)!) : null,
            // What must be paid to complete the admission (admission-payments.sql).
            admissionPayment: payments.has(r.id as string) ? adminPayment(payments.get(r.id as string)!, r.status) : null,
            emailVerifiedAt: (r.email_verified_at as string | null | undefined) ?? null,
            // What the applicant wrote: the form's questions and answers and
            // their message. The Admissions page showed none of it.
            answers: formAnswers(r),
            applicantMessage: (r.applicant_message as string | null | undefined) ?? null,
            courseTitles,
            // A stand-alone course enrollment (standalone-enrollment.sql), not an application.
            kind: (r.kind as string | undefined) ?? "application",
            enrollCourseId: (r.enroll_course_id as string | null | undefined) ?? null,
            programName:
              (r.program_id ? programNameById.get(r.program_id as string) : null) ??
              // A permanently deleted program leaves its name behind (program-soft-delete.sql).
              ((r.program_name_snapshot as string | null | undefined) || null) ??
              (courseTitles.length ? courseTitles.join(", ") : null),
          };
        })
      );
      return;
    }

    // Student: own applications
    const { data, error } = await supabaseAdmin
      .from("student_applications")
      .select("*")
      .eq("applicant_id", userId)
      .order("created_at", { ascending: false });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json(
      (data ?? []).map((a: Record<string, unknown>) => ({
        id: a.id,
        schoolId: a.school_id,
        status: a.status,
        createdAt: a.created_at,
        updatedAt: a.updated_at,
        programId: a.program_id ?? null,
        kind: (a.kind as string | undefined) ?? "application",
        enrollCourseId: (a.enroll_course_id as string | null | undefined) ?? null,
    prerequisiteState: (a.prerequisite_state as string | null | undefined) ?? null,
        feeStatus: (a.fee_status as string | undefined) ?? "not_required",
        feeAmountCents: a.fee_amount_cents ?? null,
        feeCurrency: a.fee_currency ?? null,
      }))
    );
  }
);

// GET /applications/:id: removed (the web app reads applications from the list and GET /applications/:id/summary).

// ─── PATCH /applications/:id/status ──────────────────────────────────────────
// Admin: update application status with optional notes / rejectionReason
router.patch(
  "/applications/:id/status",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const isAdmin =
      req.userRole === "admin" || req.userRole === "super_admin";

    if (!isAdmin) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { status, notes, rejectionReason, waiveFee, waiverReason, transferStudent, sponsorConfirmed, existingAccountConfirmed, waivePayment: skipPayment, prerequisiteOverride } = (req.body ?? {}) as {
      status?: string;
      notes?: string;
      rejectionReason?: string;
      waiveFee?: boolean;
      waiverReason?: string;
      /** Approve without the payment that completes the admission (it stays on the tuition bill). */
      waivePayment?: boolean;
      /** The admin confirmed moving a student of another school to this one. */
      transferStudent?: boolean;
      /** The school has spoken with the sponsor (a sponsored application). */
      sponsorConfirmed?: boolean;
      /** The person whose address the sponsor gave already has an account, and the admin knows. */
      existingAccountConfirmed?: boolean;
      /** They haven't completed the prerequisite, and the school lets them in. */
      prerequisiteOverride?: boolean;
    };

    if (!status || !VALID_STATUSES.includes(status as ApplicationStatus)) {
      res.status(400).json({
        error: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}`,
      });
      return;
    }

    if ([notes, rejectionReason, waiverReason].some((v) => v != null && (typeof v !== "string" || v.length > MAX_ANSWER_CHARS))) {
      res.status(400).json({ error: `Notes and reasons must be text of at most ${MAX_ANSWER_CHARS} characters` });
      return;
    }

    // Fetch the existing application to validate school ownership
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from("student_applications")
      .select("*")
      .eq("id", id)
      .single();

    if (fetchError || !existing) {
      res.status(404).json({ error: "Application not found" });
      return;
    }

    // Same bypass as GET /applications/:id above, but worse here: a
    // school-less admin could approve another school's application, which
    // auto-enrolls the applicant and rewrites their profile's school_id.
    if (req.userRole !== "super_admin" && existing.school_id !== req.schoolId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    if (await refuseOwnRecord(req, res, existing.applicant_id as string | null)) return;

    // A stand-alone course enrollment has no review: Approve enrols (paid,
    // free, or with the fee waived here), Decline closes it.
    if (existing.kind === "enrollment") {
      await changeEnrollmentStatus(req, res, existing as Record<string, unknown>, { status, rejectionReason, waiveFee, waiverReason, prerequisiteOverride, existingAccountConfirmed });
      return;
    }

    const approving = status === "approved";
    const alreadyApproved = existing.status === "approved";

    // Approval enrols, bills and re-homes the student, none of which a later
    // status change would undo, so an approved application stays approved.
    if (alreadyApproved && !approving) {
      res.status(409).json({
        code: "already_approved",
        error: "This application is already approved and the student is enrolled. Manage the student from Users instead.",
      });
      return;
    }

    // A rejected application is re-opened first (back to a review step), then
    // approved: approving straight from "rejected" skipped that decision.
    if (approving && existing.status === "rejected") {
      res.status(409).json({
        code: "application_rejected",
        error: "This application was rejected. Re-open it (set it back to Under review) before approving it.",
      });
      return;
    }

    // Approval enrols the student in the program's courses: not while the
    // program is in Deleted programs (lib/deletedPrograms.ts). Bulk approve
    // runs this same handler.
    if (approving && !alreadyApproved) {
      let inBin = await isHiddenProgram(existing.program_id as string | null);
      if (!inBin) {
        const picks = must(await supabaseAdmin
          .from("application_course_selections")
          .select("course_id")
          .eq("application_id", id));
        const rows = (picks ?? []) as { course_id: string }[];
        // A program deleted for good leaves only its name behind.
        if (!existing.program_id && existing.program_name_snapshot && rows.length === 0) {
          res.status(409).json(PROGRAM_GONE);
          return;
        }
        inBin = rows.length > 0 && (await withoutHiddenCourses(rows)).length === 0;
      }
      if (inBin) {
        res.status(409).json(PROGRAM_DELETED);
        return;
      }
    }

    // What approval would do to the applicant's account. Refused before
    // anything changes when it would take an account away from another
    // school (staff never; students only once the admin confirms).
    //
    // A guest application (apply-first-join.sql) has no account yet: approval
    // uses the account that already has the verified email, if there is one
    // (then it's planned like any applicant's), or creates one below.
    const guest = !existing.applicant_id;
    let guestAccountId: string | null = null;
    let guestAccountName = "";
    let profilePlan: AdmissionProfilePlan | null = null;
    if (approving && !alreadyApproved) {
      let applicant: { role?: string | null; school_id?: string | null } | null = null;
      if (guest) {
        const email = (existing.applicant_email as string | null) ?? null;
        if (email) {
          let match: Awaited<ReturnType<typeof findAccountByEmail>>;
          try {
            match = await findAccountByEmail(email);
          } catch {
            res.status(503).json({ error: "Couldn't check the applicant's account right now. Try again in a moment." });
            return;
          }
          if (match) {
            // Made by another approval of this application a moment ago (a double
            // click)? Then it is done, not "this address already has an account".
            const now = must(await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle());
            if (now?.status === "approved") {
              res.json({ ...formatApplication(now), congratsEmail: null, alreadyApproved: true, admission: await describeAdmission(now) });
              return;
            }
            guestAccountId = match.id;
            // An account in no school holds nobody's work (and may be a stranger's sign-up with this address).
            guestAccountName = match.school_id ? fullName(match) : "";
          }
          applicant = match ?? { role: null, school_id: null };
        }
      } else {
        const { data, error: applicantError } = await supabaseAdmin
          .from("profiles")
          .select("id, role, school_id")
          .eq("id", existing.applicant_id as string)
          .maybeSingle();
        if (applicantError) {
          res.status(503).json({ error: "Couldn't check the applicant's account right now. Try again in a moment." });
          return;
        }
        applicant = data;
      }
      // Their role in THIS school (school_memberships): the profile row is only
      // where they are working right now.
      const accountId = guest ? guestAccountId : ((existing.applicant_id as string | null) ?? null);
      let roleHere: string | null = null;
      if (accountId) {
        try {
          roleHere = await schoolRoleOf(accountId, existing.school_id as string, ["student"]);
        } catch {
          tenantLookupFailed(res);
          return;
        }
      }
      profilePlan = planAdmissionProfile(applicant, existing.school_id as string, { transferConfirmed: transferStudent === true, roleHere });
      if (profilePlan.action === "block") {
        res.status(409).json({ code: profilePlan.code, error: profilePlan.reason });
        return;
      }
    }

    // The prerequisite (lib/prerequisites.ts): the school decides by name to
    // let in someone who hasn't completed it, and never when it said nobody may.
    let prerequisiteApproved = false;
    if (approving && !alreadyApproved) {
      let missing: Prerequisite[];
      try {
        missing = await missingForApplication(existing, guest ? guestAccountId : (existing.applicant_id as string | null));
      } catch {
        res.status(503).json(PREREQUISITE_LOOKUP_FAILED);
        return;
      }
      // Decided already, and paid for since: that decision stands.
      const decided = existing.prerequisite_state === "approved";
      const needed = decided ? null : prerequisiteRefusal(missing, prerequisiteOverride === true);
      if (needed) {
        res.status(needed.status).json(needed.body);
        return;
      }
      prerequisiteApproved = missing.length > 0 && !decided;
    }

    // A sponsored application: the school confirms with the sponsor first (who
    // they are, and that they will pay), and is told when the student's
    // address, which only the sponsor typed, is already someone's account.
    let confirmSponsorId: string | null = null;
    if (approving && !alreadyApproved && existing.sponsored === true) {
      let sponsor: Awaited<ReturnType<typeof loadSponsor>>;
      try {
        sponsor = await loadSponsor(id);
      } catch {
        res.status(503).json({ error: "Couldn't check the sponsor right now. Try again in a moment." });
        return;
      }
      if (sponsor && !sponsor.contacted_at) {
        if (sponsorConfirmed !== true) {
          res.status(409).json({ code: "sponsor_unconfirmed", error: `Contact the sponsor, ${sponsorName(sponsor)}, before approving, then mark them as confirmed.` });
          return;
        }
        confirmSponsorId = sponsor.id;
      }
      if (guestAccountId && existingAccountConfirmed !== true) {
        res.status(409).json({
          code: "sponsored_account_exists",
          error: "The student's email address already has an account. Check with the student before approving. The sponsor won't be able to see their progress until you give them access.",
        });
        return;
      }
    }

    // The address already has an account in somebody else's name: most often a
    // brother or sister, applied for with the same parent's address. One
    // account is one student, so the school says whether it is one person.
    if (approving && !alreadyApproved && guestAccountId && existing.sponsored !== true && existingAccountConfirmed !== true && namesDiffer(guestName(existing), guestAccountName)) {
      res.status(409).json({
        code: "account_other_name",
        accountName: guestAccountName,
        error: ACCOUNT_OTHER_NAME,
      });
      return;
    }

    // An unpaid application fee blocks approval unless the admin waives it
    // here (recorded with who and when). See POST /applications/:id/waive-fee.
    const updatePayload: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
    // Kept with an acceptance that waits for a payment too: whoever then pays is let in.
    if (prerequisiteApproved) Object.assign(updatePayload, { prerequisite_state: "approved", prerequisite_approved_by: req.userId, prerequisite_approved_at: new Date().toISOString() });
    if (approving && !alreadyApproved) {
      // Paid by card, and Stripe hasn't told us yet: it is paid, not waived.
      if (existing.fee_status === "awaiting_payment" && existing.fee_stripe_session_id && (await confirmFeeCheckout(existing)) === "paid") {
        const { data: fresh } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle();
        if (fresh) Object.assign(existing, fresh);
      }
      const gate = canApproveApplication(existing);
      if (!gate.ok) {
        if (!waiveFee) {
          res.status(409).json({ error: gate.reason, code: "fee_unpaid" });
          return;
        }
        updatePayload.fee_status = "waived";
        updatePayload.fee_waived_by = req.userId;
        updatePayload.fee_waived_at = new Date().toISOString();
        updatePayload.fee_waiver_reason = waiverReason?.trim().slice(0, 500) || null;
      }
    }

    // The payment that completes the admission (lib/admissionPayments.ts).
    // Due with the application: approval waits for it. Due after approval:
    // the decision is noted now, the person is asked to pay, and the student
    // is enrolled by this same route when the money arrives.
    let waivedPayment: AdmissionPaymentRow | null = null;
    let payment: AdmissionPaymentRow | null = null;
    if (!alreadyApproved) {
      try {
        payment = await loadAdmissionPayment(id);
        // Paid by card, and Stripe hasn't told us yet: recorded before deciding (never waived over it).
        if (approving && payment?.status === "due" && payment.stripe_session_id) {
          await confirmAdmissionCheckout(payment);
          payment = await loadAdmissionPayment(id);
        }
      } catch {
        res.status(503).json({ error: "Couldn't check the payment right now. Try again in a moment." });
        return;
      }
    }
    // The school is full (Platform Settings). Never for someone who has paid to complete the admission.
    if (approving && !alreadyApproved && !(payment && isSettled(payment))) {
      const full = await studentLimit(existing.school_id as string, { accountId: guest ? guestAccountId : (existing.applicant_id as string | null) });
      if (full) {
        res.status(full.status).json(full.body);
        return;
      }
    }
    if (approving && payment && !isSettled(payment)) {
      if (skipPayment === true && (payment.status === "due" || payment.status === "refunded")) {
        waivedPayment = payment;
      } else if (payment.status === "due" && payment.due_when === "approval") {
        await acceptApplication(res, existing, payment, {
          updatePayload,
          notes,
          actorId: req.userId ?? null,
          confirmSponsorId,
          options: { transferStudent: transferStudent === true, existingAccountConfirmed: existingAccountConfirmed === true },
        });
        return;
      } else if (payment.status === "due") {
        res.status(409).json({ code: "payment_unpaid", error: "The payment due with this application hasn't been received yet. Wait for it, mark it as received, or approve without it." });
        return;
      } else {
        res.status(409).json({
          code: payment.status === "refunded" ? "payment_returned" : "payment_refund_open",
          error: payment.status === "refunded"
            ? "What was paid with this application was given back. Approve without it: the fees will be on the student's tuition account."
            : "A refund for this application is still under way. Finish it before approving.",
        });
        return;
      }
    }

    // Build update payload
    if (notes !== undefined) updatePayload.notes = notes;
    if (rejectionReason !== undefined)
      updatePayload.rejection_reason = rejectionReason;
    if (approving && !alreadyApproved) {
      updatePayload.reviewed_by = req.userId;
      updatePayload.reviewed_at = new Date().toISOString();
      // A guest whose email already has an account: attached with the claim.
      // An account nobody ever confirmed may be a stranger's sign-up with this
      // address: its password goes before it is given the admission.
      if (guestAccountId) {
        try {
          await lockUnprovenAccount(guestAccountId);
        } catch (err) {
          console.error("[applications] could not secure the applicant's account:", (err as Error)?.message);
          res.status(503).json({ error: "Couldn't check the applicant's account right now. Try again in a moment." });
          return;
        }
        updatePayload.applicant_id = guestAccountId;
      }
    }

    // Back to a review step: an approval waiting for money no longer stands.
    // First: with the status moved and this left undone, the person could
    // still pay, and was then enrolled against the school's decision.
    if (!approving && status !== "rejected" && payment) {
      try {
        await withdrawAcceptance(payment);
      } catch (err) {
        console.error("[applications] acceptance not taken back:", (err as Error)?.message);
        res.status(500).json({ error: "Something went wrong. Try again in a moment." });
        return;
      }
    }

    // Approving claims the transition: only the request that actually moves
    // the row to "approved" runs enrolment/tuition/email, so a double click
    // (or two admins) can't enrol, bill or email twice.
    let updateQuery = supabaseAdmin.from("student_applications").update(updatePayload).eq("id", id);
    // A payment may be completing this application at the same moment: a
    // decision made on a page opened earlier never undoes an approval.
    if (!alreadyApproved) updateQuery = updateQuery.neq("status", "approved");
    if (approving && !alreadyApproved) updateQuery = updateQuery.neq("status", "rejected");
    // Any other decision too: pressed twice (or by two admins) it is made, and e-mailed, once.
    if (!approving) {
      updateQuery = updateQuery.eq("status", existing.status as string);
      updateQuery = existing.reviewed_at ? updateQuery.eq("reviewed_at", existing.reviewed_at as string) : updateQuery.is("reviewed_at", null);
    }
    if (waivedPayment && !(await waivePayment(waivedPayment, req.userId ?? null, waiverReason?.trim().slice(0, 500) || null))) {
      res.status(409).json({ error: "The payment changed while you were working on it. Refresh and try again." });
      return;
    }
    if (approving && !alreadyApproved && guest) updateQuery = updateQuery.is("applicant_id", null);
    if (updatePayload.fee_status === "waived") updateQuery = updateQuery.eq("fee_status", "awaiting_payment");
    let { data: updated, error: updateError } = await updateQuery.select().maybeSingle();

    if (waivedPayment && (updateError || !updated)) await undoWaiver(waivedPayment).catch(() => undefined);
    if (updateError) {
      res.status(500).json({ error: updateError.message });
      return;
    }
    if (!updated) {
      // Someone else approved it (or paid/waived the fee) in the meantime.
      const { data: current } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).single();
      if (approving && current?.status === "approved") {
        // A double click / second admin: nothing runs twice; describe what the first did.
        res.json({ ...formatApplication(current), congratsEmail: null, alreadyApproved: true, admission: await describeAdmission(current) });
        return;
      }
      // The same decision, in the same words. Another reason or note was not saved: they are told.
      const sameWords = (notes === undefined || (notes ?? "") === (current?.notes ?? "")) && (rejectionReason === undefined || (rejectionReason ?? "") === (current?.rejection_reason ?? ""));
      if (!approving && current?.status === status && sameWords) {
        res.json(formatApplication(current));
        return;
      }
      res.status(409).json({ error: "This application changed while you were working on it. Refresh and try again." });
      return;
    }

    // Let go here: a card page left open could still take the money.
    if (updatePayload.fee_status === "waived") await closeApplicationCheckout(updated);

    if (approving) {
      if (alreadyApproved) {
        // Re-approving is a no-op apart from making sure tuition exists
        // (idempotent). The email isn't resent -- use "Resend
        // congratulations email" for that.
        const tuition = updated.applicant_id ? await ensureTuitionForApplication(updated) : { outcome: "free" as const };
        // A deposit that couldn't be moved to the tuition account the first time.
        await creditAdmissionPayment(updated);
        const { data: current } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).single();
        res.json({
          ...formatApplication(current ?? updated),
          congratsEmail: null,
          tuition,
          alreadyApproved: true,
          admission: await describeAdmission(current ?? updated),
        });
        return;
      }
      // Whether this approval made the student's account (a sponsor may then follow it).
      let newAccount = false;
      if (!updated.applicant_id) {
        // A guest with no account yet: create it now that this request owns
        // the approval. If that fails, the approval is undone.
        const attached = await attachGuestAccount(existing, updated, updatePayload);
        if (!attached.ok) {
          if (waivedPayment) await undoWaiver(waivedPayment).catch(() => undefined);
          res.status(attached.status).json(attached.body);
          return;
        }
        updated = attached.application;
        newAccount = attached.created;
      }
      // Finishing an approval that was cut off: the account it had made is still this approval's.
      const cutSince = (req as { cutSince?: string }).cutSince;
      if (cutSince && !newAccount && updated.sponsored === true) newAccount = await madeByCutApproval(updated.applicant_id as string, cutSince);
      if (confirmSponsorId) {
        await supabaseAdmin.from("application_sponsors").update({ contacted_at: new Date().toISOString(), contacted_by: req.userId ?? null }).eq("id", confirmSponsorId).is("contacted_at", null);
      }
      let outcome: Awaited<ReturnType<typeof runApprovalSideEffects>>;
      try {
        outcome = await runApprovalSideEffects(updated!, profilePlan!, { newAccount });
      } catch (err) {
        // Not a student here, not billed or not enrolled: taken back rather
        // than "approved" with nothing to show for it. Every step that was
        // done is found done when they are approved again.
        console.error("[applications] approval not finished, taken back:", (err as Error)?.message);
        const back: Record<string, unknown> = { status: existing.status, reviewed_by: existing.reviewed_by ?? null, reviewed_at: existing.reviewed_at ?? null };
        if (updatePayload.fee_status === "waived") Object.assign(back, { fee_status: "awaiting_payment", fee_waived_by: null, fee_waived_at: null, fee_waiver_reason: null });
        const { error: backError } = await supabaseAdmin.from("student_applications").update(back).eq("id", id).eq("status", "approved").eq("reviewed_at", updatePayload.reviewed_at as string);
        if (backError) console.error("[applications] the unfinished approval could not be taken back:", backError.message);
        if (waivedPayment) await undoWaiver(waivedPayment).catch(() => undefined);
        res.status(500).json({ code: "approval_unfinished", error: "The student could not be enrolled, so the application was not approved. Try again in a moment." });
        return;
      }
      const { data: refreshed } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).single();
      res.json({
        ...formatApplication(refreshed ?? updated),
        congratsEmail: outcome.congratsEmail,
        tuition: outcome.tuition,
        profile: outcome.profile,
        admission: outcome.admission,
      });
      return;
    }

    // Rejected: an open card checkout for its fee can't be paid any more.
    // What was paid to complete the admission goes back to the person who paid.
    if (status === "rejected") {
      await closeApplicationCheckout(updated as Record<string, unknown>);
      if (payment) payment = await onApplicationDeclined(id);
    } else if (payment) {
      // A refund that was never sent isn't owed any more. Also when the status
      // was moved by an earlier try that stopped here.
      try {
        await onApplicationReopened(id);
      } catch (err) {
        console.error("[applications] admission payment not updated:", (err as Error)?.message);
        res.status(500).json({ error: "Something went wrong. Try again in a moment." });
        return;
      }
    }

    // Already at this step, with nothing new to say: a second press (or a
    // second admin) that arrived just after the first isn't news.
    if (status === existing.status && (rejectionReason === undefined || rejectionReason === existing.rejection_reason)) {
      res.json(formatApplication(updated!));
      return;
    }

    // A guest applicant (no account yet): the status email goes to the
    // verified address, with their private status link. No in-app notice.
    if (!existing.applicant_id) {
      // News of a sponsored application goes to the sponsor: the student
      // hears from the school once, when they are admitted.
      if (existing.sponsored === true) {
        void (async () => {
          const sponsor = await loadSponsor(id);
          if (!sponsor || status === existing.status) return;
          const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", existing.school_id as string).maybeSingle();
          await sendSponsorStatus({
            to: sponsor.email,
            sponsorName: sponsorName(sponsor),
            studentName: guestName(existing),
            schoolName: (school?.name as string | undefined) ?? "",
            status,
            reason: rejectionReason,
            statusUrl: statusUrlFor(id),
            locale: await sponsorLocale(sponsor),
          });
        })().catch((err) => console.error("[applications] Failed to send the sponsor's status email:", (err as Error)?.message));
        res.json(formatApplication(updated!));
        return;
      }
      const to = (existing.applicant_email as string | null) ?? null;
      if (to) {
        const guestLocale: Locale = isLocale(existing.applicant_locale) ? existing.applicant_locale : await schoolLocale(existing.school_id as string);
        const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", existing.school_id as string).maybeSingle();
        sendApplicationStatusUpdate({
          to,
          studentName: guestName(existing),
          schoolName: (school?.name as string | undefined) ?? t(guestLocale, "notifications.common.your_school"),
          status,
          reason: rejectionReason,
          statusUrl: statusUrlFor(existing.id as string),
          locale: guestLocale,
        }).catch((err) => console.error("[applications] Failed to send the guest status email:", err));
      }
      res.json(formatApplication(updated!));
      return;
    }

    // Look up applicant details for notifications
    const { data: applicantProfile } = await supabaseAdmin
      .from("profiles")
      .select("id, email, first_name, last_name")
      .eq("id", existing.applicant_id as string)
      .single();

    const studentName = applicantProfile
      ? [applicantProfile.first_name, applicantProfile.last_name]
          .filter(Boolean)
          .join(" ")
      : "Student";

    // Create in-app notification for applicant
    const applicantLocale = await recipientLocale(existing.applicant_id as string);
    const statusLabel =
      applicantLocale === "en" ? status.replace(/_/g, " ") : t(applicantLocale, `email.application.status.${status}`).toLowerCase();
    // Through the shared delivery: the row names the school (a person may
    // apply to several) and opens the application's status page. In-app
    // only (the email follows), once per status.
    await deliver({
      recipients: [{ userId: existing.applicant_id as string }],
      type: "application_status",
      category: "applications",
      transactional: true,
      email: false,
      title: (l) => t(l, "notifications.application_status.title"),
      body: (l) =>
        t(l, "notifications.application_status.body", {
          status: l === applicantLocale ? statusLabel : l === "en" ? status.replace(/_/g, " ") : t(l, `email.application.status.${status}`).toLowerCase(),
        }),
      link: `/applications/${id}`,
      schoolId: existing.school_id as string,
      metadata: { applicationId: id, status },
      // A double click sends one; setting the same status again later does notify.
      dedupeKey: `application_status:${id}:${status}`,
      dedupeWindowSeconds: 60,
    }).catch((err) => console.error("[applications] status notice not stored:", err));

    // Send email notification to applicant
    if (applicantProfile?.email) {
      const { data: school } = await supabaseAdmin
        .from("schools")
        .select("name")
        .eq("id", existing.school_id as string)
        .single();

      sendApplicationStatusUpdate({
        to: applicantProfile.email,
        studentName,
        schoolName: school?.name ?? t(applicantLocale, "notifications.common.your_school"),
        status,
        reason: rejectionReason,
        locale: applicantLocale,
      }).catch((err) =>
        console.error("[applications] Failed to send status update email:", err)
      );
    }

    res.json(formatApplication(updated!));
  }
);

/** PATCH /applications/:id/status for a stand-alone course enrollment (standalone-enrollment.sql). */
async function changeEnrollmentStatus(
  req: AuthenticatedRequest,
  res: Response,
  existing: Record<string, unknown>,
  body: { status: string; rejectionReason?: string; waiveFee?: boolean; waiverReason?: string; prerequisiteOverride?: boolean; existingAccountConfirmed?: boolean },
): Promise<void> {
  const id = existing.id as string;
  if (existing.status === "approved") {
    res.status(409).json({ code: "already_approved", error: "This student is already enrolled. Manage them from the course or Users." });
    return;
  }
  if (body.status === "rejected") {
    if (existing.status === "rejected") {
      res.json(formatApplication(existing));
      return;
    }
    const reason = typeof body.rejectionReason === "string" ? body.rejectionReason.trim().slice(0, 1000) || null : null;
    const declined = await declineEnrollment(existing, reason, req.userId ?? null);
    if (!declined) {
      res.status(409).json({ error: "This enrollment changed while you were working on it. Refresh and try again." });
      return;
    }
    res.json({ ...formatApplication(declined), enrollment: await describeEnrollment(declined) });
    return;
  }
  if (body.status !== "approved") {
    res.status(409).json({ code: "enrollment_status", error: "An enrollment is either enrolled or declined; it has no review steps." });
    return;
  }
  if (existing.status === "rejected") {
    res.status(409).json({ code: "enrollment_declined", error: "This enrollment was declined. The person can enroll again from the school page." });
    return;
  }
  // Waiting for the school's word on the prerequisite: allowed in, then asked to pay (or enrolled, when nothing is due).
  if (existing.prerequisite_state === "waiting") {
    const allowed = await approveWaitingEnrollment(existing, { actorId: req.userId ?? null, override: body.prerequisiteOverride === true });
    if (!allowed.ok) {
      res.status(allowed.status).json(allowed.body);
      return;
    }
    if (allowed.dueCents > 0) {
      const { data: now } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).single();
      res.json({ ...formatApplication(now ?? existing), awaitingPayment: true, enrollment: await describeEnrollment((now as Record<string, unknown> | null) ?? existing) });
      return;
    }
  }
  // Paid by card, and Stripe hasn't told us yet: paid (and enrolled), not waived.
  if (existing.fee_status === "awaiting_payment" && existing.fee_stripe_session_id && (await confirmFeeCheckout(existing)) === "paid") existing.fee_status = "paid";
  if (existing.fee_status === "awaiting_payment") {
    if (!body.waiveFee) {
      res.status(409).json({ code: "fee_unpaid", error: "Nothing has been paid for this enrollment yet. Wait for the payment, mark a Zelle payment received, or enroll them without payment." });
      return;
    }
    const { data: waived } = await supabaseAdmin
      .from("student_applications")
      .update({ fee_status: "waived", fee_waived_by: req.userId, fee_waived_at: new Date().toISOString(), fee_waiver_reason: body.waiverReason?.trim().slice(0, 500) || null })
      .eq("id", id)
      .eq("fee_status", "awaiting_payment")
      .select("id, school_id, fee_stripe_session_id")
      .maybeSingle();
    if (!waived) {
      const { data: cur } = await supabaseAdmin.from("student_applications").select("fee_status").eq("id", id).maybeSingle();
      if (cur?.fee_status === "awaiting_payment") {
        res.status(409).json({ error: "This enrollment changed while you were working on it. Refresh and try again." });
        return;
      }
      // Paid meanwhile: enrol as paid.
    } else {
      await closeApplicationCheckout(waived);
    }
  }
  const done = await completeEnrollment(id, { actorId: req.userId ?? null, samePerson: body.existingAccountConfirmed === true });
  if (done.outcome === "blocked" || done.outcome === "error") {
    res.status(done.status).json({ code: done.code, error: done.error, ...("accountName" in done ? { accountName: done.accountName } : {}) });
    return;
  }
  const { data: fresh } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).single();
  res.json({
    ...formatApplication(fresh ?? existing),
    alreadyApproved: done.outcome === "already_enrolled",
    enrollment: await describeEnrollment((fresh as Record<string, unknown> | null) ?? existing),
    congratsEmail: done.outcome === "enrolled" ? { status: done.email.status, accountKind: done.email.accountKind, ...(done.email.error ? { error: done.email.error } : {}) } : null,
  });
}

/**
 * The school approved, and a payment completes the admission: the decision
 * and what the admin confirmed are kept, the application stays open ("under
 * review" to the rest of the platform) and the payer is asked to pay.
 */
async function acceptApplication(
  res: Response,
  existing: Record<string, unknown>,
  payment: AdmissionPaymentRow,
  opts: { updatePayload: Record<string, unknown>; notes?: string; actorId: string | null; confirmSponsorId: string | null; options: Record<string, unknown> }
): Promise<void> {
  const id = existing.id as string;
  const answer = async (extra: Record<string, unknown> = {}) => {
    const [{ data: app }, now] = await Promise.all([supabaseAdmin.from("student_applications").select("*").eq("id", id).single(), loadAdmissionPayment(id)]);
    res.json({ ...formatApplication(app ?? existing), awaitingPayment: true, admissionPayment: now ? adminPayment(now, app?.status) : null, ...extra });
  };
  if (payment.accepted_at) {
    await answer({ alreadyAccepted: true });
    return;
  }
  const { status: _status, ...fee } = opts.updatePayload;
  let noting = supabaseAdmin
    .from("student_applications")
    .update({ ...fee, ...(opts.notes !== undefined ? { notes: opts.notes } : {}), status: "under_review", updated_at: new Date().toISOString() })
    .eq("id", id)
    .not("status", "in", "(approved,rejected)");
  // A fee paid while the admin was deciding stays paid (this wrote "waived" over it).
  if (fee.fee_status === "waived") noting = noting.eq("fee_status", "awaiting_payment");
  const { data: open, error } = await noting.select("id").maybeSingle();
  if (error || !open) {
    res.status(error ? 500 : 409).json({ error: error ? error.message : "This application changed while you were working on it. Refresh and try again." });
    return;
  }
  if (fee.fee_status === "waived") await closeApplicationCheckout(existing);
  if (opts.confirmSponsorId) {
    await supabaseAdmin.from("application_sponsors").update({ contacted_at: new Date().toISOString(), contacted_by: opts.actorId }).eq("id", opts.confirmSponsorId).is("contacted_at", null);
  }
  const accepted = await acceptPendingPayment(payment, opts.actorId, opts.options);
  if (!accepted) {
    const now = await loadAdmissionPayment(id);
    if (!now?.accepted_at) {
      res.status(409).json({ error: "The payment changed while you were working on it. Refresh and try again." });
      return;
    }
  }
  await answer();
}

/**
 * The payment an approval was waiting for has arrived: runs the approval
 * itself, through the same route an admin's click uses (every check, the
 * account, the tuition, the enrolment and the emails, once).
 */
export async function finishAcceptedApplication(app: Record<string, unknown>, payment: AdmissionPaymentRow): Promise<{ ok: true } | { ok: false; code: string | null; error: string; again: boolean }> {
  const actor = { userId: payment.accepted_by ?? undefined, userRole: "admin", schoolId: app.school_id as string } as unknown as AuthenticatedRequest;
  const options = payment.accepted_options ?? {};
  const { status, body } = await invokeRoute(routeHandlers(router, "patch", "/applications/:id/status"), actor, {
    params: { id: app.id as string },
    body: { status: "approved", sponsorConfirmed: true, transferStudent: options.transferStudent === true, existingAccountConfirmed: options.existingAccountConfirmed === true },
  });
  // `again`: something failed that may work in a moment, not a rule an admin has to decide on.
  return status < 400 ? { ok: true } : { ok: false, code: (body?.code as string | undefined) ?? null, error: String(body?.error ?? "Unknown error"), again: status >= 500 };
}

/**
 * Approvals the server was stopped in the middle of (a new version, a machine
 * that went to sleep). The application said "approved" from the first step on
 * and can't be approved again, so the student stayed without an account, a
 * course or a bill, and a course already paid for was in no book. The letter
 * is the last step and is always noted, sent or not: without it the approval
 * is taken back and done again. Every step that was done is found done.
 */
const CUT_AFTER_MS = 10 * 60_000;
const CUT_WITHIN_MS = 3 * 86_400_000;
// Once per server: if the letter can't be noted, the family would be sent it
// again every hour. (Cut off again, there is a new server, which tries again.)
const cutTried = new Set<string>();
export async function finishCutApprovals(): Promise<number> {
  const cut = must(await supabaseAdmin
    .from("student_applications")
    .select("*")
    .eq("status", "approved")
    .is("congrats_email_status", null)
    .lt("reviewed_at", new Date(Date.now() - CUT_AFTER_MS).toISOString())
    .gt("reviewed_at", new Date(Date.now() - CUT_WITHIN_MS).toISOString())
    .order("reviewed_at")
    .limit(20)) ?? [];
  let finished = 0;
  for (const app of cut as Record<string, unknown>[]) {
    const id = app.id as string;
    if (cutTried.has(id)) continue;
    cutTried.add(id);
    // Taken back by one server only; "reviewed" still says when it was cut off.
    const back = must(await supabaseAdmin
      .from("student_applications")
      .update({ status: app.kind === "enrollment" ? "submitted" : "under_review" })
      .eq("id", id)
      .eq("status", "approved")
      .is("congrats_email_status", null)
      .eq("reviewed_at", app.reviewed_at as string)
      .select("id")
      .maybeSingle());
    if (!back) continue;
    let ok: boolean;
    if (app.kind === "enrollment") {
      const done = await completeEnrollment(id, { actorId: (app.reviewed_by as string | null) ?? null, samePerson: true });
      ok = done.outcome === "enrolled" || done.outcome === "already_enrolled";
    } else {
      // What the admin confirmed the first time stands.
      const actor = { userId: (app.reviewed_by as string | null) ?? undefined, userRole: "admin", schoolId: app.school_id as string, cutSince: app.reviewed_at as string } as unknown as AuthenticatedRequest;
      // Nobody is let into (or welcomed to) a school closed since: it waits for an admin.
      const school = must(await supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", app.school_id as string).maybeSingle());
      const { status } = !school || school.is_active === false || school.deleted_at ? { status: 409 } : await invokeRoute(routeHandlers(router, "patch", "/applications/:id/status"), actor, {
        params: { id },
        body: { status: "approved", sponsorConfirmed: true, transferStudent: true, existingAccountConfirmed: true },
      });
      ok = status < 400;
    }
    console.warn(`[applications] an approval cut off half-way was ${ok ? "finished" : "taken back: it waits for an admin"} (${id})`);
    if (ok) finished++;
  }
  return finished;
}

/**
 * Made after that approval began, and nobody has opened it yet. The sponsor who
 * applied for a new student follows them; finishing the approval later found
 * "an account that was there already" and left the sponsor (often the parent
 * who paid) without access. Not known: no access, the school can give it.
 */
async function madeByCutApproval(studentId: string, since: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(studentId);
  const user = error ? null : data?.user;
  return !!user && !user.email_confirmed_at && !user.last_sign_in_at && Date.parse(user.created_at) >= Date.parse(since);
}

/**
 * After a guest application's approval was claimed: the account for its
 * verified email (created now, unconfirmed and without a password, unless
 * another approval created it a moment ago), attached to the application.
 * On failure the claim is rolled back, so nothing was approved.
 */
async function attachGuestAccount(
  existing: Record<string, unknown>,
  claimed: Record<string, unknown>,
  payload: Record<string, unknown>
): Promise<{ ok: true; application: Record<string, unknown>; created: boolean } | ({ ok: false } & Refusal)> {
  const id = existing.id as string;
  const undo = async () => {
    const back: Record<string, unknown> = {
      status: existing.status ?? "submitted",
      reviewed_by: existing.reviewed_by ?? null,
      reviewed_at: existing.reviewed_at ?? null,
    };
    if (payload.fee_status === "waived") Object.assign(back, { fee_status: "awaiting_payment", fee_waived_by: null, fee_waived_at: null, fee_waiver_reason: null });
    await supabaseAdmin.from("student_applications").update(back).eq("id", id).eq("status", "approved").is("applicant_id", null);
  };
  const email = (claimed.applicant_email as string | null) ?? null;
  if (!email) {
    await undo();
    return { ok: false, status: 409, body: { code: "applicant_missing", error: "The applicant's account no longer exists, so they can't be admitted." } };
  }
  let account: { id: string; created: boolean };
  try {
    account = await ensureApplicantAccount({
      email,
      firstName: (claimed.applicant_first_name as string | null) ?? null,
      lastName: (claimed.applicant_last_name as string | null) ?? null,
      locale: isLocale(claimed.applicant_locale) ? (claimed.applicant_locale as string) : null,
    });
  } catch (err) {
    console.error("[applications] Could not create the applicant's account:", String((err as Error)?.message ?? err));
    await undo();
    return { ok: false, status: 502, body: { code: "account_create_failed", error: "The student's account could not be created, so the application was not approved. Try again in a moment." } };
  }
  const { data: attached, error } = await supabaseAdmin
    .from("student_applications")
    .update({ applicant_id: account.id })
    .eq("id", id)
    .is("applicant_id", null)
    .select()
    .maybeSingle();
  if (attached) return { ok: true, application: attached as Record<string, unknown>, created: account.created };
  const { data: current } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle();
  if (current?.applicant_id) return { ok: true, application: current as Record<string, unknown>, created: false };
  console.error("[applications] Could not attach the new account to the application:", error?.message);
  await undo();
  if (account.created) await deleteNewAccount(account.id);
  return { ok: false, status: 502, body: { code: "account_create_failed", error: "The student's account could not be created, so the application was not approved. Try again in a moment." } };
}


export default router;
