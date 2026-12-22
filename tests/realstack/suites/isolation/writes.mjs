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
//   applying / enrolling is how anyone asks to join another school (join, standalone),
//   switching school, webhooks and cron (public, money), account-level settings.
const WRITE_SKIP = /^(POST \/applications$|POST \/standalone-enrollments$|POST \/me\/active-school|POST \/internal\/|POST \/stripe\/webhook|POST \/schools\/create|POST \/school-requests|POST \/agent\/|POST \/convert\/|POST \/chat\/translate|POST \/activity-log|PUT \/users\/me\/|POST \/users\/me\/|POST \/guest-applications|POST \/transcripts\/verify|POST \/invitations\/accept|POST \/admissions\/apply|POST \/applications\/start|POST \/apply|POST \/me\/email-verification|POST \/super-admin\/view\/end)/;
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
    let base = snapHash(), rows = snapRows(), mark = changeMark(), calls = 0, okCalls = 0;
    for (const line of WRITE_ROUTES) {
      const [method, route] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      for (const L of others) {
        const V = idsOf(L, reader);
        const p = fillPath(route, V);
        calls++;
        const mailed = emails.length;
        const r = await raw(method, p, reader, bodyFor(line, V));
        if (r.status < 300) { okCalls++; await ctx.settle(/digest|remind|bulk|import/.test(route) ? 900 : 150); } else await ctx.settle(20);
        if (r.status >= 500 && !/checkout|stripe/.test(p)) note(`5xx ${method} ${p} as ${reader}@${school}: ${r.status} ${r.text.slice(0, 100)}`);
        if (r.status < 300) for (const h of scan(r.text, reader, school)) hits.push(`${line} [${L}] answered with ${h}`);
        const m = changeMark();
        const h = m === mark ? base : snapHash();
        mark = m;
        if (h !== base) {
          const now = snapRows();
          for (const d of diffRows(rows, now)) {
            const why = judgeRow(reader, school, d);
            if (why) hits.push(`${line} [${L}] ${d.kind} ${d.table} ${JSON.stringify(d.row).slice(0, 160)}: ${why}`);
          }
          base = h; rows = now;
        }
        for (const x of judgeEmails(mailed, reader, school)) hits.push(`${line} [${L}] ${x}`);
      }
    }
    console.log(`cross write sweep ${reader}@${school}: ${calls} calls over ${WRITE_ROUTES.length} routes, ${okCalls} answered 2xx`);
    const uniq = [...new Set(hits)];
    expect(!uniq.length, `${reader}@${school} reached:\n   ` + uniq.join("\n   "));
  });
}

// ── 2. Home sweep ────────────────────────────────────────────────────────────
// Destructive routes are followed by a fresh seed, so each route meets the
// full world. `accepted` (2xx) per route is printed for the admin: a route
// that never accepts its body proves nothing in the cross sweep either.
const HOME = [["own", "sB"], ["adminA", "sA"], ["mx", "sB"], ["tw", "sB"], ["sw", "sB"], ["sx", "sA"], ["pw", "sB"], ["ps", "sB"]];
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
      const V = idsOf(L, reader);
      const p = fillPath(route, V);
      calls++;
      const mailed = emails.length;
      const r = await raw(method, p, reader, bodyFor(line, V));
      if (r.status < 300) { accepted.push(line); await ctx.settle(/digest|remind|bulk|import/.test(route) ? 900 : 250); } else { (refused[r.status] ??= []).push(`${line}   ${r.text.slice(0, 150)}`); await ctx.settle(20); }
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
    if (process.env.ISO_SHOW_REFUSED && reader === "own") for (const [s, l] of Object.entries(refused)) if (s !== "401") console.log(`  ${s}:\n    ` + l.join("\n    "));
    const uniq = [...new Set(hits)];
    expect(!uniq.length, `${reader}@${school} (home):\n   ` + uniq.join("\n   "));
    if (MIN_ACCEPTED[reader]) expect(accepted.length >= MIN_ACCEPTED[reader], `only ${accepted.length} routes accepted the admin's body (expected at least ${MIN_ACCEPTED[reader]}): the sweep lost its grip`);
  });
}

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
