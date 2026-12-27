// Acting as someone else, and what ends it (full deepsweep 2026-12-27).
//
// A "View as" or Test Mode sign-in is a real sign-in of another person. It was
// checked when it was opened and never again: an admin who was demoted,
// removed or suspended kept the sign-ins they had opened (for up to 12
// hours), and a view of a teacher went on when the teacher joined another
// school or became the owner, where this school's admin has no say. And a view
// that had ended still worked at the API until its token ran out.
// (view-as-standing.sql, lib/viewAs.ts)
//
// The gateway keeps sign-ins (auth.sessions) the way Supabase Auth does; the
// real Supabase Auth isn't run here.
//
//   node suites/acting/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "super2", role: "super_admin", school_id: null, first_name: "Sol", last_name: "Per", email: "super2@x.test" },
  );
  return S;
}

const ctx = await makeCtx({
  name: "acting",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    gw.beforeCommit = null;
    gw.authErrors.length = 0;
    // As in a project whose tokens the API checks by signature: a sign-in that ended isn't noticed by that check.
    gw.signatureOnly = true;
    ctx.sql(`update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}'; update schools set owner_id = '${q("adminB")}' where id = '${q("sB")}';
      delete from auth.sessions; delete from view_as_sessions;
      update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex');`);
  },
});
const { call, check, expect, ok, show, sql, A, base } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();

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
const viewAs = async (viewer, who) => ok(await call("POST", `/admin/impersonate/${who}`, viewer, {}), `${viewer} views as ${who}`).session.access_token;
/** Is this view still a way in: at the sign-in service, and at the API? */
const alive = async (token) => ({ auth: (await auth("GET", "/user", token)).status, api: (await api("GET", "/auth/me", token)).status });
/** Over: a change is refused at once, a read within two seconds (the API looks again that often). */
const over = async (token, what) => {
  const w = await api("PUT", "/users/me/locale", token, { locale: "en" });
  expect(w.status === 401, `${what}: the view can still change things (${w.status})`);
  await new Promise((r) => setTimeout(r, 2100));
  const a = await alive(token);
  expect(a.auth === 403 && a.api === 401, `${what}: the view still works (sign-in service ${a.auth}, API ${a.api})`);
};
const open = async (token, what) => { const a = await alive(token); expect(a.auth === 200 && a.api === 200, `${what}: the view was ended (sign-in service ${a.auth}, API ${a.api})`); };

await check("a view that ended is refused by the API within seconds (a change at once), not when its token runs out; the viewer's own sign-in is untouched", async () => {
  const v = await viewAs("adminA", "s1");
  await open(v, "just opened");
  expect((await auth("POST", "/logout?scope=local", v)).status === 204, "leaving");
  await over(v, "after leaving");
  expect((await api("GET", "/courses", v)).status === 401, "a list is still answered");
  expect((await call("GET", "/auth/me", "adminA")).status === 200 && (await call("GET", "/auth/me", "s1")).status === 200, "the people themselves were shut out");
});

await check("a view ends when the admin who opened it is demoted, removed, or suspended; another admin's view goes on", async () => {
  for (const [how, act] of [
    ["demoted", () => call("PATCH", "/users/adminA2/role", "adminA", { role: "teacher" })],
    ["suspended", () => call("PATCH", "/super-admin/users/adminA2/suspend", "super", { suspended: true })],
    ["removed", async () => { ok(await call("PATCH", "/users/adminA2/role", "adminA", { role: "staff" }), "to staff"); return call("DELETE", "/users/adminA2", "adminA", {}); }],
  ]) {
    ctx.seed();
    const mine = await viewAs("adminA2", "tA");
    const others = await viewAs("adminA", "s2");
    ok(await act(), how);
    await over(mine, how);
    await open(others, `${how} (the owner's own view)`);
  }
});

await check("a Test Mode view ends when Test Mode is switched off, or its admin access taken back", async () => {
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("tA")}'`);
  let v = await viewAs("tA", "adminA2");
  ok(await call("PATCH", "/users/tA/test-mode", "adminA", { enabled: true, adminAccess: false }), "admin access off");
  await over(v, "admin access taken back");
  v = await viewAs("tA", "s2");
  ok(await call("PATCH", "/users/tA/test-mode", "adminA", { enabled: false }), "off");
  await over(v, "Test Mode off");
});

await check("a school admin's view ends when the person viewed joins another school or becomes an admin; a tester's when the admin viewed becomes the owner or gets an owner's power; a super admin's goes on", async () => {
  for (const [how, act] of [
    ["joined another school", () => sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sB")}', 'admin')`)],
    ["made an admin", async () => ok(await call("PATCH", "/users/tA/role", "adminA", { role: "admin" }), "promote")],
  ]) {
    ctx.seed();
    const mine = await viewAs("adminA2", "tA");
    const supers = await viewAs("super", "tA");
    await act();
    await over(mine, how);
    await open(supers, `${how} (a super admin's view)`);
  }
  for (const [how, act] of [
    ["an owner's power", async () => ok(await call("PUT", `/schools/sA/owner-powers/adminA2`, "adminA", { power: "payouts", allowed: true }), "grant")],
    ["became the owner", () => sql(`update schools set owner_id = '${u("adminA2")}' where id = '${u("sA")}'`)],
  ]) {
    ctx.seed();
    sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("s2")}'`);
    const mine = await viewAs("s2", "adminA2");
    const supers = await viewAs("super", "adminA2");
    await act();
    await over(mine, how);
    await open(supers, `${how} (a super admin's view)`);
  }
});

await check("a super admin's views end when they stop being one, or are suspended", async () => {
  let v = await viewAs("super2", "s1");
  ok(await call("PATCH", "/super-admin/users/super2/suspend", "super", { suspended: true }), "suspend");
  await over(v, "suspended");
  ctx.seed();
  v = await viewAs("super2", "s1");
  sql(`update profiles set role = 'student' where id = '${u("super2")}'`);
  await over(v, "no longer a super admin");
});

await check("nothing else ends a view: the person's school switch, a course, a mark, an unrelated member's change", async () => {
  const v = await viewAs("adminA", "s1");
  ok(await call("PATCH", "/users/tA2/role", "adminA", { role: "staff" }), "someone else's role");
  sql(`update profiles set first_name = 'Sammy', online_at = now() where id = '${u("s1")}'`);
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cA2")}', '${u("s2")}', 'active') on conflict do nothing`);
  await open(v, "unrelated changes");
});

process.exit(ctx.finish() ? 1 : 0);
