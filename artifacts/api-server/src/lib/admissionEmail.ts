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
  tuition?: { amountCents: number; currency: string; installmentCount?: number; flexible?: boolean; pricingNote?: string | null; url: string } | null;
  /**
   * Where the student goes next: their student dashboard (`sign_in`), or a
   * one-time link to choose a password (`set_up`). With `kind`, the label
   * and hint are written in the email's language; otherwise `label`/`hint`
   * are used as given.
   */
  account: {
    url: string;
    label?: string;
    hint?: string;
    kind?: "sign_in" | "set_up";
    /** Where to get a new link once a set-up link has expired (sign-in page, "Forgot password?"). */
    fallbackUrl?: string | null;
    /** How long a set-up link lasts, for the hint. */
    expiresInHours?: number;
    /** The address the email goes to (the one they sign in with). */
    email?: string | null;
  };
  /** The term the student's courses run in, when the school uses terms. */
  term?: { name: string; startDate: string | null } | null;
  /** The program's own first day: used when the letter sets no start date. */
  programStartDate?: string | null;
  /** Who sponsors this student's place (sponsorship-donations.sql). */
  sponsor?: { name: string; percent: number; hasAccess: boolean } | null;
  /** The student's language (default English). */
  locale?: Locale;
}

/**
 * The school's own wording is sent exactly as written. Fields still holding
 * the platform's default text (the school never changed them) are ours, so
 * they are translated.
 */
function localizedDetails(d: AdmissionDetails, l: Locale, accountKind?: "sign_in" | "set_up"): AdmissionDetails {
  const def = DEFAULT_ADMISSION_DETAILS;
  return {
    ...d,
    headline: d.headline === def.headline ? t(l, "admission.default.headline") : d.headline,
    message: d.message === def.message ? t(l, "admission.default.message") : d.message,
    nextSteps: d.nextSteps.map((s) => {
      const i = def.nextSteps.findIndex((x) => x.title === s.title && x.description === s.description);
      // The default first step says "sign in"; someone who still has to
      // choose a password is told that instead.
      const key = i === 0 && accountKind === "set_up" ? "step1_setup" : `step${i + 1}`;
      return i === 0 || i === 1
        ? { ...s, title: t(l, `admission.default.${key}.title`), description: t(l, `admission.default.${key}.description`) }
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

/** Account links (Supabase verify links) can be longer than a school-typed link. */
function accountHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > 2000 || !/^https?:\/\//i.test(v)) return null;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function renderAdmissionEmail(input: AdmissionEmailInput): RenderedEmail {
  const l = input.locale ?? DEFAULT_LOCALE;
  const kind = input.account.kind;
  const details = localizedDetails(input.details, l, kind);
  const firstDay = details.startDate || input.programStartDate || "";
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(firstDay) ? formatLongDateL(firstDay, l) : "";
  const termStart =
    input.term?.startDate && /^\d{4}-\d{2}-\d{2}/.test(input.term.startDate) ? formatLongDateL(input.term.startDate, l) : "";
  const vars = {
    studentName: input.studentName || t(l, "admission.fallback.student"),
    programName: input.programName || t(l, "admission.fallback.programme"),
    schoolName: input.school.name,
    startDate: startDate || termStart || t(l, "admission.fallback.start_date"),
  };
  const recipient = (input.account.email ?? "").trim();
  const hours = Math.max(1, Math.round(input.account.expiresInHours ?? 1));
  const account = kind
    ? {
        ...input.account,
        label: t(l, kind === "set_up" ? "admission.account.set_up" : "admission.account.sign_in"),
        hint:
          kind === "set_up"
            ? t(l, "admission.account.set_up_hint", { count: hours })
            : recipient
            ? t(l, "admission.account.sign_in_hint", { email: recipient })
            : t(l, "admission.account.sign_in_hint_generic"),
      }
    : { ...input.account, label: input.account.label ?? t(l, "admission.account.sign_in") };
  const money = (cents: number, currency: string) => formatMoneyL(cents, currency || "usd", l);
  const fill = (t: string) => fillPlaceholders(t, vars);

  const headline = fill(details.headline);
  const message = fill(details.message);
  const subject = t(l, "admission.subject", { school: input.school.name }).replace(/[\r\n]+/g, " ").slice(0, 200);

  const accountUrl = accountHttpUrl(account.url);
  const fallbackUrl = kind === "set_up" ? safeHttpUrl(input.account.fallbackUrl) : null;
  const tuitionUrl = input.tuition ? safeHttpUrl(input.tuition.url) : null;

  const summaryRows: [string, string][] = [];
  if (input.programName) summaryRows.push([t(l, "admission.label.programme"), input.programName]);
  if (input.term?.name) {
    summaryRows.push([
      t(l, "admission.label.term"),
      // The start date is its own row when the school set one; don't say it twice.
      termStart && termStart !== startDate ? t(l, "admission.term_value", { term: input.term.name, date: termStart }) : input.term.name,
    ]);
  }
  if (startDate) summaryRows.push([t(l, "admission.label.start"), startDate]);
  if (input.tuition) {
    const plan = input.tuition.flexible
      ? ` ${t(l, "admission.flexible")}`
      : input.tuition.installmentCount && input.tuition.installmentCount > 1
        ? ` ${t(l, "admission.installments", { count: input.tuition.installmentCount })}`
        : "";
    summaryRows.push([t(l, "admission.label.tuition"), `${money(input.tuition.amountCents, input.tuition.currency)}${plan}`]);
  }
  const summary = summaryRows.length
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #e8e8e8;border-radius:6px;overflow:hidden;">
        ${summaryRows
          .map(
            ([k, v], i) => `<tr${i % 2 === 0 ? ' style="background:#f9f9f9;"' : ""}>
          <td style="padding:12px 16px;color:#666666;font-size:13px;font-weight:bold;width:40%;vertical-align:top;">${escapeHtml(k)}</td>
          <td style="padding:12px 16px;color:#333333;font-size:13px;">${escapeHtml(v)}</td>
        </tr>`
          )
          .join("")}
      </table>`
    : "";

  // The invitation: one clear button, a hint, and the same link as text for
  // mail apps that don't show buttons.
  const accountBlock = accountUrl
    ? `<div style="margin:28px 0;padding:24px 20px;border:1px solid #eadfcb;background:#fbf8f2;border-radius:8px;text-align:center;" data-account-kind="${kind ?? "custom"}">
        ${cta(accountUrl, account.label)}
        ${account.hint ? `<p style="margin:14px 0 0;color:#666666;font-size:13px;line-height:1.5;">${escapeHtml(account.hint)}</p>` : ""}
        <p style="margin:14px 0 0;color:#888888;font-size:12px;line-height:1.5;">${escapeHtml(t(l, "admission.account.fallback"))}<br/>
          <a href="${escapeHtml(accountUrl)}" style="color:${PRIMARY};word-break:break-all;">${escapeHtml(accountUrl)}</a></p>
        ${fallbackUrl ? `<p style="margin:12px 0 0;color:#888888;font-size:12px;line-height:1.5;">${escapeHtml(t(l, "admission.account.expired"))} <a href="${escapeHtml(fallbackUrl)}" style="color:${ACCENT};font-weight:bold;">${escapeHtml(t(l, "admission.account.new_link"))}</a></p>` : ""}
      </div>`
    : "";

  const tuitionBlock =
    input.tuition && tuitionUrl
      ? `<div style="margin:20px 0;padding:16px;background:#f0f4ff;border-left:4px solid ${PRIMARY};border-radius:0 4px 4px 0;">
          <p style="margin:0 0 6px;color:#444444;font-size:14px;">${t(l, "admission.tuition_is", { programme: escapeHtml(input.programName ?? t(l, "admission.fallback.programme")), amount: `<strong>${escapeHtml(money(input.tuition.amountCents, input.tuition.currency))}</strong>` })}${input.tuition.pricingNote ? ` ${escapeHtml(input.tuition.pricingNote)}` : ""}</p>
          <a href="${escapeHtml(tuitionUrl)}" style="color:${PRIMARY};font-size:14px;font-weight:bold;">${t(l, "admission.view_tuition")} &rarr;</a>
        </div>`
      : "";

  // Who applied for them and what that person promised, first thing after the
  // school's own words: until this letter the student may know nothing of it.
  const sponsorLines = input.sponsor
    ? [
        t(l, input.programName ? "admission.sponsor.body" : "admission.sponsor.body_general", {
          sponsor: input.sponsor.name,
          programme: input.programName ?? "",
          school: input.school.name,
        }),
        t(l, input.sponsor.percent >= 100 ? "admission.sponsor.share_all" : "admission.sponsor.share", { percent: input.sponsor.percent }),
        ...(input.sponsor.hasAccess ? [t(l, "admission.sponsor.access", { sponsor: input.sponsor.name })] : []),
      ]
    : [];
  const sponsorBlock = input.sponsor
    ? `<div style="margin:20px 0;padding:20px;border:1px solid #eadfcb;background:#fbf8f2;border-radius:8px;" data-sponsor>
        <p style="margin:0 0 8px;color:${ACCENT};font-size:16px;font-weight:bold;">${escapeHtml(t(l, "admission.sponsor.title", { sponsor: input.sponsor.name }))}</p>
        ${sponsorLines.map((x) => `<p style="margin:0 0 8px;color:#444444;font-size:14px;line-height:1.6;">${escapeHtml(x)}</p>`).join("")}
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
    .map((x) => ({ label: fill(x.label), url: safeHttpUrl(x.url) }))
    .filter((x) => x.url);
  const linksBlock = links.length
    ? `${sectionTitle(t(l, "admission.section.links"))}
       <ul style="margin:0 0 8px;padding-left:20px;font-size:14px;line-height:1.7;">
         ${links.map((x) => `<li><a href="${escapeHtml(x.url!)}" style="color:${PRIMARY};">${escapeHtml(x.label)}</a></li>`).join("")}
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
    ${sponsorBlock}
    ${summary}
    ${accountBlock}
    ${tuitionBlock}
    ${steps ? `${sectionTitle(t(l, "admission.section.next_steps"))}<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;">${steps}</table>` : ""}
    ${docs}
    ${linksBlock}
    ${contact}
  `;

  const html = baseLayout(subject, body, {
    confetti: true,
    headerTitle: escapeHtml(input.school.name),
    headerLogoUrl: input.school.logoUrl ?? undefined,
    locale: l,
  });

  const textLines: string[] = [headline, "", message, ""];
  if (input.sponsor) textLines.push(t(l, "admission.sponsor.title", { sponsor: input.sponsor.name }), ...sponsorLines, "");
  for (const [k, v] of summaryRows) textLines.push(`${k}: ${v}`);
  if (accountUrl) {
    textLines.push("", `${account.label}:`, accountUrl);
    if (account.hint) textLines.push(account.hint);
    if (fallbackUrl) textLines.push(`${t(l, "admission.account.expired")} ${t(l, "admission.account.new_link")}: ${fallbackUrl}`);
  }
  if (input.tuition && tuitionUrl) textLines.push("", `${t(l, "admission.view_tuition")}: ${tuitionUrl}`);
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
  for (const x of links) textLines.push(`${x.label}: ${x.url}`);
  if (contactParts.length) textLines.push("", `${t(l, "admission.text.contact")}: ${[details.contactName, details.contactEmail, details.contactPhone].filter(Boolean).join(", ")}`);

  return { subject, html, text: textLines.join("\n") };
}
