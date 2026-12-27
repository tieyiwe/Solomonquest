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
globalThis.fetch = (input, init) => {
  const href = typeof input === "string" ? input : input?.url ?? String(input);
  if (href.includes("/rest/v1/")) asked.n++;
  return realFetch(input, init);
};
const { makeCtx } = await import("../../realctx.mjs");
const { alias } = await import("../../harness.mjs");
const { seedObject } = await import("../seed-core.mjs");

const ctx = await makeCtx({ name: "scale", seedObject });
const { call, check, expect, ok, sql, A, quiet } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
/** n more students of school sA (ids ending in their number), enrolled in cA. */
const moreStudents = (n) => sql(`
  insert into auth.users (id, email, email_confirmed_at) select ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'many' || i || '@x.test', now() from generate_series(1, ${n}) i;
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

process.exit(ctx.finish() ? 1 : 0);
