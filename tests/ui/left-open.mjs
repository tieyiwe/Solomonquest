// The status page of an application made without an account, left open on a
// shared computer: cleared after 30 minutes without use (owner's decision 16,
// 2026-12-30; web: lib/statusLink.ts). `UI_FILTER="left:" pnpm test:ui`.
import path from "node:path";
import { stripe, stripeOn, stripeOff } from "./stripe-standin.mjs";

const MIN = 60_000;
export async function leftOpenJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, SHOTS, newContext, newPage, settle, audit } = env;
  const lcheck = (name, fn) => check(`left: ${name}`, fn);
  let n = 0;
  const applies = async () => {
    sql(`update schools set applications_open = true where id = '${u("sA")}'`);
    const email = `left${++n}@x.test`, ip = { "X-Forwarded-For": `10.98.0.${n}` };
    await ctx.call("POST", "/guest-applications/send-code", null, { email, schoolId: u("sA") }, ip);
    const code = ctx.emails.filter((m) => m.to === email).at(-1).subject.match(/\b\d{6}\b/)[0];
    const v = await ctx.call("POST", "/guest-applications/verify-code", null, { email, code }, ip);
    const r = await ctx.call("POST", "/guest-applications", null, { verificationToken: v.json.verificationToken, firstName: "Ada", lastName: `Leftopen${n}`, schoolId: u("sA"), courseIds: [u("cA")], locale: "en" }, ip);
    expect(r.status === 201, `applied: ${r.status} ${JSON.stringify(r.json)}`);
    return { ...r.json, email, name: `Leftopen${n}` };
  };
  /** A browser whose clock can be put forward: also after a reload. */
  const browserOf = async (dev = "Desktop", lang = "en") => {
    const c = await newContext(dev, { lang });
    await c.addInitScript(() => { const now = Date.now.bind(Date); Date.now = () => now() + Number(localStorage.getItem("__later") ?? 0); });
    c.setDefaultTimeout(12000);
    return c;
  };
  const opened = async (c, a) => {
    const page = await newPage(c);
    await page.goto(`${BASE}/applications/status#${a.statusToken}`, { waitUntil: "load" });
    await page.getByTestId("application-status").waitFor({ timeout: 15000 });
    await settle(page, 500);
    return page;
  };
  const later = (page, ms) => page.evaluate((v) => localStorage.setItem("__later", String(Number(localStorage.getItem("__later") ?? 0) + v)), ms);
  const wake = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const closed = (page) => page.getByTestId("guest-status-expired").waitFor({ timeout: 14000 });
  /** Nothing of the application on the page, in the address or in what the browser keeps. */
  const nothingLeft = async (page, a) => {
    const all = await page.evaluate(() => [document.documentElement.innerHTML, location.href, ...[localStorage, sessionStorage].flatMap((s) => Object.values({ ...s }))].join("\n"));
    for (const [what, x] of [["name", a.name], ["e-mail address", a.email], ["code", a.statusToken]]) expect(!all.includes(x), `their ${what} is still there`);
  };
  const stillOpen = async (page, why) => expect((await page.getByTestId("application-status").count()) === 1 && (await page.getByTestId("guest-status-expired").count()) === 0, why);

  await lcheck("30 minutes without use clears the applicant's details and what the browser kept, by itself, on waking and with Back; it says why, and the link pasted or opened again brings it back", async () => {
    const a = await applies();
    const c = await browserOf();
    try {
      const page = await opened(c, a);
      expect(!(await page.evaluate(() => location.href)).includes(a.statusToken), "the code stays in the address, so in the history");
      await page.reload({ waitUntil: "load" });
      await page.getByTestId("application-status").waitFor();
      await later(page, 25 * MIN); await wake(page);
      await stillOpen(page, "cleared after 25 minutes");
      await page.mouse.move(200, 200); await page.mouse.move(240, 260); // use
      await later(page, 25 * MIN); await wake(page);
      await stillOpen(page, "cleared 25 minutes after it was used");
      // By itself.
      await later(page, 6 * MIN);
      await closed(page);
      await nothingLeft(page, a);
      expect(/30 minutes/.test(await page.getByTestId("guest-status-expired").innerText()), "it doesn't say why");
      await page.screenshot({ path: path.join(SHOTS, "left-open.png") });
      await page.reload({ waitUntil: "load" }); await settle(page, 600);
      await nothingLeft(page, a);
      expect((await page.getByTestId("guest-status-expired").count()) === 1, "after a reload it no longer says why");
      // Pasted: something else first, then the link itself.
      await page.locator("#status-link").fill("ada@x.test");
      await page.getByRole("button", { name: "Open my application" }).click();
      await page.getByRole("alert").filter({ hasText: "isn't the private link" }).waitFor();
      await page.locator("#status-link").fill(`  ${BASE}/applications/status#${a.statusToken} `);
      await page.getByRole("button", { name: "Open my application" }).click();
      await page.getByTestId("application-status").waitFor();
      // Asleep for hours; the first touch is somebody else's, perhaps: it doesn't count as use.
      await later(page, 5 * 60 * MIN);
      await page.mouse.move(100, 100);
      await page.getByTestId("guest-status-expired").waitFor({ timeout: 2000 });
      await nothingLeft(page, a);
      // The e-mail's link opened in this same tab.
      await page.evaluate((h) => { location.hash = h; }, a.statusToken);
      await page.getByTestId("application-status").waitFor();
      // Gone to another page of the site and left; then Back.
      await page.evaluate(() => { location.href = "/alpha"; });
      await page.waitForURL(/\/alpha$/); await settle(page, 500);
      await later(page, 31 * MIN);
      await page.goBack({ waitUntil: "load" }).catch(() => {});
      await closed(page);
      await nothingLeft(page, a);
    } finally { await c.close(); }
  });

  await lcheck("not while they pay: back from the card page after an hour, their application is there and the payment is checked; a second look half an hour later isn't", async () => {
    await stripeOn();
    const a = await applies();
    const c = await browserOf("iPhone 13");
    try {
      sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}';
           update student_applications set fee_status = 'awaiting_payment', fee_amount_cents = 5000, fee_currency = 'usd' where id = '${a.id ?? a.applicationId}'`);
      await c.route(/checkout\.stripe\.test/, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<h1>card page</h1>" }));
      const page = await opened(c, a);
      const before = stripe.sessions.size;
      // The card page is slow to come: nothing is cleared under them.
      let go; const held = new Promise((r) => { go = r; });
      await page.route("**/api/guest-applications/fee-checkout", async (r) => { await held; return r.fallback(); });
      await page.getByTestId("fee-card").getByRole("button").first().click();
      await later(page, 31 * MIN); await wake(page);
      await stillOpen(page, "cleared while the payment was being started");
      go();
      await page.waitForURL(/checkout\.stripe\.test/, { timeout: 15000 });
      expect(stripe.sessions.size === before + 1, "no payment was started");
      const back = await newPage(c); // the clock lives in the app's own storage
      await back.goto(BASE + "/help", { waitUntil: "load" }); await later(back, 60 * MIN); await back.close();
      const asked = page.waitForRequest(/fee-checkout\/confirm/, { timeout: 15000 });
      await page.goto(`${BASE}/applications/status?checkout=success`, { waitUntil: "load" });
      await asked;
      await page.getByTestId("application-status").waitFor({ timeout: 15000 });
      await page.waitForTimeout(12000); // the check is given up; the address keeps ?checkout=success
      await later(page, 31 * MIN);
      await page.reload({ waitUntil: "load" });
      await closed(page);
      await nothingLeft(page, a);
      c.__problems.length = 0;
    } finally { stripeOff(); await c.close(); }
  });

  await lcheck("the page that asks for the link again: every language, on a small phone", async () => {
    const a = await applies();
    const words = { en: /30 minutes/, pt: /30 minutos/, fr: /30 minutes/, es: /30 minutos/, sw: /dakika 30/ };
    for (const [lang, re] of Object.entries(words)) {
      const c = await browserOf("iPhone SE", lang);
      try {
        const page = await opened(c, a);
        await later(page, 31 * MIN); await wake(page);
        await closed(page);
        const text = await page.getByTestId("guest-status-expired").innerText();
        expect(re.test(text) && !/schoolSite\./.test(text), `${lang}: ${text}`);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect(wide <= 0, `${lang}: ${wide}px too wide`);
        await page.screenshot({ path: path.join(SHOTS, `left-open-${lang}.png`) });
        await nothingLeft(page, a);
      } finally { await c.close(); }
    }
  });
}
