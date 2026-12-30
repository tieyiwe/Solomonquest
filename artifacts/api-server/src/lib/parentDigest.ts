import { peopleWithout } from "./roleFeatures";
import { schoolZone } from "./schoolDay";
import { appendAll } from "./appendAll";
import { must } from "./must";
import { claimNotificationEvent } from "./notifications";
import { appUrl } from "./appUrl";
import { hiddenIndex } from "./deletedPrograms";
import { supabaseAdmin } from "./supabase";
import { suspendedInSchool } from "./memberSuspensions";
import { schoolRoleOf, schoolRolesOf } from "./tenant";
import { logger } from "./logger";
import { isSmtpConfigured, sendRenderedEmail } from "./email";
import { computeStudentMetrics, fetchAllIn, getRiskThresholds, riskFlags } from "./studentProgress";
import { effectiveDueDate, mapExtension } from "./lateWork";
import {
  DEFAULT_TOGGLES,
  buildChildSection,
  digestChannels,
  groupChildrenByParent,
  partitionByOptOut,
  periodLabelL,
  renderDigestEmail,
  renderDigestInApp,
  sanitizeMessage,
  type DigestAnnouncement,
  type DigestToggles,
  type DigestWorkLine,
  type ParentDigest,
} from "./digestContent";
import {
  computeNextRun,
  isValidSendTime,
  isValidTimezone,
  periodDays,
  type DigestFrequency,
} from "./digestSchedule";
import { recipientLocales, type Locale } from "../i18n";

/**
 * Parent progress digest: settings, audience, building each parent's digest
 * and delivering a run (in-app always, email when allowed). Everything is
 * scoped to one school id the caller has already authorised.
 */

export const APP_URL = appUrl();

export type Audience = "all" | "programs" | "courses";

export interface DigestSettings {
  schoolId: string;
  enabled: boolean;
  frequency: DigestFrequency;
  weekday: number;
  dayOfMonth: number;
  sendTime: string;
  /** null until an admin saves one (the page then defaults to the browser's zone). */
  timezone: string | null;
  include: DigestToggles;
  message: string | null;
  audience: Audience;
  audienceProgramIds: string[];
  audienceCourseIds: string[];
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastManualSendAt: string | null;
  updatedAt: string | null;
  stored: boolean;
}

export function defaultSettings(schoolId: string): DigestSettings {
  return {
    schoolId,
    enabled: false,
    frequency: "weekly",
    weekday: 5,
    dayOfMonth: 1,
    sendTime: "16:00",
    timezone: null,
    include: { ...DEFAULT_TOGGLES },
    message: null,
    audience: "all",
    audienceProgramIds: [],
    audienceCourseIds: [],
    nextRunAt: null,
    lastRunAt: null,
    lastManualSendAt: null,
    updatedAt: null,
    stored: false,
  };
}

type Row = Record<string, any>;

export function mapSettingsRow(r: Row): DigestSettings {
  return {
    schoolId: r.school_id,
    enabled: !!r.enabled,
    frequency: r.frequency,
    weekday: Number(r.weekday),
    dayOfMonth: Number(r.day_of_month),
    sendTime: r.send_time,
    timezone: r.timezone ?? null,
    include: {
      grades: r.include_grades !== false,
      attendance: r.include_attendance !== false,
      missingLate: r.include_missing_late !== false,
      completion: r.include_completion !== false,
      upcoming: r.include_upcoming !== false,
      announcements: r.include_announcements !== false,
    },
    message: r.message ?? null,
    audience: r.audience,
    audienceProgramIds: r.audience_program_ids ?? [],
    audienceCourseIds: r.audience_course_ids ?? [],
    nextRunAt: r.next_run_at ?? null,
    lastRunAt: r.last_run_at ?? null,
    lastManualSendAt: r.last_manual_send_at ?? null,
    updatedAt: r.updated_at ?? null,
    stored: true,
  };
}

export function settingsToRow(s: DigestSettings): Row {
  return {
    school_id: s.schoolId,
    enabled: s.enabled,
    frequency: s.frequency,
    weekday: s.weekday,
    day_of_month: s.dayOfMonth,
    send_time: s.sendTime,
    timezone: s.timezone ?? "UTC",
    include_grades: s.include.grades,
    include_attendance: s.include.attendance,
    include_missing_late: s.include.missingLate,
    include_completion: s.include.completion,
    include_upcoming: s.include.upcoming,
    include_announcements: s.include.announcements,
    message: s.message,
    audience: s.audience,
    audience_program_ids: s.audienceProgramIds,
    audience_course_ids: s.audienceCourseIds,
    next_run_at: s.nextRunAt,
  };
}

export async function loadSettings(schoolId: string): Promise<DigestSettings> {
  const { data, error } = await supabaseAdmin.from("school_digest_settings").select("*").eq("school_id", schoolId).maybeSingle();
  // Settings that couldn't be read are not "none yet": saving over them reset the school's own.
  if (error && error.code !== "42P01" && error.code !== "PGRST205") throw new Error(error.message);
  if (!data) return defaultSettings(schoolId);
  return mapSettingsRow(data);
}

const FREQS: DigestFrequency[] = ["manual", "weekly", "biweekly", "monthly"];
const AUDIENCES: Audience[] = ["all", "programs", "courses"];
const TOGGLE_KEYS = Object.keys(DEFAULT_TOGGLES) as (keyof DigestToggles)[];

/**
 * Validates a (partial) settings body from the admin page onto `base`.
 * Program / course ids must belong to the school (`allowed*`).
 */
export function applySettingsInput(
  base: DigestSettings,
  body: Record<string, unknown>,
  allowedProgramIds: Set<string>,
  allowedCourseIds: Set<string>
): { ok: true; settings: DigestSettings } | { ok: false; error: string } {
  const s: DigestSettings = { ...base, include: { ...base.include } };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") return { ok: false, error: "enabled must be true or false" };
    s.enabled = body.enabled;
  }
  if (body.frequency !== undefined) {
    if (!FREQS.includes(body.frequency as DigestFrequency)) return { ok: false, error: "frequency must be manual, weekly, biweekly or monthly" };
    s.frequency = body.frequency as DigestFrequency;
  }
  if (body.weekday !== undefined) {
    const n = Number(body.weekday);
    if (!Number.isInteger(n) || n < 0 || n > 6) return { ok: false, error: "weekday must be 0 (Sunday) to 6 (Saturday)" };
    s.weekday = n;
  }
  if (body.dayOfMonth !== undefined) {
    const n = Number(body.dayOfMonth);
    if (!Number.isInteger(n) || n < 1 || n > 31) return { ok: false, error: "dayOfMonth must be between 1 and 31" };
    s.dayOfMonth = n;
  }
  if (body.sendTime !== undefined) {
    if (!isValidSendTime(body.sendTime)) return { ok: false, error: "sendTime must be HH:MM (24-hour)" };
    s.sendTime = body.sendTime;
  }
  if (body.timezone !== undefined) {
    if (!isValidTimezone(body.timezone)) return { ok: false, error: "timezone is not a valid IANA time zone" };
    s.timezone = body.timezone;
  }
  if (body.include !== undefined) {
    if (!body.include || typeof body.include !== "object") return { ok: false, error: "include must be an object" };
    const inc = body.include as Record<string, unknown>;
    for (const k of TOGGLE_KEYS) {
      if (inc[k] === undefined) continue;
      if (typeof inc[k] !== "boolean") return { ok: false, error: `include.${k} must be true or false` };
      s.include[k] = inc[k] as boolean;
    }
  }
  if (body.message !== undefined) {
    const m = sanitizeMessage(body.message);
    if (!m.ok) return { ok: false, error: m.error };
    s.message = m.value;
  }
  if (body.audience !== undefined) {
    if (!AUDIENCES.includes(body.audience as Audience)) return { ok: false, error: "audience must be all, programs or courses" };
    s.audience = body.audience as Audience;
  }
  const ids = (v: unknown, allowed: Set<string>, name: string): string[] | string => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return `${name} must be a list of ids`;
    const unique = Array.from(new Set(v as string[]));
    if (unique.length > 500) return `${name} has too many entries`;
    if (unique.some((id) => !allowed.has(id))) return `${name} contains an id that isn't in this school`;
    return unique;
  };
  if (body.audienceProgramIds !== undefined) {
    const r = ids(body.audienceProgramIds, allowedProgramIds, "audienceProgramIds");
    if (typeof r === "string") return { ok: false, error: r };
    s.audienceProgramIds = r;
  }
  if (body.audienceCourseIds !== undefined) {
    const r = ids(body.audienceCourseIds, allowedCourseIds, "audienceCourseIds");
    if (typeof r === "string") return { ok: false, error: r };
    s.audienceCourseIds = r;
  }
  if (s.audience === "programs" && s.audienceProgramIds.length === 0) return { ok: false, error: "Pick at least one program, or send to all parents" };
  if (s.audience === "courses" && s.audienceCourseIds.length === 0) return { ok: false, error: "Pick at least one course, or send to all parents" };
  if (s.enabled && s.frequency !== "manual" && !s.timezone) return { ok: false, error: "Choose a time zone for the schedule" };
  return { ok: true, settings: s };
}

/** Next scheduled send for these settings, or null (disabled / manual). */
export function scheduleFor(s: DigestSettings, now: Date, previous?: Date | null): string | null {
  if (!s.enabled || s.frequency === "manual" || !s.timezone) return null;
  const next = computeNextRun(
    { frequency: s.frequency, weekday: s.weekday, dayOfMonth: s.dayOfMonth, sendTime: s.sendTime, timezone: s.timezone },
    now,
    previous
  );
  return next ? next.toISOString() : null;
}

// ─── Audience ───────────────────────────────────────────────────────────────

const CHUNK = 150;

async function inChunks<T>(ids: string[], fn: (part: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  const unique = Array.from(new Set(ids.filter(Boolean)));
  for (let i = 0; i < unique.length; i += CHUNK) {
    const { data, error } = await fn(unique.slice(i, i + CHUNK));
    if (error) throw error;
    appendAll(out, data);
  }
  return out;
}

export interface ParentProfile {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  notification_prefs: unknown;
}

export interface ResolvedAudience {
  schoolCourses: { id: string; title: string; program_id: string | null }[];
  /** parentId -> their children who are students of this school */
  childrenByParent: Map<string, string[]>;
  parents: Map<string, ParentProfile>;
  students: Map<string, { id: string; first_name: string | null; last_name: string | null }>;
  /** Linked parents who don't belong to this school: they get nothing, and the admin is told how many. */
  notMembers: number;
}

export async function schoolCourses(schoolId: string): Promise<{ id: string; title: string; program_id: string | null }[]> {
  const { data, error } = await supabaseAdmin.from("courses").select("id, title, program_id").eq("school_id", schoolId);
  if (error) throw error;
  // Courses of a program in "Deleted programs" are left out of digests.
  const hidden = (await hiddenIndex()).courseIds;
  return ((data ?? []) as { id: string; title: string; program_id: string | null }[]).filter((c) => !hidden.has(c.id));
}

/**
 * Parents the digest goes to under `settings.audience`, with every child of
 * theirs at this school (siblings outside the selected programs/courses are
 * still included, so each parent gets one complete digest). Only students of
 * this school count as children, and only parents OF THIS SCHOOL get it: a
 * link says whose child it is, the membership says the school may write to
 * them (owner's decision, 2026-12-26; parent-memberships.sql gives older
 * parents the membership they are missing).
 */
export async function resolveAudience(schoolId: string, settings: DigestSettings): Promise<ResolvedAudience> {
  const courses = await schoolCourses(schoolId);
  let scoped = courses;
  if (settings.audience === "programs") {
    const set = new Set(settings.audienceProgramIds);
    scoped = courses.filter((c) => c.program_id && set.has(c.program_id));
  } else if (settings.audience === "courses") {
    const set = new Set(settings.audienceCourseIds);
    scoped = courses.filter((c) => set.has(c.id));
  }
  const empty: ResolvedAudience = { schoolCourses: courses, childrenByParent: new Map(), parents: new Map(), students: new Map(), notMembers: 0 };
  if (scoped.length === 0) return empty;

  const enrollments = await inChunks<Row>(scoped.map((c) => c.id), (part) =>
    supabaseAdmin.from("course_enrollments").select("student_id").in("course_id", part).eq("status", "active")
  );
  const audienceStudentIds = Array.from(new Set(enrollments.map((e) => e.student_id as string)));
  if (audienceStudentIds.length === 0) return empty;

  const firstLinks = await inChunks<Row>(audienceStudentIds, (part) =>
    supabaseAdmin.from("parent_student_links").select("parent_id, student_id").in("student_id", part)
  );
  const parentIds = Array.from(new Set(firstLinks.map((l) => l.parent_id as string)));
  if (parentIds.length === 0) return empty;

  // Every child of those parents (siblings), then keep this school's students.
  const allLinks = await inChunks<Row>(parentIds, (part) =>
    supabaseAdmin.from("parent_student_links").select("parent_id, student_id").in("parent_id", part)
  );
  const childIds = Array.from(new Set(allLinks.map((l) => l.student_id as string)));
  const studentRows = await inChunks<Row>(childIds, (part) =>
    supabaseAdmin.from("profiles").select("id, first_name, last_name, role, school_id").in("id", part)
  );
  // Students of this school, including those working in another of their
  // schools right now (the digest covers this school's courses only).
  const rolesHere = await schoolRolesOf(childIds, schoolId, ["student"]);
  const students = new Map(
    studentRows
      .filter((p) => rolesHere.get(p.id as string) === "student")
      .map((p) => [p.id as string, { id: p.id as string, first_name: p.first_name ?? null, last_name: p.last_name ?? null }])
  );
  // A parent is only in the audience through a child who is in it.
  const audienceSet = new Set(audienceStudentIds.filter((id) => students.has(id)));
  const viaAudience = new Set(firstLinks.filter((l) => audienceSet.has(l.student_id)).map((l) => l.parent_id as string));

  const parentRows = await inChunks<Row>(Array.from(viaAudience), (part) =>
    supabaseAdmin.from("profiles").select("id, first_name, last_name, email, notification_prefs, role, is_suspended").in("id", part)
  );
  // By their role in THIS school, wherever they are working right now. A
  // lookup that fails stops the run (it is tried again) rather than guessing.
  const parentsHere = await schoolRolesOf(parentRows.map((p) => p.id as string), schoolId, ["parent"]);
  // Closed out by this school (payment-disputes.sql): not by e-mail either.
  const closedOut = await suspendedInSchool(schoolId);
  const parents = new Map<string, ParentProfile>(
    // Not a suspended account: it is locked out of the app, so no digest by e-mail either.
    parentRows
      .filter((p) => parentsHere.get(p.id as string) === "parent" && p.is_suspended !== true && !closedOut.has(p.id as string))
      .map((p) => [p.id as string, p as ParentProfile])
  );
  const grouped = groupChildrenByParent(
    allLinks.filter((l) => parents.has(l.parent_id)).map((l) => ({ parentId: l.parent_id as string, studentId: l.student_id as string })),
    new Set(students.keys())
  );
  return { schoolCourses: courses, childrenByParent: grouped, parents, students, notMembers: parentRows.filter((p) => !parentsHere.has(p.id as string)).length };
}

export async function audienceSummary(schoolId: string, settings: DigestSettings): Promise<{ parents: number; students: number; optedOut: number; notMembers: number }> {
  const a = await resolveAudience(schoolId, settings);
  const { deliver, optedOut } = partitionByOptOut(Array.from(a.parents.values()));
  const kids = new Set<string>();
  for (const p of deliver) for (const k of a.childrenByParent.get(p.id) ?? []) kids.add(k);
  return { parents: deliver.length, students: kids.size, optedOut: optedOut.length, notMembers: a.notMembers };
}

// ─── Building digests ───────────────────────────────────────────────────────

interface School {
  name: string;
  logoUrl: string | null;
}

async function loadSchool(schoolId: string): Promise<School> {
  const data = must(await supabaseAdmin.from("schools").select("name, logo_url").eq("id", schoolId).maybeSingle());
  return { name: (data?.name as string) || "Your school", logoUrl: (data?.logo_url as string | null) ?? null };
}

/**
 * Builds the digest for each parent in `childrenByParent`. All data comes
 * from this school's courses only.
 */
export async function buildDigests(opts: {
  schoolId: string;
  settings: DigestSettings;
  childrenByParent: Map<string, string[]>;
  parentNames: Map<string, string>;
  students: Map<string, { first_name: string | null; last_name: string | null }>;
  schoolCourses: { id: string; title: string }[];
  now?: Date;
  /** Each parent's language; looked up when not given. */
  locales?: Map<string, Locale>;
}): Promise<Map<string, ParentDigest>> {
  const now = opts.now ?? new Date();
  const { settings } = opts;
  const tz = settings.timezone ?? (await schoolZone(opts.schoolId)) ?? "UTC";
  const out = new Map<string, ParentDigest>();
  const childIds = Array.from(new Set(Array.from(opts.childrenByParent.values()).flat()));
  const school = await loadSchool(opts.schoolId);
  const courseTitle = new Map(opts.schoolCourses.map((c) => [c.id, c.title]));
  const locales = opts.locales ?? (await recipientLocales(Array.from(opts.childrenByParent.keys())));

  const thresholds = await getRiskThresholds(opts.schoolId);
  const metrics =
    childIds.length > 0
      ? await computeStudentMetrics({
          courseIds: opts.schoolCourses.map((c) => c.id),
          studentIds: childIds,
          loginLookbackDays: Math.max(thresholds.inactiveDays, 30),
          now,
          // For parents: quiz scores the teacher holds back don't count yet
          // (as in the progress report a parent opens).
          heldQuizScores: "exclude",
        })
      : new Map();

  // Upcoming: published work due in the next 7 days, not yet handed in.
  const upcomingByStudent = new Map<string, DigestWorkLine[]>();
  if (settings.include.upcoming && childIds.length) {
    const courseIdsOfKids = Array.from(new Set(Array.from(metrics.values()).flatMap((m) => m.courses.map((c: { courseId: string }) => c.courseId))));
    const until = new Date(now.getTime() + 7 * 86_400_000).toISOString();
    // Each child's own deadline: extensions count, as on their page and in "missing" above.
    const extensions = new Map(
      (await fetchAllIn<Row>(childIds, (part, from, to) =>
        supabaseAdmin.from("assignment_extensions").select("*").in("student_id", part).gte("extended_due_at", now.toISOString()).order("id").range(from, to)
      )).map((r) => [`${r.assignment_id}:${r.student_id}`, mapExtension(r)])
    );
    const assignments = await inChunks<Row>(courseIdsOfKids, (part) =>
      supabaseAdmin
        .from("assignments")
        .select("id, title, course_id, due_date")
        .in("course_id", part)
        .eq("is_published", true)
        .gte("due_date", now.toISOString())
        .lte("due_date", until)
    );
    // Over (or undated) for the class, still open for a child with an extension.
    const known = new Set(assignments.map((a) => a.id as string));
    const kidCourses = new Set(courseIdsOfKids);
    const extended = Array.from(extensions.values()).filter((e) => Date.parse(e.extendedDueAt) <= Date.parse(until)).map((e) => e.assignmentId).filter((id) => !known.has(id));
    const more = await inChunks<Row>(extended, (part) =>
      supabaseAdmin.from("assignments").select("id, title, course_id, due_date").in("id", part).eq("is_published", true)
    );
    assignments.push(...more.filter((a) => kidCourses.has(a.course_id)));
    const subs = assignments.length
      ? await inChunks<Row>(assignments.map((a) => a.id as string), (part) =>
          supabaseAdmin.from("submissions").select("assignment_id, student_id, status").in("assignment_id", part)
        )
      : [];
    const handedIn = new Set(
      subs.filter((s) => s.status === "submitted" || s.status === "graded").map((s) => `${s.assignment_id}:${s.student_id}`)
    );
    for (const [studentId, m] of metrics) {
      const mine = new Set(m.courses.map((c: { courseId: string }) => c.courseId));
      upcomingByStudent.set(
        studentId,
        assignments
          .filter((a) => mine.has(a.course_id) && !handedIn.has(`${a.id}:${studentId}`))
          .map((a) => ({ title: a.title as string, courseTitle: courseTitle.get(a.course_id) ?? null, dueDate: effectiveDueDate(a.due_date as string | null, extensions.get(`${a.id}:${studentId}`)) }))
          .filter((w) => !!w.dueDate && Date.parse(w.dueDate) >= now.getTime() && Date.parse(w.dueDate) <= Date.parse(until))
          .sort((a, b) => Date.parse(a.dueDate!) - Date.parse(b.dueDate!))
      );
    }
  }

  // Recent announcements: school-wide plus each child's courses.
  let announcements: Row[] = [];
  if (settings.include.announcements) {
    const since = new Date(now.getTime() - periodDays(settings.frequency) * 86_400_000).toISOString();
    const data = must(await supabaseAdmin
      .from("announcements")
      .select("title, course_id, created_at")
      .eq("school_id", opts.schoolId)
      .gte("created_at", since)
      // All of them: the newest 100 of the whole school left out a child's own course in a busy month.
      .order("created_at", { ascending: false }));
    announcements = data ?? [];
  }

  // Role Permissions, for parents: a section the school keeps from them (or from one of them) isn't in their e-mail either.
  const asParents = new Map([...opts.childrenByParent.keys()].map((id) => [id, ["parent"]] as const));
  const [noGrades, noAttendance, noAnnouncements] = await Promise.all((["grades", "attendance", "announcements"] as const).map((f) => peopleWithout(opts.schoolId, [f], asParents)));

  for (const [parentId, kids] of opts.childrenByParent) {
    const include = {
      ...settings.include,
      grades: settings.include.grades && !noGrades.has(parentId),
      attendance: settings.include.attendance && !noAttendance.has(parentId),
      announcements: settings.include.announcements && !noAnnouncements.has(parentId),
    };
    const locale = locales.get(parentId) ?? "en";
    const children = kids
      .map((id) => {
        const p = opts.students.get(id);
        const m = metrics.get(id);
        return buildChildSection({
          studentId: id,
          firstName: p?.first_name ?? "",
          lastName: p?.last_name ?? "",
          metrics: m,
          flags: m ? riskFlags(m, thresholds, now) : [],
          thresholds,
          toggles: include,
          upcoming: upcomingByStudent.get(id) ?? [],
          locale,
        });
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
    let anns: DigestAnnouncement[] | undefined;
    if (include.announcements) {
      const kidCourses = new Set(kids.flatMap((id) => (metrics.get(id)?.courses ?? []).map((c: { courseId: string }) => c.courseId)));
      anns = announcements
        .filter((a) => !a.course_id || kidCourses.has(a.course_id))
        .slice(0, 5)
        .map((a) => ({ title: a.title as string, courseTitle: a.course_id ? courseTitle.get(a.course_id) ?? null : null, createdAt: a.created_at as string }));
    }
    out.set(parentId, {
      parentId,
      parentFirstName: opts.parentNames.get(parentId) ?? "",
      schoolName: school.name,
      schoolLogoUrl: school.logoUrl,
      timezone: tz,
      periodLabel: periodLabelL(settings.frequency, locale),
      message: settings.message,
      toggles: include,
      children,
      announcements: anns,
      locale,
    });
  }
  return out;
}

/**
 * Preview for one student: the digest their (first) linked parent would
 * get, siblings included. Falls back to a digest for just that student
 * when no parent is linked yet.
 */
export async function previewForStudent(
  schoolId: string,
  settings: DigestSettings,
  studentId: string,
  /** Write the digest in this language instead of the parent's (e.g. a test sent to the admin). */
  locale?: Locale
): Promise<{
  digest: ParentDigest;
  parentName: string | null;
  parentCount: number;
  optedOut: boolean;
} | null> {
  const { data: student } = await supabaseAdmin
    .from("profiles")
    .select("id, first_name, last_name, role, school_id")
    .eq("id", studentId)
    .maybeSingle();
  if (!student || (await schoolRoleOf(studentId, schoolId, ["student"])) !== "student") return null;

  const links = must(await supabaseAdmin.from("parent_student_links").select("parent_id").eq("student_id", studentId));
  const parentIds = (links ?? []).map((l) => l.parent_id as string);
  let parent: ParentProfile | null = null;
  let parentCount = 0;
  if (parentIds.length) {
    const { data: ps } = await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email, notification_prefs, role, is_suspended")
      .in("id", parentIds);
    // The same people a send reaches (resolveAudience): a parent here who is
    // working in another school under another role was "no parent linked".
    const [rolesHere, closedOut] = await Promise.all([schoolRolesOf(parentIds, schoolId, ["parent"]), suspendedInSchool(schoolId)]);
    const parents = (ps ?? []).filter((p) => rolesHere.get(p.id as string) === "parent" && p.is_suspended !== true && !closedOut.has(p.id as string)) as (ParentProfile & { role: string })[];
    parentCount = parents.length;
    parent = parents.sort((a, b) => (a.first_name ?? "").localeCompare(b.first_name ?? ""))[0] ?? null;
  }

  const students = new Map<string, { first_name: string | null; last_name: string | null }>();
  students.set(studentId, { first_name: student.first_name ?? null, last_name: student.last_name ?? null });
  let kids = [studentId];
  if (parent) {
    const { data: sib } = await supabaseAdmin.from("parent_student_links").select("student_id").eq("parent_id", parent.id);
    const sibIds = (sib ?? []).map((l) => l.student_id as string).filter((id) => id !== studentId);
    if (sibIds.length) {
      const { data: sp } = await supabaseAdmin.from("profiles").select("id, first_name, last_name, role, school_id").in("id", sibIds);
      const siblingRoles = await schoolRolesOf(sibIds, schoolId, ["student"]);
      for (const p of sp ?? []) {
        if (siblingRoles.get(p.id as string) === "student") {
          students.set(p.id as string, { first_name: p.first_name ?? null, last_name: p.last_name ?? null });
          kids.push(p.id as string);
        }
      }
    }
  }
  kids = Array.from(new Set(kids));
  const key = parent?.id ?? "preview";
  const digests = await buildDigests({
    schoolId,
    settings,
    childrenByParent: new Map([[key, kids]]),
    parentNames: new Map([[key, parent?.first_name ?? ""]]),
    students,
    schoolCourses: await schoolCourses(schoolId),
    locales: locale ? new Map([[key, locale]]) : undefined,
  });
  const digest = digests.get(key)!;
  return {
    digest,
    parentName: parent ? [parent.first_name, parent.last_name].filter(Boolean).join(" ") || "Parent" : null,
    parentCount,
    optedOut: parent ? (parent.notification_prefs as Record<string, unknown> | null)?.digest === false : false,
  };
}

// ─── Running a send ─────────────────────────────────────────────────────────

const EMAIL_DELAY_MS = Math.max(0, Number(process.env.DIGEST_EMAIL_DELAY_MS ?? 250) || 0);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function updateRun(runId: string, fields: Row): Promise<void> {
  const { error } = await supabaseAdmin.from("digest_runs").update(fields).eq("id", runId);
  if (error) logger.warn({ err: error, runId }, "[digest] run update failed");
}

/**
 * What a run needs is read again a little later when the database didn't
 * answer: nobody has been told anything yet, and a scheduled digest that
 * failed isn't sent again until next week.
 */
const RETRY_MS = Math.max(0, Number(process.env.DIGEST_RETRY_MS ?? 20_000) || 0);
async function withRetries<T>(what: () => Promise<T>, tries = 3): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await what();
    } catch (err) {
      if (n >= tries) throw err;
      logger.warn({ err: (err as Error)?.message, try: n }, "[digest] a read failed; trying again");
      await sleep(RETRY_MS * n);
    }
  }
}

const emailKey = (runId: string, parentId: string) => `digest:${runId}:${parentId}`;

/** Who a run that was cut off had reached. */
async function alreadyTold(runId: string): Promise<{ inApp: Set<string>; emails: number }> {
  const inApp = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const rows = must(await supabaseAdmin.from("notifications").select("id, user_id").eq("type", "digest").eq("metadata->>digestRunId", runId).order("id").range(from, from + 999)) ?? [];
    for (const r of rows) inApp.add(r.user_id as string);
    if (rows.length < 1000) break;
  }
  const { count, error } = await supabaseAdmin.from("notification_events").select("key", { count: "exact", head: true }).like("key", `digest:${runId}:%`);
  if (error) throw new Error(error.message);
  return { inApp, emails: count ?? 0 };
}

/**
 * The hourly job: digests that were being sent when the server stopped (a new
 * version, or asleep after "Send now" had answered). The run said "running" for
 * good and the parents further down the list never got theirs.
 */
const STALLED_MS = 30 * 60_000;
export async function resumeCutDigests(now = Date.now()): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("digest_runs")
    .select("id, school_id, trigger")
    .eq("status", "running")
    .gte("started_at", new Date(now - 24 * 3_600_000).toISOString())
    .lte("started_at", new Date(now - STALLED_MS).toISOString())
    .limit(20);
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return 0; // parent-digest.sql not run yet
    throw new Error(error.message);
  }
  let resumed = 0;
  for (const run of data ?? []) {
    const [row, school] = await Promise.all([
      supabaseAdmin.from("school_digest_settings").select("*").eq("school_id", run.school_id as string).maybeSingle().then(must),
      supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", run.school_id as string).maybeSingle().then(must),
    ]);
    // Switched off, or the school closed, since: nobody else is written to.
    if (!row || (run.trigger === "scheduled" && row.enabled === false) || !school || school.is_active === false || school.deleted_at) {
      await updateRun(run.id as string, { status: "failed", finished_at: new Date(now).toISOString() });
      continue;
    }
    if (!(await claimNotificationEvent(`digest_resume:${run.id as string}`, STALLED_MS / 1000))) continue; // another server is on it
    logger.warn({ runId: run.id }, "[digest] a send the server was stopped in is finished now");
    await executeRun(run.id as string, run.school_id as string, mapSettingsRow(row), true);
    resumed++;
  }
  return resumed;
}

/**
 * Delivers one run: resolves the audience, skips parents who turned the
 * digest off, writes every in-app notification, then sends emails one at a
 * time with a small pause so SMTP isn't flooded. Counts land on the
 * digest_runs row as it goes.
 *
 * "not started" when it failed before anybody was sent anything: a scheduled
 * run is then tried again (digestDispatcher).
 *
 * `resume`: a run whose server stopped (resumeCutDigests). Whoever has it
 * already is passed over: the bell by its own rows, the e-mail by its claim.
 */
export async function executeRun(runId: string, schoolId: string, settings: DigestSettings, resume = false): Promise<"sent" | "not started" | "stopped"> {
  let sending = resume;
  try {
    const audience = await withRetries(() => resolveAudience(schoolId, settings));
    const { deliver, optedOut } = partitionByOptOut(Array.from(audience.parents.values()));
    const childrenByParent = new Map<string, string[]>();
    for (const p of deliver) {
      const kids = audience.childrenByParent.get(p.id);
      if (kids?.length) childrenByParent.set(p.id, kids);
    }
    await updateRun(runId, { recipients: childrenByParent.size, skipped_opted_out: optedOut.length });

    const digests = await withRetries(() => buildDigests({
      schoolId,
      settings,
      childrenByParent,
      parentNames: new Map(deliver.map((p) => [p.id, p.first_name ?? ""])),
      students: audience.students,
      schoolCourses: audience.schoolCourses,
    }));

    const told = resume ? await alreadyTold(runId) : { inApp: new Set<string>(), emails: 0 };
    const rows = Array.from(digests.values()).filter((d) => !told.inApp.has(d.parentId)).map((d) => {
      const n = renderDigestInApp(d);
      return {
        user_id: d.parentId,
        type: "digest",
        title: n.title,
        body: n.body,
        link: n.link,
        metadata: { digestRunId: runId, schoolId, studentIds: d.children.map((c) => c.studentId), about: d.children.map((c) => c.studentId) },
        is_read: false,
      };
    });
    let inApp = told.inApp.size;
    sending = true;
    for (let i = 0; i < rows.length; i += 500) {
      const part = rows.slice(i, i + 500);
      const { error } = await supabaseAdmin.from("notifications").insert(part);
      if (error) logger.error({ err: error, runId }, "[digest] notification insert failed");
      else inApp += part.length;
    }
    await updateRun(runId, { in_app_sent: inApp });

    const smtp = isSmtpConfigured();
    let sent = told.emails;
    let failed = 0;
    const profiles = new Map(deliver.map((p) => [p.id, p]));
    for (const d of digests.values()) {
      const p = profiles.get(d.parentId);
      if (!p || !digestChannels(p.notification_prefs as Record<string, unknown>, !!p.email, smtp).email) continue;
      const { subject, html } = renderDigestEmail(d, APP_URL);
      // A long list takes minutes, and the server may stop on the way: who was
      // written to is known one by one, so the rest can be written to later.
      if (!(await claimNotificationEvent(emailKey(runId, d.parentId)))) continue;
      try {
        await sendRenderedEmail(p.email as string, subject, html);
        sent += 1;
      } catch (err) {
        failed += 1;
        logger.warn({ err, runId, parentId: p.id }, "[digest] email failed");
      }
      if ((sent + failed) % 20 === 0) await updateRun(runId, { emails_sent: sent, emails_failed: failed });
      if (EMAIL_DELAY_MS) await sleep(EMAIL_DELAY_MS);
    }
    await updateRun(runId, { emails_sent: sent, emails_failed: failed, status: "completed", finished_at: new Date().toISOString() });
    return "sent";
  } catch (err) {
    logger.error({ err, runId, schoolId }, "[digest] run failed");
    await updateRun(runId, {
      status: "failed",
      error: (err as Error)?.message?.slice(0, 500) ?? "Unknown error",
      finished_at: new Date().toISOString(),
    });
    return sending ? "stopped" : "not started";
  }
}
