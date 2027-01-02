// What the public (signed-out) routes return, and the platform's fail-closed
// settings: school lookups, the public course list, the public pages' other
// reads, CORS (ALLOWED_ORIGINS and a school's verified custom domain), the
// cron secret and the Stripe webhook secret; a suspended school is hidden
// from the public (platform staff may preview it).
//   node suites/public/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { tokenFor } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

// The core world plus platform staff: a super admin, a supervisor with the
// default permission (suspending schools implies seeing them) and one who
// may only read analytics.
const seedObject = () => {
  const S = coreSeed();
  S.profiles.push(
    { id: "superP", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "supDefault", role: "platform_supervisor", school_id: null, first_name: "Dee", last_name: "Fault", email: "supd@x.test" },
    { id: "supAnalytics", role: "platform_supervisor", school_id: null, first_name: "Ana", last_name: "Lytics", email: "supa@x.test" },
  );
  return S;
};
const ctx = await makeCtx({ name: "public", seedObject });
const { call, check, expect, ok, sql, A, base } = ctx;
const u = (a) => A.toU.get(a) ?? a;

async function raw(method, p, { headers = {}, body } = {}) {
  const h = { "X-Forwarded-For": `10.88.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  const r = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  return { status: r.status, text: await r.text(), headers: r.headers };
}
/** Alpha has an owner, a custom domain and internal settings that must stay private. */
function privateAlpha(domainStatus = "verified") {
  sql(`update schools set owner_id = '${u("adminA")}', custom_domain = 'alpha-school.test', custom_domain_status = '${domainStatus}',
         assignment_routing = '{"mode":"admin","reviewer_id":"${u("adminA")}"}', custom_css = '.hero{color:red}', tagline = 'QX_public_tagline'
       where id = '${u("sA")}'`);
}
const PRIVATE_SCHOOL_KEYS = ["ownerId", "owner_id", "customDomain", "custom_domain", "customDomainStatus", "custom_domain_status", "assignment_routing", "assignmentRouting"];

await check("public school lookups (/schools/:slug, /schools/slug/:slug, /schools/by-domain): branding only, no owner, pending domain or internal settings", async () => {
  privateAlpha("approved");
  for (const p of ["/schools/alpha", "/schools/slug/alpha"]) {
    const r = await raw("GET", p);
    expect(r.status === 200, `${p}: ${r.status} ${r.text.slice(0, 200)}`);
    const j = JSON.parse(r.text);
    expect(j.name === "Alpha" && j.tagline === "QX_public_tagline" && j.custom_css === ".hero{color:red}", `${p}: the public page still gets its branding: ${r.text.slice(0, 300)}`);
    const leaked = PRIVATE_SCHOOL_KEYS.filter((k) => k in j);
    expect(leaked.length === 0, `${p} answers private fields to anyone: ${leaked.join(", ")}`);
    expect(!r.text.includes(u("adminA")), `${p} carries the owner's account id`);
    expect(!r.text.includes("alpha-school.test"), `${p} reveals a custom domain not verified yet`);
  }
  privateAlpha("verified");
  const d = await raw("GET", "/schools/by-domain/alpha-school.test");
  expect(d.status === 200, `by-domain: ${d.status}`);
  const dj = JSON.parse(d.text);
  expect(dj.slug === "alpha", "by-domain finds the school's slug");
  const leaked = PRIVATE_SCHOOL_KEYS.filter((k) => k !== "customDomain" && k in dj);
  expect(leaked.length === 0 && !d.text.includes(u("adminA")), `by-domain answers private fields: ${leaked.join(", ")}`);
  // The school's own admin still reads everything from /schools/my.
  const mine = ok(await call("GET", "/schools/my", "adminA"), "own school");
  expect([u("adminA"), "adminA"].includes(mine.ownerId) && mine.customDomain === "alpha-school.test", `the admin's own view keeps owner and domain: ${JSON.stringify([mine.ownerId, mine.customDomain])}`);
});

await check("public course list (/courses/public): published courses of a live school, only the fields the public pages show", async () => {
  sql(`update courses set created_by = '${u("adminA")}', attendance_weight_percent = 25 where id = '${u("cA")}'`);
  sql(`insert into courses (id, school_id, teacher_id, title, is_published) values (gen_random_uuid(), '${u("sA")}', '${u("tA")}', 'QX_draft_course', false)`);
  const r = await raw("GET", `/courses/public?school_id=${u("sA")}`);
  expect(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
  const rows = JSON.parse(r.text);
  expect(rows.some((c) => c.title === "Biology") && rows.every((c) => c.schoolId === u("sA")), "Alpha's published courses only");
  expect(!r.text.includes("QX_draft_course"), "a draft course is listed publicly");
  const bio = rows.find((c) => c.title === "Biology");
  expect(bio.teacherName === "Tom Teach" && bio.studentCount === 2, `what the pages show is kept: ${JSON.stringify(bio)}`);
  const staffOnly = ["createdBy", "createdByName", "teacherId", "attendanceWeightPercent", "createdAt", "termId"].filter((k) => k in bio);
  expect(staffOnly.length === 0, `staff-only course fields answered to anyone: ${staffOnly.join(", ")}`);
  for (const who of ["adminA", "tA"]) expect(!r.text.includes(u(who)), `the public list carries ${who}'s account id`);
  expect(!r.text.includes("Ada Admin"), "the public list names who created the course");
  // An archived school has no public page, nor courses; a malformed id is a 404, not a database error.
  sql(`update schools set deleted_at = now() where id = '${u("sB")}'`);
  const gone = await raw("GET", `/courses/public?school_id=${u("sB")}`);
  expect(gone.status === 404 && !gone.text.includes("Beta Course"), `archived school's courses: ${gone.status} ${gone.text.slice(0, 120)}`);
  const bad = await raw("GET", `/courses/public?school_id=not-a-uuid`);
  expect(bad.status === 404, `malformed school id: ${bad.status} ${bad.text.slice(0, 120)}`);
});

await check("signed-out reads used by the public pages never contain an e-mail address or a person's account id", async () => {
  privateAlpha("verified");
  sql(`update courses set created_by = '${u("adminA")}', program_id = null where id = '${u("cA")}'`);
  const people = ["adminA", "adminB", "tA", "tA2", "tB", "s1", "s2", "p1"].map(u);
  for (const p of ["/schools", "/schools/alpha", "/schools/slug/alpha", "/schools/by-domain/alpha-school.test", `/courses/public?school_id=${u("sA")}`,
    `/schools/${u("sA")}/standalone-courses`, `/schools/${u("sA")}/admissions/public`, `/schools/${u("sA")}/application-form`]) {
    const r = await raw("GET", p);
    expect(r.status < 500, `${p}: ${r.status}`);
    expect(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/.test(r.text), `${p} contains an e-mail address: ${(r.text.match(/[^"]*@[^"]*/) ?? [""])[0]}`);
    const ids = people.filter((id) => r.text.includes(id));
    expect(ids.length === 0, `${p} contains account ids: ${ids.join(", ")}`);
  }
});

await check("unknown and archived schools answer the same 404 (no way to tell an archived slug from one never used)", async () => {
  sql(`update schools set deleted_at = now() where id = '${u("sB")}'`);
  for (const p of ["/schools/beta", "/schools/slug/beta", "/schools/no-such-school-xyz", "/schools/slug/no-such-school-xyz"]) {
    const r = await raw("GET", p);
    expect(r.status === 404 && JSON.parse(r.text).error === "School not found", `${p}: ${r.status} ${r.text.slice(0, 120)}`);
  }
});

await check("CORS: ALLOWED_ORIGINS and a school's verified custom domain are allowed; any other site is refused and never reflected", async () => {
  privateAlpha("verified");
  const body = { email: "visitor@x.test", code: "000000" };
  // The app on its own address (ALLOWED_ORIGINS).
  const own = await raw("POST", "/guest-applications/verify-code", { headers: { Origin: "http://localhost:3000" }, body });
  expect(own.status !== 403, `the app's own origin is refused: ${own.status} ${own.text.slice(0, 120)}`);
  // The same app served on Alpha's verified custom domain: the browser sends
  // that Origin on every write, even to its own address.
  // The live site and its Replit address: allowed although ALLOWED_ORIGINS doesn't name them.
  for (const site of ["https://solomonquest.com", "https://solomonquest.replit.app"]) {
    const r = await raw("POST", "/guest-applications/verify-code", { headers: { Origin: site }, body });
    expect(r.status !== 403 && r.headers.get("access-control-allow-origin") === site, `${site}: ${r.status} ${r.headers.get("access-control-allow-origin")}`);
  }
  for (const near of ["https://evilsolomonquest.com", "https://solomonquest.com.evil.test", "https://other.replit.app", "http://solomonquest.com"]) {
    expect((await raw("POST", "/guest-applications/verify-code", { headers: { Origin: near }, body })).status === 403, `${near} is accepted`);
  }
  const custom = await raw("POST", "/guest-applications/verify-code", { headers: { Origin: "https://alpha-school.test" }, body });
  expect(custom.status !== 403 && custom.headers.get("access-control-allow-origin") === "https://alpha-school.test",
    `a verified custom domain's writes are refused: ${custom.status} ${custom.text.slice(0, 120)}`);
  const pre = await raw("OPTIONS", "/guest-applications/verify-code", { headers: { Origin: "https://alpha-school.test", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,authorization" } });
  expect(pre.status < 300 && pre.headers.get("access-control-allow-origin") === "https://alpha-school.test", `preflight from the custom domain: ${pre.status}`);
  // http, a port, a path-ish or look-alike address, another site: refused, never reflected.
  for (const origin of ["http://alpha-school.test", "https://alpha-school.test:8443", "https://ALPHA-school.test.", "https://evil.test", "https://alpha-school.test.evil.test", "https://xalpha-school.test", "null"]) {
    const r = await raw("POST", "/guest-applications/verify-code", { headers: { Origin: origin }, body: { email: "visitor@x.test", code: "000000" } });
    expect(r.status === 403 && r.headers.get("access-control-allow-origin") !== origin, `${origin}: ${r.status} acao=${r.headers.get("access-control-allow-origin")}`);
    expect(!/at .*:\d+:\d+/.test(r.text), "no stack in the refusal");
  }
});

await check("custom domain: a school can't ask for the platform's own address", async () => {
  sql(`update schools set owner_id = '${u("adminA")}' where id = '${u("sA")}'`);
  for (const domain of ["solomonquest.com", "www.solomonquest.com", "SolomonQuest.replit.app"]) {
    const r = await call("POST", `/schools/${u("sA")}/custom-domain/request`, "adminA", { domain });
    expect(r.status === 400, `${domain}: ${r.status} ${JSON.stringify(r.json)?.slice(0, 160)}`);
  }
});

await check("CORS: a custom domain not verified yet (approved, waiting for DNS) is refused", async () => {
  privateAlpha("approved");
  const r = await raw("POST", "/guest-applications/verify-code", { headers: { Origin: "https://alpha-school.test" }, body: { email: "visitor@x.test", code: "000000" } });
  expect(r.status === 403 && r.headers.get("access-control-allow-origin") === null, `approved, not verified: ${r.status}`);
});

await check("CORS: an archived school's custom domain is refused", async () => {
  privateAlpha("verified");
  sql(`update schools set deleted_at = now() where id = '${u("sA")}'`);
  const r = await raw("POST", "/guest-applications/verify-code", { headers: { Origin: "https://alpha-school.test" }, body: { email: "visitor@x.test", code: "000000" } });
  expect(r.status === 403, `an archived school's domain: ${r.status}`);
});

await check("cron route fails closed: no secret configured -> 404, missing or wrong secret -> 401, nothing runs", async () => {
  const saved = process.env.CRON_SECRET;
  try {
    expect((await raw("POST", "/internal/run-scheduled")).status === 401, "no header");
    expect((await raw("POST", "/internal/run-scheduled", { headers: { "X-Cron-Secret": "wrong" } })).status === 401, "wrong secret");
    expect((await raw("POST", "/internal/run-scheduled", { headers: { "X-Cron-Secret": saved + "x" } })).status === 401, "near miss");
    delete process.env.CRON_SECRET;
    expect((await raw("POST", "/internal/run-scheduled", { headers: { "X-Cron-Secret": "" } })).status === 404, "unset secret: the route doesn't exist");
    expect((await raw("POST", "/internal/run-scheduled", { headers: { "X-Cron-Secret": "undefined" } })).status === 404, "unset secret, guessed value");
  } finally {
    process.env.CRON_SECRET = saved;
  }
  expect((await raw("POST", "/internal/run-scheduled", { headers: { "X-Cron-Secret": saved } })).status === 200, "the right secret runs it");
});

await check("Stripe webhook fails closed without saying why: no webhook secret (400/503), a bad signature or no signature (400) -> refused with a generic message", async () => {
  const saved = { key: process.env.STRIPE_SECRET_KEY, wh: process.env.STRIPE_WEBHOOK_SECRET };
  const event = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", data: { object: { metadata: { type: "application_fee" } } } });
  try {
    process.env.STRIPE_SECRET_KEY = "sk_test_public_suite";
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const noSecret = await raw("POST", "/stripe/webhook", { headers: { "Stripe-Signature": "t=1,v1=abc" }, body: event });
    // Refused either way: 503 (the payments sweep: a server setting is missing,
    // Stripe retries until it is fixed) or 400; never accepted, never explained.
    expect(noSecret.status === 400 || noSecret.status === 503, `no webhook secret: ${noSecret.status}`);
    expect(!/STRIPE_|secret|not set/i.test(noSecret.text), `the refusal tells anyone how the server is configured: ${noSecret.text}`);
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_public_suite";
    const badSig = await raw("POST", "/stripe/webhook", { headers: { "Stripe-Signature": "t=1,v1=abc" }, body: event });
    expect(badSig.status === 400 && !/secret|expected signature|payload/i.test(badSig.text), `bad signature: ${badSig.status} ${badSig.text}`);
    const noSig = await raw("POST", "/stripe/webhook", { body: event });
    expect(noSig.status === 400, `no signature: ${noSig.status}`);
  } finally {
    if (saved.key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = saved.key;
    if (saved.wh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = saved.wh;
  }
});

await check("security headers on public API answers: nosniff, no x-powered-by, never cached, JSON", async () => {
  for (const p of ["/schools", "/schools/alpha", `/courses/public?school_id=${u("sA")}`, "/healthz"]) {
    const r = await raw("GET", p);
    const h = Object.fromEntries(r.headers);
    expect(/nosniff/.test(h["x-content-type-options"] ?? ""), `${p}: nosniff`);
    expect(!("x-powered-by" in h), `${p}: x-powered-by`);
    expect(/no-store/.test(h["cache-control"] ?? ""), `${p}: cache-control ${h["cache-control"]}`);
    expect(/application\/json/.test(h["content-type"] ?? ""), `${p}: content-type`);
  }
});

// ── A suspended school (schools.is_active = false) ──────────────────────────
function suspendAlpha() {
  privateAlpha("verified");
  sql(`update schools set is_active = false where id = '${u("sA")}'`);
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("supDefault")}', array['schools.toggle_active']), ('${u("supAnalytics")}', array['analytics.view'])`);
}
const SUSPENDED_READS = () => [
  "/schools/alpha", "/schools/slug/alpha", "/schools/by-domain/alpha-school.test", `/courses/public?school_id=${u("sA")}`,
  `/schools/${u("sA")}/standalone-courses`, `/schools/${u("sA")}/admissions/public`, `/schools/${u("sA")}/application-form`,
];

await check("suspended school: its page, custom domain, course list, apply and enroll data say 'temporarily unavailable' to the public, with nothing of the school", async () => {
  suspendAlpha();
  for (const p of SUSPENDED_READS()) {
    const r = await raw("GET", p);
    let j = null; try { j = JSON.parse(r.text); } catch { /* not JSON */ }
    expect(r.status === 403 && j?.code === "school_unavailable" && j?.error === "This school is temporarily unavailable.", `${p}: ${r.status} ${r.text.slice(0, 160)}`);
    expect(!/QX_public_tagline|Biology|History|\.hero\{/.test(r.text) && !("name" in j) && !("id" in j), `${p} still answers the school's content: ${r.text.slice(0, 200)}`);
  }
  // The custom domain still learns the slug, so it can open the school's page (which shows the notice).
  const d = JSON.parse((await raw("GET", "/schools/by-domain/alpha-school.test")).text);
  expect(d.slug === "alpha", `by-domain gives the slug: ${JSON.stringify(d)}`);
  // The home page's slideshow (the school directory) leaves it out; Beta is untouched.
  const list = JSON.parse((await raw("GET", "/schools")).text);
  expect(!list.some((x) => x.slug === "alpha") && list.some((x) => x.slug === "beta"), `home directory: ${list.map((x) => x.slug).join(",")}`);
  const beta = await raw("GET", "/schools/beta");
  expect(beta.status === 200, `another school is unaffected: ${beta.status}`);
});

await check("suspended school: signed-in people who aren't platform staff (another school's admin and student, the school's own admin, a supervisor without schools.view) get the same notice", async () => {
  suspendAlpha();
  for (const who of ["adminB", "sB1", "adminA", "s1", "p1", "supAnalytics"]) {
    for (const p of SUSPENDED_READS()) {
      const r = await call("GET", p, who);
      expect(r.status === 403 && r.json?.code === "school_unavailable", `${who} ${p}: ${r.status} ${JSON.stringify(r.json)?.slice(0, 120)}`);
    }
  }
});

await check("suspended school: platform staff who may see schools (super admin, a supervisor with the default permission) can still preview every part, marked inactive", async () => {
  suspendAlpha();
  for (const who of ["superP", "supDefault"]) {
    for (const p of SUSPENDED_READS()) {
      const r = await call("GET", p, who);
      expect(r.status === 200, `${who} ${p}: ${r.status} ${JSON.stringify(r.json)?.slice(0, 120)}`);
    }
    const page = (await call("GET", "/schools/slug/alpha", who)).json;
    expect(page.name === "Alpha" && page.isActive === false, `${who} preview: ${JSON.stringify(page).slice(0, 160)}`);
    const courses = (await call("GET", `/courses/public?school_id=${u("sA")}`, who)).json;
    expect(Array.isArray(courses) && courses.some((c) => c.title === "Biology"), `${who} course preview`);
  }
});

await check("suspended school: applying and enrolling stay refused, even when the request names it directly", async () => {
  suspendAlpha();
  const code = await raw("POST", "/guest-applications/send-code", { body: { email: "visitor@x.test", schoolId: u("sA") } });
  expect(code.status === 404 || code.status === 403, `guest code for a suspended school: ${code.status} ${code.text.slice(0, 120)}`);
  const enroll = await raw("POST", "/guest-enrollments", { body: { courseId: u("cA"), email: "visitor@x.test" } });
  expect(enroll.status >= 400 && enroll.status < 500, `guest enrolment in a suspended school: ${enroll.status} ${enroll.text.slice(0, 120)}`);
  // Lifting the suspension brings everything back.
  sql(`update schools set is_active = true where id = '${u("sA")}'`);
  for (const p of SUSPENDED_READS()) expect((await raw("GET", p)).status === 200, `after reactivation ${p}`);
});

// ── What goes wrong, in the language of the page (api-server i18n/errors.ts) ──
const LANGS = ["pt", "fr", "es", "sw"];
/** The same request once as other callers send it and once per language of a page. */
async function inEveryLanguage(method, p, who, body) {
  const auth = who ? { Authorization: `Bearer ${tokenFor(who)}` } : {};
  const out = {};
  for (const lang of ["", "en", ...LANGS]) {
    const r = await raw(method, p, { headers: { ...auth, ...(lang ? { "X-SQ-Lang": lang, "X-SQ-Zone": "America/Bogota" } : {}) }, body });
    out[lang || "none"] = { status: r.status, ...(JSON.parse(r.text || "null") ?? {}) };
  }
  return out;
}

await check("language: a refusal comes in the page's language, with the same status, code and names; without the header (or in English) nothing changes", async () => {
  const cases = [
    ["GET", "/courses/00000000-0000-4000-8000-00000000dead", "adminA", undefined, "Course not found", { es: "Curso no encontrado", fr: "Cours introuvable" }],
    ["POST", "/super-admin/platform-team/invite", "supDefault", { email: "x@x.test" }, null, {}],
    ["PATCH", `/users/${u("adminB")}/role`, "adminA", { role: "student" }, null, {}],
    ["GET", "/schools/slug/no-such-school", null, undefined, "School not found", { pt: "Escola não encontrada", sw: "Shule haijapatikana" }],
    ["GET", "/courses", null, undefined, null, {}],
  ];
  for (const [method, p, who, body, english, some] of cases) {
    const r = await inEveryLanguage(method, p, who, body);
    expect(r.none.status >= 400, `${method} ${p}: ${JSON.stringify(r.none)}`);
    if (english) expect(r.none.error === english, `${p} without the header: ${r.none.error}`);
    expect(r.en.error === r.none.error, `${p} in English changed: ${r.en.error}`);
    for (const l of LANGS) {
      expect(r[l].status === r.none.status && r[l].code === r.none.code, `${p} ${l}: ${JSON.stringify(r[l])} instead of ${JSON.stringify(r.none)}`);
      expect(typeof r[l].error === "string" && r[l].error && r[l].error !== r.none.error, `${p} in ${l} is still English: ${r[l].error}`);
      if (some[l]) expect(r[l].error === some[l], `${p} in ${l}: ${r[l].error}`);
    }
  }
  const junk = await raw("GET", "/schools/slug/no-such-school", { headers: { "X-SQ-Lang": "__proto__" } });
  expect(JSON.parse(junk.text).error === "School not found", `a language that doesn't exist: ${junk.text}`);
});

await check("language: names, numbers and dates inside a sentence stay, the sentence around them is translated", async () => {
  const opens = new Date(Date.now() + 3 * 86400_000).toISOString();
  const asg = "00000000-0000-4000-8000-0000000a5516";
  sql(`insert into assignments (id, course_id, title, is_published, points_possible, available_from) values ('${asg}', '${u("cA")}', 'Later', true, 10, '${opens}')`);
  const s = await inEveryLanguage("POST", `/assignments/${asg}/submissions`, "s1", { content: "x" });
  expect(s.none.code === "not_open_yet" && s.none.error.includes("This opens on"), `not open yet: ${JSON.stringify(s.none)}`);
  const day = String(Number(new Intl.DateTimeFormat("en", { day: "numeric", timeZone: "America/Bogota" }).format(new Date(opens))));
  for (const l of LANGS) expect(s[l].opensAt === s.none.opensAt && !/T\d\d:|\{\{/.test(s[l].error) && s[l].error.includes(day), `${l}: ${s[l].error}`);
  const b = await inEveryLanguage("POST", "/bulk-import/courses/validate", "adminA", { rows: [{ title: "Uno", code: "X1", teacher_email: "nobody@x.test" }] });
  expect(b.none.status === 200 && JSON.stringify(b.none).includes("No teacher with email nobody@x.test"), `import: ${JSON.stringify(b.none).slice(0, 400)}`);
  for (const l of LANGS) expect(JSON.stringify(b[l]).includes("nobody@x.test") && !JSON.stringify(b[l]).includes("No teacher with email"), `import rows in ${l}: ${JSON.stringify(b[l]).slice(0, 300)}`);
  const v = await inEveryLanguage("PUT", `/schools/${u("sA")}/branding`, "adminA", { stats: [{ label: "x".repeat(60), value: "1" }] });
  expect(v.none.status === 400 && /^Stat label must be 40 characters/.test(v.none.error), `branding: ${JSON.stringify(v.none)}`);
  expect(v.es.error === "Nombre de la cifra: como máximo 40 caracteres", `branding in Spanish: ${v.es.error}`);
});

await check("language: a message of the database, a parser or a technical field is never shown in another language: the general sentence for that failure is", async () => {
  const token = { Authorization: `Bearer ${tokenFor("adminA")}` };
  for (const l of LANGS) {
    const bad = await raw("POST", "/courses", { headers: { ...token, "X-SQ-Lang": l }, body: "{not json" });
    const j = JSON.parse(bad.text);
    expect(bad.status === 400 && !/JSON|token|position|property/i.test(j.error), `${l}: ${bad.text}`);
    const field = await raw("POST", "/reminders", { headers: { ...token, "X-SQ-Lang": l }, body: { message: "x" } });
    expect(field.status >= 400 && !/send_at|required/i.test(JSON.parse(field.text).error), `${l}: ${field.text}`);
  }
});

await check("language: what people wrote is never translated, and an answer that worked keeps every field", async () => {
  const mine = { target_role: "teacher", message: "Homework is required", send_at: new Date(Date.now() + 86400_000).toISOString() };
  const r = await inEveryLanguage("POST", "/reminders", "adminA", mine);
  expect(r.none.status < 300 && r.none.message === mine.message, `reminder: ${JSON.stringify(r.none)}`);
  for (const l of LANGS) expect(r[l].message === mine.message && JSON.stringify(Object.keys(r[l])) === JSON.stringify(Object.keys(r.none)), `${l} changed what was written: ${JSON.stringify(r[l])}`);
});

await check("language: the limits and guards that answer before any route speak it too", async () => {
  const ip = { "X-Forwarded-For": "10.89.7.7", "X-SQ-Lang": "es" };
  let last;
  for (let i = 0; i < 80; i++) {
    last = await raw("POST", "/transcripts/verify", { headers: ip, body: { code: "NOPE" } });
    if (last.status === 429) break;
  }
  expect(last.status === 429 && /Demasiad/.test(JSON.parse(last.text).error), `limit: ${last.status} ${last.text}`);
  const view = await raw("POST", "/courses", { headers: { Authorization: `Bearer ${tokenFor("superP")}`, "X-View-Session": "nope", "X-SQ-Lang": "fr" }, body: { title: "x" } });
  expect(view.status === 403 && !/Nothing|read only|valid\./.test(JSON.parse(view.text).error), `guard: ${view.status} ${view.text}`);
});

const failed = ctx.finish();
process.exit(failed ? 1 : 0);
