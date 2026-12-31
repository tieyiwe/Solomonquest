import { randomUUID } from "node:crypto";
import { appUrl } from "./appUrl";
import { supabaseAdmin } from "./supabase";
import { isSmtpConfigured, sendGenericNotificationEmail } from "./email";
import { logger } from "./logger";
import { must } from "./must";
import { inTurn } from "./checkoutGuard";
import { localize, recipientLocales, type Locale, type Localized } from "../i18n";
import { mentionsHidden } from "./deletedPrograms";
import { rolesHeldInBy, type SchoolRole } from "./tenant";
import { findNotificationSchool, linkWithSchool } from "./notificationSchool";
import { schoolMemberRoles } from "./memberships";
import { closesRole, suspendedInSchool } from "./memberSuspensions";
import { peopleWithout, type RoleFeature } from "./roleFeatures";

/**
 * NOTIFICATION DELIVERY
 * =====================
 * Every in-app notification and every notification e-mail goes through
 * deliver() (notifyUsers / notifyAudience are thin wrappers), so the same
 * rules hold everywhere:
 *
 *  - Preferences (profiles.notification_prefs, flat keys, a missing key means
 *    "on"): `in_app` and `email` switch each channel off, `<category>` switches
 *    one kind of notification off. `transactional` notices (security and
 *    account changes) go out whatever the choices, like payment receipts.
 *    One key is off when missing: `chat_email`, e-mails about messages in
 *    group chats (chatEmailOn). A one-to-one message is e-mailed as before.
 *  - The school (lib/notificationSchool.ts): rows carry `school_id`
 *    (notifications-delivery.sql) and `metadata.schoolId`, and their link
 *    `?school=<id>`, so the bell says which school each one is from and the
 *    web app switches to that school before opening it. E-mails carry the
 *    school's name and logo and the same link.
 *  - Who: with `membersOnly`, only people who still belong to that school
 *    (optionally with one of the given roles there) get it; a parent added
 *    for a child (`forStudentId`) only while that child does too. Nobody who left
 *    a school keeps hearing about it.
 *  - A feature the school switched off for a role (Role Permissions) sends that
 *    role nothing either: the page is refused, and its content came by e-mail.
 *    The same for someone the school has suspended.
 *  - Once: `dedupeKey` claims the event (claim_notification_event), so a
 *    double click, a retry or a second server instance never notifies twice.
 *    `collapseKey` keeps ONE unread notification per person for a busy
 *    conversation: later messages update it instead of adding rows and
 *    e-mails, until the person has read it.
 *  - Load: rows are inserted in batches, e-mails go out a few at a time.
 *
 * Request handlers fire this in the background (never awaited before the
 * response): dispatchNotifications() / notifyUsers(...).catch(...).
 */

export type NotificationCategory =
  | "chat"
  | "forum"
  | "assignments"
  | "grades"
  | "resources"
  | "applications"
  | "announcements"
  | "digest"
  | "attendance"
  | "tuition"
  | "enrollment"
  | "platform";

export interface DeliveryRecipient {
  userId: string;
  /** In-app path this person's notification opens (defaults to the notification's link). */
  link?: string | null;
  /**
   * A parent told about their child: with membersOnly, they get it only
   * while that child is a student of the school and they are a parent there
   * themselves (a link made by the child's other school is not enough, nor is
   * being its teacher or staff once the parent role was taken away).
   */
  forStudentId?: string;
}

export interface DeliveryOptions {
  recipients: DeliveryRecipient[];
  type: string;
  category: NotificationCategory;
  /** Plain text, or a function giving it in the recipient's language (msg(...)). */
  title: Localized;
  body: Localized;
  link?: string | null;
  /** The school the event is about. Looked up from courseId when not given. */
  schoolId?: string | null;
  courseId?: string | null;
  metadata?: Record<string, unknown>;
  /**
   * Who it names or is about (a pupil, a payer, who did it), kept in the row's
   * metadata: when their account is deleted for good, other people's notices
   * about them go too (sq_forget_notices, privacy-year.sql). The child in
   * `forStudentId` is added by itself; the reader never needs naming.
   */
  about?: readonly (string | null | undefined)[];
  /** Never notify this user (the author / actor). */
  excludeUserId?: string | null;
  /** Only current members of the school (any role, or one of these roles there). */
  membersOnly?: boolean | readonly SchoolRole[];
  /** Exactly-once key for the whole event; with a window, it may fire again after it. */
  dedupeKey?: string;
  dedupeWindowSeconds?: number;
  /** One unread row per person for this key (chat channel, message thread, forum topic). */
  collapseKey?: string;
  /**
   * At most this many of its e-mails an hour to one person (the in-app
   * notices still come). A collapseKey has its own: COLLAPSED_EMAILS_AN_HOUR.
   */
  emailCap?: { key: string; anHour: number };
  /** A message in a group chat: e-mailed only to people who asked for that (chatEmailOn). */
  groupChat?: boolean;
  /** Security / account notices: sent whatever the person's notification choices. */
  transactional?: boolean;
  /** Set false for in-app only, or (inApp false) for e-mail only. */
  email?: boolean;
  inApp?: boolean;
  /** For the scheduled jobs, which try again later: throws when the database kept it from going out. */
  orThrow?: boolean;
}

export interface DeliveryResult {
  inApp: number;
  emailed: number;
  recipients: number;
}

/** The Role Permissions switches a notice falls under, by its type. The others (money, admissions, the account) have none. */
const NOTICE_FEATURES: Record<string, readonly RoleFeature[]> = {
  chat_message: ["chat"],
  new_message: ["messages"],
  assignment_published: ["assignments"],
  assignment_due_soon: ["assignments"],
  extension: ["assignments"],
  submission_received: ["assignments"],
  quiz_published: ["quizzes"],
  quiz_scores_released: ["quizzes", "grades"],
  quiz_graded: ["quizzes", "grades"],
  grade: ["grades"],
  transcript_released: ["grades"],
  certificate_issued: ["certificates"],
  resource_published: ["resources"],
  announcement: ["announcements"],
  live_class: ["video"],
  video_session: ["video"],
  attendance_alert: ["attendance"],
};
const featuresOfNotice = (n: DeliveryOptions): readonly RoleFeature[] | null =>
  n.transactional === true ? null : n.category === "forum" ? ["forum"] : NOTICE_FEATURES[n.type] ?? null;

/**
 * In which of their roles a notice reaches someone. About their own classes
 * (it opens a page under /dashboard/student): as the student, or as staff
 * taking a course when they are no student (lib/assistContext.ts learnerIdOf).
 * About their child: as the parent. What is closed to them in that role isn't
 * sent because another role of theirs has it open.
 */
function rolesToldAs(r: DeliveryRecipient, link: string | null | undefined, held: readonly SchoolRole[]): readonly SchoolRole[] {
  const order: SchoolRole[] = r.forStudentId ? ["parent"] : /^\/dashboard\/student(\/|$|\?)/.test(link ?? "") ? ["student", "staff"] : [];
  const as = order.find((role) => held.includes(role));
  return as ? [as] : held;
}

const APP_URL = appUrl();
const ID_CHUNK = 200;
const INSERT_CHUNK = 500;
const EMAIL_CONCURRENCY = 5;
const EMAIL_CAP_WINDOW_SECONDS = 3600;
// Reading a conversation reads its notice, so the next message made a new one,
// with an e-mail: two people chatting with the page open got an e-mail for
// every single message.
const COLLAPSED_EMAILS_AN_HOUR = 3;

/** Whether this person may get one more e-mail for this key in the hour. */
async function emailAllowed(key: string, userId: string, anHour: number): Promise<boolean> {
  for (let i = 0; i < anHour; i++) {
    if (await claimNotificationEvent(`${key}:email:${userId}${i ? `:${i + 1}` : ""}`, EMAIL_CAP_WINDOW_SECONDS)) return true;
  }
  return false;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function prefAllows(prefs: unknown, channel: "in_app" | "email", category: NotificationCategory | null): boolean {
  const p = (prefs ?? {}) as Record<string, unknown>;
  if (p[channel] === false) return false;
  return category === null || p[category] !== false;
}

/**
 * E-mails about messages in group chats: only for people who switched them on.
 * Before the switch had a name of its own, `chat: true` in saved choices meant
 * they wanted them by e-mail too: that choice is kept (PUT
 * /users/me/notification-prefs writes it down as chat_email).
 */
export function chatEmailOn(prefs: unknown): boolean {
  const p = (prefs ?? {}) as Record<string, unknown>;
  return typeof p.chat_email === "boolean" ? p.chat_email : p.chat === true;
}

function missingColumn(err: { code?: string; message?: string } | null | undefined, column: string): boolean {
  if (!err) return false;
  if (err.code === "42703" || err.code === "PGRST204") return (err.message ?? "").includes(column);
  return (err.message ?? "").includes(column) && /does not exist|schema cache|could not find/i.test(err.message ?? "");
}

// notifications-delivery.sql not run yet: rows go in without school_id and
// events aren't claimed (the old behaviour), and each is said once.
let schoolColumnMissingUntil = 0;
let claimMissingUntil = 0;
const RECHECK_MS = 10 * 60_000;

/**
 * True when this event (key) hasn't been delivered yet, and records it.
 * Without the migration every claim succeeds (as before).
 */
export async function claimNotificationEvent(key: string, windowSeconds?: number): Promise<boolean> {
  return (await claimEvent(key, windowSeconds)) !== false;
}

/** true = claimed now, false = already claimed, null = the database couldn't say (missing migration or an error). */
async function claimEvent(key: string, windowSeconds?: number): Promise<boolean | null> {
  if (Date.now() < claimMissingUntil) return null;
  const { data, error } = await supabaseAdmin.rpc("claim_notification_event", {
    p_key: key.slice(0, 500),
    p_window_seconds: windowSeconds ?? null,
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") {
      claimMissingUntil = Date.now() + RECHECK_MS;
      logger.warn("[notifications] claim_notification_event missing: run notifications-delivery.sql (duplicates are not prevented until then)");
      return null;
    }
    // Any other failure: an event that happens once is delivered rather than lost.
    logger.warn({ err: error.message }, "[notifications] event claim failed");
    return null;
  }
  // Only an explicit "already claimed" stops the delivery.
  return data === false ? false : true;
}

const settledKeys = new Set<string>();
/** This process has claimed it already, or was told that it is: nothing left to do for it. */
export const isSettled = (key: string): boolean => settledKeys.has(key);

/** Gives back what a job claimed and then could not send, for its next run. */
export async function releaseEvents(keys: string[]): Promise<void> {
  for (const k of keys) settledKeys.delete(k);
  if (keys.length) must(await supabaseAdmin.from("notification_events").delete().in("key", keys));
}

/**
 * The claim for a job that runs again every minute (due soon, program
 * reminders). Two differences from an event that happens once:
 *  - when the database can't say, the job waits for its next run. "Deliver
 *    rather than lose" sent the same notice and e-mail on every run for as
 *    long as the claim kept failing;
 *  - an answered key is remembered by this process, so each run doesn't ask
 *    again for every assignment and program it already settled.
 */
export async function claimRecurringEvent(key: string): Promise<boolean> {
  if (settledKeys.has(key)) return false;
  const claimed = await claimEvent(key);
  if (claimed === null) return false;
  if (settledKeys.size > 20_000) settledKeys.clear();
  settledKeys.add(key);
  return claimed;
}

async function insertRows(rows: Record<string, unknown>[]): Promise<number> {
  let inserted = 0;
  const chunks = chunk(rows, INSERT_CHUNK);
  for (const part of chunks) {
    const payload = Date.now() < schoolColumnMissingUntil ? part.map(({ school_id: _s, ...r }) => r) : part;
    let { error } = await supabaseAdmin.from("notifications").insert(payload);
    if (error && missingColumn(error, "school_id")) {
      schoolColumnMissingUntil = Date.now() + RECHECK_MS;
      logger.warn("[notifications] notifications.school_id missing: run notifications-delivery.sql");
      ({ error } = await supabaseAdmin.from("notifications").insert(part.map(({ school_id: _s, ...r }) => r)));
    }
    // Again, by the rows' own ids: one that is there already (only the answer was lost) isn't doubled.
    if (error) ({ error } = await supabaseAdmin.from("notifications").upsert(payload, { onConflict: "id", ignoreDuplicates: true }));
    if (error) {
      logger.error({ err: error.message }, "[notifications] insert failed");
      // Nothing has gone out yet: the whole notice is tried again.
      if (part === chunks[0]) throw new NothingSent(error.message);
    } else inserted += part.length;
  }
  return inserted;
}

/** The e-mail's link: the notification's page, opened in its school (`?school=`; the app switches there first). */
export function notificationEmailUrl(link: string | null | undefined, schoolId: string | null | undefined): string {
  const path = link && link.startsWith("/") && !link.startsWith("//") ? link : "/notifications";
  return `${APP_URL}${linkWithSchool(path, schoolId) ?? path}`;
}

type Profile = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  notification_prefs: unknown;
};

export async function deliver(n: DeliveryOptions): Promise<DeliveryResult> {
  const progress = { claimed: false };
  for (let attempt = 0; ; attempt++) {
    try {
      return await deliverOnce(n, progress);
    } catch (err) {
      if (!(err instanceof NothingSent)) throw err;
      if (attempt >= 2) {
        logger.error({ err: err.message, type: n.type }, "[notifications] could not be sent");
        // Nobody heard of it: said again later, it must not count as told.
        if (progress.claimed && n.dedupeKey) await giveBack(n.dedupeKey);
        if (n.orThrow) throw err;
        return { inApp: 0, emailed: 0, recipients: 0 };
      }
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
}

/** Claims of notices nobody got, that could not be given back (the database was still away): given back before the next try. */
const toGiveBack = new Set<string>();
async function giveBack(key: string): Promise<void> {
  try {
    await releaseEvents([key]);
    toGiveBack.delete(key);
  } catch {
    if (toGiveBack.size > 5_000) toGiveBack.clear();
    toGiveBack.add(key);
  }
}

/** The database didn't answer, and nobody has been told anything yet. */
class NothingSent extends Error {}
const orNothingSent = <T>(p: Promise<T>): Promise<T> => p.catch((err: Error) => { throw new NothingSent(err.message); });

async function deliverOnce(n: DeliveryOptions, progress: { claimed: boolean }): Promise<DeliveryResult> {
  const none = { inApp: 0, emailed: 0, recipients: 0 };
  // One entry per person (first link wins), never the actor.
  const byId = new Map<string, DeliveryRecipient>();
  for (const r of n.recipients) {
    if (!r?.userId || r.userId === n.excludeUserId) continue;
    if (!byId.has(r.userId)) byId.set(r.userId, r);
  }
  if (byId.size === 0) return none;

  const meta = n.metadata ?? {};
  // Nothing about a course of a deleted program (lib/deletedPrograms.ts).
  const links = [n.link, ...[...byId.values()].map((r) => r.link)].filter((l): l is string => typeof l === "string");
  if (await mentionsHidden([n.courseId, meta.courseId, meta.course_id, meta.referenceId, meta.assignmentId, meta.quizId, ...new Set(links)])) {
    return none;
  }

  // The school it is about: given, else the course's (metadata or link).
  const brand = await orNothingSent(findNotificationSchool({
    schoolId: n.schoolId ?? null,
    metadata: { ...meta, ...(n.courseId ? { courseId: n.courseId } : {}) },
    links,
  }));
  const schoolId = brand?.id ?? null;

  // Only people who still belong to the school. No school found (its course
  // is gone): nobody, rather than everyone.
  if (n.membersOnly && !schoolId) return none;
  if (n.membersOnly && schoolId) {
    let roles: Map<string, SchoolRole[]>;
    let closedOut = new Set<string>();
    try {
      const ids = new Set<string>();
      for (const r of byId.values()) { ids.add(r.userId); if (r.forStudentId) ids.add(r.forStudentId); }
      roles = await rolesHeldInBy([...ids], schoolId);
      // Suspended by this school (lib/memberSuspensions.ts): closed out of it
      // until an admin lifts it, so its grades, messages and announcements
      // don't follow them by e-mail. What they must hear (transactional) does,
      // and what is for their work here, if they also teach or work here.
      if (n.transactional !== true) closedOut = await suspendedInSchool(schoolId);
    } catch (err) {
      // A failed lookup notifies nobody rather than someone who left.
      logger.error({ err: (err as Error).message }, "[notifications] membership lookup failed; nothing sent");
      throw new NothingSent((err as Error).message);
    }
    const allowed = Array.isArray(n.membersOnly) ? new Set<string>(n.membersOnly) : null;
    for (const [id, r] of [...byId]) {
      if (closedOut.has(id)) roles.set(id, (roles.get(id) ?? []).filter((role) => !closesRole(role)));
      if (r.forStudentId) {
        if (!roles.get(r.forStudentId)?.includes("student") || !roles.get(id)?.includes("parent")) byId.delete(id);
        continue;
      }
      const held = roles.get(id);
      if (!held?.length || (allowed && !held.some((role) => allowed.has(role)))) byId.delete(id);
    }
    if (byId.size === 0) return none;
  }

  // What the school closed to them, for their role or for themselves, isn't
  // sent to them either (title and preview included).
  const features = featuresOfNotice(n);
  if (features && schoolId) {
    try {
      const closedOut = n.transactional === true && n.membersOnly ? new Set<string>() : await suspendedInSchool(schoolId);
      // Someone with several roles hears it as long as they can open it in one
      // of the roles it is for: about their child, as a parent; about their own
      // studies (a page of the student's), as a student. A parent who also
      // teaches was sent the grades their school keeps from parents.
      const forRoles = Array.isArray(n.membersOnly) ? new Set<string>(n.membersOnly) : null;
      const held = new Map([...(await rolesHeldInBy([...byId.keys()], schoolId))].map(([id, all]) => {
        const r = byId.get(id)!;
        const roles = closedOut.has(id) ? all.filter((role) => !closesRole(role)) : all;
        return [id, rolesToldAs(r, r.link ?? n.link, forRoles ? roles.filter((x) => forRoles.has(x)) : roles)];
      }));
      const without = await peopleWithout(schoolId, features, held);
      for (const id of [...byId.keys()]) if ((closedOut.has(id) && !held.get(id)?.length) || without.has(id)) byId.delete(id);
    } catch (err) {
      logger.error({ err: (err as Error).message }, "[notifications] the school's switches could not be read; nothing sent");
      throw new NothingSent((err as Error).message);
    }
    if (byId.size === 0) return none;
  }

  // Exactly once (after the cheap checks, so a skipped event doesn't use its key).
  if (n.dedupeKey && !progress.claimed && toGiveBack.has(n.dedupeKey)) {
    await giveBack(n.dedupeKey);
    if (toGiveBack.has(n.dedupeKey)) throw new NothingSent("an earlier claim could not be given back");
  }
  if (n.dedupeKey && !progress.claimed && !(await claimNotificationEvent(n.dedupeKey, n.dedupeWindowSeconds))) return none;
  progress.claimed = true;

  const ids = [...byId.keys()];
  const profiles: Profile[] = [];
  for (const part of chunk(ids, ID_CHUNK)) {
    let { data, error }: { data: unknown[] | null; error: { message?: string } | null } = await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email, notification_prefs, is_suspended")
      .in("id", part);
    // profile-suspension.sql not run yet: as before, without the flag.
    if (error && /is_suspended/.test(error.message ?? "")) {
      ({ data, error } = await supabaseAdmin.from("profiles").select("id, first_name, last_name, email, notification_prefs").in("id", part));
    }
    if (error) {
      logger.error({ err: error.message }, "[notifications] profile lookup failed");
      throw new NothingSent(error.message);
    }
    // A suspended account (super admin "Suspend user") is locked out of the
    // app; it must not go on receiving the school's chat messages, grades,
    // submissions and payment reports by e-mail either.
    profiles.push(...((data ?? []) as (Profile & { is_suspended?: boolean | null })[]).filter((p) => p.is_suspended !== true));
  }
  if (profiles.length === 0) return none;

  // A profile without an e-mail (its row was made before the address was
  // copied over, or by an import): the sign-in address is the person's
  // e-mail all the same. Without this, "your school is approved" and every
  // other notice reached such accounts in the app only.
  if (n.email !== false && isSmtpConfigured()) {
    for (const p of profiles) {
      if (p.email) continue;
      try {
        const { data } = await supabaseAdmin.auth.admin.getUserById(p.id);
        p.email = data?.user?.email ?? null;
      } catch (err) {
        logger.warn({ err: (err as Error).message, userId: p.id }, "[notifications] sign-in e-mail lookup failed");
      }
    }
  }

  const locales = await recipientLocales(profiles.map((p) => p.id));
  // Each text is rendered once per language, not once per person.
  const texts = new Map<Locale, { title: string; body: string }>();
  const textIn = (locale: Locale) => {
    let v = texts.get(locale);
    if (!v) {
      v = { title: localize(n.title, locale), body: localize(n.body, locale) };
      texts.set(locale, v);
    }
    return v;
  };
  const textFor = (userId: string) => {
    const locale = locales.get(userId) ?? "en";
    return { locale, ...textIn(locale) };
  };
  // The stored link opens in its school (?school=), like the e-mail's.
  const linkFor = (userId: string) => linkWithSchool(byId.get(userId)?.link ?? n.link ?? null, schoolId);
  const category = n.transactional ? null : n.category;
  const metadata = { ...meta, ...(schoolId ? { schoolId } : {}), ...(n.collapseKey ? { collapseKey: n.collapseKey } : {}) };
  const metadataFor = (userId: string) => {
    // An announcement reaches a parent through their child; it isn't about the child.
    const child = n.category === "announcements" ? null : byId.get(userId)?.forStudentId;
    const about = [...new Set([...(n.about ?? []), child])].filter((id): id is string => !!id && id !== userId);
    return about.length ? { ...metadata, about } : metadata;
  };

  // ── in-app ──────────────────────────────────────────────────────────────
  // Transactional notices go out whatever the person's choices (like payment receipts).
  const allows = (p: Profile, channel: "in_app" | "email") => n.transactional === true || prefAllows(p.notification_prefs, channel, category);
  const inAppTargets = n.inApp === false ? [] : profiles.filter((p) => allows(p, "in_app"));
  // A busy conversation: people who still have an unread one get it updated.
  // One delivery at a time per conversation: ten messages sent at once each
  // found no unread notice and made one, with its e-mail.
  const collapsed = new Set<string>();
  const writeRows = async (): Promise<number> => {
    if (n.collapseKey && inAppTargets.length) {
      for (const part of chunk(inAppTargets.map((p) => p.id), ID_CHUNK)) {
        const { data } = await supabaseAdmin
          .from("notifications")
          .select("id, user_id")
          .in("user_id", part)
          .eq("is_read", false)
          .eq("metadata->>collapseKey", n.collapseKey);
        const sameText = new Map<string, { locale: Locale; link: string | null; userId: string; rowIds: string[] }>();
        for (const row of (data ?? []) as { id: string; user_id: string }[]) {
          collapsed.add(row.user_id);
          const locale = locales.get(row.user_id) ?? "en";
          const link = linkFor(row.user_id);
          const key = `${locale} ${link ?? ""} ${JSON.stringify(metadataFor(row.user_id))}`;
          const group = sameText.get(key) ?? { locale, link, userId: row.user_id, rowIds: [] };
          group.rowIds.push(row.id);
          sameText.set(key, group);
        }
        for (const { locale, link, userId, rowIds } of sameText.values()) {
          const text = textIn(locale);
          // The link too: it named the newest message and opened the first.
          await supabaseAdmin
            .from("notifications")
            .update({ title: text.title, body: text.body, link, metadata: metadataFor(userId), created_at: new Date().toISOString() })
            .in("id", rowIds);
        }
      }
    }
    return insertRows(inAppTargets
      .filter((p) => !collapsed.has(p.id))
      .map((p) => ({
        id: randomUUID(),
        user_id: p.id,
        type: n.type,
        title: textFor(p.id).title,
        body: textFor(p.id).body,
        link: linkFor(p.id),
        metadata: metadataFor(p.id),
        is_read: false,
        school_id: schoolId,
      })));
  };
  const inApp = n.collapseKey ? await inTurn(`notice:${n.collapseKey}`, writeRows) : await writeRows();

  // ── e-mail ──────────────────────────────────────────────────────────────
  let emailed = 0;
  if (n.email !== false && isSmtpConfigured()) {
    const inAppIds = new Set(inAppTargets.map((p) => p.id));
    const targets = profiles.filter((p) => p.email && !collapsed.has(p.id) && allows(p, "email") && (!n.groupChat || chatEmailOn(p.notification_prefs)));
    for (const part of chunk(targets, EMAIL_CONCURRENCY)) {
      await Promise.all(
        part.map(async (p) => {
          // Someone with in-app off gets at most one e-mail an hour per conversation.
          if (n.collapseKey && !(await emailAllowed(n.collapseKey, p.id, inAppIds.has(p.id) ? COLLAPSED_EMAILS_AN_HOUR : 1))) return;
          if (n.emailCap && !(await emailAllowed(n.emailCap.key, p.id, n.emailCap.anHour))) return;
          const text = textFor(p.id);
          try {
            // Every interpolated value is escaped by the template.
            await sendGenericNotificationEmail({
              to: p.email as string,
              recipientName: [p.first_name, p.last_name].filter(Boolean).join(" "),
              title: text.title,
              body: text.body,
              url: notificationEmailUrl(linkFor(p.id), schoolId),
              prefsUrl: `${APP_URL}/settings/notifications`,
              schoolName: brand?.name || undefined,
              schoolLogoUrl: brand?.logoUrl ?? undefined,
              locale: text.locale,
            });
            emailed += 1;
          } catch (err) {
            logger.error({ err }, "[notifications] e-mail failed");
          }
        })
      );
    }
  }

  return { inApp, emailed, recipients: profiles.length };
}

interface NotifyOptions {
  userIds: string[];
  type: string;
  category: NotificationCategory;
  title: Localized;
  body: Localized;
  link?: string;
  schoolId?: string | null;
  courseId?: string | null;
  metadata?: Record<string, unknown>;
  /** See DeliveryOptions.about. */
  about?: readonly (string | null | undefined)[];
  membersOnly?: boolean | readonly SchoolRole[];
  dedupeKey?: string;
  dedupeWindowSeconds?: number;
  collapseKey?: string;
  groupChat?: boolean;
  transactional?: boolean;
  email?: boolean;
  inApp?: boolean;
  orThrow?: boolean;
}

/** In-app row + e-mail (per preferences) for each of these people. */
export async function notifyUsers({ userIds, ...rest }: NotifyOptions): Promise<void> {
  await deliver({ ...rest, recipients: userIds.map((userId) => ({ userId })) });
}

/** Fire-and-forget deliver() for request handlers: the response never waits on e-mail. */
export function dispatch(n: DeliveryOptions): void {
  deliver(n).catch((err) => logger.error({ err }, "[notifications] delivery failed"));
}

/**
 * Current members of a school with one of these roles: their active school
 * (profile) or a membership there. Use this, never profiles.school_id/role
 * alone, to find "the school's admins" (lib/tenant.ts).
 */
export async function schoolMemberIds(schoolId: string | null | undefined, roles: readonly SchoolRole[]): Promise<string[]> {
  if (!schoolId || roles.length === 0) return [];
  const wanted = new Set<string>(roles);
  return [...(await schoolMemberRoles(schoolId))].filter(([, held]) => [...held].some((role) => wanted.has(role))).map(([id]) => id);
}
