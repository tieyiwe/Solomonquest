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
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { alias, tokenFor } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { SERVICE_KEY } from "../../keys.mjs";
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

// ─── Second look (same sweep) ───────────────────────────────────────────────

const pgrst = async (path, token) => {
  const r = await fetch(`http://127.0.0.1:${gw.port}/rest/v1${path}`, { headers: { authorization: `Bearer ${token}`, apikey: token } });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json };
};

await check("one view at a time: a view can't open another, which would run in the viewed person's name and outlive the viewer's rights", async () => {
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("s2")}'`);
  for (const viewer of ["s2", "super"]) {
    const v = await viewAs(viewer, "adminA2");
    const r = await api("POST", `/admin/impersonate/${u("s1")}`, v, {});
    expect(r.status === 403 && r.json.code === "view_as_nested", `${viewer}: a view inside a view answered ${show(r)}`);
  }
  expect(one(`select count(*) from view_as_sessions where viewed_by = '${u("adminA2")}'`) === "0", "a view was opened in the viewed admin's name");
  await viewAs("adminA2", "s1"); // the admin themself still can
});

await check("two copies of the server: what one learned a moment ago about an admin or a view doesn't let the other's change through late", async () => {
  // A second copy of the app in this process, with its own short memory of who is who.
  const second = (await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=2")).app.listen(0);
  const on2 = async (method, p, token, body) => {
    const r = await fetch(`http://127.0.0.1:${second.address().port}/api${p}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const mine = tokenFor("adminA2");
    const v = await viewAs("adminA2", "tA");
    expect((await on2("GET", "/auth/me", v)).status === 200 && (await on2("GET", "/users", mine)).status === 200, "the second copy doesn't know them");
    ok(await call("PATCH", "/users/adminA2/role", "adminA", { role: "teacher" }), "demoted at the first copy");
    const w = await on2("PUT", "/users/me/locale", v, { locale: "en" });
    expect(w.status === 401, `the ended view changed something at the second copy (${w.status})`);
    const again = await on2("POST", `/admin/impersonate/${u("tA")}`, mine, {});
    expect(again.status === 403, `the second copy still took them for an admin and opened a view (${again.status})`);
    expect(one("select count(*) from view_as_sessions where ended_at is null") === "0", "a view is open");
    await new Promise((r) => setTimeout(r, 2100));
    expect((await on2("GET", "/auth/me", v)).status === 401, "the ended view still reads at the second copy");
  } finally {
    second.close();
  }
});

await check("someone locked out can't be viewed: the sign-in page would sign the viewer out with them", async () => {
  sql(`update profiles set is_suspended = true where id = '${u("s1")}'; insert into school_member_suspensions (school_id, user_id) values ('${u("sA")}', '${u("s2")}') on conflict do nothing`);
  for (const [viewer, who] of [["adminA", "s1"], ["super", "s1"], ["adminA", "s2"], ["super", "s2"]]) {
    const r = await call("POST", `/admin/impersonate/${who}`, viewer, {});
    expect(r.status === 409 && r.json.code === "view_as_locked", `${viewer} -> ${who}: ${show(r)}`);
  }
  sql(`update schools set is_active = false where id = '${u("sB")}'`);
  const r = await call("POST", `/admin/impersonate/sB1`, "super", {});
  expect(r.status === 409, `in a suspended school: ${show(r)}`);
});

await check("a demotion that lands while a view is being opened: no view is handed out, and none stays open", async () => {
  const wait = gw.generatedLinks.length;
  // The sign-in service answers slowly; meanwhile the viewer loses the role.
  sql(`create or replace function sq_test_demote() returns trigger language plpgsql as $$ begin
      update public.school_memberships set role = 'teacher' where user_id = '${u("adminA2")}'; update public.profiles set role = 'teacher' where id = '${u("adminA2")}'; return new; end $$;
    create trigger sq_test_demote before insert on auth.sessions for each row execute function sq_test_demote()`);
  let r;
  try { r = await call("POST", "/admin/impersonate/s1", "adminA2", {}); }
  finally { sql("drop trigger if exists sq_test_demote on auth.sessions; drop function if exists sq_test_demote()"); }
  expect(gw.generatedLinks.length > wait, "the view never got as far as the sign-in service: nothing was tested");
  expect(r.status === 403 && !r.json.session, `someone who is no longer an admin was given a view: ${show(r)}`);
  expect(one(`select count(*) from auth.sessions where user_id = '${u("s1")}'`) === "0", "the view's sign-in was left open");
});

await check("viewing someone who hasn't set up their account leaves it as it was: not signed in, not confirmed, and the link in their mailbox still works", async () => {
  sql(`update auth.users set email_confirmed_at = null, last_sign_in_at = null, recovery_token = '' where id = '${u("s1")}'`);
  const link = (await auth("POST", "/admin/generate_link", SERVICE_KEY, { type: "recovery", email: "s1@x.test", redirectTo: "http://localhost/auth/reset-password" })).json.action_link;
  expect(!!link, "no set-up link");
  const v = await viewAs("adminA", "s1");
  await open(v, "the view itself");
  expect(one(`select coalesce(email_confirmed_at::text, '-') || coalesce(last_sign_in_at::text, '-') from auth.users where id = '${u("s1")}'`) === "--", "the view counts as the student having signed in and confirmed their address");
  const opened = await fetch(link, { redirect: "manual" });
  expect(/access_token=/.test(opened.headers.get("location") ?? ""), `the student's set-up link stopped working: ${opened.headers.get("location")}`);
  // Someone who did sign in keeps their own date; one who signs in during the view keeps that.
  sql(`update auth.users set email_confirmed_at = '2026-01-02', last_sign_in_at = '2026-01-03' where id = '${u("s2")}'`);
  await viewAs("adminA", "s2");
  expect(one(`select last_sign_in_at::date::text from auth.users where id = '${u("s2")}'`) === "2026-01-03", "the date of their last sign-in became the view's");
});

await check("a view adds no way of its own into the account (a code app would also stop the owner's new passwords); the person themself can", async () => {
  const v = await viewAs("adminA", "s1");
  const r = await auth("POST", "/factors", v, { friendly_name: "mine" });
  expect(r.status >= 400 && one("select count(*) from auth.mfa_factors") === "0", `the viewer's code app was registered: ${show(r)}`);
  await auth("POST", "/logout?scope=local", v);
  const own = (await auth("POST", "/token?grant_type=password", null, { email: "s1@x.test", password: "pw-s1@x.test" })).json.access_token;
  expect((await auth("POST", "/factors", own, { friendly_name: "my phone" })).status === 200, "the person themself was refused");
  sql("delete from auth.mfa_factors");
});

await check("an ended view reads nothing more straight from the database, nor changes files; the person themself does", async () => {
  sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body) values ('${u("sA")}', '${u("tA")}', '${u("s1")}', 'Private', 'for Sam only')`);
  const read = async (t) => { const n = {}; for (const [k, p] of [["messages", "/internal_messages?select=id"], ["profile", "/profiles?select=id"]]) n[k] = (await pgrst(p, t)).json?.length ?? -1; return n; };
  const v = await viewAs("adminA", "s1");
  const during = await read(v);
  expect(during.messages === 1 && during.profile === 1, `during the view: ${JSON.stringify(during)} (nothing would be tested)`);
  await auth("POST", "/logout?scope=local", v);
  const after = await read(v);
  expect(after.messages === 0 && after.profile === 0, `after the view ended its token still reads ${JSON.stringify(after)}`);
  const own = (await auth("POST", "/token?grant_type=password", null, { email: "s1@x.test", password: "pw-s1@x.test" })).json.access_token;
  expect((await read(own)).messages === 1, "the person themself reads nothing any more");
  expect(one("select count(*) from pg_policies where policyname = 'sq_ended_views_out' and tablename = 'objects'") === "1", "files have no such rule");
});

await check("what is done during a view is logged with the name of the person at the keyboard, and isn't the viewed person's own visit", async () => {
  sql(`update profiles set online_at = null; delete from user_activity_days; delete from platform_audit_log; delete from school_change_log`);
  const v = await viewAs("super", "adminA2");
  ok(await api("PATCH", `/users/${u("tA")}/role`, v, { role: "staff" }), "a change");
  expect((await api("POST", "/activity-log", v, { action: "login" })).status === 201, "login");
  await ctx.quiet?.();
  await new Promise((r) => setTimeout(r, 400));
  expect(one("select count(*) from platform_audit_log where action = 'login'") === "0", "the view was logged as the viewed person signing in");
  expect(one(`select coalesce(online_at::text, '-') from profiles where id = '${u("adminA2")}'`) === "-" && one(`select count(*) from user_activity_days where user_id = '${u("adminA2")}'`) === "0", "the viewed person counts as online today");
  const log = ok(await call("GET", "/activity-log", "adminA"), "the school's log").entries.find((e) => e.action === "user.role_changed");
  expect(log?.viewAs?.helper === "Sue Per" && log.viewAs.account === "Abe Second", `the school's log doesn't say who did it: ${JSON.stringify(log?.viewAs)}`);
  expect(one(`select count(*) from school_change_log where view_as is not null and user_id = '${u("adminA2")}'`) === "1", "the change log doesn't mark it");
  ok(await call("PATCH", `/users/tA/role`, "adminA2", { role: "teacher" }), "their own change");
  await new Promise((r) => setTimeout(r, 300));
  const own = ok(await call("GET", "/activity-log", "adminA"), "log").entries.find((e) => e.action === "user.role_changed");
  expect(own.viewAs === null, "the admin's own change is shown as someone else's");
});

await check("the reset link an admin sends opens the page where a new password is chosen", async () => {
  gw.generatedLinks.length = 0;
  ok(await call("POST", "/users/s1/reset-password", "adminA", {}), "send");
  const to = gw.generatedLinks.at(-1)?.options.redirectTo ?? "";
  expect(/\/auth\/reset-password$/.test(to), `the link leads to "${to}"`);
});

await check("a school admin's view of someone who is put on the platform team ends at once (super admin or supervisor)", async () => {
  for (const [who, change] of [["tA", async () => ok(await call("PATCH", "/super-admin/users/tA/role", "super", { role: "super_admin" }), "promote")], ["s2", async () => sql(`update profiles set role = 'platform_supervisor', school_id = null where id = '${u("s2")}'`)]]) {
    const v = await viewAs("adminA", who);
    await change();
    await over(v, who);
  }
});

await check("someone who signed up with another person's address doesn't get the platform console when that person is invited to it", async () => {
  // The stranger's sign-up: never confirmed, no school, a password only they know.
  sql(`update profiles set role = null, school_id = null where id = '${u("s3")}'; delete from school_memberships where user_id = '${u("s3")}';
    update auth.users set email_confirmed_at = null, last_sign_in_at = null where id = '${u("s3")}'`);
  const invited = await call("POST", "/super-admin/platform-team/invite", "super", { email: "s3@x.test", firstName: "Real", lastName: "Person" });
  expect(invited.status === 201 && invited.json.link.kind === "set_up", `invite: ${show(invited)}`);
  await fetch(invited.json.link.url, { redirect: "manual" }); // the invited person opens the link: the address is confirmed
  const r = await auth("POST", "/token?grant_type=password", null, { email: "s3@x.test", password: "pw-s3@x.test" });
  expect(r.status !== 200, "the stranger's password opens the supervisor's account");
  // Someone who confirmed their address keeps the password they have.
  sql(`update profiles set role = null, school_id = null where id = '${u("s2")}'; delete from school_memberships where user_id = '${u("s2")}'; update auth.users set email_confirmed_at = now(), last_sign_in_at = now() where id = '${u("s2")}'`);
  expect((await call("POST", "/super-admin/platform-team/invite", "super", { email: "s2@x.test" })).status === 201, "invite 2");
  expect((await auth("POST", "/token?grant_type=password", null, { email: "s2@x.test", password: "pw-s2@x.test" })).status === 200, "a confirmed account lost its password");
});

await check("Test Mode ends with the role it was given for: someone demoted or given another role opens no new view, whoever changed it", async () => {
  const flags = (a) => one(`select test_mode_enabled::text || '|' || test_mode_admin_access::text from profiles where id = '${u(a)}'`);
  for (const [who, how, act] of [
    ["adminA2", "an admin (who had given it to herself) demoted by the owner", () => call("PATCH", "/users/adminA2/role", "adminA", { role: "staff" })],
    ["tA", "a teacher made a student in bulk", () => call("POST", "/bulk/users/role", "adminA", { ids: [u("tA")], role: "student" })],
    ["adminA2", "demoted by a super admin", () => call("PATCH", "/users/adminA2/role", "super", { role: "teacher" })],
    ["adminA2", "demoted in the platform console", () => call("PATCH", "/super-admin/users/adminA2/role", "super", { role: "student" })],
    ["tA2", "a teacher who took up an invitation as staff", () => { sql(`insert into invitations (school_id, email, role, token, status, expires_at) values ('${u("sA")}', 'tA2@x.test', 'staff', 'tok-role', 'pending', now() + interval '1 day')`); return call("POST", "/invitations/accept/tok-role", "tA2", {}); }],
    ["super2", "a super admin made a teacher", () => call("PATCH", "/super-admin/users/super2/role", "super", { role: "teacher" })],
  ]) {
    ctx.seed();
    // Somebody to view as: an admin who isn't the owner.
    ok(await call("PATCH", "/users/stA/role", "adminA", { role: "admin" }), "another admin");
    if (who === "super2") sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u(who)}'`);
    else ok(await call("PATCH", `/users/${who}/test-mode`, who.startsWith("tA") ? "adminA" : who, { enabled: true, adminAccess: true }), "Test Mode");
    ok(await act(), how);
    expect(flags(who) === "false|false", `${how}: Test Mode stayed on (${flags(who)})`);
    if (who === "super2") continue;
    // (An invitation adds the role: a teacher who also helps as staff keeps teaching.)
    if (who.startsWith("tA") && !/invitation/.test(how)) expect(one(`select count(*) from courses where teacher_id = '${u(who)}'`) === "0", `${how}: still the teacher of a course`);
    const r = await call("POST", "/admin/impersonate/stA", who, {});
    expect(r.status === 403, `${how}: opened an admin's sign-in: ${r.status}`);
  }
  // The same role again changes nothing.
  ctx.seed();
  ok(await call("PATCH", "/users/tA/test-mode", "adminA", { enabled: true, adminAccess: true }), "Test Mode");
  ok(await call("PATCH", "/users/tA/role", "adminA", { role: "teacher" }), "same role");
  expect(flags("tA") === "true|true", "the same role took Test Mode away");
});

process.exit(ctx.finish() ? 1 : 0);
