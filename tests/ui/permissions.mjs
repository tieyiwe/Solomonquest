// Role Permissions, on screen: the Settings page (components/roles/RolePermissions.tsx) and what each switch
// of "what may be done" takes off the pages. `UI_FILTER="permissions:" pnpm test:ui`.
// Which areas disappear from the menus is in run.mjs ("Role Permissions in the browser").
import path from "node:path";

export async function permissionsJourneys(env) {
  const { check, expect, u, sql, ctx, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const set = async (role, feature, enabled) => { const r = await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, feature, enabled }); expect(r.status === 200, `${role} ${feature}: ${r.status}`); };
  const normal = async () => { for (const role of ["teacher", "student", "staff", "parent"]) { const r = await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, reset: true }); expect(r.status === 200, `reset ${role}`); } };
  const essay = "0d0d0d0d-0000-4000-8000-00000000e55a";
  const saved = (role, f) => sql(`select coalesce((select is_enabled::text from role_permissions where school_id = '${u("sA")}' and role = '${role}' and feature = '${f}'), 'normal')`).trim();
  const open = async (alias, p, dev = "Desktop", lang = "en") => {
    const c = await newContext(dev, { lang });
    await signInScript(c, alias);
    const page = await newPage(c);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1200);
    return { c, page };
  };
  const goto = async (page, p) => { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1200); };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `permissions-${name}.png`), fullPage: true }).catch(() => {});
  const until = async (fn, what) => { for (let i = 0; i < 40; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 200)); } throw new Error(what); };
  const shown = (page, sel) => page.locator(sel).filter({ visible: true }).count();

  for (const [dev, lang] of [["Desktop", "en"], ["iPhone SE", "es"], ["iPhone SE", "fr"]]) {
    await check(`permissions: the page says what each role sees, does and only reads; an extra goes on, a change can be put back to normal (${dev}, ${lang})`, async () => {
      await normal();
      const { c, page } = await open("adminA", "/dashboard/admin/settings", dev, lang);
      try {
        const state = (f) => page.getByTestId(`perm-${f}`).getAttribute("data-state");
        await page.getByTestId("perm-chat").waitFor();
        expect((await state("announcements_post")) === "checked" && (await state("announcements_school")) === "unchecked" && (await state("student_contact_info")) === "unchecked", "a teacher's normal settings");
        await audit(page, c, `teacher ${lang}`, { phone: dev !== "Desktop" });
        await page.getByTestId("perm-announcements_school").click();
        await until(() => saved("teacher", "announcements_school") === "true", "the extra isn't saved");
        await page.getByTestId("perm-changed-announcements_school").waitFor();
        // Students: announcements and grades are for reading.
        await page.getByTestId("perm-role-student").click();
        expect((await page.getByTestId("perm-announcements_post").count()) === 0 && (await page.getByTestId("perm-viewonly-announcements").count()) === 1, "students may post announcements?");
        expect((await page.getByTestId("perm-viewonly-grades").count()) === 0, "grades: sharing is on");
        await page.getByTestId("perm-grades_share").click();
        await page.getByTestId("perm-viewonly-grades").waitFor();
        await page.getByTestId("perm-chat").click();
        await until(() => saved("student", "chat") === "false", "chat off isn't saved");
        expect(await page.getByTestId("perm-chat_send").isDisabled(), "sending in a chat that is off");
        await shot(page, `student-${dev.replace(" ", "")}-${lang}`);
        await audit(page, c, `student ${lang}`, { phone: dev !== "Desktop" });
        for (const r of ["staff", "parent", "admin"]) { await page.getByTestId(`perm-role-${r}`).click(); await settle(page, 200); await audit(page, c, `${r} ${lang}`, { phone: dev !== "Desktop" }); }
        // Back to normal, for students alone.
        await page.getByTestId("perm-role-student").click();
        await page.getByTestId("perm-reset").click();
        await page.getByTestId("perm-reset-yes").click();
        await until(() => saved("student", "chat") === "normal" && saved("student", "grades_share") === "normal", "not back to normal");
        await until(async () => (await state("chat")) === "checked", "the switch still shows off");
        expect(saved("teacher", "announcements_school") === "true", "the teachers' too");
        await page.reload(); await settle(page, 1200);
        expect((await state("announcements_school")) === "checked", "gone after a reload");
      } catch (e) { await shot(page, `page-${lang}-stuck`); throw e; } finally { await c.close(); await normal(); }
    });
  }

  await check("permissions: a student who may only read: no box to write in, no new chat, no hand-in; the page itself stays", async () => {
    await normal();
    const ch = (await ctx.call("POST", "/chat/channels", "tA", { type: "private", name: "PM reading", memberIds: [u("s1"), u("s2")] })).json;
    const said = await ctx.call("POST", `/chat/channels/${ch?.id}/messages`, "tA", { content: "PM read this" });
    expect(ch?.id && said.status < 300, `a group and a message: ${JSON.stringify(ch)} ${said.status} ${JSON.stringify(said.json)}`);
    sql(`insert into assignments (id, course_id, title, points_possible, is_published, due_date) values ('${essay}', '${u("cA")}', 'PM essay', 10, true, now() + interval '3 days') on conflict (id) do nothing`);
    const topic = (await ctx.call("POST", "/forum/topics", "tA", { title: "PM topic", content: "x", courseId: u("cA"), course_id: u("cA") })).json;
    const look = async () => {
      const { c, page } = await open("s1", `/chat?channel=${ch.id}`);
      const seen = {};
      await page.getByText("PM read this").filter({ visible: true }).first().waitFor({ timeout: 10_000 }).catch(async (e) => { await shot(page, "chat-stuck"); throw e; });
      seen.composer = await shown(page, "textarea"); seen.readOnly = await shown(page, '[data-testid="read-only-note"]');
      seen.call = await shown(page, 'button[aria-label="Start a video call"], button:has-text("Video call")');
      await shot(page, `chat-${seen.readOnly ? "read" : "write"}`);
      await goto(page, "/dashboard/student/assignments");
      seen.essay = await shown(page, "text=PM essay"); seen.submit = await shown(page, 'button:has-text("Submit")');
      await goto(page, "/messages"); seen.compose = await shown(page, 'button[aria-label="Compose a new message"], button:has-text("Compose")');
      if (topic?.id) { await goto(page, `/forum/topics/${topic.id}`); seen.topic = await shown(page, "text=PM topic"); seen.reply = await shown(page, "form textarea"); }
      await c.close();
      return seen;
    };
    try {
      const before = await look();
      expect(before.composer && !before.readOnly && before.call && before.essay && before.submit && before.compose && before.topic && before.reply, `normally: ${JSON.stringify(before)}`);
      for (const f of ["chat_send", "chat_start", "assignments_submit", "messages_send", "forum_post"]) await set("student", f, false);
      const after = await look();
      expect(!after.composer && after.readOnly && !after.call && after.essay && !after.submit && !after.compose && after.topic && !after.reply, `reading only: ${JSON.stringify(after)}`);
    } finally { await normal(); }
  });

  await check("permissions: a teacher who may only look: marks, course, roll and lists can be read, not changed; with the extra, they post to the whole school from their home page", async () => {
    await normal();
    const look = async () => {
      const { c, page } = await open("tA", `/dashboard/teacher/courses/${u("cA")}`), seen = {};
      await page.getByRole("tab", { name: "Modules" }).click(); await page.getByTestId("modules-manager").waitFor();
      seen.newModule = await shown(page, 'button:has-text("New module")'); seen.modules = await shown(page, '[data-testid="modules-manager"]');
      await goto(page, "/dashboard/teacher/assignments"); seen.newAssignment = await shown(page, '[data-sq-action="new-assignment"]');
      await goto(page, "/dashboard/teacher/attendance"); seen.markAll = await shown(page, '[data-testid="mark-all-present"]'); seen.roll = await shown(page, '[data-testid="roll-row"]');
      seen.mark = await page.locator('[data-testid="mark-present"]').first().isEnabled().catch(() => null);
      await goto(page, "/dashboard/teacher"); seen.school = await shown(page, "text=School announcements");
      await audit(page, c, "teacher home", { phone: false });
      await c.close(); return seen;
    };
    try {
      const before = await look();
      expect(before.modules && before.newModule && before.newAssignment && before.markAll && before.roll && before.mark && !before.school, `normally: ${JSON.stringify(before)}`);
      for (const f of ["course_content", "assignments_manage", "attendance_take"]) await set("teacher", f, false);
      await set("teacher", "announcements_school", true);
      const after = await look();
      expect(after.modules && !after.newModule && !after.newAssignment && !after.markAll && after.roll && after.mark === false && after.school, `looking only: ${JSON.stringify(after)}`);
    } finally { await normal(); }
  });

  await check("permissions: a parent's page and menu follow the parents' own switches", async () => {
    await normal();
    const look = async () => {
      const { c, page } = await open("p1", "/dashboard/parent", "iPhone SE");
      await page.getByText("Tuition").filter({ visible: true }).first().waitFor();
      const seen = { grades: await shown(page, "text=Recent grades"), report: await shown(page, 'a[href^="/reports/students/"]'), calendar: await shown(page, 'a[href="/calendar"]'), attendance: await shown(page, "text=/Attendance/") };
      await shot(page, `parent-${seen.grades ? "normal" : "less"}`);
      await audit(page, c, "parent", { phone: true });
      await goto(page, "/calendar"); seen.off = await shown(page, '[data-testid="feature-off"]'); seen.home = await shown(page, '[data-testid="feature-off"] a[href="/dashboard/parent"]');
      c.__problems = c.__problems.filter((p) => !/ 403 /.test(p));
      await c.close(); return seen;
    };
    try {
      const before = await look();
      expect(before.grades && before.report && before.calendar && before.attendance && !before.off, `normally: ${JSON.stringify(before)}`);
      for (const f of ["grades", "calendar", "attendance"]) await set("parent", f, false);
      const after = await look();
      expect(!after.grades && !after.report && !after.calendar && !after.attendance && after.off && after.home, `switched off: ${JSON.stringify(after)}`);
    } finally { await normal(); }
  });

  await check("permissions: attendance off for students: their progress report has none (no figure, column or history), and is there again once it is on", async () => {
    await normal();
    const look = async () => {
      const { c, page } = await open("s1", `/reports/students/${u("s1")}`);
      try {
        await page.getByText("Average grade").first().waitFor();
        const seen = await page.locator("main").innerText();
        expect(!(c.__problems ?? []).length, `problems: ${(c.__problems ?? []).join(" | ")}`);
        return /^attendance/im.test(seen); // (the page's own description names it in passing)
      } finally { await c.close(); }
    };
    try {
      expect(await look(), "normally there");
      await set("student", "attendance", false);
      expect(!(await look()), "attendance is still in the report");
    } finally { await normal(); }
  });
}
