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

  // The card is only there on a day with class: the button sweep met it once, when midnight came by.
  await check("r5: a class today, on any day of the week: a check-in that is refused or gets no answer is said aloud, and can be tried again", async () => {
    const issues = [];
    const { c, page } = await open("s1", null, { dev: "iPhone SE" });
    const today = new Date().toISOString().slice(0, 10);
    await page.route("**/api/attendance/my-today", (r) => r.fulfill({ json: { courses: [{ id: u("cA1"), title: "QX class", today, startsAt: null, status: null, checkedInAt: null }] } }));
    let answer = (r) => r.fulfill({ status: 503, json: { error: "Service temporarily unavailable. Please try again." } });
    await page.route("**/api/attendance/checkin", (r) => answer(r));
    await page.goto(`${BASE}/dashboard/student`, { waitUntil: "load" });
    const button = page.getByRole("button", { name: "Check In" });
    await button.waitFor();
    for (const [what, how] of [["refused", answer], ["no answer", (r) => r.abort()]]) {
      answer = how;
      await button.click();
      await settle(page, 600);
      const said = (await page.locator("main [role=alert]").allInnerTexts()).join(" ").trim();
      if (!said) issues.push(`${what}: nothing is announced`);
      if (!(await button.isEnabled())) issues.push(`${what}: it can't be tried again`);
    }
    answer = (r) => r.fulfill({ json: { success: true, checked_in_at: new Date().toISOString() } });
    await button.click();
    await settle(page, 600);
    if (await button.count()) issues.push("checked in, and the button is still there");
    if (await page.locator("main [role=alert]").count()) issues.push("checked in, and the old error is still there");
    await c.close();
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

  await check("r5: a list or a page of figures that can't be read says so once, not in a message on top as well; a refresh that fails still says so", async () => {
    const issues = [];
    for (const [who, at, blocked] of [
      ["adminA", "/dashboard/admin/analytics", /\/analytics\/admin$|\/teacher-activity$|\/schools\/[^/]+\/stats$/], ["tA", "/dashboard/teacher/analytics", /\/analytics\/teacher$/],
      ["adminA", "/dashboard/admin/reminders", /^\/api\/reminders$/], ["tA", "/dashboard/teacher/reminders", /^\/api\/reminders$/],
      ["adminA", "/dashboard/admin/resources", /^\/api\/school-resources$/], ["adminA", "/dashboard/admin/accounting?tab=students", /\/accounting\/balances$/],
    ]) {
      const { c, page } = await open(who);
      await page.route((x) => blocked.test(x.pathname), (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }));
      await page.goto(BASE + at, { waitUntil: "load" });
      await page.locator("[data-testid=load-failed]:visible").first().waitFor().catch(() => issues.push(`${at}: the page says nothing`));
      await settle(page, 600);
      const said = await toasts(page);
      if (said) issues.push(`${at}: also "${said}"`);
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("r5: asking for the school to be deleted, with the answer lost: the page says the request is waiting, not that it failed; also after a reload, Back and in a second tab", async () => {
    sql(`insert into schools (name, slug, owner_id, is_active) values ('QX Empty', 'qx-empty', '${u("adminP2")}', true)`);
    const E = one("select id from schools where slug = 'qx-empty'");
    sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adminP2")}', '${E}', 'admin') on conflict do nothing; update profiles set school_id = '${E}', role = 'admin' where id = '${u("adminP2")}'`);
    const { c, page } = await open("adminP2", "/dashboard/admin/danger-zone", { dev: "iPhone SE" });
    const other = await c.newPage();
    await other.goto(BASE + "/dashboard/admin/danger-zone", { waitUntil: "load" });
    await settle(other, 900);
    await page.bringToFront();
    let lost = 0;
    await page.route((x) => /\/request-deletion$/.test(x.pathname), (r) => (lost++ ? r.fallback() : doneButLost(r)));
    const ask = async (p) => {
      await p.getByRole("button", { name: "Request Deletion" }).first().click();
      const d = p.getByRole("dialog");
      await d.locator("input").first().fill("QX Empty");
      await d.getByRole("button", { name: /^yes/i }).click();
      await d.locator("textarea").first().fill("QX closing");
      await d.getByRole("button", { name: "Submit Request" }).click();
      await p.locator("[data-sonner-toast]").first().waitFor();
      return toasts(p);
    };
    const said = await ask(page);
    const main = async (p) => (await p.locator("body").innerText()).replace(/\s+/g, " ");
    await shot(page, "danger-lost");
    const issues = [];
    if (one(`select count(*) from school_deletion_requests where school_id = '${E}'`) !== "1") issues.push("no request was filed");
    if (/fail|couldn't|try again/i.test(said)) issues.push(`filed, but the page says: ${said}`);
    if (await page.getByRole("dialog").count()) issues.push("filed, but the box is still open");
    await other.bringToFront();
    await ask(other).catch(async (e) => { await shot(other, "danger-second"); issues.push(`second tab: ${e.message.split("\n")[0]}`); });
    if (one(`select count(*) from school_deletion_requests where school_id = '${E}'`) !== "1") issues.push("two requests");
    await page.goto(BASE + "/dashboard/admin", { waitUntil: "load" });
    await page.goBack({ waitUntil: "load" });
    await settle(page, 1200);
    if (await page.getByRole("button", { name: /request.*delet/i }).count()) issues.push(`after Back it can be asked for again: ${(await main(page)).slice(0, 300)}`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("r5: on a school's own web address: the first page is the school's; while it is closed the waiting list is joined there, and once open a visitor gets to their details and a code (iPhone SE Spanish, desktop English)", async () => {
    const issues = [];
    const host = "academy.example";
    sql(`update schools set custom_domain = '${host}', custom_domain_status = 'verified' where id = '${u("sA")}'; insert into programs (school_id, name, is_active) values ('${u("sA")}', 'QX Nursing', true)`);
    for (const [dev, lang] of [["iPhone SE", "es"], ["Desktop", "en"]]) for (const isOpen of [false, true]) {
      sql(`update schools set applications_open = ${isOpen} where id = '${u("sA")}'`);
      const { c, page } = await open(null, null, { dev, lang });
      const label = `${dev}, ${isOpen ? "open" : "closed"}`, bad = [];
      await c.route((x) => x.hostname === host, async (r) => {
        const x = new URL(r.request().url()), headers = { ...r.request().headers() };
        delete headers.host;
        const api = x.pathname.startsWith("/api/");
        const resp = await r.fetch({ url: (api ? API : BASE) + x.pathname + x.search, headers: { ...headers, ...(r.request().method() === "GET" ? {} : { origin: `https://${host}` }), "x-forwarded-for": "10.55.1." + Math.floor(Math.random() * 250) } });
        if (api && resp.status() >= 400) bad.push(`${resp.status()} ${r.request().method()} ${x.pathname} ${(await resp.text()).slice(0, 120)}`);
        return r.fulfill({ response: resp });
      });
      try {
        await page.goto(`https://${host}/`, { waitUntil: "load" });
        await settle(page, 1500);
        if (!/Alpha/.test(await page.locator("body").innerText())) issues.push(`${label}: the first page isn't the school's (${page.url()})`);
        await shot(page, `domain-${dev.replace(/ /g, "")}-${isOpen}`);
        const apply = page.getByRole("button", { name: isOpen ? /apply now|solicite/i : /tell me when|avíseme/i }).filter({ visible: true }).first();
        await apply.click();
        await settle(page, 1500);
        if (!page.url().startsWith(`https://${host}/`)) issues.push(`${label}: Apply leaves the school's address: ${page.url()}`);
        if (!isOpen) {
          const f = page.getByTestId("waitlist-form");
          await f.locator("input").nth(0).fill("Dora Domain");
          await f.locator("input").nth(1).fill(`dora-${lang}@wait.test`);
          await f.locator("button[type=submit]").click();
          await page.getByTestId("waitlist-joined").waitFor().catch(() => issues.push(`${label}: not joined`));
          if (one(`select count(*) from application_waitlist where email = 'dora-${lang}@wait.test'`) !== "1") issues.push(`${label}: not on the list`);
        } else {
          for (let i = 0; i < 4 && !(await page.locator('input[type=email]:visible').count()); i++) {
            const pick = page.getByText("QX Nursing").filter({ visible: true }).first();
            if (await pick.count()) await pick.click();
            await page.locator("main button:visible, .container button:visible").filter({ hasText: /continue|continuar|siguiente|next/i }).last().click().catch(() => {});
            await settle(page, 700);
          }
          const boxes = page.locator("form input:visible, main input:visible, .container input:visible");
          await boxes.nth(0).fill("Dora"); await boxes.nth(1).fill("Domain");
          await page.locator("input[type=email]:visible").first().fill(`dora-${lang}@apply.test`);
          await page.getByRole("button", { name: /code|código/i }).filter({ visible: true }).first().click();
          await settle(page, 1500);
          await shot(page, `domain-code-${lang}`);
          if (!(await page.locator('input[autocomplete="one-time-code"], input[inputmode=numeric]').count())) issues.push(`${label}: no code box; ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(-300)}`);
        }
        if (bad.length) issues.push(`${label}: refused: ${bad.join(" | ")}`);
      } catch (e) { issues.push(`${label}: ${e.message.split("\n")[0]} at ${page.url()} ${bad.join(" | ")}`); await shot(page, `domain-stuck-${lang}-${isOpen}`); }
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("r5: a teacher marks 30 pieces of work on a slow line, one in six refused by the server, while another teacher marks some of the same: every mark is stored or said not to be", async () => {
    const n = 30, mark = (i) => String(40 + i);
    sql(`delete from submissions where assignment_id = '${u("essay")}';
      insert into auth.users (id, email) select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'many' || g || '@x.test' from generate_series(1, ${n}) g on conflict do nothing;
      insert into profiles (id, email, first_name, last_name, role, school_id) select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'many' || g || '@x.test', 'Many', 'S' || lpad(g::text, 2, '0'), 'student', '${u("sA")}' from generate_series(1, ${n}) g on conflict (id) do update set first_name = excluded.first_name, last_name = excluded.last_name, role = excluded.role, school_id = excluded.school_id, email = excluded.email;
      insert into school_memberships (user_id, school_id, role) select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, '${u("sA")}', 'student' from generate_series(1, ${n}) g on conflict do nothing;
      insert into course_enrollments (student_id, course_id, status) select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, '${u("cA")}', 'active' from generate_series(1, ${n}) g on conflict do nothing;
      insert into submissions (assignment_id, student_id, status, content, submitted_at) select '${u("essay")}', ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'submitted', 'QX work', now() - g * interval '1 minute' from generate_series(1, ${n}) g`);
    const issues = [];
    const { c, page } = await open("tA");
    let writes = 0;
    const refused = new Set();
    await page.route((x) => /\/submissions(\/[^/]+\/grade)?$/.test(x.pathname), async (r) => {
      await new Promise((ok) => setTimeout(ok, 300 + Math.random() * 900));
      if (r.request().method() === "GET") return r.fallback();
      const g = String(JSON.parse(r.request().postData() ?? "{}").grade);
      if (++writes % 6 === 0) { refused.add(g); return r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX"}' }); }
      return r.fallback();
    });
    await page.goto(BASE + `/dashboard/teacher/assignments?assignment=${u("essay")}`, { waitUntil: "load" });
    const boxes = page.getByLabel(/^(Score|Mark) for/i);
    await boxes.nth(n - 1).waitFor({ timeout: 15000 });
    const rows = await boxes.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    const sid = (label) => `00000000-0000-4000-9000-${String(Number(/S(\d+)/.exec(label)[1])).padStart(12, "0")}`;
    // The second teacher has marked the last three meanwhile.
    for (const l of rows.slice(-3)) {
      const id = one(`select id from submissions where assignment_id = '${u("essay")}' and student_id = '${sid(l)}'`);
      const r = await env.ctx.call("PATCH", `/submissions/${id}/grade`, "adminA", { grade: 7, seenGradedAt: null });
      if (r.status !== 200) issues.push(`second teacher: ${r.status}`);
    }
    for (let i = 0; i < n; i++) {
      const box = page.getByLabel(rows[i], { exact: true });
      await box.focus();
      await page.keyboard.press("Control+A");
      await page.keyboard.type(mark(i), { delay: 15 });
      await page.keyboard.press("Tab");
    }
    await page.waitForTimeout(6000);
    await settle(page, 1500);
    let lost = 0;
    for (let i = 0; i < n; i++) {
      const stored = one(`select coalesce(grade::numeric::int::text, '') from submissions where assignment_id = '${u("essay")}' and student_id = '${sid(rows[i])}'`);
      const shown = await page.getByLabel(rows[i], { exact: true }).inputValue();
      if (shown !== stored) issues.push(`${rows[i]}: the page shows "${shown}", stored "${stored}", typed ${mark(i)}${refused.has(mark(i)) ? " (refused)" : ""}`);
      if (i >= n - 3 ? stored !== "7" && stored !== mark(i) : stored !== mark(i) && !refused.has(mark(i))) issues.push(`${rows[i]}: ${mark(i)} typed, "${stored}" stored`);
      if (!stored) lost++;
    }
    await shot(page, "long-list");
    if (!refused.size || writes < n) issues.push(`only ${writes} were sent, ${refused.size} refused`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, `${lost} without a mark\n     ` + issues.join("\n     "));
  });

  await check("r5: a quiz handed in on a phone, answer lost: it says it is handed in, once, and nothing is asked again after a reload", async () => {
    const issues = [];
    const { c, page } = await open("s1", `/dashboard/student/quiz/${u("uq")}`, { dev: "iPhone SE", lang: "fr" });
    page.on("dialog", (d) => d.accept().catch(() => {}));
    let lost = 0;
    const asked = [];
    page.on("request", (r) => { if (r.method() === "GET") asked.push(new URL(r.url()).pathname); });
    await page.route((x) => /\/attempts\/[^/]+(\/submit)?$/.test(x.pathname), (r) => (r.request().method() === "GET" || lost++ ? r.fallback() : doneButLost(r)));
    await page.locator("main button.w-full").filter({ visible: true }).last().click();
    await page.locator("main textarea, main input[type=text]").first().fill("QX dernier");
    await page.reload({ waitUntil: "load" });
    await settle(page, 1000);
    await page.locator("main button.w-full").filter({ visible: true }).last().click();
    await page.locator("main textarea, main input[type=text]").first().waitFor();
    if ((await page.locator("main textarea, main input[type=text]").first().inputValue()) !== "QX dernier") issues.push("what was typed right before a reload is gone");
    // Through the dashboard and back, inside the app: what it lists is kept for a minute.
    const inApp = async (to) => { await page.evaluate((t) => { history.pushState({}, "", t); dispatchEvent(new PopStateEvent("popstate")); }, to); await settle(page, 1200); };
    await inApp(`/dashboard/student/courses/${u("cA")}?tab=modules`);
    await inApp(`/dashboard/student/quiz/${u("uq")}`);
    await page.locator("main button.w-full").filter({ visible: true }).last().click();
    const press = async () => {
      for (let i = 0; i < 5; i++) {
        const b = page.getByRole("button", { name: /remettre|soumettre|rendre|envoyer/i }).filter({ visible: true });
        if (await b.count()) { await b.last().click(); await page.waitForTimeout(500); const d = page.locator("[role=alertdialog] button, [role=dialog] button").filter({ visible: true, hasText: /remettre|soumettre|rendre|envoyer/i }); if (await d.count()) await d.last().click(); return; }
        await page.getByRole("button", { name: /suivant/i }).filter({ visible: true }).first().click().catch(() => {});
      }
    };
    await press();
    await settle(page, 1500);
    const status = () => one(`select status || ' ' || (answers->>'${u("uq1")}') from quiz_attempts where student_id = '${u("s1")}' and quiz_id = '${u("uq")}'`);
    if (!/^(submitted|graded) QX dernier/.test(status())) issues.push(`stored: ${status()}`);
    await shot(page, "quiz-lost-1");
    const after1 = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300);
    asked.length = 0;
    await page.mouse.move(5, 300); // a phone has no pointer resting on the message
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached" }).catch(() => {});
    if (await page.locator("[role=timer]").count()) await press();
    await settle(page, 1500);
    await shot(page, "quiz-lost-2");
    const after2 = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    if (await page.locator("[role=timer]").count()) issues.push(`still on the questions: ${after1} || ${after2.slice(0, 300)}`);
    asked.length = 0;
    await inApp(`/dashboard/student/courses/${u("cA")}?tab=modules`);
    if (lost < 2) issues.push("the hand-in was pressed once only");
    else if (!asked.some((x) => /\/courses\/[^/]+\/(modules|assignments)$/.test(x))) issues.push("what waited for this quiz isn't asked again: " + asked.join(" "));
    if (/undefined|NaN|null/.test(after2)) issues.push("junk on the page: " + after2.slice(0, 300));
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await check("r5: every button of the School assist bar and its panel: go there, one person only, only what failed, older ones, the audit log, Exit (iPhone 13 Portuguese, desktop English)", async () => {
    const issues = [];
    for (const [dev, lang] of [["iPhone 13", "pt"], ["Desktop", "en"]]) {
      await env.ctx.call("PUT", "/users/me/online", "adminA", { page: "/dashboard/admin/programs" });
      const { c, page } = await open("superP", "/super_admin?section=school-assist", { dev, lang });
      try {
        await page.getByTestId(`assist-${u("sA")}`).click();
        await page.getByTestId("assist-confirm").click();
        await page.waitForFunction(() => location.pathname === "/dashboard/admin", null, { timeout: 15000 });
        for (let i = 0; i < 60; i++) await env.ctx.call("POST", "/programs", i % 2 ? "adminA" : "adminP2", { name: `QX_${lang}_${i}`, startDate: "2027-01-10", endDate: "2027-06-30" });
        await page.reload({ waitUntil: "load" });
        const panel = page.getByTestId("assist-panel");
        const openPanel = async () => { await page.getByTestId("assist-live").click(); await panel.getByTestId("assist-change").first().waitFor(); await settle(page, 400); };
        await openPanel();
        const count = () => panel.getByTestId("assist-change").count();
        const all = await count();
        if (await panel.getByTestId("assist-older").count()) {
          await panel.getByTestId("assist-older").click(); await settle(page, 900);
          if ((await count()) <= all) issues.push(`${dev}: Older adds nothing (${all} -> ${await count()})`);
        } else issues.push(`${dev}: no Older button with 60 changes (${all} shown)`);
        await panel.getByTestId("assist-person-filter").selectOption({ value: u("adminP2") }); await settle(page, 900);
        const text = await panel.locator("ol").innerText();
        if (/_1\b|_59\b/.test(text) || !/_58\b/.test(text)) issues.push(`${dev}: one person only: ${text.slice(0, 200)}`);
        await panel.getByTestId("assist-failed-only").click(); await settle(page, 900);
        await panel.getByTestId("assist-failed-only").click();
        await panel.getByTestId("assist-person-filter").selectOption(""); await settle(page, 600);
        await panel.locator('a[href="/dashboard/admin/programs"]').first().click();
        await settle(page, 1000);
        if (new URL(page.url()).pathname !== "/dashboard/admin/programs" || (await panel.isVisible())) issues.push(`${dev}: Go there: ${page.url()}, panel ${await panel.isVisible()}`);
        await openPanel();
        await panel.locator('a[href="/dashboard/admin/audit-log"]').click();
        await settle(page, 1200);
        if (new URL(page.url()).pathname !== "/dashboard/admin/audit-log") issues.push(`${dev}: audit log: ${page.url()}`);
        // The school's own public pages, from inside: the list for people who wait.
        sql(`update schools set applications_open = false where id = '${u("sA")}'`);
        await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
        await settle(page, 1200);
        await shot(page, `assist-apply-${lang}`);
        const f = page.getByTestId("waitlist-form");
        await f.locator("input").nth(0).fill("Ada Assist"); await f.locator("input").nth(1).fill(`ada-${lang}@wait.test`);
        await f.locator("button[type=submit]").click(); await settle(page, 1200);
        const joined = one(`select count(*) from application_waitlist where email = 'ada-${lang}@wait.test'`) === "1", says = await page.getByTestId("waitlist-joined").count() > 0;
        if (joined !== says) issues.push(`${dev}: waiting list while assisting: stored ${joined}, page says ${says}`);
        if (!says && !(await f.getByRole("alert").count())) issues.push(`${dev}: the list refused and said nothing`);
        const why = says ? "" : await f.getByRole("alert").innerText().catch(() => "");
        if (!says && !/School assist is for|ajuda à escola/.test(why)) issues.push(`${dev}: the list can't be joined from inside, and the page says only "${why}"`);
        await page.getByTestId("view-only-exit").click();
        await page.waitForFunction(() => location.pathname === "/super_admin", null, { timeout: 15000 });
      } catch (e) { issues.push(`${dev}: ${e.message.split("\n").slice(0, 4).join(" ")} at ${page.url()}`); await shot(page, `assist-stuck-${lang}`); }
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });
}
