// Interrupted steps, and the same steps with a keyboard or a screen reader
// (tests/ui/run.mjs runs these; `UI_FILTER="steps:" pnpm test:ui`): the
// phone's Back button, a reload, a server that doesn't answer half-way.
// Nothing that was typed is lost, nothing is done twice, and the place on the
// page is never lost.
export async function stepJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, newContext, newPage, signInScript, settle, setWorld } = env;
  const scheck = async (name, fn) => {
    setWorld("multi");
    await check(`steps: ${name}`, fn);
    setWorld("core");
  };
  const open = async (who, p, { dev = "iPhone SE", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(12000);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1000);
    return { c, page };
  };
  /** Where the keyboard is, as a screen reader would say it. */
  const place = (page) => page.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? "(nowhere)" : (a.getAttribute("aria-label") || a.innerText || a.id || a.tagName).replace(/\s+/g, " ").trim().slice(0, 90); });
  /** Would the browser ask before a reload? */
  const asks = (page) => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  const codeFor = async (page, mail) => {
    for (let i = 0; i < 60; i++) {
      const code = ctx.emails.filter((e) => e.to === mail).at(-1)?.subject.match(/\b\d{6}\b/)?.[0];
      if (code) return code;
      await page.waitForTimeout(100);
    }
    throw new Error(`no code was sent to ${mail}`);
  };

  await scheck("applying without an account on a 320px phone: Back goes one step back with everything kept, Enter goes on, the browser asks before a reload, and the keyboard is at each new step", async () => {
    sql(`update schools set applications_open = true where id = '${u("sA")}'; insert into application_form_fields (school_id, label, field_type, is_required, sort_order) values ('${u("sA")}', 'QX_A_why', 'text', true, 1)`);
    const { c, page } = await open(null, "/alpha/apply");
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    const here = () => new URL(page.url()).pathname === "/alpha/apply";
    await page.getByRole("button", { name: /QX_A_program/ }).first().click();
    say(!(await asks(page)), "the browser asks before leaving a form nobody has started");
    await page.getByTestId("apply-continue").click();
    await page.locator("#guest-first-name").waitFor();
    say(/2.*4/.test(await place(page)), `step 2: the keyboard is at "${await place(page)}"`);
    say(await asks(page), "a reload half-way loses everything without a question");
    await page.locator("#guest-first-name").fill("Nia");
    await page.locator("#guest-last-name").fill("Newcomer");
    await page.locator("#guest-email").fill("nia.steps@x.test");
    await page.locator("#guest-email").press("Enter");
    await page.locator("#guest-code").waitFor({ timeout: 6000 }).catch(async () => { issues.push("Enter in the e-mail box does nothing"); await page.getByTestId("guest-send-code").click(); await page.locator("#guest-code").waitFor(); });
    say((await page.evaluate(() => document.activeElement?.id)) === "guest-code", `code sent: the keyboard is at "${await place(page)}"`);
    await page.locator("#guest-code").fill(await codeFor(page, "nia.steps@x.test"));
    await page.locator("#guest-code").press("Enter");
    await page.getByTestId("guest-verified").waitFor();
    say((await place(page)) !== "(nowhere)", "e-mail confirmed: the keyboard is nowhere");
    await page.getByTestId("guest-continue").click();
    await page.getByTestId("apply-review").waitFor();
    say(/3.*4/.test(await place(page)), `step 3: the keyboard is at "${await place(page)}"`);
    say(/QX_A_why/.test(await page.getByTestId("apply-unanswered").innerText({ timeout: 1000 }).catch(() => "")), "Review can't be pressed and nothing says why");
    await page.getByLabel(/QX_A_why/).fill("QX my reason");
    await page.getByTestId("apply-review").click();
    await page.getByTestId("apply-submit").waitFor();
    // The phone's own Back button, step by step.
    await page.goBack();
    await settle(page, 600);
    if (!here() || !(await page.getByLabel(/QX_A_why/).count())) issues.push(`Back on the last step went to ${new URL(page.url()).pathname || "(nothing)"}${here() ? " (not the questions)" : ": the application is gone"}`);
    else {
      say((await page.getByLabel(/QX_A_why/).inputValue()) === "QX my reason", "Back: the answer is gone");
      await page.goBack();
      await page.getByTestId("guest-verified").waitFor({ timeout: 4000 }).catch(() => issues.push("Back twice: the confirmed e-mail is gone"));
      // And the page's own Back and the browser's agree afterwards.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByTestId("program-picker").waitFor();
      await settle(page, 500);
      await page.goForward();
      await page.getByTestId("guest-verified").waitFor({ timeout: 4000 }).catch(() => issues.push("Forward doesn't come back to the details"));
      await page.getByTestId("guest-continue").click();
      await page.getByTestId("apply-review").click();
      await page.getByTestId("apply-submit").dblclick();
      await page.waitForFunction(() => location.pathname === "/applications/status", null, { timeout: 12000 });
      const n = sql(`select count(*) from student_applications where applicant_email = 'nia.steps@x.test'`).trim();
      say(n === "1", `${n} applications were made`);
      await settle(page, 1200);
      say(!(await asks(page)), "sent, and the browser still asks before leaving");
    }
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("enrolling in one course without an account: Back on the last step goes to your details, still confirmed", async () => {
    sql(`update courses set program_id = null, is_published = true where id = '${u("cA1")}'; update schools set applications_open = true where id = '${u("sA")}'`);
    const { c, page } = await open(null, `/alpha/enroll/${u("cA1")}`);
    await page.locator("#guest-first-name").fill("Ela");
    await page.locator("#guest-last-name").fill("Enrols");
    await page.locator("#guest-email").fill("ela.steps@x.test");
    await page.getByTestId("guest-send-code").click();
    await page.locator("#guest-code").waitFor();
    await page.locator("#guest-code").fill(await codeFor(page, "ela.steps@x.test"));
    await page.locator("#guest-code").press("Enter");
    await page.getByTestId("guest-continue").click();
    await page.getByTestId("enroll-submit").waitFor();
    const at = await place(page);
    await page.goBack();
    await page.getByTestId("guest-verified").waitFor({ timeout: 4000 }).catch(() => { throw new Error(`Back left the page (${new URL(page.url()).pathname}): the confirmed e-mail is gone`); });
    expect(at !== "(nowhere)", "at the last step the keyboard is nowhere");
    await c.close();
  });

  await scheck("the bell: a list that can't be read is not \"No notifications\"; Escape closes it back on the bell; a screen reader hears that it opened and what is unread", async () => {
    const { c, page } = await open("tA", "/dashboard/teacher", { lang: "fr" });
    sql(`insert into notifications (user_id, school_id, type, title, body, is_read) values ('${u("tA")}', '${u("sA")}', 'info', 'QX_A_bell', 'QX_A_bell news', false)`);
    const issues = [];
    let down = true;
    await page.route((x) => x.pathname === "/api/notifications", (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : r.fallback()));
    const bell = page.getByTestId("bell-button").first();
    await bell.click();
    await settle(page, 900);
    if (!(await page.getByTestId("load-failed").count())) issues.push("the list couldn't be read, and the bell says there is nothing");
    down = false;
    await page.getByTestId("load-failed").getByRole("button").click({ timeout: 2000 }).catch(async () => { await bell.click(); await bell.click(); });
    const row = page.getByTestId("bell-notification").filter({ hasText: "QX_A_bell" }).first();
    await row.waitFor();
    if (!/Non lu/.test(await row.innerText())) issues.push(`unread is only a colour: "${await row.innerText()}"`);
    if ((await bell.getAttribute("aria-expanded")) !== "true") issues.push("the bell doesn't say it is open");
    await page.keyboard.press("Escape");
    await settle(page, 300);
    if (await page.getByTestId("bell-notification").count()) issues.push("Escape doesn't close it");
    else if ((await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) !== "bell-button") issues.push(`Escape: the keyboard is at "${await place(page)}"`);
    c.__problems.length = 0;
    await c.close();
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("a read that fails inside a box: search never says a person isn't there, the ownership box doesn't wait forever, and a payment is never recorded on another student's balance", async () => {
    const issues = [];
    const fail = (page, rx, s = { down: true }) => { page.route((x) => rx.test(x.pathname), (r) => (s.down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }) : r.fallback())); return s; };
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    {
      const { c, page } = await open("own", "/dashboard/admin", { dev: "iPhone 13" });
      const s = fail(page, /^\/api\/search$/);
      await page.getByTestId("search-open").first().click();
      await page.getByTestId("search-input").fill("QX_A_course1");
      await settle(page, 900);
      if (/No results|nothing/i.test(await page.getByTestId("search-palette").innerText())) issues.push("search: a failed search says there are no results");
      s.down = false;
      await page.getByTestId("search-palette").getByRole("button", { name: /try again/i }).click({ timeout: 2500 }).catch(() => issues.push("search: no Try again"));
      c.__problems.length = 0;
      await c.close();
    }
    {
      sql(`insert into tuition_payments select (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid(), 'student_id', '${u("sA2")}'))).* from tuition_payments t where student_id = '${u("sA1")}'`); // Sue owes too
      const { c, page } = await open("own", "/dashboard/admin/accounting?tab=students", { dev: "Desktop" });
      const pay = async (id) => page.locator(`[data-testid=balance-row][data-student="${id}"]`).getByRole("button", { name: /payment/i }).click();
      const box = page.getByTestId("record-payment-dialog");
      await pay(u("sA1"));
      await page.getByTestId("rp-outstanding").waitFor();
      await page.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });
      fail(page, new RegExp(`students/${u("sA2")}/statement`));
      await pay(u("sA2"));
      await settle(page, 900);
      if (await page.locator("#rp-amount").count()) issues.push(`payment: another student's balance (${await page.getByTestId("rp-outstanding").innerText()}) is shown under ${(await box.innerText()).slice(0, 60)}`);
      c.__problems.length = 0;
      await c.close();
    }
    {
      const { c, page } = await open("superP", "/super_admin?section=schools", { dev: "Desktop" });
      const s = fail(page, /ownership-transfer$/);
      await page.locator("tr").filter({ hasText: "Alpha" }).getByRole("button", { name: /action/i }).first().click();
      await page.getByRole("menuitem", { name: /ownership/i }).first().click();
      const box = page.getByTestId("support-ownership-dialog");
      await box.waitFor();
      await settle(page, 1500);
      if (!(await box.getByTestId("load-failed").count())) issues.push(`ownership: the box waits forever: "${(await box.innerText()).slice(-80)}"`);
      else { s.down = false; await box.getByTestId("load-failed").getByRole("button").click(); await page.getByTestId("support-owner").waitFor({ timeout: 4000 }).catch(() => issues.push("ownership: Try again does nothing")); }
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  const switchTo = async (page, lang) => { await page.locator(`select:has(option[value="${lang}"]):visible`).first().selectOption(lang); await settle(page, 1200); };

  await scheck("asking for a school, making an account, answering an invitation: a failed read is not \"no request\", a late answer is not about the new web address, and what was typed survives the phone's Back button and a change of language", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    {
      const c = await newContext("iPhone SE", { lang: "en" });
      await signInScript(c, "orphan");
      const page = await newPage(c);
      page.setDefaultTimeout(12000);
      let down = true;
      await page.route((x) => x.pathname === "/api/school-requests/mine", (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }) : r.fallback()));
      await page.goto(BASE + "/onboarding/setup", { waitUntil: "load" });
      await settle(page, 1000);
      say(await page.getByTestId("load-failed").count(), "setup: a request that couldn't be read is shown as an empty form");
      down = false;
      await page.getByTestId("load-failed").getByRole("button").click({ timeout: 2000 }).catch(() => {});
      const school = page.locator("input[name=suggestedSchoolName]"), slug = page.getByTestId("slug-input"), state = page.getByTestId("slug-status");
      await school.waitFor();
      // "alpha" is taken; the answer about it comes after the one about the next address.
      let go;
      const gate = new Promise((ok) => { go = ok; });
      await page.route((x) => x.pathname === "/api/schools/slug-check" && x.searchParams.get("slug") === "alpha", async (r) => { await gate; await r.fallback(); });
      await slug.fill("alpha");
      await page.waitForTimeout(700);
      await slug.fill("quite-free-steps");
      await page.waitForTimeout(1200);
      const free = await state.innerText();
      go();
      await page.waitForTimeout(900);
      say((await state.innerText()) === free, `setup: the free address is called "${await state.innerText()}" because of the late answer about another one ("${free}" before)`);
      await school.fill("QX Steps Academy");
      await page.locator("textarea[name=reason]").fill("QX because");
      const asked = await asks(page);
      say(asked, "setup: a reload loses the form without a question");
      await switchTo(page, "fr");
      await school.waitFor();
      say((await school.inputValue()) === "QX Steps Academy" && (await page.locator("textarea[name=reason]").inputValue()) === "QX because", "setup: changing the language empties the form");
      say((await slug.inputValue()) === "quite-free-steps", `setup: the chosen web address became "${await slug.inputValue()}"`);
      await school.fill("QX Steps Academy");
      await slug.fill("quite-free-steps");
      await page.waitForTimeout(900);
      await page.getByTestId("setup-submit").click();
      await page.getByTestId("setup-code-step").waitFor();
      await page.goBack();
      await settle(page, 600);
      say(new URL(page.url()).pathname === "/onboarding/setup" && (await school.inputValue({ timeout: 1500 }).catch(() => "")) === "QX Steps Academy", `setup: Back from the code left for ${page.url()}, with everything typed`);
      if (await page.getByTestId("setup-submit").count()) {
        await page.goForward();
        await page.locator("#setup-code").fill(await codeFor(page, "orphan@x.test").catch(() => codeFor(page, ctx.emails.at(-1).to)));
        await page.getByTestId("setup-code-confirm").click();
        await settle(page, 1500);
        const n = sql(`select count(*) from school_creation_requests where suggested_school_name = 'QX Steps Academy'`).trim();
        say(n === "1", `setup: ${n} requests after Back, forward and confirming`);
        say(!(await asks(page)), "setup: still asks before leaving, although it was sent");
      }
      c.__problems.length = 0;
      await c.close();
    }
    for (const [p, box, dev] of [["/auth/register?intent=school", "input[name=email]", "iPhone SE"], ["/auth/login", "input[name=email]", "Desktop"]]) {
      const { c, page } = await open(null, p, { dev });
      await page.locator(box).fill("qx@x.test");
      await switchTo(page, "sw");
      await page.locator(box).waitFor();
      say((await page.locator(box).inputValue()) === "qx@x.test", `${p}: changing the language empties what was typed`);
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  await scheck("what a page says is true and in the reader's language: how a receipt was paid, one person online, the school's web address, and a live class that couldn't be looked up", async () => {
    const issues = [], say = (ok, what) => { if (!ok) issues.push(what); };
    {
      const { c, page } = await open("own", "/dashboard/admin", { lang: "fr" });
      const card = page.getByTestId("dash-online-now");
      await card.waitFor();
      const words = (await card.innerText()).replace(/\s+/g, " ");
      say(/\b1 personne utilise /.test(words) && /\b1 administrateur /.test(words + " "), `online now: "${words.slice(0, 90)}"`);
      await c.close();
    }
    const id = sql(`select id from tuition_ledger_entries where student_id = '${u("sA1")}' and kind = 'payment' and method = 'cash' limit 1`).trim();
    for (const [lang, word] of [["fr", /Espèces/], ["sw", /Taslimu/]]) {
      const { c, page } = await open("sA1", `/receipts/${id}`, { lang });
      const words = await page.locator("body").innerText();
      say(word.test(words) && !/\bCash\b/.test(words), `receipt in ${lang}: paid with "${/Cash/.exec(words)?.[0] ?? words.slice(0, 200)}"`);
      say((await page.locator("h1").count()) === 1, "receipt: no heading");
      await c.close();
    }
    {
      const { c, page } = await open("own", "/dashboard/admin/branding", { dev: "Desktop" });
      const shown = ((await page.locator("body").innerText()).match(/solomonquest\.\w+\/[\w/]*/g) ?? []).join(" ");
      say(shown && !/solomonquest\.(?!com\b)/.test(shown), `branding: the school's address is given as "${shown}"`);
      await c.close();
    }
    {
      const c = await newContext("iPhone 13", { lang: "fr" });
      await signInScript(c, "sA1");
      const page = await newPage(c);
      let down = true;
      await page.route((x) => x.pathname === "/api/video/sessions", (r) => (down ? r.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : r.fallback()));
      await page.goto(`${BASE}/dashboard/student/courses/${u("cA2")}/video`, { waitUntil: "load" });
      await settle(page, 1200);
      say(!(await page.getByTestId("no-live-class").count()), "live class: a server that is down is \"no class now\"");
      down = false;
      await page.getByTestId("load-failed").getByRole("button").click({ timeout: 2000 }).catch(() => issues.push("live class: no Try again"));
      await page.locator("iframe").waitFor({ timeout: 4000 }).catch(() => issues.push("live class: Try again doesn't open it"));
      say(await page.getByRole("link").count(), "live class: no way back to the course");
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });
}
