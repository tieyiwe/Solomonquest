// Isolation suite, below the API: what each person's own sign-in token gets
// straight from the database (PostgREST), storage and realtime, in the
// isolation world (people with roles in several schools, someone who left a
// school, a suspended account, an account with no school).
//
//   - every table, read with each person's token: only the nine tables the
//     browser needs answer, and every row is the person's own or of the
//     school they are working in;
//   - every table, written with each person's token: refused;
//   - every function: only the RLS helpers can be called, each answers "no"
//     for another school's ids; every SECURITY DEFINER function is pinned to
//     public, pg_temp;
//   - storage upload rules (storage-buckets.sql), by SQL as each person;
//   - realtime: the typing channel's rules, and what the publication carries.
//   node suites/isolation/db.mjs [filter]
import { ctx, check, expect, sql, A, u, one, notes, switchTo, placeIn, scan, loadMemberNumbers, SCHOOL_OF, MEMBERS, CHILDREN } from "./lib.mjs";
import { tokenFor, ANON_KEY } from "../../harness.mjs";
import { PGRST } from "../../config.mjs";

async function rest(method, path, who, body, headers = {}) {
  const r = await fetch(`${PGRST}/${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${who ? tokenFor(who) : ANON_KEY}`, "Content-Type": "application/json", Prefer: "return=representation", ...headers },
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const tables = one(`select string_agg(tablename, ',' order by tablename) from pg_tables where schemaname = 'public'`).split(",");
const BROWSER_TABLES = new Set(["profiles", "notifications", "internal_messages", "chat_messages", "chat_channel_members", "chat_message_reactions", "chat_calls", "courses", "forum_comments"]);
/** [person, school they work in (null: none)] */
const PEOPLE_AT = [["own", "sB"], ["mx", "sB"], ["mx", "sA"], ["sx", "sB"], ["sx", "sA"], ["sw", "sA"], ["pw", "sB"], ["px", "sA"], ["tw", "sC"], ["ex", "sB"], ["adminB", "sB"], ["tB", "sB"], ["sB1", "sB"], ["susp", null], ["orph", null], ["sup", null]];

/** Runs SQL as a signed-in person (role authenticated, their token's claims), rolled back. Returns the error, or null. */
function asUser(who, statement) {
  const claims = JSON.stringify({ sub: u(who), role: "authenticated" });
  try {
    return { rows: sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '${claims}', true); ${statement}; rollback;`).trim().split("\n").slice(1).filter(Boolean), error: null };
  } catch (e) {
    try { sql("rollback"); } catch {}
    return { rows: [], error: String(e.message) };
  }
}

await check("PostgREST reads: each person's token reads only the nine browser tables, and only their own rows or the school they work in", async () => {
  const hits = [];
  for (const [who, school] of PEOPLE_AT) {
    if (school) await switchTo(who, school);
    loadMemberNumbers();
    for (const t of tables) {
      const r = await rest("GET", `${t}?select=*&limit=1000`, who);
      if (r.status >= 300 || !Array.isArray(r.json) || !r.json.length) continue;
      if (!BROWSER_TABLES.has(t)) { hits.push(`${who}@${school} reads ${t} (${r.json.length} rows)`); continue; }
      const me = u(who);
      // A person's own rows are theirs wherever they work (their notifications, messages to and from them, what they wrote).
      const own = (row) => (t === "profiles" && row.id === me) || (t === "notifications" && row.user_id === me) || (t === "internal_messages" && (row.from_user_id === me || row.to_user_id === me))
        || (t === "chat_messages" && row.sender_id === me) || ((t === "chat_channel_members" || t === "chat_message_reactions") && row.user_id === me);
      const others = r.json.filter((row) => !own(row));
      if (t === "profiles" && others.length) hits.push(`${who}@${school} reads ${others.length} other profile(s)`);
      if (who === "susp" && others.length) hits.push(`the suspended account reads ${others.length} row(s) of ${t}`);
      // ex left Alpha; this world keeps their old member rows on purpose (the API's removal deletes them):
      // a conversation's members can read that bare row, an id and nothing else.
      const allowPeople = [...(CHILDREN[who] ?? []), ...(t === "chat_channel_members" ? ["ex"] : [])];
      for (const h of scan(JSON.stringify(others), who, school, { allowPeople })) hits.push(`${who}@${school} ${t}: ${h}`);
    }
  }
  expect(!hits.length, "direct reads:\n   " + [...new Set(hits)].join("\n   "));
});

await check("PostgREST writes: no table takes an insert, update or delete from any person's token (or the anon key)", async () => {
  const hits = [];
  for (const who of [null, "own", "mx", "sw", "px", "adminB", "susp", "orph", "sup"]) {
    for (const t of tables) {
      const before = one(`select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public."${t}" x`);
      const ins = await rest("POST", t, who, {});
      const upd = await rest("PATCH", `${t}?select=*`, who, t === "profiles" ? { role: "admin" } : { created_at: new Date().toISOString() }, { Prefer: "return=representation" });
      const del = await rest("DELETE", `${t}?select=*`, who);
      const after = one(`select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public."${t}" x`);
      if (before !== after) hits.push(`${who ?? "anon"} changed ${t} (insert ${ins.status}, update ${upd.status}, delete ${del.status})`);
    }
  }
  expect(!hits.length, "direct writes:\n   " + hits.join("\n   "));
});

await check("functions: only the RLS helpers can be called, they answer no for another school's ids, and every SECURITY DEFINER function is pinned to public, pg_temp", async () => {
  const unpinned = one(`select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and not coalesce(p.proconfig::text, '') like '%search_path=public, pg_temp%'`);
  expect(!unpinned, "SECURITY DEFINER without a pinned search_path: " + unpinned);
  const ALLOWED = ["can_view_chat_message", "can_view_forum_topic", "chat_typing_channel_id", "current_user_role", "current_user_school_id", "is_channel_member", "role_feature_on", "sq_storage_can_manage_school", "sq_storage_can_manage_course", "sq_chat_not_cleared", "sq_sign_in_open", "sq_storage_change_allowed"];
  const open = one(`select coalesce(string_agg(distinct p.proname, ','), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype
                    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`).split(",").filter(Boolean);
  const extra = open.filter((f) => !ALLOWED.includes(f));
  expect(!extra.length, "functions a browser can call: " + extra.join(", "));
  const anonOpen = one(`select coalesce(string_agg(distinct p.proname, ','), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype and has_function_privilege('anon', p.oid, 'execute') and p.prosecdef`);
  expect(!anonOpen, "SECURITY DEFINER functions a signed-out visitor can call: " + anonOpen);
  // mx administers Alpha and is working at Beta as a teacher: Alpha's ids answer no.
  await switchTo("mx", "sB");
  const rpc = async (who, fn, args) => (await rest("POST", `rpc/${fn}`, who, args)).json;
  // Hidden by one person: only that person's own answer changes.
  sql(`insert into chat_direct_hides (channel_id, user_id, cleared_at) values ('${u("chGrp_sA")}', '${u("own")}', now())`);
  const old = { p_channel: u("chGrp_sA"), p_created: "2020-01-01T00:00:00Z" };
  for (const [who, fn, args, want] of [
    ["mx", "current_user_school_id", {}, u("sB")], ["mx", "current_user_role", {}, "teacher"],
    ["own", "is_channel_member", { p_channel_id: u("chGrp_sB") }, false], // own is working at Alpha
    ["own", "is_channel_member", { p_channel_id: u("chGrp_sA") }, true],
    ["ex", "is_channel_member", { p_channel_id: u("chGrp_sA") }, false], // left Alpha, the old row remains
    ["susp", "is_channel_member", { p_channel_id: u("chGrp_sA") }, false],
    ["susp", "current_user_role", {}, null], ["susp", "current_user_school_id", {}, null],
    ["mx", "can_view_chat_message", { p_message_id: u("msg_gen_sA") }, false],
    ["mx", "can_view_forum_topic", { p_topic_id: u("ft_sA") }, false], ["mx", "can_view_forum_topic", { p_topic_id: u("ft_sB") }, true],
    ["sx", "can_view_forum_topic", { p_topic_id: u("ft_cB1") }, false],
    ["mx", "sq_storage_can_manage_school", { p_school_id: u("sA") }, false], ["mx", "sq_storage_can_manage_course", { p_course_id: u("cA1") }, false],
    ["mx", "sq_storage_can_manage_course", { p_course_id: u("cB2") }, true], ["adminB", "sq_storage_can_manage_school", { p_school_id: u("sB") }, true],
    ["adminB", "sq_storage_can_manage_school", { p_school_id: u("sA") }, false], ["susp", "sq_storage_can_manage_school", { p_school_id: u("sA") }, false],
    ["own", "sq_chat_not_cleared", old, false], ["mx", "sq_chat_not_cleared", old, true], ["adminB", "sq_chat_not_cleared", old, true], [null, "sq_chat_not_cleared", old, "refused"],
    [null, "sq_storage_can_manage_school", { p_school_id: u("sA") }, "refused"],
  ]) {
    const got = await rpc(who, fn, args);
    if (want === "refused") { expect(got?.code === "42501" || got?.code === "PGRST202" || got?.message, `${fn} for a signed-out visitor: ${JSON.stringify(got)}`); continue; }
    expect(got === want, `${who} ${fn}(${JSON.stringify(args)}) = ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
});

await check("storage: the Zelle QR code families scan to pay is the owner's, or an admin's they allow; a tester's view replaces and deletes no file", async () => {
  const qr = `school-logos/${u("sB")}/zelle-qr-1.png`, logo = `school-logos/${u("sB")}/logo.png`, mine = `avatars/${u("adminB")}/avatar.png`;
  sql(`insert into storage.buckets (id, name, public) values ('school-assets', 'school-assets', true) on conflict do nothing; delete from storage.objects;
       insert into storage.objects (bucket_id, name) values ('school-assets', '${qr}'), ('school-assets', '${logo}'), ('school-assets', '${mine}'), ('school-assets', 'school-logos/${u("sB")}/own.png')`);
  placeIn("own", "sB", "admin"); placeIn("adminB", "sB", "admin");
  const as = (who, statement, session) => {
    const claims = JSON.stringify({ sub: u(who), role: "authenticated", ...(session ? { session_id: session } : {}) });
    try { return Number(sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '${claims}', true); with x as (${statement} returning 1) select 'n=' || count(*) from x; rollback;`).match(/n=(\d+)/)?.[1] ?? 0); }
    catch { try { sql("rollback"); } catch {} return 0; }
  };
  const add = (name) => `insert into storage.objects (bucket_id, name) values ('school-assets', '${name}')`;
  const replace = (name) => `update storage.objects set metadata = '{"replaced":true}' where name = '${name}'`;
  const del = (name) => `delete from storage.objects where name = '${name}'`;
  const move = (from, to) => `update storage.objects set name = '${to}' where name = '${from}'`;
  const fresh = `school-logos/${u("sB")}/zelle-qr-2.png`;
  const all = [add(fresh), replace(qr), del(qr), move(`school-logos/${u("sB")}/own.png`, fresh), move(qr, `school-logos/${u("sB")}/old.png`)];
  const got = (who, session) => all.map((q) => as(who, q, session)).join("");
  const seen = {};
  seen.owner = got("own");
  seen.admin = got("adminB");
  seen.adminLogo = [replace(logo), del(logo), add(`school-logos/${u("sB")}/new.png`)].map((q) => as("adminB", q)).join("");
  sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${u("sB")}', '${u("adminB")}', 'web_address')`);
  seen.otherPower = got("adminB");
  sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${u("sB")}', '${u("adminB")}', 'payouts')`);
  seen.allowed = got("adminB");
  sql(`delete from school_owner_power_grants`);
  sql(`update schools set owner_id = null where id = '${u("sB")}'`);
  seen.noOwner = got("adminB");
  sql(`update schools set owner_id = '${u("own")}' where id = '${u("sB")}'`);
  // Viewed by a tester, and by a platform admin.
  const T = "0b7f3a52-0000-4000-8000-000000000001", P = "0b7f3a52-0000-4000-8000-000000000002";
  sql(`insert into view_as_sessions (session_id, viewed_by, by_super_admin, user_id) values ('${T}', '${u("sB1")}', false, '${u("adminB")}'), ('${P}', '${u("sB1")}', true, '${u("adminB")}')`);
  const files = [replace(logo), del(logo), add(`school-logos/${u("sB")}/new.png`), replace(mine)];
  seen.tester = files.map((q) => as("adminB", q, T)).join("");
  seen.platform = files.map((q) => as("adminB", q, P)).join("");
  sql("delete from view_as_sessions");
  const want = { owner: "11111", admin: "00000", adminLogo: "111", otherPower: "00000", allowed: "11111", noOwner: "00000", tester: "0011", platform: "1111" };
  const bad = Object.keys(want).filter((k) => seen[k] !== want[k]);
  expect(!bad.length, "storage: " + bad.map((k) => `${k} ${seen[k]}, expected ${want[k]}`).join("; "));
});

await check("storage: a school's logo and Zelle QR code, and a course's files, can't be written by a suspended account, a closed school's admin, another school's people or another course's teacher", async () => {
  sql(`insert into storage.buckets (id, name, public) values ('school-assets', 'school-assets', true), ('course-resources', 'course-resources', true) on conflict do nothing;
       delete from storage.objects;
       insert into storage.objects (bucket_id, name) values
         ('school-assets', 'school-logos/${u("sA")}/logo.png'), ('school-assets', 'school-logos/${u("sA")}/zelle-qr-1.png'),
         ('school-assets', 'school-logos/${u("sB")}/logo.png'), ('school-assets', 'school-logos/${u("sS")}/logo.png'), ('school-assets', 'school-logos/${u("sZ")}/logo.png'),
         ('school-assets', 'avatars/${u("sB1")}/avatar.png'), ('school-assets', 'avatars/${u("adminB")}/avatar.png'),
         ('course-resources', 'courses/${u("cB1")}/lessons/a.pdf'), ('course-resources', 'courses/${u("cB2")}/lessons/b.pdf'), ('course-resources', 'courses/${u("cA1")}/lessons/c.pdf')`);
  const ins = (who, bucket, name) => asUser(who, `insert into storage.objects (bucket_id, name, owner) values ('${bucket}', '${name}', '${u(who)}')`).error;
  const upd = (who, bucket, name) => Number(asUser(who, `with x as (update storage.objects set metadata = '{"replaced":true}' where bucket_id = '${bucket}' and name = '${name}' returning 1) select count(*) from x`).rows.pop() ?? 0);
  const del = (who, bucket, name) => Number(asUser(who, `with x as (delete from storage.objects where bucket_id = '${bucket}' and name = '${name}' returning 1) select count(*) from x`).rows.pop() ?? 0);
  const list = (who) => asUser(who, `select bucket_id || '/' || name from storage.objects order by 1`).rows;
  const logo = (s) => `school-logos/${u(s)}/logo.png`;
  const hits = [];
  const may = (what, yes) => { if (!yes) hits.push("refused, but legitimate: " + what); };
  const mayNot = (what, no) => { if (!no) hits.push(what); };

  // Controls: the school's own admin, and the course's own teacher.
  may("Beta's admin uploads Beta's logo", ins("adminB", "school-assets", `school-logos/${u("sB")}/new.png`) === null);
  may("Beta's admin replaces Beta's logo", upd("adminB", "school-assets", logo("sB")) === 1);
  may("tB uploads to the course they teach", ins("tB", "course-resources", `courses/${u("cB1")}/lessons/new.pdf`) === null);
  // (Nobody can delete course files straight from storage: there is no read rule for that bucket,
  // and the web app never does. The delete checks below keep it that way.)
  may("a student uploads their own avatar", ins("sB1", "school-assets", `avatars/${u("sB1")}/new.png`) === null);
  // The suspended admin of Alpha (the API refuses every request of theirs).
  mayNot("the suspended admin replaces Alpha's Zelle QR code", upd("susp", "school-assets", `school-logos/${u("sA")}/zelle-qr-1.png`) === 0);
  mayNot("the suspended admin replaces Alpha's logo", upd("susp", "school-assets", logo("sA")) === 0);
  mayNot("the suspended admin uploads to Alpha's folder", ins("susp", "school-assets", `school-logos/${u("sA")}/x.png`) !== null);
  mayNot("the suspended admin deletes Alpha's logo", del("susp", "school-assets", logo("sA")) === 0);
  mayNot("the suspended admin deletes Alpha's course file", del("susp", "course-resources", `courses/${u("cA1")}/lessons/c.pdf`) === 0);
  // Suspended by the school over a payment: closed as a student or parent, their work goes on (roles-decisions.sql).
  sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("adminB")}', '${u("sB")}'), ('${u("tB")}', '${u("sB")}')`);
  may("Beta's admin, suspended by Beta as a parent, replaces its logo", upd("adminB", "school-assets", logo("sB")) === 1);
  may("tB, suspended by Beta as a student, uploads to the course they teach", ins("tB", "course-resources", `courses/${u("cB1")}/lessons/x.pdf`) === null);
  sql(`update profiles set role = 'student' where id in ('${u("adminB")}', '${u("tB")}')`);
  mayNot("...using their student profile, replaces its logo", upd("adminB", "school-assets", logo("sB")) === 0);
  mayNot("...or uploads to its folder", ins("adminB", "school-assets", `school-logos/${u("sB")}/x.png`) !== null);
  mayNot("...or deletes its logo", del("adminB", "school-assets", logo("sB")) === 0);
  mayNot("tB, using their student profile, uploads to the course they teach", ins("tB", "course-resources", `courses/${u("cB1")}/lessons/y.pdf`) !== null);
  sql(`update profiles set role = case when id = '${u("adminB")}' then 'admin' else 'teacher' end where id in ('${u("adminB")}', '${u("tB")}')`);
  sql(`delete from school_member_suspensions where school_id = '${u("sB")}'`);
  may("Beta's admin, no longer suspended, replaces its logo", upd("adminB", "school-assets", logo("sB")) === 1);
  // The admin of a suspended school (Sigma) and of a deleted one (Zeta).
  placeIn("own", "sS", "admin");
  mayNot("the admin of suspended Sigma replaces its logo", upd("own", "school-assets", logo("sS")) === 0);
  placeIn("own", "sZ", "admin");
  mayNot("the admin of deleted Zeta replaces its logo", upd("own", "school-assets", logo("sZ")) === 0);
  placeIn("own", "sB", "admin");
  // Another school's people, also those who belong to both.
  mayNot("Beta's admin replaces Alpha's logo", upd("adminB", "school-assets", logo("sA")) === 0);
  mayNot("Beta's admin uploads to Alpha's folder", ins("adminB", "school-assets", `school-logos/${u("sA")}/x.png`) !== null);
  placeIn("mx", "sB", "teacher");
  mayNot("Alpha's admin, working at Beta as a teacher, replaces Alpha's logo", upd("mx", "school-assets", logo("sA")) === 0);
  mayNot("...or Beta's logo", upd("mx", "school-assets", logo("sB")) === 0);
  mayNot("...or deletes an Alpha course file", del("mx", "course-resources", `courses/${u("cA1")}/lessons/c.pdf`) === 0);
  may("...and uploads to the Beta course they teach", ins("mx", "course-resources", `courses/${u("cB2")}/lessons/new.pdf`) === null);
  // Another course's teacher in the same school; a student; a parent; no school.
  mayNot("tB deletes the file of a course they don't teach", del("tB", "course-resources", `courses/${u("cB2")}/lessons/b.pdf`) === 0);
  mayNot("tB uploads to a course they don't teach", ins("tB", "course-resources", `courses/${u("cB2")}/lessons/x.pdf`) !== null);
  for (const who of ["sB1", "pB", "sx", "orph", "sup"]) {
    mayNot(`${who} uploads to Beta's folder`, ins(who, "school-assets", `school-logos/${u("sB")}/x.png`) !== null);
    mayNot(`${who} deletes a Beta course file`, del(who, "course-resources", `courses/${u("cB1")}/lessons/a.pdf`) === 0);
  }
  mayNot("a student replaces someone else's avatar", upd("sB1", "school-assets", `avatars/${u("adminB")}/avatar.png`) === 0);
  // Listing: own avatar folder, and an admin's own school folder; not every school's and account's id.
  const seenByStudent = list("sB1");
  mayNot("a student lists other people's and schools' files: " + seenByStudent.filter((n) => !n.includes(u("sB1"))).slice(0, 3).join(", "), seenByStudent.every((n) => n.includes(u("sB1"))));
  const seenByAdmin = list("adminB");
  mayNot("Beta's admin lists other schools' files: " + seenByAdmin.filter((n) => !n.includes(u("sB")) && !n.includes(u("adminB"))).slice(0, 3).join(", "), seenByAdmin.every((n) => n.includes(u("sB")) || n.includes(u("adminB"))));
  may("Beta's admin lists Beta's own folder", seenByAdmin.some((n) => n.includes(`school-logos/${u("sB")}/`)));
  expect(!hits.length, "storage:\n   " + hits.join("\n   "));
});

await check("realtime: typing in a conversation can be sent and heard only by its members working in that school; the publication carries only tables with row rules", async () => {
  const typing = (who, channel, verb) => asUser(who, `select set_config('realtime.topic', 'typing:${u(channel)}', true); ${verb === "send"
    ? `insert into realtime.messages (topic, extension, payload, event, private) values ('typing:${u(channel)}', 'broadcast', '{}', 'typing', true)`
    : `select count(*) from realtime.messages where topic = 'typing:${u(channel)}'`}`);
  sql(`delete from realtime.messages; insert into realtime.messages (topic, extension, payload, event, private) values ('typing:${u("chGrp_sA")}', 'broadcast', '{"who":"adminA"}', 'typing', true), ('typing:${u("chGrp_sB")}', 'broadcast', '{}', 'typing', true)`);
  const hits = [];
  const heard = (who, ch) => Number(typing(who, ch, "hear").rows.pop() ?? 0) > 0;
  const sent = (who, ch) => typing(who, ch, "send").error === null;
  // own is a member of both staff groups and is working at Alpha.
  if (!heard("own", "chGrp_sA") || !sent("own", "chGrp_sA")) hits.push("a member working in the school can't use typing (control)");
  for (const [who, ch, why] of [
    ["own", "chGrp_sB", "a member of Beta's group working at Alpha"], ["ex", "chGrp_sA", "someone who left Alpha (old member row)"], ["susp", "chGrp_sA", "the suspended account"],
    ["adminB", "chGrp_sA", "another school's admin"], ["sA1", "chGrp_sA", "a student who isn't in the group"], ["orph", "chGrp_sA", "an account with no school"],
  ]) {
    if (heard(who, ch)) hits.push(`${why} hears typing in ${ch}`);
    if (sent(who, ch)) hits.push(`${why} sends typing to ${ch}`);
  }
  // A topic that isn't a typing channel is closed to everyone.
  if (asUser("own", `select set_config('realtime.topic', 'presence:school', true); insert into realtime.messages (topic, extension, payload, event, private) values ('presence:school', 'presence', '{}', 'x', true)`).error === null) hits.push("a non-typing topic accepts a message");
  // Realtime streams table changes through each table's own row rules: every published table must have them, with no blanket policy.
  const published = one(`select coalesce(string_agg(tablename, ','), '') from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'`).split(",").filter(Boolean);
  for (const t of published) {
    const rls = one(`select relrowsecurity from pg_class where oid = 'public.${t}'::regclass`);
    const blanket = one(`select count(*) from pg_policies where schemaname = 'public' and tablename = '${t}' and (qual = 'true' or qual is null) and cmd in ('SELECT', 'ALL')`);
    if (rls !== "t" || blanket !== "0") hits.push(`published table ${t}: row security ${rls}, blanket policies ${blanket}`);
  }
  expect(!hits.length, "realtime:\n   " + hits.join("\n   "));
});

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
