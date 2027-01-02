// Can everybody reach and understand every page: with the keyboard only, with
// a screen reader, in an older browser, after signing out with no signal.
// `UI_FILTER="reach:" pnpm test:ui`.
import crypto from "node:crypto";

/** Form controls the accessibility tree has no name for (what a screen reader would call "edit text, blank"). */
export async function unnamedControls(page, c) {
  const cdp = await c.newCDPSession(page);
  await cdp.send("Accessibility.enable");
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  const ROLES = new Set(["textbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton", "searchbox", "listbox", "Date", "DateTime", "InputTime", "ColorWell", "button", "link"]);
  const bad = [];
  for (const n of nodes) {
    if (n.ignored || !ROLES.has(n.role?.value) || (n.name?.value ?? "").trim()) continue;
    let html = "";
    try { html = (await cdp.send("DOM.getOuterHTML", { backendNodeId: n.backendDOMNodeId })).outerHTML.replace(/\s+/g, " ").slice(0, 140); } catch { /* gone */ }
    bad.push(`${n.role.value}: ${html}`);
  }
  await cdp.detach().catch(() => {});
  return [...new Set(bad)];
}

export async function reachJourneys(env) {
  const { check, expect, u, sql, BASE, newContext, newPage, signInScript, settle, setWorld } = env;
  const rcheck = async (name, fn) => {
    setWorld("multi");
    await check(`reach: ${name}`, fn);
    setWorld("core");
  };
  const open = async (who, p, { dev = "Desktop", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1500);
    return { c, page };
  };
  const go = async (page, p) => { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1500); };

  await rcheck("every field has a name a screen reader can say: an applicant's answers to the school's own questions, the audit log's filters, the gradebook, reminders, branding, deleting the school, a new school's address", async () => {
    const FIELDS = [["QX date of birth", "date"], ["QX years of study", "number"], ["QX how did you hear", "dropdown"], ["QX about you", "paragraph"], ["QX which days", "checkbox"], ["QX your diploma", "file"], ["QX church", "text"]];
    const wasOpen = sql(`select applications_open::text from schools where id = '${u("sA")}'`).trim() !== "false";
    sql(`delete from application_form_fields where label like 'QX %'; update schools set applications_open = true where id = '${u("sA")}'`);
    sql(FIELDS.map(([label, type], i) => `insert into application_form_fields (school_id, label, field_type, options, is_required, sort_order) values ('${u("sA")}', '${label}', '${type}', '["One","Two"]'::jsonb, false, ${90 + i})`).join(";"));
    try {
      {
        const { c, page } = await open("orphan", "/alpha/apply");
        const cont = page.getByTestId("apply-continue");
        await cont.waitFor({ timeout: 15000 });
        await page.getByTestId("program-picker").getByRole("button", { name: /QX_A_program/ }).first().click();
        await cont.click();
        await page.getByText("QX date of birth").first().waitFor({ timeout: 15000 });
        for (const [label] of FIELDS) {
          expect((await page.getByLabel(label, { exact: false }).count()) >= 1, `the application form: nothing is called "${label}"`);
          if (label === "QX which days") expect((await page.getByRole("group", { name: label }).getByRole("checkbox").count()) === 2, "the checkbox question's two options aren't shown");
        }
        const bad = await unnamedControls(page, c);
        expect(bad.length === 0, `the application form: ${bad.join(" | ")}`);
        await c.close();
      }
      const PAGES = {
        own: ["/dashboard/admin/audit-log", "/dashboard/admin/resources", "/dashboard/admin/branding", "/dashboard/admin/danger-zone", "/dashboard/admin/certificates"],
        tA: ["/dashboard/teacher", "/dashboard/teacher/gradebook", "/dashboard/teacher/reminders", "/dashboard/teacher/assignments", "/dashboard/teacher/resources", "/dashboard/teacher/analytics"],
        orphan: ["/onboarding/setup"],
        superP: ["/super_admin?section=audit"],
      };
      for (const [who, pages] of Object.entries(PAGES)) {
        const { c, page } = await open(who, pages[0]);
        for (const p of pages) {
          if (p !== pages[0]) await go(page, p);
          const bad = await unnamedControls(page, c);
          expect(bad.length === 0, `${who} ${p}: ${bad.join(" | ")}`);
        }
        await c.close();
      }
    } finally {
      sql(`delete from application_form_fields where label like 'QX %'; update schools set applications_open = ${wasOpen} where id = '${u("sA")}'`);
    }
  });

  await rcheck("every page has its own title (the tab, the history, what a screen reader says first), in the reader's language, and a page's title doesn't stay on the next one", async () => {
    const { c, page } = await open("own", "/dashboard/admin/users");
    const title = () => page.title();
    const seen = new Map();
    for (const p of ["/dashboard/admin/users", "/dashboard/admin/courses", "/dashboard/admin/tuition", "/chat", "/calendar", "/profile"]) {
      await go(page, p);
      const tt = await title();
      expect(/ · SolomonQuest$/.test(tt), `${p} is titled "${tt}"`);
      expect(!seen.has(tt), `${p} and ${seen.get(tt)} are both titled "${tt}"`);
      seen.set(tt, p);
    }
    // A page that names itself (the certificate check), then a page that doesn't.
    await go(page, "/verify/QX-NOPE");
    const own = await title();
    await page.evaluate(() => { history.pushState(null, "", "/dashboard/admin/users"); dispatchEvent(new PopStateEvent("popstate")); });
    await settle(page, 1200);
    expect((await title()) === [...seen.keys()][0] && (await title()) !== own, `after the certificate check, Users is titled "${await title()}" (the check: "${own}")`);
    await c.close();
    const fr = await open("tA", "/dashboard/teacher/gradebook", { lang: "fr" });
    expect(/^Carnet de notes · SolomonQuest$/.test(await fr.page.title()), `the gradebook in French is titled "${await fr.page.title()}"`);
    await fr.c.close();
    const v = await open("", "/auth/login");
    expect(/ · SolomonQuest$/.test(await v.page.title()), `the sign-in page is titled "${await v.page.title()}"`);
    await v.c.close();
  });

  await rcheck("keyboard only: the first Tab offers \"Skip to content\" and it lands in the page; a menu entry is one Tab stop, not two; the teacher's home page has the same menu as their other pages, one entry marked as current", async () => {
    for (const [who, p] of [["own", "/dashboard/admin/users"], ["tA", "/dashboard/teacher"], ["tA", "/dashboard/teacher/gradebook"], ["sA1", "/dashboard/student"], ["pA", "/dashboard/parent"], ["superP", "/super_admin"], ["own", "/dashboard/admin/branding"], ["tA", "/messages"], ["sA1", "/dashboard/student/profile"], ["", "/"], ["", "/auth/login"]]) {
      const { c, page } = await open(who, p);
      const label = `${who || "visitor"} ${p}`;
      await page.keyboard.press("Tab");
      const first = await page.evaluate(() => ({ text: document.activeElement?.textContent?.trim(), shown: (document.activeElement?.getBoundingClientRect().width ?? 0) > 20 }));
      expect(/skip to content/i.test(first.text ?? "") && first.shown, `${label}: the first Tab stop is "${first.text}"`);
      expect((await page.locator('a:has-text("Skip to content")').count()) === 1, `${label}: ${await page.locator('a:has-text("Skip to content")').count()} skip links`);
      expect((await page.locator("main, [role=main]").count()) === 1, `${label}: ${await page.locator("main, [role=main]").count()} main areas`);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const a = document.activeElement;
        return { inMain: !!a?.closest("main, [role=main]"), inMenu: !!a?.closest("aside, nav"), what: a?.textContent?.trim().slice(0, 40) };
      });
      expect(where.inMain || !where.inMenu, `${label}: after "Skip to content" the next stop is the menu's "${where.what}"`);
      const nested = await page.evaluate(() => [...document.querySelectorAll("a button, button a, a a")].map((e) => e.textContent.trim().slice(0, 30)));
      expect(nested.length === 0, `${label}: a button inside a link (two Tab stops for one thing): ${nested.join(", ")}`);
      await c.close();
    }
    const menu = (page) => page.evaluate(() => {
      const nav = [...document.querySelectorAll("aside nav")].find((n) => n.getBoundingClientRect().width > 0);
      const items = [...(nav?.querySelectorAll("a[href]") ?? [])];
      return { hrefs: items.map((a) => a.getAttribute("href")), current: items.filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.getAttribute("href")) };
    });
    const { c, page } = await open("tA", "/dashboard/teacher");
    const home = await menu(page);
    expect(new Set(home.hrefs).size === home.hrefs.length, `the teacher's home page: two menu entries open the same page: ${home.hrefs}`);
    expect(home.current.join() === "/dashboard/teacher", `the teacher's home page marks as current: ${home.current}`);
    await go(page, "/dashboard/teacher/gradebook");
    const other = (await menu(page)).hrefs.filter((h) => h !== "/help" && !/\/teacher\/courses\//.test(h));
    const missing = other.filter((h) => !home.hrefs.includes(h));
    expect(missing.length === 0, `the teacher's home page has no menu entry for ${missing}`);
    for (const h of ["/dashboard/teacher/quizzes", "/forum", "/messages"]) expect(home.hrefs.includes(h), `the teacher's home page lost ${h}`);
    await go(page, "/dashboard/teacher/analytics");
    const an = await menu(page);
    expect(an.current.join() === "/dashboard/teacher/analytics" && new Set(an.hrefs).size === an.hrefs.length, `Analytics: current ${an.current}, entries ${an.hrefs}`);
    await c.close();
  });

  await rcheck("an older phone (no AbortSignal.timeout, Object.hasOwn, Array.at, crypto.randomUUID): the platform's status is still read and the pages still open", async () => {
    const older = async (who) => {
      const c = await newContext("iPhone SE", { lang: "en" });
      await c.addInitScript(() => {
        try {
          delete AbortSignal.timeout;
          delete Object.hasOwn;
          delete Array.prototype.at;
          delete String.prototype.at;
          Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
        } catch { /* a sandboxed frame */ }
      });
      if (who) await signInScript(c, who);
      const page = await newPage(c);
      page.asked = [];
      page.on("request", (r) => page.asked.push(new URL(r.url()).pathname));
      return { c, page };
    };
    // Sign-up asks for the platform's status (is registration open, how long a password).
    const v = await older("");
    await go(v.page, "/auth/register");
    expect(v.page.asked.includes("/api/platform/status"), "the platform's status was never asked for (maintenance and limits unknown)");
    await v.c.close();
    const { c, page } = await older("sA1");
    await go(page, "/dashboard/student");
    expect((await page.locator("h1").count()) >= 1 && /QX_A_course1/.test(await page.evaluate(() => document.body.innerText)), "the student's home page didn't open");
    const problems = (c.__problems ?? []).filter((x) => /is not a function|undefined/.test(x));
    expect(problems.length === 0, `errors: ${problems.join(" | ")}`);
    await c.close();
  });

  await rcheck("a live class: the admin picks a day and an end time (the form used to ask for a date and time, drop the time, and show the day as empty when editing); the student reads \"until 3:00 PM\", also for a course saved the old way", async () => {
    const C = u("cA1");
    const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const before = sql(`select is_live::text || '|' || coalesce(class_date::text, '') || '|' || coalesce(class_end_time, '') from courses where id = '${C}'`).trim().split("|");
    sql(`update courses set is_live = true, class_date = '${day}', class_end_time = '${day}T15:00' where id = '${C}'`);
    try {
      const s = await open("sA1", "/dashboard/student");
      const text = await s.page.evaluate(() => document.body.innerText);
      expect(!text.includes(`${day}T15:00`) && /until 3:00\s?PM/i.test(text), `the student is shown: ${(text.match(/.{0,40}until.{0,30}/) ?? [text.slice(0, 200)])[0]}`);
      await s.c.close();
      const a = await open("own", "/dashboard/admin/courses");
      await a.page.locator('button[aria-label*="QX_A_course1"]:visible').and(a.page.getByRole("button", { name: /edit/i })).first().click();
      const date = a.page.locator("#admincourses-class-date");
      await date.waitFor({ timeout: 10000 });
      const end = a.page.locator("#admincourses-end-time");
      expect((await date.getAttribute("type")) === "date" && (await date.inputValue()) === day, `the day: a "${await date.getAttribute("type")}" field holding "${await date.inputValue()}"`);
      expect((await end.getAttribute("type")) === "time" && (await end.inputValue()) === "15:00", `the end: a "${await end.getAttribute("type")}" field holding "${await end.inputValue()}"`);
      await end.fill("16:30");
      await a.page.getByRole("dialog").getByRole("button", { name: /save/i }).last().click();
      for (let i = 0; i < 60 && !/16:30/.test(sql(`select coalesce(class_end_time, '') from courses where id = '${C}'`)); i++) await a.page.waitForTimeout(150);
      const saved = sql(`select class_date::text || '|' || coalesce(class_end_time, '') from courses where id = '${C}'`).trim();
      expect(saved === `${day}|16:30`, `saved as ${saved}`);
      await a.c.close();
    } finally {
      sql(`update courses set is_live = ${before[0] === "true"}, class_date = ${before[1] ? `'${before[1]}'` : "null"}, class_end_time = ${before[2] ? `'${before[2]}'` : "null"} where id = '${C}'`);
    }
  });

  await rcheck("signing out with no signal: what was typed in a chat box doesn't wait for the next person on the same computer", async () => {
    const PASSWORD = "Reach-test-2026!";
    sql(`update auth.users set encrypted_password = '${crypto.createHash("sha256").update(PASSWORD).digest("hex")}'`);
    const c = await newContext("Desktop", { lang: "en" });
    for (const who of ["tA", "sA1"]) await c.addInitScript((id) => { try { localStorage.setItem("sq_lang_chosen_" + id, "1"); } catch { /* sandboxed frame */ } }, u(who));
    const page = await newPage(c);
    const signIn = async (who) => {
      await page.locator('input[type="email"]').last().fill(`${who}@x.test`);
      await page.locator('input[type="password"]').fill(PASSWORD);
      await page.locator('button[type="submit"]').last().click();
      await page.waitForFunction(() => !location.pathname.startsWith("/auth"), null, { timeout: 20000 });
      await settle(page, 1200);
    };
    const toChat = async () => {
      await page.evaluate(() => { history.pushState(null, "", "/chat"); dispatchEvent(new PopStateEvent("popstate")); });
      await page.locator("textarea").last().waitFor({ timeout: 15000 });
      await settle(page, 1200);
    };
    await page.goto(BASE + "/auth/login", { waitUntil: "load" });
    await signIn("tA");
    await toChat();
    await page.locator("textarea").last().fill("QX only for my eyes");
    // Away from the chat (the draft stays in the tab's memory), then no signal, then Sign out.
    await page.evaluate(() => { history.pushState(null, "", "/profile"); dispatchEvent(new PopStateEvent("popstate")); });
    await settle(page, 800);
    await page.evaluate(() => { window.__sameTab = true; });
    await c.route("**/auth/v1/logout**", (r) => r.abort("internetdisconnected"));
    await c.route("**/api/activity**", (r) => r.abort("internetdisconnected"));
    await page.locator("[data-testid=account-menu]:visible").first().click();
    await page.getByRole("menuitem", { name: /sign out/i }).click();
    await page.waitForFunction(() => location.pathname.startsWith("/auth"), null, { timeout: 20000 });
    await c.unroute("**/auth/v1/logout**");
    await c.unroute("**/api/activity**");
    await signIn("sA1");
    await toChat();
    expect(await page.evaluate(() => window.__sameTab === true), "the page was loaded again: this run proves nothing");
    const box = await page.locator("textarea").last().inputValue();
    expect(box === "", `the next person finds "${box}" in the chat box`);
    await c.close();
  });
}
