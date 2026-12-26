// Safety suite (the owner's decisions of 2026-12-26): what one click or one
// open door must not be able to do. Each check failed before its feature.
//
//   * view as:  no new password or sign-in e-mail from a view of someone's
//               account, and the person's own reset still works at once
//               (view-as-credentials.sql, lib/viewAs.ts)
//
// The gateway keeps sign-ins (auth.sessions) and changes passwords the way
// Supabase Auth does: every other sign-in ends in the same transaction. The
// real Supabase Auth isn't run here.
//
//   node suites/safety/run.mjs [filter]
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: true });
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "ownC", role: "admin", school_id: "sC", first_name: "Gia", last_name: "Owner", email: "ownc@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    // Works at Alpha now, also a teacher at Beta; an account with a role and no school.
    { id: "two", role: "teacher", school_id: "sA", first_name: "Tess", last_name: "Two", email: "two@x.test" },
    { id: "lost", role: "teacher", school_id: null, first_name: "Lou", last_name: "Lost", email: "lost@x.test" },
  );
  return S;
}

const ctx = await makeCtx({
  name: "safety",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    gw.beforeCommit = null;
    gw.authErrors.length = 0;
    ctx.sql(`update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}'; update schools set owner_id = '${q("ownC")}' where id = '${q("sC")}';
      insert into school_memberships (user_id, school_id, role) values ('${q("two")}', '${q("sB")}', 'teacher') on conflict do nothing;
      insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array['users.view']) on conflict (user_id) do update set permissions = excluded.permissions;
      delete from auth.sessions; delete from view_as_sessions;
      update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex');`);
  },
});
const { call, check, allow500, expect, ok, show, sql, A, base } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();

// ── talking to the sign-in service, as a browser does ───────────────────────
const auth = async (method, path, token, body) => {
  const r = await fetch(`http://127.0.0.1:${gw.port}/auth/v1${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : null };
};
const api = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json };
};
const signIn = async (who, pw = `pw-${one(`select email from auth.users where id = '${u(who)}'`)}`) => (await auth("POST", "/token?grant_type=password", null, { email: one(`select email from auth.users where id = '${u(who)}'`), password: pw }));
const viewAs = async (viewer, who) => ok(await call("POST", `/admin/impersonate/${who}`, viewer, {}), `${viewer} views as ${who}`).session.access_token;
const hash = (who) => one(`select encrypted_password from auth.users where id = '${u(who)}'`);
const pwIs = (who, pw) => hash(who) === crypto.createHash("sha256").update(pw).digest("hex");
const views = (who) => Number(one(`select count(*) from auth.sessions s join view_as_sessions v on v.session_id = s.id where s.user_id = '${u(who)}'`));
const serviceKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY;

await check("view as: the sign-in of a view can't set a new password, ask for another e-mail or phone; nothing changes and the viewer gets no way in", async () => {
  for (const [viewer, who] of [["adminA", "s1"], ["super", "adminB"], ["super", "two"], ["super", "lost"]]) {
    const v = await viewAs(viewer, who);
    const before = hash(who);
    const r = await auth("PUT", "/user", v, { password: "taken-over-1" });
    expect(r.status === 500 && hash(who) === before, `${viewer} set ${who}'s password: ${r.status}`);
    const m = await auth("PUT", "/user", v, { email: "mine@evil.test" });
    expect(m.status === 500 && one(`select coalesce(email_change, '') from auth.users where id = '${u(who)}'`) === "", `${viewer} asked for another address of ${who}: ${m.status}`);
    expect((await signIn(who, "taken-over-1")).status === 400, `the new password works for ${who}`);
    expect((await auth("GET", "/user", v)).status === 200, "the view itself broke");
  }
});

await check("view as: Test Mode is a view too, and so is one renewed with its refresh token", async () => {
  sql(`update profiles set test_mode_enabled = true where id = '${u("tA")}'`);
  const s = ok(await call("POST", "/admin/impersonate/s2", "tA", {}), "Test Mode").session;
  expect((await auth("PUT", "/user", s.access_token, { password: "taken-over-1" })).status === 500, "Test Mode changed a password");
  const again = await auth("POST", "/token?grant_type=refresh_token", null, { refresh_token: s.refresh_token.replace("s2", u("s2")) }); // answers name people by their alias
  expect(again.status === 200, `renewing: ${show(again)} ${s.refresh_token}`);
  expect((await auth("PUT", "/user", again.json.access_token, { password: "taken-over-1" })).status === 500, "a renewed view changed a password");
});

await check("view as: the person's own change, their forgotten-password link and the server's reset work at once during a view, and end it", async () => {
  // Their own sign-in.
  let v = await viewAs("adminA", "s1");
  const own = (await signIn("s1")).json.access_token;
  expect((await auth("PUT", "/user", own, { password: "my-own-new-1" })).status === 200 && pwIs("s1", "my-own-new-1"), `own change: ${gw.authErrors}`);
  expect(views("s1") === 0 && (await auth("GET", "/user", v)).status === 403, "the view outlived the person's new password");
  expect((await auth("PUT", "/user", v, { password: "taken-over-1" })).status === 403 && pwIs("s1", "my-own-new-1"), "the ended view changed it back");
  // The link from their e-mail: a sign-in of its own that isn't a view.
  v = await viewAs("adminA", "s2");
  const link = await auth("POST", "/admin/generate_link", serviceKey(), { type: "recovery", email: "s2@x.test" });
  const rec = await auth("POST", "/verify", null, { type: "recovery", token_hash: link.json.hashed_token });
  expect((await auth("PUT", "/user", rec.json.access_token, { password: "forgot-it-1" })).status === 200 && pwIs("s2", "forgot-it-1"), `forgotten password: ${gw.authErrors}`);
  // The server (service role); the last view of them ended a minute ago.
  sql(`update view_as_sessions set ended_at = now() - interval '61 seconds' where ended_at is not null`);
  v = await viewAs("adminA", "s2");
  const reset = await auth("PUT", `/admin/users/${u("s2")}`, serviceKey(), { password: "by-the-server-1" });
  expect(reset.status === 200 && pwIs("s2", "by-the-server-1"), `reset by the server: ${show(reset)}`);
  expect(views("s2") === 0, "the view outlived the server's reset");
});

await check("view as: leaving it ends the sign-in at once; a change sent a moment before leaving is refused too; a minute later the person is free", async () => {
  const v = await viewAs("adminA", "s1");
  const before = hash("s1");
  // The change is still being worked out when the viewer leaves.
  gw.beforeCommit = async () => { gw.beforeCommit = null; expect((await auth("POST", "/logout?scope=local", v)).status === 204, "leaving"); };
  const r = await auth("PUT", "/user", v, { password: "taken-over-1" });
  expect(r.status === 500 && hash("s1") === before, `sent just before leaving: ${r.status}`);
  expect(views("s1") === 0, "still open after leaving");
  expect(one(`select user_id::text from view_as_sessions where ended_at is not null`) === u("s1"), "the end wasn't noted");
  sql(`update view_as_sessions set ended_at = now() - interval '61 seconds'`);
  const own = (await signIn("s1")).json.access_token;
  expect((await auth("PUT", "/user", own, { email: "new@x.test" })).status === 200, `own e-mail a minute after: ${gw.authErrors}`);
});

await check("view as: changing one's own e-mail ends the views of it first; a view, a help tab or an assist tab can't do that; an address already waiting is still confirmed", async () => {
  const v = await viewAs("adminA", "s1");
  const own = (await signIn("s1")).json.access_token;
  expect((await auth("PUT", "/user", own, { email: "new@x.test" })).status === 500, "a new address during a view went through");
  const no = await api("POST", "/me/end-views", v);
  expect(no.status === 403 && no.json.code === "view_as" && views("s1") === 1, `from the view: ${show(no)}`);
  expect((await api("POST", "/me/end-views", (await signIn("s2")).json.access_token)).json.ended === 0 && views("s1") === 1, "someone else ended it");
  const yes = await api("POST", "/me/end-views", own);
  expect(yes.status === 200 && yes.json.ended === 1 && views("s1") === 0, `own: ${show(yes)}`);
  expect((await auth("PUT", "/user", own, { email: "new@x.test" })).status === 200, `then the address: ${gw.authErrors}`);
  // The link in the mail is opened while someone views the account again.
  await viewAs("adminA", "s1");
  sql(`update auth.users set email = 'new@x.test', email_change = '' where id = '${u("s1")}'`);
  expect(one(`select email from profiles where id = '${u("s1")}'`) === "new@x.test", "a confirmed address didn't arrive");
});

await check("view as: one left open is ended by the scheduled work after 12 hours, not before; a new one is untouched", async () => {
  const old = await viewAs("adminA", "s1"); const fresh = await viewAs("adminA", "s2");
  sql(`update view_as_sessions set created_at = now() - interval '11 hours 50 minutes'`);
  const run = async () => { const r = await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET, authorization: `Bearer ${process.env.CRON_SECRET}` } }); expect(r.status < 300, `scheduled work: ${r.status}`); };
  await run();
  expect(views("s1") === 1 && views("s2") === 1, "ended too early");
  sql(`update view_as_sessions set created_at = now() - interval '12 hours 1 minute' where user_id = '${u("s1")}'`);
  await run();
  expect(views("s1") === 0 && views("s2") === 1, `open now: ${views("s1")}, ${views("s2")}`);
  expect((await auth("GET", "/user", old)).status === 403 && (await auth("GET", "/user", fresh)).status === 200, "the wrong one ended");
});

await check("view as: never an outage: signing in, up and renewing work with the table gone, and a password change goes through as before; no data tells a signed-in user", async () => {
  await viewAs("adminA", "s1");
  expect((await signIn("s1")).status === 200, "signing in during a view");
  const denied = one(`select has_table_privilege('authenticated', 'view_as_sessions', 'select')::text || has_function_privilege('authenticated', 'end_view_sign_ins(uuid, interval)', 'execute')::text || has_function_privilege('anon', 'end_view_sign_ins(uuid, interval)', 'execute')::text`);
  expect(denied === "falsefalsefalse", `open to the browser: ${denied}`);
  sql(`alter table view_as_sessions rename to view_as_gone`);
  try {
    const own = await signIn("s1");
    expect(own.status === 200, "signing in without the table");
    expect((await auth("PUT", "/user", own.json.access_token, { password: "still-works-1" })).status === 200 && pwIs("s1", "still-works-1"), `without the table: ${gw.authErrors}`);
    expect((await auth("POST", "/signup", null, { email: "fresh@x.test", password: "abc-12345" })).status === 200, "signing up");
    expect((await auth("POST", "/logout?scope=local", own.json.access_token)).status === 204, "signing out");
  } finally { sql(`alter table view_as_gone rename to view_as_sessions`); }
});

void allow500;
process.exit(ctx.finish() ? 1 : 0);
