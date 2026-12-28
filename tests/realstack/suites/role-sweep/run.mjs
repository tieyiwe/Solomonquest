// Role sweep (deepsweep 2026-12-22): every route of the API, walked as the
// roles a school can restrict, in the student-isolation world (content marked
// QX_<scope>_<kind>, ../student-isolation/world.mjs).
//
//   * every switch off for a role (Settings → Role Permissions): no GET route
//     returns content of a switched-off feature, and no write route creates
//     or changes any, whatever its path (the switches are enforced by path:
//     lib/roleFeatures.ts; these sweeps find the routes that reach a feature
//     another way)
//   * staff: the complete list of what the API lets a staff member change
//     (the screen offers the student pages plus Terms and SOPs)
//   * teacher versus teacher: with another teacher's course, student and
//     records in every path, query and body, a teacher reads none of that
//     student's records and changes nothing of that course
//
//   node suites/role-sweep/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as worldSeed, variant, fillPath, probeQuery, probeBody } from "../student-isolation/world.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);

function seedObject() {
  const S = worldSeed();
  // stf: staff at Alpha, in no course (what staff can do as staff). stfL: staff taking cS2 like a student.
  S.profiles.push(
    { id: "stf", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "stf@x.test" },
    { id: "stfL", role: "staff", school_id: "sA", first_name: "Lea", last_name: "Learner", email: "stfl@x.test" },
  );
  S.course_enrollments.push({ course_id: "cS2", student_id: "stfL", status: "active" });
  return S;
}

const ctx = await makeCtx({ name: "role-sweep", seedObject });
const { call, check, expect, ok, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const routes = fs.readFileSync(process.env.RS_ROUTES || path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());
const GETS = routes.filter((l) => l.startsWith("GET ") && !/^GET \/(internal|healthz)/.test(l));
// Not walked: the cron entry and webhook (their own secrets), switching school (it would move the walker).
const WRITES = routes.filter((l) => !l.startsWith("GET ") && !/\/internal\/|stripe\/webhook|\/me\/active-school/.test(l));

const ALL3 = ["teacher", "student", "staff"];
/** Every switch and its roles (api-server lib/roleFeatures.ts FEATURE_ROLES). */
const FEATURE_ROLES = {
  chat: ALL3, forum: ALL3, messages: ALL3, announcements: ALL3,
  assignments: ALL3, quizzes: ALL3, question_banks: ["teacher"], resources: ALL3, video: ALL3, attendance: ALL3, classmates: ["student", "staff"],
  grades: ALL3, certificates: ["student", "staff"], reports: ["teacher"],
  calendar: ALL3, notes: ALL3, reminders: ["teacher"], ai_assistant: ["teacher", "staff"], sops: ["teacher", "staff"], terms: ["staff"],
  applications: ALL3,
};
const applies = (f, role) => FEATURE_ROLES[f].includes(role);
/** Marker kinds (QX_<scope>_<kind>) that are content of a feature. */
const KINDS = {
  assignments: ["asg", "asgdesc", "asginstr", "sub", "file", "ext", "draftasg"],
  grades: ["fb", "trfb", "prior", "priornote", "arch", "sharelabel"],
  quizzes: ["quiz", "quizdesc", "qq", "answer", "quizans", "draftquiz"],
  resources: ["res", "resdesc", "resurl", "draftres", "draftresurl"],
  announcements: ["ann", "anntext"],
  forum: ["topic", "topictext", "fcom", "progtopic"],
  video: ["vid", "room"],
  attendance: ["attnote"],
  notes: ["note", "notetext"],
  certificates: ["cert", "certbody"],
  messages: ["dmsubj", "dm"],
  chat: ["chat", "groupname", "jitsi", "chatdm"],
  reminders: ["rem"],
  question_banks: ["bank", "bankdesc", "bankq", "bankans"],
  applications: ["appmsg"],
};
/** Tables that hold a feature's content: none of them may change through a route while the feature is off. */
const TABLES = {
  assignments: ["assignments", "submissions", "assignment_extensions"],
  grades: ["transcripts", "transcript_shares"],
  quizzes: ["quizzes", "quiz_questions", "quiz_attempts"],
  resources: ["course_resources", "school_resources"],
  announcements: ["announcements"],
  forum: ["forum_topics", "forum_comments"],
  video: ["video_sessions"],
  attendance: ["attendance"],
  notes: ["notes"],
  certificates: ["certificates"],
  messages: ["internal_messages"],
  chat: ["chat_channels", "chat_messages", "chat_calls"],
  reminders: ["reminders"],
  question_banks: ["question_banks", "question_bank_questions"],
  terms: ["terms"],
};

// What changed between two snapshots. Left out: the request clock and
// activity counters, and the notices and audit rows a refused request may
// still write about itself (school_change_log records refused attempts on
// purpose: suites/assist).
const NOISE = new Set(["scheduled_job_runs", "platform_health_log", "user_activity_days", "notifications", "notification_events", "platform_audit_log", "school_change_log", "application_email_codes", "usage_events", "profiles"]);
const allTables = one(`select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split(",").filter((t) => t && !NOISE.has(t));
function snapshot() {
  const q = allTables.map((t) => `select '${t}' t, coalesce(md5(string_agg(x::text, '|' order by x::text)), '-') h from public."${t}" x`).join("\nunion all ")
    // profiles without the "last seen" columns: who they are, their role, school and flags.
    + `\nunion all select 'profiles', md5(string_agg(concat_ws(',', id, role, school_id, first_name, last_name, email, phone, is_suspended, test_mode_enabled, test_mode_admin_access), '|' order by id)) from profiles`;
  return new Map(sql(q).split("\n").filter(Boolean).map((l) => l.split("|")));
}
const changed = (a, b) => [...a.keys()].filter((t) => a.get(t) !== b.get(t));

async function allOff(role) {
  for (const f of Object.keys(FEATURE_ROLES)) if (applies(f, role)) ok(await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, feature: f, enabled: false }), `${role}:${f} off`);
}
/** Walks the write routes; `judge(route, changedTables, response)` returns a problem or null. Reseeds after a change. */
async function walkWrites(who, V, judge, prepare = async () => {}) {
  const problems = [];
  await prepare();
  let before = snapshot();
  for (const l of WRITES) {
    const [m, rp] = l.split(" ");
    const r = await call(m, fillPath(rp, V), who, probeBody(V));
    await ctx.settle(40);
    const after = snapshot();
    const ch = changed(before, after);
    const problem = judge(l, ch, r);
    if (problem) problems.push(problem);
    if (ch.length) { ctx.seed(); await prepare(); before = snapshot(); } else before = after;
  }
  return problems;
}

const CAST = { student: "sOther", teacher: "tS2", staff: "stfL" };

for (const [role, who] of Object.entries(CAST)) {
  await check(`all switches off for ${role === "staff" ? "staff" : role + "s"}: no GET route returns anything of a switched-off feature`, async () => {
    const V = variant("S2");
    const off = Object.keys(FEATURE_ROLES).filter((f) => applies(f, role));
    const banned = new Set(off.flatMap((f) => KINDS[f] ?? []));
    const paths = GETS.flatMap((l) => { const p = fillPath(l.slice(4), V); return [[l, p], [l + " +query", `${p}?${probeQuery(V)}`]]; });
    // While on, the sweep does see these markers (so an empty result below means something).
    const seenOn = new Set();
    for (const [, p] of paths) {
      const r = await ctx.sweepGet(p, who);
      if (r.status === 200) for (const m of r.text.match(/QX_\w+/g) ?? []) if (banned.has(m.split("_").slice(2).join("_"))) seenOn.add(m.split("_").slice(2).join("_"));
    }
    expect(seenOn.size >= (role === "staff" ? 8 : 12), `the sweep sees too little while the switches are on: ${[...seenOn]}`);
    await allOff(role);
    const leaks = [];
    for (const [label, p] of paths) {
      const r = await ctx.sweepGet(p, who);
      if (r.status !== 200) continue;
      const bad = [...new Set((r.text.match(/QX_\w+/g) ?? []).filter((m) => banned.has(m.split("_").slice(2).join("_"))))];
      if (bad.length) leaks.push(`${label}: ${bad.slice(0, 5).join(" ")}`);
      // Marks and attendance carry no marker: the fields themselves.
      if (/"(averageGrade|average_grade|overallPercent|course_average)":\s*\d/.test(r.text)) leaks.push(`${label}: a mark (${r.text.match(/"(averageGrade|average_grade|overallPercent|course_average)":\s*[\d.]+/)[0]})`);
      if (/"attendanceRate":\s*\d|"absent":\s*[1-9]/.test(r.text)) leaks.push(`${label}: attendance figures`);
    }
    expect(!leaks.length, `${leaks.length} leak(s):\n   ${leaks.join("\n   ")}`);
  });

  await check(`all switches off for ${role === "staff" ? "staff" : role + "s"}: no write route creates or changes anything of a switched-off feature`, async () => {
    const V = variant("S2");
    const guarded = new Set(Object.keys(FEATURE_ROLES).filter((f) => applies(f, role)).flatMap((f) => TABLES[f] ?? []));
    const problems = await walkWrites(who, V, (l, ch) => {
      const hit = ch.filter((t) => guarded.has(t));
      return hit.length ? `${l}: changed ${hit.join(", ")}` : null;
    }, () => allOff(role));
    expect(!problems.length, `${problems.length} route(s):\n   ${problems.join("\n   ")}`);
  });
}

// ── staff: the screen offers the student pages plus Terms and SOPs ─────────

/** Every write route through which a staff member (in no course) changes something, and the tables it may touch. */
const STAFF_MAY = {
  // A public form: anyone, signed in or not, asks to be told when applications open.
  "POST /schools/:id/waitlist": ["application_waitlist"],
  "POST /chat/channels": ["chat_channels", "chat_channel_members"],
  "POST /messages": ["internal_messages"],
  "POST /notes": ["notes"],
  "POST /school-resources/:id/download": ["school_resources"],
  // School resources and terms: staff manage them (routes/school-resources.ts, routes/terms.ts).
  "DELETE /school-resources/:id": ["school_resources"],
  "DELETE /terms/:id": ["terms", "courses"],
  "PATCH /terms/:id": ["terms", "courses"],
  "POST /terms": ["terms"],
};

await check("staff: the API lets a staff member change exactly what is listed here (school resources, terms, their own chat, messages and notes)", async () => {
  const V = variant("S2");
  const problems = await walkWrites("stf", V, (l, ch) => {
    const extra = ch.filter((t) => !(STAFF_MAY[l] ?? []).includes(t));
    return extra.length ? `${l}: changed ${extra.join(", ")}` : null;
  });
  expect(!problems.length, `${problems.length} route(s) outside the list:\n   ${problems.join("\n   ")}`);
  // And reads: no other student's records, no admin lists.
  for (const p of ["/users", "/applications?school_id=sA", "/admissions/settings", "/analytics/admin", "/activity-log", `/transcript/${u("sOther")}`, `/students/${u("sOther")}/progress-report`, `/students/${u("sOther")}/prior-grades`, `/students/${u("sOther")}/attendance`, "/accounting/summary", "/invitations", "/gradebook?course_id=cS2", "/courses/cS2/attendance/roll"]) {
    const r = await ctx.sweepGet(p, "stf");
    expect(r.status !== 200 || !/QX_sOther|sother@x\.test/.test(r.text), `staff GET ${p}: ${r.status} ${r.text.slice(0, 120)}`);
  }
});

// ── teacher versus teacher ─────────────────────────────────────────────────

/** What tS1 (teaches cS1 only) may change while every id in the request names tS2's course cS2 and its student. */
const OTHER_TEACHER_MAY = {
  "POST /schools/:id/waitlist": ["application_waitlist"], // the same public form
  "POST /chat/channels": ["chat_channels", "chat_channel_members"],
  "POST /courses": ["courses", "course_audit_log"],
  "POST /messages": ["internal_messages"],
  "POST /notes": ["notes"],
  "POST /school-resources/:id/download": ["school_resources"],
};

await check("teacher versus teacher: nothing of another teacher's course or student changes, whatever the route", async () => {
  const V = variant("S2");
  const problems = await walkWrites("tS1", V, (l, ch) => {
    const extra = ch.filter((t) => !(OTHER_TEACHER_MAY[l] ?? []).includes(t));
    // The course a teacher may start is a new one, never another teacher's.
    if (l === "POST /courses" && one(`select count(*) from courses where teacher_id = '${u("tS2")}'`) !== "1") extra.push("a course under tS2");
    return extra.length ? `${l}: changed ${extra.join(", ")}` : null;
  });
  expect(!problems.length, `${problems.length} route(s):\n   ${problems.join("\n   ")}`);
});

await check("teacher versus teacher: no GET route returns another teacher's students' records (work, marks, attendance, money, contact details)", async () => {
  const V = variant("S2");
  // sOther and sDrop are tS2's students; tS1 teaches neither.
  const theirs = /QX_(sOther|sDrop)_\w+|QX_cS2_(answer|room)|(sother|sdrop|pother)@x\.test|\+1555010\d\d/g;
  const leaks = [];
  for (const l of GETS) {
    const p = fillPath(l.slice(4), V);
    for (const pp of [p, `${p}?${probeQuery(V)}`]) {
      const r = await call("GET", pp, "tS1");
      if (r.status !== 200) continue;
      const bad = [...new Set(r.text.match(theirs) ?? [])];
      if (bad.length) leaks.push(`${l}${pp === p ? "" : " +query"}: ${bad.slice(0, 5).join(" ")}`);
    }
  }
  expect(!leaks.length, `${leaks.length} leak(s):\n   ${leaks.join("\n   ")}`);
});

process.exit(ctx.finish() ? 1 : 0);
