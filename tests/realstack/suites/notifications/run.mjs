// Notifications suite: every in-app notification and notification e-mail
// (lib/notifications.ts deliver(), the bell's routes, the scheduled jobs):
// exact recipients, their language, the school's name and a link that opens
// in that school, preferences, nobody outside the school (or who left it),
// and no duplicates when the same event fires twice.
//
// Cast (plus seed-core's Alpha/Beta people):
//   mAdm   admin at Alpha AND Beta, working in Beta right now
//   mT     teacher at Alpha, working in Beta (student there) right now
//   sMul   student at Alpha (enrolled in Biology) and Beta, working in Beta
//   sGone  enrolled in Biology but no longer a member of Alpha (left; Beta only)
//   pG     parent of sGone (Beta)
//   pX     parent at Alpha of sB1, a child at Beta only
//   sup    platform supervisor with only the default permission
//   orph   an account with a role (student) but no school
//   super  super admin
//
//   node suites/notifications/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROUTER = fs.readFileSync(path.join(HERE, "../../../../artifacts/solomonquest/src/Router.tsx"), "utf8");
// Every in-app path the web app has (wouter patterns), to check deep links against.
const ROUTES = [...ROUTER.matchAll(/path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== "/:slug" && p !== "/:slug/apply");
const ROUTE_RES = ROUTES.map((p) => new RegExp("^" + p.replace(/:[a-zA-Z]+/g, "[^/?#]+") + "(?:[?#].*)?$"));

function seedObject() {
  const S = coreSeed();
  S.schools[0].logo_url = "https://cdn.test/alpha.png";
  S.profiles.push(
    { id: "mAdm", role: "admin", school_id: "sB", first_name: "Mia", last_name: "TwoSchools", email: "madm@x.test" },
    { id: "mT", role: "student", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mt@x.test" },
    { id: "sMul", role: "student", school_id: "sB", first_name: "Sol", last_name: "Multi", email: "smul@x.test", locale: "es" },
    { id: "sGone", role: "student", school_id: "sB", first_name: "Gil", last_name: "Gone", email: "sgone@x.test" },
    { id: "pG", role: "parent", school_id: "sB", first_name: "Gia", last_name: "GoneParent", email: "pg@x.test" },
    { id: "pX", role: "parent", school_id: "sA", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "student", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "newT", role: "student", school_id: null, first_name: "Nia", last_name: "NewTeacher", email: "newt@x.test" },
    { id: "newS", role: "student", school_id: null, first_name: "Ned", last_name: "NewStudent", email: "news@x.test" },
    // Asks for a school; the profile has no e-mail (only the sign-in has: reqNoMail@seed.test).
    { id: "reqNoMail", role: null, school_id: null, first_name: "Rae", last_name: "Requester", email: null },
    { id: "reqNo", role: null, school_id: null, first_name: "Ron", last_name: "Refused", email: "reqno@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "stB", role: "staff", school_id: "sB", first_name: "Bea", last_name: "BetaStaff", email: "stb@x.test" },
  );
  S.course_enrollments.push(
    { course_id: "cA", student_id: "sMul", status: "active" },
    { course_id: "cA", student_id: "sGone", status: "active" },
  );
  S.parent_student_links.push({ id: "lG", parent_id: "pG", student_id: "sGone" }, { id: "lX", parent_id: "pX", student_id: "sB1" });
  return S;
}

const ctx = await makeCtx({
  name: "notifications",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values
               ('${q("mAdm")}', '${q("sA")}', 'admin'),
               ('${q("mT")}', '${q("sA")}', 'teacher'),
               ('${q("sMul")}', '${q("sA")}', 'student')
             on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array['schools.toggle_active']) on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, sql, A, emails } = ctx;
// An alias used for the first time here (a row the check inserts) gets a fresh uuid.
const u = (a) => A.toU.get(a) ?? alias(a);
const al = (id) => A.toA.get(id) ?? id;
const one = (q) => sql(q).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A stored link without its `school=` parameter, and that parameter (lib/notificationSchool.ts). */
function splitLink(link) {
  if (!link) return { path: link, school: null };
  const u = new URL(link, "https://app.test");
  const school = u.searchParams.get("school");
  u.searchParams.delete("school");
  return { path: u.pathname + (u.searchParams.toString() ? `?${u.searchParams}` : "") + u.hash, school: school ? al(school) : null };
}

/** Notification rows as [{user, type, title, body, link, linkSchool, school, read, meta}] (aliases; link without ?school=). */
function rows(where = "true") {
  const out = one(`select coalesce(json_agg(x order by x.created_at, x.id), '[]') from (select id, user_id, type, title, body, link, school_id, is_read, metadata, created_at from notifications where ${where}) x`);
  return JSON.parse(out || "[]").map((r) => {
    const { path, school } = splitLink(r.link);
    return { id: r.id, user: al(r.user_id), type: r.type, title: r.title ?? "", body: r.body ?? "", link: path, linkSchool: school, school: r.school_id ? al(r.school_id) : null, read: r.is_read, meta: r.metadata };
  });
}

/** A row about a school names it three ways: the column, metadata.schoolId and its link's ?school=. */
function schoolNamedEverywhere() {
  for (const r of rows("school_id is not null")) {
    expect(al(r.meta?.schoolId ?? "") === r.school, `${r.type} to ${r.user}: metadata.schoolId ${r.meta?.schoolId} vs ${r.school}`);
    if (r.link) expect(r.linkSchool === r.school, `${r.type} to ${r.user}: link opens ${r.linkSchool}, not ${r.school}`);
  }
}
const rowsOfType = (type) => rows(`type = '${type}'`);
const usersOf = (list) => [...new Set(list.map((r) => r.user))].sort();
const mailsTo = (addr) => emails.filter((m) => String(m.to).toLowerCase() === addr.toLowerCase());
const sameSet = (got, want, what) => {
  const g = [...got].sort().join(","), w = [...want].sort().join(",");
  expect(g === w, `${what}: got [${g}] want [${w}]`);
};

/** Waits until fn() is truthy (background delivery lands after the response). */
async function until(fn, what, ms = 4000) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}
/** Lets background work finish, then the state is final. */
const quiet = () => sleep(700);

/** Every notification link opens a real page of the web app. */
function linksAreRealPages() {
  for (const r of rows()) {
    if (!r.link) continue;
    expect(ROUTE_RES.some((re) => re.test(r.link)), `notification "${r.type}" links to ${r.link}, which is no page of the app`);
  }
}

/**
 * Nobody hears about a school they don't belong to: a row about school X goes
 * to a member of X, or a parent of a student of X.
 */
function noCrossSchoolRows() {
  const bad = one(`select coalesce(string_agg(n.type || ' -> ' || n.user_id::text, ', '), '') from notifications n
    where n.school_id is not null
      and not exists (select 1 from profiles p where p.id = n.user_id and p.school_id = n.school_id and p.role not in ('super_admin','platform_supervisor'))
      and not exists (select 1 from school_memberships m where m.user_id = n.user_id and m.school_id = n.school_id)
      and not exists (select 1 from parent_student_links l
                       where l.parent_id = n.user_id
                         and (exists (select 1 from school_memberships m2 where m2.user_id = l.student_id and m2.school_id = n.school_id)
                              or exists (select 1 from profiles p2 where p2.id = l.student_id and p2.school_id = n.school_id)))`);
  expect(!one(`select 1 where '${bad.replace(/'/g, "")}' <> ''`), `rows to people outside the school: ${bad.replace(/[0-9a-f-]{36}/g, (m) => al(m))}`);
}

const setPrefs = (user, prefs) => sql(`update profiles set notification_prefs = '${JSON.stringify(prefs)}'::jsonb where id = '${u(user)}'`);
const cron = () => call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": process.env.CRON_SECRET });

// ── course content ──────────────────────────────────────────────────────────

await check("school resource: exactly the audience chosen is told, in the app and by e-mail, with a link that opens it; not the person who added it, not another school", async () => {
  setPrefs("s2", { resources: false });
  const people = {
    all: ["mAdm", "tA", "tA2", "mT", "s1", "s3", "sDrop", "sMul", "stA", "p1", "p2", "pX"],
    teachers: ["mT", "tA", "tA2"],
    students: ["s1", "s3", "sDrop", "sMul"],
    admin: ["mAdm"],
  };
  for (const [visibility, who] of Object.entries(people)) {
    sql("delete from notifications");
    emails.length = 0;
    const r = ok(await call("POST", "/school-resources", "adminA", { title: `Handbook ${visibility}`, file_url: "https://example.org/h.pdf", file_type: "link", category: "General", visibility }), visibility, 201);
    expect(r.uploaded_by === "Ada Admin", `uploaded_by is ${r.uploaded_by}, not a name`);
    await until(() => rowsOfType("resource_published").length >= who.length && emails.length >= who.length, `the notices of ${visibility}`);
    await quiet();
    const got = rowsOfType("resource_published");
    sameSet(got.map((x) => x.user), who, `told of "${visibility}"`);
    sameSet(emails.map((m) => String(m.to).toLowerCase()), who.map((w) => one(`select lower(email) from profiles where id = '${u(w)}'`)), `e-mailed of "${visibility}"`);
    for (const x of got) {
      expect(x.link === `/resources?open=${r.id}` && x.school === "sA", `${x.user}: ${x.link} ${x.school}`);
      expect(x.body.includes(`Handbook ${visibility}`), `${x.user}: ${x.body}`);
    }
    // Whoever is told finds it on the page the link opens (sent as the school the link names).
    for (const w of who) {
      if (one(`select school_id = '${u("sA")}' from profiles where id = '${u(w)}'`) !== "t") continue;
      const list = ok(await call("GET", "/school-resources", w), `${w}'s list`);
      expect(list.some((x) => x.title === `Handbook ${visibility}`), `${w} was told of "${visibility}" and can't see it`);
    }
    for (const w of ["s1", "tA", "stA", "p1", "adminB", "sB1"].filter((w) => !who.includes(w))) {
      const list = await call("GET", "/school-resources", w);
      expect(!list.text.includes(`Handbook ${visibility}`), `${w} was not chosen for "${visibility}" and sees it`);
    }
  }
  if (rowsOfType("resource_published").length) noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("school resource: nobody is told by a refused request, or when the role's Resources switch is off; staff take down only their own", async () => {
  for (const w of ["tA", "s1", "p1", "adminB", "orph"]) await call("POST", "/school-resources", w, { title: "QX refused", file_url: "https://example.org/x", file_type: "link", visibility: "all", school_id: u("sA") });
  ok(await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "student", feature: "resources", enabled: false }), "off for students");
  const r = ok(await call("POST", "/school-resources", "adminA", { title: "Rules", file_url: "https://example.org/r", file_type: "link", visibility: "all" }), "add", 201);
  await until(() => rowsOfType("resource_published").some((x) => x.user === "tA"), "the teachers' notice");
  await quiet();
  const told = rowsOfType("resource_published").filter((x) => x.school === "sA").map((x) => x.user);
  expect(!told.some((x) => ["s1", "s2", "s3", "sDrop", "sMul"].includes(x)), `students without Resources were told: ${told}`);
  expect(!rows("true").some((x) => /QX refused/.test(x.body) && x.school === "sA"), "a refused request told people of Alpha");
  await call("DELETE", `/school-resources/${r.id}`, "stA");
  expect(one(`select count(*) from school_resources where id = '${r.id}'`) === "1", "staff deleted an admin's resource");
  const own = ok(await call("POST", "/school-resources", "stA", { title: "From staff", file_url: "https://example.org/s", file_type: "link", visibility: "all" }), "staff add", 201);
  ok(await call("DELETE", `/school-resources/${own.id}`, "stA"), "staff take down their own", 204);
});

await check("resource published: enrolled members only, their preferences, language, school and link, once", async () => {
  setPrefs("s2", { resources: false });
  const r = ok(await call("POST", "/courses/cA/resources", "tA", { title: "Cell diagram", resourceType: "link", externalUrl: "https://example.org/cells.pdf", isPublished: true }), "publish");
  // Matched by link: the old code wrote these rows without a type.
  const resourceRows = () => rows(`link like '/dashboard/student/courses/${u("cA")}%' and title like '%Biology%'`);
  await until(() => resourceRows().length && mailsTo("s1@x.test").length, "the resource notice");
  await quiet();
  // s2 switched resources off; sGone left Alpha; sDrop was dropped; sMul (active elsewhere) is still a student here.
  sameSet(usersOf(resourceRows()), ["s1", "sMul"], "in-app recipients");
  sameSet([...new Set(emails.map((m) => m.to))], ["s1@x.test", "smul@x.test"], "e-mail recipients");
  const s1 = resourceRows().find((x) => x.user === "s1");
  expect(s1.type === "resource_published" && s1.school === "sA", `row type/school ${s1.type} ${s1.school}`);
  expect(s1.link === `/dashboard/student/courses/${u("cA")}?tab=resources`, `row link ${s1.link}`);
  expect(/Biology/.test(s1.title) && /Nouvelle|nouvelle|Nouveau|nouveau/.test(s1.title), `French title: ${s1.title}`);
  const mail = mailsTo("s1@x.test")[0];
  expect(/Alpha/.test(mail.subject), `subject names the school: ${mail.subject}`);
  expect(mail.html.includes('lang="fr"'), "e-mail in s1's language");
  expect(mail.html.includes(`https://app.test/dashboard/student/courses/${u("cA")}?tab=resources&amp;school=${u("sA")}`) || mail.html.includes(`https://app.test/dashboard/student/courses/${u("cA")}?tab=resources&school=${u("sA")}`), "link opens the course's resources in Alpha");
  expect(mail.html.includes("https://app.test/settings/notifications"), "link to notification settings");
  expect(mail.html.includes("https://cdn.test/alpha.png"), "school logo");
  // Unpublish and publish again, and publish from two tabs at once: no second notice.
  ok(await call("PATCH", `/courses/cA/resources/${r.id}`, "tA", { isPublished: false }), "unpublish");
  await Promise.all([1, 2].map(() => call("PATCH", `/courses/cA/resources/${r.id}`, "tA", { isPublished: true })));
  await quiet();
  expect(resourceRows().filter((x) => x.user === "s1").length === 1, "s1 was notified again on republish");
  expect(mailsTo("s1@x.test").length === 1, `s1 got ${mailsTo("s1@x.test").length} e-mails`);
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("a program past its finish date: the school's admins are told once per step, in their language, one notice for all its programs; moving the date, closing or a closed school stops it; after closing they are asked for the next dates, then left alone", async () => {
  const id = (n) => `00000000-0000-4000-b000-00000000050${n}`;
  const at = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  sql(`insert into programs (id, school_id, name, is_active, start_date, end_date) values
    ('${id(1)}', '${u("sA")}', 'Ended One', true, '${at(-90)}', '${at(-3)}'), ('${id(2)}', '${u("sA")}', 'Ended Two', true, '${at(-90)}', '${at(-3)}'),
    ('${id(3)}', '${u("sA")}', 'Running', true, '${at(-90)}', '${at(3)}'), ('${id(4)}', '${u("sA")}', 'Last Day', true, '${at(-90)}', '${at(0)}'),
    ('${id(5)}', '${u("sA")}', 'Long Ago', true, '${at(-400)}', '${at(-200)}'), ('${id(6)}', '${u("sB")}', 'Beta Ended', true, '${at(-90)}', '${at(-3)}')`);
  sql(`insert into programs (id, school_id, name, is_active) values ('${id(7)}', '${u("sA")}', 'Undated', true)`);
  const admins = (school) => one(`select string_agg(distinct x::text, ',') from (select id x from profiles where school_id = '${u(school)}' and role = 'admin' union select user_id from school_memberships where school_id = '${u(school)}' and role = 'admin') q`).split(",").map(al);
  const run = async () => { await Promise.all([cron(), cron()]); await quiet(); };
  const told = (kind, school = "sA") => rowsOfType(`program_${kind}`).filter((r) => r.school === school);
  await run(); await run();
  sameSet(told("finished").map((r) => r.user), admins("sA"), "Alpha's admins, once each");
  sameSet(told("finished", "sB").map((r) => r.user), admins("sB"), "Beta's admins, once each");
  const first = one(`select title || ' # ' || body from notifications where type = 'program_finished' and school_id = '${u("sA")}' limit 1`);
  expect(/Ended One/.test(first) && /Ended Two/.test(first) && !/Running|Last Day|Long Ago|Undated|Beta/.test(first), `the notice: ${first}`);
  expect(sql(`select count(*) from programs where is_active = false`).trim() === "0", "something closed a program by itself");
  // Next step, a week after the finish: only what is still open and past its date.
  ok(await call("PATCH", `/programs/${id(1)}`, "adminA", { endDate: at(20) }), "postponed");
  const n = told("finished").length;
  sql(`update programs set start_date = '${at(-90)}', end_date = end_date where id = '${id(2)}'`);
  ok(await call("PATCH", `/programs/${id(2)}`, "adminA", { isActive: false }), "close");
  expect(one(`select (closed_at > now() - interval '1 minute')::text from programs where id = '${id(2)}'`) === "true", "closing isn't dated");
  await run();
  expect(told("finished").length === n && told("next_dates").length === 0, "told again right after closing or postponing");
  // A week after closing: the next season's dates.
  sql(`update programs set closed_at = now() - interval '8 days' where id = '${id(2)}'`);
  await run(); await run();
  sameSet(told("next_dates").map((r) => r.user), admins("sA"), "asked for the next dates, once each");
  sql(`update programs set closed_at = now() - interval '90 days' where id = '${id(2)}'`);
  await run();
  expect(told("next_dates").length === admins("sA").length, "still asked long after closing");
  // New dates and open again: nothing more, and the close date is gone.
  ok(await call("PATCH", `/programs/${id(2)}`, "adminA", { startDate: at(30), endDate: at(200), isActive: true }), "next season");
  expect(one(`select (closed_at is null)::text from programs where id = '${id(2)}'`) === "true", "reopened but still dated as closed");
  // A suspended school hears nothing.
  sql(`update schools set is_active = false where id = '${u("sB")}'`);
  sql(`update programs set end_date = '${at(-9)}' where id = '${id(6)}'`);
  const b = told("finished", "sB").length;
  await run();
  expect(told("finished", "sB").length === b, "a suspended school was reminded");
  sql(`update schools set is_active = true where id = '${u("sB")}'`);
  // A deleted program is never mentioned.
  sql(`update programs set end_date = '${at(-9)}', deleted_at = now(), purge_after = now() + interval '9 days' where id = '${id(1)}'`);
  await run();
  expect(told("finished").length === n, "a deleted program was mentioned");
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("course announcement: enrolled members (and their parents while the child is a member), never ex-members", async () => {
  ok(await call("POST", "/announcements", "tA", { title: "Field trip", content: "Bring boots", courseId: "cA" }), "post");
  await until(() => rowsOfType("announcement").length, "announcement rows");
  await quiet();
  sameSet(usersOf(rowsOfType("announcement")), ["s1", "s2", "sMul", "p1"], "recipients");
  expect(!rowsOfType("announcement").some((r) => r.school !== "sA"), "rows carry Alpha");
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("a long announcement: the notification and its e-mail carry the start, the bell opens all of its words", async () => {
  const long = `${"Bring boots and a coat. ".repeat(30)}THE-LAST-WORD`;
  ok(await call("POST", "/announcements", "tA", { title: "Long trip", content: long, courseId: "cA" }), "post");
  await until(() => rowsOfType("announcement").length, "announcement rows");
  await quiet();
  const n = ok(await call("GET", "/notifications?limit=20&messages=0", "s1"), "list").find((x) => x.type === "announcement");
  expect(n.body === long, `opened: ${String(n.body).slice(-60)}`);
  expect(/Long trip/.test(n.title) && !n.message.includes("THE-LAST-WORD") && n.message.length < 400, `listed: ${n.message.length}`);
});

await check("school-wide announcement: every member by membership (also those working in another school), nobody else", async () => {
  ok(await call("POST", "/announcements", "adminA", { title: "Holiday", content: "Closed Friday" }), "post");
  await until(() => rowsOfType("announcement").length, "announcement rows");
  await quiet();
  // Alpha's members (profile or membership) + parents of its students; never Beta-only people, sGone,
  // the orphan, platform staff, or the author.
  sameSet(usersOf(rowsOfType("announcement")), ["tA", "tA2", "s1", "s2", "s3", "sDrop", "p1", "p2", "pX", "mAdm", "mT", "sMul", "stA"], "recipients");
  const mul = rowsOfType("announcement").find((r) => r.user === "sMul");
  expect(mul.school === "sA" && mul.link === "/dashboard/student", `sMul's row: ${JSON.stringify(mul)}`);
  expect(/Holiday|Vacaciones|Festivo|Feriado/.test(mul.title), mul.title);
  const madm = rowsOfType("announcement").find((r) => r.user === "mAdm");
  expect(madm.link === "/dashboard/admin", `admin's link ${madm.link}`);
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("grade: student and parents once when the same mark is saved twice at once; preferences respected", async () => {
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asg1")}', '${u("cA")}', 'Essay', 10, true);
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("sub1")}', '${u("asg1")}', '${u("s1")}', 'submitted', 'x', now());
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("sub2")}', '${u("asg1")}', '${u("s2")}', 'submitted', 'x', now())`);
  setPrefs("s2", { grades: false });
  const rs = await Promise.all([1, 2].map(() => call("PATCH", "/submissions/sub1/grade", "tA", { grade: 8 })));
  for (const r of rs) expect(r.status === 200, `grade ${r.status} ${JSON.stringify(r.json)}`);
  ok(await call("PATCH", "/submissions/sub2/grade", "tA", { grade: 6 }), "grade s2");
  await until(() => rowsOfType("grade").length >= 2, "grade rows");
  await quiet();
  const g = rowsOfType("grade");
  sameSet(g.map((r) => r.user), ["s1", "p1"], "one row each for s1 and p1 (s2 switched grades off)");
  expect(g.find((r) => r.user === "p1").link === `/reports/students/${u("s1")}`, "parent opens the child's report");
  expect(g.find((r) => r.user === "p1").title.includes("Essay"), "title names the work");
  expect(mailsTo("s1@x.test").length === 1 && mailsTo("p1@x.test").length === 1, `e-mails: s1 ${mailsTo("s1@x.test").length}, p1 ${mailsTo("p1@x.test").length}`);
  expect(mailsTo("p1@x.test")[0].html.includes('lang="pt'), "p1 reads Portuguese");
  expect(mailsTo("s2@x.test").length === 0, "s2 opted out of grades");
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("grade at another school: a parent of a child elsewhere hears about it once they belong there, with that school's name", async () => {
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asgB0")}', '${u("cB")}', 'First', 10, true);
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("subB0")}', '${u("asgB0")}', '${u("sB1")}', 'submitted', 'x', now())`);
  ok(await call("PATCH", "/submissions/subB0/grade", "tB", { grade: 9 }), "grade");
  await until(() => rowsOfType("grade").length >= 1, "the student's row");
  await quiet();
  sameSet(rowsOfType("grade").map((r) => r.user), ["sB1"], "a link alone (owner's decision, 2026-12-26)");
  expect(mailsTo("px@x.test").length === 0, "an e-mail to a parent who isn't in the school");
  sql(`delete from notifications; insert into school_memberships (user_id, school_id, role) values ('${u("pX")}', '${u("sB")}', 'parent') on conflict do nothing`);
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asgB")}', '${u("cB")}', 'Beta quiz', 10, true);
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("subB")}', '${u("asgB")}', '${u("sB1")}', 'submitted', 'x', now())`);
  ok(await call("PATCH", "/submissions/subB/grade", "tB", { grade: 9 }), "grade");
  await until(() => rowsOfType("grade").length >= 2, "grade rows");
  await quiet();
  sameSet(rowsOfType("grade").map((r) => r.user), ["sB1", "pX"], "recipients");
  expect(rowsOfType("grade").every((r) => r.school === "sB"), "rows carry Beta");
  const mail = mailsTo("px@x.test")[0];
  expect(mail && /Beta/.test(mail.subject), `pX's e-mail names Beta: ${mail?.subject}`);
});

// ── forum, chat, messages ───────────────────────────────────────────────────

await check("forum: people who left the course or the school hear nothing; new comments collapse into one", async () => {
  sql(`insert into forum_topics (id, school_id, course_id, title, content, posted_by) values ('${u("ft1")}', '${u("sA")}', '${u("cA")}', 'Lab safety', 'Rules', '${u("s1")}');
       insert into forum_comments (id, topic_id, content, posted_by) values ('${u("fcD")}', '${u("ft1")}', 'old', '${u("sDrop")}'), ('${u("fcG")}', '${u("ft1")}', 'old', '${u("sGone")}'), ('${u("fcM")}', '${u("ft1")}', 'old', '${u("sMul")}')`);
  for (const c of ["first", "second", "third"]) ok(await call("POST", "/forum/topics/ft1/comments", "s2", { content: c }), "comment");
  const forumRows = () => rows(`link like '/forum/topics/${u("ft1")}%'`);
  await until(() => forumRows().length >= 2, "comment rows");
  await quiet();
  // s1 (author) and sMul (an earlier commenter, still enrolled); not sDrop (dropped) nor sGone (left Alpha).
  sameSet(forumRows().map((r) => r.user), ["s1", "sMul"], "one row each");
  expect(mailsTo("s1@x.test").length === 1, `s1 e-mails: ${mailsTo("s1@x.test").length}`);
  expect(mailsTo("sd@x.test").length === 0 && mailsTo("sgone@x.test").length === 0, "e-mail to someone who left");
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("chat: one unread notification and one e-mail per channel until it is read", async () => {
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${u("ch1")}', '${u("sA")}', 'Biology chat', 'public', '${u("tA")}');
       insert into chat_channel_members (channel_id, user_id) values ('${u("ch1")}', '${u("tA")}'), ('${u("ch1")}', '${u("s1")}'), ('${u("ch1")}', '${u("s2")}')`);
  setPrefs("s1", { chat_email: true });
  setPrefs("s2", { in_app: false, chat_email: true });
  for (const c of ["one", "two", "three"]) ok(await call("POST", "/chat/channels/ch1/messages", "tA", { content: `msg ${c}` }), "send");
  await quiet();
  const s1 = rowsOfType("chat_message").filter((r) => r.user === "s1");
  expect(s1.length === 1 && !s1[0].read, `s1 rows: ${s1.length}`);
  expect(/three/.test(s1[0].body), `the row shows the latest message: ${s1[0].body}`);
  expect(rowsOfType("chat_message").every((r) => r.user !== "s2"), "s2 switched in-app off");
  expect(mailsTo("s1@x.test").length === 1, `s1 e-mails: ${mailsTo("s1@x.test").length}`);
  expect(mailsTo("s2@x.test").length === 1, `s2 (e-mail only) e-mails: ${mailsTo("s2@x.test").length}`);
  expect(s1[0].school === "sA", "row carries Alpha");
  // Reading the channel reads the notification; the next message notifies again.
  const rd = await call("POST", "/chat/channels/ch1/read", "s1");
  expect(rd.status < 300, `read ${rd.status}`);
  expect(rowsOfType("chat_message").filter((r) => r.user === "s1").every((r) => r.read), "reading the channel read the notification");
  ok(await call("POST", "/chat/channels/ch1/messages", "tA", { content: "msg four" }), "send");
  await quiet();
  expect(rowsOfType("chat_message").filter((r) => r.user === "s1" && !r.read).length === 1, "a new unread row after reading");
  expect(mailsTo("s1@x.test").length === 2, `s1 e-mails after reading: ${mailsTo("s1@x.test").length}`);
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("chat: a message in a group chat is e-mailed only to people who switched that on; the settings page says what the server does; one-to-one messages and mentions are e-mailed as before", async () => {
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${u("chG")}', '${u("sA")}', 'Everyone', 'public', '${u("tA")}'), ('${u("chP")}', '${u("sA")}', 'Direct', 'direct', '${u("tA")}');
       insert into chat_channel_members (channel_id, user_id) values ${["tA", "s1", "s2", "sMul", "p1", "mAdm"].map((x) => `('${u("chG")}', '${u(x)}')`).join(", ")}, ('${u("chP")}', '${u("tA")}'), ('${u("chP")}', '${u("s1")}')`);
  const prefsOf = async (who) => ok(await call("GET", "/users/me/notification-prefs", who), "prefs").notification_prefs;
  setPrefs("s1", {}); // never chose
  setPrefs("s2", { email: true, chat: true, forum: false }); // saved the page before the switch existed, chat on
  setPrefs("sMul", { chat_email: true, chat: true }); // switched it on; works in another school right now
  setPrefs("p1", { chat: false, chat_email: true }); // chat off altogether
  setPrefs("mAdm", { chat: true, chat_email: false });
  expect((await prefsOf("s1")).chat_email === false && (await prefsOf("s2")).chat_email === true && (await prefsOf("mAdm")).chat_email === false, "the page's default isn't the server's: " + JSON.stringify([await prefsOf("s1"), await prefsOf("s2")]));
  ok(await call("POST", "/chat/channels/chG/messages", "tA", { content: "to everyone" }), "send");
  await until(() => rowsOfType("chat_message").length >= 4, "the notices");
  await quiet();
  sameSet(rowsOfType("chat_message").map((r) => r.user), ["s1", "s2", "sMul", "mAdm"], "in-app, as before");
  sameSet(emails.map((m) => m.to), ["s2@x.test", "smul@x.test"], "e-mails about a group chat");
  // A page from before the switch sends everything it knows, chat on: nobody is switched on by that.
  ok(await call("PUT", "/users/me/notification-prefs", "s1", { in_app: true, email: true, chat: true, forum: true }), "an old page saves");
  expect((await prefsOf("s1")).chat_email === false, "an old page switched it on");
  ok(await call("PUT", "/users/me/notification-prefs", "s2", { chat: true, forum: true }), "an old page saves");
  expect((await prefsOf("s2")).chat_email === true, "a choice made earlier was lost");
  // One to one, and a mention in the forum: nothing changed for someone who never chose.
  setPrefs("s1", {});
  ok(await call("POST", "/chat/channels/chP/messages", "tA", { content: "just you" }), "direct");
  await until(() => mailsTo("s1@x.test").length === 1, "the e-mail about a direct message");
  ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Hello", body: "A message" }), "message");
  await until(() => mailsTo("s1@x.test").length === 2, "the e-mail about a message");
  // Switched on and off on the page.
  ok(await call("PUT", "/users/me/notification-prefs", "s1", { chat_email: true }), "on");
  sql(`delete from notifications`); emails.length = 0;
  sql(`update profiles set notification_prefs = '{"chat_email": false, "chat": true}' where id = '${u("s2")}'`);
  ok(await call("POST", "/chat/channels/chG/messages", "tA", { content: "again" }), "send");
  await until(() => mailsTo("s1@x.test").length === 1, "the e-mail asked for");
  await quiet();
  expect(mailsTo("s2@x.test").length === 0, "switched off, still e-mailed");
});

await check("a notice says by id whom it is about, for the day that account is deleted: a parent's child, who wrote, who handed in, who applied", async () => {
  const about = (type, who) => rows(`type = '${type}'`).filter((r) => r.user === who).map((r) => (r.meta?.about ?? []).map(al).join("+")).join(",");
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${u("chW")}', '${u("sA")}', 'Who', 'public', '${u("tA")}');
       insert into chat_channel_members (channel_id, user_id) values ('${u("chW")}', '${u("s1")}'), ('${u("chW")}', '${u("s2")}'), ('${u("chW")}', '${u("tA")}')`);
  ok(await call("POST", "/chat/channels/chW/messages", "s2", { content: "hi" }), "send");
  await until(() => about("chat_message", "s1"), "the notice");
  expect(about("chat_message", "s1") === "s2", "chat: " + about("chat_message", "s1"));
  // Another person writes before it is read: the one notice is about them now.
  ok(await call("POST", "/chat/channels/chW/messages", "tA", { content: "me too" }), "send");
  await until(() => about("chat_message", "s1") === "tA", "the notice about the last writer");
  ok(await call("POST", "/messages", "s2", { to_user_id: u("tA"), subject: "Hello", body: "A message" }), "message");
  await until(() => about("new_message", "tA") === "s2", "new_message: " + about("new_message", "tA"));
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asgW")}', '${u("cA")}', 'Who quiz', 10, true);
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("subW")}', '${u("asgW")}', '${u("s1")}', 'submitted', 'x', now())`);
  ok(await call("PATCH", "/submissions/subW/grade", "tA", { grade: 9 }), "grade");
  await until(() => rowsOfType("grade").length >= 2, "the parent's and the student's");
  expect(about("grade", "p1") === "s1" && about("grade", "s1") === "", `grade: parent [${about("grade", "p1")}], the student themself [${about("grade", "s1")}]`);
  // An announcement reaches a parent through a child, and isn't about the child.
  ok(await call("POST", "/announcements", "adminA", { title: "Snow", content: "Closed" }), "announcement");
  await until(() => rowsOfType("announcement").some((r) => r.user === "p1"), "the announcement");
  expect(about("announcement", "p1") === "", "an announcement would go with one child's account: " + about("announcement", "p1"));
});

await check("chat: a conversation both are reading doesn't send an e-mail for every message; ten sent at once make one", async () => {
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${u("chB")}', '${u("sA")}', 'Burst', 'public', '${u("tA")}'), ('${u("chL")}', '${u("sA")}', 'Live', 'public', '${u("tA")}');
       insert into chat_channel_members (channel_id, user_id) values ('${u("chB")}', '${u("tA")}'), ('${u("chB")}', '${u("s1")}'), ('${u("chL")}', '${u("tA")}'), ('${u("chL")}', '${u("s1")}')`);
  setPrefs("s1", { chat_email: true });
  await Promise.all(Array.from({ length: 10 }, (_, i) => call("POST", "/chat/channels/chB/messages", "tA", { content: `at once ${i}` })));
  await quiet();
  expect(rowsOfType("chat_message").filter((r) => r.user === "s1").length === 1, `ten at once made ${rowsOfType("chat_message").filter((r) => r.user === "s1").length} notices`);
  expect(mailsTo("s1@x.test").length === 1, `ten at once made ${mailsTo("s1@x.test").length} e-mails`);
  // s1 has the conversation open: the page marks it read after every message.
  for (let i = 0; i < 12; i++) {
    ok(await call("POST", "/chat/channels/chL/messages", "tA", { content: `live ${i}` }), "send");
    await until(() => Number(one(`select count(*) from notifications where user_id = '${u("s1")}' and body = 'live ${i}'`)) === 1, `notice ${i}`);
    ok(await call("POST", "/chat/channels/chL/read", "s1"), "read");
  }
  await quiet();
  const live = mailsTo("s1@x.test").length - 1;
  expect(live >= 1 && live <= 3, `12 messages read as they came made ${live} e-mails`);
});

await check("a notice that takes the newest message also opens it", async () => {
  ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "First", body: "one" }), "send");
  await until(() => rowsOfType("new_message").length === 1, "first notice");
  await quiet();
  const second = ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Second", body: "two" }), "send");
  await quiet();
  const [body, link] = one(`select body || '|' || link from notifications where user_id = '${u("s1")}' and type = 'new_message'`).split("|");
  expect(body === "Second" && link.includes(second.id), `the notice says "${body}" and opens ${link}, not ${second.id}`);
});

await check("forum: one member mentioning the same people over and over can't fill their mailboxes; the notices are still there", async () => {
  sql(`insert into forum_topics (id, school_id, title, content, posted_by) values ('${u("ftM")}', '${u("sA")}', 'Mentions', 'x', '${u("s2")}')`);
  for (let i = 0; i < 15; i++) ok(await call("POST", "/forum/topics/ftM/comments", "s2", { content: `look ${i}`, mentionedUserIds: [u("s1"), u("tA")] }), "comment");
  for (let i = 0; i < 8; i++) ok(await call("POST", "/forum/topics", "tA", { title: `T${i}`, content: "x", mentionedUserIds: [u("s1")] }), "topic");
  await quiet();
  const n = mailsTo("s1@x.test").length;
  expect(n >= 1 && n <= 6, `15 mentions by one member and 8 by another made ${n} e-mails to the same person`);
  expect(one(`select count(distinct link) from notifications where user_id = '${u("s1")}' and type = 'forum_mention'`) === "9", "a topic they were named in has no notice");
});

await check("announcement: size and types are checked before it is stored and copied to everybody", async () => {
  const before = one("select count(*) from announcements");
  for (const [what, b] of [["a 500,000 character text", { title: "Hi", content: "x".repeat(500_000) }], ["a 5,000 character title", { title: "x".repeat(5000) }], ["an object as text", { title: "Hi", content: { a: 1 } }], ["a list as title", { title: ["a"] }], ["a word as pinned", { title: "Hi", isPinned: "yes please" }]]) {
    const r = await call("POST", "/announcements", "adminA", b);
    expect(r.status === 400 && r.json?.code, `${what}: ${r.status} ${r.text.slice(0, 120)}`);
  }
  expect(one("select count(*) from announcements") === before, "something was stored");
  ok(await call("POST", "/announcements", "adminA", { title: "Fine", content: "x".repeat(9000), isPinned: true }), "a long one that fits");
  await quiet();
});

await check("internal message: counted once in the bell, read with the message, one e-mail per sender until read", async () => {
  const m = ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Homework", body: "Please see me" }), "send");
  await until(() => rowsOfType("new_message").length, "message notice");
  const c = ok(await call("GET", "/notifications/unread-count", "s1"), "count");
  expect(c.total === 1 && c.messages === 1 && c.notifications === 0, `one message counts once: ${JSON.stringify(c)}`);
  const bell = ok(await call("GET", "/notifications?limit=20&messages=0", "s1"), "bell list");
  expect(!bell.some((n) => n.type === "new_message"), "the bell's Notifications tab doesn't repeat Messages");
  const page = ok(await call("GET", "/notifications", "s1"), "page list");
  expect(page.some((n) => n.type === "new_message"), "the Notifications page still lists it");
  ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Re: Homework", body: "Also", parent_id: m.id }), "reply");
  // A new conversation from the same sender while unread: no new e-mail either (no inbox flooding).
  for (let i = 0; i < 3; i++) ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: `New topic ${i}`, body: "x" }), "new conversation");
  await quiet();
  expect(rowsOfType("new_message").filter((r) => r.user === "s1").length === 1, "one unread row per sender");
  expect(mailsTo("s1@x.test").length === 1, `e-mails: ${mailsTo("s1@x.test").length}`);
  // Another sender is a separate notice.
  ok(await call("POST", "/messages", "tA2", { to_user_id: u("s1"), subject: "Hello", body: "From another teacher" }), "other sender");
  await quiet();
  expect(rowsOfType("new_message").filter((r) => r.user === "s1").length === 2 && mailsTo("s1@x.test").length === 2, "another sender notifies");
  ok(await call("GET", `/messages/${m.id}`, "s1"), "open");
  const left = rowsOfType("new_message").filter((r) => !r.read).map((r) => r.body);
  expect(left.length === 1 && /Hello/.test(left[0]), `opening tA's message read tA's notification only: ${JSON.stringify(left)}`);
  linksAreRealPages();
  schoolNamedEverywhere();
});

// ── the bell's routes ───────────────────────────────────────────────────────

await check("bell routes: own rows only, the school each is from, mark read / all read, bad ids refused cleanly", async () => {
  sql(`insert into notifications (id, user_id, title, body, link, school_id, is_read) values
        ('${u("nA")}', '${u("sMul")}', 'From Alpha', 'b', '/dashboard/student', '${u("sA")}', false),
        ('${u("nB")}', '${u("sMul")}', 'From Beta', 'b', '/dashboard/student', '${u("sB")}', false),
        ('${u("nX")}', '${u("adminB")}', 'Not yours', 'b', null, '${u("sB")}', false)`);
  const list = ok(await call("GET", "/notifications", "sMul"), "list");
  sameSet(list.map((n) => n.id), ["nA", "nB"], "own rows");
  expect(list.find((n) => n.id === "nA").schoolName === "Alpha" && list.find((n) => n.id === "nB").schoolName === "Beta", `school names: ${JSON.stringify(list)}`);
  expect(ok(await call("GET", "/notifications/unread-count", "sMul"), "count").notifications === 2, "two unread");
  ok(await call("PUT", "/notifications/nA/read", "sMul"), "read one");
  // Someone else's id changes nothing.
  ok(await call("PUT", "/notifications/nX/read", "sMul"), "read another's");
  expect(one(`select is_read from notifications where id = '${u("nX")}'`) === "f", "marked another person's notification read");
  const bad = await call("PUT", "/notifications/not-a-uuid/read", "sMul");
  expect(bad.status === 404 && !/uuid|syntax/i.test(bad.text), `bad id: ${bad.status} ${bad.text}`);
  ok(await call("PUT", "/notifications/read-all", "sMul"), "read all");
  expect(ok(await call("GET", "/notifications/unread-count", "sMul"), "count").notifications === 0, "all read");
  for (const who of ["sup", "orph", "super"]) {
    const r = await call("GET", "/notifications", who);
    expect(r.status === 200 && Array.isArray(r.json) && r.json.length === 0, `${who}: ${r.status} ${r.text.slice(0, 120)}`);
  }
});

await check("preferences: known switches only, booleans only, saved ones kept", async () => {
  ok(await call("PUT", "/users/me/notification-prefs", "tA", { in_app: "no", attendance: false, platform: false, bogus: true }), "save");
  let p = ok(await call("GET", "/users/me/notification-prefs", "tA"), "read").notification_prefs;
  expect(p.attendance === false && p.platform === false, `attendance/platform saved: ${JSON.stringify(p)}`);
  expect(!("in_app" in p) && !("bogus" in p), `junk stored: ${JSON.stringify(p)}`);
  ok(await call("PUT", "/users/me/notification-prefs", "tA", { email: false }), "save again");
  p = ok(await call("GET", "/users/me/notification-prefs", "tA"), "read").notification_prefs;
  expect(p.attendance === false && p.email === false, `merged: ${JSON.stringify(p)}`);
});

// ── people and access ───────────────────────────────────────────────────────

await check("role changed / removed from a school: the person is told whatever their choices", async () => {
  setPrefs("tA2", { email: false, in_app: false, platform: false });
  ok(await call("PATCH", "/users/tA2/role", "adminA", { role: "staff" }), "change role");
  // mT teaches at Alpha while working in Beta: removing them keeps the account.
  const del = ok(await call("DELETE", "/users/mT", "adminA"), "remove");
  expect(del.removedFromSchoolOnly === true, JSON.stringify(del));
  await until(() => rowsOfType("role_changed").length && rowsOfType("removed_from_school").length, "notices");
  await quiet();
  const rc = rowsOfType("role_changed");
  sameSet(rc.map((r) => r.user), ["tA2"], "role notice");
  expect(rc[0].school === "sA" && /Alpha/.test(rc[0].title) && /Staff|staff/.test(rc[0].body), JSON.stringify(rc[0]));
  expect(mailsTo("tA2@x.test").length === 1, "security notice e-mailed even with e-mail off");
  const rm = rowsOfType("removed_from_school");
  sameSet(rm.map((r) => r.user), ["mT"], "removal notice");
  expect(rm[0].school === null && /Alpha/.test(rm[0].title), "removal row names Alpha but isn't tied to it");
  expect(mailsTo("mt@x.test").length === 1, "removal e-mailed");
  // Changing to the same role again says nothing.
  ok(await call("PATCH", "/users/tA2/role", "adminA", { role: "staff" }), "same role");
  await quiet();
  expect(rowsOfType("role_changed").length === 1, "a second notice for no change");
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("course handed to a teacher: the teacher is told (also one working in another school), once", async () => {
  ok(await call("PATCH", "/courses/cA2", "adminA", { teacherId: u("mT") }), "assign");
  ok(await call("PATCH", "/courses/cA2", "adminA", { teacherId: u("mT") }), "same again");
  const created = ok(await call("POST", "/courses", "adminA", { title: "Chemistry", teacherId: u("tA") }), "create with a teacher");
  await until(() => rowsOfType("course_assigned").length >= 2, "assignment notices");
  await quiet();
  const n = rowsOfType("course_assigned");
  sameSet(n.map((r) => r.user), ["mT", "tA"], "one notice each");
  const mt = n.find((r) => r.user === "mT");
  expect(mt.school === "sA" && /History/.test(mt.title) && mt.link === `/dashboard/teacher/courses/${u("cA2")}`, JSON.stringify(mt));
  expect(n.find((r) => r.user === "tA").link === `/dashboard/teacher/courses/${/^[0-9a-f-]{36}$/i.test(created.id) ? created.id : u(created.id)}`, "link to the new course");
  expect(mailsTo("mt@x.test").length === 1, "e-mailed once");
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("staff invitation accepted: the inviter hears once (even accepted twice at once); student invitations stay quiet", async () => {
  sql(`insert into invitations (id, school_id, email, role, token, status, invited_by, expires_at) values
        ('${u("invT")}', '${u("sA")}', 'newt@x.test', 'teacher', 'tok-teacher-1', 'pending', '${u("adminA")}', now() + interval '3 days'),
        ('${u("invS")}', '${u("sA")}', 'news@x.test', 'student', 'tok-student-1', 'pending', '${u("adminA")}', now() + interval '3 days')`);
  const rs = await Promise.all([1, 2].map(() => call("POST", "/invitations/accept/tok-teacher-1", "newT", {})));
  expect(rs.some((r) => r.status === 200), `accept: ${rs.map((r) => r.status)}`);
  ok(await call("POST", "/invitations/accept/tok-student-1", "newS", {}), "student accepts");
  // The answer was lost and the button pressed again: they are in. For anyone else it is used.
  const again = await call("POST", "/invitations/accept/tok-student-1", "newS", {}), other = await call("POST", "/invitations/accept/tok-student-1", "newT", {});
  expect(again.status === 200 && JSON.parse(again.text).role === "student" && other.status === 410, `accepted again by the same person: ${again.status} ${again.text ?? ""}; by someone else: ${other.status}`);
  await until(() => rowsOfType("invitation_accepted").length, "inviter notice");
  await quiet();
  const n = rowsOfType("invitation_accepted");
  sameSet(n.map((r) => r.user), ["adminA"], "inviter told once, about the teacher only");
  expect(/Nia/.test(n[0].title) && n[0].school === "sA" && n[0].link === "/dashboard/admin/users", JSON.stringify(n[0]));
  expect(mailsTo("newt@x.test").length === 1, `welcome e-mails: ${mailsTo("newt@x.test").length}`);
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("transcripts released: every student by membership, their preferences, once", async () => {
  setPrefs("s2", { grades: false });
  ok(await call("POST", "/transcripts/release", "adminA", { semester: "Fall" }), "release");
  ok(await call("POST", "/transcripts/release", "adminA", { semester: "Fall" }), "release again");
  const transcriptRows = () => rows(`link like '/dashboard/student/transcript%'`);
  await until(() => transcriptRows().length, "transcript rows");
  await quiet();
  sameSet(transcriptRows().map((r) => r.user), ["s1", "s3", "sDrop", "sMul"], "students of Alpha (s2 opted out), once");
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("custom domain request: platform staff get a link to a real page", async () => {
  // The school's own domain is its owner's to ask for (lib/ownerPowers.ts).
  sql(`update schools set owner_id = '${u("adminA")}' where id = '${u("sA")}'`);
  ok(await call("POST", "/schools/sA/custom-domain/request", "adminA", { domain: "alpha-school.test" }), "request");
  await until(() => rowsOfType("domain_request").length, "domain notice");
  const r = rowsOfType("domain_request");
  sameSet(r.map((x) => x.user), ["super"], "super admin only (the supervisor lacks domains.manage)");
  expect(r[0].link === "/super_admin?section=domain-requests", `link ${r[0].link}`);
  linksAreRealPages();
  schoolNamedEverywhere();
});

/** A school request, with the 6-digit code emailed to the requester's sign-in address (school-request-email-codes.sql). */
async function confirmedSchoolRequest(who, body) {
  const sent = ok(await call("POST", "/school-requests/send-code", who, { suggestedSchoolName: body.suggestedSchoolName }), "code for " + who);
  const mail = emails.filter((m) => String(m.to).toLowerCase() === String(sent.email).toLowerCase() && /\b\d{6}\b/.test(m.subject ?? "")).at(-1);
  expect(mail, "code e-mail to " + sent.email);
  return call("POST", "/school-requests", who, { ...body, emailCode: mail.subject.match(/\b(\d{6})\b/)[1] });
}

await check("school request decided: the requester is e-mailed (sign-in address when the profile has none), whatever their settings", async () => {
  setPrefs("reqNoMail", { email: false, platform: false });
  setPrefs("reqNo", { email: false, platform: false });
  const made = ok(await confirmedSchoolRequest("reqNoMail", { name: "Rae Requester", suggestedSchoolName: "Riverbend Academy", phone: "+1 555-010-2030", website: "https://riverbend.test", country: "Kenya", reason: "We train pastors in the valley" }), "request");
  const refused = ok(await confirmedSchoolRequest("reqNo", { name: "Ron Refused", suggestedSchoolName: "Nope College" }), "request 2");
  const before = emails.length;
  ok(await call("POST", `/school-requests/${made.id}/approve`, "super", {}), "approve");
  ok(await call("POST", `/school-requests/${refused.id}/reject`, "super", { notes: "Not this year" }), "reject");
  await until(() => rowsOfType("school_request_approved").length && rowsOfType("school_request_rejected").length, "decision notices");
  await quiet();
  const created = rowsOfType("school_request_created");
  expect(created.length > 0 && created.every((r) => r.link === "/super_admin?section=school-requests"), `request notice opens the requests page: ${JSON.stringify(created.map((r) => r.link))}`);
  expect(emails.some((m) => /super_admin\?section=school-requests/.test(JSON.stringify(m))), "the e-mail's button opens the requests page");
  const sent = emails.slice(before);
  const approvedMail = sent.filter((m) => String(m.to).toLowerCase() === "reqnomail@seed.test");
  expect(approvedMail.length === 1, `approval e-mailed to the sign-in address once: ${JSON.stringify(sent.map((m) => m.to))}`);
  expect(/Riverbend Academy/.test(JSON.stringify(approvedMail[0] ?? {})), "the e-mail names the new school");
  expect(sent.filter((m) => String(m.to).toLowerCase() === "reqno@x.test").length === 1, "rejection e-mailed even with e-mail off");
  const ap = rowsOfType("school_request_approved");
  sameSet(ap.map((r) => r.user), ["reqNoMail"], "approval notice");
  // What the request said is in the new school: description, website, country, the admissions contact, the phone.
  const sid = one(`select school_id from school_creation_requests where id = '${made.id}'`);
  const sch = JSON.parse(one(`select row_to_json(x) from (select description, website, country from schools where id = '${sid}') x`));
  expect(sch.description === "We train pastors in the valley" && sch.website === "https://riverbend.test" && sch.country === "Kenya", `school profile carried over: ${JSON.stringify(sch)}`);
  const adm = JSON.parse(one(`select row_to_json(x) from (select contact_name, contact_email, contact_phone from school_admission_settings where school_id = '${sid}') x`) || "null");
  expect(adm && adm.contact_name === "Rae Requester" && adm.contact_email === "reqnomail@seed.test" && adm.contact_phone === "+1 555-010-2030", `admissions contact carried over: ${JSON.stringify(adm)}`);
  expect(one(`select phone from profiles where id = '${u("reqNoMail")}'`) === "+1 555-010-2030", "requester's phone on their profile");
  const mine = ok(await call("GET", "/schools/my", "reqNoMail"), "the new admin reads their school");
  expect(mine.description === "We train pastors in the valley" && mine.website === "https://riverbend.test" && mine.country === "Kenya", `settings page gets it: ${JSON.stringify({ d: mine.description, w: mine.website, c: mine.country })}`);
  linksAreRealPages();
});

await check("school settings: description, website and country are saved and read back; bad values refused", async () => {
  ok(await call("PATCH", "/schools/sA", "adminA", { description: "A school for ministers", website: "https://alpha.test", country: "Ghana" }), "save");
  const got = ok(await call("GET", "/schools/my", "adminA"), "read");
  expect(got.description === "A school for ministers" && got.website === "https://alpha.test" && got.country === "Ghana", `read back: ${JSON.stringify({ d: got.description, w: got.website, c: got.country })}`);
  expect((await call("PATCH", "/schools/sA", "adminA", { website: "alpha.test" })).status === 400, "a website without https:// is refused");
  expect((await call("PATCH", "/schools/sA", "adminA", { description: "x".repeat(2001) })).status === 400, "an over-long description is refused");
  expect((await call("PATCH", "/schools/sA", "tA", { description: "teacher edit" })).status === 403, "a teacher can't edit it");
  expect((await call("PATCH", "/schools/sA", "adminB", { description: "other school" })).status === 403, "another school's admin can't");
  ok(await call("PATCH", "/schools/sA", "adminA", { description: "", website: "" }), "clear");
  expect(one(`select coalesce(description, '<null>') || '|' || coalesce(website, '<null>') from schools where id = '${u("sA")}'`) === "<null>|<null>", "cleared to empty");
});

await check("submission copies: the teacher and every admin by default; then chosen staff, with the details; never the student, another school's staff or people who left", async () => {
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asgCopy")}', '${u("cA")}', 'Cell essay', 10, true), ('${u("asgCopy2")}', '${u("cA")}', 'Second essay', 10, true)`);
  ok(await call("POST", "/assignments/asgCopy/submissions", "s1", { content: "Cells are the basic unit of life." }), "s1 hands in");
  await until(() => rowsOfType("submission_received").length, "copy notice");
  await quiet();
  let got = rowsOfType("submission_received");
  // Default (never saved): the course's teacher and every Alpha admin by membership, mAdm
  // working in Beta included; never the student, adminB (Beta) or Beta's staff.
  sameSet(usersOf(got), ["tA", "adminA", "mAdm"], "default: the course's teacher and the school's admins");
  const tRow = got.find((r) => r.user === "tA") ?? {};
  expect(/Sam One/.test(tRow.title) && /Cell essay/.test(tRow.title) && /Biology/.test(tRow.body) && /basic unit of life/.test(tRow.body), `details in the notice: ${JSON.stringify(tRow)}`);
  expect(tRow.school === "sA" && /\/dashboard\/teacher\/courses\/.+\/assignments/.test(tRow.link ?? ""), `teacher's link grades it in Alpha: ${tRow.link}`);
  const mail = mailsTo("tA@x.test").filter((m) => /Cell essay/.test(JSON.stringify(m)));
  expect(mail.length === 1 && /basic unit of life/.test(JSON.stringify(mail[0])), "the teacher is e-mailed the details once");
  // The old saved default ({ mode: "teacher" }) means the same.
  sql(`update schools set assignment_routing = '{"mode":"teacher"}' where id = '${u("sA")}'`);
  sql(`delete from notifications where type = 'submission_received'`);
  ok(await call("POST", "/assignments/asgCopy2/submissions", "s2", { content: "Old default." }), "s2 hands in");
  await until(() => rowsOfType("submission_received").length >= 3, "copies under the old saved default");
  await quiet();
  sameSet(usersOf(rowsOfType("submission_received")), ["tA", "adminA", "mAdm"], "old { mode: teacher } = teacher and admins");
  // A school that saved admins off keeps them off.
  ok(await call("PATCH", "/schools/sA", "adminA", { assignment_routing: { copies: { teacher: true, admins: false, staffIds: [] } } }), "admins off");
  sql(`delete from notifications where type = 'submission_received'`);
  ok(await call("POST", "/assignments/asgCopy2/submissions", "s1", { content: "Admins off." }), "s1 hands in");
  await until(() => rowsOfType("submission_received").length >= 1, "teacher copy");
  await quiet();
  sameSet(usersOf(rowsOfType("submission_received")), ["tA"], "saved admins off: teacher only");
  sql(`update schools set assignment_routing = null where id = '${u("sA")}'`);
  sql(`delete from notifications where type = 'submission_received'`);


  // Only this school's staff can be chosen.
  expect((await call("PATCH", "/schools/sA", "adminA", { assignment_routing: { copies: { teacher: true, admins: true, staffIds: [u("stB")] } } })).status === 400, "another school's staff refused");
  expect((await call("PATCH", "/schools/sA", "adminA", { assignment_routing: { copies: { teacher: true, admins: true, staffIds: [u("tA2")] } } })).status === 400, "a teacher isn't staff");
  expect((await call("PATCH", "/schools/sA", "adminA", { assignment_routing: { copies: { teacher: "yes" } } })).status === 400, "bad shape refused");
  ok(await call("PATCH", "/schools/sA", "adminA", { assignment_routing: { copies: { teacher: true, admins: true, staffIds: [u("stA")] } } }), "admins + staff");
  sql(`delete from notifications where type = 'submission_received'`);
  ok(await call("POST", "/assignments/asgCopy/submissions", "s2", { content: "Mitochondria make energy." }), "s2 hands in");
  await until(() => rowsOfType("submission_received").length >= 4, "copies to all");
  await quiet();
  got = rowsOfType("submission_received");
  sameSet(usersOf(got), ["tA", "adminA", "mAdm", "stA"], "teacher, both Alpha admins (one working in Beta) and the chosen staff");
  expect(got.every((r) => r.school === "sA"), "all about Alpha");
  expect(mailsTo("sta@x.test").some((m) => /Mitochondria/.test(JSON.stringify(m))), "the staff member is e-mailed the answer");

  // Old saved values still work: "admin" mode means the admins get copies.
  sql(`update schools set assignment_routing = '{"mode":"admin","reviewer_id":null}' where id = '${u("sA")}'`);
  sql(`delete from notifications where type = 'submission_received'`);
  ok(await call("POST", "/assignments/asgCopy2/submissions", "s1", { content: "Second try." }), "s1 again");
  await until(() => rowsOfType("submission_received").length >= 3, "old setting");
  await quiet();
  sameSet(usersOf(rowsOfType("submission_received")), ["tA", "adminA", "mAdm"], "old 'admin' value = admins get copies");

  // The teacher switched off, the staff member left: nobody but the admins.
  ok(await call("PATCH", "/schools/sA", "adminA", { assignment_routing: { copies: { teacher: false, admins: true, staffIds: [u("stA")] } } }), "teacher off");
  sql(`delete from school_memberships where user_id = '${u("stA")}' and school_id = '${u("sA")}'; update profiles set school_id = null, role = null where id = '${u("stA")}'`);
  sql(`delete from notifications where type = 'submission_received'`);
  ok(await call("POST", "/assignments/asgCopy2/submissions", "s2", { content: "Third." }), "s2 again");
  await until(() => rowsOfType("submission_received").length >= 2, "admins only");
  await quiet();
  sameSet(usersOf(rowsOfType("submission_received")), ["adminA", "mAdm"], "teacher off and the departed staff member skipped");
  linksAreRealPages();
  schoolNamedEverywhere();
});

// ── scheduled ───────────────────────────────────────────────────────────────

await check("teacher reminders reach the school's teachers by membership (also those working elsewhere)", async () => {
  ok(await call("POST", "/reminders", "adminA", { target_role: "teacher", message: "Grades due Friday", send_at: new Date(Date.now() + 60_000).toISOString() }), "schedule");
  // A run the request above set off may be past its reminders already, and the
  // next one asked for joins it: let that one end first.
  await cron();
  sql(`update reminders set send_at = now() - interval '1 minute'`);
  const r = await cron();
  expect(r.status === 200, `cron ${r.status} ${r.text}`);
  await until(() => rowsOfType("reminder").length, "reminder rows");
  await quiet();
  sameSet(rowsOfType("reminder").map((x) => x.user), ["tA", "tA2", "mT"], "teachers of Alpha");
  noCrossSchoolRows();
});

await check("assignments due soon: one batched notice per student, never twice, not after handing in", async () => {
  const at = (h) => new Date(Date.now() + h * 3600_000).toISOString();
  sql(`insert into assignments (id, course_id, title, points_possible, is_published, due_date) values
        ('${u("d1")}', '${u("cA")}', 'Lab report', 10, true, '${at(5)}'),
        ('${u("d2")}', '${u("cA")}', 'Reading log', 10, true, '${at(10)}'),
        ('${u("d3")}', '${u("cA")}', 'Final project', 10, true, '${at(72)}'),
        ('${u("d4")}', '${u("cA")}', 'Draft only', 10, false, '${at(6)}');
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("subd")}', '${u("d1")}', '${u("s2")}', 'submitted', 'x', now())`);
  ok(await cron(), "first run");
  await until(() => rowsOfType("assignment_due_soon").length >= 3, "due-soon rows");
  await quiet();
  ok(await cron(), "second run");
  await quiet();
  const d = rowsOfType("assignment_due_soon");
  sameSet(d.map((r) => r.user), ["s1", "s2", "sMul"], "one notice per student (not sDrop, not sGone)");
  const s1 = d.find((r) => r.user === "s1");
  expect(/2/.test(s1.title) && /Lab report/.test(s1.body) && /Reading log/.test(s1.body) && !/Final project|Draft only/.test(s1.body), `s1 (fr): ${s1.title} | ${s1.body}`);
  expect(/devoirs/.test(s1.title), `French: ${s1.title}`);
  const s2 = d.find((r) => r.user === "s2");
  expect(/Reading log/.test(s2.title) && !/Lab report/.test(s2.body), `s2 handed in the lab report: ${s2.title} | ${s2.body}`);
  expect(s2.link === `/dashboard/student/courses/${u("cA")}`, s2.link);
  expect(mailsTo("s1@x.test").length === 1 && mailsTo("s2@x.test").length === 1, "one e-mail each");
  noCrossSchoolRows();
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("assignments due soon: a busy evening elsewhere on the platform doesn't keep a student from being told", async () => {
  // Hundreds due today at other courses, all told already or with nobody in them; then one of Alpha's.
  sql(`insert into courses (id, school_id, title) select gen_random_uuid(), '${u("sB")}', 'QX busy';
       insert into assignments (course_id, title, points_possible, is_published, due_date)
         select (select id from courses where title = 'QX busy'), 'Busy ' || g, 10, true, now() + interval '5 hours' from generate_series(1, 505) g;
       insert into assignments (id, course_id, title, points_possible, is_published, due_date) values ('${u("dLate")}', '${u("cA")}', 'Night essay', 10, true, now() + interval '6 hours')`);
  for (let i = 0; i < 3; i++) { ok(await cron(), "run"); await quiet(); }
  const told = rowsOfType("assignment_due_soon").filter((r) => /Night essay/.test(r.title + r.body));
  sameSet(told.map((r) => r.user), ["s1", "s2", "sMul"], "told about the essay");
});

await check("a teacher of record who is one of the school's admins gets links an admin can open (submission copy, attendance alert, course handed over), also while working in another school", async () => {
  // Owners of small schools teach: mAdm (admin at Alpha and Beta, working in Beta) is Biology's teacher of record.
  sql(`update courses set teacher_id = '${u("mAdm")}' where id = '${u("cA")}';
       insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asgOwn")}', '${u("cA")}', 'Owner essay', 10, true)`);
  ok(await call("POST", "/assignments/asgOwn/submissions", "s1", { content: "For the owner who teaches." }), "s1 hands in");
  await until(() => rowsOfType("submission_received").some((r) => r.user === "mAdm"), "the owner's copy");
  await quiet();
  const copy = rowsOfType("submission_received").filter((r) => r.user === "mAdm");
  expect(copy.length === 1, `one copy for the owner who teaches: ${copy.length}`);
  expect(copy[0].link === `/dashboard/admin/courses/${u("cA")}/modules?tab=assignments&assignment=${u("asgOwn")}` && copy[0].school === "sA", `the owner's copy opens ${copy[0].link}`);
  // A real teacher of record keeps the teacher's page.
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${u("asgT")}', '${u("cA2")}', 'Teacher essay', 10, true)`);
  ok(await call("POST", "/assignments/asgT/submissions", "s1", { content: "For the teacher." }), "s1 hands in to History");
  await until(() => rowsOfType("submission_received").some((r) => r.user === "tA2"), "the teacher's copy");
  expect(/^\/dashboard\/teacher\/courses\/.+\/assignments\?assignment=/.test(rowsOfType("submission_received").find((r) => r.user === "tA2").link), "a teacher keeps the teacher's page");
  // A course handed to an admin.
  ok(await call("PATCH", "/courses/cA2", "adminA", { teacherId: u("mAdm") }), "History handed to the owner");
  await until(() => rowsOfType("course_assigned").some((r) => r.user === "mAdm"), "handed-over notice");
  const handed = rowsOfType("course_assigned").find((r) => r.user === "mAdm");
  expect(handed.link === `/dashboard/admin/courses/${u("cA2")}/modules`, `handed-over link: ${handed.link}`);
  // A reminder about the course to its teacher.
  ok(await call("POST", "/reminders", "adminA", { target_role: "teacher", course_id: u("cA"), message: "Close the roll", send_at: new Date(Date.now() + 60_000).toISOString() }), "schedule a course reminder");
  sql(`update reminders set send_at = now() - interval '1 minute' where sent = false`);
  ok(await cron(), "scheduled run");
  await until(() => rowsOfType("reminder").some((r) => r.user === "mAdm"), "course reminder");
  expect(rowsOfType("reminder").find((r) => r.user === "mAdm").link === `/dashboard/admin/courses/${u("cA")}/modules`, `the reminder opens ${rowsOfType("reminder").find((r) => r.user === "mAdm").link}`);
  // An attendance alert about their course.
  const day = new Date().toISOString().slice(0, 10);
  const roll = await call("PUT", "/courses/cA/attendance/roll", "adminA", { date: day, entries: [{ studentId: u("s1"), status: "absent" }] });
  expect(roll.status < 300, `mark absent: ${roll.status} ${roll.text.slice(0, 200)}`);
  await until(() => rowsOfType("attendance_alert").some((r) => r.user === "mAdm"), "attendance alert").catch(() => {});
  const alerts = rowsOfType("attendance_alert").filter((r) => r.user === "mAdm");
  expect(alerts.length > 0, "the owner who teaches gets the attendance alert");
  expect(alerts.every((r) => r.link.startsWith("/dashboard/admin/")), `attendance alert link: ${alerts.map((r) => r.link)}`);
  linksAreRealPages();
  schoolNamedEverywhere();
});

await check("the bell's message count is the inbox's: not another school's messages, nor deleted ones", async () => {
  // sMul belongs to both schools and works in Beta.
  const msg = (school, from, extra = "'[]'") => sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body, is_read, deleted_by) values (${school ? `'${u(school)}'` : "null"}, '${u(from)}', '${u("sMul")}', 'S', 'B', false, ${extra}::jsonb)`);
  sql(`delete from internal_messages where to_user_id = '${u("sMul")}'`);
  msg("sB", "adminB"); msg("sA", "adminA"); msg("sB", "adminB", `'["${u("sMul")}"]'`);
  const inbox = ok(await call("GET", "/messages/unread-count", "sMul"), "inbox").count;
  const bell = ok(await call("GET", "/notifications/unread-count", "sMul"), "bell");
  expect(inbox === 1, `inbox: ${inbox}`);
  expect(bell.messages === 1, `the bell counts ${JSON.stringify(bell)}, the inbox has 1 unread`);
});

process.exit(ctx.finish() ? 1 : 0);
