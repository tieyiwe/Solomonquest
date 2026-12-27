// The same request as every kind of account, side by side: the sign-in, "View
// as", help, owner's-power, hand-over and member routes, reads and writes.
// Who gets which answer is written down in diff.expected.json, each line read
// and agreed; an answer that changes for anybody fails here, so that a rule
// loosened for one role by accident is seen (full deepsweep 2026-12-27).
//
//   node suites/acting/diff.mjs            compare
//   RS_WRITE=1 node suites/acting/diff.mjs write the answers down again: read the difference before committing it
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
function seedObject() {
  const S = coreSeed();
  S.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: false });
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "two", role: "teacher", school_id: "sA", first_name: "Tess", last_name: "Two", email: "two@x.test" },
    { id: "lost", role: "teacher", school_id: null, first_name: "Lou", last_name: "Lost", email: "lost@x.test" },
    { id: "susp", role: "teacher", school_id: "sA", first_name: "Sus", last_name: "Pended", email: "susp@x.test", is_suspended: true },
    { id: "inC", role: "admin", school_id: "sC", first_name: "Cy", last_name: "Closed", email: "inc@x.test" },
  );
  return S;
}
const ctx = await makeCtx({ name: "acting-diff", seedObject, afterSeed: () => {
  const q = (a) => ctx.A.toU.get(a);
  ctx.sql(`update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}'; update schools set owner_id = '${q("adminB")}' where id = '${q("sB")}';
    insert into school_memberships (user_id, school_id, role) values ('${q("two")}', '${q("sB")}', 'admin') on conflict do nothing;
    insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array['users.view']) on conflict (user_id) do update set permissions = excluded.permissions;
    insert into invitations (id, school_id, email, role, token, invited_by, status, expires_at) values (gen_random_uuid(), '${q("sA")}', 'new@x.test', 'teacher', 'tokA-secret', '${q("adminA")}', 'pending', now() + interval '3 days'), (gen_random_uuid(), '${q("sB")}', 'newb@x.test', 'admin', 'tokB-secret', '${q("adminB")}', 'pending', now() + interval '3 days');`);
} });
const { call, check, expect, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const WHO = [null, "super", "sup", "adminA", "adminA2", "tA", "stA", "s1", "p1", "two", "lost", "susp", "inC", "adminB"];
const GETS = [
  "/auth/me", "/me/schools", "/me/schools/overview", "/me/schools/locate?id=cB", "/me/email-verification", "/me/school-records",
  "/help/sessions", "/help/people", "/help/log", "/help/settings", "/invitations", "/invitations/accept/tokA-secret", "/invitations/accept/tokB-secret",
  "/schools/sA/owner-powers", "/schools/sB/owner-powers", "/schools/sA/ownership-transfer", "/schools/sB/ownership-transfer",
  "/assist/live", "/assist/changes", "/admin/assist-notice", "/super-admin/platform-team", "/school-requests/mine", "/school-requests",
  "/users", "/users/adminA", "/users/tB", "/users/search?q=a", "/platform/status", "/schools/my", "/activity-log", "/admin/activity",
];
const WRITES = [
  ["POST", "/admin/impersonate/s1", {}], ["POST", "/admin/impersonate/sB1", {}], ["POST", "/admin/impersonate/adminA2", {}], ["POST", "/admin/impersonate/adminA", {}], ["POST", "/admin/impersonate/two", {}],
  ["POST", "/me/end-views", {}], ["POST", "/me/active-school", { schoolId: "sB" }], ["POST", "/me/active-school", { schoolId: "sC" }],
  ["PATCH", "/users/s2/test-mode", { enabled: true, adminAccess: true }], ["PATCH", "/users/sB1/test-mode", { enabled: true }], ["PATCH", "/users/adminA/test-mode", { enabled: true }],
  ["POST", "/users/s2/reset-password", {}], ["POST", "/users/sB1/reset-password", {}], ["POST", "/users/adminA/reset-password", {}], ["POST", "/users/super/reset-password", {}],
  ["PATCH", "/users/s2/role", { role: "admin" }], ["PATCH", "/users/sB1/role", { role: "admin" }], ["PATCH", "/users/adminA/role", { role: "student" }],
  ["PUT", "/schools/sA/owner-powers/adminA2", { power: "payouts", allowed: true }], ["PUT", "/schools/sB/owner-powers/two", { power: "payouts", allowed: true }],
  ["POST", "/schools/sA/ownership-transfer", { toUserId: "adminA2" }], ["POST", "/schools/sA/transfer-code/reveal", {}], ["POST", "/schools/sA/ownership-transfer/override", { toUserId: "adminA2" }],
  ["POST", "/super-admin/schools/sA/view", {}], ["POST", "/super-admin/schools/sA/assist", {}], ["POST", "/super-admin/view/end", {}],
  ["POST", "/invitations", { email: "x1@x.test", role: "admin" }], ["POST", "/invitations", { email: "x2@x.test", role: "super_admin" }],
  ["PUT", "/help/settings", { enabled: true }], ["POST", "/help/sessions", { kind: "request", personId: "adminA2", category: "other", topic: "x" }],
  ["PATCH", "/super-admin/users/s1/suspend", { suspended: true }], ["PATCH", "/super-admin/users/s1/role", { role: "admin" }],
  ["PATCH", "/super-admin/platform-team/sup/permissions", { permissions: ["users.view"] }], ["DELETE", "/users/s3", {}], ["DELETE", "/users/sB1", {}],
];
const FILE = new URL("./diff.expected.json", import.meta.url);
const write = process.env.RS_WRITE === "1";
const expected = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
const got = {};
/** { "403(forbidden)": "tA stA", ... } */
const grouped = (answers) => {
  const g = {};
  for (const [w, v] of answers) g[v] = g[v] ? `${g[v]} ${w}` : w;
  return g;
};
const answer = (r) => `${r.status}${r.json?.code ? `(${r.json.code})` : ""}`;
const compare = (name) => {
  if (write) return;
  const was = expected[name];
  expect(!!was, `${name} isn't written down in diff.expected.json`);
  expect(JSON.stringify(was) === JSON.stringify(got[name]), `${name}\n      was ${JSON.stringify(was)}\n      is  ${JSON.stringify(got[name])}`);
};
for (const p of GETS) await check(`GET ${p}`, async () => {
  const answers = [];
  for (const w of WHO) answers.push([w ?? "anon", answer(await call("GET", p, w))]);
  got[`GET ${p}`] = grouped(answers);
  compare(`GET ${p}`);
});
for (const [m, p, b] of WRITES) {
  const name = `${m} ${p} ${JSON.stringify(b)}`;
  await check(name, async () => {
    const answers = [];
    for (const w of WHO) {
      const r = await call(m, p, w, b);
      answers.push([w ?? "anon", answer(r)]);
      if (r.status < 400) ctx.seed(); // it changed something: the next one starts from the same place
    }
    got[name] = grouped(answers);
    compare(name);
  });
}
await check("a phone number on a profile is for the school's admins, the platform's and the person themself", async () => {
  sql(`update profiles set phone = '+100200300' where id in ('${u("adminA")}', '${u("s1")}')`);
  for (const w of ["tA", "stA", "p1", "two", "s2"]) {
    const r = await call("GET", "/users/adminA", w);
    expect(!JSON.stringify(r.json).includes("100200300"), `${w} sees it`);
  }
  expect((await call("GET", "/users/adminA", "adminA2")).json.phone === "+100200300", "the other admin doesn't");
});
if (write) writeFileSync(FILE, JSON.stringify(got, null, 1) + "\n");
process.exit(ctx.finish() ? 1 : 0);
