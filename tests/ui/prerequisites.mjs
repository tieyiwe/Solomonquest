// Prerequisites on the real pages: ticking and choosing one on a program and a course, and the
// school's "let them in" (components/admin/PrerequisiteFields.tsx, AdminAdmissions, SchoolEnroll). `UI_FILTER="prerequisite:" pnpm test:ui`.
import path from "node:path";

export async function prerequisiteJourneys(env) {
  const { expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const one = (q) => sql(q).trim();
  const check = async (name, fn) => { setWorld("multi"); await env.check(name, async () => { await env.ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") }); try { await fn(); } finally { clean(); } }); setWorld("core"); };
  const clean = () => sql(`delete from student_applications where enroll_course_id in (select id from courses where title like 'QXP %'); update courses set prerequisite_course_id=null where title like 'QXP %'; delete from course_enrollments where course_id in (select id from courses where title like 'QXP %'); delete from courses where title like 'QXP %'; update programs set prerequisite_program_id=null, prerequisite_approval=true; delete from programs where name like 'QXP %'`);
  const visit = async (dev, lang, who, url, fn) => {
    const c = await newContext(dev, { lang });
    try {
      if (who) await signInScript(c, who);
      const page = await newPage(c);
      await page.goto(`${BASE}${url}`, { waitUntil: "load" });
      await settle(page, 1200);
      await fn(page);
      c.__problems.length = 0;
    } catch (e) {
      await c.pages()[0]?.screenshot({ path: path.join(SHOTS, "prerequisite-stuck.png") }).catch(() => {});
      throw e;
    } finally { await c.close(); }
  };
  const pick = async (page, name) => { await page.getByTestId("prerequisite-pick").click({ timeout: 8000 }); await page.getByRole("option", { name }).first().click({ timeout: 8000 }); await page.getByRole("listbox").waitFor({ state: "detached", timeout: 5000 }); };
  const saveBtn = (page) => page.getByRole("dialog").locator("[class*=justify-end] button").last();
  const saved = async (page, re, methods) => { const a = page.waitForResponse((r) => re.test(new URL(r.url()).pathname) && methods.includes(r.request().method()), { timeout: 12000 }); await saveBtn(page).click(); const r = await a; expect(r.ok(), `saving answered ${r.status()}: ${await r.text()}`); await page.getByTestId("prerequisite-fields").waitFor({ state: "detached", timeout: 10000 }); };
  const fits = async (page) => { const w = await page.evaluate(() => { const d = document.querySelector('[role="dialog"]') ?? document.documentElement; return [d.scrollWidth, d.clientWidth, document.documentElement.scrollWidth, innerWidth]; }); expect(w[0] <= w[1] + 1 && w[2] <= w[3] + 1, "sideways: " + w.join()); };

  for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"]]) {
    await check(`prerequisite: tick, choose, save, open again, and untick, on a program (${dev}, ${lang})`, async () => {
      clean();
      sql(`insert into programs (school_id, name, is_active, start_date, end_date) values ('${u("sA")}', 'QXP Base', true, '2027-01-01', '2027-06-01'), ('${u("sA")}', 'QXP Next', true, '2027-07-01', '2027-12-01')`);
      const row = () => one(`select coalesce(b.name,'-') || '/' || p.prerequisite_approval from programs p left join programs b on b.id = p.prerequisite_program_id where p.name='QXP Next'`);
      await visit(dev, lang, "own", "/dashboard/admin/programs", async (page) => {
        const edit = async () => { await page.reload({ waitUntil: "load" }); await settle(page, 1200); await page.locator('main button[aria-label*="QXP Next"]').filter({ has: page.locator("svg.lucide-pencil") }).first().click(); await page.getByTestId("prerequisite-fields").waitFor({ timeout: 8000 }); };
        await edit();
        expect((await page.getByTestId("prerequisite-pick").count()) === 0, "nothing is asked before the box is ticked");
        await page.getByTestId("prerequisite-on").click();
        await saveBtn(page).click(); // nothing chosen yet
        await settle(page, 400);
        expect(row() === "-/true" && (await page.getByTestId("prerequisite-fields").count()) === 1, "saved without a choice");
        await page.getByTestId("prerequisite-pick").click();
        const names = await page.getByRole("option").allInnerTexts();
        expect(names.includes("QXP Base") && !names.includes("QXP Next"), "the list: " + names.join());
        await page.getByRole("option", { name: "QXP Base" }).click();
        await page.getByTestId("prerequisite-approval").click();
        await page.getByTestId("prerequisite-fields").scrollIntoViewIfNeeded();
        await fits(page);
        await page.screenshot({ path: path.join(SHOTS, `prerequisite-form-${dev.replace(/ /g, "")}-${lang}.png`) });
        await saved(page, /\/api\/programs\/[^/]+$/, ["PATCH"]);
        expect(row() === "QXP Base/false", "stored: " + row());
        await edit();
        expect(/QXP Base/.test(await page.getByTestId("prerequisite-pick").innerText()) && (await page.getByTestId("prerequisite-approval").getAttribute("aria-checked")) === "false", "opened again it shows something else");
        await page.getByTestId("prerequisite-on").click();
        await saved(page, /\/api\/programs\/[^/]+$/, ["PATCH"]);
        expect(row().startsWith("-/"), "unticked but still there: " + row());
      });
    });
  }

  await check("prerequisite: a new course with one; the public page says so; asking waits; the admin lets them in", async () => {
    clean();
    sql(`insert into courses (school_id, title, is_published) values ('${u("sA")}', 'QXP Intro', true); update schools set applications_open=true where id='${u("sA")}'`);
    await visit("Desktop", "en", "own", "/dashboard/admin/courses", async (page) => {
      await page.locator("main button").filter({ has: page.locator("svg.lucide-plus") }).first().click();
      await page.getByTestId("course-kind-program").click();
      expect((await page.getByTestId("prerequisite-fields").count()) === 0 && (await page.getByTestId("course-prerequisite-in-program").count()) === 1, "a course in a program follows the program");
      await page.getByTestId("course-kind-standalone").click();
      await page.locator("#admincourses-course-title").fill("QXP Advanced");
      await page.getByTestId("prerequisite-on").click();
      await pick(page, /QXP Intro/);
      await page.getByRole("dialog").getByRole("switch").last().click();
      await saved(page, /\/api\/courses$/, ["POST"]);
    });
    const id = one("select id from courses where title='QXP Advanced'");
    expect(one(`select b.title || '/' || c.prerequisite_approval || '/' || c.is_published from courses c join courses b on b.id=c.prerequisite_course_id where c.id='${id}'`) === "QXP Intro/true/true", "stored");
    const slug = one(`select slug from schools where id='${u("sA")}'`);
    const student = one(`select m.user_id from school_memberships m join profiles p on p.id=m.user_id where m.school_id='${u("sA")}' and m.role='student' and p.school_id='${u("sA")}' order by p.email limit 1`);
    const alias = [...env.ctx.A.toU.entries()].find(([, v]) => v === student)?.[0];
    await visit("iPhone SE", "en", alias, `/${slug}/enroll/${id}`, async (page) => {
      await page.getByText("QXP Intro").first().waitFor({ timeout: 8000 });
      await page.screenshot({ path: path.join(SHOTS, "prerequisite-enroll.png") });
      await page.getByTestId("enroll-submit").click();
      await page.getByTestId("enrollment-note").waitFor({ timeout: 10000 });
      expect(/QXP Intro/.test(await page.getByTestId("enrollment-note").innerText()), "the status page doesn't say why it waits");
      await page.screenshot({ path: path.join(SHOTS, "prerequisite-waiting.png") });
      await fits(page);
    });
    const req = one(`select id from student_applications where enroll_course_id='${id}'`);
    await visit("iPhone SE", "en", "own", `/dashboard/admin/admissions?review=${req}`, async (page) => {
      await page.getByTestId("prerequisite-panel").waitFor({ timeout: 10000 });
      await page.getByTestId("prerequisite-panel").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, "prerequisite-panel.png") });
      await page.getByTestId("enroll-now").click();
      await page.getByTestId("prerequisite-ask").waitFor({ timeout: 8000 });
      await page.screenshot({ path: path.join(SHOTS, "prerequisite-ask.png") });
      await page.getByTestId("prerequisite-ask").getByRole("button").first().click(); // Cancel
      await settle(page, 700);
      expect(one(`select status from student_applications where id='${req}'`) !== "approved" && (await page.getByTestId("enroll-now").count()) === 1, "cancelled, but something changed or the panel closed");
      await page.getByTestId("enroll-now").click();
      await page.getByTestId("prerequisite-let-in").click();
      await page.getByTestId("enrollment-enrolled").waitFor({ timeout: 10000 });
    });
    expect(one(`select status from course_enrollments where course_id='${id}' and student_id='${student}'`) === "active", "not enrolled");
  });

  await check("prerequisite: adding a student to a program from Users asks first, and says no where nobody may be let in", async () => {
    clean();
    sql(`insert into programs (school_id, name, is_active) values ('${u("sA")}', 'QXP Base', true), ('${u("sA")}', 'QXP Next', true);
      insert into courses (school_id, title, is_published, program_id) select '${u("sA")}', 'QXP ' || name, true, id from programs where name in ('QXP Base', 'QXP Next');
      update programs set prerequisite_program_id = (select id from programs where name='QXP Base'), prerequisite_approval=false where name='QXP Next'`);
    const enrolled = () => Number(one(`select count(*) from course_enrollments e join courses c on c.id=e.course_id where c.title='QXP QXP Next' and e.status='active'`));
    await visit("iPhone SE", "en", "own", "/dashboard/admin/users", async (page) => {
      await page.getByRole("tab", { name: /student/i }).first().click();
      await settle(page, 1000);
      await page.locator("button:visible").filter({ has: page.locator("svg.lucide-ellipsis") }).first().click();
      await page.getByRole("menuitem", { name: /add to program/i }).click();
      await page.getByRole("dialog").getByRole("combobox").click();
      await page.getByRole("option", { name: "QXP Next" }).click();
      await page.getByTestId("add-to-program").click();
      await page.getByTestId("prerequisite-ask").waitFor({ timeout: 8000 });
      expect((await page.getByTestId("prerequisite-let-in").count()) === 0 && enrolled() === 0, "offered to let them in where nobody may be");
      await page.getByTestId("prerequisite-ask").getByRole("button").first().click();
      sql("update programs set prerequisite_approval=true where name='QXP Next'");
      await page.getByTestId("add-to-program").click();
      await page.getByTestId("prerequisite-let-in").click({ timeout: 8000 });
      await page.getByTestId("add-to-program").waitFor({ state: "detached", timeout: 8000 });
      expect(enrolled() === 1, "not enrolled");
    });
  });
}
