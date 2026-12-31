// Public pages on phones, the installed app and shared devices: the BUILT web
// app (vite preview of artifacts/solomonquest/dist/public) in real Chromium
// with phone emulation, against the REAL API and database of the real-stack
// harness (tests/realstack). Run through tests/ui/run.sh (see tests/README.md).
//   node tests/ui/run.mjs [filter]
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn, execSync } from "node:child_process";
import { makeCtx } from "../realstack/realctx.mjs";
import { seedObject as coreSeed } from "../realstack/suites/seed-core.mjs";
import { tokenFor, sql } from "../realstack/harness.mjs";
import { seedObject as multiSeed } from "../realstack/suites/multi-owner/world.mjs";
import { journeys } from "./journeys.mjs";
import { againJourneys } from "./again.mjs";
import { docsJourneys } from "./docs.mjs";
import { lockJourneys } from "./lock.mjs";
import { staffJourneys } from "./staff.mjs";
import { courseFormJourneys } from "./course-form.mjs";
import { callJourneys } from "./calls.mjs";
import { severalRolesJourneys } from "./several-roles.mjs";
import { rolesUsedJourneys } from "./roles-used.mjs";
import { decisionsJourneys } from "./decisions.mjs";
import { rolesLiveJourneys } from "./roles-live.mjs";
import { inviteCoursesJourneys } from "./invite-courses.mjs";
import { permissionsJourneys } from "./permissions.mjs";
import { waitlistJourneys } from "./waitlist.mjs";
import { schoolDayJourneys } from "./school-day.mjs";
import { bellJourneys } from "./bell.mjs";
import { prerequisiteJourneys } from "./prerequisites.mjs";
import { keepJourneys } from "./keep.mjs";
import { keptJourneys } from "./kept.mjs";
import { agreedJourneys } from "./agreed.mjs";
import { controlsJourneys } from "./platform-controls.mjs";
import { wordsJourneys } from "./words.mjs";
import { reachJourneys } from "./reach.mjs";
import { formsJourneys } from "./forms.mjs";
import { classworkJourneys } from "./classwork.mjs";
import { lateJourneys } from "./late.mjs";
import { stepJourneys } from "./steps.mjs";
import { freshJourneys } from "./fresh.mjs";
import { walkJourneys } from "./walk.mjs";
import { markingJourneys } from "./marking.mjs";
import { round5Journeys } from "./round5.mjs";
import { leftOpenJourneys } from "./left-open.mjs";
import { quizJourneys, attendanceJourneys, viewAsJourneys, quizSeed } from "./nothing-lost.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, "../..");
const WEB = path.join(REPO, "artifacts/solomonquest");
const SHOTS = path.join(HERE, "out");
fs.mkdirSync(SHOTS, { recursive: true });
if (!fs.existsSync(path.join(WEB, "dist/public/index.html"))) {
  console.error("No web build: run `pnpm run build` first.");
  process.exit(1);
}

// Playwright: the repo doesn't depend on it (CI installs it globally, see checks.yml).
function loadPlaywright() {
  const from = [process.env.PLAYWRIGHT_FROM, path.join(REPO, "package.json")];
  try { from.push(path.join(execSync("npm root -g", { encoding: "utf8" }).trim(), "noop.js")); } catch { /* no npm */ }
  for (const f of from.filter(Boolean)) {
    try { return createRequire(f)("playwright"); } catch { /* next */ }
  }
  console.error("Playwright not found: npm install -g playwright@1.63.0 && npx playwright install chromium");
  process.exit(1);
}
const { chromium, devices } = loadPlaywright();

// The world: the core seed, a live course, an assignment, a super admin and a
// platform supervisor with only the default permission.
const DAY = 86400000;
// The journeys (journeys.mjs) run in the multi-owner world: people with different roles in several schools.
let WORLD = "core";
const seedObject = () => {
  if (WORLD === "multi") {
    const M = multiSeed();
    M.profiles.push(
      { id: "superP", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
      { id: "supP", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
      { id: "orphan", role: "student", school_id: null, first_name: "Orla", last_name: "Noschool", email: "orphan@x.test" },
    );
    return M;
  }
  const S = coreSeed();
  S.profiles.push(
    { id: "superP", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "supP", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "adminP2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "adminp2@x.test" },
  );
  S.assignments.push({ id: "essay", course_id: "cA", title: "QX_essay", is_published: true, points_possible: 100, due_date: new Date(Date.now() + 5 * DAY).toISOString() });
  return quizSeed(S);
};
// The web app's own address must be an allowed origin, or the API refuses every
// write the page makes (browsers send Origin on POST/PUT/PATCH/DELETE): pick the
// preview's port before the API starts.
const port = await new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
process.env.ALLOWED_ORIGINS = `http://127.0.0.1:${port}`;
const ctx = await makeCtx({ name: "ui", seedObject, afterSeed: () => {
  if (WORLD === "multi") sql(`update schools set owner_id = (select id from profiles where email = 'own@x.test')`);
  sql(`insert into platform_supervisor_permissions (user_id, permissions) select id, array['schools.toggle_active'] from profiles where email = 'sup@x.test' on conflict do nothing`);
  // adminA owns Alpha; adminP2 is its second admin (the owner's powers check).
  if (WORLD !== "multi") sql(`update schools set owner_id = (select id from profiles where email = 'adminA@x.test') where slug = 'alpha'`);
} });
const { check, expect, A } = ctx;
const GW = process.env.SUPABASE_URL;
const API = ctx.base.replace(/\/api$/, "");
const u = (a) => A.toU.get(a) ?? a;

// vite preview of the built app, on the port chosen above.
const preview = spawn(process.execPath, [path.join(WEB, "node_modules/vite/bin/vite.js"), "preview", "--config", "vite.config.ts", "--port", String(port), "--strictPort", "--host", "127.0.0.1", ...(process.env.UI_DIST ? ["--outDir", process.env.UI_DIST] : [])], { cwd: WEB, stdio: ["ignore", "pipe", "pipe"] });
const BASE = `http://127.0.0.1:${port}`;
for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + "/")).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
const SB_KEY = (() => {
  // supabase-js keeps the session under sb-<project ref>-auth-token.
  const env = fs.readFileSync(path.join(WEB, ".env.local"), "utf8");
  return `sb-${new URL(env.match(/VITE_SUPABASE_URL=(.*)/)[1].trim()).hostname.split(".")[0]}-auth-token`;
})();

const browser = await chromium.launch();
const PHONES = {
  "iPhone SE": { ...devices["iPhone SE"], viewport: { width: 320, height: 568 } },
  "iPhone 13": devices["iPhone 13"],
  "Pixel 7": devices["Pixel 7"],
};
const DEVICES = { ...PHONES, Desktop: { viewport: { width: 1280, height: 900 } } };
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const RAW_KEY = /(?<![\w/@.-])(?:admin|auth|public|schools|schoolSite|school|common|layout|ui|nav|teacher|student|parent|help|apply|standalone|onboarding|system|giving|superAdmin)\.[a-z][A-Za-z0-9]*\.[a-zA-Z][A-Za-z0-9._]*(?![\w/-])/g;

/** A browser context wired to the real API and gateway; nothing else on the internet is reachable. */
async function newContext(dev, { lang = "en", sw = "block", dismissInstall = true, tz = undefined } = {}) {
  // tz: the device's time zone (a date-only value read as UTC midnight shows the day before in the Americas).
  const c = await browser.newContext({ ...DEVICES[dev], serviceWorkers: sw, reducedMotion: "reduce", ...(tz ? { timezoneId: tz } : {}) });
  await c.addInitScript(([l, dismiss]) => {
    try {
      localStorage.setItem("sq_locale", l);
      if (dismiss) localStorage.setItem("sq_install_dismissed_until", String(Date.now() + 86400000));
      for (const x of ["admin", "teacher", "staff", "student", "parent", "super_admin", "platform_supervisor"]) localStorage.setItem("tour_done_" + x, "true");
    } catch { /* storage blocked */ }
  }, [lang, dismissInstall]);
  await wire(c);
  return c;
}
/** Wires a context to the real API and gateway; nothing else on the internet is reachable. */
async function wire(c) {
  c.__problems = [];
  // Requests answered from here (the API and the auth gateway) would still get
  // through with the context "offline": no signal means no signal for them too.
  let offline = false;
  const setOffline = c.setOffline.bind(c);
  c.setOffline = async (v) => { offline = !!v; await setOffline(v); };
  await c.route(/^https?:\/\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (offline && !(url.host === `127.0.0.1:${port}` && !url.pathname.startsWith("/api/"))) return route.abort("internetdisconnected");
    if (url.host === `127.0.0.1:${port}` && url.pathname.startsWith("/api/")) {
      try {
        // The app's own origin is an allowed one in production; here the preview runs on a
        // free port the API was never told about, so a write from the page (a school
        // switch) was refused as "CORS not allowed". Name the origin the test API allows.
        const headers = { ...req.headers(), "x-forwarded-for": `10.44.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
        if (headers.origin) headers.origin = (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(",")[0].trim();
        const resp = await route.fetch({ url: API + url.pathname + url.search, headers });
        if (resp.status() >= 500) c.__problems.push(`api ${resp.status()} ${req.method()} ${url.pathname}`);
        return await route.fulfill({ response: resp }); // awaited: the page may close meanwhile
      } catch { return route.abort().catch(() => {}); }
    }
    if (url.host === `127.0.0.1:${port}`) return route.continue();
    if (/\.supabase\.co$/.test(url.hostname)) {
      if (req.method() === "OPTIONS") return route.fulfill({ status: 200, headers: CORS, body: "" });
      if (url.pathname.startsWith("/realtime")) return route.abort();
      try { const resp = await route.fetch({ url: GW + url.pathname + url.search }); return await route.fulfill({ response: resp, headers: { ...resp.headers(), ...CORS } }); } catch { return route.abort().catch(() => {}); }
    }
    return route.abort();
  });
  // The build names the live project: its realtime sockets never leave this machine (route() does not see WebSockets).
  await c.routeWebSocket(/^wss:/, (ws) => { ws.close(); });
  return c;
}
async function newPage(c) {
  const page = await c.newPage();
  page.on("pageerror", (e) => c.__problems.push("pageerror: " + e.message.split("\n")[0]));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR|WebSocket|realtime/i.test(m.text())) c.__problems.push("console: " + m.text().slice(0, 200)); });
  return page;
}
async function sessionFor(alias) {
  const token = tokenFor(alias);
  const user = await (await fetch(GW + "/auth/v1/user", { headers: { Authorization: `Bearer ${token}` } })).json();
  return { access_token: token, token_type: "bearer", expires_in: 7200, expires_at: Math.floor(Date.now() / 1000) + 7200, refresh_token: "r", user };
}
async function signInScript(c, alias) {
  const s = await sessionFor(alias);
  await c.addInitScript(([key, session, id]) => { localStorage.setItem("sq_lang_chosen_" + id, "1"); if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(session)); }, [SB_KEY, s, u(alias)]);
}
async function settle(page, ms = 700) {
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(ms);
}
/** Untranslated keys, undefined/NaN on screen, sideways scroll, small tap targets (phones), page errors. */
async function audit(page, c, label, { phone }) {
  const text = await page.evaluate(() => document.body.innerText);
  const raw = [...new Set(text.match(RAW_KEY) ?? [])];
  const junk = [...new Set(text.match(/\b(undefined|NaN|Invalid Date|\[object Object\])\b/g) ?? [])];
  const geo = await page.evaluate((isPhone) => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const small = [];
    if (isPhone) for (const el of document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=radio],[role=checkbox]")) {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === "hidden" || el.closest("[aria-hidden=true]") || el.classList.contains("sr-only")) continue;
      if (el.tagName === "A" && cs.display === "inline" && el.closest("p,li,span,label")) continue; // links inside text
      // A control may reach beyond its drawing with an invisible ::after (the switches do): that is what a thumb hits.
      const after = getComputedStyle(el, "::after");
      const w = after.position === "absolute" && after.content !== "none" ? Math.max(r.width, parseFloat(after.width) || 0) : r.width;
      const h = after.position === "absolute" && after.content !== "none" ? Math.max(r.height, parseFloat(after.height) || 0) : r.height;
      if (w < 24 || h < 24) small.push(`${el.tagName.toLowerCase()}[${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}] ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return { overflow, small: [...new Set(small)].slice(0, 6) };
  }, phone);
  const all = [...c.__problems.splice(0), ...raw.map((k) => "raw key: " + k), ...junk.map((j) => "on screen: " + j), ...(geo.overflow > 2 ? [`sideways scroll ${geo.overflow}px`] : []), ...geo.small.map((s) => "tap target < 24px: " + s)];
  expect(all.length === 0, `${label}: ${all.join(" | ")}`);
}
/** At the very bottom of the page, nothing tappable is hidden under a fixed bar. */
async function nothingUnderFixedBars(page, label) {
  const covered = await page.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((r) => setTimeout(r, 300));
    const bars = [...document.querySelectorAll("body *")].filter((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.position === "fixed" && r.height > 0 && r.height < window.innerHeight / 2 && r.bottom >= window.innerHeight - 2 && cs.display !== "none" && cs.visibility !== "hidden"; });
    const out = [];
    for (const el of document.querySelectorAll("a[href],button,input,select,textarea")) {
      if (bars.some((b) => b.contains(el))) continue;
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
      for (const b of bars) { const br = b.getBoundingClientRect(); if (r.bottom > br.top + 1 && r.top < br.bottom && r.right > br.left && r.left < br.right) out.push((el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 24)); }
    }
    return out.slice(0, 5);
  });
  expect(covered.length === 0, `${label}: under a fixed bar at the bottom of the page: ${covered.join(" | ")}`);
}

// ── 1. Every public page on three phones and a desktop, in English and French ──
const PUBLIC_PAGES = () => ["/", "/alpha", "/alpha/apply", `/alpha/enroll/${u("cA")}`, "/schools/alpha", "/auth/login", "/auth/register", "/onboarding/join", "/help", "/verify", "/applications/status"];
for (const dev of Object.keys(DEVICES)) {
  await check(`${dev}: public pages in English and French: no sideways scroll, raw keys, undefined/NaN, hidden controls or tiny tap targets`, async () => {
    for (const lang of ["en", "fr"]) {
      const c = await newContext(dev, { lang });
      try {
        const page = await newPage(c);
        for (const p of PUBLIC_PAGES()) {
          await page.goto(BASE + p, { waitUntil: "load" });
          await settle(page);
          await audit(page, c, `${lang} ${p} (top)`, { phone: dev !== "Desktop" });
          await nothingUnderFixedBars(page, `${lang} ${p}`);
          await audit(page, c, `${lang} ${p} (bottom)`, { phone: dev !== "Desktop" });
        }
      } finally { await c.close(); }
    }
  });
}

// ── 2. The home slideshow on phones: no gesture flips slides; the page never moves sideways ──
const line = (x0, y0, x1, y1, n = 8) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
async function touchPath(page, cdp, pts, stepMs) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pts[0][0], y: pts[0][1] }] });
  for (const [x, y] of pts.slice(1)) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] }); await page.waitForTimeout(stepMs); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
for (const dev of Object.keys(PHONES)) {
  await check(`${dev}: home slideshow: no flick or sideways swipe changes the slide (owner's rule: up/down only); Join/Create bar balanced`, async () => {
    const c = await newContext(dev);
    try {
      const page = await newPage(c);
      await page.goto(BASE + "/", { waitUntil: "load" });
      await settle(page, 1500);
      const bar = await page.evaluate(() => [...[...document.querySelectorAll('a[href="/onboarding/join"]')].map((a) => a.closest("div.fixed")).find(Boolean).querySelectorAll("a,button")].map((a) => { const r = a.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width, h: r.height }; }));
      const vw = await page.evaluate(() => window.innerWidth);
      expect(bar.length === 2 && Math.abs(bar[0].w - bar[1].w) < 1 && Math.abs(bar[0].l - (vw - bar[1].r)) < 1 && bar.every((b) => b.h >= 44), `bar: ${JSON.stringify(bar)}`);
      const active = () => page.evaluate(() => document.querySelector('[data-testid^="hero-slide-"][aria-hidden="false"]')?.getAttribute("data-testid"));
      const cdp = await c.newCDPSession(page);
      const centre = async () => { await page.getByTestId("hero-slideshow").scrollIntoViewIfNeeded(); await page.waitForTimeout(150); const b = await page.getByTestId("hero-slideshow").boundingBox(); const vh = await page.evaluate(() => window.innerHeight); return [b.x + b.width / 2, Math.max(b.y + 20, Math.min(b.y + b.height / 2, vh - 140))]; };
      let [cx, cy] = await centre();
      const start = await active();
      expect(start, "a slide is showing");
      for (const [dx, dy] of [[60, -320], [-70, -260], [45, 300], [-55, -400]]) {
        await touchPath(page, cdp, line(cx, cy, cx + dx, cy + dy, 5), 8);
        await page.waitForTimeout(150);
        expect((await active()) === start, `flick ${dx},${dy} changed the slide`);
        [cx, cy] = await centre();
      }
      // Swiping sideways was removed on purpose (arrows, dots and autoplay change slides).
      await touchPath(page, cdp, line(cx + 80, cy, cx - 80, cy + 12, 8), 20);
      await page.waitForTimeout(200);
      expect((await active()) === start, "a sideways swipe changed the slide");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && window.scrollX === 0), "no sideways page shift");
    } finally { await c.close(); }
  });
}

// ── 3. The install card never hides the home page's Join / Create buttons ──
for (const dev of Object.keys(PHONES)) {
  await check(`${dev}: the install card sits above the home page's Join / Create bar, never on it`, async () => {
    const c = await newContext(dev, { dismissInstall: false });
    try {
      const page = await newPage(c);
      await page.goto(BASE + "/", { waitUntil: "load" });
      if (dev === "Pixel 7") await page.evaluate(() => { const e = new Event("beforeinstallprompt"); e.prompt = async () => {}; e.userChoice = Promise.resolve({ outcome: "dismissed" }); window.dispatchEvent(e); });
      await settle(page);
      // The card waits for a second page (or 12 s): go to the help page and back.
      await page.evaluate(() => { history.pushState(null, "", "/help"); dispatchEvent(new PopStateEvent("popstate")); });
      await page.waitForTimeout(300);
      await page.evaluate(() => { history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
      await page.waitForSelector('[data-testid^="install-"]', { timeout: 15000 });
      await page.waitForTimeout(500);
      const overlap = await page.evaluate(() => {
        const card = document.querySelector('[data-testid^="install-"]').getBoundingClientRect();
        return [...[...document.querySelectorAll('a[href="/onboarding/join"]')].map((a) => a.closest("div.fixed")).find(Boolean).querySelectorAll("a,button")].map((b) => b.getBoundingClientRect()).filter((b) => b.bottom > card.top && b.top < card.bottom).length;
      });
      expect(overlap === 0, `the install card covers ${overlap} of the Join / Create buttons`);
    } finally { await c.close(); }
  });
}

// ── 4. The installed app: service worker, offline, first visit ──
await check("service worker: registered on the first visit, and that first visit is never reloaded under someone typing", async () => {
  const c = await newContext("Pixel 7", { sw: "allow" });
  try {
    const page = await newPage(c);
    let navigations = 0;
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations++; });
    await page.goto(BASE + "/auth/login", { waitUntil: "load" });
    await page.locator("input[type=email], input[name=email]").first().fill("typing@x.test");
    await page.waitForTimeout(4000);
    const regs = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
    expect(regs === 1, `service worker registrations after the first visit: ${regs}`);
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller), "the page is controlled (offline shell, asset cache)");
    expect(navigations === 1, `the first visit was reloaded ${navigations - 1} time(s)`);
    expect((await page.locator("input[type=email], input[name=email]").first().inputValue()) === "typing@x.test", "what was typed is still there");
  } finally { await c.close(); }
});

await check("offline: a page opened before still opens from the installed app's cache; back online it works again", async () => {
  const c = await newContext("iPhone 13", { sw: "allow" });
  try {
    const page = await newPage(c);
    await page.goto(BASE + "/help", { waitUntil: "load" });
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true), null, { timeout: 15000 });
    await page.reload({ waitUntil: "load" });
    await settle(page);
    const online = await page.evaluate(() => document.body.innerText.length);
    await c.setOffline(true);
    let offline = "";
    try {
      await page.goto(BASE + "/help", { waitUntil: "load", timeout: 15000 });
      await page.waitForTimeout(1500);
      offline = await page.evaluate(() => document.querySelector("#root")?.innerText ?? "");
    } catch (e) { offline = "navigation failed: " + e.message.split("\n")[0]; }
    expect(online > 50 && offline.length > 50 && !/navigation failed/.test(offline), `offline reload of /help: ${offline.slice(0, 120)}`);
    await c.setOffline(false);
    await page.goto(BASE + "/alpha", { waitUntil: "load" });
    await settle(page);
    expect((await page.evaluate(() => document.body.innerText)).includes("Alpha"), "back online, the school page loads");
    c.__problems.length = 0; // offline fetch errors are expected
  } finally { await c.close(); }
});

// ── 5. Shared device: the next person sees nothing of the previous one ──
await check("shared computer: a classmate signing in after another student never sees that student's unsent assignment answer", async () => {
  const c = await newContext("Desktop");
  try {
    const SAM = u("s1");
    // Both have picked their language already (no first-visit picker over the page).
    await c.addInitScript((ids) => { for (const id of ids) localStorage.setItem("sq_lang_chosen_" + id, "1"); }, [u("s1"), u("s2")]);
    const first = await sessionFor("s1");
    await c.addInitScript(([key, s]) => { if (!sessionStorage.getItem("__seeded")) { sessionStorage.setItem("__seeded", "1"); localStorage.setItem(key, JSON.stringify(s)); } }, [SB_KEY, first]);
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await settle(page, 1200);
    await page.getByText("QX_essay").first().waitFor({ timeout: 10000 }).catch(() => {});
    await page.screenshot({ path: path.join(SHOTS, "shared-1.png"), fullPage: true });
    await page.getByRole("button", { name: /submit/i }).first().click({ timeout: 10000 });
    await page.locator("#comment").fill("QX_private_answer_of_s1");
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    // Sam signs out the way anyone does (the sidebar's Sign Out); Sue signs in on the same browser.
    await page.getByRole("button", { name: /^sign out$/i }).last().click();
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 }).catch(async (e) => {
      await page.screenshot({ path: path.join(SHOTS, "shared-2.png") });
      throw new Error(`signing out didn't reach the login page (${page.url()}): ${e.message.split("\n")[0]}`);
    });
    const second = await sessionFor("s2");
    await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [SB_KEY, second]);
    await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await settle(page, 1200);
    await page.getByText("QX_essay").first().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: /submit/i }).first().click();
    const shown = await page.locator("#comment").inputValue();
    expect(shown === "", `Sue's answer box opens with Sam's draft: "${shown}"`);
    // On the device, Sam's draft is kept only under Sam's own account.
    const stored = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_draft:")).map((k) => [k, localStorage.getItem(k)]));
    const loose = stored.filter(([k, v]) => /QX_private_answer_of_s1/.test(v) && !k.includes(SAM));
    expect(loose.length === 0, `Sam's draft is kept where any account reads it: ${JSON.stringify(loose)}`);
  } finally { await c.close(); }
});

await check("shared computer: signing out removes the person's own unsent draft, and so does a session that expired or was ended elsewhere", async () => {
  const c = await newContext("Desktop");
  try {
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("s1"));
    const sam = await sessionFor("s1");
    const page = await newPage(c);
    const drafts = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_draft:")));
    const typeDraft = async (text) => {
      await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
      await settle(page, 1200);
      await page.getByText("QX_essay").first().waitFor({ timeout: 10000 });
      await page.getByRole("button", { name: /submit/i }).first().click({ timeout: 10000 });
      await page.locator("#comment").fill(text);
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
    };
    // 1. Sam signs out himself.
    await page.goto(BASE + "/auth/login", { waitUntil: "load" });
    await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [SB_KEY, sam]);
    await typeDraft("QX_draft_before_signout");
    expect((await drafts()).length === 1, `the draft is kept while Sam is signed in: ${JSON.stringify(await drafts())}`);
    await page.getByRole("button", { name: /^sign out$/i }).last().click();
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
    await page.waitForTimeout(500);
    expect((await drafts()).length === 0, `after signing out, Sam's own draft is still on this computer: ${JSON.stringify(await drafts())}`);
    // 2. Sam's session runs out (or is ended on another device): it can't be renewed.
    await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [SB_KEY, sam]);
    await typeDraft("QX_draft_before_expiry");
    expect((await drafts()).length === 1, "the second draft is kept while signed in");
    await page.evaluate((key) => { const s = JSON.parse(localStorage.getItem(key)); s.expires_at = Math.floor(Date.now() / 1000) - 60; localStorage.setItem(key, JSON.stringify(s)); }, SB_KEY);
    await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await settle(page, 1500);
    expect((await drafts()).length === 0, `after the session expired, Sam's draft is still on this computer: ${JSON.stringify(await drafts())}`);
    c.__problems.length = 0; // the refused renewal is expected
  } finally { await c.close(); }
});

// ── 5b. A suspended school is hidden from the public ──
await check("suspended school: its page, apply and enroll pages say it's temporarily unavailable (phone, English and French); the home page leaves it out; platform staff still preview it", async () => {
  sql(`update schools set is_active = false where id = '${u("sA")}'`);
  const TITLE = { en: "This school is temporarily unavailable.", fr: "Cette école est momentanément indisponible." };
  for (const lang of ["en", "fr"]) {
    const c = await newContext("iPhone 13", { lang });
    try {
      const page = await newPage(c);
      for (const p of ["/alpha", "/schools/alpha", "/alpha/apply", `/alpha/enroll/${u("cA")}`]) {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page);
        const text = await page.evaluate(() => document.body.innerText);
        expect(text.includes(TITLE[lang]) && (await page.getByTestId("school-unavailable").count()) === 1, `${lang} ${p}: ${JSON.stringify(text.slice(0, 160))}`);
        expect(!/Biology|History/.test(text), `${lang} ${p} still shows the school's courses`);
        c.__problems.length = 0; // the refused lookups are the point
        await audit(page, c, `${lang} ${p}`, { phone: true });
      }
      await page.goto(BASE + "/", { waitUntil: "load" });
      await settle(page, 1000);
      const home = await page.evaluate(() => document.body.innerText);
      expect(!/\bAlpha\b/.test(home) && /\bBeta\b/.test(home), `${lang} home page lists the suspended school`);
    } finally { await c.close(); }
  }
  const staff = await newContext("Desktop");
  try {
    await signInScript(staff, "superP");
    const page = await newPage(staff);
    await page.goto(BASE + "/alpha", { waitUntil: "load" });
    await settle(page, 1000);
    expect((await page.getByTestId("suspended-preview").count()) === 1 && (await page.evaluate(() => document.body.innerText)).includes("Biology"),
      "a super admin previews the suspended school's page, marked as suspended");
  } finally { await staff.close(); }
});

// ── 6. The school's public page shows what the API sends ──
await check("public school page: a live course shows its Live badge and next class (phone and desktop)", async () => {
  // A course of a program (the page's course grid; stand-alone courses have their own section).
  sql(`insert into programs (id, school_id, name) values (gen_random_uuid(), '${u("sA")}', 'QX_program')`);
  sql(`update courses set is_live = true, class_date = now() + interval '1 day', program_id = (select id from programs where name = 'QX_program') where id = '${u("cA")}'`);
  for (const dev of ["iPhone 13", "Desktop"]) {
    const c = await newContext(dev);
    try {
      const page = await newPage(c);
      await page.goto(BASE + "/alpha", { waitUntil: "load" });
      await settle(page, 1000);
      const card = page.locator("h3", { hasText: "Biology" }).locator("xpath=ancestor::*[.//button][1]");
      const text = await card.innerText();
      expect(/\bLive\b/.test(text) && /Next class:/.test(text), `${dev}: the Biology card says ${JSON.stringify(text.slice(0, 200))}`);
    } finally { await c.close(); }
  }
});

// ── 7. The platform console's ?section= link ──
await check("console ?section= link: a supervisor with the default permission never lands on a section they can't use; a super admin does", async () => {
  const visit = async (alias, qs) => {
    const c = await newContext("Desktop");
    await signInScript(c, alias);
    const page = await newPage(c);
    const calls = [];
    page.on("response", (r) => { const p = new URL(r.url()).pathname; if (p.startsWith("/api/super-admin")) calls.push(`${r.status()} ${p}`); });
    await page.goto(BASE + "/super_admin" + qs, { waitUntil: "load" });
    await settle(page, 1200);
    const current = await page.evaluate(() => document.querySelector('[aria-current="page"]')?.textContent?.trim() ?? null);
    await c.close();
    return { current, calls, problems: c.__problems };
  };
  const sup = await visit("supP", "?section=school-requests");
  expect(sup.current && !/request/i.test(sup.current), `supervisor opened ${sup.current}`);
  expect(!sup.calls.some((x) => /school-requests/.test(x)), `supervisor's console asked for school requests: ${sup.calls.join(", ")}`);
  for (const qs of ["?section=platform-team", "?section=__proto__", "?section=users&section=school-requests", "?section=%3Cscript%3E"]) {
    const v = await visit("supP", qs);
    expect(v.current && !/team|user|request/i.test(v.current) && !v.calls.some((x) => /^(4|5)\d\d/.test(x)), `supervisor ${qs}: ${v.current} ${v.calls.join(", ")}`);
  }
  const sa = await visit("superP", "?section=school-requests");
  expect(/request/i.test(sa.current ?? ""), `super admin lands on ${sa.current}`);
  const mixed = await visit("superP", "?section=users&section=school-requests");
  expect(/user/i.test(mixed.current ?? ""), `super admin with two sections lands on ${mixed.current}`);
});

await check("profile, Your schools: a teacher of Alpha who is a student of Beta sees both schools with their role and number there (390px and 1280px, five languages)", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sB")}', 'student') on conflict do nothing`);
  const want = sql(`select string_agg(member_number, ',' order by member_number) from school_member_numbers where user_id = '${u("tA")}'`).trim().split(",");
  expect(want.length === 2 && want.some((n) => /^T-AL-\d{8}$/.test(n)) && want.some((n) => /^BE-\d{8}$/.test(n)), `numbers: ${want.join(" ")}`);
  for (const dev of ["iPhone 13", "Desktop"]) {
    for (const lang of ["en", "pt", "fr", "es", "sw"]) {
      const c = await newContext(dev, { lang });
      await signInScript(c, "tA");
      const page = await newPage(c);
      await page.goto(BASE + "/profile", { waitUntil: "load" });
      await settle(page, 900);
      const card = page.getByTestId("profile-your-schools");
      await card.waitFor({ timeout: 10000 });
      await card.scrollIntoViewIfNeeded();
      const rows = await page.getByTestId("profile-school-row").evaluateAll((els) => els.map((e) => {
        const r = e.getBoundingClientRect();
        return { text: e.innerText, right: r.right, width: window.innerWidth };
      }));
      expect(rows.length === 2, `${dev} ${lang}: ${rows.length} school rows`);
      for (const n of want) expect(rows.some((r) => r.text.includes(n)), `${dev} ${lang}: number ${n} not shown: ${JSON.stringify(rows)}`);
      expect(rows.some((r) => r.text.includes("Alpha")) && rows.some((r) => r.text.includes("Beta")), `${dev} ${lang}: school names`);
      expect(rows.every((r) => r.right <= r.width + 1), `${dev} ${lang}: a row runs off the screen ${JSON.stringify(rows.map((r) => [r.right, r.width]))}`);
      if (lang === "en" || lang === "sw") await page.screenshot({ path: path.join(SHOTS, `your-schools-${dev.replace(/\W+/g, "")}-${lang}.png`), fullPage: true });
      // The dock's tab is 12px wide on purpose, with a 40px touch area drawn by
      // ::after (FloatingDock.tsx); the audit measures the element box, so skip it.
      await page.evaluate(() => document.querySelector("[data-testid=dock-tab]")?.setAttribute("aria-hidden", "true"));
      await audit(page, c, `profile ${dev} ${lang}`, { phone: dev !== "Desktop" });
      await c.close();
    }
  }
});

// ── Role Permissions, Help Center layers, the admin's copy link ─────────────
const ROLE_ALL = ["teacher", "student", "staff"];
const SWITCHES = {
  chat: ROLE_ALL, forum: ROLE_ALL, messages: ROLE_ALL, announcements: ROLE_ALL,
  assignments: ROLE_ALL, quizzes: ROLE_ALL, question_banks: ["teacher"], resources: ROLE_ALL, video: ROLE_ALL, attendance: ROLE_ALL, classmates: ["student", "staff"],
  grades: ROLE_ALL, certificates: ["student", "staff"], reports: ["teacher"],
  calendar: ROLE_ALL, notes: ROLE_ALL, reminders: ["teacher"], ai_assistant: ["teacher", "staff"], sops: ["teacher", "staff"], terms: ["staff"], applications: ROLE_ALL,
};
const setSwitch = async (role, feature, enabled, school = "sA", admin = "adminA") => {
  const r = await ctx.call("PUT", "/permissions", admin, { school_id: u(school), role, feature, enabled });
  expect(r.status === 200, `switch ${role}:${feature}: ${r.status}`);
};
async function openAs(alias, p, width = "Desktop") {
  const c = await newContext(width);
  await signInScript(c, alias);
  const page = await newPage(c);
  await page.goto(BASE + p, { waitUntil: "load" });
  await settle(page, 1200);
  return { c, page };
}
const has = async (page, sel) => (await page.locator(sel).count()) > 0;
// What each role shows for a feature: menu links, top-bar widgets, course tabs, home panels.
const SHOWS = {
  teacher: { page: () => `/dashboard/teacher/courses/${u("cA")}`, items: [
    ["chat", 'a[href="/chat"]'], ["calendar", 'a[href="/calendar"]'], ["assignments", 'a[href="/dashboard/teacher/assignments"]'],
    ["grades", 'a[href="/dashboard/teacher/gradebook"]'], ["attendance", 'a[href="/dashboard/teacher/attendance"]'], ["resources", 'a[href="/dashboard/teacher/resources"]'],
    ["reports", 'a[href="/dashboard/teacher/analytics"]'], ["reminders", 'a[href="/dashboard/teacher/reminders"]'], ["question_banks", 'a[href="/dashboard/teacher/question-banks"]'],
    ["sops", 'a[href="/sops"]'], ["announcements", '[data-testid="announcements-panel"]'],
    ["notes", '[data-testid="header-dock"] button[aria-label*="ote" i]'], ["ai_assistant", '[data-testid="header-dock"] button[aria-label*="Sol" i], [data-testid="header-dock"] button[aria-label*="ssistant" i]'],
  ], direct: ["/chat", "/calendar", "/dashboard/teacher/assignments", "/dashboard/teacher/gradebook", "/dashboard/teacher/attendance", "/dashboard/teacher/resources", "/dashboard/teacher/at-risk", "/dashboard/teacher/reminders", "/dashboard/teacher/question-banks", "/dashboard/teacher/quizzes", "/sops", "/messages"] },
  student: { page: () => "/dashboard/student", items: [
    ["chat", 'a[href="/chat"]'], ["calendar", 'a[href="/calendar"]'], ["assignments", 'a[href="/dashboard/student/assignments"]'], ["quizzes", 'a[href="/dashboard/student/quizzes"]'],
    ["forum", 'a[href="/forum"]'], ["messages", 'a[href="/messages"]'], ["grades", 'a[href="/dashboard/student/transcript"]'], ["certificates", 'a[href="/dashboard/student/certificates"]'],
    ["announcements", '[data-testid="announcements-panel"]'], ["notes", '[data-testid="header-dock"] button[aria-label*="ote" i]'],
  ], direct: ["/chat", "/calendar", "/forum", "/messages", "/dashboard/student/assignments", "/dashboard/student/quizzes", "/dashboard/student/transcript", "/dashboard/student/certificates", "/reports/students/me"] },
};
SHOWS.staff = { page: SHOWS.student.page, items: [...SHOWS.student.items, ["terms", 'a[href="/dashboard/admin/terms"]'], ["sops", 'a[href="/sops"]'], ["ai_assistant", SHOWS.teacher.items.find(([f]) => f === "ai_assistant")[1]]], direct: [...SHOWS.student.direct.filter((x) => x !== "/reports/students/me"), "/dashboard/admin/terms", "/sops"] };
const WHO = { teacher: "tA", student: "s1", staff: "stA" };
const COURSE_TABS = [["resources", "Resources"], ["quizzes", "Quizzes"], ["classmates", "Classmates"], ["video", "Live"]];

await check("Role Permissions in the browser: by default every feature shows; switched off it is gone from menus, top bar and course tabs, its pages say the school turned it off; on again it is back", async () => {
  ctx.sql(`update profiles set role = 'staff' where id = '${u("p2")}'`); // p2 becomes Alpha's staff member
  WHO.staff = "p2";
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u("p2")}', 'active') on conflict do nothing`);
  for (const role of ROLE_ALL) {
    const spec = SHOWS[role];
    let { c, page } = await openAs(WHO[role], spec.page());
    for (const [f, sel] of spec.items) expect(await has(page, sel), `${role}: ${f} not shown by default`);
    await audit(page, c, `${role} defaults`, { phone: false });
    await c.close();
    for (const f of Object.keys(SWITCHES).filter((x) => SWITCHES[x].includes(role))) await setSwitch(role, f, false);
    ({ c, page } = await openAs(WHO[role], spec.page()));
    for (const [f, sel] of spec.items) expect(!(await has(page, sel)), `${role}: ${f} still shown with it off`);
    c.__problems = c.__problems.filter((p) => !/ 403 /.test(p));
    await audit(page, c, `${role} all off`, { phone: false });
    for (const d of spec.direct) {
      await page.goto(BASE + d); await settle(page, 900);
      expect(await page.getByTestId("feature-off").isVisible().catch(() => false), `${role}: ${d} doesn't say it is turned off`);
    }
    c.__problems = c.__problems.filter((p) => !/ 403 /.test(p));
    await audit(page, c, `${role} direct links`, { phone: false });
    if (role === "teacher") {
      // The home page's assignment tiles go with the switch (the API answers 0 for them).
      await page.goto(BASE + "/dashboard/teacher"); await settle(page, 1200);
      for (const label of ["Pending Grading", "Due This Week"]) expect(!(await has(page, `text="${label}"`)), `teacher: the "${label}" tile is shown with assignments off`);
      expect(await has(page, 'text="Total Students"'), "teacher: the other tiles are gone too");
    }
    if (role !== "teacher") {
      await page.goto(BASE + `/dashboard/student/courses/${u("cA")}`); await settle(page, 1000);
      for (const [f, label] of COURSE_TABS) expect(!(await has(page, `[role="tab"]:has-text("${label}")`)), `${role}: course tab ${f} shown with it off`);
    }
    await c.close();
    for (const f of Object.keys(SWITCHES).filter((x) => SWITCHES[x].includes(role))) await setSwitch(role, f, true);
    ({ c, page } = await openAs(WHO[role], spec.page()));
    for (const [f, sel] of spec.items) expect(await has(page, sel), `${role}: ${f} not back on`);
    await c.close();
  }
});

await check("Role Permissions in the browser: one switch, two schools (teacher at Alpha where it is off, at Beta where it is on), and the Settings page lists every switch in groups", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA2")}', '${u("sB")}', 'teacher') on conflict (user_id, school_id) do update set role = excluded.role`);
  await setSwitch("teacher", "grades", false);
  let { c, page } = await openAs("tA2", `/dashboard/teacher/courses/${u("cA2")}`);
  expect(!(await has(page, 'a[href="/dashboard/teacher/gradebook"]')) && await has(page, 'a[href="/dashboard/teacher/assignments"]'), "Alpha: only Gradebook hidden");
  await c.close();
  expect((await ctx.call("POST", "/me/active-school", "tA2", { schoolId: u("sB") })).status === 200, "switch to Beta");
  ({ c, page } = await openAs("tA2", "/dashboard/teacher"));
  expect(await has(page, 'a[href="/dashboard/teacher/gradebook"]'), "Beta (switch on) hides Gradebook");
  await c.close();
  ({ c, page } = await openAs("adminA", "/dashboard/admin/settings"));
  const groups = await page.locator('[data-testid^="perm-group-"]:visible').count();
  const switches = await page.locator('[data-testid^="perm-"][role="switch"]:visible').count();
  expect(groups === 7 && switches === 37, `teacher tab: ${groups} groups, ${switches} switches`);
  expect(await page.locator('[data-testid="perm-grades"]:visible').getAttribute("data-state") === "unchecked", "saved switch shows off");
  await audit(page, c, "settings", { phone: false });
  await c.close();
});

await check("Help Center layers: platform guides for super admins only; a school's people only their own; visitors only visitor guides", async () => {
  const guide = async (alias, slug) => {
    const { c, page } = alias ? await openAs(alias, `/help/${slug}`) : await (async () => { const c = await newContext("Desktop"); const page = await newPage(c); await page.goto(BASE + `/help/${slug}`); await settle(page, 1200); return { c, page }; })();
    const opened = await page.getByTestId("guide-view").count() > 0;
    await c.close();
    return opened;
  };
  expect(await guide("superP", "super-schools"), "super admin can't open a console guide");
  expect(!(await guide("adminA", "super-schools")), "a school admin opened a console guide");
  expect(await guide("adminA", "teacher-gradebook-rubrics"), "a school admin can't open a teacher guide");
  for (const [who, slug] of [["s1", "admin-roles-permissions"], ["tA", "admin-roles-permissions"], ["p1", "admin-invite-people"], [null, "admin-roles-permissions"], ["s1", "super-schools"]]) {
    expect(!(await guide(who, slug)), `${who ?? "visitor"} opened ${slug}`);
  }
  const listing = async (alias, qs = "") => {
    const { c, page } = await openAs(alias, `/help${qs}`);
    const slugs = await page.locator('[data-testid^="guide-card-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid").slice(11)));
    await c.close();
    return slugs;
  };
  for (const qs of ["?for=all", "?for=super_admin", ""]) {
    const l = await listing("adminA", qs);
    expect(!l.some((x) => x.startsWith("super-")), `admin /help${qs} lists ${l.filter((x) => x.startsWith("super-"))}`);
  }
  const st = await listing("s1");
  expect(st.length > 0 && !st.some((x) => /^(admin|super|teacher)-/.test(x)), `student lists ${st.filter((x) => /^(admin|super|teacher)-/.test(x))}`);
});

await check("owner's powers in the browser: the owner has four switches for each other admin; an admin who wasn't allowed sees the web address, payment details and deletion read-only with the reason (390px and 1280px, five languages)", async () => {
  sql(`insert into school_giving_settings (school_id, donations_enabled) values ('${u("sA")}', true) on conflict (school_id) do update set donations_enabled = true`);
  sql(`delete from school_owner_power_grants`);
  const grants = () => sql(`select coalesce(string_agg(power, ',' order by power), '-') from school_owner_power_grants where user_id = '${u("adminP2")}'`).trim();
  const fits = async (page, label) => {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over <= 1, `${label}: the page is ${over}px wider than the screen`);
  };
  const NOTE = { en: /Only the school owner/, pt: /Só o proprietário/, fr: /Seul le propriétaire/, es: /Solo el propietario/, sw: /mmiliki wa shule/ };
  for (const dev of ["iPhone 13", "Desktop"]) {
    const tag = dev.replace(/\W+/g, "");
    // The admin who wasn't allowed: read-only, with the reason, in every language.
    for (const lang of dev === "Desktop" ? ["en"] : ["en", "pt", "fr", "es", "sw"]) {
      const c = await newContext(dev, { lang });
      await signInScript(c, "adminP2");
      const page = await newPage(c);
      await page.goto(BASE + "/dashboard/admin/branding", { waitUntil: "load" });
      await page.locator("#adminschoolbranding-url-slug").waitFor({ timeout: 15000 });
      await settle(page, 900);
      expect(await page.locator("#adminschoolbranding-url-slug").isDisabled(), `${dev} ${lang}: the web address can be typed in`);
      const note = await page.getByTestId("owner-only-note").first().innerText();
      expect(NOTE[lang].test(note) && !RAW_KEY.test(note), `${dev} ${lang}: the reason reads "${note}"`);
      await fits(page, `${dev} ${lang} branding`);
      if (lang === "en") await page.screenshot({ path: path.join(SHOTS, `owner-powers-locked-branding-${tag}.png`), fullPage: true });
      await page.goto(BASE + "/dashboard/admin/accounting?tab=settings", { waitUntil: "load" });
      await page.getByTestId("zelle-setup").waitFor({ timeout: 15000 });
      await settle(page, 900);
      expect(await page.getByTestId("zelle-enabled").isDisabled() && await page.locator("#zelle-name").isDisabled() && await page.getByTestId("zelle-save").isDisabled(), `${dev} ${lang}: the Zelle recipient can be changed`);
      expect(await page.locator("#payment-instructions").isDisabled(), `${dev} ${lang}: the payment instructions can be typed in`);
      expect((await page.getByTestId("owner-only-note").count()) >= 2, `${dev} ${lang}: payment settings give no reason`);
      await fits(page, `${dev} ${lang} payment settings`);
      if (lang === "en") await page.screenshot({ path: path.join(SHOTS, `owner-powers-locked-payments-${tag}.png`), fullPage: true });
      await page.goto(BASE + "/dashboard/admin/giving?tab=settings", { waitUntil: "load" });
      await page.locator("#donation-instructions").waitFor({ timeout: 15000 });
      await settle(page, 900);
      expect(await page.locator("#donation-instructions").isDisabled() && (await page.getByTestId("owner-only-note").count()) >= 1, `${dev} ${lang}: how donors send money can be typed in, or gives no reason`);
      await fits(page, `${dev} ${lang} giving settings`);
      await page.goto(BASE + "/dashboard/admin/danger-zone", { waitUntil: "load" });
      await page.getByTestId("owner-only-note").first().waitFor({ timeout: 15000 });
      expect(NOTE[lang].test(await page.getByTestId("owner-only-note").first().innerText()), `${dev} ${lang}: the deletion card gives no reason`);
      await fits(page, `${dev} ${lang} danger zone`);
      await page.goto(BASE + "/dashboard/admin/users", { waitUntil: "load" });
      await settle(page, 1500);
      expect((await page.getByTestId("owner-powers-card").count()) === 0, `${dev} ${lang}: an admin sees the owner's switches`);
      await c.close();
    }
    // The owner: four switches for the other admin, each with its description; one switched on.
    const c = await newContext(dev);
    await signInScript(c, "adminA");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/admin/users", { waitUntil: "load" });
    const card = page.getByTestId("owner-powers-card");
    await card.waitFor({ timeout: 15000 });
    const text = await card.innerText();
    expect(/Abe Second/.test(text) && /Payment details/.test(text) && /Web address/.test(text) && /School deletion/.test(text) && !RAW_KEY.test(text), `${dev}: the owner's card reads: ${text.slice(0, 400)}`);
    expect(!/Ada Admin/.test(text), `${dev}: the owner is listed among the admins`);
    const switches = card.locator('button[role="switch"]');
    expect((await switches.count()) === 4 && (await card.locator(`[data-testid="owner-power-${u("adminP2")}-admission_payments"]`).count()) === 1, `${dev}: ${await switches.count()} switches`);
    const boxes = await switches.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { right: r.right, w: window.innerWidth }; }));
    expect(boxes.every((b) => b.right <= b.w + 1), `${dev}: a switch runs off the screen ${JSON.stringify(boxes)}`);
    await fits(page, `${dev} owner's users page`);
    await page.screenshot({ path: path.join(SHOTS, `owner-powers-card-${tag}.png`), fullPage: true });
    const sw = card.locator(`[data-testid="owner-power-${u("adminP2")}-web_address"]`);
    const seen = [];
    page.on("response", (r) => { if (/owner-powers/.test(r.url())) r.text().catch(() => "").then((body) => seen.push(`${r.request().method()} ${r.status()} ${body.slice(0, 200)}`)); });
    await sw.scrollIntoViewIfNeeded();
    await sw.click();
    await page.waitForFunction((id) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute("aria-checked") === "true", `owner-power-${u("adminP2")}-web_address`, { timeout: 10000 }).catch(async () => {
      throw new Error(`${dev}: the switch didn't turn on (grants ${grants()}; page says: ${(await page.locator("[data-sonner-toast]").allInnerTexts()).join(" | ") || "nothing"}; switch ${await sw.getAttribute("aria-checked")}, disabled ${await sw.isDisabled()}; ${seen.join(" || ")})`);
    });
    expect(grants() === "web_address", `${dev}: after the switch, grants are ${grants()}`);
    // The owner's own pages are not locked.
    await page.goto(BASE + "/dashboard/admin/branding", { waitUntil: "load" });
    await page.locator("#adminschoolbranding-url-slug").waitFor({ timeout: 15000 });
    await settle(page, 900);
    expect(!(await page.locator("#adminschoolbranding-url-slug").isDisabled()) && (await page.getByTestId("owner-only-note").count()) === 0, `${dev}: the owner's web address is locked`);
    await c.close();
    // The admin, now allowed the web address: that one opens, the others stay closed.
    const c2 = await newContext(dev);
    await signInScript(c2, "adminP2");
    const p2 = await newPage(c2);
    await p2.goto(BASE + "/dashboard/admin/branding", { waitUntil: "load" });
    await p2.locator("#adminschoolbranding-url-slug").waitFor({ timeout: 15000 });
    await settle(p2, 900);
    expect(!(await p2.locator("#adminschoolbranding-url-slug").isDisabled()), `${dev}: allowed the web address, it is still locked`);
    await p2.goto(BASE + "/dashboard/admin/accounting?tab=settings", { waitUntil: "load" });
    await p2.getByTestId("zelle-setup").waitFor({ timeout: 15000 });
    await settle(p2, 900);
    expect(await p2.getByTestId("zelle-enabled").isDisabled(), `${dev}: allowed the web address only, payment details opened too`);
    await c2.close();
    sql(`delete from school_owner_power_grants`);
  }
});

await check("submission copy for an admin opens the course's Assignments tab with that work", async () => {
  ctx.sql(`update schools set assignment_routing = null where id = '${u("sA")}'`);
  const r = await ctx.call("POST", "/assignments/essay/submissions", "s1", { content: "QX_my_answer" });
  expect(r.status === 201, `hand in ${r.status}`);
  let link = "";
  for (let i = 0; i < 40 && !link; i++) { link = sql(`select coalesce(link, '') from notifications where type = 'submission_received' and user_id = '${u("adminA")}'`).trim(); if (!link) await new Promise((res) => setTimeout(res, 100)); }
  expect(link.startsWith(`/dashboard/admin/courses/${u("cA")}/modules?tab=assignments&assignment=${u("essay")}`), `admin's link: ${link}`);
  const { c, page } = await openAs("adminA", link);
  const text = await page.locator("body").innerText();
  expect(/QX_essay/.test(text) && /QX_my_answer|Sam One/.test(text), `the admin's page: ${text.slice(0, 300)}`);
  await audit(page, c, "admin copy link", { phone: false });
  await c.close();
});

await check("shared computer: when a session ends without Sign Out (expired, or ended in another tab), nothing the person loaded shows to the next one who signs in on the same page", async () => {
  const c = await newContext("Desktop");
  try {
    await c.addInitScript((ids) => { for (const id of ids) localStorage.setItem("sq_lang_chosen_" + id, "1"); }, [u("s1"), u("s2")]);
    const sam = await sessionFor("s1"), sue = await sessionFor("s2");
    await c.addInitScript(([key, s]) => { if (!sessionStorage.getItem("__seeded")) { sessionStorage.setItem("__seeded", "1"); localStorage.setItem(key, JSON.stringify(s)); } }, [SB_KEY, sam]);
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
    await settle(page, 1200);
    // Only Sam takes History; Sue doesn't.
    expect(/History/.test(await page.locator("body").innerText()), "Sam's page shows his History course");
    // As another tab tells this one: the session ended, then Sue signed in. No page load in between.
    const tell = (event, session) => page.evaluate(([key, event, session]) => {
      if (session) localStorage.setItem(key, JSON.stringify(session)); else localStorage.removeItem(key);
      const ch = new BroadcastChannel(key); ch.postMessage({ event, session }); setTimeout(() => ch.close(), 200);
    }, [SB_KEY, event, session]);
    await tell("SIGNED_OUT", null);
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
    // The connection is slow from here: only who she is arrives, so what is on screen comes from memory.
    await page.route(/\/api\/(?!auth\/|me\b|users\/me|schools\/)/, () => new Promise(() => {}));
    await tell("SIGNED_IN", sue);
    await page.waitForTimeout(800);
    await page.evaluate(() => { if (location.pathname !== "/dashboard/student") { history.pushState(null, "", "/dashboard/student"); dispatchEvent(new PopStateEvent("popstate")); } });
    await page.waitForTimeout(2500);
    const text = await page.locator("body").innerText();
    expect(/Sue/.test(text), `Sue's page didn't open: ${page.url()} ${text.slice(0, 200)}`);
    expect(!/History/.test(text), "Sue sees Sam's course (History) that was loaded for him");
    c.__problems.length = 0;
  } finally { await c.close(); }
});

await check("shared computer: a video that must be watched to the end starts from the beginning for the next student, and how far each got leaves with them", async () => {
  // 40 seconds of silence (a WAV plays in <video>).
  const rate = 8000, len = rate * 40, wav = Buffer.alloc(44 + len, 128);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + len, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(len, 40);
  sql(`insert into assignments (course_id, title, is_published, points_possible, assignment_type, video_url, require_full_watch, video_duration_seconds) values ('${u("cA")}', 'QX_video', true, 10, 'video', 'https://videos.test/lesson.mp4', true, 40)`);
  const c = await newContext("Desktop");
  try {
    await c.addInitScript((ids) => { for (const id of ids) localStorage.setItem("sq_lang_chosen_" + id, "1"); }, [u("s1"), u("s2")]);
    const page = await newPage(c);
    await page.route("https://videos.test/**", (r) => {
      const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers().range ?? "");
      const from = m ? Number(m[1]) : 0, to = m && m[2] ? Number(m[2]) : wav.length - 1;
      return r.fulfill({ status: m ? 206 : 200, headers: { "content-type": "audio/wav", "accept-ranges": "bytes", "access-control-allow-origin": "*", ...(m ? { "content-range": `bytes ${from}-${to}/${wav.length}` } : {}) }, body: wav.subarray(from, to + 1) });
    });
    const open = async (who) => {
      const s = await sessionFor(who);
      await page.goto(BASE + "/auth/login", { waitUntil: "load" });
      await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [SB_KEY, s]);
      await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
      await settle(page, 1000);
      await page.locator("div").filter({ hasText: "QX_video" }).filter({ has: page.getByRole("button", { name: /submit/i }) }).last().getByRole("button", { name: /submit/i }).first().click();
      await page.locator("video").first().waitFor({ state: "attached", timeout: 10000 });
      await page.waitForFunction(() => document.querySelector("video").readyState >= 1, null, { timeout: 15000 });
      await page.waitForTimeout(800);
      return page.evaluate(() => document.querySelector("video").currentTime);
    };
    expect((await open("s1")) < 1, "Sam starts at the beginning");
    await page.evaluate(async () => { const v = document.querySelector("video"); v.muted = true; v.playbackRate = 8; await v.play(); });
    await page.waitForFunction(() => document.querySelector("video").currentTime > 20, null, { timeout: 20000 });
    await page.evaluate(() => document.querySelector("video").pause());
    await page.waitForTimeout(500);
    const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_video_pos:")));
    expect((await kept()).length === 1, `Sam's place is kept on this device: ${JSON.stringify(await kept())}`);
    const at = await open("s2");
    expect(at < 1, `Sue's video starts at ${at.toFixed(0)} s, where Sam stopped: she can skip what she never watched`);
    expect((await open("s1")) > 15, "Sam himself goes on where he stopped");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^sign out$/i }).last().click();
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
    await page.waitForTimeout(400);
    expect((await kept()).length === 0, `after Sign Out: ${JSON.stringify(await kept())}`);
    c.__problems.length = 0;
  } finally { await c.close(); }
});

await check("applying: the school's questions can't be loaded: it says so with Retry instead of going on without them (it was taken for a school without questions)", async () => {
  sql(`update schools set applications_open = true where id = '${u("sA")}';
    insert into programs (id, school_id, name, is_active) values ('00000000-0000-4000-b000-0000000004f1', '${u("sA")}', 'QX_apply_program', true);
    delete from application_form_fields where school_id = '${u("sA")}';
    insert into application_form_fields (school_id, label, field_type, is_required, sort_order) values ('${u("sA")}', 'QX_why_us', 'text', true, 1)`);
  const c = await newContext("iPhone SE", { lang: "fr" });
  try {
    await signInScript(c, "sB1");
    const page = await newPage(c);
    let down = true;
    await page.route("**/application-form", (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Something went wrong. Please try again."}' }) : r.fallback()));
    await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
    const picker = page.getByTestId("program-picker");
    await picker.waitFor({ timeout: 15000 });
    await picker.getByRole("button", { name: /QX_apply_program/ }).click();
    await page.getByTestId("apply-continue").click();
    const failed = page.getByTestId("form-failed");
    await failed.waitFor({ timeout: 20000 });
    expect(!/Something went wrong/.test(await page.evaluate(() => document.body.innerText)), "in English");
    const next = page.getByRole("button", { name: /vérifier|continuer|suivant/i }).last();
    expect(!(await next.count()) || (await next.isDisabled()), "can go on without the questions");
    down = false;
    await failed.getByRole("button").click();
    await page.getByText("QX_why_us").first().waitFor({ timeout: 10000 });
  } finally {
    await c.close();
    sql(`delete from application_form_fields where school_id = '${u("sA")}'; delete from programs where name = 'QX_apply_program'; update schools set applications_open = false where id = '${u("sA")}'`);
  }
});

await check("applying: the answer gets lost and Submit is pressed again: one application, and its page opens (there were two)", async () => {
  sql(`update schools set applications_open = true where id = '${u("sA")}';
    insert into programs (id, school_id, name, is_active) values ('00000000-0000-4000-b000-0000000004f2', '${u("sA")}', 'QX_twice_program', true)`);
  const mine = () => Number(sql(`select count(*) from student_applications where applicant_id = '${u("sB1")}' and school_id = '${u("sA")}'`).trim());
  const c = await newContext("iPhone SE");
  try {
    await signInScript(c, "sB1");
    const page = await newPage(c);
    let sent = 0; const before = mine();
    await page.route("**/api/applications", async (r) => {
      if (r.request().method() !== "POST" || sent++ > 0) return r.fallback();
      await fetch(`${API}/api/applications`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: r.request().headers().authorization }, body: r.request().postData() });
      await r.abort("connectionreset");
    });
    await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
    await page.getByTestId("program-picker").getByRole("button", { name: /QX_twice_program/ }).click({ timeout: 15000 });
    await page.getByTestId("apply-continue").click();
    await page.getByRole("button", { name: "Review Application" }).click();
    const submit = page.getByRole("button", { name: "Submit Application" });
    await submit.click();
    for (let i = 0; i < 50 && mine() === before; i++) await page.waitForTimeout(100);
    expect(mine() === before + 1, "the first one arrived");
    await page.waitForTimeout(500); await submit.click();
    await page.waitForURL(/\/applications\/[0-9a-f-]{36}/, { timeout: 15000 });
    expect(sent === 2 && mine() === before + 1, `${mine() - before} applications after ${sent} tries`);
    c.__problems.length = 0;
  } finally {
    await c.close();
    sql(`delete from student_applications where applicant_id = '${u("sB1")}' and school_id = '${u("sA")}'; delete from programs where name = 'QX_twice_program'; update schools set applications_open = false where id = '${u("sA")}'`);
  }
});

await check("teacher: marking work lowers the number waiting for a mark at once", async () => {
  const r = await ctx.call("POST", "/assignments/essay/submissions", "s1", { content: "QX_my_answer" });
  expect(r.status < 300, `hand in: ${r.status}`);
  const c = await newContext("Desktop");
  try {
    await signInScript(c, "tA");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/teacher/assignments", { waitUntil: "load" });
    await settle(page, 1200);
    const waiting = () => page.getByTestId("pending-grading").innerText();
    expect((await waiting()) === "1", `waiting for a mark: ${await waiting()}`);
    await page.getByRole("button", { name: /submissions/i }).first().click();
    const box = page.getByLabel(/score/i).first();
    await box.waitFor({ timeout: 10000 });
    await box.fill("80"); await box.press("Enter");
    await page.waitForTimeout(2500);
    expect((await waiting()) === "0", `the work is marked and ${await waiting()} still wait for a mark`);
  } finally { await c.close(); }
});

await check("reminders can be set from now on in the device's own time (west of Greenwich the next hours were refused)", async () => {
  const c = await newContext("Desktop", { tz: "America/Los_Angeles" });
  try {
    await signInScript(c, "tA");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/teacher/reminders", { waitUntil: "load" });
    await settle(page, 1000);
    const [min, now] = await page.evaluate(() => [document.querySelector("#teacherreminders-send-at").min, new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)]);
    const off = (Date.parse(min + "Z") - Date.parse(now + "Z")) / 60000;
    expect(off >= 0 && off <= 3, `it is ${now} here, and the earliest time offered is ${min}`);
  } finally { await c.close(); }
});

await check("accounting: a new expense is dated today where the admin is, not in Greenwich", async () => {
  // Wherever it is another day than in Greenwich right now.
  const tz = new Date().getUTCHours() < 10 ? "Pacific/Honolulu" : "Pacific/Kiritimati";
  const c = await newContext("Desktop", { tz });
  try {
    await signInScript(c, "adminA");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/admin/accounting?tab=expenses", { waitUntil: "load" });
    await settle(page, 1200);
    await page.getByRole("tab", { name: /expenses/i }).click();
    await page.getByRole("button", { name: /^add expense$/i }).first().click();
    const date = await page.locator("#adminaccounting-date").inputValue();
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    expect(date === today, `it is ${today} there, and the expense is dated ${date}`);
  } finally { await c.close(); }
});

// ── One person, several schools: the device and a closed school ─────────────
await check("shared computer: the saved logins of a person's other accounts leave when their session ends without Sign Out (expired, or ended on another device)", async () => {
  const c = await newContext("Desktop");
  try {
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("adminA"));
    const ada = await sessionFor("adminA");
    const page = await newPage(c);
    const saved = () => page.evaluate(() => localStorage.getItem("sq_linked_schools"));
    // Ada is signed in, and "log in to another account" kept her Beta account's live session on this computer.
    await page.goto(BASE + "/auth/login", { waitUntil: "load" });
    await page.evaluate(([key, s, linked]) => {
      localStorage.setItem(key, JSON.stringify(s));
      localStorage.setItem("sq_linked_schools", JSON.stringify(linked));
    }, [SB_KEY, ada, [{ schoolId: u("sB"), schoolName: "Beta", userId: u("adminB"), role: "admin", email: "adminB@x.test", access_token: tokenFor("adminB"), refresh_token: "r" }]]);
    await page.goto(BASE + "/dashboard/admin", { waitUntil: "load" });
    await settle(page, 1200);
    expect(/adminB@x\.test/.test((await saved()) ?? ""), "the saved login is kept while Ada is signed in");
    // Her session runs out (or she signs out from her phone): it can't be renewed here.
    await page.evaluate((key) => { const s = JSON.parse(localStorage.getItem(key)); s.expires_at = Math.floor(Date.now() / 1000) - 60; localStorage.setItem(key, JSON.stringify(s)); }, SB_KEY);
    await page.goto(BASE + "/dashboard/admin", { waitUntil: "load" });
    await settle(page, 1500);
    expect((await saved()) === null, `after Ada's session ended, the live session of her other account (Beta's admin) is still on this computer for the next person: ${String(await saved()).slice(0, 120)}`);
    c.__problems.length = 0; // the refused renewal is expected
  } finally { await c.close(); }
});

await check("a closed school among someone's schools: a teacher of Alpha (suspended) who studies at Beta is moved to Beta and told why, not signed out; someone with no open school gets the notice", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sB")}', 'student'), ('${u("tA2")}', '${u("sB")}', 'student') on conflict do nothing;
       update schools set is_active = false where id = '${u("sA")}';`);
  for (const [lang, who] of [["en", "tA"], ["fr", "tA2"]]) {
    const c = await newContext("iPhone 13", { lang });
    try {
      await signInScript(c, who);
      const page = await newPage(c);
      await page.goto(BASE + "/dashboard/teacher", { waitUntil: "load" });
      await page.waitForFunction(() => location.pathname.startsWith("/dashboard/student"), null, { timeout: 20000 }).catch(() => {});
      await settle(page, 800);
      const where = await page.evaluate(() => location.pathname);
      const signedIn = await page.evaluate((key) => !!localStorage.getItem(key), SB_KEY);
      expect(signedIn && where.startsWith("/dashboard/student"), `${lang}: ${who} should be working in Beta as a student, but is at ${where} (${signedIn ? "signed in" : "signed OUT"})`);
      expect(sql(`select school_id from profiles where id = '${u(who)}'`).trim() === u("sB"), `${lang}: ${who}'s active school was not moved to Beta`);
      const text = await page.locator("body").innerText();
      expect(/Alpha/.test(text) && /Beta/.test(text) && (lang === "en" ? /isn't available right now/ : /n'est pas disponible/).test(text), `${lang}: no notice naming the closed school and the one he works in now: ${text.slice(0, 300)}`);
      expect(!(text.match(RAW_KEY) ?? []).length, `${lang}: raw key on screen: ${(text.match(RAW_KEY) ?? []).join(", ")}`);
      c.__problems.length = 0; // the refused profile requests are expected
    } finally { await c.close(); }
  }
  // Sam belongs to Alpha only: signed out, with the reason on the sign-in page.
  const c = await newContext("iPhone 13");
  try {
    await signInScript(c, "s1");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 20000 }).catch(() => {});
    await settle(page, 800);
    const text = await page.locator("body").innerText();
    expect((await page.evaluate(() => location.pathname)).startsWith("/auth/login") && /suspended/i.test(text), `Sam (only school suspended): ${(await page.evaluate(() => location.pathname))} ${text.slice(0, 200)}`);
    c.__problems.length = 0;
  } finally { await c.close(); }
});
// ── Real journeys of people in several schools (journeys.mjs) ───────────────
const env = { wire, ctx, check, expect, u, sql, BASE, API, GW, SB_KEY, SHOTS, browser, DEVICES, PHONES, newContext, newPage, sessionFor, signInScript, settle, audit, nothingUnderFixedBars, openAs, RAW_KEY, WEB, setWorld: (w) => { WORLD = w; } };
await quizJourneys(env);
await attendanceJourneys(env);
await viewAsJourneys(env);
await journeys(env);
await againJourneys(env);
await classworkJourneys(env);
await markingJourneys(env);
await round5Journeys(env);
await leftOpenJourneys(env);
await docsJourneys(env);
await lockJourneys(env);
await staffJourneys(env);
await courseFormJourneys(env);
await callJourneys(env);
await severalRolesJourneys(env);
await rolesUsedJourneys(env);
await decisionsJourneys(env);
await rolesLiveJourneys(env);
await inviteCoursesJourneys(env);
await permissionsJourneys(env);
await prerequisiteJourneys(env);
await waitlistJourneys(env);
await schoolDayJourneys(env);
await bellJourneys(env);
await keepJourneys(env);
await keptJourneys(env);
await agreedJourneys(env);
await controlsJourneys(env);
await wordsJourneys(env);
await reachJourneys(env);
await formsJourneys(env);
await lateJourneys(env);
await stepJourneys(env);
await freshJourneys(env);
await walkJourneys(env);


await browser.close();
preview.kill();
const failed = ctx.finish();
process.exit(failed ? 1 : 0);
