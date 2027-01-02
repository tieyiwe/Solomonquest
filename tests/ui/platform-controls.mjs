// The super admin's controls: maintenance mode, settings, announcements, health
// (web: pages/super-admin, lib/platformStatus.ts, components/MaintenanceScreen.tsx).
// `UI_FILTER="controls:" pnpm test:ui`. The API side: tests/realstack/suites/platform.
import path from "node:path";
import { measure } from "./measure.mjs";

export async function controlsJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const PS = "/super-admin/platform-settings", AS = "/super-admin/advanced-settings";
  const put = async (url, key, value) => { const r = await ctx.call("PUT", url, "superP", { key, value }); expect(r.status === 200, `${key}: ${r.status} ${JSON.stringify(r.json)}`); };
  const maintenance = (mode, message = "") => put(PS, "maintenanceMode", { mode, message });
  /** The usual settings, through the API: it remembers them for a while. */
  const usual = async () => {
    await maintenance(false);
    await put(PS, "allowSchoolRegistration", true);
    await put(AS, "passwordMinLength", 8);
    await put(AS, "maxUploadSizeMb", 10);
    await put(AS, "supportEmail", "");
    sql("delete from platform_announcements");
  };
  const ccheck = (name, fn) => check(`controls: ${name}`, async () => {
    sql(`update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex')`);
    await usual();
    const open = [];
    const browserOf = async (who, dev = "Desktop", lang = "en") => {
      const c = await newContext(dev, { lang });
      if (who) await signInScript(c, who);
      c.setDefaultTimeout(12000);
      open.push([who, c]);
      return c;
    };
    try { await fn(browserOf); } catch (e) {
      for (const [who, c] of open) for (const [i, p] of c.pages().entries()) await p.screenshot({ path: path.join(SHOTS, `controls-fail-${who}-${Date.now() % 100000}-${i}.png`) }).catch(() => {});
      throw new Error(`${e.message} ${(e.stack ?? "").match(/platform-controls\.mjs:\d+/g)?.slice(0, 3).join(" ") ?? ""}`);
    } finally { for (const [, c] of open) await c.close(); await usual(); sql("delete from platform_settings"); }
  });
  const go = async (c, p, ms = 900) => { const page = await newPage(c); await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, ms); return page; };
  const cover = (page) => page.getByTestId("maintenance-screen");
  const until = async (what, fn, ms = 12000) => { for (const t0 = Date.now(); ;) { if (await fn()) return; if (Date.now() - t0 > ms) throw new Error(`never: ${what}`); await new Promise((r) => setTimeout(r, 250)); } };
  const fits = async (page, label) => { const m = await measure(page); expect(m.overflow <= 0 && !m.off.length, `${label}: ${m.overflow} ${m.off.join(" | ")}`); };
  const sentWork = () => sql(`select coalesce(string_agg(content, '|'), '') from submissions where student_id = '${u("s1")}' and assignment_id = '${u("essay")}'`).trim();

  await ccheck("maintenance on while someone writes: the notice covers the page in their language with the message, and when it is over the work goes out by itself, once, with every word", async (browserOf) => {
    sql(`delete from submissions where student_id = '${u("s1")}' and assignment_id = '${u("essay")}'`);
    const c = await browserOf("s1", "iPhone 13", "pt");
    const page = await go(c, "/dashboard/student/assignments");
    await page.getByText("QX_essay").first().waitFor();
    await page.getByRole("button", { name: /entregar|enviar/i }).first().click();
    const box = page.getByRole("dialog").locator("textarea").first();
    await box.fill("QX_long_work of an evening");
    await maintenance(true, "Back at 6 pm.");
    await page.getByRole("dialog").getByRole("button", { name: /entregar|enviar/i }).last().click();
    await cover(page).waitFor();
    const text = await cover(page).innerText();
    expect(/Voltamos já/.test(text) && /Back at 6 pm\./.test(text) && /continua aqui/.test(text), `the notice: ${text}`);
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    expect(await cover(page).isVisible(), "Escape opened the page");
    c.__problems.length = 0; // the refused requests themselves
    await audit(page, c, "maintenance notice", { phone: true });
    await fits(page, "maintenance notice");
    await page.screenshot({ path: path.join(SHOTS, "controls-maintenance.png") });
    expect(!sentWork(), "handed in while closed");
    await cover(page).getByRole("button", { name: /tentar de novo/i }).click();
    await page.waitForTimeout(800);
    expect(await cover(page).isVisible(), "'Try again' opened it while still closed");
    await maintenance(false);
    await cover(page).getByRole("button", { name: /tentar de novo/i }).click();
    await cover(page).waitFor({ state: "detached" });
    await until("the work handed in", () => /QX_long_work of an evening/.test(sentWork()));
    await page.waitForTimeout(700);
    expect(sql(`select count(*) from submissions where student_id = '${u("s1")}' and assignment_id = '${u("essay")}'`).trim() === "1", `handed in more than once: ${sentWork()}`);
    c.__problems.length = 0;
  });

  await ccheck("a quiz being taken when maintenance starts isn't covered, saves and can be resumed after a reload and handed in; then the notice comes", async (browserOf) => {
    sql(`delete from quiz_attempts where student_id = '${u("s1")}' and quiz_id = '${u("uq")}'`);
    const c = await browserOf("s1");
    const page = await newPage(c);
    page.on("dialog", (d) => d.accept().catch(() => {}));
    const quiz = `${BASE}/dashboard/student/quiz/${u("uq")}`;
    const begin = async () => { await page.getByRole("button", { name: /^(start quiz|resume quiz)$/i }).click(); await page.locator("textarea").first().waitFor(); };
    const saved = (t) => until(`${t} saved`, () => sql(`select coalesce(string_agg(answers::text, ''), '') from quiz_attempts where student_id = '${u("s1")}' and quiz_id = '${u("uq")}'`).includes(t));
    await page.goto(quiz, { waitUntil: "load" }); await settle(page);
    await begin();
    await maintenance(true);
    await page.locator("textarea").first().fill("QX_during_maintenance");
    await saved("QX_during_maintenance");
    await page.waitForTimeout(1500);
    expect(!(await cover(page).count()), "the quiz is covered");
    await page.reload({ waitUntil: "load" });
    await page.getByRole("button", { name: /^resume quiz$/i }).waitFor();
    await cover(page).waitFor({ state: "detached" });
    await begin();
    expect((await page.locator("textarea").first().inputValue()) === "QX_during_maintenance", "the answer is gone after a reload");
    await page.locator("textarea").first().fill("QX_during_maintenance_more");
    await saved("QX_during_maintenance_more");
    await page.getByRole("button", { name: /submit/i }).last().click();
    const sure = page.getByRole("alertdialog").getByRole("button", { name: /submit/i });
    await sure.waitFor({ timeout: 2500 }).then(() => sure.click(), () => {});
    await until("handed in", () => sql(`select status from quiz_attempts where student_id = '${u("s1")}' and quiz_id = '${u("uq")}'`).trim() !== "in_progress");
    const other = await go(c, "/dashboard/student");
    await cover(other).waitFor();
    c.__problems.length = 0;
  });

  await ccheck("a super admin signs in while the platform is closed, sees that it is, and opens it again; a teacher's sign-in ends at the notice", async (browserOf) => {
    await maintenance(true);
    const signIn = async (c, who, email) => {
      const page = await go(c, "/auth/login");
      expect(!(await cover(page).count()), "the sign-in page is covered");
      await page.locator('input[type="email"]').first().fill(email);
      await page.locator('input[type="password"]').first().fill(`pw-${email}`);
      await page.locator('button[type="submit"]').first().click();
      return page;
    };
    const tc = await browserOf(null);
    await tc.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("tA"));
    const tp = await signIn(tc, "tA", sql(`select email from profiles where id = '${u("tA")}'`).trim());
    await cover(tp).waitFor();
    const c = await browserOf(null);
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("superP"));
    const page = await signIn(c, "superP", "super@x.test");
    await page.getByTestId("maintenance-on").waitFor();
    await page.getByTestId("maintenance-on").getByRole("button", { name: "Go to the switch" }).click();
    const card = page.getByTestId("setting-maintenanceMode");
    await card.getByText("The platform is closed").waitFor();
    await card.getByText(/^Set by Sue Per on/).waitFor();
    await card.getByRole("button", { name: "Open the platform again" }).click();
    await card.getByText("The platform is open").waitFor();
    await page.getByTestId("maintenance-on").waitFor({ state: "detached" });
    // By itself, without a click (within its next look).
    await cover(tp).waitFor({ state: "detached", timeout: 45000 });
    // And closing it asks first.
    await card.getByRole("button", { name: "Close the platform" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /cancel/i }).click();
    expect((await ctx.call("GET", "/platform/status", null)).json.maintenance === null, "closed without a yes");
    await card.getByRole("button", { name: "Close the platform" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Close the platform" }).click();
    await card.getByText("The platform is closed").waitFor();
    c.__problems.length = 0; tc.__problems.length = 0;
  });

  await ccheck("an old 'maintenance on' and 'registration off' shut nobody out; the console shows them as not in use, on a phone too", async (browserOf) => {
    sql(`insert into platform_settings (key, value) values ('maintenanceMode', '{"mode":true,"message":"old"}'), ('allowSchoolRegistration', 'false'), ('maxStudentsPerSchool', '3') on conflict (key) do update set value = excluded.value; delete from platform_settings where key like 'live:%'`);
    try {
      const s = await browserOf("s1");
      const sp = await go(s, "/dashboard/student");
      expect(!(await cover(sp).count()) && /biology/i.test(await sp.locator("body").innerText()), "a student is shut out");
      const c = await browserOf("superP", "iPhone SE");
      const page = await go(c, "/super_admin?section=platform-settings");
      if (!(await page.getByTestId("setting-maintenanceMode").count())) throw new Error("the settings page doesn't open by its address");
      expect(/It is not in use/.test(await page.getByTestId("old-maintenanceMode").innerText()) && /: On\./.test(await page.getByTestId("old-maintenanceMode").innerText()) && /: 3\./.test(await page.getByTestId("old-maxStudentsPerSchool").innerText()), "the old values aren't shown");
      await audit(page, c, "platform settings", { phone: true });
      await fits(page, "platform settings");
      // Out of range can't be saved, in range it can, and the old value is gone.
      const card = page.getByTestId("setting-maxStudentsPerSchool");
      await card.locator("input").fill("-3");
      expect(await card.getByRole("button", { name: "Save" }).isDisabled(), "-3 can be saved");
      await card.locator("input").fill("500");
      await card.getByRole("button", { name: "Save" }).click();
      await card.getByText(/^Set by Sue Per/).waitFor();
      expect(!(await page.getByTestId("old-maxStudentsPerSchool").count()), "the old value is still shown");
      await put(PS, "maxStudentsPerSchool", 0);
      await page.goto(BASE + "/super_admin?section=advanced-settings"); await settle(page);
      await page.getByTestId("email-verification-note").waitFor();
      expect(!/platform name|require email/i.test(await page.locator("body").innerText()), "a removed setting is still there");
      await audit(page, c, "advanced settings", { phone: true });
      await fits(page, "advanced settings");
      c.__problems.length = 0; s.__problems.length = 0;
    } finally { sql(`delete from platform_settings where key in ('maintenanceMode','allowSchoolRegistration','maxStudentsPerSchool')`); }
  });

  await ccheck("registration off, a longer password and a smaller file limit are said on the pages, with the support address", async (browserOf) => {
    await put(PS, "allowSchoolRegistration", false);
    await put(AS, "passwordMinLength", 12);
    await put(AS, "maxUploadSizeMb", 3);
    await put(AS, "supportEmail", "care@platform.test");
    const o = await browserOf("adminA", "iPhone SE", "es");
    const op = await go(o, "/onboarding/setup");
    await op.getByTestId("registration-closed").waitFor();
    expect(/no se pueden registrar escuelas nuevas.*care@platform\.test/s.test(await op.locator("body").innerText()), "why, and who to ask");
    await fits(op, "registration closed");
    const r = await browserOf(null);
    const rp = await go(r, "/auth/register?intent=school");
    await rp.getByTestId("signup-closed").waitFor();
    expect(!(await rp.locator('input[type="password"]').count()) && /care@platform\.test/.test(await rp.locator("body").innerText()), "an account can be made for nothing");
    const s = await browserOf("s1");
    const pp = await go(s, "/profile");
    await pp.locator('input[autocomplete="new-password"]').first().fill("Abcdef1!abc");
    const rule = pp.locator('[data-rule="length"]').first();
    expect(/12/.test(await rule.innerText()) && (await rule.getAttribute("data-ok")) === "false", `the length rule: ${await rule.innerText()}`);
    const sp = await go(s, "/dashboard/student/assignments");
    await sp.getByRole("button", { name: /submit/i }).first().click();
    const dlg = sp.getByRole("dialog");
    await dlg.locator('input[type="file"]').first().setInputFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(4 * 1024 * 1024)]) });
    await sp.getByText(/3 MB/).first().waitFor();
    for (const c of [o, r, s]) c.__problems.length = 0;
  });

  await ccheck("an announcement: written in two languages, a missing half and a bad link are said, sent once on a double click; the owner reads it in their language and puts it away, a teacher never sees it; the console counts and withdraws it", async (browserOf) => {
    const c = await browserOf("superP");
    const page = await go(c, "/super_admin?section=platform-announcements");
    const form = page.getByTestId("announce-composer");
    const send = () => form.getByRole("button", { name: "Send", exact: true }).click();
    await send();
    await form.getByRole("alert").getByText(/title and a text/).waitFor();
    await form.locator("#announce-title").fill("QX_new_tools");
    await send();
    await form.getByRole("alert").getByText(/English: a title or a text is missing/).waitFor();
    await form.locator("#announce-body").fill("Line one\n\n<b>not bold</b>");
    await form.getByRole("button", { name: /português/i }).click();
    await form.locator("#announce-title").fill("QX_novidades");
    await form.locator("#announce-body").fill("Texto em português");
    await form.locator("#announce-link").fill("javascript:alert(1)");
    await send();
    await form.getByRole("alert").getByText(/must start with https/).waitFor();
    await form.locator("#announce-link").fill("https://example.org/news");
    await send();
    await page.getByRole("alertdialog").getByRole("button", { name: "Send", exact: true }).dblclick();
    const card = page.getByTestId("sent-announcement");
    await card.waitFor();
    expect((await card.count()) === 1 && sql("select count(*) from platform_announcements").trim() === "1", "sent twice");
    await page.screenshot({ path: path.join(SHOTS, "controls-announce.png"), fullPage: true });

    const a = await browserOf("adminA", "iPhone 13", "pt");
    const ap = await go(a, "/dashboard/admin");
    const notice = ap.getByTestId("platform-notice");
    await notice.waitFor();
    expect(/QX_novidades/.test(await notice.innerText()) && !/Escrito em/.test(await notice.innerText()), `in Portuguese: ${await notice.innerText()}`);
    expect((await notice.getByRole("link").getAttribute("rel")).includes("noopener"), "the link");
    await ap.screenshot({ path: path.join(SHOTS, "controls-notice.png") });
    await fits(ap, "the notice on a phone");
    const f = await browserOf("adminP2", "Desktop", "fr");
    const fp = await go(f, "/dashboard/admin");
    const fn = await fp.getByTestId("platform-notice").innerText();
    expect(/QX_new_tools/.test(fn) && /Rédigé en anglais/.test(fn) && /<b>not bold<\/b>/.test(fn), `in English, said so, as plain text: ${fn}`);
    const t = await browserOf("tA");
    const tp = await go(t, "/dashboard/teacher");
    expect(!/QX_new_tools/.test(await tp.locator("body").innerText()), "a teacher sees it");
    await notice.getByRole("button", { name: /Dispensar/ }).click();
    await notice.waitFor({ state: "detached" });
    await ap.reload({ waitUntil: "load" }); await settle(ap);
    expect(!(await notice.count()), "back after a reload");

    await page.getByRole("button", { name: /refresh/i }).first().click().catch(() => {});
    await until("the counts", async () => /Seen by 2 of \d+ people; put away by 1\./.test(await card.getByTestId("announce-counts").innerText()));
    await card.getByRole("button", { name: "Withdraw" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Withdraw" }).click();
    await card.getByText("Withdrawn", { exact: true }).waitFor();
    await fp.reload({ waitUntil: "load" }); await settle(fp);
    expect(!(await fp.getByTestId("platform-notice").count()), "still on a dashboard after withdrawing");
    for (const x of [c, a, f, t]) x.__problems.length = 0;
  });

  await ccheck("the health page: every part with a sentence, in five languages and on a small phone; a supervisor doesn't have it", async (browserOf) => {
    for (const lang of ["en", "pt", "fr", "es", "sw"]) {
      const c = await browserOf("superP", "iPhone SE", lang);
      const page = await go(c, "/super_admin?section=health");
      await page.getByTestId("health").waitFor();
      const ids = await page.locator('[data-testid^="health-"][data-state]').evaluateAll((els) => els.map((e) => e.dataset.testid.slice(7)));
      for (const id of ["database", "sql", "email", "jobs", "storage", "stripe", "errors", "backup"]) expect(ids.includes(id), `${lang}: ${id} is missing (${ids})`);
      await audit(page, c, `health ${lang}`, { phone: true });
      await fits(page, `health ${lang}`);
      await page.goto(BASE + "/super_admin?section=platform-announcements"); await settle(page);
      await page.getByTestId("announce-composer").waitFor();
      await audit(page, c, `announcements ${lang}`, { phone: true });
      await fits(page, `announcements ${lang}`);
      if (lang === "en") await page.screenshot({ path: path.join(SHOTS, "controls-announce-phone.png"), fullPage: true });
      c.__problems.length = 0;
      await c.close();
    }
    const s = await browserOf("supP");
    const sp = await go(s, "/super_admin?section=health");
    expect(!(await sp.getByTestId("health").count()) && !(await sp.getByRole("button", { name: /^(health|announcements)$/i }).count()), "a supervisor has the pages");
    s.__problems.length = 0;
  });
}
