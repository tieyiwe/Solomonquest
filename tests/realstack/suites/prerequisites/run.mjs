// Prerequisites (prerequisites.sql, lib/prerequisites.ts): a program can
// require another program first, a stand-alone course another course, and the
// school may allow itself to let someone in anyway. Every way in is tried:
// the forms that set it, applying and enrolling (signed in and as a guest),
// approving, adding by hand, in bulk, by invitation and by import; by people
// who completed it, who haven't, and the awkward accounts of two schools.
//   node suites/prerequisites/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { fromDb } from "../../harness.mjs";

const CERT = (id, over) => ({ id, school_id: "sA", student_name: "X", title: "Done", status: "valid", issue_method: "manual", ...over });
function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = true;
  S.schools[1].applications_open = true;
  S.profiles.push(
    { id: "mm", role: "admin", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "admin", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "sCert", role: "student", school_id: "sA", first_name: "Cora", last_name: "Certified", email: "scert@x.test" },
    { id: "sGrad", role: "student", school_id: "sA", first_name: "Greg", last_name: "Graded", email: "sgrad@x.test" },
    { id: "sLow", role: "student", school_id: "sA", first_name: "Lou", last_name: "Low", email: "slow@x.test" },
    { id: "sRev", role: "student", school_id: "sA", first_name: "Rae", last_name: "Revoked", email: "srev@x.test" },
    { id: "sElse", role: "student", school_id: "sB", first_name: "Eli", last_name: "Elsewhere", email: "selse@x.test" },
  );
  S.school_memberships = S.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role }));
  S.school_memberships.push({ user_id: "mm", school_id: "sA", role: "student" });
  S.programs = [
    { id: "pBase", school_id: "sA", name: "Foundations" }, { id: "pNext", school_id: "sA", name: "Diploma" },
    { id: "pStrict", school_id: "sA", name: "Masters" }, { id: "pPlain", school_id: "sA", name: "Open Program" },
    { id: "pB", school_id: "sB", name: "Beta Program" },
  ];
  const c = (id, title, over = {}) => ({ id, school_id: "sA", teacher_id: "tA", title, is_published: true, ...over });
  S.courses.push(
    c("cF1", "Foundations One", { program_id: "pBase" }), c("cF2", "Foundations Two", { program_id: "pBase" }),
    c("cN1", "Diploma One", { program_id: "pNext" }), c("cM1", "Masters One", { program_id: "pStrict" }), c("cP1", "Open One", { program_id: "pPlain" }),
    c("cIntro", "Intro"), c("cAsk", "Advanced"), c("cAskPaid", "Advanced Paid"), c("cStrict", "Expert"),
  );
  S.assignments = ["cIntro", "cF1", "cF2"].map((k) => ({ id: `a_${k}`, course_id: k, title: "Final", points_possible: 100, is_published: true }));
  const sub = (s, k, grade) => ({ id: `u_${s}_${k}`, assignment_id: `a_${k}`, student_id: s, grade, status: "graded" });
  S.submissions = [sub("sGrad", "cIntro", 90), sub("sGrad", "cF1", 90), sub("sGrad", "cF2", 80), sub("sLow", "cIntro", 40), sub("sLow", "cF1", 95), sub("sRev", "cIntro", 95), sub("sRev", "cF1", 95), sub("sRev", "cF2", 95)];
  S.certificates = [
    CERT("k1", { student_id: "sCert", course_id: "cIntro" }), CERT("k2", { student_id: "sCert", program_id: "pBase" }),
    CERT("k3", { student_id: "sRev", course_id: "cIntro", status: "revoked" }), CERT("k4", { student_id: "sRev", program_id: "pBase", status: "revoked" }),
  ];
  S.student_applications = []; S.application_course_selections = []; S.application_email_codes = [];
  return S;
}

const ctx = await makeCtx({
  name: "prerequisites",
  seedObject,
  afterSeed: () => {
    ctx.sql(`update programs set prerequisite_program_id='${u("pBase")}', prerequisite_approval=true where id='${u("pNext")}';
      update programs set prerequisite_program_id='${u("pBase")}', prerequisite_approval=false where id='${u("pStrict")}';
      update courses set prerequisite_course_id='${u("cIntro")}', prerequisite_approval=true where id in ('${u("cAsk")}','${u("cAskPaid")}');
      update courses set prerequisite_course_id='${u("cIntro")}', prerequisite_approval=false where id='${u("cStrict")}';
      insert into tuition_plans (school_id, course_id, amount_cents, currency, allow_full_payment, allow_installments, installment_count) values ('${u("sA")}','${u("cAskPaid")}',20000,'usd',true,false,1)`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const rowOf = (q) => fromDb(JSON.parse(one(q) || "null"));
const appRow = (id) => rowOf(`select row_to_json(a) from student_applications a where id='${u(id)}'`);
const inCourse = (s, c) => n(`select count(*) from course_enrollments where student_id='${u(s)}' and course_id='${u(c)}' and status='active'`) > 0;
const missing = (r, canOverride, name) => expect(r.status === 409 && r.json.code === "prerequisite_missing" && r.json.canOverride === canOverride && r.json.prerequisite?.name === name, `refused, naming ${name}: ${show(r)}`);
const enroll = (who, courseId) => call("POST", "/standalone-enrollments", who, { courseId });
const approve = (who, id, extra = {}) => call("PATCH", `/applications/${id}/status`, who, { status: "approved", ...extra });
const apply = (who, programId, extra = {}) => call("POST", "/applications", who, { schoolId: "sA", programId, ...extra });
async function ticket(email, extra) {
  ok(await call("POST", "/guest-applications/send-code", null, { email, ...extra }), "send code " + email);
  const m = emails.filter((x) => x.to === email && /\b\d{6}\b/.test(x.subject ?? "")).at(-1);
  return ok(await call("POST", "/guest-applications/verify-code", null, { email, code: m.subject.match(/\b(\d{6})\b/)[1] }), "verify").verificationToken;
}
const guestEnroll = async (email, courseId) => call("POST", "/guest-enrollments", null, { verificationToken: await ticket(email, { purpose: "enroll", courseId }), firstName: "Gina", lastName: "Guest", courseId, locale: "en" });
const guestApply = async (email, programId) => call("POST", "/guest-applications", null, { verificationToken: await ticket(email, { schoolId: "sA" }), firstName: "Gina", lastName: "Guest", schoolId: "sA", programId, locale: "en" });

await check("forms: set, read back, change and clear a program's and a course's prerequisite", async () => {
  const dates = { startDate: "2027-01-10", endDate: "2027-06-10" };
  const p = ok(await call("POST", "/programs", "adminA", { name: "New P", ...dates, prerequisiteProgramId: "pBase", prerequisiteApproval: false }), "program", 201);
  expect(u(p.prerequisiteProgramId) === u("pBase") && p.prerequisiteApproval === false, "program answer " + JSON.stringify(p));
  const listed = ok(await call("GET", "/programs", "adminA")).find((x) => x.id === p.id);
  expect(u(listed.prerequisiteProgramId) === u("pBase") && listed.prerequisiteApproval === false, "program list");
  const p2 = ok(await call("PATCH", `/programs/${p.id}`, "adminA", { prerequisiteProgramId: null }), "clear");
  expect(p2.prerequisiteProgramId === null, "cleared");
  const c = ok(await call("POST", "/courses", "adminA", { title: "New C", prerequisiteCourseId: "cIntro", prerequisiteApproval: true }), "course", 201);
  expect(u(c.prerequisiteCourseId) === u("cIntro") && c.prerequisiteApproval === true, "course answer");
  ok(await call("PATCH", `/courses/${c.id}`, "adminA", { title: "Renamed" }), "rename");
  const one1 = ok(await call("GET", `/courses/${c.id}`, "adminA"));
  expect(u(one1.prerequisiteCourseId) === u("cIntro"), "kept when not sent");
  // Moved into a program: the program's prerequisite is the one that counts.
  const moved = ok(await call("PATCH", `/courses/${c.id}`, "adminA", { programId: "pPlain" }), "move");
  expect(moved.prerequisiteCourseId === null, "dropped inside a program " + JSON.stringify(moved.prerequisiteCourseId));
});

await check("forms: itself, another school's, a circle, a deleted one and nonsense are refused", async () => {
  const bad = async (r, what) => { const x = await r; expect(x.status === 400, `${what}: ${show(x)}`); };
  await bad(call("PATCH", "/programs/pBase", "adminA", { prerequisiteProgramId: "pBase" }), "itself");
  await bad(call("PATCH", "/programs/pBase", "adminA", { prerequisiteProgramId: "pB" }), "school B's");
  await bad(call("PATCH", "/programs/pBase", "adminA", { prerequisiteProgramId: "pNext" }), "circle");
  await bad(call("PATCH", "/courses/cIntro", "adminA", { prerequisiteCourseId: "cAsk" }), "course circle");
  await bad(call("PATCH", "/courses/cIntro", "adminA", { prerequisiteCourseId: "cB" }), "school B's course");
  for (const v of [7, {}, "x", ["cIntro"]]) await bad(call("PATCH", "/courses/cA", "adminA", { prerequisiteCourseId: v }), JSON.stringify(v));
  await bad(call("PATCH", "/courses/cA", "adminA", { prerequisiteCourseId: "cIntro", prerequisiteApproval: "yes" }), "approval not a boolean");
  sql(`update programs set deleted_at=now() where id='${u("pPlain")}'`);
  await bad(call("PATCH", "/programs/pBase", "adminA", { prerequisiteProgramId: "pPlain" }), "deleted");
});

await check("forms: only the school's own admins can change it", async () => {
  for (const who of ["s1", "p1", "adminB", "mm", "pX", "sup", "orph", null]) {
    const a = await call("PATCH", "/programs/pStrict", who, { prerequisiteApproval: true });
    const b = await call("PATCH", "/courses/cStrict", who, { prerequisiteApproval: true, prerequisiteCourseId: null });
    expect(a.status >= 400 && b.status >= 400, `${who}: ${a.status} ${b.status}`);
  }
  expect(one(`select prerequisite_approval from programs where id='${u("pStrict")}'`) === "f" && one(`select prerequisite_course_id is not null from courses where id='${u("cStrict")}'`) === "t", "unchanged");
});

await check("public pages say what is required", async () => {
  const pub = ok(await call("GET", "/schools/sA/admissions/public", null));
  const next = pub.programs.find((p) => p.name === "Diploma"), plain = pub.programs.find((p) => p.name === "Open Program");
  expect(next.prerequisite?.name === "Foundations" && next.prerequisite.canApprove === true && plain.prerequisite === null, JSON.stringify([next.prerequisite, plain.prerequisite]));
  const list = ok(await call("GET", "/schools/sA/standalone-courses", null)).courses;
  expect(list.find((c) => c.title === "Expert").prerequisite?.canApprove === false && list.find((c) => c.title === "Intro").prerequisite === null, "courses");
  expect(!JSON.stringify(list).includes(u("cIntro") + "\",\"name"), "no internal ids beside the name");
});

await check("enrolling: completed (certificate, or graded at the pass mark) goes straight in", async () => {
  for (const s of ["sCert", "sGrad"]) for (const c of ["cAsk", "cStrict"]) {
    const r = ok(await enroll(s, c), `${s} ${c}`, 201);
    expect(r.status === "enrolled" && inCourse(s, c), `${s} ${c} ${JSON.stringify(r.status)}`);
  }
});

await check("enrolling: not completed, below the pass mark or revoked is refused where nobody may be let in", async () => {
  for (const s of ["s3", "sLow", "sRev", "mm"]) {
    missing(await enroll(s, "cStrict"), false, "Intro");
    expect(!inCourse(s, "cStrict"), `${s} not in`);
  }
  missing(await guestEnroll("newbie@x.test", "cStrict"), false, "Intro");
  expect(n("select count(*) from student_applications") === 0, "nothing stored");
});

await check("enrolling in a paid course waits for the school: nothing to pay, then let in, then paid for", async () => {
  const r = ok(await enroll("s3", "cAskPaid"), "ask", 201);
  expect(r.status === "awaiting_approval" && r.dueCents === 0, JSON.stringify(r));
  await settle();
  const a = appRow(r.id);
  expect(a.prerequisite_state === "waiting" && a.fee_status === "not_required" && a.fee_amount_cents === null, JSON.stringify([a.prerequisite_state, a.fee_status, a.fee_amount_cents]));
  expect(n(`select count(*) from notifications where user_id='${u("adminA")}' and type='enrollment_waiting'`) === 1, "the admin is told once");
  const pay = await call("POST", `/applications/${r.id}/fee-checkout`, "s3");
  expect(pay.status >= 400, "can't pay before " + show(pay));
  const got = await call("POST", `/applications/${r.id}/fee-received`, "adminA", {});
  expect(got.status >= 400 && !inCourse("s3", "cAskPaid"), "payment received can't skip the decision " + show(got));
  const sum = ok(await call("GET", `/applications/${r.id}/summary`, "s3"));
  expect(sum.enrollment.waitingApproval === true && sum.enrollment.prerequisite.name === "Intro" && sum.prerequisite === undefined, "their status page");
  const again = ok(await enroll("s3", "cAskPaid"), "asked twice", 200);
  expect(again.status === "awaiting_approval" && n(`select count(*) from student_applications where applicant_id='${u("s3")}'`) === 1, "one request " + JSON.stringify(again.status));
  missing(await approve("adminA", r.id), true, "Intro");
  const w = await approve("adminA", r.id, { waiveFee: true });
  missing(w, true, "Intro");
  const yes = ok(await approve("adminA", r.id, { prerequisiteOverride: true }), "let in");
  expect(yes.awaitingPayment === true && yes.feeStatus === "awaiting_payment" && yes.feeAmountCents === 20000 && !inCourse("s3", "cAskPaid"), JSON.stringify([yes.awaitingPayment, yes.feeStatus, yes.feeAmountCents]));
  await settle();
  const b = appRow(r.id);
  expect(b.prerequisite_state === "approved" && b.prerequisite_approved_by === "adminA" && b.prerequisite_approved_at, "who allowed it " + JSON.stringify(b.prerequisite_approved_by));
  expect(n(`select count(*) from notifications where user_id='${u("s3")}' and type='enrollment_allowed'`) === 1, "the student is told");
  ok(await call("POST", `/applications/${r.id}/fee-received`, "adminA", {}), "paid");
  expect(inCourse("s3", "cAskPaid") && appRow(r.id).status === "approved", "enrolled once paid");
});

await check("enrolling in a free course: let in = enrolled; declined = not", async () => {
  const r = ok(await enroll("s3", "cAsk"), "ask", 201);
  expect(r.status === "awaiting_approval" && !inCourse("s3", "cAsk"), r.status);
  ok(await approve("adminA", r.id, { prerequisiteOverride: true }), "let in");
  expect(inCourse("s3", "cAsk"), "enrolled");
  const q = ok(await enroll("sLow", "cAsk"), "ask", 201);
  ok(await call("PATCH", `/applications/${q.id}/status`, "adminA", { status: "rejected" }), "decline");
  expect(!inCourse("sLow", "cAsk"), "not enrolled");
});

await check("a guest asks, is let in, and pays: one e-mail, no account before that", async () => {
  const r = await guestEnroll("gina@x.test", "cAskPaid");
  expect(r.status === 201 && r.json.status === "awaiting_approval", show(r));
  await settle();
  const before = emails.filter((m) => m.to === "gina@x.test").length;
  const first = emails.filter((m) => m.to === "gina@x.test" && !/\b\d{6}\b/.test(m.subject));
  expect(first.length === 1 && /Intro/.test(first[0].html) && /applications\/status#/.test(first[0].html), "the request's own e-mail, with the way back: " + first.map((m) => m.subject).join(" | "));
  const st = ok(await call("POST", "/guest-applications/status", null, { token: r.json.statusToken }));
  expect(st.enrollment.waitingApproval === true && st.fee.status === "not_required", JSON.stringify([st.enrollment, st.fee]));
  ok(await approve("adminA", r.json.id, { prerequisiteOverride: true }), "let in");
  await settle();
  const mail = emails.filter((m) => m.to === "gina@x.test").slice(before);
  expect(mail.length === 1 && /200/.test(mail[0].html ?? ""), "asked to pay: " + mail.map((m) => m.subject).join(" | "));
  expect(n(`select count(*) from auth.users where email='gina@x.test'`) === 0, "no account yet");
});

await check("completed while waiting: asking again goes on without the school", async () => {
  const r = ok(await enroll("s3", "cAsk"), "ask", 201);
  sql(`insert into certificates (school_id, student_id, course_id, student_name, title, school_name, body, verification_code) values ('${u("sA")}','${u("s3")}','${u("cIntro")}','Sid','Intro','Alpha','Done','QX-DONE-1')`);
  const again = ok(await enroll("s3", "cAsk"), "again");
  expect(again.status === "enrolled" && inCourse("s3", "cAsk") && again.id === r.id, JSON.stringify(again.status));
});

await check("two admins let the same person in at once: enrolled once, charged once", async () => {
  const r = ok(await enroll("s3", "cAskPaid"), "ask", 201);
  const all = await Promise.all(Array.from({ length: 8 }, () => approve("adminA", r.id, { prerequisiteOverride: true })));
  await settle();
  expect(all.some((x) => x.status === 200) && all.every((x) => [200, 409].includes(x.status)), all.map((x) => x.status).join());
  const a = appRow(r.id);
  expect(a.fee_status === "awaiting_payment" && a.status !== "approved" && !inCourse("s3", "cAskPaid"), "still to pay: " + a.fee_status + " " + a.status);
  expect(n(`select count(*) from notifications where user_id='${u("s3")}' and type='enrollment_allowed'`) === 1, "told once");
});

await check("applying: refused where nobody may be let in, stored where the school may decide", async () => {
  missing(await apply("s3", "pStrict"), false, "Foundations");
  missing(await apply("sLow", "pStrict"), false, "Foundations");
  missing(await apply("sRev", "pStrict"), false, "Foundations");
  missing(await guestApply("newbie@x.test", "pStrict"), false, "Foundations");
  // The same program reached by one of its courses.
  missing(await call("POST", "/applications", "s3", { schoolId: "sA", courseIds: ["cM1"] }), false, "Foundations");
  expect(n("select count(*) from student_applications") === 0, "nothing stored");
  for (const s of ["sCert", "sGrad"]) ok(await apply(s, "pStrict"), s, 201);
  ok(await apply("s3", "pNext"), "may be decided", 201);
});

await check("approving an application asks first, says who allowed it, and enrols", async () => {
  const a = ok(await apply("s3", "pNext"), "apply", 201);
  const sum = ok(await call("GET", `/applications/${a.id}/summary`, "adminA"));
  expect(sum.prerequisite?.name === "Foundations" && sum.prerequisite.canApprove === true, "the admin sees it " + JSON.stringify(sum.prerequisite));
  expect(ok(await call("GET", `/applications/${a.id}/summary`, "s3")).prerequisite === undefined, "the applicant's own summary has no reviewer field");
  missing(await approve("adminA", a.id), true, "Foundations");
  for (const v of ["true", 1, {}]) missing(await approve("adminA", a.id, { prerequisiteOverride: v }), true, "Foundations");
  expect(appRow(a.id).status !== "approved" && !inCourse("s3", "cN1"), "nothing happened");
  ok(await approve("adminA", a.id, { prerequisiteOverride: true }), "let in");
  const r = appRow(a.id);
  expect(r.status === "approved" && r.prerequisite_state === "approved" && r.prerequisite_approved_by === "adminA" && inCourse("s3", "cN1"), JSON.stringify([r.status, r.prerequisite_state]));
  const b = ok(await apply("sGrad", "pNext"), "completed", 201);
  ok(await approve("adminA", b.id), "no question for someone who completed it");
  expect(appRow(b.id).prerequisite_state === null, "nothing to allow");
});

await check("approving: the school that lets nobody in can't be talked around, admins included", async () => {
  const a = ok(await apply("s3", "pNext"), "apply", 201);
  sql(`update programs set prerequisite_approval=false where id='${u("pNext")}'`);
  missing(await approve("adminA", a.id, { prerequisiteOverride: true }), false, "Foundations");
  expect(!inCourse("s3", "cN1"), "not in");
});

await check("approving: another school's admin, a teacher, the applicant, the supervisor and an account with no school can't", async () => {
  const a = ok(await enroll("s3", "cAsk"), "ask", 201);
  for (const who of ["adminB", "mm", "s3", "p1", "pX", "sup", "orph", null]) {
    const r = await approve(who, a.id, { prerequisiteOverride: true });
    expect(r.status >= 400, `${who}: ${show(r)}`);
    if (who !== "s3") { const s = await call("GET", `/applications/${a.id}/summary`, who); expect(s.status >= 400, `${who} reads: ${s.status}`); }
  }
  expect(appRow(a.id).prerequisite_state === "waiting" && !inCourse("s3", "cAsk"), "untouched");
});

await check("adding by hand: asked, then added; never where nobody may be let in", async () => {
  missing(await call("POST", "/programs/pNext/enroll-student", "adminA", { studentId: "s3" }), true, "Foundations");
  ok(await call("POST", "/programs/pNext/enroll-student", "adminA", { studentId: "s3", prerequisiteOverride: true }), "let in");
  expect(inCourse("s3", "cN1"), "in");
  missing(await call("POST", "/programs/pStrict/enroll-student", "adminA", { studentId: "s3", prerequisiteOverride: true }), false, "Foundations");
  ok(await call("POST", "/programs/pStrict/enroll-student", "adminA", { studentId: "sGrad" }), "completed");
  missing(await call("POST", "/courses/cAsk/enroll", "adminA", { studentId: "s3" }), true, "Intro");
  missing(await call("POST", "/courses/cStrict/enroll", "adminA", { studentId: "s3", prerequisiteOverride: true }), false, "Intro");
  missing(await call("POST", "/courses/cN1/enroll", "adminA", { studentId: "sLow" }), true, "Foundations");
  await settle();
  expect(n(`select count(*) from platform_audit_log where action='prerequisite.approved' and performed_by='${u("adminA")}'`) === 1, "logged once");
});

await check("adding many at once: those who completed it go in, the others are skipped with the reason", async () => {
  const r = ok(await call("POST", "/bulk/users/program", "adminA", { ids: ["sGrad", "sCert", "s3"], programId: "pNext" }), "bulk");
  const by = Object.fromEntries((r.results ?? []).map((x) => [x.id, x]));
  const got = (s) => by[s] ?? by[u(s)];
  expect(got("s3")?.outcome === "skipped" && got("s3").code === "prerequisite_missing", JSON.stringify(r).slice(0, 500));
  expect(inCourse("sGrad", "cN1") && inCourse("sCert", "cN1") && !inCourse("s3", "cN1"), "who is in");
});

await check("inviting: the school's own decision where it may decide, refused where nobody may be let in", async () => {
  const inv = (programId, email) => call("POST", "/invitations", "adminA", { email, role: "student", programId });
  const no = await inv("pStrict", "fresh@x.test");
  expect(no.status >= 400 && no.json.code === "prerequisite_missing", show(no));
  ok(await inv("pStrict", "sgrad@x.test"), "completed", no.status === 409 ? 201 : 201);
  ok(await inv("pNext", "fresh2@x.test"), "may decide", 201);
});

await check("importing a list: the same rule as an invitation, row by row", async () => {
  const row = (email, program) => ({ name: "Im Port", email, program });
  const r = ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows: [row("s3@x.test", "Masters"), row("sgrad@x.test", "Masters"), row("newrow@x.test", "Masters"), row("newrow2@x.test", "Diploma")] }), "import");
  const got = Object.fromEntries((r.results ?? []).map((x) => [x.row, x]));
  const [a, b, c, d] = Object.keys(got).sort((x, y) => x - y).map((k) => got[k]);
  expect(!a.success && a.code === "prerequisite_missing" && b.success && !c.success && c.code === "prerequisite_missing" && d.success, JSON.stringify(r.results).slice(0, 700));
  expect(!inCourse("s3", "cM1") && inCourse("sGrad", "cM1"), "who is in");
});

await check("someone already in is never asked again, and other programs are untouched", async () => {
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cN1")}','${u("s3")}','active')`);
  ok(await call("POST", "/programs/pNext/enroll-student", "adminA", { studentId: "s3" }), "again");
  ok(await call("POST", "/programs/pPlain/enroll-student", "adminA", { studentId: "s3" }), "no prerequisite");
});

await check("a sponsor learns nothing about what the student completed", async () => {
  sql(`insert into school_giving_settings (school_id, sponsorship_enabled, sponsor_min_percent) values ('${u("sA")}', true, 50) on conflict (school_id) do update set sponsorship_enabled=true`);
  const send = async (email) => {
    const tk = await ticket(`spon${email[1]}@x.test`, { schoolId: "sA" });
    return call("POST", "/guest-applications", null, { verificationToken: tk, firstName: "Kid", lastName: "One", schoolId: "sA", programId: "pStrict", locale: "en", sponsorship: { student: { firstName: "Kid", lastName: "One", email }, phone: "+1 (555) 010-2030", relationship: "friend", percent: 60, responsible: true } });
  };
  const a = await send("sgrad@x.test"), b = await send("slow@x.test");
  expect(a.status === b.status && a.json.code === b.json.code && a.json.code !== "prerequisite_missing", `${show(a)} / ${show(b)}`);
  expect(a.status === 201, "the request goes in " + show(a));
  expect(a.status === 201, "the request goes in " + show(a));
});

await check("when the prerequisite can't be read nobody slips in", async () => {
  sql("alter table certificates rename to certificates_gone; notify pgrst, 'reload schema'");
  await new Promise((r) => setTimeout(r, 700));
  try {
    for (const r of [await enroll("s3", "cStrict"), await call("POST", "/programs/pNext/enroll-student", "adminA", { studentId: "s3", prerequisiteOverride: true })]) expect(r.status === 503, show(r));
    expect(!inCourse("s3", "cStrict") && !inCourse("s3", "cN1"), "not in");
  } finally {
    sql("alter table certificates_gone rename to certificates; notify pgrst, 'reload schema'");
    await new Promise((r) => setTimeout(r, 700));
  }
});

await check("before prerequisites.sql has run: programs, courses, enrolling and approving work as before", async () => {
  sql(`begin; alter table programs drop column prerequisite_program_id, drop column prerequisite_approval; alter table courses drop column prerequisite_course_id, drop column prerequisite_approval, drop column class_start_time;
    alter table student_applications drop column prerequisite_state, drop column prerequisite_approved_by, drop column prerequisite_approved_at; commit; notify pgrst, 'reload schema'`);
  await new Promise((r) => setTimeout(r, 900));
  try {
    const p = ok(await call("POST", "/programs", "adminA", { name: "Early", startDate: "2027-01-01", endDate: "2027-02-01", prerequisiteProgramId: null, prerequisiteApproval: true }), "program", 201);
    ok(await call("PATCH", `/programs/${p.id}`, "adminA", { name: "Early 2", prerequisiteProgramId: null, prerequisiteApproval: true }), "edit");
    const c = ok(await call("POST", "/courses", "adminA", { title: "Early C", isPublished: true, prerequisiteCourseId: null, prerequisiteApproval: true }), "course", 201);
    ok(await call("PATCH", `/courses/${c.id}`, "adminA", { title: "Early C2", prerequisiteCourseId: null, prerequisiteApproval: true }), "edit course");
    const told = await call("PATCH", `/programs/${p.id}`, "adminA", { prerequisiteProgramId: "pBase" });
    expect(told.status === 503 && told.json.code === "setup_missing", "says what to run: " + show(told));
    ok(await enroll("s3", "cStrict"), "enrol", 201);
    const a = ok(await apply("s3", "pNext"), "apply", 201);
    ok(await approve("adminA", a.id), "approve");
  } finally {
    const { readFileSync } = await import("node:fs");
    for (const f of ["prerequisites.sql", "course-class-time.sql"]) sql(readFileSync(new URL(`../../../../${f}`, import.meta.url), "utf8"));
    await new Promise((r) => setTimeout(r, 900));
  }
});

process.exit(ctx.finish() ? 1 : 0);
