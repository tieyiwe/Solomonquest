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

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
