// Every page as every person: each address of Router.tsx opened by each person who can open it, on a
// small phone, a phone and a desktop, in English, French and Swahili. A page fails on an error in the
// console, a refused or failed request, undefined/NaN/raw keys, English words on a translated page,
// something still loading after eight seconds, sideways scroll, another school's content, a field or
// button without a name, or no heading. `UI_FILTER="walk:" pnpm test:ui`.
//   WALK_ALL=1       every person in all three (device, language) pairs instead of one
//   WALK_SHOTS=1     a picture of each page in tests/ui/out/walk
//   WALK_AXE=<file>  also run axe-core from that file and print what it says
import fs from "node:fs";
import path from "node:path";
import { unnamedControls } from "./reach.mjs";
import { pressAll } from "./buttons.mjs";

const PAIRS = [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"]];
const EMPTY = "e0e0e0e0-0000-4000-8000-0000000000";
const NEW = { newA: ["admin", "Nora"], newT: ["teacher", "Noel"], newS: ["student", "Nina"], newP: ["parent", "Nico"] };

/** The addresses in Router.tsx, so that a new page can't be left out of the walk without a word. */
export function routesOf(web) {
  const src = fs.readFileSync(path.join(web, "src/Router.tsx"), "utf8");
  return [...src.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]);
}

export async function walkJourneys(env) {
  const { check, expect, u, sql, BASE, WEB, SHOTS, newContext, newPage, signInScript, settle, setWorld, sessionFor } = env;
  const A = "/dashboard/admin", T = "/dashboard/teacher", S = "/dashboard/student", P = "/dashboard/parent";
  const at = (base, list) => list.map((x) => (x ? `${base}/${x}` : base));
  const SHARED = () => ["/calendar", "/chat", "/forum", "/messages", "/notifications", "/profile", "/settings/notifications", "/help", "/help-sessions", "/school-records", "/verify-email", "/onboarding/setup", "/onboarding/join"];
  const ADMIN = () => at(A, ["", "users", "courses", "programs", "tuition", "accounting", "accounting?tab=expenses", "accounting?tab=balances", "accounting?tab=fees", "accounting?tab=disputes", "accounting?tab=settings", "giving", "giving?tab=donations", "giving?tab=settings", "terms", "admissions", "admissions/waitlist", "admissions/settings", "resources", "activity", "analytics", "reminders", "settings", "branding", "danger-zone", "audit-log", "deleted-work", "attendance", "at-risk", "certificates", "parent-digest", "bulk-import", "question-banks", "schools"]);
  const TEACH = () => at(T, ["", "gradebook", "assignments", "quiz-builder", "quizzes", "analytics", "attendance", "reminders", "resources", "at-risk", "question-banks", "terms"]);
  const LEARN = () => at(S, ["", "assignments", "quizzes", "tuition", "transcript", "profile", "certificates"]);
  const VISIT = (slug, course) => ["/", "/auth/login", "/auth/register", "/auth/reset-password", "/onboarding/join", "/help", `/schools/${slug}`, `/${slug}`, `/${slug}/apply`, `/${slug}/donate`, `/${slug}/enroll/${course}`, `/schools/${slug}/apply`, `/schools/${slug}/donate`, `/schools/${slug}/enroll/${course}`, "/verify", "/verify/NOPE-CODE", "/transcript", "/applications/status", "/invite/not-a-token", "/nowhere-at-all", "/dashboard"];
  const CONSOLE = [...fs.readFileSync(path.join(WEB, "src/pages/super-admin/SuperAdminDashboard.tsx"), "utf8").matchAll(/\{ section: "([\w-]+)", label:/g)].map((m) => m[1]);
  const one = (q) => sql(q).trim();

  // Who, what they open, and the letters of the schools whose content they may see.
  const PEOPLE = () => ({
    visitor: { as: null, sees: "A", pages: VISIT("alpha", u("cA2")) },
    owner: { as: "own", sees: "A", pages: [...ADMIN(), ...SHARED(), "/sops", "/sops/admin-launch-checklist", "/help/admin-record-payment", `/ownership-transfer/${u("sA1")}`, `${A}/courses/${u("cA1")}/modules`, `${A}/students/${u("sA1")}/transcript`, `/reports/students/${u("sA1")}`, `/receipts/${u("le_sA")}`, `/certificates/${u("cert_sA")}`, `/forum/topics/${u("ft_sA")}`, `${S}/courses/${u("cA1")}/video`] },
    "second admin": { as: "adminA", sees: "A", pages: [...ADMIN(), "/calendar", "/chat", "/profile", "/help"] },
    teacher: { as: "tA", sees: "A", pages: [...TEACH(), ...SHARED(), "/sops", `${T}/courses/${u("cA2")}`, `${T}/courses/${u("cA2")}?tab=assignments`, `${T}/courses/${u("cA2")}/assignments`, `/forum/topics/${u("ft_cA2")}`, `/reports/students/${u("sA1")}`, `${S}/courses/${u("cA2")}/video`] },
    staff: { as: "ss", sees: "C", pages: [...LEARN(), ...SHARED(), "/sops", `${A}/terms`] },
    student: { as: "sA1", sees: "A", pages: [...LEARN(), `${S}/terms`, "/resources", ...SHARED(), `${S}/courses/${u("cA1")}`, `${S}/courses/${u("cA2")}`, `${S}/quiz/${u("q_cA1")}`, `${S}/quizzes/${u("q_cA1")}`, `/forum/topics/${u("ft_cA1")}`, `/reports/students/${u("sA1")}`, `/receipts/${u("le_sA")}`, `/certificates/${u("cert_sA")}`, `/applications/${u("app_sA_1")}`, `${S}/courses/${u("cA1")}/video`] },
    parent: { as: "pA", sees: "A", pages: [P, `${P}/tuition`, ...SHARED(), `/reports/students/${u("sA1")}`, `/receipts/${u("le_sA")}`] },
    "a student of two schools": { as: "sw", sees: "B", pages: [...LEARN(), ...SHARED(), `${S}/courses/${u("cB1")}`, "/alpha", "/beta"] },
    "a parent in two schools": { as: "pw", sees: "B", pages: [P, `${P}/tuition`, "/calendar", "/messages", "/profile", `/reports/students/${u("sB2")}`] },
    "no school": { as: "orphan", sees: "", pages: [...LEARN(), ...SHARED(), "/alpha/apply"] },
    "a suspended student": { as: "sA2", sees: "A", suspended: true, pages: [...LEARN(), "/calendar", "/chat", "/messages", "/notifications", "/profile"] },
    "super admin": { as: "superP", sees: "ABC", pages: [...CONSOLE.map((s) => `/super_admin?section=${s}`), "/calendar", "/chat", "/forum", "/messages", "/notifications", "/profile", "/settings/notifications", "/help", "/sops", "/school-records", "/dashboard/admin"] },
    supervisor: { as: "supP", sees: "ABC", pages: ["/super_admin", "/notifications", "/profile", "/settings/notifications", "/help", "/messages", "/calendar", "/chat"] },
    "a super admin viewing a school (read only)": { as: "superP", sees: "B", inside: "view", pages: [...ADMIN(), "/calendar", "/chat", "/forum", "/messages", "/notifications", "/profile", "/settings/notifications", "/help", "/sops"] },
    "a super admin assisting a school": { as: "superP", sees: "B", inside: "assist", pages: [...ADMIN(), "/calendar", "/chat", "/forum", "/messages", "/notifications", "/profile", "/settings/notifications", "/help", "/sops", `${A}/courses/${u("cB1")}/modules`, `${A}/students/${u("sB1")}/transcript`] },
    "the admin of a new, empty school": { as: "newA", sees: "", empty: true, pages: [...ADMIN(), ...SHARED(), "/sops", "/eta", "/eta/apply", "/eta/donate"] },
    "a new school's teacher, student and parent": { as: "newT", sees: "", empty: true, pages: [...TEACH(), ...SHARED(), "/sops"], also: [["newS", [...LEARN(), ...SHARED()]], ["newP", [P, `${P}/tuition`, ...SHARED()]]] },
  });

  // ── What a page may never show ──────────────────────────────────────────
  const LOCALES = path.join(WEB, "src/i18n/locales");
  const flat = (lang) => {
    const out = {};
    const walk = (o, k) => { for (const [n, v] of Object.entries(o)) typeof v === "string" ? (out[`${k}.${n}`] = v) : v && typeof v === "object" && walk(v, `${k}.${n}`); };
    for (const f of fs.readdirSync(path.join(LOCALES, lang))) if (f.endsWith(".json")) walk(JSON.parse(fs.readFileSync(path.join(LOCALES, lang, f), "utf8")), f.slice(0, -5));
    return out;
  };
  const en = flat("en");
  const RAW = new RegExp(`(?<![\\w/@.-])(?:${[...new Set(Object.keys(en).map((k) => k.split(".")[0]))].join("|")})\\.[a-z][A-Za-z0-9_]*(?:\\.[a-zA-Z][A-Za-z0-9_]*)+(?![\\w/-])`, "g");
  /** English sentences that are different in `lang`: on that language's page they are a leftover. */
  const leftovers = (lang) => {
    const there = flat(lang), same = new Set(Object.values(there));
    return new Set(Object.entries(en).filter(([k, v]) => v.length >= 5 && !v.includes("{{") && there[k] && there[k] !== v && !same.has(v)).map(([, v]) => v.trim()));
  };

  const inPage = (sees) => {
    const seen = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.visibility !== "hidden" && cs.display !== "none"; };
    const texts = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const s = w.currentNode.textContent.replace(/\s+/g, " ").trim(); if (s && w.currentNode.parentElement && seen(w.currentNode.parentElement)) texts.push(s); }
    for (const el of document.querySelectorAll("[aria-label],[placeholder],[title],[alt]")) for (const a of ["aria-label", "placeholder", "title", "alt"]) { const v = el.getAttribute(a); if (v && el.tagName !== "IFRAME") texts.push(v.trim()); }
    const all = document.body.innerText;
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    return {
      texts: [...new Set(texts)], all,
      junk: [...new Set(all.match(/\b(undefined|NaN|null|Invalid Date|\[object Object\]|Infinity)\b|\{\{\w*/g) ?? [])],
      loading: [...document.querySelectorAll(".animate-spin,[aria-busy=true],.animate-pulse")].filter((e) => seen(e) && !e.closest("[data-testid=presence]") && !(e.matches(".animate-pulse") && e.textContent.trim())).map((e) => `${e.tagName.toLowerCase()}.${String(e.className?.baseVal ?? e.className).slice(0, 50)}`).slice(0, 3),
      failed: document.querySelectorAll("[data-testid=load-failed]").length,
      overflow: document.documentElement.scrollWidth - innerWidth,
      headings: [...document.querySelectorAll("h1,h2,[role=heading]")].filter(seen).length, h1: [...document.querySelectorAll("h1")].filter((h) => h.getClientRects().length).length, // one only for screen readers counts
      others: [...new Set((all.match(/QX_([ABC])_\w*/g) ?? []).filter((m) => !sees.includes(m[3])))],
      twice: [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].slice(0, 5),
      noAlt: [...document.querySelectorAll("img:not([alt])")].filter(seen).length,
      lang: document.documentElement.lang, path: location.pathname + location.search, blank: all.trim().length < 20,
    };
  };

  const looked = new Set();
  const look = async ({ page, c, p, who, sees, lang, english, dev, log }) => {
    const bad = [];
    page.__failed.length = 0; c.__problems.length = 0;
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 500);
    let r = await page.evaluate(inPage, sees);
    for (let i = 0; i < 14 && (r.loading.length || r.blank); i++) { await page.waitForTimeout(500); r = await page.evaluate(inPage, sees); }
    looked.add(p);
    if (r.blank) bad.push("a blank page");
    if (r.loading.length) bad.push(`still loading: ${r.loading.join(", ")}`);
    if (r.failed) bad.push("says it couldn't load");
    if (r.junk.length) bad.push(`on screen: ${r.junk.join(", ")}`);
    const raw = [...new Set(r.texts.flatMap((x) => x.match(RAW) ?? []))].filter((k) => !/@|\.(com|org|test|pdf|csv|png)$/.test(k));
    if (raw.length) bad.push(`raw keys: ${raw.join(", ")}`);
    if (lang !== "en") { const left = r.texts.filter((x) => english.has(x)); if (left.length) bad.push(`English on a ${lang} page: ${left.slice(0, 8).map((x) => `"${x.slice(0, 60)}"`).join(", ")}`); }
    if (r.lang !== lang) bad.push(`the page says its language is "${r.lang}"`);
    if (r.overflow > 2) bad.push(`sideways scroll ${r.overflow}px`);
    if (r.others.length) bad.push(`another school's content: ${r.others.slice(0, 4).join(", ")}`);
    if (!r.h1) bad.push("no h1");
    if (r.h1 > 1) bad.push(`${r.h1} h1`);
    if (r.twice.length) bad.push(`ids used twice: ${r.twice.join(", ")}`);
    if (r.noAlt) bad.push(`${r.noAlt} pictures without alt`);
    const nameless = await unnamedControls(page, c);
    if (nameless.length) bad.push(`no name: ${nameless.slice(0, 4).join(" , ")}`);
    // Our own sign-in script, run inside a preview's sandboxed frame, can't reach the storage there.
    bad.push(...page.__failed.splice(0), ...c.__problems.splice(0).filter((x) => !/document is sandboxed|context is sandboxed|Access is denied for this document/.test(x)));
    if (process.env.WALK_AXE) {
      await page.evaluate(`${fs.readFileSync(process.env.WALK_AXE, "utf8")};0`).catch(() => {});
      const ax = await page.evaluate(async () => (window.axe ? (await window.axe.run(document, { resultTypes: ["violations"] })).violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(" ").slice(0, 90)} {${(n.any[0]?.message ?? n.failureSummary ?? "").slice(0, 110)}}`).join(" ;; ")}`) : ["axe didn't load"])).catch((e) => [e.message]);
      for (const a of ax) log(`AXE ${who} ${p} [${dev} ${lang}] ${a}`);
    }
    if (process.env.WALK_SHOTS) await page.screenshot({ path: path.join(SHOTS, "walk", `${who}_${p.replace(/[0-9a-f-]{36}/g, "ID").replace(/[^\w]+/g, "-")}_${lang}.png`.replace(/\s/g, "-")), fullPage: true }).catch(() => {});
    const line = `${who} ${p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")} [${dev} ${lang}]${r.path === p ? "" : ` @${r.path}`}: ${bad.join(" | ")}`;
    if (bad.length) log(`WALK ${line}`);
    return bad.length ? line : null;
  };

  /** A tab for `as` (inside a school when asked), with every refused request noted. */
  const tab = async (as, dev, lang, inside) => {
    const c = await newContext(dev, { lang });
    c.setDefaultTimeout(15000);
    if (as) await signInScript(c, as);
    if (inside) {
      const { access_token } = await sessionFor(as);
      const res = await fetch(`${env.API}/api/super-admin/schools/${u("sB")}/${inside}`, { method: "POST", headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" }, body: "{}" });
      const body = await res.json();
      expect(res.ok && body.token, `can't open Beta (${inside}): ${JSON.stringify(body)}`);
      await c.addInitScript((v) => { try { sessionStorage.setItem("sq_view_school", JSON.stringify(v)); } catch { /* sandboxed frame */ } }, { token: body.token, schoolId: body.school.id, schoolName: body.school.name, expiresAt: body.expiresAt, ...(inside === "assist" ? { assist: true } : {}) });
    }
    const page = await newPage(c);
    page.__failed = [];
    page.on("response", (res) => { const x = new URL(res.url()); if (res.status() >= 400 && /^\/(api|rest|auth|storage)\//.test(x.pathname) && !x.pathname.startsWith("/api/schools/by-domain/")) page.__failed.push(`${res.status()} ${res.request().method()} ${x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")}`); });
    return { c, page };
  };

  /** A school made a minute ago: nobody and nothing in it but its first people. */
  const makeEmpty = () => {
    sql(`insert into schools (id, name, slug, is_active) values ('${EMPTY}00', 'Eta', 'eta', true) on conflict (id) do nothing`);
    Object.entries(NEW).forEach(([a, [role, first]], i) => {
      const id = `${EMPTY}${String(i + 11)}`;
      env.ctx.A.toU.set(a, id); env.ctx.A.toA?.set?.(id, a);
      sql(`insert into auth.users (id, email, email_confirmed_at) values ('${id}', '${a.toLowerCase()}@x.test', now()) on conflict (id) do nothing;
           insert into profiles (id, role, school_id, first_name, last_name, email) values ('${id}', '${role}', '${EMPTY}00', '${first}', 'New', '${a.toLowerCase()}@x.test') on conflict (id) do update set role = excluded.role, school_id = excluded.school_id, first_name = excluded.first_name, email = excluded.email;
           insert into school_memberships (user_id, school_id, role) values ('${id}', '${EMPTY}00', '${role}') on conflict do nothing`);
    });
    sql(`update schools set owner_id = '${EMPTY}11' where id = '${EMPTY}00'`);
  };

  if (process.env.WALK_SHOTS) fs.mkdirSync(path.join(SHOTS, "walk"), { recursive: true });
  // What is refused on purpose, and said so on the page.
  const FINE = [
    [/./, /^404 GET \/api\/me\/schools\/locate$/], // "is it another of my schools'?": no
    [/^owner \/notifications/, /^another school's content: QX_/], // notices belong to the account, not to a school
    [/\/chat/, /^English on a \w+ page: "General"$/], // the channel's own name
    [/^visitor .*\/invite\//, /^404 GET \/api\/invitations?\//], [/\/verify\/NOPE/, /^404 GET/],
    [/^visitor .*\/(nowhere-at-all)/, /^404 GET \/api\/schools\//],
    [/^(second admin|a super admin \w+ing a school).* \/(ownership-transfer|dashboard\/admin\/danger-zone)/, /^403 GET/], // only the owner and the one they chose
    [/^owner \/ownership-transfer/, /^404 GET \/api\/ownership-transfers\//],
    [/^a suspended student /, /^403 (GET|POST \/api\/activity-log)/],
    [/\/bulk-import /, /^English on a \w+ page: "email"$/], // the column's name in the file
    [/\/admin\/certificates /, /^English on a \w+ page: "This is to certify/], // the standard text of the certificate itself: a decision for the owner
    [/^(a student of two schools \/alpha|no school \/alpha\/apply)/, /^another school's content/], // the public pages of any school
    [/^no school \/help-sessions/, /^403 GET/], // help is between people of one school
    [/^a super admin viewing a school/, /^(403 POST \/api\/(admissions\/settings|parent-digest)\/preview|says it couldn't load)$/], // read-only view refuses every POST, previews too: a decision for the owner
  ];
  const names = ["visitor", "owner", "second admin", "teacher", "staff", "student", "parent", "a student of two schools", "a parent in two schools", "no school", "a suspended student", "super admin", "supervisor", "a super admin viewing a school (read only)", "a super admin assisting a school", "the admin of a new, empty school", "a new school's teacher, student and parent"];
  for (const [i, who] of names.entries()) {
    const pairs = process.env.WALK_ALL ? PAIRS : [PAIRS[i % PAIRS.length]];
    for (const [dev, lang] of pairs) {
      setWorld("multi");
      await check(`walk: every page as ${who} (${dev}, ${lang})`, async () => {
        const me = PEOPLE()[who];
        const issues = [];
        const log = (s) => { if (process.env.WALK_LOG) fs.appendFileSync(process.env.WALK_LOG, `${s}\n`); };
        if (me.suspended) sql(`update profiles set is_suspended = true where id = '${u(me.as)}'`);
        if (me.empty) makeEmpty();
        const english = lang === "en" ? new Set() : leftovers(lang);
        for (const [as, list] of [[me.as, me.pages], ...(me.also ?? [])]) {
          const queue = [...list];
          await Promise.all([1, 2, 3].map(async () => {
            let { c, page } = await tab(as, dev, lang, me.inside);
            try {
              let opened = 0;
              for (let p = queue.shift(); p; p = queue.shift()) {
                // 300 calls a minute per sign-in: nobody opens pages this fast, so the walk signs in again now and then.
                if (++opened % 6 === 0) { await c.close(); await new Promise((r) => setTimeout(r, 1100)); ({ c, page } = await tab(as, dev, lang, me.inside)); }
                const line = await look({ page, c, p, who: me.also ? `${who} (${as})` : who, sees: me.sees, lang, english, dev, log }).catch((e) => `${who} ${p}: ${e.message.split("\n")[0]}`);
                if (!line) continue;
                const [head, ...rest] = line.split("]"); const tail = rest.join("]").replace(/^[^:]*: /, "");
                const left = tail.split(" | ").filter((b) => !FINE.some(([w, x]) => w.test(line) && x.test(b)));
                if (left.length) issues.push(`${head}] ${left.join(" | ")}`);
              }
            } finally { c.__problems.length = 0; await c.close(); }
          }));
        }
        expect(issues.length === 0, `${issues.length} pages:\n     ${issues.join("\n     ")}`);
      });
      setWorld("core");
    }
  }

  // Every button of the people whose pages differ most; what is refused on purpose is in buttons.mjs.
  for (const [who, dev, lang] of [["visitor", "iPhone SE", "en"], ["owner", "Desktop", "en"], ["teacher", "iPhone 13", "en"], ["student", "iPhone SE", "en"], ["parent", "iPhone 13", "en"], ["super admin", "Desktop", "en"], ["no school", "iPhone SE", "en"], ["a super admin assisting a school", "Desktop", "en"]]) {
    setWorld("multi");
    await check(`buttons: every button as ${who} (${dev}) does something, its box has a name, takes and gives back the keyboard, and a refused change is said`, async () => {
      const me = PEOPLE()[who], issues = [], shell = new Set(), queue = [...me.pages].filter((p) => !process.env.BUTTONS_PAGE || p.includes(process.env.BUTTONS_PAGE));
      await Promise.all([1, 2, 3].map(async () => {
        for (let p = queue.shift(); p; p = queue.shift()) {
          const { c, page } = await tab(me.as, dev, lang, me.inside);
          page.setDefaultTimeout(8000);
          const found = await pressAll({ page, c, url: BASE + p, settle, shell }).catch((e) => [`stopped: ${e.message.split("\n")[0]}`]);
          if (process.env.WALK_LOG) fs.appendFileSync(process.env.WALK_LOG, `BUTTONS ${who} ${p}: ${found.join(" | ") || "ok"}\n`);
          for (const x of found) issues.push(`${p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")}: ${x}`);
          c.__problems.length = 0;
          await c.close();
          await new Promise((r) => setTimeout(r, 1100));
        }
      }));
      expect(issues.length === 0, `${issues.length}:\n     ${issues.join("\n     ")}`);
    });
    setWorld("core");
  }

  // The server answers who one is and nothing else: a page says that it couldn't load, and never
  // "nothing here yet", which reads as "it is all gone" or "there is nothing to do".
  // Standing explanations that say "no" or "nothing" whatever the reads answered.
  const STANDING = ["nothing else is needed", "No payment processor is connected yet", "They belong to no school", "Nothing was changed", "No bio added yet",
    "haven't chosen a language for themselves", "nothing they shouldn't", "No school sees another's records", "No patchwork of spreadsheets"];
  const KNOWN = /^\/api\/(notes|notifications\/unread-count|permissions\/my|me\/email-verification|auth\/me|me\/(memberships|active-school|schools)|schools\/[^/]+|platform\/status|features?|presence)/;
  // `half`: who one is, the courses and the course itself can be read, and what is in them can't.
  const COURSES = /^\/api\/(courses(\/my|\/[0-9a-f-]{36})?|programs|users\/[0-9a-f-]{36})$/;
  for (const [who, dev, lang, half] of [["owner", "iPhone 13", "en"], ["teacher", "iPhone SE", "en"], ["student", "iPhone 13", "en"], ["parent", "iPhone SE", "en"], ["super admin", "Desktop", "en"], ["visitor", "iPhone 13", "en"], ["no school", "iPhone SE", "en"], ["teacher", "iPhone 13", "en", true], ["student", "iPhone SE", "en", true], ["owner", "Desktop", "en", true]]) {
    setWorld("multi");
    await check(`down: every page as ${who} (${dev}) when ${half ? "a course can be read and what is in it can't" : "nothing can be read"} says so, and never that there is nothing`, async () => {
      const me = PEOPLE()[who], issues = [], queue = [...me.pages].filter((p) => !/^\/(help\b|onboarding\/setup)/.test(p) && (!half || /course|grade|assign|quiz|resource|attend/.test(p))
        && !(who === "no school" && p === "/forum")); // no school, no forum: nothing is asked for
      sql(`update schools set applications_open = true where id = '${u("sA")}'`); // open, or the apply page is only the waiting list
      await Promise.all([1, 2, 3].map(async () => {
        for (let p = queue.shift(); p; p = queue.shift()) {
          const { c, page } = await tab(me.as, dev, lang, me.inside);
          const refused = [];
          await page.route((x) => x.pathname.startsWith("/api/"), (r) => {
            const x = new URL(r.request().url());
            if (r.request().method() !== "GET" || KNOWN.test(x.pathname) || (half && COURSES.test(x.pathname))) return r.fallback();
            // The teachers of the course form (AdminCourses): said there, when it is open.
            if (!(p.endsWith("/admin/courses") && x.pathname === "/api/users")) refused.push(x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID"));
            return r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Service temporarily unavailable. Please try again."}' });
          });
          await page.goto(BASE + p, { waitUntil: "load" });
          await settle(page, /\/apply$/.test(p) ? 10000 : 6500); // the courses are asked for four times first
          const looks = () => page.evaluate((STANDING) => {
            const seen = (e) => e.getClientRects().length;
            const main = document.querySelector("main") ?? document.body;
            const words = STANDING.reduce((w, x) => w.replaceAll(x, " "), main.innerText.replace(/\s+/g, " "));
            return { said: [...document.querySelectorAll("[data-testid=load-failed],[role=alert],[data-sonner-toast]")].filter(seen).length > 0 || /couldn.t|could not|failed|went wrong|unavailable|try again/i.test(words),
              empty: [...new Set((words.match(/(?:\bNo |\bNothing |\bnobody |You (?:don.t|haven.t|have no)|haven.t|All caught up|\bnot? yet)[^.!?]{0,50}/gi) ?? []).map((x) => x.trim()))].slice(0, 5),
              loading: [...main.querySelectorAll(".animate-spin,.animate-pulse")].filter((e) => seen(e) && !e.textContent.trim()).length, blank: words.trim().length < 20, start: words.trim().slice(0, 300) };
          }, STANDING);
          const bad = [];
          const judge = async (where) => {
            const r = await looks(), what = [...new Set(refused)].slice(0, 4).join(", ");
            if (!refused.length) return;
            if (!r.said) bad.push(`${where}nothing says that ${what} couldn't be read (it reads: ${r.start})`);
            if (r.empty.length) bad.push(`${where}"${r.empty.join('" "')}"`);
            if (r.loading) bad.push(`${where}still loading (${r.loading})`);
            if (r.blank) bad.push(`${where}blank`);
          };
          await judge("");
          // Every tab of the page as well: it reads its own things.
          const tabs = page.locator("main [role=tab]:visible:not([disabled])"), n = p.includes("?tab=") ? 0 : await tabs.count();
          for (let i = 1; i < Math.min(n, 9); i++) {
            const name = (await tabs.nth(i).innerText().catch(() => "")).trim();
            refused.length = 0;
            await tabs.nth(i).click({ timeout: 2000 }).catch(() => {});
            await settle(page, 3500);
            await judge(`[${name}] `);
          }
          const line = `${who} ${p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")}: ${bad.join(" | ")}`;
          if (process.env.WALK_LOG) fs.appendFileSync(process.env.WALK_LOG, `DOWN ${line || "ok"}\n`);
          if (bad.length) issues.push(line);
          c.__problems.length = 0;
          await c.close();
        }
      }));
      expect(issues.length === 0, `${issues.length}:\n     ${issues.join("\n     ")}`);
    });
    setWorld("core");
  }

  await check("walk: every page in Router.tsx is on somebody's walk", async () => {
    const all = Object.values(PEOPLE()).flatMap((p) => [...p.pages, ...(p.also ?? []).flatMap(([, l]) => l)]).map((p) => p.split("?")[0]);
    const missing = routesOf(WEB).filter((r) => {
      const re = new RegExp(`^${r.replace(/:\w+/g, "[^/]+")}$`);
      return !all.some((p) => re.test(p));
    });
    expect(missing.length === 0, `never opened: ${missing.join(", ")}`);
  });
}
