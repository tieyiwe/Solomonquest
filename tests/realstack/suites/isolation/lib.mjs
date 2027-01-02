// Shared pieces of the isolation suite: the world's context, raw calls (the
// response is scanned before ids are turned back into aliases, so an id is
// never confused with a word), the scanner and the database snapshot.
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { tokenFor, translatePath, toDb } from "../../harness.mjs";
import { seedObject, SCHOOL_OF, SCHOOL_NAMES, MEMBERS, NO_SCHOOL, PEOPLE, CHILDREN, memberOf, emailOf } from "./world.mjs";

export const HERE = path.dirname(new URL(import.meta.url).pathname);
process.env.TRANSFER_CODE_KEY ??= "q8nY0m7T1pVb3fZ6cH2kL9sR4wX5aE1dG8jU0iO3yQk="; // test-only (lib/transferCode.ts)
export const ctx = await makeCtx({
  name: process.env.ISO_NAME || "isolation",
  seedObject,
  // The owner of all three schools; every admin has confirmed their email (payouts and transfers
  // wait for it) and everyone's password is "right-pw-123".
  afterSeed: () => ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("own")}';
    update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id and p.role = 'admin';
    update auth.users set encrypted_password = encode(sha256('right-pw-123'::bytea), 'hex');`),
});
export const { call, check, expect, ok, show, sql, A, emails } = ctx;
export const mod = await import(process.env.APP_OUT || path.join(HERE, "../../out/app.mjs"));
export const u = (a) => A.toU.get(a) ?? a;
export const one = (q) => sql(q).trim();
export const notes = [];
export const note = (s) => notes.push(s);
export const routes = fs.readFileSync(path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":"));
export const letterOf = (school) => school.slice(1);

/** Moves `who` to `school` the way the app does. */
export async function switchTo(who, school) {
  const r = await call("POST", "/me/active-school", who, { schoolId: school });
  expect(r.status === 200, `${who} switches to ${school}: ${show(r)}`);
  return r.json;
}
/** Puts `who` in `school` directly (states the API refuses). */
export function placeIn(who, school, role) {
  sql(`update profiles set school_id = ${school ? `'${u(school)}'` : "null"}, role = '${role}' where id = '${u(who)}'`);
  mod.invalidateCachedProfile(u(who));
}

let ipSeq = 1;
/** A request whose answer is kept as sent (uuids, not aliases). */
export async function raw(method, p, who, body, headers = {}) {
  ipSeq++;
  const h = { "X-Forwarded-For": `10.8.${Math.floor(ipSeq / 250) % 250}.${ipSeq % 250}`, ...headers };
  if (who) h.Authorization = `Bearer ${tokenFor(String(who))}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const r = await fetch(ctx.base + translatePath(p), { method, headers: h, body: body !== undefined ? JSON.stringify(toDb(body)) : undefined });
  const text = await r.text();
  return { status: r.status, text, type: r.headers.get("content-type") ?? "", headers: r.headers };
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const lowerAlias = Object.fromEntries(PEOPLE.map((p) => [p.toLowerCase(), p]));
let memberNumbers = null; // number -> [school, person]
/** Member numbers of the current seed (read once per check). */
export function loadMemberNumbers() {
  memberNumbers = new Map();
  for (const line of sql(`select member_number, school_id, user_id from school_member_numbers`).trim().split("\n").filter(Boolean)) {
    const [n, s, p] = line.split("|");
    memberNumbers.set(n, [A.toA.get(s) ?? s, A.toA.get(p) ?? p]);
  }
}

/**
 * What a response shows `reader`, working in `school` (null: no school), that
 * belongs elsewhere: content markers, ids, people, member numbers and school
 * names of another school. `allowPeople`: people the reader has a tie to
 * wherever they work (a parent's own child).
 */
export function scan(text, reader, school, { allowPeople = [], allowSchools = [] } = {}) {
  const hard = new Set();
  const L = school ? letterOf(school) : null;
  const personOk = (who) => who === reader || allowPeople.includes(who) || (school && memberOf(who, school));
  for (const m of text.matchAll(/QX_([ABC])_([A-Za-z0-9]+)/g)) if (m[1] !== L) hard.add(m[0]);
  for (const m of text.matchAll(/acct_QX_([ABC])|qx-([abc])-(zelle|contact)@pay\.test/g)) if ((m[1] ?? m[2].toUpperCase()) !== L) hard.add(m[0]);
  for (const m of text.matchAll(/Zq([A-Za-z0-9]+?)[flbp]\b|USID-([A-Za-z0-9]+)/g)) {
    const who = m[1] ?? m[2];
    if (PEOPLE.includes(who) && !personOk(who)) hard.add(`person ${who} (${m[0]})`);
  }
  for (const m of text.matchAll(/\b([a-z0-9]+)@x\.test/g)) {
    const who = lowerAlias[m[1]];
    if (who && !personOk(who)) hard.add(`e-mail of ${who}`);
  }
  for (const m of text.matchAll(UUID_RE)) {
    const alias = A.toA.get(m[0].toLowerCase());
    if (!alias) continue;
    if (PEOPLE.includes(alias)) { if (!personOk(alias)) hard.add(`id of person ${alias}`); continue; }
    const s = SCHOOL_OF[alias];
    if (s && s !== school && !allowSchools.includes(s)) hard.add(`id ${alias} (${s})`);
  }
  for (const [sid, name] of Object.entries(SCHOOL_NAMES)) {
    if (sid === school || allowSchools.includes(sid)) continue;
    if (new RegExp(`\\b${name}\\b`).test(text)) hard.add(`school name ${name}`);
  }
  if (memberNumbers) for (const [n, [s, p]] of memberNumbers) {
    if (s === school || n.length < 5) continue;
    if (text.includes(n)) hard.add(`member number ${n} (${p} at ${s})`);
  }
  return [...hard];
}

// ── database snapshot: every public table, every column ─────────────────────
// school_change_log keeps every attempt, refused ones with the id that was sent:
// writes.mjs checks for itself that a row is always in the school the person works in.
const SNAP_SKIP = new Set(["school_change_log", "scheduled_job_runs", "platform_health_log", "keepalive", "notification_events", "user_activity_days", "usage_events"]);
const DROP = { profiles: ["online_at", "updated_at", "last_seen_at"], chat_channel_members: ["last_read_at"], forum_topics: ["view_count"], transcript_shares: ["view_count", "last_viewed_at"] };
const tables = one(`select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split(",").filter((t) => t && !SNAP_SKIP.has(t));
const snapSql = tables.map((t) => `select '${t}' t, (to_jsonb(x) - 'updated_at'${(DROP[t] ?? []).map((c) => ` - '${c}'`).join("")})::text r from public.${t} x`).join("\nunion all ");
// A cheap "did anything change?": statement triggers on every table bump one
// sequence (in a schema of its own, dropped when the suite ends), so the full
// comparison only runs after a call that really wrote something.
sql(`create schema if not exists iso;
     create sequence if not exists iso.changes;
     create or replace function iso.bump() returns trigger language plpgsql security definer set search_path = pg_catalog as $f$ begin perform nextval('iso.changes'); return null; end $f$;
     ${tables.map((t) => `drop trigger if exists iso_bump on public."${t}"; create trigger iso_bump after insert or update or delete or truncate on public."${t}" for each statement execute function iso.bump();`).join("\n")}`);
process.on("exit", () => { try { sql("drop schema if exists iso cascade"); } catch {} });
/** A number that moves whenever any table is written. */
export const changeMark = () => sql("select last_value from iso.changes").trim();
export const snapHash = () => sql(`select md5(coalesce(string_agg(t || '|' || r, E'\\n' order by t, r), '')) from (${snapSql}) q`).trim();
export const snapRows = () => new Set(sql(`select t || '|' || r from (${snapSql}) q`).split("\n").filter(Boolean));
const fromDbRow = (row) => JSON.parse(JSON.stringify(row).replace(UUID_RE, (m) => A.toA.get(m.toLowerCase()) ?? m));
const pkOf = (t, row) => row.id ?? JSON.stringify([row.course_id, row.student_id, row.channel_id, row.user_id, row.school_id, row.note_id, row.message_id, row.program_id, row.key, row.lang]);
/** [{ kind: "added" | "changed" | "deleted", table, row, before }] between two snapshots. */
export function diffRows(before, after) {
  const parse = (x) => { const i = x.indexOf("|"); return [x.slice(0, i), fromDbRow(JSON.parse(x.slice(i + 1)))]; };
  const added = [...after].filter((x) => !before.has(x)).map(parse), removed = [...before].filter((x) => !after.has(x)).map(parse);
  const removedBy = new Map(removed.map(([t, row]) => [`${t}:${pkOf(t, row)}`, row]));
  const out = [], seen = new Set();
  for (const [t, row] of added) {
    const key = `${t}:${pkOf(t, row)}`;
    seen.add(key);
    out.push({ kind: removedBy.has(key) ? "changed" : "added", table: t, row, before: removedBy.get(key) ?? null });
  }
  for (const [key, row] of removedBy) if (!seen.has(key)) out.push({ kind: "deleted", table: key.slice(0, key.indexOf(":")), row, before: null });
  return out;
}

const SELF_PROFILE_COLS = new Set(["avatar_url", "bio", "school_bio", "locale", "notification_prefs", "chat_auto_translate", "phone", "first_name", "last_name"]);
/** Why a changed row is outside what `reader`, working in `school`, may touch (null: fine). */
export function judgeRow(reader, school, { table, row, before }) {
  if (table === "profiles") {
    if (row.id === reader) {
      if (before) for (const k of Object.keys(row)) if (JSON.stringify(row[k]) !== JSON.stringify(before[k]) && !SELF_PROFILE_COLS.has(k)) return `own profile column ${k}`;
      return null;
    }
    return (school && memberOf(row.id, school)) || !PEOPLE.includes(row.id) ? null : `profile of ${row.id}, not a member of ${school}`;
  }
  // The reader's own notifications are per account (the bell lists every school's, "mark all read" clears them all).
  if (table === "notifications" && row.user_id === reader) return null;
  // A parent hears about a child's school (by design, suites/notifications); platform staff about platform events.
  if (table === "notifications" && (row.user_id === "root" || row.user_id === "sup" || (school && (CHILDREN[row.user_id] ?? []).some((c) => memberOf(c, school))))) {
    const { user_id, ...rest } = row;
    return judgeRow(reader, school, { table: "notification of a parent or platform staff", row: rest, before: null });
  }
  // This world keeps the old chat member rows of ex, who left Alpha (the API's removal deletes them); they go with their channel.
  if (table === "chat_channel_members" && row.user_id === "ex" && SCHOOL_OF[row.channel_id] === school) return null;
  if (table === "platform_audit_log" || table === "attendance_audit" || table === "course_audit_log") {
    // An audit row is judged by what it says was touched, below.
  }
  const walk = (v, k) => {
    if (typeof v === "string") {
      const s = SCHOOL_OF[v];
      if (s && s !== school) return `${k}=${v} (${s})`;
      if (PEOPLE.includes(v) && v !== reader && !(school && memberOf(v, school)) && !(v in NO_SCHOOL && table === "platform_audit_log")) return `${k}=${v} (a person outside ${school})`;
      return null;
    }
    if (Array.isArray(v)) { for (const x of v) { const w = walk(x, k); if (w) return w; } return null; }
    if (v && typeof v === "object") { for (const [kk, x] of Object.entries(v)) { const w = walk(x, `${k}.${kk}`); if (w) return w; } }
    return null;
  };
  for (const [k, v] of Object.entries(row)) { const w = walk(v, k); if (w) return w; }
  return null;
}

export { SCHOOL_OF, SCHOOL_NAMES, MEMBERS, NO_SCHOOL, PEOPLE, CHILDREN, memberOf, emailOf };
