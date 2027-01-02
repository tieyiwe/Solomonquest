// A staff member's own home page (web: pages/student/StaffWork.tsx). `UI_FILTER="staff:" pnpm test:ui`.
import path from "node:path";

export async function staffJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const STUDY = ["assignments", "quizzes", "transcript", "tuition", "certificates"].map((x) => `/dashboard/student/${x}`);
  const WHO = "p2";
  const on = (page, href) => page.locator(`a[href="${href}"]`).count();
  const reset = () => {
    sql(`update profiles set role = 'staff', school_id = '${u("sA")}' where id = '${u(WHO)}'; insert into school_memberships (user_id, school_id, role) values ('${u(WHO)}', '${u("sA")}', 'staff') on conflict (user_id, school_id) do update set role = 'staff'`);
    sql(`delete from course_enrollments where student_id = '${u(WHO)}'; delete from terms where name like 'QX %'; delete from reminders where message like 'QX %'`);
  };
  const open = async (dev, lang, fn, p = "/dashboard/student") => {
    const c = await newContext(dev, { lang });
    try {
      await signInScript(c, WHO);
      const page = await newPage(c);
      await fn(page, c, async () => { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1300); });
    } finally { await c.close(); }
  };
  const fits = async (page, label) => {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over <= 1, `${label}: ${over}px wider than the screen`);
    const small = await page.evaluate(() => [...document.querySelectorAll('[data-testid="staff-work"] a')].filter((a) => a.getBoundingClientRect().height < 39).map((a) => a.textContent));
    expect(/Desktop/.test(label) || small.length === 0, `${label}: hard to tap: ${small}`);
  };
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

  await check("staff: their work, not a student's page (five languages, phone and desktop): messages waiting, the week, today's term, procedures; no assignments, grades or tuition anywhere, the menu and the phone's tabs neither", async () => {
    reset();
    sql(`insert into terms (school_id, name, start_date, end_date, status) values ('${u("sA")}', 'QX Now', '${day(-20)}', '${day(40)}', 'active'), ('${u("sA")}', 'QX Next', '${day(60)}', '${day(120)}', 'upcoming'), ('${u("sA")}', 'QX Over', '${day(-90)}', '${day(-30)}', 'completed'), ('${u("sB")}', 'QX Beta', '${day(-20)}', '${day(40)}', 'active')`);
    sql(`insert into reminders (school_id, message, send_at, target_user_id, created_by) values ('${u("sA")}', 'QX call the printer', now() + interval '2 days', '${u(WHO)}', '${u("adminA")}'), ('${u("sA")}', 'QX far away', now() + interval '20 days', '${u(WHO)}', '${u("adminA")}')`);
    for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone 13", "sw"], ["Desktop", "en"], ["iPhone SE", "es"], ["iPhone SE", "pt"]]) {
      await open(dev, lang, async (page, c, go) => {
        const asked = [];
        page.on("request", (r) => asked.push(new URL(r.url()).pathname));
        await go();
        const label = `${dev} ${lang}`;
        const text = await page.getByTestId("staff-work").innerText();
        expect(/QX Now/.test(text) && /QX Next/.test(text) && !/QX Over|QX Beta/.test(text), `${label}: terms: ${text.slice(0, 500)}`);
        expect(/QX call the printer/.test(text) && !/QX far away/.test(text), `${label}: the week`);
        expect((await page.getByTestId("staff-sops").locator("li a").count()) === 4 && (await page.getByTestId("staff-messages").count()) === 1 && (await page.getByTestId("staff-chat").count()) === 1, `${label}: a part is missing`);
        expect((await page.getByTestId("up-next").count()) === 0 && (await page.getByTestId("staff-studies").count()) === 0, `${label}: the student's part is there`);
        for (const h of STUDY) expect((await on(page, h)) === 0, `${label}: ${h} is linked`);
        expect(!asked.some((x) => /dashboard\/student\/stats|grades\/recent/.test(x)), `${label}: it still asks for a student's figures`);
        expect(/Change your language/.test(text) === (lang === "en"), `${label}: the procedures' titles aren't in the reader's language`);
        await fits(page, label);
        if (dev !== "Desktop") {
          const tabs = await page.locator('nav a[href^="/"]:visible').evaluateAll((els) => els.map((e) => e.getAttribute("href")));
          expect(["/dashboard/student", "/calendar", "/chat", "/messages"].every((x) => tabs.includes(x)), `${label}: tabs ${tabs}`);
          await page.getByTestId("bottom-nav-more").click();
          await page.waitForTimeout(400);
          for (const h of STUDY) expect((await on(page, h)) === 0, `${label}: More has ${h}`);
          expect((await on(page, "/dashboard/admin/terms")) > 0 && (await on(page, "/sops")) > 0, `${label}: More lacks the staff pages`);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        } else expect((await page.locator("aside").innerText()).toLowerCase().includes("my courses") === false, "an empty My courses is in the sidebar");
        await page.screenshot({ path: path.join(SHOTS, `staff-home-${dev.replace(/\W+/g, "")}-${lang}.png`), fullPage: true });
        await audit(page, c, label, { phone: false });
      });
    }
  });

  await check("staff: one who also takes a course keeps everything of it under My studies; a dropped course keeps grades and tuition in the menu", async () => {
    reset();
    sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u(WHO)}', 'active')`);
    await open("Desktop", "en", async (page, c, go) => {
      await go();
      expect((await page.getByTestId("staff-studies").count()) === 1 && (await page.getByTestId("up-next").count()) === 1, "their studies are missing");
      expect(await page.locator("#my-courses").getByText("Biology").first().isVisible(), "their course is missing");
      for (const h of STUDY) expect((await page.locator(`aside a[href="${h}"]`).count()) === 1, `the menu lacks ${h}`);
      expect((await page.getByTestId("announcements-panel").count()) === 1, "announcements twice");
      await audit(page, c, "studies", { phone: false });
      sql(`update course_enrollments set status = 'dropped' where student_id = '${u(WHO)}'`);
      await go();
      expect((await page.locator('aside a[href="/dashboard/student/tuition"]').count()) === 1, "someone who left a course can't find what they owe");
    });
  });

  await check("staff: what can't be read says so (never 'nothing'), a feature switched off is gone, and an unread message is counted", async () => {
    reset();
    sql(`delete from internal_messages where to_user_id = '${u(WHO)}'; insert into internal_messages (school_id, from_user_id, to_user_id, subject, body, is_read) values ('${u("sA")}', '${u("adminA")}', '${u(WHO)}', 'QX hello', 'x', false)`);
    await open("iPhone 13", "en", async (page, c, go) => {
      await go();
      expect(/1 unread/.test(await page.getByTestId("staff-messages").innerText()), `messages: ${await page.getByTestId("staff-messages").innerText()}`);
      let down = true;
      await page.route(/\/api\/(terms|calendar|messages\/unread-count|permissions\/my)/, (r) => (down ? r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"down"}' }) : r.fallback()));
      await go();
      await page.waitForTimeout(9000);
      for (const id of ["staff-week", "staff-terms"]) expect(!/Nothing on your calendar|No term is/.test(await page.getByTestId(id).innerText()) && (await page.getByTestId(id).getByRole("button").count()) === 1, `${id}: ${await page.getByTestId(id).innerText()}`);
      expect(!/Nothing new/.test(await page.getByTestId("staff-messages").innerText()), "a count that failed reads as nothing new");
      down = false;
      await page.getByTestId("staff-terms").getByRole("button").click();
      await page.getByTestId("staff-terms").getByText("No term is running or planned.").waitFor();
      c.__problems.length = 0;
    });
    for (const f of ["terms", "sops", "chat"]) expect((await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "staff", feature: f, enabled: false })).status === 200, f);
    try {
      await open("Desktop", "en", async (page, c, go) => {
        await go();
        for (const id of ["staff-terms", "staff-sops", "staff-chat"]) expect((await page.getByTestId(id).count()) === 0, `${id} shown though it is switched off`);
        expect((await page.getByTestId("staff-week").count()) === 1, "the rest is gone too");
        await audit(page, c, "switched off", { phone: false });
      });
    } finally { for (const f of ["terms", "sops", "chat"]) await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "staff", feature: f, enabled: true }); }
  });
}
