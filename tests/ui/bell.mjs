// The bell: tapping a notification opens it, wherever the person is, and its button leads to the
// very thing it is about, also when that page is already on screen.
// `UI_FILTER="bell:" pnpm test:ui`.
import path from "node:path";

export async function bellJourneys(env) {
  const { expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const one = (q) => sql(q).trim();
  const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const note = (who, title, body, link, meta = {}) => sql(`insert into notifications (user_id, type, title, body, link, school_id, metadata) values ('${u(who)}', 'announcement', ${lit(title)}, ${lit(body)}, ${link ? lit(link) : "null"}, ${who === "superP" ? "null" : `'${u("sA")}'`}, ${lit(JSON.stringify(meta))}::jsonb)`);
  const clean = () => sql("delete from notifications where title like 'QXN%'; delete from internal_messages where subject like 'QXN%'");
  const check = (name, fn) => env.check(`bell: ${name}`, async () => { setWorld("multi"); clean(); try { await fn(); } finally { clean(); setWorld("core"); } });
  const visit = async (dev, lang, who, url, fn) => {
    const c = await newContext(dev, { lang });
    c.setDefaultTimeout(9000);
    try {
      await signInScript(c, who);
      const page = await newPage(c);
      await page.goto(BASE + url, { waitUntil: "load" });
      await settle(page, 1200);
      await fn(page);
      c.__problems.length = 0;
    } catch (e) {
      await c.pages()[0]?.screenshot({ path: path.join(SHOTS, "bell-stuck.png") }).catch(() => {});
      throw e;
    } finally { await c.close(); }
  };
  const openBell = async (page) => { await page.locator('[data-testid="bell-button"], button[aria-label*="otif"]').filter({ visible: true }).first().click(); };
  const tapNote = async (page, title) => { await openBell(page); await page.getByTestId("bell-notification").filter({ hasText: title }).click(); };
  const dialog = (page) => page.getByTestId("notification-detail");
  const LONG = `${"All of the news in one long paragraph. ".repeat(12)}QXN-THE-END`;

  for (const [dev, lang] of [["iPhone SE", "sw"], ["Desktop", "en"]]) {
    await check(`e-mails about group chats are off on the settings page until switched on, stay on after a reload, and other switches don't touch them (${dev}, ${lang})`, async () => {
      sql(`update profiles set notification_prefs = null where id = '${u("adminA")}'`);
      const saved = () => one(`select coalesce(notification_prefs->>'chat_email', 'none') || '/' || coalesce(notification_prefs->>'forum', 'none') from profiles where id = '${u("adminA")}'`);
      await visit(dev, lang, "adminA", "/settings/notifications", async (page) => {
        const on = async (id) => (await page.locator(`#${id}`).getAttribute("aria-checked")) === "true";
        const flip = async (id) => { const done = page.waitForResponse((r) => /notification-prefs/.test(r.url()) && r.request().method() === "PUT"); await page.locator(`#${id}`).click(); await done; await settle(page, 300); };
        await page.locator("#chatEmails").waitFor();
        expect(!(await on("chatEmails")) && (await on("chatMessages")) && (await on("email")), "the switches of someone who never chose");
        await flip("forumActivity");
        expect(saved() === "false/false", `another switch: ${saved()}`);
        await flip("chatEmails");
        expect(saved() === "true/false", `switched on: ${saved()}`);
        await page.reload({ waitUntil: "load" }); await page.locator("#chatEmails").waitFor(); await settle(page, 500);
        expect(await on("chatEmails"), "forgotten after a reload");
        await flip("email");
        expect(await page.locator("#chatEmails").isDisabled(), "a choice that does nothing while e-mail is off");
        const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
        expect(w[0] <= w[1] + 1, `sideways ${w}`);
        await page.screenshot({ path: path.join(SHOTS, `chat-emails-${lang}.png`), fullPage: true });
      });
      sql(`update profiles set notification_prefs = null where id = '${u("adminA")}'`);
    });
  }

  for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"]]) {
    await check(`an announcement tapped on the page it links to opens with all of its words (${dev}, ${lang})`, async () => {
      note("adminA", "QXN Snow day", `${LONG.slice(0, 297)}...`, `/dashboard/admin?school=${u("sA")}`, { fullText: LONG });
      await visit(dev, lang, "adminA", "/dashboard/admin", async (page) => {
        await tapNote(page, "QXN Snow day");
        await dialog(page).waitFor();
        const text = await dialog(page).innerText();
        expect(text.includes("QXN Snow day") && text.includes("QXN-THE-END"), `cut short: ${text.slice(-80)}`);
        expect(!/notifications\.|undefined|\{\{/.test(text), `raw text: ${text}`);
        const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
        expect(w[0] <= w[1] + 1, `sideways ${w}`);
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(SHOTS, `bell-detail-${lang}.png`) });
        for (let i = 0; i < 30 && one("select is_read from notifications where title like 'QXN%'") !== "t"; i++) await page.waitForTimeout(100);
        expect(one("select is_read from notifications where title like 'QXN%'") === "t", "still unread");
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "detached" });
        // Given back a moment after the window is gone.
        await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "bell-button", null, { timeout: 3000 }).catch(() => { throw new Error("the keyboard lost its place"); });
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")) === "bell-button", "the keyboard didn't stay on the bell");
      });
    });
  }

  await check("a super admin already in the console is taken to the section a notification names", async () => {
    note("superP", "QXN New request", "A school asks to join.", "/super_admin?section=school-requests");
    await visit("Desktop", "en", "superP", "/super_admin?section=schools", async (page) => {
      const heading = () => page.evaluate(() => document.querySelector("main h1, main h2, h1")?.textContent ?? "");
      const before = await heading();
      await tapNote(page, "QXN New request");
      await page.getByTestId("notification-open").click().catch(() => {});
      await page.getByText(/school requests/i).filter({ visible: true }).nth(1).waitFor().catch(() => {});
      await settle(page, 700);
      expect(new URL(page.url()).searchParams.get("section") === "school-requests" && (await heading()) !== before, `still on "${await heading()}" (${page.url()})`);
      await page.screenshot({ path: path.join(SHOTS, "bell-console.png") });
    });
  });

  await check("a notification about a tab of the page on screen shows that tab", async () => {
    note("adminA", "QXN Zelle payment", "Someone paid.", "/dashboard/admin/accounting?tab=zelle");
    await visit("Desktop", "en", "adminA", "/dashboard/admin/accounting", async (page) => {
      await tapNote(page, "QXN Zelle payment");
      await page.getByTestId("notification-open").click();
      await page.waitForFunction(() => /zelle/i.test(document.querySelector('[role=tab][data-state=active], [role=tab][aria-selected=true]')?.textContent ?? ""));
    });
  });

  await check("a message tapped in the bell opens that message, from another page and from Messages itself", async () => {
    const body = `${"Long letter to the admin. ".repeat(10)}QXN-LAST-WORD`;
    for (const n of ["one", "two"]) sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body, is_read) values ('${u("sA")}', '${u("p2")}', '${u("adminA")}', 'QXN ${n}', ${lit(body + n)}, false)`);
    await visit("iPhone 13", "en", "adminA", "/dashboard/admin", async (page) => {
      const tapMessage = async (n) => {
        await openBell(page);
        await page.getByRole("button", { name: /^Messages/ }).filter({ visible: true }).last().click();
        await page.locator("li button").filter({ hasText: `QXN ${n}` }).last().click();
        await page.getByText(`QXN-LAST-WORD${n}`).waitFor();
      };
      await tapMessage("one");
      await tapMessage("two");
      expect(one("select count(*) from internal_messages where subject like 'QXN%' and is_read") === "2", "not marked read");
      // One that is gone says so.
      await page.goto(`${BASE}/messages?id=${u("sA")}`, { waitUntil: "load" });
      await page.getByText("We couldn't find that.").waitFor();
    });
  });

  await check("on the Notifications page, one with nowhere to go opens in place; one with a page goes there", async () => {
    note("adminA", "QXN Reminder", "Bring the keys.", "/notifications");
    note("adminA", "QXN Branding", "Look at this.", "/dashboard/admin/branding");
    await visit("iPhone 13", "en", "adminA", "/notifications", async (page) => {
      await page.getByTestId("notification-row").filter({ hasText: "QXN Reminder" }).click();
      await dialog(page).waitFor();
      expect((await page.getByTestId("notification-open").count()) === 0, "a button that leads nowhere");
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await page.getByTestId("notification-row").filter({ hasText: "QXN Branding" }).click();
      await page.waitForURL(/\/dashboard\/admin\/branding/);
    });
  });

  await check("Messages: a reply to a message I sent goes to its reader, and a recent contact is filled in", async () => {
    sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body) values ('${u("sA")}', '${u("adminA")}', '${u("p2")}', 'QXN sent', 'My words')`);
    const name = one(`select first_name || ' ' || last_name from profiles where id = '${u("p2")}'`);
    await visit("Desktop", "en", "adminA", "/messages", async (page) => {
      await page.getByRole("button", { name: "Sent" }).click();
      await page.getByRole("button", { name: /QXN sent/ }).click();
      await page.getByRole("button", { name: "Reply" }).filter({ visible: true }).click();
      const to = page.getByRole("textbox", { name: "To" });
      await to.waitFor();
      expect(!/undefined|messages\./.test(await page.locator("main").innerText()), "raw text");
      expect((await to.inputValue()).includes(name), `the reply is addressed to "${await to.inputValue()}", not ${name}`);
      await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
      await page.getByRole("button", { name, exact: false }).first().click();
      await to.waitFor();
      expect((await to.inputValue()).includes(name), `a recent contact opened a letter to "${await to.inputValue()}"`);
    });
  });

  await check("Messages: older ones than the newest 200 can be listed, found and opened", async () => {
    sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body, is_read, created_at)
           select '${u("sA")}', '${u("p2")}', '${u("adminA")}', 'QXN ' || g, 'x', true, now() - g * interval '1 day' from generate_series(1, 260) g`);
    await visit("iPhone 13", "en", "adminA", "/messages", async (page) => {
      const oldest = page.getByRole("button", { name: /QXN 260/ });
      expect((await oldest.count()) === 0, "all at once");
      await page.getByRole("button", { name: "Load older messages" }).click();
      await oldest.waitFor();
      expect((await page.getByRole("button", { name: "Load older messages" }).count()) === 0, "a button that brings nothing");
      await page.getByRole("button", { name: "Search" }).first().click();
      await page.getByPlaceholder(/search/i).first().fill("QXN 259");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: /QXN 259/ }).click();
      await page.getByRole("heading", { name: "QXN 259" }).waitFor();
    });
  });
}
