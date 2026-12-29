import { getLocale, t } from "@/i18n";
import { formatDate } from "@/i18n/format";

/** The day, the time and which clock it is: "Monday, 12 January 2027 at 09:00 GMT". */
export function openingText(iso: string | null | undefined): string {
  return iso ? formatDate(iso, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }) : "";
}
/** The same, short, for lists and cards. */
export function openingShort(iso: string | null | undefined): string {
  return iso ? formatDate(iso, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
}

/** "2027-01-12T09:00" (this device's clock) for a datetime-local box, and back. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(value: string): string | null {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/** The school's own words with its names put in; names nobody gave stay out of sight. */
export const fillWords = (text: string, v: { schoolName: string; programName: string }) =>
  text.replace(/\{(schoolName|programName)\}/g, (_, k: keyof typeof v) => v[k]);

export type JoinResult = "joined" | "open" | "error";
export async function joinWaitlist(schoolId: string, who: { name: string; email: string; programId: string | null }): Promise<{ result: JoinResult; message?: string }> {
  try {
    const res = await fetch(`/api/schools/${encodeURIComponent(schoolId)}/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...who, locale: getLocale() }),
    });
    if (res.ok) return { result: "joined" };
    const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
    if (body.code === "applications_are_open") return { result: "open" };
    // From inside View school or School assist it can't be done at all: "try again" is no help, the server says why.
    if (res.status === 403 && body.error) return { result: "error", message: body.error };
    const key = body.code === "email_invalid" ? "emailInvalid" : body.code === "name_required" ? "nameRequired" : res.status === 429 ? "tooMany" : "failed";
    return { result: "error", message: t(`waitlist.form.${key}`) };
  } catch {
    return { result: "error", message: t("waitlist.form.failed") };
  }
}

export interface WaitlistPerson {
  id: string;
  name: string;
  email: string;
  programId: string | null;
  programName: string | null;
  joinedAt: string;
  informedAt: string | null;
  failed: boolean;
}
export interface WaitlistResponse { available: boolean; waiting: number; /** Those who are mailed the moment applications open: not the ones waiting for a program that stays closed. */ toTell?: number; people: WaitlistPerson[] }
export const WAITLIST_KEY = ["application-waitlist"] as const;
