// What the owner decided on 2026-12-31, on screen: the answers of a quiz one still has to take, one course per code,
// attendance switched off for teachers. `UI_FILTER="decisions:" pnpm test:ui`.
import path from "node:path";

export async function decisionsJourneys(env) {
  const { check, expect, u, sql, ctx, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const id = (n) => `0d0d0d0d-0000-4000-8000-0000000031${String(n).padStart(2, "0")}`;
  const sA = () => u("sA");
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `decisions-${name}.png`), fullPage: true }).catch(() => {});
  const visit = async (who, p, dev, lang, name, fn) => {
    const c = await newContext(dev, { lang });
    try {
      await signInScript(c, who);
      const page = await newPage(c);
      await page.goto(BASE + p, { waitUntil: "load" });
      await settle(page, 1200);
      await fn(page, c);
      await shot(page, name);
    } catch (e) {
      await shot(c.pages()[0], `${name}-stuck`);
      throw new Error(`${e.message.split("\n").slice(0, 3).join(" ")} [${c.pages()[0]?.url()}]`);
    } finally { await c.close(); }
  };
  const need = (r, what) => { expect(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`); return r.json; };

  for (const [dev, lang, said] of [["iPhone SE", "en", /still have to take a quiz with this question/], ["Desktop", "es", /todavía tienes que hacer/]]) {
    await check(`decisions: an admin who still has to take a quiz: its questions in the bank without the answers and why, nothing to type over, the others as always (${dev}, ${lang})`, async () => {
      sql(`insert into quizzes (id, course_id, title, is_published, attempt_limit) values ('${id(1)}', '${u("cA")}', 'QX_to_take', true, 1);
           insert into quiz_questions (id, quiz_id, type, question, options, correct_answer, points) values ('${id(2)}', '${id(1)}', 'short_answer', 'QX_hidden_question', null, '"QX_SECRET"', 2);
           insert into question_banks (id, school_id, course_id, name) values ('${id(3)}', '${sA()}', null, 'AAA_QX_bank');
           insert into question_bank_questions (id, bank_id, type, question, correct_answer, points) values ('${id(4)}', '${id(3)}', 'short_answer', 'QX_hidden_question', '"QX_SECRET"', 2), ('${id(5)}', '${id(3)}', 'short_answer', 'QX_other_question', '"QX_KNOWN"', 1);
           select sq_add_member_role('${u("s2")}', '${sA()}', 'admin', false);
           insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u("s2")}', 'active') on conflict (course_id, student_id) do update set status = 'active'`);
      need(await ctx.call("POST", "/me/active-role", "s2", { role: "admin", schoolId: sA() }), "to admin");
      await visit("s2", "/dashboard/admin/question-banks", dev, lang, `bank-${lang}`, async (page, c) => {
        await page.getByText("AAA_QX_bank").first().click();
        const card = page.getByText("QX_hidden_question", { exact: true }).first();
        await card.waitFor({ timeout: 8000 });
        expect(said.test(await page.getByTestId("answer-hidden").innerText()) && (await page.getByTestId("answer-hidden").count()) === 1, "not said, or said of the other question too");
        const typed = await page.locator("input, textarea").evaluateAll((els) => els.map((e) => e.value).join(" "));
        const text = await page.locator("main").innerText();
        expect(!/QX_SECRET/.test(typed + text) && /QX_KNOWN/.test(typed), `boxes: ${typed}`);
        expect(!/QX_hidden_question/.test(typed), "it can be typed over");
        await audit(page, c, `bank ${lang}`, { phone: dev !== "Desktop" });
      });
      expect(sql(`select count(*) from question_bank_questions where id = '${id(4)}' and correct_answer::text like '%QX_SECRET%'`).trim() === "1", "the answer was wiped");
    });
  }

  for (const [dev, lang, said] of [["iPhone SE", "en", /already used by the course "QX First"/], ["Desktop", "fr", /Le cours « QX First » utilise déjà/]]) {
    await check(`decisions: a course code that is in use: said at the box, naming the course, nothing typed is lost, and gone once another is typed (${dev}, ${lang})`, async () => {
      sql(`insert into courses (school_id, title, code) values ('${sA()}', 'QX First', 'QXC101')`);
      await visit("adminA", "/dashboard/admin/courses", dev, lang, `code-${lang}`, async (page, c) => {
        await page.locator("main button").filter({ has: page.locator("svg.lucide-plus") }).first().click();
        await page.getByTestId("course-kind-standalone").click();
        await page.locator("#admincourses-course-title").fill("QX Second");
        const code = page.locator("#admincourses-course-code");
        await code.fill(" qxc101 ");
        const send = page.getByRole("dialog").locator("[class*=justify-end] button, footer button").last();
        await send.click();
        const why = page.locator("#admincourses-course-code-problem");
        await why.waitFor({ timeout: 8000 });
        expect(said.test(await why.innerText()), await why.innerText());
        expect((await code.getAttribute("aria-invalid")) === "true" && (await code.evaluate((e) => e === document.activeElement)), "the box isn't marked or shown");
        expect((await page.locator("#admincourses-course-title").inputValue()) === "QX Second", "the title is gone");
        await page.waitForTimeout(400);
        await shot(page, `code-refused-${lang}`);
        await audit(page, c, `code ${lang}`, { phone: dev !== "Desktop" });
        await code.fill("QXC102");
        expect((await why.count()) === 0, "still refused after typing another");
        await send.click();
        await page.getByTestId("course-kind").waitFor({ state: "detached", timeout: 10000 });
        c.__problems.length = 0; // the refusal itself
      });
      expect(sql(`select string_agg(code, ',' order by code) from courses where title like 'QX First' or title = 'QX Second'`).trim() === "QXC101,QXC102", "not saved");
    });
  }

  await check("decisions: attendance off for teachers: not a rule, figure or column on At-risk students and Analytics; the admin's pages keep it", async () => {
    const rule = async (page) => page.locator("main").innerText();
    const set = async (enabled) => need(await ctx.call("PUT", "/permissions", "adminA", { school_id: sA(), role: "teacher", feature: "attendance", enabled }), "switch");
    for (const on of [true, false]) {
      await set(on);
      await visit("tA", "/dashboard/teacher/at-risk", "iPhone SE", "en", `risk-${on}`, async (page, c) => {
        const text = await rule(page);
        expect(/attendance|absences/i.test(text) === on, `attendance ${on ? "on" : "off"}, at risk: ${text.slice(0, 600)}`);
        await audit(page, c, `at risk ${on}`, { phone: true });
      });
      await visit("tA", "/dashboard/teacher/analytics", "Desktop", "en", `analytics-${on}`, async (page) => {
        const text = await rule(page);
        expect(/attendance/i.test(text) === on, `attendance ${on ? "on" : "off"}, analytics: ${text.slice(0, 600)}`);
      });
    }
    await visit("adminA", "/dashboard/admin/at-risk", "Desktop", "en", "risk-admin", async (page) => expect(/attendance/i.test(await rule(page)), "the admin lost it"));
  });
}
