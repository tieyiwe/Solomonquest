// School > program > course: a course is either in one of its school's programs or standalone.
//   node suites/courses/run.mjs [filter]
import fs from "node:fs";
import { makeCtx } from "../../realctx.mjs";
const ctx = await makeCtx({ name: "courses", seedObject: () => ({
  schools: [{ id: "sA", name: "A", is_active: true }, { id: "sB", name: "B", is_active: true }],
  profiles: [
    { id: "adminA", role: "admin", school_id: "sA" },
    { id: "adminB", role: "admin", school_id: "sB" },
  ],
  programs: [{ id: "pA", school_id: "sA", name: "Diploma A" }, { id: "pB", school_id: "sB", name: "Diploma B" }],
  courses: [{ id: "cA", school_id: "sA", program_id: "pA", teacher_id: null, title: "In program" }],
}) });
const { call, check, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const expect = (c, m) => { if (!c) throw new Error(m); };
const programOf = (alias) => sql(`select coalesce(program_id::text,'NULL') from public.courses where id='${u(alias)}'`).trim();

await check("create a course inside a program", async () => {
  const r = await call("POST", "/courses", "adminA", { title: "Bio", programId: "pA" });
  expect(r.status === 201 || r.status === 200, `create ${r.status} ${JSON.stringify(r.json)}`);
  const id = r.json.id;
  expect(sql(`select program_id from public.courses where id='${u(id)}'`).trim() === u("pA"), "program not saved");
});
await check("create a standalone course (no program)", async () => {
  const r = await call("POST", "/courses", "adminA", { title: "Short course" });
  expect(r.status === 201 || r.status === 200, `create ${r.status} ${JSON.stringify(r.json)}`);
  expect(sql(`select coalesce(program_id::text,'NULL') from public.courses where id='${u(r.json.id)}'`).trim() === "NULL", "standalone got a program");
});
await check("edit: switching a course to standalone clears its program", async () => {
  const r = await call("PATCH", "/courses/cA", "adminA", { title: "In program", programId: null });
  expect(r.status === 200, `patch ${r.status} ${JSON.stringify(r.json)}`);
  expect(programOf("cA") === "NULL", `program still set: ${programOf("cA")}`);
});
await check("edit without programId leaves the program alone", async () => {
  const r = await call("PATCH", "/courses/cA", "adminA", { title: "Renamed" });
  expect(r.status === 200, `patch ${r.status}`);
  expect(programOf("cA") === u("pA"), `program changed: ${programOf("cA")}`);
});
await check("a course can't be put in another school's program", async () => {
  const c = await call("POST", "/courses", "adminA", { title: "Sneaky", programId: "pB" });
  expect(c.status >= 400 && c.status < 500, `create into other school's program: ${c.status}`);
  const mv = await call("PATCH", "/courses/cA", "adminA", { programId: "pB" });
  expect(mv.status >= 400 && mv.status < 500, `move into other school's program: ${mv.status}`);
  expect(programOf("cA") === u("pA"), "program changed");
});
await check("a resource's edit is held to what a new one is: no empty, huge or non-text fields", async () => {
  const add = await call("POST", "/courses/cA/resources", "adminA", { title: "Reading list", resourceType: "link", externalUrl: "https://example.org/a" });
  expect(add.status === 201 || add.status === 200, `add ${add.status} ${add.text}`);
  const id = add.json.id;
  const stored = () => sql(`select row_to_json(r) from (select title, description, resource_type, section, is_published, external_url from course_resources where id = '${u(id)}') r`).trim();
  const was = stored();
  for (const bad of [{ title: "" }, { title: "  " }, { title: null }, { title: { a: 1 } }, { title: "x".repeat(301) }, { description: "x".repeat(5001) }, { description: ["a"] }, { section: "x".repeat(201) }, { resourceType: "x".repeat(41) }, { resourceType: "" }, { isPublished: "no" }]) {
    const r = await call("PATCH", `/courses/cA/resources/${id}`, "adminA", bad);
    expect(r.status === 400, `${JSON.stringify(bad).slice(0, 60)}: ${r.status}`);
    expect(stored() === was, `${JSON.stringify(bad).slice(0, 60)} was stored`);
  }
  const good = await call("PATCH", `/courses/cA/resources/${id}`, "adminA", { title: "Books", description: null, isPublished: true });
  expect(good.status === 200 && /"title":"Books"/.test(stored()) && /"is_published":true/.test(stored()), `a real edit: ${good.status} ${stored()}`);
});
await check("several people at once: one student enrolled through different courses of a program, and one roll saved twice; nobody is refused", async () => {
  sql(`insert into courses (school_id, program_id, title) select '${u("sA")}', '${u("pA")}', 'QX ' || g from generate_series(1, 150) g`);
  const ids = sql(`select id from courses where title like 'QX %' order by id`).trim().split("\n");
  for (let i = 0; i < 6; i++) sql(`insert into auth.users (id, email) values ('0000abcd-0000-4000-a000-00000000000${i}', 'q${i}@x.test') on conflict do nothing; insert into profiles (id, role, school_id, first_name) values ('0000abcd-0000-4000-a000-00000000000${i}', 'student', '${u("sA")}', 'Q') on conflict (id) do update set role='student', school_id=excluded.school_id; insert into school_memberships (user_id, school_id, role) values ('0000abcd-0000-4000-a000-00000000000${i}', '${u("sA")}', 'student') on conflict do nothing`);
  const bad = [];
  for (let i = 0; i < 6; i++) {
    const studentId = `0000abcd-0000-4000-a000-00000000000${i}`;
    for (const r of await Promise.all([0, 40, 80, 110, 149].map((k) => call("POST", `/courses/${ids[k]}/enroll`, "adminA", { studentId })))) if (r.status !== 201) bad.push(`${r.status} ${r.text?.slice(0, 120)}`);
    const n = Number(sql(`select count(*) from course_enrollments where student_id='${studentId}' and status='active'`).trim());
    expect(n >= 150, `student ${i} is in ${n} courses`);
  }
  expect(!bad.length, `${bad.length} of 30 refused: ${bad[0]}`);
  sql(`insert into auth.users (id, email) select ('0000abce-0000-4000-a000-' || lpad(g::text, 12, '0'))::uuid, 'r' || g || '@x.test' from generate_series(1, 200) g on conflict do nothing;
    insert into profiles (id, role, school_id, first_name) select ('0000abce-0000-4000-a000-' || lpad(g::text, 12, '0'))::uuid, 'student', '${u("sA")}', 'R' from generate_series(1, 200) g on conflict (id) do update set role='student', school_id=excluded.school_id;
    insert into school_memberships (user_id, school_id, role) select ('0000abce-0000-4000-a000-' || lpad(g::text, 12, '0'))::uuid, '${u("sA")}', 'student' from generate_series(1, 200) g on conflict do nothing;
    insert into course_enrollments (course_id, student_id, status) select '${ids[0]}', ('0000abce-0000-4000-a000-' || lpad(g::text, 12, '0'))::uuid, 'active' from generate_series(1, 200) g on conflict do nothing`);
  const date = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
  const roll = Array.from({ length: 200 }, (_, g) => `0000abce-0000-4000-a000-${String(g + 1).padStart(12, "0")}`);
  const save = (list, status) => call("PUT", `/courses/${ids[0]}/attendance/roll`, "adminA", { date, entries: list.map((studentId) => ({ studentId, status })) });
  for (let i = 0; i < 6; i++) for (const r of await Promise.all([save(roll, i % 2 ? "late" : "present"), save([...roll].reverse(), i % 2 ? "absent" : "excused")])) if (r.status !== 200) bad.push(`${r.status} ${r.text?.slice(0, 160)}`);
  expect(!bad.length, `${bad.length} of 12 rolls refused: ${bad[0]}`);
});

// ── one code, one course (roles-decisions.sql, lib/courseCodes.ts) ───────────
const taken = (r, what) => expect(r.status === 409 && r.json?.code === "course_code_taken" && r.json.error.includes(`"First"`) && r.json.courseTitle === "First", `${what}: ${r.status} ${r.text.slice(0, 300)}`);
const make = (body, who = "adminA") => call("POST", "/courses", who, body);
const codes = (c, school = "sA") => sql(`select count(*) from courses where school_id = '${u(school)}' and lower(trim(code)) = '${c}'`).trim();

await check("a second course with a code of this school is refused, whatever its capitals and spaces, naming the first; another school's, and no code at all, are free", async () => {
  const first = await make({ title: "First", code: " MATH 101 " }); expect(first.status === 201 && first.json.code === "MATH 101", `first: ${first.status} ${first.text.slice(0, 200)}`);
  for (const code of ["MATH 101", "math 101", "  Math 101  ", "MATH 101\t"]) taken(await make({ title: "Second", code }), JSON.stringify(code));
  for (const code of ["MATH_101", "MATH%", "MATH 10", "MATH 1011"]) expect((await make({ title: `Other ${code}`, code })).status === 201, `${code} is another code`);
  expect((await make({ title: "Beta's", code: "MATH 101" }, "adminB")).status === 201, "another school's");
  for (const code of [undefined, "", "   ", null]) for (const n of [1, 2]) expect((await make({ title: `No code ${n}`, code })).status === 201, `no code: ${JSON.stringify(code)}`);
  expect(codes("math 101") === "1" && codes("math 101", "sB") === "1", "stored twice");
});

await check("editing: a code of another course is refused and nothing else of that edit is saved; one's own code in other capitals is fine", async () => {
  await make({ title: "First", code: "BIO1" }); const b = (await make({ title: "B", code: "BIO2" })).json.id;
  taken(await call("PATCH", `/courses/${b}`, "adminA", { title: "B new", code: "bio1" }), "taken");
  expect(sql(`select title || code from courses where id = '${u(b)}'`).trim() === "BBIO2", "something was saved");
  expect((await call("PATCH", `/courses/${b}`, "adminA", { code: "Bio2 " })).json?.code === "Bio2", "its own, in other capitals");
  expect((await call("PATCH", `/courses/${b}`, "adminA", { code: null })).status === 200 && (await call("PATCH", `/courses/${b}`, "adminA", { code: "BIO3" })).status === 200, "taken off, and a free one");
});

await check("two that share a code from before keep it: each can be edited with its code sent along; a third isn't added; the file can be run again on them", async () => {
  sql(`alter table courses disable trigger sq_course_code_once; insert into courses (school_id, title, code, created_at) values ('${u("sA")}', 'First', 'OLD1', now() - interval '1 day'), ('${u("sA")}', 'Twin', 'old1 ', now()); alter table courses enable trigger sq_course_code_once;`);
  const twin = sql(`select id from courses where title = 'Twin'`).trim();
  const r = await call("PATCH", `/courses/${twin}`, "adminA", { title: "Twin", code: "old1 ", description: "edited", isPublished: true });
  expect(r.status === 200 && r.json.description === "edited", `edit: ${r.status} ${r.text.slice(0, 200)}`);
  taken(await make({ title: "Third", code: "OLD1" }), "a third");
  sql(fs.readFileSync(new URL("../../../../roles-decisions.sql", import.meta.url), "utf8"));
  expect(codes("old1") === "2", "the file changed them");
  expect((await call("PATCH", `/courses/${twin}`, "adminA", { code: "OLD2" })).status === 200, "given one of its own");
});

await check("many at the same moment: one course gets the code, the others are told; straight into the database it is refused too", async () => {
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => make({ title: i ? `R${i}` : "R", code: i % 2 ? "RACE" : "race " })));
  const made = all.filter((r) => r.status === 201), no = all.filter((r) => r.status === 409 && r.json.code === "course_code_taken" && /"R\d*"/.test(r.json.error));
  expect(made.length === 1 && no.length === 11 && codes("race") === "1", `made ${made.length}, refused ${no.length}, stored ${codes("race")}: ${all.map((r) => r.status)}`);
  let refused = ""; try { sql(`insert into courses (school_id, title, code) values ('${u("sA")}', 'Direct', ' RACE')`); } catch (e) { refused = String(e.message ?? e) + String(e.stderr ?? ""); }
  expect(/course_code_taken/.test(refused), `straight in: ${refused.slice(0, 200)}`);
});

await check("a list of courses: a code in use is named row by row, also one of more than 1,000 courses and one taken since the check; the other rows are saved", async () => {
  sql(`insert into courses (school_id, title, code) select '${u("sA")}', 'Many ' || g, 'M' || g from generate_series(1, 1200) g`);
  const rows = [{ title: "A", code: "m1" }, { title: "B", code: "M1200" }, { title: "C", code: "M600" }, { title: "E", code: "M999" }, { title: "D", code: "FREE1" }];
  const v = await call("POST", "/bulk-import/courses/validate", "adminA", { rows });
  const bad = v.json.rows.filter((r) => r.errors.some((e) => /already exists/.test(e))).length;
  expect(v.status === 200 && bad === 4, `checked: ${bad} of 4 ${v.text.slice(0, 300)}`);
  const c = await call("POST", "/bulk-import/courses/commit", "adminA", { rows });
  expect(codes("free1") === "1" && ["m1", "m600", "m999", "m1200"].every((k) => codes(k) === "1"), `committed: ${c.text.slice(0, 400)}`);
});

await check("a program in Deleted programs keeps its courses' codes: a new course is told where the code is, and restoring always works", async () => {
  sql(`update courses set title = 'First', code = 'GONE1' where id = '${u("cA")}'`);
  const del = sql(`update programs set deleted_at = now(), purge_after = now() + interval '10 days' where id = '${u("pA")}' returning id`).trim();
  expect(!!del, "not deleted");
  const r = await make({ title: "New", code: "gone1" });
  taken(r, "while it can be restored"); expect(/Deleted programs/.test(r.json.error) && r.json.inDeletedPrograms === true, r.text);
  const back = await call("POST", `/programs/${u("pA")}/restore`, "adminA", {});
  expect(back.status === 200, `restore: ${back.status} ${back.text.slice(0, 200)}`);
  taken(await make({ title: "New", code: "gone1" }), "restored");
});

process.exit(ctx.finish() ? 1 : 0);
