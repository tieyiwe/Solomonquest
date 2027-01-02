// Deleting a person who owns schools (super admin):
//  - archived (already deleted) schools don't block it: the archive is kept, restorable, without owner;
//  - live schools still block it (transfer first, or explicitly delete them too);
//  - restoring an ownerless school makes its longest-standing admin the owner.
//   node suites/schools/owner-delete.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { sql as hsql, A as HA } from "../../harness.mjs";
const ctx = await makeCtx({ name: "owner-delete", seedObject: () => ({
  schools: [
    { id: "sArch", name: "Archived Owned", is_active: false, deleted_at: "2026-12-19T10:00:00Z" },
    { id: "sLive", name: "Live Owned", is_active: true },
    { id: "sArch2", name: "Archived Owned 2", is_active: false, deleted_at: "2026-12-19T10:00:00Z" },
    { id: "sEmptyArch", name: "Archived No Admins", is_active: false, deleted_at: "2026-12-19T10:00:00Z" },
  ],
  profiles: [
    { id: "super", role: "super_admin", school_id: null },
    { id: "owner1", role: "admin", school_id: "sArch", first_name: "Liliane", last_name: "Brooks" },
    { id: "admin1", role: "admin", school_id: "sArch" },
    { id: "owner2", role: "admin", school_id: "sLive" },
    { id: "owner3", role: "admin", school_id: "sEmptyArch" },
    { id: "adminLive", role: "admin", school_id: "sLive" },
  ],
  courses: [{ id: "cA", school_id: "sArch", teacher_id: null, title: "Archived course" }],
}), afterSeed: () => {
  // Owners are set once their accounts exist (schools are seeded first).
  const u = (a) => HA.toU.get(a) ?? a;
  for (const [school, owner] of [["sArch", "owner1"], ["sLive", "owner2"], ["sArch2", "owner2"], ["sEmptyArch", "owner3"]]) {
    hsql(`update public.schools set owner_id='${u(owner)}' where id='${u(school)}'`);
  }
} });
const { call, check, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const expect = (c, m) => { if (!c) throw new Error(m); };
const one = (q) => sql(q).trim();
function archive(school) {
  return one(`insert into public.school_archive (school_id, school_data, stats_snapshot, deleted_by) select id, to_jsonb(s), '{}'::jsonb, '${u("super")}' from public.schools s where id='${u(school)}' returning id`);
}
function membership(user, school, role, ago) {
  sql(`insert into public.school_memberships (user_id, school_id, role, created_at) values ('${u(user)}','${u(school)}','${role}', now() - interval '${ago}') on conflict (user_id, school_id) do update set role=excluded.role, created_at=excluded.created_at`);
  // A role is held since it was given; a membership back-dated here takes its role along.
  sql(`update public.school_member_roles set created_at = now() - interval '${ago}' where user_id='${u(user)}' and school_id='${u(school)}' and role='${role}'`);
}

await check("owner of an ARCHIVED school can be deleted; the archive stays, restorable, without owner", async () => {
  const archId = archive("sArch");
  const r = await call("DELETE", "/super-admin/users/owner1", "super");
  expect(r.status === 200, `delete ${r.status} ${JSON.stringify(r.json)}`);
  expect((r.json.archivedSchoolsKept ?? []).some((x) => x.name === "Archived Owned"), `kept list: ${JSON.stringify(r.json)}`);
  expect(one(`select count(*) from public.profiles where id='${u("owner1")}'`) === "0", "account still there");
  expect(one(`select coalesce(owner_id::text,'NULL') || '|' || (deleted_at is not null) from public.schools where id='${u("sArch")}'`) === "NULL|true", "school not kept as archived & ownerless");
  expect(one(`select count(*) from public.courses where school_id='${u("sArch")}'`) === "1", "archived school's content was deleted");
  expect(one(`select restored_at is null and permanently_deleted_at is null from public.school_archive where id='${archId}'`) === "t", "archive entry changed");
});
await check("restoring that ownerless school makes its longest-standing admin the owner", async () => {
  sql(`update public.schools set owner_id=null where id='${u("sArch")}'`);
  membership("admin1", "sArch", "admin", "300 days");
  const archId = archive("sArch");
  const r = await call("POST", `/super-admin/archive/${archId}/restore`, "super", {});
  expect(r.status === 200 && r.json.ownerAssigned, `restore ${r.status} ${JSON.stringify(r.json)}`);
  expect(one(`select owner_id from public.schools where id='${u("sArch")}'`) === u("admin1"), "owner not assigned to the admin");
});
await check("restoring an ownerless school: not to an admin who is suspended, nor to one who joined the platform's team", async () => {
  sql(`update public.schools set owner_id=null where id='${u("sArch")}'`);
  for (const [who, ago] of [["owner1", "400 days"], ["owner3", "350 days"], ["adminLive", "320 days"], ["admin1", "300 days"]]) membership(who, "sArch", "admin", ago);
  sql(`update public.profiles set is_suspended = true where id = '${u("owner1")}'; insert into public.school_member_suspensions (user_id, school_id) values ('${u("owner3")}', '${u("sArch")}'); update public.profiles set role = 'super_admin' where id = '${u("adminLive")}'`);
  const r = await call("POST", `/super-admin/archive/${archive("sArch")}/restore`, "super", {});
  const owner = one(`select owner_id from public.schools where id='${u("sArch")}'`);
  expect(r.status === 200 && owner === u("admin1"), `${r.status}: given to ${["owner1", "owner3", "adminLive"].find((x) => u(x) === owner)}`);
});
await check("restoring an ownerless school with no admins says so (ownerMissing)", async () => {
  sql(`update public.schools set owner_id=null where id='${u("sEmptyArch")}'; delete from public.school_memberships where school_id='${u("sEmptyArch")}'`);
  const archId = archive("sEmptyArch");
  const r = await call("POST", `/super-admin/archive/${archId}/restore`, "super", {});
  expect(r.status === 200 && r.json.ownerMissing === true, `restore ${r.status} ${JSON.stringify(r.json)}`);
});
await check("owner of a LIVE school is still blocked (409 lists only the live school)", async () => {
  const r = await call("DELETE", "/super-admin/users/owner2", "super");
  expect(r.status === 409 && r.json.code === "owns_school", `got ${r.status} ${JSON.stringify(r.json)}`);
  const names = (r.json.schools ?? []).map((s) => s.name);
  expect(names.includes("Live Owned") && !names.includes("Archived Owned 2"), `listed ${names}`);
  expect(one(`select count(*) from public.profiles where id='${u("owner2")}'`) === "1", "account deleted anyway");
  expect(one(`select owner_id from public.schools where id='${u("sArch2")}'`) === u("owner2"), "archived ownership changed although nothing was deleted");
});
await check("a school never goes along with its owner's account (?deleteOwnedSchools=1 is refused too); once the live one has another owner, the account goes and the archived one is kept", async () => {
  archive("sArch2");
  const r = await call("DELETE", "/super-admin/users/owner2?deleteOwnedSchools=1", "super");
  expect(r.status === 409 && r.json.code === "owns_school", `with the live school ${r.status} ${JSON.stringify(r.json)}`);
  expect(one(`select count(*) from public.schools where id='${u("sLive")}'`) === "1", "live school purged");
  sql(`update public.schools set owner_id='${u("adminLive")}' where id='${u("sLive")}'`);
  const d = await call("DELETE", "/super-admin/users/owner2", "super");
  expect(d.status === 200, `delete ${d.status} ${JSON.stringify(d.json)}`);
  expect(one(`select coalesce(owner_id::text,'NULL') from public.schools where id='${u("sArch2")}'`) === "NULL", "archived school not kept ownerless");
});
await check("only the super admin can do this", async () => {
  expect((await call("DELETE", "/super-admin/users/admin1", "adminLive")).status === 403, "school admin reached it");
});
process.exit(ctx.finish() ? 1 : 0);
