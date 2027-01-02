import { appUrl } from "./appUrl";
import { mailErrorName, noteHealth } from "./healthLog";
import nodemailer, { Transporter } from 'nodemailer';
import { bcp47, has, t, DEFAULT_LOCALE, type Locale } from '../i18n/core';

let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  if (transporter) return transporter;

  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    console.warn('[email] Missing required SMTP env vars (SMTP_HOST, SMTP_USER, SMTP_PASS). Email sending is disabled.');
    return null;
  }

  const port = parseInt(process.env.SMTP_PORT ?? '587', 10);

  const made = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  // Every e-mail goes through here: the Health page counts those that left and those refused.
  const sendMail = made.sendMail.bind(made) as (m: Parameters<Transporter['sendMail']>[0]) => Promise<unknown>;
  made.sendMail = (async (m: Parameters<Transporter['sendMail']>[0]) => {
    try {
      const sent = await sendMail(m);
      noteHealth('email_ok', 'smtp');
      return sent;
    } catch (err) {
      noteHealth('email_failed', mailErrorName(err));
      throw err;
    }
  }) as unknown as typeof made.sendMail;
  transporter = made;

  return transporter;
}

const FROM = process.env.SMTP_FROM ?? 'SolomonQuest <info@solomonquest.com>';

// Brand colors (match the web app theme). PRIMARY = midnight navy hsl(222 44% 14%).
// ACCENT = the champagne gold, deepened to #84602a so white button text on it
// passes WCAG AA (5.7:1); the UI gold #c9a054 is too light for white text.
const PRIMARY = '#141d33';
const ACCENT = '#84602a';

// Every template below interpolates user-controlled text (names, school and
// course titles, forum topic titles, broadcast messages, notification
// bodies) into HTML. Unescaped, anyone who could set e.g. their name or a
// forum topic title could inject links/markup into emails sent under the
// platform's From address (phishing). Each exported sender escapes its
// inputs AFTER building the plain-text subject line.
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function baseLayout(
  title: string,
  body: string,
  options?: { confetti?: boolean; headerTitle?: string; headerLogoUrl?: string; locale?: Locale }
): string {
  const l = options?.locale ?? DEFAULT_LOCALE;
  const confettiRow = options?.confetti
    ? `
          <!-- Confetti -->
          <tr>
            <td style="background:${PRIMARY};padding:0 40px 22px;text-align:center;font-size:26px;line-height:1;letter-spacing:6px;">
              &#127881; &#127882; &#10024; &#127880; &#127882; &#10024; &#127881;
            </td>
          </tr>`
    : "";

  // headerTitle is expected to arrive already HTML-escaped (callers escape
  // schoolName before passing it). The logo URL is raw school-controlled
  // data, so only allow http(s) and escape it for the attribute context.
  const headerTitle = options?.headerTitle ?? "SolomonQuest";
  const headerLogoUrl =
    options?.headerLogoUrl && /^https?:\/\//i.test(options.headerLogoUrl)
      ? escapeHtml(options.headerLogoUrl)
      : undefined;
  // Platform emails (no school branding) use the SolomonQuest wordmark image,
  // served by the web app at /email-header-logo.png; the alt text
  // keeps the name readable when a mail client blocks images.
  const site = appUrl();
  const platformLogo =
    !headerLogoUrl && !options?.headerTitle
      ? `<img src="${escapeHtml(`${site}/email-header-logo.png`)}" alt="SolomonQuest" width="224" height="40" style="width:224px;height:40px;display:inline-block;border:0;" />`
      : null;
  const headerContent = platformLogo
    ? platformLogo
    : headerLogoUrl
    ? `<table cellpadding="0" cellspacing="0"><tr>
        <td style="padding-right:12px;vertical-align:middle;">
          <img src="${headerLogoUrl}" alt="${headerTitle}" height="36" style="height:36px;max-width:120px;display:block;object-fit:contain;" />
        </td>
        <td style="vertical-align:middle;">
          <p style="margin:0;color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:1px;">${headerTitle}</p>
        </td>
      </tr></table>`
    : `<p style="margin:0;color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:1px;">${headerTitle}</p>`;

  return `<!DOCTYPE html>
<html lang="${bcp47(l)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,Helvetica,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:${PRIMARY};padding:28px 40px${options?.confetti ? " 6px" : ""};">
              ${headerContent}
            </td>
          </tr>${confettiRow}
          <!-- Body -->
          <tr>
            <td style="padding:40px;">
              ${body}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background:#f9f9f9;padding:20px 40px;border-top:1px solid #eeeeee;">
              <p style="margin:0;color:#999999;font-size:12px;text-align:center;">
                &copy; ${new Date().getFullYear()} SolomonQuest &mdash; Tiblogics. ${t(l, 'email.footer.rights')}<br/>
                ${t(l, 'email.footer.reason')}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function button(url: string, label: string): string {
  return `<a href="${url}" style="display:inline-block;margin-top:24px;padding:14px 32px;background:${PRIMARY};color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:bold;">${label}</a>`;
}

export function heading(text: string): string {
  return `<h1 style="margin:0 0 16px;color:${PRIMARY};font-size:22px;font-weight:bold;">${text}</h1>`;
}

export function paragraph(text: string): string {
  return `<p style="margin:0 0 12px;color:#444444;font-size:15px;line-height:1.6;">${text}</p>`;
}

// Translation helpers. Catalog text is ours and inserted as-is; every value
// interpolated into it is escaped by the caller first (escapeHtml), exactly
// as before.
export const strong = (html: string) => `<strong>${html}</strong>`;

/** "Hi <strong>Name</strong>," or, with no name, "Hi <strong>there</strong>," (en) / a nameless greeting. */
export function greeting(l: Locale, nameHtml: string | null | undefined): string {
  if (nameHtml) return t(l, 'email.hi', { name: strong(nameHtml) });
  return l === 'en' ? 'Hi <strong>there</strong>,' : t(l, 'email.hi_anon');
}

/** Role name for display ("Teacher"); unknown roles are capitalised as before. Plain text. */
function roleName(l: Locale, role: string): string {
  const key = `common.role.${role.toLowerCase()}`;
  return has(l, key) ? t(l, key) : role.charAt(0).toUpperCase() + role.slice(1);
}

async function send(to: string, subject: string, html: string): Promise<void> {
  const tr = getTransporter();
  if (!tr) return;

  try {
    await tr.sendMail({ from: FROM, to, subject, html });
  } catch (err) {
    // Recipient domain only: full addresses and subjects (names, grades)
    // don't belong in the logs.
    const domain = String(to).split("@").pop() ?? "?";
    const reason = err instanceof Error ? err.message.replace(/[^\s<>"']+@[^\s<>"']+/g, "<address>") : "unknown error";
    console.error(`[email] Failed to send an email to a ${domain} address: ${reason}`);
  }
}

/**
 * Sends one already-rendered email and THROWS on failure (unlike `send`,
 * which logs and swallows), so the parent digest can count failures in its
 * send history. A missing SMTP config is also an error here; callers check
 * isSmtpConfigured() first.
 */
export async function sendRenderedEmail(to: string, subject: string, html: string): Promise<void> {
  const tr = getTransporter();
  if (!tr) throw new Error("SMTP is not configured");
  await tr.sendMail({ from: FROM, to, subject, html });
}

const MAIL_ANSWERS_MS = 12_000;
/** Whether the mail server lets us in right now (a wrong password, or a server that doesn't answer: no). */
export async function mailServerAnswers(): Promise<boolean> {
  const tr = getTransporter();
  if (!tr) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      tr.verify(),
      new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' })), MAIL_ANSWERS_MS); }),
    ]);
    return true;
  } catch (err) {
    noteHealth('email_failed', mailErrorName(err));
    console.error(`[email] The mail server refused us: ${mailErrorName(err)}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

// Used by Super Admin -> Platform Settings' "Send test email" button so an
// admin can confirm SMTP creds actually work without digging through
// server logs. Throws (rather than swallowing, like `send` does) so the
// route can report the real error back to the UI.
export async function sendTestEmail(to: string, locale: Locale = DEFAULT_LOCALE): Promise<void> {
  const l = locale;
  const tr = getTransporter();
  if (!tr) {
    throw new Error("SMTP is not configured (missing SMTP_HOST/SMTP_USER/SMTP_PASS)");
  }
  const body = `
    ${heading(t(l, 'email.smtp_test.heading'))}
    ${paragraph(t(l, 'email.smtp_test.body'))}
  `;
  await tr.sendMail({ from: FROM, to, subject: t(l, 'email.smtp_test.subject'), html: baseLayout(t(l, 'email.smtp_test.heading'), body, { locale: l }) });
}

// ─── 1. Teacher Invite ───────────────────────────────────────────────────────

export interface TeacherInviteParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  schoolName: string;
  schoolLogoUrl?: string;
  inviterName: string;
  inviteUrl: string;
  role?: string;
}

export async function sendTeacherInvite({
  to,
  schoolName,
  schoolLogoUrl,
  inviterName,
  inviteUrl,
  role = 'teacher',
  locale: l = DEFAULT_LOCALE,
}: TeacherInviteParams): Promise<void> {
  const subject = t(l, 'email.teacher_invite.subject', { school: schoolName });
  schoolName = escapeHtml(schoolName);
  inviterName = escapeHtml(inviterName);
  inviteUrl = escapeHtml(inviteUrl);
  const roleLabel = escapeHtml(roleName(l, role));

  const body = `
    ${heading(t(l, 'email.invite.heading', { school: schoolName }))}
    ${paragraph(t(l, 'email.teacher_invite.intro', { inviter: strong(inviterName), school: strong(schoolName), role: strong(roleLabel) }))}
    ${paragraph(t(l, 'email.teacher_invite.about'))}
    ${paragraph(t(l, 'email.teacher_invite.cta_intro'))}
    <div style="text-align:center;margin:32px 0;">
      <a href="${inviteUrl}" style="display:inline-block;padding:16px 40px;background:${ACCENT};color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px;font-weight:bold;letter-spacing:0.3px;">${t(l, 'email.invite.accept')}</a>
    </div>
    <div style="margin:24px 0;padding:16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">
        <strong>${t(l, 'email.invite.expires', { count: 7 })}</strong> ${t(l, 'email.invite.expires_after')}
      </p>
    </div>
    ${paragraph(`<span style="color:#999999;font-size:13px;">${t(l, 'email.teacher_invite.ignore')}</span>`)}
  `;

  await send(to, subject, baseLayout(subject, body, { confetti: true, headerTitle: schoolName, headerLogoUrl: schoolLogoUrl, locale: l }));
}

// ─── 2. Course Assignment Notification ───────────────────────────────────────

export interface CourseAssignmentParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  teacherName: string;
  courseTitle: string;
  schoolName: string;
}

export async function sendCourseAssignmentNotification({
  to,
  teacherName,
  courseTitle,
  schoolName,
  locale: l = DEFAULT_LOCALE,
}: CourseAssignmentParams): Promise<void> {
  const subject = t(l, 'email.course_assignment.subject', { course: courseTitle });
  teacherName = escapeHtml(teacherName);
  courseTitle = escapeHtml(courseTitle);
  schoolName = escapeHtml(schoolName);

  const body = `
    ${heading(t(l, 'email.course_assignment.heading'))}
    ${paragraph(greeting(l, teacherName))}
    ${paragraph(t(l, 'email.course_assignment.body', { course: strong(courseTitle), school: strong(schoolName) }))}
    ${paragraph(t(l, 'email.course_assignment.body2'))}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #e8e8e8;border-radius:6px;overflow:hidden;">
      <tr style="background:#f9f9f9;">
        <td style="padding:12px 16px;color:#666666;font-size:13px;font-weight:bold;width:40%;">${t(l, 'email.label.course')}</td>
        <td style="padding:12px 16px;color:#333333;font-size:13px;">${courseTitle}</td>
      </tr>
      <tr>
        <td style="padding:12px 16px;color:#666666;font-size:13px;font-weight:bold;">${t(l, 'email.label.school')}</td>
        <td style="padding:12px 16px;color:#333333;font-size:13px;">${schoolName}</td>
      </tr>
    </table>
    ${paragraph(t(l, 'email.course_assignment.outro'))}
  `;

  await send(to, subject, baseLayout(subject, body, { locale: l }));
}

// ─── 3. Application Status Update ────────────────────────────────────────────

export interface ApplicationStatusParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  studentName: string;
  schoolName: string;
  status: string;
  reason?: string;
  /** A guest applicant's private status page (apply-first-join.sql). */
  statusUrl?: string;
}

export async function sendApplicationStatusUpdate({
  to,
  studentName,
  schoolName,
  status,
  reason,
  statusUrl,
  locale: l = DEFAULT_LOCALE,
}: ApplicationStatusParams): Promise<void> {
  const subject = t(l, 'email.application.subject', { school: schoolName });
  studentName = escapeHtml(studentName);
  schoolName = escapeHtml(schoolName);
  reason = reason ? escapeHtml(reason) : reason;

  const statusKey = `email.application.status.${status.toLowerCase()}`;
  const statusUpper = escapeHtml(
    l !== 'en' && has(l, statusKey) ? t(l, statusKey).toLocaleUpperCase(bcp47(l)) : status.toUpperCase()
  );
  const isApproved = /approved|accepted/i.test(status);
  const isRejected = /rejected|declined|denied/i.test(status);

  const badgeColor = isApproved ? '#22c55e' : isRejected ? '#ef4444' : '#f59e0b';

  const statusBadge = `
    <div style="display:inline-block;margin:16px 0;padding:8px 20px;background:${badgeColor};color:#ffffff;border-radius:20px;font-size:14px;font-weight:bold;letter-spacing:0.5px;">
      ${statusUpper}
    </div>
  `;

  const reasonBlock = reason
    ? `<div style="margin:16px 0;padding:16px;background:#fff3f3;border-left:4px solid #ef4444;border-radius:0 4px 4px 0;">
        <p style="margin:0;color:#666666;font-size:13px;font-weight:bold;">${t(l, 'email.application.reason')}</p>
        <p style="margin:6px 0 0;color:#444444;font-size:14px;">${reason}</p>
      </div>`
    : '';

  const body = `
    ${heading(t(l, 'email.application.heading', { school: schoolName }))}
    ${paragraph(greeting(l, studentName))}
    ${paragraph(t(l, 'email.application.body', { school: strong(schoolName) }))}
    <p style="margin:8px 0 4px;color:#666666;font-size:13px;">${t(l, 'email.application.status_label')}</p>
    ${statusBadge}
    ${reasonBlock}
    ${isApproved ? paragraph(t(l, 'email.application.welcome')) : ''}
    ${statusUrl ? `${paragraph(t(l, 'email.application.status_link_intro'))}<div style="text-align:center;margin-bottom:16px;">${button(escapeHtml(statusUrl), t(l, 'email.application.view_status'))}</div>` : ''}
    ${paragraph(t(l, 'email.application.questions'))}
  `;

  await send(to, subject, baseLayout(subject, body, { locale: l }));
}

// ─── 3b. Applying without an account (apply-first-join.sql) ─────────────────

export interface ApplicationCodeParams {
  locale?: Locale;
  to: string;
  code: string;
  schoolName: string;
  expiresInMinutes: number;
  /** "enroll": the code is for enrolling in a stand-alone course (standalone-enrollment.sql). "school": confirming a new-school request (schoolName = the school asked for). */
  purpose?: 'apply' | 'enroll' | 'school' | 'account';
  /** "account": the page where the code is typed (a button under the code). */
  linkUrl?: string;
}

/** The 6-digit code that confirms a guest applicant's email. Throws when it can't be sent. */
export async function sendApplicationCodeEmail({ to, code, schoolName, expiresInMinutes, purpose = 'apply', linkUrl, locale: l = DEFAULT_LOCALE }: ApplicationCodeParams): Promise<void> {
  const tr = getTransporter();
  if (!tr) throw new Error("Email is not set up on this platform (SMTP is not configured)");
  const subjectKey = purpose === 'enroll' ? 'email.enroll_code.subject' : purpose === 'school' ? 'email.school_code.subject' : purpose === 'account' ? 'email.account_code.subject' : 'email.apply_code.subject';
  const bodyKey = purpose === 'enroll' ? 'email.enroll_code.body' : purpose === 'school' ? 'email.school_code.body' : purpose === 'account' ? 'email.account_code.body' : 'email.apply_code.body';
  const subject = t(l, subjectKey, { code, school: schoolName });
  const school = escapeHtml(schoolName);
  const body = `
    ${heading(t(l, 'email.apply_code.heading'))}
    ${paragraph(t(l, bodyKey, { school: strong(school) }))}
    <div style="margin:24px 0;text-align:center;">
      <span style="display:inline-block;padding:14px 28px;background:#f4f1ea;border:1px solid #e4dccb;border-radius:8px;font-family:'Courier New',Courier,monospace;font-size:32px;font-weight:bold;letter-spacing:8px;color:${PRIMARY};">${escapeHtml(code)}</span>
    </div>
    ${linkUrl ? `<div style="text-align:center;margin-bottom:16px;">${button(escapeHtml(linkUrl), t(l, 'email.account_code.button'))}</div>` : ''}
    ${paragraph(t(l, 'email.apply_code.expires', { minutes: String(expiresInMinutes) }))}
    ${paragraph(t(l, 'email.apply_code.ignore'))}
  `;
  const text = [
    t(l, 'email.apply_code.heading'),
    '',
    t(l, bodyKey, { school: schoolName }),
    '',
    code,
    '',
    ...(linkUrl ? [`${t(l, 'email.account_code.button')}: ${linkUrl}`, ''] : []),
    t(l, 'email.apply_code.expires', { minutes: String(expiresInMinutes) }),
    t(l, 'email.apply_code.ignore'),
  ].join('\n');
  await tr.sendMail({ from: FROM, to, subject, html: baseLayout(subject, body, { locale: l }), text });
}

export interface ApplicationReceivedParams {
  locale?: Locale;
  to: string;
  studentName: string;
  schoolName: string;
  statusUrl: string;
  /** Set when the school charges an application fee that is still due, e.g. "$25.00". */
  feeAmount?: string | null;
  /** What completes their admission, when it is due with the application. */
  depositAmount?: string | null;
}

/** "We received your application" with the private status link (guest applicants). */
export async function sendApplicationReceivedEmail({ to, studentName, schoolName, statusUrl, feeAmount, depositAmount, locale: l = DEFAULT_LOCALE }: ApplicationReceivedParams): Promise<void> {
  const subject = t(l, 'email.application_received.subject', { school: schoolName });
  const school = escapeHtml(schoolName);
  const body = `
    ${heading(t(l, 'email.application_received.heading'))}
    ${paragraph(greeting(l, studentName ? escapeHtml(studentName) : null))}
    ${paragraph(t(l, 'email.application_received.body', { school: strong(school) }))}
    ${feeAmount ? paragraph(t(l, 'email.application_received.fee', { amount: strong(escapeHtml(feeAmount)) })) : ''}
    ${depositAmount ? paragraph(t(l, 'email.admission_payment.apply_line', { amount: strong(escapeHtml(depositAmount)) })) : ''}
    ${paragraph(t(l, 'email.application_received.status_intro'))}
    <div style="text-align:center;margin-bottom:20px;">${button(escapeHtml(statusUrl), t(l, 'email.application_received.button'))}</div>
    ${paragraph(t(l, 'email.application_received.no_account'))}
    <div style="margin-top:20px;padding:14px 16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">${t(l, 'email.application_received.private')}</p>
    </div>
  `;
  await send(to, subject, baseLayout(subject, body, { locale: l, headerTitle: school }));
}

// ─── 3c. Enrolling in a stand-alone course (standalone-enrollment.sql) ──────

export interface EnrollmentPendingParams {
  locale?: Locale;
  to: string;
  studentName: string;
  schoolName: string;
  courseTitle: string;
  /** What is due to enroll, formatted ("$25.00"); null while the school decides about the prerequisite. */
  amount: string | null;
  /** What they haven't completed, when `amount` is null. */
  prerequisite?: string;
  statusUrl: string;
}

/** "Pay X to finish enrolling" with the private status link (guests). */
export async function sendEnrollmentPendingEmail({ to, studentName, schoolName, courseTitle, amount, prerequisite = "", statusUrl, locale: l = DEFAULT_LOCALE }: EnrollmentPendingParams): Promise<void> {
  const waiting = amount === null;
  const subject = t(l, waiting ? 'email.enrollment_waiting.subject' : 'email.enrollment_pending.subject', { course: courseTitle });
  const school = escapeHtml(schoolName);
  const course = escapeHtml(courseTitle);
  const body = `
    ${heading(t(l, waiting ? 'email.enrollment_waiting.heading' : 'email.enrollment_pending.heading'))}
    ${paragraph(greeting(l, studentName ? escapeHtml(studentName) : null))}
    ${paragraph(t(l, waiting ? 'email.enrollment_waiting.body' : 'email.enrollment_pending.body', { course: strong(course), school: strong(school), amount: strong(escapeHtml(amount ?? '')), prerequisite: strong(escapeHtml(prerequisite)) }))}
    ${paragraph(t(l, waiting ? 'email.enrollment_waiting.status_intro' : 'email.enrollment_pending.status_intro'))}
    <div style="text-align:center;margin-bottom:20px;">${button(escapeHtml(statusUrl), t(l, 'email.enrollment_pending.button'))}</div>
    <div style="margin-top:20px;padding:14px 16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">${t(l, 'email.enrollment_pending.private')}</p>
    </div>
  `;
  await send(to, subject, baseLayout(subject, body, { locale: l, headerTitle: school }));
}

export interface CourseEnrolledParams {
  locale?: Locale;
  to: string;
  studentName: string;
  schoolName: string;
  courseTitle: string;
  /** Set-up link (choose a password) for a new account, else the sign-in page. */
  accountUrl: string;
  accountKind: 'sign_in' | 'set_up';
  fallbackUrl?: string | null;
  expiresInHours?: number | null;
  /** The Tuition page, when something is still to pay. */
  tuitionUrl?: string | null;
  newAccount?: boolean;
}

/** "You're enrolled": the account step and, when owed, the Tuition page. Throws when it can't be sent. */
export async function sendCourseEnrolledEmail(p: CourseEnrolledParams): Promise<void> {
  const l = p.locale ?? DEFAULT_LOCALE;
  const tr = getTransporter();
  if (!tr) throw new Error('Email is not set up on this platform (SMTP is not configured)');
  const subject = t(l, 'email.course_enrolled.subject', { course: p.courseTitle });
  const school = escapeHtml(p.schoolName);
  const course = escapeHtml(p.courseTitle);
  const setUp = p.accountKind === 'set_up';
  const body = `
    ${heading(t(l, 'email.course_enrolled.heading', { course }))}
    ${paragraph(greeting(l, p.studentName ? escapeHtml(p.studentName) : null))}
    ${paragraph(t(l, 'email.course_enrolled.body', { course: strong(course), school: strong(school) }))}
    ${paragraph(t(l, setUp ? 'email.course_enrolled.set_up' : 'email.course_enrolled.sign_in'))}
    <div style="text-align:center;margin-bottom:16px;">${button(escapeHtml(p.accountUrl), t(l, setUp ? 'email.course_enrolled.set_up_button' : 'email.course_enrolled.sign_in_button'))}</div>
    ${setUp && p.fallbackUrl ? paragraph(`<span style="color:#666666;font-size:13px;">${t(l, 'email.course_enrolled.expires', { count: p.expiresInHours ?? 1 })} <a href="${escapeHtml(p.fallbackUrl)}">${t(l, 'email.course_enrolled.new_link')}</a></span>`) : ''}
    ${p.tuitionUrl ? paragraph(t(l, 'email.course_enrolled.tuition', { link: `<a href="${escapeHtml(p.tuitionUrl)}">${t(l, 'email.course_enrolled.tuition_link')}</a>` })) : ''}
  `;
  const text = [
    t(l, 'email.course_enrolled.heading', { course: p.courseTitle }),
    '',
    t(l, 'email.course_enrolled.body', { course: p.courseTitle, school: p.schoolName }),
    t(l, setUp ? 'email.course_enrolled.set_up' : 'email.course_enrolled.sign_in'),
    p.accountUrl,
    ...(p.tuitionUrl ? ['', p.tuitionUrl] : []),
  ].join('\n');
  await tr.sendMail({ from: FROM, to: p.to, subject, html: baseLayout(subject, body, { locale: l, headerTitle: school, confetti: true }), text });
}

export interface EnrollmentDeclinedParams {
  locale?: Locale;
  to: string;
  studentName: string;
  schoolName: string;
  courseTitle: string;
  reason?: string | null;
  /** They had paid: the school refunds it. */
  paid?: boolean;
  statusUrl?: string | null;
}

export async function sendEnrollmentDeclinedEmail({ to, studentName, schoolName, courseTitle, reason, paid, statusUrl, locale: l = DEFAULT_LOCALE }: EnrollmentDeclinedParams): Promise<void> {
  const subject = t(l, 'email.enrollment_declined.subject', { course: courseTitle });
  const school = escapeHtml(schoolName);
  const course = escapeHtml(courseTitle);
  const body = `
    ${heading(t(l, 'email.enrollment_declined.heading'))}
    ${paragraph(greeting(l, studentName ? escapeHtml(studentName) : null))}
    ${paragraph(t(l, 'email.enrollment_declined.body', { course: strong(course), school: strong(school) }))}
    ${reason ? `<div style="margin:16px 0;padding:16px;background:#fff3f3;border-left:4px solid #ef4444;border-radius:0 4px 4px 0;"><p style="margin:0;color:#666666;font-size:13px;font-weight:bold;">${t(l, 'email.application.reason')}</p><p style="margin:6px 0 0;color:#444444;font-size:14px;">${escapeHtml(reason)}</p></div>` : ''}
    ${paid ? paragraph(t(l, 'email.enrollment_declined.paid')) : ''}
    ${statusUrl ? `<div style="text-align:center;margin-bottom:16px;">${button(escapeHtml(statusUrl), t(l, 'email.enrollment_pending.button'))}</div>` : ''}
    ${paragraph(t(l, 'email.application.questions'))}
  `;
  await send(to, subject, baseLayout(subject, body, { locale: l, headerTitle: school }));
}

// ─── 4. Password Reset ───────────────────────────────────────────────────────

export interface PasswordResetParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  resetUrl: string;
  /** How long the link works, when it isn't the sign-in service's hour. */
  minutes?: number;
}

/** Throws when it couldn't be sent: the person is waiting for this one. */
export async function sendPasswordResetEmail({
  to,
  resetUrl,
  minutes,
  locale: l = DEFAULT_LOCALE,
}: PasswordResetParams): Promise<void> {
  const subject = t(l, 'email.password_reset.subject');

  const body = `
    ${heading(t(l, 'email.password_reset.heading'))}
    ${paragraph(t(l, 'email.password_reset.body'))}
    ${paragraph(t(l, 'email.password_reset.cta_intro'))}
    <div style="text-align:center;">${button(escapeHtml(resetUrl), t(l, 'email.password_reset.button'))}</div>
    <div style="margin-top:28px;padding:16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">
        <strong>${t(l, 'email.password_reset.note_label')}</strong> ${t(l, 'email.password_reset.note', { duration: strong(minutes ? t(l, 'email.password_reset.minutes', { count: minutes }) : t(l, 'email.password_reset.one_hour')) })}
      </p>
    </div>
  `;

  await sendEmailOrThrow(to, subject, baseLayout(subject, body, { locale: l }));
}

export interface AlreadyRegisteredParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  loginUrl: string;
  resetUrl: string;
}

/** Someone signed up with the address of an account that exists (routes/sign-up-notice.ts). Throws when it didn't leave. */
export async function sendAlreadyRegisteredEmail({ to, loginUrl, resetUrl, locale: l = DEFAULT_LOCALE }: AlreadyRegisteredParams): Promise<void> {
  const subject = t(l, 'email.already_registered.subject');
  const body = `
    ${heading(t(l, 'email.already_registered.heading'))}
    ${paragraph(t(l, 'email.already_registered.body'))}
    ${paragraph(t(l, 'email.already_registered.cta_intro'))}
    <div style="text-align:center;">${button(escapeHtml(loginUrl), t(l, 'email.already_registered.button'))}</div>
    ${paragraph(`${t(l, 'email.already_registered.forgot')} <a href="${escapeHtml(resetUrl)}" style="color:${PRIMARY};">${t(l, 'email.already_registered.reset_link')}</a>`)}
    <div style="margin-top:28px;padding:16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">${t(l, 'email.already_registered.ignore')}</p>
    </div>
  `;
  await sendEmailOrThrow(to, subject, baseLayout(subject, body, { locale: l }));
}

// ─── 5. Resource Notification ─────────────────────────────────────────────────
// Removed: "new resource" goes through lib/notifications.ts (preferences,
// school branding, a link to the course) with the generic template below.

// ─── 6. Forum Notification ───────────────────────────────────────────────────

export interface ForumNotificationParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  userName: string;
  topicTitle: string;
  notificationType: 'comment' | 'reaction';
}

export async function sendForumNotification({
  to,
  userName,
  topicTitle,
  notificationType,
  locale: l = DEFAULT_LOCALE,
}: ForumNotificationParams): Promise<void> {
  const isComment = notificationType === 'comment';
  const subject = isComment
    ? t(l, 'email.forum.subject_comment', { topic: topicTitle })
    : t(l, 'email.forum.subject_reaction', { topic: topicTitle });
  userName = escapeHtml(userName);
  topicTitle = escapeHtml(topicTitle);

  const icon = isComment ? '&#128172;' : '&#128077;';

  const body = `
    ${heading(t(l, 'email.forum.heading'))}
    ${paragraph(greeting(l, userName))}
    ${paragraph(`${t(l, isComment ? 'email.forum.body_comment' : 'email.forum.body_reaction', { topic: strong(topicTitle) })} ${icon}`)}
    ${paragraph(t(l, 'email.forum.outro'))}
    <div style="margin:20px 0;padding:16px;background:#f0f4ff;border-left:4px solid ${PRIMARY};border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:14px;font-style:italic;">"${topicTitle}"</p>
    </div>
    ${paragraph(`<span style="color:#999999;font-size:13px;">${t(l, 'email.forum.why')}</span>`)}
  `;

  await send(to, subject, baseLayout(subject, body, { locale: l }));
}

// ─── 7. Welcome Email ─────────────────────────────────────────────────────────

export interface WelcomeEmailParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  firstName: string;
  schoolName?: string;
  role?: string;
  loginUrl: string;
}

export async function sendWelcomeEmail({
  to,
  firstName,
  schoolName,
  role = 'student',
  loginUrl,
  locale: l = DEFAULT_LOCALE,
}: WelcomeEmailParams): Promise<void> {
  const roleLabel = escapeHtml(roleName(l, role));
  const subject = schoolName ? t(l, 'email.welcome.subject_school', { school: schoolName }) : t(l, 'email.welcome.subject');
  firstName = escapeHtml(firstName);
  schoolName = schoolName ? escapeHtml(schoolName) : schoolName;
  loginUrl = escapeHtml(loginUrl);

  const featureRows = [
    ['📚', t(l, 'email.welcome.feature.courses.title'), t(l, 'email.welcome.feature.courses.desc')],
    ['📝', t(l, 'email.welcome.feature.assignments.title'), t(l, 'email.welcome.feature.assignments.desc')],
    ['💬', t(l, 'email.welcome.feature.forum.title'), t(l, 'email.welcome.feature.forum.desc')],
    ['🔔', t(l, 'email.welcome.feature.notifications.title'), t(l, 'email.welcome.feature.notifications.desc')],
  ];

  const featuresHtml = featureRows.map(([icon, title, desc]) => `
    <tr>
      <td style="padding:10px 0;vertical-align:top;width:36px;font-size:20px;">${icon}</td>
      <td style="padding:10px 0 10px 12px;vertical-align:top;">
        <p style="margin:0;color:${PRIMARY};font-size:14px;font-weight:bold;">${title}</p>
        <p style="margin:4px 0 0;color:#666666;font-size:13px;line-height:1.5;">${desc}</p>
      </td>
    </tr>
  `).join('');

  const body = `
    ${heading(
      firstName
        ? t(l, 'email.welcome.heading', { name: firstName })
        : l === 'en'
        ? t(l, 'email.welcome.heading', { name: 'there' })
        : t(l, 'email.welcome.heading_anon')
    )}
    ${schoolName ? paragraph(t(l, 'email.welcome.joined', { school: strong(schoolName), role: strong(roleLabel) })) : paragraph(t(l, 'email.welcome.ready'))}
    ${paragraph(t(l, 'email.welcome.what_you_can_do'))}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;">
      ${featuresHtml}
    </table>
    <div style="text-align:center;margin:32px 0;">
      <a href="${loginUrl}" style="display:inline-block;padding:16px 40px;background:${PRIMARY};color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px;font-weight:bold;letter-spacing:0.3px;">${t(l, 'email.welcome.button')} &rarr;</a>
    </div>
    <div style="margin:24px 0;padding:16px;background:#f0f4ff;border-left:4px solid ${PRIMARY};border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">
        <strong>${t(l, 'email.welcome.help_title')}</strong> ${t(l, 'email.welcome.help')}
      </p>
    </div>
    ${paragraph(`<span style="color:#999999;font-size:13px;">${t(l, 'email.welcome.not_you')}</span>`)}
  `;

  await send(to, subject, baseLayout(subject, body, { locale: l }));
}

// ─── 8. Enhanced Invitation (with step-by-step accept flow) ──────────────────

export interface EnhancedInviteParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  schoolName: string;
  schoolLogoUrl?: string;
  inviterName: string;
  inviteUrl: string;
  role?: string;
  /** A teacher's: the courses waiting for them. */
  courses?: string[];
  expiresInDays?: number;
}

export async function sendEnhancedInvite({
  to,
  schoolName,
  schoolLogoUrl,
  inviterName,
  inviteUrl,
  role = 'teacher',
  expiresInDays = 7,
  courses = [],
  locale: l = DEFAULT_LOCALE,
}: EnhancedInviteParams): Promise<void> {
  const roleLabel = escapeHtml(roleName(l, role));
  const subject = t(l, 'email.invite.subject', { school: schoolName });
  schoolName = escapeHtml(schoolName);
  inviterName = escapeHtml(inviterName);
  inviteUrl = escapeHtml(inviteUrl);

  const steps = [
    ['1', t(l, 'email.invite.step1.title'), t(l, 'email.invite.step1.desc')],
    ['2', t(l, 'email.invite.step2.title'), t(l, 'email.invite.step2.desc')],
    ['3', t(l, 'email.invite.step3.title'), t(l, 'email.invite.step3.desc', { role: roleLabel })],
  ];

  const stepsHtml = steps.map(([num, title, desc]) => `
    <tr>
      <td style="padding:10px 0;vertical-align:top;width:32px;">
        <div style="width:28px;height:28px;border-radius:50%;background:${PRIMARY};color:#ffffff;font-size:13px;font-weight:bold;text-align:center;line-height:28px;">${num}</div>
      </td>
      <td style="padding:10px 0 10px 12px;vertical-align:top;">
        <p style="margin:0;color:${PRIMARY};font-size:14px;font-weight:bold;">${title}</p>
        <p style="margin:4px 0 0;color:#666666;font-size:13px;line-height:1.5;">${desc}</p>
      </td>
    </tr>
  `).join('');

  const body = `
    ${heading(t(l, 'email.invite.heading', { school: schoolName }))}
    ${paragraph(t(l, 'email.invite.intro', { inviter: strong(inviterName), school: strong(schoolName), role: strong(roleLabel) }))}
    ${courses.length ? paragraph(`${t(l, 'email.invite.courses')} ${strong(escapeHtml(courses.join(', ')))}`) : ''}
    ${paragraph(t(l, 'email.invite.about'))}
    <p style="margin:20px 0 8px;color:${PRIMARY};font-size:15px;font-weight:bold;">${t(l, 'email.invite.steps_title')}</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
      ${stepsHtml}
    </table>
    <div style="text-align:center;margin:32px 0;">
      <a href="${inviteUrl}" style="display:inline-block;padding:16px 40px;background:${ACCENT};color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px;font-weight:bold;letter-spacing:0.3px;">${t(l, 'email.invite.accept')} &rarr;</a>
    </div>
    <div style="margin:24px 0;padding:16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#444444;font-size:13px;">
        <strong>${t(l, 'email.invite.expires', { count: expiresInDays })}</strong> ${t(l, 'email.invite.expires_after')}
      </p>
    </div>
    ${paragraph(`<span style="color:#999999;font-size:13px;">${t(l, 'email.invite.ignore')}</span>`)}
  `;

  // Says so when it can't be sent: the caller tells the person who sent it.
  await sendEmailOrThrow(to, subject, baseLayout(subject, body, { confetti: true, headerTitle: schoolName, headerLogoUrl: schoolLogoUrl, locale: l }));
}

// ─── 9. Broadcast Message ─────────────────────────────────────────────────────

export interface BroadcastEmailParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  recipientName: string;
  subject: string;
  message: string;
  senderName: string;
  schoolName: string;
}

export async function sendBroadcastEmail({
  to,
  recipientName,
  subject,
  message,
  senderName,
  schoolName,
  locale: l = DEFAULT_LOCALE,
}: BroadcastEmailParams): Promise<void> {
  const body = `
    ${heading(escapeHtml(subject))}
    ${paragraph(greeting(l, escapeHtml(recipientName)))}
    ${paragraph(escapeHtml(message).replace(/\n/g, '<br/>'))}
    <div style="margin:24px 0;padding:16px;background:#f0f4ff;border-left:4px solid ${PRIMARY};border-radius:0 4px 4px 0;">
      <p style="margin:0;color:#666666;font-size:13px;">
        ${t(l, 'email.broadcast.sent_by', { sender: strong(escapeHtml(senderName)), school: escapeHtml(schoolName) })}
      </p>
    </div>
  `;

  // Says so when it can't be sent: the caller tells the person who sent it.
  await sendEmailOrThrow(to, subject, baseLayout(subject, body, { locale: l }));
}

// ─── 10. Generic Notification (fallback for any notifications row) ───────────
// Used by lib/notifications.ts so any notification type (new chat message,
// grade posted, etc.) can reach a user even when they're offline / the app
// tab isn't open, without needing a bespoke template per event type.

export interface GenericNotificationEmailParams {
  /** Recipient language (default English). */
  locale?: Locale;
  to: string;
  recipientName: string;
  title: string;
  body: string;
  /** Full URL the button opens (lib/notifications.ts adds the school to it). */
  url?: string;
  /** Older callers: a path on the web app. */
  link?: string | null;
  appUrl?: string;
  /** The school the notification is about: its name and logo head the e-mail (lib/notificationSchool.ts). */
  schoolName?: string | null;
  schoolLogoUrl?: string | null;
  /** Where the recipient changes which e-mails they get. */
  prefsUrl?: string;
}

export async function sendGenericNotificationEmail({
  to,
  recipientName,
  title,
  body: message,
  url: fullUrl,
  link,
  appUrl: site = appUrl(),
  schoolName,
  schoolLogoUrl,
  prefsUrl,
  locale: l = DEFAULT_LOCALE,
}: GenericNotificationEmailParams): Promise<void> {
  const url = fullUrl ?? (link ? `${site}${link}` : site);
  const school = schoolName ? escapeHtml(schoolName) : null;
  const body = `
    ${heading(escapeHtml(title))}
    ${paragraph(greeting(l, escapeHtml(recipientName)))}
    ${paragraph(escapeHtml(message).replace(/\n/g, '<br/>'))}
    ${button(escapeHtml(url), t(l, 'email.notification.button'))}
    ${school ? `<p style="margin:24px 0 0;color:#666666;font-size:13px;">${t(l, 'email.notification.from_school', { school: strong(school) })}</p>` : ''}
    ${prefsUrl ? `<p style="margin:8px 0 0;color:#999999;font-size:12px;">${t(l, 'email.notification.prefs_intro')} <a href="${escapeHtml(prefsUrl)}" style="color:#666666;">${t(l, 'email.notification.prefs_link')}</a></p>` : ''}
  `;

  // Headed with the school it is about, and named in the subject: someone in
  // several schools can tell which one wrote, and the link opens it there.
  const subject = schoolName ? `${title} \u2014 ${schoolName}` : title;
  await send(to, subject, baseLayout(title, body, { locale: l, ...(school ? { headerTitle: school, headerLogoUrl: schoolLogoUrl ?? undefined } : {}) }));
}

// baseLayout and escapeHtml (exported above) are also used by templates kept
// in their own files, e.g. lib/admissionEmail.ts.

/**
 * Like `send`, but reports failure instead of swallowing it, for emails whose
 * delivery the UI tracks (the admission congratulations email shows
 * "could not be sent" with a Resend button; tuition reminders and receipts
 * report sent / failed counts).
 */
export async function sendEmailOrThrow(to: string, subject: string, html: string, text?: string): Promise<void> {
  const tr = getTransporter();
  if (!tr) throw new Error("Email is not set up on this platform (SMTP is not configured)");
  await tr.sendMail({ from: FROM, to, subject, html, ...(text ? { text } : {}) });
}

/** Alias kept for the tuition ledger code. */
export const sendEmailStrict = sendEmailOrThrow;

// ─── Platform supervisor invitation ───────────────────────────────────────────

export interface PlatformInviteParams {
  locale?: Locale;
  to: string;
  inviterName: string;
  /** A one-time password set-up link (new account) or the sign-in page (existing account). */
  url: string;
  kind: 'set_up' | 'sign_in';
  expiresInHours?: number;
}

/** Sent by Platform team > Invite supervisor (routes/platform-team.ts). Throws when it can't be sent. */
export async function sendPlatformSupervisorInvite({
  to,
  inviterName,
  url,
  kind,
  expiresInHours = 24,
  locale: l = DEFAULT_LOCALE,
}: PlatformInviteParams): Promise<void> {
  const subject = t(l, 'email.platform_invite.subject');
  const safeUrl = escapeHtml(url);
  const body = `
    ${heading(t(l, 'email.platform_invite.heading'))}
    ${paragraph(t(l, 'email.platform_invite.intro', { inviter: strong(escapeHtml(inviterName)), role: strong(escapeHtml(t(l, 'email.platform_invite.role'))) }))}
    ${paragraph(t(l, kind === 'set_up' ? 'email.platform_invite.set_up_intro' : 'email.platform_invite.sign_in_intro'))}
    <div style="text-align:center;">${button(safeUrl, t(l, kind === 'set_up' ? 'email.platform_invite.set_up_button' : 'email.platform_invite.sign_in_button'))}</div>
    ${kind === 'set_up' ? paragraph(`<span style="color:#666666;font-size:13px;">${t(l, 'email.platform_invite.expires', { hours: String(expiresInHours) })}</span>`) : ''}
    ${paragraph(`<span style="color:#999999;font-size:13px;">${t(l, 'email.platform_invite.ignore')}</span>`)}
  `;
  await sendEmailOrThrow(to, subject, baseLayout(subject, body, { locale: l }));
}
