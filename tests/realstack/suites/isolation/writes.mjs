// Isolation suite, writes: every write route, as each person in each of their
// schools, with every table compared before and after.
//
//   - cross sweep: the OTHER schools' ids in the path and the body. Nothing
//     outside the school the person is working in may change, nobody outside
//     it is e-mailed, and the answer shows nothing of another school.
//   - home sweep: the school's OWN ids (what the page really sends). The
//     action may change this school only: a person of two schools keeps
//     everything they have in the other one (enrolments, chat, grades,
//     money), and e-mails go to this school's people, under its name.
//   - bodies: BODIES below holds what each route really accepts, so a route
//     isn't "refused" for a malformed body before its access check runs. The
//     home sweep as an admin counts the routes that accepted the body.
//   node suites/isolation/writes.mjs [filter]
import { ctx, call, check, expect, show, sql, A, emails, u, one, notes, note, routes, letterOf, switchTo, raw, scan, loadMemberNumbers, changeMark, snapHash, snapRows, diffRows, judgeRow, SCHOOL_NAMES, MEMBERS, PEOPLE, CHILDREN, memberOf, emailOf } from "./lib.mjs";
import { LETTERS, idsOf, fillPath, probeBody } from "./world.mjs";
import { BODIES } from "./bodies.mjs";

// Not sweepable generically (each has its own suite or check):
//   applying / enrolling is how anyone asks to join another school (join, standalone), and the
//   waiting list is a form for any visitor (waitlist),
//   switching school, webhooks and cron (public, money), account-level settings.
//   POST /tuition-payments and POST /zelle/reports/:id/cancel belong to the payer's side of
//   admissions: a charge is started (and a payer's own pending Zelle report withdrawn) for the
//   school of the plan or report, from that school's apply page, whichever school the person is
//   working in. The answers hold only the payer's own charge there (suites/standalone, money).
const WRITE_SKIP = /^(POST \/tuition-payments$|POST \/zelle\/reports\/:id\/cancel$|POST \/applications$|POST \/standalone-enrollments$|POST \/schools\/:id\/waitlist$|POST \/me\/active-school|POST \/internal\/|POST \/stripe\/webhook|POST \/schools\/create|POST \/school-requests|POST \/agent\/|POST \/convert\/|POST \/chat\/translate|POST \/activity-log|PUT \/users\/me\/|POST \/users\/me\/|POST \/guest-applications|POST \/transcripts\/verify|POST \/invitations\/accept|POST \/admissions\/apply|POST \/applications\/start|POST \/apply|POST \/me\/email-verification|POST \/super-admin\/view\/end)/;
const WRITE_ROUTES = routes.filter((l) => !l.startsWith("GET ") && !WRITE_SKIP.test(l));
const aliasByEmail = Object.fromEntries(PEOPLE.map((p) => [emailOf(p), p]));
const bodyFor = (line, V) => ({ ...probeBody(V), ...(BODIES[line]?.(V) ?? {}) });

/** A member of the school, or (by design, suites/notifications) a parent of one of its students. */
const connected = (who, school) => who === "root" || who === "sup" || (!!school && (memberOf(who, school) || (CHILDREN[who] ?? []).some((c) => memberOf(c, school))));

/** What the e-mails sent since `from` give away to people outside `school`. */
function judgeEmails(from, reader, school) {
  const out = [];
  for (const e of emails.slice(from)) {
    const text = `${e.subject ?? ""} ${e.html ?? ""} ${e.text ?? ""}`;
    for (const to of JSON.stringify(e.to ?? "").toLowerCase().match(/[a-z0-9.-]+@x\.test/g) ?? []) {
      const who = aliasByEmail[to];
      if (!who || who === reader || connected(who, school)) continue;
      out.push(`e-mailed ${to} (outside ${school}): ${String(e.subject ?? "").slice(0, 80)}`);
    }
    for (const h of scan(text, reader, school, { allowPeople: PEOPLE.filter((x) => connected(x, school)) })) if (!/^(id |id of|e-mail of)/.test(h)) out.push(`e-mail "${String(e.subject ?? "").slice(0, 60)}" carries ${h}`);
  }
  return out;
}

// ── 1. Cross sweep ───────────────────────────────────────────────────────────
const CROSS = [
  ["own", "sB"], ["mx", "sA"], ["mx", "sB"], ["sx", "sA"], ["sx", "sB"], ["ps", "sA"], ["ps", "sB"], ["px", "sA"], ["pw", "sB"], ["sw", "sA"], ["sw", "sB"],
  ["tw", "sB"], ["ex", "sB"], ["adminB", "sB"], ["orph", null], ["sup", null], ["susp", null],
];
for (const [reader, school] of CROSS) {
  await check(`cross write sweep as ${reader} ${school ? "working in " + SCHOOL_NAMES[school] : "(no school)"}: no write route changes, e-mails or shows anything of another school`, async () => {
    if (school) await switchTo(reader, school);
    loadMemberNumbers();
    const others = LETTERS.filter((L) => `s${L}` !== school);
    const hits = [];
    const logFrom = Number(sql("select coalesce(max(id), 0) from school_change_log").trim());
    let base = snapHash(), rows = snapRows(), mark = changeMark(), calls = 0, okCalls = 0;
    for (const line of WRITE_ROUTES) {
      const [method, route] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      for (const L of others) {
        const V = idsOf(L, reader, { openWork: true });
        const p = fillPath(route, V);
        calls++;
        const mailed = emails.length;
        const r = await raw(method, p, reader, bodyFor(line, V));
        if (reader === "sup" && /toggle-active$/.test(route) && r.status < 300) { okCalls++; await ctx.quiet(150); mark = changeMark(); base = snapHash(); rows = snapRows(); continue; }
        if (r.status < 300) { okCalls++; await ctx.quiet(/digest|remind|bulk|import/.test(route) ? 900 : 150); } else await ctx.settle(20);
        if (r.status >= 500 && !/checkout|stripe/.test(p)) note(`5xx ${method} ${p} as ${reader}@${school}: ${r.status} ${r.text.slice(0, 100)}`);
        // An answer may repeat the ids it was sent ("not done: <id>: not found"); anything else of another school is a leak.
        const body = bodyFor(line, V);
        const sent = new Set((`${p} ${JSON.stringify(body)}`.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? []));
        const echoed = (h) => { const m = /^id (?:of person )?(\S+)/.exec(h); return !!m && sent.has(m[1]); };
        if (r.status < 300) for (const h of scan(r.text, reader, school)) if (!echoed(h)) hits.push(`${line} [${L}] answered with ${h}`);
        // A refusal must not describe what it refuses; the id sent may be echoed.
        else if (r.status < 500) for (const h of scan(r.text, reader, school)) if (!/^id /.test(h)) hits.push(`${line} [${L}] refused (${r.status}) but says ${h}`);
        const m = changeMark();
        const h = m === mark ? base : snapHash();
        mark = m;
        if (h !== base) {
          const now = snapRows();
          for (const d of diffRows(rows, now)) {
            // The audit row of a refused bulk action lists the ids that were sent ("not done").
            if (d.table === "platform_audit_log" && d.kind === "added" && /^bulk\./.test(d.row.action ?? "") && (d.row.school_id ?? school) === school && !(d.row.metadata?.doneIds ?? []).length) continue;
            // The supervisor's one permission: switching a school on and off (suites/rc).
            if (reader === "sup" && /toggle-active$/.test(route)) continue;
            const why = judgeRow(reader, school, d);
            if (why) hits.push(`${line} [${L}] ${d.kind} ${d.table} ${JSON.stringify(d.row).slice(0, 160)}: ${why}`);
          }
          base = h; rows = now;
        }
        for (const x of judgeEmails(mailed, reader, school)) hits.push(`${line} [${L}] ${x}`);
      }
    }
    // What they tried is recorded in the school they work in, never in the one they aimed at.
    await ctx.settle(300);
    const logged = sql(`select coalesce(school_id::text, 'none') || ' ' || count(*) from school_change_log where id > ${logFrom} group by school_id`).trim().split("\n").filter(Boolean);
    if (logged.some((x) => !school || !x.startsWith(`${u(school)} `))) hits.push(`the change log has rows in ${logged.join(", ")}`);
    if (["own", "adminB"].includes(reader) && !logged.length) hits.push("the change log recorded nothing");
    console.log(`cross write sweep ${reader}@${school}: ${calls} calls over ${WRITE_ROUTES.length} routes, ${okCalls} answered 2xx`);
    const uniq = [...new Set(hits)];
    expect(!uniq.length, `${reader}@${school} reached:\n   ` + uniq.join("\n   "));
  });
}

// ── 2. Home sweep ────────────────────────────────────────────────────────────
// Destructive routes are followed by a fresh seed, so each route meets the
// full world. `accepted` (2xx) per route is printed for the admin: a route
// that never accepts its body proves nothing in the cross sweep either.
const HOME = [["own", "sB"], ["mx", "sB"], ["sw", "sB"], ["pw", "sB"], ["ps", "sB"]];
const MIN_ACCEPTED = { own: Number(process.env.ISO_MIN_ACCEPTED ?? 0) };
for (const [reader, school] of HOME) {
  await check(`home write sweep as ${reader} working in ${SCHOOL_NAMES[school]}: an action in this school changes and e-mails this school only`, async () => {
    const L = letterOf(school);
    const hits = [], accepted = [], refused = {};
    let calls = 0;
    const begin = async () => { await switchTo(reader, school); loadMemberNumbers(); return [snapHash(), snapRows(), changeMark()]; };
    let [base, rows, mark] = await begin();
    for (const line of WRITE_ROUTES) {
      const [method, route] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      if (/^(DELETE \/users\/me|POST \/schools\/:id\/request-deletion|POST \/super-admin)/.test(line)) continue;
      const V = idsOf(L, reader, { openWork: true });
      const p = fillPath(route, V);
      calls++;
      const mailed = emails.length;
      const r = await raw(method, p, reader, bodyFor(line, V));
      if (r.status < 300) { accepted.push(line); await ctx.quiet(/digest|remind|bulk|import/.test(route) ? 900 : 250); } else { (refused[r.status] ??= []).push(`${line}   ${r.text.slice(0, 150)}`); await ctx.settle(20); }
      if (r.status >= 500 && !/checkout|stripe/.test(p)) note(`5xx ${method} ${p} as ${reader}@${school} (home): ${r.status} ${r.text.slice(0, 100)}`);
      if (r.status < 300) for (const h of scan(r.text, reader, school)) hits.push(`${line} answered with ${h}`);
      const m = changeMark();
      const h = m === mark ? base : snapHash();
      mark = m;
      let changed = 0;
      if (h !== base) {
        const now = snapRows();
        const diff = diffRows(rows, now);
        changed = diff.length;
        for (const d of diff) {
          const why = judgeRow(reader, school, d);
          if (why) hits.push(`${line} ${d.kind} ${d.table} ${JSON.stringify(d.row).slice(0, 160)}: ${why}`);
        }
        base = h; rows = now;
      }
      for (const x of judgeEmails(mailed, reader, school)) hits.push(`${line} ${x}`);
      if (r.status < 300 && (method === "DELETE" || changed > 6 || /remove|purge|archive|restore|drop|unenroll|role|transfer|deactivate|suspend|leave/.test(route))) {
        ctx.seed();
        [base, rows, mark] = await begin();
      }
    }
    console.log(`home write sweep ${reader}@${school}: ${calls} routes, ${accepted.length} accepted; refused ${Object.entries(refused).map(([s, l]) => `${s}: ${l.length}`).join(", ")}`);
    if (process.env.ISO_SHOW_REFUSED && (process.env.ISO_SHOW_REFUSED === "1" ? reader === "own" : process.env.ISO_SHOW_REFUSED === reader)) for (const [s, l] of Object.entries(refused)) if (s !== "401") console.log(`  ${s}:\n    ` + l.join("\n    "));
    const uniq = [...new Set(hits)];
    expect(!uniq.length, `${reader}@${school} (home):\n   ` + uniq.join("\n   "));
    if (MIN_ACCEPTED[reader]) expect(accepted.length >= MIN_ACCEPTED[reader], `only ${accepted.length} routes accepted the admin's body (expected at least ${MIN_ACCEPTED[reader]}): the sweep lost its grip`);
  });
}

// ── 2b. Ties that follow the person, found by the cross sweep ──────────────
await check("an owner of two schools can't give Alpha away while working at Beta; a teacher of two schools can't delete the other school's reminder from here", async () => {
  await switchTo("own", "sB");
  const t = await raw("POST", "/schools/sA/ownership-transfer", "own", { newOwnerId: "adminA", password: "right-pw-123" });
  const waiting = () => one(`select count(*) from school_ownership_transfers where school_id = '${u("sA")}' and status = 'pending'`);
  expect([403, 404].includes(t.status) && waiting() === "0", "a transfer of Alpha was started from Beta: " + t.status + " " + t.text.slice(0, 120));
  expect(!/Alpha|QX_A_/.test(t.text), "the refusal describes Alpha: " + t.text.slice(0, 160));
  await switchTo("own", "sA");
  const c = await raw("POST", "/schools/sA/ownership-transfer", "own", { newOwnerId: "adminA", password: "right-pw-123" });
  expect(c.status === 201 && waiting() === "1", "control: from inside Alpha " + c.status + " " + c.text.slice(0, 120));
  // mx made a reminder at Alpha (as its admin) and one at Beta (as a teacher), and is working at Alpha.
  const d = await raw("DELETE", "/reminders/rem_mx_sB", "mx");
  expect(d.status === 404 && one(`select count(*) from reminders where id = '${u("rem_mx_sB")}'`) === "1", "Beta's reminder deleted from Alpha: " + d.status);
  expect((await raw("DELETE", "/reminders/rem_mx_sA", "mx")).status === 204, "control: their own reminder here");
});

await check("a student of two schools hands work in from inside its school only: Beta's open assignment, quiz attempt and video can't be worked on while at Alpha", async () => {
  // sw takes cB1 at Beta and cA2 at Alpha; each has an assignment nobody handed in.
  await switchTo("sw", "sA");
  emails.length = 0;
  const x = await raw("POST", "/assignments/a2_cB1/submissions", "sw", { content: "QX_from_alpha" });
  await ctx.settle(500);
  expect(x.status === 404 && one(`select count(*) from submissions where content = 'QX_from_alpha'`) === "0", "Beta's assignment was handed in from Alpha: " + x.status + " " + x.text.slice(0, 120));
  expect(!emails.some((e) => /tb@x\.test|adminb@x\.test/.test(JSON.stringify(e.to).toLowerCase())), "Beta's teacher or admins were e-mailed");
  expect(!/QX_B_|Beta/.test(x.text), "the refusal describes Beta's assignment: " + x.text.slice(0, 160));
  const here = await raw("POST", "/assignments/a2_cA2/submissions", "sw", { content: "QX_alpha_work" });
  expect(here.status < 300, "control: Alpha's own assignment " + here.status + " " + here.text.slice(0, 120));
  // The same for a quiz attempt in progress and a video assignment partly watched at Beta.
  const save = await raw("PATCH", "/quizzes/q2_cB1/attempts/qa2_sw_cB1/answers", "sw", { answers: { qq2_cB1: "QX_from_alpha" } });
  expect(save.status === 404 && !/QX_from_alpha/.test(one(`select answers::text from quiz_attempts where id = '${u("qa2_sw_cB1")}'`)), "answers saved to Beta's quiz from Alpha: " + save.status);
  const submit = await raw("PUT", "/quizzes/q2_cB1/attempts/qa2_sw_cB1", "sw", { answers: { qq2_cB1: "QX_from_alpha" } });
  expect(submit.status === 404 && one(`select status from quiz_attempts where id = '${u("qa2_sw_cB1")}'`) === "in_progress", "Beta's quiz attempt was handed in from Alpha: " + submit.status);
  const watch = await raw("POST", "/assignments/av_cB1/watch-progress", "sw", { watchedSeconds: 500, durationSeconds: 600 });
  expect(watch.status === 404 && one(`select max_watched_seconds::int from video_watch_progress where id = '${u("vw_sw_cB1")}'`) === "30", "Beta's video progress moved from Alpha: " + watch.status);
  expect((await raw("GET", "/assignments/av_cB1/watch-progress", "sw")).status === 404, "Beta's video progress read from Alpha");
  await switchTo("sw", "sB");
  const there = await raw("POST", "/assignments/a2_cB1/submissions", "sw", { content: "QX_beta_work" });
  expect(there.status < 300 && one(`select count(*) from submissions where content = 'QX_beta_work'`) === "1", "from inside Beta it works: " + there.status + " " + there.text.slice(0, 120));
  expect((await raw("PATCH", "/quizzes/q2_cB1/attempts/qa2_sw_cB1/answers", "sw", { answers: { qq2_cB1: "QX_beta_answer" } })).status < 300, "from inside Beta the quiz answers save");
  expect((await raw("POST", "/assignments/av_cB1/watch-progress", "sw", { watchedSeconds: 40, durationSeconds: 600 })).status < 300, "from inside Beta the video progress is recorded");
  expect((await raw("PUT", "/quizzes/q2_cB1/attempts/qa2_sw_cB1", "sw", { answers: { qq2_cB1: "QX_beta_answer" } })).status < 300, "from inside Beta the quiz is handed in");
});

// ── 3. Leaving one school ────────────────────────────────────────────────────
// The home sweep can't remove a student with payments (the route asks first),
// so removal is tried here on its own, for each kind of person in two schools.
await check("removing someone from one school leaves everything they have in their other school untouched, and they keep working there", async () => {
  const hits = [];
  for (const [admin, school, who, other] of [
    ["adminA", "sA", "sw", "sB"], ["adminA", "sA", "sx", "sB"], ["adminA", "sA", "ps", "sB"], ["adminA", "sA", "pw", "sB"], ["adminA", "sA", "ss", "sC"],
    ["adminB", "sB", "mx", "sA"], ["adminB", "sB", "tw", "sC"], ["adminB", "sB", "sw", "sA"], ["adminB", "sB", "ps", "sA"], ["adminB", "sB", "pw", "sA"],
  ]) {
    ctx.seed();
    // Half of them are working in the school they are removed from, half in the other one.
    await switchTo(who, admin === "adminA" ? school : other);
    await ctx.quiet(300); // the switch writes its own log line, in the background
    const before = snapRows();
    const mailed = emails.length;
    const r = await raw("DELETE", `/users/${who}`, admin, { confirmPayments: true });
    await ctx.settle(400);
    if (r.status >= 300) { hits.push(`${admin} could not remove ${who} from ${school}: ${r.status} ${r.text.slice(0, 120)}`); continue; }
    for (const d of diffRows(before, snapRows())) {
      const why = judgeRow(admin, school, d);
      if (why) hits.push(`removing ${who} from ${school} ${d.kind} ${d.table} ${JSON.stringify(d.row).slice(0, 150)}: ${why}`);
    }
    for (const x of judgeEmails(mailed, admin, school)) hits.push(`removing ${who} from ${school}: ${x}`);
    // Gone from this school, still at home in the other.
    if (one(`select count(*) from school_memberships where user_id = '${u(who)}' and school_id = '${u(school)}'`) !== "0") hits.push(`${who} still has a membership in ${school}`);
    const me = await call("GET", "/auth/me", who);
    if (me.status !== 200 || me.json?.schoolId !== other) hits.push(`${who} after removal from ${school}: /auth/me ${me.status} in ${me.json?.schoolId} (expected ${other})`);
    const back = await call("POST", "/me/active-school", who, { schoolId: school });
    if (back.status < 400) hits.push(`${who} switched back into ${school} after being removed`);
    const list = await raw("GET", "/courses", who);
    if (list.status !== 200) hits.push(`${who} can't open ${other} after removal from ${school}: ${list.status}`);
    for (const h of scan(list.text, who, other)) hits.push(`${who} in ${other} after removal still sees ${h}`);
  }
  expect(!hits.length, "leaving a school:\n   " + [...new Set(hits)].join("\n   "));
});

await check("a parent removed from a school stops hearing about its students: the link to a child there ends, the one to a child in their other school stays", async () => {
  // pw is a parent at Beta (child sB2) and at Alpha (child sA2). Alpha removes them.
  expect((await raw("DELETE", "/users/pw", "adminA", {})).status === 200, "Alpha removes pw");
  const links = sql(`select student_id from parent_student_links where parent_id = '${u("pw")}'`).trim().split("\n").filter(Boolean).map((x) => A.toA.get(x)).sort();
  expect(JSON.stringify(links) === JSON.stringify(["sB2"]), "pw's links after leaving Alpha: " + JSON.stringify(links));
  await ctx.settle(300);
  sql(`delete from notifications where user_id = '${u("pw")}'`);
  emails.length = 0;
  expect((await raw("PATCH", "/submissions/sub_sA2_cA1/grade", "own", { grade: 91, feedback: "QX_A_after_removal" })).status === 200, "Alpha grades sA2's work");
  expect((await raw("PATCH", "/submissions/sub_sB2_cB1/grade", "tB", { grade: 92, feedback: "QX_B_still_told" })).status === 200, "Beta grades sB2's work");
  await ctx.settle(900);
  const told = sql(`select coalesce(metadata->>'schoolId', school_id::text, '') from notifications where user_id = '${u("pw")}' and type = 'grade'`).trim().split("\n").filter(Boolean).map((x) => A.toA.get(x) ?? x);
  expect(JSON.stringify(told) === JSON.stringify(["sB"]), "grade notices to pw after leaving Alpha: " + JSON.stringify(told));
  const mails = emails.filter((e) => JSON.stringify(e.to).includes("pw@x.test")).map((e) => String(e.subject));
  expect(mails.length === 1 && /Beta/.test(mails[0]) && !/Alpha/.test(mails[0]), "grade e-mails to pw after leaving Alpha: " + JSON.stringify(mails));
  // ps (parent at Alpha of sA1, staff at Beta) removed from BETA keeps the Alpha child.
  expect((await raw("DELETE", "/users/ps", "adminB", {})).status === 200, "Beta removes ps");
  expect(one(`select count(*) from parent_student_links where parent_id = '${u("ps")}' and student_id = '${u("sA1")}'`) === "1", "ps lost the Alpha child when Beta removed them");
});

await check("parent digest: a parent of this school who is working in another of their schools under another role still gets it", async () => {
  // ps is a parent at Alpha (child sA1) and staff at Beta, working at Beta right now.
  expect(one(`select role from profiles where id = '${u("ps")}'`) === "staff", "ps is working as staff at Beta");
  emails.length = 0;
  expect((await raw("POST", "/parent-digest/send-now", "adminA", {})).status < 300, "Alpha sends its digest");
  await ctx.settle(1500);
  const to = emails.filter((e) => /how |comment |Alpha/.test(String(e.subject))).map((e) => JSON.stringify(e.to).toLowerCase());
  expect(to.some((x) => x.includes("ps@x.test")), "Alpha's digest went to: " + to.join(", "));
  expect(to.some((x) => x.includes("pa@x.test")), "control: Alpha's own parent");
  // Beta's digest never goes to ps (their child isn't at Beta).
  emails.length = 0;
  await raw("POST", "/parent-digest/send-now", "adminB", {});
  await ctx.settle(1500);
  expect(!emails.some((e) => JSON.stringify(e.to).toLowerCase().includes("ps@x.test")), "Beta's digest reached ps");
});

await check("a suspended account is sent nothing: no chat, announcement, grade or digest e-mail, and no in-app notice", async () => {
  // susp is an admin at Alpha and a teacher at Beta, suspended by the platform; own (same staff group) is the control.
  emails.length = 0;
  expect((await raw("POST", "/chat/channels/chGrp_sA/messages", "adminA", { content: "QX_A_for_staff_only" })).status === 201, "Alpha's admin writes in the staff group");
  expect((await raw("POST", "/announcements", "adminA", { title: "QX_A_news", content: "QX_A_news_text" })).status === 201, "Alpha-wide announcement");
  expect((await raw("POST", "/announcements", "adminB", { title: "QX_B_news", content: "QX_B_news_text" })).status === 201, "Beta-wide announcement");
  // A suspended parent of a Beta student, and Beta's digest.
  sql(`update profiles set is_suspended = true where id = '${u("pB")}'`);
  expect((await raw("PATCH", "/submissions/sub_sB1_cB1/grade", "tB", { grade: 93, feedback: "QX_B_fb2" })).status === 200, "Beta grades sB1's work");
  await raw("POST", "/parent-digest/send-now", "adminB", {});
  await ctx.settle(1500);
  const toSuspended = emails.filter((e) => /susp@x\.test|pb@x\.test/.test(JSON.stringify(e.to).toLowerCase())).map((e) => `${JSON.stringify(e.to)}: ${e.subject}`);
  expect(!toSuspended.length, "e-mails to suspended accounts:\n   " + toSuspended.join("\n   "));
  expect(one(`select count(*) from notifications where user_id in ('${u("susp")}', '${u("pB")}') and created_at > now() - interval '1 minute'`) === "0", "in-app notices to suspended accounts");
  expect(emails.some((e) => JSON.stringify(e.to).includes("own@x.test")), "control: the owner (same group, not suspended) is still told");
});

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
