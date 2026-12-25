// School > program > course: a course is either in one of its school's programs or standalone.
//   node suites/courses/run.mjs [filter]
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

process.exit(ctx.finish() ? 1 : 0);
