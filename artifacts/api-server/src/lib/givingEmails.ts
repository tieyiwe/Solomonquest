import { baseLayout, button, escapeHtml, greeting, heading, paragraph, sendEmailOrThrow, strong } from "./email";
import { t, type Locale } from "../i18n";
import type { AccountLink } from "./admissionApproval";

/**
 * Emails to sponsors and donors, on the school's behalf (its name in the
 * header). Every value a person typed is escaped before it goes into the
 * HTML; the subject is plain text on one line. All of them throw when they
 * can't be sent: callers decide whether that matters.
 */

const center = (html: string) => `<div style="text-align:center;margin-bottom:20px;">${html}</div>`;
const note = (html: string) =>
  `<div style="margin-top:20px;padding:14px 16px;background:#fbf8f2;border-left:4px solid #c9a054;border-radius:0 4px 4px 0;"><p style="margin:0;color:#444444;font-size:13px;line-height:1.6;">${html}</p></div>`;
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 200);

async function deliverHtml(to: string, subject: string, body: string, schoolName: string, locale: Locale): Promise<void> {
  await sendEmailOrThrow(to, oneLine(subject), baseLayout(oneLine(subject), body, { locale, headerTitle: escapeHtml(schoolName) }));
}

interface SponsorBase {
  to: string;
  sponsorName: string;
  studentName: string;
  schoolName: string;
  locale: Locale;
}

/** Right after they apply: thank you, what happens next, and their private status page. */
export async function sendSponsorThankYou(p: SponsorBase & { programName: string | null; percent: number; statusUrl: string; feeAmount: string | null; depositAmount?: string | null }): Promise<void> {
  const l = p.locale;
  const v = { sponsor: strong(escapeHtml(p.sponsorName)), student: strong(escapeHtml(p.studentName)), school: strong(escapeHtml(p.schoolName)), programme: strong(escapeHtml(p.programName ?? "")), percent: p.percent };
  const body = `
    ${heading(t(l, "email.sponsor_thanks.heading"))}
    ${paragraph(greeting(l, escapeHtml(p.sponsorName)))}
    ${paragraph(t(l, p.programName ? "email.sponsor_thanks.body" : "email.sponsor_thanks.body_general", v))}
    ${paragraph(t(l, "email.sponsor_thanks.encourage", v))}
    ${paragraph(t(l, "email.sponsor_thanks.pledge", v))}
    ${paragraph(t(l, "email.sponsor_thanks.next", v))}
    ${p.feeAmount ? paragraph(t(l, "email.application_received.fee", { amount: strong(escapeHtml(p.feeAmount)) })) : ""}
    ${p.depositAmount ? paragraph(t(l, "email.admission_payment.apply_line", { amount: strong(escapeHtml(p.depositAmount)) })) : ""}
    ${center(button(escapeHtml(p.statusUrl), t(l, "email.sponsor_thanks.button")))}
    ${note(t(l, "email.sponsor_thanks.surprise", v))}
    ${paragraph(`<span style="font-size:13px;color:#666666;">${t(l, "email.sponsor_thanks.private")}</span>`)}
  `;
  await deliverHtml(p.to, t(l, "email.sponsor_thanks.subject", { student: p.studentName, school: p.schoolName }), body, p.schoolName, l);
}

/** The application moved on, or was declined. */
export async function sendSponsorStatus(p: SponsorBase & { status: string; reason?: string | null; statusUrl: string }): Promise<void> {
  const l = p.locale;
  const v = { student: strong(escapeHtml(p.studentName)), school: strong(escapeHtml(p.schoolName)), status: strong(escapeHtml(t(l, `email.application.status.${p.status}`))) };
  const rejected = p.status === "rejected";
  const body = `
    ${heading(t(l, "email.sponsor_status.heading"))}
    ${paragraph(greeting(l, escapeHtml(p.sponsorName)))}
    ${paragraph(t(l, rejected ? "email.sponsor_status.declined" : "email.sponsor_status.body", v))}
    ${p.reason ? note(`${t(l, "email.application.reason")} ${escapeHtml(p.reason)}`) : ""}
    ${rejected ? paragraph(t(l, "email.sponsor_status.declined_note", v)) : ""}
    ${center(button(escapeHtml(p.statusUrl), t(l, "email.sponsor_thanks.button")))}
  `;
  await deliverHtml(p.to, t(l, "email.sponsor_status.subject", { student: p.studentName, school: p.schoolName }), body, p.schoolName, l);
}

/** Admitted: what they promised, and their own account (like a parent's). */
export async function sendSponsorApproved(p: SponsorBase & { programName: string | null; percent: number; amount: string | null; hasAccess: boolean; account: AccountLink }): Promise<void> {
  const l = p.locale;
  const v = { student: strong(escapeHtml(p.studentName)), school: strong(escapeHtml(p.schoolName)), programme: strong(escapeHtml(p.programName ?? "")), percent: p.percent, amount: strong(escapeHtml(p.amount ?? "")) };
  const setUp = p.account.kind === "set_up";
  const body = `
    ${heading(t(l, "email.sponsor_approved.heading", { student: escapeHtml(p.studentName) }))}
    ${paragraph(greeting(l, escapeHtml(p.sponsorName)))}
    ${paragraph(t(l, p.programName ? "email.sponsor_approved.body" : "email.sponsor_approved.body_general", v))}
    ${paragraph(t(l, p.amount ? "email.sponsor_approved.pledge_amount" : "email.sponsor_approved.pledge", v))}
    ${paragraph(t(l, p.hasAccess ? "email.sponsor_approved.access" : "email.sponsor_approved.no_access", v))}
    ${center(button(escapeHtml(p.account.url), t(l, setUp ? "email.sponsor_approved.set_up" : "email.sponsor_approved.sign_in")))}
    ${setUp && p.account.fallbackUrl ? paragraph(`<span style="font-size:13px;color:#666666;">${t(l, "admission.account.set_up_hint", { count: p.account.expiresInHours ?? 1 })} ${t(l, "admission.account.expired")} <a href="${escapeHtml(p.account.fallbackUrl)}">${t(l, "admission.account.new_link")}</a></span>`) : ""}
    ${paragraph(t(l, "email.sponsor_approved.thanks", v))}
  `;
  await deliverHtml(p.to, t(l, "email.sponsor_approved.subject", { student: p.studentName, school: p.schoolName }), body, p.schoolName, l);
}

/** The school changed the share they agreed on. */
export async function sendSponsorShareChanged(p: SponsorBase & { percent: number }): Promise<void> {
  const l = p.locale;
  const v = { student: strong(escapeHtml(p.studentName)), school: strong(escapeHtml(p.schoolName)), percent: p.percent };
  const body = `
    ${heading(t(l, "email.sponsor_share.heading"))}
    ${paragraph(greeting(l, escapeHtml(p.sponsorName)))}
    ${paragraph(t(l, "email.sponsor_share.body", v))}
    ${paragraph(t(l, "email.sponsor_share.question", v))}
  `;
  await deliverHtml(p.to, t(l, "email.sponsor_share.subject", { student: p.studentName, school: p.schoolName }), body, p.schoolName, l);
}

/** The gift arrived. Sent once, only after the school (or Stripe) confirmed the money. */
export async function sendDonationThanks(p: { to: string; donorName: string; schoolName: string; amount: string; reference: string; date: string; locale: Locale }): Promise<void> {
  const l = p.locale;
  const v = { school: strong(escapeHtml(p.schoolName)), amount: strong(escapeHtml(p.amount)) };
  const body = `
    ${heading(t(l, "email.donation_thanks.heading"))}
    ${paragraph(greeting(l, escapeHtml(p.donorName)))}
    ${paragraph(t(l, "email.donation_thanks.body", v))}
    ${paragraph(t(l, "email.donation_thanks.encourage", v))}
    ${note(t(l, "email.donation_thanks.record", { ...v, reference: strong(escapeHtml(p.reference)), date: strong(escapeHtml(p.date)) }))}
  `;
  await deliverHtml(p.to, t(l, "email.donation_thanks.subject", { school: p.schoolName }), body, p.schoolName, l);
}
