// Academic records suite: what a certificate, a transcript code, a parent
// digest, a module lock and an old invitation still say (or still open) after
// something changed: a certificate withdrawn, a score held back, a person
// removed, suspended or demoted, a program deleted, two requests at once.
//
//   node suites/records/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    // A student of both schools; a parent here who teaches at Beta and works there now.
    { id: "s2s", role: "student", school_id: "sA", first_name: "Two", last_name: "Schools", email: "s2s@x.test" },
    { id: "ptB", role: "teacher", school_id: "sB", first_name: "Pam", last_name: "Teachesthere", email: "ptb@x.test" },
  );
  S.course_enrollments.push({ course_id: "cA", student_id: "s2s", status: "active" }, { course_id: "cB", student_id: "s2s", status: "active" });
  S.parent_student_links.push({ id: "l2", parent_id: "ptB", student_id: "s2" });
  S.certificate_settings = [{ school_id: "sA", enabled: true, configured_at: new Date().toISOString(), issue_mode: "auto", pass_percent: 60 }];
  S.assignments = [{ id: "as1", course_id: "cA", title: "RX essay", is_published: true, points_possible: 100, assignment_type: "standard" }];
  S.submissions = [
    { id: "sub1", assignment_id: "as1", student_id: "s1", status: "submitted", submitted_at: new Date(Date.now() - 86400000).toISOString() },
    { id: "subD", assignment_id: "as1", student_id: "sDrop", status: "submitted", submitted_at: new Date(Date.now() - 86400000).toISOString() },
  ];
  S.programs = [
    { id: "prog", school_id: "sA", name: "RX program", is_active: true },
  ];
  S.courses.push({ id: "cP", school_id: "sA", teacher_id: "tA", title: "RX program course", is_published: true, program_id: "prog" });
  return S;
}

const ctx = await makeCtx({
  name: "records",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${q("s2s")}', '${q("sB")}', 'student'), ('${q("ptB")}', '${q("sA")}', 'parent')
             on conflict (user_id, school_id) do update set role = excluded.role;`);
  },
});
const { call, check, expect, ok, sql, A, settle, emails } = ctx;
const u = (a) => (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const count = (q) => Number(one(q));
const until = async (fn, ms = 5000) => { for (let t = 0; t < ms; t += 100) { if (fn()) return true; await settle(100); } return false; };
const validCerts = (who) => count(`select count(*) from certificates where student_id='${u(who)}' and status='valid'`);

// ── certificates ────────────────────────────────────────────────────────────

await check("certificate: one the school withdrew isn't issued again by itself; an admin still can by hand", async () => {
  ok(await call("PATCH", "/submissions/sub1/grade", "tA", { grade: 90 }), "grade");
  expect(await until(() => validCerts("s1") === 1), "auto mode issues the first one");
  const id = one(`select id from certificates where student_id='${u("s1")}'`);
  ok(await call("POST", `/certificates/${id}/revoke`, "adminA", { reason: "copied work" }), "revoke");
  ok(await call("PATCH", "/submissions/sub1/grade", "tA", { grade: 91 }), "grade again");
  await settle(1000);
  expect(validCerts("s1") === 0, `a new valid certificate appeared after the school withdrew it: ${validCerts("s1")}`);
  ok(await call("POST", "/certificates/issue", "adminA", { studentId: "s1", courseId: "cA" }), "issued again by hand", 201);
});

await check("certificate: a student who dropped the course gets none by itself when old work is graded", async () => {
  // Its teacher no longer marks work of someone who left (suite agreed-rules); an admin still can.
  expect((await call("PATCH", "/submissions/subD/grade", "tA", { grade: 95 })).status === 409, "the teacher marked it");
  ok(await call("PATCH", "/submissions/subD/grade", "adminA", { grade: 95 }), "grade");
  await settle(1000);
  expect(validCerts("sDrop") === 0, "a certificate of completion for someone who dropped the course");
});

await check("certificate: the approval list leaves out students who haven't finished the course's modules", async () => {
  sql(`update certificate_settings set issue_mode='approval'`);
  sql(`insert into course_modules (id, course_id, title, is_published) values ('${u("mod")}', '${u("cA")}', 'M', true);
       insert into course_lessons (id, course_id, module_id, title, is_published) values ('${u("les")}', '${u("cA")}', '${u("mod")}', 'L', true);
       insert into course_module_items (course_id, module_id, item_type, lesson_id) values ('${u("cA")}', '${u("mod")}', 'lesson', '${u("les")}');`);
  ok(await call("PATCH", "/submissions/sub1/grade", "tA", { grade: 90 }), "grade");
  const before = ok(await call("GET", "/certificates/pending", "adminA"), "pending");
  expect(before.pending.length === 0, `offered although the lesson isn't done: ${JSON.stringify(before.pending)}`);
  ok(await call("POST", "/lessons/les/complete", "s1", {}), "lesson done");
  sql(`update certificate_settings set updated_at = now()`);
  ok(await call("PUT", "/certificates/settings", "adminA", { title: "T", bodyTemplate: "B {studentName}", accentColor: "#c9a054", issueMode: "approval", passPercent: 60, enabled: true }), "settings (clears the cache)");
  const after = ok(await call("GET", "/certificates/pending", "adminA"), "pending");
  expect(after.pending.length === 1 && after.pending[0].studentId === "s1", `then offered: ${JSON.stringify(after.pending)}`);
});

await check("certificate: the student and parent aren't told a percentage that counts held scores, nor the school's note on a withdrawal", async () => {
  const c = ok(await call("POST", "/certificates/issue", "adminA", { studentId: "s1", courseId: "cA" }), "issue", 201);
  sql(`update certificates set final_percent = 42`);
  ok(await call("POST", `/certificates/${c.id}/revoke`, "adminA", { reason: "RX private note" }), "revoke");
  for (const [who, path] of [["s1", "/certificates/mine"], ["s1", `/certificates/${c.id}`], ["p1", `/certificates/${c.id}`]]) {
    const r = await call("GET", path, who);
    expect(r.status === 200 && !r.text.includes("RX private note") && !/"finalPercent":42/.test(r.text), `${who} ${path}: ${r.text.slice(0, 300)}`);
  }
  expect((await call("GET", `/certificates/${c.id}`, "adminA")).json.finalPercent === 42, "the admin sees it");
});

await check("certificate: ten issues at once make one", async () => {
  const rs = await Promise.all(Array.from({ length: 10 }, () => call("POST", "/certificates/issue", "adminA", { studentId: "s1", courseId: "cA" })));
  expect(rs.filter((r) => r.status === 201).length === 1 && validCerts("s1") === 1, `${rs.map((r) => r.status)}`);
});

// ── transcripts ─────────────────────────────────────────────────────────────

const quiz = (id, course, released) => {
  sql(`insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${u(id)}', '${u(course)}', 'RX ${id}', true, ${released});`);
};
const attempt = (id, who, earned, total) =>
  sql(`insert into quiz_attempts (quiz_id, student_id, status, earned_points, total_points, submitted_at) values ('${u(id)}', '${u(who)}', 'graded', ${earned}, ${total}, now());`);

await check("transcript code: shows the same courses and averages as the student's own page, quiz-only courses included", async () => {
  ok(await call("PATCH", "/submissions/sub1/grade", "tA", { grade: 90 }), "grade");
  quiz("qz", "cA2", true);
  attempt("qz", "s1", 5, 10);
  const own = ok(await call("GET", "/transcript/s1", "s1"), "own transcript");
  const { code } = ok(await call("POST", "/transcripts/shares", "s1", {}), "share");
  const pub = ok(await call("POST", "/transcripts/verify", null, { code }), "public transcript");
  expect(own.courses.length === 2, `own page: ${own.courses.map((c) => c.title)}`);
  expect(pub.courses.map((c) => c.title).sort().join() === own.courses.map((c) => c.title).sort().join(), `public ${pub.courses.map((c) => c.title)} vs own ${own.courses.map((c) => c.title)}`);
  expect(pub.gpa === own.gpa && pub.overallPercent === own.overallPercent, `public ${pub.gpa}/${pub.overallPercent} vs own ${own.gpa}/${own.overallPercent}`);
});

await check("transcript code: never a held quiz score, nor another school's course", async () => {
  quiz("qh", "cA2", false);
  attempt("qh", "s1", 1, 10);
  quiz("qB", "cB", true);
  attempt("qB", "s2s", 5, 10);
  const { code } = ok(await call("POST", "/transcripts/shares", "s1", {}), "share");
  const pub = ok(await call("POST", "/transcripts/verify", null, { code }), "public transcript");
  expect(pub.courses.length === 0 && pub.gpa === null, `held score shown: ${JSON.stringify(pub.courses)}`);
  const two = ok(await call("POST", "/transcripts/shares", "s2s", {}), "share");
  const pub2 = ok(await call("POST", "/transcripts/verify", null, { code: two.code }), "public transcript");
  expect(!JSON.stringify(pub2).includes("Beta"), `Beta's course under Alpha's name: ${JSON.stringify(pub2.courses)}`);
});

await check("transcript code: a failed lookup answers 'try again', never a transcript with grades missing", async () => {
  ok(await call("PATCH", "/submissions/sub1/grade", "tA", { grade: 90 }), "grade");
  const { code } = ok(await call("POST", "/transcripts/shares", "s1", {}), "share");
  for (const table of ["transcripts", "courses", "archived_course_grades", "prior_course_grades", "course_enrollments"]) {
    if (one(`select to_regclass('public.${table}') is null`) === "t") throw new Error(`no table ${table}`);
    sql(`revoke select on ${table} from service_role`);
    try {
      const r = await call("POST", "/transcripts/verify", null, { code });
      expect(r.status === 503, `${table} unreadable: ${r.status} ${r.text.slice(0, 160)}`);
    } finally {
      sql(`grant select on ${table} to service_role`);
    }
  }
  ok(await call("POST", "/transcripts/verify", null, { code }), "works again");
});

await check("transcript code: at most 25 live at a time, thirty requests at once included", async () => {
  sql(`insert into transcript_shares (student_id, school_id, code_hash, expires_at) select '${u("s1")}', '${u("sA")}', 'h' || g, now() + interval '5 days' from generate_series(1, 20) g`);
  const live = () => count(`select count(*) from transcript_shares where student_id='${u("s1")}' and revoked_at is null`);
  await Promise.all(Array.from({ length: 30 }, () => call("POST", "/transcripts/shares", "s1", {})));
  expect(live() > 20 && live() <= 25, `${live()} live codes`);
  // All of them saved before any looks again (every answer is held until then): the free places are still given out.
  sql(`delete from transcript_shares where code_hash not like 'h%'`);
  // They all count first (a slow one would else see it full, never save, and leave the others waiting for it).
  const meet = (ms) => { let n = 0, go; const all = new Promise((r) => { go = r; }); return { n: () => n, hold: () => { if (++n === 8) setTimeout(go, ms); return { hold: all }; } }; };
  const counted = meet(0), stored = meet(300);
  gw.fault = (service, m, p) => {
    if (!/transcript_shares/.test(p)) return null;
    const at = m === "POST" ? stored : m === "GET" ? counted : null;
    return at && at.n() < 8 ? at.hold() : null;
  };
  const rs = await Promise.all(Array.from({ length: 8 }, () => call("POST", "/transcripts/shares", "s1", {})));
  gw.fault = null;
  const got = rs.filter((r) => r.status === 201).length;
  expect(counted.n() === 8 && stored.n() === 8 && got >= 1 && got <= 5 && live() === 20 + got && rs.every((r) => [201, 409].includes(r.status)), `answers ${rs.map((r) => r.status)}, ${live()} live`);
});

// ── parent digest ───────────────────────────────────────────────────────────

const sendDigest = async () => {
  ok(await call("PUT", "/parent-digest/settings", "adminA", { enabled: false, frequency: "manual", audience: "all" }), "settings");
  emails.length = 0;
  ok(await call("POST", "/parent-digest/send-now", "adminA", {}), "send now");
  expect(await until(() => count(`select count(*) from digest_runs where status in ('completed','sent','done','failed','partial') or finished_at is not null`) > 0, 8000), "the run ends");
  await settle(600);
  return emails.map((e) => String(e.to).toLowerCase());
};

await check("gradebook: a failed lookup is an error, not a class without grades", async () => {
  ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook");
  ctx.allow500();
  for (const table of ["quizzes", "attendance"]) {
    sql(`revoke select on ${table} from service_role`);
    try {
      const r = await call("GET", "/gradebook?course_id=cA", "tA");
      expect(r.status >= 500, `${table} unreadable: ${r.status} ${r.text.slice(0, 200)}`);
    } finally {
      sql(`grant select on ${table} to service_role`);
    }
  }
});

await check("digest: a quiz score the teacher holds back isn't told to the parents", async () => {
  quiz("qh", "cA", false);
  attempt("qh", "s1", 1, 10);
  const r = ok(await call("POST", "/parent-digest/preview", "adminA", { studentId: "s1" }), "preview");
  expect(!/\b10(\.0)?%/.test(JSON.stringify(r)), `the held 10% is in the digest: ${JSON.stringify(r).match(/.{60}10(\.0)?%.{40}/)?.[0]}`);
});

await check("digest: goes to this school's parents, also one who teaches elsewhere; not to one the school suspended", async () => {
  let to = await sendDigest();
  expect(to.includes("p1@x.test") && to.includes("ptb@x.test"), `sent to ${to}`);
  sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("p1")}', '${u("sA")}')`);
  sql(`update school_digest_settings set last_manual_send_at = null`);
  sql(`delete from digest_runs`);
  to = await sendDigest();
  expect(to.includes("ptb@x.test") && !to.includes("p1@x.test"), `sent to ${to}`);
});

await check("digest preview: counts a parent of this school who works in another one now", async () => {
  const r = ok(await call("POST", "/parent-digest/preview", "adminA", { studentId: "s2" }), "preview");
  expect(r.parentCount === 1, `parents: ${r.parentCount}`);
});

await check("grade notice: not e-mailed to a parent the school suspended; the student still gets theirs", async () => {
  sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("p1")}', '${u("sA")}')`);
  emails.length = 0;
  ok(await call("PATCH", "/submissions/sub1/grade", "tA", { grade: 90 }), "grade");
  await until(() => emails.some((e) => /^s1@/i.test(String(e.to))));
  await settle(500);
  const to = emails.map((e) => String(e.to).toLowerCase());
  expect(to.includes("s1@x.test") && !to.includes("p1@x.test"), `sent to ${to}`);
});

await check("progress report: this school's recent work shows although there is newer work in another school", async () => {
  sql(`insert into assignments (id, course_id, title, is_published) select gen_random_uuid(), '${u("cB")}', 'RX beta ' || g, true from generate_series(1, 20) g;
       insert into submissions (assignment_id, student_id, status, submitted_at) select id, '${u("s2s")}', 'submitted', now() from assignments where course_id='${u("cB")}';
       insert into submissions (assignment_id, student_id, status, submitted_at) values ('${u("as1")}', '${u("s2s")}', 'submitted', now() - interval '3 days');`);
  const r = ok(await call("GET", "/students/s2s/progress-report", "adminA"), "report");
  const seen = r.recentActivity.map((a) => a.description).join();
  expect(seen.includes("RX essay") && !seen.includes("beta"), `activity: ${seen}`);
});

// ── modules ─────────────────────────────────────────────────────────────────

const mods = (rows) => sql(rows.map(([id, pos, mode = "none", pre = null, lesson = true]) =>
  `insert into course_modules (id, course_id, title, position, is_published, prerequisite_mode, prerequisite_module_id) values ('${u(id)}', '${u("cA")}', 'RX ${id}', ${pos}, true, '${mode}', ${pre ? `'${u(pre)}'` : "null"});` +
  (lesson ? `insert into course_lessons (id, course_id, module_id, title, is_published) values ('${u("L" + id)}', '${u("cA")}', '${u(id)}', 'RX L${id}', true);
  insert into course_module_items (id, course_id, module_id, item_type, lesson_id) values ('${u("I" + id)}', '${u("cA")}', '${u(id)}', 'lesson', '${u("L" + id)}');` : "")).join("\n"));

await check("modules: two modules can't each wait for the other", async () => {
  mods([["mA", 0], ["mB", 1], ["mC", 2]]);
  ok(await call("PATCH", "/modules/mB", "tA", { prerequisiteMode: "module", prerequisiteModuleId: "mA" }), "B after A");
  ok(await call("PATCH", "/modules/mC", "tA", { prerequisiteMode: "previous" }), "C after B");
  let r = await call("PATCH", "/modules/mA", "tA", { prerequisiteMode: "module", prerequisiteModuleId: "mB" });
  expect(r.status === 400, `A after B after A accepted: ${r.status}`);
  r = await call("PATCH", "/modules/mA", "tA", { prerequisiteMode: "module", prerequisiteModuleId: "mC" });
  expect(r.status === 400, `A after C (after B after A) accepted: ${r.status}`);
  // Reordering can still make one (B after A, A "after the previous one" moved
  // behind B): then the one that comes first opens, instead of neither.
  ok(await call("PATCH", "/modules/mA", "tA", { prerequisiteMode: "previous" }), "A after whatever is before it");
  expect((await call("GET", "/lessons/LmB", "s1")).status === 403, "B is locked behind A");
  ok(await call("PUT", "/courses/cA/modules/order", "tA", { moduleIds: ["mB", "mA", "mC"] }), "order");
  expect((await call("GET", "/lessons/LmB", "s1")).status === 200, "both locked for good");
  expect((await call("GET", "/lessons/LmA", "s1")).status === 403, "A waits for B");
  ok(await call("POST", "/lessons/LmB/complete", "s1", {}), "B done");
  expect((await call("GET", "/lessons/LmA", "s1")).status === 200, "A opens after B");
});

await check("modules: an empty locked module doesn't open the one after it", async () => {
  mods([["mA", 0], ["mB", 1, "previous", null, false], ["mC", 2, "previous"]]);
  let r = await call("GET", "/lessons/LmC", "s1");
  expect(r.status === 403, `C opened although A isn't done: ${r.status}`);
  ok(await call("POST", "/lessons/LmA/complete", "s1", {}), "A done");
  r = await call("GET", "/lessons/LmC", "s1");
  expect(r.status === 200, `C open once A is done: ${r.status}`);
});

await check("modules: a new order must name every module and item once, not one of them twice", async () => {
  mods([["mA", 0], ["mB", 1]]);
  let r = await call("PUT", "/courses/cA/modules/order", "tA", { moduleIds: ["mA", "mA"] });
  expect(r.status === 400, `modules [a,a]: ${r.status}`);
  sql(`insert into course_module_items (id, course_id, module_id, item_type, assignment_id, position) values ('${u("I2")}', '${u("cA")}', '${u("mA")}', 'assignment', '${u("as1")}', 1)`);
  r = await call("PUT", "/modules/mA/items/order", "tA", { itemIds: ["I2", "I2"] });
  expect(r.status === 400, `items [a,a]: ${r.status}`);
});

// ── invitations ─────────────────────────────────────────────────────────────

const invite = async (body) => {
  // A teacher is invited with a course nobody teaches yet.
  const courseIds = body.role === "teacher" ? [one(`insert into courses (school_id, title) values ('${u("sA")}', 'Waiting for a teacher') returning id`).split("\n")[0]] : undefined;
  sql("delete from notification_events where key like 'invitation\\_sent:%'"); // ten minutes after the last one (lib/inviteAgain.ts)
  const r = ok(await call("POST", "/invitations", "adminA", { ...body, courseIds }), "invite", 201);
  return { id: r.invitation.id, token: one(`select token from invitations where id='${u(r.invitation.id)}'`) };
};
const roleIn = (who, school) => one(`select role from school_memberships where user_id='${u(who)}' and school_id='${u(school)}'`);

await check("invitation: a second link doesn't bring back someone the school removed since", async () => {
  const a = await invite({ email: "tB@x.test", role: "teacher" });
  const b = await invite({ email: "tB@x.test", role: "teacher" });
  ok(await call("POST", `/invitations/accept/${a.token}`, "tB", {}), "accept the first");
  expect(roleIn("tB", "sA") === "teacher", "joined");
  ok(await call("DELETE", "/users/tB", "adminA"), "removed");
  expect(roleIn("tB", "sA") === "", "gone");
  const r = await call("POST", `/invitations/accept/${b.token}`, "tB", {});
  expect(r.status === 410 && roleIn("tB", "sA") === "", `back in with the other link: ${r.status}, role ${roleIn("tB", "sA")}`);
  // A new invitation, sent after the removal, works.
  const c = await invite({ email: "tB@x.test", role: "teacher" });
  ok(await call("POST", `/invitations/accept/${c.token}`, "tB", {}), "a new invitation");
});

await check("invitation: an old teacher link doesn't undo a demotion", async () => {
  const b = await invite({ email: "tA2@x.test", role: "teacher" });
  ok(await call("PATCH", "/users/tA2/role", "adminA", { role: "student" }), "demoted");
  const r = await call("POST", `/invitations/accept/${b.token}`, "tA2", {});
  expect(r.status === 410 && roleIn("tA2", "sA") === "student", `teacher again: ${r.status}, role ${roleIn("tA2", "sA")}`);
});

await check("invitation: deleting the account closes its other link too (same address, new account)", async () => {
  const b = await invite({ email: "tA2@x.test", role: "teacher" });
  ok(await call("DELETE", "/users/tA2", "adminA", { confirmPayments: true }), "account deleted");
  expect(count(`select count(*) from profiles where id='${u("tA2")}'`) === 0, "purged");
  const r = await call("GET", `/invitations/accept/${b.token}`);
  expect(r.status === 410, `the old link still works: ${r.status}`);
});

await check("invitation: into a program that has been deleted since: joins the school, isn't enrolled or billed", async () => {
  sql(`insert into tuition_plans (school_id, program_id, amount_cents, currency) values ('${u("sA")}', '${u("prog")}', 50000, 'usd')`);
  const a = await invite({ email: "sB1@x.test", role: "student", programId: "prog" });
  sql(`update programs set deleted_at = now(), purge_after = now() + interval '10 days' where id='${u("prog")}'`);
  await settle(16000); // the index of deleted programs is refreshed
  ok(await call("POST", `/invitations/accept/${a.token}`, "sB1", {}), "accept");
  await settle(1200);
  expect(roleIn("sB1", "sA") === "student", "joined");
  expect(count(`select count(*) from course_enrollments where student_id='${u("sB1")}' and course_id='${u("cP")}'`) === 0, "enrolled in a deleted program");
  expect(count(`select count(*) from tuition_payments where student_id='${u("sB1")}'`) === 0, "billed for a deleted program");
});

// ── applications ────────────────────────────────────────────────────────────

await check("application: naming a course or a question twice is one choice, not an error", async () => {
  sql(`update schools set applications_open = true`);
  let r = await call("POST", "/applications", "sB1", { schoolId: "sA", courseIds: ["cA", "cA"] });
  expect(r.status === 201, `cA twice: ${r.status} ${r.text.slice(0, 200)}`);
  sql(`insert into application_form_fields (id, school_id, label, field_type) values ('${u("ff")}', '${u("sA")}', 'Why?', 'text')`);
  r = await call("POST", "/applications", "sB1", { schoolId: "sA", courseIds: ["cA2"], formResponses: [{ fieldId: "ff", value: "one" }, { fieldId: "ff", value: "two" }] });
  expect(r.status === 201, `a question twice: ${r.status} ${r.text.slice(0, 200)}`);
  expect(one(`select string_agg(value, ',') from application_form_responses`) === "two", "the last answer is kept");
});

// ── calendar ────────────────────────────────────────────────────────────────

await check("calendar: quizzes switched off for students aren't on their calendar", async () => {
  sql(`insert into quizzes (course_id, title, is_published, due_date) values ('${u("cA")}', 'RX quiz due', true, now() + interval '2 days')`);
  const has = async () => ok(await call("GET", "/calendar", "s1"), "calendar").some((e) => e.title === "RX quiz due");
  expect(await has(), "shown while on");
  ok(await call("PUT", "/permissions", "adminA", { role: "student", school_id: u("sA"), feature: "quizzes", enabled: false }), "switch off");
  expect(!(await has()), "still on the calendar");
});

process.exit(ctx.finish() ? 1 : 0);
