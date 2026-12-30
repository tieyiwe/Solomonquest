// A half-filled form when the account's school is changed in another tab or on
// the phone (lib/formKeeper.ts): it stays for the school it was written in,
// goes back into the same form there, and is never seen, sent or left behind
// anywhere else. `UI_FILTER="half-filled:" pnpm test:ui`.
import path from "node:path";
import { measure } from "./measure.mjs";

export async function keptJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit, setWorld } = env;
  const one = (q) => sql(q).trim();
  const SLUG = { sA: "alpha", sB: "beta" };
  const PROGRAMS = "/dashboard/admin/programs";
  const kcheck = async (name, fn) => {
    setWorld("multi");
    await check(`half-filled: ${name}`, async () => {
      for (const who of ["own", "mx"]) await ctx.call("POST", "/me/active-school", who, { schoolId: u("sA") });
      const open = [];
      const browser = async (who, { dev = "Desktop", lang = "en" } = {}) => {
        const c = await newContext(dev, { lang });
        c.setDefaultTimeout(12000);
        open.push(c);
        if (who) await signInScript(c, who);
        const tab = async (p) => {
          const page = await newPage(c);
          page.writes = [];
          page.on("request", (r) => { if (r.method() !== "GET" && new URL(r.url()).pathname.startsWith("/api/")) page.writes.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ""}`); });
          await page.goto(BASE + p, { waitUntil: "load" });
          await settle(page, 1200);
          return page;
        };
        return { c, tab };
      };
      try { await fn(browser); } catch (e) {
        for (const c of open) for (const [i, p] of c.pages().entries()) await p.screenshot({ path: path.join(SHOTS, `kept-fail-${Date.now() % 100000}-${i}.png`) }).catch(() => {});
        throw new Error(`${e.message} ${(e.stack ?? "").match(/kept\.mjs:\d+/g)?.slice(0, 2).join(" ") ?? ""}`);
      } finally { for (const c of open) await c.close(); }
    });
    setWorld("core");
  };
  const switchTo = async (page, school) => {
    await page.locator('[data-testid="school-switcher"]:visible').first().click();
    await page.getByTestId(`switch-school-${SLUG[school]}`).click();
    await settle(page, 1500);
  };
  const inSchool = (page, name) => page.waitForFunction((n) => [...document.querySelectorAll('[data-testid="current-school-name"]')].some((e) => e.getBoundingClientRect().width > 0 && e.textContent.trim() === n) && !document.querySelector("[data-testid=school-switch-cover]"), name, { timeout: 15000 });
  const stored = (page) => page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([k]) => k.startsWith("sq_kept_forms:"))));
  const create = (page) => page.locator('[data-sq-action="new-program"]').click();
  const f = (page, id) => page.locator(`#adminprograms-${id}`);
  const until = async (read, want, what) => {
    let now;
    for (let i = 0; i < 100; i++) { now = await read(); if (now === want) return; await new Promise((r) => setTimeout(r, 200)); }
    throw new Error(`${what}: "${now}", not "${want}"`);
  };
  const fill = async (page) => {
    await create(page);
    await f(page, "program-name").fill("Evening Bible School");
    await f(page, "start").pressSequentially("02012027");
    await f(page, "end").pressSequentially("11302027");
    await f(page, "description").fill("Two evenings a week.\nFor \"working\" people.");
    await page.getByRole("dialog").getByRole("switch").last().click();
  };
  const sent = (page) => page.writes.filter((w) => /Evening|programs/.test(w) && !/me\/online/.test(w));

  await kcheck("a new program at Alpha, the school changed in another tab: kept, not in Beta, back in Alpha as it was, nothing sent by itself; after saving it is gone", async (browser) => {
    const { tab } = await browser("own");
    const a = await tab(PROGRAMS), b = await tab("/dashboard/admin");
    await fill(a);
    await switchTo(b, "sB");
    await a.bringToFront();
    await inSchool(a, "Beta");
    await a.getByText(/is kept on this device\. It comes back when you return to Alpha/).waitFor();
    expect((await stored(a)).includes("Evening Bible School"), "nothing was kept");
    // Beta: not in the same form, not on the page.
    for (const page of [a, b]) {
      await page.evaluate((p) => { history.pushState(null, "", p); dispatchEvent(new PopStateEvent("popstate")); }, PROGRAMS);
      await settle(page, 1200);
      await create(page);
      await page.waitForTimeout(1500);
      expect((await f(page, "program-name").inputValue()) === "" && (await f(page, "description").inputValue()) === "" && !(await page.content()).includes("Evening Bible"), "Alpha's form is in Beta");
      expect(!(await page.locator("[data-testid=kept-form]").count()), "Beta offers Alpha's form");
      await page.keyboard.press("Escape");
      await settle(page, 400);
    }
    expect(!sent(a).length && !sent(b).length, "sent by itself: " + [...sent(a), ...sent(b)].join("\n"));
    // Back.
    await switchTo(a, "sA");
    const note = a.getByTestId("kept-form");
    await note.waitFor();
    await note.getByTestId("kept-form-show").click();
    await note.getByText("Two evenings a week").waitFor();
    expect(/Two evenings a week/.test(await note.innerText()), "the note doesn't show what was written");
    await a.screenshot({ path: path.join(SHOTS, "kept-note.png") });
    await note.getByTestId("kept-form-open").click();
    await settle(a, 1000);
    expect(new URL(a.url()).pathname.endsWith(PROGRAMS), a.url());
    await create(a);
    await until(() => f(a, "description").inputValue(), "Two evenings a week.\nFor \"working\" people.", "the description");
    await a.getByText("What you were writing is back in the form.").waitFor();
    const now = { name: await f(a, "program-name").inputValue(), start: await f(a, "start").inputValue(), end: await f(a, "end").inputValue(), on: await a.getByRole("dialog").getByRole("switch").last().getAttribute("aria-checked") };
    expect(JSON.stringify(now) === JSON.stringify({ name: "Evening Bible School", start: "2027-02-01", end: "2027-11-30", on: "false" }), JSON.stringify(now));
    expect(!sent(a).length && (await stored(a)) === "[]", "sent, or still kept: " + sent(a).join("\n") + (await stored(a)));
    await a.screenshot({ path: path.join(SHOTS, "kept-back.png") });
    // Changed again before it is sent: kept again. Then sent: gone.
    await switchTo(b, "sB");
    await a.bringToFront();
    await inSchool(a, "Beta");
    await switchTo(a, "sA");
    await a.getByTestId("kept-form-open").click();
    await settle(a, 800);
    await create(a);
    await until(() => f(a, "program-name").inputValue(), "Evening Bible School", "the second time");
    await a.getByText("What you were writing is back in the form.").waitFor();
    await a.getByRole("dialog").getByRole("button", { name: /create/i }).last().click();
    await f(a, "program-name").waitFor({ state: "detached" });
    expect(one(`select string_agg(s.name || ':' || p.name || ':' || p.is_active, ',') from programs p join schools s on s.id = p.school_id where p.name like 'Evening%'`) === "Alpha:Evening Bible School:false", "programs: " + one(`select string_agg(s.name || ':' || p.name, ',') from programs p join schools s on s.id = p.school_id where p.name like 'Evening%'`));
    await switchTo(b, "sB");
    await a.bringToFront();
    await inSchool(a, "Beta");
    expect((await stored(a)) === "[]", "a form that was sent is kept: " + (await stored(a)));
    await switchTo(a, "sA");
    await a.waitForTimeout(1200);
    expect(!(await a.getByTestId("kept-form").count()), "offered again after it was sent");
  });

  await kcheck("changed on the phone: the refused save keeps the form; what goes back in goes into the same program's form, never another's; Discard throws it away", async (browser) => {
    const p = (n) => one(`insert into programs (id, school_id, name, start_date, end_date, is_active) values (gen_random_uuid(), '${u("sA")}', '${n}', '2027-01-10', '2027-12-10', true) returning id`).split("\n")[0].trim();
    p("QX_A_One"); p("QX_A_Two");
    const { tab } = await browser("own");
    const a = await tab(PROGRAMS);
    const edit = async (name) => { await a.getByRole("button", { name: new RegExp(`edit.*${name}`, "i") }).first().click(); await f(a, "description").waitFor(); await settle(a, 900); };
    await edit("QX_A_One");
    await f(a, "description").fill("Only about the first program");
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sB") });
    await a.getByRole("dialog").getByRole("button", { name: /save/i }).last().click();
    await inSchool(a, "Beta");
    expect((await stored(a)).includes("Only about the first program") && one(`select count(*) from programs where description like 'Only about%'`) === "0", "kept: " + (await stored(a)));
    await switchTo(a, "sA");
    await a.getByTestId("kept-form-open").click();
    await settle(a, 800);
    await edit("QX_A_Two");
    await a.waitForTimeout(2500);
    expect((await stored(a)).includes("Only about the first"), "gone from the device already");
    expect((await f(a, "description").inputValue()) === "", "went into another program's form");
    await a.keyboard.press("Escape");
    await settle(a, 400);
    await edit("QX_A_One");
    await until(() => f(a, "description").inputValue(), "Only about the first program", "the right program");
    await settle(a, 1200);
    // Once more, and thrown away.
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sB") });
    await a.getByRole("dialog").getByRole("button", { name: /save/i }).last().click();
    await inSchool(a, "Beta");
    await switchTo(a, "sA");
    await a.getByTestId("kept-form-discard").click();
    expect((await stored(a)) === "[]", "discarded and still there");
  });

  await kcheck("passwords and search words are never kept; signing out takes the form away, and another account on the device never sees it", async (browser) => {
    const { c, tab } = await browser("own");
    const a = await tab("/profile"), b = await tab("/dashboard/admin");
    await a.locator("#myprofilepage-current-password").fill("My0ldSecret!");
    await a.locator("#myprofilepage-new-password").fill("MyN3wSecret!");
    const s = await tab(PROGRAMS);
    await s.locator("main input:visible").first().fill("searching for something");
    const p = await tab(PROGRAMS);
    await fill(p);
    await switchTo(b, "sB");
    await p.bringToFront();
    await inSchool(p, "Beta");
    await a.bringToFront();
    await a.waitForTimeout(1500);
    const all = await p.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    expect(all.includes("Evening Bible School") && !/Secret!|searching for/.test(all), "kept what it mustn't: " + (await stored(p)));
    expect(all.includes(`sq_kept_forms:${u("own")}:${u("sA")}`), "not under the account and school");
    // Somebody else on this device, with the storage as it is: the other admin of Alpha sees nothing of it.
    const other = await browser("mx");
    await other.c.addInitScript((x) => { for (const [k, v] of JSON.parse(x)) if (k.startsWith("sq_kept_forms:")) localStorage.setItem(k, v); }, all);
    const o = await other.tab(PROGRAMS);
    await o.waitForTimeout(1000);
    expect(!(await o.getByTestId("kept-form").count()), "another account is offered it");
    await create(o);
    await o.waitForTimeout(1500);
    expect((await f(o, "program-name").inputValue()) === "", "another account's form has it");
    // Signed out.
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await b.bringToFront();
    await b.goto(BASE + "/profile", { waitUntil: "load" });
    await settle(b, 800);
    await b.getByRole("button", { name: /sign out|log out/i }).first().click();
    await b.waitForURL(/\/$|login|auth/, { timeout: 12000 }).catch(() => {});
    await until(() => stored(b), "[]", "after signing out");
    void c;
  });

  for (const slow of [1, 12]) await kcheck(`a choice from a list on a phone${slow > 1 ? `, ${slow} times slower` : ""}, in Portuguese and at 320px: kept and put back, the note fits the screen`, async (browser) => {
    const { tab } = await browser("own", { dev: "iPhone SE", lang: "pt" });
    const a = await tab(PROGRAMS);
    await create(a);
    await f(a, "program-name").fill("Evening Bible School");
    await a.getByTestId("prerequisite-on").click();
    const picker = a.getByRole("dialog").getByRole("combobox").first();
    const was = (await picker.count()) ? (await picker.innerText()).trim() : null;
    let choice = null;
    if (was !== null) {
      await picker.click();
      const option = a.getByRole("option").last();
      choice = (await option.innerText()).trim();
      await option.click();
      expect((await picker.innerText()).trim() === choice, "the choice wasn't taken");
      // What the page sends by itself at that moment (the sign-in's record, a code for the address) saved nothing.
      await a.evaluate(() => Promise.all([fetch("/api/activity-log", { method: "POST", body: "{}" }), fetch("/api/me/email-verification/send-code", { method: "POST", body: "{}" })]).then(() => {}));
    }
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sB") });
    await a.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 300000; window.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    await inSchool(a, "Beta");
    await a.getByText(/fica guardado neste dispositivo/).waitFor();
    await ctx.call("POST", "/me/active-school", "own", { schoolId: u("sA") });
    await a.goto(BASE + "/dashboard/admin", { waitUntil: "load" });
    const note = a.getByTestId("kept-form");
    await note.waitFor();
    await settle(a, 800);
    const m = await measure(a);
    expect(m.overflow <= 0 && !m.off.length, `the note: ${m.overflow} ${m.off.join("; ")}`);
    await a.screenshot({ path: path.join(SHOTS, "kept-phone.png") });
    if (slow > 1) await (await a.context().newCDPSession(a)).send("Emulation.setCPUThrottlingRate", { rate: slow });
    await note.getByTestId("kept-form-open").click();
    await settle(a, 800);
    await create(a);
    await until(() => f(a, "program-name").inputValue(), "Evening Bible School", "the name");
    if (choice !== null) await until(async () => (await picker.innerText()).trim(), choice, "the choice");
    await a.getByText("O que você estava escrevendo está de volta no formulário.").waitFor();
    void audit;
  });
}
