// An answer that comes too late (tests/ui/run.mjs runs these;
// `UI_FILTER="late:" pnpm test:ui`): on a slow phone line the answer to the
// choice before can arrive after the answer to the last one. What is on the
// page must be what was chosen last, and only that.
export async function lateJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, newContext, newPage, signInScript, settle, setWorld } = env;
  const lcheck = async (name, fn) => {
    setWorld("multi");
    await check(`late: ${name}`, fn);
    setWorld("core");
  };
  const open = async (who, p, dev = "Desktop") => {
    const c = await newContext(dev);
    await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(12000);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1200);
    return { c, page };
  };
  /**
   * Holds back the first GET whose path and query match, until `release()`.
   * `earlier` makes the first choice, `later` the last one, `read` says what
   * the page shows. Once the later answer is in, the held one is let go: the
   * page must not move, and what it shows must differ from the earlier
   * choice's own answer (or the check would prove nothing).
   */
  const race = async (page, rx, earlier, later, read) => {
    await earlier();
    await settle(page, 900);
    const ofEarlier = await read();
    await later();
    await settle(page, 900);
    const ofLater = await read();
    if (ofEarlier === ofLater) throw new Error(`both choices show the same ("${ofLater.slice(0, 90)}"): nothing to tell apart`);
    let go, held = 0;
    const gate = new Promise((r) => { go = r; });
    await page.route((x) => rx.test(x.pathname + x.search), async (r) => {
      if (held || r.request().method() !== "GET") return r.fallback();
      held++;
      await gate;
      await r.fallback();
    });
    await earlier();
    await page.waitForTimeout(500);
    if (!held) throw new Error("the first choice asked nothing of the server");
    await later();
    await settle(page, 900);
    const before = await read();
    go();
    await page.waitForTimeout(1500);
    const after = await read();
    if (before !== ofLater) throw new Error(`with the first answer still on its way the last choice shows "${before.slice(0, 140)}" and not "${ofLater.slice(0, 140)}"`);
    if (after !== ofLater) throw new Error(`the late answer to the first choice replaced the last one: "${after.slice(0, 140)}" where "${ofLater.slice(0, 140)}" was chosen`);
  };
  const text = (loc) => async () => (await loc.allInnerTexts()).join(" / ").replace(/\s+/g, " ").trim();
  const pick = (page, trigger, option) => async () => {
    await trigger.click();
    await page.getByRole("option", { name: option }).first().click();
  };
  const step = (issues) => async (label, fn) => { try { await fn(); } catch (e) { issues.push(`${label}: ${e.message.split("\n").slice(0, 3).join(" ")}`); } };

  await lcheck("the school's money: Zelle payments, balances, expenses and the figures of other dates are those of the filter chosen last", async () => {
    const issues = [], one = step(issues);
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    sql(`insert into expenses (school_id, category, description, amount_cents, expense_date) values
           ('${u("sA")}', 'supplies', 'QX_A_paper', 1100, current_date), ('${u("sA")}', 'software', 'QX_A_licence', 2200, current_date)`);
    await one("Zelle", async () => {
      const { c, page } = await open("own", "/dashboard/admin/accounting?tab=zelle");
      const tab = (name) => async () => page.getByRole("tab", { name, exact: true }).click();
      await race(page, /zelle\/reports\?status=confirmed/, tab("Confirmed"), tab("To confirm"), text(page.locator("[data-testid=zelle-queue-row], .sq-card")));
      await c.close();
    });
    await one("balances", async () => {
      const { c, page } = await open("own", "/dashboard/admin/accounting?tab=students");
      const status = page.getByRole("combobox").first();
      await race(page, /accounting\/balances\?status=paid/, pick(page, status, /paid in full|^paid/i), pick(page, status, /^all/i), text(page.getByTestId("balance-row")));
      await c.close();
    });
    await one("expenses", async () => {
      const { c, page } = await open("own", "/dashboard/admin/accounting?tab=expenses");
      const cat = page.locator("#acc-cat");
      await race(page, /expenses\?.*category=supplies/, pick(page, cat, /supplies/i), pick(page, cat, /software/i), text(page.locator("tbody tr")));
      await c.close();
    });
    await one("figures", async () => {
      const { c, page } = await open("own", "/dashboard/admin/accounting?tab=overview");
      const today = new Date().toISOString().slice(0, 10);
      await page.locator("#acc-from").fill("2020-01-01");
      const to = (d) => async () => page.locator("#acc-to").fill(d);
      await race(page, /accounting\/summary\?.*to=2020-01-31/, to("2020-01-31"), to(today), text(page.locator("[data-testid^=pl-]").first()));
      await c.close();
    });
    expect(issues.length === 0, issues.join("\n     "));
  });

  await lcheck("a class list, students at risk and the activity log are those of the class or filter chosen last", async () => {
    const issues = [], one = step(issues);
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    sql(`insert into platform_audit_log (school_id, action, performed_by, details) values ('${u("sA")}', 'user_suspended', '${u("own")}', '{}'), ('${u("sA")}', 'course_created', '${u("own")}', '{}'); update courses set teacher_id = '${u("tA")}' where id = '${u("cA1")}'`);
    await one("roll", async () => {
      const { c, page } = await open("tA", "/dashboard/teacher/attendance", "iPhone 13");
      const course = page.locator("#att-course");
      await race(page, new RegExp(`courses/${u("cA2")}/attendance/roll`), pick(page, course, /QX_A_course2/), pick(page, course, /QX_A_course1/), text(page.getByTestId("roll-row")));
      await c.close();
    });
    await one("activity log", async () => {
      const { c, page } = await open("own", "/dashboard/admin/audit-log");
      const a = page.locator("#audit-action");
      await race(page, /activity-log\?.*action=user_suspended/, pick(page, a, /suspended/i), pick(page, a, /course created/i), text(page.locator("tbody tr")));
      await c.close();
    });
    expect(issues.length === 0, issues.join("\n     "));
  });

  await lcheck("the platform's console: what deleting an account takes, and usage, are of the person and the days chosen last", async () => {
    const issues = [], one = step(issues);
    await one("delete preview", async () => {
      const { c, page } = await open("superP", "/super_admin?section=users");
      await page.getByRole("textbox", { name: /search/i }).first().fill("alpha");
      const row = (name) => page.locator("tr").filter({ hasText: name }).getByRole("button", { name: "Delete", exact: true });
      const of = (name) => async () => {
        await page.keyboard.press("Escape");
        await page.locator("[role=alertdialog], [role=dialog]").first().waitFor({ state: "detached" }).catch(() => {});
        await row(name).first().click();
      };
      const box = page.locator("[role=alertdialog], [role=dialog]");
      await race(page, new RegExp(`users/${u("tA")}/delete-preview`), of("Tom Alpha"), of("Sam Alpha"), text(box));
      await c.close();
    });
    await one("usage", async () => {
      sql(`update tuition_ledger_entries set paid_on = current_date - 20`);
      const { c, page } = await open("superP", "/super_admin?section=usage");
      const days = page.locator("select").filter({ has: page.locator("option[value='90']") });
      await race(page, /super-admin\/usage\?days=7/, async () => days.selectOption("7"), async () => days.selectOption("90"), text(page.locator("tbody tr")));
      await c.close();
    });
    expect(issues.length === 0, issues.join("\n     "));
  });

  await lcheck("the server is busy for a minute (503, 429): who is signed in stays on the page they opened and is told so, with Try again (it sent them to the sign-in page)", async () => {
    const issues = [];
    for (const [status, lang] of [[503, "en"], [500, "fr"], [429, "sw"]]) {
      const c = await newContext("iPhone SE", { lang });
      await signInScript(c, "sA1");
      const page = await newPage(c);
      let down = true;
      await page.route((x) => x.pathname === "/api/auth/me", (r) => (down ? r.fulfill({ status, contentType: "application/json", body: '{"error":"Service temporarily unavailable. Please try again."}' }) : r.fallback()));
      await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
      const wait = page.getByTestId("waiting-for-network");
      await wait.waitFor({ timeout: 12000 }).catch(() => {});
      if (!(await wait.count())) issues.push(`${status}: ${new URL(page.url()).pathname}${new URL(page.url()).search}`);
      else {
        if (/offline|hors ligne|nje ya mtandao/i.test(await wait.innerText())) issues.push(`${status}: says there is no signal: ${await wait.innerText()}`);
        down = false;
        await wait.getByRole("button").click();
        await page.waitForLoadState("load");
        await settle(page, 1200);
        if (new URL(page.url()).pathname !== "/dashboard/student/assignments" || !(await page.locator("main h1").count())) issues.push(`${status}: Try again doesn't open the page: ${page.url()}`);
      }
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });
}
