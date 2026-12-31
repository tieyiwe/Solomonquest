// Several roles as people live with them: the notice, the switcher that appears while the app is open, a role taken
// away, a change that isn't saved, long course lists. `UI_FILTER="roles used:" pnpm test:ui`.
import path from "node:path";

export async function rolesUsedJourneys(env) {
  const { check, expect, u, sql, ctx, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const sA = () => u("sA");
  const held = (a) => sql(`select coalesce(string_agg(role::text, ',' order by role::text), '') from school_member_roles where user_id = '${u(a)}' and school_id = '${sA()}'`).trim();
  const give = async (a, roles, extra = {}) => { const r = await ctx.call("PUT", `/users/${u(a)}/roles`, "adminA", { roles, expected: held(a).split(","), ...extra }); expect(r.status === 200, `roles of ${a}: ${r.status} ${JSON.stringify(r.json)}`); };
  const using = (a) => sql(`select role from profiles where id = '${u(a)}'`).trim();
  const until = async (fn, what, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; ) { if (await fn()) return; await new Promise((r) => setTimeout(r, 200)); } throw new Error(what); };
  const open = async (alias, p, dev = "Desktop", lang = "en") => {
    const c = await newContext(dev, { lang });
    await signInScript(c, alias);
    const page = await newPage(c);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1200);
    return { c, page };
  };
  const seen = (page, id) => page.getByTestId(id).filter({ visible: true }).first();
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `roles-used-${name}.png`) }).catch(() => {});
  const watched = async (c, page, name, fn) => {
    try { await fn(); } catch (e) { await shot(page, `${name}-stuck`); throw new Error(`${e.message.split("\n").slice(0, 3).join(" ")} [at ${page.url()}; ${(c.__problems ?? []).join(" | ").slice(0, 600)}]`); } finally { await c.close(); }
  };

  for (const [dev, lang] of [["iPhone 13", "en"], ["Desktop", "fr"]]) {
    await check(`roles used: given a second role while the app is open, the notice's way to change profile is there without a reload (${dev}, ${lang})`, async () => {
      const { c, page } = await open("s2", "/dashboard/student", dev, lang);
      await watched(c, page, "notice", async () => {
        expect((await page.getByTestId("school-switcher").count()) === 0, "a switcher with one role");
        await give("s2", ["student", "staff"]);
        await until(() => sql(`select count(*) from notifications where user_id = '${u("s2")}' and type = 'role_changed'`).trim() === "1", "no notice");
        await page.locator('[data-testid="bell-button"], a[href="/notifications"]').filter({ visible: true }).first().click();
        await page.waitForTimeout(1500);
        await shot(page, `notice-${lang}`);
        await seen(page, "school-switcher").waitFor({ timeout: 6000 });
      });
    });
  }

  await check("roles used: the owner gives themself a second role, and can change to it without a reload", async () => {
    const { c, page } = await open("adminA", "/dashboard/admin/users?tab=admins");
    await watched(c, page, "owner", async () => {
      await seen(page, `roles-edit-${u("adminA")}`).click();
      await page.getByTestId("roles-check-teacher").click();
      await page.getByTestId("roles-review-go").click();
      await page.getByTestId("roles-confirm").click();
      await page.getByTestId("roles-dialog").waitFor({ state: "detached" });
      expect(held("adminA") === "admin,teacher", held("adminA"));
      await seen(page, "school-switcher").waitFor({ timeout: 6000 });
      await seen(page, "school-switcher").click();
      await page.getByTestId("switch-role-teacher").waitFor({ timeout: 4000 });
    });
  });

  await check("roles used: a role taken away while its page is open: they go on in the other one, and it doesn't say they did it themselves", async () => {
    await give("tA2", ["teacher", "student"]);
    const { c, page } = await open("tA2", "/dashboard/teacher/gradebook");
    await watched(c, page, "taken", async () => {
      expect(using("tA2") === "teacher", using("tA2"));
      await give("tA2", ["student"]);
      await page.locator('a[href="/dashboard/teacher/attendance"]').filter({ visible: true }).first().click();
      await page.waitForURL(/\/dashboard\/student/, { timeout: 12000 });
      await page.waitForTimeout(500);
      const said = await page.locator("[data-sonner-toast]").allInnerTexts();
      await shot(page, "taken");
      expect(!said.some((s) => /another tab|another device/i.test(s)), `it says: ${said.join(" / ")}`);
      expect(said.length > 0, "nothing is said");
    });
  });

  await check("roles used: Role Permissions: a switch that couldn't be saved goes back, also with no signal; the one tapped next stays", async () => {
    const { c, page } = await open("adminA", "/dashboard/admin/settings");
    await watched(c, page, "unsaved", async () => {
      const state = (f) => page.getByTestId(`perm-${f}`).getAttribute("data-state");
      await page.getByTestId("perm-chat").waitFor();
      await c.setOffline(true);
      await page.getByTestId("perm-chat").click();
      await page.waitForTimeout(4000);
      await shot(page, "unsaved");
      expect((await state("chat")) === "checked", "no signal: chat still shows off, though nothing was saved");
      await c.setOffline(false);
      // Slow answers: the second is tapped before the first is saved.
      await settle(page, 800);
      let n = 0;
      await page.route(/\/api\/permissions$/, async (r) => { if (r.request().method() !== "PUT") return r.fallback(); const me = n++; await new Promise((ok) => setTimeout(ok, me === 0 ? 900 : 2200)); return r.fallback(); });
      const tones = [];
      await page.getByTestId("perm-forum").click();
      await page.getByTestId("perm-messages").click();
      for (let i = 0; i < 16; i++) { tones.push(await state("messages")); await page.waitForTimeout(200); }
      await page.waitForTimeout(1200);
      expect((await state("messages")) === "unchecked" && (await state("forum")) === "unchecked", "not both off in the end");
      expect(!tones.includes("checked"), `the second switch jumped back while the first was saved: ${tones.join()}`);
    });
  });

  await check("roles used: two admins change the same person's privileges: the second is told, and nothing the first chose is undone unseen", async () => {
    await give("s2", ["student", "staff"]);
    const own = (f) => sql(`select coalesce((select is_enabled::text from school_member_privileges where user_id = '${u("s2")}' and school_id = '${sA()}' and role = 'staff' and feature = '${f}'), 'normal')`).trim();
    const { c, page } = await open("adminA", "/dashboard/admin/users?tab=staff");
    await watched(c, page, "two-admins", async () => {
      await seen(page, `roles-edit-${u("s2")}`).click();
      await page.getByTestId("roles-open-staff").click();
      await page.getByTestId("roles-forum").click();
      const r = await ctx.call("PUT", `/users/${u("s2")}/roles`, "adminP2", { roles: ["student", "staff"], expected: ["student", "staff"], privileges: { staff: { chat: false } } });
      expect(r.status === 200 && own("chat") === "false", `the other admin: ${r.status} ${own("chat")}`);
      await page.getByTestId("roles-review-go").click();
      await page.getByTestId("roles-confirm").click();
      await page.waitForTimeout(2500);
      await shot(page, "two-admins");
      expect(own("chat") === "false", `chat, switched off by the other admin a moment ago, is ${own("chat")} again`);
    });
  });

  await check("roles used: a teacher's invitation with 200 courses, some of the same name", async () => {
    sql(`insert into courses (id, school_id, title, term, is_published, teacher_id) select ('00000000-0000-4000-8000-0000000e4' || lpad(g::text, 3, '0'))::uuid, '${sA()}', case when g <= 2 then 'Qx Same name' else 'Qx Course ' || g end, case g when 1 then 'Fall 2026' when 2 then 'Spring 2027' end, true, case when g > 150 then '${u("tA")}'::uuid end from generate_series(1, 200) g`);
    const { c, page } = await open("adminA", "/dashboard/admin/users", "iPhone SE");
    await watched(c, page, "many", async () => {
      await page.getByRole("button", { name: /^Invite Teacher/ }).filter({ visible: true }).first().click();
      const pick = page.getByTestId("invite-courses");
      await pick.locator("label").nth(20).waitFor();
      await audit(page, c, "200 courses", { phone: true });
      await pick.locator("input:not([type=checkbox])").first().fill("same name");
      await page.waitForTimeout(400);
      await shot(page, "many");
      const rows = await pick.locator("label").allInnerTexts();
      expect(rows.length === 2, `${rows.length} rows`);
      expect(rows[0] !== rows[1], `two courses that can't be told apart: ${JSON.stringify(rows)}`);
    });
  });

  await check("roles used: deleting several people says who also has another role here, before it is confirmed", async () => {
    await give("s2", ["student", "staff"]);
    const { c, page } = await open("adminA", "/dashboard/admin/users?tab=students");
    await watched(c, page, "bulk-delete", async () => {
      const box = (name) => page.locator("tbody tr").filter({ hasText: name }).locator("[role=checkbox], input[type=checkbox]").first();
      await box("Sid NotEnrolled").click();
      await page.getByTestId("bulk-users-delete").click();
      await page.getByRole("dialog").waitFor();
      expect((await page.getByTestId("bulk-delete-several-roles").count()) === 0, "warned about someone with one role");
      await page.keyboard.press("Escape");
      await box("Sue Two").click();
      await page.getByTestId("bulk-users-delete").click();
      await page.getByRole("dialog").waitFor();
      const said = await page.getByTestId("bulk-delete-several-roles").innerText({ timeout: 4000 });
      expect(/Sue Two/.test(said) && /Staff/.test(said) && !/Sid/.test(said), said);
      await shot(page, "bulk-delete");
    });
  });

  await check("roles used: someone active in two roles is one person in Activity's count, and the school's log says what they did in words", async () => {
    await give("tA2", ["teacher", "student"]);
    for (const role of ["teacher", "student"]) {
      const { c } = await open("tA2", role === "teacher" ? "/dashboard/teacher" : "/dashboard/student");
      await c.close();
      await ctx.call("POST", "/me/active-role", "tA2", { schoolId: sA(), role: role === "teacher" ? "student" : "teacher" });
    }
    const { c, page } = await open("adminA", "/dashboard/admin/activity");
    await watched(c, page, "activity", async () => {
      const list = page.getByTestId("activity-people");
      await list.waitFor();
      const names = await list.locator("li").allInnerTexts();
      expect(names.filter((n) => /Tia Other/.test(n)).length === 2, `not listed under both roles: ${names.join(" / ")}`);
      const said = await page.getByText(/people in this period/).first().innerText();
      expect(said.startsWith("2 "), `Tia and the admin: "${said}"`);
      await page.goto(BASE + "/dashboard/admin/analytics", { waitUntil: "load" });
      await page.getByText("Activity Log").first().scrollIntoViewIfNeeded();
      await settle(page, 1200);
      const text = await page.locator("body").innerText();
      expect(!/user\.role/.test(text) && /Changed profile/.test(text), `a code on the page: ${(text.match(/user\.\w+/g) ?? []).join()}`);
    });
  });

  await check("roles used: Roles and privileges on a 320px phone with 150% text, in French: the switches have room, and no button covers a name", async () => {
    const { c, page } = await open("adminA", "/dashboard/admin/users?tab=students", "iPhone SE", "fr");
    await watched(c, page, "large-text", async () => {
      await page.addStyleTag({ content: "html{font-size:150% !important}" });
      await seen(page, `roles-edit-${u("s3")}`).click();
      await page.getByTestId("roles-check-staff").click();
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="roles-row-staff"]');
        const name = document.createRange(); name.selectNodeContents(row.querySelector("label"));
        const a = name.getBoundingClientRect(), b = row.querySelector('[data-testid="roles-open-staff"]').getBoundingClientRect();
        let list = row.parentElement;
        return { room: list.clientHeight / innerHeight, covers: a.right > b.left + 1 && a.left < b.right && a.bottom > b.top + 1 && a.top < b.bottom, wide: document.documentElement.scrollWidth - innerWidth };
      });
      await shot(page, "large-text");
      expect(m.room >= 0.4 && !m.covers && m.wide <= 0, JSON.stringify(m));
      await page.getByTestId("roles-review-go").click();
      await page.getByTestId("roles-confirm").click();
      await page.getByTestId("roles-dialog").waitFor({ state: "detached" });
      expect(held("s3") === "student,staff" || held("s3") === "staff,student", held("s3"));
    });
  });

  await check("roles used: what a teacher was writing when their profile was changed on the phone is kept for the teacher, not shown to the student", async () => {
    await give("tA2", ["teacher", "student"]);
    await ctx.call("POST", "/me/active-role", "tA2", { schoolId: sA(), role: "teacher" });
    const { c, page } = await open("tA2", `/dashboard/teacher/courses/${u("cA2")}`);
    await watched(c, page, "kept", async () => {
      const box = () => page.locator('input[placeholder="Title"]').filter({ visible: true }).first();
      await box().fill("Bring your atlas on Monday");
      await page.waitForTimeout(800);
      await ctx.call("POST", "/me/active-role", "tA2", { schoolId: sA(), role: "student" });
      await page.locator("textarea").filter({ visible: true }).first().fill("The page numbers are on the board.");
      await page.getByRole("button", { name: /^(Post|Publish)/ }).filter({ visible: true }).first().click();
      await page.waitForURL(/\/dashboard\/student/, { timeout: 12000 });
      await settle(page, 1200);
      expect(!/Bring your atlas/.test(await page.locator("body").innerText()), "shown in the student's profile");
      expect(sql(`select count(*) from announcements where title like 'Bring your atlas%'`).trim() === "0", "posted from the wrong profile");
      await seen(page, "school-switcher").click();
      await page.getByTestId("switch-role-teacher").click();
      await page.waitForURL(/\/dashboard\/teacher/, { timeout: 12000 });
      await page.goto(`${BASE}/dashboard/teacher/courses/${u("cA2")}`, { waitUntil: "load" });
      await settle(page, 1500);
      await shot(page, "kept");
      const v = await box().inputValue();
      const offered = await page.locator("body").innerText();
      expect(/Bring your atlas/.test(v + offered), `gone: ${offered.slice(-300)}`);
    });
  });
}
