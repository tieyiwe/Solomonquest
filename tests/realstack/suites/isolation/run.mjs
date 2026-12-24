// Isolation suite (deep sweep of 2026-12-22): one person, several schools,
// robustly separate. Nothing of school A may show in school B, or be changed
// from B. Goes deeper than suites/multi-owner:
//
//   - the scanner reads a response for another school's content markers AND
//     its ids, people (names inside longer text, bios, phones, e-mails, old
//     IDs), member numbers and school names;
//   - more people: a student here / staff there, a parent whose only child is
//     in another school, someone who left a school, a suspended account, an
//     account with no school, the supervisor, and a super admin inside "View
//     school (read only)";
//   - every table is compared before/after every write (not a chosen list).
//   node suites/isolation/run.mjs [filter]
import { ctx, call, check, expect, ok, show, sql, A, emails, mod, u, one, notes, note, routes, letterOf, switchTo, placeIn, raw, scan, loadMemberNumbers, snapHash, snapRows, diffRows, judgeRow, SCHOOL_OF, SCHOOL_NAMES, MEMBERS, NO_SCHOOL, PEOPLE, CHILDREN, memberOf, emailOf } from "./lib.mjs";
import { LETTERS, idsOf, fillPath, probeQuery, probeBody, world } from "./world.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { tokenFor, translatePath, toDb } from "../../harness.mjs";
import { HERE } from "./lib.mjs";
import { gw } from "../../gateway.mjs";

// ── 1. GET sweep ─────────────────────────────────────────────────────────────
// By design, reviewed one by one below instead of in the sweep:
//   /me/schools*        the switcher lists every school the person belongs to
//   /notifications      per account: a grade at Alpha still reaches its owner
//                       working at Beta, named Alpha and linked to it
const GET_SKIP = /^\/(me\/schools|notifications)/;
const GET_ROUTES = routes.filter((l) => l.startsWith("GET ")).map((l) => l.slice(4)).filter((r) => !GET_SKIP.test(r));
const EXTRA_GETS = [
  "/search?q=QX", "/search?q=Zq", "/search?q=USID", "/search?q=x.test", "/search?q=Alpha", "/search?q=Beta", "/users/search?query=Zq", "/users/search?query=x.test",
  "/users/search?q=Zq", "/forum/mentionable-users?q=Zq", "/courses?programId=progA", "/courses?programId=progB", "/users?role=student", "/users?role=teacher", "/users?role=parent",
  "/users?role=admin", "/users?role=staff", "/users?search=Zq", "/chat/users?q=Zq", "/chat/users", "/messages/recipients", "/messages/recipients?q=Zq",
];
/** [reader, school working in (null: none), view-session school] */
const POSITIONS = [
  ["own", "sB"], ["own", "sA"], ["mx", "sA"], ["mx", "sB"], ["sx", "sA"], ["sx", "sB"], ["ss", "sA"], ["ss", "sC"], ["ps", "sA"], ["ps", "sB"],
  ["px", "sA"], ["pw", "sA"], ["pw", "sB"], ["sw", "sA"], ["sw", "sB"], ["tw", "sB"], ["tw", "sC"], ["ex", "sB"],
  ["adminB", "sB"], ["tB", "sB"], ["sB1", "sB"], ["pB", "sB"],
  ["orph", null], ["sup", null], ["susp", null], ["root", "sA", "view"],
];
for (const [reader, school, mode] of POSITIONS) {
  const role = school && !mode ? MEMBERS[reader].find(([s]) => s === school)[1] : mode ?? (NO_SCHOOL[reader] ?? "suspended");
  await check(`GET sweep as ${reader} ${school ? "working in " + SCHOOL_NAMES[school] : "(no school)"} (${role}): no route shows another school's content, ids, people or numbers`, async () => {
    let headers = {};
    if (mode === "view") {
      const v = await call("POST", `/super-admin/schools/${school}/view`, reader, {});
      expect(v.status === 201, "view session " + show(v));
      headers = { "X-View-Session": v.json.token };
    } else if (school) await switchTo(reader, school);
    loadMemberNumbers();
    const others = LETTERS.filter((L) => `s${L}` !== school);
    const allow = { allowPeople: CHILDREN[reader] ?? [] };
    const hard = [];
    let calls = 0, okCalls = 0;
    const probe = async (p) => {
      calls++;
      const r = await raw("GET", p, reader, undefined, headers);
      if (r.status >= 500) note(`5xx GET ${p} as ${reader}@${school}: ${r.status} ${r.text.slice(0, 100)}`);
      // A refusal must not describe what it refuses (a name, a title, a count of another school's thing); the id sent may be echoed.
      if (r.status >= 400) { for (const h of scan(r.text, reader, school, allow)) if (!/^id /.test(h)) hard.push(`${p.split("?")[0]} refused (${r.status}) but says ${h}`); return; }
      if (r.status >= 300) return;
      okCalls++;
      // Platform staff read schools through the console, by permission (the
      // supervisor's default one implies schools.view): suites/rc sweeps that.
      if (reader === "sup" && /^\/super-admin\/schools(\/|\?|$)/.test(p)) return;
      const found = reader === "susp" ? ["answered a suspended account"] : scan(r.text, reader, school, allow);
      if (!found.length) return;
      // What the same request shows a signed-out visitor is public, not a leak.
      const anon = await raw("GET", p, null);
      if (reader === "susp") { if (anon.status >= 300) hard.push(`${p.split("?")[0]} -> answered ${r.status} to a suspended account`); return; }
      const pub = anon.status < 300 ? new Set(scan(anon.text, reader, school, allow)) : new Set();
      for (const h of found) if (!pub.has(h)) hard.push(`${p.split("?")[0]} -> ${h}`);
    };
    for (const route of GET_ROUTES) {
      if (!route.includes(":")) await probe(route);
      for (const L of others) {
        const V = idsOf(L, reader);
        const p = fillPath(route, V);
        if (route.includes(":")) await probe(p);
        await probe(p + (p.includes("?") ? "&" : "?") + probeQuery(V));
      }
    }
    for (const p of EXTRA_GETS) await probe(p);
    console.log(`GET sweep ${reader}@${school}${mode ? " " + mode : ""}: ${calls} calls, ${okCalls} answered 2xx`);
    const uniq = [...new Set(hard)];
    expect(!uniq.length, `${reader}@${school} saw:\n   ` + uniq.join("\n   "));
  });
}

// ── 2. Differential: a school's pages don't depend on another school's data ──
// The same person, in the same school, asks every GET route twice: once with
// every school full of content, once with the OTHER schools emptied (their
// people, memberships and parent links stay). Any difference (a count, a
// badge, a flag, a row) is something of another school showing here.
const DIFF_SKIP = /^\/(me\/schools|notifications|auth\/me$|healthz|$)/;
const DIFF_ROUTES = GET_ROUTES.filter((r) => !DIFF_SKIP.test(r));
const normalize = (text) => text
  .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, "<ts>")
  .replace(/\b(?:[TS]-)?[A-Z]{2}-\d{8}\b/g, "<member-no>")
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
  .replace(/"(lastSeen|last_seen|onlineAt|online_at|expiresAt|generatedAt|now|serverTime|memoCode|memoToken)":"[^"]*"/g, '"$1":"<t>"');
/** Order doesn't count (rows seeded in one transaction share a timestamp): arrays and CSV lines are compared as sets. */
function canonical(text) {
  const t = normalize(text);
  try {
    const sortDeep = (v) => Array.isArray(v) ? v.map(sortDeep).map((x) => JSON.stringify(x)).sort() : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sortDeep(x)])) : v;
    return JSON.stringify(sortDeep(JSON.parse(t)));
  } catch { return t.split("\n").sort().join("\n"); }
}
for (const [reader, school] of [["own", "sB"], ["mx", "sA"], ["mx", "sB"], ["sx", "sA"], ["sx", "sB"], ["sw", "sA"], ["sw", "sB"], ["pw", "sA"], ["pw", "sB"], ["ps", "sA"], ["ps", "sB"], ["tw", "sB"], ["px", "sA"], ["adminB", "sB"], ["ex", "sB"]]) {
  await check(`differential as ${reader} working in ${SCHOOL_NAMES[school]}: every page answers the same whether or not the other schools hold anything`, async () => {
    const L = letterOf(school);
    const V = idsOf(L, reader);
    const paths = [];
    for (const route of DIFF_ROUTES) {
      const p = fillPath(route, V);
      paths.push(p);
      if (route.includes(":")) paths.push(p + "?" + probeQuery(V));
    }
    paths.push("/users?role=student", "/users?role=teacher", "/users?role=parent", "/search?q=QX", "/search?q=Zq", "/users/search?query=Zq");
    const pass = async () => {
      await switchTo(reader, school);
      const out = new Map();
      for (const p of paths) {
        const r = await call("GET", p, reader);
        out.set(p, r.status < 300 ? canonical(r.text) : `status ${r.status}`);
      }
      return out;
    };
    const full = await pass();
    world.only = school;
    let alone;
    try { ctx.seed(); alone = await pass(); } finally { world.only = null; }
    const diffs = [];
    for (const p of paths) {
      const a = full.get(p), b = alone.get(p);
      if (a === b) continue;
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      diffs.push(`${p.split("?")[0]}${p.includes("?") ? "?…" : ""}\n      with the other schools: …${a.slice(Math.max(0, i - 60), i + 100)}\n      without them:           …${b.slice(Math.max(0, i - 60), i + 100)}`);
    }
    console.log(`differential ${reader}@${school}: ${paths.length} pages compared, ${[...full.values()].filter((x) => !x.startsWith("status ")).length} answered 2xx`);
    expect(!diffs.length, `${reader}@${school}: ${diffs.length} page(s) depend on another school's data:\n   ` + diffs.join("\n   "));
  });
}

// ── 3. One check per finding of the 2026-12-22 sweep ────────────────────────
await check("activity log: what an admin of Alpha does there never shows in Beta's log while they work at Beta, and stays in Alpha's", async () => {
  // mx administers Alpha and teaches at Beta.
  ok(await call("POST", "/invitations", "mx", { email: "audit-alpha@x.test", role: "teacher" }), "mx invites at Alpha", 201);
  ok(await call("PATCH", "/users/sA2/role", "mx", { role: "staff" }), "mx changes a role at Alpha");
  await ctx.settle(300);
  await switchTo("mx", "sB");
  const b = await raw("GET", "/activity-log?limit=500", "adminB");
  expect(b.status === 200, "Beta's log " + b.status);
  const leaked = scan(b.text, "adminB", "sB");
  expect(!/audit-alpha@x\.test/.test(b.text) && !leaked.length, "Beta's log shows Alpha's actions: " + [...leaked, (b.text.match(/audit-alpha@x\.test/) ?? [])[0]].filter(Boolean).join(", "));
  const a = ok(await call("GET", "/activity-log?limit=500", "adminA"), "Alpha's log");
  const mine = a.entries.filter((e) => e.performedBy === "mx").map((e) => e.action).sort();
  expect(mine.includes("invitation.sent") && mine.includes("user.role_changed"), "Alpha's own rows are gone while its admin works elsewhere: " + JSON.stringify(mine));
  expect(a.entries.filter((e) => e.performedBy === "mx").every((e) => e.performerRole === "admin"), "performer's role is the one they have at Alpha");
  const actions = ok(await call("GET", "/activity-log/actions", "adminB"), "Beta's actions");
  expect(!actions.includes("invitation.sent") && !actions.includes("user.school_switched"), "Beta's action list: " + JSON.stringify(actions));
  // Sign-ins are recorded for the school the person signs in to.
  ok(await call("POST", "/activity-log", "mx", { action: "login" }), "mx signs in (working at Beta)", 201);
  const b2 = ok(await call("GET", "/activity-log?action=login", "adminB"), "Beta's sign-ins");
  const a2 = ok(await call("GET", "/activity-log?action=login", "adminA"), "Alpha's sign-ins");
  expect(b2.entries.some((e) => e.performedBy === "mx") && !a2.entries.some((e) => e.performedBy === "mx"), "the sign-in belongs to Beta's log");
});

await check("\"my\" lists of someone who studies in two schools: certificates, course progress and transcript share codes are the active school's only", async () => {
  await switchTo("sw", "sB");
  const certs = ok(await call("GET", "/certificates/mine", "sw"), "certificates");
  expect(certs.length === 1 && certs[0].id === "cert_sw_sB", "certificates: " + JSON.stringify(certs.map((c) => c.id)));
  expect((await call("GET", "/certificates/cert_sw_sA", "sw")).status === 404, "Alpha's certificate opens while working at Beta");
  ok(await call("GET", "/certificates/cert_sw_sB", "sw"), "Beta's certificate (control)");
  const progress = ok(await call("GET", "/progress/my", "sw"), "progress");
  expect(JSON.stringify(progress.map((p) => p.courseId)) === JSON.stringify(["cB1"]), "progress: " + JSON.stringify(progress.map((p) => p.courseId)));
  const shares = ok(await call("GET", "/transcripts/shares", "sw"), "shares").shares;
  expect(shares.length === 1 && shares[0].id === "share_sw_sB", "share codes: " + JSON.stringify(shares.map((x) => x.id)));
  const del = await call("DELETE", "/transcripts/shares/share_sw_sA", "sw");
  expect(del.status === 404 && one(`select revoked_at is null from transcript_shares where id = '${u("share_sw_sA")}'`) === "t", "Alpha's share code revoked from Beta: " + show(del));
  ok(await call("DELETE", "/transcripts/shares/share_sw_sB", "sw"), "Beta's own code (control)");
  // A parent whose only child studies at Beta, working at Alpha: the child's Beta certificate is Beta's.
  expect((await call("GET", "/certificates/cert_sB", "px")).status === 404, "a parent at Alpha opens the child's Beta certificate");
  ok(await call("GET", "/certificates/cert_sB", "pB"), "Beta's own parent (control)");
});

await check("receipts: a payer's own receipt opens in the school that issued it; from another of their schools the app is told where it is, and e-mailed receipt links open in that school", async () => {
  await switchTo("sw", "sB");
  const other = await raw("GET", "/tuition/receipts/le_sw_sA", "sw");
  expect(other.status === 404 && !/Alpha|QX_A_/.test(other.text), "Alpha's receipt opens while working at Beta: " + other.status + " " + other.text.slice(0, 160));
  const here = ok(await call("GET", "/tuition/receipts/le_sw_sB", "sw"), "Beta's own receipt (control)");
  expect(here.schoolName === "Beta", "issued by " + here.schoolName);
  for (const id of ["le_sw_sA", "cert_sw_sA"]) {
    const where = ok(await call("GET", `/me/schools/locate?id=${u(id)}`, "sw"), `locate ${id}`);
    expect(where.schoolId === "sA" && where.name === "Alpha", `${id} is located at ${JSON.stringify(where)}`);
  }
  // Someone else's receipt or certificate is located nowhere (their own schools only).
  for (const [who, id] of [["sw", "le_sC"], ["sB1", "le_sw_sA"], ["tB", "cert_sA"]]) expect((await call("GET", `/me/schools/locate?id=${u(id)}`, who)).status === 404, `${who} locates ${id}`);
  // The receipt e-mail (admin's "E-mail receipt") and the payment confirmation link to the receipt IN its school.
  emails.length = 0;
  ok(await call("POST", "/tuition/receipts/le_sw_sB/email", "adminB", { includeParents: false }), "Beta e-mails the receipt");
  ok(await call("POST", "/accounting/students/sw/ledger", "adminB", { kind: "payment", amountCents: 500, method: "cash", allowCredit: true }), "Beta records a payment", 201);
  await ctx.settle(700);
  const mails = emails.filter((e) => JSON.stringify(e.to).includes("sw@x.test"));
  expect(mails.length >= 2, "receipt e-mails to sw: " + mails.length);
  for (const m of mails) {
    const href = (String(m.html).match(/href="([^"]*\/receipts\/[^"]*)"/) ?? [])[1] ?? "";
    expect(href.includes(`school=${u("sB")}`), `"${m.subject}" links to ${href || "no receipt link"}`);
  }
});

await check("shared transcript: a code made at Beta shows Beta's records under Beta's name, never the student's Alpha courses", async () => {
  await switchTo("sw", "sB");
  const made = ok(await call("POST", "/transcripts/shares", "sw", { label: "for a job", expiresInDays: 7 }), "share code", 201);
  const code = made.code ?? made.share?.code;
  expect(typeof code === "string", "no code: " + JSON.stringify(made).slice(0, 200));
  const r = await raw("POST", "/transcripts/verify", null, { code });
  expect(r.status === 200, "verify " + r.status + " " + r.text.slice(0, 120));
  const t = JSON.parse(r.text);
  expect(t.school?.name === "Beta", "issued by " + t.school?.name);
  const titles = t.courses.map((c) => c.title);
  expect(titles.some((x) => /^QX_B_/.test(x)), "Beta's courses are there: " + JSON.stringify(titles));
  expect(!titles.some((x) => /^QX_A_/.test(x)), "Alpha's records under Beta's name: " + JSON.stringify(titles));
  const numberB = one(`select member_number from school_member_numbers where user_id = '${u("sw")}' and school_id = '${u("sB")}'`);
  expect(t.student?.studentId === numberB, "the number is Beta's: " + t.student?.studentId);
});

await check("teacher activity: Beta's ranking counts what a teacher of two schools did at Beta only, and lists its teachers working elsewhere", async () => {
  // tw teaches at Beta and Gamma (teaches cC2 at Gamma); mx teaches cB2 at Beta and is working at Alpha.
  const get = async () => ok(await call("GET", "/analytics/admin/teacher-activity", "adminB"), "teacher activity").teachers;
  const before = await get();
  expect(before.some((t) => t.teacherId === "mx"), "mx (working at Alpha) is missing from Beta's teachers: " + JSON.stringify(before.map((t) => t.teacherId)));
  const tw0 = before.find((t) => t.teacherId === "tw");
  expect(tw0, "tw listed");
  // tw is busy at Gamma: a forum reply, an uploaded resource and a chat message there.
  sql(`insert into forum_comments (topic_id, content, posted_by, author_id) values ('${u("ft_sC")}', 'gamma reply', '${u("tw")}', '${u("tw")}');
       insert into course_resources (course_id, title, resource_type, uploaded_by) values ('${u("cC2")}', 'gamma file', 'link', '${u("tw")}');
       insert into chat_messages (channel_id, sender_id, content) values ('${u("chGen_sC")}', '${u("tw")}', 'gamma chat')`);
  const tw1 = (await get()).find((t) => t.teacherId === "tw");
  for (const k of ["forumReplies", "resourcesUploaded", "chatMessages", "activityScore"]) expect(tw1[k] === tw0[k], `${k} at Beta moved with Gamma's activity: ${tw0[k]} -> ${tw1[k]}`);
  // ...and the same at Beta counts.
  sql(`insert into chat_messages (channel_id, sender_id, content) values ('${u("chGen_sB")}', '${u("tw")}', 'beta chat')`);
  const tw2 = (await get()).find((t) => t.teacherId === "tw");
  expect(tw2.chatMessages === tw0.chatMessages + 1, "Beta's own activity counts: " + tw2.chatMessages);
});

await check("people of a school by membership: members working in another of their schools still count, can be picked and block a deletion request", async () => {
  // sw (student at Beta and Alpha) and mx (teacher at Beta, admin at Alpha) are working at Alpha.
  await switchTo("sw", "sA");
  const stats = ok(await call("GET", "/analytics/admin", "adminB"), "analytics");
  expect(stats.teacher_performance.some((t) => t.teacher_id === "mx"), "mx missing from Beta's teacher performance: " + JSON.stringify(stats.teacher_performance.map((t) => t.teacher_id)));
  const opts = ok(await call("GET", "/parent-digest/options", "adminB"), "digest options");
  expect(opts.students.some((x) => x.id === "sw"), "sw missing from Beta's digest students: " + JSON.stringify(opts.students.map((x) => x.id)));
  const mention = ok(await call("GET", "/forum/mentionable-users?q=Zqsw", "adminB"), "mentionable");
  expect(mention.some((x) => x.id === "sw" && x.role === "student"), "sw can't be mentioned at Beta: " + JSON.stringify(mention));
  const mAdmin = ok(await call("GET", "/forum/mentionable-users?q=Zqmx", "adminB"), "mentionable mx");
  expect(mAdmin.some((x) => x.id === "mx" && x.role === "teacher"), "mx shows at Beta with the role they have at Alpha: " + JSON.stringify(mAdmin));
  const bulk = await call("POST", "/bulk/courses/update", "adminB", { ids: ["cB1"], teacherId: "mx" });
  expect(bulk.status < 300 && one(`select teacher_id from courses where id = '${u("cB1")}'`) === u("mx"), "a Beta teacher working at Alpha can't be given a Beta course: " + show(bulk));
  // Gamma: every student and teacher is working somewhere else right now.
  sql(`update profiles set school_id = '${u("sA")}', role = 'student' where id in ('${u("sC1")}', '${u("sC2")}');
       insert into school_memberships (user_id, school_id, role) values ('${u("sC1")}', '${u("sA")}', 'student'), ('${u("sC2")}', '${u("sA")}', 'student') on conflict do nothing;
       update profiles set school_id = '${u("sB")}' where id = '${u("tw")}';
       update profiles set school_id = '${u("sA")}', role = 'teacher' where id = '${u("tC")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("tC")}', '${u("sA")}', 'teacher') on conflict do nothing;
       update profiles set school_id = '${u("sA")}', role = 'student' where id = '${u("ss")}';
       delete from school_deletion_requests where school_id = '${u("sC")}'`);
  for (const p of ["sC1", "sC2", "tw", "tC", "ss"]) mod.invalidateCachedProfile(u(p));
  await switchTo("own", "sC");
  const del = await call("POST", "/schools/sC/request-deletion", "own", { reason: "closing", confirmSchoolName: "Gamma", confirm_name: "Gamma", schoolName: "Gamma" });
  expect(del.status === 400 && /student|teacher/i.test(del.json?.error ?? ""), "a school whose students and teachers work elsewhere can ask to be deleted: " + show(del));
  expect(one(`select count(*) from school_deletion_requests where school_id = '${u("sC")}'`) === "0", "a deletion request was filed");
});

await check("AI assistant: its actions follow the Role Permissions switches of the school the person works in (announcements, reminders, forum off for teachers)", async () => {
  // Beta turned announcements, reminders and the forum off for its teachers; the assistant stays on.
  for (const f of ["announcements", "reminders", "forum"]) ok(await call("PUT", "/permissions", "adminB", { school_id: "sB", role: "teacher", feature: f, enabled: false }), `Beta turns ${f} off for teachers`);
  const control = await call("POST", "/announcements", "tB", { title: "QX_B_direct", content: "x", courseId: "cB1", course_id: "cB1" });
  expect(control.status === 403 && control.json?.code === "feature_off", "control: the page route is off: " + show(control));
  const soon = new Date(Date.now() + 86400000).toISOString();
  for (const [tool, input, table, col] of [
    ["create_announcement", { title: "QX_B_via_ai", content: "x", course_id: "cB1" }, "announcements", "title"],
    ["create_reminder", { message: "QX_B_via_ai", target_role: "student", send_at: soon, course_id: "cB1" }, "reminders", "message"],
    ["post_forum_note", { title: "QX_B_via_ai", content: "x" }, "forum_topics", "title"],
  ]) {
    const r = await call("POST", "/agent/execute-action", "tB", { tool, input });
    expect(r.status === 403 && r.json?.code === "feature_off", `${tool} through the assistant: ${show(r)}`);
    expect(one(`select count(*) from ${table} where ${col} = 'QX_B_via_ai'`) === "0", `${tool} was carried out`);
  }
  // Gamma left them on: tw, who teaches at both, may at Gamma (the school they work in decides).
  await switchTo("tw", "sC");
  const g = await call("POST", "/agent/execute-action", "tw", { tool: "create_announcement", input: { title: "QX_C_via_ai", content: "x", course_id: "cC2" } });
  expect(g.status < 300 && one(`select school_id from announcements where title = 'QX_C_via_ai'`) === u("sC"), "Gamma's teacher through the assistant: " + show(g));
  // ...and never into the other school's course from here.
  const x = await call("POST", "/agent/execute-action", "tw", { tool: "create_announcement", input: { title: "QX_cross_via_ai", content: "x", course_id: "cB1" } });
  expect(x.status >= 400 && one(`select count(*) from announcements where title = 'QX_cross_via_ai'`) === "0", "an announcement into Beta's course from Gamma: " + show(x));
  // Admins have no switches.
  const a = await call("POST", "/agent/execute-action", "adminB", { tool: "create_announcement", input: { title: "QX_B_admin_ai", content: "x" } });
  expect(a.status < 300, "Beta's admin through the assistant: " + show(a));
});

// The app runs as several instances (autoscale), each with its own 30-second
// profile cache. Instance 2 below is a second copy of the app in this process.
const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(HERE, "../../out/app.mjs")).href + "?instance=2");
const server2 = mod2.app.listen(0);
const base2 = `http://127.0.0.1:${server2.address().port}/api`;
async function on2(method, p, who, body, headers = {}) {
  const h = { "X-Forwarded-For": "10.7.0.9", Authorization: `Bearer ${tokenFor(who)}`, ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  const r = await fetch(base2 + translatePath(p), { method, headers: h, body: body !== undefined ? JSON.stringify(toDb(body)) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  await new Promise((res) => setTimeout(res, 60));
  return { status: r.status, text, json };
}

/** `change()` goes through while the answer to `read()`'s query `match` is on its way back from the database. */
async function during(match, read, change) {
  let release;
  const caught = new Promise((res, rej) => {
    gw.holdRest = { match, until: new Promise((r) => { release = r; }), caught: res };
    setTimeout(() => { gw.holdRest = null; rej(new Error("no such query: " + match)); }, 8000).unref();
  });
  const reading = read();
  try { await caught; } finally { gw.holdRest = null; }
  try { return await change(); } finally { release(); await reading; }
}
await check("the active school the server remembers: a request that was reading the profile while the person switched can't put the previous school back, on this instance or another", async () => {
  await switchTo("own", "sA");
  // The page's presence ping has read "Alpha" and its answer is still on the way when the switch to Beta goes through.
  const switched = await during(/\/profiles\?select=role(,|%2C)school_id/,
    () => call("PUT", "/users/me/online", "own", { page: "/dashboard/admin" }),
    () => call("POST", "/me/active-school", "own", { schoolId: u("sB") }));
  expect(switched.status === 200, "the switch: " + switched.status);
  const mine = await call("GET", "/me/schools", "own");
  const active = mine.json.schools.filter((x) => x.active).map((x) => x.name).join();
  expect(active === "Beta", `switched to Beta, but "Your schools" says ${active} is the active one (tapping it does nothing)`);
  // Another instance that served Beta a moment ago, asked after a switch made here.
  expect((await on2("GET", "/courses", "own")).status === 200, "instance 2 serves Beta");
  await switchTo("own", "sC");
  const there = await on2("GET", "/me/schools", "own");
  expect(there.json.schools.filter((x) => x.active).map((x) => x.name).join() === "Gamma", "instance 2's list still says " + JSON.stringify(there.json.schools.map((x) => [x.name, x.active])));
});

await check("switched off means off: a request reading the switches, the school's features or an assist session while one is turned off or ended can't bring the old answer back", async () => {
  await switchTo("tB", "sB");
  const flip = (enabled) => call("PUT", "/permissions", "adminB", { school_id: "sB", role: "teacher", feature: "forum", enabled });
  ok(await flip(true), "on");
  ok(await call("GET", "/forum/topics", "tB"), "the forum works");
  ok(await flip(true), "forgotten");
  ok(await during(/\/role_permissions\?select=role/, () => call("GET", "/forum/topics", "tB"), () => flip(false)), "off");
  const f = await call("GET", "/forum/topics", "tB");
  expect(f.status === 403 && f.json.code === "feature_off", `the school's switch is off, a teacher still gets ${f.status}`);
  ok(await flip(true), "on again");
  const flag = (on) => call("PATCH", "/super-admin/schools/sB/features", "root", { enabled_features: { forum: on } });
  ok(await flag(true), "platform: on");
  ok(await during(/\/schools\?select=enabled_features&/, () => call("GET", "/forum/topics", "tB"), () => flag(false)), "platform: off");
  const p = await call("GET", "/forum/topics", "tB");
  expect(p.status === 403, `the platform turned it off, a teacher still gets ${p.status}`);
  ok(await flag(true), "platform: on again");
  const a = ok(await call("POST", "/super-admin/schools/sB/assist", "root", {}), "assist");
  const AS = { "X-Assist-Session": a.token };
  ok(await during(/\/platform_view_sessions\?select=/, () => call("GET", "/courses", "root", undefined, AS), () => call("POST", "/super-admin/view/end", "root", {}, AS)), "exit");
  const x = await call("GET", "/courses", "root", undefined, AS);
  expect(x.status >= 400, `the session ended, its token still gets ${x.status}`);
});

await check("two instances: after a switch made through one, a write through the other lands in the new school, and the tab's own school is believed over a stale cache", async () => {
  // Instance 2 has just served the owner at Alpha (and cached it); the switch to Beta goes through instance 1.
  expect((await on2("GET", "/courses", "own")).text.includes("QX_A_course1"), "instance 2 serves Alpha first");
  await switchTo("own", "sB");
  const w = await on2("POST", "/announcements", "own", { title: "QX_after_switch", content: "x" });
  expect(w.status === 201, "the write: " + w.status + " " + w.text.slice(0, 120));
  expect(one(`select school_id from announcements where title = 'QX_after_switch'`) === u("sB"), "an announcement written right after switching to Beta landed in Alpha");
  // The tab, now showing Beta, says so: instance 2 answers with Beta's data instead of "you switched" (or Alpha's).
  for (const id of ["own"]) mod2.invalidateCachedProfile(u(id));
  expect((await on2("GET", "/courses", "own")).status === 200, "warm instance 2 again");
  await switchTo("own", "sC");
  const g = await on2("GET", "/courses", "own", undefined, { "X-SQ-School": u("sC") });
  expect(g.status === 200 && /QX_C_course1/.test(g.text) && !/QX_B_/.test(g.text), "the tab showing Gamma is told " + g.status + " " + g.text.slice(0, 140));
  // A tab still showing Beta is refused, as before.
  const stale = await on2("POST", "/announcements", "own", { title: "QX_stale_tab", content: "x" }, { "X-SQ-School": u("sB") });
  expect(stale.status === 409 && one(`select count(*) from announcements where title = 'QX_stale_tab'`) === "0", "a stale tab's write: " + stale.status);
});

await check("two instances: someone removed from a school, or suspended, through one instance can't change anything through the other", async () => {
  // tB and adminA have just been served by instance 2.
  expect((await on2("GET", "/courses", "tB")).status === 200 && (await on2("GET", "/courses", "adminA")).status === 200, "instance 2 knows both");
  ok(await call("DELETE", "/users/tB", "adminB", { confirm: true }), "Beta removes tB (instance 1)");
  const w = await on2("POST", "/announcements", "tB", { title: "QX_removed_teacher", content: "x", courseId: "cB1", course_id: "cB1" });
  expect(w.status >= 400 && one(`select count(*) from announcements where title = 'QX_removed_teacher'`) === "0", "a removed teacher still posted through instance 2: " + w.status);
  const p = await on2("PATCH", "/courses/cB1", "tB", { title: "QX_removed_rename" });
  expect(p.status >= 400 && one(`select title from courses where id = '${u("cB1")}'`) === "QX_B_course1", "a removed teacher renamed their old course: " + p.status);
  ok(await call("PATCH", "/super-admin/users/adminA/suspend", "root", { suspended: true, is_suspended: true, suspend: true }), "the super admin suspends adminA (instance 1)");
  expect(one(`select is_suspended from profiles where id = '${u("adminA")}'`) === "t", "suspended");
  const s = await on2("POST", "/announcements", "adminA", { title: "QX_suspended_admin", content: "x" });
  expect(s.status === 403 && one(`select count(*) from announcements where title = 'QX_suspended_admin'`) === "0", "a suspended admin still posted through instance 2: " + s.status);
});
server2.close();

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
