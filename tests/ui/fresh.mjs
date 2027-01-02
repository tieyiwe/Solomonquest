// What is on the page is what is true now (tests/ui/run.mjs runs these;
// `UI_FILTER="fresh:" pnpm test:ui`): a page whose file didn't arrive, a menu
// or a tab opened again, an invitation accepted meanwhile, replies in chat.
import path from "node:path";

export async function freshJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle } = env;
  const fcheck = (name, fn) => check(`fresh: ${name}`, fn);
  const one = (q) => sql(q).trim();
  const open = async (who, p, dev = "Desktop", lang = "en") => {
    const c = await newContext(dev, { lang });
    // Every "Something went wrong" that was on screen, however briefly, also before a reload.
    await c.addInitScript(() => {
      const look = () => {
        if (/Something went wrong/.test(document.body?.innerText ?? "")) sessionStorage.setItem("__went_wrong", "1");
        requestAnimationFrame(look);
      };
      look();
      sessionStorage.setItem("__loads", String(Number(sessionStorage.getItem("__loads") ?? 0) + 1));
    });
    await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(12000);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 900);
    return { c, page, close: async () => { c.__problems.length = 0; await c.close(); } };
  };
  const kept = (page, k) => page.evaluate((x) => sessionStorage.getItem(x), k);
  const file = (x) => /\/assets\/StudentTranscript-[^/]*\.js$/.test(x.pathname);
  const go = (page, to) => page.locator(`a[href="${to}"]:visible`).first().click();
  const TO = "/dashboard/student/transcript";

  await fcheck("a new version was published since the tab was opened: the page of the menu tapped comes up, without \"Something went wrong\" on the way", async () => {
    const { page, close } = await open("s1", "/dashboard/student");
    // The old file is gone: the host answers with index.html, until the tab has the new version.
    await page.route(file, async (r) => ((await kept(page, "__loads").catch(() => "2")) === "1" ? r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><p>app</p>" }) : r.fallback()));
    await go(page, TO);
    await page.waitForFunction(() => sessionStorage.getItem("__loads") === "2", null, { timeout: 15000 });
    await page.locator("h1").first().waitFor();
    await settle(page, 900);
    expect(page.url().endsWith(TO), `it went to ${page.url()}`);
    expect((await kept(page, "__went_wrong")) === null, "\"Something went wrong\" was shown");
    expect((await page.getByTestId("page-not-loaded").count()) === 0, "it says the page could not be loaded");
    await close();
  });

  await fcheck("the connection drops for a second as a menu is tapped: the page is asked for again and comes up; no error on the way, and never more than one reload", async () => {
    const { page, close } = await open("s1", "/dashboard/student");
    let failed = 0;
    await page.route(file, (r) => (failed++ < 1 ? r.abort() : r.fallback()));
    await go(page, TO);
    await page.waitForFunction((to) => location.pathname === to && document.querySelector("h1"), TO);
    await settle(page, 1500);
    expect(failed >= 1, "the file was never refused: the test proves nothing");
    // Asking again is enough, unless the browser had been fetching the file ahead: it then remembers the failure, and the tab loads itself once, at the page tapped.
    const loads = await kept(page, "__loads");
    expect(loads === "1" || (loads === "2" && failed >= 2), `the app was loaded ${loads} times`);
    expect((await page.getByTestId("page-not-loaded").count()) === 0, "it says the page could not be loaded");
    expect((await kept(page, "__went_wrong")) === null, "\"Something went wrong\" was shown");
    await close();
  });

  await fcheck("a page that can't be loaded at all says so and offers to try again, and doesn't reload in circles", async () => {
    const { page, close } = await open("s1", "/dashboard/student", "iPhone SE");
    await page.route(file, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html>" }));
    await page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, TO);
    await page.getByTestId("page-not-loaded").waitFor({ timeout: 20000 });
    await page.waitForTimeout(2500);
    expect((await kept(page, "__loads")) === "2", `loaded ${await kept(page, "__loads")} times`);
    expect((await kept(page, "__went_wrong")) === null, "\"Something went wrong\" was shown");
    await page.unroute(file);
    await page.getByTestId("page-not-loaded").getByRole("button").click();
    await page.locator("h1").first().waitFor();
    await close();
  });

  await fcheck("Users: someone accepts an invitation; another tab, another menu and back, or just waiting shows them at once", async () => {
    const inv = "00000000-0000-4000-8000-0000000d2e01", who = "00000000-0000-4000-8000-0000000d2e02", mail = "qx-fresh@x.test";
    sql(`insert into invitations (id, school_id, email, role, invited_by) values ('${inv}', '${u("sA")}', '${mail}', 'student', '${u("adminA")}')`);
    const { page, close } = await open("adminA", "/dashboard/admin/users?tab=students");
    try {
      const row = page.locator("text=Qxfresh Newcomer >> visible=true").first();
      expect((await row.count()) === 0, "already there");
      await page.getByRole("tab").last().click();
      await page.locator(`text=${mail} >> visible=true`).first().waitFor();
      // They accept while the admin looks at the invitations.
      sql(`insert into auth.users (id, email) values ('${who}', '${mail}') on conflict do nothing;
           insert into profiles (id, email, first_name, last_name, role, school_id) values ('${who}', '${mail}', 'Qxfresh', 'Newcomer', 'student', '${u("sA")}')
             on conflict (id) do update set first_name = 'Qxfresh', last_name = 'Newcomer', role = 'student', school_id = excluded.school_id;
           insert into school_memberships (user_id, school_id, role) values ('${who}', '${u("sA")}', 'student') on conflict do nothing;
           update invitations set status = 'accepted', accepted_at = now() where id = '${inv}'`);
      await page.waitForTimeout(3100); // well within the minute it used to take
      await page.getByRole("tab").nth(1).click();
      await row.waitFor({ timeout: 6000 }).catch(() => { throw new Error("another tab and back still shows the old list"); });
      // Renamed elsewhere: another menu and back.
      sql(`update profiles set last_name = 'Renamed' where id = '${who}'`);
      await go(page, "/dashboard/admin/courses");
      await page.waitForURL(/admin\/courses/);
      await page.waitForTimeout(3100);
      await page.goBack();
      await page.getByRole("tab").nth(1).click();
      await page.locator("text=Qxfresh Renamed >> visible=true").first().waitFor({ timeout: 6000 }).catch(() => { throw new Error("another menu and back still shows the old list"); });
      // And by itself.
      sql(`update profiles set last_name = 'Waited' where id = '${who}'`);
      await page.locator("text=Qxfresh Waited >> visible=true").first().waitFor({ timeout: 36000 }).catch(() => { throw new Error("the open list isn't read again"); });
    } finally {
      sql(`delete from invitations where id = '${inv}'; delete from school_memberships where user_id = '${who}'; delete from profiles where id = '${who}'; delete from auth.users where id = '${who}'`);
      await close();
    }
  });

  for (const [dev, lang, reply] of [["Desktop", "en", /^Reply$/], ["iPhone SE", "fr", /^Répondre$/]]) {
    await fcheck(`chat: a reply is read where it stands, with what it answers above it, and answering is one tap (${dev}, ${lang})`, async () => {
      const ch = "00000000-0000-4000-8000-0000000d3c01", msg = "00000000-0000-4000-8000-0000000d3c02";
      sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${ch}', '${u("sA")}', 'QX replies', 'private','${u("tA")}');
           insert into chat_channel_members (channel_id, user_id, last_read_at) values ('${ch}', '${u("tA")}', now()), ('${ch}', '${u("s1")}', now() - interval '1 hour');
           insert into chat_messages (id, channel_id, sender_id, content, created_at) values ('${msg}', '${ch}', '${u("tA")}', 'QX the first message', now() - interval '3 hours');
           insert into chat_messages (channel_id, sender_id, content, created_at) select '${ch}', '${u("tA")}', 'QX filler ' || g, now() - interval '2 hours' + g * interval '1 second' from generate_series(1, 70) g;
           insert into chat_messages (channel_id, sender_id, content, thread_parent_id) values ('${ch}', '${u("tA")}', 'QX an earlier reply', '${msg}')`);
      const { c, page, close } = await open("s1", "/chat", dev, lang);
      try {
        // The list of conversations shows it, and counts it.
        const item = page.getByText("QX replies").first();
        await item.waitFor();
        await page.getByText("QX an earlier reply").first().waitFor();
        await item.click();
        const said = page.locator("[data-message-id]").filter({ hasText: "QX an earlier reply" });
        await said.waitFor();
        expect(await said.getByTestId("chat-quote").innerText().then((x) => x.includes("QX the first message")), "it doesn't show what it answers");
        await page.screenshot({ path: path.join(SHOTS, `chat-reply-${dev.replace(/\s/g, "-")}.png`) });
        // Tapping that goes to the message, 70 messages back.
        await said.getByTestId("chat-quote").click();
        const first = page.locator(`[data-message-id="${msg}"]`);
        await first.waitFor();
        await page.waitForTimeout(900);
        expect(await first.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), "it didn't go to the message answered");
        // Answering.
        if (dev === "Desktop") { await first.hover(); await first.getByRole("button", { name: reply }).click(); }
        else { await first.locator("[role=button]").first().click({ button: "right" }); await page.getByRole("dialog").getByRole("button", { name: reply }).click(); }
        await page.getByTestId("chat-replying").waitFor();
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(SHOTS, `chat-replying-${dev.replace(/\s/g, "-")}.png`) });
        const box = page.locator("textarea[id^=composer-]");
        await box.fill("QX my new reply");
        // The page is read again in the meantime (the connection came back).
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        if (dev === "Desktop") await box.press("Enter");
        else await page.locator("textarea[id^=composer-] ~ button").last().click();
        const mine = page.locator("[data-message-id]").filter({ hasText: "QX my new reply" });
        await mine.getByTestId("chat-quote").waitFor();
        await page.waitForTimeout(1500);
        expect((await mine.count()) === 1, "the reply isn't there once");
        expect((await mine.getByTestId("chat-quote").innerText()).includes("QX the first message"), "the sent reply lost what it answers");
        expect((await page.getByTestId("chat-replying").count()) === 0, "still answering");
        expect(one(`select thread_parent_id from chat_messages where content = 'QX my new reply' and channel_id = '${ch}'`) === msg, "it wasn't saved as a reply");
        expect((await page.getByText(/^\d+ (repl|réponse)/i).count()) === 0, "a count to click is still there");
        // The answered message is deleted: nothing of it stays in the reply.
        sql(`update chat_messages set content = '', deleted_at = now() where id = '${msg}'`);
        await page.reload({ waitUntil: "load" });
        if (!(await page.getByText("QX my new reply").count())) await page.getByText("QX replies").first().click();
        await mine.waitFor();
        expect(!(await mine.innerText()).includes("QX the first message"), "a deleted message is still quoted");
        const wrong = c.__problems.splice(0);
        expect(!wrong.length, wrong.join(" | "));
      } finally {
        sql(`delete from chat_channels where id = '${ch}'`);
        await close();
      }
    });
  }
}
