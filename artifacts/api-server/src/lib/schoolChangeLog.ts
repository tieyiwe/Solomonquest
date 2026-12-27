import type { Request, Response } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { onAnswered } from "./onAnswered";

/**
 * What a school's admins and staff did, for a super admin in School assist
 * (school-live-view.sql, routes/assist-live.ts).
 *
 * The audit log only has the actions a route chose to log (roles, payments,
 * deletions…). This records every change they send, and also the ones that
 * did NOT go through, with the message they were shown: that is what tells
 * a helper where they got stuck. Written from middlewares/auth.ts when the
 * answer is sent; it never delays or fails the request.
 *
 * Kept out on purpose: the values typed (only the names of the fields, and
 * the title or name of the thing itself), and everything private or without
 * meaning for the school (QUIET below).
 */

export type ChangeVia = "school" | "assist";
export const RECORDED_ROLES = new Set(["admin", "staff"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Private (chats, messages, notes, the person's own account), or not a change to the school.
const QUIET =
  /^\/(chat|messages|notes|me|users\/me|notifications|activity-log|agent\/chat|super-admin|admin\/impersonate|video\/chat-calls|convert|guest-[a-z]+|invitations\/accept|zelle\/reports|tuition-payments|school-requests|internal)(\/|$)|\/(preview|validate|download|watch-progress|dashboard-link|react)$|^\/transcripts\/verify$|^\/attendance\/checkin$|^\/schools\/[^/]+\/transfer-code(\/|$)/;

/** A path fit to store: known-looking words and ids only (never a token, a code or a name). */
export function cleanPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.length > 400) return null;
  const parts = raw.split(/[?#]/)[0].split("/").filter(Boolean).slice(0, 10);
  return "/" + parts.map((p) => (UUID_RE.test(p) ? p.toLowerCase() : /^[a-z]+([-_][a-z0-9]+)*$/i.test(p) && p.length <= 32 ? p.toLowerCase() : "…")).join("/");
}

/** The app page the browser sent the request from (its Referer), or null. */
function pageOf(req: Request): string | null {
  const ref = req.headers.referer;
  if (!ref) return null;
  try {
    return cleanPath(new URL(ref).pathname);
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

let unavailableUntil = 0;

/** Watches one request's answer and records it. Call once, before the route runs. */
export function watchSchoolChange(req: Request, res: Response, who: { userId: string; schoolId: string; role: string; via: ChangeVia; helpSession?: string; viewAs?: string | null }): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const path = cleanPath((req.originalUrl || req.url || "").split("?")[0].replace(/^\/api(?=\/|$)/i, ""));
  if (!path || QUIET.test(path)) return;

  let error: string | null = null;
  let createdId: string | null = null;
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    if (isRecord(body)) {
      if (res.statusCode >= 400) error = text(body.error, 300) ?? text(body.message, 300);
      else if (typeof body.id === "string" && UUID_RE.test(body.id)) createdId = body.id;
    }
    return json(body);
  };

  onAnswered(res, () => {
    if (Date.now() < unavailableUntil) return;
    const body = isRecord(req.body) ? req.body : {};
    const lists = Object.entries(body).filter(([k, v]) => /ids$/i.test(k) && Array.isArray(v)) as [string, unknown[]][];
    const row = {
      school_id: who.schoolId,
      user_id: who.userId,
      role: who.role,
      via: who.via,
      method,
      path,
      status: res.statusCode,
      target_id: path.split("/").find((p) => UUID_RE.test(p) && p !== who.schoolId) ?? (method === "POST" ? createdId : null),
      item_name: text(body.title, 120) ?? text(body.name, 120),
      fields: Object.keys(body).filter((k) => /^[a-z][a-z0-9_]{0,40}$/i.test(k) && !/^school_?id$/i.test(k)).slice(0, 20),
      item_count: lists.length ? Math.max(...lists.map(([, v]) => v.length)) : null,
      error,
      page: pageOf(req),
      // Made by a helper in this person's account (help-sessions-safety.sql).
      ...(who.helpSession ? { help_session: who.helpSession } : {}),
      // Made during "View as" this person (view-as-standing.sql).
      ...(who.viewAs ? { view_as: who.viewAs } : {}),
    };
    const insert = async () => {
      const first = await supabaseAdmin.from("school_change_log").insert(row);
      // view-as-standing.sql hasn't been run: without the mark, as before.
      if (!first.error || !("view_as" in row) || (first.error.code !== "PGRST204" && first.error.code !== "42703")) return first;
      const { view_as: _v, ...rest } = row;
      return supabaseAdmin.from("school_change_log").insert(rest);
    };
    void insert()
      .then(({ error: err }) => {
        if (!err) return;
        // Most likely school-live-view.sql hasn't run yet: ask again in a minute.
        if (err.code === "42P01" || err.code === "PGRST205") unavailableUntil = Date.now() + 60_000;
        logger.warn({ err: err.message }, "[changes] not recorded");
      })
      .catch(() => undefined);
  });
}

/** Remembers the page someone is on in a school. Never throws. */
export async function recordPresence(userId: string, schoolId: string, via: ChangeVia, rawPage: unknown): Promise<void> {
  const page = cleanPath(typeof rawPage === "string" ? rawPage : null);
  try {
    await supabaseAdmin
      .from("school_presence")
      .upsert({ user_id: userId, school_id: schoolId, via, page, seen_at: new Date().toISOString() }, { onConflict: "user_id,school_id" });
  } catch {
    /* school-live-view.sql not run yet, or a hiccup: the page just isn't shown */
  }
}

// ─── What a stored row was about (worked out when read, so better wording applies to old rows too) ───

const AREAS: [RegExp, string][] = [
  [/^\/(bulk\/)?invitations/, "invitations"],
  [/^\/bulk-import/, "import"],
  [/^\/(admissions|applications|bulk\/applications)|\/application-form/, "admissions"],
  [/^\/giving/, "giving"],
  [/^\/(accounting|tuition|tuition-plans)(\/|$)|\/stripe\//, "money"],
  [/^\/(assignments|bulk\/assignments)|^\/courses\/[^/]+\/assignments/, "assignments"],
  [/^\/(quizzes|question-banks)/, "quizzes"],
  [/^\/(submissions|bulk\/submissions|prior-grades|transcripts)|\/prior-grades$/, "grades"],
  [/^\/(modules|module-items|lessons)|^\/courses\/[^/]+\/modules/, "lessons"],
  [/^\/courses\/[^/]+\/attendance|^\/attendance/, "attendance"],
  [/^\/school-resources|^\/courses\/[^/]+\/resources/, "resources"],
  [/^\/(courses|bulk\/courses|standalone-enrollments)/, "courses"],
  [/^\/programs/, "programs"],
  [/^\/terms/, "terms"],
  [/^\/certificates/, "certificates"],
  [/^\/announcements/, "announcements"],
  [/^\/forum/, "forum"],
  [/^\/(reminders|parent-digest)/, "reminders"],
  [/^\/video/, "video"],
  [/^\/agent/, "assistant"],
  [/\/branding$/, "branding"],
  [/\/custom-domain(\/|$)/, "domain"],
  [/\/(ownership-transfer|request-deletion)(\/|$)|^\/ownership-transfers/, "school"],
  [/^\/(schools|permissions|at-risk)/, "settings"],
  [/^\/(users|bulk\/users)/, "people"],
];

const ENDINGS: Record<string, string> = {
  archive: "archived", restore: "restored", publish: "published", revoke: "revoked", void: "voided",
  confirm: "confirmed", reject: "rejected", reopen: "reopened", cancel: "cancelled", delete: "deleted",
  send: "sent", "send-now": "sent", test: "sent", "test-email": "sent", email: "sent", "resend-congratulations": "sent",
  role: "role", "reset-password": "password", enroll: "enrolled", "enroll-student": "enrolled",
  commit: "imported", "import-quiz": "imported", grade: "graded", status: "status", order: "reordered", release: "released",
};

export function describeChange(method: string, path: string): { area: string; verb: string } {
  const area = AREAS.find(([rx]) => rx.test(path))?.[1] ?? "other";
  const last = path.split("/").pop() ?? "";
  const bulkAssign = /^\/bulk\/users\/(course|program)$/.test(path);
  const verb = bulkAssign ? "enrolled" : method === "DELETE" ? "deleted" : ENDINGS[last] ?? (method === "POST" && !/^\/(bulk|agent)\/|\/(verify|connect|draws|bank-questions|update|account-link|fee-received|waive-fee|received|waive|remind|sent|retry)$/.test(path) ? "added" : "changed");
  return { area, verb };
}

/** Which table holds the name of the thing a path points at. */
export function targetKind(path: string): "program" | "course" | "person" | "assignment" | "quiz" | "announcement" | "term" | "application" | null {
  const first = /^\/(accounting\/students|admissions\/programs|bulk\/assignments|[a-z-]+)(\/|$)/.exec(path)?.[1];
  switch (first) {
    case "programs": case "admissions/programs": return "program";
    case "courses": return "course";
    case "users": case "students": case "accounting/students": return "person";
    case "assignments": case "bulk/assignments": return "assignment";
    case "quizzes": return "quiz";
    case "announcements": return "announcement";
    case "terms": return "term";
    case "applications": return "application";
    default: return null;
  }
}
