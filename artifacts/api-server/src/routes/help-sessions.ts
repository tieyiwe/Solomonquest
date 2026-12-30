import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { notifyUsers } from "../lib/notifications";
import { msg } from "../i18n";
import { schoolRoleOf, type SchoolRole, roleInUse } from "../lib/tenant";
import { suspendedInSchool } from "../lib/memberSuspensions";
import { ONLINE_WINDOW_MS } from "../lib/userActivity";
import { describeChange } from "../lib/schoolChangeLog";
import { viewedBy } from "../lib/viewAs";
import { ALWAYS_ASK, HELP_AREAS, type HelpArea, type HelpRule } from "../lib/helpAreas";
import {
  CODE_TTL_MS, endHelp, HELP_CATEGORIES, MAX_SHOT, MAX_SHOTS, SHOT_TTL_MS, hashCode, HELP_COLS, HELPED_PRESENT_MS, helpSettings, HelpNotSetUp, newCode, newToken, REQUEST_TTL_MS, mayHelp, readParcel, screenShown, teachersOf, throwIf, whyOver,
  type HelpRow, type HelpSettings,
} from "../lib/helpSessions";

/**
 * Help sessions (lib/helpSessions.ts). Everything here is done by each
 * person with their own account: a request from a helper's tab
 * (X-Help-Session) is refused before it gets here (lib/helpAreas.ts, NEVER).
 */
const router: IRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Requests one person may send in an hour, and to the same person. */
const PER_HOUR = 10;
const PER_PERSON_PER_HOUR = 3;
/** How often one area may be asked about in a session. */
const ASKS_PER_AREA = 3;
const MAX_FRAME = 1_500_000;

type Handler = (req: AuthenticatedRequest, res: Response, me: { id: string; role: SchoolRole; schoolId: string }) => Promise<void>;
const say = (res: Response, status: number, code: string, error: string) => void res.status(status).json({ error, code });

/** A platform supervisor in "View school": the help log and rules are the school's and the super admin's. */
const supervisorHere = (req: AuthenticatedRequest) => !!req.viewSession && req.viewSession.realRole !== "super_admin";

/** Someone who opened this account with View as or Test Mode: only its owner may ask, accept, enter, answer or stop. */
const VIEW_AS = "You are viewing this account as someone else. Only its owner can use help sessions.";

/** Members of a school only, with their own account. */
/** `visitors`: also a super admin inside the school (viewing or assisting), who works as its admin. `viewers`: a View as session may read it. */
function member(handler: Handler, visitors = false, viewers = false) {
  return async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    if ((!visitors && (req.viewSession || req.assistSession)) || supervisorHere(req) || req.helpSession || !req.userId || !req.schoolId || !["admin", "teacher", "staff", "student", "parent"].includes(req.userRole ?? "")) {
      say(res, 403, "help_not_here", "Help sessions are for the people of a school.");
      return;
    }
    try {
      const viewer = viewers ? null : await viewedBy(req).catch((err) => throwIf(err as { code?: string }));
      if (viewer && !(visitors && viewer === "super_admin")) return say(res, 403, "help_view_as", VIEW_AS);
      await handler(req, res, { id: req.userId, role: req.userRole as SchoolRole, schoolId: req.schoolId });
    } catch (err) {
      if (err instanceof HelpNotSetUp) return say(res, 503, "setup_missing", "Help sessions need help-sessions.sql and help-sessions-safety.sql to be run in the Supabase SQL editor.");
      logger.error({ err: (err as Error)?.message ?? String(err) }, "[help] failed");
      res.status(500).json({ error: "Something went wrong. Nothing was changed." });
    }
  };
}

interface Person { id: string; name: string; role: SchoolRole; isOwner: boolean; avatarUrl: string | null; online: boolean }

async function peopleById(ids: string[], schoolId: string): Promise<Map<string, Person>> {
  const out = new Map<string, Person>();
  if (!ids.length) return out;
  const [{ data, error }, { data: ms, error: e2 }, { data: school }] = await Promise.all([
    supabaseAdmin.from("profiles").select("id, first_name, last_name, email, avatar_url, online_at").in("id", ids),
    supabaseAdmin.from("school_memberships").select("user_id, role").eq("school_id", schoolId).in("user_id", ids),
    supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle(),
  ]);
  throwIf(error);
  throwIf(e2);
  const roles = new Map((ms ?? []).map((m) => [m.user_id as string, m.role as SchoolRole]));
  for (const p of data ?? []) {
    const id = p.id as string;
    out.set(id, {
      id,
      name: [p.first_name, p.last_name].filter(Boolean).join(" ") || "—",
      role: roles.get(id) ?? "student",
      isOwner: school?.owner_id === id,
      avatarUrl: (p.avatar_url as string | null) ?? null,
      online: !!p.online_at && Date.now() - Date.parse(p.online_at as string) < ONLINE_WINDOW_MS,
    });
  }
  return out;
}

/** Whom this person may ask for help (or, `offer`, offer it to), with their school's settings. */
async function candidates(me: { id: string; role: SchoolRole; schoolId: string }, kind: "request" | "offer", s: HelpSettings): Promise<string[]> {
  if (!s.enabled || (kind === "offer" && (me.role !== "admin" || !s.adminsOffer))) return [];
  const { data, error } = await supabaseAdmin.from("school_memberships").select("user_id").eq("school_id", me.schoolId).eq("role", "admin").neq("user_id", me.id).limit(200);
  throwIf(error);
  const ids = new Set((data ?? []).map((r) => r.user_id as string));
  if (kind === "request" && s.teachersHelp && (me.role === "student" || me.role === "parent")) {
    for (const t of await teachersOf(me.id, me.role, me.schoolId)) if ((await roleInUse(t, me.schoolId)) === "teacher") ids.add(t);
  }
  const out = await suspendedInSchool(me.schoolId);
  return [...ids].filter((id) => id !== me.id && !out.has(id));
}

const mayAct = (row: HelpRow, id: string) => row.helped_id === id || row.helper_id === id;
/** The session, for one of its two people; anyone else gets "not found". */
async function mine(req: AuthenticatedRequest, res: Response, me: { id: string; schoolId: string }): Promise<HelpRow | null> {
  const id = String(req.params.id ?? "");
  if (UUID_RE.test(id)) {
    const { data, error } = await supabaseAdmin.from("help_sessions").select(HELP_COLS).eq("id", id).eq("school_id", me.schoolId).maybeSingle();
    throwIf(error);
    const row = data as unknown as HelpRow | null;
    if (row && mayAct(row, me.id)) return row;
  }
  say(res, 404, "help_not_found", "This help session doesn't exist.");
  return null;
}

/** Ends an open session whose time is up or whose people changed; returns it as it is now. */
async function settle(row: HelpRow, fresh = true): Promise<HelpRow> {
  if (row.status === "ended") return row;
  const state = await whyOver(row, fresh);
  if (state.reason === null) return row;
  await endHelp(row, state.reason, null);
  return { ...row, status: "ended", ended_reason: state.reason, ended_at: new Date().toISOString() };
}

/** Closes what is over among the open sessions of the two people of `row`, in any school. True when something was closed. */
async function clearOver(row: HelpRow): Promise<boolean> {
  const both = `(${row.helped_id},${row.helper_id})`;
  const { data, error } = await supabaseAdmin.from("help_sessions").select(HELP_COLS).in("status", ["accepted", "active"]).or(`helped_id.in.${both},helper_id.in.${both}`);
  throwIf(error);
  const now = await Promise.all(((data ?? []) as unknown as HelpRow[]).map((r) => settle(r)));
  return now.some((r) => r.status === "ended");
}

function view(row: HelpRow, meId: string, people: Map<string, Person>, shots = 0) {
  const other = row.helped_id === meId ? row.helper_id : row.helped_id;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    iAmHelped: row.helped_id === meId,
    startedByMe: (row.kind === "request") === (row.helped_id === meId),
    category: row.category,
    topic: row.topic,
    shots,
    other: people.get(other) ?? null,
    createdAt: row.created_at,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    endedAt: row.ended_at,
    endedReason: row.ended_reason,
    outcome: row.outcome,
    // The person who was helped has the last word.
    mayMark: !!row.started_at && (row.helped_id === meId || row.outcome_by !== row.helped_id),
  };
}

const tell = (userId: string, me: { id: string; schoolId: string }, type: string, vars: Record<string, string>, key: string) =>
  void notifyUsers({
    userIds: [userId],
    type,
    category: "platform",
    transactional: true,
    email: false,
    title: msg(`notifications.${type}.title`, vars),
    body: msg(`notifications.${type}.body`, vars),
    link: "/help-sessions",
    schoolId: me.schoolId,
    about: [me.id],
    membersOnly: true,
    dedupeKey: key,
  }).catch((err) => logger.warn({ err: (err as Error)?.message }, "[help] not notified"));

const audit = (row: HelpRow, action: string, by: string, extra: Record<string, unknown> = {}) =>
  void logPlatformAction({ action, performedBy: by, targetType: "user", targetId: row.helped_id, schoolId: row.school_id, metadata: { session_id: row.id, helper_id: row.helper_id, helped_id: row.helped_id, ...extra } });

/** What a picture starts with, whatever it claims to be. */
function mimeOf(body: string): string | null {
  const b = Buffer.from(body.slice(0, 24), "base64");
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}
/** The screenshots of a new request (base64), or null when something in there isn't one. */
function readShots(raw: unknown): { mime: string; body: string }[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_SHOTS) return null;
  const out: { mime: string; body: string }[] = [];
  for (const body of raw as unknown[]) {
    if (typeof body !== "string" || body.length > MAX_SHOT || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
    const mime = mimeOf(body);
    if (!mime) return null;
    out.push({ mime, body });
  }
  return out;
}

// ─── The page ────────────────────────────────────────────────────────────────

router.get("/help/sessions", requireAuth, member(async (req, res, me) => {
  // Seen through View as: the page says why it is empty, and nothing of the person's requests is shown.
  const viewAs = await viewedBy(req).catch((err) => throwIf(err as { code?: string }));
  if (viewAs) {
    res.json({ enabled: true, viewAs, canOffer: false, areas: {}, sessions: [] });
    return;
  }
  const { data, error } = await supabaseAdmin
    .from("help_sessions")
    .select(HELP_COLS)
    .eq("school_id", me.schoolId)
    .or(`helped_id.eq.${me.id},helper_id.eq.${me.id}`)
    .order("created_at", { ascending: false })
    .limit(20);
  throwIf(error);
  const rows = await Promise.all(((data ?? []) as unknown as HelpRow[]).map((r) => settle(r)));
  const [people, { data: shots, error: e2 }] = await Promise.all([
    peopleById([...new Set(rows.flatMap((r) => [r.helped_id, r.helper_id]))], me.schoolId),
    supabaseAdmin.from("help_shots").select("session_id").in("session_id", rows.map((r) => r.id)).gt("created_at", new Date(Date.now() - SHOT_TTL_MS).toISOString()),
  ]);
  throwIf(e2);
  const shotsOf = (id: string) => (shots ?? []).filter((x) => x.session_id === id).length;
  const s = await helpSettings(me.schoolId);
  res.json({ enabled: s.enabled, canOffer: me.role === "admin" && s.adminsOffer, areas: s.areas, sessions: rows.map((r) => view(r, me.id, people, shotsOf(r.id))) });
}, false, true));

router.get("/help/people", requireAuth, member(async (req, res, me) => {
  const kind = req.query.kind === "offer" ? "offer" : "request";
  const people = await peopleById(await candidates(me, kind, await helpSettings(me.schoolId)), me.schoolId);
  res.json([...people.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)));
}));

router.post("/help/sessions", requireAuth, member(async (req, res, me) => {
  const b = (req.body ?? {}) as { kind?: unknown; personId?: unknown; topic?: unknown; category?: unknown; shots?: unknown };
  const kind = b.kind === "offer" ? "offer" : b.kind === "request" ? "request" : null;
  const personId = typeof b.personId === "string" ? b.personId.toLowerCase() : "";
  const topic = typeof b.topic === "string" ? b.topic.trim() : "";
  if (!kind || !UUID_RE.test(personId) || topic.length > 300) return say(res, 400, "bad_request", "Choose a person, and keep the note under 300 characters.");
  const category = typeof b.category === "string" && HELP_CATEGORIES.includes(b.category) ? b.category : null;
  if (kind === "request" && (!category || !topic)) return say(res, 400, "help_describe", "Choose what it's about and describe it in a few words.");
  const shots = readShots(b.shots);
  if (!shots || (shots.length && kind !== "request")) return say(res, 400, "help_shots", "Attach up to 3 pictures (JPEG, PNG or WebP).");
  const s = await helpSettings(me.schoolId);
  if (!s.enabled) return say(res, 403, "help_off", "Help sessions are switched off in this school.");
  if (!(await candidates(me, kind, s)).includes(personId)) return say(res, 403, "help_not_allowed", "You can't have a help session with this person.");
  const [helpedId, helperId] = kind === "request" ? [me.id, personId] : [personId, me.id];
  const may = await mayHelp(helperId, helpedId, me.schoolId, s);
  if (!may) return say(res, 403, "help_not_allowed", "You can't have a help session with this person.");
  const { data: recent, error } = await supabaseAdmin
    .from("help_sessions")
    .select("id, helped_id, helper_id, status, expires_at")
    .eq(kind === "request" ? "helped_id" : "helper_id", me.id)
    .eq("kind", kind)
    .gte("created_at", new Date(Date.now() - 3_600_000).toISOString());
  throwIf(error);
  const list = (recent ?? []) as { id: string; helped_id: string; helper_id: string; status: string; expires_at: string }[];
  const same = list.filter((r) => (kind === "request" ? r.helper_id : r.helped_id) === personId);
  if (same.some((r) => r.status !== "ended" && Date.parse(r.expires_at) > Date.now())) return say(res, 409, "already_open", "You already have an open request with this person.");
  if (list.length >= PER_HOUR || same.length >= PER_PERSON_PER_HOUR) return say(res, 429, "too_many", "That's a lot of requests. Try again in an hour.");
  const named = await peopleById([me.id, personId], me.schoolId);
  const { data: row, error: e2 } = await supabaseAdmin
    .from("help_sessions")
    .insert({ school_id: me.schoolId, helped_name: named.get(helpedId)?.name ?? "", helper_name: named.get(helperId)?.name ?? "", helped_id: helpedId, helper_id: helperId, helped_role: may.helpedRole, helper_role: may.helperRole, kind, category, topic: topic || null, expires_at: new Date(Date.now() + REQUEST_TTL_MS).toISOString() })
    .select(HELP_COLS)
    .single();
  throwIf(e2);
  const h = row as unknown as HelpRow;
  if (shots.length) {
    const { error: e3 } = await supabaseAdmin.from("help_shots").insert(shots.map((x) => ({ session_id: h.id, ...x })));
    if (e3) {
      // All of it or nothing: a request without the picture it speaks of helps nobody.
      await supabaseAdmin.from("help_sessions").delete().eq("id", h.id);
      throwIf(e3);
    }
  }
  const people = await peopleById([h.helped_id, h.helper_id], me.schoolId);
  tell(personId, me, kind === "request" ? "help_requested" : "help_offered", { name: people.get(me.id)?.name ?? "" }, `help:${h.id}`);
  audit(h, kind === "request" ? "help_requested" : "help_offered", me.id);
  res.status(201).json(view(h, me.id, people, shots.length));
}));

/** The screenshots of a request, for the two people in it. */
router.get("/help/sessions/:id/shots", requireAuth, member(async (req, res, me) => {
  const row = await mine(req, res, me);
  if (!row) return;
  const { data, error } = await supabaseAdmin.from("help_shots").select("id, mime, body").eq("session_id", row.id).gt("created_at", new Date(Date.now() - SHOT_TTL_MS).toISOString()).order("id");
  throwIf(error);
  res.setHeader("Cache-Control", "no-store");
  res.json(data ?? []);
}));

/** Solved, or still to be sorted out: marked by either, and the person who was helped has the last word. */
router.post("/help/sessions/:id/outcome", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  const outcome = (req.body as { outcome?: unknown } | undefined)?.outcome;
  if (outcome !== "solved" && outcome !== "pending") return say(res, 400, "bad_request", "Say solved or pending.");
  row = await settle(row);
  if (!row.started_at || row.status !== "ended") return say(res, 409, "help_not_done", "You can mark it once the session is over.");
  let q = supabaseAdmin.from("help_sessions").update({ outcome, outcome_by: me.id, outcome_at: new Date().toISOString() }).eq("id", row.id);
  if (me.id !== row.helped_id) q = q.or(`outcome_by.is.null,outcome_by.neq.${row.helped_id}`);
  const { data, error } = await q.select("id, outcome_by");
  throwIf(error);
  if (!data?.length) return say(res, 409, "help_answered", "The person you helped has already answered.");
  audit(row, outcome === "solved" ? "help_solved" : "help_still_open", me.id);
  if (row.outcome !== outcome) {
    const people = await peopleById([me.id], me.schoolId);
    tell(me.id === row.helped_id ? row.helper_id : row.helped_id, me, outcome === "solved" ? "help_solved" : "help_still_open", { name: people.get(me.id)?.name ?? "" }, `help-${outcome}:${row.id}:${me.id}`);
  }
  res.json({ outcome });
}));

/** The one who was asked accepts. */
router.post("/help/sessions/:id/accept", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  const asked = row.kind === "request" ? row.helper_id : row.helped_id;
  if (asked !== me.id) return say(res, 403, "help_not_yours", "Only the person who was asked can accept.");
  row = await settle(row);
  if (row.status !== "pending") return say(res, 409, "help_over", "This request is no longer open.");
  const id = row.id;
  const accept = () =>
    supabaseAdmin
      .from("help_sessions")
      .update({ status: "accepted", accepted_at: new Date().toISOString(), expires_at: new Date(Date.now() + REQUEST_TTL_MS).toISOString() })
      .eq("id", id)
      .eq("status", "pending")
      .select(HELP_COLS)
      .maybeSingle();
  let { data, error } = await accept();
  // The session in the way may be over without anyone having looked: its time
  // is up, or its person works in another school now (where they can't reach it).
  if (error?.code === "23505" && (await clearOver(row))) ({ data, error } = await accept());
  // One open session each (help_sessions_helped_open / _helper_open).
  if (error?.code === "23505") return say(res, 409, "help_busy", "One of you is already in a help session. End it first.");
  throwIf(error);
  if (!data) return say(res, 409, "help_over", "This request is no longer open.");
  const h = data as unknown as HelpRow;
  const people = await peopleById([h.helped_id, h.helper_id], me.schoolId);
  tell(me.id === h.helped_id ? h.helper_id : h.helped_id, me, "help_accepted", { name: people.get(me.id)?.name ?? "" }, `help-accepted:${h.id}`);
  res.json(view(h, me.id, people));
}));

/** A fresh code, shown to the person being helped only. The one before stops working; the tries already used stay used. */
router.post("/help/sessions/:id/code", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  if (row.helped_id !== me.id) return say(res, 403, "help_not_yours", "Only the person being helped can see the code.");
  row = await settle(row);
  if (row.status !== "accepted") return say(res, 409, "help_over", "This help session isn't waiting for a code.");
  const code = newCode();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("help_sessions")
    .update({ code_hash: hashCode(row.id, code), code_expires_at: expiresAt, helped_seen_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("status", "accepted")
    .select("id");
  throwIf(error);
  if (!data?.length) return say(res, 409, "help_over", "This help session isn't waiting for a code.");
  res.json({ code, expiresAt });
}));

/** The helper types the code; their tab gets the token. */
router.post("/help/sessions/:id/enter", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  if (row.helper_id !== me.id) return say(res, 403, "help_not_yours", "Only the helper enters the code.");
  row = await settle(row);
  const raw = (req.body as { code?: unknown } | undefined)?.code;
  const code = typeof raw === "string" ? raw.replace(/\s/g, "") : "";
  if (row.status !== "accepted") return say(res, 409, "help_over", "This help session isn't waiting for a code.");
  if (!/^\d{6}$/.test(code)) return say(res, 400, "help_code_wrong", "The code has six digits.");
  const s = await helpSettings(me.schoolId);
  const { token, hash } = newToken();
  const { data, error } = await supabaseAdmin.rpc("sq_help_enter", { p_session: row.id, p_helper: me.id, p_code_hash: hashCode(row.id, code), p_token_hash: hash, p_minutes: s.maxMinutes });
  throwIf(error);
  if (data === "wrong") return say(res, 400, "help_code_wrong", "That isn't the code. Ask them to read it again.");
  if (data === "no_code") return say(res, 400, "help_code_old", "That code is no longer valid. Ask them for a new one.");
  if (data === "locked") {
    audit(row, "help_wrong_code", me.id);
    return say(res, 403, "help_locked", "Too many wrong codes. This help session is closed.");
  }
  if (data !== "ok") return say(res, 409, "help_over", "This help session is over.");
  const { data: now, error: e2 } = await supabaseAdmin.from("help_sessions").select(HELP_COLS).eq("id", row.id).single();
  throwIf(e2);
  const h = now as unknown as HelpRow;
  audit(h, "help_started", me.id);
  const people = await peopleById([h.helped_id, h.helper_id], me.schoolId);
  tell(h.helped_id, me, "help_started", { name: people.get(me.id)?.name ?? "" }, `help-started:${h.id}`);
  res.json({ token, session: view(h, me.id, people) });
}));

/** Either one, at any moment: declines, takes back or stops. */
router.post("/help/sessions/:id/stop", requireAuth, member(async (req, res, me) => {
  const row = await mine(req, res, me);
  if (!row) return;
  const asked = row.kind === "request" ? row.helper_id : row.helped_id;
  const reason = row.status === "pending" ? (asked === me.id ? "declined" : "cancelled") : row.helped_id === me.id ? "stopped" : "left";
  const ended = await endHelp(row, reason, me.id);
  if (ended) {
    audit(row, row.status === "active" ? "help_ended" : "help_declined", me.id, { reason });
    if (reason !== "cancelled") {
      const people = await peopleById([me.id], me.schoolId);
      tell(row.helped_id === me.id ? row.helper_id : row.helped_id, me, reason === "declined" ? "help_declined" : "help_ended", { name: people.get(me.id)?.name ?? "" }, `help-ended:${row.id}`);
    }
  }
  res.json({ ended: true });
}));

// ─── The log ─────────────────────────────────────────────────────────────────

const LOG_PAGE = 20;

/**
 * Every help session of the school, for its admins (and a super admin inside
 * the school): who started it and how, who helped whom, when, about what, how
 * it ended. Not what was written or attached: that is between the two.
 */
router.get("/help/log", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.helpSession || supervisorHere(req) || !req.schoolId || req.userRole !== "admin") return say(res, 403, "forbidden", "Only the school's admins can open the help log.");
  try {
    // The owner of the account and a super admin may read it, not a tester looking through an admin's account.
    if ((await viewedBy(req).catch((err) => throwIf(err as { code?: string }))) === "admin") return say(res, 403, "help_view_as", VIEW_AS);
    const before = typeof req.query.before === "string" && !Number.isNaN(Date.parse(req.query.before)) ? new Date(req.query.before).toISOString() : null;
    let q = supabaseAdmin
      .from("help_sessions")
      .select("id, kind, category, status, helped_id, helper_id, helped_name, helper_name, created_at, started_at, ended_at, ended_reason, outcome, expires_at")
      .eq("school_id", req.schoolId)
      .order("created_at", { ascending: false })
      .limit(LOG_PAGE + 1);
    if (before) q = q.lt("created_at", before);
    const { data, error } = await q;
    throwIf(error);
    const rows = (data ?? []).slice(0, LOG_PAGE);
    // All of them: PostgREST answers 1000 rows at a time, and a helper who made
    // a thousand small changes first would have hidden everything after them.
    const acts: { id: number; session_id: string; created_at: string; method: string; path: string; status: number }[] = [];
    for (let after = 0; rows.length; ) {
      const { data: part, error: e2 } = await supabaseAdmin.from("help_actions").select("id, session_id, created_at, method, path, status").in("session_id", rows.map((r) => r.id)).gt("id", after).order("id").limit(1000);
      throwIf(e2);
      acts.push(...((part ?? []) as typeof acts));
      if ((part ?? []).length < 1000) break;
      after = acts[acts.length - 1].id;
    }
    res.json({
      more: (data ?? []).length > LOG_PAGE,
      sessions: rows.map((r) => {
        const late = r.status !== "ended" && Date.parse(r.expires_at as string) <= Date.now();
        return {
          id: r.id,
          kind: r.kind,
          category: r.category,
          status: late ? "ended" : r.status,
          // The side that started it: the one who asked, or the admin who offered.
          startedBy: r.kind === "request" ? r.helped_name : r.helper_name,
          helped: r.helped_name,
          helper: r.helper_name,
          createdAt: r.created_at,
          startedAt: r.started_at,
          endedAt: r.ended_at,
          endedReason: late ? "expired" : r.ended_reason,
          outcome: r.outcome,
          actions: acts.filter((a) => a.session_id === r.id).map((a) => ({ id: a.id, at: a.created_at, failed: (a.status as number) >= 500, ...describeChange(a.method as string, a.path as string) })),
        };
      }),
    });
  } catch (err) {
    if (err instanceof HelpNotSetUp) return say(res, 503, "setup_missing", "Help sessions need help-sessions.sql and help-sessions-safety.sql to be run in the Supabase SQL editor.");
    logger.error({ err: (err as Error)?.message ?? String(err) }, "[help] log failed");
    res.status(500).json({ error: "Could not load the help log." });
  }
});

/** What the helper changed in one session, for the two people in it. */
router.get("/help/sessions/:id/actions", requireAuth, member(async (req, res, me) => {
  const row = await mine(req, res, me);
  if (row) res.json(await actionsOf(row.id));
}));

// ─── While it runs ───────────────────────────────────────────────────────────

const idParam = (v: unknown): number => (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : 0);
async function grantsOf(id: string): Promise<{ area: HelpArea; status: string }[]> {
  const { data, error } = await supabaseAdmin.from("help_grants").select("area, status").eq("session_id", id).order("asked_at");
  throwIf(error);
  return (data ?? []) as { area: HelpArea; status: string }[];
}

/** What the helper changed, newest first, from the server's own record (not from the helper's screen). */
async function actionsOf(id: string) {
  const { data, error } = await supabaseAdmin.from("help_actions").select("id, created_at, method, path, status").eq("session_id", id).order("id", { ascending: false }).limit(100);
  throwIf(error);
  return (data ?? []).map((a) => ({ id: a.id, at: a.created_at, failed: (a.status as number) >= 500, ...describeChange(a.method as string, a.path as string) }));
}

/** The person being helped: the live picture since `after`, what was changed, what the helper asks for. Being here is what keeps the session going. */
router.get("/help/sessions/:id/watch", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  if (row.helped_id !== me.id) return say(res, 403, "help_not_yours", "Only the person being helped can watch.");
  row = await settle(row, false);
  if (row.status !== "active") {
    res.json({ status: row.status, endedReason: row.ended_reason, frames: [], grants: [], actions: await actionsOf(row.id) });
    return;
  }
  const { error: seen } = await supabaseAdmin.from("help_sessions").update({ helped_seen_at: new Date().toISOString() }).eq("id", row.id).eq("status", "active");
  throwIf(seen);
  let after = idParam(req.query.after);
  // frames=0: only the state (the bar on other pages), no picture.
  const wantFrames = req.query.frames !== "0";
  let frames: { id: number; body: string }[] = [];
  if (wantFrames) {
    if (!after) {
      const { data: full, error } = await supabaseAdmin.from("help_frames").select("id").eq("session_id", row.id).eq("full_view", true).order("id", { ascending: false }).limit(1);
      throwIf(error);
      after = full?.length ? Number(full[0].id) - 1 : Number.MAX_SAFE_INTEGER;
    }
    const { data, error } = await supabaseAdmin.from("help_frames").select("id, body").eq("session_id", row.id).gt("id", after).order("id").limit(40);
    throwIf(error);
    frames = (data ?? []) as { id: number; body: string }[];
  }
  const [grants, actions] = await Promise.all([grantsOf(row.id), actionsOf(row.id)]);
  res.json({
    status: "active",
    expiresAt: row.expires_at,
    helperHere: !!row.helper_seen_at && Date.now() - Date.parse(row.helper_seen_at) < HELPED_PRESENT_MS,
    // False: the helper can open and change nothing until it is back.
    picture: screenShown(row),
    frames,
    grants,
    actions,
  });
}));

/** Their answer to "may I open …?". Taking it back works the same way. */
router.post("/help/sessions/:id/answer", requireAuth, member(async (req, res, me) => {
  const row = await mine(req, res, me);
  if (!row) return;
  if (row.helped_id !== me.id) return say(res, 403, "help_not_yours", "Only the person being helped can answer.");
  const { area, allow } = (req.body ?? {}) as { area?: unknown; allow?: unknown };
  if (!HELP_AREAS.includes(area as HelpArea) || typeof allow !== "boolean") return say(res, 400, "bad_request", "Say which area, and yes or no.");
  if (row.status !== "active") return say(res, 409, "help_over", "This help session is over.");
  // Only what the helper asked for: nothing is allowed ahead of time.
  const { data, error } = await supabaseAdmin
    .from("help_grants")
    .update({ status: allow ? "allowed" : "refused", answered_at: new Date().toISOString() })
    .eq("session_id", row.id)
    .eq("area", area as string)
    .select("area");
  throwIf(error);
  if (!data?.length) return say(res, 404, "help_not_asked", "The helper hasn't asked for this.");
  audit(row, allow ? "help_area_allowed" : "help_area_refused", me.id, { area });
  res.json({ ok: true });
}));

/** The helper asks to open an area. */
router.post("/help/sessions/:id/ask", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  if (row.helper_id !== me.id) return say(res, 403, "help_not_yours", "Only the helper asks.");
  const area = (req.body as { area?: unknown } | undefined)?.area as HelpArea;
  if (!HELP_AREAS.includes(area)) return say(res, 400, "bad_request", "Unknown area.");
  row = await settle(row);
  if (row.status !== "active") return say(res, 409, "help_over", "This help session is over.");
  const s = await helpSettings(me.schoolId);
  if (s.areas[area] === "closed") return say(res, 403, "help_closed", "This school keeps this area closed to helpers.");
  const { data: had, error } = await supabaseAdmin.from("help_grants").select("status, asked").eq("session_id", row.id).eq("area", area).maybeSingle();
  throwIf(error);
  if (had && (had.status === "allowed" || had.status === "asked")) {
    res.json({ status: had.status });
    return;
  }
  // A "no" isn't worn down by asking again and again.
  if (had && (had.asked as number) >= ASKS_PER_AREA) return say(res, 429, "help_refused", "They have said no.");
  const { error: e2 } = had
    ? await supabaseAdmin.from("help_grants").update({ status: "asked", asked: (had.asked as number) + 1, asked_at: new Date().toISOString() }).eq("session_id", row.id).eq("area", area).eq("status", "refused")
    : await supabaseAdmin.from("help_grants").insert({ session_id: row.id, area });
  if (e2?.code !== "23505") throwIf(e2);
  res.json({ status: "asked" });
}));

/** The helper's tab, about once a second: the picture of its screen (gzip, base64), and what became of the session. */
router.post("/help/sessions/:id/screen", requireAuth, member(async (req, res, me) => {
  let row = await mine(req, res, me);
  if (!row) return;
  if (row.helper_id !== me.id) return say(res, 403, "help_not_yours", "Only the helper's screen is shown.");
  row = await settle(row, false);
  if (row.status !== "active") {
    res.json({ status: row.status, endedReason: row.ended_reason, grants: [] });
    return;
  }
  const { body, tooLarge } = (req.body ?? {}) as { body?: unknown; tooLarge?: unknown };
  let shownAt = row.helper_screen_at;
  if (body !== undefined) {
    if (typeof body !== "string" || body.length > MAX_FRAME || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return say(res, 400, "bad_request", "Not a screen.");
    const what = await readParcel(body);
    if (!what) {
      // Nothing the watcher could be shown: no picture.
      throwIf((await supabaseAdmin.from("help_sessions").update({ helper_screen_at: null }).eq("id", row.id)).error);
      return say(res, 400, "bad_request", "Not a screen.");
    }
    const full = what === "page";
    const { data, error } = await supabaseAdmin.from("help_frames").insert({ session_id: row.id, body, full_view: full }).select("id").single();
    throwIf(error);
    // Kept no longer than it takes to be watched.
    let old = supabaseAdmin.from("help_frames").delete().eq("session_id", row.id).lt("created_at", new Date(Date.now() - (full ? 10_000 : 120_000)).toISOString());
    if (full) old = old.lt("id", data!.id);
    throwIf((await old).error);
    // Ended while this was on its way: endHelp() has already cleared the pictures.
    const { data: still, error: e2 } = await supabaseAdmin.from("help_sessions").select("status").eq("id", row.id).maybeSingle();
    throwIf(e2);
    if (still?.status !== "active") throwIf((await supabaseAdmin.from("help_frames").delete().eq("session_id", row.id)).error);
    // Changes to a page that was never shown aren't a picture yet.
    if (full || shownAt) shownAt = new Date().toISOString();
  } else if (tooLarge === true) shownAt = null; // a page too large to show: as good as no picture
  throwIf((await supabaseAdmin.from("help_sessions").update({ helper_seen_at: new Date().toISOString(), helper_screen_at: shownAt }).eq("id", row.id).eq("status", "active")).error);
  res.json({
    status: "active",
    expiresAt: row.expires_at,
    watching: Date.now() - Date.parse(row.helped_seen_at ?? row.started_at ?? "") < HELPED_PRESENT_MS,
    picture: screenShown({ helper_screen_at: shownAt }),
    grants: await grantsOf(row.id),
  });
}));

// ─── The school's rules ──────────────────────────────────────────────────────

router.get("/help/settings", requireAuth, member(async (_req, res, me) => {
  if (me.role !== "admin") return say(res, 403, "forbidden", "Only an admin can see this.");
  const s = await helpSettings(me.schoolId);
  res.json({ ...s, alwaysAsk: [...ALWAYS_ASK] });
}, true));

router.put("/help/settings", requireAuth, member(async (req, res, me) => {
  if (me.role !== "admin") return say(res, 403, "forbidden", "Only an admin can change this.");
  const b = (req.body ?? {}) as Record<string, unknown>;
  const now = await helpSettings(me.schoolId);
  const areas: Record<string, HelpRule> = { ...now.areas };
  if (b.areas !== undefined) {
    if (!b.areas || typeof b.areas !== "object" || Array.isArray(b.areas)) return say(res, 400, "bad_request", "Unknown setting.");
    for (const [a, v] of Object.entries(b.areas)) {
      if (!HELP_AREAS.includes(a as HelpArea) || !["open", "ask", "closed"].includes(v as string)) return say(res, 400, "bad_request", "Unknown setting.");
      if (v === "open" && ALWAYS_ASK.has(a as HelpArea)) return say(res, 400, "help_always_ask", "Money, messages and deleting always need the person's permission.");
      areas[a] = v as HelpRule;
    }
  }
  const flag = (k: string, cur: boolean) => (typeof b[k] === "boolean" ? (b[k] as boolean) : cur);
  const minutes = b.maxMinutes === undefined ? now.maxMinutes : Number(b.maxMinutes);
  if (!Number.isInteger(minutes) || minutes < 10 || minutes > 120) return say(res, 400, "bad_request", "A session lasts between 10 and 120 minutes.");
  const { error } = await supabaseAdmin.from("help_settings").upsert(
    { school_id: me.schoolId, enabled: flag("enabled", now.enabled), teachers_help: flag("teachersHelp", now.teachersHelp), admins_offer: flag("adminsOffer", now.adminsOffer), areas, max_minutes: minutes, updated_by: me.id, updated_at: new Date().toISOString() },
    { onConflict: "school_id" },
  );
  throwIf(error);
  void logPlatformAction({ action: "help_settings_changed", performedBy: me.id, targetType: "school", targetId: me.schoolId, schoolId: me.schoolId, metadata: { from: now, to: { areas, maxMinutes: minutes } } });
  res.json({ ...(await helpSettings(me.schoolId)), alwaysAsk: [...ALWAYS_ASK] });
}, true));

export default router;
