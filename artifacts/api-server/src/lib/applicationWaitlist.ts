import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { appUrl } from "./appUrl";
import { baseLayout, button, escapeHtml, greeting, mailServerAnswers, sendEmailOrThrow } from "./email";
import { formatLongDateL, isLocale, t, DEFAULT_LOCALE, type Locale } from "../i18n";
import { must } from "./must";

/**
 * "Tell me when applications open" (application-waitlist.sql, the owner's
 * request of 2026-12-28).
 *
 * While a school, or one of its programs, isn't taking applications, anyone
 * can leave a name and an e-mail address. When it opens (by hand, on the date
 * the school chose, a program opened again, a suspended school coming back:
 * the database is asked what is open, not which button was pressed) each
 * person gets one e-mail with the link to apply. Someone on several of the
 * school's lists gets one e-mail for everything that is open.
 *
 * claim_application_waitlist() hands each person to one server only. An
 * e-mail that can't be sent is tried again for about three days; while the
 * mail server doesn't answer at all, nothing is counted as a try.
 */
export const WAITLIST_SETUP = { code: "setup_missing", error: "Run application-waitlist.sql in the Supabase SQL editor first." } as const;
export const waitlistSetupMissing = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (["42P01", "PGRST205", "PGRST202"].includes(e.code ?? "") || (["42703", "PGRST204"].includes(e.code ?? "") && /waitlist_/.test(e.message ?? "")));

export const MAX_TRIES = 12;
/** One network address can add this many people a day (an open day on one connection fits). */
export const JOINS_PER_DAY = 60;
/** How long the list keeps people: told, and still waiting. */
export const TOLD_KEEP_DAYS = 365;
export const WAITING_KEEP_DAYS = 730;

export const WAITLIST_LIMITS = { title: 120, message: 2000, emailSubject: 150, emailMessage: 4000 } as const;
export interface WaitlistText { title: string | null; message: string | null; emailSubject: string | null; emailMessage: string | null }
type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** The school's own words; null where it uses SolomonQuest's. */
export function waitlistText(settings: Row | null | undefined): WaitlistText {
  return { title: text(settings?.waitlist_title), message: text(settings?.waitlist_message), emailSubject: text(settings?.waitlist_email_subject), emailMessage: text(settings?.waitlist_email_message) };
}

/** What an admin saved, checked. Empty means "use the standard text". */
export function readWaitlistText(body: unknown): { ok: true; text: WaitlistText } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Row;
  const out = {} as WaitlistText;
  for (const [key, max] of Object.entries(WAITLIST_LIMITS) as [keyof WaitlistText, number][]) {
    const v = b[key];
    if (v !== undefined && v !== null && typeof v !== "string") return { ok: false, error: "The text could not be read" };
    const clean = ((v as string | null | undefined) ?? "").replace(/\r\n?/g, "\n").trim();
    if (clean.length > max) return { ok: false, error: "This text is too long" };
    out[key] = clean ? (key === "title" || key === "emailSubject" ? clean.replace(/\s+/g, " ") : clean) : null;
  }
  return { ok: true, text: out };
}

/** The programs people can wait for: closed, and really coming back (an opening time, or dates that lie ahead). */
export function comesBack(p: Row, today = new Date().toISOString().slice(0, 10)): boolean {
  return p.is_active === false && !p.deleted_at && (!!p.opens_at || (typeof p.start_date === "string" && p.start_date > today));
}

const applyUrl = (slug: string, programId: string | null) => `${appUrl()}/${encodeURIComponent(slug)}/apply${programId ? `?program=${encodeURIComponent(programId)}` : ""}`;
const fill = (s: string, v: { name: string; schoolName: string; programName: string }) =>
  s.replace(/\{(name|schoolName|programName)\}/g, (_, k: keyof typeof v) => v[k]);

export interface OpeningEmailInput {
  locale: Locale;
  name: string;
  school: { name: string; slug: string; logoUrl?: string | null };
  /** What opened that they asked about; empty: the school. */
  programs: { id: string; name: string }[];
  joinedAt: string | null;
  text: WaitlistText;
}

export function renderOpeningEmail(i: OpeningEmailInput): { subject: string; html: string; text: string; url: string } {
  const l = i.locale;
  const one = i.programs.length === 1 ? i.programs[0] : null;
  const values = { name: i.name, schoolName: i.school.name, programName: i.programs.map((p) => p.name).join(", ") || t(l, "waitlist.our_programs") };
  const about = i.programs.length ? "program" : "school";
  const subject = fill(i.text.emailSubject ?? t(l, `waitlist.email.subject_${about}`), values).replace(/\s+/g, " ").slice(0, 200);
  const message = fill(i.text.emailMessage ?? t(l, `waitlist.email.message_${about}`), values);
  const url = applyUrl(i.school.slug, one?.id ?? null);
  const why = i.joinedAt ? t(l, "waitlist.email.why", { date: formatLongDateL(i.joinedAt.slice(0, 10), l), school: i.school.name }) : "";
  const grey = 'style="margin:18px 0 0;color:#777777;font-size:12px;line-height:1.5;"';
  const body = [
    `<p style="margin:0 0 12px;color:#444444;font-size:15px;line-height:1.6;">${greeting(l, escapeHtml(i.name))}</p>`,
    `<p style="margin:0 0 12px;color:#444444;font-size:15px;line-height:1.6;">${escapeHtml(message).replace(/\n/g, "<br/>")}</p>`,
    i.programs.length > 1 ? `<ul style="margin:0 0 12px;padding-left:20px;color:#444444;font-size:15px;line-height:1.6;">${i.programs.map((p) => `<li>${escapeHtml(p.name)}</li>`).join("")}</ul>` : "",
    button(escapeHtml(url), escapeHtml(t(l, "waitlist.email.apply"))),
    `<p ${grey}>${escapeHtml(t(l, "waitlist.email.link"))}<br/><a href="${escapeHtml(url)}" style="color:#84602a;word-break:break-all;">${escapeHtml(url)}</a></p>`,
    why ? `<p ${grey}>${escapeHtml(why)}</p>` : "",
  ].join("");
  return {
    subject, url,
    html: baseLayout(subject, body, { headerTitle: escapeHtml(i.school.name), headerLogoUrl: i.school.logoUrl ?? undefined, locale: l }),
    text: [message, i.programs.length > 1 ? i.programs.map((p) => `- ${p.name}`).join("\n") : "", url, why].filter(Boolean).join("\n\n"),
  };
}

const PEOPLE = 25;
const AT_ONCE = 5;
let running: Promise<number> | null = null;
let again = false;
/** Told, but the database couldn't write it down: written down, not told again, when they come round. */
const toldUnrecorded = new Set<string>();

/** Writes to everybody whose school or program is open now. Returns how many people were told. */
export function dispatchWaitlist(): Promise<number> {
  // A second opening while the first is being written to: once more after it.
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let told = 0;
    do {
      again = false;
      told += await run();
    } while (again);
    return told;
  })().finally(() => { running = null; });
  return running;
}
/** After an opening by hand: at once, in the background; the scheduled jobs finish what this can't. */
export function dispatchWaitlistSoon(): void {
  void dispatchWaitlist().catch((err) => logger.warn({ err: (err as Error).message }, "[waitlist] not sent now; the scheduled run tries again"));
}

const recordTold = async (ids: string[]) =>
  (await supabaseAdmin.from("application_waitlist").update({ notified_at: new Date().toISOString(), next_try_at: null, last_error: null }).in("id", ids)).error;

async function run(): Promise<number> {
  let told = 0;
  for (;;) {
    const { data, error } = await supabaseAdmin.rpc("claim_application_waitlist", { p_people: PEOPLE });
    if (error) {
      if (waitlistSetupMissing(error)) return told;
      throw new Error(error.message);
    }
    const rows = (data ?? []) as Row[];
    if (!rows.length) return told;
    const people = new Map<string, Row[]>();
    const already = rows.map((r) => r.id as string).filter((id) => toldUnrecorded.has(id));
    if (already.length && !(await recordTold(already))) already.forEach((id) => toldUnrecorded.delete(id));
    for (const r of rows) if (!already.includes(r.id as string)) people.set(`${r.school_id}|${r.email}`, [...(people.get(`${r.school_id}|${r.email}`) ?? []), r]);
    const ids = <T,>(xs: T[]) => [...new Set(xs.filter(Boolean))] as string[];
    const schoolIds = ids(rows.map((r) => r.school_id));
    const programIds = ids(rows.map((r) => r.program_id));
    const [schools, settings, programs] = await Promise.all([
      supabaseAdmin.from("schools").select("id, name, slug, logo_url, default_locale").in("id", schoolIds).then(must),
      supabaseAdmin.from("school_admission_settings").select("*").in("school_id", schoolIds).then(must),
      programIds.length ? supabaseAdmin.from("programs").select("id, name").in("id", programIds).then(must) : Promise.resolve([] as Row[]),
    ]);
    const schoolOf = new Map((schools ?? []).map((s) => [s.id as string, s as Row]));
    const wordsOf = new Map((settings ?? []).map((s) => [(s as Row).school_id as string, waitlistText(s as Row)]));
    const programOf = new Map((programs ?? []).map((p) => [p.id as string, p.name as string]));

    const queue = [...people.values()];
    let down = false;
    const giveBack = async (mine: Row[]) => {
      // Not a try: the mail server is away, not this address.
      for (const r of mine) await supabaseAdmin.from("application_waitlist").update({ attempts: Math.max(0, Number(r.attempts) - 1), next_try_at: new Date(Date.now() + 5 * 60_000).toISOString() }).eq("id", r.id as string).is("notified_at", null);
    };
    const worker = async () => {
      for (let mine = queue.shift(); mine; mine = queue.shift()) {
        if (down) { await giveBack(mine); continue; }
        const first = mine[0];
        const school = schoolOf.get(first.school_id as string);
        if (!school) continue;
        const locale = isLocale(first.locale) ? first.locale : isLocale(school.default_locale) ? school.default_locale : DEFAULT_LOCALE;
        const mail = renderOpeningEmail({
          locale, name: String(first.name),
          school: { name: String(school.name ?? ""), slug: String(school.slug ?? ""), logoUrl: school.logo_url as string | null },
          programs: mine.filter((r) => r.program_id).map((r) => ({ id: r.program_id as string, name: programOf.get(r.program_id as string) ?? "" })),
          joinedAt: mine.map((r) => String(r.created_at)).sort()[0],
          text: wordsOf.get(first.school_id as string) ?? waitlistText(null),
        });
        const rowIds = mine.map((r) => r.id as string);
        try {
          await sendEmailOrThrow(String(first.email), mail.subject, mail.html, mail.text);
        } catch (err) {
          if (!down && !(await mailServerAnswers())) down = true;
          if (down) { await giveBack(mine); continue; }
          const tries = Number(first.attempts);
          await supabaseAdmin.from("application_waitlist").update({ last_error: "send_failed", next_try_at: new Date(Date.now() + Math.min(720, 10 * 2 ** (tries - 1)) * 60_000).toISOString() }).in("id", rowIds);
          logger.warn({ schoolId: first.school_id, tries, err: (err as { code?: string }).code ?? "send_failed" }, "[waitlist] one person's e-mail was refused");
          continue;
        }
        told += 1;
        if (await recordTold(rowIds)) {
          // Sent but not written down: once more, or they would be written to twice.
          await new Promise((r) => setTimeout(r, 500));
          const error = await recordTold(rowIds);
          if (error) {
            rowIds.forEach((id) => toldUnrecorded.add(id));
            logger.error({ err: error.message, rowIds }, "[waitlist] told, but not recorded");
          }
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    if (down) return told;
  }
}

/** The daily cleanup: nobody stays on a list for ever. */
export async function pruneWaitlist(now = Date.now()): Promise<{ message: string } | null> {
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const told = await supabaseAdmin.from("application_waitlist").delete().lt("notified_at", ago(TOLD_KEEP_DAYS));
  if (told.error) return waitlistSetupMissing(told.error) ? null : told.error;
  return (await supabaseAdmin.from("application_waitlist").delete().is("notified_at", null).lt("created_at", ago(WAITING_KEEP_DAYS))).error;
}
