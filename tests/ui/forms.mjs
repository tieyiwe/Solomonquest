// What is typed, chosen or emptied in a form is what is saved, and what is
// shown is what is saved: fill in, save, read the database, open again.
// `UI_FILTER="forms:" pnpm test:ui`.
import path from "node:path";

export async function formsJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const fcheck = async (name, fn) => {
    setWorld("multi");
    await check(`forms: ${name}`, fn);
    setWorld("core");
  };
  const open = async (who, p, dev = "Desktop", lang = "en") => {
    const c = await newContext(dev, { lang });
    await signInScript(c, who);
    const page = await newPage(c);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1500);
    return { c, page };
  };
  const one = (q) => sql(q).trim();
  const until = async (page, q, want) => {
    let got = one(q);
    for (let i = 0; i < 40 && got !== want; i++) { await page.waitForTimeout(150); got = one(q); }
    return got;
  };

  await fcheck("a program: its code, level and description, emptied while editing, are saved as empty", async () => {
    const id = "00000000-0000-4000-b000-00000000f0a1";
    sql(`delete from programs where id = '${id}'; insert into programs (id, school_id, name, code, level, description, is_active) values ('${id}', '${u("sA")}', 'QX_form_program', 'QXF', 'Level 9', 'Old words', true)`);
    try {
      const { c, page } = await open("own", "/dashboard/admin/programs");
      const edit = page.locator("button:visible").and(page.getByRole("button", { name: /edit.*QX_form_program/i })).first();
      await edit.click();
      const F = ["#adminprograms-program-code", "#adminprograms-level", "#adminprograms-description"];
      await page.locator(F[0]).waitFor();
      for (const f of F) await page.locator(f).fill("");
      await page.getByRole("button", { name: /save changes/i }).click();
      const got = await until(page, `select coalesce(code,'') || '|' || coalesce(level,'') || '|' || coalesce(description,'') from programs where id = '${id}'`, "||");
      expect(got === "||", `after emptying them, the program still has "${got}"`);
      await page.locator("[role=dialog]").waitFor({ state: "detached" });
      await settle(page, 800);
      await edit.click();
      await page.locator(F[0]).waitFor();
      for (const f of F) expect((await page.locator(f).inputValue()) === "", `opened again, ${f} shows "${await page.locator(f).inputValue()}"`);
      await c.close();
    } finally {
      sql(`delete from programs where id = '${id}'`);
    }
  });

  await fcheck("an assignment: its description, instructions and attached file, emptied while editing, are saved as empty", async () => {
    const id = "00000000-0000-4000-b000-00000000f0a2";
    sql(`delete from assignments where id = '${id}'; insert into assignments (id, course_id, title, description, instructions, file_url, is_published, points_possible, due_date) values ('${id}', '${u("cA2")}', 'QX_form_assignment', 'Old description', 'Old instructions', 'https://files.test/old.pdf', true, 10, now() + interval '9 days')`);
    try {
      const { c, page } = await open("tA", "/dashboard/teacher/assignments");
      const editIt = async () => {
        await page.getByText("QX_form_assignment").first().waitFor({ timeout: 15000 });
        await page.locator("div").filter({ hasText: "QX_form_assignment" }).filter({ has: page.getByRole("button", { name: "Edit", exact: true }) }).last().getByRole("button", { name: "Edit", exact: true }).click();
        await page.locator("#instructions").waitFor();
      };
      await editIt();
      expect((await page.locator("#title").inputValue()) === "QX_form_assignment", "another assignment was opened");
      for (const f of ["#description", "#instructions", "#file_url"]) await page.locator(f).fill("");
      await page.locator("[role=dialog] button[type=submit], [role=dialog] button:has-text('Save')").last().click();
      const got = await until(page, `select coalesce(description,'') || '|' || coalesce(instructions,'') || '|' || coalesce(file_url,'') from assignments where id = '${id}'`, "||");
      expect(got === "||", `after emptying them, the assignment still has "${got}"`);
      await c.close();
    } finally {
      sql(`delete from assignments where id = '${id}'`);
    }
  });

  await fcheck("a new assignment on the course page: an empty points box means no maximum, not zero; a wrong number is refused", async () => {
    const got = (title) => one(`select coalesce(points_possible::text, 'none') from assignments where title = '${title}'`);
    try {
      const { c, page } = await open("tA", `/dashboard/teacher/courses/${u("cA2")}?tab=assignments`);
      const make = async (title, points) => {
        await page.getByRole("button", { name: /(create|new|add) assignment/i }).first().click();
        const box = page.getByRole("dialog");
        await box.locator('input[name="title"]').fill(title);
        await box.locator('input[name="pointsPossible"]').fill(points);
        await box.locator('button[type="submit"]').click();
        return box;
      };
      const wrong = await make("QX_points_wrong", "10001");
      await wrong.getByText("Points must be a whole number from 0 to 10,000.").waitFor({ timeout: 5000 });
      expect(got("QX_points_wrong") === "", "10,001 points were saved");
      await page.keyboard.press("Escape");
      await wrong.waitFor({ state: "detached" });
      await make("QX_points_empty", "");
      for (let i = 0; i < 40 && got("QX_points_empty") === ""; i++) await page.waitForTimeout(150);
      expect(got("QX_points_empty") === "none", `with the box empty the assignment is out of "${got("QX_points_empty")}"`);
      const card = page.locator("div").filter({ has: page.getByRole("heading", { name: "QX_points_empty" }) }).last();
      await card.waitFor();
      expect(!/\b0 (pts|points)/i.test(await card.locator("xpath=..").innerText()), "the list says it is worth 0 points");
      await c.close();
    } finally {
      sql("delete from assignments where title like 'QX_points_%'");
    }
  });

  await fcheck("a teacher's bio on the course page is saved (it said \"Bio updated\" and kept nothing), and is there after a reload", async () => {
    const before = one(`select coalesce(bio, '') from profiles where id = '${u("tA")}'`);
    try {
      const { c, page } = await open("tA", `/dashboard/teacher/courses/${u("cA2")}`);
      const card = page.locator("div").filter({ has: page.getByText(/bio/i) }).filter({ has: page.getByRole("button", { name: "Edit", exact: true }) }).last();
      const edit = async () => { await card.getByRole("button", { name: "Edit", exact: true }).last().click(); await page.getByRole("textbox", { name: /bio/i }).waitFor(); };
      await edit();
      await page.getByRole("textbox", { name: /bio/i }).fill("QX I teach history");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const got = await until(page, `select coalesce(bio, '') from profiles where id = '${u("tA")}'`, "QX I teach history");
      expect(got === "QX I teach history", `the database holds "${got}"`);
      await page.reload({ waitUntil: "load" });
      await settle(page, 1500);
      expect((await page.getByText("QX I teach history").count()) === 1, "after a reload the bio isn't shown");
      await edit();
      expect((await page.getByRole("textbox", { name: /bio/i }).inputValue()) === "QX I teach history", "opened again, the box is empty");
      await c.close();
    } finally {
      sql(`update profiles set bio = ${before ? `'${before.replace(/'/g, "''")}'` : "null"} where id = '${u("tA")}'`);
    }
  });

  await fcheck("grades on the course page: moving through the score boxes with Tab changes no grade (a late submission lost its penalty again each time), and an emptied box shows the grade that counts", async () => {
    const A = u("a_cA2"), S = one(`select id from submissions where assignment_id = '${A}' order by id limit 1`);
    // Several students handed this in: look at this one's row, not the first.
    const whose = one(`select p.first_name || ' ' || p.last_name from submissions s join profiles p on p.id = s.student_id where s.id = '${S}'`);
    const keep = one(`select grade || '|' || coalesce(raw_grade::text, 'null') || '|' || submitted_late || '|' || late_penalty_percent || '|' || minutes_late from submissions where id = '${S}'`).split("|");
    const rule = one(`select late_penalty_per_day || '|' || due_date from assignments where id = '${A}'`).split("|");
    const when = one(`select submitted_at::text from submissions where id = '${S}'`);
    // An extension would waive the penalty.
    const ext = one(`select extended_due_at::text from assignment_extensions where assignment_id = '${A}' limit 1`);
    sql(`update assignment_extensions set extended_due_at = now() - interval '5 days' where assignment_id = '${A}';
      update assignments set late_penalty_per_day = 10, due_date = now() - interval '5 days' where id = '${A}';
      update submissions set raw_grade = 80, grade = 72, late_penalty_percent = 10, submitted_late = true, minutes_late = 600, submitted_at = now() - interval '5 days' + interval '10 hours' where id = '${S}'`);
    try {
      const { c, page } = await open("tA", `/dashboard/teacher/courses/${u("cA2")}?tab=assignments`);
      const saves = [];
      page.on("request", (r) => { if (r.method() === "PATCH" && /\/submissions\/.*\/grade/.test(r.url())) saves.push(r.postData()); });
      await page.getByRole("button", { name: /submissions/i }).first().click();
      const box = page.locator("tr").filter({ hasText: whose }).locator("input[type=number]").first();
      await box.waitFor({ timeout: 15000 });
      const shown = await box.inputValue();
      await box.focus();
      await page.keyboard.press("Tab");
      await settle(page, 1200);
      expect(saves.length === 0, `tabbing through sent ${saves.length} grade(s): ${saves[0]}; the grade is now ${one(`select grade from submissions where id = '${S}'`)}`);
      expect(shown === "80", `the box shows ${shown}, not the score the teacher gave (80, before the late penalty)`);
      await box.fill("");
      await page.keyboard.press("Tab");
      await page.waitForTimeout(300);
      expect((await box.inputValue()) === "80", `emptied, the box shows "${await box.inputValue()}" while the grade is still there`);
      await c.close();
    } finally {
      if (ext) sql(`update assignment_extensions set extended_due_at = '${ext}' where assignment_id = '${A}'`);
      sql(`update submissions set grade = ${keep[0]}, raw_grade = ${keep[1]}, submitted_late = ${keep[2]}, late_penalty_percent = ${keep[3]}, minutes_late = ${keep[4]}, submitted_at = '${when}' where id = '${S}'; update assignments set late_penalty_per_day = ${rule[0]}, due_date = '${rule[1]}' where id = '${A}'`);
    }
  });

  await fcheck("a person's roles (school): a refused change is said in the window, and the list keeps the real role", async () => {
    const { c, page } = await open("own", "/dashboard/admin/users");
    await c.route("**/api/users/*/roles", (r) => r.request().method() === "PUT" ? r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Not this one", code: "owner_role" }) }) : r.fallback());
    await page.locator("[data-testid^=roles-edit-]:visible").first().click();
    const dialog = page.getByTestId("roles-dialog");
    await dialog.getByTestId("roles-check-staff").click();
    await dialog.getByTestId("roles-review-go").click();
    await dialog.getByTestId("roles-confirm").click();
    await dialog.getByTestId("roles-refused").waitFor({ timeout: 8000 });
    expect(!(await page.getByText(/saved/i).count()), "it said it was saved");
    await c.close();
  });

  await fcheck("a person's role (platform): a cancelled change gives the drop-down its real role back; staff and parents aren't shown as super admins", async () => {
    const { c, page } = await open("superP", "/super_admin?section=users");
    await page.getByRole("searchbox").or(page.locator("main input[type=text], main input:not([type])")).first().fill("x.test");
    const row = (role) => page.locator("tr").filter({ has: page.locator("td span", { hasText: new RegExp(`^${role}$`, "i") }) }).filter({ has: page.locator("select") }).first();
    await row("Teacher").waitFor({ timeout: 15000 });
    const box = row("Teacher").locator("select");
    await box.selectOption("student");
    await page.getByRole("dialog").getByRole("button", { name: /cancel/i }).click();
    expect((await box.inputValue()) === "teacher", `cancelled, a teacher's drop-down shows "${await box.inputValue()}"`);
    let checked = 0;
    for (const role of ["Staff", "Parent"]) {
      if (!(await row(role).count())) continue;
      checked++;
      const v = await row(role).locator("select").inputValue();
      expect(v === role.toLowerCase(), `a ${role} is shown as "${v}"`);
    }
    expect(checked > 0, "no staff member or parent in the list: nothing proved");
    await c.close();
  });

  await fcheck("a reminder: linked to a course, then to none again: \"None\" is shown as chosen", async () => {
    const { c, page } = await open("own", "/dashboard/admin/reminders");
    const box = page.locator("#adminreminders-link-to-course");
    await box.waitFor({ timeout: 15000 });
    await box.click();
    await page.getByRole("option", { name: "QX_A_course1" }).click();
    expect(/QX_A_course1/.test(await box.innerText()), "the course wasn't chosen");
    await box.click();
    await page.getByRole("option", { name: /^none$/i }).click();
    expect(/^none$/i.test((await box.innerText()).trim()), `after choosing None the box shows "${(await box.innerText()).trim()}"`);
    await c.close();
  });

  await fcheck("the application form builder: several options of several words can be typed; saving again after a failure adds no question twice; a drop-down without options is refused", async () => {
    const A = u("sA");
    const had = one(`select count(*) from application_form_fields where school_id = '${A}'`);
    const { c, page } = await open("own", "/dashboard/admin/settings?tab=form");
    try {
      const add = async (label, type) => {
        await page.locator("#add-field-type").selectOption(type);
        await page.getByRole("button", { name: /add field/i }).click();
        await page.locator('[id^="adminsettings-field-label-"]').last().fill(label);
      };
      const save = async () => { await page.getByRole("button", { name: /save form/i }).click(); await settle(page, 1500); };
      await add("QX first", "text");
      await add("QX city", "dropdown");
      const options = page.locator('[id^="adminsettings-options-one-per-line-"]').last();
      await options.fill("");
      await save();
      expect(one(`select count(*) from application_form_fields where school_id = '${A}' and label like 'QX %'`) === "0", "a drop-down question without any option was saved");
      await options.click();
      await page.keyboard.type("New York\nLos Angeles ");
      expect((await options.inputValue()) === "New York\nLos Angeles ", `typing "New York", Enter, "Los Angeles" gave ${JSON.stringify(await options.inputValue())}`);
      // The second question fails once: the first is saved already.
      let n = 0;
      await c.route("**/application-form/fields", (r) => (r.request().method() === "POST" && ++n === 2 ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX"}' }) : r.fallback()));
      await save();
      await save();
      const rows = one(`select string_agg(label || ':' || coalesce(options::text, ''), ' ; ' order by sort_order) from application_form_fields where school_id = '${A}' and label like 'QX %'`);
      expect(/^QX first:[^;]*; QX city:\["New York", ?"Los Angeles"\]$/.test(rows), `saved: ${rows}`);
      await page.reload({ waitUntil: "load" });
      await settle(page, 1500);
      expect((await page.locator('[id^="adminsettings-options-one-per-line-"]').last().inputValue()) === "New York\nLos Angeles", "after a reload the options are different");
    } finally {
      sql(`delete from application_form_fields where school_id = '${A}' and label like 'QX %'`);
    }
    // A school without questions starts from a few suggested ones: Save keeps those too.
    if (had === "0") sql(`delete from application_form_fields where school_id = '${A}'`);
    else expect(one(`select count(*) from application_form_fields where school_id = '${A}'`) === had, "the school's other questions changed");
    await c.close();
  });

  await fcheck("a program's own application fee: left empty it is refused, not saved as free", async () => {
    const { c, page } = await open("own", "/dashboard/admin/admissions/settings");
    const sent = [];
    page.on("request", (r) => { if (r.method() === "PUT" && /\/admissions\/programs\//.test(r.url())) sent.push(r.postData()); });
    const tab = page.getByRole("tab", { name: /program/i });
    if (await tab.count()) await tab.first().click();
    const own = page.getByRole("radio", { name: /own amount/i });
    await own.waitFor({ timeout: 15000 });
    await own.click();
    await page.getByRole("spinbutton", { name: /fee/i }).last().fill("");
    await page.getByRole("button", { name: /save program/i }).click();
    await settle(page, 1000);
    expect(sent.length === 0, `an empty amount was sent as ${sent[0]}`);
    await c.close();
  });

  await fcheck("a quiz question: what was typed last is what stays, on a slow line too; each question's labels are its own", async () => {
    const Q = "00000000-0000-4000-b000-00000000f0b1", Q1 = "00000000-0000-4000-b000-00000000f0b2", Q2 = "00000000-0000-4000-b000-00000000f0b3";
    sql(`delete from quizzes where id = '${Q}'; insert into quizzes (id, course_id, title, is_published) values ('${Q}', '${u("cA2")}', 'QX_form_quiz', false);
      insert into quiz_questions (id, quiz_id, type, question, points, order_index) values ('${Q1}', '${Q}', 'essay', 'One', 1, 0), ('${Q2}', '${Q}', 'essay', 'Two', 1, 1)`);
    try {
      const { c, page } = await open("tA", "/dashboard/teacher/quizzes");
      // The first keys' requests take longest: they arrive last.
      let n = 0;
      await c.route("**/api/quizzes/*/questions/*", async (r) => {
        if (r.request().method() === "PUT") await new Promise((ok) => setTimeout(ok, Math.max(0, 1500 - 300 * n++)));
        await r.fallback().catch(() => {});
      });
      await page.getByRole("combobox").first().click();
      await page.getByRole("option", { name: "QX_A_course2" }).click();
      await page.getByText("QX_form_quiz").first().waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: /QX_form_quiz/ }).first().click();
      const texts = page.getByLabel(/question text|^question$/i);
      await texts.first().waitFor({ timeout: 15000 });
      await texts.first().click();
      await page.keyboard.press("End");
      await page.keyboard.type(" more", { delay: 40 });
      const got = await until(page, `select question from quiz_questions where id = '${Q1}'`, "One more");
      await page.waitForTimeout(2500);
      const end = one(`select question from quiz_questions where id = '${Q1}'`);
      expect(end === "One more", `typed "One more"; the database holds "${end}" (${got} on the way)`);
      expect((await texts.count()) === 2, `${await texts.count()} of the 2 question boxes have their own label`);
      const ids = await page.evaluate(() => { const all = [...document.querySelectorAll("[id]")].map((e) => e.id); return [...new Set(all.filter((x, i) => all.indexOf(x) !== i))]; });
      expect(ids.length === 0, `ids used twice: ${ids}`);
      await c.close();
    } finally {
      sql(`delete from quizzes where id = '${Q}'`);
    }
  });

  await fcheck("applying: a required file question can be answered (nothing was shown, so nobody could go on), and so can a question with several boxes to tick; the admin reads the answers", async () => {
    const A = u("sA");
    const wasOpen = one(`select applications_open::text from schools where id = '${A}'`) !== "false";
    sql(`delete from application_form_fields where label like 'QX %'; update schools set applications_open = true where id = '${A}';
      insert into application_form_fields (school_id, label, field_type, options, is_required, sort_order) values ('${A}', 'QX diploma', 'file', null, true, 90), ('${A}', 'QX days', 'checkbox', '["Monday, early","Friday"]'::jsonb, true, 91)`);
    try {
      const { c, page } = await open("orphan", "/alpha/apply");
      const next = page.getByTestId("apply-continue");
      await next.waitFor({ timeout: 15000 });
      await page.getByTestId("program-picker").getByRole("button", { name: /QX_A_program/ }).first().click();
      await next.click();
      await page.getByText("QX diploma").first().waitFor({ timeout: 15000 });
      const link = page.getByLabel(/QX diploma/);
      expect((await link.count()) === 1, "the required file question has nothing to fill in");
      const review = page.getByRole("button", { name: /review application/i });
      expect(await review.isDisabled(), "went on without the required answers");
      await link.fill("https://files.test/diploma.pdf");
      await page.getByRole("checkbox", { name: "Friday" }).click();
      await page.getByRole("checkbox", { name: "Monday, early" }).click();
      await page.getByRole("checkbox", { name: "Friday" }).click();
      await page.getByRole("checkbox", { name: "Friday" }).click();
      expect(await review.isEnabled(), "both answered, and Continue stays off");
      await review.click();
      await settle(page, 800);
      await page.getByRole("button", { name: /submit/i }).last().click();
      const q = `select coalesce(string_agg(replace(r.value, chr(10), '+'), ' ; ' order by f.sort_order), '') from application_form_responses r join application_form_fields f on f.id = r.field_id where f.label like 'QX %'`;
      const want = "https://files.test/diploma.pdf ; Monday, early+Friday";
      const got = await until(page, q, want);
      expect(got === want, `saved: "${got}"`);
      await c.close();
    } finally {
      sql(`delete from student_applications where applicant_id = '${u("orphan")}' and school_id = '${A}'; delete from application_form_fields where label like 'QX %'; update schools set applications_open = ${wasOpen} where id = '${A}'`);
    }
  });

  await fcheck("a long note (over 64 KB, well under the 100,000 characters allowed) is saved", async () => {
    const who = u("tA");
    const id = one(`insert into notes (school_id, owner_id, title, content, is_sticky) values ('${u("sA")}', '${who}', 'QX long note', 'short', false) returning id`).split(/\s/)[0];
    try {
      const { c, page } = await open("tA", "/dashboard/teacher/gradebook");
      await page.locator('[data-testid^="notes-button-"]:visible').first().click();
      const box = page.locator("textarea:visible").first();
      if (!(await box.count())) await page.getByText("QX long note").first().click();
      await box.waitFor({ timeout: 10000 });
      await box.fill("x".repeat(70000));
      const got = await until(page, `select length(content)::text from notes where id = '${id}'`, "70000");
      expect(got === "70000", `the note that was kept has ${got} characters of 70000`);
      for (const b of await page.locator('[id^="notes-"] button, .rounded-lg.border button').all()) expect((await b.getAttribute("aria-label")) || (await b.getAttribute("title")) || (await b.innerText()).trim(), "a button of the note has no name");
      await c.close();
    } finally {
      sql(`delete from notes where id = '${id}'`);
    }
  });

  await fcheck("a school resource: added by the admin, shows under the student's bell, and a tap opens it on their Resources page (phone)", async () => {
    sql(`delete from school_resources where title like 'QX %'; delete from notifications where type = 'resource_published'`);
    try {
      const a = await open("own", "/dashboard/admin/resources");
      await a.page.getByRole("button", { name: /add resource/i }).first().click();
      const dlg = a.page.getByRole("dialog");
      await dlg.locator("#adminresources-title").fill("QX student handbook");
      await dlg.locator('input[type="url"]').fill("https://example.com/handbook");
      expect(/notification/i.test(await dlg.innerText()), "the form doesn't say who is told");
      await dlg.getByRole("button", { name: /add resource/i }).click();
      await dlg.waitFor({ state: "hidden", timeout: 10000 });
      await a.c.close();
      const n = await until({ waitForTimeout: (ms) => new Promise((r) => setTimeout(r, ms)) }, `select count(*) > 0 from notifications where user_id = '${u("ss")}' and type = 'resource_published'`, "t");
      expect(n === "t", "the student was not told");
      for (const [dev, lang] of [["iPhone SE", "en"], ["Desktop", "fr"]]) {
        const { c, page } = await open("ss", "/notifications", dev, lang);
        await page.getByText("QX student handbook").first().click();
        const card = page.getByTestId("resource-wanted");
        await card.waitFor({ timeout: 10000 });
        expect(new URL(page.url()).pathname === "/resources", page.url());
        expect(await card.getByRole("link").getAttribute("href") === "https://example.com/handbook", "Open doesn't lead to it");
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(wide <= 0, `the page is ${wide}px too wide`);
        await page.screenshot({ path: path.join(SHOTS, `school-resource-${dev.replace(/ /g, "")}.png`) });
        await page.goto(`${BASE}/resources?open=00000000-0000-4000-b000-0000000000ff`, { waitUntil: "load" });
        await page.getByTestId("resource-gone").waitFor({ timeout: 10000 });
        await c.close();
      }
    } finally {
      sql(`delete from school_resources where title like 'QX %'; delete from notifications where type = 'resource_published'`);
    }
  });

  for (const [dev, lang] of [["iPhone SE", "en"], ["Desktop", "fr"]]) await fcheck(`a note's background can be dark: chosen, kept, and its writing stays readable, pinned too (${dev}, ${lang})`, async () => {
    const id = one(`insert into notes (school_id, owner_id, title, content, is_sticky, color) values ('${u("sA")}', '${u("tA")}', 'QX dark note', 'QX written', false, '#fef08a') returning id`).split(/\s/)[0];
    // WCAG contrast of an element's own colour on the first solid background behind it.
    const contrast = (loc) => loc.evaluate((el) => {
      const rgb = (s) => (s.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r, g, b]) => { const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      let bg = el; while (bg && (rgb(getComputedStyle(bg).backgroundColor)[3] ?? 1) < 1) bg = bg.parentElement;
      const probe = document.createElement("canvas").getContext("2d");
      const px = (c) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = c; probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data]; };
      const [a, b] = [lum(px(getComputedStyle(el).color)), lum(px(getComputedStyle(bg).backgroundColor))].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
    try {
      const { c, page } = await open("tA", "/dashboard/teacher/gradebook", dev, lang);
      if (dev === "Desktop") await page.locator('[data-testid^="notes-button-"]:visible').first().click();
      else {
        await page.getByTestId("dock-tab").click();
        await page.locator('[data-testid^="notes-button-"]:visible').first().click();
      }
      const card = page.getByTestId("note-card").filter({ has: page.locator('input[value="QX dark note"]') }).first();
      await card.waitFor({ timeout: 10000 });
      const dots = card.getByTestId("note-colors").getByRole("button");
      expect((await dots.count()) === 12, `${await dots.count()} backgrounds offered, not 12`);
      for (let i = 0; i < 12; i++) {
        const dot = dots.nth(i);
        expect(await dot.getAttribute("aria-label"), "a background without a name");
        const b = await dot.boundingBox();
        expect(b.width >= 24 && b.height >= 24 && b.x >= 0 && b.x + b.width <= page.viewportSize().width, `background ${i} is ${JSON.stringify(b)}`);
        await dot.click();
        await settle(page, 80);
        for (const [what, el] of [["title", card.locator("input").first()], ["text", card.locator("textarea")]]) { const r = await contrast(el); expect(r >= 4.5, `${what} on background ${i}: contrast ${r.toFixed(1)}`); }
      }
      await card.screenshot({ path: path.join(SHOTS, `note-dark-${dev.replace(/ /g, "")}.png`) });
      const got = await until(page, `select color from notes where id = '${id}'`, "#4c1d95");
      expect(got === "#4c1d95", `kept: ${got}`);
      if (dev === "Desktop") {
        await card.getByRole("button", { name: /^(Épingler|Pin)/ }).click();
        const pinned = page.getByTestId("sticky-note").filter({ hasText: "QX dark note" });
        await pinned.waitFor({ timeout: 8000 });
        for (const el of [pinned.locator("span").first(), pinned.locator("textarea")]) { const r = await contrast(el); expect(r >= 4.5, `pinned: contrast ${r.toFixed(1)}`); }
        await pinned.screenshot({ path: path.join(SHOTS, "note-dark-pinned.png") });
      }
      await c.close();
    } finally {
      sql(`delete from notes where id = '${id}'`);
    }
  });

  await fcheck("a note pinned while its colour is still being saved stays pinned; quick colour changes end on the last one, on the screen and in the database", async () => {
    const id = one(`insert into notes (school_id, owner_id, title, content, is_sticky, color) values ('${u("sA")}', '${u("tA")}', 'QX quick note', 'QX written', false, '#fef08a') returning id`).split(/\s/)[0];
    try {
      const { c, page } = await open("tA", "/dashboard/teacher/gradebook", "Desktop", "en");
      // A slow line: the first save reaches the server at once but its answer comes late;
      // then, the first of two colours is held up on its way there.
      // (Delayed in the page: Playwright can't hold back a keepalive request.)
      await page.evaluate((noteId) => {
        const real = window.fetch, wait = () => new Promise((r) => setTimeout(r, 1200));
        window.qx = { mode: "late answer", held: 0 };
        window.fetch = async (...a) => {
          const first = String(a[0]?.url ?? a[0]).includes(`/api/notes/${noteId}`) && window.qx.held++ === 0;
          if (first && window.qx.mode === "late sending") await wait();
          const res = await real(...a);
          if (first && window.qx.mode === "late answer") await wait();
          return res;
        };
      }, id);
      await page.locator('[data-testid^="notes-button-"]:visible').first().click();
      const card = page.getByTestId("note-card").filter({ has: page.locator('input[value="QX quick note"]') }).first();
      const dots = card.getByTestId("note-colors").getByRole("button");
      await dots.nth(8).click();
      await settle(page, 150);
      await card.getByRole("button", { name: /^Pin to/ }).click();
      const pinned = page.getByTestId("sticky-note").filter({ hasText: "QX quick note" });
      await pinned.waitFor({ timeout: 8000 });
      await page.waitForTimeout(2200);
      expect(await pinned.isVisible(), "the pinned note went away when the colour's answer came");
      expect((await until(page, `select is_sticky from notes where id = '${id}'`, "t")) === "t", "the pin was not kept");
      await page.evaluate(() => { window.qx = { mode: "late sending", held: 0 }; });
      await dots.nth(9).click();
      await settle(page, 100);
      await dots.nth(11).click();
      await page.waitForTimeout(2400);
      const kept = one(`select color from notes where id = '${id}'`);
      expect(kept === "#4c1d95", `the last colour chosen is #4c1d95, kept: ${kept}`);
      await c.close();
    } finally {
      sql(`delete from notes where id = '${id}'`);
    }
  });

  await fcheck("questions from a bank: those ticked under one tag are added too after looking at another tag (the button counted them, only the ones on show were added)", async () => {
    const id = (n) => `00000000-0000-4000-b000-00000000f0c${n}`;
    sql(`delete from quizzes where id = '${id(1)}'; delete from question_banks where id = '${id(2)}';
      insert into quizzes (id, course_id, title, is_published) values ('${id(1)}', '${u("cA2")}', 'QX_bank_quiz', false);
      insert into question_banks (id, school_id, course_id, name) values ('${id(2)}', '${u("sA")}', '${u("cA2")}', 'AA_form_bank');
      insert into question_bank_questions (id, bank_id, type, question, points, tags) values ('${id(3)}', '${id(2)}', 'essay', 'QX bank one', 1, '{alpha}'), ('${id(4)}', '${id(2)}', 'essay', 'QX bank two', 1, '{beta}')`);
    try {
      const { c, page } = await open("tA", "/dashboard/teacher/quizzes");
      await page.getByRole("combobox").first().click();
      await page.getByRole("option", { name: "QX_A_course2" }).click();
      await page.getByRole("button", { name: /QX_bank_quiz/ }).first().click();
      await page.getByTestId("quiz-bank-tools").getByRole("button", { name: /from bank/i }).first().click();
      const dialog = page.getByRole("dialog");
      const pick = async (box, name) => { await dialog.getByRole("combobox", { name: box }).click(); await page.getByRole("option", { name }).click(); };
      await pick(/bank/i, /AA_form_bank/);
      await pick(/tag/i, "alpha");
      await dialog.getByText("QX bank one").click();
      await pick(/tag/i, "beta");
      await dialog.getByText("QX bank two").click();
      const add = dialog.getByRole("button", { name: /^add .*question/i });
      expect(/2/.test(await add.innerText()), `the button says "${await add.innerText()}"`);
      await add.click();
      const got = await until(page, `select count(*)::text from quiz_questions where quiz_id = '${id(1)}'`, "2");
      expect(got === "2", `two ticked, ${got} added`);
      await c.close();
    } finally {
      sql(`delete from quizzes where id = '${id(1)}'; delete from question_banks where id = '${id(2)}'`);
    }
  });
}
