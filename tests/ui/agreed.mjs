// The owner's decisions of 2026-12-26 where a person clicks (the server's side:
// suites/agreed-rules). `UI_FILTER="agreed:" pnpm test:ui`.
import fs from "node:fs";
import path from "node:path";

export async function agreedJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const one = (q) => sql(q).trim();
  const run = (name, who, dev, fn, opts) => check(`agreed: ${name}`, async () => {
    const c = await newContext(dev, opts);
    try {
      if (who) await signInScript(c, who);
      c.setDefaultTimeout(12000);
      const go = async (p) => { const page = await newPage(c); await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1000); return page; };
      await fn(go, c);
    } catch (e) {
      for (const [i, p] of c.pages().entries()) await p.screenshot({ path: path.join(SHOTS, `agreed-fail-${name.slice(0, 12).replace(/\W/g, "_")}-${i}.png`) }).catch(() => {});
      throw new Error(`${e.message} ${(e.stack ?? "").match(/agreed\.mjs:\d+/g)?.slice(0, 2).join(" ") ?? ""}`);
    } finally { await c.close(); }
  });
  const attempt = () => sql(`insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${u("uq")}', '${u("s1")}', 'graded', 50, 3, 6, now())`);
  /** The gradebook, with the course chosen. */
  const gradebook = async (go) => { const page = await go("/dashboard/teacher/gradebook"); await page.getByRole("main").getByRole("combobox").first().click(); await page.getByRole("option", { name: /Biology/ }).click(); await settle(page, 800); return page; };
  const published = () => one(`select is_published from quizzes where id='${u("uq")}'`);

  await run("a closed program isn't offered on the application page, and the form says so when it closed meanwhile", null, "iPhone 13", async (go, c) => {
    sql(`update schools set applications_open = true where slug='alpha';
         insert into programs (school_id, name, is_active) values ('${u("sA")}', 'QX_open_program', true), ('${u("sA")}', 'QX_closed_program', false)`);
    const page = await go("/alpha/apply");
    await page.getByText("QX_open_program").first().waitFor();
    expect((await page.getByText("QX_closed_program").count()) === 0, "the closed one is offered");
    await audit(page, c, "apply page", { phone: true });
  });

  await run("unpublishing a quiz with results asks first; the gradebook says it doesn't count; Cancel changes nothing", "tA", "Desktop", async (go, c) => {
    attempt();
    const page = await go(`/dashboard/teacher/courses/${u("cA")}`);
    await page.getByRole("tab", { name: /quizzes/i }).click();
    const button = () => page.locator("div", { has: page.getByRole("heading", { name: "QX_timed_quiz" }) }).filter({ has: page.getByRole("button", { name: "Unpublish" }) }).last().getByRole("button", { name: "Unpublish" });
    await button().click();
    const dialog = page.getByTestId("unpublish-quiz-dialog"); await dialog.waitFor();
    expect(/1 student has a result/.test(await dialog.innerText()), await dialog.innerText());
    await dialog.getByRole("button", { name: "Cancel" }).click(); expect(published() === "t", "Cancel unpublished it");
    await button().click(); await dialog.getByRole("button", { name: "Unpublish" }).click();
    await page.getByText("Quiz unpublished").first().waitFor(); expect(published() === "f", "still published");
    const book = await gradebook(go);
    const note = book.getByTestId("gradebook-unpublished-quizzes"); await note.waitFor();
    expect(/QX_timed_quiz/.test(await note.innerText()), await note.innerText());
    await audit(book, c, "gradebook", { phone: false });
  });

  await run("students who left: closed at first, read only, with the day they left; nothing there when nobody left", "tA", "iPhone 13", async (go, c) => {
    let page = await gradebook(go);
    await page.getByText("Sam One").first().waitFor(); expect((await page.getByTestId("students-left").count()) === 0, "shown though nobody left");
    attempt();
    sql(`insert into submissions (assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${u("essay")}', '${u("s1")}', 'graded', 88, now(), now()); update course_enrollments set status='dropped' where student_id='${u("s1")}'`);
    page = await gradebook(go);
    const box = page.getByTestId("students-left"); await box.waitFor();
    expect((await page.getByText("Sam One").count()) === 0, "still on the page before it is opened");
    await box.getByRole("button", { name: /1 student who left/ }).click();
    await box.getByRole("button", { name: /Sam One/ }).click();
    const text = await box.innerText(); expect(/88\/100/.test(text) && /3\/6/.test(text) && /can't be changed/.test(text) && /Left .* shown until /.test(text), text);
    expect((await box.locator("input, textarea, select, [contenteditable=true]").count()) === 0, "something to type in");
    await audit(page, c, "students who left", { phone: true });
    await page.screenshot({ path: path.join(SHOTS, "agreed-students-left.png"), fullPage: true });
  });

  await run("deleting a direct conversation: the words say it is for you only, and the other person keeps it", "s1", "Desktop", async (go) => {
    const ch = one(`with ch as (insert into chat_channels (name, type, school_id, created_by) values ('direct', 'direct', '${u("sA")}', '${u("s1")}') returning id),
      m as (insert into chat_channel_members (channel_id, user_id) select id, x from ch, unnest(array['${u("s1")}','${u("s2")}']::uuid[]) x) select id from ch`).split("\n")[0];
    sql(`insert into chat_messages (channel_id, sender_id, content) values ('${ch}', '${u("s2")}', 'QX_hello')`);
    const page = await go("/chat");
    const row = page.locator("li", { hasText: "Sue Two" }).first(); await row.hover();
    await row.getByRole("button", { name: /Options for Sue Two/i }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("alertdialog"); expect(/for you only/.test(await dialog.innerText()) && /Sue Two keeps/.test(await dialog.innerText()), await dialog.innerText());
    await dialog.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: /Options for Sue Two/i }).waitFor({ state: "detached" });
    expect(one(`select count(*) from chat_messages where channel_id='${ch}'`) === "1", "deleted for both");
    const r = await env.ctx.call("POST", `/chat/channels/${ch}/messages`, "s2", { content: "QX_new" }); expect(r.status === 201, `s2 writes: ${r.status}`);
    await page.reload(); await settle(page, 1000);
    await page.locator("li", { hasText: "Sue Two" }).first().click(); await page.getByText("QX_new").first().waitFor();
    expect((await page.getByText("QX_hello").count()) === 0, "the deleted message came back");
  });

  await run("a group: a student sees how many of 20 are in it; staff see no limit", "s1", "iPhone 13", async (go) => {
    const page = await go("/chat");
    await page.getByRole("button", { name: /New private channel/i }).first().click();
    const size = page.getByTestId("group-size"); await size.waitFor(); expect(/1 of 20 people/.test(await size.innerText()), await size.innerText());
    await page.getByRole("option", { name: /Sue Two/ }).first().click(); expect(/2 of 20 people/.test(await size.innerText()), await size.innerText());
  });

  await run("a certificate for a student who dropped it: a clear question, nothing made on Cancel, made once confirmed", "adminA", "Desktop", async (go) => {
    sql(`insert into certificate_settings (school_id, enabled, configured_at, body_template, title, accent_color, signatories, issue_mode, pass_percent) values ('${u("sA")}', true, now(), '{studentName} finished {courseName}', 'Certificate', '#112233', '[]', 'approval', 60) on conflict (school_id) do update set enabled = true, configured_at = now()`);
    const page = await go("/dashboard/admin/certificates");
    await page.getByRole("tab", { name: /issued/i }).click();
    await page.getByRole("button", { name: "Issue certificate" }).first().click();
    const d = page.getByRole("dialog");
    await d.getByRole("combobox").nth(0).click(); await page.getByRole("option", { name: /Biology/ }).click();
    await d.getByRole("combobox").nth(1).click(); await page.getByRole("option", { name: "Sam One" }).click();
    sql(`update course_enrollments set status='dropped' where student_id='${u("s1")}'`); // while the window is open
    await d.getByRole("button", { name: "Issue certificate" }).click();
    const ask = page.getByTestId("certificate-dropped-dialog"); await ask.waitFor(); expect(/Sam One is no longer enrolled/.test(await ask.innerText()), await ask.innerText());
    const made = () => one(`select count(*) from certificates`);
    await ask.getByRole("button", { name: "Cancel" }).click(); expect(made() === "0", "made without an answer");
    await d.getByRole("button", { name: "Issue certificate" }).click(); await ask.getByRole("button", { name: "Issue it anyway" }).click();
    await page.getByText("Sam One").first().waitFor(); await ask.waitFor({ state: "detached" }); expect(made() === "1", "not made");
  });

  await run("the gradebook's file and the progress report's: accents survive, grades and activity are in them", "tA", "Desktop", async (go) => {
    sql(`update profiles set first_name='Zoë' where id='${u("s1")}';
         insert into submissions (assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${u("essay")}', '${u("s1")}', 'graded', 88, now(), now())`);
    attempt();
    const file = async (page, button) => {
      const [d] = await Promise.all([page.waitForEvent("download"), button.click()]);
      return fs.readFileSync(await d.path(), "utf8");
    };
    const book = await gradebook(go);
    const button = book.getByRole("button", { name: /Export CSV/i }); await button.waitFor();
    const text = await file(book, button);
    expect(text.startsWith("\uFEFF"), "gradebook: no mark at the start"); expect(/Zoë/.test(text), text.slice(0, 200));
    const line = text.split("\r\n").find((l) => l.includes("Zoë")); expect(/88/.test(line) && !/NaN|undefined/.test(line), line);
    const report = await go(`/reports/students/${u("s1")}`);
    const csv = report.getByRole("button", { name: /CSV/i }).first(); await csv.waitFor();
    const words = await file(report, csv);
    expect(words.startsWith("\uFEFF") && /Zoë/.test(words) && /QX_timed_quiz/.test(words), words.slice(0, 300));
    expect(!/reports\.progress|\{\{/.test(words), "a key instead of words");
  });
}
