import { noticeExtraRole } from "./roleNotices";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { cleanName, ensureApplicantAccount, normalizeEmail } from "./guestApplications";
import { cleanPhone, givingTableMissing, GIVING_SETUP_ERROR, loadGivingSettings, minPercentFor, validPercent } from "./givingSettings";
import { ensureMembership, addMemberRole } from "./memberships";
import { again, must, mustIfThere } from "./must";
import { invalidateCachedProfile } from "./profileCache";
import { schoolRoleOf } from "./tenant";
import { accountLinkFor, loadProgramPlan } from "./admissionApproval";
import { loadRegistrationFees, resolveRegistrationFee, type RegistrationFeeRow } from "./enrollmentCharges";
import { formatMoneyL, isLocale, schoolLocale, toLocale, type Locale } from "../i18n";
import { sendSponsorApproved } from "./givingEmails";

/**
 * Sponsorships (sponsorship-donations.sql): someone applies on behalf of a
 * student and promises to pay a share of the tuition.
 *
 * It is one ordinary application, for the student: the same questions, fee,
 * review and approval. What differs:
 *  - the SPONSOR's address is the one confirmed with a code (or their signed-in
 *    account). The student's is only what the sponsor typed, so nothing is
 *    sent there until the school approves; status news goes to the sponsor;
 *  - the school confirms with the sponsor before it approves;
 *  - approval gives the sponsor a parent account linked to the student, unless
 *    the student's address already had an account: naming someone's address
 *    must not open that person's grades to a stranger. The school then gives
 *    access itself, once the student agrees.
 */

export const RELATIONSHIPS = ["parent", "guardian", "family", "friend", "employer", "church", "organization", "mentor", "other"] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];
export const PARENT_HOME = "/dashboard/parent";

export interface SponsorRow {
  id: string;
  application_id: string;
  school_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  relationship: Relationship;
  relationship_other: string | null;
  percent: number;
  locale: string | null;
  responsible_at: string;
  contacted_at: string | null;
  contacted_by: string | null;
  sponsor_id: string | null;
  linked_student_id: string | null;
  access_note: string | null;
  approved_email_at: string | null;
  ended_at: string | null;
  created_at: string;
}

export const sponsorName = (s: { first_name: string; last_name: string }): string => `${s.first_name} ${s.last_name}`.trim();

/** The sponsor of an application, or null (none, or the migration hasn't run). Throws when it can't be read. */
export async function loadSponsor(applicationId: string): Promise<SponsorRow | null> {
  const { data, error } = await supabaseAdmin.from("application_sponsors").select("*").eq("application_id", applicationId).maybeSingle();
  if (error) {
    if (givingTableMissing(error)) return null;
    throw new Error(error.message);
  }
  return (data as SponsorRow | null) ?? null;
}

/** The sponsors of a school's applications, by application id. */
export async function sponsorsBySchool(schoolId: string): Promise<Map<string, SponsorRow>> {
  const { data, error } = await supabaseAdmin.from("application_sponsors").select("*").eq("school_id", schoolId).order("created_at", { ascending: false });
  if (error) {
    if (!givingTableMissing(error)) logger.warn({ err: error.message }, "[sponsorship] sponsors not loaded");
    return new Map();
  }
  return new Map(((data ?? []) as SponsorRow[]).map((s) => [s.application_id, s]));
}

/** What the school's admins see. */
export function mapSponsor(s: SponsorRow) {
  return {
    applicationId: s.application_id,
    firstName: s.first_name,
    lastName: s.last_name,
    email: s.email,
    phone: s.phone,
    relationship: s.relationship,
    relationshipOther: s.relationship_other,
    percent: s.percent,
    responsibleAt: s.responsible_at,
    contactedAt: s.contacted_at,
    sponsorId: s.sponsor_id,
    linked: !!s.linked_student_id,
    accessNote: s.access_note,
    approvedEmailAt: s.approved_email_at,
    endedAt: s.ended_at,
    createdAt: s.created_at,
  };
}

// ─── Submitting ─────────────────────────────────────────────────────────────

export interface CleanSponsorship {
  student: { firstName: string; lastName: string; email: string };
  row: Record<string, unknown>;
  sponsorFullName: string;
  sponsorEmail: string;
  percent: number;
}

type Refusal = { status: number; body: Record<string, unknown> };

/**
 * Checks the sponsorship part of an application. `sponsor` is who they are
 * and the address they proved (never one from the request body).
 */
export async function checkSponsorship(
  raw: unknown,
  sponsor: { firstName: string | null; lastName: string | null; email: string; accountId?: string | null; locale: Locale },
  target: { schoolId: string; programId: string | null }
): Promise<{ ok: true; sponsorship: CleanSponsorship } | ({ ok: false } & Refusal)> {
  const refuse = (code: string, error: string, status = 400, extra: Record<string, unknown> = {}) => ({ ok: false as const, status, body: { code, error, ...extra } });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return refuse("invalid_sponsorship", "The sponsorship details are missing.");
  const b = raw as Record<string, unknown>;

  const settings = await loadGivingSettings(target.schoolId);
  if (settings.tableMissing) return { ok: false, status: 503, body: GIVING_SETUP_ERROR };
  if (!settings.sponsorshipEnabled) return refuse("sponsorship_off", "This school isn't taking sponsorships right now.", 409);

  if (!sponsor.firstName || !sponsor.lastName) return refuse("invalid_name", "Enter your first and last name.");
  const student = (b.student ?? {}) as Record<string, unknown>;
  const firstName = cleanName(student.firstName);
  const lastName = cleanName(student.lastName);
  if (!firstName || !lastName) return refuse("invalid_student_name", "Enter the first and last name of the person you are sponsoring.");
  const email = normalizeEmail(student.email);
  if (!email) return refuse("invalid_student_email", "Enter a valid email address for the person you are sponsoring.");
  if (email === sponsor.email.trim().toLowerCase()) return refuse("same_email", "The person you are sponsoring needs their own email address, different from yours.");
  const phone = cleanPhone(b.phone);
  if (!phone) return refuse("invalid_phone", "Enter a phone number the school can reach you on.");
  if (typeof b.relationship !== "string" || !(RELATIONSHIPS as readonly string[]).includes(b.relationship)) {
    return refuse("invalid_relationship", "Say how you know the person you are sponsoring.");
  }
  const other = b.relationship === "other" ? cleanName(b.relationshipOther) : null;
  if (b.relationship === "other" && !other) return refuse("invalid_relationship", "Say how you know the person you are sponsoring.");
  const min = minPercentFor(settings, target.programId);
  if (!validPercent(b.percent) || b.percent < min) return refuse("invalid_percent", `Choose a share of the tuition from ${min}% to 100%.`, 400, { minPercent: min });
  if (b.responsible !== true) return refuse("not_responsible", "Confirm that you will be financially responsible for the share you chose.");

  return {
    ok: true,
    sponsorship: {
      student: { firstName, lastName, email },
      sponsorFullName: `${sponsor.firstName} ${sponsor.lastName}`,
      sponsorEmail: sponsor.email.trim().toLowerCase(),
      percent: b.percent,
      row: {
        school_id: target.schoolId,
        first_name: sponsor.firstName,
        last_name: sponsor.lastName,
        email: sponsor.email.trim().toLowerCase(),
        phone,
        relationship: b.relationship,
        relationship_other: other,
        percent: b.percent,
        locale: sponsor.locale,
        responsible_at: new Date().toISOString(),
        ...(sponsor.accountId ? { sponsor_id: sponsor.accountId } : {}),
      },
    },
  };
}

// ─── What the share comes to ────────────────────────────────────────────────

/** A program's tuition without the registration fee (a fee inside the price is taken off it, as when it is billed). */
export function tuitionWithoutRegistration(
  plan: { amount_cents: number; currency: string | null; registration_included?: boolean | null },
  fees: RegistrationFeeRow[] | null,
  programId: string
): { amountCents: number; currency: string } {
  const currency = (plan.currency || "usd").toLowerCase();
  let amountCents = Math.max(0, Number(plan.amount_cents) || 0);
  if (plan.registration_included && fees) {
    const fee = resolveRegistrationFee(fees, { programId });
    if (fee.currency === currency && fee.amountCents < amountCents) amountCents -= fee.amountCents;
  }
  return { amountCents, currency };
}

export const shareOf = (cents: number, percent: number): number => Math.round((cents * percent) / 100);

/** The tuition this application was billed (never the registration fee), or, before approval, what its program costs. */
async function tuitionOf(app: Record<string, unknown>): Promise<{ amountCents: number; currency: string } | null> {
  const schoolId = app.school_id as string;
  const programId = (app.program_id as string | null) ?? null;
  if (app.status === "approved" && app.applicant_id) {
    const picks = await again(async () => mustIfThere(await supabaseAdmin.from("application_course_selections").select("course_id").eq("application_id", app.id as string)));
    const courses = new Set((picks ?? []).map((p) => p.course_id as string));
    const charges = await again(async () => must(await supabaseAdmin.from("tuition_payments").select("*").eq("school_id", schoolId).eq("student_id", app.applicant_id as string)));
    const mine = ((charges ?? []) as Record<string, unknown>[]).filter(
      (c) => c.charge_kind !== "registration" && (c.id === app.tuition_payment_id || (programId && c.program_id === programId) || (c.course_id && courses.has(c.course_id as string)))
    );
    if (mine.length) {
      const currency = String(mine[0].currency || "usd").toLowerCase();
      const same = mine.filter((c) => String(c.currency || "usd").toLowerCase() === currency);
      return { amountCents: same.reduce((n, c) => n + (Number(c.amount_cents) || 0), 0), currency };
    }
  }
  if (!programId) return null;
  const plan = await loadProgramPlan(schoolId, programId);
  if (!plan || !(plan.amount_cents > 0)) return null;
  return tuitionWithoutRegistration(plan, plan.registration_included ? await loadRegistrationFees(schoolId) : null, programId);
}

export interface SponsorshipView {
  applicationId: string;
  sponsorName: string;
  percent: number;
  programName: string | null;
  tuitionCents: number | null;
  shareCents: number | null;
  currency: string | null;
  /** The person looking is this sponsor. */
  mine: boolean;
}

/** The running sponsorships of a student in one school, for the tuition pages. Never throws. */
export async function sponsorshipsOfStudent(schoolId: string, studentId: string, viewerId: string | null): Promise<SponsorshipView[]> {
  try {
    const { data: apps, error } = await supabaseAdmin
      .from("student_applications")
      .select("*")
      .eq("school_id", schoolId)
      .eq("applicant_id", studentId)
      .eq("status", "approved")
      .eq("sponsored", true);
    if (error || !apps?.length) return [];
    const { data: rows } = await supabaseAdmin
      .from("application_sponsors")
      .select("*")
      .eq("school_id", schoolId)
      .in("application_id", apps.map((a) => a.id as string))
      .is("ended_at", null);
    return await Promise.all(
      ((rows ?? []) as SponsorRow[]).map(async (s) => {
        const app = apps.find((a) => a.id === s.application_id) as Record<string, unknown>;
        const [tuition, { data: program }] = await Promise.all([
          tuitionOf(app),
          app.program_id ? supabaseAdmin.from("programs").select("name").eq("id", app.program_id as string).maybeSingle() : Promise.resolve({ data: null }),
        ]);
        return {
          applicationId: s.application_id,
          sponsorName: sponsorName(s),
          percent: s.percent,
          programName: (program?.name as string | undefined) ?? null,
          tuitionCents: tuition?.amountCents ?? null,
          shareCents: tuition ? shareOf(tuition.amountCents, s.percent) : null,
          currency: tuition?.currency ?? null,
          mine: !!viewerId && s.sponsor_id === viewerId,
        };
      })
    );
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[sponsorship] not loaded for the tuition page");
    return [];
  }
}

// ─── After approval ─────────────────────────────────────────────────────────

/**
 * Gives the sponsor their parent account at the school and, with
 * `allowAccess`, links them to the student. Safe to run again. A role they
 * already have here (a teacher, a student, an admin) stays, and the parent
 * role is added once the school gives the access; until then they are recorded
 * as the sponsor, and the note says why there is no link.
 */
export async function connectSponsor(s: SponsorRow, studentId: string, opts: { allowAccess: boolean }): Promise<SponsorRow> {
  let accountId = s.sponsor_id;
  if (accountId) {
    if (!must(await supabaseAdmin.from("profiles").select("id").eq("id", accountId).maybeSingle())) accountId = null;
  }
  if (!accountId) {
    const made = await ensureApplicantAccount({ email: s.email, firstName: s.first_name, lastName: s.last_name, locale: isLocale(s.locale) ? s.locale : null });
    accountId = made.id;
    if (made.created) {
      const { error } = await supabaseAdmin.from("profiles").update({ phone: s.phone }).eq("id", accountId).is("phone", null);
      if (error) await supabaseAdmin.from("profiles").update({ phone: s.phone }).eq("id", accountId).is("phone", null);
    }
  }

  let note: string | null = null;
  const profile = must(await supabaseAdmin.from("profiles").select("id, role").eq("id", accountId).maybeSingle());
  if (profile?.role === "super_admin" || profile?.role === "platform_supervisor") note = "platform_account";
  else if (accountId === studentId) note = "same_person";
  else {
    // Someone who is something else here (a teacher who sponsors a student) gets
    // the parent role as well, once the school allows the access.
    let roleHere = await schoolRoleOf(accountId, s.school_id, ["parent"]);
    if (!roleHere || (roleHere !== "parent" && opts.allowAccess)) {
      await noticeExtraRole(await addMemberRole(accountId, s.school_id, "parent"), accountId, s.school_id, "parent");
      roleHere = await schoolRoleOf(accountId, s.school_id, ["parent"]);
    }
    if (roleHere === "parent") {
      // Someone with no school yet starts here; anyone else keeps the school they are working in.
      // Also when an earlier try stopped after the membership: their account opened on no school.
      must(await supabaseAdmin
        .from("profiles")
        .update({ role: "parent", school_id: s.school_id })
        .eq("id", accountId)
        .is("school_id", null)
        .or("role.is.null,role.not.in.(super_admin,platform_supervisor)")
        .select("id, role")
        .maybeSingle());
      invalidateCachedProfile(accountId);
    }
    if (!opts.allowAccess) note = "existing_account";
    else if (roleHere !== "parent") note = "other_role";
    else {
      const link = must(await supabaseAdmin.from("parent_student_links").select("id").eq("parent_id", accountId).eq("student_id", studentId).maybeSingle());
      if (!link) {
        // Noted before it is made: only a link known to be the sponsorship's
        // ends with it. Noted after, a failure in between left the sponsor
        // seeing the student's grades for good.
        must(await supabaseAdmin.from("application_sponsors").update({ linked_student_id: studentId }).eq("id", s.id));
        const { error } = await supabaseAdmin
          .from("parent_student_links")
          .upsert({ parent_id: accountId, student_id: studentId }, { onConflict: "parent_id,student_id", ignoreDuplicates: true });
        if (error) throw new Error(error.message);
      }
    }
  }
  const { data: saved, error } = await supabaseAdmin
    .from("application_sponsors")
    .update({ sponsor_id: accountId, access_note: note, updated_at: new Date().toISOString() })
    .eq("id", s.id)
    .select()
    .single();
  if (error || !saved) throw new Error(error?.message ?? "The sponsor could not be saved");
  return saved as SponsorRow;
}

/** "They were admitted" to the sponsor, with their account link. Throws when it can't be sent. */
export async function emailSponsorApproved(app: Record<string, unknown>, s: SponsorRow, studentName: string): Promise<void> {
  if (!s.sponsor_id) throw new Error("The sponsor has no account yet");
  const [{ data: school }, { data: program }, { data: profile }, tuition] = await Promise.all([
    supabaseAdmin.from("schools").select("name").eq("id", s.school_id).maybeSingle(),
    app.program_id ? supabaseAdmin.from("programs").select("name").eq("id", app.program_id as string).maybeSingle() : Promise.resolve({ data: null }),
    supabaseAdmin.from("profiles").select("email").eq("id", s.sponsor_id).maybeSingle(),
    tuitionOf(app),
  ]);
  const locale = await sponsorLocale(s);
  const to = ((profile?.email as string | null) ?? s.email).trim();
  const account = await accountLinkFor(s.sponsor_id, to, { home: PARENT_HOME });
  await sendSponsorApproved({
    to,
    sponsorName: sponsorName(s),
    studentName,
    schoolName: (school?.name as string | undefined) ?? "",
    programName: (program?.name as string | undefined) ?? null,
    percent: s.percent,
    amount: tuition ? formatMoneyL(shareOf(tuition.amountCents, s.percent), tuition.currency, locale) : null,
    hasAccess: !s.access_note,
    account,
    locale,
  });
  await supabaseAdmin.from("application_sponsors").update({ approved_email_at: new Date().toISOString() }).eq("id", s.id);
}

export async function sponsorLocale(s: Pick<SponsorRow, "locale" | "school_id">): Promise<Locale> {
  return isLocale(s.locale) ? s.locale : toLocale(await schoolLocale(s.school_id));
}

/**
 * The sponsor's part of an approval: account, access and email. Never
 * throws: the student is admitted either way, and the school can finish this
 * from Giving.
 */
export async function onSponsoredApproval(app: Record<string, unknown>, opts: { newAccount: boolean }): Promise<void> {
  try {
    const s = await loadSponsor(app.id as string);
    if (!s || s.ended_at) return;
    const connected = await connectSponsor(s, app.applicant_id as string, { allowAccess: opts.newAccount });
    await emailSponsorApproved(app, connected, [app.applicant_first_name, app.applicant_last_name].filter(Boolean).join(" "));
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), applicationId: app.id }, "[sponsorship] the sponsor could not be set up after approval");
  }
}

/**
 * Ends a sponsorship: the record stays, and access this sponsorship gave is
 * taken back unless another running one still gives it. A parent link that
 * was there before is left alone.
 */
export async function endSponsorship(s: SponsorRow, actorId: string | null): Promise<SponsorRow | null> {
  if (s.ended_at) return null;
  // Access first: if this fails, the sponsorship still shows as running and can be ended again.
  if (s.sponsor_id && s.linked_student_id) {
    const { data: apps, error: appsError } = await supabaseAdmin.from("student_applications").select("id").eq("applicant_id", s.linked_student_id).eq("status", "approved");
    if (appsError) throw new Error(appsError.message);
    const ids = (apps ?? []).map((a) => a.id as string).filter((id) => id !== s.application_id);
    const { data: others, error: othersError } = ids.length
      ? await supabaseAdmin.from("application_sponsors").select("id").eq("sponsor_id", s.sponsor_id).in("application_id", ids).is("ended_at", null).is("access_note", null).limit(1)
      : { data: [] as { id: string }[], error: null };
    if (othersError) throw new Error(othersError.message);
    if (others?.length) {
      // The other sponsorship carries the link from now on.
      must(await supabaseAdmin.from("application_sponsors").update({ linked_student_id: s.linked_student_id }).eq("id", others[0].id as string));
    } else {
      const { error: linkError } = await supabaseAdmin.from("parent_student_links").delete().eq("parent_id", s.sponsor_id).eq("student_id", s.linked_student_id);
      if (linkError) throw new Error(linkError.message);
    }
  }
  const { data: ended, error } = await supabaseAdmin
    .from("application_sponsors")
    .update({ ended_at: new Date().toISOString(), ended_by: actorId, linked_student_id: null, updated_at: new Date().toISOString() })
    .eq("id", s.id)
    .is("ended_at", null)
    .select()
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (ended as SponsorRow | null) ?? null;
}
