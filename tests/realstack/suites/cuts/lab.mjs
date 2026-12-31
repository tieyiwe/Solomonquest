// A server that stops half-way, for any action (suites/cuts/run.mjs).
//
// An action is done once undisturbed, and what it left is written down (every
// table, with new ids and times made alike). Then again on a server that is
// gone after its 1st write, its 2nd, ... each time an hour passes, the hourly
// work runs, the person tries once more on the next server, and what is left
// must be the same.
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { HERE as RS_HERE, tokenFor, translatePath, toDb, fromDb, reset } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

export const WHSEC = "whsec_realstack_test";
process.env.TRANSFER_CODE_KEY = Buffer.alloc(32, 7).toString("base64");
export const PASSWORD = "Correct-horse-9";

// ── Stripe, in-process ──────────────────────────────────────────────────────
export const stripe = { refunds: new Map(), refundsMade: 0, sessions: new Map() };
let seq = 0;
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const params = Object.fromEntries(new URLSearchParams(body));
    const url = new URL(req.url, "http://x");
    seq += 1;
    let out = { id: `obj_${seq}`, object: "unknown" };
    if (url.pathname === "/v1/refunds" && req.method === "POST") {
      const key = req.headers["idempotency-key"];
      const list = stripe.refunds.get(params.payment_intent) ?? [];
      out = list.find((r) => key && r.key === key);
      if (!out) {
        stripe.refundsMade++;
        out = { id: `re_${seq}`, object: "refund", key, amount: Number(params.amount), currency: "usd", status: "succeeded", payment_intent: params.payment_intent };
        stripe.refunds.set(params.payment_intent, [...list, out]);
      }
    } else if (url.pathname === "/v1/refunds") out = { object: "list", data: stripe.refunds.get(url.searchParams.get("payment_intent")) ?? [], has_more: false, url: "/v1/refunds" };
    else if (url.pathname === "/v1/disputes") out = { object: "list", data: [], has_more: false, url: "/v1/disputes" };
    else if (/^\/v1\/checkout\/sessions\/[^/]+$/.test(url.pathname)) out = stripe.sessions.get(url.pathname.split("/")[4]) ?? { id: url.pathname.split("/")[4], object: "checkout.session", status: "open" };
    res.writeHead(200, { "Content-Type": "application/json", "Request-Id": `req_${seq}` });
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => fakeStripe.listen(0, "127.0.0.1", r));
fakeStripe.unref();
const realHttpsRequest = https.request;
https.request = function (opts, ...rest) {
  if (opts && typeof opts === "object" && !(opts instanceof URL) && opts.host === "api.stripe.com") {
    const req = http.request({ host: "127.0.0.1", port: fakeStripe.address().port, path: opts.path, method: opts.method, headers: opts.headers }, ...rest);
    req.once("socket", (s) => (s.connecting ? s.once("connect", () => s.emit("secureConnect")) : setImmediate(() => s.emit("secureConnect"))));
    return req;
  }
  return realHttpsRequest.call(this, opts, ...rest);
};
process.env.STRIPE_SECRET_KEY = "sk_test_realstack";
process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
process.env.DIGEST_EMAIL_DELAY_MS ??= "0";
reset.quick = true;

// "An hour passes" by moving every time back: just after midnight that is yesterday, and what falls due
// a month from then is a day earlier too. Near midnight those two days count as one.
const DAY = /\b\d{4}-\d{2}-\d{2}\b/g;
const nearMidnight = [23, 0, 1].includes(new Date().getUTCHours());
const theseDays = new Set([-1, 0, 1].map((d) => new Date(Date.now() + d * 86400000).toISOString().slice(8, 10)));
const sameDay = (d) => (nearMidnight && theseDays.has(d.slice(8)) ? "<day>" : d);
const today = (d = 0) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
export { today };

export function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = true;
  S.profiles.push(
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "neu", role: null, school_id: null, first_name: "Nell", last_name: "New", email: "new@x.test" },
    { id: "staffA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "staffA@x.test" },
  );
  S.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }];
  S.courses.push(
    { id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" },
    { id: "cP2", school_id: "sA", teacher_id: "tA2", title: "Botany", is_published: true, program_id: "prog1" },
  );
  S.tuition_plans = [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 120000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }];
  return S;
}

export const ctx = await makeCtx({
  name: `cuts${process.env.RS_PART ? process.env.RS_PART.replace("/", "of") : ""}`,
  seedObject,
  afterSeed: () => {
    gw.fault = null;
    stripe.refunds.clear(); stripe.sessions.clear(); stripe.refundsMade = 0;
    const u = (a) => ctx.A.toU.get(a);
    ctx.sql(`update schools set owner_id = '${u("adminA")}', stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true, stripe_connect_status = 'connected' where id = '${u("sA")}'; update schools set owner_id = '${u("adminB")}' where id = '${u("sB")}';
      update auth.users set encrypted_password = '${crypto.createHash("sha256").update(PASSWORD).digest("hex")}', email_confirmed_at = coalesce(email_confirmed_at, now());
      update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id;
      insert into registration_fees (school_id, amount_cents, currency) values ('${u("sA")}', 2500, 'usd');`);
  },
});
const { sql, A, emails, settle, expect, show } = ctx;
export const u = (a) => A.toU.get(a) ?? a;
export const one = (q) => sql(q).trim();

// ── servers ─────────────────────────────────────────────────────────────────
const APP = process.env.APP_OUT ? pathToFileURL(path.resolve(process.env.APP_OUT)).href : pathToFileURL(path.join(RS_HERE, "out/app.mjs")).href;
let servers = 0;
/** The same program started again, with nothing of the others' memory. */
async function start() {
  const mod = await import(`${APP}?server=${++servers}`);
  const server = mod.app.listen(0);
  server.keepAliveTimeout = 120000;
  server.unref();
  return { mod, base: `http://127.0.0.1:${server.address().port}/api` };
}
let ip = 0;
async function ask(server, method, p, who, body, headers = {}) {
  ip++;
  const r = await fetch(server.base + translatePath(p), {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `10.88.${Math.floor(ip / 250) % 250}.${ip % 250}`, ...(who ? { authorization: `Bearer ${tokenFor(who)}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(toDb(body)),
  });
  const text = await r.text();
  let json = null;
  try { json = fromDb(JSON.parse(text)); } catch {}
  return { status: r.status, json, text };
}
/** A signed event from Stripe. */
function stripeEvent(server, type, object, account = "acct_alpha", id = "evt_1") {
  const payload = JSON.stringify({ id, object: "event", type, account, created: Math.floor(Date.now() / 1000), data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  return ask(server, "POST", "/stripe/webhook", null, payload, { "Stripe-Signature": `t=${ts},v1=${sig}` });
}
const handle = (server) => ({
  call: (m, p, who, body, h) => ask(server, m, p, who, body, h),
  stripe: (type, object, account, id) => stripeEvent(server, type, object, account, id),
  jobs: () => ask(server, "POST", "/internal/run-scheduled", null, {}, { "x-cron-secret": process.env.CRON_SECRET }),
});

/** Nothing has asked the database anything for a moment. */
async function still(ms = 90) {
  await settle(30);
  for (const end = Date.now() + 6000; Date.now() < end && Date.now() - gw.lastAt < ms; ) await settle(15);
}

// ── what is left ────────────────────────────────────────────────────────────
const NOT = /^(usage_events|user_activity_days|platform_health_log|scheduled_job_runs|platform_audit_log|school_change_log|keepalive|school_presence|notification_events|schools_cache|course_audit_log)$/;
const tables = sql(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`).trim().split("\n").filter((t) => !NOT.test(t));
const VOLATILE = /token|hash|secret|memo_code|reference_code|verify|receipt_number|code_|_code$|^version$|encrypted|member_number|^number$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const STAMP = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g;
export function picture(skip = null) {
  const raw = Object.fromEntries(sql(`${tables.map((t) => `select '${t}', coalesce(jsonb_agg(x), '[]')::text from public.${t} x`).join(" union all ")}
    union all select 'auth_users', coalesce(jsonb_agg(jsonb_build_object('email', email, 'confirmed', email_confirmed_at is not null, 'banned', banned_until is not null)), '[]')::text from auth.users`).trim().split("\n").map((l) => { const at = l.indexOf("|"); return [l.slice(0, at), JSON.parse(l.slice(at + 1))]; }));
  const who = new Map(raw.profiles.map((p) => [p.id, `@${p.email}`]));
  for (const p of raw.courses) if (!A.toA.has(p.id)) who.set(p.id, `<course ${p.title}>`);
  for (const p of raw.programs) if (!A.toA.has(p.id)) who.set(p.id, `<program ${p.name}>`);
  for (const p of raw.schools) if (!A.toA.has(p.id)) who.set(p.id, `<school ${p.name}>`);
  const out = [];
  for (const [t, rows] of Object.entries(raw)) for (const r of rows ?? []) {
    const flat = Object.entries(r)
      .filter(([k, v]) => v !== null && !VOLATILE.test(k) && !(k === "id" && !A.toA.has(v)) && k !== "updated_at" && k !== "last_seen_at")
      .map(([k, v]) => `${k}=${(typeof v === "string" ? v : JSON.stringify(v)).replace(UUID, (id) => who.get(id) ?? A.toA.get(id) ?? "<id>").replace(STAMP, "<when>").replace(DAY, sameDay).replace(/R-\d{8}-[0-9A-F]{8}/g, "<receipt>")}`)
      .join(" ");
    const line = `${t}: ${flat}`;
    if (!skip?.test(line)) out.push(line);
  }
  return out.sort();
}
const post = () => emails.map((m) => `email: ${m.to} | ${String(m.subject).replace(/\b\d{6}\b/, "<code>").replace(/R-\d{8}-[0-9A-F]{8}/, "<receipt>")}`).sort();
/** What is in one list and not in the other (as often). */
export function apart(want, got) {
  const left = new Map();
  for (const l of want) left.set(l, (left.get(l) ?? 0) + 1);
  const extra = [];
  for (const l of got) { const n = left.get(l) ?? 0; if (n) left.set(l, n - 1); else extra.push(l); }
  return [...[...left].flatMap(([l, n]) => Array(n).fill(`- ${l}`)), ...extra.map((l) => `+ ${l}`)];
}

const stamps = sql(`select format('update public.%I set %s;', table_name, string_agg(format('%I = %I - interval ''61 minutes''', column_name, column_name), ', ')) from information_schema.columns
  where table_schema = 'public' and data_type = 'timestamp with time zone' and is_generated = 'NEVER' and table_name in (select relname from pg_class where relkind = 'r') group by table_name`);
/** An hour passes. */
export const anHour = () => sql(`begin; set local session_replication_role = replica; ${stamps} commit;`);

// ── cutting ─────────────────────────────────────────────────────────────────
/** Its minute-by-minute catch-up never starts in the middle of an action: it hangs from the first moment. */
async function noCatchUp(server) {
  gw.fault = () => ({ hold: new Promise(() => {}) });
  void handle(server).jobs().catch(() => {});
  await settle(60);
  gw.fault = null;
  return server;
}
let first = await noCatchUp(await start()), next = await start(), used = 0;
/** Runs `act` on `server`, which is gone after its k-th write. True when it was over before that. */
async function cutAfter(k, act, before) {
  let writes = 0, dead = false;
  const never = { hold: new Promise(() => {}) };
  let died;
  const gone = new Promise((r) => (died = r));
  gw.fault = (service, m, p) => {
    if (dead) return "never"; // a server that is gone asks for nothing more
    if (service === "storage" || !["POST", "PATCH", "DELETE", "PUT"].includes(m)) return null;
    if (/platform_audit_log|user_activity|usage_events|platform_health|school_change_log|course_audit_log|sq_touch|activity|sq_note_health/.test(p)) return null;
    if (++writes !== k) return null;
    dead = true;
    cutAt = `${m} ${p.split("?")[0]}`; cutQuery = p.split("?")[1] ?? "";
    setTimeout(died, before ? 50 : 350);
    return never;
  };
  const r = await Promise.race([act().then(async (x) => { await still(); return x; }), gone.then(() => null)]);
  const over = !dead;
  gw.fault = null;
  if (dead) await settle(60);
  return { over, answer: r };
}
let cutAt = "", cutQuery = "";
/** The server stopped at the very write that takes this letter (lib/moneyLetters.ts takeLetter). */
export const stoppedTaking = (table, column) => cutAt === `PATCH /${table}` && new URLSearchParams(cutQuery).get(column) === "eq.due";

/**
 * `setup`: what is there before. `act(server)`: the action. `again(server, k)`: what the
 * person does afterwards (default: the same). `ignore`: lines that may differ.
 * `again: null`: nobody does it again (the screen said it was done). `check(given)`: says
 * what is wrong instead of comparing. Returns what was left different, per cut.
 */
export async function everyCut({ setup = async () => null, act, again = act, ignore = null, max = 60, mail = true, ownServer = false, from = 1, step = 1, check = null, verbose = false }) {
  const start0 = async () => { ctx.seed(); emails.length = 0; };
  const finish = async (h, k, given) => {
    anHour();
    const j = await h.jobs();
    // A run of its own that began before the hour was over is joined, not started again (one at a
    // time): the next one, a minute later, sees that it has passed.
    await h.jobs();
    expect(j.status === 200, "the hourly work: " + show(j));
    await still();
    let r = null;
    if (again) { r = await again(h, given, k); await still(); }
    return r;
  };
  const clean = ownServer ? await start() : await noCatchUp(await start());
  await start0();
  let given = await setup(handle(next));
  await still();
  emails.length = 0;
  const done = await act(handle(clean), given, 0);
  const bad = [done].flat().filter((r) => r && r.status >= 400);
  expect(!bad.length, "undisturbed it fails: " + bad.map(show).join(" "));
  await still();
  anHour();
  await handle(next).jobs();
  await still();
  const want = [...picture(ignore), ...(mail ? post() : [])];
  const wrong = [];
  let k = from;
  for (; k <= max; k += step) {
    if (++used > 25 || ownServer) { first = ownServer ? await start() : await noCatchUp(await start()); next = await start(); used = 0; }
    await start0();
    given = await setup(handle(next));
    await still();
    emails.length = 0;
    const server = first;
    const { over } = await cutAfter(k, () => Promise.resolve(act(handle(server), given, k)));
    if (over) break;
    const at = cutAt;
    const r = await finish(handle(next), k, given);
    const diff = check ? [await check(given, k)].flat().filter(Boolean) : apart(want, [...picture(ignore), ...(mail ? post() : [])]);
    if (verbose) console.error(`  cut ${k} after ${at}; again: ${[r].flat().map((x) => (x ? show(x).slice(0, 140) : "-")).join(" ")}`);
    if (diff.length) wrong.push({ k, at, again: [r].flat().filter(Boolean).map((x) => show(x).slice(0, 160)).join(" "), diff });
  }
  expect(k <= max, "it was never let finish");
  return { wrong, cuts: k - 1 };
}

/** A server that is never stopped. */
export const lab = () => handle(next);

/** One more server, with nothing of the others' memory. */
export const another = async () => handle(await start());
export { still };
