// Gates that compare text: ids and paths written another way.
// Postgres reads a uuid in any letter case and Express matches a route in any
// letter case, so a check made in JavaScript on the text of an id or a path
// (`id === owner_id`, a list of limited paths) must compare the same way.
//   node suites/gates/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { tokenFor } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "owner", role: "admin", school_id: "sA", first_name: "Olive", last_name: "Owner", email: "owner@x.test" },
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
  );
  S.programs = [{ id: "pGone", school_id: "sA", name: "Going", is_active: true }];
  S.courses.find((c) => c.id === "cA2").program_id = "pGone";
  return S;
}
const ctx = await makeCtx({ name: "gates", seedObject, afterSeed: () => ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("owner")}' where id = '${ctx.A.toU.get("sA")}'`) });
const { call, check, expect, show, sql, A, base } = ctx;
const u = (a) => A.toU.get(a);
const one = (q) => sql(q).trim();
/** The id in capitals (it must differ from the stored one, or the check proves nothing). */
const up = (a) => { const id = u(a).toUpperCase(); expect(id !== u(a), `${a}'s id has no letter: ${id}`); return id; };
/** Every other way Postgres reads the same uuid. */
const spellings = (a) => [up(a), u(a).replace(/-/g, ""), `{${u(a)}}`, u(a).replace(/-/g, "").replace(/(.{4})(?=.)/g, "$1-"), encodeURIComponent(`{${up(a)}}`)];
const raw = (method, path, who, body, headers = {}) =>
  fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(who ? { Authorization: `Bearer ${tokenFor(who)}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

await check("owner: another admin can't reach the owner's account by writing its id another way", async () => {
  const state = () => one(`select concat_ws('|', p.first_name, p.role, p.test_mode_enabled, (select role from school_memberships m where m.user_id = p.id and m.school_id = '${u("sA")}'), (select count(*) from auth.users a where a.id = p.id)) from profiles p where p.id = '${u("owner")}'`);
  const before = state();
  const bad = [];
  const plain = await raw("PATCH", `/users/${u("owner")}`, "adminA2", { firstName: "Hacked" });
  expect(plain.status === 403 && plain.json?.code === "school_owner", "the plain id is refused " + show(plain));
  for (const O of spellings("owner")) {
    const tries = [
      ["rename", () => raw("PATCH", `/users/${O}`, "adminA2", { firstName: "Hacked" })],
      ["demote", () => raw("PATCH", `/users/${O}/role`, "adminA2", { role: "student" })],
      ["test mode", () => raw("PATCH", `/users/${O}/test-mode`, "adminA2", { enabled: true, adminAccess: true })],
      ["password reset", () => raw("POST", `/users/${O}/reset-password`, "adminA2", {})],
      ["delete", () => raw("DELETE", `/users/${O}`, "adminA2", { password: "x" })],
    ];
    for (const [name, run] of tries) {
      const r = await run();
      if (r.status < 400) bad.push(`${name} ${O}: ${show(r)}`);
      if (state() !== before) { bad.push(`${name} ${O} changed the owner: ${before} -> ${state()}`); break; }
    }
    if (bad.length) break;
  }
  expect(!bad.length, bad.join(" || "));
});

await check("owner: a tester with admin test access can't open the owner's session by writing the id another way", async () => {
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("s3")}'`);
  const plain = await raw("POST", `/admin/impersonate/${u("owner")}`, "s3", {});
  expect(plain.status === 403 && plain.json?.code === "school_owner", "the plain id is refused " + show(plain));
  for (const O of spellings("owner")) {
    const r = await raw("POST", `/admin/impersonate/${O}`, "s3", {});
    expect(r.status === 403 && r.json?.code === "school_owner", `view as the owner with ${O}: ${show(r)}`);
  }
  // Still possible for an ordinary admin of the school (the check isn't just refusing everything).
  const other = await raw("POST", `/admin/impersonate/${u("adminA2")}`, "s3", {});
  expect(other.status !== 403 || other.json?.code !== "school_owner", "another admin isn't called the owner " + show(other));
});

await check("self: an admin can't change their own role or delete themselves by writing their id another way", async () => {
  for (const me of spellings("adminA2")) {
    const r = await raw("PATCH", `/users/${me}/role`, "adminA2", { role: "student" });
    expect(r.status >= 400, `own role with ${me}: ${show(r)}`);
    const b = await raw("POST", "/bulk/users/role", "adminA", { ids: [decodeURIComponent(me).replace("ADMINA2", "")], role: "teacher" });
    expect(b.status < 500, "bulk " + show(b));
  }
  expect(one(`select role from school_memberships where user_id = '${u("adminA2")}'`) === "admin", "still an admin");
  // An id in the body is read the same way: the bulk route finds the student whichever way it is written.
  const b = await raw("POST", "/bulk/users/role", "adminA", { ids: [up("s3")], role: "teacher" });
  expect(b.status === 200 && b.json.results?.[0]?.id === u("s3") && b.json.results[0].outcome === "done", "bulk by an id in capitals " + show(b));
});

await check("deleted program: its course stays closed whichever way the id is written", async () => {
  sql(`update auth.users set encrypted_password = encode(sha256('admin-pw'::bytea), 'hex') where id = '${u("adminA")}'`);
  const del = await raw("DELETE", `/programs/${u("pGone")}`, "adminA", { password: "admin-pw" });
  expect(del.status === 200, "program deleted " + show(del));
  const plain = await raw("GET", `/courses/${u("cA2")}`, "s1");
  expect(plain.status === 404, "the plain id is hidden " + show(plain));
  for (const C of spellings("cA2")) {
    const r = await raw("GET", `/courses/${C}`, "s1");
    expect(r.status === 404, `GET /courses/${C}: ${show(r)}`);
    const q = await raw("GET", `/courses/${u("cA")}/modules?courseId=${C}`, "s1");
    expect(q.status === 404, `named in the query ${C}: ${show(q)}`);
    const w = await raw("PATCH", `/courses/${C}`, "adminA", { title: "Back" });
    expect(w.status === 404 || w.status === 409, `PATCH /courses/${C}: ${show(w)}`);
    const body = await raw("POST", "/bulk/courses/update", "adminA", { ids: [decodeURIComponent(C)], isPublished: false });
    expect(body.status === 404 || body.status === 409, `named in the body ${C}: ${show(body)}`);
  }
  expect(one(`select title from courses where id = '${u("cA2")}'`) === "History", "unchanged");
});

await check("limits: a limited path written in capitals, with a slash or with encoded letters is the same path", async () => {
  // Ten codes in 15 minutes from one address (app.ts guestCodeLimiter); each spelling from its own address.
  const forms = ["/guest-applications/send-code", "/Guest-Applications/Send-Code", "/GUEST-APPLICATIONS/SEND-CODE/", "/guest-applications/send-code/", "/guest%2Dapplications/send%2Dcode", "/guest-applications/s%65nd-code"];
  let n = 0;
  for (const path of forms) {
    const ip = { "X-Forwarded-For": `10.88.0.${++n}` };
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await raw("POST", path, null, { email: "not-an-address", schoolId: u("sA") }, ip)).status);
    // A spelling no route answers needs no limit.
    if (codes.every((c) => c === 404)) continue;
    expect(codes.slice(0, 10).every((c) => c !== 429) && codes[10] === 429 && codes[11] === 429, `${path}: ${codes.join()}`);
  }
  // The same for the other lists: a gift form (20 an hour).
  const ip = { "X-Forwarded-For": "10.88.1.1" };
  const gifts = [];
  for (let i = 0; i < 22; i++) gifts.push((await raw("POST", `/Schools/${u("sA")}/Donations`, null, { name: "x" }, ip)).status);
  expect(gifts[19] !== 429 && gifts[20] === 429, "gift form in capitals: " + gifts.join());
});

process.exit(ctx.finish() ? 1 : 0);
