// The waiting list and a chosen opening time on the real pages: a visitor asks to be told, the
// school picks the time, reads and downloads the list, writes its own words, and opens.
// `UI_FILTER="waitlist:" pnpm test:ui`.
import fs from "node:fs";
import path from "node:path";
import { measure } from "./measure.mjs";

export async function waitlistJourneys(env) {
  const { expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const one = (q) => sql(q).trim();
  const A = { toString: () => u("sA") }; // looked up when used: the world is made later
  const reset = () => sql(`delete from application_waitlist; delete from programs where name like 'QXW %'; update schools set applications_open = false, applications_open_at = null where id = '${A}'; update school_admission_settings set waitlist_title = null, waitlist_message = null, waitlist_email_subject = null, waitlist_email_message = null`);
  const check = async (name, fn) => { setWorld("multi"); await env.check(name, async () => { const was = one(`select applications_open from schools where id = '${A}'`); await env.ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") }); try { reset(); await fn(); } finally { reset(); sql(`update schools set applications_open = '${was}' where id = '${A}'`); env.ctx.emails.length = 0; } }); setWorld("core"); };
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
      await c.pages()[0]?.screenshot({ path: path.join(SHOTS, "waitlist-stuck.png") }).catch(() => {});
      throw e;
    } finally { await c.close(); }
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `waitlist-${name}.png`), fullPage: true });
  const fits = async (page) => { const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); expect(w[0] <= w[1] + 1, "sideways: " + w.join()); };
  const noRaw = async (page) => { const text = await page.locator("body").innerText(); expect(!/waitlist\.|\{\{|\{schoolName|undefined|Invalid Date|NaN/.test(text), "raw text: " + (/.{0,40}(waitlist\.|\{\{|\{schoolName|undefined|Invalid Date|NaN).{0,40}/.exec(text)?.[0])); };
  const slug = () => one(`select slug from schools where id = '${A}'`);

  for (const [dev, lang] of [["iPhone SE", "es"], ["Desktop", "en"], ["iPhone SE", "fr"]]) {
    await check(`waitlist: a visitor of a closed school leaves a name and an e-mail (${dev}, ${lang})`, async () => {
      sql(`insert into programs (school_id, name, is_active) values ('${A}', 'QXW Nursing', true); update schools set applications_open_at = now() + interval '9 days' where id = '${A}'`);
      await visit(dev, lang, null, `/${slug()}`, async (page) => {
        await noRaw(page); await fits(page); await shot(page, `page-${dev.replace(/ /g, "")}-${lang}`);
      });
      await visit(dev, lang, null, `/${slug()}/apply`, async (page) => {
        await page.getByTestId("waitlist-form").waitFor({ timeout: 8000 });
        expect(/\d/.test(await page.getByTestId("opens-on").innerText()), "the opening time isn't shown");
        await noRaw(page); await fits(page);
        const form = page.getByTestId("waitlist-form");
        await form.locator("button[type=submit]").click();
        await form.getByRole("alert").waitFor({ timeout: 4000 });
        await form.locator("select").selectOption({ label: "QXW Nursing" });
        await form.locator("input").nth(0).fill("Wanda Waiting");
        await form.locator("input").nth(1).fill("wanda@");
        await form.locator("button[type=submit]").click();
        expect((await form.getByRole("alert").count()) === 1 && one("select count(*) from application_waitlist") === "0", "a bad address was taken");
        await form.locator("input").nth(1).fill("Wanda@wait.test");
        await shot(page, `form-${dev.replace(/ /g, "")}-${lang}`);
        await form.locator("button[type=submit]").dblclick();
        await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 });
        await noRaw(page); await fits(page);
      });
      expect(one("select string_agg(w.name || '|' || w.email || '|' || w.locale || '|' || p.name, ',') from application_waitlist w join programs p on p.id = w.program_id") === `Wanda Waiting|wanda@wait.test|${lang}|QXW Nursing`, "stored: " + one("select coalesce(json_agg(w)::text, '-') from application_waitlist w"));
    });
  }

  await check("waitlist: a closed program of an open school is 'Opening soon' on the page, and its button leads to its own list", async () => {
    sql(`update schools set applications_open = true where id = '${A}'; insert into programs (school_id, name, is_active, opens_at) values ('${A}', 'QXW Theology', false, now() + interval '20 days'), ('${A}', 'QXW Open', true, null)`);
    await visit("iPhone SE", "en", null, `/${slug()}`, async (page) => {
      const card = page.getByTestId("opening-program").filter({ hasText: "QXW Theology" });
      await card.scrollIntoViewIfNeeded({ timeout: 8000 });
      await fits(page);
      await card.screenshot({ path: path.join(SHOTS, "waitlist-card.png") });
      await card.getByRole("button").click();
      await page.getByTestId("waitlist-form").waitFor({ timeout: 8000 });
      const body = await page.locator("main, body").first().innerText();
      expect(/QXW Theology is opening soon/.test(body) && (await page.getByTestId("waitlist-form").locator("select").count()) === 0, "not about this program");
      await page.getByLabel("Your name").fill("Theo"); await page.getByLabel("Email address").fill("theo@wait.test");
      await page.getByTestId("waitlist-form").locator("button[type=submit]").click();
      await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 });
      await shot(page, "joined");
    });
    expect(one("select p.name from application_waitlist w join programs p on p.id = w.program_id") === "QXW Theology", "stored");
  });

  for (const dev of ["iPhone SE", "Desktop"]) {
    await check(`waitlist: the school plans the opening, changes its mind, reads and downloads the list, removes someone, and opens (${dev})`, async () => {
      sql(`insert into application_waitlist (school_id, name, email, created_at) values ('${A}', 'Ann One', 'ann@wait.test', now() - interval '2 days'), ('${A}', '=HYPERLINK("x")', 'bob@wait.test', now()), ('${u("sB")}', 'QX_B_secret', 'beta@wait.test', now())`);
      const at = () => one(`select coalesce(to_char(applications_open_at at time zone 'utc', 'YYYY-MM-DD HH24:MI'), '-') from schools where id = '${A}'`);
      await visit(dev, "en", "own", "/dashboard/admin/admissions", async (page) => {
        const box = page.getByTestId("schedule-opening");
        await box.getByRole("button").first().click();
        const input = box.locator("input[type=datetime-local]");
        await input.fill("2020-01-01T09:00"); await box.getByRole("button", { name: "Save date" }).click();
        await box.getByRole("alert").waitFor({ timeout: 4000 }); expect(at() === "-", "the past was saved");
        const year = new Date().getFullYear() + 1;
        await input.fill(`${year}-03-04T09:30`);
        const want = await page.evaluate((v) => new Date(v).toISOString().slice(0, 16).replace("T", " "), `${year}-03-04T09:30`);
        await fits(page); await shot(page, `schedule-${dev.replace(/ /g, "")}`);
        await box.getByRole("button", { name: "Save date" }).click();
        await box.getByText(/Applications open .*9:30|Applications open .*09:30/).waitFor({ timeout: 8000 });
        expect(at() === want, `stored ${at()}, wanted ${want}`);
        await box.getByRole("button", { name: "Cancel the date" }).click();
        await box.getByRole("button", { name: "Choose a date" }).waitFor({ timeout: 8000 });
        expect(at() === "-", "still planned");
        expect(/2/.test(await page.getByTestId("waitlist-link").innerText()), "the count on the button");
        await page.getByTestId("waitlist-link").click();
        const list = page.getByTestId("waitlist-people");
        await list.waitFor({ timeout: 8000 });
        const text = await list.innerText();
        expect(/Ann One/.test(text) && /ann@wait\.test/.test(text) && /Joined .*\d/.test(text) && !/QX_B_secret|beta@/.test(text), "the list: " + text);
        await noRaw(page); await fits(page); await shot(page, `list-${dev.replace(/ /g, "")}`);
        const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }), page.getByTestId("waitlist-export").click()]);
        const csv = fs.readFileSync(await dl.path(), "utf8");
        expect(/ann@wait\.test/.test(csv) && /\d{4}-\d\d-\d\d \d\d:\d\d/.test(csv) && !/(^|,|")=HYPERLINK/m.test(csv), "the file: " + csv);
        await page.getByRole("button", { name: "Remove Ann One" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
        await list.getByText("Ann One").waitFor({ state: "detached", timeout: 8000 });
        await page.goto(`${BASE}/dashboard/admin/admissions`, { waitUntil: "load" }); await settle(page, 1200);
        await page.getByRole("button", { name: /publish now|open applications/i }).first().click();
        const ask = page.getByRole("alertdialog"); await ask.waitFor({ timeout: 8000 });
        expect(/1 person is waiting/.test(await ask.innerText()), await ask.innerText());
        await shot(page, `ask-${dev.replace(/ /g, "")}`);
        await ask.getByRole("button", { name: "Open applications" }).click();
        await box.waitFor({ state: "detached", timeout: 8000 });
      });
      for (let i = 0; i < 50 && !env.ctx.emails.some((m) => m.to === "bob@wait.test"); i++) await new Promise((r) => setTimeout(r, 100));
      expect(env.ctx.emails.filter((m) => /@wait\.test/.test(m.to)).map((m) => m.to).join() === "bob@wait.test", "told: " + env.ctx.emails.map((m) => m.to));
      const mail = env.ctx.emails.find((m) => m.to === "bob@wait.test");
      const link = mail.html.match(/href="([^"]*\/apply[^"]*)"/)[1].replace(/^https?:\/\/[^/]+/, "").replace(/&amp;/g, "&");
      await visit(dev, "en", null, link, async (page) => { expect((await page.getByTestId("waitlist-form").count()) === 0, "the link leads to the waiting list, not the application"); });
    });
  }

  await check("waitlist: the school writes its own words, sees them in the preview, and visitors read them; back to standard", async () => {
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist?tab=messages", async (page) => {
      await page.locator("#waitlist-title").waitFor({ timeout: 8000 });
      expect(/opening soon/i.test(await page.locator("#waitlist-title").inputValue()), "the standard text isn't there to edit");
      await page.locator("#waitlist-title").fill("Our doors open in spring");
      await page.locator("#waitlist-emailMessage").fill("Dear {name}, welcome to {schoolName}.");
      await page.frameLocator("[data-testid=waitlist-preview] iframe").getByText(/Dear .*, welcome to Alpha/).waitFor({ timeout: 8000 });
      await fits(page); await shot(page, "messages");
      await page.getByRole("button", { name: "Save messages" }).click();
      for (let i = 0; i < 40 && one(`select count(*) from school_admission_settings where waitlist_title = 'Our doors open in spring'`) !== "1"; i++) await page.waitForTimeout(100);
    });
    expect(one(`select (waitlist_message is null)::text || (waitlist_email_subject is null)::text from school_admission_settings where school_id = '${A}'`) === "truetrue", "unchanged texts were stored as the school's own");
    await visit("iPhone SE", "fr", null, `/${slug()}/apply`, async (page) => { await page.getByRole("heading", { name: "Our doors open in spring" }).waitFor({ timeout: 8000 }); });
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist?tab=messages", async (page) => {
      await page.getByRole("button", { name: "Use the standard text" }).click({ timeout: 8000 });
      await page.getByRole("button", { name: "Save messages" }).click();
      for (let i = 0; i < 40 && one(`select count(*) from school_admission_settings where waitlist_title is not null or waitlist_email_message is not null`) !== "0"; i++) await page.waitForTimeout(100);
    });
    expect(one(`select count(*) from school_admission_settings where waitlist_title is not null or waitlist_email_message is not null`) === "0", "not back to standard");
  });

  await check("waitlist: a program made closed with an opening time stays closed; an old window doesn't close one that opened by itself", async () => {
    const year = new Date().getFullYear() + 1;
    const row = () => one(`select is_active::text || '/' || (opens_at is not null)::text from programs where name like 'QXW %'`);
    const save = async (page, method) => { const w = page.waitForResponse((r) => /\/api\/programs/.test(r.url()) && r.request().method() === method, { timeout: 12000 }); await page.getByRole("dialog").locator("[class*=justify-end] button").last().click(); const r = await w; expect(r.ok(), await r.text()); };
    await visit("iPhone SE", "en", "own", "/dashboard/admin/programs", async (page) => {
      await page.getByRole("button", { name: /new program|add program|create program/i }).first().click();
      const d = page.getByRole("dialog");
      await d.locator("input").first().fill("QXW Music");
      const dates = d.locator("input[type=date]");
      await dates.nth(0).fill(`${year}-09-01`); await dates.nth(1).fill(`${year + 1}-06-01`);
      await d.locator("#program-active, [role=switch]").last().click();
      await d.getByTestId("program-opening").locator("input").fill(`${year}-02-01T08:00`);
      await d.getByTestId("program-opening").scrollIntoViewIfNeeded(); await fits(page);
      await page.screenshot({ path: path.join(SHOTS, "waitlist-program.png") });
      await save(page, "POST");
      expect(row() === "false/true", "stored " + row());
      const id = one("select id from programs where name = 'QXW Music'");
      await page.getByTestId(`program-opens-${id}`).first().waitFor({ timeout: 8000 });
      await page.locator('main button[aria-label*="QXW Music"]').filter({ has: page.locator("svg.lucide-pencil") }).first().click();
      await d.getByTestId("program-opening").waitFor({ timeout: 8000 });
      sql(`update programs set is_active = true, opens_at = null where id = '${id}'`); // its time came meanwhile
      await d.locator("input").first().fill("QXW Music II");
      await save(page, "PATCH");
      expect(row() === "true/false", "an old window closed it again: " + row());
    });
  });
  // ── What a slow or missing connection, another language or another tab does to these pages ──
  const later = (page) => page.evaluate(() => { window.__later = (window.__later ?? 0) + 300000; window.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange")); });
  const ageing = (page) => page.addInitScript(() => { const now = Date.now.bind(Date); window.__later = 0; Date.now = () => now() + window.__later; });
  const switchTo = async (page, lang) => { await page.locator(`select:has(option[value="${lang}"])`).first().selectOption(lang); await settle(page, 1200); };
  const cut = async (page, rx, how = "500") => { const s = { down: true, hits: 0 }; await page.route((x) => x.pathname.startsWith("/api/") && rx.test(x.pathname), (r) => { if (!s.down || r.request().method() !== "GET") return r.fallback(); s.hits++; return how === "offline" ? r.abort("internetdisconnected") : r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }); }); return s; };

  await check("waitlist: changing the language keeps what a visitor typed on the waiting list, and the thank-you", async () => {
    sql(`insert into programs (school_id, name, is_active) values ('${A}', 'QXW Nursing', true)`);
    await visit("iPhone SE", "en", null, `/${slug()}/apply`, async (page) => {
      const form = page.getByTestId("waitlist-form");
      await form.locator("select").selectOption({ label: "QXW Nursing" });
      await form.locator("input").nth(0).fill("Wanda Waiting");
      await form.locator("input").nth(1).fill("wanda@wait.test");
      await switchTo(page, "fr");
      const has = [await form.locator("input").nth(0).inputValue(), await form.locator("input").nth(1).inputValue(), await form.locator("select").evaluate((x) => x.selectedOptions[0].textContent)].join("|");
      expect(has === "Wanda Waiting|wanda@wait.test|QXW Nursing", `after French the form holds "${has}"`);
      await form.locator("button[type=submit]").click();
      await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 });
      await switchTo(page, "sw");
      expect((await page.getByTestId("waitlist-joined").count()) === 1 && (await form.count()) === 0, "in Swahili the page asks again, as if they hadn't joined");
    });
  });

  await check("waitlist: the school's unsaved words survive the other tab, a refresh that fails and a slow Save", async () => {
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist?tab=messages", async (page) => {
      const issues = [];
      const title = page.locator("#waitlist-title");
      const holds = async (what, want) => { const v = await title.inputValue({ timeout: 3000 }).catch(() => "(no box)"); if (v !== want) { issues.push(`${what}: "${v}"`); } };
      const open = async () => { await page.goto(`${BASE}/dashboard/admin/admissions/waitlist?tab=messages`, { waitUntil: "load" }); await title.waitFor({ timeout: 8000 }); };
      await ageing(page);
      await open(); await title.fill("QXW one");
      await page.getByRole("tab", { name: "People" }).click(); await page.waitForTimeout(300);
      await page.getByRole("tab", { name: "Your messages" }).click(); await holds("after looking at People", "QXW one");
      await open(); await title.fill("QXW two");
      const net = await cut(page, /admissions\/waitlist/);
      await later(page); await page.waitForTimeout(2500);
      expect(net.hits > 0, "the page asked nothing on coming back: the test proves nothing");
      await holds("after a refresh that failed", "QXW two"); net.down = false;
      await open();
      await page.route((x) => /waitlist\/text$/.test(x.pathname), async (r) => { if (r.request().method() === "PUT") await new Promise((d) => setTimeout(d, 1500)); return r.fallback(); });
      await title.fill("QXW four"); await page.getByRole("button", { name: "Save messages" }).click(); await title.fill("QXW four and more");
      await page.getByText("Messages saved").waitFor({ timeout: 8000 }); await page.waitForTimeout(500);
      await holds("typed while a slow Save was on its way", "QXW four and more");
      expect(one("select waitlist_title from school_admission_settings where waitlist_title is not null") === "QXW four", "stored");
      expect(!issues.length, issues.join("; "));
    });
  });

  await check("waitlist: taking the last person of a chosen program off the list doesn't leave an empty list that can't be reset", async () => {
    sql(`insert into programs (id, school_id, name, is_active) values ('66666666-6666-4666-8666-666666666661', '${A}', 'QXW Last', false); insert into application_waitlist (school_id, program_id, name, email) values ('${A}', '66666666-6666-4666-8666-666666666661', 'Lone Last', 'lone@wait.test'), ('${A}', null, 'Any Body', 'any@wait.test')`);
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist", async (page) => {
      await page.getByRole("combobox", { name: "Program" }).selectOption({ label: "QXW Last" });
      await page.getByRole("button", { name: "Remove Lone Last" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
      await page.getByText("Lone Last was removed").waitFor({ timeout: 8000 });
      await page.waitForTimeout(800);
      expect((await page.getByText("Any Body").count()) > 0 || (await page.getByRole("combobox", { name: "Program" }).count()) > 0, "one person is waiting, the page says nobody matches, and there is nothing to change that with");
    });
  });

  await check("waitlist: pages about admissions that can't be loaded say so with Try again: the school page, applying, enrolling, the applications, the settings", async () => {
    sql(`update schools set applications_open = true where id = '${A}'; insert into programs (school_id, name, is_active) values ('${A}', 'QXW Nursing', true)`);
    const issues = [];
    const look = (label, who, url, rx, wrong, steps) => Promise.all(["500", "offline"].map((how) => visit("iPhone SE", "en", who, "/help", async (page) => {
      const net = await cut(page, rx, how);
      await page.goto(BASE + url, { waitUntil: "load" }); await settle(page, 3200); if (steps) { await steps(page).catch((e) => issues.push(`${label}: ${e.message.split("\n")[0]}`)); await page.waitForTimeout(500); }
      if (!net.hits) return issues.push(`${label} (${how}): nothing was asked, the test proves nothing`);
      const text = () => page.locator("body").innerText();
      const said = page.locator("[data-testid=load-failed]:visible");
      if (wrong.test(await text())) issues.push(`${label} (${how}) says "${wrong.exec(await text())[0]}"`);
      if (!(await said.count())) return issues.push(`${label} (${how}): nothing says it didn't load`);
      net.down = false;
      await said.first().getByRole("button").click();
      await said.first().waitFor({ state: "detached", timeout: 8000 }).catch(() => issues.push(`${label} (${how}): Try again doesn't load it`));
    })));
    const wrong = /couldn.t find|not found|isn.t available|No courses|No applications/i;
    await look("the school page", null, `/${slug()}`, /schools\/slug\//, wrong);
    await look("its programs", null, `/${slug()}`, /admissions\/public$/, wrong);
    await look("its courses", null, `/${slug()}`, /courses\/public$/, wrong);
    await look("applying", null, `/${slug()}/apply`, new RegExp(`/schools/${slug()}$`), wrong);
    await look("enrolling (school)", null, `/${slug()}/enroll/${u("cA")}`, new RegExp(`/schools/${slug()}$`), wrong);
    await look("enrolling (course)", null, `/${slug()}/enroll/${u("cA")}`, /standalone-courses$/, wrong);
    await look("the applications", "own", "/dashboard/admin/admissions", /\/api\/applications$/, wrong);
    await look("whether applications are open", "own", "/dashboard/admin/admissions", /\/api\/schools\/my$/, /Applications are closed|not accepting/i);
    await look("the deleted programs", "own", "/dashboard/admin/programs", /programs\/deleted$/, wrong, async (page) => { await page.getByTestId("deleted-programs-tab").click(); await page.locator("[data-testid=load-failed]:visible").first().waitFor({ timeout: 6000 }).catch(() => {}); });
    await look("the settings", "own", "/dashboard/admin/admissions/settings", /admissions\/settings$/, wrong);
    expect(!issues.length, issues.join("\n     "));
  });

  await check("waitlist: a program chosen before its courses arrive (slow phone) still brings them along", async () => {
    sql(`update schools set applications_open = true where id = '${A}'`);
    const P = one(`select p.id || '|' || p.name || '|' || count(c.*) from programs p join courses c on c.program_id = p.id where p.school_id = '${A}' and p.is_active and c.is_published group by p.id, p.name limit 1`).split("|");
    expect(Number(P[2]) > 0, "no program with a course in this world");
    await visit("iPhone SE", "en", null, "/help", async (page) => {
      await page.route((x) => /courses\/public$/.test(x.pathname), async (r) => { await new Promise((d) => setTimeout(d, 3000)); return r.fallback(); });
      await page.goto(`${BASE}/${slug()}/apply`, { waitUntil: "commit" });
      await page.getByTestId("program-picker").getByRole("button", { name: P[1] }).click({ timeout: 8000 });
      expect((await page.getByRole("checkbox").count()) === 0, "the courses were there already: the test proves nothing");
      await page.getByRole("checkbox").first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(300);
      const on = await page.locator('[role=checkbox][aria-checked="true"]').count();
      expect(on === Number(P[2]), `${on} of ${P[2]} courses are chosen`);
    });
  });

  await check("waitlist: prices and fees of admission settings in the page's language", async () => {
    sql(`insert into programs (school_id, name, is_active) values ('${A}', 'QXW Libre', true)`);
    await visit("Desktop", "fr", "own", "/dashboard/admin/admissions/settings", async (page) => {
      await page.getByRole("tab").nth(2).click();
      const names = await page.locator("#ovr-program option").allInnerTexts();
      expect(names.some((n) => /QXW Libre/.test(n)) && !names.some((n) => /Free/.test(n)), names.join(", "));
      await page.locator("#ovr-program").selectOption({ label: names.find((n) => /QXW Libre/.test(n)) });
      expect(!/Free/.test(await page.locator("main").innerText()), "English on the French page");
    });
  });

  await check("waitlist: with the keyboard only: planning the opening and joining keep the focus where the person is", async () => {
    const at = (page) => page.evaluate(() => { const e = document.activeElement; return e === document.body ? "nowhere" : `${e.tagName} ${e.type ?? ""} ${e.closest("[data-testid]")?.dataset.testid ?? ""} ${e.textContent.slice(0, 40)}`; });
    const issues = [];
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions", async (page) => {
      const box = page.getByTestId("schedule-opening");
      await box.getByRole("button", { name: "Choose a date" }).focus(); await page.keyboard.press("Enter"); await page.waitForTimeout(300);
      if (!/INPUT datetime-local/.test(await at(page))) issues.push("Choose a date: " + await at(page));
      await box.locator("input").fill(`${new Date().getFullYear() + 1}-03-04T09:30`);
      await box.getByRole("button", { name: "Save date" }).focus(); await page.keyboard.press("Enter");
      await box.getByRole("button", { name: "Change" }).waitFor({ timeout: 8000 }); await page.waitForTimeout(300);
      if (!/schedule-opening/.test(await at(page))) issues.push("Save date: " + await at(page));
      await box.getByRole("button", { name: "Cancel the date" }).focus(); await page.keyboard.press("Enter");
      await box.getByRole("button", { name: "Choose a date" }).waitFor({ timeout: 8000 }); await page.waitForTimeout(300);
      if (!/schedule-opening/.test(await at(page))) issues.push("Cancel the date: " + await at(page));
    });
    await visit("Desktop", "en", null, `/${slug()}/apply`, async (page) => {
      await page.getByLabel("Your name").focus(); await page.keyboard.type("Key Board"); await page.keyboard.press("Enter"); await page.waitForTimeout(300);
      if (!/INPUT email/.test(await at(page)) || (await page.getByLabel("Email address").getAttribute("aria-invalid")) !== "true") issues.push("no address: " + await at(page));
      await page.keyboard.type("key@wait.test"); await page.keyboard.press("Enter");
      await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 }); await page.waitForTimeout(300);
      if (!/waitlist-joined/.test(await at(page))) issues.push("joined: " + await at(page));
    });
    expect(!issues.length, issues.join("; "));
  });

  await check("waitlist: unsaved admission settings survive the other tabs and a slow Save", async () => {
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/settings", async (page) => {
      const issues = [];
      const box = page.locator("main [role=tabpanel]:visible textarea").first();
      await box.waitFor({ timeout: 8000 });
      await box.fill("QXW one");
      await page.getByRole("tab").nth(1).click(); await page.waitForTimeout(300);
      await page.getByRole("tab").nth(0).click(); await page.waitForTimeout(300);
      if ((await box.inputValue()) !== "QXW one") issues.push(`after the fee tab: "${await box.inputValue()}"`);
      await box.fill("QXW two");
      let sent = 0;
      await page.route((x) => /admissions\/settings/.test(x.pathname), async (r) => { if (r.request().method() !== "GET") { sent++; await new Promise((d) => setTimeout(d, 1500)); } return r.fallback(); });
      await page.locator("main [role=tabpanel]:visible").getByRole("button", { name: /^save/i }).first().click();
      await box.fill("QXW two and more"); await page.waitForTimeout(3500);
      expect(sent > 0, "nothing was saved: the test proves nothing");
      if ((await box.inputValue()) !== "QXW two and more") issues.push(`typed during a slow Save: "${await box.inputValue()}"`);
      expect(!issues.length, issues.join("; "));
    });
  });

  await check("waitlist: applying from a course's card on the school page brings that course's program along", async () => {
    sql(`update schools set applications_open = true where id = '${A}'`);
    const [pid] = one(`select p.id from programs p join courses c on c.program_id = p.id where p.school_id = '${A}' and p.is_active and c.is_published limit 1`).split("\n");
    await visit("Desktop", "en", null, `/${slug()}`, async (page) => {
      await page.locator("#courses").getByRole("button", { name: /apply/i }).first().click();
      await page.waitForURL(/\/apply/, { timeout: 8000 });
      expect(page.url().includes(`program=${pid}`), "the apply page opened with nothing chosen: " + page.url());
    });
  });

  await check("waitlist: opening counts the waiting people again: someone who joined after the page was opened isn't mailed without asking", async () => {
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions", async (page) => {
      sql(`insert into application_waitlist (school_id, name, email) values ('${A}', 'Late Joiner', 'late@wait.test')`);
      await page.getByRole("button", { name: "Publish Now" }).first().click();
      await page.getByRole("alertdialog").waitFor({ timeout: 6000 }).catch(() => {});
      expect((await page.getByRole("alertdialog").count()) === 1 && one(`select applications_open from schools where id = '${A}'`) === "f", "applications opened at once, without a word about the person waiting");
    });
  });

  await check("waitlist: 320px with 150% text and a very long program name, in all five languages: nothing runs off the screen (visitor, list, messages, planning)", async () => {
    const long = "QXW Licenciatura Interdisciplinaria en Administracion Internacional de Organizaciones Educativas";
    sql(`insert into programs (id, school_id, name, is_active) values ('66666666-6666-4666-8666-666666666662', '${A}', '${long}', true); insert into application_waitlist (school_id, program_id, name, email) values ('${A}', '66666666-6666-4666-8666-666666666662', 'Maximiliana Wolfeschlegelsteinhausenbergerdorff', 'maximiliana.wolfeschlegelsteinhausenbergerdorff@a-very-long-school-domain.test')`);
    const issues = [];
    for (const lang of ["en", "pt", "fr", "es", "sw"]) for (const [who, url] of [[null, `/${slug()}/apply`], ["own", "/dashboard/admin/admissions"], ["own", "/dashboard/admin/admissions/waitlist"], ["own", "/dashboard/admin/admissions/waitlist?tab=messages"]]) {
      await visit("iPhone SE", lang, who, url, async (page) => {
        await page.addStyleTag({ content: "html { font-size: 150% !important; }" }); await settle(page, 500);
        if (url.endsWith("admissions")) { await page.getByTestId("schedule-opening").getByRole("button").first().click(); await page.waitForTimeout(300); }
        if (!url.includes("messages")) await noRaw(page); // that tab explains {schoolName} on purpose
        const m = await measure(page);
        if (m.overflow > 2 || m.off.length) issues.push(`${lang} ${url}: ${m.overflow}px, ${m.off.join(" | ")}`);
      });
    }
    expect(!issues.length, issues.join("\n     "));
  });

  await check("waitlist: the hour that comes twice in autumn: opening the date box and saving it unchanged keeps the school's time", async () => {
    const at = `${new Date().getFullYear() + 1}-10-31T01:30:00Z`; // Lisbon, Paris and Berlin change on the last Sunday; found below
    const last = new Date(at); while (last.getUTCDay() !== 0) last.setUTCDate(last.getUTCDate() - 1);
    sql(`update schools set applications_open_at = '${last.toISOString()}' where id = '${A}'`); // the second 02:30 in Paris
    const c = await newContext("Desktop", { lang: "en", tz: "Europe/Paris" });
    try {
      await signInScript(c, "own");
      const page = await newPage(c);
      await page.goto(`${BASE}/dashboard/admin/admissions`, { waitUntil: "load" });
      const box = page.getByTestId("schedule-opening");
      await box.getByRole("button", { name: "Change" }).click();
      expect(/T02:30$/.test(await box.locator("input").inputValue()), "not the hour meant: " + (await box.locator("input").inputValue()));
      await box.getByRole("button", { name: "Save date" }).click();
      await box.getByRole("button", { name: "Change" }).waitFor({ timeout: 8000 }); await page.waitForTimeout(800);
      const now = new Date(one(`select to_char(applications_open_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from schools where id = '${A}'`)).toISOString();
      expect(now === last.toISOString(), `saved unchanged, moved from ${last.toISOString()} to ${now}`);
      c.__problems.length = 0;
    } finally { await c.close(); }
  });

  await check("waitlist: applications that open while a visitor fills in the waiting list lead to the application; every box and button has a name", async () => {
    await visit("iPhone 13", "en", null, `/${slug()}/apply`, async (page) => {
      const unnamed = () => page.evaluate(() => [...document.querySelectorAll("main input:not([type=hidden]), main select, main textarea, main button")].filter((e) => e.getBoundingClientRect().width && !(e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || e.labels?.length || e.textContent.trim() && e.tagName === "BUTTON" || e.title)).map((e) => e.outerHTML.slice(0, 120)));
      expect(!(await unnamed()).length, "no name: " + (await unnamed()).join(" | "));
      await page.getByLabel("Your name").fill("Just Late"); await page.getByLabel("Email address").fill("just@wait.test");
      sql(`update schools set applications_open = true where id = '${A}'`);
      await page.getByTestId("waitlist-form").locator("button[type=submit]").click();
      await page.getByTestId("waitlist-form").waitFor({ state: "detached", timeout: 8000 });
      await page.getByTestId("program-picker").waitFor({ timeout: 8000 });
      expect(one("select count(*) from application_waitlist") === "0", "stored although applications are open");
      sql(`update schools set applications_open = false where id = '${A}'`);
    });
    await visit("Desktop", "en", "own", "/dashboard/admin/admissions/waitlist?tab=messages", async (page) => {
      const bad = await page.evaluate(() => [...document.querySelectorAll("main input:not([type=hidden]), main select, main textarea, main button, main iframe")].filter((e) => e.getBoundingClientRect().width && !(e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || e.labels?.length || e.textContent.trim() && e.tagName === "BUTTON" || e.title)).map((e) => e.outerHTML.slice(0, 120)));
      expect(!bad.length, "no name: " + bad.join(" | "));
      await page.emulateMedia({ colorScheme: "dark" }); await page.evaluate(() => document.documentElement.classList.add("dark")); await page.waitForTimeout(400); await shot(page, "dark-messages");
    });
  });

  for (const [dev, lang] of [["iPhone SE", "es"], ["Desktop", "en"]]) await check(`waitlist: applications that close while a visitor is applying bring them to the waiting list, with what they typed (${dev}, ${lang})`, async () => {
    sql(`insert into programs (school_id, name, is_active) values ('${A}', 'QXW Nursing', true); update schools set applications_open = true where id = '${A}'`);
    await visit(dev, lang, null, `/${slug()}/apply?program=${one("select id from programs where name = 'QXW Nursing'")}`, async (page) => {
      await page.getByTestId("program-picker").waitFor({ timeout: 8000 });
      await page.getByTestId("apply-continue").click();
      const step = page.getByTestId("guest-details"); await step.waitFor({ timeout: 8000 });
      await step.locator("input").nth(0).fill("Clara"); await step.locator("input").nth(1).fill("Closed"); await step.locator("input[type=email]").fill("clara@wait.test");
      sql(`update schools set applications_open = false where id = '${A}'`);
      await page.getByTestId("guest-send-code").click();
      const form = page.getByTestId("waitlist-form"); await form.waitFor({ timeout: 8000 });
      await page.getByTestId("closed-meanwhile").waitFor({ timeout: 2000 });
      expect((await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "closed-meanwhile", "the keyboard and a screen reader aren't taken to the news");
      await noRaw(page); await fits(page); await shot(page, `closed-meanwhile-${dev.replace(/ /g, "")}-${lang}`);
      await form.locator("button[type=submit]").click();
      await page.getByTestId("waitlist-joined").waitFor({ timeout: 8000 });
      expect((await page.getByTestId("closed-meanwhile").count()) === 0, "still says it wasn't sent, next to the thank-you");
      expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), "nothing is left to send, and the browser still asks before leaving");
    });
    expect(one("select string_agg(w.name || '|' || w.email || '|' || p.name, ',') from application_waitlist w join programs p on p.id = w.program_id") === "Clara Closed|clara@wait.test|QXW Nursing", "stored: " + one("select coalesce(string_agg(name || '|' || email, ','), '') from application_waitlist"));
  });

  await check("waitlist: applications that close while a signed-in person fills in the form: sending it leads to the waiting list, not to a dead end", async () => {
    sql(`insert into programs (school_id, name, is_active) values ('${A}', 'QXW Nursing', true); update schools set applications_open = true where id = '${A}'`);
    await visit("iPhone 13", "en", "own", `/${slug()}/apply?program=${one("select id from programs where name = 'QXW Nursing'")}`, async (page) => {
      await page.getByTestId("program-picker").waitFor({ timeout: 8000 });
      const send = page.getByTestId("apply-submit");
      await page.getByTestId("apply-continue").click();
      const form = page.getByTestId("apply-review"); await form.waitFor({ timeout: 8000 });
      for (const box of await page.locator("main input[required]:not([type=checkbox]), main textarea[required]").all()) await box.fill("An answer");
      await form.click();
      sql(`update schools set applications_open = false where id = '${A}'`);
      await send.click();
      await page.getByTestId("closed-meanwhile").waitFor({ timeout: 8000 });
      const values = await page.getByTestId("waitlist-form").locator("input").evaluateAll((x) => x.map((e) => e.value));
      expect(values.every(Boolean) && values[1].includes("@"), "not filled in: " + values.join(" | "));
    });
  });
}
