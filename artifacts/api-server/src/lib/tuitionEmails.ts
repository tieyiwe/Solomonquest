import { baseLayout, escapeHtml } from "./email";
import {
  cleanNote,
  normCurrency,
  todayUtc,
  type ReminderContent,
  type ReminderItemLine,
  type Statement,
} from "./tuitionLedgerCore";
import { DEFAULT_LOCALE, t, type Locale } from "../i18n/core";
import { formatDayL, formatListL, formatMoneyL } from "../i18n/format";

/**
 * School-branded tuition emails: the balance reminder and the payment
 * receipt, plus the reminder text (in-app notification body and plain-text
 * email). Pure string builders (no sending) so they can be rendered and
 * checked in isolation. Every interpolated value is escaped. Everything
 * takes the recipient's language (default English, whose wording is the
 * platform's original copy).
 */

const PRIMARY = "#141d33";

export function appUrl(): string {
  return (process.env.APP_URL ?? process.env.FRONTEND_URL ?? "https://app.solomonquest.com").replace(/\/+$/, "");
}

function p(html: string, style = ""): string {
  return `<p style="margin:0 0 12px;color:#444444;font-size:15px;line-height:1.6;${style}">${html}</p>`;
}

function textBlock(text: string): string {
  return escapeHtml(text).replace(/\n/g, "<br/>");
}

export interface SchoolBrand {
  name: string;
  logoUrl?: string | null;
}

// ─── Reminder content (localized) ───────────────────────────────────────────

/** "Diploma, installment 2 of 3" or just the plan name. Plain text. */
export function installmentLabel(
  i: { planLabel: string; installmentNumber: number; installmentCount: number },
  locale: Locale = DEFAULT_LOCALE
): string {
  return i.installmentCount > 1
    ? t(locale, "tuition.plan_installment", { plan: i.planLabel, n: i.installmentNumber, total: i.installmentCount })
    : i.planLabel;
}

/** One outstanding item as plain text: "Plan, installment 2 of 3: $225.00 (was due 1 Dec 2026, overdue)". */
export function itemLineTextL(l: ReminderItemLine, today: string, locale: Locale = DEFAULT_LOCALE): string {
  const amount = formatMoneyL(l.remainingCents, l.currency, locale);
  let due = "";
  if (l.dueDate) {
    const date = formatDayL(l.dueDate, locale);
    const key = l.overdue ? "tuition.line.was_due_overdue" : l.dueDate < today ? "tuition.line.was_due" : "tuition.line.due";
    due = ` ${t(locale, key, { date })}`;
  }
  return t(locale, "tuition.line.item", { item: installmentLabel(l, locale), amount }) + due;
}

/**
 * The reminder for one recipient, in their language. Same structure and
 * (in English) the same wording as tuitionLedgerCore.buildReminder, which is
 * kept as the dependency-free English reference for unit tests.
 */
export function buildReminderL(input: {
  firstName: string;
  schoolName: string;
  statement: Statement;
  onlinePayments: boolean;
  paymentInstructions?: string | null;
  note?: string | null;
  today?: string;
  /** Set when writing to a parent/guardian: whose balance this is. */
  childName?: string | null;
  locale?: Locale;
}): ReminderContent {
  const loc = input.locale ?? DEFAULT_LOCALE;
  const today = input.today ?? todayUtc();
  const st = input.statement;
  const open = st.items.filter((a) => a.remainingCents > 0);
  const lines: ReminderItemLine[] = open.map((a) => ({
    planLabel: a.item.planLabel,
    installmentNumber: a.item.installmentNumber,
    installmentCount: a.item.installmentCount,
    remainingCents: a.remainingCents,
    currency: a.item.currency,
    dueDate: a.item.dueDate,
    overdue: a.overdue,
    ...(a.item.flexible ? { flexible: true } : {}),
  }));
  const owed = st.totals.filter((x) => x.outstandingCents > 0);
  const totals = owed.map((x) => ({ currency: x.currency, outstandingCents: x.outstandingCents, label: formatMoneyL(x.outstandingCents, x.currency, loc) }));
  const plans = Array.from(new Set(open.map((a) => a.item.planLabel)));
  const name = input.firstName.trim();
  // A flexible balance (any amount, any time) isn't counted as an installment.
  const count = open.filter((a) => !a.item.flexible).length;
  const amount = formatListL(totals.map((x) => x.label), loc) || formatMoneyL(0, normCurrency(st.primaryCurrency), loc);
  const child = input.childName?.trim() || "";
  const amountWithCount = count ? `${amount} ${t(loc, "tuition.reminder.installment_count", { count })}` : amount;
  const balanceKey = `tuition.reminder.balance_${child ? "child" : "own"}${plans.length ? "_plans" : ""}`;
  const hi = name ? t(loc, "tuition.reminder.hi", { name }) : t(loc, "tuition.reminder.hi_anon");
  let summary = `${hi} ${t(loc, balanceKey, { child, plans: formatListL(plans, loc), amount: amountWithCount })}`;
  const nextFlexible = st.nextDue ? st.items.find((a) => a.item.id === st.nextDue!.itemId)?.item.flexible === true : false;
  if (st.nextDue && nextFlexible) {
    // Flexible: no "next payment", the remaining balance and its pay-by date if any.
    const owedHere = formatMoneyL(st.nextDue.amountCents, st.nextDue.currency, loc);
    summary += st.nextDue.dueDate
      ? ` ${t(loc, st.nextDue.dueDate < today ? "tuition.reminder.flexible_was_due" : "tuition.reminder.flexible_due", { amount: owedHere, date: formatDayL(st.nextDue.dueDate, loc) })}`
      : ` ${t(loc, "tuition.reminder.flexible_any_time")}`;
  } else if (st.nextDue) {
    const next = formatMoneyL(st.nextDue.amountCents, st.nextDue.currency, loc);
    summary += st.nextDue.dueDate
      ? ` ${t(loc, st.nextDue.dueDate < today ? "tuition.reminder.next_was_due" : "tuition.reminder.next_due", { amount: next, date: formatDayL(st.nextDue.dueDate, loc) })}`
      : ` ${t(loc, "tuition.reminder.next_no_date", { amount: next })}`;
  }
  const overdueTotals = st.totals.filter((x) => x.overdueCents > 0).map((x) => formatMoneyL(x.overdueCents, x.currency, loc));
  if (overdueTotals.length) summary += ` ${t(loc, "tuition.reminder.overdue", { count: overdueTotals.length, amounts: formatListL(overdueTotals, loc) })}`;

  const linkLabel = t(loc, input.onlinePayments ? "tuition.reminder.view_and_pay" : "tuition.reminder.view_balance");
  const linkPath = "/dashboard/student/tuition";
  const note = cleanNote(input.note);
  const instructions = (input.paymentInstructions ?? "").trim();

  const parts = [summary, "", t(loc, "tuition.reminder.outstanding")];
  for (const l of lines) parts.push(`• ${itemLineTextL(l, today, loc)}`);
  for (const x of totals) parts.push(t(loc, "tuition.reminder.total_due_line", { amount: x.label }));
  const extra: string[] = [];
  if (note) extra.push("", t(loc, "tuition.reminder.note_line", { school: input.schoolName, note }));
  if (!input.onlinePayments && instructions) extra.push("", t(loc, "tuition.reminder.how_to_pay_colon"), instructions);
  parts.push(...extra, "", `${linkLabel}: ${linkPath}`);

  return {
    subject: t(loc, child ? "tuition.reminder.subject_child" : "tuition.reminder.subject_own", { school: input.schoolName, child, amount }),
    summary,
    lines,
    totals,
    text: parts.join("\n"),
    linkLabel,
    linkPath,
    extraLines: extra,
  };
}

// ─── Reminder email ─────────────────────────────────────────────────────────

export function reminderEmailHtml(input: {
  school: SchoolBrand;
  content: ReminderContent;
  today: string;
  note?: string;
  paymentInstructions?: string | null;
  onlinePayments: boolean;
  linkPath: string;
  locale?: Locale;
}): string {
  const { content, school } = input;
  const loc = input.locale ?? DEFAULT_LOCALE;
  const url = `${appUrl()}${input.linkPath}`;
  const rows = content.lines
    .map((l, idx) => {
      const planHtml = l.flexible
        ? `${escapeHtml(l.planLabel)}<br/><span style="color:#666666;font-size:12px;">${t(loc, "tuition.flexible_line")}</span>`
        : l.installmentCount > 1
          ? `${escapeHtml(l.planLabel)} &middot; ${t(loc, "tuition.installment_of", { n: l.installmentNumber, total: l.installmentCount })}`
          : escapeHtml(l.planLabel);
      const date = escapeHtml(formatDayL(l.dueDate, loc));
      const due = l.dueDate
        ? `<span style="color:${l.overdue ? "#b91c1c" : "#666666"};font-size:12px;">${l.overdue ? `${t(loc, "tuition.overdue")} &middot; ${t(loc, "tuition.was_due_date", { date })}` : t(loc, "tuition.due_date", { date })}</span>`
        : "";
      return `<tr style="background:${idx % 2 ? "#ffffff" : "#f9f9f9"};">
        <td style="padding:10px 14px;color:#333333;font-size:13px;">${planHtml}<br/>${due}</td>
        <td style="padding:10px 14px;color:#333333;font-size:13px;text-align:right;white-space:nowrap;font-weight:bold;">${escapeHtml(formatMoneyL(l.remainingCents, l.currency, loc))}</td>
      </tr>`;
    })
    .join("");
  const totalRows = content.totals
    .map(
      (x) => `<tr>
        <td style="padding:12px 14px;border-top:2px solid ${PRIMARY};color:${PRIMARY};font-size:14px;font-weight:bold;">${t(loc, "tuition.total_due")}${content.totals.length > 1 ? ` (${escapeHtml(x.currency.toUpperCase())})` : ""}</td>
        <td style="padding:12px 14px;border-top:2px solid ${PRIMARY};color:${PRIMARY};font-size:15px;font-weight:bold;text-align:right;white-space:nowrap;">${escapeHtml(x.label)}</td>
      </tr>`
    )
    .join("");
  const note = input.note
    ? `<div style="margin:20px 0;padding:14px 16px;background:#f0f4ff;border-left:4px solid ${PRIMARY};border-radius:0 4px 4px 0;">
        <p style="margin:0 0 4px;color:#666666;font-size:12px;font-weight:bold;">${t(loc, "tuition.note_from", { school: escapeHtml(school.name) })}</p>
        <p style="margin:0;color:#444444;font-size:14px;line-height:1.5;">${textBlock(input.note)}</p>
      </div>`
    : "";
  const instructions =
    !input.onlinePayments && input.paymentInstructions?.trim()
      ? `<div style="margin:20px 0;padding:14px 16px;background:#fff8e1;border-left:4px solid #f59e0b;border-radius:0 4px 4px 0;">
          <p style="margin:0 0 4px;color:#666666;font-size:12px;font-weight:bold;">${t(loc, "tuition.how_to_pay")}</p>
          <p style="margin:0;color:#444444;font-size:14px;line-height:1.5;">${textBlock(input.paymentInstructions)}</p>
        </div>`
      : "";
  const body = `
    <h1 style="margin:0 0 16px;color:${PRIMARY};font-size:22px;font-weight:bold;">${t(loc, "tuition.reminder.heading")}</h1>
    ${p(escapeHtml(content.summary))}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border:1px solid #e8e8e8;border-radius:6px;overflow:hidden;border-collapse:separate;">
      ${rows}
      ${totalRows}
    </table>
    ${note}
    ${instructions}
    <div style="text-align:center;margin:28px 0 8px;">
      <a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 32px;background:${PRIMARY};color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:bold;">${escapeHtml(content.linkLabel)}</a>
    </div>
    ${p(`<span style="color:#999999;font-size:12px;">${t(loc, "tuition.reminder.already_paid")}</span>`)}
  `;
  return baseLayout(content.subject, body, { headerTitle: escapeHtml(school.name), headerLogoUrl: school.logoUrl ?? undefined, locale: loc });
}

/** Plain-text alternative, mirroring the HTML. */
export function reminderEmailText(content: ReminderContent, today: string, linkPath: string, locale: Locale = DEFAULT_LOCALE): string {
  const lines = [content.summary, "", t(locale, "tuition.reminder.outstanding")];
  for (const l of content.lines) lines.push(`- ${itemLineTextL(l, today, locale)}`);
  for (const x of content.totals) lines.push(t(locale, "tuition.reminder.total_due_line", { amount: x.label }));
  if (content.extraLines) {
    lines.push(...content.extraLines);
  } else {
    // Content built by tuitionLedgerCore.buildReminder (English, no extraLines).
    const rest = content.text.split("\n");
    const noteIdx = rest.findIndex((x) => x.startsWith("A note from ") || x === "How to pay:");
    if (noteIdx >= 0) lines.push("", ...rest.slice(noteIdx).filter((x) => !x.endsWith(content.linkPath)));
  }
  lines.push("", `${content.linkLabel}: ${appUrl()}${linkPath}`);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

// ─── Receipt ────────────────────────────────────────────────────────────────

export interface ReceiptView {
  receiptNumber: string | null;
  schoolName: string;
  studentName: string;
  studentEmail: string | null;
  kind: string;
  amountCents: number;
  currency: string;
  /** Raw payment method (cash, bank_transfer, ...), so the label can be translated. */
  method?: string | null;
  methodLabel: string | null;
  reference: string | null;
  paidOn: string;
  planLabel: string | null;
  appliedTo: { label: string; amountCents: number; planLabel?: string; installmentNumber?: number; installmentCount?: number }[];
  remaining: { currency: string; outstandingCents: number; creditCents: number }[];
  recordedByName: string | null;
  voided: boolean;
  voidReason: string | null;
  note: string | null;
}

function methodLabelFor(r: ReceiptView, loc: Locale): string | null {
  if (loc === "en" || !r.method) return r.methodLabel;
  const key = `tuition.method.${r.method}`;
  const label = t(loc, key);
  return label === key ? r.methodLabel : label;
}

function appliedLabel(a: ReceiptView["appliedTo"][number], loc: Locale): string {
  if (loc === "en" || !a.planLabel || !a.installmentCount) return a.label;
  return installmentLabel({ planLabel: a.planLabel, installmentNumber: a.installmentNumber ?? 1, installmentCount: a.installmentCount }, loc);
}

/** "Payment receipt R-2026…" (plain text; the email's <title> and the in-app/receipt headings). */
export function receiptTitle(r: Pick<ReceiptView, "kind" | "receiptNumber">, locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, r.kind === "refund" ? "tuition.receipt.title_refund" : "tuition.receipt.title_payment", { number: r.receiptNumber ?? "" }).trim();
}

export function receiptEmailHtml(r: ReceiptView, school: SchoolBrand, viewPath: string, locale: Locale = DEFAULT_LOCALE): string {
  const loc = locale;
  const title = receiptTitle(r, loc);
  const money = (cents: number, cur: string) => escapeHtml(formatMoneyL(cents, cur, loc));
  const row = (k: string, v: string, idx: number) =>
    `<tr style="background:${idx % 2 ? "#ffffff" : "#f9f9f9"};"><td style="padding:10px 14px;color:#666666;font-size:13px;font-weight:bold;width:42%;">${k}</td><td style="padding:10px 14px;color:#333333;font-size:13px;">${v}</td></tr>`;
  const remaining = r.remaining.length
    ? r.remaining
        .map((x) =>
          x.creditCents > 0
            ? `${money(x.outstandingCents, x.currency)} ${t(loc, "tuition.receipt.credit", { amount: money(x.creditCents, x.currency) })}`
            : money(x.outstandingCents, x.currency)
        )
        .join("<br/>")
    : money(0, r.currency);
  const fields: [string, string][] = [
    [t(loc, "tuition.receipt.number"), escapeHtml(r.receiptNumber ?? "—")],
    [t(loc, "tuition.receipt.date_received"), escapeHtml(formatDayL(r.paidOn, loc))],
    [t(loc, "tuition.receipt.student"), escapeHtml(r.studentName)],
    [t(loc, "tuition.receipt.amount"), `<strong>${money(r.amountCents, r.currency)}</strong>`],
    [t(loc, "tuition.receipt.method"), escapeHtml(methodLabelFor(r, loc) ?? "—")],
  ];
  if (r.reference) fields.push([t(loc, "tuition.receipt.reference"), escapeHtml(r.reference)]);
  if (r.planLabel) fields.push([t(loc, "tuition.receipt.for"), escapeHtml(r.planLabel)]);
  if (r.appliedTo.length) fields.push([t(loc, "tuition.receipt.applied_to"), r.appliedTo.map((a) => `${escapeHtml(appliedLabel(a, loc))}: ${money(a.amountCents, r.currency)}`).join("<br/>")]);
  fields.push([t(loc, "tuition.receipt.remaining"), remaining]);
  const refund = r.kind === "refund";
  const body = `
    <h1 style="margin:0 0 16px;color:${PRIMARY};font-size:22px;font-weight:bold;">${t(loc, refund ? "tuition.receipt.heading_refund" : "tuition.receipt.heading_payment")}</h1>
    ${r.voided ? p(`<strong style="color:#b91c1c;">${t(loc, "tuition.receipt.voided")}</strong> ${escapeHtml(r.voidReason ?? "")}`) : ""}
    ${p(t(loc, refund ? "tuition.receipt.thanks_refund" : "tuition.receipt.thanks_payment", { school: escapeHtml(school.name) }))}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border:1px solid #e8e8e8;border-radius:6px;overflow:hidden;">
      ${fields.map(([k, v], i) => row(k, v, i)).join("")}
    </table>
    <div style="text-align:center;margin:24px 0 8px;">
      <a href="${escapeHtml(`${appUrl()}${viewPath}`)}" style="display:inline-block;padding:14px 32px;background:${PRIMARY};color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:bold;">${t(loc, "tuition.receipt.view")}</a>
    </div>
  `;
  return baseLayout(title, body, { headerTitle: escapeHtml(school.name), headerLogoUrl: school.logoUrl ?? undefined, locale: loc });
}

/** Subject for a receipt an admin emails from the receipt page. */
export function receiptEmailSubject(r: Pick<ReceiptView, "receiptNumber" | "amountCents" | "currency">, schoolName: string, locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, "tuition.receipt.subject", { school: schoolName, number: r.receiptNumber ?? "", amount: formatMoneyL(r.amountCents, r.currency, locale) }).replace(/\s+/g, " ");
}
