import { heldRolesTable } from "./memberships";
import { appUrl } from "./appUrl";
import { outsideRequest } from "./dbFailures";
import { baseLayout, button, escapeHtml, greeting, heading, isSmtpConfigured, paragraph, sendEmailStrict } from "./email";
import { logger } from "./logger";
import { must } from "./must";
import { namedUuid } from "./namedUuid";
import { linkWithSchool } from "./notificationSchool";
import { prefAllows } from "./notifications";
import { isWebUrl } from "./safeUrl";
import { supabaseAdmin } from "./supabase";
import { LOCALES, isLocale, recipientLocales, t, type Locale } from "../i18n";

/**
 * ANNOUNCEMENTS FROM THE PLATFORM TO SCHOOLS (platform-controls.sql)
 * =================================================================
 * A super admin writes to the owners, or the owners and admins, of every
 * school or of chosen ones. They see a notice on their school's dashboard
 * (each puts it away for themselves), a notification, and an e-mail only when
 * asked for. Teachers, staff, students and parents never get one.
 *
 *  - Who sees the notice is asked when the dashboard opens (activeFor): the
 *    role they have there now, so someone made an admin tomorrow sees it, and
 *    someone who no longer is one doesn't.
 *  - Who is told (notification, e-mail) is decided once, when it is sent, and
 *    written down one row per person. Sending runs in the background and can
 *    stop anywhere: the scheduled work goes on where it stopped. A
 *    notification has an id of its own per person, and an e-mail is marked
 *    before it goes, so nobody gets either twice.
 *  - The words are plain text, in one or more languages. Everyone reads their
 *    own if it is there, else the first one written, and is told which it is.
 */
/** Without an end date it stays on the dashboards this long. */
export const ANNOUNCEMENT_SHOW_DAYS = 90;
export const ANNOUNCEMENT_KEEP_DAYS = 400;
export const TITLE_MAX = 150;
export const BODY_MAX = 3000;
/** Past this, a send that stopped is left alone: old news. */
const FINISH_WITHIN_MS = 2 * 86_400_000;
const TAKE_OVER_MS = 5 * 60_000;
const CHUNK = 200;
const EMAILS_AT_ONCE = 5;

export type Texts = Partial<Record<Locale, { title: string; body: string }>>;
export interface Announcement {
  id: string;
  texts: Texts;
  link: string | null;
  audience: "owners" | "admins";
  school_ids: string[] | null;
  ends_at: string | null;
  by_email: boolean;
  created_by: string | null;
  created_at: string;
  sending_at: string | null;
  sent_at: string | null;
  withdrawn_at: string | null;
}
export const COLS = "id, texts, link, audience, school_ids, ends_at, by_email, created_by, created_at, sending_at, sent_at, withdrawn_at";

export const isSetupMissing = (e: { code?: string } | null | undefined): boolean => !!e && ["42P01", "PGRST205", "PGRST202", "42883"].includes(e.code ?? "");

/** The words as they are kept, or null when they can't be used. */
export function parseTexts(value: unknown): Texts | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Texts = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const { title, body } = (v ?? {}) as { title?: unknown; body?: unknown };
    if (!isLocale(k) || typeof title !== "string" || typeof body !== "string") return null;
    const text = { title: title.replace(/\s+/g, " ").trim(), body: body.replace(/\r\n?/g, "\n").trim() };
    if (!text.title && !text.body) continue;
    if (!text.title || !text.body || text.title.length > TITLE_MAX || text.body.length > BODY_MAX) return null;
    out[k] = text;
  }
  return Object.keys(out).length ? out : null;
}

/** A page of ours ("/help") or an https address; null = none; undefined = not one we send people to. */
export function parseLink(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  if (!v) return null;
  if (/^\/(?![/\\])[^\s\\]*$/.test(v) && v.length <= 500) return v;
  return /^https:\/\//i.test(v) && isWebUrl(v) && !/[\s\\]/.test(v) ? new URL(v).href : undefined;
}

export function textFor(texts: Texts, locale: Locale): { title: string; body: string; locale: Locale } {
  const l = texts[locale] ? locale : LOCALES.find((x) => texts[x]) ?? "en";
  return { ...(texts[l] ?? { title: "", body: "" }), locale: l };
}

const isOver = (a: Announcement, now = Date.now()): boolean =>
  !!a.withdrawn_at || (a.ends_at ? Date.parse(a.ends_at) <= now : Date.parse(a.created_at) <= now - ANNOUNCEMENT_SHOW_DAYS * 86_400_000);

export function stateOf(a: Announcement): "withdrawn" | "ended" | "sending" | "showing" {
  return a.withdrawn_at ? "withdrawn" : isOver(a) ? "ended" : a.sent_at ? "showing" : "sending";
}

// ── Reading: the dashboards ─────────────────────────────────────────────────
// Asked for by every admin who opens their dashboard, and nearly always empty.
const ACTIVE_TTL_MS = 30_000;
let active: { rows: Announcement[]; at: number } | null = null;
export const forgetActive = (): void => {
  active = null;
};

async function activeNow(): Promise<Announcement[]> {
  if (active && Date.now() - active.at < ACTIVE_TTL_MS) return active.rows;
  const { data, error } = await supabaseAdmin
    .from("platform_announcements")
    .select(COLS)
    .is("withdrawn_at", null)
    .gt("created_at", new Date(Date.now() - ANNOUNCEMENT_KEEP_DAYS * 86_400_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(200);
  if (error && !isSetupMissing(error)) throw new Error(error.message);
  active = { rows: error ? [] : ((data ?? []) as unknown as Announcement[]), at: Date.now() };
  return active.rows;
}

/** What this admin sees in the school they are working in, newest first; not what they put away. */
export async function activeFor(userId: string, schoolId: string): Promise<{ a: Announcement; seen: boolean }[]> {
  const mine = (await activeNow()).filter((a) => !isOver(a) && (!a.school_ids || a.school_ids.includes(schoolId)));
  if (!mine.length) return [];
  let isOwner = false;
  if (mine.some((a) => a.audience === "owners")) {
    isOwner = must(await supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle())?.owner_id === userId;
  }
  const fits = mine.filter((a) => a.audience === "admins" || isOwner);
  if (!fits.length) return [];
  const rows = must(await supabaseAdmin.from("platform_announcement_people").select("announcement_id, seen_at, dismissed_at").eq("user_id", userId).in("announcement_id", fits.map((a) => a.id)));
  const by = new Map((rows ?? []).map((r) => [r.announcement_id as string, r]));
  return fits.filter((a) => !by.get(a.id)?.dismissed_at).map((a) => ({ a, seen: !!by.get(a.id)?.seen_at }));
}

// ── Sending ─────────────────────────────────────────────────────────────────
type Who = { user_id: string; school_id: string };

/** Everyone it goes to, once each, with one school of theirs for the notification to open. */
async function audienceOf(a: Announcement): Promise<Who[]> {
  let q = supabaseAdmin.from("schools").select("id, owner_id").not("is_active", "is", false).is("deleted_at", null).order("created_at");
  if (a.school_ids) q = q.in("id", a.school_ids);
  const schools = (must(await q) ?? []) as { id: string; owner_id: string | null }[];
  const out = new Map<string, Who>();
  const add = (user: string | null, school: string) => {
    if (user && !out.has(user)) out.set(user, { user_id: user, school_id: school });
  };
  // The owner first: their own school before one where they only help.
  for (const s of schools) add(s.owner_id, s.id);
  if (a.audience === "admins") {
    const ids = schools.map((s) => s.id);
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK);
      const { data, error } = await supabaseAdmin.from(await heldRolesTable()).select("user_id, school_id").eq("role", "admin").in("school_id", part).order("user_id");
      if (error && !isSetupMissing(error)) throw new Error(error.message);
      const closedOut = new Set<string>();
      const { data: sus, error: susError } = await supabaseAdmin.from("school_member_suspensions").select("user_id, school_id").in("school_id", part);
      if (susError && !isSetupMissing(susError)) throw new Error(susError.message);
      for (const r of sus ?? []) closedOut.add(`${r.user_id}|${r.school_id}`);
      for (const m of data ?? []) if (!closedOut.has(`${m.user_id}|${m.school_id}`)) add(m.user_id as string, m.school_id as string);
    }
  }
  return [...out.values()];
}

const notificationId = (announcementId: string, userId: string) => namedUuid(`platform-announcement:${announcementId}:${userId}`);
const homeLink = (schoolId: string | null) => linkWithSchool("/dashboard/admin", schoolId) ?? "/dashboard/admin";

/** Still to be sent? Also keeps the claim, so nobody takes it over meanwhile. */
async function stillOn(id: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from("platform_announcements").update({ sending_at: new Date().toISOString() }).eq("id", id).is("withdrawn_at", null).is("sent_at", null).select("id");
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** Sends one announcement, or what is left of it. Safe to call twice, and on two servers. */
export async function sendAnnouncement(id: string): Promise<void> {
  const stale = new Date(Date.now() - TAKE_OVER_MS).toISOString();
  const claim = () => supabaseAdmin.from("platform_announcements").update({ sending_at: new Date().toISOString() }).eq("id", id).is("sent_at", null).is("withdrawn_at", null);
  // Two steps: PostgREST applies an or() to the updated rows too, and answers none.
  let claimed = must(await claim().is("sending_at", null).select(COLS)) as unknown as Announcement[] | null;
  if (!claimed?.length) claimed = must(await claim().lt("sending_at", stale).select(COLS)) as unknown as Announcement[] | null;
  const a = claimed?.[0];
  if (!a) return;
  if (isOver(a)) {
    must(await supabaseAdmin.from("platform_announcements").update({ sent_at: new Date().toISOString() }).eq("id", id));
    return;
  }

  const people = await audienceOf(a);
  for (let i = 0; i < people.length; i += CHUNK) {
    must(
      await supabaseAdmin
        .from("platform_announcement_people")
        .upsert(people.slice(i, i + CHUNK).map((p) => ({ ...p, announcement_id: id })), { onConflict: "announcement_id,user_id", ignoreDuplicates: true }),
    );
  }

  const rows = must(await supabaseAdmin.from("platform_announcement_people").select("user_id, school_id, notified_at, emailed_at").eq("announcement_id", id).order("user_id")) ?? [];
  const mail = a.by_email && isSmtpConfigured();
  const left = rows.filter((r) => !r.notified_at || (mail && !r.emailed_at));
  for (let i = 0; i < left.length; i += CHUNK) {
    if (!(await stillOn(id))) return;
    const part = left.slice(i, i + CHUNK);
    const ids = part.map((r) => r.user_id as string);
    const profiles = must(await supabaseAdmin.from("profiles").select("id, first_name, last_name, email, notification_prefs, is_suspended").in("id", ids)) ?? [];
    const open = new Map(profiles.filter((p) => p.is_suspended !== true).map((p) => [p.id as string, p]));
    const locales = await recipientLocales([...open.keys()]);

    const toTell = part.filter((r) => !r.notified_at);
    const bell = toTell
      .filter((r) => prefAllows(open.get(r.user_id as string)?.notification_prefs, "in_app", "platform") && open.has(r.user_id as string))
      .map((r) => {
        const text = textFor(a.texts, locales.get(r.user_id as string) ?? "en");
        return {
          id: notificationId(id, r.user_id as string),
          user_id: r.user_id,
          type: "platform_announcement",
          title: text.title,
          body: text.body.length > 300 ? `${text.body.slice(0, 297)}...` : text.body,
          link: homeLink(r.school_id as string | null),
          metadata: { platformAnnouncementId: id, ...(r.school_id ? { schoolId: r.school_id } : {}) },
          is_read: false,
        };
      });
    if (bell.length) must(await supabaseAdmin.from("notifications").upsert(bell, { onConflict: "id", ignoreDuplicates: true }));
    if (toTell.length) {
      must(await supabaseAdmin.from("platform_announcement_people").update({ notified_at: new Date().toISOString() }).eq("announcement_id", id).in("user_id", toTell.map((r) => r.user_id as string)));
      // Taken back just now: so are the notifications written meanwhile.
      if (!(await stillOn(id))) return takeBackNotifications(id);
    }

    if (!mail) continue;
    // A profile without an e-mail: the sign-in address is theirs all the same.
    for (const r of part) {
      const p = open.get(r.user_id as string);
      if (p && !p.email && !r.emailed_at) p.email = (await supabaseAdmin.auth.admin.getUserById(r.user_id as string)).data?.user?.email ?? null;
    }
    const toMail = part.filter((r) => {
      const p = open.get(r.user_id as string);
      return !r.emailed_at && !!p?.email && prefAllows(p.notification_prefs, "email", "platform");
    });
    for (let j = 0; j < toMail.length; j += EMAILS_AT_ONCE) {
      if (!(await stillOn(id))) return;
      await Promise.all(toMail.slice(j, j + EMAILS_AT_ONCE).map((r) => mailOne(a, r as unknown as Who, open.get(r.user_id as string) as Record<string, unknown>, locales.get(r.user_id as string) ?? "en")));
    }
  }
  must(await supabaseAdmin.from("platform_announcements").update({ sent_at: new Date().toISOString() }).eq("id", id));
  forgetActive();
}

async function mailOne(a: Announcement, r: Who, p: Record<string, unknown>, l: Locale): Promise<void> {
  const mine = () => supabaseAdmin.from("platform_announcement_people");
  // Marked first: a server that stops now leaves one e-mail unsent rather than sending it twice.
  const claimed = must(await mine().update({ emailed_at: new Date().toISOString() }).eq("announcement_id", a.id).eq("user_id", r.user_id).is("emailed_at", null).select("user_id"));
  if (!claimed?.length) return;
  const text = textFor(a.texts, l);
  const site = appUrl();
  const url = a.link ? (a.link.startsWith("/") ? `${site}${a.link}` : a.link) : `${site}${homeLink(r.school_id)}`;
  const name = [p.first_name, p.last_name].filter(Boolean).join(" ");
  const body = `
    ${heading(escapeHtml(text.title))}
    ${paragraph(greeting(l, escapeHtml(name)))}
    ${text.locale !== l ? `<p style="margin:0 0 12px;color:#999999;font-size:13px;">${t(l, `email.platform_announcement.written_in.${text.locale}`)}</p>` : ""}
    ${paragraph(escapeHtml(text.body).replace(/\n/g, "<br/>"))}
    ${button(escapeHtml(url), t(l, a.link ? "email.platform_announcement.open_link" : "email.platform_announcement.open_app"))}
    <p style="margin:24px 0 0;color:#666666;font-size:13px;">${t(l, "email.platform_announcement.reason")}</p>
    <p style="margin:8px 0 0;color:#999999;font-size:12px;">${t(l, "email.notification.prefs_intro")} <a href="${escapeHtml(`${site}/settings/notifications`)}" style="color:#666666;">${t(l, "email.notification.prefs_link")}</a></p>
  `;
  try {
    await sendEmailStrict(p.email as string, text.title, baseLayout(text.title, body, { locale: l }));
  } catch (err) {
    logger.warn({ announcement: a.id, code: (err as { code?: string })?.code }, "[platform-announcements] an e-mail was refused");
    must(await mine().update({ email_failed: true }).eq("announcement_id", a.id).eq("user_id", r.user_id));
  }
}

/** After the answer to the super admin: apart from their request, and never its problem. */
export function sendInBackground(id: string): void {
  void outsideRequest(() => sendAnnouncement(id)).catch((err: unknown) => logger.error({ err, id }, "[platform-announcements] sending stopped; the scheduled work goes on with it"));
}

/** The scheduled work: what stopped half-way. */
export async function finishAnnouncements(): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("platform_announcements")
    .select("id")
    .is("sent_at", null)
    .is("withdrawn_at", null)
    .gt("created_at", new Date(Date.now() - FINISH_WITHIN_MS).toISOString())
    .limit(5);
  if (isSetupMissing(error)) return;
  if (error) throw new Error(error.message);
  for (const r of data ?? []) await sendAnnouncement(r.id as string);
}

/** Taken back: off every dashboard and out of the bells. E-mails that went out stay where they are. */
export async function takeBackNotifications(id: string): Promise<void> {
  const rows = must(await supabaseAdmin.from("platform_announcement_people").select("user_id").eq("announcement_id", id).order("user_id")) ?? [];
  for (let i = 0; i < rows.length; i += CHUNK) {
    must(await supabaseAdmin.from("notifications").delete().in("id", rows.slice(i, i + CHUNK).map((r) => notificationId(id, r.user_id as string))));
  }
}
