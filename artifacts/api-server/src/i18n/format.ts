import { bcp47, t, type Locale } from "./core";

/**
 * Locale-aware formatting for emails and notifications. English keeps the
 * exact output the platform has always produced ("$1,234.50",
 * "1 Dec 2026", "a, b and c") so existing English copy is unchanged; other
 * languages use Intl with pt-BR, fr, es and sw.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function intlTag(locale: Locale | undefined): string {
  return !locale || locale === "en" ? "en-US" : bcp47(locale);
}

/** Money from cents, e.g. "$1,234.50" (en), "US$ 1.234,50" (pt-BR), "1 234,50 $US" (fr). */
export function formatMoneyL(cents: number, currency: string, locale?: Locale): string {
  const cur = (currency || "usd").trim().toUpperCase();
  try {
    return new Intl.NumberFormat(intlTag(locale), { style: "currency", currency: cur }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${cur}`;
  }
}

/** A calendar date "YYYY-MM-DD" (no time zone shift): "1 Dec 2026" (en), "1 de dez. de 2026" (pt-BR). */
export function formatDayL(day: string | null | undefined, locale?: Locale): string {
  if (!day) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m) return day;
  if (!locale || locale === "en") return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  try {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return new Intl.DateTimeFormat(bcp47(locale), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  } catch {
    return day.slice(0, 10);
  }
}

/** "Monday, 11 January 2027" (en) for a calendar date; weekday + long month in other languages. */
export function formatLongDateL(day: string, locale?: Locale): string {
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "";
  const tag = !locale || locale === "en" ? "en-GB" : bcp47(locale);
  return new Intl.DateTimeFormat(tag, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(d);
}

/** A moment in a time zone, short: "Mon, Dec 1" (en-US style) / "seg., 1 de dez." (pt-BR). */
export function formatShortDateTzL(iso: string, timeZone: string, locale?: Locale): string {
  return new Intl.DateTimeFormat(intlTag(locale), { timeZone, weekday: "short", month: "short", day: "numeric" }).format(new Date(iso));
}

/** A moment with time, in UTC: "Tue, 01 Dec 2026 17:00 UTC" (en, unchanged) or Intl's date + time. */
export function formatDateTimeUtcL(iso: string, locale?: Locale): string {
  const d = new Date(iso);
  if (!locale || locale === "en") return d.toUTCString().replace(/:\d\d GMT$/, " UTC");
  return `${new Intl.DateTimeFormat(bcp47(locale), { dateStyle: "full", timeStyle: "short", timeZone: "UTC" }).format(d)} UTC`;
}

/** "a, b and c" (en, no serial comma, as before); Intl.ListFormat elsewhere ("a, b e c"). */
export function formatListL(parts: string[], locale?: Locale): string {
  if (parts.length <= 1) return parts[0] ?? "";
  if (!locale || locale === "en") {
    if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
    return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  }
  try {
    return new Intl.ListFormat(bcp47(locale), { style: "long", type: "conjunction" }).format(parts);
  } catch {
    return `${parts.slice(0, -1).join(", ")} ${t(locale, "common.and")} ${parts[parts.length - 1]}`;
  }
}

/** "72.5%" (en, unchanged); "72,5%" (pt-BR), "72,5 %" (fr). One decimal at most. */
export function formatPercentL(n: number, locale?: Locale): string {
  const rounded = Math.round(n * 10) / 10;
  if (!locale || locale === "en") return `${rounded}%`;
  return new Intl.NumberFormat(bcp47(locale), { style: "percent", maximumFractionDigits: 1 }).format(rounded / 100);
}

/** A plain number: as-is in English, with the language's decimal separator elsewhere. */
export function formatNumberL(n: number, locale?: Locale): string {
  if (!locale || locale === "en") return String(n);
  return new Intl.NumberFormat(bcp47(locale), { maximumFractionDigits: 2 }).format(n);
}
