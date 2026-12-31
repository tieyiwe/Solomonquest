import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { msg, t, type Locale } from "../i18n";
import { formatDateTimeUtcL, formatNumberL } from "../i18n/format";
import { outsideRequest } from "./dbFailures";
import { logger } from "./logger";
import { must } from "./must";
import { notifyUsers } from "./notifications";
import { onAnswered } from "./onAnswered";
import { controls } from "./platformControls";
import { supabaseAdmin } from "./supabase";
import { schoolRoleOf } from "./tenant";
import { viewerIdOf } from "./viewAs";

/**
 * SOMEBODY OPENS UNUSUALLY MANY PEOPLE'S DATA
 * ===========================================
 * A stolen or misused account reads people one after another, or takes them
 * all in a file. Nothing is refused for it: the school's owner is told, once a
 * day per account; the super admins, when it is platform staff or the owner.
 *
 * What counts is how many DIFFERENT people were in the answers an account got
 * today. Looked at after the answer has left, so nobody waits for it, and
 * whatever goes wrong here is swallowed. Each server keeps its own list in
 * memory and hands over what is new, 20 at a time, to one count in the
 * database (people_reads, daily-limits.sql; no names or ids: a number made
 * from each). Not run yet: nobody is told, nothing else changes.
 *
 * What is usual depends on the role:
 *  - an admin (also platform staff inside a school) opens the lists every
 *    day: they don't count. What counts is a person's own page, and exports;
 *    from half of the school on. Everybody in a file (the yearly export) is
 *    told once in 30 days.
 *  - a teacher: everything counts, on top of the students they teach.
 *  - others in a school: everything counts, from the number that was set.
 *  - the console: everything counts, from five times that number on top of
 *    the longest list opened (a school's page names everybody in it).
 */
interface Seen {
  school: string | null;
  opened: Set<number>;
  exported: Set<number>;
  /** Not handed over yet. */
  newOpened: number[];
  newExported: number[];
  busy: boolean;
  retryAt: number;
  told: boolean;
  /** The most people in one answer today. */
  biggest: number;
}
const FLUSH_FROM = 20;
const MOST_IN_ONE = 5000;
const MOST_NODES = 60_000;
const EXPORT_AGAIN_S = 30 * 86_400;
const LOCALS = "sqExportedPeople";

let day = "";
const seen = new Map<string, Seen>();
const usual = new Map<string, { at: number; n: number }>();
/** Test hook: another server, or this one after a restart. */
(globalThis as { __forgetPeopleWatch?: () => void }).__forgetPeopleWatch = () => { seen.clear(); usual.clear(); };
/** Test hook: called when an answer has been looked at. */
type Watched = { path: string; account: string; school: string | null; kind: "card" | "list" | "export"; people: number };
const report = (w: Watched) => (globalThis as { __peopleWatched?: (w: Watched) => void }).__peopleWatched?.(w);

const numberOf = (id: string): number => crypto.createHash("sha256").update(id.toLowerCase()).digest().readUIntBE(0, 6);

/** A file with these people (their ids) goes out: the routes that answer with a file say so. */
export function peopleExported(res: Response, ids: Iterable<unknown>): void {
  res.locals[LOCALS] = [...new Set([...ids].filter((x): x is string => typeof x === "string" && !!x))].slice(0, 20_000);
}

// Conversations, notices, pickers of names and things made for the public.
const NOT_WATCHED = /^\/(chat|messages|internal-messages|notifications|forum|announcements|help|help-sessions|users\/search|users\/me|me|auth|platform|schools\/(public|search)|transcripts\/verify|certificates\/verify|video|agent|search)(\/|$)/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** A page about one person says so in its address, whatever its answer looks like. */
const ONE_PERSON = /\/(?:students|users|children|applications|transcript|balance)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\/|$)/;

const NAMES = ["first_name", "firstName", "last_name", "lastName", "full_name", "fullName", "studentName", "student_name", "applicant_name", "applicantName", "parentName", "payerName", "date_of_birth", "dateOfBirth"];
const IDS = ["studentId", "student_id", "userId", "user_id", "parentId", "parent_id", "profileId", "applicant_id", "id"];
const text = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The people an answer is about: rows with a name or an e-mail address of somebody. `stopAt`: enough is known. */
export function peopleIn(body: unknown, own: string, stopAt = Number.POSITIVE_INFINITY): Set<string> {
  const found = new Set<string>();
  const todo: [unknown, string | null][] = [[body, null]];
  let nodes = 0;
  while (todo.length && nodes++ < MOST_NODES && found.size < MOST_IN_ONE && found.size < stopAt) {
    const [v, above] = todo.pop()!;
    if (!v || typeof v !== "object") continue;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i] === "object") todo.push([v[i], above]);
      continue;
    }
    const o = v as Record<string, unknown>;
    const idKey = IDS.find((k) => text(o[k]));
    const id = idKey ? (o[idKey] as string) : null;
    // A school or a program has a name and an address too; a person has a role or a name of their own.
    if (NAMES.some((k) => text(o[k])) || (text(o.email) && ("role" in o || NAMES.some((k) => k in o)))) {
      const who = id ?? above ?? (text(o.email) ? o.email : String(NAMES.map((k) => o[k] ?? "").join(" ")));
      if (who !== own) found.add(who);
    }
    const down = idKey && idKey !== "id" ? id : above;
    for (const x of Object.values(o)) if (x && typeof x === "object") todo.push([x, down]);
  }
  return found;
}

/** Every answer of the API passes here (app.ts). */
export function watchPeople(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== "GET" || NOT_WATCHED.test(req.path.toLowerCase())) return next();
  let body: unknown;
  const json = res.json.bind(res);
  res.json = (b: unknown) => {
    body = b;
    return json(b);
  };
  onAnswered(res, () => {
    if (res.statusCode >= 300 || !(req as AuthenticatedRequest).userId) return;
    const exported = res.locals[LOCALS] as string[] | undefined;
    if (!exported?.length && (!body || typeof body !== "object")) return;
    setImmediate(() => {
      outsideRequest(() => look(req as AuthenticatedRequest, body, exported)).catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "[people] not counted"));
    });
  });
  next();
}

const isStaff = (role: string | undefined) => role === "super_admin" || role === "platform_supervisor";

async function look(req: AuthenticatedRequest, body: unknown, exported: string[] | undefined): Promise<void> {
  const inSchool = !!(req.viewSession || req.assistSession);
  const console_ = !inSchool && !req.helpSession && isStaff(req.userRole);
  const school = console_ ? null : req.schoolId ?? null;
  if (!console_ && !school) return;
  // Whoever is looking through somebody else's eyes (View as, Test Mode, a help session) is an admin or a helper: for them a list is a list.
  const listsAreUsual = !console_ && (inSchool || req.userRole === "admin" || isStaff(req.userRole) || !!req.viewAs || !!req.helpSession);
  let people: Set<string>;
  let kind: Watched["kind"];
  if (exported?.length) {
    people = new Set(exported);
    kind = "export";
  } else {
    const path = req.originalUrl.split("?")[0].toLowerCase();
    const one = path.match(ONE_PERSON)?.[1];
    const inPath = new Set(path.match(UUID) ?? []);
    const all = one ? new Set([one]) : peopleIn(body, req.userId!, listsAreUsual && !inPath.size ? 3 : undefined);
    const card = one ? [one] : [...all].filter((id) => inPath.has(id.toLowerCase()));
    kind = card.length || all.size <= 2 ? "card" : "list";
    people = card.length ? new Set(card) : all;
  }
  if (!people.size) return;
  // The person at the keyboard, not the one whose account is open.
  const account = req.helpSession ? req.helpSession.helperId : req.viewAs ? (await viewerIdOf(req)) ?? req.userId! : req.userId!;
  people.delete(account);
  people.delete(req.userId!);
  report({ path: req.path, account, school, kind, people: people.size });
  if (kind === "list" && listsAreUsual) return;
  if (!people.size) return;
  await note(account, school, [...people], kind === "export");
}

async function note(account: string, school: string | null, people: string[], isExport: boolean): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day || seen.size > 20_000) {
    seen.clear();
    day = today;
  }
  const key = `${account}:${school ?? "console"}`;
  let s = seen.get(key);
  if (!s) seen.set(key, (s = { school, opened: new Set(), exported: new Set(), newOpened: [], newExported: [], busy: false, retryAt: 0, told: false, biggest: 0 }));
  if (s.told) return;
  if (!isExport) s.biggest = Math.max(s.biggest, people.length);
  const [have, fresh] = isExport ? [s.exported, s.newExported] : [s.opened, s.newOpened];
  for (const p of people) {
    const n = numberOf(p);
    if (have.has(n) || have.size >= 20_000) continue;
    have.add(n);
    fresh.push(n);
  }
  await handOver(account, s, today);
}

async function handOver(account: string, s: Seen, today: string): Promise<void> {
  if (s.busy || Date.now() < s.retryAt) return;
  s.busy = true;
  try {
    while (!s.told && (s.newExported.length > 0 || s.newOpened.length >= FLUSH_FROM)) {
      const isExport = s.newExported.length > 0;
      const list = isExport ? s.newExported : s.newOpened;
      const some = list.splice(0, MOST_IN_ONE);
      const { data, error } = await supabaseAdmin.rpc("sq_note_people", { p_account: account, p_school: s.school, p_people: some, p_export: isExport });
      if (error) {
        list.unshift(...some);
        s.retryAt = Date.now() + 60_000;
        logger.warn({ err: error.message }, "[people] could not count; tried again in a minute");
        return;
      }
      const n = data as { opened?: number; all?: number } | null;
      await judge(account, s, today, Number(n?.opened ?? 0), Number(n?.all ?? 0));
    }
  } finally {
    s.busy = false;
  }
}

async function remembered(key: string, ask: () => Promise<number>): Promise<number> {
  const hit = usual.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.n;
  const n = await ask();
  if (usual.size > 5000) usual.clear();
  usual.set(key, { at: Date.now(), n });
  return n;
}

async function counted(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

async function studentsTaught(account: string, school: string): Promise<number> {
  const courses = must(await supabaseAdmin.from("courses").select("id").eq("teacher_id", account).eq("school_id", school).limit(1000)) ?? [];
  const ids = courses.map((c) => c.id as string);
  const students = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    for (let from = 0; from < 10_000; from += 1000) {
      const rows = must(await supabaseAdmin.from("course_enrollments").select("student_id").in("course_id", ids.slice(i, i + 100)).order("student_id").order("course_id").range(from, from + 999)) ?? [];
      for (const r of rows) students.add(r.student_id as string);
      if (rows.length < 1000) break;
    }
  }
  return students.size;
}

async function judge(account: string, s: Seen, today: string, opened: number, all: number): Promise<void> {
  const base = (await controls()).peopleAlertFrom;
  if (!base || all < base) return;
  const profile = must(await supabaseAdmin.from("profiles").select("id, role, first_name, last_name, email").eq("id", account).maybeSingle());
  if (!profile) return;
  const staff = isStaff(profile.role as string);
  let from = base;
  let onlyExports = false;
  let role: string = profile.role as string;
  if (!s.school) {
    from = base * 5 + s.biggest;
  } else {
    // By the highest role they hold: what was opened in one is still counted
    // after they switched to another (an admin who also studies isn't a student
    // who read forty people).
    if (!staff) role = (await schoolRoleOf(account, s.school)) ?? role;
    if (staff || role === "admin") {
      const school = s.school;
      from = Math.max(base, Math.ceil((await remembered(`school:${school}`, () => counted(supabaseAdmin.from("school_memberships").select("user_id", { count: "exact", head: true }).eq("school_id", school)))) / 2));
      onlyExports = opened < from;
    } else if (role === "teacher") {
      const school = s.school;
      from = base + (await remembered(`taught:${account}:${school}`, () => studentsTaught(account, school)));
    }
  }
  if (all < from) return;
  const key = `many_people:${account}:${s.school ?? "console"}${onlyExports ? ":export" : `:${today}`}`;
  const { data: first, error } = await supabaseAdmin.rpc("claim_notification_event", { p_key: key, p_window_seconds: onlyExports ? EXPORT_AGAIN_S : null });
  if (error) {
    s.retryAt = Date.now() + 60_000;
    throw new Error(error.message);
  }
  // Said already, by this or another server. After an export, pages opened one by one still count.
  if (!onlyExports) s.told = true;
  if (first !== true) return;
  try {
    await tell({ account, name: [profile.first_name, profile.last_name].filter(Boolean).join(" ") || (profile.email as string) || "—", role, staff, school: s.school, count: all, today });
  } catch (err) {
    // Nobody was told: said again with the next person who is opened.
    s.told = false;
    s.retryAt = Date.now() + 60_000;
    await supabaseAdmin.from("notification_events").delete().eq("key", key);
    throw err;
  }
}

async function tell(a: { account: string; name: string; role: string; staff: boolean; school: string | null; count: number; today: string }): Promise<void> {
  const school = a.school ? must(await supabaseAdmin.from("schools").select("name, owner_id").eq("id", a.school).maybeSingle()) : null;
  const owner = (school?.owner_id as string | null | undefined) ?? null;
  const toOwner = !!owner && owner !== a.account && !a.staff;
  // The account's own super admin is told too: if it wasn't them, they are the first to know.
  const userIds = toOwner ? [owner] : (must(await supabaseAdmin.from("profiles").select("id").eq("role", "super_admin")) ?? []).map((p) => p.id as string);
  if (!userIds.length) return;
  const at = new Date().toISOString();
  const place = (school?.name as string | undefined) ?? null;
  const words = (l: Locale) => ({ name: a.name, role: t(l, `notifications.many_people.role.${["admin", "teacher", "staff", "student", "parent", "super_admin", "platform_supervisor"].includes(a.role) ? a.role : "staff"}`), count: formatNumberL(a.count, l), time: formatDateTimeUtcL(at, l), school: place ?? "" });
  await notifyUsers({
    userIds,
    type: "many_people_opened",
    category: "platform",
    transactional: true,
    title: msg("notifications.many_people.title", { name: a.name }),
    body: (l) => t(l, `notifications.many_people.${place ? "body_school" : "body_console"}`, words(l)) + " " + t(l, `notifications.many_people.${toOwner ? "todo_owner" : "todo_platform"}`, words(l)),
    link: toOwner ? "/dashboard/admin/users" : "/super_admin?section=audit-log",
    schoolId: toOwner ? a.school : null,
    metadata: { accountId: a.account, people: a.count, schoolId: a.school, day: a.today },
    orThrow: true,
  });
}
