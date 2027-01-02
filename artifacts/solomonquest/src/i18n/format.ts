/**
 * Locale-aware formatting. Always use these (not `toLocaleDateString()` with no
 * locale, which follows the browser instead of the language the app is shown in).
 */
import { format as dfFormat, formatDistanceToNow, type Locale as DfLocale } from "date-fns";
import { ptBR, fr, es, enUS } from "date-fns/locale";
import { bcp47, getLocale } from "./index";

type DateIn = Date | string | number | null | undefined;

function toDate(d: DateIn): Date | null {
  if (d === null || d === undefined || d === "") return null;
  // A plain calendar day ("2027-01-15": a term's start, an installment's due
  // date) is that day wherever the reader is. `new Date("2027-01-15")` is UTC
  // midnight, which is still the 14th in the Americas.
  const plain = typeof d === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(d) : null;
  const date = plain ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) : d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date;
}

const DF_LOCALES: Record<string, DfLocale> = { en: enUS, pt: ptBR, fr, es };

/**
 * date-fns ships no Swahili, and falling back to English put "23 Dec 2026"
 * beside "23 Des 2026" on the same page. For a language without a date-fns
 * locale, month and weekday names come from Intl, the rest from English.
 */
const intlLocales = new Map<string, DfLocale>();
function intlBackedLocale(tag: string): DfLocale {
  const cached = intlLocales.get(tag);
  if (cached) return cached;
  const width = (w: unknown): "long" | "short" | "narrow" => (w === "wide" ? "long" : w === "narrow" ? "narrow" : "short");
  const name = (opts: Intl.DateTimeFormatOptions, date: Date) => new Intl.DateTimeFormat(tag, { ...opts, timeZone: "UTC" }).format(date);
  const made: DfLocale = {
    ...enUS,
    code: tag,
    localize: {
      ...enUS.localize,
      month: ((n: number, o?: { width?: string }) => name({ month: width(o?.width) }, new Date(Date.UTC(2024, n, 15)))) as DfLocale["localize"]["month"],
      // 2024-09-01 was a Sunday (date-fns counts days from Sunday = 0).
      day: ((n: number, o?: { width?: string }) => name({ weekday: width(o?.width) }, new Date(Date.UTC(2024, 8, 1 + n)))) as DfLocale["localize"]["day"],
    },
  };
  intlLocales.set(tag, made);
  return made;
}

/** date-fns locale for the current language. */
export function dateFnsLocale(): DfLocale {
  return DF_LOCALES[getLocale()] ?? intlBackedLocale(bcp47());
}

/** date-fns `format` with the current language. Prefer the named helpers below where they fit. */
export function formatPattern(d: DateIn, pattern: string): string {
  const date = toDate(d);
  return date ? dfFormat(date, pattern, { locale: dateFnsLocale() }) : "";
}

/** "12 Mar 2026" / "12 de mar. de 2026" */
export function formatDate(d: DateIn, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }): string {
  const date = toDate(d);
  return date ? new Intl.DateTimeFormat(bcp47(), opts).format(date) : "";
}

/** "12 March 2026" */
export function formatDateLong(d: DateIn): string {
  return formatDate(d, { day: "numeric", month: "long", year: "numeric" });
}

/** "Thu, 12 Mar" */
export function formatDayShort(d: DateIn): string {
  return formatDate(d, { weekday: "short", day: "numeric", month: "short" });
}

/** A time of day kept as text ("09:30", or an older "2027-02-03T09:30") in the reader's own way; "" when there is none. */
export function formatClock(v: string | null | undefined): string {
  const m = /(?:^|T)(\d{2}):(\d{2})/.exec(v ?? "");
  return m ? formatTime(new Date(2000, 0, 1, Number(m[1]), Number(m[2]))) : "";
}

/** "3:05 PM" / "15:05" */
export function formatTime(d: DateIn): string {
  return formatDate(d, { hour: "numeric", minute: "2-digit" });
}

/** "12 Mar 2026, 3:05 PM" */
export function formatDateTime(d: DateIn): string {
  return formatDate(d, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "3 days ago" / "há 3 dias", "in 2 hours" / "em 2 horas" */
export function formatRelative(d: DateIn): string {
  const date = toDate(d);
  if (!date) return "";
  const diffSec = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat(bcp47(), { numeric: "auto" });
  if (abs < 45) return rtf.format(0, "second");
  if (abs < 2700) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 79200) return rtf.format(Math.round(diffSec / 3600), "hour");
  if (abs < 2160000) return rtf.format(Math.round(diffSec / 86400), "day");
  if (abs < 26000000) return rtf.format(Math.round(diffSec / 2592000), "month");
  return rtf.format(Math.round(diffSec / 31536000), "year");
}


/** 1234.5 -> "1,234.5" / "1.234,5" */
export function formatNumber(n: number | null | undefined, opts?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(bcp47(), opts).format(n ?? 0);
}

/** 0.873 -> "87%" */
export function formatPercent(fraction: number | null | undefined, digits = 0): string {
  return new Intl.NumberFormat(bcp47(), { style: "percent", maximumFractionDigits: digits }).format(fraction ?? 0);
}

/** Money from cents. The currency is the school's, the format is the reader's language: US$ 1.234,50 */
export function formatMoneyCents(cents: number | null | undefined, currency = "usd"): string {
  return formatMoney((cents ?? 0) / 100, currency);
}

export function formatMoney(amount: number | null | undefined, currency = "usd"): string {
  try {
    return new Intl.NumberFormat(bcp47(), { style: "currency", currency: (currency || "usd").toUpperCase() }).format(amount ?? 0);
  } catch {
    return `${(currency || "").toUpperCase()} ${formatNumber(amount ?? 0, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}

/**
 * "3 days" / "3 dias" / "siku 3" (and "3 days ago" / "siku 3 zilizopita" with
 * addSuffix) in the current language. date-fns has no Swahili, and its English
 * fallback put "2 minutes ago" inside Swahili sentences: a language without a
 * date-fns locale is worded by the browser (Intl) instead.
 */
export function formatDistance(d: DateIn, opts: { addSuffix?: boolean } = {}): string {
  const date = toDate(d);
  if (!date) return "";
  if (DF_LOCALES[getLocale()]) return formatDistanceToNow(date, { ...opts, locale: dateFnsLocale() });
  if (opts.addSuffix) return formatRelative(date);
  const abs = Math.abs(Math.round((date.getTime() - Date.now()) / 1000));
  const [n, unit] =
    abs < 45 ? [Math.max(abs, 1), "second"] : abs < 2700 ? [Math.round(abs / 60), "minute"] : abs < 79200 ? [Math.round(abs / 3600), "hour"]
    : abs < 2160000 ? [Math.round(abs / 86400), "day"] : abs < 26000000 ? [Math.round(abs / 2592000), "month"] : [Math.round(abs / 31536000), "year"];
  try {
    return new Intl.NumberFormat(bcp47(), { style: "unit", unit: unit as string, unitDisplay: "long" }).format(n as number);
  } catch {
    return formatDistanceToNow(date, { ...opts, locale: dateFnsLocale() });
  }
}
