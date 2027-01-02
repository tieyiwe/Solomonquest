// Safety suite (the owner's decisions of 2026-12-26): what one click or one
// open door must not be able to do. Each check failed before its feature.
//
//   * view as:  no new password or sign-in e-mail from a view of someone's
//               account, and the person's own reset still works at once
//               (view-as-credentials.sql, lib/viewAs.ts)
//   * books:    no school goes while it owes or holds money, and its money
//               records stay for its former owner (school-money-records.sql)
//   * work:     a quiz or assignment students worked on needs the password, and
//               the school's admins keep a copy (deleted-graded-work.sql)
//   * account:  a super admin's delete says which schools, and never while
//               money is open or they own one
//   * people:   the console lists nobody until someone is looked for
//
// The gateway keeps sign-ins (auth.sessions) and changes passwords the way
// Supabase Auth does: every other sign-in ends in the same transaction. The
// real Supabase Auth isn't run here.
//
//   node suites/safety/run.mjs [filter]
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: true });
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "ownC", role: "admin", school_id: "sC", first_name: "Gia", last_name: "Owner", email: "ownc@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    // Works at Alpha now, also a teacher at Beta; an account with a role and no school.
    { id: "two", role: "teacher", school_id: "sA", first_name: "Tess", last_name: "Two", email: "two@x.test" },
    { id: "lost", role: "teacher", school_id: null, first_name: "Lou", last_name: "Lost", email: "lost@x.test" },
  );
  return S;
}

const ctx = await makeCtx({
  name: "safety",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    gw.beforeCommit = null;
    gw.authErrors.length = 0;
    ctx.sql(`update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}'; update schools set owner_id = '${q("ownC")}' where id = '${q("sC")}';
      insert into school_memberships (user_id, school_id, role) values ('${q("two")}', '${q("sB")}', 'teacher') on conflict do nothing;
      insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array['users.view']) on conflict (user_id) do update set permissions = excluded.permissions;
      delete from auth.sessions; delete from view_as_sessions;
      update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex');`);
  },
});
const { call, check, allow500, expect, ok, show, sql, A, base } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();

// ── talking to the sign-in service, as a browser does ───────────────────────
const auth = async (method, path, token, body) => {
  const r = await fetch(`http://127.0.0.1:${gw.port}/auth/v1${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : null };
};
const api = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json };
};
const signIn = async (who, pw = `pw-${one(`select email from auth.users where id = '${u(who)}'`)}`) => (await auth("POST", "/token?grant_type=password", null, { email: one(`select email from auth.users where id = '${u(who)}'`), password: pw }));
const viewAs = async (viewer, who) => ok(await call("POST", `/admin/impersonate/${who}`, viewer, {}), `${viewer} views as ${who}`).session.access_token;
const hash = (who) => one(`select encrypted_password from auth.users where id = '${u(who)}'`);
const pwIs = (who, pw) => hash(who) === crypto.createHash("sha256").update(pw).digest("hex");
const views = (who) => Number(one(`select count(*) from auth.sessions s join view_as_sessions v on v.session_id = s.id where s.user_id = '${u(who)}'`));
const serviceKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY;

await check("view as: the sign-in of a view can't set a new password, ask for another e-mail or phone; nothing changes and the viewer gets no way in", async () => {
  for (const [viewer, who] of [["adminA", "s1"], ["super", "adminB"], ["super", "two"], ["super", "lost"]]) {
    const v = await viewAs(viewer, who);
    const before = hash(who);
    const r = await auth("PUT", "/user", v, { password: "taken-over-1" });
    expect(r.status === 500 && hash(who) === before, `${viewer} set ${who}'s password: ${r.status}`);
    const m = await auth("PUT", "/user", v, { email: "mine@evil.test" });
    expect(m.status === 500 && one(`select coalesce(email_change, '') from auth.users where id = '${u(who)}'`) === "", `${viewer} asked for another address of ${who}: ${m.status}`);
    expect((await signIn(who, "taken-over-1")).status === 400, `the new password works for ${who}`);
    expect((await auth("GET", "/user", v)).status === 200, "the view itself broke");
  }
});

await check("view as: Test Mode is a view too, and so is one renewed with its refresh token", async () => {
  sql(`update profiles set test_mode_enabled = true where id = '${u("tA")}'`);
  const s = ok(await call("POST", "/admin/impersonate/s2", "tA", {}), "Test Mode").session;
  expect((await auth("PUT", "/user", s.access_token, { password: "taken-over-1" })).status === 500, "Test Mode changed a password");
  const again = await auth("POST", "/token?grant_type=refresh_token", null, { refresh_token: s.refresh_token.replace("s2", u("s2")) }); // answers name people by their alias
  expect(again.status === 200, `renewing: ${show(again)} ${s.refresh_token}`);
  expect((await auth("PUT", "/user", again.json.access_token, { password: "taken-over-1" })).status === 500, "a renewed view changed a password");
});

await check("view as: the person's own change, their forgotten-password link and the server's reset work at once during a view, and end it", async () => {
  // Their own sign-in.
  let v = await viewAs("adminA", "s1");
  const own = (await signIn("s1")).json.access_token;
  expect((await auth("PUT", "/user", own, { password: "my-own-new-1" })).status === 200 && pwIs("s1", "my-own-new-1"), `own change: ${gw.authErrors}`);
  expect(views("s1") === 0 && (await auth("GET", "/user", v)).status === 403, "the view outlived the person's new password");
  expect((await auth("PUT", "/user", v, { password: "taken-over-1" })).status === 403 && pwIs("s1", "my-own-new-1"), "the ended view changed it back");
  // The link from their e-mail: a sign-in of its own that isn't a view.
  v = await viewAs("adminA", "s2");
  const link = await auth("POST", "/admin/generate_link", serviceKey(), { type: "recovery", email: "s2@x.test" });
  const rec = await auth("POST", "/verify", null, { type: "recovery", token_hash: link.json.hashed_token });
  expect((await auth("PUT", "/user", rec.json.access_token, { password: "forgot-it-1" })).status === 200 && pwIs("s2", "forgot-it-1"), `forgotten password: ${gw.authErrors}`);
  // The server (service role); the last view of them ended a minute ago.
  sql(`update view_as_sessions set ended_at = now() - interval '61 seconds' where ended_at is not null`);
  v = await viewAs("adminA", "s2");
  const reset = await auth("PUT", `/admin/users/${u("s2")}`, serviceKey(), { password: "by-the-server-1" });
  expect(reset.status === 200 && pwIs("s2", "by-the-server-1"), `reset by the server: ${show(reset)}`);
  expect(views("s2") === 0, "the view outlived the server's reset");
});

await check("view as: leaving it ends the sign-in at once; a change sent a moment before leaving is refused too; a minute later the person is free", async () => {
  const v = await viewAs("adminA", "s1");
  const before = hash("s1");
  // The change is still being worked out when the viewer leaves.
  gw.beforeCommit = async () => { gw.beforeCommit = null; expect((await auth("POST", "/logout?scope=local", v)).status === 204, "leaving"); };
  const r = await auth("PUT", "/user", v, { password: "taken-over-1" });
  expect(r.status === 500 && hash("s1") === before, `sent just before leaving: ${r.status}`);
  expect(views("s1") === 0, "still open after leaving");
  expect(one(`select user_id::text from view_as_sessions where ended_at is not null`) === u("s1"), "the end wasn't noted");
  sql(`update view_as_sessions set ended_at = now() - interval '61 seconds'`);
  const own = (await signIn("s1")).json.access_token;
  expect((await auth("PUT", "/user", own, { email: "new@x.test" })).status === 200, `own e-mail a minute after: ${gw.authErrors}`);
});

await check("view as: changing one's own e-mail ends the views of it first; a view, a help tab or an assist tab can't do that; an address already waiting is still confirmed", async () => {
  const v = await viewAs("adminA", "s1");
  const own = (await signIn("s1")).json.access_token;
  expect((await auth("PUT", "/user", own, { email: "new@x.test" })).status === 500, "a new address during a view went through");
  const no = await api("POST", "/me/end-views", v);
  expect(no.status === 403 && no.json.code === "view_as" && views("s1") === 1, `from the view: ${show(no)}`);
  expect((await api("POST", "/me/end-views", (await signIn("s2")).json.access_token)).json.ended === 0 && views("s1") === 1, "someone else ended it");
  const yes = await api("POST", "/me/end-views", own);
  expect(yes.status === 200 && yes.json.ended === 1 && views("s1") === 0, `own: ${show(yes)}`);
  expect((await auth("PUT", "/user", own, { email: "new@x.test" })).status === 200, `then the address: ${gw.authErrors}`);
  // The link in the mail is opened while someone views the account again.
  await viewAs("adminA", "s1");
  sql(`update auth.users set email = 'new@x.test', email_change = '' where id = '${u("s1")}'`);
  expect(one(`select email from profiles where id = '${u("s1")}'`) === "new@x.test", "a confirmed address didn't arrive");
});

await check("view as: one left open is ended by the scheduled work after 12 hours, not before; a new one is untouched", async () => {
  const old = await viewAs("adminA", "s1"); const fresh = await viewAs("adminA", "s2");
  sql(`update view_as_sessions set created_at = now() - interval '11 hours 50 minutes'`);
  const run = async () => { const r = await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET, authorization: `Bearer ${process.env.CRON_SECRET}` } }); expect(r.status < 300, `scheduled work: ${r.status}`); };
  await run();
  expect(views("s1") === 1 && views("s2") === 1, "ended too early");
  sql(`update view_as_sessions set created_at = now() - interval '12 hours 1 minute' where user_id = '${u("s1")}'`);
  await run();
  expect(views("s1") === 0 && views("s2") === 1, `open now: ${views("s1")}, ${views("s2")}`);
  expect((await auth("GET", "/user", old)).status === 403 && (await auth("GET", "/user", fresh)).status === 200, "the wrong one ended");
});

await check("view as: never an outage: signing in, up and renewing work with the table gone, and a password change goes through as before; no data tells a signed-in user", async () => {
  await viewAs("adminA", "s1");
  expect((await signIn("s1")).status === 200, "signing in during a view");
  const denied = one(`select has_table_privilege('authenticated', 'view_as_sessions', 'select')::text || has_function_privilege('authenticated', 'end_view_sign_ins(uuid, interval)', 'execute')::text || has_function_privilege('anon', 'end_view_sign_ins(uuid, interval)', 'execute')::text`);
  expect(denied === "falsefalsefalse", `open to the browser: ${denied}`);
  sql(`alter table view_as_sessions rename to view_as_gone`);
  try {
    const own = await signIn("s1");
    expect(own.status === 200, "signing in without the table");
    expect((await auth("PUT", "/user", own.json.access_token, { password: "still-works-1" })).status === 200 && pwIs("s1", "still-works-1"), `without the table: ${gw.authErrors}`);
    expect((await auth("POST", "/signup", null, { email: "fresh@x.test", password: "abc-12345" })).status === 200, "signing up");
    expect((await auth("POST", "/logout?scope=local", own.json.access_token)).status === 204, "signing out");
  } finally { sql(`alter table view_as_gone rename to view_as_sessions`); }
});

// ── money and work ──────────────────────────────────────────────────────────
const cron = async () => {
  sql(`delete from scheduled_job_runs`);
  const r = await fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET, authorization: `Bearer ${process.env.CRON_SECRET}` } });
  expect(r.status < 300, `scheduled work: ${r.status}`);
};
const n = (q) => Number(one(q));
const id2 = (a) => alias(a);
const pw = (who) => ({ password: `pw-${one(`select email from auth.users where id = '${u(who)}'`)}` });
const entry = (school, student, cents, kind = "payment", more = {}) => sql(`insert into tuition_ledger_entries (school_id, student_id, amount_cents, kind, method, receipt_number, note, voided_at, void_reason) values ('${u(school)}', '${u(student)}', ${cents}, '${kind}', 'cash', ${more.receipt ? `'${more.receipt}'` : "null"}, 'a private note', ${more.void ? "now(), 'typed wrong'" : "null, null"})`);
const bill = (school, student, cents) => sql(`insert into tuition_payments (school_id, student_id, amount_cents, payment_method, status) values ('${u(school)}', '${u(student)}', ${cents}, 'full', 'pending')`);
const csv = async (path, who) => { const t = who.startsWith("ey") ? who : (await signIn(who)).json.access_token; const r = await fetch(base + path, { headers: { authorization: `Bearer ${t}` } }); return { status: r.status, text: await r.text() }; };
/** A school of nobody but its owner, with settled books, archived. */
const archived = async (school = "sC") => {
  const r = await call("POST", `/super-admin/schools/${school}/delete`, "super", {});
  expect(r.status === 200, `archiving ${school}: ${show(r)}`);
  return one(`select id from school_archive where school_id = '${u(school)}' and restored_at is null and permanently_deleted_at is null`);
};
const settledBooks = () => {
  bill("sC", "s3", 10000);
  entry("sC", "s3", 12000, "payment", { receipt: "R-1" });
  entry("sC", "s3", 2000, "refund");
  entry("sC", "s3", 5500, "payment", { receipt: "R-void", void: true });
  sql(`insert into donations (school_id, donor_name, donor_email, donor_phone, amount_cents, method, status, reference, received_at) values ('${u("sC")}', 'Dora Giver', 'dora@secret.test', '555-0101', 7500, 'other', 'received', 'D-1', now());
    insert into expenses (school_id, category, description, amount_cents) values ('${u("sC")}', 'rent', '=cmd()', 30000);
    insert into student_applications (school_id, applicant_id, status, fee_status, fee_amount_cents, fee_currency, fee_paid_at, applicant_first_name, applicant_last_name, applicant_email) values ('${u("sC")}', '${u("s3")}', 'approved', 'paid', 2500, 'usd', now(), 'Sid', 'NotEnrolled', 'sid@secret.test');`);
};

const OWED = {
  held: () => sql(`insert into student_applications (id, school_id, applicant_id, status) values ('77777777-7777-4777-8777-777777777777', '${u("sC")}', '${u("s2")}', 'under_review') on conflict do nothing; insert into admission_payments (school_id, payer_kind, payer_name, student_name, due_when, registration_cents, status, paid_at) values ('${u("sC")}', 'applicant', 'Pay Er', 'Stu Dent', 'approval', 5000, 'paid', now())`),
  refund: () => sql(`insert into student_applications (id, school_id, applicant_id, status) values ('77777777-7777-4777-8777-777777777777', '${u("sC")}', '${u("s2")}', 'under_review') on conflict do nothing; insert into admission_payments (school_id, payer_kind, payer_name, student_name, due_when, registration_cents, status, paid_at, refund_cents) values ('${u("sC")}', 'applicant', 'Pay Er', 'Stu Dent', 'approval', 5000, 'refund_owed', now(), 5000)`),
  dispute: () => sql(`insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, person_name, amount_cents, status) values ('${u("sC")}', 'dp_1', 'pi_1', 'tuition', 'Dis Pute', 900, 'needs_response')`),
  credit: () => entry("sC", "s3", 700),
  unchecked: () => sql(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, memo_code) values ('${u("sC")}', '${u("p1")}', '${u("s3")}', 'tuition', 800, 'SQ-1')`),
};
const clearOwed = () => sql(`delete from admission_payments; delete from payment_disputes; delete from manual_payment_reports; delete from tuition_ledger_entries where amount_cents = 700`);

await check("books: a school that owes or holds money isn't archived, asked to be deleted, approved, or purged by hand or by the hour; what is owed is said", async () => {
  for (const [kind, make] of Object.entries(OWED)) {
    clearOwed(); make();
    const r = await call("POST", "/super-admin/schools/sC/delete", "super", {});
    expect(r.status === 409 && r.json.code === "money_owed" && r.json.owed.length === 1 && r.json.owed[0].kind === kind && r.json.owed[0].cents > 0, `${kind}: direct ${show(r)}`);
    const q = await call("DELETE", "/super-admin/schools/sC/quick-delete", "super");
    expect(q.status === 409 && q.json.code === "money_owed", `${kind}: quick ${show(q)}`);
    const own = await call("POST", "/schools/sC/request-deletion", "ownC", {});
    expect(own.status === 409 && own.json.owed[0].people.length === 1, `${kind}: request ${show(own)}`);
    allow500();
    const raw = sql(`do $$ begin perform purge_school('${u("sC")}'); raise exception 'purged'; exception when others then raise notice '%', sqlerrm; perform set_config('app.said', sqlerrm, false); end $$; select current_setting('app.said')`);
    expect(/money_owed/.test(raw) && n(`select count(*) from schools where id = '${u("sC")}'`) === 1, `${kind}: the database itself: ${raw}`);
  }
  sql(`insert into school_deletion_requests (id, school_id, school_name, requested_by, status) values ('88888888-8888-4888-8888-888888888888', '${u("sC")}', 'Gamma', '${u("ownC")}', 'pending')`);
  const ap = await call("POST", "/super-admin/deletion-requests/88888888-8888-4888-8888-888888888888/approve", "super", {});
  expect(ap.status === 409 && ap.json.code === "money_owed" && one("select status from school_deletion_requests") === "pending", `approving: ${show(ap)}`);
  sql("update school_deletion_requests set status = 'approved'");
  const ex = await call("POST", "/super-admin/schools/sC/execute-deletion", "super", {});
  expect(ex.status === 409 && ex.json.code === "money_owed" && n("select count(*) from schools where deleted_at is not null") === 0, `carrying it out: ${show(ex)}`);
  // A supervisor is told what kind, never who or how much.
  sql(`update platform_supervisor_permissions set permissions = array['schools.archive']`);
  const s = await call("POST", "/super-admin/schools/sC/delete", "sup", {});
  expect(s.status === 409 && s.json.owed[0].kind === "unchecked" && s.json.owed[0].cents === undefined && s.json.owed[0].people === undefined, `supervisor: ${show(s)}`);
  // Students who owe the school don't stop it.
  clearOwed(); bill("sC", "s3", 4000);
  await archived();
});

await check("books: a payment that arrives after archiving keeps the school past its deadline without stopping the other deletions; it can then be opened again", async () => {
  await archived("sC"); sql(`update school_memberships set school_id = school_id`);
  sql(`insert into schools (id, name, slug, is_active, deleted_at) values ('11111111-1111-4111-8111-111111111111', 'Zed', 'zed', false, now());
    insert into school_archive (school_id, school_data, restore_deadline) values ('11111111-1111-4111-8111-111111111111', '{"name":"Zed"}', now() - interval '1 day');
    update school_archive set restore_deadline = now() - interval '2 days' where school_id = '${u("sC")}'`);
  OWED.refund();
  sql(`select purge_expired_school_archives()`);
  expect(n(`select count(*) from schools where slug = 'zed'`) === 0, "one blocked school stopped the rest");
  expect(n(`select count(*) from schools where id = '${u("sC")}'`) === 1, "a school that owes money was deleted");
  const list = ok(await call("GET", "/super-admin/archive", "super"), "archive");
  expect(list.length === 1 && list[0].expired && list[0].owesMoney === true, show({ json: list }));
  const gone = await call("POST", `/super-admin/archive/${list[0].id}/delete-permanently`, "super", { confirmName: "Gamma" });
  expect(gone.status === 409 && gone.json.code === "money_owed", `by hand: ${show(gone)}`);
  ok(await call("POST", `/super-admin/archive/${list[0].id}/restore`, "super", {}), "opening it again");
  expect(n(`select count(*) from schools where id = '${u("sC")}' and is_active and deleted_at is null`) === 1, "not open");
  // Without money owed, the deadline stands.
  clearOwed(); const again = await archived(); sql(`update school_archive set restore_deadline = now() - interval '1 day' where id = '${again}'`);
  expect((await call("POST", `/super-admin/archive/${again}/restore`, "super", {})).status === 400, "restored past the deadline");
});

await check("a school deleted for good while the platform has more than 1,000 unused files: its chat attachments go all the same, all of them, nobody else's", async () => {
  sql(`update schools set logo_url = 'https://x.supabase.co/storage/v1/object/public/school-assets/school-logos/' || id || '/logo.png' where id = '${u("sA")}';
       insert into chat_channels (id, school_id, name, type) values ('00000000-0000-4000-8000-00000000cc01', '${u("sC")}', 'Gamma', 'private');
       insert into storage.objects (bucket_id, name, created_at, updated_at) select 'chat-attachments', '00000000-0000-4000-8000-00000000aa01/' || lpad(g::text, 5, '0') || '.pdf', now() - interval '9 days', now() - interval '9 days' from generate_series(1, 1100) g;
       insert into storage.objects (bucket_id, name, created_at, updated_at) select 'chat-attachments', '00000000-0000-4000-8000-00000000cc01/' || lpad(g::text, 5, '0') || '.jpg', now() - interval '9 days', now() - interval '9 days' from generate_series(1, 1050) g`);
  const files = (folder) => n(`select count(*) from storage.objects where bucket_id = 'chat-attachments' and name like '%${folder}/%'`);
  const seen = ok(await call("POST", "/super-admin/storage/orphans", "super", { dryRun: true, graceDays: 7 }), "preview");
  const id = await archived();
  ok(await call("POST", `/super-admin/archive/${id}/delete-permanently`, "super", { confirmName: "gamma" }), "for good");
  expect(files("cc01") === 0 && files("aa01") === 1100, `left: ${files("cc01")} of the school's, ${files("aa01")} others`);
  expect(seen.count === 2150, "the preview counts " + JSON.stringify(seen).slice(0, 200));
});

await check("books: the former owner keeps the books, also without a school: right figures, names as they stood, no private details; nobody else sees them", async () => {
  settledBooks();
  const live = ok(await call("GET", "/schools/sC/deletion-check", "ownC"), "before");
  expect(live.owed.length === 0 && live.keptYears === 7 && ["payments", "charges", "fees", "donations", "expenses", "balances"].every((x) => live.sections.includes(x)), show({ json: live }));
  const before = await csv(`/schools/${u("sC")}/books/export?section=payments`, "ownC");
  const id = await archived();
  ok(await call("POST", `/super-admin/archive/${id}/delete-permanently`, "super", { confirmName: "gamma" }), "for good");
  expect(n(`select count(*) from schools where id = '${u("sC")}'`) === 0 && n(`select count(*) from tuition_ledger_entries`) === 0, "not deleted");
  expect(one(`select coalesce(school_id::text, 'none') from profiles where id = '${u("ownC")}'`) === "none", "the owner still has a school");
  const mine = ok(await call("GET", "/me/school-records", "ownC"), "own list");
  expect(mine.length === 1 && mine[0].schoolName === "Gamma" && mine[0].keptUntil.slice(0, 4) === String(new Date().getUTCFullYear() + 7), show({ json: mine }));
  const t = mine[0].totals[0];
  expect(t.currency === "USD" && t.tuitionCents === 12000 && t.refundedCents === 2000 && t.feesCents === 2500 && t.donationsCents === 7500 && t.expensesCents === 30000, `totals: ${JSON.stringify(t)}`);
  const pay = ok(await call("GET", `/school-records/${mine[0].id}?section=payments`, "ownC"), "rows");
  expect(pay.total === 3 && pay.rows.some((r) => r.receipt === "R-1" && r.name === "Sid NotEnrolled" && r.cents === 12000) && pay.rows.some((r) => r.status === "void"), show({ json: pay }));
  const bal = ok(await call("GET", `/school-records/${mine[0].id}?section=balances`, "ownC"), "balances").rows;
  expect(bal.length === 1 && bal[0].cents === 0 && bal[0].paidCents === 10000, show({ json: bal }));
  const after = await csv(`/school-records/${mine[0].id}/export?section=payments`, "ownC");
  expect(after.status === 200 && after.text === before.text && /R-1/.test(after.text), `the copy differs from the books: ${after.text}\n${before.text}`);
  expect(/'=cmd\(\)/.test((await csv(`/school-records/${mine[0].id}/export?section=expenses`, "ownC")).text), "a formula in a download");
  const raw = one(`select string_agg(row::text, ' ') from school_money_record_rows`);
  expect(!/secret\.test|555-0101|private note/.test(raw), "private details were kept");
  for (const who of ["adminA", "tA", "s1", "s3", "p1", "two", "lost", "sup"]) {
    expect((await call("GET", `/school-records/${mine[0].id}`, who)).status === 404, `${who} opened them`);
    expect((await call("GET", `/school-records/${mine[0].id}/export?section=payments`, who)).status === 404, `${who} downloaded them`);
    expect(ok(await call("GET", "/me/school-records", who), who).length === 0, `${who} lists them`);
    expect((await call("GET", "/super-admin/school-records", who)).status === 403, `${who} lists all`);
  }
  expect(ok(await call("GET", "/super-admin/school-records", "super"), "super").length === 1 && (await call("GET", `/school-records/${mine[0].id}`, "super")).status === 200, "super admin");
  expect(one(`select has_table_privilege('authenticated', 'school_money_records', 'select')::text || has_table_privilege('authenticated', 'school_money_record_rows', 'select')::text`) === "falsefalse", "open to the browser");
  // An admin of a school the former owner joins, viewing as them, sees nothing of it.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("ownC")}', '${u("sA")}', 'teacher'); update profiles set school_id = '${u("sA")}', role = 'teacher' where id = '${u("ownC")}'`);
  ctx.seen?.clear?.();
  const v = await viewAs("adminA", "ownC");
  const id2 = mine[0].id;
  const seen = await api("GET", "/me/school-records", v);
  expect(seen.status === 200 && seen.json.length === 0 && (await api("GET", `/school-records/${one("select id from school_money_records")}`, v)).status === 404, `a viewer: ${show(seen)}`);
  expect(ok(await call("GET", "/me/school-records", "ownC"), "own, in a school")[0].id === id2, "in another school now");
  // Their account goes: the records stay, for super admins only, without a link to them.
  sql(`select purge_user('${u("ownC")}')`);
  expect(n(`select count(*) from school_money_records where owner_id is null and owner_name = 'Gia Owner'`) === 1 && ok(await call("GET", "/super-admin/school-records", "super"), "super").length === 1, "after the owner's account");
  sql(`update school_money_records set deleted_at = now() - interval '6 years 360 days'`); await cron();
  expect(n("select count(*) from school_money_records") === 1, "gone too early");
  sql(`update school_money_records set deleted_at = now() - interval '7 years 1 day'`); await cron();
  expect(n("select count(*) from school_money_records") === 0 && n("select count(*) from school_money_record_rows") === 0, "kept for more than 7 years");
});

await check("books: shown until the last minute of the seventh year and not after, also when the clean-up hasn't run; a 29 February takes nothing a day early", async () => {
  settledBooks();
  const id = await archived();
  ok(await call("POST", `/super-admin/archive/${id}/delete-permanently`, "super", { confirmName: "gamma" }), "for good");
  const rec = one("select id from school_money_records");
  const seen = async () => [ok(await call("GET", "/me/school-records", "ownC"), "own").length, ok(await call("GET", "/super-admin/school-records", "super"), "all").length, (await call("GET", `/school-records/${rec}`, "ownC")).status, (await csv(`/school-records/${rec}/export?section=payments`, "ownC")).status].join(" ");
  sql(`update school_money_records set deleted_at = now() - interval '7 years' + interval '2 minutes'`); await cron();
  expect((await seen()) === "1 1 200 200", `the last minutes: ${await seen()}`);
  sql(`update school_money_records set deleted_at = now() - interval '7 years' - interval '1 minute'`);
  expect((await seen()) === "0 0 404 404", `past seven years: ${await seen()}`);
  // On 29 February 2028 "seven years ago" is not 1 March 2021: that record has a day to go.
  sql(`update school_money_records set deleted_at = '2021-03-01T01:00:00Z'`);
  const Real = Date, at = Real.parse("2028-02-29T12:00:00Z");
  globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(at); } static now() { return at; } };
  try { await cron(); } finally { globalThis.Date = Real; }
  expect(n("select count(*) from school_money_records") === 1, "deleted on 29 February, a day before its seven years were over");
});

await check("books: the balances kept are those the school saw, currency by currency; only its own admins and super admins download them before; a school without money leaves nothing", async () => {
  bill("sA", "s1", 10000); entry("sA", "s1", 3000); entry("sA", "s1", 1000, "discount"); entry("sA", "s1", -500, "adjustment"); entry("sA", "s1", 200, "adjustment"); entry("sA", "s1", 400, "refund"); entry("sA", "s1", 9999, "payment", { void: true });
  bill("sA", "s2", 2000); entry("sA", "s2", 2600);
  const app = ok(await call("GET", "/accounting/balances", "adminA"), "balances");
  const rows = (app.rows ?? app.students ?? app.balances ?? app);
  const kept = JSON.parse(one(`select json_agg(row order by n) from sq_school_books('${u("sA")}', 'balances')`));
  for (const [who, cents] of [["Sam One", 6700 + 0], ["Sue Two", -600]]) {
    const k = kept.find((r) => r.name === who);
    const a = rows.find((r) => (r.studentName ?? r.name) === who);
    const app = a.balanceCents > 0 ? a.balanceCents : -(a.creditCents ?? -a.balanceCents);
    expect(k.cents === app && (who !== "Sue Two" || k.cents === cents), `${who}: kept ${k.cents}, shown ${app}: ${JSON.stringify(a)}`);
  }
  for (const who of ["tA", "s1", "p1", "adminB", "ownC", "stA", "two", "lost", "sup"]) {
    expect((await call("GET", "/schools/sA/deletion-check", who)).status === 403 && (await call("GET", "/schools/sA/books/export?section=payments", who)).status === 403, `${who} got the books`);
  }
  expect((await call("GET", "/schools/sA/books/export?section=people", "adminA")).status === 400, "a section that isn't one");
  ok(await call("DELETE", "/super-admin/schools/sC/quick-delete", "super"), "an empty school");
  expect(n("select count(*) from school_money_records") === 0, "empty records were kept");
});

// ── a quiz or assignment students worked on ─────────────────────────────────
const Q = "22222222-2222-4222-8222-222222222222", Q1 = "22222222-2222-4222-8222-222222222223", AS = "33333333-3333-4333-8333-333333333333";
const quiz = (course = "cA", tries = true) => sql(`insert into quizzes (id, course_id, title, is_published) values ('${Q}', '${u(course)}', 'Cells', true);
  insert into quiz_questions (id, quiz_id, type, question, options, correct_answer, points) values ('${Q1}', '${Q}', 'multiple_choice', 'What is it?', '[{"id":"a","text":"A cell"},{"id":"b","text":"A stone"}]', '"a"', 2);
  ${tries ? `insert into quiz_attempts (quiz_id, student_id, status, score, submitted_at, answers, graded_answers) values
    ('${Q}', '${u("s1")}', 'graded', 100, now(), '{"${Q1}":"a"}', '[{"question_id":"${Q1}","submitted_answer":"a","score":2,"max_score":2}]'),
    ('${Q}', '${u("s2")}', 'graded', 0, now(), '{"${Q1}":"b"}', '[{"question_id":"${Q1}","submitted_answer":"b","score":0,"max_score":2}]')` : "select 1"}`);
const assignment = (course = "cA", work = true) => sql(`insert into assignments (id, course_id, title, instructions, points_possible, is_published) values ('${AS}', '${u(course)}', 'Essay', 'Write a page', 20, true);
  ${work ? `insert into submissions (id, assignment_id, student_id, content, grade, feedback, status, file_url, file_name) values ('44444444-4444-4444-8444-444444444444', '${AS}', '${u("s1")}', 'My essay', 17, 'Well done', 'graded', '${AS}/${u("s1")}/essay.pdf', 'essay.pdf');
    insert into transcripts (student_id, school_id, course_id, assignment_id, submission_id, grade) values ('${u("s1")}', '${u("sA")}', '${u(course)}', '${AS}', '44444444-4444-4444-8444-444444444444', '17') on conflict (submission_id) do nothing;
    insert into storage.buckets (id, name, public) values ('submission-files', 'submission-files', false) on conflict do nothing;
    insert into storage.objects (bucket_id, name) values ('submission-files', '${AS}/${u("s1")}/essay.pdf'), ('submission-files', '${AS}/${u("s1")}/older.pdf'), ('submission-files', 'other/${u("s1")}/keep.pdf') on conflict do nothing` : "select 1"}`);
const items = [["quizzes", Q, quiz], ["assignments", AS, assignment]];

await check("work: one with students' work needs the password; without it, with a wrong one, or five wrong ones, nothing goes; one nobody worked on goes with one click", async () => {
  for (const [path, id, make] of items) {
    for (const who of ["tA", "adminA"]) {
      make();
      const ask = await call("DELETE", `/${path}/${id}`, who);
      expect(ask.status === 409 && ask.json.code === "has_student_work" && ask.json.students === (path === "quizzes" ? 2 : 1) && ask.json.confirmWith === "password", `${who} ${path}: ${show(ask)}`);
      const wrong = await call("DELETE", `/${path}/${id}`, who, { password: "nope" });
      expect(wrong.status === 403 && wrong.json.code === "password_incorrect", show(wrong));
      expect((await call("DELETE", `/${path}/${id}`, who, { password: "" })).status === 401, "an empty password");
      expect((await call("DELETE", `/${path}/${id}`, who, { confirmName: "Cells" })).status === 401, "a title instead of the password");
      expect(n(`select count(*) from ${path} where id = '${id}'`) === 1 && n("select count(*) from deleted_graded_work") === 0, "something went");
      const done = await call("DELETE", `/${path}/${id}`, who, pw(who));
      expect(done.status === 204 && n(`select count(*) from ${path} where id = '${id}'`) === 0, `right password: ${show(done)}`);
      expect(n(`select count(*) from deleted_graded_work where deleted_by = '${u(who)}' and source = 'item'`) === 1, "no copy");
      sql("delete from deleted_graded_work"); globalThis.__resetReauth?.();
      make(undefined, false);
      expect((await call("DELETE", `/${path}/${id}`, who)).status === 204 && n("select count(*) from deleted_graded_work") === 0, "without any work");
    }
  }
  quiz();
  for (let i = 0; i < 5; i++) await call("DELETE", `/quizzes/${Q}`, "tA", { password: `no-${i}` });
  const locked = await call("DELETE", `/quizzes/${Q}`, "tA", pw("tA"));
  expect(locked.status === 429 && n(`select count(*) from quizzes`) === 1, `after five wrong ones: ${show(locked)}`);
  globalThis.__resetReauth?.();
  for (const who of ["tA2", "tB", "adminB", "s1", "p1", "stA", "two", "lost", "sup"]) {
    const r = await call("DELETE", `/quizzes/${Q}`, who, pw(who));
    expect([403, 404].includes(r.status) && r.json?.students === undefined, `${who}: ${show(r)}`);
  }
  expect(n(`select count(*) from quizzes`) === 1, "someone else deleted it");
});

await check("work: a quiz deleted while someone is taking it: the copy shows what they had answered so far, not the note of what they were asked", async () => {
  quiz();
  sql("update quiz_attempts set status = 'in_progress', submitted_at = null, score = null, graded_answers = (select jsonb_agg(jsonb_build_object('question_id', g ->> 'question_id')) from jsonb_array_elements(graded_answers) g)");
  expect((await call("DELETE", `/quizzes/${Q}`, "tA", pw("tA"))).status === 204, "deleted");
  const q = ok(await call("GET", `/deleted-work/${ok(await call("GET", "/deleted-work", "adminA"), "list")[0].id}`, "adminA"), "copy");
  expect(q.work.find((w) => w.studentName === "Sue Two").tries[0].answers[0]?.answer === "A stone", show({ json: q.work }));
});

await check("work: the copy has the questions, every student's answers, grade and feedback and the file; only that school's admins see it; it goes after a year with the files", async () => {
  quiz(); assignment();
  // Both presses of a double click: one deletes, the other finds nothing, one copy.
  const two = await Promise.all([1, 2].map(() => call("DELETE", `/quizzes/${Q}`, "tA", pw("tA"))));
  expect(two.map((r) => r.status).sort().join() === "204,404" && n("select count(*) from deleted_graded_work") === 1, `double click: ${two.map((r) => r.status)}`);
  expect((await call("DELETE", `/assignments/${AS}`, "tA", pw("tA"))).status === 204, "assignment");
  expect(n("select count(*) from submissions") + n("select count(*) from transcripts") === 0, "left behind");
  const list = ok(await call("GET", "/deleted-work", "adminA"), "list");
  expect(list.length === 2 && list.every((w) => w.deletedByName === "Tom Teach" && w.courseTitle === "Biology"), show({ json: list }));
  const q = ok(await call("GET", `/deleted-work/${list.find((w) => w.kind === "quiz").id}`, "adminA"), "quiz");
  const sue = q.work.find((w) => w.studentName === "Sue Two").tries[0];
  expect(q.questions[0].question === "What is it?" && q.questions[0].right === "A cell" && sue.grade === 0 && sue.answers[0].answer === "A stone" && sue.answers[0].right === "A cell", show({ json: q }));
  const essay = list.find((w) => w.kind === "assignment").id;
  const a = ok(await call("GET", `/deleted-work/${essay}`, "adminA"), "assignment");
  const sam = a.work[0].tries[0];
  expect(a.instructions === "Write a page" && a.work[0].studentName === "Sam One" && sam.content === "My essay" && sam.grade === 17 && sam.outOf === 20 && sam.feedback === "Well done" && /essay\.pdf/.test(sam.fileUrl) && sam.filePath === undefined, show({ json: a }));
  const down = await csv(`/deleted-work/${essay}/export`, "adminA");
  expect(down.status === 200 && /Sam One/.test(down.text) && /Well done/.test(down.text), down.text);
  for (const who of ["tA", "tA2", "s1", "p1", "stA", "adminB", "ownC", "two", "lost", "sup", "super"]) for (const p of ["", `/${essay}`, `/${essay}/export`]) {
    const r = await call("GET", `/deleted-work${p}`, who);
    const none = p === "" ? r.status === 403 || (r.status === 200 && r.json.length === 0) : [403, 404].includes(r.status);
    expect(none, `${who} ${p}: ${show(r)}`);
  }
  expect(one(`select has_table_privilege('authenticated', 'deleted_graded_work', 'select')::text || has_table_privilege('authenticated', 'deleted_graded_work_students', 'select')::text || has_function_privilege('authenticated', 'delete_graded_work(text,uuid,uuid,boolean)', 'execute')::text`) === "falsefalsefalse", "open to the browser");
  // The unused-files clean-up leaves the file alone while the copy is there.
  sql(`update storage.objects set created_at = now() - interval '90 days', updated_at = now() - interval '90 days'`);
  expect(!/essay\.pdf/.test(sql("select name from find_orphan_storage(true, 7)")), "the file counts as unused");
  // A student's account goes: their part goes with it.
  sql(`select purge_user('${u("s2")}')`);
  expect(n("select count(*) from deleted_graded_work_students") === 2 && n("select count(*) from deleted_graded_work") === 2, "after a student's account");
  sql(`update deleted_graded_work set deleted_at = now() - interval '364 days'`); await cron();
  expect(n("select count(*) from deleted_graded_work") === 2, "gone too early");
  sql(`update deleted_graded_work set deleted_at = now() - interval '366 days'`); await cron();
  expect(n("select count(*) from deleted_graded_work") === 0 && one("select string_agg(name, ',') from storage.objects where bucket_id = 'submission-files'") === `other/${u("s1")}/keep.pdf`, `after a year: ${one("select string_agg(name, ',') from storage.objects")}`);
});

await check("work: a copy is shown to the last minute of its year and not a minute longer, also on a day the clean-up hasn't run or fails", async () => {
  assignment();
  expect((await call("DELETE", `/assignments/${AS}`, "tA", pw("tA"))).status === 204, "assignment");
  const id = one("select id from deleted_graded_work");
  const seen = async () => [await call("GET", "/deleted-work", "adminA"), await call("GET", `/deleted-work/${id}`, "adminA"), await csv(`/deleted-work/${id}/export`, "adminA")];
  sql(`update deleted_graded_work set deleted_at = now() - interval '365 days' + interval '2 minutes'`);
  let [list, open, down] = await seen();
  expect(list.json.length === 1 && open.status === 200 && down.status === 200 && Math.abs(Date.parse(list.json[0].keptUntil) - Date.now() - 120000) < 60000, `its last minutes: ${show(list)} ${open.status} ${down.status}`);
  sql(`update deleted_graded_work set deleted_at = now() - interval '365 days' - interval '1 minute'`);
  [list, open, down] = await seen();
  expect(list.status === 200 && list.json.length === 0 && open.status === 404 && down.status === 404 && !/Sam One/.test(down.text), `past its year: ${show(list)} ${open.status} ${down.status}`);
  // The clean-up can't remove the files today: the copy stays for tomorrow's run, and is still not shown.
  gw.fault = (service) => (service === "storage" ? "fail" : null);
  try { await cron(); } finally { gw.fault = null; }
  [list, open, down] = await seen();
  expect(n("select count(*) from deleted_graded_work") === 1 && list.json.length === 0 && open.status === 404 && down.status === 404, "after a clean-up that failed");
  await cron();
  expect(n("select count(*) from deleted_graded_work") === 0 && n(`select count(*) from storage.objects where name like '${AS}/%'`) === 0, "the clean-up");
});

await check("kept to the minute: a student who left a course (a year), a program in Deleted programs, an archived school, a transcript code, the change log (90 days)", async () => {
  const at = (edge, side) => side ? `${edge} + interval '2 minutes'` : `${edge} - interval '1 minute'`;
  const PR = "55555555-5555-4555-8555-555555555556", AR = "11111111-1111-4111-8111-111111111112";
  const left = async () => ok(await call("GET", "/gradebook/left?course_id=cA", "adminA"), "who left");
  const leavers = async () => { const l = await left(); return (Array.isArray(l) ? l : l.students).length; };
  for (const inTime of [true, false]) {
    sql(`delete from course_leavers; delete from school_change_log; delete from programs where id = '${PR}'; delete from school_archive; delete from schools where id = '${AR}';
      delete from course_enrollments where course_id = '${u("cA")}' and student_id = '${u("s1")}';
      insert into course_leavers (course_id, student_id, left_at, grades) values ('${u("cA")}', '${u("s1")}', ${at("now() - interval '365 days'", inTime)}, '{}') on conflict (course_id, student_id) do update set left_at = excluded.left_at, grades = '{}';
      insert into programs (id, school_id, name, deleted_at, purge_after) values ('${PR}', '${u("sA")}', 'Science', now() - interval '10 days', ${at("now()", inTime)});
      insert into schools (id, name, slug, is_active, deleted_at) values ('${AR}', 'Zed', 'zed', false, now() - interval '30 days');
      insert into school_archive (school_id, school_data, restore_deadline) values ('${AR}', '{"name":"Zed"}', ${at("now()", inTime)});
      insert into school_change_log (school_id, user_id, method, path, status, created_at) values ('${u("sA")}', '${u("adminA")}', 'POST', '/x', 200, ${at("now() - interval '90 days'", inTime)})`);
    const code = ok(await call("POST", "/transcripts/shares", "s1", { label: "x", expiresInDays: 7 }), "a code");
    sql(`update transcript_shares set expires_at = ${at("now()", inTime)}`);
    expect((await call("POST", "/transcripts/verify", null, { code: code.code })).status === (inTime ? 200 : 404), `the code, ${inTime ? "in time" : "too late"}`);
    expect((await leavers()) === (inTime ? 1 : 0), `shown in the gradebook, ${inTime ? "in time" : "too late"}`);
    await cron(); sql(`select purge_deleted_programs(); select purge_expired_school_archives()`);
    const kept = [`course_leavers`, `programs where id = '${PR}'`, `schools where id = '${AR}'`, `school_change_log where path = '/x'`].map((t) => n(`select count(*) from ${t}`)).join(" ");
    expect(kept === (inTime ? "1 1 1 1" : "0 0 0 0"), `${inTime ? "taken a minute early" : "kept too long"}: ${kept}`);
  }
});

await check("work: a whole course or program keeps the same copies, with who deleted it; a course where only quizzes were taken isn't called empty", async () => {
  quiz("cA2");
  expect((await call("DELETE", "/courses/cA2", "tA2", pw("tA2"))).status === 403, "deleting a course is for admins");
  const seen = await call("DELETE", "/courses/cA2", "adminA");
  expect(seen.status === 409 && seen.json.code === "course_has_records" && seen.json.impact.quizAttempts === 2 && seen.json.canForce === true, `not said what is in it: ${show(seen)}`);
  sql(`delete from course_enrollments where course_id = '${u("cA2")}'`);
  expect((await call("DELETE", "/courses/cA2", "tA2", pw("tA2"))).status === 403, "its teacher deleted students' quizzes with the course");
  expect((await call("DELETE", "/courses/cA2", "adminA", pw("adminA"))).status === 204, "admin");
  expect(one(`select deleted_by_name || '|' || source || '|' || students from deleted_graded_work`) === "Ada Admin|course|2", one(`select row_to_json(w)::text from deleted_graded_work w`));
  sql("delete from deleted_graded_work");
  // A course row deleted any other way.
  quiz("cA"); assignment("cA"); sql(`insert into programs (id, school_id, name, deleted_at, deleted_by, purge_after) values ('55555555-5555-4555-8555-555555555555', '${u("sA")}', 'Science', now() - interval '11 days', '${u("adminA")}', now() - interval '1 day'); update courses set program_id = '55555555-5555-4555-8555-555555555555' where id = '${u("cA")}'`);
  sql(`select purge_program('55555555-5555-4555-8555-555555555555')`);
  expect(n(`select count(*) from courses where id = '${u("cA")}'`) === 0 && one(`select string_agg(kind || ' ' || source || ' ' || deleted_by_name, ',' order by kind) from deleted_graded_work`) === "assignment program Ada Admin,quiz program Ada Admin", one(`select json_agg(w)::text from deleted_graded_work w`));
});

await check("work: handed in while it is being deleted: nothing goes unseen; when no copy can be made nothing is deleted; before the SQL file has run it still asks for the password", async () => {
  quiz("cA", false);
  // The database is the last to look.
  sql(`insert into quiz_attempts (quiz_id, student_id) values ('${Q}', '${u("s1")}')`);
  expect(JSON.parse(one(`select delete_graded_work('quiz', '${Q}', null, false)`)).has_work === 1 && n("select count(*) from quizzes") === 1, "unconfirmed work was deleted");
  allow500();
  sql(`alter table deleted_graded_work_students rename to dgws_gone`);
  try {
    const r = await call("DELETE", `/quizzes/${Q}`, "tA", pw("tA"));
    expect(r.status === 500 && n("select count(*) from quizzes") === 1 && n("select count(*) from quiz_attempts") === 1, `no copy: ${show(r)}`);
  } finally { sql(`alter table dgws_gone rename to deleted_graded_work_students`); }
  sql(`alter function delete_graded_work(text, uuid, uuid, boolean) rename to dgw_gone; notify pgrst, 'reload schema'`);
  try {
    await new Promise((r) => setTimeout(r, 1500));
    expect((await call("DELETE", `/quizzes/${Q}`, "tA")).status === 409, "without the SQL file it doesn't ask");
    expect((await call("DELETE", `/quizzes/${Q}`, "tA", pw("tA"))).status === 204 && n("select count(*) from quizzes") === 0, "without the SQL file it doesn't delete");
  } finally { sql(`alter function dgw_gone(text, uuid, uuid, boolean) rename to delete_graded_work; notify pgrst, 'reload schema'`); await new Promise((r) => setTimeout(r, 1500)); }
});

// ── an account, by a super admin ────────────────────────────────────────────
await check("account: every school and role is shown first; money open anywhere, or owning a school, refuses, on every way to delete; settled, it goes", async () => {
  const pre = ok(await call("GET", "/super-admin/users/two/delete-preview", "super"), "preview");
  expect(pre.schools.map((x) => `${x.name}:${x.roles.join("+")}:${x.owner}`).join() === "Alpha:teacher:false,Beta:teacher:false" && pre.owed.length === 0, show({ json: pre }));
  const own = ok(await call("GET", "/super-admin/users/ownC/delete-preview", "super"), "preview");
  expect(own.schools.some((x) => x.name === "Gamma" && x.owner), show({ json: own }));
  for (const who of ["sup", "adminA", "tA", "s1", "p1", "two", "lost"]) expect((await call("GET", "/super-admin/users/s3/delete-preview", who)).status === 403, `${who} got the preview`);
  const ways = [(q = "") => call("DELETE", `/super-admin/users/s3?confirmPayments=1${q}`, "super"), () => call("DELETE", "/users/s3", "super", { confirmPayments: true })];
  const block = {
    balance: () => bill("sB", "s3", 4000),
    credit: () => entry("sA", "s3", 100),
    held: () => sql(`insert into student_applications (id, school_id, applicant_id, status) values ('66666666-6666-4666-8666-666666666666', '${u("sB")}', '${u("s3")}', 'under_review'); insert into admission_payments (school_id, application_id, payer_kind, payer_name, student_name, due_when, registration_cents, status, paid_at) values ('${u("sB")}', '66666666-6666-4666-8666-666666666666', 'applicant', 'x', 'x', 'approval', 5000, 'paid', now())`),
    dispute: () => sql(`insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, student_id, amount_cents, status) values ('${u("sB")}', 'dp_2', 'pi_2', 'tuition', '${u("s3")}', 900, 'under_review')`),
    unchecked: () => sql(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, memo_code) values ('${u("sB")}', '${u("s3")}', '${u("s3")}', 'tuition', 800, 'SQ-2')`),
  };
  const clear = () => sql(`delete from tuition_payments; delete from tuition_ledger_entries; delete from admission_payments; delete from student_applications; delete from payment_disputes; delete from manual_payment_reports`);
  for (const [kind, make] of Object.entries(block)) {
    clear(); make();
    for (const [i, way] of ways.entries()) {
      const r = await way();
      expect(r.status === 409 && r.json.code === "money_owed" && r.json.owed[0].kind === kind && r.json.owed[0].schoolName === (kind === "credit" ? "Alpha" : "Beta"), `${kind} way ${i}: ${show(r)}`);
    }
    expect(/money_owed/.test(sql(`do $$ begin perform purge_account('${u("s3")}'); exception when others then perform set_config('app.said', sqlerrm, false); end $$; select current_setting('app.said')`)), `${kind}: the database itself`);
    expect(n(`select count(*) from profiles where id = '${u("s3")}'`) === 1, `${kind}: deleted`);
  }
  // Its school can't be taken along any more.
  const both = await call("DELETE", "/super-admin/users/ownC?deleteOwnedSchools=1&confirmPayments=1", "super");
  expect(both.status === 409 && both.json.code === "owns_school" && n(`select count(*) from schools where id = '${u("sC")}'`) === 1, `owner: ${show(both)}`);
  clear();
  ok(await ways[0](), "settled");
  ok(await call("DELETE", "/super-admin/users/two", "super"), "in two schools");
  expect(n(`select count(*) from profiles where id in ('${u("s3")}', '${u("two")}')`) === 0, "still there");
  allow500();
  sql(`alter function sq_money_owed(uuid, uuid) rename to smo_gone; create function sq_money_owed(p_school uuid default null, p_user uuid default null) returns table (school_id uuid, kind text, person text, amount_cents bigint, currency text) language plpgsql as 'begin raise exception ''down''; end'`);
  try { const r = await call("DELETE", "/super-admin/users/p2", "super"); expect(r.status === 500 && n(`select count(*) from profiles where id = '${u("p2")}'`) === 1, `couldn't look: ${show(r)}`); }
  finally { sql(`drop function sq_money_owed(uuid, uuid); alter function smo_gone(uuid, uuid) rename to sq_money_owed`); }
});

// ── one child, followed everywhere, then deleted ────────────────────────────
// Everything that is about them: rows in every table, their files, their name
// written into other tables. After the delete, what is left must be on the
// short list below, each with its reason. A new table that keeps a deleted
// child's data fails here until someone decides it should.
const KID = "Zedekiah Quillfeather";
await check("privacy: a school deleted for good takes its files with it (work, chat, courses, images), never another school's or a person's own", async () => {
  const AS2 = "88888888-8888-4888-8888-888888888888", CH = "77777777-7777-4777-8777-777777777777", KEPT = "66666666-6666-4666-8666-666666666666";
  const gone = [`submission-files:${AS}/${u("s3")}/essay.pdf`, `submission-files:${AS}/${u("s3")}/old/first.pdf`, `submission-files:${KEPT}/${u("s3")}/kept.pdf`, `chat-attachments:${CH}/photo.png`, `course-resources:courses/${id2("cC")}/book.pdf`, `course-resources:courses/${id2("cC")}/images/a.png`, `school-assets:school-logos/${u("sC")}/logo.png`];
  const stays = [`submission-files:${AS2}/${u("s1")}/mine.pdf`, `course-resources:courses/${u("cA")}/theirs.pdf`, `school-assets:avatars/${u("s3")}/me.png`, `school-assets:school-logos/${u("sA")}/logo.png`];
  sql(`insert into courses (id, school_id, title, is_published) values ('${id2("cC")}', '${u("sC")}', 'Gamma course', true);
    insert into assignments (id, course_id, title, points_possible, is_published) values ('${AS}', '${id2("cC")}', 'Essay', 20, true), ('${AS2}', '${u("cA")}', 'Other', 20, true);
    insert into submissions (assignment_id, student_id, status, file_url) values ('${AS}', '${u("s3")}', 'submitted', '${AS}/${u("s3")}/essay.pdf'), ('${AS2}', '${u("s1")}', 'submitted', '${AS2}/${u("s1")}/mine.pdf');
    insert into deleted_graded_work (school_id, kind, item_id, title, source) values ('${u("sC")}', 'assignment', '${KEPT}', 'Gone', 'item');
    insert into chat_channels (id, school_id, type, name) values ('${CH}', '${u("sC")}', 'public', 'Gamma');
    insert into storage.buckets (id, name, public) select b, b, false from unnest(array['submission-files', 'chat-attachments', 'school-assets', 'course-resources']) b on conflict do nothing;
    delete from storage.objects;
    insert into storage.objects (bucket_id, name, created_at, updated_at) select split_part(f, ':', 1), split_part(f, ':', 2), now() - interval '40 days', now() - interval '40 days' from unnest(array[${[...gone, ...stays].map((f) => `'${f}'`).join(",")}]) f`);
  const left = () => one("select coalesce(string_agg(bucket_id || ':' || name, ' ' order by bucket_id || ':' || name), '') from storage.objects").split(" ").sort().join(" ");
  const id = await archived();
  expect(left() === [...gone, ...stays].sort().join(" "), "archiving removes nothing: it can be restored");
  ok(await call("POST", `/super-admin/archive/${id}/delete-permanently`, "super", { confirmName: "gamma" }), "for good");
  expect(left() === [...stays].sort().join(" "), `left behind: ${left()}`);
});

const traced = () => {
  const k = u("s3"), s = u("sA"), c = u("cA"), t = u("tA"), ad = u("adminA"), par = u("p1");
  sql(`update profiles set first_name = 'Zedekiah', last_name = 'Quillfeather', email = 'zq-kid@trace.test', internal_email = 'zq-kid@alpha.sq', phone = '+15550001234' where id = '${k}';
    update auth.users set email = 'zq-kid@trace.test' where id = '${k}';
    insert into course_enrollments (course_id, student_id, status) values ('${c}', '${k}', 'active');
    insert into parent_student_links (parent_id, student_id) values ('${par}', '${k}');
    insert into assignments (id, course_id, title, points_possible, is_published) values ('${AS}', '${c}', 'Essay', 20, true);
    insert into submissions (id, assignment_id, student_id, content, grade, feedback, status, file_url, file_name) values ('44444444-4444-4444-8444-444444444444', '${AS}', '${k}', 'by ${KID}', 17, 'Well done Zedekiah', 'graded', '${AS}/${k}/essay.pdf', 'quillfeather-essay.pdf'),
      ('44444444-4444-4444-8444-444444444445', '${AS}', '${u("s1")}', 'mine', 12, null, 'graded', '${AS}/${u("s1")}/other.pdf', 'other.pdf');
    insert into transcripts (student_id, school_id, course_id, assignment_id, submission_id, grade) values ('${k}', '${s}', '${c}', '${AS}', '44444444-4444-4444-8444-444444444444', '17');
    insert into storage.buckets (id, name, public) values ('submission-files', 'submission-files', false), ('chat-attachments', 'chat-attachments', false), ('school-assets', 'school-assets', true) on conflict do nothing;
    delete from storage.objects;
    insert into storage.objects (bucket_id, name) values ('submission-files', '${AS}/${k}/essay.pdf'), ('submission-files', '${AS}/${k}/first-try.pdf'), ('submission-files', '99999999-9999-4999-8999-999999999999/${k}/old.pdf'),
      ('school-assets', 'avatars/${k}/avatar.png'), ('chat-attachments', '77777777-7777-4777-8777-777777777777/${k}-photo.png'),
      ('submission-files', '${AS}/${u("s1")}/other.pdf'), ('school-assets', 'avatars/${u("s1")}/avatar.png'), ('chat-attachments', '77777777-7777-4777-8777-777777777777/teacher.png');
    insert into quizzes (id, course_id, title, is_published) values ('${Q}', '${c}', 'Cells', true);
    insert into quiz_attempts (quiz_id, student_id, status, score, submitted_at, answers) values ('${Q}', '${k}', 'graded', 80, now(), '{"q":"my name is ${KID}"}');
    insert into certificates (school_id, student_id, course_id, verification_code, student_name, course_name, school_name, title, body) values ('${s}', '${k}', '${c}', 'VER-1', '${KID}', 'Biology', 'Alpha', 'Certificate', 'awarded to ${KID}');
    insert into transcript_shares (student_id, school_id, code_hash, label, created_by, expires_at) values ('${k}', '${s}', 'hash1', 'for the uncle of ${KID}', '${k}', now() + interval '5 days');
    insert into tuition_payments (school_id, student_id, amount_cents, payment_method, status) values ('${s}', '${k}', 10000, 'full', 'paid');
    insert into tuition_ledger_entries (school_id, student_id, amount_cents, kind, method, note) values ('${s}', '${k}', 10000, 'payment', 'cash', 'paid by the mother of ${KID}');
    insert into tuition_reminders (school_id, student_id, sent_by, email_status) values ('${s}', '${k}', '${ad}', 'sent');
    insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, student_id, person_name, amount_cents, status) values ('${s}', 'dp_k', 'pi_k', 'tuition', '${k}', '${KID}', 900, 'won');
    insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, memo_code, status, reviewed_at, reviewed_by) values ('${s}', '${par}', '${k}', 'tuition', 800, 'SQ-9', 'confirmed', now(), '${ad}');
    insert into student_applications (id, school_id, applicant_id, status, applicant_first_name, applicant_last_name, applicant_email) values ('66666666-6666-4666-8666-666666666666', '${s}', '${k}', 'approved', 'Zedekiah', 'Quillfeather', 'zq-kid@trace.test');
    insert into application_sponsors (application_id, school_id, first_name, last_name, email, phone, relationship, percent, linked_student_id, access_note) values ('66666666-6666-4666-8666-666666666666', '${s}', 'Uncle', 'Bob', 'bob@x.test', '1', 'family', 100, '${k}', 'uncle of ${KID}');
    insert into prior_course_grades (school_id, student_id, pending_email, student_key, course_title, course_key, term_name, term_key, final_percent, note, created_by) values ('${s}', '${k}', null, '${k}', 'Old course', 'old', 'T1', 't1', 80, 'transfer of ${KID}', '${ad}');
    insert into archived_course_grades (school_id, student_id, course_id_snapshot, course_title, final_percent) values ('${s}', '${k}', gen_random_uuid(), 'Past', 90);
    insert into course_leavers (course_id, student_id, left_at, grades) values ('${u("cA2")}', '${k}', now(), '{"note":"${KID}"}');
    insert into deleted_graded_work (id, school_id, kind, item_id, title, course_title, students, graded, source) values ('55555555-5555-4555-8555-555555555555', '${s}', 'assignment', '99999999-9999-4999-8999-999999999999', 'Old essay', 'Biology', 1, 1, 'item');
    insert into deleted_graded_work_students (work_id, student_id, student_name, data) values ('55555555-5555-4555-8555-555555555555', '${k}', '${KID}', '{}');
    insert into attendance (course_id, student_id, session_date, status, marked_by, note) values ('${c}', '${k}', current_date, 'absent', '${t}', '${KID} was ill');
    insert into attendance_alerts (school_id, course_id, student_id, condition) values ('${s}', '${c}', '${k}', 'consecutive_absences');
    insert into agent_conversations (school_id, user_id, role, content) values ('${s}', '${k}', 'user', 'I am ${KID}, help me');
    insert into reminders (school_id, created_by, target_user_id, message, send_at) values ('${s}', '${t}', '${k}', 'Zedekiah, hand it in', now() + interval '1 day');
    insert into usage_events (user_id, school_id, event_type, metadata) values ('${k}', '${s}', 'login', '{"who":"${KID}"}');
    insert into user_activity_days (user_id, school_id, day) values ('${k}', '${s}', current_date);
    insert into help_sessions (school_id, helper_id, helped_id, helper_name, helped_name, kind, topic, expires_at) values ('${s}', '${ad}', '${k}', 'Ada Admin', '${KID}', 'request', 'cannot sign in', now());
    insert into chat_channels (id, school_id, name, type, created_by) values ('77777777-7777-4777-8777-777777777777', '${s}', 'dm', 'direct', '${k}');
    insert into chat_channel_members (channel_id, user_id) values ('77777777-7777-4777-8777-777777777777', '${k}'), ('77777777-7777-4777-8777-777777777777', '${t}');
    insert into chat_messages (channel_id, sender_id, content, attachment_url, attachment_name) values ('77777777-7777-4777-8777-777777777777', '${k}', 'hi, I am ${KID}', '77777777-7777-4777-8777-777777777777/${k}-photo.png', 'photo.png'), ('77777777-7777-4777-8777-777777777777', '${t}', 'hello ${KID}', '77777777-7777-4777-8777-777777777777/teacher.png', 'teacher.png');
    insert into internal_messages (school_id, from_user_id, to_user_id, subject, body) values ('${s}', '${k}', '${t}', 'hi', 'from ${KID}'), ('${s}', '${t}', '${par}', 'About your child', '${KID} is late');
    insert into notes (owner_id, school_id, title, content) values ('${k}', '${s}', 'my note', 'diary of ${KID}'), ('${t}', '${s}', 'teacher note', 'worried about ${KID}');
    insert into forum_topics (id, school_id, course_id, author_id, title, content) values ('88888888-8888-4888-8888-888888888888', '${s}', '${c}', '${k}', 'Question', 'from ${KID}');
    insert into notifications (user_id, school_id, type, title, body, link) values ('${k}', '${s}', 'grade', 'Graded', 'Hello Zedekiah', null), ('${t}', '${s}', 'submission', 'New work', '${KID} handed in Essay', '/students/${k}'), ('${par}', '${s}', 'grade', 'Grade', '${KID} got 17/20', null);
    insert into application_waitlist (school_id, name, email) values ('${s}', 'Zedekiah Quillfeather', 'zq-kid@trace.test');
    insert into invitations (school_id, email, first_name, last_name, role, token, invited_by, expires_at) values ('${s}', 'zq-kid@trace.test', 'Zedekiah', 'Quillfeather', 'student', 'tok-trace', '${ad}', now() + interval '5 days');
    insert into admission_payments (school_id, application_id, payer_kind, payer_name, payer_email, student_name, due_when, registration_cents, status, paid_at) values ('${s}', '66666666-6666-4666-8666-666666666666', 'applicant', 'Pat Parent', 'p1@x.test', '${KID}', 'approval', 5000, 'kept', now());
    insert into donations (school_id, donor_name, donor_email, amount_cents, method, status, reference, message) values ('${s}', 'Pat Parent', 'p1@x.test', 500, 'other', 'received', 'D-9', 'in honour of ${KID}');
    insert into platform_audit_log (action, performed_by, target_type, target_id, target_name, metadata) values ('user.updated', '${ad}', 'user', '${k}', '${KID}', '{"email":"zq-kid@trace.test"}');`);
};
/** Every table of the app, the sign-in service and the file store: rows that carry the child's id, name, address or phone. */
const traces = () => {
  const out = {};
  for (const t of sql(`select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('public', 'auth', 'storage') order by 1`).trim().split("\n")) {
    const [schema, table] = t.split(".");
    const hits = n(`select count(*) from "${schema}"."${table}" x where to_jsonb(x)::text ~* '${u("s3")}|quillfeather|zedekiah|zq-kid|15550001234'`);
    if (hits) out[t.replace(/^public\./, "")] = hits;
  }
  return out;
};
// What may still name a child after they were deleted for good, and why.
const MAY_STAY = {
  platform_audit_log: "the platform's record of who changed and deleted whom",
  school_change_log: "the school's change log (90 days)",
  admission_payments: "the school's books: a payment it received and kept",
  donations: "a donor's own message to the school",
  chat_messages: "what somebody else wrote",
  internal_messages: "what somebody else wrote",
  notes: "somebody else's own note",
  notifications: "notices in other people's lists",
  help_sessions: "the school's list of who was helped, and by whom (400 days)",
  invitations: "the school's list of whom it invited (closed, so it can't be used)",
};
for (const [way, del] of [
  ["their school's admin", () => call("DELETE", "/users/s3", "adminA", { confirmPayments: true })],
  ["a super admin", () => call("DELETE", "/super-admin/users/s3?confirmPayments=1", "super")],
]) await check(`privacy: a child deleted for good by ${way} is followed through every table and the file store: only what has a reason stays, and their files go`, async () => {
  traced();
  const before = traces();
  for (const t of ["profiles", "auth.users", "submissions", "quiz_attempts", "transcripts", "certificates", "transcript_shares", "tuition_ledger_entries", "payment_disputes", "student_applications", "application_sponsors", "prior_course_grades", "archived_course_grades", "course_leavers", "deleted_graded_work_students", "attendance", "agent_conversations", "usage_events", "help_sessions", "chat_messages", "notes", "forum_topics", "notifications", "storage.objects"]) {
    expect(before[t] > 0, `nothing of the child in ${t} to begin with: the trace would prove nothing`);
  }
  expect(Object.keys(before).length >= 35, `only ${Object.keys(before).length} tables hold the child`);
  ok(await del(), "the delete");
  const after = traces();
  const left = Object.keys(after).filter((t) => !MAY_STAY[t]);
  expect(left.length === 0, `still about the child, with no reason given: ${left.map((t) => `${t} (${after[t]})`).join(", ")}`);
  // Of what may stay, only other people's rows: nothing the child wrote or owned.
  expect(n(`select (select count(*) from chat_messages where content ~ 'I am') + (select count(*) from notes where title = 'my note') + (select count(*) from internal_messages where subject = 'hi') + (select count(*) from notifications where title = 'Graded')`) === 0, "the child's own messages, notes or notices");
  expect(n(`select count(*) from invitations where email = 'zq-kid@trace.test' and status = 'pending' and expires_at > now()`) === 0, "an invitation that still works");
  // Their files: the essay (both uploads), the file of work already deleted, the photo, the chat picture. Nobody else's.
  expect(one(`select string_agg(name, ' ' order by name) from storage.objects`) === [`${AS}/${u("s1")}/other.pdf`, "77777777-7777-4777-8777-777777777777/teacher.png", `avatars/${u("s1")}/avatar.png`].sort().join(" "), `files left: ${one(`select string_agg(bucket_id || ':' || name, ' ' order by name) from storage.objects`)}`);
});

await check("privacy: files that can't be looked up or removed never stop the delete; a delete that is refused removes no file", async () => {
  traced();
  bill("sB", "s3", 4000);
  const no = await call("DELETE", "/super-admin/users/s3?confirmPayments=1", "super");
  expect(no.status === 409 && n("select count(*) from storage.objects") === 8, `refused, yet files went: ${show(no)} ${n("select count(*) from storage.objects")}`);
  sql("delete from tuition_payments where amount_cents = 4000");
  gw.fault = (service) => (service === "storage" ? "fail" : null);
  try { ok(await call("DELETE", "/super-admin/users/s3?confirmPayments=1", "super"), "the delete with the file store down"); } finally { gw.fault = null; }
  expect(n(`select count(*) from profiles where id = '${u("s3")}'`) === 0, "the account stayed");
});

await check("people: the console lists nobody until two letters of a name or address are given; for super admins and supervisors", async () => {
  for (const who of ["super", "sup"]) {
    for (const q of ["", "?search=", "?search=a", "?search=%20a%20", "?search=%25%25", "?search=__", "?search=..", "?search=@@@", "?role=student", `?school_id=${u("sA")}`, "?role=student&search=s", "?search[]=sam&search[]=x&"]) {
      const r = ok(await call("GET", `/super-admin/users${q}`, who), `${who} ${q}`);
      if (q.includes("[]")) continue;
      expect(r.needsSearch === true && r.users.length === 0, `${who} ${q || "nothing"}: ${r.users.length} people`);
    }
    const names = async (q) => ok(await call("GET", `/super-admin/users?search=${encodeURIComponent(q)}`, who), q).users.map((x) => x.name).sort().join();
    expect((await names("sa")).includes("Sam One") && (await names("Sam One")) === "Sam One" && (await names("one sam")) === "Sam One" && (await names("s1@x")) === "Sam One" && (await names("s_@x")) === "" && (await names("zzz")) === "", `${who}: ${await names("s1@x")} / ${await names("s_@x")}`);
  }
  for (const who of ["adminA", "tA", "s1", "p1", "two", "lost"]) expect((await call("GET", "/super-admin/users?search=sam", who)).status === 403, `${who} searched`);
});

void allow500;
process.exit(ctx.finish() ? 1 : 0);
