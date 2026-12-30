// Making and editing a course, every box and drop-down for real (pages/admin/AdminCourses.tsx). `UI_FILTER="course form:" pnpm test:ui`.
import path from "node:path";

export async function courseFormJourneys(env) {
  const { expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const check = async (name, fn) => { setWorld("multi"); await env.check(name, async () => { await env.ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") }); await fn(); }); setWorld("core"); };
  const Y = new Date().getFullYear() + 1;
  const row = (title) => { const r = sql(`select row_to_json(c)::text from courses c where title = '${title}' order by created_at desc limit 1`).trim(); return r ? JSON.parse(r) : null; };
  const reset = () => sql(`delete from courses where title like 'QXF %'; delete from terms where name like 'QXF %'; insert into terms (school_id, name, start_date, end_date, status) values ('${u("sA")}', 'QXF Quarter 1', '${Y}-02-01', '${Y}-04-30', 'upcoming')`);
  const open = async (dev, lang, fn) => {
    const c = await newContext(dev, { lang });
    try {
      await signInScript(c, "own");
      const page = await newPage(c);
      await page.goto(`${BASE}/dashboard/admin/courses`, { waitUntil: "load" });
      await settle(page, 1200);
      await fn(page, c);
      c.__problems.length = 0;
    } catch (e) {
      const p = c.pages()[0];
      await p?.screenshot({ path: path.join(SHOTS, "course-form-stuck.png") }).catch(() => {});
      throw e;
    } finally { await c.close(); }
  };
  const pick = async (page, id, name) => {
    await page.locator(`#${id}`).click({ timeout: 8000 });
    await page.getByRole("option", { name }).first().click({ timeout: 8000 });
    await page.getByRole("listbox").waitFor({ state: "detached", timeout: 5000 });
  };
  const shown = (page, id) => page.locator(`#${id}`).innerText().then((x) => x.trim());
  const start = async (page) => { await page.locator("main button").filter({ has: page.locator("svg.lucide-plus") }).first().click(); await page.getByTestId("course-kind").waitFor({ timeout: 8000 }); };
  const save = async (page) => {
    const answer = page.waitForResponse((r) => /\/api\/courses(\/[^/]+)?$/.test(new URL(r.url()).pathname) && ["POST", "PATCH"].includes(r.request().method()), { timeout: 12000 });
    await page.getByRole("dialog").locator("button").last().evaluate(() => {});
    await page.getByRole("dialog").locator("[class*=justify-end] button, footer button").last().click();
    const r = await answer;
    expect(r.ok(), `saving answered ${r.status()}: ${await r.text()}`);
    await page.getByTestId("course-kind").waitFor({ state: "detached", timeout: 10000 });
  };
  const edit = async (page, title) => {
    await page.reload({ waitUntil: "load" });
    await settle(page, 1200);
    await page.locator(`main button[aria-label*="${title}"]`).filter({ has: page.locator("svg.lucide-pencil") }).first().click();
    await page.getByTestId("course-kind").waitFor({ timeout: 8000 });
  };
  const same = (label, got, want) => { for (const [k, v] of Object.entries(want)) expect(String(got?.[k] ?? "") === String(v ?? ""), `${label}: ${k} is "${got?.[k] ?? ""}", not "${v ?? ""}"`); };

  for (const [dev, lang] of [["iPhone SE", "en"], ["Desktop", "fr"]]) {
    await check(`course form: everything chosen is saved, and shown again when the course is opened (${dev}, ${lang})`, async () => {
      reset();
      await open(dev, lang, async (page) => {
        await start(page);
        await page.getByTestId("course-kind-program").click();
        await pick(page, "admincourses-program", /QX_A_program/);
        await page.locator("#admincourses-course-title").fill("QXF One");
        await page.locator("#admincourses-description").fill("QXF about");
        await page.locator("#admincourses-course-code").fill("QXF101");
        await page.locator("#admincourses-semester-term").click();
        await page.getByRole("option", { name: new RegExp(String(Y)) }).first().click();
        await pick(page, "admincourses-assign-teacher", /ta@x\.test/i);
        await pick(page, "admincourses-scheduling-term", /QXF Quarter 1/);
        await page.locator("#admincourses-attendance-weight-in-final-gra").fill("15");
        for (const i of [0, 1]) await page.getByRole("dialog").getByRole("switch").nth(i).click();
        await page.locator("#admincourses-class-date").fill(`${Y}-02-03`);
        await page.locator("#admincourses-start-time").fill("09:30");
        await page.locator("#admincourses-end-time").fill("11:00");
        await page.screenshot({ path: path.join(SHOTS, `course-form-${dev.replace(/ /g, "")}-${lang}.png`) });
        await save(page);
        const want = { description: "QXF about", code: "QXF101", term_start_date: `${Y}-01-15`, term_end_date: `${Y}-05-15`, teacher_id: u("tA"), attendance_weight_percent: 15, is_live: true, is_published: true, class_date: `${Y}-02-03`, class_start_time: "09:30", class_end_time: "11:00", program_id: u("progA") };
        same("created", row("QXF One"), want);
        expect(new RegExp(String(Y)).test(row("QXF One").term) && row("QXF One").term_id, "the semester or the scheduling term wasn't saved");
        await edit(page, "QXF One");
        for (let i = 0; i < 40 && !(/QX_A_program/.test(await shown(page, "admincourses-program")) && /ta@x\.test/i.test(await shown(page, "admincourses-assign-teacher")) && /QXF Quarter 1/.test(await shown(page, "admincourses-scheduling-term"))); i++) await settle(page, 250);
        expect(/QX_A_program/.test(await shown(page, "admincourses-program")) && new RegExp(String(Y)).test(await shown(page, "admincourses-semester-term")) && /ta@x\.test/i.test(await shown(page, "admincourses-assign-teacher")) && /QXF Quarter 1/.test(await shown(page, "admincourses-scheduling-term")), "opened again, a drop-down doesn't show what was chosen");
        for (const [id, v] of [["class-date", `${Y}-02-03`], ["start-time", "09:30"], ["end-time", "11:00"], ["course-code", "QXF101"]]) { const got = await page.locator(`#admincourses-${id}`).inputValue(); expect(got === v, `opened again, ${id} shows "${got}", not "${v}"`); }
        await save(page); // saved again without touching anything
        same("saved again untouched", row("QXF One"), want);
      });
    });
  }

  await check("course form: a second course straight after the first starts empty, and the same semester can be chosen again", async () => {
    reset();
    await open("Desktop", "en", async (page) => {
      for (const [n, sem] of [["QXF One", true], ["QXF Two", false], ["QXF Three", true]]) {
        await start(page);
        const first = await shown(page, "admincourses-semester-term");
        expect(!/\d{4}/.test(first), `${n}: a new form already shows "${first}"`);
        await page.getByTestId("course-kind-standalone").click();
        await page.locator("#admincourses-course-title").fill(n);
        if (sem) await pick(page, "admincourses-semester-term", new RegExp(`Spring ${Y}`));
        await save(page);
        same(n, row(n), { term: sem ? `Spring ${Y}` : null, term_start_date: sem ? `${Y}-01-15` : null });
        await settle(page, 400);
      }
      // Closed half way by mistake: what was typed is still there, and the list and the form agree.
      await start(page);
      await page.locator("#admincourses-course-title").fill("QXF Four");
      await page.getByTestId("course-kind-standalone").click();
      await pick(page, "admincourses-semester-term", new RegExp(`Fall ${Y}`));
      await page.keyboard.press("Escape");
      await page.getByTestId("course-kind").waitFor({ state: "detached" });
      await start(page);
      expect(new RegExp(`Fall ${Y}`).test(await shown(page, "admincourses-semester-term")), "the semester chosen before closing is gone");
      await save(page);
      same("closed and opened again", row("QXF Four"), { term: `Fall ${Y}`, term_start_date: `${Y}-08-25` });
    });
  });

  await check("course form: what is taken off an existing course goes: teacher, scheduling term, semester, code, description, class time", async () => {
    reset();
    sql(`insert into courses (school_id, title, code, description, term, term_start_date, term_end_date, term_id, teacher_id, is_live, class_date, class_start_time, class_end_time)
      select '${u("sA")}', 'QXF Full', 'QXF9', 'old words', 'Spring ${Y}', '${Y}-01-15', '${Y}-05-15', id, '${u("tA")}', true, '${Y}-02-03', '09:30', '11:00' from terms where name = 'QXF Quarter 1'`);
    await open("Desktop", "en", async (page) => {
      await edit(page, "QXF Full");
      await pick(page, "admincourses-assign-teacher", /no teacher/i);
      await pick(page, "admincourses-scheduling-term", /not scheduled/i);
      await pick(page, "admincourses-semester-term", /no semester/i);
      for (const id of ["course-code", "description", "class-date", "start-time", "end-time"]) await page.locator(`#admincourses-${id}`).fill("");
      await save(page);
      same("cleared", row("QXF Full"), { code: null, description: null, term: null, term_start_date: null, term_end_date: null, term_id: null, teacher_id: null, class_date: null, class_start_time: null, class_end_time: null });
    });
  });

  await check("course form: a term of one's own with its dates; an end before the start is refused in words, and nothing typed is lost", async () => {
    reset();
    await open("iPhone 13", "en", async (page) => {
      await start(page);
      await page.getByTestId("course-kind-standalone").click();
      await page.locator("#admincourses-course-title").fill("QXF Own");
      await pick(page, "admincourses-semester-term", /custom/i);
      await page.locator("#admincourses-custom-term").fill("Trimester 1");
      await page.locator("#admincourses-start-date").fill(`${Y}-05-01`);
      await page.locator("#admincourses-end-date").fill(`${Y}-03-01`);
      await page.getByRole("dialog").locator("[class*=justify-end] button").last().click();
      await page.getByText(/end.*before.*start|start.*before.*end/i).first().waitFor({ timeout: 6000 });
      expect(!row("QXF Own") && (await page.locator("#admincourses-custom-term").inputValue()) === "Trimester 1", "saved anyway, or the words are gone");
      await page.locator("#admincourses-end-date").fill(`${Y}-08-01`);
      await save(page);
      same("own term", row("QXF Own"), { term: "Trimester 1", term_start_date: `${Y}-05-01`, term_end_date: `${Y}-08-01` });
      await edit(page, "QXF Own");
      expect((await page.locator("#admincourses-custom-term").inputValue()) === "Trimester 1", "opened again, the own term isn't there");
    });
  });

  await check("course form: on a slow connection the lists that arrive late lose nothing: shown once there, and saving before that changes nothing", async () => {
    reset();
    sql(`insert into courses (school_id, title, term, term_start_date, term_end_date, term_id, teacher_id, program_id) select '${u("sA")}', 'QXF Slow', 'Spring ${Y}', '${Y}-01-15', '${Y}-05-15', id, '${u("tA")}', '${u("progA")}' from terms where name = 'QXF Quarter 1'`);
    const want = { term: `Spring ${Y}`, term_id: row("QXF Slow").term_id, teacher_id: u("tA"), program_id: u("progA") };
    await open("iPhone SE", "en", async (page) => {
      await page.route(/\/api\/(users|terms|programs)(\?|$)/, async (r) => { await new Promise((x) => setTimeout(x, 6000)); await r.fallback().catch(() => {}); });
      await edit(page, "QXF Slow");
      const early = await shown(page, "admincourses-assign-teacher");
      expect(early !== "", "while the teachers load the box is blank, as if none was chosen");
      await save(page);
      same("saved before the lists arrived", row("QXF Slow"), want);
      await edit(page, "QXF Slow");
      let all = [];
      for (let i = 0; i < 40; i++) {
        all = await Promise.all(["assign-teacher", "scheduling-term", "program"].map((x) => shown(page, `admincourses-${x}`)));
        if (/ta@x\.test/i.test(all[0]) && /QXF Quarter 1/.test(all[1]) && /QX_A_program/.test(all[2])) break;
        await settle(page, 500);
      }
      expect(/ta@x\.test/i.test(all[0]) && /QXF Quarter 1/.test(all[1]) && /QX_A_program/.test(all[2]), "the late lists don't show what was chosen: " + all.join(" | "));
      await save(page);
      same("saved after", row("QXF Slow"), want);
    });
  });

  // Schools looked for "add a class" on the Terms page: it says where that is done, and the link leads there.
  for (const [dev, lang, who] of [["iPhone SE", "en", "own"], ["iPhone SE", "pt", "own"], ["Desktop", "fr", "own"], ["iPhone SE", "es", "own"], ["iPhone SE", "sw", "own"], ["iPhone SE", "en", "ps"], ["iPhone SE", "fr", "ps"]]) {
    await check(`course form: the Terms page says a class is put in a term on the course form (${who === "own" ? "admin" : "staff"}, ${dev}, ${lang})`, async () => {
      reset();
      sql(`insert into courses (school_id, title) values ('${u("sA")}', 'QXF Link')`);
      // Staff of Beta (and a parent in Alpha), working in Beta.
      if (who === "ps") { await env.ctx.call("POST", "/me/active-school", "ps", { schoolId: u("sB") }); sql(`update terms set school_id = '${u("sB")}' where name = 'QXF Quarter 1'`); }
      const c = await newContext(dev, { lang });
      try {
        await signInScript(c, who);
        const page = await newPage(c);
        await page.goto(`${BASE}/dashboard/admin/terms`, { waitUntil: "load" });
        const notes = page.getByTestId("terms-course-note");
        const field = { en: "Scheduling Term", pt: "Período de programação", fr: "Période de planification", es: "Periodo de programación", sw: "Muhula wa ratiba" }[lang];
        const whole = async (label) => {
          const note = notes.last();
          await note.waitFor({ timeout: 10000 });
          await settle(page, 500);
          const text = await note.innerText();
          expect(text.includes(field) && !/\{\{|admin\.|nav\./.test(text), `${label}: ${text}`);
          const b = await note.boundingBox(), w = page.viewportSize().width;
          expect(b.x >= 0 && b.x + b.width <= w + 0.5 && (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${label}: it runs over the edge`);
          return note;
        };
        const note = await whole("the page");
        await page.screenshot({ path: path.join(SHOTS, `terms-note-${who}-${lang}.png`) });
        expect((await note.getByRole("link").count()) === (who === "own" ? 1 : 0), "the link to Courses is for admins, who can open it");
        await page.locator("main button").filter({ has: page.locator("svg.lucide-plus") }).first().click();
        await page.locator("#adminterms-name").waitFor();
        await whole("a new term");
        await page.screenshot({ path: path.join(SHOTS, `terms-note-form-${who}-${lang}.png`) });
        await page.keyboard.press("Escape");
        await page.locator("#adminterms-name").waitFor({ state: "detached" });
        await page.locator("main tr", { hasText: "QXF Quarter 1" }).locator("button").first().click();
        await page.getByRole("dialog").waitFor();
        const inList = await whole("the term's classes");
        if (who === "own") {
          await inList.getByRole("link").click();
          await page.waitForURL(/\/dashboard\/admin\/courses/);
          await settle(page, 1200);
          await edit(page, "QXF Link");
          await pick(page, "admincourses-scheduling-term", /QXF Quarter 1/);
          await save(page);
          expect(row("QXF Link").term_id === sql("select id from terms where name = 'QXF Quarter 1'").trim(), "the class isn't in the term");
          await page.goto(`${BASE}/dashboard/admin/terms`, { waitUntil: "load" });
          await page.locator("main tr", { hasText: "QXF Quarter 1" }).locator("button").first().click();
          await page.getByRole("dialog").getByText("QXF Link").waitFor({ timeout: 8000 });
        }
        c.__problems.length = 0;
      } finally { await c.close(); }
    });
  }
}
