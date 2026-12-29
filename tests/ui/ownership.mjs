// Handing a school over, in the browser (copied from tests/ui/run.mjs): the
// BUILT web app in real Chromium at 390px (iPhone 13) and 1280px, in English
// and French, against the REAL API and database of the real-stack harness.
// The Transfer code card (owner only, hidden by default, password to reveal,
// copy only while shown, hides after 60 seconds and on leaving the page), the
// Danger Zone transfer card (unconfirmed email notice, start, pending), the
// future owner's accept page, and the super admin's support dialog.
//   node tests/ui/ownership.mjs [filter]    (tests/realstack/run.sh ui-ownership)
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn, execSync } from "node:child_process";
import { makeCtx } from "../realstack/realctx.mjs";
import { seedObject as coreSeed } from "../realstack/suites/seed-core.mjs";
import { tokenFor, sql } from "../realstack/harness.mjs";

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

// The web app's port first: this check writes from the browser, so the API
// (which reads ALLOWED_ORIGINS when it loads) must accept the page's origin.
const port = await new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
process.env.ALLOWED_ORIGINS = `http://127.0.0.1:${port}`;

// The world: the core seed, Alpha owned by "own", a super admin.
process.env.TRANSFER_CODE_KEY ??= "q8nY0m7T1pVb3fZ6cH2kL9sR4wX5aE1dG8jU0iO3yQk=";
const PW = "right-pw-123";
const seedObject = () => {
  const S = coreSeed();
  S.profiles.push(
    { id: "own", role: "admin", school_id: "sA", first_name: "Olga", last_name: "Owner", email: "own@x.test" },
    { id: "superP", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
  );
  return S;
};
const ctx = await makeCtx({ name: "ui-ownership", seedObject, afterSeed: () => {
  sql(`update schools set owner_id = (select id from profiles where email = 'own@x.test') where slug = 'alpha';
       update auth.users set encrypted_password = encode(sha256('${PW}'::bytea), 'hex');`);
  globalThis.__resetReauth?.();
} });
const { check, expect, A } = ctx;
const GW = process.env.SUPABASE_URL;
const API = ctx.base.replace(/\/api$/, "");
const u = (a) => A.toU.get(a) ?? a;

// vite preview of the built app on a free port.
const preview = spawn(process.execPath, [path.join(WEB, "node_modules/vite/bin/vite.js"), "preview", "--config", "vite.config.ts", "--port", String(port), "--strictPort", "--host", "127.0.0.1"], { cwd: WEB, stdio: ["ignore", "pipe", "pipe"] });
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
const RAW_KEY = /(?<![\w/@.-])(?:admin|auth|public|schools|schoolSite|school|common|layout|ui|nav|teacher|student|parent|help|apply|standalone|onboarding|system|giving|superAdmin|ownership|sops)\.[a-z][A-Za-z0-9]*\.[a-zA-Z][A-Za-z0-9._]*(?![\w/-])/g;

/** A browser context wired to the real API and gateway; nothing else on the internet is reachable. */
async function newContext(dev, { lang = "en", sw = "block", dismissInstall = true } = {}) {
  const c = await browser.newContext({ ...DEVICES[dev], serviceWorkers: sw, reducedMotion: "reduce" });
  await c.addInitScript(([l, dismiss]) => {
    try {
      localStorage.setItem("sq_locale", l);
      if (dismiss) localStorage.setItem("sq_install_dismissed", String(Date.now()));
      for (const x of ["admin", "teacher", "staff", "student", "parent", "super_admin", "platform_supervisor"]) localStorage.setItem("tour_done_" + x, "true");
    } catch { /* storage blocked */ }
  }, [lang, dismissInstall]);
  c.__problems = [];
  await c.route(/^https?:\/\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.host === `127.0.0.1:${port}` && url.pathname.startsWith("/api/")) {
      try {
        const resp = await route.fetch({ url: API + url.pathname + url.search, headers: { ...req.headers(), "x-forwarded-for": `10.44.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } });
        if (resp.status() >= 500) c.__problems.push(`api ${resp.status()} ${req.method()} ${url.pathname}`);
        return route.fulfill({ response: resp });
      } catch { return route.abort(); }
    }
    if (url.host === `127.0.0.1:${port}`) return route.continue();
    if (/\.supabase\.co$/.test(url.hostname)) {
      if (req.method() === "OPTIONS") return route.fulfill({ status: 200, headers: CORS, body: "" });
      if (url.pathname.startsWith("/realtime")) return route.abort();
      try { const resp = await route.fetch({ url: GW + url.pathname + url.search }); return route.fulfill({ response: resp, headers: { ...resp.headers(), ...CORS } }); } catch { return route.abort(); }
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
      if (el.getAttribute("role") === "switch") continue; // the app's 36x20 switches: a known, separate finding (Settings page)
      if (r.width < 24 || r.height < 24) small.push(`${el.tagName.toLowerCase()}[${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}] ${Math.round(r.width)}x${Math.round(r.height)}`);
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


const verify = (...who) => sql(who.map((w) => `update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id = '${u(w)}';`).join("\n"));
const CODE_RX = /[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{2}/;
const SIZES = ["iPhone 13", "Desktop"]; // 390px and 1280px
const TEXT = {
  en: { warning: "Never share this code with anyone except the person you're handing the school to.", wrong: "Password incorrect.", unverified: "Confirm your email first", accept: "Accept and become the owner" },
  fr: { warning: "Ne communiquez jamais ce code à quelqu'un d'autre que la personne à qui vous confiez l'école.", wrong: "Mot de passe incorrect.", unverified: "Confirmez d'abord votre e-mail", accept: "Accepter et devenir propriétaire" },
};
async function openAs(alias, p, dev, lang, { clock = false } = {}) {
  const c = await newContext(dev, { lang });
  await signInScript(c, alias);
  const page = await newPage(c);
  if (clock) await page.clock.install();
  await page.goto(BASE + p, { waitUntil: "load" });
  await settle(page, 1200);
  // The dock's tab is 12px wide on purpose (a 40px touch area via ::after, FloatingDock.tsx).
  await page.evaluate(() => document.querySelector("[data-testid=dock-tab]")?.setAttribute("aria-hidden", "true"));
  return { c, page };
}
/** Types into the code card's password box; when it isn't there, says what was on screen instead. */
async function typePassword(page, c, value, label) {
  await page.getByTestId("transfer-code-password-input").fill(value, { timeout: 15000 }).catch(async (e) => {
    const seen = await page.evaluate(() => ({
      path: location.pathname + location.search,
      card: document.querySelector("[data-testid=transfer-code-card]")?.innerText.slice(0, 300) ?? null,
      dialogs: [...document.querySelectorAll("[role=dialog]")].map((d) => `${d.dataset.testid ?? "?"} ${d.dataset.state}: ${d.innerText.slice(0, 120)}`),
      focus: document.activeElement?.dataset?.testid ?? document.activeElement?.tagName,
    }));
    await shot(page, "no-password-box").catch(() => {});
    throw new Error(`${label}: ${e.message.split("\n")[0]} ${JSON.stringify(seen)} ${c.__problems.join(" | ")}`);
  });
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `ownership-${name}.png`), fullPage: true });

for (const dev of SIZES) {
  for (const lang of ["en", "fr"]) {
    const tag = `${dev} ${lang}`;
    const phone = dev !== "Desktop";

    await check(`${tag}: the owner's Transfer code card: hidden, warning, password to reveal (a wrong one says so), copy only while shown, hides after 60 seconds and on leaving the page`, async () => {
      const { c, page } = await openAs("own", "/dashboard/admin/settings?tab=school", dev, lang, { clock: true });
      try {
        const card = page.getByTestId("transfer-code-card");
        await card.waitFor({ timeout: 10000 });
        await card.scrollIntoViewIfNeeded();
        expect((await page.getByTestId("transfer-code-warning").innerText()).includes(TEXT[lang].warning), `${tag}: warning text`);
        expect((await page.getByTestId("transfer-code-value").getAttribute("data-revealed")) === "false" && !CODE_RX.test(await card.innerText()), `${tag}: shown before reveal`);
        expect(await page.getByTestId("transfer-code-copy").count() === 0, `${tag}: Copy before reveal`);
        await audit(page, c, `${tag} card hidden`, { phone });
        // A wrong password: the dialog says so, nothing shows.
        await page.getByTestId("transfer-code-reveal").click({ timeout: 8000 }).catch((e) => { throw new Error(`${tag}: first Reveal: ${e.message.split("\n").slice(0, 12).join(" / ")}`); });
        await typePassword(page, c, "nope", `${tag}: wrong password`);
        await page.getByTestId("transfer-code-password-confirm").click({ timeout: 8000 }).catch((e) => { throw new Error(`${tag}: Continue: ${e.message.split("\n").slice(0, 12).join(" / ")}`); });
        await page.getByTestId("transfer-code-password-error").waitFor({ timeout: 8000 });
        const wrongText = await page.getByTestId("transfer-code-password-error").innerText();
        expect(wrongText.includes(TEXT[lang].wrong), `${tag}: wrong password message: ${wrongText}`);
        await audit(page, c, `${tag} password dialog`, { phone });
        // The right one.
        await typePassword(page, c, PW, `${tag}: right password`);
        await page.getByTestId("transfer-code-password-confirm").click();
        await page.waitForFunction(() => document.querySelector("[data-testid=transfer-code-value]")?.getAttribute("data-revealed") === "true", null, { timeout: 8000 });
        const code = await page.getByTestId("transfer-code-value").innerText();
        expect(CODE_RX.test(code), `${tag}: code shown: ${code}`);
        expect(await page.getByTestId("transfer-code-copy").isVisible(), `${tag}: Copy while shown`);
        await shot(page, `card-${dev.replace(/\W+/g, "")}-${lang}`);
        await audit(page, c, `${tag} card shown`, { phone });
        // The password box must be gone before the clock jumps: pressing Reveal again within
        // its 200 ms fade-out (never 60 real seconds later) closes the new box with the old one.
        await page.getByTestId("transfer-code-password").waitFor({ state: "detached", timeout: 8000 });
        await page.clock.fastForward(61_000);
        // A minute later on a phone the install card (InstallPrompt) may come up: dismiss it like a person would.
        if (await page.getByTestId("install-dismiss").isVisible().catch(() => false)) await page.getByTestId("install-dismiss").click();
        await page.waitForFunction(() => document.querySelector("[data-testid=transfer-code-value]")?.getAttribute("data-revealed") === "false", null, { timeout: 5000 });
        expect(await page.getByTestId("transfer-code-copy").count() === 0, `${tag}: Copy after it hid`);
        // Shown again, then leave the page and come back: hidden.
        await page.getByTestId("transfer-code-reveal").click({ timeout: 8000 }).catch((e) => { throw new Error(`${tag}: second Reveal: ${e.message.split("\n").slice(0, 12).join(" / ")}`); });
        await typePassword(page, c, PW, `${tag}: second reveal`);
        await page.getByTestId("transfer-code-password-confirm").click();
        await page.waitForFunction(() => document.querySelector("[data-testid=transfer-code-value]")?.getAttribute("data-revealed") === "true", null, { timeout: 8000 });
        await page.evaluate(() => { window.history.pushState({}, "", "/dashboard/admin"); window.dispatchEvent(new PopStateEvent("popstate")); });
        await settle(page, 600);
        await page.evaluate(() => { window.history.pushState({}, "", "/dashboard/admin/settings?tab=school"); window.dispatchEvent(new PopStateEvent("popstate")); });
        await settle(page, 900);
        await page.getByTestId("transfer-code-card").waitFor({ timeout: 8000 });
        expect((await page.getByTestId("transfer-code-value").getAttribute("data-revealed")) === "false", `${tag}: still shown after leaving the page`);
      } finally { await c.close(); }
    });

    await check(`${tag}: a second admin of the school never sees the owner cards (Settings, Danger Zone)`, async () => {
      for (const [who, p] of [["adminA", "/dashboard/admin/settings?tab=school"], ["adminA", "/dashboard/admin/danger-zone"]]) {
        const { c, page } = await openAs(who, p, dev, lang);
        try {
          expect(await page.getByTestId("transfer-code-card").count() === 0 && await page.getByTestId("transfer-ownership-card").count() === 0, `${tag}: ${who} sees an owner card on ${p}`);
          await audit(page, c, `${tag} ${who} ${p}`, { phone });
        } finally { await c.close(); }
      }
    });

    await check(`${tag}: Danger Zone: an unconfirmed owner is pointed to the email code; once confirmed they pick a teacher, enter the password and the transfer waits; the future owner accepts on their page with the code`, async () => {
      let { c, page } = await openAs("own", "/dashboard/admin/danger-zone", dev, lang);
      try {
        await page.getByTestId("transfer-ownership-card").waitFor({ timeout: 10000 }).catch(async (e) => { throw new Error(`${tag}: no transfer card: ${(await page.locator("body").innerText()).slice(0, 600)} ${c.__problems.join(" | ")}`); });
        const notice = page.getByTestId("confirm-email-notice");
        expect(await notice.isVisible() && (await notice.innerText()).includes(TEXT[lang].unverified), `${tag}: unconfirmed notice`);
        expect(await page.getByTestId("confirm-email-link").getAttribute("href") === "/verify-email", `${tag}: link to the code step`);
        await audit(page, c, `${tag} danger zone unconfirmed`, { phone });
      } finally { await c.close(); }
      verify("own", "tA");
      ({ c, page } = await openAs("own", "/dashboard/admin/danger-zone", dev, lang));
      let id;
      try {
        await page.getByTestId("transfer-target").click();
        await page.getByRole("option", { name: /Tom Teach/ }).click();
        await page.getByTestId("transfer-start").click();
        await page.getByTestId("transfer-start-password-input").fill(PW);
        await page.getByTestId("transfer-start-password-confirm").click();
        await page.getByTestId("transfer-pending").waitFor({ timeout: 10000 });
        expect((await page.getByTestId("transfer-pending").innerText()).includes("Tom Teach"), `${tag}: pending names the teacher`);
        await shot(page, `pending-${dev.replace(/\W+/g, "")}-${lang}`);
        await audit(page, c, `${tag} pending`, { phone });
        id = sql(`select id from school_ownership_transfers where status = 'pending'`).trim();
      } finally { await c.close(); }
      const code = (await ctx.call("POST", "/schools/sA/transfer-code/reveal", "own", { password: PW })).json.code;
      ({ c, page } = await openAs("tA", `/ownership-transfer/${id}`, dev, lang));
      try {
        await page.getByTestId("accept-transfer-page").waitFor({ timeout: 10000 });
        expect((await page.getByTestId("accept-transfer-submit").innerText()).includes(TEXT[lang].accept), `${tag}: accept button`);
        await audit(page, c, `${tag} accept page`, { phone });
        await page.getByTestId("accept-transfer-password").fill(PW);
        await page.getByTestId("accept-transfer-code").fill("ZZZZ-ZZZZ-ZZ");
        await page.getByTestId("accept-transfer-submit").click();
        await page.getByTestId("accept-transfer-error").waitFor({ timeout: 8000 });
        await audit(page, c, `${tag} wrong code`, { phone });
        await page.getByTestId("accept-transfer-password").fill(PW);
        await page.getByTestId("accept-transfer-code").fill(code.toLowerCase());
        await page.getByTestId("accept-transfer-submit").click();
        await page.waitForURL(/\/dashboard\/admin/, { timeout: 15000 });
        await settle(page, 900);
        const owner = sql(`select owner_id from schools where id = '${u("sA")}'`).trim();
        expect(owner === u("tA"), `${tag}: owner after accept is ${owner}`);
        c.__problems = c.__problems.filter((p) => !/ 403 /.test(p));
      } finally { await c.close(); }
    });

    await check(`${tag}: the future owner who hasn't confirmed their email gets the code step on the accept page`, async () => {
      verify("own");
      const code = (await ctx.call("POST", "/schools/sA/transfer-code/reveal", "own", { password: PW })).json.code;
      const t = await ctx.call("POST", "/schools/sA/ownership-transfer", "own", { newOwnerId: "tA", password: PW });
      expect(t.status === 201 && CODE_RX.test(code), `start ${t.status}`);
      const { c, page } = await openAs("tA", `/ownership-transfer/${t.json.pending.id}`, dev, lang);
      try {
        await page.getByTestId("confirm-email-notice").waitFor({ timeout: 10000 });
        expect(await page.getByTestId("accept-transfer-email-send").isVisible(), `${tag}: no "send me a code" button`);
        expect(await page.getByTestId("accept-transfer-submit").count() === 0, `${tag}: accept offered while unconfirmed`);
        await shot(page, `accept-unconfirmed-${dev.replace(/\W+/g, "")}-${lang}`);
        await audit(page, c, `${tag} accept unconfirmed`, { phone });
      } finally { await c.close(); }
    });
  }
}

await check("answers that got lost: a transfer that was started shows as waiting, and one that was accepted opens the school as its owner; also with the page reloaded, Back, and open in a second tab", async () => {
  verify("own", "tA");
  const issues = [];
  const doneButLost = async (r) => {
    const x = new URL(r.request().url()), headers = { ...r.request().headers(), origin: BASE };
    delete headers.host;
    await r.fetch({ url: API + x.pathname + x.search, headers });
    return r.abort();
  };
  const once = (page, rx) => { let gone = false; return page.route((x) => rx.test(x.pathname), (r) => (gone || r.request().method() === "GET" ? r.fallback() : ((gone = true), doneButLost(r)))); };
  {
    const { c, page } = await openAs("own", "/dashboard/admin/danger-zone", "iPhone 13", "en");
    await once(page, /\/ownership-transfer$/);
    await page.getByTestId("transfer-target").click();
    await page.getByRole("option", { name: /Tom Teach/ }).click();
    await page.getByTestId("transfer-start").click();
    await page.getByTestId("transfer-start-password-input").fill(PW);
    await page.getByTestId("transfer-start-password-confirm").click();
    await settle(page, 1500);
    await shot(page, "start-lost");
    if (!(await page.getByTestId("transfer-pending").isVisible().catch(() => false))) issues.push(`started, but the page doesn't show it waiting: ${(await page.locator("[role=dialog]").allInnerTexts()).join(" ").replace(/\s+/g, " ").slice(0, 300)}`);
    await page.reload({ waitUntil: "load" });
    await page.getByTestId("transfer-pending").waitFor({ timeout: 10000 }).catch(() => issues.push("after a reload the waiting transfer isn't shown"));
    if (sql("select count(*) from school_ownership_transfers where status = 'pending'").trim() !== "1") issues.push("not exactly one transfer waiting");
    await c.close();
  }
  const id = sql("select id from school_ownership_transfers where status = 'pending'").trim();
  const code = (await ctx.call("POST", "/schools/sA/transfer-code/reveal", "own", { password: PW })).json.code;
  const { c, page } = await openAs("tA", `/ownership-transfer/${id}`, "iPhone 13", "en");
  const second = await newPage(c);
  await second.goto(`${BASE}/ownership-transfer/${id}`, { waitUntil: "load" });
  await second.getByTestId("accept-transfer-code").waitFor();
  await page.bringToFront();
  await once(page, /\/accept$/);
  const accept = async (p) => { await p.getByTestId("accept-transfer-password").fill(PW); await p.getByTestId("accept-transfer-code").fill(code); await p.getByTestId("accept-transfer-submit").click(); };
  await accept(page);
  await page.waitForURL(/\/dashboard\/admin/, { timeout: 8000 }).catch(() => {});
  await settle(page, 1200);
  await shot(page, "accept-lost");
  if (sql(`select owner_id from schools where id = '${u("sA")}'`).trim() !== u("tA")) issues.push("the school didn't change hands");
  if (!/\/dashboard\/admin/.test(page.url())) issues.push(`the school is theirs, and the page says: ${(await page.getByTestId("accept-transfer-page").innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  await second.bringToFront();
  await accept(second);
  await second.waitForURL(/\/dashboard\/admin/, { timeout: 8000 }).catch(() => {});
  await settle(second, 1200);
  if (!/\/dashboard\/admin/.test(second.url())) issues.push(`the second tab says: ${(await second.getByTestId("accept-transfer-page").innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  c.__problems.length = 0;
  await c.close();
  expect(issues.length === 0, issues.join("\n     "));
});

await check("Desktop: the super admin's Ownership and transfer code dialog opens from a school's Actions (owner, code card, support transfer)", async () => {
  const { c, page } = await openAs("superP", "/super_admin?section=schools", "Desktop", "en");
  try {
    await page.getByTestId(`school-actions-${u("sA")}`).first().click();
    await page.getByTestId(`school-ownership-${u("sA")}`).click();
    const dlg = page.getByTestId("support-ownership-dialog");
    await dlg.waitFor({ timeout: 10000 });
    await page.getByTestId("support-owner").waitFor({ timeout: 10000 });
    expect((await page.getByTestId("support-owner").innerText()).includes("Olga Owner"), "owner named");
    expect(await dlg.getByTestId("transfer-code-card").isVisible(), "the code card");
    expect(await page.getByTestId("support-transfer").isDisabled(), "transfer enabled without a person and a reason");
    await shot(page, "support-dialog");
    await audit(page, c, "support dialog", { phone: false });
  } finally { await c.close(); }
});

await browser.close();
preview.kill();
const failed = ctx.finish();
process.exit(failed ? 1 : 0);
