// The owner's decisions of 2026-12-26 (docs/sweeps/2026-12-24.md section 5, numbers 6 to 12), on the REAL stack:
//   closed:   a closed program takes nobody new (applications, enrolling, inviting, joining); what was sent before can be decided
//   quizzes:  an unpublished quiz counts in no grade anywhere, and counts again once it is published again
//   left:     grades of students who left the course: as they were, read only, for a year
//   digest:   progress e-mails go to parents with a link AND a place in the school
//   chat:     deleting a direct conversation hides it for oneself only
//   groups:   students and parents make groups of 20 people at most
//   dropped:  a certificate for a course the student dropped asks first
//   node suites/agreed-rules/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = true;
  S.profiles.push(
    // teacher at Alpha and student at Beta; a parent (working at Beta) of a child at Alpha; the platform's people; a role without a school
    { id: "mm", role: "teacher", school_id: "sA", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "boss@x.test" },
    { id: "loner", role: null, school_id: null, first_name: "Lou", last_name: "Loner", email: "loner@x.test" },
  );
  S.programs = [
    { id: "pOpen", school_id: "sA", name: "Diploma", is_active: true },
    { id: "pShut", school_id: "sA", name: "Old Diploma", is_active: false },
  ];
  S.courses.push(
    { id: "cOpen", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "pOpen" },
    { id: "cShut", school_id: "sA", teacher_id: "tA", title: "Old Algebra", is_published: true, program_id: "pShut" },
  );
  S.student_applications = []; S.application_course_selections = []; S.application_form_responses = []; S.application_email_codes = [];
  return S;
}

const ctx = await makeCtx({
  name: "agreed-rules",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role)
               select id, school_id, role from profiles where school_id is not null and role in ('admin','teacher','staff','student','parent')
             on conflict (user_id, school_id) do nothing;
             insert into school_memberships (user_id, school_id, role) values ('${q("mm")}', '${q("sB")}', 'student') on conflict do nothing;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let ipN = 0;
const nextIp = () => ({ "X-Forwarded-For": `10.77.0.${(ipN++ % 250) + 1}` });
const shut = (r, what) => expect(r.status === 409 && r.json?.code === "program_closed", `${what}: ${show(r)}`);
const close = (id, by = "adminA", isActive = false) => call("PATCH", `/programs/${id}`, by, { isActive });

// ── A closed program takes nobody new ───────────────────────────────────────
async function ticket(email) {
  const ip = nextIp();
  ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA" }, ip), "send code");
  const code = emails.filter((m) => m.to === email).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
  return ok(await call("POST", "/guest-applications/verify-code", null, { email, code }, ip), "verify").verificationToken;
}
const apps = () => n(`select count(*) from student_applications`);
const takes = (who, course) => n(`select count(*) from course_enrollments where student_id='${u(who)}' and course_id='${u(course)}' and status='active'`);

await check("closed: applying to it, or to one of its courses, is refused signed in, as a guest and as a sponsor, and stores nothing", async () => {
  sql(`insert into school_giving_settings (school_id, sponsorship_enabled, sponsor_min_percent) values ('${u("sA")}', true, 50) on conflict do nothing`);
  for (const what of [{ programId: "pShut" }, { courseIds: ["cShut"] }, { programId: "pShut", courseIds: ["cShut"] }, { courseIds: ["cA2", "cShut"] }, { programId: "pOpen", courseIds: ["cOpen", "cShut"] }]) {
    for (const who of ["loner", "sB1", "s3", "mm"]) shut(await call("POST", "/applications", who, { schoolId: "sA", ...what }), `${who} ${JSON.stringify(what)}`);
  }
  const t = await ticket("gina@x.test");
  const guest = { verificationToken: t, firstName: "Gina", lastName: "Guest", schoolId: "sA", locale: "en" };
  shut(await call("POST", "/guest-applications", null, { ...guest, courseIds: ["cShut"] }, nextIp()), "guest");
  shut(await call("POST", "/guest-applications", null, { ...guest, courseIds: ["cShut"], sponsorship: { student: { firstName: "Stella", lastName: "Star", email: "stella@x.test" }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } }, nextIp()), "sponsor");
  expect(apps() === 0, "something was stored");
  // The confirmed address isn't used up: they choose another program and send it.
  expect((await call("POST", "/guest-applications", null, { ...guest, programId: "pOpen", courseIds: ["cOpen"] }, nextIp())).status === 201, "the open one");
  expect((await call("POST", "/applications", "loner", { schoolId: "sA", courseIds: ["cA2"] })).status === 201, "a stand-alone course");
});

await check("closed: the public pages offer neither the program nor its courses, and do again once it is open", async () => {
  const ids = async () => ({ c: ok(await call("GET", "/courses/public?school_id=sA", null), "courses").map((c) => c.id), p: ok(await call("GET", "/schools/sA/admissions/public", null), "programs").programs.map((p) => p.id) });
  let v = await ids();
  expect(!v.c.includes("cShut") && v.c.includes("cOpen") && v.c.includes("cA") && same(v.p, ["pOpen"]), JSON.stringify(v));
  ok(await close("pShut", "adminA", true), "open again");
  v = await ids(); expect(v.c.includes("cShut") && v.p.includes("pShut"), "back " + JSON.stringify(v));
});

await check("closed: an application sent before it closed can still be decided, and there is nothing to pay until it is", async () => {
  const a = ok(await call("POST", "/applications", "loner", { schoolId: "sA", programId: "pOpen", courseIds: ["cOpen"] }), "apply", 201);
  const b = ok(await call("POST", "/applications", "sB1", { schoolId: "sA", courseIds: ["cOpen"] }), "apply 2", 201);
  sql(`update student_applications set fee_status='awaiting_payment', fee_amount_cents=2500, fee_currency='usd' where id='${b.id}'`);
  ok(await close("pOpen"), "close");
  shut(await call("POST", `/applications/${b.id}/fee-checkout`, "sB1", {}), "fee checkout");
  const s = ok(await call("GET", `/applications/${b.id}/summary`, "sB1"), "summary"); expect(s.programClosed === true && s.fee.status === "awaiting_payment", JSON.stringify(s));
  ok(await call("PATCH", `/applications/${a.id}/status`, "adminA", { status: "approved" }), "approve");
  expect(takes("loner", "cOpen") === 1, "enrolled by the approval");
  ok(await call("PATCH", `/applications/${b.id}/status`, "adminA", { status: "rejected" }), "decline");
  expect(ok(await call("GET", `/applications/${a.id}/summary`, "loner"), "decided").programClosed === false, "approved: nothing to say");
});

await check("closed: nobody is added to it (program, course, both in bulk, import), or invited into it; the open one works", async () => {
  shut(await call("POST", "/programs/pShut/enroll-student", "adminA", { studentId: "s3" }), "program");
  for (const who of ["adminA", "tA"]) shut(await call("POST", "/courses/cShut/enroll", who, { studentId: "s3" }), "course by " + who);
  shut(await call("POST", "/bulk/users/program", "adminA", { ids: ["s3"], programId: "pShut" }), "bulk program");
  shut(await call("POST", "/bulk/users/course", "adminA", { ids: ["s3"], courseId: "cShut" }), "bulk course");
  shut(await call("POST", "/invitations", "adminA", { email: "new@x.test", role: "student", programId: "pShut" }), "invite");
  const bulk = await call("POST", "/invitations/bulk", "adminA", { rows: [{ email: "new1@x.test", role: "student", programId: "pShut" }, { email: "new2@x.test", role: "student", programId: "pOpen" }] });
  expect(bulk.json.results[0].code === "program_closed" && bulk.json.results[1].success, show(bulk));
  for (const row of [{ name: "New Kid", email: "kid@x.test", program: "Old Diploma" }, { name: "New Kid", email: "kid@x.test", courses: "Old Algebra" }, { email: "s3@x.test", program: "Old Diploma" }]) {
    const v = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [row] }), "import check");
    expect(v.rows[0].errorCodes.some((e) => e.code === "program_closed"), JSON.stringify(v.rows[0]));
  }
  expect(takes("s3", "cShut") === 0 && n(`select count(*) from invitations where program_id='${u("pShut")}'`) === 0, "someone got in");
  ok(await call("POST", "/programs/pOpen/enroll-student", "adminA", { studentId: "s3" }), "open one");
  // Another school's admin learns nothing about it.
  const other = await call("POST", "/programs/pShut/enroll-student", "adminB", { studentId: "sB1" }); expect(other.status === 404, show(other));
});

await check("closed: an invitation sent before it closed says so, joins nobody halfway, and works once it is open again", async () => {
  ok(await call("POST", "/invitations", "adminA", { email: "loner@x.test", role: "student", programId: "pOpen" }), "invite", 201);
  const [token, id] = one(`select token || '|' || id from invitations where email='loner@x.test'`).split("|");
  ok(await close("pOpen"), "close");
  shut(await call("GET", `/invitations/accept/${token}`, null), "look");
  shut(await call("POST", `/invitations/accept/${token}`, "loner", {}), "accept");
  shut(await call("POST", `/invitations/${id}/send`, "adminA", {}), "send again");
  expect(one(`select coalesce(school_id::text,'none') from profiles where id='${u("loner")}'`) === "none" && one(`select status from invitations where id='${id}'`) === "pending", "half joined");
  ok(await close("pOpen", "adminA", true), "open");
  ok(await call("POST", `/invitations/accept/${token}`, "loner", {}), "accept"); expect(takes("loner", "cOpen") === 1, "enrolled");
  // A teacher's invitation has nothing to do with it.
  ok(await call("POST", "/invitations", "adminA", { email: "orph@x.test", role: "teacher" }), "teacher", 201);
});

process.exit(ctx.finish() ? 1 : 0);
