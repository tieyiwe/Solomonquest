// Interrupted steps, and the same steps with a keyboard or a screen reader
// (tests/ui/run.mjs runs these; `UI_FILTER="steps:" pnpm test:ui`): the
// phone's Back button, a reload, a server that doesn't answer half-way.
// Nothing that was typed is lost, nothing is done twice, and the place on the
// page is never lost.
export async function stepJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, API, newContext, newPage, signInScript, settle, setWorld } = env;
  const scheck = async (name, fn) => {
    setWorld("multi");
    await check(`steps: ${name}`, fn);
    setWorld("core");
  };
  const open = async (who, p, { dev = "iPhone SE", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(12000);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1000);
    return { c, page };
  };
  /** Where the keyboard is, as a screen reader would say it. */
  const place = (page) => page.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? "(nowhere)" : (a.getAttribute("aria-label") || a.innerText || a.id || a.tagName).replace(/\s+/g, " ").trim().slice(0, 90); });
  /** Would the browser ask before a reload? */
  const asks = (page) => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  const codeFor = async (page, mail) => {
    for (let i = 0; i < 60; i++) {
      const code = ctx.emails.filter((e) => e.to === mail).at(-1)?.subject.match(/\b\d{6}\b/)?.[0];
      if (code) return code;
      await page.waitForTimeout(100);
    }
    throw new Error(`no code was sent to ${mail}`);
  };

  await scheck("applying without an account on a 320px phone: Back goes one step back with everything kept, Enter goes on, the browser asks before a reload, and the keyboard is at each new step", async () => {
    sql(`update schools set applications_open = true where id = '${u("sA")}'; insert into application_form_fields (school_id, label, field_type, is_required, sort_order) values ('${u("sA")}', 'QX_A_why', 'text', true, 1)`);
    const { c, page } = await open(null, "/alpha/apply");
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    const here = () => new URL(page.url()).pathname === "/alpha/apply";
    await page.getByRole("button", { name: /QX_A_program/ }).first().click();
    say(!(await asks(page)), "the browser asks before leaving a form nobody has started");
    await page.getByTestId("apply-continue").click();
    await page.locator("#guest-first-name").waitFor();
    say(/2.*4/.test(await place(page)), `step 2: the keyboard is at "${await place(page)}"`);
    say(await asks(page), "a reload half-way loses everything without a question");
    await page.locator("#guest-first-name").fill("Nia");
    await page.locator("#guest-last-name").fill("Newcomer");
    await page.locator("#guest-email").fill("nia.steps@x.test");
    await page.locator("#guest-email").press("Enter");
    await page.locator("#guest-code").waitFor({ timeout: 6000 }).catch(async () => { issues.push("Enter in the e-mail box does nothing"); await page.getByTestId("guest-send-code").click(); await page.locator("#guest-code").waitFor(); });
    say((await page.evaluate(() => document.activeElement?.id)) === "guest-code", `code sent: the keyboard is at "${await place(page)}"`);
    await page.locator("#guest-code").fill(await codeFor(page, "nia.steps@x.test"));
    await page.locator("#guest-code").press("Enter");
    await page.getByTestId("guest-verified").waitFor();
    say((await place(page)) !== "(nowhere)", "e-mail confirmed: the keyboard is nowhere");
    await page.getByTestId("guest-continue").click();
    await page.getByTestId("apply-review").waitFor();
    say(/3.*4/.test(await place(page)), `step 3: the keyboard is at "${await place(page)}"`);
    say(/QX_A_why/.test(await page.getByTestId("apply-unanswered").innerText({ timeout: 1000 }).catch(() => "")), "Review can't be pressed and nothing says why");
    await page.getByLabel(/QX_A_why/).fill("QX my reason");
    await page.getByTestId("apply-review").click();
    await page.getByTestId("apply-submit").waitFor();
    // The phone's own Back button, step by step.
    await page.goBack();
    await settle(page, 600);
    if (!here() || !(await page.getByLabel(/QX_A_why/).count())) issues.push(`Back on the last step went to ${new URL(page.url()).pathname || "(nothing)"}${here() ? " (not the questions)" : ": the application is gone"}`);
    else {
      say((await page.getByLabel(/QX_A_why/).inputValue()) === "QX my reason", "Back: the answer is gone");
      await page.goBack();
      await page.getByTestId("guest-verified").waitFor({ timeout: 4000 }).catch(() => issues.push("Back twice: the confirmed e-mail is gone"));
      // And the page's own Back and the browser's agree afterwards.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByTestId("program-picker").waitFor();
      await settle(page, 500);
      await page.goForward();
      await page.getByTestId("guest-verified").waitFor({ timeout: 4000 }).catch(() => issues.push("Forward doesn't come back to the details"));
      await page.getByTestId("guest-continue").click();
      await page.getByTestId("apply-review").click();
      await page.getByTestId("apply-submit").dblclick();
      await page.waitForFunction(() => location.pathname === "/applications/status", null, { timeout: 12000 });
      const n = sql(`select count(*) from student_applications where applicant_email = 'nia.steps@x.test'`).trim();
      say(n === "1", `${n} applications were made`);
      await settle(page, 1200);
      say(!(await asks(page)), "sent, and the browser still asks before leaving");
    }
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("enrolling in one course without an account: Back on the last step goes to your details, still confirmed", async () => {
    sql(`update courses set program_id = null, is_published = true where id = '${u("cA1")}'; update schools set applications_open = true where id = '${u("sA")}'`);
    const { c, page } = await open(null, `/alpha/enroll/${u("cA1")}`);
    await page.locator("#guest-first-name").fill("Ela");
    await page.locator("#guest-last-name").fill("Enrols");
    await page.locator("#guest-email").fill("ela.steps@x.test");
    await page.getByTestId("guest-send-code").click();
    await page.locator("#guest-code").waitFor();
    await page.locator("#guest-code").fill(await codeFor(page, "ela.steps@x.test"));
    await page.locator("#guest-code").press("Enter");
    await page.getByTestId("guest-continue").click();
    await page.getByTestId("enroll-submit").waitFor();
    const at = await place(page);
    await page.goBack();
    await page.getByTestId("guest-verified").waitFor({ timeout: 4000 }).catch(() => { throw new Error(`Back left the page (${new URL(page.url()).pathname}): the confirmed e-mail is gone`); });
    expect(at !== "(nowhere)", "at the last step the keyboard is nowhere");
    await c.close();
  });

  await scheck("the bell: a list that can't be read is not \"No notifications\"; Escape closes it back on the bell; a screen reader hears that it opened and what is unread", async () => {
    const { c, page } = await open("tA", "/dashboard/teacher", { lang: "fr" });
    sql(`insert into notifications (user_id, school_id, type, title, body, is_read) values ('${u("tA")}', '${u("sA")}', 'info', 'QX_A_bell', 'QX_A_bell news', false)`);
    const issues = [];
    let down = true;
    await page.route((x) => x.pathname === "/api/notifications", (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : r.fallback()));
    const bell = page.getByTestId("bell-button").first();
    await bell.click();
    await settle(page, 900);
    if (!(await page.getByTestId("load-failed").count())) issues.push("the list couldn't be read, and the bell says there is nothing");
    down = false;
    await page.getByTestId("load-failed").getByRole("button").click({ timeout: 2000 }).catch(async () => { await bell.click(); await bell.click(); });
    const row = page.getByTestId("bell-notification").filter({ hasText: "QX_A_bell" }).first();
    await row.waitFor();
    if (!/Non lu/.test(await row.innerText())) issues.push(`unread is only a colour: "${await row.innerText()}"`);
    if ((await bell.getAttribute("aria-expanded")) !== "true") issues.push("the bell doesn't say it is open");
    await page.keyboard.press("Escape");
    await settle(page, 300);
    if (await page.getByTestId("bell-notification").count()) issues.push("Escape doesn't close it");
    else if ((await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) !== "bell-button") issues.push(`Escape: the keyboard is at "${await place(page)}"`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("card payments: when Stripe's state can't be read the page says so, not that Stripe isn't connected", async () => {
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    const { c, page } = await open("own", "/dashboard/admin", { dev: "iPhone 13" });
    let down = true;
    await page.route((x) => /\/stripe\/status$/.test(x.pathname), (r) => (down ? r.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : r.fallback()));
    await page.goto(BASE + "/dashboard/admin/accounting?tab=settings", { waitUntil: "load" });
    const card = page.getByTestId("card-payments");
    await card.waitFor();
    await settle(page, 1200);
    const said = (await card.innerText()).replace(/\s+/g, " "), status = await card.getByTestId("card-status").count(), failed = await card.getByTestId("load-failed").count();
    down = false;
    if (failed) await card.getByRole("button", { name: /try again/i }).click();
    if (failed) await card.getByTestId("card-status").waitFor();
    c.__problems.length = 0;
    await c.close();
    expect(!status && failed === 1, `it says: "${said}"`);
  });

  await scheck("a read that fails inside a box: search never says a person isn't there, the ownership box doesn't wait forever, and a payment is never recorded on another student's balance", async () => {
    const issues = [];
    const fail = (page, rx, s = { down: true }) => { page.route((x) => rx.test(x.pathname), (r) => (s.down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }) : r.fallback())); return s; };
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    {
      const { c, page } = await open("own", "/dashboard/admin", { dev: "iPhone 13" });
      const s = fail(page, /^\/api\/search$/);
      await page.getByTestId("search-open").first().click();
      await page.getByTestId("search-input").fill("QX_A_course1");
      await settle(page, 900);
      if (/No results|nothing/i.test(await page.getByTestId("search-palette").innerText())) issues.push("search: a failed search says there are no results");
      s.down = false;
      await page.getByTestId("search-palette").getByRole("button", { name: /try again/i }).click({ timeout: 2500 }).catch(() => issues.push("search: no Try again"));
      c.__problems.length = 0;
      await c.close();
    }
    {
      sql(`insert into tuition_payments select (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid(), 'student_id', '${u("sA2")}'))).* from tuition_payments t where student_id = '${u("sA1")}'`); // Sue owes too
      const { c, page } = await open("own", "/dashboard/admin/accounting?tab=students", { dev: "Desktop" });
      const pay = async (id) => page.locator(`[data-testid=balance-row][data-student="${id}"]`).getByRole("button", { name: /payment/i }).click();
      const box = page.getByTestId("record-payment-dialog");
      await pay(u("sA1"));
      await page.getByTestId("rp-outstanding").waitFor();
      await page.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });
      fail(page, new RegExp(`students/${u("sA2")}/statement`));
      await pay(u("sA2"));
      await settle(page, 900);
      if (await page.locator("#rp-amount").count()) issues.push(`payment: another student's balance (${await page.getByTestId("rp-outstanding").innerText()}) is shown under ${(await box.innerText()).slice(0, 60)}`);
      c.__problems.length = 0;
      await c.close();
    }
    {
      const { c, page } = await open("superP", "/super_admin?section=schools", { dev: "Desktop" });
      const s = fail(page, /ownership-transfer$/);
      await page.locator("tr").filter({ hasText: "Alpha" }).getByRole("button", { name: /action/i }).first().click();
      await page.getByRole("menuitem", { name: /ownership/i }).first().click();
      const box = page.getByTestId("support-ownership-dialog");
      await box.waitFor();
      await settle(page, 1500);
      if (!(await box.getByTestId("load-failed").count())) issues.push(`ownership: the box waits forever: "${(await box.innerText()).slice(-80)}"`);
      else { s.down = false; await box.getByTestId("load-failed").getByRole("button").click(); await page.getByTestId("support-owner").waitFor({ timeout: 4000 }).catch(() => issues.push("ownership: Try again does nothing")); }
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  const switchTo = async (page, lang) => { await page.locator(`select:has(option[value="${lang}"]):visible`).first().selectOption(lang); await settle(page, 1200); };

  await scheck("asking for a school, making an account, answering an invitation: a failed read is not \"no request\", a late answer is not about the new web address, and what was typed survives the phone's Back button and a change of language", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    {
      const c = await newContext("iPhone SE", { lang: "en" });
      await signInScript(c, "orphan");
      const page = await newPage(c);
      page.setDefaultTimeout(12000);
      let down = true;
      await page.route((x) => x.pathname === "/api/school-requests/mine", (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }) : r.fallback()));
      await page.goto(BASE + "/onboarding/setup", { waitUntil: "load" });
      await settle(page, 1000);
      say(await page.getByTestId("load-failed").count(), "setup: a request that couldn't be read is shown as an empty form");
      down = false;
      await page.getByTestId("load-failed").getByRole("button").click({ timeout: 2000 }).catch(() => {});
      const school = page.locator("input[name=suggestedSchoolName]"), slug = page.getByTestId("slug-input"), state = page.getByTestId("slug-status");
      await school.waitFor();
      // "alpha" is taken; the answer about it comes after the one about the next address.
      let go;
      const gate = new Promise((ok) => { go = ok; });
      await page.route((x) => x.pathname === "/api/schools/slug-check" && x.searchParams.get("slug") === "alpha", async (r) => { await gate; await r.fallback(); });
      await slug.fill("alpha");
      await page.waitForTimeout(700);
      await slug.fill("quite-free-steps");
      await page.waitForTimeout(1200);
      const free = await state.innerText();
      go();
      await page.waitForTimeout(900);
      say((await state.innerText()) === free, `setup: the free address is called "${await state.innerText()}" because of the late answer about another one ("${free}" before)`);
      await school.fill("QX Steps Academy");
      await page.locator("textarea[name=reason]").fill("QX because");
      const asked = await asks(page);
      say(asked, "setup: a reload loses the form without a question");
      await switchTo(page, "fr");
      await school.waitFor();
      say((await school.inputValue()) === "QX Steps Academy" && (await page.locator("textarea[name=reason]").inputValue()) === "QX because", "setup: changing the language empties the form");
      say((await slug.inputValue()) === "quite-free-steps", `setup: the chosen web address became "${await slug.inputValue()}"`);
      await school.fill("QX Steps Academy");
      await slug.fill("quite-free-steps");
      await page.waitForTimeout(900);
      await page.getByTestId("setup-submit").click();
      await page.getByTestId("setup-code-step").waitFor();
      await page.goBack();
      await settle(page, 600);
      say(new URL(page.url()).pathname === "/onboarding/setup" && (await school.inputValue({ timeout: 1500 }).catch(() => "")) === "QX Steps Academy", `setup: Back from the code left for ${page.url()}, with everything typed`);
      if (await page.getByTestId("setup-submit").count()) {
        await page.goForward();
        await page.locator("#setup-code").fill(await codeFor(page, "orphan@x.test").catch(() => codeFor(page, ctx.emails.at(-1).to)));
        await page.getByTestId("setup-code-confirm").click();
        await settle(page, 1500);
        const n = sql(`select count(*) from school_creation_requests where suggested_school_name = 'QX Steps Academy'`).trim();
        say(n === "1", `setup: ${n} requests after Back, forward and confirming`);
        say(!(await asks(page)), "setup: still asks before leaving, although it was sent");
      }
      c.__problems.length = 0;
      await c.close();
    }
    for (const [p, box, dev] of [["/auth/register?intent=school", "input[name=email]", "iPhone SE"], ["/auth/login", "input[name=email]", "Desktop"]]) {
      const { c, page } = await open(null, p, { dev });
      await page.locator(box).fill("qx@x.test");
      await switchTo(page, "sw");
      await page.locator(box).waitFor();
      say((await page.locator(box).inputValue()) === "qx@x.test", `${p}: changing the language empties what was typed`);
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("what a page says is true and in the reader's language: how a receipt was paid, one person online, the school's web address, and a live class that couldn't be looked up", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    {
      const { c, page } = await open("own", "/dashboard/admin", { lang: "fr" });
      const card = page.getByTestId("dash-online-now");
      await card.waitFor();
      const words = (await card.innerText()).replace(/\s+/g, " ");
      say(/\b1 personne utilise /.test(words) && /\b1 administrateur /.test(words + " "), `online now: "${words.slice(0, 90)}"`);
      await c.close();
    }
    const id = sql(`select id from tuition_ledger_entries where student_id = '${u("sA1")}' and kind = 'payment' and method = 'cash' limit 1`).trim();
    for (const [lang, word] of [["fr", /Espèces/], ["sw", /Taslimu/]]) {
      const { c, page } = await open("sA1", `/receipts/${id}`, { lang });
      const words = await page.locator("body").innerText();
      say(word.test(words) && !/\bCash\b/.test(words), `receipt in ${lang}: paid with "${/Cash/.exec(words)?.[0] ?? words.slice(0, 200)}"`);
      say((await page.locator("h1").count()) === 1, "receipt: no heading");
      await c.close();
    }
    {
      const { c, page } = await open("own", "/dashboard/admin/branding", { dev: "Desktop" });
      const shown = ((await page.locator("body").innerText()).match(/solomonquest\.\w+\/[\w/]*/g) ?? []).join(" ");
      say(shown && !/solomonquest\.(?!com\b)/.test(shown), `branding: the school's address is given as "${shown}"`);
      await c.close();
    }
    {
      const c = await newContext("iPhone 13", { lang: "fr" });
      await signInScript(c, "sA1");
      const page = await newPage(c);
      let down = true;
      await page.route((x) => x.pathname === "/api/video/sessions", (r) => (down ? r.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : r.fallback()));
      await page.goto(`${BASE}/dashboard/student/courses/${u("cA2")}/video`, { waitUntil: "load" });
      await settle(page, 1200);
      say(!(await page.getByTestId("no-live-class").count()), "live class: a server that is down is \"no class now\"");
      down = false;
      await page.getByTestId("load-failed").getByRole("button").click({ timeout: 2000 }).catch(() => issues.push("live class: no Try again"));
      await page.getByTestId("open-call").waitFor({ timeout: 4000 }).catch(() => issues.push("live class: Try again doesn't open it"));
      say(await page.getByRole("link").count(), "live class: no way back to the course");
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("a course on a phone: Back in a lesson goes to the list of modules, forward to the lesson; a video watched in full counts even when its last report was lost", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    const [mod, les, filmId] = [1, 2, 3].map(() => crypto.randomUUID());
    sql(`insert into course_modules (id, course_id, title, is_published) values ('${mod}', '${u("cA2")}', 'QX_A_unit', true);
         insert into course_lessons (id, course_id, module_id, title, is_published) values ('${les}', '${u("cA2")}', '${mod}', 'QX_A_lesson', true);
         insert into course_module_items (course_id, module_id, item_type, lesson_id) values ('${u("cA2")}', '${mod}', 'lesson', '${les}');
         insert into assignments (id, course_id, title, assignment_type, video_url, require_full_watch, is_published) values ('${filmId}', '${u("cA2")}', 'QX_A_film', 'video', '${BASE}/qx-film.mp4', true, true)`);
    const course = `/dashboard/student/courses/${u("cA2")}`;
    {
      const { c, page } = await open("sA1", "/dashboard/student");
      await page.goto(BASE + course, { waitUntil: "load" });
      await page.getByRole("tab").nth(1).click();
      const list = page.getByTestId("student-modules"), lesson = page.getByTestId("lesson-reader");
      await list.getByText("QX_A_lesson").click();
      await lesson.waitFor();
      await page.goBack();
      await list.waitFor({ timeout: 4000 }).catch(() => issues.push(`lesson: Back goes to ${new URL(page.url()).pathname}`));
      if (await list.count()) {
        await page.goForward();
        await lesson.waitFor({ timeout: 4000 }).catch(() => issues.push("lesson: forward doesn't open it again"));
        await page.goBack();
        await list.waitFor({ timeout: 4000 });
        await page.goBack();
        await page.waitForURL((x) => x.pathname === "/dashboard/student", { timeout: 4000 }).catch(() => issues.push(`the list: Back goes to ${page.url()}`));
      }
      await c.close();
    }
    {
      const { c, page } = await open("sA1", "/dashboard/student/assignments");
      let reports = 0, line = false;
      await page.route((x) => x.pathname.endsWith("/watch-progress"), (r) => (r.request().method() === "POST" && ++reports && !line ? r.abort() : r.fallback()));
      await page.locator("main button").filter({ hasText: /submit/i }).first().click();
      const film = page.locator("video");
      await film.waitFor({ state: "attached" });
      // The film itself can't be played here: its element says it has been played to the end.
      await film.evaluate((v) => {
        let at = 0;
        Object.defineProperty(v, "duration", { get: () => 10 });
        Object.defineProperty(v, "currentTime", { get: () => at, set: (x) => { at = x; } });
        v.dispatchEvent(new Event("loadedmetadata"));
        for (at = 0; at <= 10; at += 0.5) v.dispatchEvent(new Event("timeupdate"));
        at = 10;
        v.dispatchEvent(new Event("ended"));
      });
      await page.waitForTimeout(1500);
      line = true;
      const done = () => sql(`select count(*) from video_watch_progress where assignment_id = '${filmId}' and completed`).trim() === "1";
      for (let i = 0; i < 40 && !done(); i++) await page.waitForTimeout(500);
      say(done(), `the film: watched to the end, and the server never heard it (${reports} reports)`);
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("the first visit with a keyboard, a screen reader and a phone turned sideways: the tour is announced, holds the keyboard, can be read and skipped, and gives the place back", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    for (const [who, p, lang] of [["sA1", "/dashboard/student", "sw"], ["own", "/dashboard/admin", "fr"]]) {
      const c = await newContext("iPhone SE", { lang });
      await signInScript(c, who);
      await c.addInitScript(() => { try { for (const k of Object.keys(localStorage)) if (k.startsWith("tour_done_")) localStorage.removeItem(k); } catch { /* blocked */ } });
      const page = await newPage(c);
      await page.goto(BASE + p, { waitUntil: "load" });
      const card = page.locator("[style*='blur'] > div").first();
      await card.waitFor({ timeout: 10000 });
      await page.waitForTimeout(700);
      const box = page.getByRole("dialog");
      say((await box.count()) === 1 && (await box.locator("h2").count()) === 1, `${who}: the tour isn't announced as a dialog`);
      const inside = () => card.evaluate((e) => e.contains(document.activeElement));
      let out = 0;
      for (let i = 0; i < 25; i++) { await page.keyboard.press("Tab"); if (!(await inside())) out++; }
      say(!out, `${who}: ${out} of 25 presses of Tab were on the page behind the tour`);
      await page.setViewportSize({ width: 568, height: 320 });
      await page.waitForTimeout(400);
      for (const b of [card.locator("button").first(), card.locator("button").last()]) {
        await b.scrollIntoViewIfNeeded().catch(() => {});
        const r = await b.boundingBox();
        say(r && r.y >= 0 && r.y + r.height <= 320, `${who}: sideways, "${(await b.innerText()) || (await b.getAttribute("aria-label"))}" can't be reached (${r && Math.round(r.y)}px)`);
      }
      // With a finger, not only with the keyboard: Next, then the last dot.
      const said = await card.locator("h2").innerText();
      await card.locator("button").last().tap({ timeout: 4000 }).catch((e) => issues.push(`${who}: Next can't be tapped (${e.message.split("\n")[0]})`));
      await page.waitForTimeout(700);
      say((await card.locator("h2").innerText()) !== said, `${who}: a tap on Next does nothing`);
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "detached", timeout: 2500 }).catch(() => issues.push(`${who}: Escape doesn't skip it`));
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("giving to a school: what is missing is said at its own box, and the keyboard goes there", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    sql(`insert into school_giving_settings (school_id, donations_enabled, donation_instructions) values ('${u("sA")}', true, 'office') on conflict (school_id) do update set donations_enabled = true, donation_instructions = 'office'`);
    const { c, page } = await open(null, "/alpha/donate", { lang: "fr" });
    const at = () => page.evaluate(() => { const a = document.activeElement; return `${a?.id} ${a?.getAttribute("aria-invalid")} ${document.getElementById(a?.getAttribute("aria-describedby") ?? "")?.innerText ?? ""}`; });
    const give = page.getByTestId("donate-form").locator("button[type=submit]");
    await give.click();
    say(/^donate-amount true ./.test(await at()), `no amount: "${await at()}"`);
    await page.locator("#donate-amount").fill("20");
    await give.click();
    say(/^donate-name true ./.test(await at()), `no name: "${await at()}"`);
    await page.locator("#donate-name").fill("QX Giver");
    await page.locator("#donate-email").fill("nobody");
    await page.locator("#donate-email").press("Enter");
    say(/^donate-email true ./.test(await at()), `no e-mail: "${await at()}"`);
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("answering in the forum: the topic stays on the page while the reply arrives, a refusal says why, and the reactions say which one is yours", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    const { c, page } = await open("sA1", `/forum/topics/${u("ft_cA1")}`, { lang: "sw" });
    await page.locator("h1").last().waitFor();
    const like = page.getByRole("button", { name: /\p{L}{3,}/u }).filter({ hasText: "👍" }).first();
    say((await like.count()) === 1 && (await like.getAttribute("aria-pressed")) === "false", "a reaction has no words, or doesn't say whether it is yours");
    await page.evaluate(() => { window.__gone = 0; const h = [...document.querySelectorAll("h1")].at(-1); new MutationObserver(() => { if (!h.isConnected) window.__gone++; }).observe(document.body, { childList: true, subtree: true }); });
    const box = page.locator("form textarea").last();
    let refuse = true;
    await page.route((x) => /\/forum\/topics\/[^/]+\/comments$/.test(x.pathname), (r) => (refuse ? r.fulfill({ status: 403, contentType: "application/json", body: '{"error":"QX reason"}' }) : r.fallback()));
    await box.fill("QX_A_reply one");
    await page.locator("form button[type=submit]").last().click();
    await page.getByText("QX reason").waitFor({ timeout: 3000 }).catch(() => issues.push("a refused reply doesn't say why"));
    say((await box.inputValue()) === "QX_A_reply one", "a refused reply loses the words");
    refuse = false;
    await page.locator("form button[type=submit]").last().click();
    await page.getByText("QX_A_reply one").last().waitFor();
    await settle(page, 800);
    say((await page.evaluate(() => window.__gone)) === 0, "the page went blank after the reply, and the place on it was lost");
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("the phone was asleep, or the line was down: what was written meanwhile is in the conversation, the thread, the inbox and the notices when the person comes back", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    /** Away for `ms`, as the browser tells the page; nothing of the live updates arrives. */
    const asleep = async (page, meanwhile) => {
      const state = (v) => page.evaluate((v) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); }, v);
      await state("hidden");
      await meanwhile();
      await page.waitForTimeout(3300);
      await state("visible");
    };
    const general = sql(`select id from chat_channels where school_id = '${u("sA")}' and type <> 'direct' and name = 'General' limit 1`).trim();
    const write = (from, words, parent = null) => sql(`insert into chat_messages (channel_id, sender_id, content, thread_parent_id) values ('${general}', '${u(from)}', '${words}', ${parent ? `'${parent}'` : "null"})`);
    {
      const { c, page } = await open("sA1", `/chat?channel=${general}`, { dev: "iPhone 13", lang: "fr" });
      await page.locator("textarea").last().waitFor();
      await page.locator("textarea").last().fill("QX half a sentence");
      await asleep(page, async () => write("tA", "QX_A_missed one"));
      const list = page.locator("[data-chat-scroll]");
      await list.getByText("QX_A_missed one").waitFor({ timeout: 5000 }).catch(() => issues.push("chat: a message written while the phone slept isn't in the conversation"));
      say((await page.locator("textarea").last().inputValue()) === "QX half a sentence", "chat: coming back loses the words being typed");
      write("tA", "QX_A_missed two");
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await list.getByText("QX_A_missed two").waitFor({ timeout: 5000 }).catch(() => issues.push("chat: a message written while the line was down isn't in the conversation"));
      say((await list.getByText("QX_A_missed one").count()) <= 1, "chat: a message is there twice");
      c.__problems.length = 0;
      await c.close();
    }
    {
      const { c, page } = await open("sA1", "/messages", { lang: "sw" });
      await asleep(page, async () => sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body) values ('${u("sA")}', '${u("tA")}', '${u("sA1")}', 'QX_A_letter', 'x')`));
      await page.getByText("QX_A_letter").first().waitFor({ timeout: 5000 }).catch(() => issues.push("messages: a letter that came while the phone slept isn't in the inbox"));
      c.__problems.length = 0;
      await c.close();
    }
    {
      const { c, page } = await open("sA1", "/notifications");
      await asleep(page, async () => sql(`insert into notifications (user_id, type, title, body) values ('${u("sA1")}', 'announcement', 'QX_A_notice', 'x')`));
      await page.locator("main").getByText("QX_A_notice").first().waitFor({ timeout: 5000 }).catch(() => issues.push("notifications: a notice that came while the phone slept isn't on the page"));
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("importing a file: what is imported is what is on the screen, also with a second file chosen meanwhile; an answer lost on the way back is checked again, not imported twice", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    const { c, page } = await open("own", "/dashboard/admin/bulk-import", { dev: "Desktop" });
    await page.getByRole("tab").nth(1).click();
    const csv = (name) => ({ name: `${name}.csv`, mimeType: "text/csv", buffer: Buffer.from(`title,code\n${name},\n`) });
    let n = 0, sent = null, lose = false;
    await page.route((x) => x.pathname.startsWith("/api/bulk-import/courses/"), async (r) => {
      if (r.request().url().endsWith("/validate")) { if (++n === 1) await new Promise((ok) => setTimeout(ok, 1500)); return r.fallback(); }
      sent = r.request().postDataJSON().rows.map((x) => x.title).join();
      if (!lose) return r.fallback();
      lose = false;
      const x = new URL(r.request().url()), headers = { ...r.request().headers() };
      delete headers.host;
      await r.fetch({ url: API + x.pathname, headers });
      return r.abort();
    });
    const input = page.getByTestId("csv-input");
    await input.setInputFiles(csv("QX_A_first"));
    await input.setInputFiles(csv("QX_A_second"));
    await page.getByTestId("import-preview").waitFor();
    await page.waitForTimeout(1800);
    const shown = (await page.getByTestId("import-preview").innerText()).match(/QX_A_\w+/)?.[0];
    lose = true;
    await page.getByTestId("import-commit").click();
    await page.waitForTimeout(1500);
    say(sent === shown, `${shown} is on the screen and ${sent} was imported`);
    say(/already exists/i.test(await page.getByTestId("import-preview").innerText()), "the answer was lost: nothing says that the course is there already, and one more press makes it twice");
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("many at once: when the answer is lost, it says that it isn't known whether they were done, not that they weren't", async () => {
    const { c, page } = await open("own", "/dashboard/admin/courses", { dev: "Desktop" });
    await page.route((x) => x.pathname.startsWith("/api/bulk/"), async (r) => {
      const x = new URL(r.request().url()), headers = { ...r.request().headers() };
      delete headers.host;
      await r.fetch({ url: API + x.pathname, headers });
      return r.abort();
    });
    await page.getByTestId("bulk-row-checkbox").first().click();
    await page.getByTestId("bulk-courses-unpublish").first().click();
    await page.getByTestId("bulk-run").click();
    const said = await page.getByTestId("bulk-not-done").innerText();
    c.__problems.length = 0;
    await c.close();
    expect(!/Not sent/i.test(said), `it was done, and the page says: ${said.replace(/\s+/g, " ")}`);
  });

  await scheck("checking a certificate while the line is down: said in words, and the same number can be checked again", async () => {
    const { c, page } = await open(null, "/verify", { lang: "fr" });
    let down = true, asked = 0;
    await page.route((x) => x.pathname.startsWith("/api/certificates/verify/"), (r) => { asked++; return down ? r.abort() : r.fallback(); });
    await page.locator("#cert-number").fill("QX-NOPE-1");
    await page.locator("form button[type=submit]").first().click();
    await page.waitForTimeout(1200);
    const said = await page.locator("[aria-live=polite]").first().innerText();
    down = false;
    await page.locator("form button[type=submit]").first().click();
    await page.waitForTimeout(1500);
    c.__problems.length = 0;
    await c.close();
    expect(!/fetch/i.test(said) && asked === 2, `said "${said}"; pressing the button again asked ${asked - 1} more times`);
  });

  await scheck("back from the payment page while the server can't say whether the money came: the page says not to pay again", async () => {
    sql(`update student_applications set fee_status = 'awaiting_payment', fee_amount_cents = 5000, fee_currency = 'usd', status = 'submitted' where id = '${u("app_sA_1")}'`);
    const { c, page } = await open("sA1", "/dashboard/student", { lang: "fr" });
    await page.route((x) => x.pathname.endsWith("/fee-checkout/confirm"), (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"down"}' }));
    await page.goto(`${BASE}/applications/${u("app_sA_1")}?checkout=success`, { waitUntil: "load" });
    await page.waitForTimeout(11000);
    const words = (await page.locator("main").last().innerText()).replace(/\s+/g, " ");
    c.__problems.length = 0;
    await c.close();
    expect(/Ne payez pas une deuxième fois/.test(words), `it only asks for the money again: ${words.slice(0, 500)}`);
  });

  await scheck("opening an invitation while the server is busy: it can be tried again, and isn't called unusable", async () => {
    sql(`insert into invitations (id, school_id, email, role, token, status, invited_by, expires_at) values ('${crypto.randomUUID()}', '${u("sA")}', 'qx-new@x.test', 'student', 'qx-busy-token', 'pending', '${u("own")}', now() + interval '3 days')`);
    const { c, page } = await open(null, "/");
    let busy = true;
    await page.route((x) => x.pathname.startsWith("/api/invitations/accept/"), (r) => (busy ? r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Service temporarily unavailable. Please try again."}' }) : r.fallback()));
    await page.goto(`${BASE}/invite/qx-busy-token`, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    const said = (await page.locator("main").last().innerText().catch(() => page.locator("body").innerText())).replace(/\s+/g, " ");
    busy = false;
    const retry = page.getByRole("button", { name: /try again/i });
    if (await retry.count()) await retry.click();
    await page.waitForTimeout(1500);
    const form = await page.locator("input[name=firstName]").count();
    c.__problems.length = 0;
    await c.close();
    expect(!/can't be used|new one/i.test(said) && form === 1, `a busy server reads: ${said.slice(0, 300)}`);
  });

  await scheck("inviting families from a file: a name two students share invites nobody, says why, and the others go", async () => {
    const kids = ["sA1", "sA2"].map((k) => `'${u(k)}'`).join(", ");
    const was = JSON.parse(sql(`select json_agg(json_build_object('id', id, 'f', first_name, 'l', last_name)) from profiles where id in (${kids})`));
    sql(`update profiles set first_name = 'Ama', last_name = 'Twinname' where id in (${kids}); delete from invitations where email like 'qx-csv-%'`);
    const { c, page } = await open("own", "/dashboard/admin/users?tab=parents");
    const list = await ctx.call("GET", "/users?role=student", "own");
    const number = (Array.isArray(list.json) ? list.json : list.json?.users ?? []).find((x) => [u("sA1"), "sA1"].includes(x.id))?.uniqueStudentId ?? "";
    await page.getByRole("button", { name: /import.*csv|bulk/i }).first().click();
    await page.locator("[role=dialog] input[type=file]").setInputFiles({ name: "families.csv", mimeType: "text/csv", buffer: Buffer.from(`email,role,student\nqx-csv-a@x.test,parent,Ama Twinname\nqx-csv-b@x.test,parent,"${number}"\n`) });
    await page.waitForTimeout(1200);
    await page.locator("[role=dialog]").getByRole("button", { name: /import \d|invite \d/i }).click();
    await page.waitForTimeout(3000);
    const said = (await page.locator("[role=dialog]").innerText()).replace(/\s+/g, " ");
    const sent = sql("select coalesce(string_agg(email || ' for ' || student_id, ', ' order by email), '') from invitations where email like 'qx-csv-%'").trim();
    for (const w of was) sql(`update profiles set first_name = '${w.f}', last_name = '${w.l}' where id = '${w.id}'`);
    sql("delete from invitations where email like 'qx-csv-%'");
    c.__problems.length = 0;
    await c.close();
    expect(!/qx-csv-a/.test(sent) && /More than one student/.test(said), `sent: ${sent || "none"} | the dialog: ${said.slice(0, 400)}`);
    expect(number && sent === `qx-csv-b@x.test for ${u("sA1")}`, `the row with a number: ${sent || "none"}`);
  });

  await scheck("opening applications while the waiting list can't be read: nothing opens and nobody is written to unasked", async () => {
    sql(`update schools set applications_open = false where id = '${u("sA")}'`);
    const { c, page } = await open("own", "/dashboard/admin");
    await page.route((x) => x.pathname === "/api/admissions/waitlist", (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"down"}' }));
    await page.goto(`${BASE}/dashboard/admin/admissions`, { waitUntil: "load" });
    await page.getByRole("button", { name: /publish|open applications/i }).first().click();
    await page.waitForTimeout(9000);
    const opened = sql(`select applications_open from schools where id = '${u("sA")}'`).trim();
    sql(`update schools set applications_open = true where id = '${u("sA")}'`);
    c.__problems.length = 0;
    await c.close();
    expect(opened === "f", "applications opened without saying that people are waiting to be told");
  });

  await scheck("a student's tuition while only the balance can't be read: no balance of the page's own making, no \"nothing here\", no \"pay the school directly\"", async () => {
    const id = crypto.randomUUID();
    sql(`insert into tuition_payments (id, school_id, student_id, amount_cents, currency, status, payment_method) values ('${id}', '${u("sA")}', '${u("sA1")}', 90000, 'usd', 'pending', 'full')`);
    const issues = [];
    for (const plans of [true, false]) {
      const { c, page } = await open("sA1", "/dashboard/student", { lang: "en" });
      await page.route((x) => x.pathname === "/api/tuition/me/statement", (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"down"}' }));
      if (!plans) await page.route((x) => x.pathname === "/api/tuition-payments/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
      await page.goto(`${BASE}/dashboard/student/tuition`, { waitUntil: "load" });
      await page.waitForTimeout(3000);
      const words = (await page.locator("main").last().innerText()).replace(/\s+/g, " ");
      if (!/try again/i.test(words) || /directly|no tuition/i.test(words) || /\bBalance\b/.test(words)) issues.push(`${plans ? "with" : "without"} plans: ${words.slice(0, 350)}`);
      c.__problems.length = 0;
      await c.close();
    }
    sql(`delete from tuition_payments where id = '${id}'`);
    expect(!issues.length, issues.join("\n     "));
  });
}
