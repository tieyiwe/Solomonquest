// Several roles in one school, on screen: giving one (components/roles/RolesDialog.tsx), both lists,
// changing profile (RoleSwitch.tsx, SchoolSwitcher.tsx, ProfileMenu.tsx). `UI_FILTER="several roles:" pnpm test:ui`.
import path from "node:path";

export async function severalRolesJourneys(env) {
  const { check, expect, u, sql, ctx, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const held = (a) => sql(`select coalesce(string_agg(role::text, ',' order by role::text), '') from school_member_roles where user_id = '${u(a)}' and school_id = '${u("sA")}'`).trim();
  const give = async (a, roles, privileges) => { const r = await ctx.call("PUT", `/users/${u(a)}/roles`, "adminA", { roles, privileges, expected: held(a).split(",") }); expect(r.status === 200, `roles of ${a}: ${r.status} ${JSON.stringify(r.json)}`); };
  const using = (a) => sql(`select role from profiles where id = '${u(a)}'`).trim();
  const open = async (alias, p, dev, lang = "en") => {
    const c = await newContext(dev, { lang });
    await signInScript(c, alias);
    const page = await newPage(c);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1200);
    return { c, page };
  };
  /** Screenshot of where it got stuck, then the failure. */
  const watched = async (c, page, name, fn) => {
    try { await fn(); } catch (e) { await page.screenshot({ path: path.join(SHOTS, `several-roles-${name}-stuck.png`) }).catch(() => {}); throw new Error(e.message.split("\n")[0] + ` [at ${page.url()}; ${(c.__problems ?? []).join(" | ").slice(0, 900)}]`); } finally { await c.close(); }
  };
  const tab = (page, i) => page.getByRole("tab").nth(i).click();
  const person = (page, a) => page.getByTestId(`roles-edit-${u(a)}`).filter({ visible: true }).first();

  for (const [dev, lang, who] of [["iPhone SE", "en", "s2"], ["Desktop", "fr", "s3"]]) {
    await check(`several roles: an admin makes a student staff too, sees what it allows, confirms, and finds them in both lists (${dev}, ${lang})`, async () => {
      if (held(who) !== "student") await give(who, ["student"]);
      const { c, page } = await open("adminA", "/dashboard/admin/users", dev, lang);
      await watched(c, page, "give", async () => {
        await tab(page, 1); // Students
        await person(page, who).click({ timeout: 10000 });
        const dialog = page.getByTestId("roles-dialog");
        await dialog.getByTestId("roles-check-student").waitFor({ timeout: 8000 });
        expect(await dialog.getByTestId("roles-review-go").isDisabled(), "nothing chosen, yet it can be confirmed");
        await dialog.getByTestId("roles-check-staff").click();
        await dialog.getByTestId("roles-privileges-staff").waitFor({ timeout: 4000 }); // opens by itself
        const chat = dialog.getByTestId("roles-chat");
        expect((await chat.getAttribute("aria-checked")) === "true", "the school's setting is not where it starts");
        await chat.click();
        await audit(page, c, "choosing", { phone: dev !== "Desktop" });
        await page.screenshot({ path: path.join(SHOTS, `several-roles-choose-${dev.replace(/ /g, "")}.png`) });
        await dialog.getByTestId("roles-review-go").click();
        await dialog.getByTestId("roles-review-staff").waitFor({ timeout: 4000 });
        expect(held(who) === "student", "saved before it was confirmed");
        await audit(page, c, "reviewing", { phone: dev !== "Desktop" });
        await page.screenshot({ path: path.join(SHOTS, `several-roles-review-${dev.replace(/ /g, "")}.png`) });
        await dialog.getByTestId("roles-confirm").click();
        await dialog.waitFor({ state: "detached", timeout: 10000 });
        expect(held(who) === "staff,student", `holds ${held(who)}`);
        expect(sql(`select is_enabled from school_member_privileges where user_id = '${u(who)}' and school_id = '${u("sA")}' and role = 'staff' and feature = 'chat'`).trim() === "f", "the switch turned off was not kept");
        for (const i of [1, 2]) { // Students, Staff
          await tab(page, i);
          const badges = page.getByTestId(`roles-held-${u(who)}`).filter({ visible: true }).first();
          await badges.waitFor({ timeout: 8000 });
          expect((await badges.locator("> *").count()) === 2, `list ${i}: ${await badges.innerText()}`);
        }
        await audit(page, c, "the lists", { phone: dev !== "Desktop" });
      });
    });
  }

  await check("several roles: an admin sees that only the owner can take another admin's role away; the owner can (iPhone SE, es)", async () => {
    const had = [held("s3"), held("tA2")];
    const owner = sql(`select coalesce(owner_id::text, '') from schools where id = '${u("sA")}'`).trim();
    sql(`update schools set owner_id = '${u("adminA")}' where id = '${u("sA")}'`);
    await give("s3", ["admin"]); await give("tA2", ["admin", "teacher"]);
    try {
      for (const [by, may] of [["s3", false], ["adminA", true]]) {
        const { c, page } = await open(by, "/dashboard/admin/users", "iPhone SE", "es");
        await watched(c, page, `end-admin-${by}`, async () => {
          await page.getByTestId(`roles-edit-${u("tA2")}`).filter({ visible: true }).first().click({ timeout: 10000 });
          const box = page.getByTestId("roles-check-admin");
          await box.waitFor({ timeout: 8000 });
          expect((await box.isDisabled()) === !may, `${by}: the admin box is ${may ? "locked" : "open"}`);
          expect((await page.getByTestId("roles-row-admin").innerText()).includes("Solo el propietario") === !may, `${by}: ${await page.getByTestId("roles-row-admin").innerText()}`);
          expect(!(await page.getByTestId("roles-check-staff").isDisabled()), "the other roles are locked too");
          await audit(page, c, `the admin role, ${by}`, { phone: true });
        });
      }
    } finally {
      await give("s3", had[0].split(",")); await give("tA2", had[1].split(","));
      sql(`update schools set owner_id = ${owner ? `'${owner}'` : "null"} where id = '${u("sA")}'`);
    }
  });

  await check("several roles: leaving the dialog before confirming changes nothing", async () => {
    await give("s3", ["student"]).catch(() => {});
    const before = held("s3");
    const { c, page } = await open("adminA", "/dashboard/admin/users", "Desktop");
    await watched(c, page, "leave", async () => {
      await tab(page, 1);
      await person(page, "s3").click({ timeout: 10000 });
      await page.getByTestId("roles-check-admin").click({ timeout: 8000 });
      await page.getByTestId("roles-review-go").click();
      await page.getByTestId("roles-review-admin").waitFor({ timeout: 4000 });
      await page.keyboard.press("Escape");
      await page.getByTestId("roles-dialog").waitFor({ state: "detached", timeout: 5000 });
      expect(held("s3") === before, `now ${held("s3")}`);
      await person(page, "s3").click();
      await page.getByTestId("roles-check-admin").waitFor({ timeout: 8000 });
      expect((await page.getByTestId("roles-check-admin").getAttribute("aria-checked")) === "false", "the choice left behind came back");
    });
  });

  for (const [dev, lang] of [["iPhone SE", "pt"], ["Desktop", "en"]]) {
    await check(`several roles: they change profile, each with its own pages, and a page of the other one says so (${dev}, ${lang})`, async () => {
      await give("s2", ["student", "staff"], { staff: { chat: false } });
      await ctx.call("POST", "/me/active-role", "s2", { schoolId: u("sA"), role: "student" });
      const { c, page } = await open("s2", "/dashboard/student", dev, lang);
      await watched(c, page, "switch", async () => {
        await page.getByTestId("school-switcher").filter({ visible: true }).first().click({ timeout: 8000 });
        await page.getByTestId("switch-role-staff").waitFor({ timeout: 5000 });
        await page.screenshot({ path: path.join(SHOTS, `several-roles-switcher-${dev.replace(/ /g, "")}.png`) });
        await page.getByTestId("switch-role-staff").click();
        for (let i = 0; i < 60 && using("s2") !== "staff"; i++) await page.waitForTimeout(200);
        await settle(page, 1500); // the same address, the other profile's home
        expect(using("s2") === "staff", `using ${using("s2")}`);
        await audit(page, c, "as staff", { phone: dev !== "Desktop" });
        expect((await page.locator('a[href="/dashboard/student/quizzes"]').filter({ visible: true }).count()) === 0, "they study in their other profile, yet the study pages are in the staff menu");
        expect((await page.locator('a[href="/chat"]').filter({ visible: true }).count()) === 0, "chat is off for them as staff, yet it is in the menu");
        await page.goto(`${BASE}/dashboard/student/assignments`, { waitUntil: "load" });
        await settle(page, 1000);
        const note = page.getByTestId("studies-elsewhere").or(page.getByTestId("other-role-page")).first();
        await note.waitFor({ timeout: 8000 });
        await audit(page, c, "a study page as staff", { phone: dev !== "Desktop" });
        await note.getByRole("button").first().click();
        for (let i = 0; i < 40 && using("s2") !== "student"; i++) await page.waitForTimeout(200);
        await settle(page, 1000);
        expect(using("s2") === "student", `still ${using("s2")}`);
        expect(/\/dashboard\/student\/assignments/.test(page.url()), `went to ${page.url()}`);
        expect((await page.getByTestId("studies-elsewhere").count()) === 0, "the note is still there as a student");
      });
    });
  }

  await check("several roles: a teacher's page opened as a student asks to change profile, and the account menu changes it too", async () => {
    await give("tA2", ["student", "teacher"]).catch(() => {});
    await ctx.call("POST", "/me/active-role", "tA2", { schoolId: u("sA"), role: "student" });
    const { c, page } = await open("tA2", "/dashboard/teacher/gradebook", "Desktop");
    await watched(c, page, "other", async () => {
      await page.getByTestId("other-role-page").waitFor({ timeout: 8000 });
      expect(using("tA2") === "student", "opening the address changed the role by itself");
      await page.getByTestId("other-role-switch").click();
      await page.getByTestId("other-role-page").waitFor({ state: "detached", timeout: 12000 });
      await settle(page, 1000);
      expect(using("tA2") === "teacher" && /\/dashboard\/teacher\/gradebook/.test(page.url()), `${using("tA2")} at ${page.url()}`);
      await page.getByTestId("account-menu").first().click();
      await page.getByTestId("menu-switch-role-student").click();
      await page.waitForURL(/\/dashboard\/student/, { timeout: 12000 });
      expect(using("tA2") === "student", `using ${using("tA2")}`);
    });
  });

  await check("several roles: a tab left open in the other profile follows, instead of acting as the wrong one", async () => {
    if (held("s2") !== "staff,student") await give("s2", ["student", "staff"]);
    await ctx.call("POST", "/me/active-role", "s2", { schoolId: u("sA"), role: "staff" });
    const { c, page } = await open("s2", "/dashboard/student", "Desktop");
    await watched(c, page, "tab", async () => {
      await ctx.call("POST", "/me/active-role", "s2", { schoolId: u("sA"), role: "student" }); // the other tab
      await page.locator('a[href="/calendar"]').filter({ visible: true }).first().click();
      for (let i = 0; i < 40 && (await page.locator('a[href="/dashboard/student/assignments"]').count()) === 0; i++) await page.waitForTimeout(250);
      expect((await page.locator('a[href="/dashboard/student/assignments"]').count()) > 0, `still shows the staff menu at ${page.url()}`);
    });
  });
}
