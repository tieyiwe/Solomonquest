// A school after a few years: hundreds of people, hundreds of thousands of
// rows. What must still work, still be whole and still be quick then. Each
// check builds its history in the database directly (generate_series), then
// asks the real API.
//
//   node suites/scale/run.mjs [filter]
//
// Database requests are counted (the app and this file share one fetch), so
// "one lookup per row" is caught without timing anything.
const realFetch = globalThis.fetch;
const asked = { n: 0 };
/** Called with the address of every database request before it goes out (what other people do meanwhile). */
let onDbRequest = null;
globalThis.fetch = (input, init) => {
  const href = typeof input === "string" ? input : input?.url ?? String(input);
  if (href.includes("/rest/v1/")) {
    asked.n++;
    onDbRequest?.(href);
  }
  return realFetch(input, init);
};
const { makeCtx } = await import("../../realctx.mjs");
const { alias } = await import("../../harness.mjs");
const { seedObject } = await import("../seed-core.mjs");

const ctx = await makeCtx({ name: "scale", seedObject });
const { call, check, expect, ok, sql, A, quiet } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
// Each signs up with a name of their own: without one they all want user@…, and the 2,600th tries 2,600
// addresses (a quarter of an hour, once, when the database chose not to use the index).
/** n more students of school sA (ids ending in their number), enrolled in cA. */
const moreStudents = (n) => sql(`
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) select ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'many' || i || '@x.test', now(), jsonb_build_object('first_name', translate(md5(i::text), '0123456789', 'ghijklmnop')) from generate_series(1, ${n}) i;
  insert into profiles (id, school_id, role, first_name, last_name, email)
    select ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, '${u("sA")}', 'student', 'Many' || i, 'Student', 'many' || i || '@x.test' from generate_series(1, ${n}) i
    on conflict (id) do update set school_id = excluded.school_id, role = excluded.role, first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email;
  insert into school_memberships (user_id, school_id, role) select ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, '${u("sA")}', 'student' from generate_series(1, ${n}) i on conflict do nothing;
  insert into course_enrollments (course_id, student_id, status) select '${u("cA")}', ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'active' from generate_series(1, ${n}) i;`);
const counted = async (fn) => { asked.n = 0; const r = await fn(); return { r, queries: asked.n }; };

await check("two years of attendance: the at-risk list still opens and the parent digest still goes out", async () => {
  // 300 students x 450 class days = 135,000 marks in one course. Past about
  // 125,000 rows `out.push(...rows)` threw "Maximum call stack size exceeded":
  // the at-risk list answered 500 and the digest run failed for every parent.
  moreStudents(300);
  sql(`insert into attendance (course_id, student_id, session_date, status)
         select '${u("cA")}', ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, current_date - d, case when (i + d) % 9 = 0 then 'absent' else 'present' end
         from generate_series(1, 300) i, generate_series(1, 450) d;
       insert into school_digest_settings (school_id, enabled, frequency) values ('${u("sA")}', true, 'manual');`);
  const risk = await call("GET", "/at-risk", "adminA");
  expect(risk.status === 200, `the at-risk list: ${risk.status} ${risk.text.slice(0, 160)}`);
  expect(risk.json.totalStudents >= 300, `the at-risk list counts ${risk.json.totalStudents} students`);
  const sent = await call("POST", "/parent-digest/send-now", "adminA", {});
  expect(sent.status === 202, `send now: ${sent.status} ${sent.text.slice(0, 160)}`);
  let run = "";
  for (let i = 0; i < 150; i++) {
    await quiet(200);
    run = one(`select status || '|' || coalesce(error, '') from digest_runs where id = '${sent.json.runId}'`);
    if (!run.startsWith("running")) break;
  }
  expect(run === "completed|", `the digest run ended as "${run}"`);
  expect(ctx.emails.some((e) => /p1@x\.test/i.test(JSON.stringify(e.to ?? e))), "Pat (Sam's parent) got no digest e-mail");
});

await check("a student's attendance page counts every mark, not only the newest 1,000", async () => {
  // Sam: 700 days all absent in History two years ago, then 600 days present in Biology.
  sql(`insert into attendance (course_id, student_id, session_date, status) select '${u("cA2")}', '${u("s1")}', current_date - 700 - d, 'absent' from generate_series(1, 700) d;
       insert into attendance (course_id, student_id, session_date, status) select '${u("cA")}', '${u("s1")}', current_date - d, 'present' from generate_series(1, 600) d;`);
  for (const who of ["s1", "p1", "adminA"]) {
    const r = ok(await call("GET", "/students/s1/attendance", who), `${who} opens Sam's attendance`);
    const history = r.courses.find((c) => c.courseId === "cA2");
    expect(r.overall.absent === 700 && r.overall.present === 600, `${who}: overall says ${r.overall.present} present, ${r.overall.absent} absent (600 and 700 are marked)`);
    expect(history.absent === 700 && history.percent === 0, `${who}: History says ${history.absent} absences, ${history.percent}% (700 and 0%)`);
    expect(r.overall.percent === 46.2, `${who}: overall ${r.overall.percent}% (600 of 1300 is 46.2%)`);
    expect(r.records.length === 1000, `${who}: ${r.records.length} marks listed (the newest 1,000)`);
  }
});

await check("the forum list asks about each course once, not once per topic", async () => {
  sql(`insert into forum_topics (school_id, course_id, title, content, author_id, posted_by)
         select '${u("sA")}', case i % 3 when 0 then '${u("cA")}'::uuid when 1 then '${u("cA2")}'::uuid end, 'Topic ' || i, 'Text', '${u("tA")}', '${u("tA")}' from generate_series(1, 600) i;`);
  // Sam is in both courses, Sue only in Biology, Tom teaches Biology, Pat is a parent.
  for (const [who, want] of [["s1", 600], ["s2", 400], ["tA", 400], ["p1", 200], ["adminA", 600]]) {
    const { r, queries } = await counted(() => call("GET", "/forum/topics", who));
    expect(r.status === 200 && r.json.length === want, `${who} sees ${r.json?.length} topics (${want})`);
    expect(queries < 60, `${who}: ${queries} database requests for 600 topics`);
  }
});

await check("the forum and the chat list count comments and members without reading each one", async () => {
  moreStudents(1500);
  const S = (i) => `('5ca1e000-0000-4000-a000-' || lpad(to_hex(${i}), 12, '0'))::uuid`;
  sql(`insert into forum_topics (id, school_id, title, content, posted_by) select ('f0000000-0000-4000-a000-' || lpad(to_hex(g), 12, '0'))::uuid, '${u("sA")}', 'Topic ' || g, 'x', '${u("tA")}' from generate_series(1, 100) g;
       insert into forum_comments (topic_id, content, posted_by) select ('f0000000-0000-4000-a000-' || lpad(to_hex(1 + g % 100), 12, '0'))::uuid, 'c', '${u("s1")}' from generate_series(1, 12000) g;
       insert into chat_channels (id, school_id, name, type, created_by) select ('c0000000-0000-4000-a000-' || lpad(to_hex(g), 12, '0'))::uuid, '${u("sA")}', 'Class ' || g, 'private', '${u("tA")}' from generate_series(1, 8) g;
       insert into chat_channel_members (channel_id, user_id) select ('c0000000-0000-4000-a000-' || lpad(to_hex(g), 12, '0'))::uuid, ${S("i")} from generate_series(1, 8) g, generate_series(1, 1499) i;
       insert into chat_channel_members (channel_id, user_id) select ('c0000000-0000-4000-a000-' || lpad(to_hex(g), 12, '0'))::uuid, '${u("s1")}' from generate_series(1, 8) g;`);
  const f = await counted(() => call("GET", "/forum/topics", "s1"));
  expect(f.r.json.length === 100 && f.r.json.every((t) => t.commentCount === 120), `comments: ${JSON.stringify(f.r.json.map((t) => t.commentCount)).slice(0, 80)}`);
  expect(f.queries <= 25, `the forum list made ${f.queries} database requests`);
  const c = await counted(() => call("GET", "/chat/channels", "s1"));
  expect(c.r.json.filter((x) => /^Class/.test(x.name)).every((x) => x.memberCount === 1500), `members: ${JSON.stringify(c.r.json.map((x) => x.memberCount))}`);
  expect(c.queries <= 45, `the chat list made ${c.queries} database requests`);
});

await check("messages of years ago can still be opened: the inbox and Sent go on past 200, none twice, none missing", async () => {
  // A broadcast: hundreds in Sent with the very same time.
  sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body, created_at)
         select '${u("sA")}', '${u("tA")}', '${u("s1")}', 'Old ' || g, 'x', date_trunc('day', now()) - (g / 150) * interval '1 day' from generate_series(1, 450) g;`);
  for (const [who, box] of [["s1", "inbox"], ["tA", "sent"]]) {
    const seen = [];
    for (let offset = 0; offset < 1000; offset += 200) {
      const page = ok(await call("GET", `/messages/${box}?offset=${offset}`, who), box);
      seen.push(...page.map((m) => m.subject));
      if (page.length < 200) break;
    }
    expect(seen.length === 450 && new Set(seen).size === 450, `${box}: ${seen.length} listed, ${new Set(seen).size} different, of 450`);
    const bad = await call("GET", `/messages/${box}?offset=-5&offset=x`, who);
    expect(bad.status === 200 && bad.json.length === 200, `a page that is no number: ${bad.status}`);
  }
});

await check("deleting a course with a long chat doesn't read every school's chat once per message: every foreign key column has an index", async () => {
  const missing = one(`select coalesce(string_agg(c.conrelid::regclass || '.' || a.attname, ', ' order by 1), '')
    from pg_constraint c join pg_class cl on cl.oid = c.conrelid and cl.relkind = 'r'
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
      and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])`);
  expect(missing === "", `foreign key columns without an index (add one in the file that adds the key, or run foreign-key-indexes-2.sql after it): ${missing.slice(0, 600)}`);
  // And it is used: 4,000 messages in Biology's channel among 60,000 of another school's.
  sql(`insert into chat_channels (id, school_id, course_id, name, channel_type, type, created_by) values
         ('5ca1e001-0000-4000-a000-000000000001', '${u("sA")}', '${u("cA")}', 'Biology', 'course', 'course', '${u("tA")}'),
         ('5ca1e001-0000-4000-a000-000000000002', '${u("sB")}', '${u("cB")}', 'Beta', 'course', 'course', '${u("tB")}');
       insert into chat_messages (channel_id, sender_id, content) select '5ca1e001-0000-4000-a000-000000000001', '${u("s1")}', 'hello ' || i from generate_series(1, 4000) i;
       insert into chat_messages (channel_id, sender_id, content) select '5ca1e001-0000-4000-a000-000000000002', '${u("sB1")}', 'beta ' || i from generate_series(1, 60000) i;
       analyze chat_messages;`);
  const started = Date.now();
  // What DELETE /courses/:id runs once the password is confirmed (suite course-delete).
  sql(`select public.purge_course('${u("cA")}')`);
  const took = Date.now() - started;
  expect(one(`select count(*) from chat_messages where channel_id = '5ca1e001-0000-4000-a000-000000000001'`) === "0", "the course's messages are still there");
  expect(one(`select count(*) from chat_messages`) === "60000", "another school's messages were touched");
  // Without the index: 4,000 x 64,000 rows read, some 15 seconds. With it: well under one.
  expect(took < 5000, `deleting a course with 4,000 chat messages took ${took} ms`);
});

await check("a list longer than one page is whole while people keep working: no row twice, none missing", async () => {
  // The API reads long lists 1,000 rows at a time. The pages had no order of
  // their own: a row saved between two pages moves in the table, so it came
  // twice and another one not at all. Here: 2,600 students with a bill of 10.00
  // each, and while the bills are read somebody saves the first few.
  moreStudents(2600);
  sql(`insert into tuition_payments (school_id, student_id, course_id, amount_cents, currency, payment_method, status, installment_count)
         select '${u("sA")}', ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, '${u("cA")}', 1000, 'usd', 'full', 'pending', 1 from generate_series(1, 2600) i;
       vacuum tuition_payments;`);
  const had = Number(one(`select count(distinct student_id) from tuition_payments where school_id = '${u("sA")}'`));
  let saved = 0;
  onDbRequest = (href) => {
    if (!/\/tuition_payments\?/.test(href) || !/offset=[12]000/.test(href)) return;
    saved++;
    sql(`update tuition_payments set updated_at = now() where ctid in (select ctid from tuition_payments where school_id = '${u("sA")}' order by ctid limit 25)`);
  };
  let r;
  try { r = ok(await call("GET", "/accounting/balances", "adminA"), "the balances"); } finally { onDbRequest = null; }
  expect(saved === 2, `the bills were read in ${saved + 1} pages (3)`);
  const many = r.rows.filter((x) => /^Many/.test(x.studentName));
  const wrong = many.filter((x) => x.totalBilledCents !== 1000);
  expect(r.rows.length === had && many.length === 2600, `${r.rows.length} of ${had} students with a bill are listed`);
  expect(!wrong.length, `${wrong.length} students are shown a wrong bill, such as ${wrong[0]?.studentName}: ${wrong[0]?.totalBilledCents} (1000)`);
});

await check("a list longer than the pager goes is refused, never cut short without a word", async () => {
  moreStudents(2500);
  sql(`insert into tuition_payments (school_id, student_id, course_id, amount_cents, currency, payment_method, status, installment_count)
         select '${u("sA")}', ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, '${u("cA")}', 1000, 'usd', 'full', 'pending', 1 from generate_series(1, 2500) i`);
  process.env.REST_MAX_PAGES = "2";
  ctx.allow500();
  let r;
  try { r = await call("GET", "/accounting/balances", "adminA"); } finally { delete process.env.REST_MAX_PAGES; }
  expect(r.status === 500, `2,500 bills with room for 2,000: ${r.status}, ${r.json?.rows?.length} students`);
  expect(ok(await call("GET", "/accounting/balances", "adminA"), "with room").rows.length >= 2500, "with room: not everybody");
});

await check("the at-risk list reads long lists in one order too", async () => {
  moreStudents(1500);
  const had = Number(one(`select count(*) from course_enrollments e join courses c on c.id = e.course_id where c.school_id = '${u("sA")}' and e.status = 'active'`));
  onDbRequest = (href) => {
    if (/\/course_enrollments\?/.test(href) && /offset=1000/.test(href)) sql(`update course_enrollments set enrolled_at = enrolled_at where ctid in (select ctid from course_enrollments where course_id = '${u("cA")}' order by ctid limit 25)`);
  };
  let r;
  try { r = ok(await call("GET", "/at-risk", "adminA"), "the at-risk list"); } finally { onDbRequest = null; }
  expect(r.totalStudents === Number(one(`select count(distinct e.student_id) from course_enrollments e join courses c on c.id = e.course_id where c.school_id = '${u("sA")}' and e.status = 'active'`)), `the at-risk list counts ${r.totalStudents} students (${had} enrollments)`);
});

await check("every table's key is known to the pager (lib/tableKeys.ts)", async () => {
  const { ROW_KEYS } = await import(process.env.APP_OUT || "../../out/app.mjs");
  const rows = JSON.parse(one(`select coalesce(json_agg(json_build_object('t', t, 'k', k)), '[]') from (
    select c.relname t, string_agg(a.attname, ',' order by array_position(i.indkey::int[], a.attnum::int)) k
    from pg_class c join pg_index i on i.indrelid = c.oid and i.indisprimary join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' group by 1) x where k <> 'id'`));
  const wrong = rows.filter(({ t, k }) => (ROW_KEYS[t] ?? "id") !== k).map(({ t, k }) => `${t}: "${k}"`);
  expect(!wrong.length, `add to ROW_KEYS in lib/tableKeys.ts: ${wrong.join(", ")}`);
});

await check("a roll of 200 with part of the class list unread is not half saved", async () => {
  // 150 students to a request: when one of them fails, those marks were left out as
  // "not enrolled" and the rest answered as saved.
  const { gw } = await import("../../gateway.mjs");
  moreStudents(200);
  const id = (i) => `5ca1e000-0000-4000-a000-${i.toString(16).padStart(12, "0")}`;
  const roll = { date: new Date().toISOString().slice(0, 10), entries: Array.from({ length: 200 }, (_, i) => ({ studentId: id(i + 1), status: "absent" })) };
  let seen = 0;
  gw.failRest = (m, p) => m === "GET" && /^\/course_enrollments\?/.test(p) && /student_id=in/.test(p) && ++seen === 2;
  ctx.allow500();
  let r;
  try { r = await call("PUT", "/courses/cA/attendance/roll", "tA", roll); } finally { gw.failRest = null; }
  const saved = () => Number(one("select count(*) from attendance where status = 'absent'"));
  expect(seen >= 2, `only ${seen} reads of the class list`);
  expect(r.status >= 500 && saved() === 0, `answered ${r.status} with ${r.json?.saved} saved, ${r.json?.notEnrolled?.length} "not enrolled"; ${saved()} in the database`);
  ok(await call("PUT", "/courses/cA/attendance/roll", "tA", roll), "sent again");
  expect(saved() === 200, `${saved()} saved the second time (200)`);
});

await check("a course of 1,600: each student's own grade is on their page, the transcript and in the gradebook, whoever's work comes first", async () => {
  moreStudents(1600);
  const work = "5ca1e000-0000-4000-b000-0000000000aa";
  sql(`insert into assignments (id, course_id, title, is_published, points_possible) values ('${work}', '${u("cA")}', 'Big exam', true, 100);
       insert into submissions (assignment_id, student_id, status, grade, submitted_at, graded_at) select '${work}', ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'graded', 50, now(), now() from generate_series(1, 1600) i;
       insert into submissions (assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${work}', '${u("s1")}', 'graded', 80, now(), now())`);
  const t = ok(await call("GET", "/transcript/s1", "s1"), "transcript").courses.find((c) => c.id === "cA");
  const d = ok(await call("GET", "/dashboard/student/stats", "s1"), "dashboard");
  expect(t?.courseAverage === 80 && d.averageGrade === 80, `Sam has 80: the transcript says ${t?.courseAverage}, the dashboard ${d.averageGrade}`);
});

await check("one student's progress reads that student's work, not the whole class's", async () => {
  moreStudents(400);
  sql(`insert into assignments (id, course_id, title, is_published, due_date) select ('5ca1ea00-0000-4000-a000-' || lpad(a::text, 12, '0'))::uuid, '${u("cA")}', 'Work ' || a, true, now() - interval '3 days' from generate_series(1, 5) a;
       insert into submissions (assignment_id, student_id, status, submitted_at) select ('5ca1ea00-0000-4000-a000-' || lpad(a::text, 12, '0'))::uuid, ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'submitted', now() from generate_series(1, 5) a, generate_series(1, 400) i;
       insert into submissions (assignment_id, student_id, status, submitted_at) select ('5ca1ea00-0000-4000-a000-' || lpad(a::text, 12, '0'))::uuid, '${u("s1")}', 'submitted', now() from generate_series(1, 3) a;
       insert into attendance (course_id, student_id, session_date, status) select '${u("cA")}', ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, current_date - d, 'present' from generate_series(1, 400) i, generate_series(1, 5) d;
       insert into attendance (course_id, student_id, session_date, status) select '${u("cA")}', '${u("s1")}', current_date - d, case when d = 1 then 'absent' else 'present' end from generate_series(1, 4) d;`);
  const wide = [];
  onDbRequest = (href) => { if (/\/(attendance|submissions)\?/.test(href) && !/student_id=(in|eq)/.test(href)) wide.push(href.split("/rest/v1")[1].slice(0, 120)); };
  let r;
  try { r = ok(await call("GET", "/students/s1/progress-report", "adminA"), "Sam's progress"); } finally { onDbRequest = null; }
  expect(!wide.length, `read for everybody: ${wide.join(" | ")}`);
  const { attendancePercent, missingCount, lateCount } = r.summary;
  expect(attendancePercent === 75 && missingCount === 2 && lateCount === 3, `3 of 4 days, 2 missing, 3 handed in late: ${JSON.stringify(r.summary)}`);
});

await check("a busy school's digest still names the news of the child's own course", async () => {
  sql(`insert into announcements (school_id, course_id, title, content, posted_by, created_at) values ('${u("sA")}', '${u("cA")}', 'Biology excursion', 'x', '${u("tA")}', now() - interval '20 hours');
       insert into announcements (school_id, course_id, title, content, posted_by, created_at) select '${u("sA")}', '${u("cA2")}', 'History ' || i, 'x', '${u("tA2")}', now() - i * interval '1 minute' from generate_series(1, 150) i;
       delete from course_enrollments where course_id = '${u("cA2")}' and student_id = '${u("s1")}';
       insert into school_digest_settings (school_id, enabled, frequency) values ('${u("sA")}', true, 'manual');`);
  const sent = await call("POST", "/parent-digest/send-now", "adminA", {});
  expect(sent.status === 202, `send now: ${sent.status} ${sent.text.slice(0, 160)}`);
  for (let i = 0; i < 50 && one(`select status from digest_runs where id = '${sent.json.runId}'`) === "running"; i++) await quiet(200);
  const mail = ctx.emails.find((e) => e.to === "p1@x.test");
  expect(mail && /Biology excursion/.test(mail.html), "the excursion isn't in Pat's digest");
});

await check("programs that ended long ago don't crowd out the reminder about one closed last week", async () => {
  sql(`insert into programs (school_id, name, is_active, start_date, end_date, closed_at) select '${u("sB")}', 'Old ' || i, false, current_date - 400, current_date - 100, now() - interval '99 days' from generate_series(1, 1050) i;
       insert into programs (school_id, name, is_active, start_date, end_date, closed_at) values ('${u("sA")}', 'Nursing', false, current_date - 700, current_date - 300, now() - interval '8 days'), ('${u("sA")}', 'Carpentry', true, current_date - 300, current_date - 2, null);`);
  await fetch(`${ctx.base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
  await quiet(300);
  const told = (kind) => one(`select count(*) from notifications where user_id = '${u("adminA")}' and type = 'program_${kind}'`);
  expect(told("next_dates") === "1", "nobody was asked for Nursing's next dates");
  expect(told("finished") === "1", "nobody was told that Carpentry is over");
  expect(one(`select count(*) from notifications where user_id = '${u("adminB")}' and type like 'program_%'`) === "0", "asked about programs closed long ago");
});

process.exit(ctx.finish() ? 1 : 0);
