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
    { id: "boss2", role: "super_admin", school_id: null, first_name: "Bea", last_name: "Boss", email: "boss2@x.test" },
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
  // What a person typed stays as typed: a password that looks like an id still works.
  sql(`update auth.users set encrypted_password = encode(sha256('ABCDEF0123456789ABCDEF0123456789'::bytea), 'hex') where id = '${u("adminA")}'`);
  const del = await raw("DELETE", `/programs/${u("pGone")}`, "adminA", { password: "ABCDEF0123456789ABCDEF0123456789" });
  expect(del.status === 200, "a password of 32 hex digits is not rewritten " + show(del));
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

await check("old parent invitation: no link to a child who has left the school since", async () => {
  sql(`insert into auth.users (id, email, email_confirmed_at, last_sign_in_at) values ('11111111-2222-4333-8444-888888888888', 'newparent@x.test', now(), now());
       insert into profiles (id, email, first_name) values ('11111111-2222-4333-8444-888888888888', 'newparent@x.test', 'Nia') on conflict (id) do update set email = excluded.email`);
  const links = (student) => Number(one(`select count(*) from parent_student_links where parent_id = '11111111-2222-4333-8444-888888888888' and student_id = '${u(student)}'`));
  const invite = async (student) => {
    const r = await raw("POST", "/invitations", "adminA", { email: "newparent@x.test", role: "parent", studentId: u(student), sendEmail: false });
    expect(r.status === 201, "invited " + show(r));
    return one(`select token from invitations where email = 'newparent@x.test' order by created_at desc limit 1`);
  };
  const accept = (token) => fetch(`${base}/invitations/accept/${token}`, { method: "POST", headers: { Authorization: `Bearer ${tokenFor("11111111-2222-4333-8444-888888888888")}`, "Content-Type": "application/json" }, body: "{}" }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const token = await invite("s2");
  // The child stops being a student here before the parent opens the link (made a teacher; a
  // purged account takes its invitations with it).
  const moved = await raw("PATCH", `/users/${u("s2")}/role`, "adminA", { role: "teacher" });
  expect(moved.status === 200, "role changed " + show(moved));
  const r = await accept(token);
  expect(r.status === 200, "accepted " + show(r));
  await ctx.settle(400);
  expect(links("s2") === 0, "no link to the child who left");
  // A child who is still a student is linked as before.
  sql(`delete from invitations where email = 'newparent@x.test'`);
  const t2 = await invite("s1");
  expect((await accept(t2)).status === 200, "second accept");
  await ctx.settle(400);
  expect(links("s1") === 1, "linked to the child who is still a student");
});

await check("assistant actions: a suspended person gets no broadcast, sizes are limited, a deleted program's course takes no announcement or reminder", async () => {
  const act = (who, tool, input) => raw("POST", "/agent/execute-action", who, { tool, input });
  sql(`update profiles set is_suspended = true where id = '${u("s2")}'`);
  ctx.emails.length = 0;
  const sent = await act("adminA", "send_broadcast", { target_role: "student", method: "email", subject: "Sports day", message: "Bring water." });
  expect(sent.status === 200, "broadcast " + show(sent));
  const to = ctx.emails.filter((m) => /Sports day/.test(m.subject ?? "")).map((m) => m.to);
  expect(to.includes("s1@x.test") && !to.includes("s2@x.test"), "who got it: " + to.join());
  const inbox = await act("adminA", "send_broadcast", { target_role: "student", method: "chat", subject: "Sports day", message: "Bring water." });
  expect(inbox.status === 200 && one(`select count(*) from internal_messages where to_user_id = '${u("s2")}'`) === "0", "no in-app copy for the suspended one " + show(inbox));
  for (const big of [{ subject: "x".repeat(201), message: "m" }, { subject: "s", message: "x".repeat(5001) }, { subject: ["a"], message: "m" }]) {
    const r = await act("adminA", "send_broadcast", { target_role: "student", method: "chat", ...big });
    expect(r.status === 400, "oversized or malformed broadcast " + show(r));
  }
  // cA2 is in a program that is then deleted.
  sql(`update auth.users set encrypted_password = encode(sha256('admin-pw'::bytea), 'hex') where id = '${u("adminA")}'`);
  expect((await raw("DELETE", `/programs/${u("pGone")}`, "adminA", { password: "admin-pw" })).status === 200, "program deleted");
  const before = one(`select (select count(*) from announcements) || '/' || (select count(*) from reminders)`);
  const a = await act("adminA", "create_announcement", { title: "Hello", content: "x", course_id: u("cA2") });
  const b = await act("tA2", "create_announcement", { title: "Hello", content: "x", course_id: u("cA2") });
  const c = await act("tA2", "create_reminder", { message: "Read", target_role: "student", send_at: new Date(Date.now() + 86400000).toISOString(), course_id: u("cA2") });
  expect([a, b, c].every((r) => r.status === 404), "deleted program's course: " + [a, b, c].map(show).join(" | "));
  expect(one(`select (select count(*) from announcements) || '/' || (select count(*) from reminders)`) === before, "nothing was posted");
  const fine = await act("tA", "create_announcement", { title: "Hello", content: "x", course_id: u("cA") });
  expect(fine.status === 200, "a live course still takes one " + show(fine));
});

await check("messages: a reply goes only to the other person of the conversation; sizes and types are checked", async () => {
  const send = (who, body) => raw("POST", "/messages", who, body);
  const first = await send("tA", { to_user_id: u("s1"), subject: "Your essay", body: "Well done." });
  expect(first.status < 300 && first.json?.id, "first message " + show(first));
  // tA "replies" in that conversation, but to a third person: s1 would read it under the conversation.
  const third = await send("tA", { to_user_id: u("s2"), subject: "About Sam", body: "SECRETNOTE between teachers", parent_id: first.json.id });
  expect(third.status === 400 && third.json?.code === "reply_recipient", "reply to a third person " + show(third));
  const seen = await raw("GET", `/messages/${first.json.id}`, "s1");
  expect(seen.status === 200 && !JSON.stringify(seen.json).includes("SECRETNOTE"), "the other party sees nothing addressed elsewhere");
  const reply = await send("s1", { to_user_id: u("tA"), subject: "Re: Your essay", body: "Thank you.", parent_id: first.json.id });
  expect(reply.status < 300, "a real reply still goes " + show(reply));
  for (const bad of [{ subject: "x".repeat(301), body: "b" }, { subject: "s", body: "x".repeat(20001) }, { subject: { a: 1 }, body: "b" }, { subject: "s", body: ["b"] }, { subject: "   ", body: "b" }]) {
    const r = await send("tA", { to_user_id: u("s1"), ...bad });
    expect(r.status === 400, "refused " + JSON.stringify(bad).slice(0, 40) + " " + show(r));
  }
  const res = (body) => raw("POST", `/courses/${u("cA")}/resources`, "tA", { resourceType: "link", externalUrl: "https://example.org/a", ...body });
  for (const bad of [{ title: { a: 1 } }, { title: "x".repeat(301) }, { title: "ok", description: ["x"] }, { title: "ok", section: "x".repeat(201) }]) {
    const r = await res(bad);
    expect(r.status === 400, "resource refused " + JSON.stringify(bad).slice(0, 40) + " " + show(r));
  }
  expect((await res({ title: "Reading list" })).status < 300, "a normal resource is saved");
});

await check("forgot password: our own mail server sends the link, for every kind of account; nobody learns who has an account; no flood; a mail server that refuses is said to everyone", async () => {
  let ip = 0;
  const ask = (body, headers = {}) => raw("POST", "/auth/forgot-password", null, body, { "X-Forwarded-For": `10.89.0.${++ip}`, ...headers });
  const mails = (to) => ctx.emails.filter((m) => m.to === to);
  const until = async (ok) => { for (let i = 0; i < 40 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); };
  const link = (m) => (m.html.match(/href="([^"]*reset-password[^"]*)"/) ?? [])[1]?.replace(/&amp;/g, "&") ?? "";
  sql(`insert into auth.users (id, email) values ('00000000-0000-4000-8000-00000000f0f0', 'alone@x.test')`);
  for (const to of ["owner@x.test", "admina2@x.test", "boss@x.test", "alone@x.test"]) {
    const r = await ask({ email: ` ${to.toUpperCase()} `, locale: "fr", next: "/dashboard/x?y=1" });
    expect(r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', `${to}: ${show(r)}`);
    await until(() => mails(to).length);
    expect(mails(to).length === 1, `${to}: ${mails(to).length} e-mails`);
    expect(/^https?:\/\/[^/]+\/auth\/reset-password\?link=[\w-]{40,}&next=%2Fdashboard%2Fx%3Fy%3D1$/.test(link(mails(to)[0])) && !/auth\/v1\/verify|token=/.test(mails(to)[0].html), `the link: ${link(mails(to)[0])}`);
    expect(/10 minutes/.test(mails(to)[0].html) && !/1 heure/.test(mails(to)[0].html), "it doesn't say ten minutes");
    expect(/lang="fr"/.test(mails(to)[0].html), "not in the language of the page");
  }
  // Nobody has it: the same answer, no e-mail.
  const none = await ask({ email: "nobody@x.test" });
  expect(none.status === 200 && JSON.stringify(none.json) === '{"ok":true}', `unknown: ${show(none)}`);
  // Again within a minute, from other places: the same answer, nothing more sent.
  for (let i = 0; i < 4; i++) expect((await ask({ email: "owner@x.test" })).status === 200, "again");
  await new Promise((r) => setTimeout(r, 300));
  expect(mails("owner@x.test").length === 1 && mails("nobody@x.test").length === 0, `flooded: ${mails("owner@x.test").length}, unknown: ${mails("nobody@x.test").length}`);
  // A page elsewhere, or a site that isn't a school's own address, gets nowhere.
  for (const [i, next] of ["//evil.test", "https://evil.test", "/\\evil.test", { a: 1 }, 7].entries()) {
    const to = `next${i}@x.test`;
    sql(`insert into auth.users (id, email) values (gen_random_uuid(), '${to}')`);
    await ask({ email: to, next }, {});
    await until(() => mails(to).length);
    expect(mails(to).length === 1 && !/evil/.test(mails(to)[0].html), `${JSON.stringify(next)}: ${link(mails(to)[0] ?? { html: "" })}`);
  }
  for (const email of [undefined, null, 5, {}, ["owner@x.test"], "", "x", "a@b", `${"a".repeat(300)}@x.test`]) expect((await ask({ email })).status === 400, `taken: ${JSON.stringify(email)}`);
  // The mail server refuses us: said, and the same to everyone.
  globalThis.__mailDown = true;
  try {
    const [a, b] = [await ask({ email: "adminA@x.test" }), await ask({ email: "nobody2@x.test" })];
    expect(a.status === 503 && a.json.code === "email_unavailable" && JSON.stringify(a) === JSON.stringify(b), `mail down: ${show(a)} / ${show(b)}`);
    const byAdmin = await call("POST", `/users/${u("adminA2")}/reset-password`, "owner");
    expect(byAdmin.status === 502, `an admin is told "sent": ${show(byAdmin)}`);
  } finally { globalThis.__mailDown = false; }
  // 30 in a quarter of an hour from one place, whatever the spelling.
  const codes = [];
  for (let i = 0; i < 32; i++) codes.push((await raw("POST", i % 2 ? "/Auth/Forgot-Password/" : "/auth/forgot-password", null, { email: "x" }, { "X-Forwarded-For": "10.89.9.9" })).status);
  expect(codes[29] === 400 && codes[30] === 429, codes.join());
});

await check("signing up with an address that has an account: the same answer for everyone, and its owner is written to, once an hour, in their language; nobody else is", async () => {
  let ip = 0;
  const ask = (body, headers = {}) => raw("POST", "/auth/sign-up-notice", null, body, { "X-Forwarded-For": `10.90.0.${++ip}`, ...headers });
  const mails = (to) => ctx.emails.filter((m) => m.to === to);
  const until = async (ok) => { for (let i = 0; i < 40 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); };
  const settle = () => new Promise((r) => setTimeout(r, 400));
  const later = () => sql("update notification_events set created_at = created_at - interval '61 minutes' where key like 'sign\\_up\\_notice%'");
  sql(`update auth.users set email_confirmed_at = now();
       update profiles set locale = 'es' where id = '${u("owner")}';
       update profiles set is_suspended = true where id = '${u("s3")}'`);
  const email = (a) => one(`select email from auth.users where id = '${u(a)}'`);
  // Another case and spaces; suspended; no school; the platform's own.
  for (const [who, words] of [["owner", /Ya tienes una cuenta/], ["s3", /You already have an account/], ["boss", /You already have an account/]]) {
    const to = email(who);
    const r = await ask({ email: ` ${to.toUpperCase()} `, locale: "fr" });
    expect(r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', `${who}: ${show(r)}`);
    await until(() => mails(to).length);
    const [m] = mails(to);
    expect(mails(to).length === 1 && (words.test(m.html) || (who === "boss" && /Vous avez déjà un compte/.test(m.html))), `${who}: ${mails(to).length} e-mails, ${m?.subject}`);
    expect(/\/auth\/login"/.test(m.html) && /\/auth\/login\?reset=1"/.test(m.html) && !/token|link=/.test(m.html) && !/\{\{|already_registered/.test(m.html + m.subject), `${who}: links or words`);
  }
  // Nobody has it, one waiting for its own confirmation, one that was deleted: the same answer, no e-mail.
  sql(`insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-4000-8000-00000000f0f1', 'fresh@x.test', null)`);
  const same = [];
  for (const to of ["nobody@x.test", "fresh@x.test", email("owner")]) same.push(JSON.stringify(await ask({ email: to })));
  await settle();
  expect(new Set(same).size === 1, same.join());
  expect(!mails("nobody@x.test").length && !mails("fresh@x.test").length && mails(email("owner")).length === 1, "an e-mail too many");
  // Many at once from many places: still one, and one more after an hour.
  later();
  await Promise.all(Array.from({ length: 8 }, () => ask({ email: email("adminA2") }))); await settle();
  expect(mails(email("adminA2")).length === 1, `${mails(email("adminA2")).length} e-mails at once`);
  // Neither the address nor the place is kept in the clear.
  const keys = one("select string_agg(key, ' ') from notification_events where key like 'sign\\_up\\_notice%'");
  expect(keys && !/@|10\.90/.test(keys), `kept: ${keys}`);
  // One place, many addresses: ten an hour.
  sql(`delete from notification_events where key like 'sign\\_up\\_notice%'`);
  for (let i = 0; i < 13; i++) {
    sql(`insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), 'many${i}@x.test', now())`);
    expect((await ask({ email: `many${i}@x.test` }, { "X-Forwarded-For": "10.90.7.7" })).status === 200, `many${i}`);
  }
  await until(() => ctx.emails.filter((m) => /^many/.test(m.to)).length >= 10); await settle();
  expect(ctx.emails.filter((m) => /^many/.test(m.to)).length === 10, `from one place: ${ctx.emails.filter((m) => /^many/.test(m.to)).length}`);
  // The mail didn't leave: the answer is the same, and the next one may.
  sql(`insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), 'later@x.test', now())`);
  globalThis.__mailDown = true;
  try { expect(JSON.stringify(await ask({ email: "later@x.test" })) === same[0], "said"); await settle(); } finally { globalThis.__mailDown = false; }
  ctx.emails.length = 0;
  await ask({ email: "later@x.test" }); await until(() => mails("later@x.test").length);
  expect(mails("later@x.test").length === 1, "the next one didn't leave");
  for (const bad of [undefined, null, 5, {}, ["owner@x.test"], "", "x", `${"a".repeat(300)}@x.test`]) expect((await ask({ email: bad })).status === 400, `taken: ${JSON.stringify(bad)}`);
  // 30 in a quarter of an hour from one place, whatever the spelling.
  const codes = [];
  for (let i = 0; i < 32; i++) codes.push((await raw("POST", i % 2 ? "/Auth/Sign-Up-Notice/" : "/auth/sign-up-notice", null, { email: "x" }, { "X-Forwarded-For": "10.90.9.9" })).status);
  expect(codes[29] === 400 && codes[30] === 429, codes.join());
});

await check("mail server down: an invitation and the assistant's broadcast are not called sent; the invitation waits and can be sent later", async () => {
  const state = (e) => one(`select status || '/' || coalesce(email_status, '') from invitations where email = '${e}'`);
  globalThis.__mailDown = true;
  let id;
  try {
    const r = await call("POST", "/invitations", "adminA", { email: "down1@x.test", role: "staff" });
    expect(r.status === 201 && r.json.emailed === false && state("down1@x.test") === "pending/held", `invited: ${show(r)}, listed as ${state("down1@x.test")}`);
    id = one("select id from invitations where email = 'down1@x.test'");
    const again = await call("POST", `/invitations/${id}/send`, "adminA");
    expect(again.status === 502 && again.json.code === "email_failed" && state("down1@x.test") === "pending/held", `sent again: ${show(again)}, listed as ${state("down1@x.test")}`);
    const bulk = await call("POST", "/invitations/bulk", "adminA", { rows: [{ email: "down2@x.test", role: "staff" }] });
    expect(bulk.json.succeeded === 0 && bulk.json.failed === 1 && state("down2@x.test") === "pending/held", `a list: ${show(bulk)}`);
    const all = await call("POST", "/agent/execute-action", "adminA", { tool: "send_broadcast", input: { target_role: "student", method: "email", subject: "Sports day", message: "Bring water." } });
    expect(all.status === 502 && all.json.code === "email_failed", `the broadcast: ${show(all)}`);
  } finally { globalThis.__mailDown = false; }
  ctx.emails.length = 0;
  const later = await call("POST", `/invitations/${id}/send`, "adminA");
  expect(later.status === 200, `when the mail works again: ${show(later)}`);
  expect(ctx.emails.some((m) => m.to === "down1@x.test") && state("down1@x.test") === "pending/sent", `then: ${state("down1@x.test")}`);
  // The students' list, "send now": the same, and what waits doesn't run out after a week.
  globalThis.__mailDown = true;
  try {
    const list = await call("POST", "/bulk-import/students/commit", "adminA", { sendInvitations: true, rows: [{ name: "Down Three", email: "down3@x.test" }] });
    expect(list.json.results?.[0]?.held === true && state("down3@x.test") === "pending/held", `the import: ${show(list)}`);
    expect(one("select expires_at > now() + interval '300 days' from invitations where email = 'down3@x.test'") === "t", "it runs out in a week, unsent");
  } finally { globalThis.__mailDown = false; }
  // One an SQL file had closed because it had run out can be sent again, alone and in a list.
  sql("update invitations set status = 'expired', expires_at = now() - interval '3 days' where email in ('down1@x.test', 'down3@x.test')");
  sql("delete from notification_events where key like 'invitation\\_sent:%'"); // days ago
  const old = await call("POST", `/invitations/${id}/send`, "adminA");
  const id3 = one("select id from invitations where email = 'down3@x.test'");
  const olds = await call("POST", "/bulk/invitations/send", "adminA", { ids: [id3] });
  expect(old.status === 200 && olds.json.succeeded === 1 && state("down1@x.test").startsWith("pending") && state("down3@x.test").startsWith("pending"), `run out: ${show(old)} / ${show(olds)}`);
});

await check("forgot password: the link works for ten minutes, once, and only as we made it", async () => {
  let ip = 0;
  const ask = (path, body) => raw("POST", path, null, body, { "X-Forwarded-For": `10.90.0.${++ip}` });
  sql(`insert into auth.users (id, email) values (gen_random_uuid(), 'ten@x.test')`);
  await ask("/auth/forgot-password", { email: "ten@x.test" });
  let mail;
  for (let i = 0; i < 40 && !mail; i++) { mail = ctx.emails.find((m) => m.to === "ten@x.test"); if (!mail) await new Promise((r) => setTimeout(r, 50)); }
  const locked = mail.html.match(/reset-password\?link=([\w-]+)/)[1];
  const open = (link) => ask("/auth/reset-link", { link });
  const real = Date.now, later = async (ms, f) => { Date.now = () => real() + ms; try { return await f(); } finally { Date.now = real; } };
  const soon = await later(9 * 60_000 + 50_000, () => open(locked));
  expect(soon.status === 200 && !!soon.json.token, `after 9:50: ${show(soon)}`);
  const late = await later(10 * 60_000 + 1000, () => open(locked));
  expect(late.status === 410 && late.json.code === "link_expired" && !late.json.token, `after 10:01: ${show(late)}`);
  const flip = (i) => { const b = Buffer.from(locked, "base64url"); b[i] ^= 1; return b.toString("base64url"); };
  for (const bad of [flip(0), flip(14), flip(30), flip(45), locked.slice(0, -4), "", "x", null, 5, {}, [locked], "a".repeat(5000), undefined]) expect((await open(bad)).status === 410, `opened: ${JSON.stringify(bad)?.slice(0, 40)}`);
  const verify = () => fetch(`${process.env.SUPABASE_URL}/auth/v1/verify`, { method: "POST", headers: { "Content-Type": "application/json", apikey: "x" }, body: JSON.stringify({ type: "recovery", token_hash: soon.json.token }) }).then((r) => r.status);
  expect((await verify()) === 200 && (await verify()) === 403, "the token opened twice, or never");
});

await check("forgot password asked from a school's own address: the link opens on ours, for everybody: the school runs its own", async () => {
  let ip = 0;
  ctx.emails.length = 0;
  sql(`update schools set custom_domain = 'beta-school.test', custom_domain_status = 'verified' where id = '${u("sB")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("tB")}', '${u("sA")}', 'teacher') on conflict do nothing;
       insert into auth.users (id, email) values (gen_random_uuid(), 'noschool@x.test'), (gen_random_uuid(), 'named@x.test');
       insert into profiles (id, email) select id, email from auth.users where email = 'named@x.test' on conflict (id) do nothing`);
  const hostFor = async (to) => {
    const r = await raw("POST", "/auth/forgot-password", null, { email: to }, { "X-Forwarded-For": `10.91.0.${++ip}`, Origin: "https://beta-school.test" });
    expect(r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', `${to}: ${show(r)}`);
    let m;
    for (let i = 0; i < 40 && !m; i++) { m = ctx.emails.find((x) => x.to.toLowerCase() === to.toLowerCase()); if (!m) await new Promise((d) => setTimeout(d, 50)); }
    return m ? new URL(m.html.match(/href="([^"]*reset-password[^"]*)"/)[1]).host : "no e-mail";
  };
  // Somebody can be made a member without a word of theirs: named as a sponsor and approved, they are a parent
  // of that school and of no other (lib/sponsorship.ts). And whoever runs the address isn't always the owner.
  sql(`insert into school_memberships (user_id, school_id, role) select id, '${u("sB")}', 'parent' from auth.users where email = 'named@x.test'; update schools set owner_id = '${u("adminB")}' where id = '${u("sB")}'`);
  const wrong = [];
  // Its own student, its owner, somebody only named as a sponsor; another school's admin and student, platform staff, a teacher of both schools, an account of no school.
  for (const to of ["sb1@x.test", "adminB@x.test", "named@x.test", "adminA@x.test", "s1@x.test", "boss2@x.test", "tB@x.test", "noschool@x.test"]) { const host = await hostFor(to); if (host === "beta-school.test" || host === "no e-mail") wrong.push(`${to} (${host})`); }
  expect(!wrong.length, `their link, with its token, opens on another school's server: ${wrong.join(", ")}`);
});

await check("a call or a live class started by several people at once is one room, not one each", async () => {
  const made = await call("POST", "/chat/channels", "tA", { type: "direct", memberIds: [u("s1")] });
  const ch = made.json?.id;
  expect(!!ch, `the conversation: ${show(made)}`);
  const calls = await Promise.all(Array.from({ length: 10 }, (_, i) => raw("POST", "/video/chat-calls", i % 2 ? "s1" : "tA", { channel_id: ch })));
  expect(calls.every((r) => r.status === 200 || r.status === 201), calls.map(show).join(" "));
  const rooms = new Set(calls.map((r) => r.json.jitsi_room));
  expect(rooms.size === 1, `they sit in ${rooms.size} different rooms`);
  // Hung up and called again: a new room, and one again.
  const id1 = calls[0].json.id;
  expect((await raw("PUT", `/video/chat-calls/${id1}/end`, "tA", {})).status === 200, "hang up");
  const again = await Promise.all(["tA", "s1", "s1"].map((w) => raw("POST", "/video/chat-calls", w, { channel_id: ch })));
  expect(again.every((r) => r.json.id !== id1 && r.json.status === "active") && new Set(again.map((r) => r.json.jitsi_room)).size === 1, `again: ${again.map(show).join(" ")}`);
  const classes = await Promise.all(Array.from({ length: 6 }, () => raw("POST", "/video/sessions", "tA", { course_id: u("cA") })));
  expect(classes.some((r) => r.status === 201), classes.map(show).join(" "));
  const live = one(`select count(*) from video_sessions where course_id = '${u("cA")}' and is_active`);
  expect(live === "1", `${live} live classes of one course`);
  // Started again later: replaces the earlier one.
  const next = await raw("POST", "/video/sessions", "tA", { course_id: u("cA") });
  expect(next.status === 201 && next.json.id !== classes[0].json.id && one(`select string_agg(id::text, ',') from video_sessions where course_id = '${u("cA")}' and is_active`) === next.json.id, `again: ${show(next)}`);
});

await check("odd rubrics are refused, not a crash", async () => {
  for (const rubric of [[null], [5], ["x"], [[]], [{}], {}, "x"]) {
    const r = await raw("POST", `/courses/${u("cA")}/assignments`, "tA", { title: "Essay", rubric });
    expect(r.status === 400, `${JSON.stringify(rubric)}: ${show(r)}`);
  }
});

await check("a super admin's announcement to a course is the course's school's: its students can read it", async () => {
  const a = await raw("POST", "/announcements", "boss2", { courseId: u("cA"), title: "From the platform" });
  expect(a.status === 201, show(a));
  const seen = await raw("GET", "/announcements", "s1");
  expect(seen.status === 200 && seen.json.some((x) => x.id === a.json.id), `s1 sees: ${show(seen)}`);
  const other = await raw("GET", "/announcements", "sB1");
  expect(!other.json.some((x) => x.id === a.json.id), "another school's student sees it");
});

process.exit(ctx.finish() ? 1 : 0);
