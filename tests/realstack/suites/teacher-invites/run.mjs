// Courses chosen when a teacher is invited (lib/teacherInvites.ts): written on
// the invitation only, given when it is accepted, never taken from somebody.
//   node suites/teacher-invites/run.mjs
import { makeCtx } from "../../realctx.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { alias, tokenFor } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as worldSeed } from "../student-isolation/world.mjs";

process.env.POST_SETTLE_MS ??= "25";
function seedObject() {
  const S = worldSeed();
  S.profiles.push(
    { id: "neu", role: null, school_id: null, first_name: "Nel", last_name: "New", email: "neu@x.test" },
    { id: "neu2", role: null, school_id: null, first_name: "Ned", last_name: "Newer", email: "neu2@x.test" },
    { id: "adm2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "adm2@x.test" },
    { id: "stf", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "stf@x.test" },
    { id: "nos", role: "admin", school_id: null, first_name: "Nia", last_name: "Nowhere", email: "nos@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
  );
  return S;
}
const ctx = await makeCtx({
  name: "teacher-invites", seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}';
             update courses set teacher_id = null where id in ('${q("cS1")}', '${q("cS2")}', '${q("cP1")}', '${q("cD1")}');`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, quiet, allow500 } = ctx;
const u = (a) => (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const teacherOf = (c) => { const id = one(`select coalesce(teacher_id::text, '') from courses where id = '${u(c)}'`); return id && (["neu", "neu2", "tS1", "tB", "adminA", "adm2", "sOne"].find((a) => u(a) === id) ?? id); };
const tokenOf = (inv) => one(`select token from invitations where id = '${u(inv.id)}'`);
const code = (r, status, c, what) => expect(r.status === status && r.json?.code === c, `${what}: expected ${status} ${c}, got ${show(r)}`);
/** Ten minutes go by between two sendings of one invitation (lib/inviteAgain.ts). */
const later10 = () => sql("update notification_events set created_at = created_at - interval '11 minutes' where key like 'invitation\\_sent:%'");
const invite = async (courses, who = "neu", by = "adminA") => (later10(), courses.length)
  ? ok(await call("POST", "/invitations", by, { email: `${who}@x.test`, role: "teacher", courseIds: courses.map(u) }), `invite ${who}`, 201).invitation
  // One sent before a course had to be chosen.
  : { id: one(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at) values ('${who}@x.test', 'teacher', '${u("sA")}', '${u(by)}', 'pending', md5(random()::text) || md5(random()::text), now() + interval '7 days') returning id`).split("\n")[0] };
const accept = (inv, who = "neu") => call("POST", `/invitations/accept/${typeof inv === "string" ? inv : tokenOf(inv)}`, who);
const titles = (xs) => xs.map((x) => x.title).sort().join();
const notices = (who, type) => JSON.parse(one(`select coalesce(json_agg(json_build_object('title', title, 'body', body, 'link', link)), '[]') from notifications where user_id = '${u(who)}' and type = '${type}'`));

await check("the classes chosen with the invitation are the teacher's the moment they accept, and not before", async () => {
  emails.length = 0;
  const inv = await invite(["cS1", "cP1"]);
  expect(!teacherOf("cS1") && !teacherOf("cP1"), "they had the course before accepting");
  const mail = emails.find((m) => JSON.stringify(m).includes("neu@x.test"));
  expect(mail && /Course S1/.test(JSON.stringify(mail)) && /Course P1/.test(JSON.stringify(mail)), "the e-mail names the classes");
  const page = ok(await call("GET", `/invitations/accept/${tokenOf(inv)}`, null), "the invitation page");
  expect(page.courses.join() === "Course P1,Course S1", `the page names them: ${show({ json: page })}`);
  expect(!/[0-9a-f]{8}-[0-9a-f]{4}/.test(JSON.stringify(page)), "ids shown to a visitor");
  const before = await call("GET", `/courses/${u("cS1")}/students`, "neu");
  expect(before.status >= 400, "the roster was open before accepting: " + show(before));
  const listed = ok(await call("GET", "/invitations", "adminA"), "list").invitations.find((i) => i.id === inv.id);
  expect(titles(listed.courses) === "Course P1,Course S1" && !("course_ids" in listed), show({ json: listed }));

  ok(await accept(inv), "accept"); await quiet();
  expect(teacherOf("cS1") === "neu" && teacherOf("cP1") === "neu" && !teacherOf("cS2") && teacherOf("cP2") !== "neu", "the two chosen courses, and only those");
  const mine = ok(await call("GET", "/courses/my", "neu"), "their courses");
  expect(titles(mine) === "Course P1,Course S1", titles(mine));
  ok(await call("GET", `/courses/${u("cS1")}/students`, "neu"), "the roster");
  expect(one(`select count(*) from course_audit_log where action = 'teacher_assigned' and new_teacher_id = '${u("neu")}' and performed_by = '${u("adminA")}'`) === "2", "the course log");
  const told = notices("neu", "course_assigned");
  expect(told.length === 1 && /2 classes/.test(told[0].title) && /Course S1/.test(told[0].body), "one notice with both: " + JSON.stringify(told));
  const inviter = notices("adminA", "invitation_accepted");
  expect(inviter.length === 1 && /Course S1/.test(inviter[0].body), "the inviter hears what they teach: " + JSON.stringify(inviter));

  // Pressed again, and at once: nothing twice.
  ok(await accept(inv), "again");
  expect(notices("neu", "course_assigned").length === 1 && one(`select count(*) from course_audit_log where new_teacher_id = '${u("neu")}'`) === "2", "done twice");
});

await check("nobody's class is taken: one given to somebody else meanwhile stays theirs, and every admin hears it", async () => {
  const inv = await invite(["cS1", "cS2"]);
  ok(await call("PATCH", "/courses/cS1", "adminA", { teacherId: u("tS1") }), "given to tA");
  ok(await accept(inv), "accept"); await quiet();
  expect(teacherOf("cS1") === "tS1" && teacherOf("cS2") === "neu", `cS1 ${teacherOf("cS1")}, cS2 ${teacherOf("cS2")}`);
  for (const a of ["adminA", "adm2"]) { const n = notices(a, "invited_courses_left"); expect(n.length === 1 && /Course S1/.test(n[0].body) && !/Course S2/.test(n[0].body), `${a}: ${JSON.stringify(n)}`); }
  expect(!notices("neu", "invited_courses_left").length && !notices("tS1", "invited_courses_left").length, "teachers were told");
});

await check("two people invited for one class: whoever accepts first has it, also when both do at once", async () => {
  const a = tokenOf(await invite(["cS1"], "neu")), b = tokenOf(await invite(["cS1"], "neu2"));
  const [x, y] = await Promise.all([accept(a, "neu"), accept(b, "neu2")]);
  ok(x, "first"); ok(y, "second"); await quiet();
  const has = teacherOf("cS1");
  expect(has === "neu" || has === "neu2", "nobody has it");
  expect(notices("neu", "course_assigned").length + notices("neu2", "course_assigned").length === 1, "both were told it is theirs");
  expect(notices("adminA", "invited_courses_left").length === 1, "the admin isn't told of the other");
});

await check("ten taps on Accept give each class once", async () => {
  const token = tokenOf(await invite(["cS1", "cS2"]));
  const rs = await Promise.all(Array.from({ length: 10 }, () => accept(token)));
  expect(rs.every((r) => r.status === 200), rs.map((r) => r.status).join()); await quiet();
  expect(teacherOf("cS1") === "neu" && teacherOf("cS2") === "neu", "given");
  const logged = one(`select count(*) from course_audit_log where new_teacher_id = '${u("neu")}'`);
  expect(logged === "2" && notices("neu", "course_assigned").length === 1, `logged ${logged}, told ${notices("neu", "course_assigned").length}`);
  expect(!notices("adminA", "invited_courses_left").length, "the admin was told a class was left out");
});

await check("only this school's courses, without a teacher, that exist, for a teacher, chosen by an admin", async () => {
  const send = (by, body) => call("POST", "/invitations", by, { email: "neu@x.test", role: "teacher", ...body });
  code(await send("adminA", { courseIds: [u("cB2")] }), 404, "course_not_found", "another school's");
  await quiet(15_500); // the list of deleted programs is kept for 15 s
  code(await send("adminA", { courseIds: [u("cD1")] }), 404, "program_deleted", "one of a deleted program");
  code(await send("adminA", { courseIds: ["00000000-0000-4000-8000-00000000dead"] }), 404, "course_not_found", "one that never was");
  code(await send("adminA", { courseIds: [u("cP2")] }), 409, "course_has_teacher", "one that has a teacher");
  for (const bad of ["cS1", [1], [{}], ["x"], Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`)]) code(await send("adminA", { courseIds: bad }), 400, "courses_invalid", JSON.stringify(bad).slice(0, 40));
  code(await call("POST", "/invitations", "adminA", { email: "neu@x.test", role: "staff", courseIds: [u("cS1")] }), 400, "courses_teacher_only", "a staff invitation");
  const student = one(`select e.course_id || ' ' || p.email from course_enrollments e join profiles p on p.id = e.student_id join courses c on c.id = e.course_id where e.status = 'active' and c.teacher_id is null and c.id = '${u("cS1")}' limit 1`).split(" ");
  code(await call("POST", "/invitations", "adminA", { email: student[1], role: "teacher", courseIds: [u("cS1")] }), 409, "takes_course", "one of its students");
  for (const who of ["tS1", "stf", "sOne", "pOne", "nos", "sup", null]) { const r = await send(who, { courseIds: [u("cS1")] }); expect(r.status >= 400, `${who} invited: ${show(r)}`); }
  expect(one("select count(*) from invitations where email = 'neu@x.test' and course_ids is not null") === "0", "a refused one was kept");
  // Same course twice is one course.
  const inv = ok(await send("adminA", { courseIds: [u("cS1"), u("cS1").toUpperCase()] }), "twice", 201).invitation;
  expect(one(`select jsonb_array_length(course_ids) from invitations where id = '${u(inv.id)}'`) === "1", "kept twice");
});

await check("someone who became a student of the class meanwhile isn't made its teacher", async () => {
  const inv = await invite(["cS1", "cS2"]);
  sql(`select sq_add_member_role('${u("neu")}', '${u("sA")}', 'student', false); insert into course_enrollments (course_id, student_id, status) values ('${u("cS1")}', '${u("neu")}', 'active')`);
  ok(await accept(inv), "accept"); await quiet();
  expect(!teacherOf("cS1") && teacherOf("cS2") === "neu", `cS1 ${teacherOf("cS1")}`);
  expect(notices("adminA", "invited_courses_left").length === 1, "the admin isn't told");
});

await check("an invitation that was deleted, ran out or was cancelled mid-way gives nothing", async () => {
  const gone = await invite(["cS1"]); const token = tokenOf(gone);
  ok(await call("DELETE", `/invitations/${gone.id}`, "adminA"), "delete");
  expect((await accept(token)).status === 404 && !teacherOf("cS1"), "deleted");
  const old = await invite(["cS1"]);
  sql(`update invitations set expires_at = now() - interval '1 minute' where id = '${u(old.id)}'`);
  expect((await accept(old)).status === 410 && !teacherOf("cS1"), "run out");
  // Deleted in the very moment between giving the class and marking it used.
  const late = await invite(["cS1"]); const id = u(late.id), t = tokenOf(late);

  gw.fault = (service, m, p) => { if (m === "PATCH" && /^\/invitations/.test(p)) sql(`delete from invitations where id = '${id}'`); return null; };
  const r = await accept(t); gw.fault = null;
  expect(r.status === 410, "cancelled mid-way: " + show(r));
  expect(!teacherOf("cS1"), "the class stayed theirs");
});

await check("a server that stopped half-way: accepting again gives the rest", async () => {
  allow500();
  const inv = await invite(["cS1", "cS2"]);
  let seen = 0;
  gw.fault = (service, m, p) => (m === "PATCH" && /^\/courses/.test(p) && ++seen > 1 ? "fail" : null);
  const r = await accept(inv); gw.fault = null;
  expect(r.status === 500, "it said it worked: " + show(r));
  ok(await accept(inv), "again"); await quiet();
  expect(teacherOf("cS1") === "neu" && teacherOf("cS2") === "neu", "not both");
  expect(/2 classes/.test(notices("neu", "course_assigned")[0]?.title ?? ""), "told of both: " + JSON.stringify(notices("neu", "course_assigned")));
});

await check("the courses of an open invitation can be changed, by this school's admins only, until it is used", async () => {
  const inv = await invite(["cS1"]);
  const put = (by, ids, id = inv.id) => call("PUT", `/invitations/${id}/courses`, by, { courseIds: ids.map(u) });
  for (const who of ["tS1", "stf", "sOne", "pOne", "nos", "sup", "adminB", null]) { const r = await put(who, ["cS2"]); expect(r.status >= 400, `${who} changed it: ${show(r)}`); }
  code(await put("adminA", ["cB2"]), 404, "course_not_found", "another school's course");
  code(await put("adminA", ["cP2"]), 409, "course_has_teacher", "a taught course");
  expect(titles(ok(await put("adm2", ["cS2", "cP1"]), "changed").courses) === "Course P1,Course S2", "what was saved");
  const staff = ok(await call("POST", "/invitations", "adminA", { email: "neu2@x.test", role: "staff" }), "staff", 201).invitation;
  code(await put("adminA", ["cS1"], staff.id), 400, "courses_teacher_only", "a staff invitation");
  ok(await accept(inv), "accept"); await quiet();
  expect(!teacherOf("cS1") && teacherOf("cS2") === "neu" && teacherOf("cP1") === "neu", "the last choice counts");
  code(await put("adminA", ["cS1"]), 409, "invitation_not_open", "a used one");
});

await check("changed in the moment of accepting: what the invitation said last counts", async () => {
  const inv = await invite(["cS1"]); const id = u(inv.id);
  gw.fault = (service, m, p) => { if (m === "PATCH" && /^\/invitations/.test(p)) sql(`update invitations set course_ids = '["${u("cS2")}"]' where id = '${id}'`); return null; };
  const r = await accept(inv); gw.fault = null; ok(r, "accept"); await quiet();
  expect(!teacherOf("cS1") && teacherOf("cS2") === "neu", `cS1 ${teacherOf("cS1") || "-"}, cS2 ${teacherOf("cS2") || "-"}`);
});

await check("a teacher is never invited without a course: one by one, in a list, sent again, or by taking the last one off", async () => {
  const was = one("select count(*) from invitations"), no = (r, what) => code(r, 400, "courses_required", what);
  emails.length = 0;
  for (const body of [{}, { courseIds: [] }, { courseIds: null }, { role: undefined }]) no(await call("POST", "/invitations", "adminA", { email: "neu@x.test", role: "teacher", ...body }), JSON.stringify(body));
  const es = await call("POST", "/invitations", "adminA", { email: "neu@x.test", role: "teacher" }, { "X-SQ-Lang": "es" });
  expect(/al menos un curso/.test(es.json.error), show(es));
  // A list: only the rows that name a free course of this school go out.
  const list = await call("POST", "/invitations/bulk", "adminA", { rows: [
    { email: "neu@x.test", role: "teacher" }, { email: "neu@x.test", role: "teacher", courseIds: [u("cB2")] }, { email: "neu@x.test", role: "teacher", courseIds: [u("cP2")] },
    { email: "neu2@x.test", role: "teacher", courseIds: [u("cS1")] }, { email: "other@x.test", role: "staff" }] });
  expect(list.json.results.map((r) => r.code ?? r.success).join() === "courses_required,course_not_found,course_has_teacher,true,true", show(list));
  expect(Number(one("select count(*) from invitations")) === Number(was) + 2 && emails.length === 2, "rows / e-mails: " + emails.length);
  expect(one("select course_ids::text from invitations where email = 'neu2@x.test' and status = 'pending' order by created_at desc limit 1").includes(u("cS1")), "the list's course");
  // Changed to none; one from before the rule, sent again.
  const inv = await invite(["cS2"], "neu");
  no(await call("PUT", `/invitations/${inv.id}/courses`, "adminA", { courseIds: [] }), "changed to none");
  const old = await invite([], "neu2"); later10();
  no(await call("POST", `/invitations/${old.id}/send`, "adminA"), "an old one sent again");
  const many = ok(await call("POST", "/bulk/invitations/send", "adminA", { ids: [old.id, inv.id] }), "many sent again");
  expect(many.results.map((r) => r.code ?? "sent").join() === "courses_required,sent", show({ status: 200, json: many }));
  // It is still good for the one who has it.
  ok(await accept(old, "neu2"), "an old one accepted");
});

await check("from the course form: an invited teacher is chosen, moved and taken off", async () => {
  const a = await invite([], "neu"), b = await invite(["cS1"], "neu2");
  const put = (by, course, id) => call("PUT", `/courses/${course}/invited-teacher`, by, { invitationId: id });
  const on = (inv) => one(`select coalesce(course_ids::text, '') from invitations where id = '${u(inv.id)}'`);
  for (const who of ["tS1", "stf", "sOne", "pOne", "nos", "sup", "adminB", null]) { const r = await put(who, "cS1", a.id); expect(r.status >= 400, `${who}: ${show(r)}`); }
  ok(await put("adminA", "cS1", a.id), "to neu");
  expect(on(a).includes(u("cS1")) && !on(b), `moved: ${on(a)} / ${on(b)}`);
  ok(await put("adminA", "cS1", a.id), "again"); expect(on(a).split(u("cS1")).length === 2, "twice on it");
  code(await put("adminA", "cP2", a.id), 409, "course_has_teacher", "a taught course");
  code(await put("adminA", "cB2", a.id), 404, "course_not_found", "another school's course");
  code(await put("adminB", "cB2", a.id), 409, "invitation_not_open", "another school's invitation");
  ok(await put("adminA", "cS1", null), "nobody"); expect(!on(a), "still on it: " + on(a));
  ok(await put("adminA", "cS2", a.id), "cS2"); ok(await accept(a), "accept"); await quiet();
  expect(teacherOf("cS2") === "neu" && !teacherOf("cS1"), "given");
});

await check("someone who works here already keeps their roles and gets the classes; one's own invitation is refused", async () => {
  const inv = await invite(["cS1"], "stf");
  ok(await accept(inv, "stf"), "accept"); await quiet();
  expect(one(`select string_agg(role, ',' order by role) from school_member_roles where user_id = '${u("stf")}' and school_id = '${u("sA")}'`) === "staff,teacher", "roles");
  expect(one(`select teacher_id from courses where id = '${u("cS1")}'`) === u("stf"), "the class");
  const mine = one("select count(*) from invitations");
  code(await call("POST", "/invitations", "adm2", { email: "adm2@x.test", role: "teacher", courseIds: [u("cS2")] }), 400, "own_invite", "adm2 invites themselves");
  expect(one("select count(*) from invitations") === mine, "kept");
  const theirs = await invite([], "adm2");
  code(await call("PUT", `/invitations/${theirs.id}/courses`, "adm2", { courseIds: [u("cS2")] }), 403, "own_invite", "adm2 chooses their own");
  code(await call("PUT", "/courses/cS2/invited-teacher", "adm2", { invitationId: theirs.id }), 403, "own_invite", "adm2, from the course");
});

await check("sent again: only with a course that can still be theirs, and the e-mail names only those", async () => {
  const inv = await invite(["cS1", "cS2"]), send = () => (later10(), call("POST", `/invitations/${inv.id}/send`, "adminA"));
  ok(await call("PATCH", "/courses/cS1", "adminA", { teacherId: u("tS1") }), "cS1 goes to somebody else");
  await quiet(); emails.length = 0; // their own notice
  ok(await send(), "sent again");
  const mail = JSON.stringify(emails);
  expect(emails.length === 1 && /Course S2/.test(mail) && !/Course S1/.test(mail), "it offers a class that is somebody else's: " + mail.match(/Course S\d/g));
  sql(`update courses set teacher_id = '${u("tS1")}' where id = '${u("cS2")}'; update invitations set course_ids = course_ids || '["00000000-0000-4000-8000-00000000dead"]' where id = '${u(inv.id)}'`);
  code(await send(), 400, "courses_required", "nothing left to teach: both taken, one deleted");
  const many = ok(await call("POST", "/bulk/invitations/send", "adminA", { ids: [inv.id] }), "many");
  expect(many.results[0].code === "courses_required" && emails.length === 1, show({ status: 200, json: many }));
  // Theirs already counts (they accepted half-way, or were given it by hand).
  sql(`update courses set teacher_id = '${u("neu")}' where id = '${u("cS1")}'`);
  ok(await send(), "their own class"); expect(/Course S1/.test(JSON.stringify(emails[1])), "named");
});

await check("removed from the school, or a role taken away, in the moment of accepting: the invitation gives nothing back", async () => {
  // Removed: the answer of the step that gives the role waits until they are out.
  const during = async (who, inv, act) => {
    let go; const hold = new Promise((r) => (go = r)); let caught;
    const reached = new Promise((r) => (caught = r));
    gw.fault = (service, m, p) => (/rpc\/sq_add_member_role/.test(p) ? (caught(), { hold }) : null);
    const accepting = accept(inv, who);
    await reached; gw.fault = null; await new Promise((r) => setTimeout(r, 150));
    ok(await act(), "the admin's change"); go();
    return accepting;
  };
  const roles = (who) => one(`select coalesce(string_agg(role, ',' order by role), '') from school_member_roles where user_id = '${u(who)}' and school_id = '${u("sA")}'`);
  const a = await invite(["cS1"], "stf");
  const r = await during("stf", a, () => call("PUT", `/users/${u("stf")}/roles`, "adminA", { roles: ["staff"], expected: ["staff", "teacher"] }));
  expect(r.status === 410, "teacher role taken away: " + show(r));
  expect(roles("stf") === "staff" && !teacherOf("cS1"), `roles ${roles("stf")}, cS1 ${teacherOf("cS1") || "-"}`);
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("stf")}', '${u("sB")}', 'staff') on conflict do nothing`);
  const b = await invite(["cS2"], "stf");
  const r2 = await during("stf", b, () => call("DELETE", `/users/${u("stf")}`, "adminA"));
  expect(r2.status === 410, "removed: " + show(r2));
  expect(roles("stf") === "" && !teacherOf("cS2"), `removed, and now ${roles("stf")}, cS2 ${teacherOf("cS2") || "-"}`);
});

await check("a list with a broken row: said of that row, the others go out", async () => {
  emails.length = 0;
  const r = await call("POST", "/invitations/bulk", "adminA", { rows: [{ email: "a1@x.test", role: "staff" }, null, { email: 5, role: "staff" }, "x", { email: "a2@x.test", role: "teacher", courseIds: 7 }, { email: "a3@x.test", role: ["teacher"] }, { email: "a4@x.test", role: "staff" }] });
  expect(r.status === 207 && r.json.succeeded === 2 && r.json.results.length === 7, show(r));
  expect(emails.length === 2, "e-mails " + emails.length);
});

await check("an extra role is told once, also when accepting only worked at the second try", async () => {
  allow500();
  const inv = await invite(["cS1"], "stf");
  gw.fault = (service, m, p) => (m === "PATCH" && /^\/courses/.test(p) ? "fail" : null);
  const r = await accept(inv, "stf"); gw.fault = null; expect(r.status === 500, show(r));
  ok(await accept(inv, "stf"), "again"); await quiet();
  expect(notices("stf", "role_changed").length === 1, "told " + notices("stf", "role_changed").length + " times");
});

await check("Send pressed twice at once is one e-mail", async () => {
  const inv = await invite(["cS1"]); emails.length = 0; later10();
  // Both have read the invitation before either writes it.
  let go, reads = 0; const both = new Promise((r) => (go = r));
  gw.fault = (service, m, p) => { if (m !== "GET" || !/^\/invitations\?select=\*/.test(p)) return null; if (++reads === 2) go(); return { hold: both }; };
  const rs = await Promise.all([1, 2].map(() => call("POST", `/invitations/${inv.id}/send`, "adminA"))); gw.fault = null;
  expect(rs.map((r) => r.json.code ?? r.status).sort().join() === "200,invitation_too_soon" && emails.length === 1, `${emails.length} e-mails; ${rs.map(show).join()}`);
  later10(); ok(await call("POST", `/invitations/${inv.id}/send`, "adminA"), "later"); expect(emails.length === 2, "sent again when asked again");
});

await check("the course form never puts more courses on an invitation than one may have", async () => {
  const inv = await invite(["cS1"]);
  sql(`update invitations set course_ids = (select jsonb_agg(gen_random_uuid()) from generate_series(1, 50)) where id = '${u(inv.id)}'`);
  const r = await call("PUT", "/courses/cS2/invited-teacher", "adminA", { invitationId: inv.id });
  expect(r.status === 200 || r.json?.code === "courses_invalid", show(r));
  expect(Number(one(`select jsonb_array_length(course_ids) from invitations where id = '${u(inv.id)}'`)) <= 50, "51 of them");
});

await check("two admins, two servers: each puts a different class on the same invitation at once, and both are on it", async () => {
  const second = (await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=2")).app.listen(0);
  try {
    const inv = await invite(["cP1"]);
    const there = (course, who) => fetch(`http://127.0.0.1:${second.address().port}/api/courses/${u(course)}/invited-teacher`, { method: "PUT", headers: { Authorization: `Bearer ${tokenFor(who)}`, "Content-Type": "application/json" }, body: JSON.stringify({ invitationId: u(inv.id) }) });
    for (let i = 0; i < 5; i++) {
      sql(`update invitations set course_ids = '["${u("cP1")}"]' where id = '${u(inv.id)}'`);
      const [x, y] = await Promise.all([call("PUT", "/courses/cS1/invited-teacher", "adminA", { invitationId: inv.id }), there("cS2", "adm2")]);
      ok(x, "first"); expect(y.status === 200, "second: " + y.status);
      const on = one(`select course_ids::text from invitations where id = '${u(inv.id)}'`);
      expect(["cP1", "cS1", "cS2"].every((c) => on.includes(u(c))), `round ${i}: one is gone: ${on.split(",").length} left`);
    }
  } finally { second.close(); }
});

await check("a parent's invitation for the wrong child, deleted while it is being accepted: no link to that child stays", async () => {
  sql(`select sq_add_member_role('${u("stf")}', '${u("sA")}', 'parent', false)`);
  const inv = ok(await call("POST", "/invitations", "adminA", { email: "stf@x.test", role: "parent", studentId: u("sOne") }), "invite", 201).invitation;
  const id = u(inv.id), t = tokenOf(inv);
  gw.fault = (service, m, p) => { if (m === "PATCH" && /^\/invitations/.test(p)) sql(`delete from invitations where id = '${id}'`); return null; };
  const r = await accept(t, "stf"); gw.fault = null;
  expect(r.status === 410, show(r));
  expect(one(`select count(*) from parent_student_links where parent_id = '${u("stf")}'`) === "0", "still sees the child");
});

await check("the parents of an imported student are invited when the student joins, also when whoever imported them has left the platform", async () => {
  sql(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at, parent_emails) values ('neu@x.test', 'student', '${u("sA")}', null, 'pending', 'tok-parents', now() + interval '5 days', '["mum@x.test"]')`);
  sql(`update schools set default_locale = 'es' where id = '${u("sA")}'`); emails.length = 0;
  ok(await accept("tok-parents"), "accept"); await quiet();
  expect(one("select count(*) from invitations where email = 'mum@x.test' and role = 'parent'") === "1", "the parent was never invited");
  const mail = JSON.stringify(emails.find((m) => JSON.stringify(m).includes("mum@x.test")) ?? {});
  expect(/La administración/.test(mail) && !/administrator/.test(mail), "the letter isn't all in Spanish");
});

await check("every kind of invitation accepted at once, by somebody of another school: all the roles, nothing of the other school lost, one role in use", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adminB")}', '${u("sB")}', 'admin') on conflict do nothing`);
  const mail = one(`select email from profiles where id = '${u("adminB")}'`);
  for (let i = 0; i < 3; i++) { // an account may accept 30 times in 15 minutes
    sql(`delete from school_memberships where user_id = '${u("adminB")}' and school_id = '${u("sA")}'; update profiles set school_id = '${u("sB")}', role = 'admin' where id = '${u("adminB")}'; update courses set teacher_id = null where id = '${u("cS1")}'; delete from invitations;
         insert into invitations (email, role, school_id, invited_by, token, student_id, program_id, course_ids, expires_at)
         select '${mail}', r, '${u("sA")}', '${u("adminA")}', 'all-' || r, case when r = 'parent' then '${u("sOne")}'::uuid end, case when r = 'student' then '${u("progP")}'::uuid end, case when r = 'teacher' then '["${u("cS1")}"]'::jsonb end, now() + interval '1 day' from unnest(array['teacher', 'staff', 'student', 'parent']) r`);
    const rs = await Promise.all(["teacher", "staff", "student", "parent", "teacher", "staff", "student", "parent"].map((r) => call("POST", `/invitations/accept/all-${r}`, "adminB")));
    expect(rs.every((r) => r.status === 200), rs.map(show).join(" | "));
    const roles = (s) => one(`select string_agg(role, ',' order by role) from school_member_roles where user_id = '${u("adminB")}' and school_id = '${u(s)}'`);
    expect(roles("sA") === "parent,staff,student,teacher" && roles("sB") === "admin", `A: ${roles("sA")}, B: ${roles("sB")}`);
    expect(one(`select p.school_id = m.school_id and p.role = m.role from profiles p join school_memberships m on m.user_id = p.id and m.school_id = '${u("sA")}' where p.id = '${u("adminB")}'`) === "t", "the role in use differs between the two");
    expect(one(`select teacher_id from courses where id = '${u("cS1")}'`) === u("adminB"), "the class");
  }
});

await check("accepting against deleting, giving the class away and taking the role away, at the same moment: never a class without the role, never somebody else's class", async () => {
  for (let i = 0; i < 12; i++) {
    sql(`delete from invitations; delete from school_member_roles where user_id = '${u("stf")}' and role <> 'staff'; update school_memberships set role = 'staff' where user_id = '${u("stf")}'; update courses set teacher_id = null where id in ('${u("cS1")}', '${u("cS2")}')`);
    const inv = await invite(["cS1", "cS2"], "stf"), t = tokenOf(inv);
    const other = [() => call("DELETE", `/invitations/${inv.id}`, "adminA"), () => call("PATCH", "/courses/cS1", "adminA", { teacherId: u("tS1") }), () => call("PUT", `/users/${u("stf")}/roles`, "adminA", { roles: ["staff"], expected: ["staff", "teacher"] })][i % 3];
    const wait = (i >> 2) * 40;
    const [a, b] = await Promise.all([accept(t, "stf"), new Promise((r) => setTimeout(r, wait)).then(other)]); await quiet();
    const teacher = one(`select count(*) from school_member_roles where user_id = '${u("stf")}' and role = 'teacher'`) === "1", mine = one(`select string_agg(title, ',' order by title) from courses where teacher_id = '${u("stf")}'`);
    const told = `round ${i}: accept ${a.status}, other ${b.status}; teacher ${teacher}, classes ${mine}, cS1 ${teacherOf("cS1") || "-"}`;
    expect(teacher || !mine, told);
    expect(a.status < 500 && b.status < 500, told);
    if (i % 3 === 0) expect(b.status !== 200 || a.status === 200 || !teacher, told);
    if (i % 3 === 1) expect(teacherOf("cS1") === "tS1" && mine === "Course S2", told);
    if (i % 3 === 2 && b.status === 200) expect(!teacher && !mine, told);
  }
});

await check("who can't take up an invitation doesn't, and loses nothing by trying: another address, suspended, the platform's team, a school that is closed; everyone else is added to", async () => {
  const roles = (who, s = "sA") => one(`select coalesce(string_agg(role, ',' order by role), '') from school_member_roles where user_id = '${u(who)}' and school_id = '${u(s)}'`);
  const profile = (who) => one(`select coalesce(role, '-') || ' ' || coalesce(school_id::text, '-') || ' ' || is_suspended from profiles where id = '${u(who)}'`);
  const refused = async (who, inv, status, what) => {
    const before = [roles(who), roles(who, "sB"), profile(who)].join("|");
    const r = await accept(inv, who); await quiet();
    expect(r.status === status, `${what}: ${show(r)}`);
    expect([roles(who), roles(who, "sB"), profile(who)].join("|") === before && !teacherOf("cS1") && one(`select status from invitations where id = '${u(inv.id)}'`) === "pending", `${what}: something changed`);
  };
  const inv = await invite(["cS1"]);
  await refused("neu2", inv, 403, "another address");
  sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("stf")}', '${u("sA")}')`);
  sql(`insert into invitations (email, role, school_id, invited_by, token, course_ids) values ('stf@x.test', 'student', '${u("sA")}', '${u("adminA")}', 'tk-stf', null), ('sup@x.test', 'teacher', '${u("sA")}', '${u("adminA")}', 'tk-sup', '["${u("cS1")}"]')`);
  const byToken = (t) => ({ id: one(`select id from invitations where token = '${t}'`) });
  await refused("stf", byToken("tk-stf"), 403, "suspended here, invited as a student");
  await refused("sup", byToken("tk-sup"), 409, "platform's team");
  sql(`update schools set is_active = false where id = '${u("sA")}'`);
  await refused("neu", inv, 410, "school suspended");
  sql(`update schools set is_active = true, deleted_at = now() where id = '${u("sA")}'`);
  await refused("neu", inv, 410, "school deleted");
  sql(`update schools set deleted_at = null where id = '${u("sA")}'; delete from school_member_suspensions; delete from invitations where token like 'tk-%'`);
  // The one who sent it isn't an admin any more: the school's invitation still stands, and says nothing wrong to anyone.
  sql(`delete from invitations`);
  const second = await invite(["cS1"], "neu", "adm2");
  ok(await call("PUT", `/users/${u("adm2")}/roles`, "adminA", { roles: ["staff"], expected: ["admin"] }), "the sender is staff now");
  code(await call("DELETE", `/invitations/${second.id}`, "adm2"), 403, undefined, "a former admin deletes it");
  // An account with a role and no school is what the invitation says, and nothing of the old role.
  sql(`update invitations set email = 'nos@x.test' where id = '${u(second.id)}'`);
  ok(await accept(second, "nos"), "role but no school"); await quiet();
  expect(roles("nos") === "teacher" && profile("nos").startsWith("teacher ") && teacherOf("cS1") === u("nos"), `${roles("nos")}; ${profile("nos")}; ${teacherOf("cS1")}`);
});

await check("the mail server is down: the invitation is there and says it wasn't sent, and sending again works", async () => {
  globalThis.__mailDown = true;
  const r = await call("POST", "/invitations", "adminA", { email: "neu@x.test", role: "teacher", courseIds: [u("cS1")] });
  globalThis.__mailDown = false;
  expect(r.status === 201 && r.json.emailed === false, show(r));
  emails.length = 0;
  ok(await call("POST", `/invitations/${r.json.invitation.id}/send`, "adminA"), "again"); expect(emails.length === 1, `${emails.length} e-mails`);
  ok(await accept(r.json.invitation), "accept");
});

await check("a student invitation cancelled while someone who is staff here accepts it: no class, chat or bill of it stays; what they had before does", async () => {
  sql(`insert into tuition_plans (school_id, program_id, amount_cents, currency) values ('${u("sA")}', '${u("progP")}', 90000, 'usd')`);
  const has = (who) => one(`select (select count(*) from course_enrollments e join courses c on c.id = e.course_id where e.student_id = '${u(who)}' and c.school_id = '${u("sA")}') || ' ' || (select count(*) from tuition_payments where student_id = '${u(who)}') || ' ' || (select count(*) from chat_channel_members m join chat_channels c on c.id = m.channel_id where m.user_id = '${u(who)}' and c.type = 'program')`);
  const send = (who) => one(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at, program_id) values ('${who.toLowerCase()}@x.test', 'student', '${u("sA")}', '${u("adminA")}', 'pending', md5(random()::text) || md5(random()::text), now() + interval '7 days', '${u("progP")}') returning token`).split("\n")[0];
  for (const who of ["stf", "sOne", "neu"]) { // staff, already a student, nobody yet
    const before = has(who), token = send(who);
    gw.fault = (service, m, p) => { if (m === "PATCH" && /^\/invitations/.test(p)) { gw.fault = null; sql(`delete from invitations where token = '${token}'`); } return null; };
    const r = await accept(token, who); gw.fault = null;
    expect(r.status === 410 && has(who) === before, `${who}: ${show(r)}; classes, bills, chats ${before} -> ${has(who)}`);
  }
  // The same, not cancelled: they are in, and billed (also after the one that was taken back).
  ok(await accept(send("stf"), "stf"), "accept"); await quiet();
  expect(/^[1-9]\d* [1-9]\d* 1$/.test(has("stf")), `accepted: ${has("stf")}`);
});

await check("a list imported while the student accepts: said that the invitation was used, not that it was changed", async () => {
  one(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at) values ('neu@x.test', 'student', '${u("sA")}', '${u("adminA")}', 'pending', 'imp-token-0123456789', now() + interval '7 days')`);
  const rows = [{ email: "neu@x.test", firstName: "Nel", lastName: "New", program: "PP" }];
  gw.fault = (service, m, p) => { if (m === "PATCH" && /^\/invitations/.test(p)) { gw.fault = null; sql(`update invitations set status = 'accepted' where token = 'imp-token-0123456789'`); } return null; };
  const r = ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows }), "import"); gw.fault = null;
  expect(r.results[0].success === false && r.results[0].code === "invitation_used", JSON.stringify(r.results));
});

// ── Ten minutes between two sendings, and the invitations of a former admin (owner's decisions, 2026-12-31) ──
const mailsTo = (to) => emails.filter((m) => m.to === to).length;
const waitOver = () => sql("delete from notification_events where key like 'invitation\\_sent:%'");
const newInvite = (email, extra = {}, by = "adminA", headers) => call("POST", "/invitations", by, { email, role: "staff", ...extra }, headers);
/** An open invitation as it was sent `days` ago by `by` (null: their account is gone). */
const openInvite = (email, by, { role = "staff", days = 1, extra = {} } = {}) => {
  const cols = { email, role, school_id: u("sA"), invited_by: by && u(by), status: "pending", token: `tok-${email}-${Math.random()}`, expires_at: ctx.iso(7 * ctx.DAY), created_at: ctx.iso(-days * ctx.DAY), ...extra };
  return one(`insert into invitations (${Object.keys(cols).join(", ")}) values (${Object.values(cols).map((v) => (v === null ? "null" : `'${v}'`)).join(", ")}) returning id`);
};
const review = async (who = "adminA", headers) => ok(await call("GET", "/invitations", who, undefined, headers), `${who}'s list`);

await check("ten minutes between two sendings of one invitation, whichever way it leaves: sent again, deleted and invited again, in a list, in bulk, by an import; it says when", async () => {
  waitOver(); emails.length = 0;
  const inv = ok(await newInvite("ten@x.test"), "invite", 201).invitation;
  const again = await call("POST", `/invitations/${inv.id}/send`, "adm2");
  code(again, 409, "invitation_too_soon", "sent again by another admin");
  const wait = Date.parse(again.json.retryAt) - Date.now();
  expect(wait > 8.5 * 60_000 && wait <= 10 * 60_000 && /in (9|10) min/.test(again.json.error), show(again));
  const es = await call("POST", `/invitations/${inv.id}/send`, "adminA", undefined, { "X-SQ-Lang": "es" });
  expect(/hace menos de 10 minutos/.test(es.json.error) && !/\{\{/.test(es.json.error), show(es));
  const bulk = ok(await call("POST", "/bulk/invitations/send", "adminA", { ids: [inv.id] }), "bulk");
  expect(bulk.succeeded === 0 && bulk.results[0].code === "invitation_too_soon", JSON.stringify(bulk));
  const shown = (await review()).invitations.find((i) => i.id === inv.id);
  expect(shown.sendAgainAt === again.json.retryAt && !("student_id" in shown), JSON.stringify(shown));

  ok(await call("DELETE", `/invitations/${inv.id}`, "adminA"), "deleted");
  code(await newInvite(" TEN@x.test "), 409, "invitation_too_soon", "invited again, other capitals");
  expect(one("select count(*) from invitations where lower(email) = 'ten@x.test'") === "0", "refused, but written");
  const list = ok(await call("POST", "/invitations/bulk", "adminA", { rows: [{ email: "ten@x.test", role: "staff" }, { email: "ten2@x.test", role: "staff" }, { email: "ten2@x.test", role: "staff" }] }), "list");
  expect(mailsTo("ten@x.test") === 1 && mailsTo("ten2@x.test") === 1, `${mailsTo("ten@x.test")} and ${mailsTo("ten2@x.test")} e-mails: ${JSON.stringify(list)}`);

  const file = { rows: [{ email: "tenkid@x.test", firstName: "Kid", lastName: "Ten", program: "PP" }], sendInvites: true };
  await call("POST", "/bulk-import/students/commit", "adminA", file);
  const kid = one("select id from invitations where email = 'tenkid@x.test'");
  if (mailsTo("tenkid@x.test")) {
    sql(`delete from invitations where id = '${kid}'`);
    const r = ok(await call("POST", "/bulk-import/students/commit", "adminA", file), "imported again");
    expect(mailsTo("tenkid@x.test") === 1 && r.results[0].success === false && r.results[0].code === "invitation_too_soon", JSON.stringify(r));
  } else {
    // Imported without e-mail: the first sending is not "again".
    ok(await call("POST", `/invitations/${kid}/send`, "adminA"), "an imported one is sent");
    code(await call("POST", `/invitations/${kid}/send`, "adminA"), 409, "invitation_too_soon", "and again");
  }

  later10();
  ok(await newInvite("ten@x.test"), "ten minutes later", 201);
  expect(mailsTo("ten@x.test") === 2, "the later one left");
});

await check("ten minutes: a corrected address, another role, another school and a second child go at once; one that didn't leave may be sent again at once", async () => {
  waitOver(); emails.length = 0;
  ok(await newInvite("typo@x.test"), "a typing mistake", 201);
  ok(await newInvite("right@x.test"), "put right", 201);
  const first = one("select id from invitations where email = 'typo@x.test'");
  ok(await call("DELETE", `/invitations/${first}`, "adminA"), "deleted");
  ok(await newInvite("typo@x.test", { role: "student", programId: u("progP") }), "another role", 201);
  ok(await newInvite("typo@x.test", {}, "adminB"), "another school", 201);
  for (const kid of ["sOne", "sProg"]) {
    ok(await newInvite("mum@x.test", { role: "parent", studentId: u(kid) }), `the parent of ${kid}`, 201);
  }
  expect(mailsTo("mum@x.test") === 2, "one for each child");

  globalThis.__mailDown = true;
  let inv;
  try { inv = ok(await newInvite("down@x.test"), "mail down", 201); } finally { globalThis.__mailDown = false; }
  expect(inv.emailed === false, JSON.stringify(inv));
  await allow500(async () => {
    globalThis.__mailDown = true;
    try { expect((await call("POST", `/invitations/${inv.invitation.id}/send`, "adminA")).status === 502, "still down"); } finally { globalThis.__mailDown = false; }
  });
  ok(await call("POST", `/invitations/${inv.invitation.id}/send`, "adminA"), "at once, as nothing left");
  expect(mailsTo("down@x.test") >= 1, "it left");
  code(await call("POST", `/invitations/${inv.invitation.id}/send`, "adminA"), 409, "invitation_too_soon", "that one counts");
});

await check("ten minutes, two servers and six presses at one moment: one e-mail", async () => {
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=invites2");
  const server2 = mod2.app.listen(0);
  await new Promise((r) => server2.once("listening", r));
  try {
    const bases = [ctx.base, `http://127.0.0.1:${server2.address().port}/api`];
    for (let round = 0; round < 4; round++) {
      waitOver();
      const id = openInvite(`race${round}@x.test`, "adminA"); emails.length = 0;
      const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => fetch(`${bases[i % 2]}/invitations/${id}/send`, { method: "POST", headers: { Authorization: `Bearer ${tokenFor(u(i % 3 ? "adminA" : "adm2"))}`, "Content-Type": "application/json" } }).then((r) => r.status)));
      expect(rs.filter((x) => x === 200).length === 1 && rs.filter((x) => x === 409).length === 5 && mailsTo(`race${round}@x.test`) === 1, `round ${round}: ${rs.join()}; ${mailsTo(`race${round}@x.test`)} e-mails`);
    }
  } finally { server2.close(); }
});

await check("open invitations of a former admin: the owner is told once and sees who sent what to whom, the admin role first; keeps and cancels one or all; other admins see them and can only cancel", async () => {
  sql(`delete from invitations`);
  openInvite("rev-staff@x.test", "adm2", { days: 1 });
  openInvite("rev-boss@x.test", "adm2", { role: "admin", days: 3 });
  openInvite("rev-arch@x.test", "adm2", { days: 2, extra: { archived: "true" } });
  openInvite("rev-held@x.test", "adm2", { days: 4, extra: { email_status: "held" } });
  openInvite("rev-old@x.test", "adm2", { extra: { expires_at: ctx.iso(-ctx.DAY) } });
  openInvite("rev-done@x.test", "adm2", { extra: { status: "accepted" } });
  openInvite("rev-mine@x.test", "adminA");
  openInvite("rev-sup@x.test", "sup");
  expect((await review()).review.length === 0, "nobody left yet");
  // They stay a teacher here: no admin any more.
  ok(await call("PATCH", `/users/${u("adm2")}/role`, "adminA", { role: "teacher" }), "no longer an admin"); await quiet();
  const told = notices("adminA", "invitations_to_review");
  expect(told.length === 1 && /4 invitations/.test(told[0].title) && /rev-boss@x\.test \(Admin\)/i.test(told[0].body) && /admin role/.test(told[0].body) && told[0].link.startsWith("/dashboard/admin/users?tab=invitations"), JSON.stringify(told));
  expect(!notices("adm2", "invitations_to_review").length && !notices("adminB", "invitations_to_review").length, "somebody else was told");
  const seen = await review();
  expect(seen.canKeep === true && seen.review.map((r) => r.email.split("@")[0]).join() === "rev-boss,rev-staff,rev-arch,rev-held", JSON.stringify(seen.review));
  expect(seen.review.every((r) => r.why === "not_admin" && r.sender === "Abe Second" && !("senderId" in r) && r.created_at) && seen.review[3].held, JSON.stringify(seen.review));
  expect((await call("GET", "/invitations", "adm2")).status === 403, "the former admin reads them");
  code(await call("POST", "/invitations/keep", "adm2", { ids: [seen.review[0].id] }), 403, undefined, "the former admin keeps");

  // Another admin (not the owner).
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("nos")}', '${u("sA")}', 'admin') on conflict do nothing; update profiles set school_id = '${u("sA")}' where id = '${u("nos")}'`);
  const other = await review("nos");
  expect(other.canKeep === false && other.review.length === 4, JSON.stringify(other.review));
  code(await call("POST", "/invitations/keep", "nos", { ids: [seen.review[1].id] }), 403, "owner_only", "another admin keeps");
  ok(await call("DELETE", `/invitations/${seen.review[1].id}`, "nos"), "another admin cancels");
  // Nobody of another school, and no ids of another school.
  const beta = await call("POST", "/invitations/keep", "adminB", { ids: seen.review.map((r) => r.id) });
  expect(beta.status === 403 || beta.json.kept.length === 0, "another school: " + show(beta));
  for (const ids of [undefined, [], "x", [7], Array(501).fill("x")]) expect((await call("POST", "/invitations/keep", "adminA", { ids })).status === 400, `taken: ${JSON.stringify(ids)?.slice(0, 20)}`);
  for (const who of ["tS1", "stf", "sOne", "pOne", "neu"]) expect((await call("POST", "/invitations/keep", who, { ids: [seen.review[0].id] })).status === 403, `${who} keeps`);

  const id = (e) => one(`select id from invitations where email = '${e}'`);
  const kept = ok(await call("POST", "/invitations/keep", "adminA", { ids: [id("rev-arch@x.test"), id("rev-mine@x.test"), "nonsense"] }), "keep one");
  expect(kept.kept.join() === id("rev-arch@x.test"), JSON.stringify(kept)); await quiet();
  expect(one(`select invited_by from invitations where email = 'rev-arch@x.test'`) === u("adminA"), "the owner answers for it now");
  expect(one(`select count(*) from platform_audit_log where action = 'invitation.kept' and metadata::text like '%${u("adm2")}%'`) === "1", "the log says who sent it");
  expect((await review()).review.map((r) => r.email).join() === "rev-boss@x.test,rev-held@x.test", "kept or cancelled ones are gone from the list");
  // Both at once: once.
  const both = [id("rev-boss@x.test"), id("rev-held@x.test")];
  const two = await Promise.all([1, 2].map(() => call("POST", "/invitations/keep", "adminA", { ids: both })));
  expect(two.every((r) => r.status === 200) && two[0].json.kept.length + two[1].json.kept.length === 2, two.map(show).join());
  expect((await review()).review.length === 0, "all kept");
});

await check("a former admin: removed, suspended, deleted, made an admin again, an admin of another school only; the platform's team and the owner's own are never listed; a kept one still works", async () => {
  sql(`delete from invitations; delete from notifications where type = 'invitations_to_review'; delete from notification_events`);
  const id = openInvite("why@x.test", "adm2");
  const why = async () => (await review()).review.map((r) => `${r.why}/${r.sender}`).join();
  expect((await why()) === "", "an admin");
  // An admin at Beta, a parent here: what they are elsewhere doesn't count.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adm2")}', '${u("sB")}', 'admin') on conflict do nothing`);
  ok(await call("PATCH", `/users/${u("adm2")}/role`, "adminA", { role: "staff" }), "demoted here"); await quiet();
  expect((await why()) === "not_admin/Abe Second", await why());
  ok(await call("DELETE", `/users/${u("adm2")}`, "adminA", {}), "removed from Alpha"); await quiet();
  expect((await why()) === "removed/Abe Second", await why());
  expect(notices("adminA", "invitations_to_review").length === 1, `told ${notices("adminA", "invitations_to_review").length} times for one invitation`);
  // Back as an admin: nothing to look at.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adm2")}', '${u("sA")}', 'admin') on conflict (user_id, school_id) do update set role = 'admin'`);
  expect((await why()) === "", "an admin again: " + (await why()));
  // Suspended by the school over a payment (as a student or parent of theirs): still its admin.
  sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("adm2")}', '${u("sA")}')`);
  expect((await why()) === "", "suspended as a parent, an admin still: " + (await why()));
  sql(`delete from school_member_suspensions`);
  sql(`update profiles set is_suspended = true where id = '${u("adm2")}'`);
  expect((await why()) === "suspended/Abe Second", await why());
  sql(`update invitations set invited_by = null where id = '${id}'`);
  expect((await why()) === "deleted/null", await why());
  // Kept, it is an invitation like any other.
  sql(`update invitations set email = 'neu@x.test' where id = '${id}'`);
  ok(await call("POST", "/invitations/keep", "adminA", { ids: [id] }), "keep");
  ok(await accept({ id }), "accepted after it was kept"); await quiet();
  expect(notices("adminA", "invitation_accepted").length >= 1, "the owner hears of it, as its sender");
});

await check("a former admin's open invitations: the notice is in the owner's language, and a lookup that fails is said, not hidden", async () => {
  sql(`delete from invitations; delete from notifications where type = 'invitations_to_review'; delete from notification_events; update profiles set locale = 'es' where id = '${u("adminA")}'`);
  openInvite("uno@x.test", "adm2");
  ok(await call("PUT", `/users/${u("adm2")}/roles`, "adminA", { roles: ["staff"], expected: ["admin"] }), "the admin role taken off"); await quiet();
  const [n] = notices("adminA", "invitations_to_review");
  expect(n && /ya no administra/.test(n.title) && /uno@x\.test/.test(n.body) && !/\{\{|invitations_to_review/.test(n.title + n.body), JSON.stringify(n));
  gw.fault = (service, m, p) => (m === "GET" && /^\/invitations\?/.test(p) && /status=eq\.pending/.test(p) ? "slow" : null); // given up for taking too long
  try { const r = await review(); expect(r.review === null && r.invitations.length === 1, JSON.stringify(r)); } finally { gw.fault = null; }
});

process.exit(ctx.finish() ? 1 : 0);
