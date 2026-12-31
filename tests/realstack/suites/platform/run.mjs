// The super admin console's controls: settings that do what they say
// (lib/platformControls.ts, platformLimits.ts), maintenance mode
// (lib/maintenance.ts), announcements to schools (lib/platformAnnouncements.ts)
// and the Health page (lib/platformHealth.ts, healthLog.ts).
//
// Cast (plus seed-core's Alpha/Beta people):
//   adminA owns Alpha, adminA2 is a second admin there; adminB owns Beta
//   mAdm   admin at Alpha AND Beta (working in Alpha); mTeach admin at Beta, teacher at Alpha (working in Alpha)
//   stA    staff; p3 parent of a child at Beta, working at Alpha
//   sup    platform supervisor (no permissions); supS one with platform_settings.manage
//   none   no school; orph a student without a school; super
//
//   node suites/platform/run.mjs [filter]
import crypto from "node:crypto";
import http from "node:http";
import { makeCtx } from "../../realctx.mjs";
import { alias, tokenFor } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const WHSEC = "whsec_platform";
function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test", locale: "sw" },
    { id: "mAdm", role: "admin", school_id: "sA", first_name: "Mia", last_name: "Both", email: "madm@x.test", locale: "pt" },
    { id: "mTeach", role: "teacher", school_id: "sA", first_name: "Max", last_name: "Mixed", email: "mteach@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "p3", role: "parent", school_id: "sA", first_name: "Pam", last_name: "Far", email: "p3@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "supS", role: "platform_supervisor", school_id: null, first_name: "Sia", last_name: "Settings", email: "sups@x.test" },
    { id: "none", role: null, school_id: null, first_name: "Nia", last_name: "None", email: "none@x.test" },
    { id: "orph", role: "student", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
  );
  S.parent_student_links.push({ id: "l3", parent_id: "p3", student_id: "sB1" });
  S.programs = [{ id: "progA", school_id: "sA", name: "Program A", code: "PA" }, { id: "progB", school_id: "sB", name: "Program B", code: "PB" }];
  S.quizzes = [{ id: "qz", course_id: "cA", title: "Quiz", is_published: true, release_scores_immediately: true }, { id: "qz2", course_id: "cA", title: "Other", is_published: true, release_scores_immediately: true }];
  S.quiz_questions = ["qz", "qz2"].map((q) => ({ id: `${q}1`, quiz_id: q, type: "true_false", question_type: "true_false", question: "Yes?", question_text: "Yes?", points: 1, order_index: 0, sort_order: 0, correct_answer: "True" }));
  return S;
}

const ctx = await makeCtx({
  name: "platform",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`delete from platform_announcements; delete from platform_health_log; delete from platform_settings;
             insert into school_memberships (user_id, school_id, role) values ('${q("mAdm")}', '${q("sB")}', 'admin'), ('${q("mTeach")}', '${q("sB")}', 'admin'), ('${q("p3")}', '${q("sB")}', 'parent')
               on conflict (user_id, school_id) do update set role = excluded.role;
             update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}';
             update schools set owner_id = '${q("adminB")}' where id = '${q("sB")}';
             insert into platform_supervisor_permissions (user_id, permissions) values ('${q("supS")}', array['platform_settings.manage'])
               on conflict (user_id) do update set permissions = excluded.permissions;
             insert into storage.buckets (id, name, public) values ('school-assets', 'school-assets', true), ('course-resources', 'course-resources', false) on conflict (id) do nothing;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, base } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 6000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what} ${sql("select row_to_json(a) from platform_announcements a")}`);
    await sleep(60);
  }
}
const confirmed = (who) => `update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id = '${u(who)}'`;
const PLATFORM = "/super-admin/platform-settings", ADVANCED = "/super-admin/advanced-settings";
const ADV = new Set(["passwordMinLength", "maxUploadSizeMb", "aiMessagesPer10Min", "aiPersonSharePercent", "peopleAlertFrom", "defaultEnabledFeatures", "supportEmail"]);
const put = (key, value, who = "super") => call("PUT", ADV.has(key) ? ADVANCED : PLATFORM, who, { key, value });
const set = async (key, value) => ok(await put(key, value), `set ${key}`);
/** This server forgets what it remembers of the settings (what a deploy, or 20 seconds, does). */
const forget = () => set("supportEmail", "");
const status = async () => ok(await call("GET", "/platform/status"), "status");
const old = (key, value) => sql(`insert into platform_settings (key, value, updated_by) values ('${key}', '${JSON.stringify(value)}'::jsonb, '${u("super")}') on conflict (key) do update set value = excluded.value`);
const via = async (token, method, p, body) => {
  const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Forwarded-For": "10.8.0.1" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

// ── A. Settings ─────────────────────────────────────────────────────────────

await check("settings saved while they did nothing: not one comes into force, the console shows them as not in use; saved again, they count, with who and when", async () => {
  old("maintenanceMode", { mode: true, message: "Closed since March" });
  old("allowSchoolRegistration", false);
  old("maxSchoolsPerAdmin", 1); old("maxStudentsPerSchool", 1); old("maxCoursesPerSchool", 1);
  old("passwordMinLength", 20); old("maxUploadSizeMb", 1); old("aiMessagesPer10Min", 1); old("supportEmail", "old@x.test");
  old("defaultEnabledFeatures", { chat: false });
  await forget();
  sql(`delete from platform_settings where key = 'live:supportEmail'`);
  await set("maxUploadSizeMb", 10); // remembered things are gone; and this one is in use from now on
  const s = await status();
  expect(s.maintenance === null && s.registrationOpen === true && s.passwordMinLength === 8 && s.supportEmail === null && s.maxUploadMb === 10, "old values came into force: " + JSON.stringify(s));
  ok(await call("GET", "/courses", "s1"), "a student works on");
  ok(await call("POST", "/courses", "adminA", { title: "Fourth" }), "a new course");
  ok(await call("POST", "/invitations", "adminA", { email: "new1@x.test", role: "student", programId: "progA" }), "a new student");
  const p = ok(await call("GET", PLATFORM, "super"), "platform settings");
  expect(p.maintenanceMode.mode === false && p.leftovers.maintenanceMode?.mode === true && p.leftovers.maintenanceMode.message === "Closed since March" && p.leftovers.allowSchoolRegistration === false && p.leftovers.maxStudentsPerSchool === 1 && !p.meta.maintenanceMode, "the console: " + JSON.stringify(p));
  const a = ok(await call("GET", ADVANCED, "super"), "advanced settings");
  expect(a.passwordMinLength === 8 && a.leftovers.passwordMinLength === 20 && a.leftovers.supportEmail === "old@x.test" && !("maxUploadSizeMb" in a.leftovers) && a.meta.maxUploadSizeMb?.by === "Sue Per" && a.meta.maxUploadSizeMb.at, "advanced: " + JSON.stringify(a));
  for (const gone of ["requireEmailVerification", "platformName"]) expect(!(gone in a), `${gone} is still offered`);
  await set("allowSchoolRegistration", false);
  expect((await status()).registrationOpen === false, "saved again, it doesn't count");
  const p2 = ok(await call("GET", PLATFORM, "super"), "again");
  expect(!("allowSchoolRegistration" in p2.leftovers) && p2.meta.allowSchoolRegistration.by === "Sue Per", JSON.stringify(p2));
  const log = one(`select details::text from platform_audit_log where target_id = 'allowSchoolRegistration' order by created_at desc limit 1`);
  expect(/"value": false/.test(log) && /"before": null/.test(log), "audit log: " + log);
});

await check("who may change them, and to what: supervisors only with the permission and never maintenance mode; advanced ones super admins only; nothing out of range or unknown is stored", async () => {
  for (const who of ["adminA", "mAdm", "tA", "stA", "s1", "p3", "none", "orph", "sup", null]) {
    for (const [m, p] of [["GET", PLATFORM], ["PUT", PLATFORM], ["GET", ADVANCED], ["PUT", ADVANCED], ["GET", "/super-admin/health"], ["GET", "/super-admin/platform-announcements"], ["POST", "/super-admin/platform-announcements"], ["POST", `/super-admin/platform-announcements/${crypto.randomUUID()}/withdraw`]]) {
      const r = await call(m, p, who, m === "GET" ? undefined : { key: "maxStudentsPerSchool", value: 5 });
      expect(r.status === (who ? 403 : 401), `${who} ${m} ${p}: ${show(r)}`);
    }
  }
  ok(await call("GET", PLATFORM, "supS"), "with the permission");
  ok(await put("maxStudentsPerSchool", 500, "supS"), "with the permission: change");
  for (const [p, body] of [[PLATFORM, { key: "maintenanceMode", value: { mode: true, message: "" } }], [ADVANCED, { key: "supportEmail", value: "a@b.co" }]]) expect((await call("PUT", p, "supS", body)).status === 403, `a supervisor changed ${body.key}`);
  for (const p of ["/super-admin/health", "/super-admin/platform-announcements"]) expect((await call("GET", p, "supS")).status === 403, `a supervisor read ${p}`);
  for (const [k, v] of [["maxStudentsPerSchool", -1], ["maxStudentsPerSchool", 1.5], ["maxStudentsPerSchool", "50"], ["maxStudentsPerSchool", null], ["maxCoursesPerSchool", 1e9], ["maxSchoolsPerAdmin", 101],
    ["passwordMinLength", 7], ["passwordMinLength", 0], ["passwordMinLength", 33], ["maxUploadSizeMb", 0], ["maxUploadSizeMb", 11], ["aiMessagesPer10Min", 0], ["aiMessagesPer10Min", 101],
    ["maxInvitationsPerDay", -1], ["maxInvitationsPerDay", 100_001], ["aiPersonSharePercent", 0], ["aiPersonSharePercent", 4], ["aiPersonSharePercent", 101], ["peopleAlertFrom", 5], ["peopleAlertFrom", "all"],
    ["allowSchoolRegistration", "no"], ["maintenanceMode", true], ["maintenanceMode", { mode: "yes" }], ["maintenanceMode", { mode: true, message: "x".repeat(501) }], ["defaultEnabledFeatures", { chat: "x" }], ["defaultEnabledFeatures", { nope: true }], ["supportEmail", "not an address"], ["supportEmail", "a@b.c<script>"]]) {
    const r = await put(k, v);
    expect(r.status === 400 && r.json.code === "setting_invalid", `${k} = ${JSON.stringify(v)?.slice(0, 40)}: ${show(r)}`);
  }
  for (const k of ["nope", "live:maintenanceMode", "platformName", "requireEmailVerification", "constructor"]) for (const p of [PLATFORM, ADVANCED]) expect((await call("PUT", p, "super", { key: k, value: 1 })).status === 400, `unknown key ${k}`);
  expect(n(`select count(*) from platform_settings`) === 1, "something else was stored: " + one(`select string_agg(key, ',') from platform_settings`));
});

await check("the settings can't be read: nobody is shut out or refused, and the pages get the usual values", async () => {
  ctx.allow500();
  await set("maintenanceMode", { mode: true, message: "" });
  expect((await call("GET", "/courses", "s1")).status === 503, "maintenance isn't on");
  gw.failRest = (m, p) => (m === "GET" && p.startsWith("/platform_settings") ? { status: 500, body: { code: "XX000", message: "down", details: null, hint: null } } : false);
  try {
    // The last known value still holds on this server for a while.
    expect((await status()).maintenance !== null, "a failed read ended the maintenance at once");
    sql(`update platform_settings set value = '{"mode":false,"message":""}' where key = 'live:maintenanceMode'`);
    await set("maxStudentsPerSchool", 1); // forgets what was known; nothing can be read now
    const s = await status();
    expect(s.maintenance === null && s.registrationOpen && s.passwordMinLength === 8 && s.maxUploadMb === 10, JSON.stringify(s));
    ok(await call("GET", "/courses", "s1"), "a page");
    ok(await call("POST", "/invitations", "adminA", { email: "new2@x.test", role: "student", programId: "progA" }), "an invitation past an unreadable limit");
  } finally { gw.failRest = null; }
});

await check("maintenance mode: people get the notice, nothing changes; super admins (also through View as), sign-in checks, Stripe, scheduled work and health checks go on; a quiz in progress can be finished, none started; off again, all is back", async () => {
  ctx.allow500();
  const quiz = ok(await call("POST", "/quizzes/qz/attempts", "s1"), "start");
  const seen = ok(await via(tokenFor(u("super")), "POST", `/admin/impersonate/${u("tA")}`), "super admin's View as").session.access_token;
  const seenByAdmin = ok(await via(tokenFor(u("adminA")), "POST", `/admin/impersonate/${u("s2")}`), "an admin's View as").session.access_token;
  await set("maintenanceMode", { mode: true, message: "  Back at 5 pm. " });
  const closed = (r, what) => expect(r.status === 503 && r.json?.code === "maintenance" && r.json.message === "Back at 5 pm." && r.json.since && Number(r.headers?.get("retry-after") ?? 60) > 0, `${what}: ${show(r)}`);
  for (const who of ["adminA", "mAdm", "tA", "stA", "s1", "p1", "p3", "sup", "supS", "none", "orph", null]) {
    closed(await call("GET", "/courses", who), `${who} GET`);
    closed(await call("GET", "/schools/alpha", who), `${who} public page`);
  }
  closed(await call("POST", "/courses", "adminA", { title: "During" }), "a new course");
  closed({ ...(await via("not-a-token", "GET", "/courses")) }, "a bad token");
  closed(await via(seenByAdmin, "GET", "/courses/my"), "an admin's View as");
  expect(n(`select count(*) from courses where title = 'During'`) === 0, "written during maintenance");
  expect((await via(seen, "GET", "/courses/my")).status === 200, "a super admin's View as");
  ok(await call("GET", "/healthz"), "health check");
  expect((await status()).maintenance.message === "Back at 5 pm.", "status");
  ok(await call("GET", "/auth/me", "s1"), "who is signed in");
  expect((await call("GET", "/AUTH/me/", "s1")).status === 200, "written otherwise");
  for (const p of ["/super-admin/schools", PLATFORM]) expect((await call("GET", p, "super")).status === 200, `super admin ${p}`);
  const cron = await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
  expect(cron.status === 200, "scheduled work: " + cron.status);
  process.env.STRIPE_SECRET_KEY = "sk_test_x"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  try { expect((await stripeEvent()).status === 200, "Stripe's webhook"); } finally { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; }
  // The quiz.
  ok(await call("GET", "/quizzes/qz", "s1"), "read the quiz in progress");
  ok(await call("POST", "/quizzes/qz/attempts", "s1"), "back in the same attempt");
  ok(await call("PATCH", `/quizzes/qz/attempts/${quiz.id}/answers`, "s1", { answers: { qz1: "True" } }), "answers kept");
  closed(await call("POST", "/quizzes/qz2/attempts", "s1"), "another quiz started");
  closed(await call("PATCH", `/quizzes/qz/attempts/${quiz.id}/answers`, "s2", { answers: { qz1: "True" } }), "somebody else's attempt");
  closed(await call("DELETE", "/quizzes/qz", "tA"), "deleting a quiz");
  ok(await call("PUT", `/quizzes/qz/attempts/${quiz.id}`, "s1", { answers: { qz1: "True" } }), "handed in");
  closed(await call("POST", "/quizzes/qz/attempts", "s1"), "a new attempt after handing in");
  // Someone made it their job to look like the console: the flag is the account's, not the page's.
  closed(await call("GET", "/super-admin/schools", "adminA"), "console address by an admin");
  ok(await put("maintenanceMode", { mode: false, message: "Back at 5 pm." }), "off");
  ok(await call("GET", "/courses", "s1"), "open again");
  expect((await status()).maintenance === null, "status after");
});

await check("allow school registration off: nobody can ask for a school (no code is sent), requests already made are still decided, super admins still create schools", async () => {
  sql(`insert into school_creation_requests (id, requester_id, requester_name, requester_email, suggested_school_name) values ('${crypto.randomUUID()}', '${u("orph")}', 'Orla', 'orph@x.test', 'Waiting School'); ${confirmed("orph")}`);
  await set("allowSchoolRegistration", false);
  for (const p of ["/school-requests/send-code", "/school-requests"]) for (const who of ["none", "adminA"]) {
    const r = await call("POST", p, who, { name: "Nia", phone: "1", suggestedSchoolName: "New Place" });
    expect(r.status === 403 && r.json.code === "registration_closed", `${who} ${p}: ${show(r)}`);
  }
  expect(emails.length === 0 && n(`select count(*) from school_creation_requests`) === 1, "sent or stored something");
  const id = one(`select id from school_creation_requests`);
  ok(await call("POST", `/school-requests/${id}/approve`, "super", {}), "the request made before");
  await set("allowSchoolRegistration", true);
  ok(await call("POST", "/school-requests/send-code", "none", { suggestedSchoolName: "New Place" }), "open again");
});

await check("limits: students, courses and schools per person; nobody already there is touched, 0 is no limit, and only that school is counted", async () => {
  const S = n(`select count(*) from school_memberships where school_id = '${u("sA")}' and role = 'student'`), C = n(`select count(*) from courses where school_id = '${u("sA")}'`);
  await set("maxStudentsPerSchool", S + 1);
  ok(await call("POST", "/invitations", "adminA", { email: "n1@x.test", role: "student", programId: "progA" }), "the last place");
  const full = await call("POST", "/invitations", "adminA", { email: "n2@x.test", role: "student", programId: "progA" });
  expect(full.status === 409 && full.json.code === "student_limit", show(full));
  ok(await call("POST", "/invitations", "adminA", { email: "n3@x.test", role: "staff" }), "staff aren't students");
  ok(await call("POST", "/invitations", "adminB", { email: "n4@x.test", role: "student", programId: "progB" }), "Beta has room");
  await set("maxStudentsPerSchool", 1);
  ok(await call("GET", "/courses", "s1"), "a student of a school above the limit");
  const role = await call("PATCH", `/users/stA/role`, "adminA", { role: "student", programId: "progA" });
  expect(role.status === 409 && role.json.code === "student_limit", "staff made a student: " + show(role));
  await set("maxCoursesPerSchool", C);
  const c = await call("POST", "/courses", "adminA", { title: "One more" });
  expect(c.status === 409 && c.json.code === "course_limit", show(c));
  ok(await call("POST", "/courses", "adminB", { title: "Beta's second" }), "Beta");
  await set("maxCoursesPerSchool", 0); await set("maxStudentsPerSchool", 0);
  ok(await call("POST", "/courses", "adminA", { title: "One more" }), "no limit");
  await set("maxSchoolsPerAdmin", 1);
  const s = await call("POST", "/school-requests", "adminA", { name: "Ada", phone: "1", suggestedSchoolName: "Second School" });
  expect(s.status === 409 && s.json.code === "school_limit", show(s));
  // An admin who owns none may ask.
  const other = await call("POST", "/school-requests/send-code", "adminA2", { suggestedSchoolName: "First School" });
  expect(other.status === 200, "an admin who owns no school: " + show(other));
});

await check("invitations a day: single, list, import, sent again, held and parents all count; the ones that fit go, the rest say why; each school has its own", async () => {
  const mails = () => emails.length;
  const used = (s = "sA") => Number(one(`select coalesce(sum(used), 0) from daily_use where kind = 'invitations' and school_id = '${u(s)}'`));
  const inv = (email, extra = {}) => call("POST", "/invitations", "adminA", { email, role: "staff", ...extra });
  await set("maxInvitationsPerDay", 3);
  // A list of five from two admins at the same moment: three e-mails in all.
  const list = (who, k) => call("POST", "/invitations/bulk", who, { rows: Array.from({ length: 5 }, (_, i) => ({ email: `${k}${i}@x.test`, role: "staff" })) });
  const [a, b] = await Promise.all([list("adminA", "la"), list("mAdm", "lb")]);
  expect(a.status === 207 && b.status === 207 && a.json.succeeded + b.json.succeeded === 3 && mails() === 3 && used() === 3, `${a.json?.succeeded} + ${b.json?.succeeded}, ${mails()} e-mails, counted ${used()}`);
  const refused = [...a.json.results, ...b.json.results].filter((r) => !r.success);
  expect(refused.length === 7 && refused.every((r) => r.code === "invitation_limit" && /0 left today.*midnight/.test(r.error)), JSON.stringify(refused[0]));
  expect(n(`select count(*) from invitations where school_id = '${u("sA")}'`) === 3, "a refused one was saved");
  const single = await inv("one@x.test");
  expect(single.status === 409 && single.json.code === "invitation_limit" && single.json.limit === 3 && single.json.left === 0 && Date.parse(single.json.resetAt) > Date.now() && Date.parse(single.json.resetAt) % 86_400_000 === 0, show(single));
  // In the reader's language.
  const es = await call("POST", "/invitations", "adminA", { email: "one@x.test", role: "staff" }, { "X-SQ-Lang": "es" });
  expect(/Hoy quedan 0/.test(es.json.error), show(es));
  // Sent again, one and many; an import; an imported student's parent, for a student who is here already.
  const first = one(`select id from invitations where school_id = '${u("sA")}' limit 1`);
  sql("delete from notification_events where key like 'invitation\\_sent:%'"); // ten minutes later
  const again = await call("POST", `/invitations/${first}/send`, "adminA");
  expect(again.status === 409 && again.json.code === "invitation_limit", "sent again: " + show(again));
  const bulk = ok(await call("POST", "/bulk/invitations/send", "adminA", { ids: [first] }), "many sent again");
  expect(bulk.succeeded === 0 && bulk.results[0].code === "invitation_limit", show({ status: 200, json: bulk }));
  const rows = [{ email: "imp1@x.test", name: "Imp One", program: "Program A" }];
  const v = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows }), "check");
  expect(v.invitations?.left === 0 && v.invitations.limit === 3, "the check doesn't say it: " + JSON.stringify(v.invitations));
  const imp = ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows }), "import");
  expect(imp.failed === 1 && imp.results[0].code === "invitation_limit" && n(`select count(*) from invitations where email = 'imp1@x.test'`) === 0, "import: " + JSON.stringify(imp));
  const par = ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows: [{ email: one(`select email from profiles where id = '${u("s1")}'`), parentEmails: "newparent@x.test" }] }), "import of a parent");
  expect(par.results[0].success === false && par.results[0].code === "invitation_limit", "a parent not invited was called done: " + JSON.stringify(par.results));
  expect(mails() === 3 && used() === 3, `${mails()} e-mails, counted ${used()}`);
  // Imported without e-mailing: not held up, and counts on the day it is sent.
  const held = ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows, sendInvitations: false }), "import, e-mail later");
  expect(held.succeeded === 1 && used() === 3, JSON.stringify(held));
  const later = ok(await call("POST", "/bulk/invitations/send", "adminA", { ids: [held.results[0].invitationId] }), "send held");
  expect(later.results[0].code === "invitation_limit" && one(`select email_status from invitations where email = 'imp1@x.test'`) === "held", "it is not waiting any more: " + JSON.stringify(later));
  // The other school of the same person has its own day.
  ok(await call("POST", "/invitations", "adminB", { email: "beta@x.test", role: "staff" }), "Beta");
  expect(used("sB") === 1, "Beta's count");
  // The next day.
  sql(`update daily_use set day = day - 1`);
  ok(await call("POST", `/invitations/${first}/send`, "adminA"), "the next day");
  expect(used() - 3 === 1, "the new day's count: " + used());
  // 0: no limit, nothing counted.
  await set("maxInvitationsPerDay", 0);
  for (let i = 0; i < 5; i++) ok(await inv(`free${i}@x.test`), "no limit");
  expect(used() === 4, "counted without a limit");
});

await check("invitations a day: one that didn't leave gives its place back; without the count (no answer, SQL not run) nobody is held up; the usual limit doesn't stop a school's first day", async () => {
  expect(ok(await call("GET", PLATFORM, "super"), "settings").maxInvitationsPerDay === 3000, "the usual limit");
  await set("maxInvitationsPerDay", 1);
  const inv = (email) => call("POST", "/invitations", "adminA", { email, role: "staff" });
  globalThis.__mailDown = true;
  let r; try { r = ok(await inv("down@x.test"), "mail down"); } finally { globalThis.__mailDown = false; }
  expect(r.emailed === false && one(`select used from daily_use where school_id = '${u("sA")}'`) === "0", "a place was used up: " + one("select json_agg(d) from daily_use d"));
  ok(await inv("up@x.test"), "the place is free");
  expect((await inv("over@x.test")).status === 409, "over");
  gw.failRest = (m, p) => /sq_take_daily|daily_use/.test(p);
  try {
    ok(await inv("nocount@x.test"), "without the count");
    const v = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [{ email: "z@x.test", name: "Z Z", program: "Program A" }] }), "check without the count");
    expect(v.rows.length === 1 && v.invitations === null, JSON.stringify(v.invitations));
  } finally { gw.failRest = null; }
  // The API's own functions: nobody signed in reaches them.
  expect(one(`select has_function_privilege('authenticated', 'sq_take_daily(uuid, uuid, text, bigint, bigint)', 'execute') or has_table_privilege('authenticated', 'daily_use', 'select') or has_function_privilege('authenticated', 'sq_note_people(uuid, uuid, bigint[], boolean)', 'execute') or has_table_privilege('authenticated', 'people_reads', 'select')`) === "f", "open to signed-in people");
  await set("maxInvitationsPerDay", 3000);
});

await check("default features: a new school starts with them, schools that exist keep theirs", async () => {
  const before = one(`select coalesce(enabled_features::text, '-') from schools where id = '${u("sA")}'`);
  await set("defaultEnabledFeatures", { ai_agent: false, tuition: false });
  sql(`insert into school_creation_requests (id, requester_id, requester_name, requester_email, suggested_school_name) values ('${crypto.randomUUID()}', '${u("none")}', 'Nia', 'none@x.test', 'Starts Small'); ${confirmed("none")}`);
  ok(await call("POST", `/school-requests/${one(`select id from school_creation_requests`)}/approve`, "super", {}), "approve");
  const f = JSON.parse(one(`select enabled_features::text from schools where name = 'Starts Small'`));
  expect(f.ai_agent === false && f.tuition === false && f.chat === true, "new school: " + JSON.stringify(f));
  expect(one(`select coalesce(enabled_features::text, '-') from schools where id = '${u("sA")}'`) === before, "an existing school changed");
});

await check("max upload size: a homework file above it is refused with its size, one below passes", async () => {
  sql(`insert into assignments (id, course_id, title, is_published) values ('${crypto.randomUUID()}', '${u("cA")}', 'Essay', true)`);
  const file = (mb) => { const f = new FormData(); f.append("file", new Blob([Buffer.alloc(Math.round(mb * 1048576), 65)], { type: "text/plain" }), "a.txt"); return f; };
  const id = one(`select id from assignments`);
  await set("maxUploadSizeMb", 1);
  const big = await call("POST", `/assignments/${id}/submissions/upload`, "s1", file(1.2));
  expect(big.status === 413 && big.json.code === "file_too_big" && big.json.maxMb === 1, `1.2 MB: ${show(big)}`);
  expect((await status()).maxUploadMb === 1, "the pages aren't told");
  const small = await call("POST", `/assignments/${id}/submissions/upload`, "s1", file(0.5));
  expect(small.status < 300, `0.5 MB: ${show(small)}`);
  // The other way a file reaches the server: a conversation.
  const dm = ok(await call("POST", "/chat/channels", "adminA", { name: "DM", type: "direct", memberIds: [u("s1")] }), "conversation");
  const bigChat = await call("POST", `/chat/channels/${dm.id}/attachments`, "s1", file(1.2));
  expect(bigChat.status === 413 && bigChat.json.code === "file_too_big" && bigChat.json.maxMb === 1, `1.2 MB in a conversation: ${show(bigChat)}`);
  expect((await call("POST", `/chat/channels/${dm.id}/attachments`, "s1", file(0.5))).status === 201, "0.5 MB in a conversation");
  await set("maxUploadSizeMb", 10);
  expect((await call("POST", `/chat/channels/${dm.id}/attachments`, "s1", file(1.2))).status === 201, "1.2 MB once the limit is 10 again");
});

/** The app keeps the first address it was given for the model: every check here answers on the same one. */
let aiPort = 0;
await check("AI messages per 10 minutes: counted for the person over every server, the next one is refused", async () => {
  let asked = 0;
  const stub = http.createServer((req, res) => { asked++; req.resume(); res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })); }).listen(aiPort);
  await new Promise((r) => stub.once("listening", r)); aiPort = stub.address().port;
  const keep = { k: process.env.ANTHROPIC_API_KEY, b: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "test"; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${stub.address().port}`;
  try {
    await set("aiMessagesPer10Min", 2);
    ok(await call("POST", "/agent/chat", "adminA", { message: "a" }), "first");
    ok(await call("POST", "/agent/chat", "adminA", { message: "b" }), "second");
    const calls = () => asked;
    const before = calls();
    ok(await call("POST", "/agent/chat", "adminA", { message: "c" }), "third is answered");
    expect(calls() === before, "the third was sent to the model");
    // Counted by another server: this one has seen nothing from Mia.
    sql(`insert into usage_events (school_id, user_id, event_type) select '${u("sA")}', '${u("mAdm")}', 'ai_chat' from generate_series(1, 2)`);
    ok(await call("POST", "/agent/chat", "mAdm", { message: "a" }), "over on another server");
    expect(calls() === before, "her messages on another server weren't counted");
    ok(await call("POST", "/agent/chat", "adminB", { message: "a" }), "somebody else");
  } finally { stub.close(); for (const [k, v] of [["ANTHROPIC_API_KEY", keep.k], ["ANTHROPIC_BASE_URL", keep.b]]) v === undefined ? delete process.env[k] : (process.env[k] = v); }
});

await check("AI: one person uses at most their share of the school's day, also with questions sent together; colleagues and their other school go on", async () => {
  let asked = 0;
  const stub = http.createServer((req, res) => { asked++; req.resume(); setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })); }, 300); }).listen(aiPort);
  await new Promise((r) => stub.once("listening", r)); aiPort = stub.address().port;
  const keep = { k: process.env.ANTHROPIC_API_KEY, b: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "test"; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${stub.address().port}`;
  const ask = async (who) => ok(await call("POST", "/agent/chat", who, { message: "a" }), who);
  try {
    await set("aiMessagesPer10Min", 100);
    // The messages are dated midnight UTC: in the first ten minutes of the day they would also be "a short time ago".
    const past = () => Number(one("select extract(epoch from now()) % 86400")) - 605;
    if (past() < 0) await sleep(-past() * 1000);
    const day = (who, k) => sql(`insert into usage_events (school_id, user_id, event_type, created_at) select '${u("sA")}', '${u(who)}', 'ai_chat', date_trunc('day', now() at time zone 'utc') at time zone 'utc' from generate_series(1, ${k})`);
    day("mAdm", 98); // 25 % of 400 is 100
    const together = await Promise.all(Array.from({ length: 5 }, () => ask("mAdm")));
    expect(asked === 2 && together.filter((r) => r.limited && /your share/.test(r.message)).length === 3, `${asked} went to the model, 2 were left; ${JSON.stringify(together.map((r) => r.message.slice(0, 40)))}`);
    expect(!(await ask("adminA")).limited, "a colleague is stopped too");
    await sleep(200);
    await set("aiPersonSharePercent", 50);
    expect(!(await ask("mAdm")).limited, "a larger share");
    await set("aiPersonSharePercent", 100);
    day("mAdm", 200);
    expect(!(await ask("mAdm")).limited, "100: all of it");
    day("adminA2", 120);
    const whole = await ask("mAdm");
    expect(whole.limited && /Your school has used/.test(whole.message), "the school's own limit: " + JSON.stringify(whole));
    await set("aiPersonSharePercent", 25); await set("aiMessagesPer10Min", 15);
  } finally { stub.close(); for (const [k, v] of [["ANTHROPIC_API_KEY", keep.k], ["ANTHROPIC_BASE_URL", keep.b]]) v === undefined ? delete process.env[k] : (process.env[k] = v); }
});

await check("a second server: what is set on one is in force on the other, at once when it has nothing remembered and within its 20 seconds when it has", async () => {
  const { pathToFileURL, fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=platform2");
  const server2 = mod2.app.listen(0);
  await new Promise((r) => server2.once("listening", r));
  const base2 = `http://127.0.0.1:${server2.address().port}/api`;
  const on2 = async (method, p, who, body) => {
    const r = await fetch(base2 + p, { method, headers: { ...(who ? { Authorization: `Bearer ${tokenFor(u(who))}` } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const C = n(`select count(*) from courses where school_id = '${u("sA")}'`), S = n(`select count(*) from school_memberships where school_id = '${u("sA")}' and role = 'student'`);
    // Nothing remembered yet on the second server: the first look reads what the first one saved.
    await set("maxCoursesPerSchool", C);
    await set("maxStudentsPerSchool", S);
    await set("allowSchoolRegistration", false);
    await set("maxSchoolsPerAdmin", 1);
    const c = await on2("POST", "/courses", "adminA", { title: "On the other server" });
    expect(c.status === 409 && c.json?.code === "course_limit", `course limit on the second server: ${show(c)}`);
    const i = await on2("POST", "/invitations", "adminA", { email: "second@x.test", role: "student", programId: u("progA") });
    expect(i.status === 409 && i.json?.code === "student_limit", `student limit on the second server: ${show(i)}`);
    const bulk = await on2("POST", "/bulk-import/courses/commit", "adminA", { rows: [{ title: "Imported", code: "IMP1" }] });
    expect(bulk.status === 409 || (bulk.status === 200 && JSON.stringify(bulk.json).includes("course_limit")), `course limit on an import, second server: ${show(bulk)}`);
    const sr = await on2("POST", "/school-requests", "none", { name: "Nia", phone: "1", suggestedSchoolName: "Second Server School" });
    expect(sr.status === 403 && sr.json?.code === "registration_closed", `sign-up switch on the second server: ${show(sr)}`);
    expect(n(`select count(*) from courses where school_id = '${u("sA")}'`) === C && n(`select count(*) from invitations where email = 'second@x.test'`) === 0, "something was made");
    // Now it remembers "no maintenance". Switched on at the first server: the second follows within its 20 seconds.
    const t0 = Date.now();
    await set("maintenanceMode", { mode: true, message: "Soon" });
    expect((await call("GET", "/courses", "adminA")).status === 503, "the first server");
    let late = 0;
    for (;;) {
      const r = await on2("GET", "/courses", "adminA");
      if (r.status === 503 && r.json?.code === "maintenance") break;
      late = Date.now() - t0;
      if (late > 23_000) break;
      await sleep(500);
    }
    expect(late <= 23_000, `the second server was still open ${Math.round(late / 1000)} s after maintenance began`);
    ok(await on2("GET", "/courses", "super"), "a super admin on the second server");
    // And switched off there (by a super admin working on the second server): the first follows too.
    const off = await on2("PUT", PLATFORM, "super", { key: "maintenanceMode", value: { mode: false } });
    expect(off.status === 200, `off on the second server: ${show(off)}`);
    const t1 = Date.now();
    for (;;) {
      if ((await call("GET", "/courses", "adminA")).status === 200) break;
      if (Date.now() - t1 > 23_000) { expect(false, "the first server was still closed 23 s after maintenance ended on the second"); break; }
      await sleep(500);
    }
  } finally {
    await new Promise((r) => server2.close(r));
    await set("maintenanceMode", { mode: false }); await set("maxCoursesPerSchool", 0); await set("maxStudentsPerSchool", 0); await set("allowSchoolRegistration", true); await set("maxSchoolsPerAdmin", 0);
  }
});

// ── A2. One account opens unusually many people's data (lib/peopleWatch.ts) ─
const kid = (g) => `00000000-0000-4000-b000-${String(g).padStart(12, "0")}`;
/** `count` students at Alpha, the first `taught` of them in tA's course cA. */
const crowd = (count, taught = 0) => sql(`insert into auth.users (id, email) select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'k' || g || '@x.test' from generate_series(1, ${count}) g on conflict do nothing;
  insert into profiles (id, role, school_id, first_name, last_name, email) select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'student', '${u("sA")}', 'Kid', g::text, 'k' || g || '@x.test' from generate_series(1, ${count}) g on conflict (id) do update set role = excluded.role, school_id = excluded.school_id, first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email;
  insert into school_memberships (user_id, school_id, role) select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, '${u("sA")}', 'student' from generate_series(1, ${count}) g on conflict (user_id, school_id) do update set role = 'student';
  insert into course_enrollments (course_id, student_id, status) select '${u("cA")}', ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'active' from generate_series(1, ${taught}) g on conflict do nothing;`);
const alerts = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('to', p.email, 'title', n.title, 'body', n.body, 'link', n.link) order by n.created_at), '[]') from notifications n join profiles p on p.id = n.user_id where n.type = 'many_people_opened'`));
const quietly = async (some) => { await ctx.quiet(200); return some ?? alerts(); };
const cards = async (who, from, to, h) => { for (let g = from; g <= to; g++) { const r = await call("GET", `/users/${kid(g)}`, who, undefined, h); expect(r.status === 200, `${who} refused at ${g}: ${show(r)}`); } };
const anew = () => { globalThis.__forgetPeopleWatch(); emails.length = 0; };

await check("many people opened: an admin's lists raise nothing; their pages one by one do, once a day, to the owner, by e-mail too, in their language; the file with everybody is told once in 30 days", async () => {
  anew(); crowd(80); // the limit is half of the school: over 40 of the 90 or so people in it
  sql(`update profiles set locale = 'es' where id = '${u("adminA")}'`);
  await set("peopleAlertFrom", 20);
  const members = n(`select count(*) from school_memberships where school_id = '${u("sA")}'`), half = Math.ceil(members / 2);
  for (let i = 0; i < 3; i++) { ok(await call("GET", "/users?role=student", "mAdm"), "the people list"); ok(await call("GET", "/courses", "mAdm"), "courses"); }
  await cards("mAdm", 1, 20); await cards("mAdm", 1, 20);
  expect((await quietly()).length === 0, "an ordinary day raised an alarm: " + JSON.stringify(alerts()));
  await cards("mAdm", 21, half + 21);
  let a = await quietly();
  expect(a.length === 1 && a[0].to === "adminA@x.test" && /Mia Both abrió los datos de muchas personas/.test(a[0].title), JSON.stringify(a));
  const said = Number(a[0].body.match(/de (\d+) personas distintas/)?.[1]);
  expect(said >= half && said <= half + 20 && /administración/.test(a[0].body) && /UTC/.test(a[0].body) && /suspéndela/.test(a[0].body) && a[0].link.startsWith("/dashboard/admin/users"), `half is ${half}: ${a[0].body} ${a[0].link}`);
  expect(emails.filter((e) => /muchas personas/.test(e.subject)).length === 1, "e-mails: " + emails.map((e) => `${e.to} ${e.subject}`).join(" | "));
  // The rest of the day: nothing more, also after a restart.
  await cards("mAdm", half + 22, 80);
  anew(); await cards("mAdm", 1, 80);
  expect((await quietly()).length === 1, "said again the same day");
  // The other school of the same person is another matter; its owner heard nothing.
  expect(!alerts().some((x) => x.to === "adminB@x.test"), "Beta's owner");
  // The yearly export: once, not each time, and not the reason to miss the pages later.
  sql(`delete from notifications; insert into tuition_ledger_entries (school_id, student_id, amount_cents, kind, method, receipt_number) select '${u("sA")}', ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 100, 'payment', 'cash', 'R-' || g from generate_series(1, 80) g`);
  anew();
  const file = await call("GET", "/accounting/export/payments", "adminA2");
  expect(file.status === 200 && file.text.split("\n").length > 80, "export: " + file.status);
  a = await quietly();
  expect(a.length === 1 && /Abe Second/.test(a[0].title), "everybody in a file: " + JSON.stringify(a));
  sql(`update people_reads set day = day - 1`); anew();
  await call("GET", "/accounting/export/payments", "adminA2");
  expect((await quietly()).length === 1, "each export raises it again");
  await cards("adminA2", 1, half + 20);
  expect((await quietly()).length === 2, "after an export, reading people one by one isn't said");
});

await check("many people opened: an admin who also studies here and goes on in their student role isn't a student who read forty people", async () => {
  anew(); crowd(80); await set("peopleAlertFrom", 20);
  sql(`select sq_add_member_role('${u("mAdm")}', '${u("sA")}', 'student', false)`);
  await cards("mAdm", 1, 30);
  expect((await quietly()).length === 0, "as an admin: " + JSON.stringify(alerts()));
  ok(await call("POST", "/me/active-role", "mAdm", { role: "student", schoolId: u("sA") }), "to student");
  await cards("mAdm", 31, 45);
  expect((await quietly()).length === 0, "said of an ordinary day: " + JSON.stringify(alerts()));
});

await check("many people opened: a teacher's own classes are usual, far more isn't; the owner's own account and platform staff go to the super admins, under their own name in View school", async () => {
  anew(); crowd(80, 60);
  await set("peopleAlertFrom", 20);
  for (let i = 0; i < 3; i++) { const l = ok(await call("GET", "/users?role=student", "tA"), "own students"); expect(JSON.stringify(l).includes(kid(60)), "not the class"); ok(await call("GET", `/courses/${u("cA")}/students`, "tA"), "the class"); }
  expect((await quietly()).length === 0, "a teacher opening their classes: " + JSON.stringify(alerts()));
  // A hundred others besides, and twenty more pupils: more than their classes explain.
  sql(`update people_reads set opened = opened || array(select g::bigint from generate_series(1, 100) g)`);
  crowd(80, 80); anew();
  ok(await call("GET", "/users?role=student", "tA"), "own students");
  let a = await quietly();
  expect(a.length === 1 && a[0].to === "adminA@x.test" && /\(docente|\(teacher/.test(a[0].body), "a teacher far above their classes: " + JSON.stringify(a) + one("select json_agg(json_build_object('a', account_id, 'o', cardinality(opened), 'e', cardinality(exported))) from people_reads"));
  // The owner.
  sql(`delete from notifications`); anew();
  await cards("adminA", 1, 80);
  a = await quietly();
  expect(a.length === 1 && a[0].to === "super@x.test" && /Ada|Alpha/.test(a[0].body) && a[0].link.startsWith("/super_admin"), "the owner: " + JSON.stringify(a));
  // A supervisor inside a school: their own name, not the school's admin, and not to the school.
  sql(`delete from notifications; update platform_supervisor_permissions set permissions = array['schools.view_inside','platform_settings.manage'] where user_id = '${u("supS")}'`); anew();
  globalThis.__clearSupervisorCache?.();
  const v = await call("POST", `/super-admin/schools/${u("sA")}/view`, "super", {});
  expect(v.status === 201, "view: " + show(v));
  await cards("super", 1, 80, { "X-View-Session": v.json.token });
  a = await quietly();
  expect(a.length === 1 && a[0].to === "super@x.test" && /^Sue Per/.test(a[0].title) && /Alpha/.test(a[0].body), "View school: " + JSON.stringify(a));
  // Through somebody else's eyes: the admin who looks, not the teacher they look through.
  sql(`delete from notifications; delete from people_reads`); anew(); sql(`insert into course_enrollments (course_id, student_id, status) select '${u("cA")}', ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'active' from generate_series(1, 80) g on conflict do nothing`);
  const token = ok(await call("POST", `/admin/impersonate/${u("tA")}`, "mAdm", {}), "view as").session.access_token;
  for (let g = 1; g <= 80; g++) expect((await via(token, "GET", `/users/${kid(g)}`)).status === 200, "view as: a page");
  a = await quietly();
  expect(a.length === 1 && /^Mia Both/.test(a[0].title), "View as: " + JSON.stringify(a));
});

await check("many people opened, in the console: a school's page and a search are usual, account after account isn't", async () => {
  anew(); crowd(150);
  await set("peopleAlertFrom", 20); // the console's own: 100 on top of the longest list
  ok(await call("GET", `/super-admin/schools/${u("sA")}`, "super"), "a school's page");
  ok(await call("GET", "/super-admin/users?search=kid", "super"), "a search");
  expect((await quietly()).length === 0, "one school's page: " + JSON.stringify(alerts()));
  sql(`update people_reads set opened = opened || array(select g::bigint from generate_series(1, 150) g)`);
  sql(`insert into auth.users (id, email) select ('00000000-0000-4000-c000-' || lpad(g::text, 12, '0'))::uuid, 'z' || g || '@x.test' from generate_series(1, 25) g; insert into profiles (id, first_name, last_name, email, role) select ('00000000-0000-4000-c000-' || lpad(g::text, 12, '0'))::uuid, 'Zed', g::text, 'z' || g || '@x.test', 'student' from generate_series(1, 25) g on conflict (id) do update set first_name = 'Zed', last_name = excluded.last_name, role = 'student'`);
  ok(await call("GET", "/super-admin/users?search=zed", "super"), "more people");
  const a = await quietly();
  expect(a.length === 1 && a[0].to === "super@x.test" && /console/.test(a[0].body), JSON.stringify(a) + one("select json_agg(json_build_object('a', account_id, 'o', cardinality(opened))) from people_reads"));
});

await check("many people opened: two servers count together; without the count or an answer from the database, every page answers as before; 0 turns it off; no name or id is stored", async () => {
  anew(); crowd(80);
  await set("peopleAlertFrom", 20);
  const { pathToFileURL, fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const here = globalThis.__forgetPeopleWatch;
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=people2");
  globalThis.__forgetPeopleWatch = here;
  const server2 = mod2.app.listen(0);
  await new Promise((r) => server2.once("listening", r));
  try {
    const on2 = (g) => fetch(`http://127.0.0.1:${server2.address().port}/api/users/${kid(g)}`, { headers: { Authorization: `Bearer ${tokenFor(u("mAdm"))}` } });
    await cards("mAdm", 1, 40);
    expect((await quietly()).length === 0, "too early");
    for (let g = 41; g <= 80; g++) expect((await on2(g)).status === 200, "the second server refused");
    expect((await quietly()).length === 1, "two servers didn't count together: " + one("select json_agg(json_build_object('n', cardinality(opened))) from people_reads"));
  } finally { await new Promise((r) => server2.close(r)); }
  const stored = one("select row_to_json(p)::text from people_reads p");
  expect(!stored.includes(kid(1)) && !/Kid|@x\.test/.test(stored), "names somebody: " + stored.slice(0, 200));
  // The count doesn't answer (or isn't there): nobody notices, nothing is refused, and it is made up for later.
  {
    sql(`delete from notifications; delete from people_reads; delete from notification_events where key like 'many_people%'`); anew();
    gw.failRest = (m, p) => /sq_note_people/.test(p);
    try { await cards("adminA2", 1, 80); } finally { gw.failRest = null; }
  }
  sql(`delete from notifications; delete from people_reads; delete from notification_events where key like 'many_people%'`); anew();
  gw.failRest = (m, p) => m === "GET" && /^\/schools/.test(p) && /owner_id/.test(p);
  try { await cards("adminA2", 1, 80); await quietly(); } finally { gw.failRest = null; }
  expect(alerts().length === 0 && one(`select count(*) from notification_events where key like 'many_people%'`) === "0", "a telling that failed counts as told");
  sql(`delete from people_reads`); anew(); await set("peopleAlertFrom", 0);
  await cards("adminA2", 1, 80);
  expect((await quietly()).length === 0, "turned off");
  await set("peopleAlertFrom", 100);
});

// ── B. Announcements ────────────────────────────────────────────────────────
const LIST = "/super-admin/platform-announcements";
const say = (o = {}, who = "super") => call("POST", LIST, who, { texts: { en: { title: "New exams", body: "Exams have\nmoved." } }, audience: "admins", requestId: crypto.randomUUID(), ...o });
const sent = async (r) => { const { id } = ok(r, "announce"); await until(() => one(`select sent_at is not null from platform_announcements where id = '${id}'`) === "t", "sending"); return id; };
const mine = async (who, q = "") => ok(await call("GET", `/platform-announcements${q}`, who), `${who} notices`);
const told = (id) => sql(`select p.first_name || ' ' || p.last_name from notifications n join profiles p on p.id = n.user_id where n.metadata->>'platformAnnouncementId' = '${id}' order by 1`).trim().split("\n").filter(Boolean);
const EVERYONE = ["adminA", "adminA2", "adminB", "mAdm", "mTeach", "tA", "stA", "s1", "p1", "p3", "sup", "none", "orph", "super"];

await check("announcement to owners and admins of every school: only they see it and are told, each once and each in their language; no e-mail unless asked for", async () => {
  const id = await sent(await say({ texts: { en: { title: "New  exams", body: "Exams have\r\nmoved." }, pt: { title: "Provas novas", body: "As provas mudaram." } }, link: "/help" }));
  const see = {};
  for (const who of EVERYONE) see[who] = await mine(who);
  const yes = Object.keys(see).filter((k) => see[k].length);
  expect(yes.sort().join() === "adminA,adminA2,adminB,mAdm", "who sees it: " + yes);
  expect(see.adminA[0].title === "New exams" && see.adminA[0].body === "Exams have\nmoved." && see.adminA[0].locale === "en" && see.adminA[0].link === "/help" && see.adminA[0].seen === false, JSON.stringify(see.adminA));
  expect(see.mAdm[0].title === "Provas novas" && see.mAdm[0].locale === "pt", "in Portuguese: " + JSON.stringify(see.mAdm));
  expect(see.adminA2[0].locale === "en", "not written in Swahili, so it says it is in English: " + JSON.stringify(see.adminA2));
  expect((await mine("adminA", "?locale=pt"))[0].locale === "pt", "the page's language");
  expect(told(id).join() === "Abe Second,Ada Admin,Bea Admin,Max Mixed,Mia Both", "told: " + told(id));
  expect(one(`select link from notifications where user_id = '${u("mTeach")}'`).includes(u("sB")), "someone who is an admin only elsewhere is sent there: " + one(`select link from notifications where user_id = '${u("mTeach")}'`));
  expect(emails.length === 0, "an e-mail went out");
  const l = ok(await call("GET", LIST, "super"), "list").announcements;
  expect(l.length === 1 && l[0].people === 5 && l[0].seen === 0 && l[0].schools === null && l[0].createdBy === "Sue Per" && l[0].state === "showing", JSON.stringify(l));
  expect(n(`select count(*) from platform_audit_log where action = 'platform_announcement.sent' and performed_by = '${u("super")}' and target_name = 'New exams'`) === 1, "audit log");
});

await check("announcement to owners, or to chosen schools: nobody else; someone put away or no longer an admin stops seeing it, a new admin starts", async () => {
  const id = await sent(await say({ audience: "owners" }));
  expect(told(id).join() === "Ada Admin,Bea Admin", "owners told: " + told(id));
  expect((await mine("adminA")).length === 1 && !(await mine("adminA2")).length && !(await mine("mAdm")).length, "owners only");
  const b = await sent(await say({ schoolIds: [u("sB")] }));
  expect(told(b).join() === "Bea Admin,Max Mixed,Mia Both", "Beta told: " + told(b));
  expect((await mine("adminA")).length === 1 && (await mine("adminB")).length === 2 && !(await mine("mAdm")).length, "Mia works in Alpha now: not there");
  ok(await call("POST", `/platform-announcements/${b}/seen`, "adminB", {}), "seen"); ok(await call("POST", `/platform-announcements/${b}/seen`, "adminB", { dismissed: true }), "put away");
  expect((await mine("adminB")).length === 1, "put away, still there");
  const again = ok(await call("POST", `/platform-announcements/${b}/seen`, "adminB", { dismissed: true }), "again");
  expect(again.recorded === false, JSON.stringify(again));
  expect(ok(await call("POST", `/platform-announcements/${b}/seen`, "adminA", { dismissed: true })).recorded === false, "adminA counted");
  for (const who of ["tA", "s1", "p1", "stA", "none", "super", "sup"]) expect((await call("POST", `/platform-announcements/${b}/seen`, who, { dismissed: true })).status === 403, `${who} may say it was seen`);
  const l = ok(await call("GET", LIST, "super"), "list").announcements.find((x) => x.id === b);
  expect(l.people === 3 && l.seen === 1 && l.dismissed === 1 && l.schools.join() === "Beta", JSON.stringify(l));
});

await check("announcement by e-mail: one each, although it is pressed twice, sent again after a lost answer, or taken over half-way by another server; e-mail switched off is respected; a refused one is counted, not repeated", async () => {
  sql(`update profiles set notification_prefs = '{"email":false}' where id = '${u("adminB")}'; update profiles set is_suspended = true where id = '${u("adminA2")}'; update profiles set email = null where id = '${u("adminA")}'`); // adminA: only the sign-in address is known
  const requestId = crypto.randomUUID();
  const both = await Promise.all([say({ byEmail: true, requestId }), say({ byEmail: true, requestId })]);
  expect(both.map((r) => r.status).sort().join() === "200,201" && both[0].json.id === both[1].json.id, both.map(show).join(" "));
  const id = await sent(both[0]);
  ok(await say({ byEmail: true, requestId }), "sent again");
  await sleep(300);
  const to = emails.map((m) => m.to.toLowerCase()).sort().join();
  expect(to === "admina@x.test,madm@x.test,mteach@x.test", "e-mails: " + to);
  expect(told(id).length === 4 && !told(id).includes("Abe Second"), "told: " + told(id));
  expect(n(`select count(*) from platform_audit_log where action = 'platform_announcement.sent'`) === 1, "logged once");
  // Stopped half-way: Mia told but not e-mailed, Max neither; the scheduled work goes on.
  sql(`update platform_announcements set sent_at = null, sending_at = now() - interval '10 minutes' where id = '${id}'; update platform_announcement_people set emailed_at = null where user_id = '${u("mAdm")}'; update platform_announcement_people set emailed_at = null, notified_at = null where user_id = '${u("mTeach")}'; delete from notifications where user_id = '${u("mTeach")}'`);
  emails.length = 0;
  const cron = () => fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
  await Promise.all([cron(), cron()]);
  await until(() => one(`select sent_at is not null from platform_announcements where id = '${id}'`) === "t", "taken over");
  expect(emails.map((m) => m.to).sort().join() === "madm@x.test,mteach@x.test" && told(id).length === 4, `after: ${emails.map((m) => m.to)} ${told(id)}`);
  const mail = emails.find((m) => m.to === "madm@x.test");
  expect(/This message is in English|está em inglês/.test(mail.html) && !/<script/.test(mail.html), "says which language it is in");
});

await check("announcement: plain text and safe links only, sensible sizes and dates, real schools", async () => {
  const bad = async (o, code) => { const r = await say(o); expect(r.status === 400 && r.json.code === code, `${JSON.stringify(o).slice(0, 90)}: ${show(r)}`); };
  for (const link of ["javascript:alert(1)", "http://x.test", "//evil.test", "/\\evil.test", "data:text/html,x", "https://", "help", "https://a b", 5]) await bad({ link }, "link_invalid");
  for (const texts of [null, {}, { en: { title: "", body: "" } }, { en: { title: "x", body: "" } }, { xx: { title: "a", body: "b" } }, { en: { title: "x".repeat(151), body: "b" } }, { en: { title: "x", body: "b".repeat(3001) } }, { en: "x" }]) await bad({ texts }, "texts_invalid");
  await bad({ audience: "students" }, "audience_invalid");
  await bad({ schoolIds: [] }, "schools_invalid"); await bad({ schoolIds: [crypto.randomUUID()] }, "schools_invalid"); await bad({ schoolIds: ["x"] }, "schools_invalid");
  await bad({ endsAt: new Date(Date.now() - 1000).toISOString() }, "ends_invalid"); await bad({ endsAt: "soon" }, "ends_invalid");
  expect(n(`select count(*) from platform_announcements`) === 0, "one was stored");
  const id = await sent(await say({ texts: { en: { title: "<b>Hi</b>", body: "<script>x</script>" } }, byEmail: true, endsAt: new Date(Date.now() + 86400000).toISOString() }));
  expect(emails.length > 0 && emails.every((m) => !/<script>|<b>Hi/.test(m.html)), "HTML in the e-mail");
  sql(`update platform_announcements set ends_at = now() - interval '1 minute' where id = '${id}'`);
  await say({ audience: "owners" }); // forgets what this server remembers
  expect(!(await mine("adminA2")).length, "past its end");
  sql(`update platform_announcements set ends_at = null, created_at = now() - interval '91 days' where id = '${id}'`);
  await say({ audience: "owners" });
  expect(!(await mine("adminA2")).length, "no end date, but old");
});

await check("announcement withdrawn: off the dashboards and out of the bells, also when it is still being sent; twice is once; super admins looking around never count as readers", async () => {
  const id = await sent(await say());
  const seen = ok(await via(tokenFor(u("super")), "POST", `/admin/impersonate/${u("adminA")}`), "View as").session.access_token;
  const look = await via(seen, "GET", "/platform-announcements");
  expect(look.status === 200, "View as reads");
  const r = await via(seen, "POST", `/platform-announcements/${id}/seen`, { dismissed: true });
  expect(r.json.recorded === false && n(`select count(seen_at) from platform_announcement_people`) === 0 && (await mine("adminA")).length === 1, "View as put it away: " + show(r));
  await call("POST", `/platform-announcements/${id}/seen`, "adminA", {});
  await Promise.all([1, 2].map(async () => ok(await call("POST", `${LIST}/${id}/withdraw`, "super", {}), "withdraw")));
  expect(!told(id).length && !(await mine("adminA")).length, "still there: " + told(id));
  expect(n(`select count(*) from platform_audit_log where action = 'platform_announcement.withdrawn'`) === 1, "logged once");
  expect(ok(await call("GET", LIST, "super"), "list").announcements[0].state === "withdrawn", "state");
  expect((await call("POST", `${LIST}/${crypto.randomUUID()}/withdraw`, "super", {})).status === 404 && (await call("POST", `${LIST}/x/withdraw`, "super", {})).status === 404, "unknown one");
  // Not sent yet when it is withdrawn: nobody is told afterwards.
  sql(`update platform_announcements set sent_at = null, sending_at = null; delete from platform_announcement_people`);
  await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
  expect(!told(id).length, "told after it was withdrawn");
});

await check("announcements before their SQL is run: admins' dashboards work as before, the console says which file to run", async () => {
  const gone = (m, p) => (/^\/(platform_announcement|rpc\/sq_announcement)/.test(p) ? { status: 404, body: { code: "PGRST205", message: "Could not find the table", details: null, hint: null } } : false);
  gw.failRest = gone;
  try {
    await say(); // forgets what this server remembers
    expect((await mine("adminA")).length === 0, "an admin's dashboard");
    for (const r of [await call("GET", LIST, "super"), await say()]) expect(r.status === 503 && r.json.code === "setup_missing" && /platform-controls\.sql/.test(r.json.error), show(r));
    expect((await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } })).status === 200, "scheduled work");
  } finally { gw.failRest = null; }
});

// ── C. Health ───────────────────────────────────────────────────────────────
async function stripeEvent({ good = true } = {}) {
  const payload = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, object: "event", type: "customer.created", data: { object: { id: "cus_1", object: "customer" } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", good ? WHSEC : "other").update(`${ts}.${payload}`).digest("hex");
  return fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
}
let clock = 0;
const realNow = Date.now;
/** The page's own memory (20 seconds) put behind us. */
const health = async () => { clock += 21_000; Date.now = () => realNow() + clock; try { return Object.fromEntries(ok(await call("GET", "/super-admin/health", "super"), "health").items.map((i) => [i.id, i])); } finally { Date.now = realNow; } };
// The app writes its counts up to 5 seconds later: those of the checks before are let in, then cleared.
const logQuiet = async () => { await new Promise((r) => setTimeout(r, 5600)); sql(`delete from platform_health_log`); };
const note = (kind, name, ago, count = 1) => sql(`insert into platform_health_log (kind, name, hour, count, last_at) values ('${kind}', '${name}', date_trunc('hour', now() - interval '${ago}'), ${count}, now() - interval '${ago}')`);

await check("health: all well, then each thing going wrong says so; names only, no person or address anywhere", async () => {
  await logQuiet();
  process.env.STRIPE_SECRET_KEY = "sk_test_x"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  try {
    note("email_ok", "smtp", "1 hour"); note("job_ok", "reminders", "10 minutes"); note("stripe", "heard", "2 hours");
    let h = await health();
    for (const k of ["database", "sql", "email", "jobs", "storage", "stripe", "errors"]) expect(h[k].state === "ok", `${k}: ${JSON.stringify(h[k])}`);
    expect(h.backup.code === "elsewhere", "the backup isn't guessed at");
    note("email_failed", "ECONNECTION", "5 minutes", 3); note("job_failed", "reminders", "2 minutes"); note("job_ok", "digests", "30 hours"); note("stripe", "failed", "1 minute"); note("server_error", "GET /courses/:id", "3 hours", 60);
    h = await health();
    expect(h.email.state === "problem" && h.email.code === "failing" && h.email.params.failed === 3 && h.email.at, "email " + JSON.stringify(h.email));
    expect(h.jobs.state === "problem" && h.jobs.list.find((j) => j.name === "reminders").state === "problem" && h.jobs.list.find((j) => j.name === "digests").state === "attention", "jobs " + JSON.stringify(h.jobs));
    expect(h.stripe.state === "problem" && h.errors.state === "problem" && h.errors.list[0].name === "GET /courses/:id" && h.errors.list[0].day === 60, JSON.stringify([h.stripe, h.errors]));
    sql(`delete from platform_health_log; delete from storage.buckets where id = 'course-resources'`);
    note("email_failed", "EAUTH 535", "5 minutes");
    h = await health();
    expect(h.email.code === "login" && h.storage.code === "missing" && h.storage.list[0].name === "course-resources", JSON.stringify([h.email, h.storage]));
    expect(h.stripe.state === "unknown" && !/@|x\.test/.test(JSON.stringify(h)), "stripe / addresses: " + JSON.stringify(h));
  } finally { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; }
});

await check("health is told by the app itself: e-mails sent, a webhook heard or refused, a failed route by its pattern, scheduled work; kept 30 days", async () => {
  await logQuiet();
  ctx.allow500();
  process.env.STRIPE_SECRET_KEY = "sk_test_x"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  try {
    note("email_ok", "smtp", "31 days"); note("job_ok", "older", "29 days");
    ok(await call("POST", `${ADVANCED}/test-email`, "super", { to: "who@x.test" }), "test e-mail");
    await stripeEvent(); await stripeEvent({ good: false });
    gw.failRest = (m, p) => (m === "GET" && p.startsWith("/quizzes") ? { status: 500, body: { code: "XX000", message: "s1@x.test broke", details: null, hint: null } } : false);
    try { expect((await call("GET", "/quizzes/qz", "s1")).status === 500, "a broken route"); } finally { gw.failRest = null; }
    sql(`delete from scheduled_job_runs`);
    await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
    const has = (k, nm) => n(`select count(*) from platform_health_log where kind = '${k}' and name = '${nm}' and count = 1`) === 1;
    await until(() => has("email_ok", "smtp") && has("stripe", "heard") && has("stripe", "refused") && has("server_error", "GET /quizzes/:id"), "the log: " + one(`select string_agg(kind || ':' || name, ', ') from platform_health_log`), 9000);
    expect(!/@|x\.test/.test(one(`select string_agg(kind || ':' || name, ', ') from platform_health_log`)), "an address in the log");
    expect(n(`select count(*) from platform_health_log where hour < now() - interval '30 days'`) === 0 && has("job_ok", "older"), "kept too long, or not long enough");
  } finally { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; }
});

await check("health while the database is down, and before SQL files are run: the page answers, and says so", async () => {
  gw.failRest = (m, p) => (/^\/(profiles|platform_supervisor|school_memberships)/.test(p) || p === "/" ? false : { status: 500, body: { code: "XX000", message: "down", details: null, hint: null } });
  try {
    const h = await health();
    expect(h.database.state === "problem" && h.sql.state !== "problem" && h.email.state === "unknown" && h.errors.state === "unknown", JSON.stringify(h));
  } finally { gw.failRest = null; }
  clock += 11 * 60_000; // "all there" is remembered for 10 minutes
  gw.failRest = (m, p) => (p === "/" ? { status: 200, body: { definitions: { profiles: { properties: { id: {} } } }, paths: {} } } : false);
  try {
    const h = await health();
    expect(h.sql.code === "missing" && h.sql.list.some((x) => x.name === "platform-controls.sql") && h.sql.params.count > 50, JSON.stringify(h.sql).slice(0, 300));
  } finally { gw.failRest = null; }
  // Opened by ten people at once: one look, not ten.
  let asked = 0;
  gw.failRest = (m, p) => { if (p.startsWith("/rpc/sq_health_summary")) asked++; return false; };
  clock += 21_000; Date.now = () => realNow() + clock;
  try { await Promise.all(Array.from({ length: 10 }, () => call("GET", "/super-admin/health", "super"))); } finally { Date.now = realNow; gw.failRest = null; }
  expect(asked === 1, `the log was read ${asked} times`);
});

await check("converting a PDF: read on its own thread, so a hostile file of a few kilobytes doesn't stop the server for every school", async () => {
  const zlib = await import("node:zlib");
  // `pages` pages that all show the same packed text.
  const pdf = (pages, words) => {
    const z = zlib.deflateSync(Buffer.from("BT /F1 12 Tf 20 100 Td " + "(readable words) Tj 0 1 Td ".repeat(words) + "ET"), { level: 9 });
    const o = ["1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n", `2 0 obj<</Type/Pages/Kids[${Array.from({ length: pages }, (_, i) => `${10 + i} 0 R`).join(" ")}]/Count ${pages}>>endobj\n`];
    for (let i = 0; i < pages; i++) o.push(`${10 + i} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n`);
    o.push("5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n");
    return Buffer.concat([Buffer.from("%PDF-1.4\n" + o.join("") + `4 0 obj<</Filter/FlateDecode/Length ${z.length}>>stream\n`), z, Buffer.from("\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF")]);
  };
  const form = (buf) => { const f = new FormData(); f.append("file", new Blob([buf], { type: "application/pdf" }), "a.pdf"); return f; };
  const good = await call("POST", "/convert/pdf-to-docx", "tA", form(pdf(2, 5)));
  expect(good.status === 200 && good.text.startsWith("PK"), `an ordinary PDF: ${good.status} ${good.text.slice(0, 100)}`);
  expect((await call("POST", "/convert/pdf-to-docx", "s1", form(pdf(1, 1)))).status === 403, "a student converted one");
  const bad = pdf(400, 20_000);
  expect(bad.length < 100_000, `${bad.length} bytes`);
  process.env.PDF_CONVERT_MAX_MS = "3000";
  try {
    let longest = 0, last = Date.now();
    const tick = setInterval(() => { longest = Math.max(longest, Date.now() - last); last = Date.now(); }, 20);
    const all = await Promise.all(Array.from({ length: 4 }, () => call("POST", "/convert/pdf-to-docx", "tA", form(bad))));
    longest = Math.max(longest, Date.now() - last);
    clearInterval(tick);
    expect(longest < 1500, `the server answered nobody for ${longest} ms`);
    expect(all.every((r) => (r.status === 400 && r.json?.code === "pdf_too_big") || (r.status === 503 && r.json?.code === "pdf_busy")), all.map((r) => `${r.status} ${r.json?.code}`).join());
  } finally { delete process.env.PDF_CONVERT_MAX_MS; }
  await new Promise((r) => setTimeout(r, 300));
  expect((await call("POST", "/convert/pdf-to-docx", "tA", form(pdf(1, 5)))).status === 200, "the next one is converted");
  // A thread that can't be started (no memory left) gives its place back.
  ctx.allow500();
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const threads = createRequire(import.meta.url)("node:worker_threads"), real = threads.Worker;
  threads.Worker = class { constructor() { throw new Error("no thread"); } }; syncBuiltinESMExports();
  try { for (let i = 0; i < 3; i++) await call("POST", "/convert/pdf-to-docx", "tA", form(pdf(1, 5))); } finally { threads.Worker = real; syncBuiltinESMExports(); }
  await new Promise((r) => setTimeout(r, 50));
  const after = await call("POST", "/convert/pdf-to-docx", "tA", form(pdf(1, 5)));
  expect(after.status === 200, `after threads that didn't start: ${after.status} ${after.text.slice(0, 120)}`);
  const broken = await call("POST", "/convert/pdf-to-docx", "tA", form(Buffer.from("%PDF-1.4 nothing here")));
  expect(broken.status === 400 && broken.json?.code === "pdf_unreadable", `a broken one: ${broken.status} ${broken.text.slice(0, 150)}`);
});

await check("one address sending without end is stopped before its bodies are read", async () => {
  const send = () => fetch(`${base}/bulk-import/prior-grades`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.77.1.1" }, body: "{not json" }).then(async (r) => { await r.arrayBuffer(); return r.status; });
  const seen = {};
  for (let i = 0; i < 3200; i += 100) for (const st of await Promise.all(Array.from({ length: 100 }, send))) seen[st] = (seen[st] ?? 0) + 1;
  expect(seen[429] >= 150, `3,200 requests of one minute: ${JSON.stringify(seen)}`);
});

await check("the school's daily limit on AI questions holds for questions sent together", async () => {
  let asked = 0;
  const stub = http.createServer((req, res) => { asked++; req.resume(); setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })); }, 500); }).listen(aiPort);
  await new Promise((r) => stub.once("listening", r)); aiPort = stub.address().port;
  const keep = { k: process.env.ANTHROPIC_API_KEY, b: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "test"; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${stub.address().port}`;
  const all = (who) => Promise.all(who.map((w) => call("POST", "/agent/chat", w, { message: "a" })));
  try {
    sql(`delete from usage_events; insert into usage_events (school_id, event_type) select '${u("sA")}', 'ai_chat' from generate_series(1, 398)`); // the limit is 400
    const rs = await all(["adminA", "adminA2", "tA", "tA2", "mAdm", "mTeach"]);
    expect(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
    expect(asked === 2 && rs.filter((r) => r.json.limited).length === 4, `${asked} questions went to the model, 2 were left`);
    await sleep(200);
    // A place is given back once the question is counted, and one the model failed on is free again.
    sql(`delete from usage_events where id in (select id from usage_events limit 1)`);
    asked = 0; await all(["adminA", "adminA2"]);
    expect(asked === 1, `${asked} went through, 1 was left`);
  } finally { stub.close(); for (const [k, v] of [["ANTHROPIC_API_KEY", keep.k], ["ANTHROPIC_BASE_URL", keep.b]]) v === undefined ? delete process.env[k] : (process.env[k] = v); }
});

const failed = ctx.finish();
process.exit(failed ? 1 : 0);
