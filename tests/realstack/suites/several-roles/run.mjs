// Several roles in one school (several-roles.sql, routes/member-roles.ts):
// a student who also helps as staff, a teacher who is staff too, an admin who
// studies. The rule: the role in use is the only one that gives anything.
//
//   * nothing carries over: someone who also holds stronger roles gets, on
//     every GET and write route and straight from the database, exactly what
//     someone with only the role in use gets (the same person before and after
//     the extra roles, answer by answer)
//   * switching, a tab that still shows the other role, two schools
//   * choosing roles: who may, for whom, privileges per role, all or nothing
//   * not for yourself: no grading, paying or approving of one's own
//   * lists, figures, activity and the audit log say which role
//
// The student-isolation world (../student-isolation/world.mjs) plus:
//   adm2  a second admin of Alpha (adminA owns it)    stf  staff at Alpha
//   nos   an admin account with no school              sup  a supervisor     super
//
//   node suites/several-roles/run.mjs [filter]        RS_PART=1/2 for half of it
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeCtx } from "../../realctx.mjs";
import { alias, tokenFor, ANON_KEY } from "../../harness.mjs";
import { PGRST } from "../../config.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as worldSeed, variant, fillPath, probeQuery, probeBody } from "../student-isolation/world.mjs";

process.env.POST_SETTLE_MS ??= "25";
const HERE = path.dirname(new URL(import.meta.url).pathname);

function seedObject() {
  const S = worldSeed();
  S.profiles.push(
    { id: "adm2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "adm2@x.test" },
    { id: "stf", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "stf@x.test" },
    { id: "nos", role: "admin", school_id: null, first_name: "Nia", last_name: "Nowhere", email: "nos@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
  );
  return S;
}

const ctx = await makeCtx({
  name: "several-roles",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`delete from school_owner_power_grants; delete from school_member_privileges;
             update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}'; update schools set owner_id = '${q("adminB")}' where id = '${q("sB")}';
             update courses c set created_at = now() - n.i * interval '1 minute' from (select id, row_number() over (order by title, id) i from courses) n where n.id = c.id; -- never two at once: their order would be anything
             update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id;
             insert into school_memberships (user_id, school_id, role) values ('${q("sTwo")}', '${q("sB")}', 'student') on conflict do nothing;
             insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array['schools.toggle_active']) on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, quiet, allow500 } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const give = (who, roles, school = "sA") => { for (const r of roles) one(`select sq_add_member_role('${u(who)}', '${u(school)}', '${r}', false)`); };
const held = (who, school = "sA") => one(`select coalesce(string_agg(role, ',' order by role), '') from school_member_roles where user_id = '${u(who)}' and school_id = '${u(school)}'`);
const using = (who, school = "sA") => one(`select role from school_memberships where user_id = '${u(who)}' and school_id = '${u(school)}'`);
const switchTo = (who, role, school = "sA", h) => call("POST", "/me/active-role", who, { role, schoolId: u(school) }, h);
const setRoles = (by, who, roles, expected, extra = {}) => call("PUT", `/users/${who}/roles`, by, { roles, expected, ...extra });
const TODAY = new Date().toISOString().slice(0, 10);
const PAST = { course: "Calculus", term: "Fall 2020", percent: 100, credits: 3 };
const code = (r, status, c, what) => expect(r.status === status && r.json?.code === c, `${what}: expected ${status} ${c}, got ${show(r)}`);

const routes = fs.readFileSync(process.env.RS_ROUTES || path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());
const GETS = routes.filter((l) => l.startsWith("GET ") && !/^GET \/(internal|healthz)/.test(l)).map((l) => l.slice(4));
// Not walked: the cron entry and webhook (their own secrets) and the two switches (they would move the walker).
const WRITES = routes.filter((l) => !l.startsWith("GET ") && !/\/internal\/|stripe\/webhook|\/me\/active-/.test(l));

// ── nothing carries over ────────────────────────────────────────────────────

/** Who, using which role, and what they are given on top of it. */
const COMBOS = [
  ["sOther", "student", ["admin", "teacher", "staff", "parent"]],
  ["stf", "staff", ["admin", "teacher", "student"]],
  ["tS2", "teacher", ["admin", "staff"]],
  ["pOther", "parent", ["admin", "teacher", "student"]],
  ["adm2", "admin", ["teacher", "staff", "parent"]],
];
/** Answers about the person's roles on purpose: which they have, and that an admin's address must be confirmed. */
const NAMES_ROLES = /^\/(auth\/me|me\/schools|me\/email-verification|memberships|users\/:id\/roles)$/;
/** An admin's figures count everyone in the school by role: their own second role too. */
const COUNTS_PEOPLE = /^\/(analytics\/admin|analytics\/admin\/teacher-activity|dashboard\/admin\/stats)$/;
/** The public "Enrol" page asks who the PERSON is, not which role they use: their student account takes the course. */
const PUBLIC_DOOR = /^POST \/standalone-enrollments$/;
/** What differs between two identical requests: clocks, signatures, ids made on the spot. */
const plain = (text) => text
  .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:?\d\d)?/g, "<t>")
  .replace(/token=[\w.-]+/g, "token=<s>").replace(/"(requestId|uptime|generatedAt|days_active|online_at|last_seen)":\s*("[^"]*"|[\d.]+)/g, "");

const PATHS = (role) => { const V = variant("S2"); return GETS.filter((r) => !NAMES_ROLES.test(r) && !(role === "admin" && COUNTS_PEOPLE.test(r))).flatMap((r) => { const p = fillPath(r, V); return [p, `${p}?${probeQuery(V)}`]; }); };
async function readAll(who, paths) {
  const out = new Map();
  for (let i = 0; i < paths.length; i += 6) await Promise.all(paths.slice(i, i + 6).map(async (p) => { const r = await ctx.sweepGet(p, who); out.set(p, `${r.status} ${plain(/^\/users(\?|$)/.test(p) ? r.text.replace(/"roles":\[[^\]]*\],?/g, "") : r.text)}`); }));
  return out;
}

for (const [who, role, extra] of COMBOS) {
  await check(`nothing carries over: ${role} who is also ${extra.join(", ")}: every GET route answers exactly what it answers someone who is only ${role}`, async () => {
    const paths = PATHS(role);
    await quiet(15_500); // which programs are deleted is remembered for 15 s (lib/deletedPrograms.ts); the writes before this changed it
    const before = await readAll(who, paths);
    const again = await readAll(who, paths); // what changes by itself
    give(who, extra);
    expect(held(who).split(",").length === extra.length + 1 && using(who) === role, `held ${held(who)}, using ${using(who)}`);
    const after = await readAll(who, paths);
    const steady = paths.filter((p) => before.get(p) === again.get(p));
    expect(steady.length > paths.length * 0.9, `only ${steady.length} of ${paths.length} answers are steady: ${paths.filter((p) => !steady.includes(p)).slice(0, 8).join(" ")}`);
    const bad = paths.filter((p) => (steady.includes(p) ? before.get(p) !== after.get(p) : before.get(p).slice(0, 3) !== after.get(p).slice(0, 3)));
    const show2 = (p) => { const [x, y] = [before.get(p), after.get(p)]; let i = 0; while (i < x.length && x[i] === y[i]) i++; return `${p.slice(0, 110)}\n      only ${role}: …${x.slice(Math.max(0, i - 30), i + 90)}\n      with more:   …${y.slice(Math.max(0, i - 30), i + 90)}`; };
    expect(!bad.length, `${bad.length} answers differ:\n   ${bad.slice(0, 12).map(show2).join("\n   ")}`);
  });

  await check(`nothing carries over: ${role} who is also ${extra.join(", ")}: every write route does exactly the same (answer by answer, and what is in the tables after them all)`, async () => {
    const tables = one(`select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split(",")
      .filter((t) => t && !/^(school_member_roles|platform_audit_log|user_activity_days|usage_events|platform_health_log|scheduled_job_runs)$/.test(t));
    const counts = () => sql(tables.map((t) => `select '${t} ' || count(*) from public."${t}"`).join(" union all ")).trim().split("\n").sort();
    const walk = async () => {
      const V = variant("S2");
      const answers = [];
      for (const l of WRITES.filter((x) => !PUBLIC_DOOR.test(x))) {
        const [m, rp] = l.split(" ");
        const r = await call(m, fillPath(rp, V), who, probeBody(V));
        answers.push(`${l} ${r.status} ${r.status < 300 ? "" : r.json?.code ?? ""}`); // a code in a success is a share code
      }
      await quiet(200);
      return { answers, counts: counts() };
    };
    const only = await walk();
    ctx.seed();
    give(who, extra);
    const more = await walk();
    const bad = only.answers.map((a, i) => [a, more.answers[i]]).filter(([a, b]) => a !== b).map(([a, b]) => `only ${role}: ${a}   with more: ${b}`);
    expect(!bad.length, `${bad.length} routes answer differently:\n   ${bad.slice(0, 15).join("\n   ")}`);
    const rows = only.counts.filter((c, i) => c !== more.counts[i]).map((c) => `${c} / ${more.counts.find((x) => x.split(" ")[0] === c.split(" ")[0])}`);
    expect(!rows.length, `the tables differ afterwards: ${rows.join(", ")}`);
  });
}

await check("nothing carries over at the database's own door: with the person's own token every table shows and accepts the same", async () => {
  const tables = one(`select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split(",");
  const h = (who) => ({ apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(u(who))}`, "Content-Type": "application/json", Prefer: "return=representation" });
  const look = async (who) => {
    const out = [];
    for (const t of tables) {
      const r = await fetch(`${PGRST}/${t}?select=*`, { headers: h(who) });
      const body = await r.text();
      out.push(`${t} ${r.status} ${r.status < 300 ? JSON.stringify(JSON.parse(body).map((x) => JSON.stringify(x)).sort()) : ""}`);
      const w = await fetch(`${PGRST}/${t}`, { method: "POST", headers: h(who), body: "{}" });
      out.push(`${t} insert ${w.status} ${(await w.text()).slice(0, 60)}`);
    }
    return out;
  };
  const seen = [];
  for (const [who, role, extra] of COMBOS) {
    const before = await look(who);
    give(who, extra);
    const after = await look(who);
    before.forEach((b, i) => { if (b !== after[i]) seen.push(`${role} (${who}): ${b.slice(0, 90)} -> ${after[i].slice(0, 90)}`); });
  }
  expect(!seen.length, `${seen.length} differ:\n   ${seen.join("\n   ")}`);
  // And the two new tables and the functions are closed to everyone with a browser.
  for (const t of ["school_member_roles", "school_member_privileges"]) for (const m of ["GET", "POST", "PATCH", "DELETE"]) {
    const r = await fetch(`${PGRST}/${t}?user_id=eq.${u("sOther")}`, { method: m, headers: h("sOther"), ...(m === "GET" || m === "DELETE" ? {} : { body: JSON.stringify({ user_id: u("sOther"), school_id: u("sA"), role: "admin" }) }) });
    expect(r.status >= 401 && r.status < 500, `${m} ${t}: ${r.status}`);
  }
  for (const [fn, body] of [["sq_switch_role", { p_user: u("sOther"), p_school: u("sA"), p_role: "admin" }], ["sq_add_member_role", { p_user: u("sOther"), p_school: u("sA"), p_role: "admin", p_use: true }], ["sq_set_member_roles", { p_user: u("sOther"), p_school: u("sA"), p_roles: ["admin"] }]]) {
    const r = await fetch(`${PGRST}/rpc/${fn}`, { method: "POST", headers: h("sOther"), body: JSON.stringify(body) });
    expect(r.status >= 401 && r.status < 500, `rpc ${fn}: ${r.status}`);
  }
});

// ── switching ───────────────────────────────────────────────────────────────

await check("switching: each role opens its own things and closes the other's, at once; only a role they have, only in the school they work in", async () => {
  give("sOther", ["admin"]);
  const users = () => call("GET", "/users", "sOther");
  expect((await users()).status === 403, "as a student they list the users");
  const sw = ok(await switchTo("sOther", "admin"), "to admin");
  expect(sw.role === "admin" && sw.home === "/dashboard/admin", JSON.stringify(sw));
  ok(await users(), "as an admin");
  ok(await call("POST", "/announcements", "sOther", { title: "By the admin", content: "x" }), "announce as admin", 201);
  ok(await switchTo("sOther", "student"), "back to student");
  expect((await users()).status === 403, "still an admin after switching back");
  expect((await call("POST", "/announcements", "sOther", { title: "By the student", content: "x" })).status === 403, "a student announces");
  for (const r of ["teacher", "staff", "parent"]) code(await switchTo("sOther", r), 404, "not_your_role", `to ${r}, which they aren't`);
  for (const r of ["super_admin", "platform_supervisor", "owner", "", null, ["admin"]]) expect((await switchTo("sOther", r)).status === 400, `to ${JSON.stringify(r)}`);
  code(await switchTo("sOther", "admin", "sB"), 409, "school_changed", "in a school they aren't working in");
  for (const who of ["super", "sup", "nos"]) expect([404, 409].includes((await switchTo(who, "admin")).status), `${who} became an admin of Alpha`);
  expect((await call("POST", "/me/active-role", null, { role: "admin", schoolId: u("sA") })).status === 401, "signed out");
  expect(using("sOther") === "student" && held("sOther") === "admin,student", `${using("sOther")} ${held("sOther")}`);
});

await check("a tab still showing the other role: its requests are refused, changing nothing (409 role_changed), and it hears which role is in use", async () => {
  give("sOther", ["admin"]);
  ok(await switchTo("sOther", "admin"), "to admin");
  const tab = (role) => ({ "x-sq-school": u("sA"), "x-sq-role": role });
  ok(await call("GET", "/users", "sOther", undefined, tab("admin")), "the admin tab");
  ok(await switchTo("sOther", "student", "sA", tab("admin")), "on the phone, to student");
  const r = await call("POST", "/announcements", "sOther", { title: "late", content: "x" }, tab("admin"));
  code(r, 409, "role_changed", "the old admin tab");
  expect(r.json.activeRole === "student", JSON.stringify(r.json));
  ok(await switchTo("sOther", "admin"), "to admin again");
  code(await call("POST", "/assignments/a_cS2/submissions", "sOther", { content: "x" }, tab("student")), 409, "role_changed", "the old student tab");
  ok(await call("GET", "/auth/me", "sOther", undefined, tab("student")), "who am I always answers");
  expect(one("select count(*) from announcements where title = 'late'") === "0", "the refused tab announced");
});

await check("two switches at once, and a switch while the role is taken away, never leave someone using a role they don't have", async () => {
  for (let i = 0; i < 6; i++) {
    give("sOther", ["admin", "staff"]);
    await Promise.all([switchTo("sOther", "admin"), switchTo("sOther", "staff"), setRoles("adminA", "sOther", ["student"], ["admin", "staff", "student"]), switchTo("sOther", "admin")]);
    expect(held("sOther").split(",").includes(using("sOther")), `round ${i}: using ${using("sOther")}, holds ${held("sOther")}`);
    expect(one(`select role from profiles where id = '${u("sOther")}'`) === using("sOther"), `round ${i}: profile and membership differ`);
    if (held("sOther") === "student") expect((await call("GET", "/users", "sOther")).status === 403, `round ${i}: still an admin in the server's memory`);
  }
});

await check("two schools: what they are in one is worth nothing in the other", async () => {
  // sTwo: student in both. Admin too, at Beta only.
  give("sTwo", ["admin"], "sB");
  code(await switchTo("sTwo", "admin"), 404, "not_your_role", "admin of Beta, in Alpha");
  expect((await call("GET", "/users", "sTwo")).status === 403, "lists Alpha's users");
  ok(await call("POST", "/me/active-school", "sTwo", { schoolId: u("sB") }), "to Beta");
  expect(using("sTwo", "sB") === "student", "arrives as " + using("sTwo", "sB"));
  ok(await switchTo("sTwo", "admin", "sB"), "admin at Beta");
  const list = ok(await call("GET", "/users", "sTwo"), "Beta's users");
  expect(!/sother@x\.test/.test(JSON.stringify(list)), "Alpha's people in Beta's list");
  expect((await call("GET", "/users/sOther/roles", "sTwo")).status === 404, "looks up roles of someone at Alpha");
  expect((await setRoles("sTwo", "sOther", ["admin"], ["student"])).status === 404 && held("sOther") === "student", "changed someone at Alpha");
  ok(await call("POST", "/me/active-school", "sTwo", { schoolId: u("sA") }), "back to Alpha");
  expect((await call("GET", "/users", "sTwo")).status === 403, "Beta's admin role came along to Alpha");
});

// ── choosing the roles ──────────────────────────────────────────────────────

await check("who may give roles: an admin using that role, for people of their school; nobody for themselves, nobody for the owner, never platform staff", async () => {
  for (const who of ["sOther", "tS2", "stf", "pOther", "nos", "sup", "adminB", null]) {
    const r = await setRoles(who, "sProg", ["admin", "student"], ["student"]);
    expect([401, 403, 404].includes(r.status) && held("sProg") === "student", `${who}: ${show(r)}`);
    expect([401, 403, 404].includes((await call("GET", "/users/sProg/roles", who)).status), `${who} reads them`);
  }
  // Holding admin is not using it.
  give("sOther", ["admin"]);
  expect((await setRoles("sOther", "sProg", ["admin"], ["student"])).status === 403, "a student who is also an admin, as a student");
  ok(await switchTo("sOther", "admin"), "as an admin");
  ok(await setRoles("sOther", "sProg", ["staff", "student"], ["student"]), "as an admin they may");
  expect((await setRoles("sOther", "sOther", ["admin", "teacher"], ["admin", "student"])).status === 400, "for themselves");
  code(await setRoles("sOther", "adminA", ["student"], ["admin"]), 403, "owner_role", "the owner's");
  code(await setRoles("adminA", "adminA", ["student"], ["admin"]), 403, "owner_role", "the owner stops being an admin");
  for (const who of ["sup", "super", "nos", "sB1"]) expect((await setRoles("adminA", who, ["admin"], [])).status === 404, `${who} was given a role`);
  for (const [roles, why] of [[[], "none"], [["owner"], "owner"], [["super_admin"], "super admin"], ["admin", "not a list"], [null, "null"], [["admin", { a: 1 }], "an object"]]) expect((await setRoles("adminA", "sProg", roles, ["staff", "student"])).status === 400, `roles ${why}`);
  code(await setRoles("adminA", "sProg", ["student", "parent"], ["staff", "student"]), 400, "parent_by_invitation", "parent without a child");
  expect(held("sProg") === "staff,student", held("sProg"));
});

await check("privileges are chosen per role, before it is given, and count only in that role; a refused choice changes nothing", async () => {
  const seen = ok(await call("GET", "/users/sOther/roles", "adminA"), "what they are");
  expect(seen.roles.join() === "student" && seen.privileges.teacher.some((f) => f.feature === "chat"), JSON.stringify(seen).slice(0, 300));
  const done = ok(await setRoles("adminA", "sOther", ["student", "teacher"], ["student"], { privileges: { teacher: { forum: false }, student: { notes: false } } }), "teacher without the forum");
  expect(done.privileges.teacher.find((f) => f.feature === "forum").own === false, JSON.stringify(done.privileges.teacher.find((f) => f.feature === "forum")));
  const forum = () => call("GET", "/forum/topics", "sOther"), notes = () => call("GET", "/notes", "sOther");
  expect((await forum()).status === 200 && (await notes()).status === 403, `as a student: forum ${(await forum()).status}, notes ${(await notes()).status}`);
  ok(await switchTo("sOther", "teacher"), "to teacher");
  expect((await forum()).status === 403 && (await notes()).status === 200, `as a teacher: forum ${(await forum()).status}, notes ${(await notes()).status}`);
  // Somebody else with the same role keeps what the school set.
  expect((await call("GET", "/forum/topics", "tS1")).status === 200, "another teacher lost the forum");
  for (const [privileges, why] of [[{ admin: { chat: false } }, "admin has no switches"], [{ staff: { chat: false } }, "a role they won't have"], [{ teacher: { nothing: true } }, "no such switch"], [{ teacher: { chat: "no" } }, "not on or off"], [{ student: { question_banks: true } }, "a teacher's switch for a student"], [[1], "a list"], ["x", "text"]]) {
    expect((await setRoles("adminA", "sOther", ["student", "teacher"], ["student", "teacher"], { privileges })).status === 400, why);
  }
  expect(one(`select string_agg(role || ':' || feature || ':' || is_enabled, ',' order by role) from school_member_privileges where user_id = '${u("sOther")}'`) === "student:notes:false,teacher:forum:false", "kept: " + one(`select string_agg(role || ':' || feature || ':' || is_enabled, ',' order by role) from school_member_privileges where user_id = '${u("sOther")}'`));
  // Taken away and given again: the old choice does not come back by itself.
  ok(await setRoles("adminA", "sOther", ["student"], ["student", "teacher"]), "no longer a teacher");
  expect(one(`select count(*) from school_member_privileges where user_id = '${u("sOther")}' and role = 'teacher'`) === "0", "the teacher's choices stayed");
});

await check("the owner's three powers: chosen with the admin role, only by the owner, worth something only while using it, gone with it", async () => {
  expect((await setRoles("adm2", "sOther", ["student", "admin"], ["student"], { powers: ["payouts"] })).status === 403 && held("sOther") === "student", "a plain admin gave a power");
  expect((await setRoles("adminA", "sOther", ["student", "teacher"], ["student"], { powers: ["payouts"] })).status === 400 && held("sOther") === "student", "a power without the admin role");
  const r = ok(await setRoles("adminA", "sOther", ["student", "admin"], ["student"], { powers: ["payouts"] }), "the owner");
  expect(r.powers.granted.join() === "payouts", JSON.stringify(r.powers));
  const pay = () => call("PUT", "/accounting/payment-instructions", "sOther", { paymentInstructions: "Pay me" });
  expect((await pay()).status === 403, "used as a student");
  ok(await switchTo("sOther", "admin"), "to admin");
  ok(await pay(), "used as an admin");
  ok(await setRoles("adminA", "sOther", ["student"], ["student", "admin"]), "no longer an admin");
  expect(one(`select count(*) from school_owner_power_grants where user_id = '${u("sOther")}'`) === "0" && (await pay()).status === 403, "the power outlived the role");
});

await check("two admins at once: the second one is told the roles changed, and nothing of theirs is saved", async () => {
  const [a, b] = await Promise.all([setRoles("adminA", "sOther", ["student", "staff"], ["student"]), setRoles("adm2", "sOther", ["student", "teacher"], ["student"], { privileges: { teacher: { chat: false } } })]);
  const won = [a, b].filter((r) => r.status === 200), lost = [a, b].filter((r) => r.status !== 200);
  expect(won.length === 1 && lost.length === 1, `${show(a)} / ${show(b)}`);
  code(lost[0], 409, "roles_changed", "the second");
  expect(held("sOther") === (a.status === 200 ? "staff,student" : "student,teacher"), held("sOther"));
  expect(lost[0].json.roles.length === 2, "it isn't told what they are now");
});

await check("two admins on the same person's switches: the second one, who saw the old ones, is told; nothing is put back", async () => {
  give("sOther", ["student", "staff"]);
  const open = async (by) => ok(await call("GET", `/users/sOther/roles`, by), "read").privileges;
  const seen = await open("adminA");
  ok(await setRoles("adm2", "sOther", ["student", "staff"], ["student", "staff"], { privileges: { staff: { chat: false } } }), "the first");
  const send = (forum, was) => setRoles("adminA", "sOther", ["student", "staff"], ["student", "staff"], { privileges: { staff: { ...Object.fromEntries(was.staff.map((f) => [f.feature, f.own ?? f.school])), forum } }, expectedPrivileges: { staff: was.staff } });
  code(await send(false, seen), 409, "roles_changed", "the second");
  const chat = () => one(`select is_enabled::text from school_member_privileges where user_id = '${u("sOther")}' and role = 'staff' and feature = 'chat'`);
  expect(chat() === "false", `chat is ${chat()} again`);
  ok(await send(false, await open("adminA")), "after looking again");
  expect(chat() === "false", "the first one's choice was lost after all");
});

await check("told: an extra role names the school, the role and how to use it, in the app and by e-mail, in their language; a role taken away too; a change of privileges alone says nothing", async () => {
  sql(`update profiles set locale = 'fr' where id = '${u("sOther")}'`);
  emails.length = 0;
  const notes = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('t', title, 'b', body, 'type', type) order by created_at), '[]') from notifications where user_id = '${u("sOther")}' and type like 'role%'`));
  ok(await setRoles("adminA", "sOther", ["student", "staff"], ["student"]), "staff too");
  await quiet(400);
  let n = notes();
  expect(n.length === 1 && /Alpha/.test(n[0].t + n[0].b) && /personnel/i.test(n[0].t + n[0].b), `one notice in French: ${JSON.stringify(n)}`);
  const mail = emails.filter((m) => String(m.to).toLowerCase() === "sother@x.test");
  expect(mail.length === 1 && /Alpha/.test(mail[0].html) && /personnel/i.test(mail[0].html), `one e-mail: ${mail.map((m) => m.subject)}`);
  ok(await setRoles("adminA", "sOther", ["student", "staff"], ["student", "staff"], { privileges: { staff: { chat: false } } }), "privileges only");
  await quiet(300);
  expect(notes().length === 1, "a notice about privileges");
  ok(await setRoles("adminA", "sOther", ["student"], ["student", "staff"]), "staff taken away");
  await quiet(400);
  n = notes();
  expect(n.length === 2, `the role taken away: ${JSON.stringify(n)}`);
});

// ── what ends with a role ───────────────────────────────────────────────────

await check("taking a role away ends what it gave and keeps the rest: a teacher's courses, a student's classes (their grades stay)", async () => {
  give("sOther", ["teacher", "staff"]);
  sql(`update courses set teacher_id = '${u("sOther")}' where id = '${u("cS1")}'`);
  ok(await setRoles("adminA", "sOther", ["student", "staff"], ["student", "teacher", "staff"]), "no longer a teacher");
  expect(one(`select coalesce(teacher_id::text, '-') from courses where id = '${u("cS1")}'`) === "-", "still the teacher of the course");
  const grades = () => one(`select count(*) from submissions where student_id = '${u("sOther")}'`);
  const g = grades(), active = () => one(`select count(*) from course_enrollments where student_id = '${u("sOther")}' and status = 'active'`);
  expect(active() !== "0", "their classes went with the teacher role");
  ok(await setRoles("adminA", "sOther", ["student"], ["student", "staff"]), "no longer staff");
  expect(active() !== "0", "their classes went with the staff role");
  ok(await setRoles("adminA", "sOther", ["parent", "teacher"].slice(1), ["student"]), "a teacher instead of a student");
  expect(active() === "0" && grades() === g, `classes ${active()}, work ${grades()} of ${g}`);
  expect(using("sOther") === "teacher" && one(`select role from profiles where id = '${u("sOther")}'`) === "teacher", `using ${using("sOther")}`);
});

await check("their number: one per school; a second role, and switching, leave it as it is; it follows once the role it stands for is gone", async () => {
  const no = () => one(`select member_number from school_member_numbers where user_id = '${u("sOther")}' and school_id = '${u("sA")}'`);
  const n = no();
  expect(/^AL-/.test(n), n);
  give("sOther", ["teacher", "staff"]);
  ok(await switchTo("sOther", "teacher"), "to teacher");
  expect(no() === n, `${n} became ${no()}`);
  ok(await setRoles("adminA", "sOther", ["teacher", "staff"], ["student", "teacher", "staff"]), "no longer a student");
  expect(no() === `T-${n}`, `a teacher now: ${no()}`);
  ok(await setRoles("adminA", "sOther", ["staff"], ["teacher", "staff"]), "staff only");
  expect(no() === `S-${n}`, `staff now: ${no()}`);
});

await check("suspended, removed: every role at once; back in the school with one role is one role", async () => {
  give("sOther", ["admin"]);
  ok(await switchTo("sOther", "admin"), "as an admin");
  const s = await call("PATCH", "/users/sOther/suspend", "adminA", { suspended: true });
  if (s.status !== 404) {
    ok(s, "suspend");
    expect((await call("GET", "/users", "sOther")).status === 403, "suspended, still an admin");
    expect((await switchTo("sOther", "student")).status === 403, "suspended, switches to the student");
    ok(await call("PATCH", "/users/sOther/suspend", "adminA", { suspended: false }), "back");
  }
  sql(`delete from school_memberships where user_id = '${u("sOther")}'`);
  expect(held("sOther") === "", `kept after leaving: ${held("sOther")}`);
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sOther")}', '${u("sA")}', 'student')`);
  expect(held("sOther") === "student", `came back with ${held("sOther")}`);
});

// ── not for yourself ────────────────────────────────────────────────────────

await check("not for yourself: a teacher or admin who also studies can't grade, mark, pay, excuse or certify themselves; another admin can, and so can the owner for themselves", async () => {
  give("sOther", ["admin", "teacher"]);
  const own = [
    ["grade", (by) => call("PATCH", `/submissions/${variant("S2").submission}/grade`, by, { grade: 99, feedback: "well done me" })],
    ["payment", (by) => call("POST", "/accounting/students/sOther/ledger", by, { kind: "payment", amountCents: 100, method: "cash", allowCredit: true })],
    ["discount", (by) => call("POST", "/accounting/students/sOther/ledger", by, { kind: "discount", amountCents: 100, description: "x", allowCredit: true })],
    ["attendance", (by) => call("PUT", "/courses/cS2/attendance/roll", by, { date: TODAY, entries: [{ studentId: u("sOther"), status: "present" }] })],
    ["past grade", (by) => call("POST", "/students/sOther/prior-grades", by, PAST)],
    ["past grade by file", (by) => call("POST", "/bulk-import/prior-grades/commit", by, { rows: [{ studentEmail: "sOther@x.test".toLowerCase(), ...PAST }] })],
    ["certificate", (by) => call("POST", "/certificates/issue", by, { studentId: u("sOther"), courseId: u("cS2"), title: "Me" })],
  ];
  const money = () => one(`select count(*) from tuition_ledger_entries where student_id = '${u("sOther")}'`), certs = () => one(`select count(*) from certificates where student_id = '${u("sOther")}'`);
  const [m0, c0, g0] = [money(), certs(), one(`select coalesce(grade::text, '-') from submissions where id = '${u(variant("S2").submission)}'`)];
  for (const role of ["admin", "teacher"]) {
    ok(await switchTo("sOther", role), role);
    for (const [what, go] of own) {
      const r = await go("sOther");
      // Refused for this very reason (a wrong address would answer 404 and prove nothing). The file answers row by row.
      if (what === "past grade by file") expect(role === "admin" ? r.json?.results?.[0]?.success === false && /about yourself/.test(r.json.results[0].error) : r.status === 403, `${role}: ${what}: ${show(r)}`);
      else if (role === "admin") code(r, 403, "own_record", `${role} did it for themselves (${what})`);
      else expect(r.status >= 400 && r.status < 500 && r.status !== 404, `${role} did it for themselves (${what}): ${show(r)}`);
    }
  }
  expect(money() === m0 && certs() === c0 && one(`select coalesce(grade::text, '-') from submissions where id = '${u(variant("S2").submission)}'`) === g0, "something of theirs changed");
  ok(await own[1][1]("adm2"), "another admin records it");
  ok(await own[0][1]("adm2"), "another admin grades it");
  ok(await own[3][1]("adm2"), "another admin marks them present");
  expect(ok(await own[5][1]("adm2"), "another admin's file").results[0].success === true, "another admin's file is refused");
});

/** A call with a token of one's own (an account opened with View as). */
const via = async (token, method, p, body) => {
  const res = await fetch(ctx.base + p, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
};

await check("not for yourself through someone else's account: an admin who also studies opens their teacher's account (View as) and still can't grade or mark themselves; others they can", async () => {
  give("sOther", ["admin"]);
  ok(await switchTo("sOther", "admin"), "to admin");
  const token = ok(await call("POST", "/admin/impersonate/tS2", "sOther", {}), "open the teacher's account").session.access_token;
  const sub = variant("S2").submission, graded = () => one(`select coalesce(grade::text, '-') || coalesce(graded_by::text, '-') from submissions where id = '${u(sub)}'`), g0 = graded();
  code(await via(token, "PATCH", `/submissions/${u(sub)}/grade`, { grade: 9 }), 403, "own_record", "graded themselves in the teacher's name");
  const roll = `/courses/${u("cS2")}/attendance/roll`;
  code(await via(token, "PUT", roll, { date: TODAY, entries: [{ studentId: u("sOther"), status: "present" }] }), 403, "own_record", "marked themselves present in the teacher's name");
  one(`delete from attendance where course_id = '${u("cS2")}'`);
  const all = await via(token, "PUT", roll, { date: TODAY, markAllPresent: true });
  expect(all.status === 200 && one(`select count(*) from attendance where course_id = '${u("cS2")}' and student_id = '${u("sOther")}'`) === "0", `everyone present, themselves too: ${show(all)}`);
  // The class's marks sent together with one's own line are not lost for it, and the roll says which line that is.
  const other = one(`select m.user_id from school_memberships m join courses c on c.school_id = m.school_id where c.id = '${u("cS2")}' and m.role = 'student' and m.user_id <> '${u("sOther")}' limit 1`);
  one(`insert into course_enrollments (course_id, student_id, status) values ('${u("cS2")}', '${other}', 'active') on conflict (course_id, student_id) do update set status = 'active'`);
  one(`delete from attendance where course_id = '${u("cS2")}'`);
  const both = await via(token, "PUT", roll, { date: TODAY, entries: [{ studentId: u("sOther"), status: "present" }, { studentId: other, status: "late" }] });
  const marks = one(`select coalesce(string_agg(student_id || ' ' || status, ','), 'none') from attendance where course_id = '${u("cS2")}'`);
  expect(!!other && both.status === 200 && marks === `${other} late`, `with one's own line in it: ${both.status} ${both.text.slice(0, 200)}, marked: ${marks}`);
  const mine = (await via(token, "GET", `${roll}?date=${TODAY}`)).json.students.filter((s) => s.own).map((s) => s.studentId);
  expect(mine.join() === u("sOther"), `the lines that are one's own: ${JSON.stringify(mine)}`);
  expect(graded() === g0, `the grade changed: ${g0} -> ${graded()}`);
});

await check("not for yourself: an application sent without signing in, with an admin's own address, is decided and paid off by another admin (or the owner)", async () => {
  const email = one(`select email from profiles where id = '${u("adm2")}'`);
  const apply = (id, mail, fee = "not_required") => one(`insert into student_applications (id, school_id, applicant_id, applicant_email, applicant_first_name, applicant_last_name, email_verified_at, status, fee_status, fee_amount_cents) values ('${id}', '${u("sA")}', null, '${mail}', 'Abe', 'Second', now(), 'under_review', '${fee}', 5000)`);
  const [free, owing, theirs] = ["aaaa0001-0000-4000-8000-000000000001", "aaaa0001-0000-4000-8000-000000000002", "aaaa0001-0000-4000-8000-000000000003"];
  apply(free, email.toLowerCase()); apply(owing, email.toLowerCase(), "awaiting_payment"); apply(theirs, "somebody.else@x.test");
  code(await call("PATCH", `/applications/${free}/status`, "adm2", { status: "approved" }), 403, "own_record", "approved their own application");
  const bulk = await call("POST", "/bulk/applications/status", "adm2", { ids: [free], status: "approved" });
  expect(bulk.json?.results?.[0]?.code === "own_record", `in a list: ${show(bulk)}`);
  code(await call("POST", `/applications/${owing}/fee-received`, "adm2", {}), 403, "own_record", "marked their own fee received");
  code(await call("POST", `/applications/${owing}/waive-fee`, "adm2", {}), 403, "own_record", "waived their own fee");
  expect(held("adm2") === "admin" && one(`select string_agg(status || fee_status, ',' order by id) from student_applications where id in ('${free}', '${owing}')`) === "under_reviewnot_required,under_reviewawaiting_payment", `something changed: ${held("adm2")}`);
  ok(await call("PATCH", `/applications/${theirs}/status`, "adm2", { status: "received" }), "somebody else's");
  ok(await call("PATCH", `/applications/${free}/status`, "adminA", { status: "approved" }), "another admin approves it");
  expect(held("adm2") === "admin,student", `holds ${held("adm2")}`);
});

await check("not for yourself: an admin who also studies can't let themselves in without the prerequisite; another admin can, and they can join what needs none", async () => {
  give("adm2", ["student"]);
  one(`update courses set program_id = null, prerequisite_course_id = '${u("cS1")}', prerequisite_approval = true where id = '${u("cS2")}'; update programs set prerequisite_program_id = '${u("progD")}', prerequisite_approval = true where id = '${u("progP")}'; update programs set deleted_at = null where id = '${u("progD")}'`);
  const taking = () => one(`select count(*) from course_enrollments where student_id = '${u("adm2")}'`);
  const course = (by) => call("POST", "/courses/cS2/enroll", by, { studentId: u("adm2"), prerequisiteOverride: true });
  const program = (by) => call("POST", "/programs/progP/enroll-student", by, { studentId: u("adm2"), prerequisiteOverride: true });
  code(await course("adm2"), 403, "own_record", "course");
  code(await program("adm2"), 403, "own_record", "program");
  expect(taking() === "0", `takes ${taking()} course(s)`);
  ok(await call("POST", "/courses/cS1/enroll", "adm2", { studentId: u("adm2") }), "a course that needs nothing");
  ok(await course("adminA"), "another admin, course");
  ok(await program("adminA"), "another admin, program");
});

// ── decided by the owner on 2026-12-31 ──────────────────────────────────────

/** An open tuition charge of 50.00, an application waiting for its fee and one waiting for a decision. */
const owes = (student, email, k) => {
  const [free, owing] = [`aaaa000${k}-0000-4000-8000-000000000001`, `aaaa000${k}-0000-4000-8000-000000000002`];
  for (const [id, fee] of [[free, "not_required"], [owing, "awaiting_payment"]]) one(`insert into student_applications (id, school_id, applicant_id, applicant_email, applicant_first_name, applicant_last_name, email_verified_at, status, fee_status, fee_amount_cents) values ('${id}', '${u("sA")}', ${student ? `'${u(student)}'` : "null"}, '${email}', 'Kid', 'Own', now(), 'under_review', '${fee}', 5000)`);
  return { free, owing };
};
const disputeOf = (student) => one(`insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, student_id, person_name, amount_cents, status) values ('${u("sA")}', 'dp_${student}', 'pi_${student}', 'tuition', '${u(student)}', 'X', 1000, 'needs_response') returning id`).split("\n")[0];

await check("one's own child, or a student one sponsors: money and admission are for another admin (or the owner); marking is allowed and written in the activity log", async () => {
  const sub = variant("S2").submission, mail = one(`select email from profiles where id = '${u("sOther")}'`);
  const familyLog = () => Number(one(`select count(*) from platform_audit_log where action = 'grade.own_family' and target_id = '${u("sOther")}' and school_id = '${u("sA")}'`));
  const ledger = () => one(`select count(*) || '/' || count(voided_at) from tuition_ledger_entries where student_id = '${u("sOther")}'`);
  const app = owes("sOther", mail, 5), dispute = disputeOf("sOther");
  ok(await call("POST", "/accounting/students/sOther/ledger", "adminA", { kind: "payment", amountCents: 700, method: "cash", allowCredit: true }), "a payment there");
  const entryId = one(`select id from tuition_ledger_entries where student_id = '${u("sOther")}' and amount_cents = 700`);
  const money = [
    ["approve", (by) => call("PATCH", `/applications/${app.free}/status`, by, { status: "approved" })],
    ["fee received", (by) => call("POST", `/applications/${app.owing}/fee-received`, by, {})],
    ["fee waived", (by) => call("POST", `/applications/${app.owing}/waive-fee`, by, {})],
    ["payment", (by) => call("POST", "/accounting/students/sOther/ledger", by, { kind: "payment", amountCents: 100, method: "cash", allowCredit: true })],
    ["discount", (by) => call("POST", "/accounting/students/sOther/ledger", by, { kind: "discount", amountCents: 100, description: "x", allowCredit: true })],
    ["void", (by) => call("POST", `/accounting/ledger/${entryId}/void`, by, { reason: "a mistake of mine" })],
    ["suspend", (by) => call("POST", `/accounting/disputes/${dispute}/suspend`, by, {})],
    ["lift", (by) => call("POST", "/users/sOther/lift-suspension", by, {})],
  ];
  const [l0, f0] = [ledger(), familyLog()];
  // Nobody's parent: another admin's marks are not in the log as such.
  ok(await call("PATCH", `/submissions/${sub}/grade`, "adm2", { grade: 5 }), "graded by an admin who isn't family");
  expect(familyLog() === f0, "logged for somebody who isn't family");
  const ties = [
    ["their parent", `insert into parent_student_links (parent_id, student_id) values ('${u("adm2")}', '${u("sOther")}')`, `delete from parent_student_links where parent_id = '${u("adm2")}'`],
    ["their sponsor", `insert into application_sponsors (application_id, school_id, first_name, last_name, email, phone, relationship, percent, sponsor_id, linked_student_id) values ('${app.free}', '${u("sA")}', 'Abe', 'Second', 'adm2@x.test', '1', 'friend', 50, '${u("adm2")}', '${u("sOther")}')`, null],
  ];
  for (const [what, tie, untie] of ties) {
    one(tie);
    for (const [name, go] of money) code(await go("adm2"), 403, "family_record", `${what}: ${name}`);
    const bulk = await call("POST", "/bulk/applications/status", "adm2", { ids: [app.free], status: "approved" });
    expect(bulk.json?.results?.[0]?.code === "family_record", `${what}, in a list: ${show(bulk)}`);
    expect(ledger() === l0 && one(`select string_agg(status || fee_status, ',' order by id) from student_applications where id in ('${app.free}', '${app.owing}')`) === "under_reviewnot_required,under_reviewawaiting_payment", `${what}: something changed`);
    const n = familyLog();
    ok(await call("PATCH", `/submissions/${sub}/grade`, "adm2", { grade: 6 }), `${what}: grading`);
    ok(await call("POST", "/students/sOther/prior-grades", "adm2", { ...PAST, course: `Calculus ${what}` }), `${what}: a past grade`, 201);
    expect(ok(await call("POST", "/bulk-import/prior-grades/commit", "adm2", { rows: [{ studentEmail: mail, ...PAST, course: `Physics ${what}` }] }), "file").results[0].success, `${what}: by file`);
    expect(familyLog() === n + 3, `${what}: ${familyLog() - n} of 3 marks in the log`);
    if (untie) one(untie);
  }
  const shown = ok(await call("GET", "/activity-log?action=grade.own_family", "adminA"), "the owner reads it");
  expect(JSON.stringify(shown).includes("grade.own_family"), show(shown).slice(0, 200));
  // One that ended is no tie any more.
  one(`update application_sponsors set ended_at = now()`);
  ok(await money[3][1]("adm2"), "after the sponsorship ended");
  // Named as the sponsor on an application whose account isn't linked yet.
  one(`update application_sponsors set ended_at = null, sponsor_id = null, linked_student_id = null, email = 'ADM2@x.test'`);
  code(await money[0][1]("adm2"), 403, "family_record", "the sponsor by address");
  // The owner may, for their own child too.
  one(`insert into parent_student_links (parent_id, student_id) values ('${u("adminA")}', '${u("sOther")}')`);
  for (const [name, go] of money.filter(([x]) => x !== "fee waived" && x !== "discount")) ok(await go("adminA"), `the owner: ${name}`, name === "payment" ? 201 : undefined);
});

await check("the admin role of another admin is the owner's to take away: by the dialog, by the old button, in a list; the owner, a school without one and the platform may", async () => {
  give("tS2", ["admin"]); give("stf", ["admin"]);
  const seen = async (by, who) => ok(await call("GET", `/users/${who}/roles`, by), "roles").mayEndAdmin;
  code(await setRoles("adm2", "tS2", ["teacher"], ["admin", "teacher"]), 403, "owner_ends_admins", "by the dialog");
  expect((await seen("adm2", "tS2")) === false && (await seen("adm2", "sOther")) === true && (await seen("adminA", "tS2")) === true, "what the dialog is told");
  ok(await setRoles("adm2", "tS2", ["admin", "teacher", "staff"], ["admin", "teacher"]), "another role beside it");
  ok(await setRoles("adm2", "tS2", ["admin"], ["admin", "staff", "teacher"]), "the other roles away");
  code(await call("PATCH", "/users/tS2/role", "adm2", { role: "teacher" }), 403, "owner_ends_admins", "by the old way");
  const bulk = await call("POST", "/bulk/users/role", "adm2", { ids: [u("tS2")], role: "teacher" });
  expect(bulk.status !== 200 || bulk.json?.results?.[0]?.ok !== true, `in a list: ${show(bulk)}`);
  expect((await call("DELETE", "/users/tS2", "adm2")).status >= 400 && held("tS2") === "admin", `holds ${held("tS2")}`);
  ok(await setRoles("adminA", "tS2", ["teacher"], ["admin"]), "the owner");
  one(`update schools set owner_id = null where id = '${u("sA")}'`);
  ok(await setRoles("adm2", "stf", ["staff"], ["admin", "staff"]), "a school without an owner");
  expect(held("stf") === "staff" && held("tS2") === "teacher", "left with " + held("stf"));
});

await check("suspended over a payment: closed as a student and parent, open at work; the database says the same; nobody lifts their own", async () => {
  const dbSays = (who) => sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${u(who)}","role":"authenticated"}', true); select 'R=' || coalesce(public.current_user_role(), 'none') || (public.current_user_school_id() is not null); commit`).match(/R=(\S+)/)?.[1];
  give("sOther", ["admin", "teacher"]); give("tS2", ["student"]); give("adminA", ["student"]);
  expect(using("sOther") === "student", using("sOther"));
  const [d, dT, dO] = [disputeOf("sOther"), disputeOf("tS2"), disputeOf("adminA")];
  const list = ok(await call("GET", "/accounting/disputes", "adm2"), "disputes").disputes, can = (id) => list.find((x) => x.id === id)?.canSuspend;
  expect(can(d) && can(dT) && can(dO) === false, `can suspend: ${[can(d), can(dT), can(dO)]}`);
  expect((await call("POST", `/accounting/disputes/${dO}/suspend`, "adm2", {})).status >= 400, "the owner was suspended");
  ok(await call("POST", `/accounting/disputes/${d}/suspend`, "adm2", {}), "suspend");
  // They were in the student profile: moved to their work at once.
  expect(using("sOther") === "admin" && (await call("GET", "/users", "sOther")).status === 200, `left in ${using("sOther")}`);
  expect(dbSays("sOther") === "admintrue", `the database at work: ${dbSays("sOther")}`);
  code(await switchTo("sOther", "student"), 403, "member_suspended", "to the student profile");
  ok(await switchTo("sOther", "teacher"), "to the teacher profile"); expect((await call("GET", "/courses", "sOther")).status === 200, "the teacher's courses");
  const mine = ok(await call("GET", "/me/schools", "sOther"), "schools").schools.find((x) => x.schoolId === "sA" || x.schoolId === u("sA"));
  expect(mine && !mine.suspended, `their school shows as closed: ${JSON.stringify(mine)}`);
  ok(await call("POST", "/me/active-school", "sOther", { schoolId: u("sA") }), "into the school");
  // A profile row that still says student: closed, and coming in again moves them to work.
  one(`update profiles set role = 'student' where id = '${u("sOther")}'; update school_memberships set role = 'student' where user_id = '${u("sOther")}' and school_id = '${u("sA")}'`);
  await quiet(200); expect(dbSays("sOther") === "nonefalse", `the database as a student: ${dbSays("sOther")}`);
  ok(await call("POST", "/me/active-school", "sOther", { schoolId: u("sA") }), "in again"); expect(using("sOther") === "admin", `in as ${using("sOther")}`);
  // Their own suspension is not theirs to lift.
  code(await call("POST", "/users/sOther/lift-suspension", "sOther", {}), 403, "own_record", "lifted their own");
  // The work gone: nothing open is left, until the suspension is lifted.
  ok(await setRoles("adminA", "sOther", ["student"], ["admin", "student", "teacher"]), "a student only");
  code(await call("GET", "/courses", "sOther"), 403, "member_suspended", "a suspended student");
  code(await call("POST", "/me/active-school", "sOther", { schoolId: u("sA") }), 403, "member_suspended", "came in");
  ok(await setRoles("adm2", "sOther", ["student", "staff"], ["student"]), "made staff"); expect(using("sOther") === "staff", `made staff, left in ${using("sOther")}`);
  ok(await call("POST", "/users/sOther/lift-suspension", "adm2", {}), "lift"); ok(await switchTo("sOther", "student"), "the student profile again");
  // Notices: what is for their work still comes, what is for the student doesn't.
  ok(await call("POST", `/accounting/disputes/${dT}/suspend`, "adm2", {}), "the teacher, as a student"); expect(using("tS2") === "teacher" && (await call("GET", "/courses", "tS2")).status === 200, "the teacher's work");
});

await check("nobody gives themselves a role by inviting their own address: refused when sent (single, list, file) and when opened; the owner may, and another admin may", async () => {
  const mine = one(`select email from profiles where id = '${u("adm2")}'`);
  code(await call("POST", "/invitations", "adm2", { email: mine.toUpperCase(), role: "teacher" }), 400, "own_invite", "invited themselves");
  const list = await call("POST", "/invitations/bulk", "adm2", { rows: [{ email: mine, role: "staff" }] });
  expect(list.json?.results?.[0]?.code === "own_invite", `the list: ${show(list)}`);
  const file = await call("POST", "/bulk-import/students/commit", "adm2", { rows: [{ email: mine, firstName: "Abe", lastName: "Second" }] });
  expect(file.status < 500 && file.json?.results?.[0]?.success === false, `the file: ${show(file)}`);
  // One sent before this rule.
  one(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at) values ('${mine}', 'teacher', '${u("sA")}', '${u("adm2")}', 'pending', 'own-old-token-0123456789', now() + interval '1 day')`);
  code(await call("POST", "/invitations/accept/own-old-token-0123456789", "adm2", {}), 403, "own_invite", "opened their own invitation");
  expect(held("adm2") === "admin", `holds ${held("adm2")}`);
  one(`update invitations set invited_by = '${u("adminA")}' where token = 'own-old-token-0123456789'`);
  ok(await call("POST", "/invitations/accept/own-old-token-0123456789", "adm2", {}), "another admin's invitation");
  expect(held("adm2") === "admin,teacher", `holds ${held("adm2")}`);
  const owner = await call("POST", "/invitations", "adminA", { email: one(`select email from profiles where id = '${u("adminA")}'`), role: "staff" });
  expect(owner.status === 201, `the owner: ${show(owner)}`);
});

await check("no role left to study with: their classes and program chat end, also when student went first and staff later", async () => {
  give("sOther", ["staff"]);
  ok(await setRoles("adminA", "sOther", ["staff"], ["staff", "student"]), "staff only");
  const active = () => one(`select count(*) from course_enrollments where student_id = '${u("sOther")}' and status = 'active' and course_id in (select id from courses where school_id = '${u("sA")}')`);
  const chats = () => one(`select count(*) from chat_channel_members m join chat_channels c on c.id = m.channel_id where m.user_id = '${u("sOther")}' and c.type = 'program' and c.school_id = '${u("sA")}'`);
  expect(active() !== "0" && chats() !== "0", "staff may study: their classes stay");
  ok(await setRoles("adminA", "sOther", ["teacher"], ["staff"]), "teacher only");
  expect(active() === "0" && chats() === "0", `classes ${active()}, program chats ${chats()}`);
});

await check("an admin who teaches a course themselves runs its live class with the admin role; using their student role they can't", async () => {
  one(`update courses set teacher_id = '${u("adm2")}' where id = '${u("cP2")}'`);
  give("adm2", ["student"]);
  const s = await call("POST", "/video/sessions", "adm2", { course_id: u("cP2") });
  expect(s.status < 300, `start: ${show(s)}`);
  ok(await call("GET", `/video/sessions?course_id=${u("cP2")}`, "adm2"), "their live class");
  ok(await switchTo("adm2", "student"), "to student");
  const r = await call("GET", `/video/sessions?course_id=${u("cP2")}`, "adm2");
  expect(r.status === 403, `as a student: ${show(r)}`);
});

await check("the live door to course forums closes with the student role: nothing to read there while they use another one", async () => {
  const h = () => ({ apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(u("sOther"))}` });
  const read = async () => (await (await fetch(`${PGRST}/forum_comments?select=id,topic_id`, { headers: h() })).json()).filter((c) => [u("ft_cS2"), u("ft_progP")].includes(c.topic_id)).length;
  const student = await read();
  expect(student > 0, "a student reads their course's forum");
  give("sOther", ["staff"]);
  expect((await read()) === student, "still using student");
  ok(await switchTo("sOther", "staff"), "to staff");
  expect((await read()) === 0, "the comments are still there as staff");
});

await check("a teacher's figures and their students' latest work are for the teacher role: refused while using another one", async () => {
  give("tS2", ["staff", "student", "parent"]);
  const mine = await call("GET", "/dashboard/teacher/stats", "tS2");
  expect(mine.status === 200 && mine.json?.totalStudents > 0 && mine.json?.recentActivity?.length > 0, `as teacher: ${show(mine)}`);
  for (const role of ["staff", "student", "parent"]) {
    ok(await switchTo("tS2", role), `to ${role}`);
    const r = await call("GET", "/dashboard/teacher/stats", "tS2");
    expect(r.status === 403, `as ${role}: ${show(r)}`);
  }
});

await check("announcements of the courses someone takes as a student stay in the student role, also when the school switched them off for students", async () => {
  const seen = async (path = "/announcements") => (await call("GET", path, "sOther")).text.includes("QX_cS2_ann");
  expect(await seen(), "as a student");
  give("sOther", ["staff"]);
  ok(await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "student", feature: "announcements", enabled: false }), "off for students");
  expect(!(await seen()), "off for students");
  ok(await switchTo("sOther", "staff"), "to staff");
  expect((await call("GET", "/announcements", "sOther")).text.includes("QX_schoolA_ann"), "staff read the school's own");
  expect(!(await seen()) && !(await seen(`/announcements?courseId=${u("cS2")}`)), "their course's announcements are there as staff");
});

await check("a program's chat is the student's: closed (list, messages, posting, the live door) while they use another role, and no notices once they stopped taking it", async () => {
  const live = async (who) => (await (await fetch(`${PGRST}/chat_messages?select=id&channel_id=eq.${u("chP")}&sender_id=neq.${u(who)}`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(u(who))}` } })).json()).length;
  const doors = async () => [
    (await call("GET", "/chat/channels", "sOther")).text.includes("\"chP\""),
    (await call("GET", `/chat/channels/${u("chP")}/messages`, "sOther")).status === 200,
    (await call("POST", `/chat/channels/${u("chP")}/messages`, "sOther", { content: "hello" })).status < 300,
    (await live("sOther")) > 0,
  ].join();
  ok(await call("POST", `/chat/channels/${u("chP")}/messages`, "tP", { content: "welcome" }), "the teacher writes");
  expect((await doors()) === "true,true,true,true", `as a student: ${await doors()}`);
  give("sOther", ["staff", "admin"]);
  for (const role of ["staff", "admin"]) {
    ok(await switchTo("sOther", role), `to ${role}`);
    expect((await doors()) === "false,false,false,false", `as ${role}: ${await doors()}`);
  }
  // A teacher of the program who also studies keeps the room they teach in.
  give("tP", ["student"]);
  expect((await call("GET", `/chat/channels/${u("chP")}/messages`, "tP")).status === 200 && (await live("tP")) > 0, "the program's teacher was shut out");
  // Dropped from the program: no notices of it, whatever else they are.
  const notices = () => Number(one(`select count(*) from notifications where user_id = '${u("sOther")}' and type = 'chat_message' and metadata->>'channelId' = '${u("chP")}'`));
  one(`update course_enrollments set status = 'dropped' where student_id = '${u("sOther")}'; delete from notifications where user_id = '${u("sOther")}'`);
  ok(await call("POST", `/chat/channels/${u("chP")}/messages`, "tP", { content: "for the program" }), "the teacher writes");
  await quiet();
  expect(notices() === 0, `${notices()} notice(s) to someone who no longer takes it`);
});

await check("the teacher of a course is not one of its students, whichever comes first", async () => {
  give("tS2", ["student"]);
  give("sOther", ["teacher"]);
  const e = await call("POST", "/courses/cS2/enroll", "adminA", { studentId: u("tS2") });
  expect(e.status >= 400 && e.status < 500 && one(`select count(*) from course_enrollments where course_id = '${u("cS2")}' and student_id = '${u("tS2")}'`) === "0", `enrolled its own teacher: ${show(e)}`);
  const c = await call("PATCH", "/courses/cS2", "adminA", { teacherId: u("sOther") });
  expect(c.status >= 400 && c.status < 500 && one(`select teacher_id from courses where id = '${u("cS2")}'`) === u("tS2"), `a student became its teacher: ${show(c)}`);
});

// ── lists, figures, records ─────────────────────────────────────────────────

await check("staff who are also students study in their student profile: the staff menu has no study pages, and has them again for a former student", async () => {
  give("sOther", ["staff"]);
  ok(await switchTo("sOther", "staff"), "to staff");
  expect(ok(await call("GET", "/permissions/my", "sOther"), "mine").studies === false, "the staff menu shows the study pages, which only send them to the other profile");
  ok(await switchTo("sOther", "student"), "back");
  expect(ok(await call("GET", "/permissions/my", "sOther"), "mine").studies === undefined, "a student is asked whether they study");
});

await check("lists: someone with two roles shows under both, once each, with every role named; filters and counts agree", async () => {
  give("sOther", ["staff"]);
  give("tS2", ["staff"]);
  const listOf = async (role) => { const r = ok(await call("GET", `/users?role=${role}`, "adminA"), role); return r.users ?? r; };
  for (const [role, who] of [["student", "sOther"], ["staff", "sOther"], ["teacher", "tS2"], ["staff", "tS2"]]) {
    const rows = (await listOf(role)).filter((x) => x.id === who || x.id === u(who));
    expect(rows.length === 1, `${who} under ${role}: ${rows.length} times`);
    expect((rows[0].roles ?? []).length === 2, `${who} under ${role} names ${JSON.stringify(rows[0].roles)}`);
  }
  expect(!(await listOf("teacher")).some((x) => x.id === "sOther" || x.id === u("sOther")), "sOther under teachers");
});

await check("figures and records say which role: activity per role with each person once in the total, and the audit log names the role used", async () => {
  sql("delete from user_activity_days");
  give("sOther", ["admin"]);
  ok(await call("GET", "/courses/my", "sOther"), "as a student");
  ok(await switchTo("sOther", "admin"), "to admin");
  ok(await call("GET", "/users", "sOther"), "as an admin");
  ok(await call("POST", "/announcements", "sOther", { title: "From the admin", content: "x" }), "announce", 201);
  await quiet(400);
  ok(await call("GET", "/users", "adminA"), "the reader is counted too: before reading, not during");
  await quiet(400);
  const day = ok(await call("GET", "/admin/activity?range=day", "adminA"), "activity");
  const mine = day.active.people.filter((p) => p.id === "sOther" || p.id === u("sOther"));
  expect(mine.map((p) => p.role).sort().join() === "admin,student", `lines for them: ${JSON.stringify(mine)}`);
  const sum = Object.values(day.active.byRole).reduce((a, b) => a + b, 0);
  expect(day.active.total === sum - 1, `total ${day.active.total}, per role ${JSON.stringify(day.active.byRole)}`);
  expect(day.series.days.at(-1).total === day.active.total, `the day's bar says ${day.series.days.at(-1).total}`);
  const asStudent = ok(await call("GET", "/admin/activity?range=day&role=student", "adminA"), "students only");
  expect(asStudent.active.people.every((p) => p.role === "student"), "another role under students");
  const roles = one(`select coalesce(string_agg(distinct action || ':' || coalesce(metadata->>'as_role', '-'), ' '), '') from platform_audit_log where performed_by = '${u("sOther")}'`);
  expect(/user\.role_switched/.test(roles) && !/:-/.test(roles), `audit lines without a role: ${roles}`);
});

await check("deleting: someone with several roles isn't deleted from one of their lists by an admin's bulk action or button unseen; the platform is told", async () => {
  give("sOther", ["admin"]);
  const r = await call("DELETE", "/users/sOther", "adm2", { confirm: true, password: "x" });
  expect(r.status >= 400 && r.status < 500 && one(`select count(*) from profiles where id = '${u("sOther")}'`) === "1", `deleted an admin through the student list: ${show(r)}`);
});

await check("approved while their role changes: someone without a role who is made staff at that very moment is a student too, not enrolled without being one", async () => {
  const id = "00000000-0000-4000-b000-0000000a11e1";
  // The other admin's change lands between the decision and what follows from it.
  sql(`delete from school_member_roles where user_id = '${u("nos")}'; delete from school_memberships where user_id = '${u("nos")}'; update profiles set role = null, school_id = null where id = '${u("nos")}';
       delete from student_applications where id = '${id}';
       insert into student_applications (id, school_id, applicant_id, applicant_email, applicant_first_name, applicant_last_name, email_verified_at, status, fee_status, fee_amount_cents)
         values ('${id}', '${u("sA")}', '${u("nos")}', 'nos@x.test', 'Nia', 'Nowhere', now(), 'under_review', 'not_required', 0);
       insert into application_course_selections (application_id, course_id) values ('${id}', '${u("cS2")}');
       create or replace function qx_meanwhile() returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$ begin
         if new.id = '${id}' and new.status = 'approved' and old.status <> 'approved' then perform sq_add_member_role(new.applicant_id, new.school_id, 'staff', true); end if; return new; end $f$;
       create trigger qx_meanwhile after update on student_applications for each row execute function qx_meanwhile()`);
  try {
    await quiet(100);
    ok(await call("PATCH", `/applications/${id}/status`, "adminA", { status: "approved" }), "approve");
    const enrolled = one(`select count(*) from course_enrollments where student_id = '${u("nos")}' and course_id = '${u("cS2")}' and status = 'active'`);
    expect(held("nos") === "staff,student" && using("nos") === "staff" && enrolled === "1", `holds ${held("nos")}, uses ${using("nos")}, enrolled ${enrolled}`);
  } finally {
    sql(`drop trigger if exists qx_meanwhile on student_applications; drop function if exists qx_meanwhile()`);
  }
});

await check("a notice follows the switches of the role it is for: grades closed to parents or students stay closed to one who is also a teacher or staff", async () => {
  const child = "S2", sub = variant(child).submission, kid = "sOther";
  const parents = one(`select coalesce(string_agg(parent_id::text, ','), '') from parent_student_links where student_id = '${u(kid)}'`);
  if (!parents.includes(u("pOther"))) sql(`insert into parent_student_links (parent_id, student_id) values ('${u("pOther")}', '${u(kid)}')`);
  give("pOther", ["teacher"]);
  give(kid, ["teacher"]);
  const told = (who) => Number(one(`select count(*) from notifications where user_id = '${u(who)}' and type = 'grade'`));
  const grade = async (n) => { ok(await call("PATCH", `/submissions/${sub}/grade`, "adm2", { grade: n }), "graded"); await quiet(500); };
  const [p0, k0] = [told("pOther"), told(kid)];
  await grade(7);
  const [p1, k1] = [told("pOther"), told(kid)];
  expect(p1 > p0 && k1 > k0, `open to both, yet parent ${p0} -> ${p1}, student ${k0} -> ${k1}`);
  for (const role of ["parent", "student"]) sql(`insert into role_permissions (school_id, role, feature, is_enabled) values ('${u("sA")}', '${role}', 'grades', false) on conflict (school_id, role, feature) do update set is_enabled = false`);
  await quiet(15_500); // the school's switches are remembered for 15 s
  await grade(8);
  expect(told("pOther") === p1 && told(kid) === k1, `closed to both, yet parent ${p1} -> ${told("pOther")}, student ${k1} -> ${told(kid)}`);
});

await check("staff taking down a resource an admin shared are told it wasn't done", async () => {
  const id = ok(await call("POST", "/school-resources", "adm2", { title: "Handbook", resourceType: "link", externalUrl: "https://example.org/h" }), "shared", 201).id;
  const r = await call("DELETE", `/school-resources/${id}`, "stf");
  expect(r.status === 404 && one(`select count(*) from school_resources where title = 'Handbook'`) === "1", `answered ${show(r)}`);
  expect((await call("DELETE", `/school-resources/${id}`, "adm2")).status === 204, "the admin takes it down");
});

await check("the parent role taken away at one school, still staff there and the child's parent at another: that school's grades and receipts stop", async () => {
  const kid = "sOther", sub = variant("S2").submission, address = "pother@x.test";
  sql(`insert into parent_student_links (parent_id, student_id) select '${u("pOther")}', '${u(kid)}' where not exists (select 1 from parent_student_links where parent_id = '${u("pOther")}' and student_id = '${u(kid)}')`);
  give("pOther", ["staff"]);
  give("pOther", ["parent"], "sB"); // the link between the two stays: Beta still needs it
  give(kid, ["student"], "sB");
  const told = () => Number(one(`select count(*) from notifications where user_id = '${u("pOther")}' and type = 'grade'`));
  const pay = async (n) => { const e = ok(await call("POST", `/accounting/students/${kid}/ledger`, "adm2", { kind: "payment", amountCents: n, method: "cash", allowCredit: true }), "payment"); return e.entry?.id ?? e.id; };
  const receipt = async (n) => { const id = await pay(n); emails.length = 0; ok(await call("POST", `/tuition/receipts/${id}/email`, "adm2", { includeParents: true }), "receipt"); await quiet(300); return emails.filter((m) => String(m.to).toLowerCase() === address).length; };
  const grade = async (n) => { const t0 = told(); ok(await call("PATCH", `/submissions/${sub}/grade`, "adm2", { grade: n }), "graded"); await quiet(500); return told() - t0; };
  expect((await grade(7)) === 1 && (await receipt(100)) === 1, "as their parent they hear of it");
  ok(await setRoles("adminA", "pOther", ["staff"], ["parent", "staff"]), "no longer a parent here");
  expect((await grade(8)) === 0, "still sent the child's grade");
  expect((await receipt(200)) === 0, "still sent the child's receipt");
});

// ── ways in and out, half done or crossing ──────────────────────────────────

await check("in and out: the parent role taken away while the database stumbles: never a parent no more who still has the children, nor an invitation left to come back with", async () => {
  allow500();
  give("tS1", ["parent"]);
  sql(`insert into parent_student_links (parent_id, student_id) values ('${u("tS1")}', '${u("sOther")}') on conflict do nothing;
       insert into invitations (email, role, school_id, invited_by, status, token, expires_at) select email, 'staff', '${u("sA")}', '${u("adminA")}', 'pending', md5(random()::text) || md5(random()::text), now() + interval '5 days' from profiles where id = '${u("tS1")}'`);
  const links = () => one(`select count(*) from parent_student_links where parent_id = '${u("tS1")}'`);
  const open = () => one(`select count(*) from invitations i join profiles p on p.email = i.email where p.id = '${u("tS1")}' and i.status = 'pending' and i.expires_at > now()`);
  gw.fault = (service, m, p) => ((m === "DELETE" && /^\/parent_student_links/.test(p)) || (m === "PATCH" && /^\/invitations/.test(p)) ? "fail" : null);
  await setRoles("adminA", "tS1", ["teacher"], ["teacher", "parent"]); gw.fault = null;
  expect(held("tS1") === "parent,teacher" ? links() === "1" : links() === "0" && open() === "0", `roles ${held("tS1")}, children ${links()}, open invitations ${open()}`);
});

await check("in and out: the platform's team and back: the role given then is the only one, an old one doesn't come back with it", async () => {
  give("sOther", ["admin", "teacher"]);
  const to = (role) => call("PATCH", `/super-admin/users/${u("sOther")}/role`, "super", { role });
  ok(await to("super_admin"), "to the platform");
  ok(await to("student"), "a student again");
  expect(held("sOther") === "student", "they also got back: " + held("sOther"));
  expect((await switchTo("sOther", "admin")).status === 404, "and can use it");
});

await check("in and out: many at once, or from the console: a student who becomes a teacher is no longer in their classes; their work stays", async () => {
  const active = (w) => one(`select count(*) from course_enrollments where student_id = '${u(w)}' and status = 'active'`);
  const work = one(`select count(*) from submissions where student_id = '${u("sOther")}'`);
  expect(active("sOther") !== "0" && active("sOne") !== "0", "seed");
  ok(await call("POST", "/bulk/users/role", "adminA", { ids: [u("sOther")], role: "teacher" }), "bulk");
  expect(held("sOther") === "teacher" && active("sOther") === "0", `${held("sOther")}, still in ${active("sOther")} classes`);
  expect(one(`select count(*) from submissions where student_id = '${u("sOther")}'`) === work, "work gone");
  ok(await call("PATCH", `/super-admin/users/${u("sOne")}/role`, "super", { role: "admin" }), "console");
  expect(active("sOne") === "0", `still in ${active("sOne")} classes`);
});

await check("in and out: approved while they were made staff a moment ago: a student as well, not somebody in the classes who isn't one", async () => {
  sql(`insert into student_applications (id, school_id, program_id, applicant_id, applicant_email, applicant_first_name, applicant_last_name, status, kind, fee_status)
       select '77777777-7777-4777-8777-777777777777', '${u("sA")}', '${u("progP")}', p.id, p.email, 'Nia', 'Nowhere', 'submitted', 'application', 'not_required' from profiles p where p.id = '${u("nos")}';
       update profiles set role = null where id = '${u("nos")}'`);
  gw.fault = (service, m, p) => { if (m === "PATCH" && /^\/student_applications/.test(p)) { gw.fault = null; one(`select sq_add_member_role('${u("nos")}', '${u("sA")}', 'staff', true)`); } return null; };
  ok(await call("PATCH", "/applications/77777777-7777-4777-8777-777777777777/status", "adminA", { status: "approved" }), "approve"); gw.fault = null;
  expect(held("nos") === "staff,student" && using("nos") === "staff", `${held("nos")}, using ${using("nos")}`);
});

await check("in and out: someone from before there were memberships: a second role is added to what they are, not put in its place", async () => {
  sql(`delete from school_memberships where user_id = '${u("stf")}'; update profiles set school_id = '${u("sA")}', role = 'staff' where id = '${u("stf")}'; delete from school_memberships where user_id = '${u("stf")}'`);
  expect(held("stf") === "" && one(`select role from profiles where id = '${u("stf")}'`) === "staff", "the case");
  give("stf", ["student"]);
  expect(held("stf") === "staff,student" && using("stf") === "staff", `${held("stf")}, using ${using("stf")}`);
});

await check("in and out: an owner whose profile lost its role gets the admin role back when they sign in, beside what else they are", async () => {
  sql(`update schools set owner_id = '${u("stf")}' where id = '${u("sA")}'; update profiles set role = null, school_id = null where id = '${u("stf")}';
       delete from school_member_roles where user_id = '${u("stf")}'; insert into school_memberships (user_id, school_id, role) values ('${u("stf")}', '${u("sA")}', 'staff') on conflict (user_id, school_id) do update set role = 'staff';
       insert into school_member_roles (user_id, school_id, role) values ('${u("stf")}', '${u("sA")}', 'staff') on conflict do nothing`);
  expect(held("stf") === "staff" && one(`select coalesce(role, '-') from profiles where id = '${u("stf")}'`) === "-", "the case");
  ok(await call("GET", "/auth/me", "stf"), "sign in");
  expect(held("stf") === "admin,staff" && using("stf") === "admin", `${held("stf")}, using ${using("stf")}`);
});

await check("in and out: a role that arrives while another admin changes 'the' role isn't lost unseen", async () => {
  gw.fault = (service, m, p) => { if (/rpc\/sq_set_member_role/.test(p)) { gw.fault = null; give("stf", ["teacher"]); } return null; };
  const r = await call("PATCH", `/users/${u("stf")}/role`, "adminA", { role: "admin" }); gw.fault = null;
  expect(r.status === 409 && held("stf") === "staff,teacher", `${show(r)}; ${held("stf")}`);
});

// ── half done, held but not in use, a second server ─────────────────────────

await check("a role that arrives while another admin changes 'the' role: the change is refused, and nothing of the teacher's was taken for it", async () => {
  gw.fault = (service, m, p) => { if (m === "GET" && /^\/school_memberships\?select=school_id%2Crole%2Ccreated_at|^\/school_memberships\?select=school_id,role,created_at/.test(p)) { gw.fault = null; give("tS2", ["staff"]); } return null; };
  const r = await call("PATCH", `/users/${u("tS2")}/role`, "adminA", { role: "student" }); gw.fault = null;
  expect(r.status === 409 && held("tS2") === "staff,teacher", `${show(r)}; ${held("tS2")}`);
  expect(one(`select count(*) from courses where teacher_id = '${u("tS2")}'`) !== "0", "refused, but their courses have no teacher any more");
});

await check("the platform's delete: someone who is an admin somewhere isn't deleted because they use another role now", async () => {
  give("stf", ["admin"]);
  give("sDrop", ["admin"], "sB");
  for (const who of ["stf", "sDrop"]) {
    const r = await call("DELETE", `/users/${u(who)}`, "super", { confirmPayments: true });
    expect(r.status === 403 && one(`select count(*) from profiles where id = '${u(who)}'`) === "1", `${who}: ${show(r)}`);
  }
});

await check("the letter to a new platform supervisor from a super admin without a name is in one language", async () => {
  sql(`update profiles set first_name = null, last_name = null, email = null where id = '${u("super")}'; update profiles set locale = 'es', role = null, school_id = null where id = '${u("nos")}'; delete from school_memberships where user_id = '${u("nos")}'`);
  emails.length = 0;
  ok(await call("POST", "/super-admin/platform-team/invite", "super", { email: "nos@x.test" }), "invite", 201);
  await quiet();
  const mail = JSON.stringify(emails);
  expect(/plataforma/.test(mail) && /superadministrador/.test(mail) && !/A super admin/.test(mail), mail.slice(0, 600));
});

await check("a teacher's own students: not those who only take a course of a program in Deleted programs", async () => {
  await quiet(15_500); // which programs are deleted is remembered for 15 s
  const list = ok(await call("GET", "/users?role=student", "tP"), "list").map((x) => u(x.id));
  expect(list.includes(u("sProg")) && !list.includes(u("sDel")), `sProg ${list.includes(u("sProg"))}, sDel ${list.includes(u("sDel"))}`);
});

await check("the database not updated yet (several-roles.sql): a teacher admitted as a student stays the teacher with their courses; roles are changed one by one as before", async () => {
  const id = "00000000-0000-4000-b000-0000000a11e2", F = ["sq_add_member_role(uuid, uuid, text, boolean)", "sq_switch_role(uuid, uuid, text)"];
  const there = F.map((f) => f.split("("));
  const reload = async () => { sql("notify pgrst, 'reload schema'"); await quiet(1500); };
  sql(`insert into student_applications (id, school_id, applicant_id, applicant_email, applicant_first_name, applicant_last_name, email_verified_at, status, fee_status, fee_amount_cents)
       values ('${id}', '${u("sA")}', '${u("tS2")}', 'ts2@x.test', 'Tea', 'Two', now(), 'under_review', 'not_required', 0)`);
  for (const [n, a] of there) sql(`alter function public.${n}(${a} rename to ${n}_off`);
  try {
    await reload();
    const r = await call("PATCH", `/applications/${id}/status`, "adminA", { status: "approved" });
    expect(r.status < 300, `approve: ${show(r)}`);
    expect(using("tS2") === "teacher" && one(`select count(*) from courses where teacher_id = '${u("tS2")}'`) !== "0", `now ${using("tS2")}, teaches ${one(`select count(*) from courses where teacher_id = '${u("tS2")}'`)}`);
  } finally {
    for (const [n, a] of there) sql(`alter function public.${n}_off(${a} rename to ${n}`);
    await reload();
  }
});

await check("a second server: a role switched or taken away through the first changes nothing through the other from that moment, and the tab in the new role is served there", async () => {
  const second = (await import(pathToFileURL(process.env.APP_OUT || path.join(HERE, "../../out/app.mjs")).href + "?instance=2")).app.listen(0);
  const there = async (method, p, who, body, h = {}) => { const res = await fetch(`http://127.0.0.1:${second.address().port}/api${p}`, { method, headers: { Authorization: `Bearer ${tokenFor(u(who))}`, "Content-Type": "application/json", ...h }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, text: await res.text() }; };
  try {
    give("sOther", ["admin"]);
    ok(await switchTo("sOther", "admin"), "to admin");
    expect((await there("GET", "/users", "sOther")).status === 200, "an admin there");
    ok(await switchTo("sOther", "student"), "to student, here");
    const post = () => there("POST", "/announcements", "sOther", { title: "QX from the other server", content: "x" });
    expect((await post()).status === 403, "wrote as an admin through the other server");
    expect((await there("GET", "/users", "sOther")).status === 403, "after a write there it knows");
    ok(await switchTo("sOther", "admin"), "to admin again");
    expect((await post()).status === 201, "the new role, there");
    ok(await setRoles("adminA", "sOther", ["student"], ["admin", "student"]), "admin taken away");
    expect((await post()).status === 403, "wrote with a role taken away");
    expect((await there("POST", "/me/active-role", "sOther", { role: "admin", schoolId: u("sA") })).status === 404, "switched back to it there");
  } finally { second.close(); }
});

await check("a role taken away in the middle of a request: what it was doing is done once or not at all, and the next one is refused", async () => {
  give("sOther", ["admin"]);
  ok(await switchTo("sOther", "admin"), "to admin");
  let go, caught; const hold = new Promise((r) => (go = r)), reached = new Promise((r) => (caught = r));
  gw.fault = (service, m, p) => (/rpc\/sq_set_member_roles/.test(p) ? (caught(), { hold }) : null);
  const mid = setRoles("sOther", "stf", ["staff", "admin"], ["staff"]);
  await reached; gw.fault = null;
  ok(await setRoles("adminA", "sOther", ["student"], ["admin", "student"]), "taken away"); go();
  const r = await mid;
  expect((r.status === 200) === (held("stf") === "admin,staff") && r.status < 500, `${show(r)}; ${held("stf")}`);
  expect((await setRoles("sOther", "stf", ["staff"], held("stf").split(","))).status === 403, "still an admin afterwards");
});

await check("supervisors with only the default permissions, other schools' admins and people without a role get nothing from the role routes", async () => {
  const inv = one(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at) values ('zed@x.test', 'teacher', '${u("sA")}', '${u("adminA")}', 'pending', md5(random()::text) || md5(random()::text), now() + interval '7 days') returning id`).split("\n")[0];
  for (const who of ["sup", "adminB", "nos", "stf", "sOther", "pOther"]) {
    for (const [m, p, b] of [["GET", `/users/${u("sOther")}/roles`], ["PUT", `/users/${u("sOther")}/roles`, { roles: ["student", "admin"], expected: ["student"] }], ["PUT", `/invitations/${inv}/courses`, { courseIds: [u("cS1")] }], ["PUT", `/courses/${u("cS1")}/invited-teacher`, { invitationId: inv }], ["POST", "/me/active-role", { role: "admin", schoolId: u("sA") }]]) {
      const r = await call(m, p, who, b);
      expect(r.status >= 400 && r.status < 500, `${who} ${m} ${p}: ${show(r)}`);
    }
  }
  expect(held("sOther") === "student", held("sOther"));
});

await check("a school asked for by someone who works and studies elsewhere: approved, they are its admin, and keep every role they had", async () => {
  give("stf", ["student"]);
  const id = "00000000-0000-4000-b000-0000000a11e3";
  sql(`insert into school_creation_requests (id, requester_id, requester_name, requester_email, suggested_school_name, status, email_verified_at) values ('${id}', '${u("stf")}', 'Stu Staff', 'stf@x.test', 'QX Third School', 'pending', now())`);
  try {
    expect((await call("POST", `/school-requests/${id}/approve`, "sup", {})).status === 403, "a supervisor without the permission");
    ok(await call("POST", `/school-requests/${id}/approve`, "super", {}), "approve");
    const s = one(`select id from schools where name = 'QX Third School'`);
    expect(held("stf") === "staff,student" && one(`select string_agg(role, ',') from school_member_roles where user_id = '${u("stf")}' and school_id = '${s}'`) === "admin", held("stf"));
    expect(one(`select role || ' ' || (school_id = '${s}') from profiles where id = '${u("stf")}'`) === "admin true", "not working in it");
  } finally { sql(`update profiles set school_id = '${u("sA")}', role = 'staff' where id = '${u("stf")}'; delete from school_creation_requests where id = '${id}'; delete from schools where name = 'QX Third School'`); }
});

// ── the answers of a quiz one still has to take (lib/quizAnswers.ts) ─────────

const ANSWERS = /QX_cS2_answer|QX_staffA_bankans|QX_sS2_answers?|SECRET-/;
/** adm2 also studies: active in cS2 (its quiz q_cS2 asks qq_cS2, and draws from bankA). */
const studies = (who, status = "active", c = "cS2") => one(`insert into course_enrollments (course_id, student_id, status) values ('${u(c)}', '${u(who)}', '${status}') on conflict (course_id, student_id) do update set status = excluded.status`);
const tries = (who, n, status = "graded", q = "q_cS2", started = "now()") => one(`delete from quiz_attempts where student_id = '${u(who)}' and quiz_id = '${u(q)}'; insert into quiz_attempts (quiz_id, student_id, status, attempt_number, started_at, submitted_at, answers) select '${u(q)}', '${u(who)}', '${status}', g, ${started}, case when '${status}' = 'in_progress' then null else now() end, '{}' from generate_series(1, ${n}) g`);
const limit = (n, minutes = null, q = "q_cS2") => one(`update quizzes set attempt_limit = ${n}, time_limit_minutes = ${minutes} where id = '${u(q)}'`);
const answersIn = async (who, q = "q_cS2") => { const r = await call("GET", `/quizzes/${u(q)}`, who); ok(r, `${who} reads the quiz`); return ANSWERS.test(r.text); };
const drawFromBank = () => one(`insert into quiz_bank_draws (quiz_id, bank_id, draw_count) select '${u("q_cS2")}', '${u("bankA")}', 1 where not exists (select 1 from quiz_bank_draws where quiz_id = '${u("q_cS2")}')`);
/** The question has choices and an explanation, and adm2 (unless told otherwise) takes the course. Each check starts from a fresh world. */
const world = (taking = true) => {
  one(`update quiz_questions set options = '[{"id":"a","text":"Red","is_correct":true},{"id":"b","text":"Blue","is_correct":false}]', explanation = 'SECRET-why' where id = '${u("qq_cS2")}'`);
  if (taking) { give("adm2", ["student"]); studies("adm2"); }
};

await check("a quiz one still has to take: an admin who takes the course gets its questions without the answers (flags, key, explanation), the reason, and other quizzes whole; the teacher and another admin keep everything", async () => {
  world(false);
  limit(2);
  expect(await answersIn("adm2"), "nothing to hide in this test");
  give("adm2", ["student"]); studies("adm2");
  const r = ok(await call("GET", `/quizzes/${u("q_cS2")}`, "adm2"), "as an admin who takes it");
  const q = r.questions.find((x) => x.question === "QX_cS2_qq");
  expect(r.answers_hidden === true && q.answer_hidden === true && !ANSWERS.test(JSON.stringify(r)), JSON.stringify(r).slice(0, 400));
  expect(q.question === "QX_cS2_qq" && q.options.length === 2 && q.options.every((o) => o.text && !("is_correct" in o)) && !("correct_answer" in q) && !("explanation" in q), JSON.stringify(q));
  expect(/QX_cS1_answer/.test((await call("GET", `/quizzes/${u("q_cS1")}`, "adm2")).text), "a quiz of a course they don't take lost its answers");
  for (const who of ["tS2", "adminA"]) expect(await answersIn(who), `${who} lost the answers`);
});

await check("…until every try is handed in: one of two, a try under way, a held score, a limit taken away, a dropped course, a passed due date, a draft", async () => {
  world();
  const hidden = async (is, what) => expect((await answersIn("adm2")) === !is, `${what}: ${is ? "shown" : "still hidden"}`);
  limit(2);
  tries("adm2", 1); await hidden(true, "one of two tries");
  tries("adm2", 2); await hidden(false, "both handed in");
  one(`update quizzes set release_scores_immediately = false where id = '${u("q_cS2")}'`); await hidden(false, "both handed in, scores held back");
  one(`update quizzes set release_scores_immediately = true where id = '${u("q_cS2")}'`);
  tries("adm2", 2, "in_progress"); await hidden(true, "the last one under way");
  limit(2, 30); tries("adm2", 2, "in_progress", "q_cS2", "now() - interval '2 hours'"); await hidden(false, "under way, but its time ran out long ago");
  tries("adm2", 2, "in_progress", "q_cS2", "now() - interval '5 minutes'"); await hidden(true, "under way with time left");
  limit("null"); tries("adm2", 5); await hidden(true, "no limit: always another try");
  limit(1); await hidden(false, "one try, handed in");
  one(`delete from quiz_attempts where student_id = '${u("adm2")}'; update quizzes set due_date = now() - interval '1 day' where id = '${u("q_cS2")}'`); await hidden(true, "past its due date it can still be handed in late");
  one(`update quizzes set due_date = null, is_published = false where id = '${u("q_cS2")}'`); await hidden(true, "a draft they will take");
  one(`update quizzes set is_published = true where id = '${u("q_cS2")}'`);
  studies("adm2", "dropped"); await hidden(false, "dropped the course");
  studies("adm2"); await hidden(true, "in it again");
});

await check("…nor through others' work, the bank it draws from, a copy of its question elsewhere, or a deleted quiz", async () => {
  world();
  limit(2); drawFromBank();
  one(`update quiz_attempts set graded_answers = '[{"question_id":"${u("qq_cS2")}","submitted_answer":"SECRET-given","is_correct":true,"score":5,"max_score":5}]', answers = '{"${u("qq_cS2")}":"SECRET-given"}' where quiz_id = '${u("q_cS2")}' and student_id = '${u("sOther")}'`);
  const list = async (who) => ok(await call("GET", `/quizzes/${u("q_cS2")}/attempts`, who), `${who}: attempts`);
  expect(/SECRET-given/.test(JSON.stringify(await list("tS2"))), "nothing to hide in this test");
  const mine = await list("adm2"), row = mine.find((a) => a.student_id === "sOther");
  expect(!/SECRET|QX_\w+_quizans/.test(JSON.stringify(mine)), JSON.stringify(mine).slice(0, 400));
  expect(row && row.answers_detail.length === 1 && row.answers_detail[0].answer_hidden === true && row.answers_detail[0].is_correct === null && row.answers_detail[0].score === null && row.earned_points != null, JSON.stringify(row));
  const bank = await call("GET", `/question-banks/${u("bankA")}`, "adm2");
  expect(bank.status === 200 && /QX_staffA_bankq/.test(bank.text) && !ANSWERS.test(bank.text) && bank.json.questions[0].answerHidden === true, `the bank: ${show(bank)}`);
  expect(/QX_staffA_bankans/.test((await call("GET", `/question-banks/${u("bankA")}`, "adminA")).text), "another admin's bank");
  // Copied into a bank of their own, or into a quiz of a course they don't take: the same question.
  const own = ok(await call("POST", "/question-banks", "adm2", { name: "QX mine", courseId: null }), "a bank of their own");
  ok(await call("POST", `/question-banks/${own.id}/import-quiz`, "adm2", { quizId: u("q_cS2"), questionIds: [u("qq_cS2")] }), "copy into it");
  const copy = await call("GET", `/question-banks/${own.id}`, "adm2");
  expect(copy.json.questions.length === 1 && copy.json.questions[0].answerHidden === true && !ANSWERS.test(copy.text), `the copy: ${show(copy)}`);
  const rows = await call("POST", `/quizzes/${u("q_cS1")}/bank-questions`, "adm2", { bankId: own.id, questionIds: [copy.json.questions[0].id] });
  expect(rows.status === 201 && !ANSWERS.test(rows.text), `added to another quiz: ${show(rows)}`);
  const other = await call("GET", `/quizzes/${u("q_cS1")}`, "adm2");
  expect(!/QX_cS2_answer/.test(other.text) && /QX_cS1_answer/.test(other.text) && !other.json.answers_hidden, `in the other quiz: ${other.text.slice(0, 300)}`);
  // A second quiz with the same question, deleted after a student worked on it.
  const twin = one(`insert into quizzes (course_id, title, is_published) values ('${u("cS1")}', 'QX twin', true) returning id`).split("\n")[0];
  const tq = one(`insert into quiz_questions (quiz_id, question, question_text, type, question_type, options, correct_answer, points) select '${twin}', question, question_text, type, question_type, options, correct_answer, points from quiz_questions where id = '${u("qq_cS2")}' returning id`).split("\n")[0];
  one(`insert into quiz_attempts (quiz_id, student_id, status, attempt_number, submitted_at, answers, graded_answers) values ('${twin}', '${u("sOther")}', 'graded', 1, now(), '{}', '[{"question_id":"${tq}","submitted_answer":"SECRET-twin","is_correct":true,"score":5,"max_score":5}]')`);
  one(`update auth.users set encrypted_password = encode(sha256('pw-adminA'::bytea), 'hex') where id = '${u("adminA")}'`);
  ok(await call("DELETE", `/quizzes/${twin}`, "adminA", { password: "pw-adminA" }), "delete the twin");
  const w = ok(await call("GET", "/deleted-work", "adm2"), "deleted work").find((x) => x.title === "QX twin");
  for (const p of [`/deleted-work/${w.id}`, `/deleted-work/${w.id}/export`]) {
    expect(/SECRET-twin/.test((await call("GET", p, "adminA")).text), `${p}: nothing to hide in this test`);
    const r = await call("GET", p, "adm2");
    expect(r.status === 200 && /QX_cS2_qq/.test(r.text) && !ANSWERS.test(r.text), `${p}: ${r.text.slice(0, 400)}`);
  }
});

await check("…and nothing of it can be changed blind: questions, draws, tries and time, the bank, marking are refused (quiz_to_take) with the answers kept; order, dates and publishing work", async () => {
  world();
  limit(2); drawFromBank();
  const kept = () => one(`select (select string_agg(q::text, '') from quiz_questions q where quiz_id = '${u("q_cS2")}') || (select string_agg(q::text, '') from question_bank_questions q where bank_id = '${u("bankA")}') || (select string_agg(d::text, '') from quiz_bank_draws d where quiz_id = '${u("q_cS2")}') || (select coalesce(attempt_limit::text, '') || coalesce(time_limit_minutes::text, '') from quizzes where id = '${u("q_cS2")}')`);
  const before = kept(), q = `/quizzes/${u("q_cS2")}`, b = `/question-banks/${u("bankA")}`;
  const seen = ok(await call("GET", q, "adm2"), "quiz").questions[0], draw = one(`select id from quiz_bank_draws where quiz_id = '${u("q_cS2")}' limit 1`);
  const attempt = one(`select id from quiz_attempts where quiz_id = '${u("q_cS2")}' and student_id = '${u("sOther")}' limit 1`);
  for (const [m, p, body] of [
    ["PUT", `${q}/questions/${seen.id}`, { type: seen.type, question: "Changed", options: seen.options, correct_answer: null, points: 5 }],
    ["DELETE", `${q}/questions/${seen.id}`], ["POST", `${q}/questions`, { type: "essay", question: "New", points: 1 }],
    ["POST", `${q}/bank-questions`, { bankId: u("bankA"), questionIds: [u("bqA")] }], ["POST", `${q}/draws`, { bankId: u("bankA"), count: 1 }], ["DELETE", `${q}/draws/${draw}`],
    ["PUT", q, { attempt_limit: 1 }], ["PUT", q, { time_limit_minutes: 1 }],
    ["PUT", `${b}/questions/${u("bqA")}`, { type: "short_answer", question: "Changed", points: 1 }], ["DELETE", `${b}/questions/${u("bqA")}`],
    ["POST", `${b}/questions`, { type: "short_answer", question: "New", correctAnswer: "x", points: 1 }], ["DELETE", b],
    ["PATCH", `${q}/attempts/${attempt}/grade`, { scores: { [u("qq_cS2")]: 1 } }],
  ]) code(await call(m, p, "adm2", body), 403, "quiz_to_take", `${m} ${p}`);
  expect(kept() === before, "something was changed");
  ok(await call("PUT", q, "adm2", { title: "QX_cS2_quiz", attempt_limit: 2 }), "the title, with the limit as it is");
  ok(await call("PUT", `${q}/questions/order`, "adm2", { questionIds: [seen.id] }), "order");
  ok(await call("POST", `${q}/publish`, "adm2"), "publish");
  expect(ANSWERS.test(kept()), "an allowed change wiped the answers");
  ok(await call("PUT", `${q}/questions/${seen.id}`, "tS2", { points: 5 }), "the teacher still can");
});

await check("…through someone else's account (View as) neither: the teacher's, or the page of a student who has finished; the student themselves and an admin who takes nothing see it", async () => {
  world();
  limit(1); tries("sOther", 1);
  const inAccount = async (who, by) => ok(await call("POST", `/admin/impersonate/${who}`, by, {}), `${by} opens ${who}`).session.access_token;
  const asTeacher = await inAccount("tS2", "adm2");
  const r = await via(asTeacher, "GET", `/quizzes/${u("q_cS2")}`);
  expect(r.status === 200 && !ANSWERS.test(r.text) && r.json.answers_hidden === true, `in the teacher's account: ${show(r)}`);
  code(await via(asTeacher, "PUT", `/quizzes/${u("q_cS2")}/questions/${u("qq_cS2")}`, { points: 1 }), 403, "quiz_to_take", "changed as the teacher");
  one(`update quiz_attempts set graded_answers = '[{"question_id":"${u("qq_cS2")}","submitted_answer":"x","is_correct":false,"score":0,"max_score":5}]' where quiz_id = '${u("q_cS2")}' and student_id = '${u("sOther")}'`);
  const theirs = await call("GET", `/quizzes/${u("q_cS2")}/attempts`, "sOther");
  expect(theirs.status === 200 && theirs.json.review && ANSWERS.test(theirs.text), `the student's own page: ${show(theirs)}`);
  const looked = await via(await inAccount("sOther", "adm2"), "GET", `/quizzes/${u("q_cS2")}/attempts`);
  expect(looked.status === 200 && looked.json.attempts.length === 1 && !/_quizans|QX_sOther/.test(looked.text) && !looked.json.review && !ANSWERS.test(looked.text), `looking at it: ${show(looked)}`);
  const free = await via(await inAccount("sOther", "adminA"), "GET", `/quizzes/${u("q_cS2")}/attempts`);
  expect(free.json.review && ANSWERS.test(free.text), `an admin who takes nothing: ${show(free)}`);
});

await check("…for staff who study it is the same rule (nothing more is opened); the school's owner is exempt, a role taken away ends it, and when it can't be told nothing is shown", async () => {
  world();
  limit(2); one(`delete from quiz_attempts where student_id = '${u("adm2")}'`);
  give("adminA", ["student"]); studies("adminA");
  expect(await answersIn("adminA"), "the owner lost the answers");
  studies("stf");
  const s = await call("GET", `/quizzes/${u("q_cS2")}`, "stf"); expect(!ANSWERS.test(s.text), `staff: ${show(s)}`);
  gw.fault = (service, m, p) => (/course_enrollments/.test(p) && /student_id/.test(p) ? "fail" : null);
  let r; try { r = await call("GET", `/quizzes/${u("q_cS2")}`, "adm2"); } finally { gw.fault = null; }
  allow500?.();
  expect(r.status >= 500 && !ANSWERS.test(r.text), `lookup down: ${show(r)}`);
  one(`delete from school_member_roles where user_id = '${u("adm2")}' and school_id = '${u("sA")}' and role = 'student'`);
  expect(await answersIn("adm2"), "no longer a student, still hidden");
});

process.exit(ctx.finish() ? 1 : 0);
