import { baseLayout, button, escapeHtml, greeting, heading, paragraph, sendEmailOrThrow, strong } from "./email";
import { formatMoneyL, t, type Locale } from "../i18n";
import type { AdmissionPaymentRow } from "./admissionPayments";

/**
 * Emails to the person who pays to complete an admission (the applicant or
 * the sponsor), on the school's behalf. They throw when they can't be sent.
 */

interface Base {
  to: string;
  locale: Locale;
  url: string;
  schoolName: string;
  programName: string | null;
  payment: AdmissionPaymentRow;
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 200);
const center = (html: string) => `<div style="text-align:center;margin-bottom:20px;">${html}</div>`;
const note = (html: string) =>
  `<div style="margin:20px 0;padding:14px 16px;background:#fbf8f2;border-left:4px solid #c9a054;border-radius:0 4px 4px 0;"><p style="margin:0;color:#444444;font-size:13px;line-height:1.6;">${html}</p></div>`;

const values = (p: Base) => ({
  school: strong(escapeHtml(p.schoolName)),
  student: strong(escapeHtml(p.payment.student_name)),
  programme: strong(escapeHtml(p.programName ?? p.schoolName)),
});

/** What the amount is made of, one line each. */
function lines(p: Base): string {
  const { locale: l, payment } = p;
  const row = (label: string, cents: number) =>
    `<tr><td style="padding:6px 0;color:#444444;font-size:14px;">${label}</td><td style="padding:6px 0;text-align:right;color:#111111;font-size:14px;font-weight:600;">${escapeHtml(formatMoneyL(cents, payment.currency, l))}</td></tr>`;
  return `<table role="presentation" width="100%" style="border-collapse:collapse;margin:0 0 20px;border-top:1px solid #eeeeee;border-bottom:1px solid #eeeeee;">
    ${payment.registration_cents ? row(t(l, "email.admission_payment.registration"), payment.registration_cents) : ""}
    ${payment.tuition_cents ? row(t(l, "email.admission_payment.tuition", { percent: payment.tuition_percent ?? "" }), payment.tuition_cents) : ""}
  </table>`;
}

async function send(p: Base, subject: string, body: string): Promise<void> {
  await sendEmailOrThrow(p.to, oneLine(subject), baseLayout(oneLine(subject), body, { locale: p.locale, headerTitle: escapeHtml(p.schoolName) }));
}

export async function sendAdmissionPaymentDue(p: Base & { amountCents: number }): Promise<void> {
  const l = p.locale;
  const who = p.payment.payer_kind;
  const kind = p.payment.accepted_at ? `approved_${who}` : `apply_${who}`;
  const v = { ...values(p), amount: strong(escapeHtml(formatMoneyL(p.amountCents, p.payment.currency, l))) };
  await send(p, t(l, `email.admission_payment.${kind}.subject`, { school: p.schoolName, student: p.payment.student_name }), `
    ${heading(t(l, `email.admission_payment.${kind}.heading`))}
    ${paragraph(greeting(l, escapeHtml(p.payment.payer_name)))}
    ${paragraph(t(l, `email.admission_payment.${kind}.body`, v))}
    ${lines(p)}
    ${!p.payment.registration_refundable && p.payment.registration_cents ? note(t(l, "email.admission_payment.not_refundable")) : ""}
    ${center(button(escapeHtml(p.url), t(l, "email.admission_payment.pay_button")))}
    ${paragraph(`<span style="font-size:13px;color:#666666;">${t(l, "email.admission_payment.question", v)}</span>`)}
  `);
}

export async function sendAdmissionPaymentReceived(p: Base & { amountCents: number; enrolled: boolean }): Promise<void> {
  const l = p.locale;
  const v = { ...values(p), amount: strong(escapeHtml(formatMoneyL(p.amountCents, p.payment.currency, l))) };
  await send(p, t(l, "email.admission_payment.received.subject", { school: p.schoolName }), `
    ${heading(t(l, "email.admission_payment.received.heading"))}
    ${paragraph(greeting(l, escapeHtml(p.payment.payer_name)))}
    ${paragraph(t(l, "email.admission_payment.received.body", v))}
    ${lines(p)}
    ${paragraph(t(l, p.enrolled ? "email.admission_payment.received.enrolled" : "email.admission_payment.received.held", v))}
    ${center(button(escapeHtml(p.url), t(l, "email.application_received.button")))}
  `);
}

export async function sendAdmissionPaymentReturned(p: Base & { backCents: number; keptCents: number; byCard: boolean }): Promise<void> {
  const l = p.locale;
  const money = (c: number) => strong(escapeHtml(formatMoneyL(c, p.payment.currency, l)));
  const v = { ...values(p), amount: money(p.backCents), kept: money(p.keptCents) };
  await send(p, t(l, "email.admission_payment.returned.subject", { school: p.schoolName }), `
    ${heading(t(l, "email.admission_payment.returned.heading"))}
    ${paragraph(greeting(l, escapeHtml(p.payment.payer_name)))}
    ${p.backCents > 0 ? paragraph(t(l, p.byCard ? "email.admission_payment.returned.card" : "email.admission_payment.returned.other", v)) : ""}
    ${p.keptCents > 0 ? paragraph(t(l, "email.admission_payment.returned.kept", v)) : ""}
    ${paragraph(`<span style="font-size:13px;color:#666666;">${t(l, "email.admission_payment.question", v)}</span>`)}
  `);
}
