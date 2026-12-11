import { baseLayout, escapeHtml } from "./email";
import {
  type AdmissionDetails,
  DEFAULT_ADMISSION_DETAILS,
  fillPlaceholders,
  safeHttpUrl,
} from "./admissions";
import { DEFAULT_LOCALE, t, type Locale } from "../i18n/core";
import { formatLongDateL, formatMoneyL } from "../i18n/format";

/**
 * The school-branded "you've been admitted" email. Everything the school
 * typed is plain text: placeholders are filled first, then the result is
 * HTML-escaped. Links were already restricted to http(s) when saved and are
 * re-checked here.
 */

const PRIMARY = "#141d33";
const ACCENT = "#84602a";

export interface AdmissionEmailInput {
  details: AdmissionDetails;
  studentName: string;
  programName: string | null;
  school: { name: string; logoUrl?: string | null };
  /** Set when the approved program is priced. */
  tuition?: { amountCents: number; currency: string; installmentCount?: number; pricingNote?: string | null; url: string } | null;
  /**
   * Where the student goes next: sign in, or set up their password. With
   * `kind`, the label and hint are written in the email's language;
   * otherwise `label`/`hint` are used as given.
   */
  account: { url: string; label: string; hint?: string; kind?: "sign_in" | "set_up" };
  /** The student's language (default English). */
  locale?: Locale;
}

/**
 * The school's own wording is sent exactly as written. Fields still holding
 * the platform's default text (the school never changed them) are ours, so
 * they are translated.
 */
function localizedDetails(d: AdmissionDetails, l: Locale): AdmissionDetails {
  if (l === "en") return d;
  const def = DEFAULT_ADMISSION_DETAILS;
  return {
    ...d,
    headline: d.headline === def.headline ? t(l, "admission.default.headline") : d.headline,
    message: d.message === def.message ? t(l, "admission.default.message") : d.message,
    nextSteps: d.nextSteps.map((s) => {
      const i = def.nextSteps.findIndex((x) => x.title === s.title && x.description === s.description);
      return i === 0 || i === 1
        ? { ...s, title: t(l, `admission.default.step${i + 1}.title`), description: t(l, `admission.default.step${i + 1}.description`) }
        : s;
    }),
  };
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function textToHtml(s: string): string {
  return escapeHtml(s).replace(/\r?\n/g, "<br/>");
}

function p(html: string): string {
  return `<p style="margin:0 0 12px;color:#444444;font-size:15px;line-height:1.6;">${html}</p>`;
}

function sectionTitle(t: string): string {
  return `<p style="margin:28px 0 10px;color:${PRIMARY};font-size:16px;font-weight:bold;">${escapeHtml(t)}</p>`;
}

function cta(url: string, label: string): string {
  return `<a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 34px;background:${ACCENT};color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:bold;">${escapeHtml(label)}</a>`;
}

export function renderAdmissionEmail(input: AdmissionEmailInput): RenderedEmail {
  const l = input.locale ?? DEFAULT_LOCALE;
  const details = localizedDetails(input.details, l);
  const startDate = details.startDate && /^\d{4}-\d{2}-\d{2}$/.test(details.startDate) ? formatLongDateL(details.startDate, l) : "";
  const vars = {
    studentName: input.studentName || t(l, "admission.fallback.student"),
    programName: input.programName || t(l, "admission.fallback.programme"),
    schoolName: input.school.name,
    startDate: startDate || t(l, "admission.fallback.start_date"),
  };
  const account = input.account.kind
    ? {
        ...input.account,
        label: t(l, input.account.kind === "set_up" ? "admission.account.set_up" : "admission.account.sign_in"),
        hint: input.account.kind === "set_up" ? t(l, "admission.account.set_up_hint") : input.account.hint,
      }
    : input.account;
  const money = (cents: number, currency: string) => formatMoneyL(cents, currency || "usd", l);
  const fill = (t: string) => fillPlaceholders(t, vars);

  const headline = fill(details.headline);
  const message = fill(details.message);
  const subject = t(l, "admission.subject", { school: input.school.name }).replace(/[\r\n]+/g, " ").slice(0, 200);

  const accountUrl = safeHttpUrl(account.url);
  const tuitionUrl = input.tuition ? safeHttpUrl(input.tuition.url) : null;

  const summaryRows: [string, string][] = [];
  if (input.programName) summaryRows.push([t(l, "admission.label.programme"), input.programName]);
  if (startDate) summaryRows.push([t(l, "admission.label.start"), startDate]);
  if (input.tuition) {
    const plan =
      input.tuition.installmentCount && input.tuition.installmentCount > 1
        ? ` ${t(l, "admission.installments", { count: input.tuition.installmentCount })}`
        : "";
    summaryRows.push([t(l, "admission.label.tuition"), `${money(input.tuition.amountCents, input.tuition.currency)}${plan}`]);
  }
  const summary = summaryRows.length
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #e8e8e8;border-radius:6px;overflow:hidden;">
        ${summaryRows
          .map(
            ([k, v], i) => `<tr${i % 2 === 0 ? ' style="background:#f9f9f9;"' : ""}>
          <td style="padding:12px 16px;color:#666666;font-size:13px;font-weight:bold;width:40%;">${escapeHtml(k)}</td>
          <td style="padding:12px 16px;color:#333333;font-size:13px;">${escapeHtml(v)}</td>
        </tr>`
          )
          .join("")}
      </table>`
    : "";

  const tuitionBlock =
    input.tuition && tuitionUrl
      ? `<div style="margin:20px 0;padding:16px;background:#f0f4ff;border-left:4px solid ${PRIMARY};border-radius:0 4px 4px 0;">
          <p style="margin:0 0 6px;color:#444444;font-size:14px;">${t(l, "admission.tuition_is", { programme: escapeHtml(input.programName ?? t(l, "admission.fallback.programme")), amount: `<strong>${escapeHtml(money(input.tuition.amountCents, input.tuition.currency))}</strong>` })}${input.tuition.pricingNote ? ` ${escapeHtml(input.tuition.pricingNote)}` : ""}</p>
          <a href="${escapeHtml(tuitionUrl)}" style="color:${PRIMARY};font-size:14px;font-weight:bold;">${t(l, "admission.view_tuition")} &rarr;</a>
        </div>`
      : "";

  const steps = details.nextSteps
    .map((s, i) => {
      const title = fill(s.title);
      const desc = fill(s.description);
      const url = safeHttpUrl(s.url);
      return `<tr>
        <td style="padding:10px 0;vertical-align:top;width:32px;">
          <div style="width:28px;height:28px;border-radius:50%;background:${PRIMARY};color:#ffffff;font-size:13px;font-weight:bold;text-align:center;line-height:28px;">${i + 1}</div>
        </td>
        <td style="padding:10px 0 10px 12px;vertical-align:top;">
          <p style="margin:0;color:${PRIMARY};font-size:14px;font-weight:bold;">${escapeHtml(title)}</p>
          ${desc ? `<p style="margin:4px 0 0;color:#666666;font-size:13px;line-height:1.5;">${textToHtml(desc)}</p>` : ""}
          ${url ? `<p style="margin:6px 0 0;font-size:13px;"><a href="${escapeHtml(url)}" style="color:${ACCENT};font-weight:bold;">${t(l, "admission.open_link")} &rarr;</a></p>` : ""}
        </td>
      </tr>`;
    })
    .join("");

  const docs = details.requiredDocuments.length
    ? `${sectionTitle(t(l, "admission.section.documents"))}
       <ul style="margin:0 0 8px;padding-left:20px;color:#444444;font-size:14px;line-height:1.7;">
         ${details.requiredDocuments.map((d) => `<li>${escapeHtml(fill(d))}</li>`).join("")}
       </ul>`
    : "";

  const links = details.extraLinks
    .map((l) => ({ label: fill(l.label), url: safeHttpUrl(l.url) }))
    .filter((l) => l.url);
  const linksBlock = links.length
    ? `${sectionTitle(t(l, "admission.section.links"))}
       <ul style="margin:0 0 8px;padding-left:20px;font-size:14px;line-height:1.7;">
         ${links.map((l) => `<li><a href="${escapeHtml(l.url!)}" style="color:${PRIMARY};">${escapeHtml(l.label)}</a></li>`).join("")}
       </ul>`
    : "";

  const contactParts: string[] = [];
  if (details.contactName) contactParts.push(`<strong>${escapeHtml(details.contactName)}</strong>`);
  if (details.contactEmail) contactParts.push(`<a href="mailto:${escapeHtml(details.contactEmail)}" style="color:${PRIMARY};">${escapeHtml(details.contactEmail)}</a>`);
  if (details.contactPhone) contactParts.push(escapeHtml(details.contactPhone));
  const contact = contactParts.length
    ? `<div style="margin:28px 0 0;padding:16px;background:#f9f9f9;border-radius:6px;">
        <p style="margin:0 0 4px;color:#666666;font-size:13px;font-weight:bold;">${t(l, "admission.section.contact")}</p>
        <p style="margin:0;color:#444444;font-size:14px;line-height:1.6;">${contactParts.join("<br/>")}</p>
      </div>`
    : "";

  const body = `
    <h1 style="margin:0 0 16px;color:${PRIMARY};font-size:24px;font-weight:bold;">${escapeHtml(headline)}</h1>
    ${message
      .split(/\n{2,}/)
      .map((para) => p(textToHtml(para)))
      .join("")}
    ${summary}
    ${tuitionBlock}
    ${steps ? `${sectionTitle(t(l, "admission.section.next_steps"))}<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;">${steps}</table>` : ""}
    ${docs}
    ${linksBlock}
    ${accountUrl ? `<div style="text-align:center;margin:32px 0 8px;">${cta(accountUrl, account.label)}</div>` : ""}
    ${account.hint ? `<p style="margin:0;text-align:center;color:#999999;font-size:12px;">${escapeHtml(account.hint)}</p>` : ""}
    ${contact}
  `;

  const html = baseLayout(subject, body, {
    confetti: true,
    headerTitle: escapeHtml(input.school.name),
    headerLogoUrl: input.school.logoUrl ?? undefined,
    locale: l,
  });

  const textLines: string[] = [headline, "", message, ""];
  for (const [k, v] of summaryRows) textLines.push(`${k}: ${v}`);
  if (input.tuition && tuitionUrl) textLines.push(`${t(l, "admission.view_tuition")}: ${tuitionUrl}`);
  if (details.nextSteps.length) {
    textLines.push("", `${t(l, "admission.section.next_steps")}:`);
    details.nextSteps.forEach((s, i) => {
      const url = safeHttpUrl(s.url);
      textLines.push(`${i + 1}. ${fill(s.title)}${s.description ? ` - ${fill(s.description)}` : ""}${url ? ` (${url})` : ""}`);
    });
  }
  if (details.requiredDocuments.length) {
    textLines.push("", `${t(l, "admission.text.documents")}:`);
    details.requiredDocuments.forEach((d) => textLines.push(`- ${fill(d)}`));
  }
  for (const l of links) textLines.push(`${l.label}: ${l.url}`);
  if (accountUrl) textLines.push("", `${account.label}: ${accountUrl}`);
  if (contactParts.length) textLines.push("", `${t(l, "admission.text.contact")}: ${[details.contactName, details.contactEmail, details.contactPhone].filter(Boolean).join(", ")}`);

  return { subject, html, text: textLines.join("\n") };
}
