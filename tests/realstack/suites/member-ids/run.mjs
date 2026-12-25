// Member numbers per school (member-numbers.sql) on the REAL stack.
//
// One account, one login; each school gives the person its own visible
// number (school_member_numbers), e.g. T-AL-12345678 for a teacher of Alpha,
// BE-87654321 for the same person as a student of Beta. Before, the account
// had ONE ID (profiles.unique_student_id) whose letters and prefix a trigger
// rewrote on every role change, i.e. on every school switch, so each school
// saw whatever the last switch left, and bulk import matched people by it.
//
// Every check here failed on the code before member-numbers.sql.
//   node suites/member-ids/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { ANON_KEY } from "../../keys.mjs";
import { HERE } from "../../harness.mjs";

const REPO = path.resolve(HERE, "../..");

// The awkward accounts, plus people who are different things in Alpha and Beta.
//   xTeach  teacher of Alpha (active), student of Beta       old ID T-AL-11111111
//   dual    student of Alpha (active) and of Beta (a course in each)   AL-22222222
//   zStaff  student of Alpha (active), staff of Beta                   AL-33333333
//   pBoth   parent in Alpha (active) and Beta, linked to dual
//   p1      parent in Alpha only; linked to sB1 (a Beta-only student) too
//   sup     platform supervisor with only the default permission
//   orphan  a role but no school
const seedObject = () => {
  const s = coreSeed();
  s.profiles.push(
    { id: "xTeach", role: "teacher", school_id: "sA", first_name: "Xena", last_name: "Twoschools", email: "xteach@x.test", unique_student_id: "T-AL-11111111" },
    { id: "dual", role: "student", school_id: "sA", first_name: "Dana", last_name: "Dual", email: "dual@x.test", unique_student_id: "AL-22222222" },
    { id: "zStaff", role: "student", school_id: "sA", first_name: "Zed", last_name: "Staffer", email: "zstaff@x.test", unique_student_id: "AL-33333333" },
    { id: "pBoth", role: "parent", school_id: "sA", first_name: "Paz", last_name: "Bothparent", email: "pboth@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sue", last_name: "Pervisor", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sal", last_name: "Super", email: "super@x.test" },
    { id: "orphan", role: "student", school_id: null, first_name: "Orla", last_name: "Phan", email: "orphan@x.test" },
  );
  s.school_memberships = [
    { user_id: "xTeach", school_id: "sB", role: "student" },
    { user_id: "dual", school_id: "sB", role: "student" },
    { user_id: "zStaff", school_id: "sB", role: "staff" },
    { user_id: "pBoth", school_id: "sB", role: "parent" },
  ];
  s.course_enrollments.push(
    { course_id: "cA", student_id: "dual", status: "active" },
    { course_id: "cB", student_id: "dual", status: "active" },
    { course_id: "cB", student_id: "xTeach", status: "active" },
    { course_id: "cA", student_id: "zStaff", status: "active" },
  );
  s.parent_student_links.push(
    { id: "lBoth", parent_id: "pBoth", student_id: "dual" },
    { id: "lFar", parent_id: "p1", student_id: "sB1" },
  );
  return s;
};

const ctx = await makeCtx({ name: "member-ids", seedObject });
const { call, check, expect, ok, show, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();

/** The number the database holds for `who` in `school` (the truth the routes must show). */
const num = (who, school) => one(`select member_number from school_member_numbers where user_id='${u(who)}' and school_id='${u(school)}'`);
const switchTo = async (who, school) => ok(await call("POST", "/me/active-school", who, { schoolId: school }), `${who} switches to ${school}`);
const NUM_RX = /^(T-|S-)?(AL|BE)-\d{8}$/;
const base = (n) => n.replace(/^[TS]-/, "");

/** Numbers of the people the checks follow, in each school, with the letters and prefix each must have. */
function numbers() {
  const n = {
    xA: num("xTeach", "sA"), xB: num("xTeach", "sB"),
    dA: num("dual", "sA"), dB: num("dual", "sB"),
    zA: num("zStaff", "sA"), zB: num("zStaff", "sB"),
    b1: num("sB1", "sB"),
  };
  expect(/^T-AL-\d{8}$/.test(n.xA) && /^BE-\d{8}$/.test(n.xB), `xTeach: teacher number in Alpha, student number in Beta: ${n.xA} / ${n.xB}`);
  expect(/^AL-\d{8}$/.test(n.dA) && /^BE-\d{8}$/.test(n.dB), `dual: a student number in each school: ${n.dA} / ${n.dB}`);
  expect(/^AL-\d{8}$/.test(n.zA) && /^S-BE-\d{8}$/.test(n.zB), `zStaff: student in Alpha, staff in Beta: ${n.zA} / ${n.zB}`);
  expect(base(n.dA) !== base(n.dB) && base(n.xA) !== base(n.xB), "each school's number is its own");
  return n;
}

/** `text` shows `mine` and none of `others`. */
function only(text, mine, others, what) {
  if (mine) expect(text.includes(mine), `${what}: this school's number ${mine} is missing: ${text.slice(0, 300)}`);
  for (const o of others) expect(!text.includes(o), `${what}: shows another school's number ${o}: ${text.slice(0, 300)}`);
}

// ── 1. Switching back and forth ─────────────────────────────────────────────
await check("a teacher in Alpha and student in Beta switches back and forth: each school's number stays the same", async () => {
  const n = numbers();
  for (let round = 0; round < 3; round++) {
    for (const active of ["sA", "sB"]) {
      await switchTo("xTeach", active);
      const td = ok(await call("GET", "/users/xTeach/teacher-detail", "adminA"), "Alpha's teacher card");
      expect(td.uniqueStudentId === n.xA, `round ${round}, active in ${active}: Alpha's teacher card shows ${td.uniqueStudentId}, expected ${n.xA}`);
      const list = ok(await call("GET", "/users", "adminA"), "Alpha's users").find((p) => p.id === "xTeach");
      expect(list?.uniqueStudentId === n.xA && list.role === "teacher", `Alpha's list: ${JSON.stringify(list)?.slice(0, 200)}`);
      const sd = ok(await call("GET", "/users/xTeach/detail", "adminB"), "Beta's student card");
      expect(sd.uniqueStudentId === n.xB, `round ${round}, active in ${active}: Beta's student card shows ${sd.uniqueStudentId}, expected ${n.xB}`);
      const me = ok(await call("GET", "/auth/me", "xTeach"), "auth/me");
      expect(me.uniqueStudentId === (active === "sA" ? n.xA : n.xB), `their own header in ${active}: ${me.uniqueStudentId}`);
    }
  }
  // The numbers themselves never moved, and the old trigger no longer rewrites the account's old ID.
  expect(num("xTeach", "sA") === n.xA && num("xTeach", "sB") === n.xB, "numbers unchanged by switching");
  expect(one(`select unique_student_id from profiles where id='${u("xTeach")}'`) === "T-AL-11111111", "the old single ID is no longer rewritten on a switch");
});

// ── 2. Every route that shows an ID ─────────────────────────────────────────
await check("every route that shows a person's ID shows this school's number, never another school's (also while they work in the other school)", async () => {
  const n = numbers();
  const allD = [n.dA, n.dB];
  for (const dualActive of ["sA", "sB"]) {
    await switchTo("dual", dualActive);
    await switchTo("xTeach", dualActive);
    for (const [school, admin, teacher, course, d, x, otherD, otherX] of [
      ["sA", "adminA", "tA", "cA", n.dA, n.xA, n.dB, n.xB],
      ["sB", "adminB", "tB", "cB", n.dB, n.xB, n.dA, n.xA],
    ]) {
      const tag = `${school} (dual active in ${dualActive})`;
      const text = async (p, who = admin) => { const r = await call("GET", p, who); expect(r.status === 200, `${tag} ${who} ${p}: ${show(r)}`); return r.text; };
      only(await text("/users"), d, [otherD, otherX], `${tag} GET /users`);
      expect((await text("/users")).includes(x), `${tag} GET /users lists xTeach with ${x}`);
      only(await text("/users?role=student"), d, [otherD, otherX], `${tag} GET /users?role=student`);
      only(await text("/users/dual"), d, allD.filter((v) => v !== d), `${tag} GET /users/dual`);
      only(await text("/users/dual/detail"), d, [otherD], `${tag} student card`);
      only(await text("/users/dual/detail", teacher), d, [otherD], `${tag} student card (teacher)`);
      if (school === "sA") only(await text("/users/xTeach/teacher-detail"), x, [otherX], `${tag} teacher card`);
      else only(await text("/users/xTeach/detail"), x, [otherX], `${tag} xTeach's student card`);
      only(await text("/users/search?query=Dana"), d, [otherD], `${tag} /users/search`);
      only(await text("/search?q=Dana"), d, [otherD], `${tag} global search`);
      only(await text("/students/dual/progress-report"), d, [otherD], `${tag} progress report`);
      only(await text(`/courses/${course}/attendance/roll`, teacher), d, [otherD], `${tag} attendance roll`);
      only(await text(`/courses/${course}/attendance/export.csv`, teacher), null, [otherD], `${tag} attendance export`);
      only(await text(`/super-admin/schools/${school}`, "super"), d, [otherD, otherX], `${tag} platform console school detail`);
      for (const p of ["/users", `/users/dual`, `/users/dual/detail`, "/users/search?query=Xena"]) {
        const r = await call("GET", p, admin);
        for (const o of [otherD, otherX]) expect(!r.text.includes(o), `${tag} ${p} shows another school's number ${o}`);
      }
      // No route answers the account's old single ID.
      for (const p of ["/users", "/users/dual", "/users/dual/detail", "/users/search?query=Dana", "/students/dual/progress-report"]) {
        expect(!(await text(p)).includes("AL-22222222"), `${tag} ${p} still shows the account's old single ID`);
      }
    }
  }
  // A record in the attendance export and a row in the past-grades export carry this school's number.
  sql(`insert into attendance (course_id, student_id, status, session_date) values ('${u("cA")}', '${u("dual")}', 'present', current_date)`);
  const ex = await call("GET", "/courses/cA/attendance/export.csv", "tA");
  only(ex.text, n.dA, [n.dB], "attendance export with a record");
  ok(await call("POST", "/bulk-import/prior-grades/commit", "adminA", { rows: [{ studentEmail: "dual@x.test", course: "Old Course", term: "Fall", schoolYear: "2024", percent: "88" }] }), "past grade");
  const pg = await call("GET", "/prior-grades/export", "adminA");
  only(pg.text, n.dA, [n.dB], "past-grades export");
});

// ── 3. Parents ──────────────────────────────────────────────────────────────
await check("a parent sees the child's number in the school the parent is viewing; a child in another school is never shown", async () => {
  const n = numbers();
  for (const [school, mine, other] of [["sA", n.dA, n.dB], ["sB", n.dB, n.dA], ["sA", n.dA, n.dB]]) {
    await switchTo("pBoth", school);
    const kids = ok(await call("GET", "/parents/my-children", "pBoth"), "my children");
    const k = kids.find((c) => c.id === "dual");
    expect(k?.uniqueStudentId === mine && k.schoolId === school, `parent in ${school}: ${JSON.stringify(kids)}`);
    expect(!JSON.stringify(kids).includes(other), `parent in ${school} sees the other school's number`);
    // The child working in the other school changes nothing.
    await switchTo("dual", school === "sA" ? "sB" : "sA");
    const again = ok(await call("GET", "/parents/my-children", "pBoth"), "my children again").find((c) => c.id === "dual");
    expect(again?.uniqueStudentId === mine && again.schoolId === school, `child active elsewhere: ${JSON.stringify(again)}`);
  }
  const far = ok(await call("GET", "/parents/my-children", "p1"), "p1 children");
  expect(!far.some((c) => c.id === "sB1") && !JSON.stringify(far).includes(n.b1), `a child of another school is listed: ${JSON.stringify(far)}`);
});

// ── 4. Transcripts and shares ───────────────────────────────────────────────
await check("transcripts shared by each school carry that school's number; the student's own share keeps the school it was made in", async () => {
  const n = numbers();
  const verify = async (code) => ok(await call("POST", "/transcripts/verify", null, { code }), "verify");
  const a = ok(await call("POST", "/transcripts/shares", "adminA", { studentId: "dual" }), "Alpha's share", 201);
  const b = ok(await call("POST", "/transcripts/shares", "adminB", { studentId: "dual" }), "Beta's share", 201);
  const own = ok(await call("POST", "/transcripts/shares", "dual", {}), "own share", 201);
  for (const dualActive of ["sA", "sB"]) {
    await switchTo("dual", dualActive);
    const va = await verify(a.code), vb = await verify(b.code), vo = await verify(own.code);
    expect(va.student.studentId === n.dA && va.school.name === "Alpha", `Alpha's share (dual in ${dualActive}): ${JSON.stringify([va.student, va.school])}`);
    expect(vb.student.studentId === n.dB && vb.school.name === "Beta", `Beta's share (dual in ${dualActive}): ${JSON.stringify([vb.student, vb.school])}`);
    expect(vo.student.studentId === n.dA && vo.school.name === "Alpha", `own share made in Alpha (dual in ${dualActive}): ${JSON.stringify([vo.student, vo.school])}`);
  }
});

// ── 5. Search by number ─────────────────────────────────────────────────────
await check("search by number finds the person only in the school that number belongs to", async () => {
  const n = numbers();
  const ids = (r) => (r.json ?? []).map((p) => p.id);
  const users = (who, q) => call("GET", `/users/search?query=${encodeURIComponent(q)}`, who);
  for (const dualActive of ["sA", "sB"]) {
    await switchTo("dual", dualActive);
    expect(ids(await users("adminA", n.dA)).includes("dual"), `Alpha finds dual by Alpha's number (dual in ${dualActive})`);
    expect(ids(await users("adminB", n.dB)).includes("dual"), `Beta finds dual by Beta's number (dual in ${dualActive})`);
    expect(!ids(await users("adminA", n.dB)).includes("dual"), `Alpha finds dual by Beta's number (dual in ${dualActive})`);
    expect(!ids(await users("adminB", n.dA)).includes("dual"), `Beta finds dual by Alpha's number (dual in ${dualActive})`);
    expect(!ids(await users("adminA", base(n.dB).split("-")[1])).includes("dual"), "Alpha finds dual by the digits of Beta's number");
    expect(ids(await users("s1", n.dA)).includes("dual"), "a classmate in Alpha finds dual by Alpha's number");
    const gA = JSON.stringify(ok(await call("GET", `/search?q=${encodeURIComponent(n.dA)}`, "adminA"), "global"));
    expect(gA.includes("dual") && gA.includes(n.dA), `global search in Alpha by Alpha's number: ${gA.slice(0, 300)}`);
    const gB = JSON.stringify(ok(await call("GET", `/search?q=${encodeURIComponent(n.dA)}`, "adminB"), "global"));
    expect(!gB.includes("\"dual\"") && !gB.includes(n.dA), `global search in Beta by Alpha's number: ${gB.slice(0, 300)}`);
  }
  // A Beta-only student is not found from Alpha by their number.
  expect(ids(await users("adminA", n.b1)).length === 0, "Alpha finds a Beta-only student by number");
  // Platform staff without a school and an account with no school get nothing.
  expect((await users("sup", n.dA)).status === 403 && (await users("orphan", n.dA)).status === 403, "supervisor / orphan search");
});

// ── 6. Bulk import ──────────────────────────────────────────────────────────
await check("bulk import matches students by this school's number only (any case, any T-/S- prefix), also while they work elsewhere", async () => {
  const n = numbers();
  const validate = async (kind, rows) => ok(await call("POST", `/bulk-import/${kind}/validate`, "adminA", { rows }), `validate ${kind}`).rows;
  // zStaff works in Beta (as staff) right now: the old ID would have said S-BE-…
  await switchTo("zStaff", "sB");
  await switchTo("dual", "sB");
  for (const id of [n.dA, n.dA.toLowerCase(), `T-${n.dA}`, ` ${n.dA} `]) {
    const [r] = await validate("students", [{ studentId: id }]);
    expect(r.action === "update_member" && r.profileId === "dual", `students: "${id}" -> ${JSON.stringify(r).slice(0, 300)}`);
  }
  const [z] = await validate("students", [{ studentId: n.zA }]);
  expect(z.action === "update_member" && z.profileId === "zStaff", `a student working elsewhere as staff: ${JSON.stringify(z).slice(0, 300)}`);
  for (const id of [n.dB, n.zB, base(n.zB), n.b1, "AL-22222222"]) {
    const [r] = await validate("students", [{ studentId: id }]);
    expect(r.action === null && (r.errorCodes ?? []).some((e) => e.code === "unknown_student_id"), `another school's (or the old) ID "${id}" matched: ${JSON.stringify(r).slice(0, 300)}`);
  }
  const [pg] = await validate("prior-grades", [{ studentId: n.dA, course: "Old", term: "Fall", percent: "70" }]);
  expect(pg.studentProfileId === "dual", `past grades by Alpha's number: ${JSON.stringify(pg).slice(0, 300)}`);
  const [pgB] = await validate("prior-grades", [{ studentId: n.dB, course: "Old", term: "Fall", percent: "70" }]);
  expect(!pgB.studentProfileId && (pgB.errorCodes ?? []).some((e) => e.code === "unknown_student_id"), `past grades by Beta's number: ${JSON.stringify(pgB).slice(0, 300)}`);
  // The export's student_id column reads back into the import.
  ok(await call("POST", "/bulk-import/prior-grades/commit", "adminA", { rows: [{ studentId: n.dA, course: "Old", term: "Fall", percent: "70" }] }), "commit");
  expect(one(`select count(*) from prior_course_grades where school_id='${u("sA")}' and student_id='${u("dual")}'`) === "1", "committed for dual");
});

// ── 7. Backfill ─────────────────────────────────────────────────────────────
await check("backfill (member-numbers.sql, run twice): single-school people keep their ID exactly; a multi-school person keeps it where it belongs", async () => {
  // Data as it was before the file: old IDs on the profiles, no numbers yet.
  const old = { s1: "AL-55555555", adminB: "BE-66666666", tA: "T-AL-77777777", tB: "SQ-88888888", xTeach: "T-AL-11111111", dual: "BE-22222222", zStaff: "ZZ-44444444", s2: null };
  sql(Object.entries(old).map(([a, v]) => `update profiles set unique_student_id = ${v ? `'${v}'` : "null"} where id = '${u(a)}';`).join("\n"));
  sql(`update school_memberships set created_at = now() - interval '2 days' where user_id = '${u("zStaff")}' and school_id = '${u("sB")}';
       update school_memberships set created_at = now() - interval '1 day' where user_id = '${u("zStaff")}' and school_id = '${u("sA")}';
       delete from school_member_numbers;`);
  const file = path.join(REPO, "member-numbers.sql");
  expect(fs.existsSync(file), "member-numbers.sql exists");
  sql(fs.readFileSync(file, "utf8"));
  const after1 = one(`select json_agg(x order by x.school_id, x.user_id) from (select school_id, user_id, member_number from school_member_numbers) x`);
  // Single-school people: exactly their old ID.
  expect(num("s1", "sA") === "AL-55555555" && num("adminB", "sB") === "BE-66666666" && num("tA", "sA") === "T-AL-77777777" && num("tB", "sB") === "SQ-88888888",
    `single-school IDs kept: ${[num("s1", "sA"), num("adminB", "sB"), num("tA", "sA"), num("tB", "sB")].join(", ")}`);
  expect(/^AL-\d{8}$/.test(num("s2", "sA")), `no old ID: a new number ${num("s2", "sA")}`);
  // Several schools: the old ID stays in the school its letters belong to, a new number in the other.
  expect(num("xTeach", "sA") === "T-AL-11111111" && /^BE-\d{8}$/.test(num("xTeach", "sB")), `xTeach: ${num("xTeach", "sA")} / ${num("xTeach", "sB")}`);
  expect(num("dual", "sB") === "BE-22222222" && /^AL-\d{8}$/.test(num("dual", "sA")), `dual: ${num("dual", "sA")} / ${num("dual", "sB")}`);
  // No letters match: the earliest membership (Beta, where they are staff) keeps it, with the prefix of that role.
  expect(num("zStaff", "sB") === "S-ZZ-44444444" && /^AL-\d{8}$/.test(num("zStaff", "sA")), `zStaff: ${num("zStaff", "sA")} / ${num("zStaff", "sB")}`);
  // Every membership has a number; the second run changes nothing.
  expect(one(`select count(*) from school_memberships m where not exists (select 1 from school_member_numbers n where n.user_id = m.user_id and n.school_id = m.school_id)`) === "0", "every membership has a number");
  sql(fs.readFileSync(file, "utf8"));
  expect(one(`select json_agg(x order by x.school_id, x.user_id) from (select school_id, user_id, member_number from school_member_numbers) x`) === after1, "running the file again changed numbers");
  // What the schools see.
  const list = ok(await call("GET", "/users", "adminA"), "Alpha's users");
  expect(list.find((p) => p.id === "s1")?.uniqueStudentId === "AL-55555555", "Alpha's list shows s1's kept ID");
  const verifyRow = one(`select ok from (${fs.readFileSync(path.join(REPO, "verify-migrations.sql"), "utf8").replace(/;\s*$/, "")}) v where migration like 'member-numbers.sql%'`);
  expect(verifyRow === "t", `verify-migrations row: ${verifyRow}`);
});

// ── 8. New members, at once ─────────────────────────────────────────────────
await check("20 people with the same name sign up and join at once: every sign-up works, each gets a unique number in the school", async () => {
  const N = 20;
  const signups = await Promise.all(Array.from({ length: N }, (_, i) => fetch(`${process.env.SUPABASE_URL}/auth/v1/signup`, {
    method: "POST", headers: { apikey: ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email: `same${i}@x.test`, password: "pw-123456", data: { first_name: "Same", last_name: "Name" } }),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }))));
  const failed = signups.filter((s) => s.status !== 200);
  expect(failed.length === 0, `${failed.length} of ${N} sign-ups at the same moment failed: ${JSON.stringify(failed.slice(0, 2))}`);
  const ids = signups.map((s) => s.body.user.id);
  // The sign-up trigger no longer makes the old single ID: it took the clock's
  // seconds as the number, so everyone who signed up in the same second got
  // the same ID (and bulk import matched one of them at random).
  const oldIds = one(`select count(unique_student_id) || '/' || count(distinct unique_student_id) from profiles where id in (${ids.map((i) => `'${i}'`).join(",")})`);
  expect(oldIds === "0/0", `new accounts still get the old single ID (with / distinct): ${oldIds}`);
  sql(ids.map((id, i) => `insert into invitations (school_id, email, role, token, status, invited_by, expires_at) values ('${u("sA")}', 'same${i}@x.test', 'student', 'tok-same-${i}-${Date.now()}', 'pending', '${u("adminA")}', now() + interval '7 days');`).join("\n"));
  const tokens = ids.map((_, i) => one(`select token from invitations where email = 'same${i}@x.test'`));
  const accepts = await Promise.all(ids.map((id, i) => call("POST", `/invitations/accept/${tokens[i]}`, id, {})));
  expect(accepts.every((r) => r.status < 300), "accepts: " + accepts.filter((r) => r.status >= 300).map(show).slice(0, 2).join(" | "));
  const nums = sql(`select member_number from school_member_numbers where school_id='${u("sA")}' and user_id in (${ids.map((i) => `'${i}'`).join(",")})`).trim().split("\n").filter(Boolean);
  expect(nums.length === N && new Set(nums).size === N && nums.every((x) => /^AL-\d{8}$/.test(x)), `numbers: ${nums.join(" ")}`);
  expect(one(`select count(*) from (select lower(regexp_replace(member_number, '^[TtSs]-', '')) k from school_member_numbers group by 1 having count(*) > 1) d`) === "0", "a number is used twice");
  // Each sees their own number; another one's list shows theirs.
  const me = ok(await call("GET", "/auth/me", ids[0]), "auth/me");
  expect(me.uniqueStudentId === num(ids[0], "sA"), `new member's own number: ${me.uniqueStudentId}`);
  // Joining a second school later gives a second number and leaves the first alone.
  const before = num(ids[1], "sA");
  sql(`insert into school_memberships (user_id, school_id, role) values ('${ids[1]}', '${u("sB")}', 'teacher')`);
  expect(num(ids[1], "sA") === before && /^T-BE-\d{8}$/.test(num(ids[1], "sB")), `second school: ${num(ids[1], "sA")} / ${num(ids[1], "sB")}`);
});

// ── 9. A role change inside a school ────────────────────────────────────────
await check("a role change inside a school changes only the T-/S- prefix of that school's number; leaving and coming back keeps it", async () => {
  const n = numbers();
  const s2 = num("s2", "sA");
  ok(await call("PATCH", "/users/s2/role", "adminA", { role: "teacher" }), "make teacher");
  expect(num("s2", "sA") === `T-${s2}`, `teacher: ${num("s2", "sA")} (was ${s2})`);
  const card = ok(await call("GET", "/users/s2", "adminA"), "card");
  expect(card.uniqueStudentId === `T-${s2}`, `card after promotion: ${card.uniqueStudentId}`);
  ok(await call("PATCH", "/users/s2/role", "adminA", { role: "staff" }), "make staff");
  expect(num("s2", "sA") === `S-${s2}`, `staff: ${num("s2", "sA")}`);
  ok(await call("PATCH", "/users/s2/role", "adminA", { role: "student" }), "back to student");
  expect(num("s2", "sA") === s2, `student again: ${num("s2", "sA")}`);
  // Alpha changing xTeach (active in Alpha or not) never touches Beta's number.
  await switchTo("xTeach", "sB");
  ok(await call("PATCH", "/users/xTeach/role", "adminA", { role: "staff" }), "xTeach to staff in Alpha");
  expect(num("xTeach", "sA") === `S-${base(n.xA)}` && num("xTeach", "sB") === n.xB, `xTeach: ${num("xTeach", "sA")} / ${num("xTeach", "sB")}`);
  // Removed from the school and added back: the same number.
  sql(`delete from school_memberships where user_id='${u("zStaff")}' and school_id='${u("sB")}'`);
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("zStaff")}', '${u("sB")}', 'staff')`);
  expect(num("zStaff", "sB") === n.zB, `re-added: ${num("zStaff", "sB")} (was ${n.zB})`);
});

// ── 10. "Your schools" on the profile ───────────────────────────────────────
await check("the profile's Your schools lists only the person's own schools, each with their role and number there", async () => {
  const n = numbers();
  const mine = async (who) => ok(await call("GET", "/me/schools", who), `${who}'s schools`);
  const x = await mine("xTeach");
  const xs = x.schools.map((s) => `${s.schoolId}:${s.role}:${s.memberNumber}`).sort();
  expect(JSON.stringify(xs) === JSON.stringify([`sA:teacher:${n.xA}`, `sB:student:${n.xB}`].sort()), `xTeach: ${JSON.stringify(x.schools)}`);
  const d = await mine("dual");
  expect(d.schools.length === 2 && !JSON.stringify(d).includes(n.xA) && !JSON.stringify(d).includes(n.xB), "only their own numbers");
  const b1 = await mine("sB1");
  expect(b1.schools.length === 1 && b1.schools[0].schoolId === "sB" && b1.schools[0].memberNumber === n.b1, `a Beta-only student: ${JSON.stringify(b1.schools)}`);
  const a = await mine("adminA");
  expect(a.schools.length === 1 && a.schools[0].schoolId === "sA" && /^AL-\d{8}$/.test(a.schools[0].memberNumber), `Alpha's admin: ${JSON.stringify(a.schools)}`);
  for (const who of ["super", "sup"]) expect((await mine(who)).schools.length === 0, `${who} has no schools`);
  const o = await mine("orphan");
  expect(o.schools.length === 0, `orphan: ${JSON.stringify(o)}`);
  const om = ok(await call("GET", "/auth/me", "orphan"), "orphan me");
  expect(om.uniqueStudentId === null, `orphan's header shows an ID: ${om.uniqueStudentId}`);
  // The numbers can't be read past the API.
  const direct = await fetch(`${process.env.SUPABASE_URL}/rest/v1/school_member_numbers?select=*`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` } });
  const dt = await direct.text();
  expect(direct.status >= 400 || dt === "[]", `anon reads the numbers directly: ${direct.status} ${dt.slice(0, 200)}`);
});

process.exit(ctx.finish() ? 1 : 0);
