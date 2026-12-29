// Work and lists on the pages (tests/ui/run.mjs runs these;
// `UI_FILTER="classwork:" pnpm test:ui`). The API side:
// tests/realstack/suites/classwork.
export async function classworkJourneys(env) {
  const { check, expect, u, sql, BASE, newContext, newPage, signInScript, settle } = env;
  const one = (q) => sql(q).trim();
  const open = async (who, dev = "Desktop") => {
    const c = await newContext(dev);
    await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(9000);
    return { c, page };
  };

  /** Two draft modules at the end of course cA (every check has a fresh seed). */
  const modules = () => {
    const [mA, mB] = ["a", "b"].map((n) => `00000000-0000-4000-8000-0000000c1a6${n}`);
    sql(`insert into course_modules (id, course_id, title, position, is_published) values ('${mA}', '${u("cA")}', 'QXone', 50, false), ('${mB}', '${u("cA")}', 'QXtwo', 51, false) on conflict do nothing`);
  };

  await check("classwork: a list that can't be read says so with Try again, never \"nothing here\": people, students, assignments, submissions, resources, quizzes, reminders, analytics, balances, notes, the bell, chat, question banks, the platform console", async () => {
    const issues = [];
    modules();
    const look = async (who, label, p, blocked, steps) => {
      const { c, page } = await open(who);
      let down = true;
      await page.route((x) => blocked.test(x.pathname), (r) => (down && r.request().method() === "GET" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }) : r.fallback()));
      try {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 1200);
        if (steps) await steps(page);
        const said = page.locator("[data-testid=load-failed]:visible");
        await said.first().waitFor({ timeout: 9000 }).catch(() => {});
        if (!(await said.count())) { issues.push(`${label}: "${(await page.evaluate(() => (document.querySelector("[role=dialog]") ?? document.querySelector("main") ?? document.body).innerText)).replace(/\s+/g, " ").slice(0, 200)}"`); return; }
        down = false;
        await said.first().getByRole("button").click();
        await said.first().waitFor({ state: "detached", timeout: 9000 }).catch(() => {});
        if (await said.count()) issues.push(`${label}: Try again doesn't load it`);
      } catch (e) { issues.push(`${label}: ${e.message.split("\n").slice(0, 12).join(" ")}`); } finally { c.__problems.length = 0; await c.close(); }
    };
    const tab = (name) => (page) => page.getByRole("tab", { name }).first().click();
    const course = `/dashboard/teacher/courses/${u("cA")}`;
    await look("adminA", "the people list", "/dashboard/admin/users", /^\/api\/users$/);
    await look("tA", "a course's students", course, /\/courses\/[^/]+\/students$/, tab(/students/i));
    await look("tA", "a course's assignments", course, /\/courses\/[^/]+\/assignments$/, tab(/assignments/i));
    await look("tA", "a course's resources", course, /\/courses\/[^/]+\/resources$/, tab(/resources/i));
    await look("tA", "a course's quizzes", course, /^\/api\/quizzes$/, tab(/quizzes/i));
    await look("tA", "an assignment's submissions", `/dashboard/teacher/assignments?assignment=${u("essay")}`, /\/assignments\/[^/]+\/submissions$/);
    await look("tA", "the teacher's reminders", "/dashboard/teacher/reminders", /^\/api\/reminders$/);
    await look("tA", "the teacher's analytics", "/dashboard/teacher/analytics", /\/analytics\/teacher$/);
    await look("adminA", "the admin's reminders", "/dashboard/admin/reminders", /^\/api\/reminders$/);
    await look("adminA", "the school's resources", "/dashboard/admin/resources", /^\/api\/school-resources$/);
    await look("adminA", "the school's analytics", "/dashboard/admin/analytics", /\/analytics\/admin$/);
    await look("adminA", "the teachers' ranking", "/dashboard/admin/analytics", /\/teacher-activity$/);
    await look("adminA", "the activity log", "/dashboard/admin/analytics", /\/activity-log$/);
    await look("adminA", "the students' balances", "/dashboard/admin/accounting?tab=students", /\/accounting\/balances$/);
    await look("s1", "the profile page", "/dashboard/student/profile", /^\/api\/courses\/my$/);
    await look("s1", "chat's search for a person", "/chat", /^\/api\/users\/search$/, async (page) => { await page.getByRole("button", { name: /new message/i }).filter({ visible: true }).first().click(); });
    await look("s1", "chat", "/chat", /\/chat\/channels$/);
    await look("tA", "the bell", "/dashboard/teacher", /^\/api\/notifications$/, (page) => page.locator('[data-testid="bell-button"], button[aria-label*="otif"]').filter({ visible: true }).first().click());
    await look("adminA", "the digests sent", "/dashboard/admin/parent-digest", /\/parent-digest\/runs$/);
    await look("adminA", "what a module can hold", `/dashboard/admin/courses/${u("cA")}/modules`, /\/courses\/[^/]+\/assignments$/, (page) => page.getByRole("button", { name: /add assignment \/ quiz/i }).first().click());
    await look("adminA", "the search", "/dashboard/admin", /^\/api\/search$/, async (page) => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent("sq-open-search", { detail: { query: "zzqx" } })));
    });
    for (const [section, blocked] of [["schools", /super-admin\/schools$/], ["school-requests", /\/school-requests$/], ["deletion-requests", /deletion-requests$/], ["subscriptions", /super-admin\/subscriptions$/], ["archive", /super-admin\/archive$/], ["audit-log", /super-admin\/audit-log$/]])
      await look("superP", `the console's ${section}`, `/super_admin?section=${section}`, blocked);
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("classwork: an emptied number box is never saved as 0: a question's points, the certificate pass mark; a locked assignment says what comes first", async () => {
    const issues = [];
    const [cwMod, cwLes, cwI1, cwI2] = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-0000000c1a5${n}`);
    sql(`insert into course_modules (id, course_id, title, position, is_published) values ('${cwMod}', '${u("cA")}', 'QX_unit', 0, true);
         insert into course_lessons (id, course_id, module_id, title, is_published) values ('${cwLes}', '${u("cA")}', '${cwMod}', 'QX_first_lesson', true);
         insert into course_module_items (id, course_id, module_id, item_type, lesson_id, position, is_sequential) values ('${cwI1}', '${u("cA")}', '${cwMod}', 'lesson', '${cwLes}', 0, false);
         insert into course_module_items (id, course_id, module_id, item_type, assignment_id, position, is_sequential) values ('${cwI2}', '${u("cA")}', '${cwMod}', 'assignment', '${u("essay")}', 1, true)`);
    const s = await open("s1");
    await s.page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await settle(s.page, 1200);
    const label = s.page.getByTestId("locked-label").first();
    await label.waitFor({ timeout: 9000 }).catch(() => {});
    if (!(await label.count()) || !/QX_first_lesson/.test(await label.innerText())) issues.push("the locked assignment doesn't say which lesson comes first");
    s.c.__problems.length = 0;
    await s.c.close();
    sql(`delete from course_modules where id = '${cwMod}'`);

    const points = () => one(`select points from quiz_questions where id = '${u("uq1")}'`);
    const t = await open("tA");
    await t.page.goto(BASE + "/dashboard/teacher/quiz-builder", { waitUntil: "load" });
    await t.page.getByRole("button", { name: /QX_timed_quiz/ }).first().click();
    const box = t.page.locator(`[id="question-points-${u("uq1")}"]`);
    const was = await box.inputValue();
    await box.fill("");
    await settle(t.page, 1200);
    if (points() !== was) issues.push(`points emptied for a moment: ${was} became ${points()}`);
    await box.fill("7");
    await settle(t.page, 1200);
    if (points() !== "7") issues.push(`7 typed, ${points()} saved`);
    await box.fill("");
    await t.page.keyboard.press("Tab");
    if ((await box.inputValue()) !== "7") issues.push(`left empty, the box shows "${await box.inputValue()}" while 7 is stored`);
    await t.c.close();

    const a = await open("adminA");
    await a.page.goto(BASE + "/dashboard/admin/certificates", { waitUntil: "load" });
    await settle(a.page, 1200);
    if (!(await a.page.locator("#cert-pass").isVisible().catch(() => false))) await a.page.getByRole("tab", { name: /settings|design/i }).first().click();
    await a.page.locator("#cert-pass").fill("");
    if ((await a.page.locator("#cert-pass").inputValue()) !== "") issues.push("the pass mark can't be emptied: it turns into 0");
    await a.page.getByRole("button", { name: /^save/i }).first().click();
    await settle(a.page, 1200);
    if (one("select count(*) from certificate_settings where pass_percent = 0") !== "0") issues.push("an empty pass mark was saved as 0: everybody passes");
    a.c.__problems.length = 0;
    await a.c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("classwork: the assistant's question names the course, the time and the whole text before anything is sent; a module order that wasn't saved doesn't stay on screen", async () => {
    const issues = [];
    modules();
    const t = await open("tA");
    let asked = null;
    await t.page.route((x) => x.pathname === "/api/agent/chat", (r) => { asked = r.request().postDataJSON(); return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ type: "tool_use", message: "", tool: { name: asked.message, courseTitle: "QX_course", input: asked.message === "create_reminder" ? { message: "QX bring it", target_role: "student", send_at: "2099-01-05T12:00:00Z" } : { title: "QX trip", content: "QX the whole text" } } }) }); });
    await t.page.goto(BASE + "/dashboard/teacher", { waitUntil: "load" });
    await settle(t.page, 1200);
    await t.page.locator("button[aria-expanded]").filter({ hasText: /Sol/ }).filter({ visible: true }).first().click();
    const panel = t.page.locator('[data-dock-panel="assistant"]');
    for (const [what, words] of [["create_reminder", [/QX_course/, /2099/, /QX bring it/, /students/]], ["create_announcement", [/QX_course/, /QX the whole text/]]]) {
      await panel.getByRole("textbox").fill(what);
      await panel.getByRole("textbox").press("Enter");
      await panel.getByRole("button", { name: "Confirm" }).waitFor({ timeout: 9000 });
      const text = await panel.innerText();
      for (const w of words) if (!w.test(text)) issues.push(`${what}: the question doesn't say ${w}`);
    }
    if (!asked?.timeZone) issues.push("the assistant isn't told the time zone");
    t.c.__problems.length = 0;
    await t.c.close();

    const a = await open("adminA");
    await a.page.route((x) => /\/modules\/order$/.test(x.pathname), (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }));
    await a.page.goto(BASE + `/dashboard/admin/courses/${u("cA")}/modules`, { waitUntil: "load" });
    const cards = a.page.getByTestId("module-card");
    await cards.filter({ hasText: "QXtwo" }).waitFor();
    await cards.filter({ hasText: "QXtwo" }).getByRole("button", { name: "Move module up" }).click();
    await settle(a.page, 1500);
    const order = (await cards.allInnerTexts()).join(" ");
    if (order.indexOf("QXone") > order.indexOf("QXtwo")) issues.push("the refused order is still shown");
    a.c.__problems.length = 0;
    await a.c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("classwork: a lesson whose video was watched can still be completed with the button when saving it by itself failed", async () => {
    const [mod, les, item] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-0000000c1a7${n}`);
    sql(`insert into course_modules (id, course_id, title, position, is_published) values ('${mod}', '${u("cA")}', 'QX_unit', 0, true);
         insert into course_lessons (id, course_id, module_id, title, is_published, video_url, require_video_watch) values ('${les}', '${u("cA")}', '${mod}', 'QX_video_lesson', true, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view', true);
         insert into course_module_items (id, course_id, module_id, item_type, lesson_id, position, is_sequential) values ('${item}', '${u("cA")}', '${mod}', 'lesson', '${les}', 0, false)`);
    const { c, page } = await open("s1");
    let down = true;
    await page.route((x) => /\/lessons\/[^/]+\/complete$/.test(x.pathname), (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }) : r.fallback()));
    await page.clock.install();
    await page.goto(BASE + `/dashboard/student/courses/${u("cA")}?tab=modules`, { waitUntil: "load" });
    await page.getByRole("button", { name: /QX_video_lesson/ }).first().click();
    await page.getByTestId("drive-confirm-button").waitFor();
    await page.clock.runFor(125_000);
    await page.getByTestId("drive-confirm-button").click();
    await settle(page, 1200);
    down = false;
    await page.getByRole("button", { name: "Mark complete" }).click();
    await settle(page, 1200);
    const done = one(`select count(*) from lesson_completions where lesson_id = '${les}'`);
    c.__problems.length = 0;
    await c.close();
    expect(done === "1", "the button is refused: the lesson can't be completed any more");
  });

  await check("classwork: changing an extension's reason keeps its date and the waived late penalty; \"stop sharing\" a note that was refused leaves the person on the list and says so", async () => {
    const issues = [];
    sql(`insert into assignment_extensions (assignment_id, student_id, extended_due_at, waive_penalty, reason) values ('${u("essay")}', '${u("s1")}', '2099-03-04T10:30:00Z', true, 'QX ill')
         on conflict (assignment_id, student_id) do update set extended_due_at = excluded.extended_due_at, waive_penalty = true, reason = excluded.reason`);
    const ext = () => one(`select extended_due_at at time zone 'UTC' || '/' || waive_penalty || '/' || reason from assignment_extensions where assignment_id = '${u("essay")}' and student_id = '${u("s1")}'`);
    const before = ext();
    const t = await open("tA");
    await t.page.goto(BASE + `/dashboard/teacher/assignments?assignment=${u("essay")}`, { waitUntil: "load" });
    const panel = t.page.getByTestId("extensions-panel");
    await panel.getByRole("button", { name: "Edit" }).first().click();
    await panel.getByLabel(/reason/i).fill("QX still ill");
    await panel.getByRole("button", { name: /save|give|grant/i }).last().click();
    await settle(t.page, 1200);
    if (ext() !== before.replace("QX ill", "QX still ill")) issues.push(`the extension was ${before} and is now ${ext()}`);
    await t.c.close();

    const note = one(`insert into notes (school_id, owner_id, title, content, is_sticky) values ('${u("sA")}', '${u("tA")}', 'QX shared note', 'x', false) returning id`).split(/\s/)[0];
    sql(`insert into note_shares (note_id, user_id, permission) values ('${note}', '${u("adminA")}', 'view')`);
    const n = await open("tA");
    await n.page.route((x) => /\/api\/notes\/[^/]+\/share\/[^/]+$/.test(x.pathname), (r) => (r.request().method() === "DELETE" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }) : r.fallback()));
    await n.page.goto(BASE + "/dashboard/teacher/gradebook", { waitUntil: "load" });
    await n.page.locator('[data-testid^="notes-button-"]:visible').first().click();
    await n.page.getByTitle("Share", { exact: true }).first().click();
    const dialog = n.page.getByRole("dialog").last();
    const stop = dialog.getByRole("button", { name: /stop sharing|unshare|remove/i });
    await stop.first().click();
    const said = await n.page.getByText("Couldn't stop sharing the note. Try again.").first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    if ((await stop.count()) !== 1) issues.push("sharing goes on, but the person is gone from the list");
    if (!said) issues.push("nothing says the sharing didn't stop");
    n.c.__problems.length = 0;
    await n.c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });
}
