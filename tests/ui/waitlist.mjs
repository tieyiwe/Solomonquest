// The waiting list and a chosen opening time on the real pages: a visitor asks to be told, the
// school picks the time, reads and downloads the list, writes its own words, and opens.
// `UI_FILTER="waitlist:" pnpm test:ui`.
import fs from "node:fs";
import path from "node:path";

export async function waitlistJourneys(env) {
  const { expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const one = (q) => sql(q).trim();
  const A = { toString: () => u("sA") }; // looked up when used: the world is made later
  const reset = () => sql(`delete from application_waitlist; delete from programs where name like 'QXW %'; update schools set applications_open = false, applications_open_at = null where id = '${A}'; update school_admission_settings set waitlist_title = null, waitlist_message = null, waitlist_email_subject = null, waitlist_email_message = null`);
  const check = async (name, fn) => { setWorld("multi"); await env.check(name, async () => { const was = one(`select applications_open from schools where id = '${A}'`); await env.ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") }); try { reset(); await fn(); } finally { reset(); sql(`update schools set applications_open = '${was}' where id = '${A}'`); env.ctx.emails.length = 0; } }); setWorld("core"); };
  const visit = async (dev, lang, who, url, fn) => {
    const c = await newContext(dev, { lang });
    try {
      if (who) await signInScript(c, who);
      const page = await newPage(c);
      await page.goto(`${BASE}${url}`, { waitUntil: "load" });
      await settle(page, 1200);
      await fn(page);
      c.__problems.length = 0;
    } catch (e) {
      await c.pages()[0]?.screenshot({ path: path.join(SHOTS, "waitlist-stuck.png") }).catch(() => {});
      throw e;
    } finally { await c.close(); }
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `waitlist-${name}.png`), fullPage: true });
  const fits = async (page) => { const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); expect(w[0] <= w[1] + 1, "sideways: " + w.join()); };
  const noRaw = async (page) => { const text = await page.locator("body").innerText(); expect(!/waitlist\.|\{\{|\{schoolName|undefined|Invalid Date|NaN/.test(text), "raw text: " + (/.{0,40}(waitlist\.|\{\{|\{schoolName|undefined|Invalid Date|NaN).{0,40}/.exec(text)?.[0])); };
  const slug = () => one(`select slug from schools where id = '${A}'`);

  for (const [dev, lang] of [["iPhone SE", "es"], ["Desktop", "en"], ["iPhone SE", "fr"]]) {
    await check(`waitlist: a visitor of a closed school leaves a name and an e-mail (${dev}, ${lang})`, async () => {
      sql(`insert into programs (school_id, name, is_active) values ('${A}', 'QXW Nursing', true); update schools set applications_open_at = now() + interval '9 days' where id = '${A}'`);
      await visit(dev, lang, null, `/${slug()}`, async (page) => {
        await noRaw(page); await fits(page); await shot(page, `page-${dev.replace(/ /g, "")}-${lang}`);
      });
      await visit(dev, lang, null, `/${slug()}/apply`, async (page) => {
        await page.getByTestId("waitlist-form").waitFor({ timeout: 8000 });
        expect(/\d/.test(await page.getByTestId("opens-on").innerText()), "the opening time isn't shown");
        await noRaw(page); await fits(page);
        const form = page.getByTestId("waitlist-form");
        await form.locator("button[type=submit]").click();
        await form.getByRole("alert").waitFor({ timeout: 4000 });
        await form.locator("select").selectOption({ label: "QXW Nursing" });
        await form.locator("input").nth(0).fill("Wanda Waiting");
        await form.locator("input").nth(1).fill("wanda@");
        await form.locator("button[type=submit]").click();
        expect((await form.getByRole("alert").count()) === 1 && one("select count(*) from application_waitlist") === "0", "a bad address was taken");
        await form.locator("input").nth(1).fill("Wanda@wait.test");
        await shot(page, `form-${dev.replace(/ /g, "")}-${lang}`);
        await form.locator("button[type=submit]").dblclick();
        await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 });
        await noRaw(page); await fits(page);
      });
      expect(one("select string_agg(w.name || '|' || w.email || '|' || w.locale || '|' || p.name, ',') from application_waitlist w join programs p on p.id = w.program_id") === `Wanda Waiting|wanda@wait.test|${lang}|QXW Nursing`, "stored: " + one("select coalesce(json_agg(w)::text, '-') from application_waitlist w"));
    });
  }

  await check("waitlist: a closed program of an open school is 'Opening soon' on the page, and its button leads to its own list", async () => {
    sql(`update schools set applications_open = true where id = '${A}'; insert into programs (school_id, name, is_active, opens_at) values ('${A}', 'QXW Theology', false, now() + interval '20 days'), ('${A}', 'QXW Open', true, null)`);
    await visit("iPhone SE", "en", null, `/${slug()}`, async (page) => {
      const card = page.getByTestId("opening-program").filter({ hasText: "QXW Theology" });
      await card.scrollIntoViewIfNeeded({ timeout: 8000 });
      await fits(page);
      await card.screenshot({ path: path.join(SHOTS, "waitlist-card.png") });
      await card.getByRole("button").click();
      await page.getByTestId("waitlist-form").waitFor({ timeout: 8000 });
      const body = await page.locator("main, body").first().innerText();
      expect(/QXW Theology is opening soon/.test(body) && (await page.getByTestId("waitlist-form").locator("select").count()) === 0, "not about this program");
      await page.getByLabel("Your name").fill("Theo"); await page.getByLabel("Email address").fill("theo@wait.test");
      await page.getByTestId("waitlist-form").locator("button[type=submit]").click();
      await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 });
      await shot(page, "joined");
    });
    expect(one("select p.name from application_waitlist w join programs p on p.id = w.program_id") === "QXW Theology", "stored");
  });

  for (const dev of ["iPhone SE", "Desktop"]) {
    await check(`waitlist: the school plans the opening, changes its mind, reads and downloads the list, removes someone, and opens (${dev})`, async () => {
      sql(`insert into application_waitlist (school_id, name, email, created_at) values ('${A}', 'Ann One', 'ann@wait.test', now() - interval '2 days'), ('${A}', '=HYPERLINK("x")', 'bob@wait.test', now()), ('${u("sB")}', 'QX_B_secret', 'beta@wait.test', now())`);
      const at = () => one(`select coalesce(to_char(applications_open_at at time zone 'utc', 'YYYY-MM-DD HH24:MI'), '-') from schools where id = '${A}'`);
      await visit(dev, "en", "own", "/dashboard/admin/admissions", async (page) => {
        const box = page.getByTestId("schedule-opening");
        await box.getByRole("button").first().click();
        const input = box.locator("input[type=datetime-local]");
        await input.fill("2020-01-01T09:00"); await box.getByRole("button", { name: "Save date" }).click();
        await box.getByRole("alert").waitFor({ timeout: 4000 }); expect(at() === "-", "the past was saved");
        const year = new Date().getFullYear() + 1;
        await input.fill(`${year}-03-04T09:30`);
        const want = await page.evaluate((v) => new Date(v).toISOString().slice(0, 16).replace("T", " "), `${year}-03-04T09:30`);
        await fits(page); await shot(page, `schedule-${dev.replace(/ /g, "")}`);
        await box.getByRole("button", { name: "Save date" }).click();
        await box.getByText(/Applications open .*9:30|Applications open .*09:30/).waitFor({ timeout: 8000 });
        expect(at() === want, `stored ${at()}, wanted ${want}`);
        await box.getByRole("button", { name: "Cancel the date" }).click();
        await box.getByRole("button", { name: "Choose a date" }).waitFor({ timeout: 8000 });
        expect(at() === "-", "still planned");
        expect(/2/.test(await page.getByTestId("waitlist-link").innerText()), "the count on the button");
        await page.getByTestId("waitlist-link").click();
        const list = page.getByTestId("waitlist-people");
        await list.waitFor({ timeout: 8000 });
        const text = await list.innerText();
        expect(/Ann One/.test(text) && /ann@wait\.test/.test(text) && /Joined .*\d/.test(text) && !/QX_B_secret|beta@/.test(text), "the list: " + text);
        await noRaw(page); await fits(page); await shot(page, `list-${dev.replace(/ /g, "")}`);
        const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }), page.getByTestId("waitlist-export").click()]);
        const csv = fs.readFileSync(await dl.path(), "utf8");
        expect(/ann@wait\.test/.test(csv) && /\d{4}-\d\d-\d\d \d\d:\d\d/.test(csv) && !/(^|,|")=HYPERLINK/m.test(csv), "the file: " + csv);
        await page.getByRole("button", { name: "Remove Ann One" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
        await list.getByText("Ann One").waitFor({ state: "detached", timeout: 8000 });
        await page.goto(`${BASE}/dashboard/admin/admissions`, { waitUntil: "load" }); await settle(page, 1200);
        await page.getByRole("button", { name: /publish now|open applications/i }).first().click();
        const ask = page.getByRole("alertdialog"); await ask.waitFor({ timeout: 8000 });
        expect(/1 person is waiting/.test(await ask.innerText()), await ask.innerText());
        await shot(page, `ask-${dev.replace(/ /g, "")}`);
        await ask.getByRole("button", { name: "Open applications" }).click();
        await box.waitFor({ state: "detached", timeout: 8000 });
      });
      for (let i = 0; i < 50 && !env.ctx.emails.some((m) => m.to === "bob@wait.test"); i++) await new Promise((r) => setTimeout(r, 100));
      expect(env.ctx.emails.filter((m) => /@wait\.test/.test(m.to)).map((m) => m.to).join() === "bob@wait.test", "told: " + env.ctx.emails.map((m) => m.to));
      const mail = env.ctx.emails.find((m) => m.to === "bob@wait.test");
      const link = mail.html.match(/href="([^"]*\/apply[^"]*)"/)[1].replace(/^https?:\/\/[^/]+/, "").replace(/&amp;/g, "&");
      await visit(dev, "en", null, link, async (page) => { expect((await page.getByTestId("waitlist-form").count()) === 0, "the link leads to the waiting list, not the application"); });
    });
  }

  await check("waitlist: the school writes its own words, sees them in the preview, and visitors read them; back to standard", async () => {
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist?tab=messages", async (page) => {
      await page.locator("#waitlist-title").waitFor({ timeout: 8000 });
      expect(/opening soon/i.test(await page.locator("#waitlist-title").inputValue()), "the standard text isn't there to edit");
      await page.locator("#waitlist-title").fill("Our doors open in spring");
      await page.locator("#waitlist-emailMessage").fill("Dear {name}, welcome to {schoolName}.");
      await page.frameLocator("[data-testid=waitlist-preview] iframe").getByText(/Dear .*, welcome to Alpha/).waitFor({ timeout: 8000 });
      await fits(page); await shot(page, "messages");
      await page.getByRole("button", { name: "Save messages" }).click();
      for (let i = 0; i < 40 && one(`select count(*) from school_admission_settings where waitlist_title = 'Our doors open in spring'`) !== "1"; i++) await page.waitForTimeout(100);
    });
    expect(one(`select (waitlist_message is null)::text || (waitlist_email_subject is null)::text from school_admission_settings where school_id = '${A}'`) === "truetrue", "unchanged texts were stored as the school's own");
    await visit("iPhone SE", "fr", null, `/${slug()}/apply`, async (page) => { await page.getByRole("heading", { name: "Our doors open in spring" }).waitFor({ timeout: 8000 }); });
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist?tab=messages", async (page) => {
      await page.getByRole("button", { name: "Use the standard text" }).click({ timeout: 8000 });
      await page.getByRole("button", { name: "Save messages" }).click();
      for (let i = 0; i < 40 && one(`select count(*) from school_admission_settings where waitlist_title is not null or waitlist_email_message is not null`) !== "0"; i++) await page.waitForTimeout(100);
    });
    expect(one(`select count(*) from school_admission_settings where waitlist_title is not null or waitlist_email_message is not null`) === "0", "not back to standard");
  });

  await check("waitlist: a program made closed with an opening time stays closed; an old window doesn't close one that opened by itself", async () => {
    const year = new Date().getFullYear() + 1;
    const row = () => one(`select is_active::text || '/' || (opens_at is not null)::text from programs where name like 'QXW %'`);
    const save = async (page, method) => { const w = page.waitForResponse((r) => /\/api\/programs/.test(r.url()) && r.request().method() === method, { timeout: 12000 }); await page.getByRole("dialog").locator("[class*=justify-end] button").last().click(); const r = await w; expect(r.ok(), await r.text()); };
    await visit("iPhone SE", "en", "own", "/dashboard/admin/programs", async (page) => {
      await page.getByRole("button", { name: /new program|add program|create program/i }).first().click();
      const d = page.getByRole("dialog");
      await d.locator("input").first().fill("QXW Music");
      const dates = d.locator("input[type=date]");
      await dates.nth(0).fill(`${year}-09-01`); await dates.nth(1).fill(`${year + 1}-06-01`);
      await d.locator("#program-active, [role=switch]").last().click();
      await d.getByTestId("program-opening").locator("input").fill(`${year}-02-01T08:00`);
      await d.getByTestId("program-opening").scrollIntoViewIfNeeded(); await fits(page);
      await page.screenshot({ path: path.join(SHOTS, "waitlist-program.png") });
      await save(page, "POST");
      expect(row() === "false/true", "stored " + row());
      const id = one("select id from programs where name = 'QXW Music'");
      await page.getByTestId(`program-opens-${id}`).first().waitFor({ timeout: 8000 });
      await page.locator('main button[aria-label*="QXW Music"]').filter({ has: page.locator("svg.lucide-pencil") }).first().click();
      await d.getByTestId("program-opening").waitFor({ timeout: 8000 });
      sql(`update programs set is_active = true, opens_at = null where id = '${id}'`); // its time came meanwhile
      await d.locator("input").first().fill("QXW Music II");
      await save(page, "PATCH");
      expect(row() === "true/false", "an old window closed it again: " + row());
    });
  });
}
