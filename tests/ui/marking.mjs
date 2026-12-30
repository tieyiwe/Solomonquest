// Marking twice, marking together, and the pages changed in the round of
// 2026-12-29, used on a phone 360 and 390 wide and on a computer.
// `UI_FILTER="marking:" pnpm test:ui`.
import { measure } from "./measure.mjs";

export async function markingJourneys(env) {
  const { check, expect, u, sql, BASE, newContext, newPage, signInScript, settle } = env;
  const one = (q) => sql(q).trim();
  const open = async (who, { dev = "Desktop", lang = "en", width = 0 } = {}) => {
    const c = await newContext(dev, { lang });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    if (width) await page.setViewportSize({ width, height: 640 });
    page.setDefaultTimeout(9000);
    return { c, page };
  };
  const handedIn = () => {
    sql(`delete from submissions where assignment_id = '${u("essay")}';
         insert into submissions (assignment_id, student_id, status, content, submitted_at) values ('${u("essay")}', '${u("s1")}', 'submitted', 'QX work', now())`);
  };
  const mark = () => one(`select coalesce(grade::numeric::float8::text, 'none') from submissions where assignment_id = '${u("essay")}' and student_id = '${u("s1")}'`);

  await check("marking: the same teacher corrects a mark at once, twice: on the course page, the Assignments page and in the gradebook it is saved, and nobody is told that \"someone else\" marked it", async () => {
    const issues = [];
    const said = (page) => page.getByText(/Someone else/).count();
    const inline = async (label, go) => {
      handedIn();
      const { c, page } = await open("tA");
      // The answer to a second read of the list is slow: the box is used before it is there.
      let slow = false;
      await page.route((x) => /\/assignments\/[^/]+\/submissions$/.test(x.pathname), async (r) => { if (slow) await new Promise((ok) => setTimeout(ok, 4000)); return r.fallback(); });
      await go(page);
      const box = page.getByLabel(/^(Score|Mark) for/i).first();
      await box.waitFor();
      slow = true;
      for (const n of ["61", "62", "61"]) {
        await box.fill(n);
        await box.press("Enter");
        await settle(page, 700);
        if (mark() !== n) issues.push(`${label}: ${n} typed, ${mark()} stored${(await said(page)) ? ', and the page says someone else marked it' : ""}`);
      }
      c.__problems.length = 0;
      await c.close();
    };
    await inline("the course page", async (page) => {
      await page.goto(BASE + `/dashboard/teacher/courses/${u("cA")}`, { waitUntil: "load" });
      await page.getByRole("tab", { name: /assignments/i }).first().click();
      await page.getByRole("button", { name: /submissions/i }).first().click();
    });
    await inline("the Assignments page", (page) => page.goto(BASE + `/dashboard/teacher/assignments?assignment=${u("essay")}`, { waitUntil: "load" }));
    {
      handedIn();
      const title = one(`select title from assignments where id = '${u("essay")}'`);
      const { c, page } = await open("tA");
      let slow = false;
      await page.route((x) => /\/assignments\/[^/]+\/submissions$/.test(x.pathname), async (r) => { if (slow) await new Promise((ok) => setTimeout(ok, 4000)); return r.fallback(); });
      await page.goto(BASE + "/dashboard/teacher/gradebook", { waitUntil: "load" });
      await page.getByRole("main").getByRole("combobox").first().click();
      await page.getByRole("option", { name: /Biology/ }).click();
      const cell = page.locator(`[role="button"][aria-label*="${title}"]`).filter({ hasNotText: "—" }).first();
      await cell.waitFor();
      slow = true;
      for (const n of ["61", "62", "61"]) {
        await cell.click();
        const box = page.getByRole("dialog").locator('input[type="number"]').first();
        await box.fill(n);
        await page.getByRole("dialog").getByRole("button", { name: /save grade/i }).click();
        await settle(page, 700);
        if (mark() !== n) issues.push(`the gradebook: ${n} typed, ${mark()} stored${(await said(page)) ? ", and the page says someone else marked it" : ""}`);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(400);
      }
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: plain points over work marked with a rubric ask first, everywhere: \"cancel\" keeps the mark and shows it again, \"yes\" replaces it; several at once leave it unless ticked", async () => {
    const issues = [];
    const RUBRIC = '{"c1": {"score": 5}}';
    const now = () => one(`select coalesce(rubric_scores::text, 'none') || ' ' || grade::float from submissions where assignment_id = '${u("essay")}' and student_id = '${u("s1")}'`);
    const again = () => { handedIn(); sql(`update submissions set status = 'graded', grade = 5, graded_at = now(), rubric_scores = '${RUBRIC}' where assignment_id = '${u("essay")}'`); };
    for (const [label, width, at] of [["course page", 360, `/dashboard/teacher/courses/${u("cA")}`], ["Assignments", 390, `/dashboard/teacher/assignments?assignment=${u("essay")}`], ["gradebook", 360, "/dashboard/teacher/gradebook"], ["gradebook", 0, "/dashboard/teacher/gradebook"]]) {
      again();
      const where = `${label} ${width || "computer"}`;
      const { c, page } = await open("tA", { width });
      await page.goto(BASE + at, { waitUntil: "load" });
      let box, save;
      if (label === "gradebook") {
        await page.getByRole("main").getByRole("combobox").first().click();
        await page.getByRole("option", { name: /Biology/ }).click();
        await page.locator(`[role="button"][aria-label*="QX_essay"]`).filter({ hasNotText: "—" }).first().click();
        box = page.locator("#grade-input");
        save = () => page.getByRole("button", { name: /save grade/i }).click();
      } else {
        if (label === "course page") { await page.getByRole("tab", { name: /assignments/i }).first().click(); await page.getByRole("button", { name: /submissions/i }).first().click(); }
        box = page.getByLabel(/^(Score|Mark) for/i).first();
        save = () => box.press("Enter");
      }
      const ask = page.getByTestId("ask-first");
      await box.fill("9"); await save();
      await ask.waitFor();
      if (!/rubric/i.test(await ask.innerText()) || (await measure(page)).off.length) issues.push(`${where}: the question: ${await ask.innerText()} ${JSON.stringify(await measure(page))}`);
      await ask.getByRole("button", { name: "Cancel" }).click();
      await settle(page, 600);
      if (now() !== `${RUBRIC} 5`) issues.push(`${where}: cancelled, and stored ${now()}`);
      if (label !== "gradebook" && (await box.inputValue()) !== "5") issues.push(`${where}: cancelled, and the box says ${await box.inputValue()}`);
      if (await page.getByText(/Failed to save|Grade saved/).count()) issues.push(`${where}: cancelled, and a message says it was saved or failed`);
      await box.fill("9"); await save();
      await page.getByTestId("ask-first-yes").click();
      await settle(page, 900);
      if (now() !== "none 9") issues.push(`${where}: agreed, and stored ${now()}`);
      if (label === "gradebook" && !(await box.isVisible())) issues.push(`${where}: the panel closed itself`);
      await c.close();
    }
    for (const erase of [false, true]) {
      again();
      const { c, page } = await open("tA", { width: 360 });
      await page.goto(BASE + `/dashboard/teacher/assignments?assignment=${u("essay")}`, { waitUntil: "load" });
      await page.getByRole("checkbox", { name: /^Select / }).last().click();
      await page.getByTestId("bulk-grade").click();
      await page.getByTestId("bulk-score").fill("8");
      if (!/1 of these was marked with a rubric/.test(await page.getByTestId("bulk-rubric").innerText())) issues.push("several: no warning");
      if (erase) await page.getByTestId("bulk-rubric-erase").click();
      await page.getByTestId("bulk-run").click();
      const summary = await page.getByTestId("bulk-summary").innerText();
      if (now() !== (erase ? "none 8" : `${RUBRIC} 5`)) issues.push(`several, ${erase ? "ticked" : "not ticked"}: stored ${now()}`);
      if (!erase && !/left as it is/.test(summary)) issues.push(`several: the reason: ${summary}`);
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: marks typed quickly down the list (61, Tab, 75, Tab): the second is not lost while the first is on its way, and when the first can't be saved the teacher is told and the box shows it", async () => {
    const issues = [];
    for (const [label, path] of [["the course page", `/dashboard/teacher/courses/${u("cA")}`], ["the Assignments page", `/dashboard/teacher/assignments?assignment=${u("essay")}`]]) {
      handedIn();
      sql(`insert into submissions (assignment_id, student_id, status, content, submitted_at) values ('${u("essay")}', '${u("s2")}', 'submitted', 'QX work', now())`);
      const { c, page } = await open("tA");
      await page.route((x) => x.pathname.startsWith("/api/"), async (r) => {
        if (r.request().method() === "GET" || !/"grade":61\b/.test(r.request().postData() ?? "")) return r.fallback();
        await new Promise((ok) => setTimeout(ok, 1500));
        return r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX down"}' });
      });
      await page.goto(BASE + path, { waitUntil: "load" });
      if (label === "the course page") {
        await page.getByRole("tab", { name: /assignments/i }).first().click();
        await page.getByRole("button", { name: /submissions/i }).first().click();
      }
      const boxes = page.getByLabel(/^(Score|Mark) for/i);
      await boxes.nth(1).waitFor();
      await boxes.nth(0).focus();
      await page.keyboard.type("61", { delay: 60 });
      await page.keyboard.press("Tab");
      // On to the next student's box, past whatever stands between them.
      for (let i = 0; i < 8 && !(await boxes.nth(1).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
      await page.keyboard.type("75", { delay: 60 });
      await page.keyboard.press("Tab");
      await page.waitForTimeout(3000);
      const marks = one(`select string_agg(coalesce(grade::numeric::float8::text, 'none'), ',' order by grade nulls last) from submissions where assignment_id = '${u("essay")}'`);
      if (marks !== "75,none") issues.push(`${label}: stored ${marks}, should be 75,none`);
      const toasts = (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" | ");
      if (!/could not|couldn't|failed|unable/i.test(toasts)) issues.push(`${label}: nobody said the first mark wasn't saved (${toasts})`);
      if ((await boxes.nth(0).inputValue()) !== "") issues.push(`${label}: the first box still shows ${await boxes.nth(0).inputValue()}, which was not saved`);
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: two people mark one quiz attempt: a box nobody touched here shows the colleague's newer mark, and saving another answer neither puts the old one back nor is refused", async () => {
    const issues = [];
    const q2 = "00000000-0000-4000-8000-0000000d1a01";
    sql(`insert into quiz_questions (id, quiz_id, type, question, points, order_index) values ('${q2}', '${u("uq")}', 'essay', 'QX_second_essay', 5, 9)`);
    const answers = JSON.stringify([
      { question_id: u("uq1"), type: "short_answer", manual: true, submitted_answer: "a", score: 2, max_score: 5 },
      { question_id: q2, type: "essay", manual: true, submitted_answer: "b", score: null, max_score: 5 },
    ]);
    const id = one(`insert into quiz_attempts (quiz_id, student_id, status, submitted_at, answers, graded_answers) values ('${u("uq")}', '${u("s1")}', 'submitted', now(), '{"${u("uq1")}":"a","${q2}":"b"}', '${answers}') returning id`).split(/\s/)[0];
    const stored = (q) => one(`select coalesce((select g->>'score' from quiz_attempts a, jsonb_array_elements(a.graded_answers::jsonb) g where a.id = '${id}' and g->>'question_id' = '${q}'), 'none')`);
    const theirs = (first, second) => sql(`update quiz_attempts set graded_answers = jsonb_set(jsonb_set(graded_answers::jsonb, '{0,score}', '${first}'), '{1,score}', '${second}') where id = '${id}'`);
    const { c, page } = await open("tA");
    await page.goto(BASE + "/dashboard/teacher/quiz-builder", { waitUntil: "load" });
    await page.getByRole("button", { name: /QX_timed_quiz/ }).first().click();
    await page.getByRole("button", { name: /attempts/i }).first().click();
    const panel = page.getByTestId("quiz-attempts-panel");
    await panel.locator("button[aria-expanded]").first().click();
    const [b1, b2] = [u("uq1"), q2].map((q) => page.locator(`[id="mark-${q}"]`));
    const save = async () => { await page.getByTestId("quiz-save-marks").click(); await settle(page, 1200); };
    // A colleague marks both; the second answer is marked here too, with another mark.
    theirs(4, 3);
    await b2.fill("5");
    await save();
    if (stored(u("uq1")) !== "4" || stored(q2) !== "3") issues.push(`refused, but stored: ${stored(u("uq1"))} and ${stored(q2)}`);
    if ((await b1.inputValue()) !== "4") issues.push(`the untouched box shows ${await b1.inputValue()}, the colleague's mark is 4`);
    if ((await b2.inputValue()) !== "5") issues.push(`what was typed here is gone: ${await b2.inputValue()}`);
    await save();
    if (stored(u("uq1")) !== "4") issues.push(`the colleague's mark of 4 was replaced by ${stored(u("uq1"))}, which nobody typed`);
    if (stored(q2) !== "5") issues.push(`saving again did not save the 5 typed here: ${stored(q2)}`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: what has to be done first, however long its name, stays inside the screen on a phone 360 and 390 wide: the quizzes page, the course's quizzes and assignments, the overview", async () => {
    const issues = [];
    const id = (n) => `00000000-0000-4000-8000-0000000d1b0${n}`;
    const long = "QX The history of the early church in Asia Minor, part one";
    sql(`insert into course_modules (id, course_id, title, position, is_published) values ('${id(1)}', '${u("cA")}', 'QX_unit', 0, true);
         insert into course_lessons (id, course_id, module_id, title, is_published) values ('${id(2)}', '${u("cA")}', '${id(1)}', '${long}', true);
         insert into course_module_items (id, course_id, module_id, item_type, lesson_id, position, is_sequential) values ('${id(3)}', '${u("cA")}', '${id(1)}', 'lesson', '${id(2)}', 0, false);
         insert into course_module_items (id, course_id, module_id, item_type, quiz_id, position, is_sequential) values ('${id(4)}', '${u("cA")}', '${id(1)}', 'quiz', '${u("uq")}', 1, true);
         insert into course_module_items (id, course_id, module_id, item_type, assignment_id, position, is_sequential) values ('${id(5)}', '${u("cA")}', '${id(1)}', 'assignment', '${u("essay")}', 2, true)`);
    for (const [width, lang] of [[360, "en"], [390, "fr"]]) {
      const { c, page } = await open("s1", { dev: "iPhone 13", lang, width });
      for (const p of ["/dashboard/student/quizzes", `/dashboard/student/courses/${u("cA")}?tab=quizzes`, `/dashboard/student/courses/${u("cA")}?tab=assignments`, "/dashboard/student/assignments", "/dashboard/student"]) {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 1200);
        const labels = page.getByTestId("locked-label").filter({ visible: true });
        const seen = await labels.evaluateAll((els) => els.map((el) => {
          const r = el.getBoundingClientRect();
          const title = el.closest(".flex.items-center")?.querySelector("p, .font-medium")?.getBoundingClientRect();
          return { left: Math.round(r.left), right: Math.round(r.right), title: Math.round(title?.width ?? 999) };
        }));
        const m = await measure(page);
        if (!seen.length) issues.push(`${width} ${p}: no locked label`);
        for (const s of seen) if (s.right > width || s.left < 0 || s.title < 90) issues.push(`${width} ${lang} ${p}: the label runs ${s.left}..${s.right}, the title beside it is ${s.title} wide`);
        if (m.overflow > 0 || m.off.length) issues.push(`${width} ${lang} ${p}: ${m.overflow}px sideways; ${m.off.join(" | ")}`);
        await page.screenshot({ path: `${env.SHOTS}/marking-locked-${width}-${p.replace(/\W+/g, "_").slice(0, 60)}.png` }).catch(() => {});
      }
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: taking a quiz on a phone 360 and 390 wide, the last answer of a long question can be scrolled clear of the bar at the bottom, and the time left stands right under the top bar, also on a phone with a notch", async () => {
    const issues = [];
    sql(`update quiz_questions set type = 'multiple_choice', question_type = 'multiple_choice', question = repeat('QX a long question about many things. ', 30), question_text = repeat('QX a long question about many things. ', 30), options = '[{"id":"a","text":"QX one"},{"id":"b","text":"QX two"},{"id":"c","text":"QX three"},{"id":"d","text":"QX the very last option"}]', correct_answer = '"a"' where id = '${u("uq1")}'`);
    for (const [width, lang] of [[360, "en"], [390, "fr"]]) {
      const { c, page } = await open("s1", { dev: "iPhone 13", lang, width });
      page.on("dialog", (d) => d.accept().catch(() => {}));
      await page.goto(BASE + `/dashboard/student/quiz/${u("uq")}`, { waitUntil: "load" });
      await settle(page, 1000);
      await page.locator("main button.w-full").filter({ visible: true }).last().click();
      const bar = page.getByTestId("quiz-action-bar");
      await bar.waitFor();
      const look = async (label) => {
        await page.evaluate(() => { window.scrollTo(0, 1e6); document.querySelectorAll("main, [class*=overflow]").forEach((m) => { m.scrollTop = 1e6; }); });
        await page.waitForTimeout(400);
        const got = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="quiz-action-bar"]');
          const all = [...document.querySelectorAll("main button, main label, main input, main textarea, main p")].filter((e) => !el.contains(e)).map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0);
          return { bar: Math.round(el.getBoundingClientRect().top), last: Math.round(Math.max(...all.map((r) => r.bottom))), scrolled: window.scrollY > 100, header: Math.round(document.querySelector("header").getBoundingClientRect().bottom), clock: Math.round(document.querySelector('[role="timer"]').closest(".sticky").getBoundingClientRect().top) };
        });
        if (label === "first question" && (!got.scrolled || !(await page.getByText("QX the very last option").count()))) issues.push(`${width} ${lang}: the long question isn't on the page, nothing was measured`);
        if (got.scrolled && Math.abs(got.header - got.clock) > 1) issues.push(`${width} ${lang} ${label}: the bar with the time left begins at ${got.clock}, the top bar ends at ${got.header}`);
        if (got.last > got.bar) issues.push(`${width} ${lang} ${label}: the last answer ends at ${got.last}, the bar begins at ${got.bar}`);
        await page.screenshot({ path: `${env.SHOTS}/marking-quiz-${width}-${label}.png` }).catch(() => {});
      };
      await look("first question");
      // The installed app on a phone with a notch: the top bar is that much higher.
      const cdp = await c.newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 47, bottom: 34 } });
      await look("first question, a phone with a notch");
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
      await bar.getByRole("button").nth(1).click();
      await settle(page, 500);
      await look("last question");
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: a reply sent while its thread is read again (back in the app) stays in the thread", async () => {
    const ch = "00000000-0000-4000-8000-0000000d1c01", msg = "00000000-0000-4000-8000-0000000d1c02";
    sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${ch}', '${u("sA")}', 'QX thread channel', 'private','${u("tA")}');
         insert into chat_channel_members (channel_id, user_id) values ('${ch}', '${u("tA")}'), ('${ch}', '${u("s1")}');
         insert into chat_messages (id, channel_id, sender_id, content) values ('${msg}', '${ch}', '${u("tA")}', 'QX the first message');
         insert into chat_messages (channel_id, sender_id, content, thread_parent_id) values ('${ch}', '${u("tA")}', 'QX an earlier reply', '${msg}')`);
    const { c, page } = await open("s1");
    let slow = false;
    await page.route((x) => x.pathname.endsWith("/thread"), async (r) => {
      if (!slow) return r.fallback();
      const answer = await r.fetch({ url: env.API + new URL(r.request().url()).pathname, headers: r.request().headers() }); // as it was before the reply
      await new Promise((ok) => setTimeout(ok, 3000));
      return r.fulfill({ response: answer });
    });
    await page.goto(BASE + `/chat?channel=${ch}`, { waitUntil: "load" });
    await page.getByText("QX the first message").first().waitFor();
    await page.getByRole("button", { name: /1 repl/i }).first().click();
    await page.getByText("QX an earlier reply").first().waitFor();
    slow = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(700);
    await page.keyboard.type("QX my new reply");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1200);
    expect(one("select count(*) from chat_messages where content = 'QX my new reply'") === "1", "the reply was not sent");
    await page.waitForTimeout(3000);
    expect((await page.getByText("QX my new reply").count()) >= 1, "the reply was sent, then disappeared from the thread");
    c.__problems.length = 0;
    await c.close();
  });

  await check("marking: the platform console: \"Try again\" answers at once: what couldn't be read is being loaded, not still \"couldn't load\"", async () => {
    const { c, page } = await open("superP");
    let slow = false;
    await page.route((x) => x.pathname === "/api/super-admin/schools", async (r) => { if (slow) { await new Promise((ok) => setTimeout(ok, 3000)); return r.fallback(); } return r.abort("failed"); });
    await page.goto(BASE + "/super_admin?section=schools", { waitUntil: "load" });
    const failed = page.getByTestId("load-failed");
    await failed.first().waitFor();
    slow = true;
    await failed.first().getByRole("button").click();
    await page.waitForTimeout(700);
    const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    expect((await failed.count()) === 0, "nothing on the page changed for as long as the answer took");
    expect(!/no schools found/i.test(text), "it says \"No schools found\" while they are being read");
    await page.waitForTimeout(3500);
    expect(/Alpha/.test(await page.locator("body").innerText()), "the schools never came");
    c.__problems.length = 0;
    await c.close();
  });

  await check("marking: back in the app before the signal is: messages that couldn't be read are never \"no messages\", and chat doesn't answer with the browser's English words", async () => {
    const issues = [];
    const { c, page } = await open("s1", { lang: "fr" });
    let down = true;
    await page.route((x) => x.pathname === "/api/messages/inbox", async (r) => { if (!down) return r.fallback(); await new Promise((ok) => setTimeout(ok, 1500)); return r.abort("failed"); });
    const first = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/messages/inbox"); // the first read is on its way
    await page.goto(BASE + "/messages", { waitUntil: "load" });
    await first;
    await page.waitForTimeout(200);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(4000);
    if (!(await page.getByTestId("load-failed").count())) issues.push(`messages: ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
    down = false;
    await page.goto(BASE + "/chat", { waitUntil: "load" });
    await settle(page, 1500);
    await page.route((x) => x.pathname.startsWith("/api/chat/"), (r) => r.abort("failed"));
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(1500);
    const toasts = await page.locator("[data-sonner-toast]").allInnerTexts();
    if (toasts.some((x) => /failed to fetch|load failed|networkerror/i.test(x))) issues.push(`chat: ${toasts.join(" | ")}`);
    if (toasts.length) issues.push(`chat: a quiet read again that failed is announced: ${toasts.join(" | ")}`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: a quiz: the correct answers come after the last attempt, on the result and when it is opened again; one that waits for a mark is said to wait, also on the transcript, the report and in the gradebook", async () => {
    const issues = [], Q = "0c000000-0000-4000-8000-0000000000e1", E = Q.replace(/e1$/, "e2"), B = Q.replace(/e1$/, "e3");
    const wipe = () => sql(`delete from quizzes where id in ('${Q}', '${B}')`);
    wipe();
    sql(`insert into quizzes (id, course_id, title, is_published, attempt_limit, release_scores_immediately) values ('${Q}', '${u("cA")}', 'QX_two_tries', true, 2, true), ('${B}', '${u("cA")}', 'QX_no_limit', true, null, true);
         insert into quiz_questions (id, quiz_id, type, question_type, question, question_text, points, correct_answer, explanation, order_index, options) values
           ('${E}', '${Q}', 'multiple_choice', 'multiple_choice', 'QX_pick', 'QX_pick', 2, '"b"', 'QX_because', 0, '[{"id":"a","text":"QX_first"},{"id":"b","text":"QX_second"}]'),
           ('${E.replace(/e2$/, "e4")}', '${Q}', 'essay', 'essay', 'QX_tell', 'QX_tell', 8, null, null, 1, null)`);
    try {
      for (const [dev, width, lang] of [["Pixel 5", 360, "pt"], ["Desktop", 0, "en"]]) {
        sql(`delete from quiz_attempts where quiz_id = '${Q}'`);
        const { c, page } = await open("s1", { dev, width, lang });
        const fits = async (where) => { const m = await measure(page); if (m.off.length || m.cut?.length) issues.push(`${dev}, ${where}: ${JSON.stringify(m).slice(0, 300)}`); };
        for (const n of [1, 2]) {
          await page.goto(BASE + `/dashboard/student/quizzes/${Q}`, { waitUntil: "load" });
          await page.locator("button.w-full.min-h-12").first().click();
          await page.getByText("QX_first").click();
          await page.locator('nav button:visible').filter({ hasText: "2" }).first().click();
          await page.locator("textarea").first().fill("QX_mine");
          await page.getByRole("button", { name: /^(submit quiz|enviar questionário)$/i }).first().click();
          if (!width) await page.getByRole("alertdialog").getByRole("button", { name: /^(submit quiz|enviar questionário)$/i }).click();
          const review = page.getByTestId("quiz-review"); await review.waitFor();
          const text = await review.innerText(), told = (await review.locator("svg.text-success, .border-success").count()) + (await review.locator(".text-destructive, .border-destructive, .border-l-destructive").count());
          if (!/QX_mine/.test(text)) issues.push(`${dev}, attempt ${n}: their own answer isn't there`);
          if (n === 1 && (told || /QX_because/.test(text) || !(await page.getByTestId("quiz-answers-later").count()))) issues.push(`${dev}: the first attempt tells: ${told} ${text}`);
          if (n === 2 && (!told || !/QX_because/.test(text) || (await page.getByTestId("quiz-answers-later").count()))) issues.push(`${dev}: the last attempt doesn't tell: ${told} ${text}`);
          if (!(await page.getByTestId("quiz-result-waiting").count())) issues.push(`${dev}: the result isn't said to wait`);
          await fits(`result ${n}`);
        }
        await page.goto(BASE + `/dashboard/student/quizzes/${Q}`, { waitUntil: "load" });
        const again = page.getByTestId("quiz-review"); await again.waitFor();
        if (!/QX_because/.test(await again.innerText()) || !/QX_mine/.test(await again.innerText())) issues.push(`${dev}: opened again: ${await again.innerText()}`);
        await fits("opened again");
        const waiting = lang === "pt" ? /aguardando correção/i : /waiting for marking/i;
        for (const path of ["/dashboard/student/transcript", `/reports/students/${u("s1")}`, "/dashboard/student/quizzes", "/dashboard/student"]) {
          await page.goto(BASE + path, { waitUntil: "load" });
          await page.getByText(waiting).first().waitFor({ timeout: 9000 }).catch(() => issues.push(`${dev}, ${path}: not said to wait`));
          await fits(path);
        }
        c.__problems.length = 0; await c.close();
        const t = await open("tA", { dev, width, lang });
        const fitsT = async (where) => { const m = await measure(t.page); if (m.off.length) issues.push(`${dev}, ${where}: ${JSON.stringify(m.off).slice(0, 300)}`); };
        await t.page.goto(BASE + "/dashboard/teacher/gradebook", { waitUntil: "load" });
        await t.page.getByRole("main").getByRole("combobox").first().click();
        await t.page.getByRole("option", { name: /Biology/ }).click();
        await t.page.getByText(waiting).first().waitFor({ timeout: 9000 }).catch(() => issues.push(`${dev}, gradebook: not said to wait`));
        await fitsT("gradebook");
        // The teacher is told when the answers are shown: on both kinds of quiz.
        for (const [title, words] of [["QX_two_tries", /after their last attempt|depois da última tentativa/i], ["QX_no_limit", /never shown|nunca veem/i]]) {
          await t.page.goto(BASE + "/dashboard/teacher/quiz-builder", { waitUntil: "load" });
          await t.page.getByRole("button", { name: new RegExp(title) }).first().click();
          const hint = t.page.getByTestId("quiz-answers-hint").first(); await hint.waitFor();
          if (!words.test(await hint.innerText())) issues.push(`${dev}, ${title}: ${await hint.innerText()}`);
          await fitsT(`the settings of ${title}`);
        }
        t.c.__problems.length = 0; await t.c.close();
      }
    } finally { wipe(); }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("marking: a video students must watch to the end is only saved with its length: filled in from YouTube, typed for Drive; one from before is flagged and can still be saved; lessons and assignments, on a phone and a computer", async () => {
    const issues = [], DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view", YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const [mod, old, item, film] = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-0000000c1b7${n}`);
    const wipe = () => sql(`delete from course_modules where id = '${mod}'; delete from course_lessons where course_id = '${u("cA")}' and title like 'QX_len%'; delete from assignments where title like 'QX_len%'`);
    wipe();
    sql(`insert into course_modules (id, course_id, title, position, is_published) values ('${mod}', '${u("cA")}', 'QX_lengths', 0, true);
         insert into course_lessons (id, course_id, module_id, title, is_published, video_url, require_video_watch) values ('${old}', '${u("cA")}', '${mod}', 'QX_len_old', true, '${DRIVE}', true);
         insert into course_module_items (id, course_id, module_id, item_type, lesson_id, position, is_sequential) values ('${item}', '${u("cA")}', '${mod}', 'lesson', '${old}', 0, false);
         insert into assignments (id, course_id, title, is_published, assignment_type, video_url, require_full_watch) values ('${film}', '${u("cA")}', 'QX_len_film', true, 'video', '${DRIVE}', true)`);
    const secs = (table, title) => one(`select coalesce(video_duration_seconds::float8::text, 'none') from ${table} where title = '${title}'`);
    try {
      for (const [dev, width, lang] of [["Pixel 5", 360, "pt"], ["Desktop", 0, "en"]]) {
        const { c, page } = await open("tA", { dev, width, lang });
        // YouTube's player, answering "listening" with a length as the real one does.
        await c.route(/youtube(-nocookie)?\.com\/embed/, (r) => r.fulfill({ contentType: "text/html", body: `<script>addEventListener("message", (e) => e.source.postMessage(JSON.stringify({ event: "infoDelivery", info: { currentTime: 0, duration: 212, playerState: 5 } }), "*"))</script>` }));
        const fits = async (where) => { const m = await measure(page); if (m.off.length) issues.push(`${dev}, ${where}: ${JSON.stringify(m.off).slice(0, 300)}`); };
        const pick = lang === "pt" ? { need: /Informe a duração/, flag: /Sem duração do vídeo/, save: /^(salvar|criar|guardar)/i } : { need: /Enter (how long|the video length)/, flag: /No video length/, save: /^(save|create)/i };
        const both = [
          { table: "course_lessons", go: `/dashboard/teacher/courses/${u("cA")}?tab=modules`, old: "QX_len_old", url: "#lesson-video", len: "#lesson-video-length", title: "#lesson-title",
            row: (t) => page.getByTestId("module-item").filter({ hasText: t }), start: () => page.getByRole("button", { name: /^(add lesson|adicionar lição)$/i }).first().click(), must: (d) => d.locator("label", { hasText: /whole video|assistido inteiro/i }).getByRole("switch").click() },
          { table: "assignments", go: "/dashboard/teacher/assignments", old: "QX_len_film", url: "#video_url", len: "#video_duration", title: "#title",
            row: (t) => page.getByRole("heading", { name: t }).locator("xpath=ancestor::div[contains(@class,'justify-between')][1]"),
            start: async () => { await page.getByRole("button", { name: /(new|create|add) assignment|(nova|criar) tarefa/i }).first().click(); await page.getByRole("dialog").getByRole("button", { name: /video|vídeo/i }).first().click(); }, must: async (d) => { const w = d.getByRole("switch").first(); if ((await w.getAttribute("aria-checked")) !== "true") await w.click(); } },
        ];
        for (const k of both) {
          const where = `${k.table}`, title = `QX_len_${dev.replace(/\W/g, "")}_${k.table}`;
          await page.goto(BASE + k.go, { waitUntil: "load" });
          if (k.table === "assignments") {
            await page.getByRole("main").getByRole("combobox").first().click();
            await page.getByRole("option", { name: /Biology/ }).first().click();
          }
          // The one from before: flagged in the list and in its form, and saved as it is.
          const row = k.row(k.old).first(); await row.waitFor();
          if (!pick.flag.test(await row.innerText())) issues.push(`${dev}, ${where}: the old one isn't flagged: ${await row.innerText()}`);
          await fits(`${where} list`);
          await row.getByRole("button", { name: /edit|editar/i }).first().click();
          const form = page.getByRole("dialog"); await form.locator(k.url).waitFor();
          if (!(await form.getByTestId("video-length-missing").count())) issues.push(`${dev}, ${where}: the form doesn't say the length is missing`);
          await fits(`${where} form`);
          await form.getByRole("button", { name: pick.save }).last().click();
          await form.waitFor({ state: "detached" }).catch(() => issues.push(`${dev}, ${where}: the old one can't be saved as it was`));
          await page.keyboard.press("Escape").catch(() => {});
          // A new one: Drive can't tell its length.
          await k.start();
          const d = page.getByRole("dialog"); await d.locator(k.title).fill(title);
          await d.locator(k.url).fill(DRIVE); await k.must(d);
          await d.getByRole("button", { name: pick.save }).last().click();
          await page.locator("[data-sonner-toast]").filter({ hasText: pick.need }).first().waitFor({ timeout: 6000 }).catch(() => issues.push(`${dev}, ${where}: not told that the length is needed`));
          if (secs(k.table, title) !== "") issues.push(`${dev}, ${where}: saved without a length`);
          await d.locator(k.len).fill("9:09");
          // Another link: YouTube says how long it is.
          await d.locator(k.url).fill(YT);
          await page.waitForFunction((sel) => document.querySelector(sel)?.value === "3:32", k.len, { timeout: 9000 }).catch(async () => issues.push(`${dev}, ${where}: not filled in from YouTube: "${await d.locator(k.len).inputValue()}"`));
          await fits(`${where} new`);
          await d.getByRole("button", { name: pick.save }).last().click();
          await d.waitFor({ state: "detached" }).catch(() => issues.push(`${dev}, ${where}: not saved with a length`));
          if (secs(k.table, title) !== "212") issues.push(`${dev}, ${where}: stored ${secs(k.table, title)}`);
        }
        c.__problems.length = 0; await c.close();
      }
    } finally { wipe(); }
    expect(issues.length === 0, issues.join("\n     "));
  });
}
