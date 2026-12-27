// Things that happen twice, late or half (tests/ui/run.mjs runs these;
// `UI_FILTER="again:" pnpm test:ui`): a page refreshed in the background while
// there is no answer, a double tap, an answer lost on the way back.
import path from "node:path";
import { measure } from "./measure.mjs";

export async function againJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, newContext, newPage, signInScript, settle, setWorld, SHOTS, API } = env;
  const acheck = async (name, fn) => {
    setWorld("multi");
    await check(`again: ${name}`, fn);
    setWorld("core");
  };
  const open = async (who, p, { dev = "Desktop", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    // A clock that can be moved on: react-query reads again what is over a minute old when the tab comes back.
    await c.addInitScript(() => { const now = Date.now.bind(Date); window.__later = 0; Date.now = () => now() + window.__later; });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(12000);
    if (p) { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1200); }
    return { c, page };
  };
  const bodyText = (page) => page.evaluate(() => (document.querySelector("main") ?? document.querySelector("#root")).innerText.replace(/\s+/g, " ").trim());
  /** Five minutes later, back in the tab, with the server not answering. */
  const backWithoutAnAnswer = async (page) => {
    await page.route((x) => x.pathname.startsWith("/api/"), (r) => (r.request().method() === "GET" || /guest-applications\/status/.test(r.request().url()) ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Internal server error"}' }) : r.fallback()));
    await page.evaluate(() => { window.__later += 300000; window.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    await settle(page, 2600);
  };

  /** A 320px phone with large text where only a wide font is installed: nothing is cut or runs off the screen. */
  const wideFont = async (langs, pages) => {
    const issues = [];
    for (const [lang, pct] of langs) {
      for (const [who, p] of pages) {
        const { c, page } = await open(who, p, { dev: "iPhone SE", lang });
        await page.addStyleTag({ content: `html { font-size: ${pct}% !important; } * { font-family: "DejaVu Sans", Verdana, sans-serif !important; }` });
        await settle(page, 700);
        const m = await measure(page);
        const bad = [...(m.overflow > 2 ? [`sideways scroll ${m.overflow}px`] : []), ...m.off];
        await page.screenshot({ path: path.join(SHOTS, `wide-${lang}-${pct}-${who}-${p.split("/").pop()}.png`), fullPage: true }).catch(() => {});
        if (bad.length) issues.push(`${lang} ${pct}% ${who} ${p}: ${bad.join(" | ")}`);
        c.__problems.length = 0;
        await c.close();
      }
    }
    expect(issues.length === 0, issues.join("\n     "));
  };
  await acheck("wide font, offices: 150% and 125% text on a 320px phone (Portuguese, French): the no-school page, Analytics, the parents' digest: nothing is cut or runs off the screen", () =>
    wideFont([["pt", 150], ["fr", 150], ["pt", 125]], [["orphan", "/dashboard/student"], ["own", "/dashboard/admin/analytics"], ["own", "/dashboard/admin/parent-digest"]]));
  await acheck("wide font, classes: 150% and 125% text on a 320px phone (Portuguese, French, Spanish): a student's home on a day with a live class, the student's and the teacher's calendar: nothing is cut or runs off the screen", async () => {
    sql(`update courses set is_live = true, class_date = current_date where id in ('${u("cA1")}', '${u("cA2")}')`);
    await wideFont([["pt", 150], ["fr", 150], ["pt", 125], ["es", 150]], [["sA1", "/dashboard/student"], ["sA1", "/calendar"], ["tA", "/calendar"]]);
  });

  await acheck("coming back to a tab while the server doesn't answer: what was on the page stays (it was replaced by \"didn't load\"), and so does what is being typed", async () => {
    const issues = [];
    for (const [who, pages] of Object.entries({
      own: ["", "/admissions/settings", "/courses", "/programs", "/tuition", "/giving", "/giving?tab=donations", "/schools"].map((x) => "/dashboard/admin" + x),
      sA1: ["/dashboard/student", "/dashboard/student/assignments", "/dashboard/student/quizzes", "/dashboard/student/tuition", "/dashboard/student/transcript", "/calendar"],
      pw: ["/dashboard/parent/tuition"], tA: ["/sops"],
    })) for (const p of pages) {
      const { c, page } = await open(who, p);
      const words = [...new Set((await bodyText(page)).split(" "))].filter((w) => w.length > 2);
      await backWithoutAnAnswer(page);
      const after = await bodyText(page);
      const gone = words.filter((w) => !after.includes(w));
      if (gone.length > Math.max(4, words.length * 0.12) || (await page.locator("[data-testid=load-failed]:visible").count())) issues.push(`${who} ${p}: ${gone.length} of ${words.length} words gone: ${after.slice(0, 140)}`);
      c.__problems.length = 0;
      await c.close();
    }
    const typed = async (who, p, box, label, before) => {
      const { c, page } = await open(who, p);
      if (before) await before(page);
      const field = page.locator(box).first();
      await field.fill("QX typed and not saved").catch(async () => { await page.screenshot({ path: path.join(SHOTS, "again-typed.png") }); throw new Error(`${label}: the field isn't there`); });
      await backWithoutAnAnswer(page);
      const now = await field.inputValue({ timeout: 1500 }).catch(() => "(the form is gone)");
      if (now !== "QX typed and not saved") issues.push(`${label}: typed text is now "${now}"`);
      c.__problems.length = 0;
      await c.close();
    };
    await typed("own", "/dashboard/admin/admissions/settings", "#adm-message", "the congratulations message");
    sql(`update schools set applications_open = true where id = '${u("sA")}'; insert into application_form_fields (school_id, label, field_type, is_required, sort_order) values ('${u("sA")}', 'QX_A_why', 'text', true, 1)`);
    await typed("orphan", "/alpha/apply", "input:not([type]):visible, input[type=text]:visible, textarea:visible", "an applicant's answer", async (page) => {
      const program = page.getByTestId("program-picker").locator("button[aria-pressed]").first();
      if ((await program.getAttribute("aria-pressed")) !== "true") await program.click();
      await page.getByTestId("apply-continue").click();
      await settle(page, 500);
    });
    expect(issues.length === 0, issues.join("\n     "));
  });

  await acheck("no school yet: a lookup that fails says so with Try again (only Join and Create were left, as if the request and the applications were lost)", async () => {
    sql(`insert into school_creation_requests (requester_id, requester_name, requester_email, suggested_school_name, status) values ('${u("orphan")}', 'Orla Noschool', 'orphan@x.test', 'Orla Academy', 'pending');
         insert into student_applications (school_id, applicant_id, status) values ('${u("sA")}', '${u("orphan")}', 'submitted')`);
    for (const [what, path_] of [["the request", /school-requests\/mine/], ["the applications", /^\/api\/applications$/]]) {
      const { c, page } = await open("orphan", null, { dev: "iPhone SE", lang: "pt" });
      let down = true;
      await page.route((x) => path_.test(x.pathname), (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }) : r.fallback()));
      await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
      const said = page.getByTestId("load-failed");
      await said.waitFor({ timeout: 9000 }).catch(() => { throw new Error(`${what} can't be read and the page doesn't say so`); });
      expect((await page.getByTestId("no-school-create").count()) === 0, `${what} unknown or pending: a second school is offered`);
      down = false;
      await said.getByRole("button").click();
      await said.waitFor({ state: "detached" });
      await page.getByTestId("no-school-request-pending").waitFor();
      await page.getByTestId("no-school-applications").waitFor();
      c.__problems.length = 0;
      await c.close();
    }
  });

  await acheck("one page, two cards: saving who gets copies of submissions keeps the school description being typed; the Giving form keeps its text when something else of the school changes meanwhile", async () => {
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    const { c, page } = await open("own", "/dashboard/admin/settings?tab=school");
    await page.locator("#adminsettings-description").fill("QX typed description");
    await page.locator("#copies-admins").click();
    await page.getByRole("button", { name: "Save copy settings" }).click();
    await page.locator("[data-sonner-toast]").first().waitFor();
    await settle(page, 1500);
    const now = await page.locator("#adminsettings-description").inputValue();
    expect(now === "QX typed description", `after saving the other card the description being typed is "${now}"`);
    const later = () => page.evaluate(() => { window.__later += 300000; window.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange")); });
    sql(`insert into school_giving_settings (school_id, donations_enabled, donation_instructions) values ('${u("sA")}', true, 'office') on conflict (school_id) do update set donations_enabled = true, donation_instructions = 'office'`);
    await page.goto(BASE + "/dashboard/admin/giving?tab=settings", { waitUntil: "load" });
    await page.locator("#donation-message").fill("QX typed message");
    sql(`update schools set applications_open = not coalesce(applications_open, false) where id = '${u("sA")}'`);
    await later();
    await settle(page, 1500);
    const msg = await page.locator("#donation-message").inputValue();
    expect(msg === "QX typed message", `after something else of the school changed, the donation message being typed is "${msg}"`);
    await c.close();
  });

  /** The first `method` request to a matching address reaches the server, and its answer is lost on the way back. */
  const loseFirst = async (page, method, rx) => {
    let lost = 0;
    await page.route((x) => rx.test(x.pathname), async (r) => {
      if (lost || r.request().method() !== method) return r.fallback();
      lost++;
      const x = new URL(r.request().url());
      const headers = { ...r.request().headers(), "x-forwarded-for": "10.77.1.1", origin: (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(",")[0].trim() };
      await r.fetch({ url: API + x.pathname + x.search, headers });
      return r.abort("connectionreset");
    });
    return () => lost;
  };
  const count = (q) => Number(sql(q).trim());
  const inSchool = (who, school) => ctx.call("POST", "/me/active-school", who, { schoolId: u(school) });

  await acheck("double tap and an answer lost on the way back: a payment, a quiz, a gift, a help request, an approval and a request for a school are done once, and the page says they are done", async () => {
    const issues = [];
    const step = async (label, fn) => { try { await fn(); } catch (e) { issues.push(`${label}: ${e.message.split("\n").slice(0, 4).join(" ")}`); } };
    const want = (cond, msg) => { if (!cond) throw new Error(msg); };
    await inSchool("own", "sA");
    sql(`update schools set applications_open = true, payment_instructions = 'office' where id = '${u("sA")}';
         insert into school_giving_settings (school_id, donations_enabled, donation_instructions) values ('${u("sA")}', true, 'office') on conflict (school_id) do update set donations_enabled = true, donation_instructions = 'office'`);
    for (const lost of [false, true]) {
      const how = lost ? "answer lost, pressed again" : "double tap";
      /** Presses `button` twice: at once, or once more after the answer was lost. */
      const press = async (page, button, method, rx) => {
        if (!lost) { await button.dblclick(); await settle(page, 1200); return; }
        const n = await loseFirst(page, method, rx);
        await button.click();
        for (let i = 0; i < 50 && !n(); i++) await page.waitForTimeout(100);
        want(n() === 1, "the request was never sent");
        await settle(page, 1500);
        if (await button.isVisible().catch(() => false) && await button.isEnabled().catch(() => false)) await button.click({ timeout: 3000 }).catch(() => {});
        await settle(page, 1500);
      };
      await step(`payment, ${how}`, async () => {
        const { c, page } = await open("own", "/dashboard/admin/accounting?tab=students");
        try {
          const q = `select count(*) from tuition_ledger_entries where school_id = '${u("sA")}' and kind = 'payment' and amount_cents = ${lost ? 111 : 122}`;
          await page.locator(`[data-testid=balance-row][data-student="${u("sA1")}"]`).getByRole("button", { name: /record payment/i }).click();
          await page.locator("#rp-amount").fill(lost ? "1.11" : "1.22");
          const button = page.getByTestId("record-payment-dialog").getByRole("button", { name: /record/i }).last();
          await press(page, button, "POST", /\/ledger$/);
          want(count(q) === 1, `${count(q)} payments are in the books: ${(await page.getByTestId("record-payment-dialog").innerText().catch(() => "")).slice(-200)}`);
          want((await page.getByTestId("record-payment-dialog").count()) === 0, "it was recorded, and the dialog is still open");
        } finally { await c.close(); }
      });
      await step(`quiz, ${how}`, async () => {
        const { c, page } = await open("tA", "/dashboard/teacher/quiz-builder");
        try {
          await page.getByRole("combobox").first().click();
          await page.getByRole("option", { name: /QX_A_course2/ }).first().click();
          await page.getByRole("button", { name: /new quiz|create.*quiz/i }).first().click();
          const form = page.locator("form").filter({ has: page.locator("#time-limit") });
          await form.locator("input").first().fill(`QX_A_twice ${lost}`);
          if (await form.getByRole("combobox").count()) { await form.getByRole("combobox").first().click(); await page.getByRole("option", { name: /QX_A_course2/ }).first().click(); }
          await press(page, form.locator("button[type=submit]"), "POST", /^\/api\/quizzes$/);
          want(count(`select count(*) from quizzes where title = 'QX_A_twice ${lost}'`) === 1, `${count(`select count(*) from quizzes where title = 'QX_A_twice ${lost}'`)} quizzes were made`);
          want((await page.locator("#time-limit").count()) === 0, "it was made, and the form is still open");
        } finally { await c.close(); }
      });
      await step(`gift, ${how}`, async () => {
        const { c, page } = await open(null, "/alpha/donate", { dev: "iPhone 13" });
        try {
          await page.locator("#donate-amount").fill("33");
          await page.locator("#donate-name").fill("Dora Donor");
          await page.locator("#donate-email").fill(`dora${lost}@x.test`);
          await press(page, page.locator('[data-testid="donate-form"] button[type=submit]'), "POST", /\/donations$/);
          await page.getByTestId("donate-promised").waitFor({ timeout: 6000 });
          const n = count(`select count(*) from donations where donor_email = 'dora${lost}@x.test'`);
          want(n === 1, `${n} gifts are on the school's list`);
        } finally { await c.close(); }
      });
      await step(`help request, ${how}`, async () => {
        sql(`delete from help_sessions`);
        const { c, page } = await open("sA1", "/help-sessions", { dev: "iPhone 13" });
        try {
          await page.locator("[data-testid^=help-person-]").first().click();
          await page.getByTestId("help-topic").fill("Where is my homework?");
          await page.getByTestId("help-category").click();
          await page.getByRole("option").nth(1).click();
          await press(page, page.getByTestId("help-send"), "POST", /\/help\/sessions$/);
          want(count("select count(*) from help_sessions") === 1, `${count("select count(*) from help_sessions")} requests were made`);
          await page.getByTestId("help-pending").waitFor({ timeout: 6000 });
        } finally { await c.close(); }
      });
      await step(`approval, ${how}`, async () => {
        const id = u(lost ? "app_sA_2" : "app_sA_1"), student = u(lost ? "sA2" : "sA1");
        sql(`delete from course_enrollments where student_id = '${student}'`);
        const before = ctx.emails.length;
        const { c, page } = await open("own", `/dashboard/admin/admissions?review=${id}`);
        try {
          await press(page, page.getByRole("button", { name: /approve application/i }).last(), "PATCH", /\/status$/);
          const status = sql(`select status from student_applications where id = '${id}'`).trim();
          want(status === "approved", `the application is ${status}`);
          const n = count(`select count(*) from course_enrollments where student_id = '${student}' and course_id = '${u("cA1")}'`);
          want(n === 1, `${n} enrolments`);
          const mails = ctx.emails.slice(before).filter((e) => e.to === `${lost ? "sa2" : "sa1"}@x.test`).map((e) => e.subject);
          want(new Set(mails).size === mails.length, `the student got the same email twice: ${mails.join(" / ")}`);
          want(!(await page.getByRole("button", { name: /approve application/i }).last().isVisible().catch(() => false)), `approved, and the page still offers to approve: ${(await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / ")}`);
        } finally { await c.close(); }
      });
      await step(`school, ${how}`, async () => {
        sql("delete from school_creation_requests");
        const { c, page } = await open("orphan", "/onboarding/setup", { dev: "iPhone 13" });
        try {
          await page.locator('input[placeholder="Jane Doe"]').fill("Orla Noschool");
          await page.locator('input[placeholder="e.g. Solomon Academy"]').fill(`QX_N_Newschool ${lost}`);
          await page.getByText(/is available/).first().waitFor();
          const mailed = ctx.emails.length;
          await page.getByTestId("setup-submit").dblclick();
          await page.getByTestId("setup-code-step").waitFor();
          await settle(page, 600);
          const codes = ctx.emails.slice(mailed).filter((e) => e.to === "orphan@x.test");
          want(codes.length === 1, `${codes.length} codes were emailed`);
          await page.locator("#setup-code").fill(codes[0].subject.match(/\b\d{6}\b/)[0]);
          await press(page, page.getByTestId("setup-code-confirm"), "POST", /^\/api\/school-requests$/);
          want(count("select count(*) from school_creation_requests") === 1, `${count("select count(*) from school_creation_requests")} requests`);
          await page.getByText(/reviewing your school/i).first().waitFor({ timeout: 6000 }).catch(async () => { throw new Error(`the request is there, and the page says: ${(await bodyText(page)).slice(0, 300)}`); });
        } finally { await c.close(); }
      });
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await acheck("question bank: a question edited just before opening another bank is saved (it was dropped), a bank that can't be read says so, and a name being typed stays when the course list arrives late", async () => {
    await inSchool("own", "sA");
    const [one, two] = ["11111111-aaaa-4aaa-8aaa-000000000001", "11111111-aaaa-4aaa-8aaa-000000000002"];
    sql(`delete from question_banks where id in ('${one}', '${two}'); insert into question_banks (id, school_id, course_id, name) values ('${one}', '${u("sA")}', null, 'QX_A_bank one'), ('${two}', '${u("sA")}', null, 'QX_A_bank two');
         insert into question_bank_questions (bank_id, type, question, options, correct_answer) values ('${one}', 'short_answer', 'QX_A_old words', null, '"yes"')`);
    const { c, page } = await open("own", null);
    let late = null;
    await page.route((x) => x.pathname === "/api/courses", async (r) => { await new Promise((done) => { late = done; }); return r.fallback(); });
    await page.goto(BASE + "/dashboard/admin/question-banks", { waitUntil: "load" });
    await page.getByRole("button", { name: /new bank/i }).first().click();
    await page.locator("#bank-name").fill("QX typed name");
    for (let i = 0; i < 40 && !late; i++) await page.waitForTimeout(100);
    late?.();
    await settle(page, 1200);
    expect((await page.locator("#bank-name").inputValue()) === "QX typed name", `the course list arrived and the name being typed is "${await page.locator("#bank-name").inputValue()}"`);
    await page.keyboard.press("Escape");
    const bank = (n) => page.getByRole("button", { name: new RegExp(`QX_A_bank ${n}`) }).first();
    await bank("one").click();
    const words = page.locator("main textarea, main input").filter({ visible: true }).and(page.locator('[value="QX_A_old words"], textarea')).first();
    if (!(await words.isVisible().catch(() => false))) await page.getByText("QX_A_old words").first().click();
    await words.fill("QX_A_new words");
    await bank("two").click();
    await settle(page, 1200);
    expect(sql(`select question from question_bank_questions where bank_id = '${one}'`).trim() === "QX_A_new words", `the edit was dropped: ${sql(`select question from question_bank_questions where bank_id = '${one}'`).trim()}`);
    await page.reload({ waitUntil: "load" });
    await page.route((x) => x.pathname === `/api/question-banks/${two}`, (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }));
    await bank("two").click();
    await page.getByTestId("load-failed").waitFor({ timeout: 9000 }).catch(() => { throw new Error("a bank that can't be read shows a skeleton for ever"); });
    c.__problems.length = 0;
    await c.close();
  });
}
