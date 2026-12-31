// A teacher invited with courses, on screen: chosen in the invitation or in the course's own form,
// given when they accept, and there the first time they sign in (components/admin/InviteCourses.tsx,
// AcceptInvitePage.tsx, components/tour/tourData.tsx). `UI_FILTER="invited teacher:" pnpm test:ui`.
import path from "node:path";

export async function inviteCoursesJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const C1 = "00000000-0000-4000-8000-0000000e3c01", C2 = "00000000-0000-4000-8000-0000000e3c02";
  const teacherOf = (id) => sql(`select coalesce((select email from auth.users where id = c.teacher_id), '') from courses c where c.id = '${id}'`).trim();
  const clean = (mail) => sql(`delete from courses where id in ('${C1}', '${C2}'); delete from invitations where email = '${mail}'; delete from notifications where user_id in (select id from auth.users where email = '${mail}'); delete from platform_audit_log where performed_by in (select id from auth.users where email = '${mail}'); delete from school_memberships where user_id in (select id from auth.users where email = '${mail}'); delete from profiles where id in (select id from auth.users where email = '${mail}'); delete from auth.users where email = '${mail}'`);

  /** The tour's card; a new account is first asked for its language. */
  const tourOf = async (page) => {
    const card = page.locator("[style*='blur'] > div").first(), ask = page.getByRole("dialog").first();
    await ask.waitFor({ timeout: 15000 });
    if (!(await card.count())) { await ask.screenshot({ path: path.join(SHOTS, "invite-courses-asked-first.png") }); await ask.locator("button").last().click(); }
    await card.waitFor({ timeout: 15000 });
    return card;
  };

  for (const [dev, lang] of [["iPhone SE", "en"], ["Desktop", "es"], ["iPhone SE", "fr"]]) {
    await check(`invited teacher: courses chosen in the invitation and in the course form are theirs once they accept, and the first tour shows them (${dev}, ${lang})`, async () => {
      const phone = dev !== "Desktop", mail = `qx-teach-${lang}@x.test`, shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `invite-courses-${n}-${dev.replace(/ /g, "")}-${lang}.png`) });
      clean(mail);
      sql(`insert into courses (id, school_id, title, is_published) values ('${C1}', '${u("sA")}', 'Qxalpha Greek', true), ('${C2}', '${u("sA")}', 'Qxbeta Hebrew with a rather long course name', true)`);
      const admin = await newContext(dev, { lang });
      await signInScript(admin, "adminA");
      const page = await newPage(admin);
      let guest;
      try {
        // 1. Chosen while inviting.
        await page.goto(`${BASE}/dashboard/admin/users?tab=teachers`, { waitUntil: "load" });
        await settle(page, 1000);
        await page.getByRole("tab").nth(0).click();
        const send = { en: "Send Invitation", es: "Enviar invitación", fr: "Envoyer l'invitation" }[lang];
        await page.getByRole("button", { name: { en: /^Invite Teacher/, es: /^Invitar/, fr: /^Inviter/ }[lang] }).filter({ visible: true }).first().click();
        const box = page.getByRole("dialog");
        await box.locator("input[type=email]").fill(mail);
        const pick = box.getByTestId("invite-courses");
        await pick.waitFor({ timeout: 8000 });
        const go = box.getByRole("button", { name: send });
        expect(await go.isDisabled(), "it can be sent without a course");
        const search = pick.locator("input:not([type=checkbox])");
        if (await search.count()) await search.first().fill("Qxalpha");
        await pick.locator("label", { hasText: "Qxalpha Greek" }).click();
        expect(!(await go.isDisabled()), "with a course chosen it can't be sent");
        await shot(page, "1");
        await audit(page, admin, "inviting", { phone });
        await box.getByRole("button", { name: send }).click();
        await box.waitFor({ state: "detached", timeout: 10000 });
        const inv = JSON.parse(sql(`select json_build_object('ids', course_ids, 'token', token) from invitations where email = '${mail}'`));
        expect(JSON.stringify(inv.ids) === JSON.stringify([C1]), `on the invitation: ${JSON.stringify(inv.ids)}`);
        expect(teacherOf(C1) === "", "the course has a teacher before anybody accepted");

        // 2. The other one, from the course itself.
        await page.goto(`${BASE}/dashboard/admin/courses`, { waitUntil: "load" });
        await settle(page, 1000);
        await page.getByPlaceholder({ en: /search/i, es: /buscar/i, fr: /recherch/i }[lang]).filter({ visible: true }).first().fill("Qxbeta");
        const row = page.locator("tr", { hasText: "Qxbeta" }).first();
        await row.getByRole("button", { name: { en: /edit/i, es: /editar/i, fr: /modifier/i }[lang] }).first().click();
        await page.locator("#admincourses-assign-teacher").click();
        await page.getByRole("option", { name: new RegExp(mail) }).click();
        await page.getByTestId("course-invited-note").waitFor({ timeout: 4000 });
        await shot(page, "2");
        await audit(page, admin, "the course form", { phone });
        await page.getByRole("dialog").locator("button").filter({ hasText: { en: /^Save/, es: /^Guardar/, fr: /^Enregistrer/ }[lang] }).last().click();
        await page.getByRole("dialog").waitFor({ state: "detached", timeout: 10000 });
        const both = JSON.parse(sql(`select course_ids from invitations where email = '${mail}'`));
        expect(both.length === 2 && both.includes(C2), `after the course form: ${JSON.stringify(both)}`);
        await row.getByTestId("course-invited").waitFor({ timeout: 6000, state: "attached" });

        // 3. Seen, and changed, under Invitations.
        await page.goto(`${BASE}/dashboard/admin/users`, { waitUntil: "load" });
        await settle(page, 800);
        await page.getByRole("tab").last().click();
        const link = page.getByTestId(`invite-courses-${mail}`).filter({ visible: true }).first();
        await link.waitFor({ timeout: 8000 });
        expect(/Qxalpha.*Qxbeta|Qxbeta.*Qxalpha/.test(await link.innerText()), `invitations list says: ${await link.innerText()}`);
        await link.click();
        await page.getByTestId("invite-courses-save").waitFor();
        await page.getByTestId("invite-courses").locator("[role=checkbox]").first().waitFor({ timeout: 8000 });
        expect((await page.getByTestId("invite-courses").locator("[role=checkbox][aria-checked=true]").count()) === 2, "the two courses are not ticked");
        await audit(page, admin, "changing the courses", { phone });
        await page.getByTestId("invite-courses-save").click();
        await page.getByTestId("invite-courses-save").waitFor({ state: "detached", timeout: 8000 });

        // 4. The teacher opens the link, sees the classes, and accepts.
        guest = await newContext(dev, { lang });
        const g = await newPage(guest);
        await g.goto(`${BASE}/invite/${inv.token}`, { waitUntil: "load" });
        const classes = g.getByTestId("invite-classes");
        await classes.waitFor({ timeout: 10000 });
        expect(/Qxalpha/.test(await classes.innerText()) && /Qxbeta/.test(await classes.innerText()), "the page doesn't name the classes");
        await shot(g, "3");
        await audit(g, guest, "the invitation page", { phone });
        await g.locator("input[name=firstName]").fill("Tina");
        await g.locator("input[name=lastName]").fill("Teach");
        for (const p of await g.locator("input[type=password]").all()) await p.fill("Str0ng!pass-word9");
        const phoneBox = g.locator("input[type=tel]");
        if (await phoneBox.count()) await phoneBox.first().fill("2025550123");
        // The first visit: the tour is not done yet.
        await guest.addInitScript(() => { if (!sessionStorage.getItem("__t")) { sessionStorage.setItem("__t", "1"); for (const k of Object.keys(localStorage)) if (k.startsWith("tour_done_")) localStorage.removeItem(k); } });
        const answer = g.waitForResponse((r) => /\/api\/invitations\/.*accept/.test(r.url()) && r.request().method() === "POST", { timeout: 20000 });
        await g.locator("form button[type=submit]").click();
        expect((await answer).status() === 200, `accept answered ${(await answer).status()}`);
        expect(teacherOf(C1) === mail && teacherOf(C2) === mail, `teachers: ${teacherOf(C1)} / ${teacherOf(C2)}`);

        // 5. Their first screen: the classes are there, and the tour names them.
        await g.waitForURL(/\/dashboard|\/auth\/login/, { timeout: 20000 }).catch(() => {});
        if (!/\/dashboard\/teacher/.test(g.url())) await g.goto(`${BASE}/dashboard/teacher`, { waitUntil: "load" });
        else await g.reload({ waitUntil: "load" });
        const card = await tourOf(g);
        await g.waitForTimeout(700);
        const next = card.locator("button").filter({ hasText: { en: /next|start|let/i, es: /siguiente|empez/i, fr: /suivant|commencer/i }[lang] }).last();
        await next.click();
        await g.waitForTimeout(700);
        expect(/Qxalpha/.test(await card.innerText()), `the tour's second step doesn't show the classes: ${(await card.innerText()).slice(0, 300)}`);
        await shot(g, "4");
        await audit(g, guest, "the tour", { phone });
        await g.keyboard.press("Escape");
        await card.waitFor({ state: "detached", timeout: 4000 });
        await g.locator("text=Qxalpha Greek >> visible=true").first().waitFor({ timeout: 8000 });
        await shot(g, "5");
      } catch (e) {
        for (const [c, n] of [[admin, "admin"], [guest, "guest"]]) for (const p of c?.pages?.() ?? []) await p.screenshot({ path: path.join(SHOTS, `invite-courses-stuck-${n}-${lang}.png`) }).catch(() => {});
        throw new Error(`${e.message.split("\n").slice(0, 14).join(" ")} [${[admin, guest].flatMap((c) => c?.pages?.().map((p) => p.url()) ?? []).join(" ")}]`);
      } finally { await admin.close(); await guest?.close(); clean(mail); }
    });
  }

  await check("invited teacher: one with no class yet gets a tour that says where the classes will appear", async () => {
    const who = "00000000-0000-4000-8000-0000000e3c09", mail = "qx-noclass@x.test";
    const wipe = () => sql(`delete from notifications where user_id = '${who}'; delete from school_memberships where user_id = '${who}'; delete from profiles where id = '${who}'; delete from auth.users where id = '${who}'`);
    wipe();
    sql(`insert into auth.users (id, email) values ('${who}', '${mail}');
         insert into profiles (id, email, first_name, last_name, role, school_id) values ('${who}', '${mail}', 'Nora', 'New', 'teacher', '${u("sA")}') on conflict (id) do update set first_name = 'Nora', role = 'teacher', school_id = excluded.school_id;
         insert into school_memberships (user_id, school_id, role) values ('${who}', '${u("sA")}', 'teacher') on conflict do nothing`);
    const c = await newContext("iPhone SE", { lang: "en" });
    try {
      await signInScript(c, who);
      await c.addInitScript(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("tour_done_")) localStorage.removeItem(k); });
      const page = await newPage(c);
      await page.goto(`${BASE}/dashboard/teacher`, { waitUntil: "load" });
      const card = await tourOf(page);
      await page.waitForTimeout(700);
      await card.locator("button").filter({ hasText: /next|start|let/i }).last().click();
      await page.waitForTimeout(600);
      expect(/will appear/i.test(await card.innerText()), `it says: ${(await card.innerText()).slice(0, 300)}`);
    } catch (e) { console.log(e.message.slice(0, 1800)); for (const p of c.pages()) await p.screenshot({ path: path.join(SHOTS, "invite-courses-stuck-noclass.png") }).catch(() => {}); throw e; } finally { await c.close(); wipe(); }
  });

  await check("invited teacher: a CSV of teachers needs their courses, by name or code; the rows that can't be read say why and the others go", async () => {
    const mails = ["qx-csv1@x.test", "qx-csv2@x.test", "qx-csv3@x.test"], wipe = () => sql(`delete from invitations where email like 'qx-csv%@x.test'; delete from courses where id in ('${C1}', '${C2}')`);
    wipe();
    sql(`insert into courses (id, school_id, title, code, is_published) values ('${C1}', '${u("sA")}', 'Qxalpha Greek', null, true), ('${C2}', '${u("sA")}', 'Qxbeta Hebrew', 'QX-22', true)`);
    const c = await newContext("iPhone SE", { lang: "en" });
    try {
      await signInScript(c, "adminA");
      const page = await newPage(c);
      await page.goto(`${BASE}/dashboard/admin/users`, { waitUntil: "load" });
      await settle(page, 1000);
      await page.getByRole("button", { name: /import csv/i }).filter({ visible: true }).first().click();
      const box = page.getByRole("dialog");
      await box.locator("input[type=file]").setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from(`email,role,courses\n${mails[0]},teacher,qxalpha greek; qx-22\n${mails[1]},teacher,\n${mails[2]},teacher,Qx Nowhere\n`) });
      const go = box.locator("button").filter({ hasText: /import|invite|send/i }).last();
      await page.waitForTimeout(1500);
      await go.click();
      await box.getByTestId("invite-row-result").nth(2).waitFor({ timeout: 10000 });
      const said = await box.innerText();
      expect(/needs at least one course/i.test(said) && /No course is called Qx Nowhere/.test(said), said.slice(0, 700));
      await audit(page, c, "the results", { phone: true });
      const ids = JSON.parse(sql(`select json_object_agg(email, course_ids) from invitations where email like 'qx-csv%@x.test'`));
      expect(Object.keys(ids).join() === mails[0] && ids[mails[0]].length === 2, JSON.stringify(ids));
    } finally { await c.close(); wipe(); }
  });

  for (const [dev, lang] of [["iPhone SE", "en"], ["Desktop", "es"]]) {
    await check(`former admin's invitations: the owner keeps or cancels each and all, another admin only cancels, and one sent just now says when it may go again (${dev}, ${lang})`, async () => {
      const phone = dev !== "Desktop", wipe = () => sql(`delete from invitations where email like 'qx-left%@x.test'; delete from notification_events where key like 'invitation\\_sent:%'`);
      const open = (n, role, by, extra = "") => sql(`insert into invitations (email, role, school_id, invited_by, status, token, expires_at ${extra ? ", archived" : ""}) values ('qx-left${n}@x.test', '${role}', '${u("sA")}', ${by}, 'pending', 'qx-left-token-${n}-0123456789', now() + interval '7 days' ${extra})`);
      const left = () => sql(`select coalesce(string_agg(substr(email, 8, 1) || ':' || coalesce((select email from auth.users where id = invited_by), '-'), ' ' order by email), '') from invitations where email like 'qx-left%@x.test'`).trim();
      const keep = { en: /^Keep/, es: /^Mantener/ }[lang], cancel = { en: /^Cancel/, es: /^Cancelar/ }[lang];
      wipe();
      // The teacher sent them while an admin.
      open(1, "admin", `'${u("tA")}'`); open(2, "staff", `'${u("tA")}'`); open(3, "staff", `'${u("tA")}'`, ", true"); open(4, "staff", "null");
      const c = await newContext(dev, { lang }), c2 = await newContext(dev, { lang });
      try {
        await signInScript(c2, "adminP2");
        const other = await newPage(c2);
        await other.goto(`${BASE}/dashboard/admin/users?tab=invitations`, { waitUntil: "load" });
        const seen = other.getByTestId("invites-review");
        await seen.waitFor({ timeout: 15000 });
        expect(await seen.locator("li").count() === 4 && !(await seen.getByRole("button", { name: keep }).count()), "another admin is offered to keep them");
        await seen.getByTestId("invite-review-qx-left3@x.test").getByRole("button", { name: cancel }).click();
        const sure = other.locator("[role=dialog], [role=alertdialog]").last();
        await sure.locator("button").last().waitFor();
        await sure.getByRole("button", { name: { en: /^Delete/, es: /^Eliminar/ }[lang] }).last().click();
        await other.getByTestId("invite-review-qx-left3@x.test").waitFor({ state: "detached", timeout: 15000 });
        expect(!/3:/.test(left()), `still there: ${left()}`);

        await signInScript(c, "adminA");
        const page = await newPage(c);
        await page.goto(`${BASE}/dashboard/admin/users?tab=invitations`, { waitUntil: "load" });
        const box = page.getByTestId("invites-review");
        await box.waitFor({ timeout: 15000 });
        const first = await box.locator("li").first().innerText();
        expect(/qx-left1/.test(first) && await box.getByTestId("invites-review-admin").isVisible(), `the admin role first, with its warning: ${first}`);
        await page.screenshot({ path: path.join(SHOTS, `invites-review-${dev.replace(/ /g, "")}-${lang}.png`), fullPage: true });
        await audit(page, c, "the invitations to look at", { phone });
        await box.getByTestId("invite-review-qx-left2@x.test").getByRole("button", { name: keep }).click();
        await page.getByTestId("invite-review-qx-left2@x.test").waitFor({ state: "detached", timeout: 15000 });
        expect(/2:adminA@x\.test/i.test(left()), `kept: ${left()}`);
        // The rest at once: kept in one language, cancelled in the other.
        if (lang === "en") await page.getByTestId("invites-review-keep-all").click();
        else {
          await page.getByTestId("invites-review-cancel-all").click();
          await page.locator("[role=dialog], [role=alertdialog]").last().getByRole("button", { name: /^Eliminar/ }).last().click();
        }
        await box.waitFor({ state: "detached", timeout: 15000 });
        expect(lang === "en" ? /1:adminA@x\.test 2:adminA@x\.test 4:adminA@x\.test/i.test(left()) : /^2:adminA@x\.test$/i.test(left()), `after all: ${left()}`);

        // Sent just now: the list says from when it may go again.
        sql(`insert into notification_events (key) values ('invitation_sent:${u("sA")}:staff:-:qx-left2@x.test')`);
        await page.reload({ waitUntil: "load" });
        const hint = page.getByTestId("invite-send-again").first();
        await hint.waitFor({ timeout: 15000 });
        expect({ en: /Can be sent again from \d/, es: /enviar de nuevo desde las \d/ }[lang].test(await hint.innerText()), await hint.innerText());
      } catch (e) { for (const x of [c, c2]) for (const p of x.pages()) await p.screenshot({ path: path.join(SHOTS, `invites-review-stuck-${lang}.png`) }).catch(() => {}); throw e; } finally { await c.close(); await c2.close(); wipe(); }
    });
  }

  await check("signing up with an address that has an account: the same words and page as for a new one, and our server is told of each", async () => {
    const seen = [];
    // What Supabase answers: a new address, a known one (confirmation on), a known one (confirmation off).
    const user = { id: "00000000-0000-4000-8000-0000000e3caa", aud: "authenticated", email: "x@x.test", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} };
    for (const [mail, status, body] of [["qx-new@x.test", 200, { ...user, identities: [{ id: "1" }] }], ["qx-known@x.test", 200, { ...user, identities: [] }], ["qx-off@x.test", 422, { code: 422, error_code: "user_already_exists", msg: "User already registered" }]]) {
      const c = await newContext("iPhone SE", { lang: "es" });
      try {
        const page = await newPage(c);
        const told = [];
        await page.route("**/auth/v1/signup*", (r) => r.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) }));
        await page.route("**/api/auth/sign-up-notice", (r) => { told.push(r.request().postDataJSON()); return r.continue(); });
        await page.goto(`${BASE}/auth/register?intent=school`, { waitUntil: "load" });
        await page.locator("input[name=firstName]").fill("Ana"); await page.locator("input[name=lastName]").fill("Ruiz");
        await page.locator("input[name=email]").fill(mail);
        if (await page.locator("input[name=phone]").count()) await page.locator("input[name=phone]").fill("+15550100200");
        await page.locator("input[name=password]").fill("Qx-long-pass-2026");
        await page.locator("form button[type=submit]").click();
        const toast = page.locator("[data-sonner-toast]").first();
        await toast.waitFor({ timeout: 15000 });
        const words = (await toast.innerText()).trim();
        await page.waitForURL(/\/auth\/login/, { timeout: 15000 });
        await page.waitForTimeout(500);
        expect(told.length === 1 && told[0].email === mail && told[0].locale === "es" && Object.keys(told[0]).length === 2, JSON.stringify(told));
        seen.push(`${words} ${new URL(page.url()).pathname}${new URL(page.url()).search}`);
      } finally { await c.close(); }
    }
    expect(new Set(seen).size === 1 && /Te enviamos un correo/.test(seen[0]), seen.join(" | "));
  });
}
