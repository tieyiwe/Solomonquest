// scratch: role-differential over the sign-in / acting-as routes (not registered)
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
const { call, check, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const WHO = [null, "super", "sup", "adminA", "adminA2", "tA", "stA", "s1", "p1", "two", "lost", "susp", "inC", "adminB"];
const GETS = [
  "/auth/me", "/me/schools", "/me/schools/overview", "/me/schools/locate?id=cB", "/me/email-verification", "/me/school-records",
  "/help/sessions", "/help/people", "/help/log", "/help/settings", "/invitations", "/invitations/accept/tokA-secret", "/invitations/accept/tokB-secret",
  "/schools/sA/owner-powers", "/schools/sB/owner-powers", "/schools/sA/ownership-transfer", "/schools/sB/ownership-transfer",
  "/assist/live", "/assist/changes", "/admin/assist-notice", "/super-admin/platform-team", "/school-requests/mine", "/school-requests",
  "/users", "/users/adminA", "/users/tB", "/users/adminA/detail", "/users/search?q=a", "/platform/status", "/schools/my", "/permissions", "/activity-log", "/admin/activity",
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
  ["PUT", "/help/settings", { enabled: true }], ["POST", "/help/sessions", { helperId: "adminA", category: "other", topic: "x" }],
  ["PATCH", "/super-admin/users/s1/suspend", { suspended: true }], ["PATCH", "/super-admin/users/s1/role", { role: "admin" }],
  ["PATCH", "/super-admin/platform-team/sup/permissions", { permissions: ["users.view"] }], ["DELETE", "/users/s3", {}], ["DELETE", "/users/sB1", {}],
];
const keys = (j) => j && typeof j === "object" ? (Array.isArray(j) ? `[${j.length}]${j[0] ? "{" + Object.keys(j[0]).sort().join(",") + "}" : ""}` : "{" + Object.keys(j).sort().join(",") + "}") : String(j);
await check("diff", async () => {
  for (const p of GETS) {
    const row = [];
    for (const w of WHO) { const r = await call("GET", p, w); row.push(`${w ?? "anon"}=${r.status}${r.status < 300 ? ":" + keys(r.json).slice(0, 400) : r.json?.code ? "(" + r.json.code + ")" : ""}`); }
    // group identical answers
    const g = new Map(); for (const x of row) { const [w, v] = [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]; g.set(v, [...(g.get(v) ?? []), w]); }
    console.log(`GET ${p}`); for (const [v, ws] of g) console.log(`    ${ws.join(",")} -> ${v}`);
  }
  for (const [m, p, b] of WRITES) {
    const g = new Map();
    for (const w of WHO) { ctx.seed(); const r = await call(m, p, w, b); const v = `${r.status}${r.json?.code ? "(" + r.json.code + ")" : r.status >= 400 ? " " + String(r.json?.error ?? "").slice(0, 60) : ""}`; g.set(v, [...(g.get(v) ?? []), w ?? "anon"]); }
    console.log(`${m} ${p} ${JSON.stringify(b)}`); for (const [v, ws] of g) console.log(`    ${ws.join(",")} -> ${v}`);
  }
});
ctx.finish(); process.exit(0);
