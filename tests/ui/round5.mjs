// Fixes of the full sweep of 2026-12-29, used again by real people: past
// grades in a file, marking on a slow line, a quiz on a phone, half-filled
// forms when the school changes, a school's own address, and answers that got
// lost. `UI_FILTER="r5:" pnpm test:ui`.
import path from "node:path";

export async function round5Journeys(env) {
  const { check, expect, u, sql, BASE, API, SHOTS, newContext, newPage, signInScript, settle } = env;
  const one = (q) => sql(q).trim();
  const open = async (who, at, { dev = "Desktop", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    c.setDefaultTimeout(9000);
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    if (at) { await page.goto(BASE + at, { waitUntil: "load" }); await settle(page, 900); }
    return { c, page };
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `r5-${name}.png`) }).catch(() => {});
  /** The server does it, and its answer is lost on the way back. */
  const doneButLost = async (r) => {
    const x = new URL(r.request().url()), headers = { ...r.request().headers(), origin: process.env.ALLOWED_ORIGINS };
    delete headers.host;
    await r.fetch({ url: API + x.pathname + x.search, headers });
    return r.abort();
  };
  const toasts = async (page) => (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" | ").replace(/\s+/g, " ");
  const handIn = (...who) => {
    sql(`delete from submissions where assignment_id = '${u("essay")}'`);
    for (const w of who) sql(`insert into submissions (assignment_id, student_id, status, content, submitted_at) values ('${u("essay")}', '${u(w)}', 'submitted', 'QX work', now())`);
  };
  const markOf = (w) => one(`select coalesce(grade::numeric::float8::text, 'none') from submissions where assignment_id = '${u("essay")}' and student_id = '${u(w)}'`);

  await check("r5: past grades from a file that names somebody else than the address: the warning is there in all five languages, for a plain and for a messy file, also one saved by Excel in the old Windows letters, and a name written another way is no warning", async () => {
    const issues = [];
    sql(`update profiles set first_name = 'José', last_name = 'Peña' where id = '${u("s1")}'`);
    const words = { en: /The file says Zoë Okafor, but this address.*José Peña/, pt: /O arquivo diz Zoë Okafor.*José Peña/, fr: /Le fichier indique Zoë Okafor.*José Peña/, es: /El archivo dice Zoë Okafor.*José Peña/, sw: /Faili inasema Zoë Okafor.*José Peña/ };
    const plain = "student_email,student_name,course,term,percent\ns1@x.test,Zoë Okafor,Algebra,Fall,91\ns1@x.test,José Peña,Art,Fall,80\n";
    const messy = "\ufeffStudent E-mail;STUDENT NAME;Course Title;Term;Score;Extra\r\n\r\n S1@X.test ;\"  Zoë Okafor \";\"Algebra; II\";Fall;91;x\r\n;;;;;\r\ns1@x.test;\"Peña, José\";Art;Fall;80;\r\n";
    const files = [["plain", Buffer.from(plain)], ["messy", Buffer.from(messy)], ["Windows letters", Buffer.from(messy.slice(1), "latin1")]];
    for (const [lang, re] of Object.entries(words)) {
      const { c, page } = await open("adminA", "/dashboard/admin/bulk-import", { lang, dev: lang === "es" ? "iPhone 13" : "Desktop" });
      await page.getByTestId("tab-prior-grades").click();
      for (const [name, buffer] of files) {
        await page.getByTestId("csv-input").setInputFiles({ name: `${name}.csv`, mimeType: "text/csv", buffer });
        const table = page.getByTestId("import-preview");
        await table.waitFor();
        await settle(page, 500);
        const text = (await table.innerText()).replace(/\s+/g, " ");
        if (!re.test(text)) issues.push(`${lang}, ${name}: ${text.slice(0, 400)}`);
        const warned = await table.locator("li.text-warning").allInnerTexts();
        if (warned.length !== 1) issues.push(`${lang}, ${name}: ${warned.length} warnings, one is right: ${warned.join(" / ")}`);
        await page.locator("button", { has: page.locator(".lucide-rotate-ccw") }).first().click();
      }
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("r5: a mark whose answer got lost: typing it again, or another, is not \"someone else marked it\"; in the lists and in the gradebook", async () => {
    const issues = [];
    for (const [label, at] of [["course page", `/dashboard/teacher/courses/${u("cA")}`], ["Assignments", `/dashboard/teacher/assignments?assignment=${u("essay")}`], ["gradebook", "/dashboard/teacher/gradebook"]]) for (const again of ["61", "62"]) {
      handIn("s1");
      const { c, page } = await open("tA", at);
      let lose = true;
      await page.route((x) => /\/submissions\/[^/]+\/grade$/.test(x.pathname), (r) => { if (!lose) return r.fallback(); lose = false; return doneButLost(r); });
      let type;
      if (label === "gradebook") {
        await page.getByRole("main").getByRole("combobox").first().click();
        await page.getByRole("option", { name: /Biology/ }).click();
        await page.locator(`[role="button"][aria-label*="QX_essay"]`).filter({ hasNotText: "—" }).first().click();
        const box = page.getByRole("dialog").locator("#grade-input");
        type = async (n) => { await box.fill(n); await page.getByRole("dialog").getByRole("button", { name: /save grade/i }).click(); };
      } else {
        if (label === "course page") { await page.getByRole("tab", { name: /assignments/i }).first().click(); await page.getByRole("button", { name: /submissions/i }).first().click(); }
        const box = page.getByLabel(/^(Score|Mark) for/i).first();
        type = async (n) => { await box.fill(n); await box.press("Enter"); };
      }
      await type("61");
      await settle(page, 800);
      await type(again);
      await settle(page, 1200);
      const said = await toasts(page);
      if (/Someone else/.test(said)) issues.push(`${label}, 61 then ${again}: ${said}`);
      if (markOf("s1") !== again) issues.push(`${label}, 61 then ${again}: stored ${markOf("s1")}`);
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("r5: work that can't be read on the Assignments page is not also \"no submissions yet\"", async () => {
    handIn("s1");
    const { c, page } = await open("tA");
    await page.route((x) => /\/assignments\/[^/]+\/submissions$/.test(x.pathname), (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
    await page.goto(BASE + `/dashboard/teacher/assignments?assignment=${u("essay")}`, { waitUntil: "load" });
    await settle(page, 3500);
    const text = await page.getByRole("main").innerText();
    await shot(page, "assignments-down");
    c.__problems.length = 0;
    await c.close();
    expect(/Try again/i.test(text) && !/no submissions/i.test(text), `the page says: ${text.replace(/\s+/g, " ").slice(-500)}`);
  });

  await check("r5: a quiz answer changed back after a save whose answer got lost: what the student sees is what counts, also after a reload", async () => {
    const issues = [];
    const { c, page } = await open("s1", `/dashboard/student/quiz/${u("uq")}`, { dev: "iPhone 13" });
    page.on("dialog", (d) => d.accept().catch(() => {}));
    let lose = false;
    await page.route((x) => /\/attempts\/[^/]+\/answers$/.test(x.pathname), async (r) => {
      if (!lose) return r.fallback();
      lose = false;
      return doneButLost(r);
    });
    const start = () => page.locator("main button.w-full").filter({ visible: true }).last().click();
    await start();
    const box = page.locator("main textarea, main input[type=text]").first();
    await box.fill("QX first");
    await page.waitForTimeout(2200);
    lose = true;
    await box.fill("QX second");
    await page.waitForFunction(() => true);
    for (let i = 0; i < 40 && lose; i++) await page.waitForTimeout(50);
    await box.fill("QX first");
    await page.waitForTimeout(3500);
    const stored = () => one(`select answers->>'${u("uq1")}' from quiz_attempts where student_id = '${u("s1")}'`);
    if (stored() !== "QX first") issues.push(`the page shows "QX first", the server keeps "${stored()}"`);
    await page.reload({ waitUntil: "load" });
    await settle(page, 1000);
    await start();
    await box.waitFor();
    if ((await box.inputValue()) !== "QX first") issues.push(`after a reload the box says "${await box.inputValue()}"`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });
}
