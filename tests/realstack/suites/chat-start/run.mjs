// "Message" from a person (the Users list, the people cards, the rosters):
// POST /chat/channels { type: "direct", memberIds: [id] } opens the 1:1
// conversation of the two people in the caller's active school, or starts
// it, and the web app lands in it (/chat?channel=<id>).
//
//  * an admin and a teacher start a conversation and the second start (from
//    either side) opens the same one; twenty starts at once make ONE;
//  * whom: any current member of the caller's active school, by membership
//    (someone of this school working in another of their schools counts,
//    someone who left doesn't), never yourself, never a suspended account;
//  * the awkward accounts: admin here / student there (from each side), a
//    parent of a child at another school, a platform supervisor with the
//    default permission, an account with a role but no school; and people
//    who share two schools get one conversation per school;
//  * students and parents get exactly what chat already gave them (people of
//    their school), no more; "View school (read only)" can't start one;
//  * each member sees the conversation under the OTHER person's name; the
//    archived conversation comes back; the message notification opens it.
//
//   node suites/chat-start/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { alias, tokenFor } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { gw } from "../../gateway.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const MIGRATION = fs.readFileSync(path.join(HERE, "../../../../chat-direct-channels.sql"), "utf8");

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    // admin at Alpha and student at Beta, working in Alpha / the same kind of person working in Beta
    { id: "mmA", role: "admin", school_id: "sA", first_name: "Max", last_name: "MultiA", email: "mma@x.test" },
    { id: "mmB", role: "student", school_id: "sB", first_name: "Mo", last_name: "MultiB", email: "mmb@x.test" },
    // parent at Alpha of a child at Beta
    { id: "pX", role: "parent", school_id: "sA", first_name: "Pax", last_name: "Elsewhere", email: "px@x.test" },
    // teacher at Alpha, working in Beta as a student right now
    { id: "eA", role: "student", school_id: "sB", first_name: "Eve", last_name: "Elsewhere", email: "ea@x.test" },
    // left Alpha (now only at Beta)
    { id: "left", role: "student", school_id: "sB", first_name: "Lee", last_name: "Left", email: "left@x.test" },
    { id: "susp", role: "student", school_id: "sA", first_name: "Sus", last_name: "Pended", email: "susp@x.test", is_suspended: true },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    // two people in both schools, both working in Beta now
    { id: "two1", role: "teacher", school_id: "sB", first_name: "Tw", last_name: "One", email: "two1@x.test" },
    { id: "two2", role: "student", school_id: "sB", first_name: "Tw", last_name: "Two", email: "two2@x.test" },
  );
  S.parent_student_links.push({ id: "lX", parent_id: "pX", student_id: "sB1" });
  return S;
}

const ctx = await makeCtx({
  name: "chat-start",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values
               ('${q("mmA")}', '${q("sB")}', 'student'),
               ('${q("mmB")}', '${q("sA")}', 'admin'),
               ('${q("eA")}', '${q("sA")}', 'teacher'),
               ('${q("two1")}', '${q("sA")}', 'teacher'),
               ('${q("two2")}', '${q("sA")}', 'student')
             on conflict (user_id, school_id) do update set role = excluded.role;
             delete from platform_settings where key like 'live:%';
             -- One person may use the whole of the school's day here (25 % otherwise): the school's limit is what most checks are about.
             insert into platform_settings (key, value) values ('live:aiPersonSharePercent', '100'::jsonb);`);
  },
});
const { call, check, expect, ok, show, sql, A } = ctx;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const u = (a) => (UUID.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const V = (token) => ({ "X-View-Session": token });

// The buttons send the person's name, as the chat page does (the server no longer needs it).
const start = (who, target, extra = {}) => call("POST", "/chat/channels", who, { name: "DM", type: "direct", memberIds: [target], ...extra });
/** Direct channels of the pair, in every school. */
const dmsOf = (a, b) =>
  Number(one(`select count(*) from chat_channels c where c.type = 'direct'
                and exists (select 1 from chat_channel_members m where m.channel_id = c.id and m.user_id = '${u(a)}')
                and exists (select 1 from chat_channel_members m where m.channel_id = c.id and m.user_id = '${u(b)}')`));
const directCount = () => Number(one(`select count(*) from chat_channels where type = 'direct'`));
const membersOf = (id) => one(`select string_agg(user_id::text, ',' order by user_id) from chat_channel_members where channel_id = '${u(id)}'`);
const pairIds = (a, b) => [u(a), u(b)].sort().join(",");

// ── starting and reopening ──────────────────────────────────────────────────

await check("admin: Message on a student starts the conversation, the second click opens the same one", async () => {
  const first = start("adminA", "s1", { name: "Sam One" });
  const r1 = await first;
  expect(r1.status === 201 && r1.json?.id && r1.json.existing === false, "first start: " + show(r1));
  expect(r1.json.schoolId === "sA" && r1.json.type === "direct", "in Alpha: " + show(r1));
  const r2 = await start("adminA", "s1", { name: "Sam One" });
  expect(r2.status === 200 && r2.json?.id === r1.json.id && r2.json.existing === true && r2.json.channelId === r1.json.id, "second start reuses: " + show(r2));
  // From the other side (the chat page's "New message") too.
  const r3 = await start("s1", "adminA", { name: "Ada Admin" });
  expect(r3.status === 200 && r3.json?.id === r1.json.id, "the student's start opens it as well: " + show(r3));
  expect(dmsOf("adminA", "s1") === 1, `conversations of the pair: ${dmsOf("adminA", "s1")}`);
  expect(membersOf(r1.json.id) === pairIds("adminA", "s1"), "exactly the two of them: " + membersOf(r1.json.id));
  // Both land in it: it's in each one's list, named after the other person.
  const mine = ok(await call("GET", "/chat/channels", "adminA"), "admin's list").find((c) => c.id === r1.json.id);
  const theirs = ok(await call("GET", "/chat/channels", "s1"), "student's list").find((c) => c.id === r1.json.id);
  expect(mine && mine.otherUser?.id === "s1" && mine.name === "Sam One", "admin sees it as Sam One: " + JSON.stringify(mine));
  expect(theirs && theirs.otherUser?.id === "adminA" && theirs.name === "Ada Admin", "student sees it under the admin's name, not their own: " + JSON.stringify(theirs));
});

await check("teacher: Message on a student, a parent, a colleague and an admin of the school; again opens each one", async () => {
  for (const target of ["s1", "p1", "tA2", "adminA", "s3"]) {
    const r1 = await start("tA", target);
    expect(r1.status === 201, `tA → ${target}: ${show(r1)}`);
    const r2 = await start("tA", target);
    expect(r2.status === 200 && r2.json.id === r1.json.id, `tA → ${target} again: ${show(r2)}`);
    expect(dmsOf("tA", target) === 1, `tA/${target}: ${dmsOf("tA", target)} conversations`);
  }
  // No name sent at all: still a conversation, and each side sees the other's name.
  const bare = await call("POST", "/chat/channels", "tA", { type: "direct", memberIds: ["s2"] });
  expect(bare.status === 201, "tA → s2 without a name: " + show(bare));
  const list = ok(await call("GET", "/chat/channels", "tA"), "teacher's list").filter((c) => c.type === "direct");
  expect(list.length === 6 && list.every((c) => c.name && !["DM", "Direct message", "Tom Teach"].includes(c.name)), "names: " + list.map((c) => c.name).join(", "));
});

await check("twenty starts at once make ONE conversation (same side, and both sides at once)", async () => {
  const rs = await Promise.all(Array.from({ length: 20 }, () => start("adminA", "s2")));
  const ids = new Set(rs.map((r) => r.json?.id));
  expect(rs.every((r) => r.status === 200 || r.status === 201), "statuses: " + rs.map((r) => r.status).join(","));
  expect(rs.filter((r) => r.status === 201).length === 1, "created: " + rs.filter((r) => r.status === 201).length);
  expect(ids.size === 1 && dmsOf("adminA", "s2") === 1, `ids ${ids.size}, conversations ${dmsOf("adminA", "s2")}`);
  expect(membersOf([...ids][0]) === pairIds("adminA", "s2"), "members: " + membersOf([...ids][0]));
  const both = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? start("tA", "s2") : start("s2", "tA"))));
  expect(new Set(both.map((r) => r.json?.id)).size === 1 && dmsOf("tA", "s2") === 1, `both sides: ${dmsOf("tA", "s2")} conversations, ${both.map((r) => r.status).join(",")}`);
});

await check("the database allows one keyed conversation per pair and school (a second insert is refused)", async () => {
  const r = ok(await start("adminA", "s1"), "start");
  const key = one(`select direct_key from chat_channels where id = '${u(r.id)}'`);
  expect(key === `${u("sA")}:${pairIds("adminA", "s1").replace(",", ":")}`, "key: " + key);
  const dup = sql(`insert into chat_channels (name, type, school_id, direct_key) values ('dup', 'direct', '${u("sA")}', '${key}') on conflict do nothing returning id`).trim();
  expect(dup === "", "a second channel with the key was stored: " + dup);
});

await check("an archived conversation comes back when someone presses Message", async () => {
  const r = ok(await start("tA", "s1"), "start");
  ok(await call("PUT", `/chat/channels/${r.id}/archive`, "s1", { archived: true }), "archive");
  const again = await start("tA", "s1");
  expect(again.status === 200 && again.json.id === r.id, "reopened: " + show(again));
  expect(one(`select is_archived from chat_channels where id = '${u(r.id)}'`) === "f", "still archived");
  const listed = ok(await call("GET", "/chat/channels", "tA"), "list").find((c) => c.id === r.id);
  expect(listed && !listed.isArchived, "listed as active: " + JSON.stringify(listed));
});

await check("older duplicate conversations (before the key): Message opens the oldest; the migration keys it and is safe to run twice", async () => {
  sql(`insert into chat_channels (id, name, type, school_id, created_at) values
         ('${u("dmOld")}', 'old', 'direct', '${u("sA")}', now() - interval '2 days'),
         ('${u("dmNew")}', 'new', 'direct', '${u("sA")}', now() - interval '1 day'),
         ('${u("dmOtherSchool")}', 'beta', 'direct', '${u("sB")}', now() - interval '3 days');
       insert into chat_channel_members (channel_id, user_id) values
         ('${u("dmOld")}', '${u("tA")}'), ('${u("dmOld")}', '${u("s2")}'),
         ('${u("dmNew")}', '${u("tA")}'), ('${u("dmNew")}', '${u("s2")}'),
         ('${u("dmOtherSchool")}', '${u("tA")}'), ('${u("dmOtherSchool")}', '${u("s2")}');`);
  sql(MIGRATION);
  sql(MIGRATION);
  const keyed = one(`select string_agg(id::text, ',') from chat_channels where direct_key is not null and id in ('${u("dmOld")}', '${u("dmNew")}', '${u("dmOtherSchool")}')`);
  expect(keyed.split(",").sort().join(",") === [u("dmOld"), u("dmOtherSchool")].sort().join(","), "keyed: the oldest per school");
  const r = await start("s2", "tA");
  expect(r.status === 200 && r.json.id === "dmOld", "opens the oldest of this school: " + show(r));
  expect(dmsOf("tA", "s2") === 3, "nothing new made: " + dmsOf("tA", "s2"));
  // Without the key (a database that hasn't run the file yet): still the oldest.
  sql(`update chat_channels set direct_key = null`);
  const r2 = await start("tA", "s2");
  expect(r2.status === 200 && r2.json.id === "dmOld", "unkeyed: the oldest of this school: " + show(r2));
});

// ── whom ────────────────────────────────────────────────────────────────────

await check("a member of this school working in another of their schools can be messaged (by membership, not profile)", async () => {
  const r = await start("adminA", "eA");
  expect(r.status === 201 && r.json.schoolId === "sA", "adminA → eA (teacher here, active in Beta): " + show(r));
  const r2 = await start("tA", "mmB");
  expect(r2.status === 201 && r2.json.schoolId === "sA", "tA → mmB (admin here, active in Beta): " + show(r2));
});

await check("never yourself, never a suspended account, never someone who left the school", async () => {
  const self = await start("adminA", "adminA");
  expect(self.status === 400 && self.json?.code === "self", "yourself: " + show(self));
  const susp = await start("adminA", "susp");
  expect(susp.status === 403 && susp.json?.code === "suspended" && /suspended/i.test(susp.json.error), "suspended: " + show(susp));
  const left = await start("tA", "left");
  expect(left.status === 400 && left.json?.code === "not_in_school", "left the school: " + show(left));
  const ghost = await start("tA", u("nobody"));
  expect(ghost.status === 400, "no such account: " + show(ghost));
  const two = await call("POST", "/chat/channels", "tA", { type: "direct", memberIds: ["s1", "s2"] });
  expect(two.status === 400, "two others in a direct message: " + show(two));
  expect(directCount() === 0, "conversations made: " + directCount());
});

await check("cross-school targets are refused, for every awkward account", async () => {
  const refused = [
    ["adminA", "sB1"], ["adminA", "adminB"], ["tA", "tB"], ["adminB", "s1"], ["tB", "tA"],
    // admin at Alpha / student at Beta, working in Alpha: Beta's people are not Alpha's
    ["mmA", "sB1"], ["mmA", "tB"],
    // the same kind of account working in Beta (as a student): Alpha's people are not Beta's
    ["mmB", "adminA"], ["mmB", "s1"],
    // a parent at Alpha of a child at Beta: not the child, not the child's teacher
    ["pX", "sB1"], ["pX", "tB"],
    // a teacher of Alpha working in Beta: Alpha's people wait until they switch back
    ["eA", "tA"],
  ];
  for (const [who, target] of refused) {
    const r = await start(who, target);
    expect(r.status === 400 || r.status === 403, `${who} → ${target}: ${show(r)}`);
  }
  for (const [who, target] of [["sup", "s1"], ["orph", "s1"], ["orph", "tA"]]) {
    const r = await start(who, target);
    expect(r.status === 403 && r.json?.code === "no_school", `${who} → ${target}: ${show(r)}`);
  }
  expect(directCount() === 0, "conversations made: " + directCount());
  // What they may do: the people of the school they're working in.
  expect((await start("mmA", "s1")).status === 201, "mmA → s1");
  expect((await start("mmB", "sB1")).status === 201, "mmB → sB1");
  expect((await start("pX", "tA")).status === 201, "pX → tA");
  // The super admin keeps platform-wide chat (support), outside any school.
  const sa = await start("super", "sB1");
  expect(sa.status === 201 && sa.json.schoolId == null, "super admin: " + show(sa));
});

await check("General belongs to the school: opening chat first, or an old creator's stamp, gives nobody a say over it; its admins archive and delete it", async () => {
  sql(`delete from chat_channels where school_id='${u("sA")}' and type='public'`);
  const list = async (who, q = "") => ok(await call("GET", `/chat/channels${q}`, who), `${who} opens chat`);
  const general = async (who) => (await list(who, "?archived=true")).find((c) => c.type === "public" && c.name === "General");
  const first = await general("s1");
  expect(first && one(`select coalesce(created_by::text, '-') from chat_channels where id='${u(first.id)}'`) === "-", "the first to open chat became its creator");
  expect(!first.createdBy && first.schoolGeneral === true, "the list names a creator: " + JSON.stringify(first));
  await general("adminA"); // opening chat makes them a member
  ok(await call("POST", `/chat/channels/${first.id}/messages`, "adminA", { content: "From the admin" }), "message", 201);
  const theirs = one(`select id from chat_messages where channel_id='${u(first.id)}' and sender_id='${u("adminA")}'`);
  // As left by the old code: stamped with a student, with a teacher; marked as the school's, or only by its name.
  for (const [who, mark] of [["s1", "true"], ["tA", "true"], ["s1", "false"]]) {
    await general(who);
    sql(`update chat_channels set created_by='${u(who)}', school_default=${mark} where id='${u(first.id)}'`);
    expect((await call("PUT", `/chat/channels/${first.id}/archive`, who, { archived: true })).status === 403, `${who} archived General (${mark})`);
    expect((await call("DELETE", `/chat/messages/${theirs}`, who)).status === 403, `${who} deleted the admin's message (${mark})`);
    expect((await call("DELETE", `/chat/channels/${first.id}`, who)).status === 403, `${who} deleted General (${mark})`);
    expect((await general(who))?.createdBy === null, `the list still names ${who} its creator`);
  }
  expect(one(`select count(*)||'|'||bool_or(is_archived) from chat_channels where id='${u(first.id)}'`) === "1|false", "it changed");
  // Their own group is still theirs.
  const group = ok(await call("POST", "/chat/channels", "tA", { name: "Biology team", type: "private", memberIds: ["s1", "s2"] }), "group", 201);
  ok(await call("POST", `/chat/channels/${group.id}/messages`, "s1", { content: "hi" }), "group message", 201);
  const m = one(`select id from chat_messages where channel_id='${u(group.id)}'`);
  expect((await call("DELETE", `/chat/messages/${m}`, "tA")).status === 200, "a group's creator removes a message in it");
  expect((await call("PUT", `/chat/channels/${group.id}/archive`, "s1", { archived: true })).status === 403, "a member archived the group");
  ok(await call("PUT", `/chat/channels/${group.id}/archive`, "tA", { archived: true }), "its creator archives it");
  // The school's admins look after General.
  await general("adminA");
  ok(await call("PUT", `/chat/channels/${first.id}/archive`, "adminA", { archived: true }), "admin archives");
  ok(await call("PUT", `/chat/channels/${first.id}/archive`, "adminA", { archived: false }), "admin brings it back");
  expect((await call("DELETE", `/chat/channels/${first.id}`, "adminA")).status < 300, "admin deletes it");
});

await check("people in two schools get one conversation per school; a DM of the other school is never reopened here", async () => {
  // Their conversation at Alpha, from before.
  sql(`insert into chat_channels (id, name, type, school_id) values ('${u("dmAlpha")}', 'alpha dm', 'direct', '${u("sA")}');
       insert into chat_channel_members (channel_id, user_id) values ('${u("dmAlpha")}', '${u("two1")}'), ('${u("dmAlpha")}', '${u("two2")}');`);
  // Both are working in Beta now.
  const r = await start("two1", "two2");
  expect(r.status === 201 && r.json.id !== "dmAlpha" && r.json.schoolId === "sB", "a new conversation in Beta: " + show(r));
  const list = ok(await call("GET", "/chat/channels", "two1"), "list");
  expect(list.some((c) => c.id === r.json.id) && !list.some((c) => c.id === "dmAlpha"), "Beta's list shows Beta's conversation only: " + list.map((c) => c.id).join(","));
});

await check("students and parents: chat's own rule (people of their school) and no more", async () => {
  // Chat always let them message the people of their school.
  for (const [who, target] of [["s1", "s2"], ["s1", "tA"], ["p1", "tA"], ["p1", "adminA"]]) {
    const r = await start(who, target);
    expect(r.status === 201, `${who} → ${target}: ${show(r)}`);
  }
  // Nobody outside it, nobody suspended, and no group made out of a "direct" start.
  for (const [who, target] of [["s1", "sB1"], ["s1", "adminB"], ["p1", "sB1"], ["s1", "susp"], ["p2", "left"]]) {
    const r = await start(who, target);
    expect(r.status === 400 || r.status === 403, `${who} → ${target}: ${show(r)}`);
  }
  const grp = await call("POST", "/chat/channels", "s1", { type: "direct", memberIds: ["s2", "s3"] });
  expect(grp.status === 400, "s1 direct with two: " + show(grp));
  const grpB = await call("POST", "/chat/channels", "s1", { name: "mix", type: "private", memberIds: ["s2", "sB1"] });
  expect(grpB.status === 400, "group with a Beta student: " + show(grpB));
  expect(directCount() === 4, "conversations: " + directCount());
});

await check("a group conversation takes members of this school working elsewhere, and refuses other schools", async () => {
  const g = await call("POST", "/chat/channels", "tA", { name: "Mixed", type: "private", memberIds: ["s1", "eA"] });
  expect(g.status === 201, "tA group with s1 and eA (teacher here, active in Beta): " + show(g));
  const bad = await call("POST", "/chat/channels", "tA", { name: "Bad", type: "private", memberIds: ["s1", "tB"] });
  expect(bad.status === 400, "with Beta's teacher: " + show(bad));
});

await check("View school (read only) can't start a conversation", async () => {
  const v = await call("POST", "/super-admin/schools/sA/view", "super", {});
  expect(v.status === 201 && v.json?.token, "start viewing: " + show(v));
  const before = Number(one(`select count(*) from chat_channels`));
  for (const target of ["s1", "tA", "adminA"]) {
    const r = await call("POST", "/chat/channels", "super", { type: "direct", memberIds: [target] }, V(v.json.token));
    expect(r.status === 403 && r.json?.code === "view_only", `viewing → ${target}: ${show(r)}`);
  }
  // Reopening an existing one changes nothing either (it would unarchive it).
  ok(await start("tA", "s1"), "a conversation exists");
  const after = Number(one(`select count(*) from chat_channels`));
  const r = await call("POST", "/chat/channels", "super", { type: "direct", memberIds: ["s1"] }, V(v.json.token));
  expect(r.status === 403 && Number(one(`select count(*) from chat_channels`)) === after && after === before + 1, "channels: " + show(r));
});

await check("the school's chat switch: off means no conversation can be started", async () => {
  sql(`update schools set enabled_features = '{"chat": false}'::jsonb where id = '${u("sA")}'`);
  // (Each check's school ids are fresh, so the feature-flag cache has nothing for this one yet.)
  for (const who of ["adminA", "tA"]) {
    const r = await start(who, "s1");
    expect(r.status === 403, `${who} with chat switched off: ${show(r)}`);
  }
  expect(directCount() === 0, "conversations: " + directCount());
});

await check("a message in the conversation notifies the other person with a link that opens it", async () => {
  const r = ok(await start("adminA", "s1"), "start");
  ok(await call("POST", `/chat/channels/${r.id}/messages`, "s1", { content: "Hello" }), "message");
  await new Promise((res) => setTimeout(res, 400));
  const link = one(`select link from notifications where user_id = '${u("adminA")}' and type = 'chat_message' order by created_at desc limit 1`);
  // (deliver() adds the school, so it opens in Alpha.)
  expect(link === `/chat?channel=${u(r.id)}&school=${u("sA")}`, "link: " + link);
});

await check("a super admin writes to owners and admins of any school, by chat and by message, and each can open it and answer; nobody else sees it", async () => {
  for (const home of [null, "sA"]) { // an account with no school, and one that also has a home school (it stamped that school on everything)
    sql(`delete from chat_channels where type='direct'; delete from internal_messages; update profiles set school_id=${home ? `'${u(home)}'` : "null"} where id='${u("super")}'; update schools set owner_id='${u("adminB")}' where id='${u("sB")}'`);
    const list = (await call("GET", "/users/search?query=", "super")).json;
    expect(list.length && list.every((x) => x.role === "admin") && list.some((x) => x.id === "adminB" && x.school_name && x.is_owner === true) && list.some((x) => x.id === "adminA" && x.school_name), `${home}: the picker opens on the schools' admins: ${JSON.stringify(list).slice(0, 400)}`);
    const found = (await call("GET", "/users/search?query=" + encodeURIComponent("Sam"), "super")).json; expect(found.length && found.every((x) => x.school_name), "search names the school " + JSON.stringify(found).slice(0, 200));
    expect(!("school_name" in ((await call("GET", "/users/search?query=", "adminA")).json[0] ?? {})), "only for the platform");
    // Chat.
    const ch = await call("POST", "/chat/channels", "super", { type: "direct", memberIds: [u("adminB")] });
    expect(ch.status === 201, "start: " + JSON.stringify(ch.json));
    const said = await call("POST", `/chat/channels/${ch.json.id}/messages`, "super", { content: "Hello from the platform" }); expect(said.status === 201, "send " + said.status);
    const theirs = (await call("GET", "/chat/channels", "adminB")).json.find((c) => c.id === ch.json.id);
    expect(theirs && theirs.unreadCount === 1 && /Sue/.test(theirs.name), `${home}: the owner of Beta can't see it: ${JSON.stringify(theirs)}`);
    const read = await call("GET", `/chat/channels/${ch.json.id}/messages`, "adminB"); expect(read.status === 200, `${home}: can't open it: ${read.status}`);
    expect((await call("POST", `/chat/channels/${ch.json.id}/messages`, "adminB", { content: "Thanks" })).status === 201, `${home}: can't answer`);
    expect((await call("GET", "/chat/channels", "super")).json.find((c) => c.id === ch.json.id)?.unreadCount === 1, "the answer arrives");
    expect((await call("POST", "/chat/channels", "super", { type: "direct", memberIds: [u("adminB")] })).json.id === ch.json.id, "again: the same one");
    for (const who of ["adminA", "tB", "mmB", "orph", "sup"]) expect((await call("GET", `/chat/channels/${ch.json.id}/messages`, who)).status >= 403, `${who} reads it`);
    // Messages.
    const m = await call("POST", "/messages", "super", { to_user_id: u("adminB"), subject: "Welcome", body: "Hello" }); expect(m.status === 201, "message " + JSON.stringify(m.json));
    const got = await call("GET", `/messages/${m.json.id}`, "adminB"); expect(got.status === 200 && got.json.body === "Hello", `${home}: the owner of Beta can't open the message: ${got.status}`);
    const back = await call("POST", "/messages", "adminB", { to_user_id: u("super"), subject: "Re: Welcome", body: "Hi", parent_id: m.json.id }); expect(back.status === 201, "answer " + JSON.stringify(back.json));
    expect((await call("GET", "/messages/unread-count", "super")).json.count === 1 && (await call("GET", `/messages/${m.json.id}`, "super")).json.thread.length === 1, "the answer arrives");
    expect((await call("GET", `/messages/${m.json.id}`, "adminA")).status >= 403, "another admin reads it");
    // A group of admins of two schools.
    const g = await call("POST", "/chat/channels", "super", { type: "private", name: "Owners", memberIds: [u("adminA"), u("adminB")] }); expect(g.status === 201, "group");
    for (const who of ["adminA", "adminB"]) expect((await call("GET", `/chat/channels/${g.json.id}/messages`, who)).status === 200, `${home}: ${who} can't open the group`);
  }
  // Someone who could never open the chat: said at once, not sent into the void. A message reaches them.
  const orphan = await call("POST", "/chat/channels", "super", { type: "direct", memberIds: [u("orph")] }); expect(orphan.status === 403 && orphan.json.code === "chat_unavailable", "no school: " + JSON.stringify(orphan.json));
  // The first word is the platform's: an admin still can't start one with the platform, or write to another school.
  expect((await call("POST", "/chat/channels", "adminB", { type: "direct", memberIds: [u("super")] })).status === 400 && (await call("POST", "/messages", "adminB", { to_user_id: u("adminA"), subject: "x", body: "y" })).status === 400, "an admin reached outside the school");
  expect((await call("POST", "/chat/channels", "sup", { type: "direct", memberIds: [u("adminB")] })).status === 403, "a platform supervisor started a chat");
});

// ── what one member can make the school pay for ─────────────────────────────

await check("files in a conversation are counted per person: 40 in 15 minutes, then refused; the others go on", async () => {
  const r = ok(await start("adminA", "s1"), "start");
  const file = (name = "a.txt") => { const f = new FormData(); f.append("file", new Blob(["hello"], { type: "text/plain" }), name); return f; };
  const codes = [];
  for (let i = 0; i < 43; i++) codes.push((await call("POST", `/chat/channels/${r.id}/attachments`, "s1", file())).status);
  expect(codes.slice(0, 40).every((c) => c === 201), `the first forty: ${codes.join()}`);
  expect(codes.slice(40).every((c) => c === 429), `after forty: ${codes.slice(38).join()}`);
  // Written another way it is the same path, and a conversation they aren't in counts too.
  const other = await call("POST", `/Chat/Channels/${u(r.id)}/Attachments/`, "s1", file());
  expect(other.status === 429 || other.status === 404, `in capitals: ${other.status}`);
  expect((await call("POST", `/chat/channels/${r.id}/attachments`, "adminA", file())).status === 201, "the other person of the conversation");
  // Homework has its own count.
  expect(Number(one(`select count(*) from chat_messages where channel_id = '${u(r.id)}'`)) === 41, "stored: " + one(`select count(*) from chat_messages where channel_id = '${u(r.id)}'`));
});

// The app makes its client once and keeps the address: every stand-in listens on the same port.
let modelPort = 0;

await check("translation: everything sent to the model today counts for the school's daily limit, also a message edited and translated again, and more than a thousand short ones", async () => {
  const http = await import("node:http");
  let asked = 0;
  const stub = http.createServer((req, res) => {
    let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
      asked++;
      const text = JSON.parse(body).messages[0].content;
      const input = JSON.parse(text.slice(text.indexOf("<messages>") + 10, text.lastIndexOf("</messages>")));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: JSON.stringify({ items: input.map((m) => ({ i: m.i, source_lang: "en", text: "PT " + m.text.slice(0, 20) })) }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
    });
  }).listen(modelPort);
  await new Promise((r) => stub.once("listening", r));
  modelPort = stub.address().port;
  const keep = { k: process.env.ANTHROPIC_API_KEY, b: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "test"; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${stub.address().port}`;
  try {
    const r = ok(await start("adminA", "s1"), "start");
    const text = (n) => `Lesson ${n} ` + "words and more words ".repeat(50).trim();
    const m = ok(await call("POST", `/chat/channels/${r.id}/messages`, "s1", { content: text(0) }), "message");
    const used = () => Number(one(`select coalesce(sum(chars), 0) from chat_message_translations where school_id = '${u("sA")}' and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`));
    const translate = async (ids = [m.id]) => ok(await call("POST", "/chat/translate", "adminA", { messageIds: ids, target: "pt" }), "translate");
    let t = await translate();
    expect(Object.values(t.results ?? {})[0]?.status === "translated" && asked === 1, `first: ${JSON.stringify(t).slice(0, 200)} asked ${asked}`);
    const first = used();
    expect(first === text(0).length, `counted ${first} of ${text(0).length}`);
    await translate();
    expect(asked === 1 && used() === first, "the same text was sent again");
    // Edited and translated again, three times: each goes to the model, each counts.
    for (let i = 1; i <= 3; i++) {
      ok(await call("PATCH", `/chat/messages/${m.id}`, "s1", { content: text(i) }), "edit");
      await translate();
    }
    expect(asked === 4, `asked ${asked}`);
    expect(used() >= first * 4, `four texts were sent to the model, ${used()} characters are counted (${first} each)`);
    // Translated yesterday, edited today: today's.
    sql(`update chat_message_translations set created_at = now() - interval '2 days'`);
    expect(used() === 0, "moved to the day before yesterday");
    ok(await call("PATCH", `/chat/messages/${m.id}`, "s1", { content: text(9) }), "edit");
    await translate();
    expect(asked === 5 && used() === text(9).length, `an old translation made again today counts today: ${used()}`);
    // 1,200 short messages translated today, 250 characters each: the day's 300,000 are used up.
    sql(`with made as (insert into chat_messages (channel_id, sender_id, content) select '${u(r.id)}', '${u("s1")}', 'Short one ' || g from generate_series(1, 1200) g returning id)
         insert into chat_message_translations (message_id, lang, text, source_lang, content_hash, school_id, chars) select id, 'fr', 'x', 'en', 'h', '${u("sA")}', 250 from made`);
    const more = ok(await call("POST", `/chat/channels/${r.id}/messages`, "s1", { content: text(20) }), "message");
    const before = asked;
    t = await translate([more.id]);
    expect(t.notice === "daily_limit" && asked === before, `over the daily limit it was still sent to the model: ${JSON.stringify(t).slice(0, 200)}`);
    // Beta has its own day.
    const rb = ok(await call("POST", "/chat/channels", "adminB", { name: "DM", type: "direct", memberIds: [u("sB1")] }), "Beta start");
    const mb = ok(await call("POST", `/chat/channels/${rb.id}/messages`, "adminB", { content: text(30) }), "Beta message");
    const tb = ok(await call("POST", "/chat/translate", "sB1", { messageIds: [mb.id], target: "pt" }), "Beta translate");
    expect(Object.values(tb.results ?? {})[0]?.status === "translated", `Beta: ${JSON.stringify(tb).slice(0, 200)}`);
  } finally { stub.closeAllConnections(); stub.close(); for (const [k, v] of [["ANTHROPIC_API_KEY", keep.k], ["ANTHROPIC_BASE_URL", keep.b]]) v === undefined ? delete process.env[k] : (process.env[k] = v); }
});

/** A stand-in for the translation model; `how(items)` says what it answers, every call's texts are kept in `sent`. */
async function withModel(how, run) {
  const http = await import("node:http");
  const sent = [];
  const stub = http.createServer((req, res) => {
    let body = ""; req.on("data", (d) => (body += d)); req.on("end", async () => {
      const text = JSON.parse(body).messages[0].content;
      const input = JSON.parse(text.slice(text.indexOf("<messages>") + 10, text.lastIndexOf("</messages>")));
      sent.push(input.map((m) => m.text));
      const a = await how(input);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", content: a.items ? [{ type: "text", text: JSON.stringify({ items: a.items }) }] : [], stop_reason: a.stop ?? "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
    });
  }).listen(modelPort);
  await new Promise((r) => stub.once("listening", r));
  modelPort = stub.address().port;
  const keep = { k: process.env.ANTHROPIC_API_KEY, b: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "test"; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${stub.address().port}`;
  try { await run(sent); }
  finally { stub.closeAllConnections(); stub.close(); for (const [k, v] of [["ANTHROPIC_API_KEY", keep.k], ["ANTHROPIC_BASE_URL", keep.b]]) v === undefined ? delete process.env[k] : (process.env[k] = v); }
}
const inPortuguese = (items, from = "en") => ({ items: items.map((m) => ({ i: m.i, source_lang: from, text: "PT " + m.text })) });
const translationChars = () => Number(one(`select coalesce(sum(chars), 0) from chat_message_translations where school_id = '${u("sA")}'`));
const charsSent = (sent) => sent.flat().reduce((n, t) => n + t.length, 0);
const longText = (n, size = 4000) => `Lesson ${n} ` + "words and more words ".repeat(400).slice(0, size - 12).trimEnd().padEnd(size - 10, "x");
/** `texts` written by s1 in the conversation, straight into the table; their ids. */
const written = (channel, texts) => {
  sql(texts.map((t) => `insert into chat_messages (channel_id, sender_id, content) values ('${u(channel)}', '${u("s1")}', '${t}');`).join("\n"));
  return texts.map((t) => one(`select id from chat_messages where channel_id = '${u(channel)}' and content = '${t}' order by created_at desc limit 1`));
};

await check("translation: a screenful of long messages is translated and counted, not sent to the model again by every reader", async () => {
  // The model's reply holds 16,000 tokens (about 48,000 characters): a longer one is cut off.
  await withModel((items) => (items.reduce((n, m) => n + m.text.length, 0) > 48_000 ? { stop: "max_tokens" } : inPortuguese(items)), async (sent) => {
    sql("delete from chat_message_translations");
    const r = ok(await start("adminA", "s1"), "start");
    const ids = written(r.id, Array.from({ length: 30 }, (_, i) => longText(100 + i)));
    const ask = async (who = "adminA") => ok(await call("POST", "/chat/translate", who, { messageIds: ids, target: "pt" }), "translate");
    const t = await ask();
    const done = Object.values(t.results).filter((x) => x.status === "translated").length;
    const first = charsSent(sent);
    for (let i = 0; i < 3; i++) await ask();
    expect(charsSent(sent) === first, `the same ${ids.length} messages were sent again: ${charsSent(sent)} characters in all, ${translationChars()} counted`);
    expect(done === ids.length, `${done} of ${ids.length} translated`);
    expect(translationChars() === first, `${first} characters were sent, ${translationChars()} are counted`);
  });
});

await check("translation: a message the model refuses is counted too, tried once more on its own, then left for the day; its neighbours are translated", async () => {
  await withModel((items) => (items.some((m) => /REFUSE/.test(m.text)) ? { stop: "refusal" } : inPortuguese(items)), async (sent) => {
    sql("delete from chat_message_translations");
    const r = ok(await start("adminA", "s1"), "start");
    const ids = written(r.id, ["REFUSE this one please, dear model", "A neighbour that is perfectly fine", "Another neighbour, also fine"]);
    const ask = async () => ok(await call("POST", "/chat/translate", "adminA", { messageIds: ids, target: "pt" }), "translate").results;
    let last;
    for (let i = 0; i < 6; i++) last = await ask();
    const refused = sent.flat().filter((t) => /REFUSE/.test(t)).length;
    expect(refused === 2, `the refused message went to the model ${refused} times`);
    expect(translationChars() === charsSent(sent), `${charsSent(sent)} characters were sent, ${translationChars()} are counted`);
    expect(last[ids[0]].status === "skipped" && last[ids[1]].status === "translated" && last[ids[2]].status === "translated", JSON.stringify(last));
    // Another text is another message.
    ok(await call("PATCH", `/chat/messages/${ids[0]}`, "s1", { content: "Something else that is fine" }), "edit");
    expect((await ask())[ids[0]].status === "translated", "after an edit it is tried again");
  });
});

await check("translation: requests sent at the same moment share the day's limit, they don't each get one", async () => {
  await withModel(async (items) => { await new Promise((r) => setTimeout(r, 400)); return inPortuguese(items); }, async (sent) => {
    sql("delete from chat_message_translations");
    const r = ok(await start("adminA", "s1"), "start");
    const ids = written(r.id, Array.from({ length: 120 }, (_, i) => longText(200 + i)));
    const parts = Array.from({ length: 12 }, (_, i) => ids.slice(i * 10, i * 10 + 10));
    const rs = await Promise.all(parts.map((p) => call("POST", "/chat/translate", "adminA", { messageIds: p, target: "pt" })));
    expect(rs.every((x) => x.status === 200), rs.map((x) => x.status).join());
    expect(charsSent(sent) <= 300_000, `${charsSent(sent)} characters went to the model on a day of 300,000`);
    expect(charsSent(sent) >= 200_000, `only ${charsSent(sent)} characters were let through`);
    expect(rs.some((x) => x.json.notice === "daily_limit"), "nobody was told about the limit");
  });
  sql("delete from chat_message_translations");
});

await check("translation: one person uses at most their share of the school's day; what fits is translated, the rest is said, the others go on", async () => {
  await withModel((items) => inPortuguese(items), async (sent) => {
    sql("delete from chat_message_translations");
    const r = ok(await start("adminA", "s1"), "start");
    ok(await call("PUT", "/super-admin/advanced-settings", "super", { key: "aiPersonSharePercent", value: 5 }), "5 % of 300,000 is 15,000");
    const ids = written(r.id, Array.from({ length: 8 }, (_, i) => longText(500 + i, 3500)));
    const size = Number(one(`select length(content) from chat_messages where id = '${ids[0]}'`));
    const ask = async (who, some) => ok(await call("POST", "/chat/translate", who, { messageIds: some, target: "pt" }), "translate");
    // Two requests at the same moment share it.
    const both = await Promise.all([ask("adminA", ids.slice(0, 3)), ask("adminA", ids.slice(3, 6))]);
    const done = both.flatMap((t) => Object.values(t.results)).filter((x) => x.status === "translated").length;
    expect(done === Math.floor(15_000 / size) && charsSent(sent) <= 15_000, `${done} of 6 translated, ${charsSent(sent)} characters sent, the share is 15,000`);
    expect(both.some((t) => t.notice === "person_limit"), "nobody was told: " + JSON.stringify(both.map((t) => t.notice)));
    const again = await ask("adminA", ids);
    expect(Object.values(again.results).filter((x) => x.status === "translated").length === done && again.notice === "person_limit", "what is translated already is still shown: " + JSON.stringify(again).slice(0, 200));
    // A short one still fits in what is left; the other person has a share of their own.
    const [short] = written(r.id, ["Good morning, how are you today?"]);
    expect((await ask("adminA", [short])).results[short].status === "translated", "a short one that fits");
    const other = await ask("s1", ids.slice(6));
    expect(Object.values(other.results).every((x) => x.status === "translated") && !other.notice, "somebody else: " + JSON.stringify(other).slice(0, 200));
    expect(one(`select used from daily_use where user_id = '${u("s1")}' and kind = 'translation'`) === String(size * 2), `their count (${size} each, ${u("s1")}): ` + one("select json_agg(d) from daily_use d"));
    // Without the count (the SQL file not run, no answer): as before, nothing is held back.
    gw.failRest = (m, p) => /sq_take_daily/.test(p);
    try { expect(Object.values((await ask("adminA", ids)).results).every((x) => x.status === "translated"), "held back without a count"); } finally { gw.failRest = null; }
  });
  ok(await call("PUT", "/super-admin/advanced-settings", "super", { key: "aiPersonSharePercent", value: 100 }), "back");
});

await check("translation: a message's own language is remembered, so its readers cost nothing; an edit forgets it", async () => {
  await withModel((items) => inPortuguese(items, "sw"), async (sent) => {
    const r = ok(await start("adminA", "s1"), "start");
    const m = ok(await call("POST", `/chat/channels/${r.id}/messages`, "s1", { content: "Habari za asubuhi rafiki yangu mpendwa" }), "message");
    const ask = async (target) => ok(await call("POST", "/chat/translate", "adminA", { messageIds: [m.id], target }), "translate").results[m.id].status;
    expect((await ask("pt")) === "translated", "translated");
    expect(one(`select lang from chat_messages where id = '${m.id}'`) === "sw", "the language it is written in was not kept");
    expect((await ask("sw")) === "same" && sent.length === 1, `a Swahili reader of a Swahili message: ${sent.length} calls`);
    ok(await call("PATCH", `/chat/messages/${m.id}`, "s1", { content: "Now it says something in English instead" }), "edit");
    expect((await ask("sw")) !== "same" || sent.length === 2, "after an edit into another language it still counts as Swahili");
  });
});

await check("a message deleted while its edit is on the way stays deleted: no text comes back into it, no old version is kept", async () => {
  const r = ok(await start("adminA", "s1"), "start");
  const ids = [];
  for (let i = 0; i < 24; i++) ids.push(ok(await call("POST", `/chat/channels/${r.id}/messages`, "s1", { content: `Secret words number ${i}` }), "message").id);
  // The sender edits, an admin deletes, at the same moment (the edit has more to do, so it often lands last).
  await Promise.all(ids.flatMap((id, i) => [
    call("PATCH", `/chat/messages/${id}`, "s1", { content: `Put back ${i}` }),
    new Promise((res) => setTimeout(res, i % 6)).then(() => call("DELETE", `/chat/messages/${id}`, "adminA")),
  ]));
  await new Promise((res) => setTimeout(res, 300));
  const refilled = Number(one(`select count(*) from chat_messages where channel_id = '${u(r.id)}' and deleted_at is not null and content <> ''`));
  const kept = Number(one(`select count(*) from chat_message_edits e join chat_messages m on m.id = e.message_id where m.channel_id = '${u(r.id)}' and m.deleted_at is not null`));
  expect(Number(one(`select count(*) from chat_messages where channel_id = '${u(r.id)}' and deleted_at is not null`)) === 24, "not all deleted");
  expect(refilled === 0, `${refilled} deleted message(s) have text again`);
  expect(kept === 0, `${kept} old version(s) of deleted messages are kept`);
});

await check("a student or parent makes ten groups an hour at most (each new group is a new notice and e-mail for its people); deleting one frees nothing; staff and the others go on", async () => {
  const group = (who, n) => call("POST", "/chat/channels", who, { name: `Group ${n}`, type: "private", memberIds: [u("s2"), u("tA")] });
  const made = [];
  for (let i = 0; i < 10; i++) made.push(ok(await group("s1", i), `group ${i}`));
  const more = await group("s1", 11);
  expect(more.status === 429 && more.json?.code === "too_many_groups", `the eleventh: ${show(more)}`);
  ok(await call("DELETE", `/chat/channels/${made[0].id}`, "s1"), "delete one");
  expect((await group("s1", 12)).status === 429, "a deleted group freed a place");
  // A direct conversation is not a group, and the others are not held up.
  ok(await start("s1", "s2"), "a direct conversation");
  ok(await call("POST", "/chat/channels", "s2", { name: "Mine", type: "private", memberIds: [u("s1"), u("tA")] }), "another student");
  for (let i = 0; i < 12; i++) ok(await call("POST", "/chat/channels", "tA", { name: `Class ${i}`, type: "private", memberIds: [u("s1"), u("s2")] }), `a teacher's group ${i}`);
});

await check("a reaction is an emoji: words, tags and invisible text are refused, every emoji the app offers and any other works, at most 20 different ones each", async () => {
  const r = ok(await start("adminA", "s1"), "start");
  const m = ok(await call("POST", `/chat/channels/${r.id}/messages`, "adminA", { content: "Well done" }), "message");
  const react = (emoji, who = "s1") => call("POST", `/chat/messages/${m.id}/reactions`, who, { emoji });
  for (const bad of ["you are stupid", "u ugly 👎", "👍👍", "👍 ", "1", "#", "<b>x</b>", "\u202e", "\u200d", "é", "http://a.b"]) expect((await react(bad)).status === 400, `${JSON.stringify(bad)} was taken`);
  const picker = fs.readFileSync(new URL("../../../../artifacts/solomonquest/src/components/chat/EmojiPicker.tsx", import.meta.url), "utf8");
  const offered = [...new Set([...picker.matchAll(/"([^"\n]{1,16})"/g)].map((x) => x[1]).filter((x) => /\p{Extended_Pictographic}/u.test(x)))];
  expect(offered.length >= 30, `found ${offered.length} emojis in the picker`);
  for (const e of [...offered, "👨‍👩‍👧‍👦", "👍🏿", "🇧🇷", "3️⃣", "🏴‍☠️", "👩🏽‍💻", "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"]) {
    expect((await react(e)).status === 200, `${e} was refused`);
    expect((await react(e)).status === 200, `${e} couldn't be taken back`);
  }
  expect(Number(one(`select count(*) from chat_message_reactions where message_id = '${m.id}'`)) === 0, "taken back");
  const codes = [];
  for (const e of offered.slice(0, 22)) codes.push((await react(e)).status);
  expect(codes.slice(0, 20).every((c) => c === 200) && codes.slice(20).every((c) => c === 409), codes.join());
  expect((await react(offered[0])).status === 200, "one is taken back at the limit");
  expect((await react("👍", "adminA")).status === 200, "the other person");
});

await check("a file keeps its name (accents, Arabic, an endless one is cut, nothing invisible in it), and its notice is in the reader's language; so is homework's", async () => {
  const dm = ok(await start("adminA", "s1"), "start");
  const send = async (name) => {
    const f = new FormData();
    f.append("file", new Blob(["hello"], { type: "text/plain" }), name);
    const r = await fetch(`${ctx.base}/chat/channels/${A.toU.get(dm.id) ?? dm.id}/attachments`, { method: "POST", headers: { Authorization: `Bearer ${tokenFor(u("adminA"))}` }, body: f });
    expect(r.status === 201, `${name.slice(0, 30)}: ${r.status}`);
    return r.json();
  };
  sql(`update profiles set locale = 'fr' where id = '${u("s1")}'; delete from notifications`);
  for (const [name, want] of [["Redação às 9h.txt", "Redação às 9h.txt"], ["Re\u0301sume\u0301.txt", "Résumé.txt"], ["واجب.txt", "واجب.txt"], ["photo\u202Egnp.exe.txt", "photognp.exe.txt"]]) {
    await send(name);
    const got = one("select attachment_name from chat_messages order by created_at desc limit 1");
    expect(got === want, `sent ${JSON.stringify(name)}, kept ${JSON.stringify(got)}`);
  }
  await ctx.quiet(200);
  const notice = one(`select body from notifications where user_id = '${u("s1")}' and type = 'chat_message' limit 1`);
  expect(/^A envoyé un fichier : /.test(notice), `the notice to a French reader: ${notice}`);
  await send("n".repeat(3000) + ".txt");
  const long = one("select attachment_name from chat_messages order by created_at desc limit 1");
  expect(long.length <= 151 && long.endsWith("….txt"), `a name of 3,000 letters was kept with ${long.length}`);
});

await check("a text cut in the middle of an emoji is still saved: the notice of a message with one at the 140th character arrives", async () => {
  const dm = ok(await start("adminA", "s1"), "start");
  sql("delete from notifications");
  const text = "a".repeat(139) + "🎉" + " and the rest of it";
  ok(await call("POST", `/chat/channels/${dm.id}/messages`, "adminA", { content: text }), "message");
  await ctx.quiet(300);
  const body = one(`select body from notifications where user_id = '${u("s1")}' and type = 'chat_message'`);
  expect(body === "a".repeat(139) + "…", `the notice says: ${JSON.stringify(body)}`);
});

await check("writing to others has a limit per person: 60 messages and forum posts, 240 chat messages in 15 minutes; the others go on", async () => {
  sql(`insert into forum_topics (id, school_id, title, content, posted_by) values ('${u("ftF")}', '${u("sA")}', 'Flood', 'x', '${u("tA")}')`);
  const many = async (n, send) => { const st = []; for (let i = 0; i < n; i += 20) st.push(...(await Promise.all(Array.from({ length: Math.min(20, n - i) }, (_, j) => send(i + j)))).map((r) => r.status)); return st; };
  const forum = await many(64, (i) => call("POST", "/forum/topics/ftF/comments", "s2", { content: `c${i}` }));
  expect(forum.filter((s) => s < 300).length === 60 && forum.filter((s) => s === 429).length === 4, `forum: ${forum.filter((s) => s < 300).length} of 64 went through`);
  expect((await call("POST", "/messages", "s2", { to_user_id: u("s1"), subject: "Hi", body: "x" })).status === 429, "messages count with them");
  ok(await call("GET", "/messages/inbox", "s2"), "reading isn't limited");
  ok(await call("POST", "/messages", "s1", { to_user_id: u("s2"), subject: "Hi", body: "x" }), "another person");
  const dm = ok(await start("s3", "s2"), "start");
  const chat = await many(244, (i) => call("POST", `/chat/channels/${dm.id}/messages`, "s3", { content: `m${i}` }));
  expect(chat.filter((s) => s < 300).length === 240, `chat: ${chat.filter((s) => s < 300).length} of 244 went through`);
});

process.exit(ctx.finish() ? 1 : 0);
