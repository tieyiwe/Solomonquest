// The app locks after a while without use and asks for the password again
// (web: lib/idleLock.ts, components/LockScreen.tsx). `UI_FILTER="lock:" pnpm test:ui`.
import path from "node:path";
import { gw } from "../realstack/gateway.mjs";
import { measure } from "./measure.mjs";

const MIN = 60_000;
export async function lockJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, GW, SB_KEY, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const lcheck = (name, fn) => check(`lock: ${name}`, async () => {
    sql(`update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex'); delete from platform_settings where key = 'sessionTimeoutMinutes'`);
    gw.logouts.length = 0;
    await fn();
  });
  /** A browser whose clock can be put forward: in all its tabs, and after a reload. */
  const browserOf = async (who, { dev = "Desktop", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    await c.addInitScript(() => { const now = Date.now.bind(Date); Date.now = () => now() + Number(localStorage.getItem("__later") ?? 0); });
    if (who) await signInScript(c, who);
    // The clock goes forward by hours here: sign-ins that last, or they run out (and can't be renewed in this harness).
    const LONG = 30 * 86400;
    await c.addInitScript(([k, more]) => { const v = JSON.parse(localStorage.getItem(k) ?? "null"); if (v && !v.lasts) localStorage.setItem(k, JSON.stringify({ ...v, lasts: true, expires_at: v.expires_at + more })); }, [SB_KEY, LONG]);
    await c.route(/\/auth\/v1\/token\?grant_type=password/, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      const x = new URL(route.request().url());
      const resp = await route.fetch({ url: GW + x.pathname + x.search });
      const body = await resp.json();
      if (body.expires_at) { body.expires_at += LONG; body.expires_in += LONG; }
      await route.fulfill({ status: resp.status(), headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(body) });
    });
    c.setDefaultTimeout(12000);
    return c;
  };
  const go = async (c, p) => { const page = await newPage(c); await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1000); return page; };
  const later = (page, ms) => page.evaluate((v) => localStorage.setItem("__later", String(Number(localStorage.getItem("__later") ?? 0) + v)), ms);
  const screen = (page) => page.getByTestId("lock-screen");
  const locked = (page) => screen(page).waitFor({ timeout: 8000 });
  const notLocked = async (page, why) => { await page.waitForTimeout(2300); expect((await screen(page).count()) === 0, why); };
  const enter = async (page, pw) => { await page.locator("#lock-password").fill(pw); await page.getByRole("button", { name: "Unlock" }).click(); };
  const unlocked = (page) => screen(page).waitFor({ state: "detached", timeout: 12000 });
  const me = (page) => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k))?.user?.id ?? null; } catch { return null; } }, SB_KEY);
  /** Every place of this browser that could hold a sign-in. */
  const secrets = (page) => page.evaluate(() => [localStorage, sessionStorage].flatMap((s) => Object.entries({ ...s })).filter(([, v]) => /eyJ|refresh_token/.test(v)).map(([k]) => k));
  const run = (who, fn, opts) => async () => {
    const c = await browserOf(who, opts);
    try { await fn(c); } catch (e) { for (const [i, p] of c.pages().entries()) await p.screenshot({ path: path.join(SHOTS, `lock-fail-${who}-${Date.now() % 100000}-${i}.png`) }).catch(() => {}); throw new Error(`${e.message} ${(e.stack ?? "").match(/lock\.mjs:\d+/g)?.slice(0, 2).join(" ") ?? ""}`); } finally { await c.close(); }
  };
  const later1 = async (page) => { await later(page, 31 * MIN); await locked(page); };

  await lcheck("30 minutes unused: the sign-in is taken out of the browser and ended at the server; taking the cover away, reloading and a new tab show nothing; a wrong password doesn't open it, the right one does", run("adminA", async (c) => {
    const page = await go(c, "/dashboard/admin/users");
    const students = () => page.getByRole("tab", { name: /students/i }).click();
    await students();
    await page.locator("tr:visible", { hasText: "Sam One" }).first().waitFor();
    await later(page, 28 * MIN);
    await notLocked(page, "locked after 28 minutes");
    await later(page, 3 * MIN);
    await locked(page);
    await page.waitForTimeout(600);
    expect((await secrets(page)).length === 0, `still in the browser: ${await secrets(page)}`);
    expect(gw.logouts.some((l) => l.userId === u("adminA") && l.scope === "local") && !gw.logouts.some((l) => l.scope === "global"), `ended at the server, here only: ${JSON.stringify(gw.logouts)}`);
    expect(!/Sam One/.test(await page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.children.length).map((e) => e.textContent).join(" "))), "the page shows under the lock");
    for (let i = 0; i < 25; i++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest("[data-lock-host]")), "Tab reaches the page under the lock");
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    expect(await screen(page).isVisible(), "Escape closed the lock");
    // Someone who knows the browser's tools: the cover removed.
    await page.evaluate(() => { document.querySelector("[data-lock-host]").remove(); document.documentElement.removeAttribute("data-locked"); });
    const asked = await page.evaluate(async () => { const stop = AbortSignal.timeout(2500); return fetch("/api/users", { signal: stop }).then((r) => r.status, (e) => e.name); });
    expect(asked === "TimeoutError" || asked === 401, `a request without the password got ${asked}`);
    await page.reload({ waitUntil: "load" });
    await locked(page);
    const html = await page.evaluate(() => document.body.textContent);
    expect(!/Sam One/.test(html) && new URL(page.url()).pathname === "/dashboard/admin/users", "reloading loads nothing and keeps the address");
    const tab = await go(c, "/dashboard/admin/settings");
    await locked(tab);
    await tab.close();
    await enter(page, "nope");
    await page.getByRole("alert").filter({ hasText: "isn't right" }).waitFor();
    expect((await me(page)) === null, "a wrong password signed in");
    await enter(page, "pw-adminA@x.test");
    await unlocked(page);
    await students();
    await page.locator("tr:visible", { hasText: "Sam One" }).first().waitFor();
    expect((await me(page)) === u("adminA"), "signed in again");
    await notLocked(page, "locked again straight away");
    c.__problems.length = 0;
  }));

  await lcheck("what was being typed in an open form is still there after unlocking, and a save on its way when it locked goes out once, with the new sign-in", run("tA", async (c) => {
    const page = await go(c, "/dashboard/teacher/assignments");
    await page.getByRole("button", { name: /new assignment|create assignment/i }).first().click();
    const form = page.getByRole("dialog").first();
    const box = form.locator("input[type=text], input:not([type])").first();
    await box.fill("QX half written");
    await later1(page);
    const sent = [];
    page.on("request", (r) => { if (/\/api\/notes/.test(r.url()) && r.method() === "POST") sent.push(r.headers().authorization); });
    // A page that saves by itself, and one that asks again and again.
    await page.evaluate(() => {
      window.__saved = fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer old" }, body: JSON.stringify({ title: "QX waited", content: "x" }) }).then((r) => r.status);
      window.__polls = Array.from({ length: 20 }, () => fetch("/api/auth/me").then((r) => r.status));
    });
    let polls = 0;
    page.on("request", (r) => { if (/\/api\/auth\/me/.test(r.url())) polls++; });
    await page.waitForTimeout(800);
    expect(sent.length === 0, "a change went out while locked");
    await enter(page, "pw-tA@x.test");
    await unlocked(page);
    expect((await box.inputValue()) === "QX half written" && (await form.isVisible()), "the open form was lost");
    const status = await page.evaluate(() => window.__saved);
    expect(status >= 200 && status < 300 && sent.length === 1 && !/old/.test(sent[0]), `the waiting save: ${status}, sent ${sent.length} time(s)`);
    expect((await page.evaluate(() => Promise.all(window.__polls))).every((s) => s === 200), "the waiting reads were answered");
    expect(polls <= 4, `20 waiting reads of one page became ${polls} requests`);
    expect(await page.evaluate(() => { const d = document.querySelector("[role=dialog]"); return d.contains(document.activeElement); }), `the cursor is back in the form, not on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 150))}`);
    c.__problems.length = 0;
  }));

  await lcheck("the last minute counts down; a touch keeps the app open; use in one tab counts for the other, which locks and opens with it", run("s1", async (c) => {
    const page = await go(c, "/dashboard/student");
    const other = await go(c, "/calendar");
    await later(page, 29 * MIN + 20_000);
    const notice = page.getByTestId("idle-warning");
    await notice.waitFor({ timeout: 5000 });
    expect(/locks in \d+ seconds/.test(await notice.innerText()), await notice.innerText());
    await page.screenshot({ path: path.join(SHOTS, "lock-warning.png") });
    await page.getByRole("button", { name: "I'm here" }).click();
    await notice.waitFor({ state: "detached" });
    await later(page, 29 * MIN);
    await notLocked(other, "the other tab locked though this one was in use");
    await later(page, 2 * MIN);
    await Promise.all([locked(page), locked(other)]);
    await enter(other, "pw-s1@x.test");
    await Promise.all([unlocked(page), unlocked(other)]);
    await page.bringToFront();
    expect((await page.locator("main").innerText()).length > 100 && new URL(page.url()).pathname === "/dashboard/student", "the first tab carries on");
    c.__problems.length = 0;
  }));

  await lcheck("the touch that wakes a device left too long isn't use: it locks", run("s1", async (c) => {
    const page = await go(c, "/dashboard/student");
    await page.evaluate(() => { const v = JSON.parse(localStorage.getItem("sq_active")); localStorage.setItem("__later", String(3 * 3600_000)); void v; window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    await locked(page);
    c.__problems.length = 0;
  }));

  await lcheck("opened again the next day it is locked before anything shows; 0 minutes switches it off; the super admin's number is used, and one out of range is refused in words", run("s1", async (c) => {
    let page = await go(c, "/dashboard/student");
    await later(page, 24 * 60 * MIN);
    await page.goto("about:blank");
    page = await newPage(c);
    let asked = 0;
    page.on("request", (r) => { if (/\/api\/(?!health)/.test(r.url()) && !/public|schools\/by-domain/.test(r.url())) asked++; });
    await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
    await locked(page);
    expect(asked === 0, `${asked} requests before the password`);
    await enter(page, "pw-s1@x.test");
    await unlocked(page);
    await page.getByText(/biology/i).first().waitFor();
    // The console.
    const sc = await browserOf("superP");
    try {
      const put = async (value) => ctx.call("PUT", "/super-admin/advanced-settings", "superP", { key: "sessionTimeoutMinutes", value });
      for (const bad of [3, -1, 481, 10.5, "30", null]) expect((await put(bad)).status === 400, `${JSON.stringify(bad)} was accepted`);
      const p2 = await go(sc, "/super_admin?tab=advanced-settings");
      if (!(await p2.getByText("Lock after minutes").count())) await p2.getByRole("button", { name: /advanced settings/i }).first().click();
      const card = p2.getByText("Lock after minutes").locator("xpath=..");
      expect((await card.locator("input").inputValue()) === "30", "30 minutes unless changed");
      await card.locator("input").fill("3");
      await card.getByText(/Enter 0 \(never\)/).waitFor();
      expect(await card.getByRole("button").isDisabled() && (await card.locator("input").getAttribute("aria-invalid")) === "true", "3 minutes can be saved");
      await card.locator("input").fill("10");
      await card.getByRole("button").click();
      await p2.getByText("Setting saved").first().waitFor();
      sc.__problems.length = 0;
    } finally { await sc.close(); }
    await page.reload({ waitUntil: "load" }); await settle(page, 1000);
    await later(page, 11 * MIN);
    await locked(page);
    await enter(page, "pw-s1@x.test");
    await unlocked(page);
    expect((await ctx.call("PUT", "/super-admin/advanced-settings", "superP", { key: "sessionTimeoutMinutes", value: 0 })).status === 200, "0 is accepted");
    await page.reload({ waitUntil: "load" }); await settle(page, 1000);
    await later(page, 5 * 24 * 60 * MIN / 100);
    await notLocked(page, "locked though it is switched off");
    // Not left for the next check: the API remembers the number for a minute.
    await ctx.call("PUT", "/super-admin/advanced-settings", "superP", { key: "sessionTimeoutMinutes", value: 30 });
    c.__problems.length = 0;
  }));

  await lcheck("View as: only the viewer's own password opens it, back in their own account; the viewed person's doesn't; nothing of either sign-in stays meanwhile", run("adminA", async (c) => {
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("s1"));
    const page = await go(c, "/dashboard/admin/users");
    await page.getByRole("tab", { name: /students/i }).click();
    await page.locator("tr", { hasText: "Sam One" }).first().getByRole("button").last().click();
    await page.getByRole("menuitem", { name: /^view as$/i }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /view as sam one/i }).click();
    await page.waitForURL(/\/dashboard\/student/);
    await settle(page, 1200);
    const other = await go(c, "/dashboard/student");
    await other.bringToFront();
    await later(page, 31 * MIN);
    await Promise.all([locked(page), locked(other)]);
    await page.waitForTimeout(500);
    expect((await secrets(page)).length === 0 && (await secrets(other)).length === 0, `left in the browser: ${[...(await secrets(page)), ...(await secrets(other))]}`);
    expect(/a•••@x\.test/i.test(await screen(page).innerText()), "it asks for the viewer's password");
    await enter(page, "pw-s1@x.test");
    await page.getByRole("alert").filter({ hasText: "isn't right" }).waitFor();
    await enter(page, "pw-adminA@x.test");
    await page.waitForURL(/\/dashboard\/admin/, { timeout: 20000 });
    await other.waitForURL(/\/dashboard\/admin/, { timeout: 20000 });
    expect((await me(page)) === u("adminA") && !(await page.getByTestId("view-as-banner").count()), "back in their own account");
    c.__problems.length = 0;
  }));

  await lcheck("a helper's tab: locking ends the help session and forgets it; the password brings the helper back to their own account, not into the other person's", run("adminA", async (c) => {
    const page = await go(c, "/dashboard/admin");
    let stopped = 0;
    await page.route(/\/api\/help\/sessions\/[^/]+\/stop/, (r) => { stopped++; return r.fulfill({ status: 200, contentType: "application/json", body: "{}" }); });
    await page.evaluate((ms) => { sessionStorage.setItem("sq_help_session", JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", token: "QX", name: "Sam" })); localStorage.setItem("__later", String(ms)); }, 31 * MIN);
    await locked(page);
    await page.waitForTimeout(400);
    expect(stopped === 1, `the help session was ended ${stopped} times`);
    expect(!(await page.evaluate(() => sessionStorage.getItem("sq_help_session"))), "the help session's key stays in the tab");
    await enter(page, "pw-adminA@x.test");
    await page.waitForURL(/\/help-sessions/);
    c.__problems.length = 0;
  }));

  await lcheck("a quiz being taken and a live class don't lock, for four hours at most; without a connection it waits until the connection is back", run("s1", async (c) => {


    const page = await go(c, `/dashboard/student/quizzes/${u("ub")}`);
    await page.getByRole("button", { name: /^(start quiz|resume quiz)$/i }).click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(SHOTS, "lock-quiz.png") });
    await later(page, 45 * MIN);
    await notLocked(page, "locked in the middle of a quiz");
    await page.goto(BASE + "/calendar", { waitUntil: "load" }); await settle(page, 800);
    await page.mouse.move(50, 50); await page.mouse.move(90, 90);
    await page.evaluate(() => { const f = document.createElement("iframe"); f.src = "https://meet.jit.si/QX"; document.body.append(f); });
    for (let i = 0; i < 4; i++) { await later(page, 40 * MIN); await notLocked(page, `locked during a live class (${i})`); }
    await later(page, 4 * 60 * MIN);
    await locked(page);
    await enter(page, "pw-s1@x.test");
    await unlocked(page);
    await page.evaluate(() => document.querySelector('iframe[src*="jit.si"]')?.remove());
    await c.setOffline(true);
    await later(page, 40 * MIN);
    await notLocked(page, "locked with no connection to check a password with");
    await page.mouse.move(120, 200); await page.keyboard.press("Shift");
    await c.setOffline(false);
    await locked(page);
    c.__problems.length = 0;
  }));

  await lcheck("not them: \"use another account\" signs out in every tab and leaves nothing; \"Forgot password?\" opens the reset; the next person sees nothing of the one before", run("s1", async (c) => {
    const page = await go(c, "/dashboard/student");
    const other = await go(c, "/calendar");
    await page.evaluate(() => localStorage.setItem("__mark", "1"));
    await later1(page);
    await locked(other);
    await page.getByRole("button", { name: /use another account/i }).click();
    await page.waitForURL(/\/auth\/login/);
    await other.waitForURL(/\/auth\/login/);
    expect((await secrets(page)).length === 0 && !(await page.evaluate(() => localStorage.getItem("sq_lock"))), "something stays");
    // The init script puts the old sign-in back at every load; only this page's own state counts from here.
    await page.locator("input[type=email]").first().fill("s2@x.test");
    await page.locator("input[type=password]").first().fill("pw-s2@x.test");
    await page.getByRole("button", { name: /^sign in$/i }).last().click();
    await page.waitForURL(/\/dashboard\/student/);
    await settle(page, 1200);
    expect((await me(page)) === u("s2") && !/Sam One/.test(await page.locator("body").innerText()), "the next person's own page");
    await later1(page);
    await page.getByRole("button", { name: /forgot password/i }).click();
    await page.waitForURL(/\/auth\/login\?reset=1/);
    await page.getByRole("button", { name: /send reset link|send/i }).first().waitFor();
    await notLocked(page, "the sign-in page is locked");
    c.__problems.length = 0;
  }));

  await lcheck("on small phones in five languages, also with large text: everything fits, nothing untranslated", async () => {
    const issues = [];
    for (const lang of ["en", "pt", "fr", "es", "sw"]) {
      await run("s1", async (c) => {
        const page = await go(c, "/dashboard/student");
        await later(page, 29 * MIN + 20_000);
        await page.getByTestId("idle-warning").waitFor();
        const w = await measure(page);
        if (w.overflow > 2) issues.push(`${lang} notice: sideways ${w.overflow}`);
        await later(page, 2 * MIN);
        await locked(page);
        await audit(page, c, `${lang} lock`, { phone: true }).catch((e) => issues.push(e.message));
        await page.screenshot({ path: path.join(SHOTS, `lock-${lang}.png`) });
        await page.addStyleTag({ content: "html { font-size: 150% !important; }" });
        await page.waitForTimeout(200);
        const over = await page.evaluate(() => { const d = document.querySelector("dialog"); return d.scrollWidth - d.clientWidth; });
        if (over > 1) issues.push(`${lang} 150%: sideways ${over}`);
        c.__problems.length = 0;
      }, { dev: "iPhone SE", lang })();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });
}
