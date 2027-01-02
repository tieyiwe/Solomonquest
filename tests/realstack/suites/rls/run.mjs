// Direct PostgREST checks with the PUBLIC anon key and real user JWTs — what
// a browser (or attacker) holding the anon key can read/write bypassing the API.
//   node suites/rls/run.mjs
import { applySeed, A, sql, tokenFor, fromDb, SERVICE_KEY, ANON_KEY } from "../../harness.mjs";
import { seedObject } from "../seed-core.mjs";

import { PGRST } from "../../config.mjs";
const S = seedObject();
S.profiles.push({ id: "super", role: "super_admin", school_id: null, email: "super@x.test" });
S.chat_channels = [
  { id: "chA", school_id: "sA", name: "A general", type: "public", created_by: "adminA" },
  { id: "chA2", school_id: "sA", name: "A private", type: "private", created_by: "tA" },
  { id: "chB", school_id: "sB", name: "B general", type: "public", created_by: "adminB" },
];
S.chat_channel_members = [
  { channel_id: "chA", user_id: "s1" }, { channel_id: "chA", user_id: "s2" }, { channel_id: "chA", user_id: "tA" },
  { channel_id: "chA2", user_id: "tA" }, { channel_id: "chA2", user_id: "s2" },
  { channel_id: "chB", user_id: "sB1" }, { channel_id: "chB", user_id: "s1" }, // s1 kept an old-school membership
];
S.chat_messages = [
  { id: "m1", channel_id: "chA", sender_id: "s2", content: "A hello" },
  { id: "m2", channel_id: "chA2", sender_id: "tA", content: "A secret" },
  { id: "m3", channel_id: "chB", sender_id: "sB1", content: "B hello" },
];
S.notifications = [{ id: "n1", user_id: "s1", title: "t", body: "b" }, { id: "n2", user_id: "s2", title: "t", body: "b" }];
S.internal_messages = [{ id: "im1", from_user_id: "tA", to_user_id: "s2", subject: "s", body: "private" }];
S.forum_topics = [{ id: "ft1", school_id: "sA", course_id: "cA", title: "A course topic", posted_by: "tA" }, { id: "ft2", school_id: "sB", title: "B topic", posted_by: "tB" }];
S.forum_comments = [{ id: "fc1", topic_id: "ft1", content: "A comment", posted_by: "s2" }, { id: "fc2", topic_id: "ft2", content: "B comment", posted_by: "sB1" }];
S.tuition_plans = [{ id: "plA", school_id: "sA", course_id: "cA", amount_cents: 100, currency: "usd" }];
S.tuition_payments = [{ id: "tp1", school_id: "sA", student_id: "s1", tuition_plan_id: "plA", payment_method: "full", amount_cents: 100 }];
S.student_applications = [{ id: "ap1", school_id: "sA", applicant_id: "s3", status: "submitted" }];
applySeed(S);

const tables = sql(`select tablename from pg_tables where schemaname='public' order by 1`).trim().split("\n");
const results = [];
const fail = (m) => results.push("FAIL " + m);
const pass = (m) => results.push("ok   " + m);
async function rest(method, path, token, body, headers = {}) {
  const r = await fetch(`${PGRST}/${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation", ...headers },
  });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, json: j };
}

// 1. anon: nothing readable or writable
let anonOpen = [];
for (const t of tables) {
  const r = await rest("GET", `${t}?select=*&limit=1`, ANON_KEY);
  if (r.status < 300) anonOpen.push(`${t}(${r.json?.length ?? "?"} rows)`);
}
anonOpen.length ? fail("anon can read: " + anonOpen.join(", ")) : pass(`anon reads nothing (${tables.length} tables)`);
let anonW = [];
for (const t of ["profiles", "schools", "notifications", "chat_messages", "tuition_ledger_entries", "manual_payment_reports", "school_memberships", "student_applications", "invitations"]) {
  const r = await rest("POST", t, ANON_KEY, {});
  if (r.status < 300) anonW.push(t);
}
anonW.length ? fail("anon can insert into " + anonW) : pass("anon writes refused");

// 2. each user: which rows of which tables are visible
const users = ["s1", "s2", "tA", "adminA", "adminB", "sB1", "p1", "super"];
const visible = {};
for (const u of users) {
  const tok = tokenFor(u);
  visible[u] = {};
  for (const t of tables) {
    const r = await rest("GET", `${t}?select=*&limit=1000`, tok);
    if (r.status < 300 && Array.isArray(r.json) && r.json.length) visible[u][t] = fromDb(r.json);
  }
}
const ids = (u, t, col = "id") => (visible[u][t] ?? []).map((r) => r[col]).sort().join(",");
const expectEq = (what, got, want) => (got === want ? pass(`${what} = [${got}]`) : fail(`${what}: got [${got}] want [${want}]`));
for (const u of users) {
  const readable = Object.keys(visible[u]);
  const allowed = new Set(["profiles", "notifications", "internal_messages", "chat_messages", "chat_channel_members", "chat_message_reactions", "chat_calls", "courses", "forum_comments"]);
  const extra = readable.filter((t) => !allowed.has(t));
  extra.length ? fail(`${u} can read unexpected tables: ${extra.join(", ")}`) : pass(`${u} reads only [${readable.join(", ")}]`);
  expectEq(`${u} profiles`, ids(u, "profiles"), u);
}
expectEq("s1 notifications", ids("s1", "notifications"), "n1");
expectEq("s2 internal_messages", ids("s2", "internal_messages"), "im1");
expectEq("s1 internal_messages", ids("s1", "internal_messages"), "");
expectEq("s1 chat_messages (moved-school channel chB must be hidden)", ids("s1", "chat_messages"), "m1");
expectEq("s2 chat_messages", ids("s2", "chat_messages"), "m1,m2");
expectEq("sB1 chat_messages", ids("sB1", "chat_messages"), "m3");
expectEq("adminA chat_messages (not a member)", ids("adminA", "chat_messages"), "");
expectEq("s1 courses (students none)", ids("s1", "courses"), "");
expectEq("tA courses", ids("tA", "courses"), "cA,cA2");
expectEq("adminB courses", ids("adminB", "courses"), "cB");
expectEq("s2 forum_comments", ids("s2", "forum_comments"), "fc1");
expectEq("sB1 forum_comments", ids("sB1", "forum_comments"), "fc2");
expectEq("p1 forum_comments (parent not in course)", ids("p1", "forum_comments"), "");

// A school that is suspended or deleted: its admin and teacher read nothing of it here either.
const DOORS = ["courses", "chat_messages", "chat_channel_members", "chat_message_reactions", "chat_calls", "forum_comments", "internal_messages"];
for (const [state, off] of [["suspended", "is_active = false"], ["deleted", "is_active = false, deleted_at = now()"]]) {
  sql(`update schools set ${off} where id = '${A.toU.get("sA")}'`);
  const still = [];
  for (const u of ["adminA", "tA", "s1", "s2"]) for (const t of DOORS) {
    const r = await rest("GET", `${t}?select=*`, tokenFor(u));
    if (r.json?.length) still.push(`${u} ${t}(${r.json.length})`);
  }
  still.length ? fail(`a ${state} school is still read from the browser: ${still.join(", ")}`) : pass(`a ${state} school: nothing is read from the browser`);
  sql(`update schools set is_active = true, deleted_at = null where id = '${A.toU.get("sA")}'`);
}

// 3. authenticated writes and privilege escalation attempts
const tok = tokenFor("s1");
const writes = [
  ["PATCH", `profiles?id=eq.${A.toU.get("s1")}`, { role: "admin" }],
  ["PATCH", `profiles?id=eq.${A.toU.get("s1")}`, { school_id: A.toU.get("sB") }],
  ["POST", "chat_messages", { channel_id: A.toU.get("chA"), sender_id: A.toU.get("s1"), content: "x" }],
  ["POST", "notifications", { user_id: A.toU.get("s2"), title: "phish", body: "x" }],
  ["POST", "school_memberships", { user_id: A.toU.get("s1"), school_id: A.toU.get("sB"), role: "admin" }],
  ["DELETE", `chat_messages?id=eq.${A.toU.get("m1")}`],
  ["PATCH", `notifications?id=eq.${A.toU.get("n1")}`, { is_read: true }],
  ["POST", "tuition_ledger_entries", { school_id: A.toU.get("sA"), student_id: A.toU.get("s1"), amount_cents: 1, kind: "payment" }],
  ["POST", "manual_payment_reports", {}],
  ["PATCH", `courses?id=eq.${A.toU.get("cA")}`, { title: "hacked" }],
];
for (const [m, p, b] of writes) {
  const r = await rest(m, p, tok, b);
  const changed = r.status < 300 && (m === "DELETE" || m === "PATCH" ? (r.json ?? []).length > 0 : true);
  changed ? fail(`s1 ${m} ${p.split("?")[0]} succeeded (${r.status})`) : pass(`s1 ${m} ${p.split("?")[0]} refused (${r.status})`);
}
// 4. rpc functions an authenticated user can reach
const fns = sql(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prorettype <> 'trigger'::regtype`).trim().split("\n");
const callable = [];
// A function taking one jsonb is called without an argument here (42883: no such function), before its grants are looked at: ask the database.
const closed = (role, f, r) => r.json?.code === "42883" && sql(`select bool_or(has_function_privilege('${role}', p.oid, 'execute')) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '${f}'`).trim() === "f";
for (const f of [...new Set(fns)]) {
  const r = await rest("POST", `rpc/${f}`, tok, {});
  if (r.status !== 401 && r.status !== 403 && !(r.json?.code === "42501") && r.json?.code !== "PGRST202" && !closed("authenticated", f, r)) callable.push(`${f}:${r.status}${r.json?.code ? "/" + r.json.code : ""}`);
}
// sq_sign_in_open takes nothing and says only whether the caller's own sign-in is a view that ended (view-as-standing.sql).
const expectedCallable = ["can_view_chat_message", "can_view_forum_topic", "chat_typing_channel_id", "current_user_role", "current_user_school_id", "is_channel_member", "sq_sign_in_open"];
const unexpected = callable.filter((c) => !expectedCallable.includes(c.split(":")[0]));
unexpected.length ? fail("authenticated can call rpc: " + unexpected.join(", ")) : pass(`authenticated rpc limited to helpers: ${callable.join(", ")}`);
const anonCallable = [];
for (const f of [...new Set(fns)]) {
  const r = await rest("POST", `rpc/${f}`, ANON_KEY, {});
  if (r.status !== 401 && r.status !== 403 && !(r.json?.code === "42501") && r.json?.code !== "PGRST202" && !closed("anon", f, r)) anonCallable.push(`${f}:${r.status}`);
}
anonCallable.length ? fail("anon can call rpc: " + anonCallable.join(", ")) : pass("anon can call no rpc");
// 5. forged tokens
const forged = await rest("GET", "profiles?select=*", tokenFor("s1").slice(0, -4) + "AAAA");
forged.status === 401 ? pass("forged JWT rejected") : fail("forged JWT status " + forged.status);

for (const r of results) console.log(r);
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length - failed}/${results.length} RLS checks passed`);
process.exit(failed ? 1 : 0);
