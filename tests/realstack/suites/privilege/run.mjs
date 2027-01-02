// Privilege suite (deepsweep 2026-12-22): who may do what to whom, beyond the
// tenant checks. Each check failed before its fix unless it says "regression".
//
//   * owner versus admin: another admin can't change the owner's role,
//     profile, Test Mode or password, view as them, take the school over or
//     mass-assigned owner fields are ignored; a deletion request counts
//     the school's students and teachers by membership
//   * a demotion (school admin, bulk, platform console) takes the person off
//     their courses; a supervisor never takes a live school's owner off admin;
//     a parent account is never given another role
//   * teachers: no placing students into programs, no list of the whole
//     school (own students only), no contact details of people they don't teach
//   * what a school's people learn about the school itself (GET /schools/my)
//   * platform supervisors: every grantable permission opens exactly its own
//     console routes; super-admin-only routes stay closed whatever is granted
//
// Cast (plus seed-core's): adminA owns Alpha, adminA2 is a second admin;
// stA staff; sup a supervisor; super; Gamma (sC) is an empty school owned by
// ownC with a second admin adC2 and a student member working at Alpha.
//
//   node suites/privilege/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { gw } from "../../gateway.mjs";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);

function seedObject() {
  const S = coreSeed();
  S.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: true });
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test", phone: "+15550001" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "ownC", role: "admin", school_id: "sC", first_name: "Gia", last_name: "Owner", email: "ownc@x.test" },
    { id: "adC2", role: "admin", school_id: "sC", first_name: "Gus", last_name: "Second", email: "adc2@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
  );
  S.programs = [{ id: "progA", school_id: "sA", name: "Program A", code: "PA" }];
  S.courses.push({ id: "cP", school_id: "sA", teacher_id: "tA2", title: "Program course", is_published: true, program_id: "progA" });
  return S;
}

const ctx = await makeCtx({
  name: "privilege",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}';
             update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.role = 'admin';
             update schools set owner_id = '${q("ownC")}' where id = '${q("sC")}';
             update profiles set phone = '+15550009' where id = '${q("adminA")}';
             insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array['users.view','users.change_role','users.suspend'])
               on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const profile = (a) => one(`select concat_ws('|', role, first_name, coalesce(phone, '-'), test_mode_enabled, test_mode_admin_access) from profiles where id = '${u(a)}'`);
const ownerOf = (s) => A.toA.get(one(`select owner_id from schools where id = '${u(s)}'`));
const teacherOf = (c) => { const t = one(`select coalesce(teacher_id::text, '-') from courses where id = '${u(c)}'`); return t === "-" ? null : A.toA.get(t); };

// ── owner versus admin ─────────────────────────────────────────────────────

await check("owner: another admin can't edit the owner's profile, set Test Mode on them or send them a password reset", async () => {
  const before = profile("adminA");
  const edit = await call("PATCH", "/users/adminA", "adminA2", { firstName: "Pwned", phone: "+1999" });
  expect(edit.status === 403 && edit.json?.code === "school_owner", `edit the owner's profile: ${show(edit)}`);
  const tm = await call("PATCH", "/users/adminA/test-mode", "adminA2", { enabled: true, adminAccess: true });
  expect(tm.status === 403 && tm.json?.code === "school_owner", `Test Mode on the owner: ${show(tm)}`);
  emails.length = 0;
  const reset = await call("POST", "/users/adminA/reset-password", "adminA2", {});
  expect(reset.status === 403 && reset.json?.code === "school_owner", `reset the owner's password: ${show(reset)}`);
  expect(!emails.length, `a reset e-mail went out: ${JSON.stringify(emails.map((e) => e.to))}`);
  expect(profile("adminA") === before, `the owner's account changed: ${profile("adminA")}`);
  // The owner themselves, the owner on another admin, and a super admin still can.
  ok(await call("PATCH", "/users/adminA", "adminA", { firstName: "Adaline" }), "owner edits their own profile");
  ok(await call("PATCH", "/users/adminA2", "adminA", { firstName: "Abel" }), "owner edits another admin");
  ok(await call("POST", "/users/adminA2/reset-password", "adminA", {}), "owner sends another admin a reset");
  ok(await call("PATCH", "/users/adminA", "super", { firstName: "Ada" }), "super admin edits the owner");
  // Other members are an admin's to manage as before.
  ok(await call("PATCH", "/users/s1", "adminA2", { firstName: "Sammy" }), "admin edits a student");
  ok(await call("POST", "/users/tA/reset-password", "adminA2", {}), "admin sends a teacher a reset");
});

await check("owner (regression): another admin can't demote, delete, view as or replace the owner; owner fields in a body are ignored", async () => {
  for (const [what, r] of [
    ["demote", await call("PATCH", "/users/adminA/role", "adminA2", { role: "teacher" })],
    ["delete", await call("DELETE", "/users/adminA", "adminA2")],
    ["view as", await call("POST", "/admin/impersonate/adminA", "adminA2", {})],
    ["transfer", await call("POST", "/schools/sA/ownership-transfer", "adminA2", { newOwnerId: u("adminA2"), password: "x" })],
    ["grant super admin", await call("PATCH", "/users/tA/role", "adminA2", { role: "super_admin" })],
    ["grant supervisor", await call("PATCH", "/users/tA/role", "adminA2", { role: "platform_supervisor" })],
    ["own role", await call("PATCH", "/users/adminA2/role", "adminA2", { role: "super_admin" })],
    ["suspend the school", await call("PATCH", "/schools/sA", "adminA2", { isActive: false })],
  ]) expect(r.status >= 400 && r.status < 500, `${what}: ${show(r)}`);
  const bulk = ok(await call("POST", "/bulk/users/role", "adminA2", { ids: [u("adminA")], role: "student" }), "bulk role");
  expect(bulk.succeeded === 0, `bulk demote of the owner: ${JSON.stringify(bulk)}`);
  const bulkDel = ok(await call("POST", "/bulk/users/delete", "adminA2", { ids: [u("adminA")], confirmCount: 1 }), "bulk delete");
  expect(bulkDel.succeeded === 0, `bulk delete of the owner: ${JSON.stringify(bulkDel)}`);
  await call("PATCH", "/schools/sA", "adminA2", { owner_id: u("adminA2"), ownerId: u("adminA2"), name: "Alpha" });
  await call("PUT", "/schools/sA/branding", "adminA2", { owner_id: u("adminA2"), ownerId: u("adminA2"), tagline: "x" });
  await call("PATCH", "/users/adminA2", "adminA2", { role: "super_admin", school_id: u("sB"), is_suspended: false, test_mode_admin_access: true, firstName: "Abe" });
  expect(ownerOf("sA") === "adminA", `owner now: ${ownerOf("sA")}`);
  expect(profile("adminA").startsWith("admin|Ada|"), `owner's account: ${profile("adminA")}`);
  expect(profile("adminA2") === "admin|Abe|+15550001|f|f", `second admin's account: ${profile("adminA2")}`);
  expect(one(`select is_active from schools where id = '${u("sA")}'`) === "t", "school suspended by its admin");
});

await check("deletion request: students and teachers working in another of their schools still count; only this school's admins ask", async () => {
  // A student of Gamma who is working in Alpha right now is still Gamma's student.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s3")}', '${u("sC")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role`);
  const blocked = await call("POST", "/schools/sC/request-deletion", "ownC", { reason: "closing" });
  expect(blocked.status === 400 && /1 active student\b/.test(blocked.text), `with a student member working elsewhere: ${show(blocked)}`);
  sql(`update school_memberships set role = 'teacher' where user_id = '${u("s3")}' and school_id = '${u("sC")}'`);
  const blocked2 = await call("POST", "/schools/sC/request-deletion", "ownC", { reason: "closing" });
  expect(blocked2.status === 400 && /1 teacher\b/.test(blocked2.text), `with a teacher member working elsewhere: ${show(blocked2)}`);
  expect(one(`select count(*) from school_deletion_requests`) === "0", "a request was stored");
  sql(`delete from school_memberships where user_id = '${u("s3")}' and school_id = '${u("sC")}'`);
  // Another school's owner, a teacher, a supervisor, a super admin (who deletes from the console): never.
  for (const who of ["adminA", "tA", "sup", "s1", "super"]) expect((await call("POST", "/schools/sC/request-deletion", who, {})).status === 403, `${who} asked for Gamma's deletion`);
  ok(await call("POST", "/schools/sC/request-deletion", "ownC", { reason: "closing" }), "the owner asks", 201);
});

// ── demotions ──────────────────────────────────────────────────────────────

await check("demotion: a teacher made a student or staff member is taken off this school's courses (single, bulk and console)", async () => {
  expect(teacherOf("cA") === "tA" && teacherOf("cA2") === "tA2", "seed");
  ok(await call("PATCH", "/users/tA/role", "adminA", { role: "student" }), "demote tA");
  expect(teacherOf("cA") === null, `still the teacher of record after PATCH /users/:id/role: ${teacherOf("cA")}`);
  const bulk = ok(await call("POST", "/bulk/users/role", "adminA", { ids: [u("tA2")], role: "staff" }), "bulk demote tA2");
  expect(bulk.succeeded === 1 && teacherOf("cA2") === null && teacherOf("cP") === null, `after the bulk change: ${teacherOf("cA2")} / ${teacherOf("cP")}`);
  ok(await call("PATCH", "/super-admin/users/tB/role", "sup", { role: "student" }), "console demote tB");
  expect(teacherOf("cB") === null, `still the teacher of record after the console change: ${teacherOf("cB")}`);
  // A promotion, or teacher to admin, keeps the courses.
  ctx.seed();
  ok(await call("PATCH", "/users/tA/role", "adminA", { role: "admin" }), "promote tA");
  expect(teacherOf("cA") === "tA", "a promoted teacher lost their course");
});

await check("demotion: a supervisor can't take a live school's owner off admin (ownership moves first)", async () => {
  const r = await call("PATCH", "/super-admin/users/adminA/role", "sup", { role: "student" });
  expect(r.status === 409 && r.json?.code === "owns_school" && r.json.schools?.[0]?.name === "Alpha", `a supervisor demoted the owner: ${show(r)}`);
  expect(profile("adminA").startsWith("admin|") && ownerOf("sA") === "adminA", `owner's role: ${profile("adminA")}`);
  // Keeping them an admin, or another school's owner working elsewhere, isn't held back.
  ok(await call("PATCH", "/super-admin/users/adminA/role", "sup", { role: "admin" }), "owner stays admin");
  // An owner whose school is archived (deleted) isn't held back by it.
  sql(`update schools set deleted_at = now() where id = '${u("sC")}'`);
  ok(await call("PATCH", "/super-admin/users/ownC/role", "sup", { role: "teacher" }), "owner of an archived school");
  // Once ownership has moved, the previous owner can be given another role by the supervisor.
  // (the database step of a transfer; suites/ownership-transfer covers the routes)
  sql(`select public.override_ownership_transfer('${u("sA")}', '${u("adminA2")}', '${u("super")}')`);
  expect(ownerOf("sA") === "adminA2", "ownership moved");
  ok(await call("PATCH", "/super-admin/users/adminA/role", "sup", { role: "teacher" }), "demote the previous owner");
});

await check("demotion: not even a super admin takes a live school's owner off admin (console and Users route, any role that isn't admin, supervisor included); the recorded override moves ownership first", async () => {
  for (const [path, role] of [["/super-admin/users/adminA/role", "teacher"], ["/super-admin/users/adminA/role", "student"], ["/users/adminA/role", "teacher"], ["/users/adminA/role", "staff"]]) {
    const r = await call("PATCH", path, "super", { role });
    expect(r.status === 409 && r.json?.code === "owns_school" && r.json.schools?.[0]?.name === "Alpha", `${path} -> ${role}: ${show(r)}`);
  }
  // Supervisor: never through these routes.
  for (const path of ["/super-admin/users/adminA/role", "/users/adminA/role"]) expect((await call("PATCH", path, "super", { role: "platform_supervisor" })).status === 400, `${path}: supervisor`);
  expect(profile("adminA").startsWith("admin|") && ownerOf("sA") === "adminA", `owner's role: ${profile("adminA")}`);
  expect(sql(`select role from school_memberships where user_id = '${u("adminA")}' and school_id = '${u("sA")}'`).trim() === "admin", "their membership changed");
  // Another admin of the school isn't held back, nor the owner once ownership has moved.
  ok(await call("PATCH", "/super-admin/users/adminA2/role", "super", { role: "teacher" }), "an admin who isn't the owner");
  ok(await call("PATCH", "/super-admin/users/adminA2/role", "super", { role: "admin" }), "back to admin");
  sql(`select public.override_ownership_transfer('${u("sA")}', '${u("adminA2")}', '${u("super")}')`);
  ok(await call("PATCH", "/super-admin/users/adminA/role", "super", { role: "teacher" }), "the previous owner");
});

await check("a parent account is never given another role (single and bulk, working here or elsewhere)", async () => {
  const r = await call("PATCH", "/users/p1/role", "adminA", { role: "teacher" });
  expect(r.status === 400, `parent made a teacher: ${show(r)}`);
  const b = ok(await call("POST", "/bulk/users/role", "adminA", { ids: [u("p1")], role: "student" }), "bulk");
  expect(b.succeeded === 0, `bulk: ${JSON.stringify(b)}`);
  expect(profile("p1").startsWith("parent|"), `p1: ${profile("p1")}`);
  expect(one(`select count(*) from parent_student_links where parent_id = '${u("p1")}'`) === "1", "link");
});

// ── teachers ───────────────────────────────────────────────────────────────

await check("teacher: can't place a student into a program (admins only, as on the Users page)", async () => {
  const before = one(`select count(*) from course_enrollments where student_id = '${u("s3")}'`);
  for (const who of ["tA", "tA2", "stA", "s1", "p1", "adminB", "sup"]) {
    const r = await call("POST", "/programs/progA/enroll-student", who, { studentId: u("s3") });
    expect(r.status === 403 || r.status === 404, `${who}: ${show(r)}`);
  }
  expect(one(`select count(*) from course_enrollments where student_id = '${u("s3")}'`) === before, "s3 was enrolled");
  ok(await call("POST", "/programs/progA/enroll-student", "adminA", { studentId: u("s3") }), "the admin");
  expect(one(`select count(*) from course_enrollments where student_id = '${u("s3")}' and status = 'active'`) === "1", "admin enrolment");
});

await check("programs have a start and a finish date: both needed for a new one, a real day, finish never before start; changed but never removed; older programs without them can still be edited; the database refuses half a pair too; applicants see them", async () => {
  const mk = (body, who = "adminA") => call("POST", "/programs", who, { name: "Dated", ...body });
  const refused = async (r, code, what) => { r = await r; expect(r.status === 400 && r.json?.code === code, `${what}: ${show(r)}`); };
  await refused(mk({}), "program_dates_required", "no dates");
  await refused(mk({ startDate: "2027-01-10" }), "program_dates_required", "no finish");
  await refused(mk({ endDate: "2027-01-10", startDate: "" }), "program_dates_required", "no start");
  await refused(mk({ startDate: "2027-01-10", endDate: "2027-01-09" }), "program_dates_order", "finish before start");
  for (const bad of ["2027-02-30", "10/01/2027", "soon", 5, {}, ["2027-01-01"], "0001-01-01", "2027-01-01T00:00:00Z"]) await refused(mk({ startDate: bad, endDate: "2028-01-01" }), "program_dates_invalid", JSON.stringify(bad));
  expect(sql(`select count(*) from programs where name = 'Dated'`).trim() === "0", "a refused program was created");
  for (const who of ["tA", "stA", "s1", "p1"]) expect((await mk({ startDate: "2027-01-10", endDate: "2027-06-10" }, who)).status === 403, `${who} created a program`);
  expect(ok(await mk({ name: "One day", startDate: "2027-01-10", endDate: "2027-01-10" }), "one day", 201).endDate === "2027-01-10", "one-day program");
  const p = ok(await mk({ startDate: "2027-01-10", endDate: "2027-06-10" }), "create", 201);
  expect(p.startDate === "2027-01-10" && p.endDate === "2027-06-10", JSON.stringify(p));
  const patch = (id, body, who = "adminA") => call("PATCH", `/programs/${id}`, who, body);
  await refused(patch(p.id, { startDate: null, endDate: null }), "program_dates_required", "both removed");
  await refused(patch(p.id, { endDate: "" }), "program_dates_required", "finish removed");
  await refused(patch(p.id, { endDate: "2027-01-01" }), "program_dates_order", "finish moved before the start");
  expect(ok(await patch(p.id, { name: "Dated 2", isActive: false }), "archive").startDate === "2027-01-10", "archiving lost the dates");
  expect(ok(await patch(p.id, { isActive: true, endDate: "2027-07-01" }), "move the finish").endDate === "2027-07-01", "finish not moved");
  const old = "00000000-0000-4000-b000-000000000301";
  sql(`insert into programs (id, school_id, name, is_active) values ('${old}', '${u("sA")}', 'Older', true)`);
  ok(await patch(old, { name: "Older 2" }), "an older program is still edited");
  await refused(patch(old, { startDate: "2027-01-10" }), "program_dates_required", "half a pair on an older program");
  const db = (v) => { try { sql(`update programs set ${v} where id = '${old}'`); return true; } catch { return false; } };
  expect(!db(`start_date = '2027-01-01'`) && !db(`start_date = '2027-01-02', end_date = '2027-01-01'`), "the database took half a pair or a finish before the start");
  expect((await patch(p.id, { startDate: "2020-01-01" }, "adC2")).status >= 400, "another school's admin moved the start");
  const seen = ok(await call("GET", `/schools/${u("sA")}/admissions/public`, null), "public page").programs;
  expect(seen.find((x) => x.id === p.id)?.startDate === "2027-01-10" && seen.find((x) => x.id === p.id)?.endDate === "2027-07-01", "applicants don't get the dates");
  expect(seen.find((x) => x.id === old)?.startDate === null, "an older program isn't shown");
});

await check("deleting a program always asks for the person's own password, an empty program too: nothing typed, a wrong one and another admin's password change nothing; the right one deletes; an empty box isn't a wrong guess", async () => {
  sql(`update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex')`);
  sql(`insert into programs (id, school_id, name, is_active) values ('${u("pEmpty")}', '${u("sA")}', 'Empty One', true), ('${u("pFull")}', '${u("sA")}', 'Full One', true)`);
  sql(`insert into student_applications (school_id, applicant_id, program_id, status) values ('${u("sA")}', '${u("sDrop")}', '${u("pFull")}', 'submitted')`);
  const there = (p) => sql(`select count(*) from programs where id = '${u(p)}' and deleted_at is null`).trim() === "1";
  const pw = (who) => ({ password: "pw-" + sql(`select email from auth.users where id = '${u(who)}'`).trim() });
  for (const p of ["pEmpty", "pFull"]) {
    const prev = ok(await call("GET", `/programs/${p}/delete-preview`, "adminA"), "preview");
    expect(prev.confirmWith === "password", `${p}: the app isn't told to ask for the password: ${prev.confirmWith}`);
    for (let i = 0; i < 6; i++) {
      const none = await call("DELETE", `/programs/${p}`, "adminA", i % 2 ? { password: "" } : undefined);
      expect(none.status === 401 && none.json?.code === "password_required", `${p} without a password: ${show(none)}`);
    }
    for (const body of [{ password: "nope" }, pw("adminA2"), { confirmName: p === "pEmpty" ? "Empty One" : "Full One", password: "nope" }]) {
      const r = await call("DELETE", `/programs/${p}`, "adminA", body);
      expect(r.status === 403 && r.json?.code === "password_incorrect", `${p} with ${JSON.stringify(body)}: ${show(r)}`);
    }
    expect(there(p), `${p} is gone without the right password`);
    for (const who of ["tA", "stA", "s1", "p1", "adC2"]) expect((await call("DELETE", `/programs/${p}`, who, pw(who))).status >= 400 && there(p), `${who} deleted ${p}`);
    const done = ok(await call("DELETE", `/programs/${p}`, "adminA", pw("adminA")), `${p} with the right password`);
    expect(!there(p) && done.status === (p === "pEmpty" ? "deleted" : "scheduled"), `${p}: ${JSON.stringify(done)}`);
  }
  // The owner of the school is asked too, and a super admin.
  sql(`insert into programs (id, school_id, name, is_active) values ('${u("pE2")}', '${u("sA")}', 'Empty Two', true)`);
  expect(ownerOf("sA") === "adminA", "adminA is the owner here");
  expect((await call("DELETE", "/programs/pE2", "super", {})).status >= 400 && there("pE2"), "a super admin wasn't asked");
});

await check("assistant: reopening the chat shows the latest messages in order, however long the conversation", async () => {
  sql(`insert into agent_conversations (school_id, user_id, role, content, created_at) select '${u("sA")}', '${u("adminA")}', case when i % 2 = 0 then 'assistant' else 'user' end, 'msg ' || i, now() - interval '1 day' + i * interval '1 minute' from generate_series(1, 70) i`);
  const m = ok(await call("GET", "/agent/conversations", "adminA"), "history").messages.map((x) => x.content);
  expect(m.length === 50 && m[0] === "msg 21" && m.at(-1) === "msg 70", `shows ${m.length} messages, ${m[0]} to ${m.at(-1)}`);
});

await check("search: an admin finds their own applicants however many namesakes other schools have (with or without an account), only theirs; a cut-off people list is the same every time", async () => {
  // 60 people called Zed at Gamma, written first; one applied to Alpha, and a guest did too.
  sql(`insert into auth.users (id, email) select ('00000000-0000-4000-a000-' || lpad(i::text, 12, '0'))::uuid, 'zed' || i || '@x.test' from generate_series(1, 60) i on conflict do nothing;
       insert into profiles (id, role, school_id, first_name, last_name, email) select ('00000000-0000-4000-a000-' || lpad(i::text, 12, '0'))::uuid, 'student', '${u("sC")}', 'Zed', 'Gamma' || i, 'zed' || i || '@x.test' from generate_series(1, 60) i
         on conflict (id) do update set role = excluded.role, school_id = excluded.school_id, first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email;
       insert into student_applications (school_id, applicant_id, status) select '${u("sC")}', id, 'submitted' from profiles where last_name like 'Gamma%';
       insert into auth.users (id, email) values ('00000000-0000-4000-a000-000000000099', 'zeda@x.test') on conflict do nothing;
       insert into profiles (id, role, first_name, last_name, email) values ('00000000-0000-4000-a000-000000000099', 'student', 'Zed', 'Alphason', 'zeda@x.test')
         on conflict (id) do update set role = excluded.role, first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email;
       insert into student_applications (school_id, applicant_id, status) values ('${u("sA")}', '00000000-0000-4000-a000-000000000099', 'submitted');
       insert into student_applications (school_id, applicant_email, applicant_first_name, applicant_last_name, email_verified_at, status) values ('${u("sA")}', 'guest@x.test', 'Zed', 'Guestson', now(), 'submitted');`);
  const found = ok(await call("GET", "/search?q=Zed", "adminA"), "search").applications.map((x) => x.title).sort();
  expect(found.join() === "Zed Alphason,Zed Guestson", `Alpha's admin finds: ${JSON.stringify(found)}`);
  for (const who of ["tA", "s1", "p1"]) expect(!(ok(await call("GET", "/search?q=Zed", who), who).applications ?? []).length, `${who} finds applications`);
  sql(`update school_memberships set school_id = school_id; insert into school_memberships (user_id, school_id, role) select id, '${u("sC")}', 'student' from profiles where last_name like 'Gamma%' on conflict do nothing`);
  const people = async () => JSON.stringify(ok(await call("GET", "/search?q=Zed", "ownC"), "ownC").users.map((x) => x.title));
  const first = await people();
  sql(`update profiles set bio = 'moved' where last_name in ('Gamma1', 'Gamma10', 'Gamma11')`);
  expect((await people()) === first && JSON.parse(first)[0] === "Zed Gamma1", `the list changed: ${first} -> ${await people()}`);
});

await check("teacher: the user list is their own students only; no contact details of people they don't teach", async () => {
  const all = ok(await call("GET", "/users", "tA"), "teacher's list");
  const ids = all.map((p) => p.id).sort();
  expect(ids.join() === ["s1", "s2"].join(), `tA's list: ${ids}`);
  expect(!/p1@x\.test|adminA@x\.test|tA2@x\.test|s3@x\.test|sd@x\.test/i.test(JSON.stringify(all)), "addresses of people tA doesn't teach");
  const students = ok(await call("GET", "/users?role=student", "tA"), "students");
  expect(students.map((p) => p.id).sort().join() === "s1,s2", `?role=student: ${students.map((p) => p.id)}`);
  for (const role of ["parent", "admin", "teacher", "staff"]) {
    const r = await call("GET", `/users?role=${role}`, "tA");
    expect(r.status === 200 && Array.isArray(r.json) && r.json.length === 0, `tA listed ${role}s: ${show(r)}`);
  }
  // tA2 teaches s1 only (History): never Biology's s2.
  expect(ok(await call("GET", "/users", "tA2"), "tA2").map((p) => p.id).join() === "s1", "tA2's list");
  // One person's card: the address of someone they teach, a colleague's, never another student's or a parent's.
  const card = async (who, id) => ok(await call("GET", `/users/${id}`, who), `${who} reads ${id}`);
  // Their own student's: when the school lets teachers see students' contact info (off until it does).
  expect((await card("tA", "s1")).email === null && all.every((p) => !p.email), "student contact info was never switched on, yet tA got a student's address");
  ok(await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "teacher", feature: "student_contact_info", enabled: true }), "the school allows it");
  expect((await card("tA", "s1")).email === "s1@x.test", "own student's address");
  expect(ok(await call("GET", "/users", "tA"), "list").every((p) => /@x\.test$/.test(p.email ?? "")), "own students' addresses in the list");
  expect((await card("tA", "adminA")).email === "adminA@x.test" && (await card("tA", "tA2")).email === "tA2@x.test", "a colleague's address");
  for (const id of ["s3", "sDrop", "p1", "p2"]) expect((await card("tA", id)).email === null, `tA got ${id}'s address`);
  expect((await card("tA2", "s2")).email === null, "tA2 got s2's address");
  // Who has Test Mode (and admin test access) is for the school's admins and the person: it names the accounts worth stealing.
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("stA")}'`);
  for (const who of ["tA", "s1", "p1"]) {
    const c = await card(who, "stA");
    expect(c.testModeEnabled === false && c.testModeAdminAccess === false, `${who} sees stA's Test Mode flags: ${JSON.stringify(c)}`);
  }
  expect((await card("adminA", "stA")).testModeAdminAccess === true && (await card("stA", "stA")).testModeEnabled === true, "the admin and the person still see them");
  // Admins are unchanged: everyone, with addresses.
  const adm = ok(await call("GET", "/users", "adminA"), "admin's list");
  expect(adm.length === 11 && adm.find((p) => p.id === "p1")?.email === "p1@x.test", `admin's list: ${adm.length}`);
  expect((await card("adminA", "s3")).email === "s3@x.test", "admin's card");
});

// ── what members learn about their school ──────────────────────────────────

await check("GET /schools/my: the owner's id, submission-copy staff and the domain request are for the school's admins only", async () => {
  sql(`update schools set custom_domain = 'alpha.example.org', custom_domain_status = 'requested', assignment_routing = '{"copy_to":["${u("stA")}"]}' where id = '${u("sA")}'`);
  for (const who of ["tA", "s1", "stA", "p1"]) {
    const s = ok(await call("GET", "/schools/my", who), who);
    expect(s.id === "sA" && s.name === "Alpha" && s.slug === "alpha", `${who}: ${JSON.stringify(s).slice(0, 120)}`);
    expect(!("ownerId" in s) && !("assignment_routing" in s) && !("customDomain" in s) && !("customDomainStatus" in s), `${who} got admin fields: ${Object.keys(s).filter((k) => /owner|routing|Domain/.test(k))}`);
    expect(!JSON.stringify(s).includes("adminA") && !JSON.stringify(s).includes("alpha.example.org") && !JSON.stringify(s).includes("stA"), `${who}: owner, staff or domain in the body`);
  }
  for (const who of ["adminA", "adminA2"]) {
    const s = ok(await call("GET", "/schools/my", who), who);
    expect(s.ownerId === "adminA" && s.customDomain === "alpha.example.org" && s.assignment_routing?.copy_to?.[0] === "stA", `${who}: ${JSON.stringify(s).slice(0, 200)}`);
  }
});

// ── platform supervisors: one permission, exactly its routes ───────────────

const SUPER = "super admin only";
/** Every console route and the one permission that opens it (lib/platformPermissions.ts). */
const CONSOLE = {
  "GET /super-admin/dashboard": "dashboard.view",
  "GET /super-admin/analytics": "analytics.view",
  "GET /super-admin/analytics/schools": "analytics.view",
  "GET /super-admin/schools": "schools.view",
  "GET /super-admin/schools/:id": "schools.view",
  "PATCH /super-admin/schools/:id/toggle-active": "schools.toggle_active",
  "PATCH /super-admin/schools/:id/features": "schools.features",
  "POST /super-admin/schools/:id/delete": "schools.archive",
  "POST /super-admin/schools/:id/execute-deletion": "schools.archive",
  "POST /super-admin/schools/:id/view": "schools.view_inside",
  "GET /school-requests": "school_requests.review",
  "POST /school-requests/:id/send-code": "school_requests.review",
  "POST /school-requests/:id/approve": "school_requests.review",
  "POST /school-requests/:id/reject": "school_requests.review",
  "GET /super-admin/deletion-requests": "deletion_requests.review",
  "POST /super-admin/deletion-requests/:id/approve": "deletion_requests.review",
  "POST /super-admin/deletion-requests/:id/reject": "deletion_requests.review",
  "GET /super-admin/domain-requests": "domains.manage",
  "POST /super-admin/schools/:id/custom-domain/approve": "domains.manage",
  "GET /super-admin/archive": "archive.restore",
  "POST /super-admin/archive/:id/restore": "archive.restore",
  "GET /super-admin/subscriptions": "subscriptions.view",
  "PATCH /super-admin/schools/:id/subscription": "subscriptions.manage",
  "GET /super-admin/usage": "usage.view",
  "GET /super-admin/usage/schools/:id/users": "usage.view",
  "GET /super-admin/users": "users.view",
  "PATCH /super-admin/users/:id/suspend": "users.suspend",
  "PATCH /super-admin/users/:id/role": "users.change_role",
  "GET /super-admin/audit-log": "audit_log.view",
  "GET /super-admin/platform-settings": "platform_settings.manage",
  "PUT /super-admin/platform-settings": "platform_settings.manage",
  "POST /super-admin/schools/:id/assist": SUPER,
  "DELETE /super-admin/schools/:id/quick-delete": SUPER,
  "DELETE /super-admin/users/:id": SUPER,
  "GET /super-admin/users/:id/delete-preview": SUPER,
  "GET /super-admin/school-records": SUPER,
  "POST /super-admin/archive/:id/delete-permanently": SUPER,
  "GET /super-admin/health": SUPER,
  "GET /super-admin/platform-announcements": SUPER,
  "POST /super-admin/platform-announcements": SUPER,
  "POST /super-admin/platform-announcements/:id/withdraw": SUPER,
  "GET /super-admin/advanced-settings": SUPER,
  "PUT /super-admin/advanced-settings": SUPER,
  "POST /super-admin/advanced-settings/test-email": SUPER,
  "GET /super-admin/platform-team": SUPER,
  "POST /super-admin/platform-team/invite": SUPER,
  "PATCH /super-admin/platform-team/:id/permissions": SUPER,
  "PATCH /super-admin/platform-team/:id/suspend": SUPER,
  "POST /super-admin/platform-team/:id/resend": SUPER,
  "DELETE /super-admin/platform-team/:id": SUPER,
  "POST /super-admin/storage/orphans": SUPER,
  "POST /super-admin/email-verification/send-owner-codes": SUPER,
};
const IMPLIES = {
  "schools.toggle_active": ["schools.view"], "schools.features": ["schools.view"], "schools.archive": ["schools.view"], "schools.view_inside": ["schools.view"],
  "subscriptions.manage": ["subscriptions.view"], "users.suspend": ["users.view"], "users.change_role": ["users.view"],
};
const PERMISSIONS = [...new Set(Object.values(CONSOLE))].filter((p) => p !== SUPER);
const NOBODY = "00000000-0000-4000-8000-00000000dead";

await check("supervisors: the route list above names every console route (a new one must be given its permission here)", async () => {
  const routes = fs.readFileSync(process.env.RS_ROUTES || path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());
  // Leaving a view is for whoever is viewing; the requester's own routes aren't console routes.
  const own = new Set(["POST /super-admin/view/end", "POST /school-requests/send-code", "POST /school-requests", "GET /school-requests/mine"]);
  const consoleRoutes = routes.filter((r) => /^\w+ \/(super-admin|school-requests)(\/|$)/.test(r) && !own.has(r));
  const missing = consoleRoutes.filter((r) => !(r in CONSOLE));
  const gone = Object.keys(CONSOLE).filter((r) => !consoleRoutes.includes(r));
  expect(!missing.length && !gone.length, `not in the map: ${missing.join(", ") || "-"}; no longer a route: ${gone.join(", ") || "-"}`);
  expect(PERMISSIONS.length === 19, `permissions in the map: ${PERMISSIONS.length}`);
});

await check("supervisors: each permission alone opens exactly its own console routes; super-admin-only routes stay closed with everything granted", async () => {
  const refused = (r) => r.status === 403;
  const tryAll = async () => {
    const open = [];
    for (const route of Object.keys(CONSOLE)) {
      const [m, p] = route.split(" ");
      const r = await call(m, p.replace(/:id/g, NOBODY), "sup", m === "GET" ? undefined : {});
      if (!refused(r)) open.push(route);
      expect(r.status !== 401 && r.status < 500, `${route}: ${show(r)}`);
    }
    return open;
  };
  const grant = async (perms) => ok(await call("PATCH", "/super-admin/platform-team/sup/permissions", "super", { permissions: perms }), `grant ${perms}`);
  const problems = [];
  for (const perm of PERMISSIONS) {
    await grant([perm]);
    const may = new Set([perm, ...(IMPLIES[perm] ?? [])]);
    const want = Object.keys(CONSOLE).filter((r) => may.has(CONSOLE[r]));
    const open = await tryAll();
    const extra = open.filter((r) => !want.includes(r));
    const closed = want.filter((r) => !open.includes(r));
    if (extra.length || closed.length) problems.push(`${perm}: also opens [${extra.join(", ")}], doesn't open [${closed.join(", ")}]`);
  }
  expect(!problems.length, problems.join("\n   "));
  // Everything granted: still nothing that is a super admin's alone.
  await grant(PERMISSIONS);
  const openAll = await tryAll();
  const superOnly = Object.keys(CONSOLE).filter((r) => CONSOLE[r] === SUPER);
  expect(superOnly.every((r) => !openAll.includes(r)), `super-admin-only routes open to a supervisor: ${superOnly.filter((r) => openAll.includes(r))}`);
  expect(Object.keys(CONSOLE).filter((r) => CONSOLE[r] !== SUPER).every((r) => openAll.includes(r)), "a granted route stayed closed");
  // Nothing granted: every console route is closed, on the very next request.
  await grant([]);
  const none = await tryAll();
  expect(!none.length, `open with nothing granted: ${none}`);
  // A school's own people never get into the console, whatever they are.
  for (const who of ["adminA", "tA", "s1", "p1", "stA"]) {
    for (const route of Object.keys(CONSOLE)) {
      const [m, p] = route.split(" ");
      const r = await call(m, p.replace(/:id/g, NOBODY), who, m === "GET" ? undefined : {});
      expect(r.status === 403, `${who} ${route}: ${r.status}`);
    }
  }
});

await check("supervisors: opening a school shows its people only with 'users', its log only with 'audit log', and never where its money goes", async () => {
  sql(`update schools set payment_instructions = 'PAYHERE-1', stripe_connect_account_id = 'acct_HERE1', custom_domain_token = 'TOKEN-HERE1' where id = '${u("sA")}'`);
  sql(`insert into platform_audit_log (action, target_type, target_id, target_name, performed_by) values ('LOGGED-HERE1', 'school', '${u("sA")}', 'Alpha', '${u("adminA")}')`);
  const seen = async (who) => {
    const r = await call("GET", "/super-admin/schools/sA", who);
    expect(r.status === 200 && r.json.school.enabled_features !== undefined && r.json.school.name, `${who}: ${show(r)}`);
    return [r.json.users.length > 0, /LOGGED-HERE1/.test(r.text), /PAYHERE-1|acct_HERE1|TOKEN-HERE1/.test(r.text)].map(Number).join("");
  };
  const grant = async (perms) => ok(await call("PATCH", "/super-admin/platform-team/sup/permissions", "super", { permissions: perms }), `grant ${perms}`);
  const got = { "a super admin": await seen("super") };
  for (const perms of [["schools.toggle_active"], ["schools.view", "users.view"], ["schools.view", "audit_log.view"]]) { await grant(perms); got[perms.join("+")] = await seen("sup"); }
  const want = { "a super admin": "111", "schools.toggle_active": "000", "schools.view+users.view": "100", "schools.view+audit_log.view": "010" };
  expect(JSON.stringify(got) === JSON.stringify(want), `people / log / money: ${JSON.stringify(got)}`);
  // What a school pays the platform is 'subscriptions', in the list and on the school's page too.
  sql(`update schools set billing_amount_cents = 98765 where id = '${u("sA")}'`);
  const pays = async (who) => { const l = await call("GET", "/super-admin/schools", who), d = await call("GET", "/super-admin/schools/sA", who); expect(l.status === 200 && d.status === 200, `${who}: ${show(l)} ${show(d)}`); return [/987\.65/.test(l.text), /98765/.test(d.text)].map(Number).join(""); };
  const amounts = { super: await pays("super") };
  for (const perms of [["schools.view"], ["schools.view", "subscriptions.view"]]) { await grant(perms); amounts[perms.join("+")] = await pays("sup"); }
  expect(JSON.stringify(amounts) === JSON.stringify({ super: "11", "schools.view": "00", "schools.view+subscriptions.view": "11" }), `the amount in the list / on the page: ${JSON.stringify(amounts)}`);
  // The newest sign-ups on the console's first page are people too.
  const signups = {};
  for (const perms of [["dashboard.view"], ["dashboard.view", "users.view"]]) { await grant(perms); signups[perms.join("+")] = ok(await call("GET", "/super-admin/dashboard", "sup"), "dashboard").recentSignups.length > 0; }
  expect(!signups["dashboard.view"] && signups["dashboard.view+users.view"], `names of the newest accounts: ${JSON.stringify(signups)}`);
});

await check("console: a school's subscription takes a real amount, plan and date (refused in plain words), and a school that isn't there is not found", async () => {
  const p = "/super-admin/schools/sA/subscription", bad = [];
  const now = () => sql(`select plan, subscription_status, billing_amount_cents, trial_ends_at from schools where id = '${u("sA")}'`).trim();
  const before = now();
  for (const body of [{ billing_amount_cents: null }, { billing_amount_cents: -500 }, { billing_amount_cents: 1.5 }, { plan: "gold" }, { subscription_status: "x" }, { trial_ends_at: "soon" }, {}]) {
    const r = await call("PATCH", p, "super", body);
    if (r.status !== 400 || now() !== before) bad.push(`${JSON.stringify(body)}: ${r.status} ${r.text.slice(0, 120)}`);
  }
  for (const [path, body] of [["subscription", { plan: "pro" }], ["features", { enabled_features: { chat: true } }]]) {
    const r = await call("PATCH", `/super-admin/schools/${NOBODY}/${path}`, "super", body);
    if (r.status !== 404 || r.json?.error !== "School not found") bad.push(`${path} of no school: ${r.status} ${r.text.slice(0, 120)}`);
  }
  ok(await call("PATCH", p, "super", { plan: "pro", subscription_status: "trialing", billing_amount_cents: 4900, trial_ends_at: "2027-02-01" }), "the console's own form");
  expect(now().startsWith("pro|trialing|4900|2027-02-01"), now());
  expect(!bad.length, bad.join("\n   "));
});

// ── platform feature flags (super admin console → a school's features) ─────

await check("platform feature flags: chat off closes message translation too; the AI assistant off closes its action route too", async () => {
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${u("chA")}', '${u("sA")}', 'Alpha room', 'private', '${u("tA")}');
       insert into chat_channel_members (channel_id, user_id) values ('${u("chA")}', '${u("tA")}'), ('${u("chA")}', '${u("s1")}');
       insert into chat_messages (id, channel_id, sender_id, content) values ('${u("cm1")}', '${u("chA")}', '${u("tA")}', 'Bonjour tout le monde');`);
  const soon = new Date(Date.now() + 3 * 86400000).toISOString();
  const action = { tool: "create_announcement", input: { title: "Via the assistant", content: "x", course_id: u("cA") } };
  const translate = () => call("POST", "/chat/translate", "s1", { messageIds: [u("cm1")], target: "en" });
  expect((await translate()).status === 200, "translate while chat is on");
  ok(await call("PATCH", "/super-admin/schools/sA/features", "super", { enabled_features: { chat: false, ai_agent: false } }), "flags off");
  expect((await call("GET", "/chat/channels", "s1")).status === 403, "chat itself stays refused");
  const t = await translate();
  expect(t.status === 403 && !/Bonjour/.test(t.text), `translation with the school's chat off: ${show(t)}`);
  const a = await call("POST", "/agent/execute-action", "tA", action);
  expect(a.status === 403, `assistant action with the school's AI assistant off: ${show(a)}`);
  const r = await call("POST", "/agent/execute-action", "adminA", { tool: "create_reminder", input: { message: "x", target_role: "teacher", send_at: soon } });
  expect(r.status === 403, `admin's assistant action with the AI assistant off: ${show(r)}`);
  expect(one(`select count(*) from announcements`) === "0" && one(`select count(*) from reminders`) === "0", "an action was carried out");
  // Only the console's own switches are stored, as true or false.
  ok(await call("PATCH", "/super-admin/schools/sA/features", "super", { enabled_features: { forum: "no", is_active: false, owner_id: u("adminA2"), junk: true, notes: false } }), "junk");
  const stored = JSON.parse(one(`select enabled_features::text from schools where id = '${u("sA")}'`));
  expect(stored.notes === false && stored.chat === false && stored.forum !== "no" && !("junk" in stored) && !("owner_id" in stored) && !("is_active" in stored), `stored: ${JSON.stringify(stored)}`);
  expect(ownerOf("sA") === "adminA" && one(`select is_active from schools where id = '${u("sA")}'`) === "t", "school columns changed through the features route");
  // Beta is untouched; back on, both work again.
  ok(await call("PATCH", "/super-admin/schools/sA/features", "super", { enabled_features: { chat: true, ai_agent: true } }), "flags on");
  expect((await translate()).status === 200, "translate back on");
  ok(await call("POST", "/agent/execute-action", "tA", action), "assistant action back on");
});

// ── where the school's money goes ──────────────────────────────────────────

await check("payout details: the owner is told (in the app and by e-mail, whatever their settings) when another admin changes where Zelle payments go", async () => {
  sql(`update profiles set notification_prefs = '{"email": false, "in_app": false, "platform": false}' where id = '${u("adminA")}'`);
  const notices = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('to', user_id, 'title', title, 'body', body, 'link', link, 'school', school_id)), '[]') from notifications where type = 'payout_details_changed'`));
  const zelle = (who, handle, extra = {}) => call("PUT", "/accounting/zelle/settings", who, { enabled: true, recipientName: "Alpha Academy", handle, instructions: null, ...extra });
  // The owner sets it up: nobody to tell.
  ok(await zelle("adminA", "office@alpha.example"), "owner sets Zelle up");
  expect(notices().length === 0 && !emails.some((e) => /adminA@x\.test/i.test(JSON.stringify(e.to))), `the owner was told about their own change: ${JSON.stringify(notices())}`);
  // Another admin, whom the owner allowed payment details (suite owner-powers), points it somewhere else.
  ok(await call("PUT", "/schools/sA/owner-powers/adminA2", "adminA", { power: "payouts", allowed: true }), "owner allows payment details");
  emails.length = 0;
  ok(await zelle("adminA2", "abe.private@mail.example"), "second admin changes the recipient");
  await ctx.settle(400);
  const n = notices();
  expect(n.length === 1 && A.toA.get(n[0].to) === "adminA", `notices: ${JSON.stringify(n)}`);
  expect(/Abe Second/.test(n[0].body) && /abe\.private@mail\.example/.test(n[0].body) && /Alpha/.test(n[0].title + n[0].body), `what it says: ${JSON.stringify(n[0])}`);
  expect(n[0].link === `/dashboard/admin/accounting?tab=settings&school=${u("sA")}` && A.toA.get(n[0].school) === "sA", `link and school: ${JSON.stringify(n[0])}`);
  const mail = emails.filter((e) => /adminA@x\.test/i.test(JSON.stringify(e.to)));
  expect(mail.length === 1 && /abe\.private@mail\.example/.test(mail[0].html ?? mail[0].text ?? ""), `e-mail to the owner: ${emails.map((e) => e.to + ": " + e.subject)}`);
  expect(!emails.some((e) => /admina2@x\.test/i.test(JSON.stringify(e.to))), "the admin who changed it was e-mailed");
  // Saving again without changing anything: nothing more.
  ok(await zelle("adminA2", "abe.private@mail.example"), "the same again");
  await ctx.settle(300);
  expect(notices().length === 1, `a notice for an unchanged recipient: ${notices().length}`);
  // Only the note: it can say "send it to someone else" (owner's decision, 2026-12-30). Said as a note, once, in their language.
  sql(`delete from notifications; update profiles set locale = 'es' where id = '${u("adminA")}'`); emails.length = 0;
  const note = (who, instructions, extra = {}) => zelle(who, "abe.private@mail.example", { instructions, ...extra });
  ok(await note("adminA2", "Send it to my brother instead"), "note only"); await ctx.settle(400);
  ok(await note("adminA2", " Send it to my brother instead "), "the same note"); await ctx.settle(300);
  const told = notices();
  expect(told.length === 1 && A.toA.get(told[0].to) === "adminA" && /Abe Second/.test(told[0].body) && /la nota/.test(told[0].body) && /Alpha/.test(told[0].body) && !/QR/.test(told[0].body), `note only: ${JSON.stringify(told)}`);
  expect(emails.filter((e) => /adminA@x\.test/i.test(JSON.stringify(e.to)) && /la nota/.test(e.html ?? "")).length === 1, `e-mail about the note: ${emails.map((e) => e.to + ": " + e.subject)}`);
  sql(`delete from notifications; update profiles set locale = 'en' where id = '${u("adminA")}'`);
  // With another change, that one is named and the note too; taken away is a change as well; the owner's own, and one nobody is shown, are not told.
  ok(await zelle("adminA2", "abe.other@mail.example", { instructions: "Another note" }), "both"); await ctx.settle(300);
  ok(await zelle("adminA2", "abe.other@mail.example"), "note taken away"); await ctx.settle(300);
  ok(await zelle("adminA", "abe.other@mail.example", { instructions: "The owner's" }), "the owner's own"); await ctx.settle(300);
  ok(await zelle("adminA2", "abe.other@mail.example", { enabled: false }), "off"); await ctx.settle(300);
  ok(await zelle("adminA2", "abe.other@mail.example", { enabled: false, instructions: "Nobody sees this" }), "note while off"); await ctx.settle(300);
  const all = notices().map((x) => x.body);
  expect(all.length === 3 && all.some((b) => /abe\.other@mail\.example/.test(b) && /note families read next to it was changed too/.test(b)) && all.some((b) => /changed the note/.test(b)) && all.some((b) => /switched Zelle payments off/.test(b) && !/note/.test(b)), `the others: ${JSON.stringify(all)}`);
  // The database doesn't answer for a moment: the save stands and the owner still hears.
  sql("delete from notifications"); let failed = 0;
  gw.failRest = (m, p) => m === "GET" && /\/schools\?select=name%2Cowner_id/.test(p) && failed++ === 0;
  ok(await zelle("adminA2", "abe.other@mail.example", { instructions: "Back on" }).finally(() => ctx.settle(600)), "back on, with a note"); gw.failRest = null;
  expect(failed > 0 && notices().length === 1, `asked ${failed}, told ${notices().length}`);
  // Other schools' owners and this school's other people hear nothing.
  expect(one(`select count(*) from notifications where type = 'payout_details_changed' and user_id <> '${u("adminA")}'`) === "0", "someone else was told");
});

await check("a parent account is never given a school role from the platform's side either (both routes, super admin and supervisor)", async () => {
  for (const [who, p] of [["super", "/users/p1/role"], ["super", "/super-admin/users/p1/role"], ["sup", "/super-admin/users/p1/role"]]) for (const role of ["staff", "teacher", "student", "admin"]) {
    const r = await call("PATCH", p, who, { role });
    expect(r.status === 400, `${who} ${p} ${role}: ${show(r)}`);
  }
  expect(profile("p1").startsWith("parent|") && one(`select role from school_memberships where user_id = '${u("p1")}' and school_id = '${u("sA")}'`) === "parent", profile("p1"));
});

await check("where else someone works: not told by their profile or the school's list; a school that suspended them isn't offered to switch to", async () => {
  // tA2 of Alpha also teaches at Gamma, and works there now.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA2")}', '${u("sC")}', 'teacher') on conflict (user_id, school_id) do nothing; update profiles set school_id = '${u("sC")}', role = 'teacher' where id = '${u("tA2")}'`);
  for (const who of ["s1", "p1", "tA", "adminA2"]) {
    const r = ok(await call("GET", "/users/tA2", who), who);
    expect(!("activeElsewhere" in r) && r.schoolId === "sA" && r.role === "teacher", `${who}: ${JSON.stringify(r)}`);
  }
  expect(!(await call("GET", "/users", "adminA")).text.includes("activeElsewhere"), "the list");
  const where = await call("GET", `/me/schools/locate?id=${u("cA2")}`, "tA2");
  expect(where.status === 200 && where.json.schoolId === "sA", show(where));
  sql(`insert into school_member_suspensions (school_id, user_id) values ('${u("sA")}', '${u("tA2")}')`);
  const shut = await call("GET", `/me/schools/locate?id=${u("cA2")}`, "tA2");
  // Suspended as a student or parent, they still teach there; without that work it is closed.
  expect(shut.status === 200 && shut.json.schoolId === "sA" && shut.json.role === "teacher", `their work goes on: ${show(shut)}`);
  sql(`update school_memberships set role = 'student' where user_id = '${u("tA2")}' and school_id = '${u("sA")}'`);
  const closed = await call("GET", `/me/schools/locate?id=${u("cA2")}`, "tA2");
  expect(closed.status === 404, `offered a school that suspended them: ${show(closed)}`);
});

await check("a quiz's attempt limit is for the people of its course; who left keeps the attempts they made", async () => {
  const quiz = ok(await call("POST", "/quizzes", "tA", { course_id: u("cA"), courseId: u("cA"), title: "Limits", attempt_limit: 3, is_published: true }), "quiz").id;
  sql(`update quizzes set attempt_limit = 3, is_published = true where id = '${quiz}'`);
  const ask = (who) => call("GET", `/quizzes/${quiz}/attempts`, who);
  expect(ok(await ask("s1"), "in the course").attempt_limit === 3, "in the course");
  for (const who of ["s3", "sDrop", "stA", "p1"]) { const r = await ask(who); expect(r.status === 403, `${who}: ${show(r)}`); }
  sql(`insert into quiz_attempts (quiz_id, student_id, status, submitted_at) values ('${quiz}', '${u("sDrop")}', 'submitted', now())`);
  expect(ok(await ask("sDrop"), "left, with an attempt").attempts_used === 1, "their own attempt");
  sql(`update quizzes set is_published = false where id = '${quiz}'`);
  const hidden = await ask("s1"); expect(hidden.status === 404, `unpublished: ${show(hidden)}`);
});

await check("suspended by one of their schools: they can't come in there again by enrolling, applying or an older invitation, and keep working in the other", async () => {
  // s2 studies in Alpha and in Gamma, works in Gamma; Alpha has suspended them.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s2")}', '${u("sC")}', 'student') on conflict (user_id, school_id) do nothing;
       update profiles set school_id = '${u("sC")}' where id = '${u("s2")}'; update schools set applications_open = true where id = '${u("sA")}';
       insert into courses (id, school_id, teacher_id, title, is_published) values ('0c0c0c0c-0000-4000-8000-000000000001', '${u("sA")}', '${u("tA")}', 'Open course', true) on conflict do nothing;
       insert into school_member_suspensions (school_id, user_id) values ('${u("sA")}', '${u("s2")}')`);
  const token = "tok-" + Date.now();
  sql(`insert into invitations (school_id, email, role, token, status, expires_at) values ('${u("sA")}', 's2@x.test', 'student', '${token}', 'pending', now() + interval '1 day')`);
  const tries = {
    enrol: () => call("POST", "/standalone-enrollments", "s2", { courseId: "0c0c0c0c-0000-4000-8000-000000000001" }),
    apply: () => call("POST", "/applications", "s2", { schoolId: u("sA"), programId: u("progA"), message: "again" }),
    "apply without signing in": async () => {
      const ip = { "X-Forwarded-For": "10.88.1.1" };
      ok(await call("POST", "/guest-applications/send-code", null, { email: "s2@x.test", schoolId: "sA" }, ip), "send code");
      const code = emails.filter((m) => [m.to].flat().includes("s2@x.test")).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
      const { verificationToken } = ok(await call("POST", "/guest-applications/verify-code", null, { email: "s2@x.test", code }, ip), "verify");
      const before = one("select count(*) from student_applications");
      const r = await call("POST", "/guest-applications", null, { verificationToken, firstName: "Sam", lastName: "Two", schoolId: "sA", programId: "progA", locale: "en" }, ip);
      if (r.status >= 400) expect(one("select count(*) from student_applications") === before, "refused, and stored");
      return r;
    },
    accept: () => call("POST", `/invitations/accept/${token}`, "s2", {}),
    "switch": () => call("POST", "/me/active-school", "s2", { schoolId: u("sA") }),
  };
  const got = [];
  for (const [k, f] of Object.entries(tries)) { const r = await f(); if (r.status !== 403 || r.json?.code !== "member_suspended") got.push(`${k}: ${show(r)}`); }
  expect(!got.length, got.join(" | "));
  expect(one(`select school_id from profiles where id = '${u("s2")}'`) === u("sC") && one(`select status from invitations where token = '${token}'`) === "pending", "moved, or the invitation is used up");
  // Lifted, each works again.
  sql(`delete from school_member_suspensions where user_id = '${u("s2")}'`);
  for (const k of ["enrol", "apply", "accept"]) { const r = await tries[k](); expect(r.status < 300, `${k} once it is lifted: ${show(r)}`); }
});

await check("an account the platform has suspended: nor by confirming its address by a code, to apply or to enrol", async () => {
  // Signed in it is refused everywhere; the fee, or the course, would be paid for an account that stays closed.
  const course = "0c0c0c0c-0000-4000-8000-000000000001";
  sql(`update schools set applications_open = true where id = '${u("sA")}'; update profiles set is_suspended = true where id = '${u("s3")}';
       insert into courses (id, school_id, teacher_id, title, is_published) values ('${course}', '${u("sA")}', '${u("tA")}', 'Open course', true) on conflict do nothing`);
  const mail = one(`select email from profiles where id = '${u("s3")}'`);
  const [firstName, lastName] = one(`select first_name || '|' || last_name from profiles where id = '${u("s3")}'`).split("|");
  const come = async (path, codeFor, body) => {
    sql("delete from application_email_codes");
    const ip = { "X-Forwarded-For": "10.88.1.2" };
    ok(await call("POST", "/guest-applications/send-code", null, { email: mail, ...codeFor }, ip), "send code");
    const code = emails.filter((m) => [m.to].flat().includes(mail)).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
    const { verificationToken } = ok(await call("POST", "/guest-applications/verify-code", null, { email: mail, code }, ip), "verify");
    return call("POST", path, null, { verificationToken, firstName, lastName, locale: "en", ...body }, ip);
  };
  const ways = {
    apply: () => come("/guest-applications", { schoolId: "sA" }, { schoolId: "sA", programId: "progA" }),
    enrol: () => come("/guest-enrollments", { purpose: "enroll", courseId: course }, { courseId: course }),
  };
  const got = [];
  for (const [k, f] of Object.entries(ways)) { const r = await f(); if (r.status !== 403 || r.json?.code !== "account_suspended") got.push(`${k}: ${show(r).slice(0, 200)}`); }
  expect(!got.length, got.join(" | "));
  expect(one("select count(*) from student_applications") === "0", "refused, and stored");
  sql(`update profiles set is_suspended = false where id = '${u("s3")}'`);
  for (const [k, f] of Object.entries(ways)) { const r = await f(); expect(r.status < 300, `${k} once it is lifted: ${show(r)}`); }
});

process.exit(ctx.finish() ? 1 : 0);
