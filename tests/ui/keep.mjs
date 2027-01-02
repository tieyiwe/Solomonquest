// What is kept, and what stands in the way of a deletion, where a person
// clicks: the password and e-mail cards during a View as, deleting a quiz or
// assignment students worked on and the admins' copy, a school's books before
// and after its deletion, a super admin's delete of an account, and the
// console's people search. `UI_FILTER="keep:" pnpm test:ui`.
import path from "node:path";
import { measure } from "./measure.mjs";
import { tokenFor } from "../realstack/harness.mjs";

const Q = "55555555-5555-4555-8555-555555555551", Q1 = "55555555-5555-4555-8555-555555555552", AS = "55555555-5555-4555-8555-555555555553", REC = "55555555-5555-4555-8555-555555555554";
export async function keepJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  const one = (q) => sql(q).trim();
  const kcheck = (name, fn) => check(`keep: ${name}`, async () => {
    sql(`update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex')`);
    globalThis.__resetReauth?.();
    await fn();
  });
  const as = async (who, fn, { dev = "Desktop", lang = "en" } = {}) => {
    const c = await newContext(dev, { lang });
    c.setDefaultTimeout(12000);
    await signInScript(c, who);
    const go = async (p) => { const page = await newPage(c); await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1000); return page; };
    try { await fn(go, c); } catch (e) {
      for (const [i, p] of c.pages().entries()) await p.screenshot({ path: path.join(SHOTS, `keep-fail-${who}-${Date.now() % 100000}-${i}.png`) }).catch(() => {});
      throw new Error(`${e.message} ${(e.stack ?? "").match(/keep\.mjs:\d+/g)?.slice(0, 2).join(" ") ?? ""}`);
    } finally { await c.close(); }
  };
  const fits = async (page, c, what, phone) => {
    await audit(page, c, what, { phone });
    const m = await measure(page);
    expect(m.overflow <= 0 && !m.off.length, `${what}: ${m.overflow} ${m.off.join("; ")}`);
  };
  const quiz = () => sql(`insert into quizzes (id, course_id, title, is_published) values ('${Q}', '${u("cA")}', 'Cells', true);
    insert into quiz_questions (id, quiz_id, type, question, options, correct_answer, points) values ('${Q1}', '${Q}', 'multiple_choice', 'What is it?', '[{"id":"a","text":"A cell"},{"id":"b","text":"A stone"}]', '"a"', 2);
    insert into quiz_attempts (quiz_id, student_id, status, score, submitted_at, answers, graded_answers) values ('${Q}', '${u("s1")}', 'graded', 100, now(), '{"${Q1}":"a"}', '[{"question_id":"${Q1}","submitted_answer":"a","score":2,"max_score":2}]')`);
  const essay = () => sql(`insert into assignments (id, course_id, title, instructions, points_possible, is_published) values ('${AS}', '${u("cA")}', 'Long essay', 'Write a page', 20, true);
    insert into submissions (assignment_id, student_id, content, grade, feedback, status) values ('${AS}', '${u("s1")}', 'My essay', 17, 'Well done', 'graded')`);
  const books = (school) => sql(`insert into tuition_payments (school_id, student_id, amount_cents, payment_method, status) values ('${u(school)}', '${u("s1")}', 10000, 'full', 'pending');
    insert into tuition_ledger_entries (school_id, student_id, amount_cents, kind, method, receipt_number) values ('${u(school)}', '${u("s1")}', 4000, 'payment', 'cash', 'R-1')`);
  const refundOwed = (who = "s2") => sql(`with a as (insert into student_applications (school_id, applicant_id, status) values ('${u("sA")}', '${u(who)}', 'under_review') returning id)
    insert into admission_payments (school_id, application_id, payer_kind, payer_name, student_name, due_when, registration_cents, status, paid_at, refund_cents) select '${u("sA")}', id, 'applicant', 'Pay Er', 'Sue Two', 'approval', 5000, 'refund_owed', now(), 5000 from a`);
  const confirmDelete = async (page, email, title) => {
    const box = page.getByTestId("delete-work-dialog");
    await box.getByTestId("delete-work-confirm").click();
    const secret = box.getByTestId("delete-work-secret");
    await secret.waitFor();
    expect((await secret.getAttribute("type")) === "password" && /1 student has work on it \(1 graded\)/.test(await box.innerText()), `what is lost: ${await box.innerText()}`);
    expect(await box.getByTestId("delete-work-confirm").isDisabled(), "deletes without the password");
    await secret.fill("nope");
    await secret.press("Enter");
    await box.getByRole("alert").filter({ hasText: "isn't right" }).waitFor();
    await secret.fill(`pw-${email}`);
    await secret.press("Enter");
    await box.waitFor({ state: "detached" });
    await page.getByText(`"${title}" was deleted.`).first().waitFor();
  };

  await kcheck("during a View as, the profile has no password or e-mail card, and leaving ends the view's sign-in", () => as("adminA", async (go, c) => {
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("s1"));
    const own = await go("/profile");
    expect((await own.locator('input[type="password"]').count()) > 0, "no password card on one's own profile");
    await own.close();
    const page = await go("/dashboard/admin/users");
    await page.getByRole("tab", { name: /students/i }).click();
    await page.locator("tr", { hasText: "Sam One" }).first().getByRole("button").last().click();
    await page.getByRole("menuitem", { name: /^view as$/i }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /view as sam one/i }).click();
    await page.waitForURL(/\/dashboard\/student/);
    await page.goto(BASE + "/profile", { waitUntil: "load" });
    await page.getByTestId("profile-language").waitFor();
    await settle(page);
    expect((await page.locator('input[type="password"], input[type="email"]:not([disabled])').count()) === 0, "a password or e-mail can be typed for the viewed person");
    expect(one(`select count(*) from view_as_sessions where user_id = '${u("s1")}' and ended_at is null`) === "1", "no open view");
    await page.getByTestId("view-as-banner").getByRole("button").first().click();
    await page.waitForURL(/\/dashboard\/admin/);
    for (let i = 0; i < 20 && one(`select count(*) from view_as_sessions where user_id = '${u("s1")}' and ended_at is null`) !== "0"; i++) await page.waitForTimeout(250);
    expect(one(`select count(*) from view_as_sessions where user_id = '${u("s1")}' and ended_at is null`) === "0", "leaving left the view open");
  }));

  await kcheck("a View as the server ends (the student joined another school) takes the admin back to their own account and says so, in the reader's language; the log names both", () => as("adminA", async (go, c) => {
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("s1"));
    const page = await go("/dashboard/admin/users");
    await page.getByRole("tab", { name: /students/i }).click();
    await page.locator("tr", { hasText: "Sam One" }).first().getByRole("button").last().click();
    await page.getByRole("menuitem", { name: /^view as$/i }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /view as sam one/i }).click();
    await page.waitForURL(/\/dashboard\/student/);
    await settle(page);
    const view = one(`select session_id from view_as_sessions where user_id = '${u("s1")}' and ended_at is null`);
    sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sB")}', 'student') on conflict do nothing;
      insert into platform_audit_log (action, actor_id, performed_by, school_id, metadata) values ('user.role_changed', '${u("s1")}', '${u("s1")}', '${u("sA")}', '{"view_as":"${view}"}')`);
    await page.waitForTimeout(2200);
    await page.reload({ waitUntil: "load" }).catch(() => {});
    await page.waitForURL(/\/dashboard\/admin/, { timeout: 20000 });
    await page.getByText("This view has ended. You are back in your own account.").first().waitFor();
    expect(!(await page.getByTestId("view-as-banner").count()), "the banner of the view is still there");
    await page.goto(BASE + "/dashboard/admin/audit-log", { waitUntil: "load" });
    const who = page.getByTestId("audit-view-as").first();
    await who.waitFor();
    expect(/viewing as Sam One/.test(await who.innerText()), await who.innerText());
    await fits(page, c, "activity log with a view's entry", false);
  }));

  await kcheck("from a View as nobody signs in to another account: the viewed person's sign-in was kept on this device in the viewer's place", () => as("adminA", async (go, c) => {
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("tA"));
    // Staff and admins have "Switch school" in their account menu; so does anyone with a saved account.
    const mine = JSON.stringify([{ schoolId: u("sA"), schoolName: "Alpha", userId: u("adminA"), role: "admin", email: "adminA@x.test", access_token: "mine", refresh_token: "mine" }]);
    const page = await go("/dashboard/admin/users");
    await page.evaluate((v) => localStorage.setItem("sq_linked_schools", v), mine);
    await page.getByRole("tab", { name: /teachers/i }).click();
    await page.locator("tr", { hasText: "Tom Teach" }).first().getByRole("button").last().click();
    await page.getByRole("menuitem", { name: /^view as$/i }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /view as tom teach/i }).click();
    await page.waitForURL(/\/dashboard\/teacher/);
    await settle(page);
    await page.getByTestId("account-menu").first().click();
    await page.getByTestId("menu-switch-school").click();
    await page.getByRole("button", { name: /log in to another/i }).click();
    await page.locator("#switch-email").fill("adminB@x.test");
    await page.locator("#switch-password").fill("pw-adminB@x.test");
    await page.locator("#switch-password").press("Enter");
    await page.getByText("Go back to your own account first").first().waitFor();
    expect((await page.evaluate(() => localStorage.getItem("sq_linked_schools"))) === mine, "the viewed person's sign-in was saved on this device");
  }));

  await kcheck("a link that carries a stranger's sign-in doesn't move a signed-in teacher into the stranger's account; their own link, and one opened with nobody signed in, work", () => as("tA", async (go, c) => {
    const link = (who) => `#access_token=${tokenFor(who)}&refresh_token=r-${who}&expires_in=3600&token_type=bearer&type=signup`;
    const me = (page) => page.evaluate(() => { const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x)); return k ? JSON.parse(localStorage.getItem(k)).user?.id ?? null : null; });
    const page = await go(`/dashboard/teacher${link("s3")}`);
    await settle(page, 1500);
    expect((await me(page)) === u("tA"), `the teacher is now signed in as ${await me(page)}`);
    await page.getByText("You are still signed in to your own account").first().waitFor();
    expect(!page.url().includes("access_token"), "the stranger's sign-in is still in the address");
    const own = await go(`/dashboard/teacher${link("tA")}`);
    expect((await me(own)) === u("tA") && !(await own.getByText("You are still signed in to your own account").count()), "their own link");
  }));

  await kcheck("a teacher deletes a graded quiz and assignment with their password; the admin finds both with the answers, grade and feedback, and downloads them", async () => {
    quiz(); essay();
    await as("tA", async (go) => {
      const page = await go("/dashboard/teacher/quiz-builder");
      await page.getByText("Cells", { exact: true }).first().click();
      await page.getByTestId("quiz-delete").click();
      await confirmDelete(page, "tA@x.test", "Cells");
      const list = await go(`/dashboard/teacher/courses/${u("cA")}/assignments`);
      const del = { name: /^delete$/i };
      await list.locator("div,tr", { hasText: "Long essay" }).filter({ has: list.getByRole("button", del) }).last().getByRole("button", del).last().click();
      await confirmDelete(list, "tA@x.test", "Long essay");
      expect(one(`select (select count(*) from quizzes where id = '${Q}') + (select count(*) from assignments where id = '${AS}')`) === "0", "still there");
    });
    await as("adminA", async (go, c) => {
      const page = await go("/dashboard/admin/deleted-work");
      const list = page.getByTestId("deleted-work-list");
      await list.waitFor();
      expect(/Cells/.test(await list.innerText()) && /Long essay/.test(await list.innerText()) && /Tom Teach/.test(await list.innerText()), await list.innerText());
      await fits(page, c, "deleted work", false);
      await list.locator("li", { hasText: "Cells" }).getByTestId("deleted-work-open").click();
      const it = page.getByTestId("deleted-work-one");
      await it.waitFor();
      expect(/Sam One/.test(await it.innerText()) && /What is it\?/.test(await it.innerText()) && /Answer: A cell/.test(await it.innerText()) && /100%/.test(await it.innerText()), await it.innerText());
      const [file] = await Promise.all([page.waitForEvent("download"), page.getByTestId("deleted-work-download").click()]);
      expect(/\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
      await page.goto(BASE + "/dashboard/admin/deleted-work", { waitUntil: "load" });
      await page.getByTestId("deleted-work-list").locator("li", { hasText: "Long essay" }).getByTestId("deleted-work-open").click();
      await page.getByTestId("deleted-work-student").waitFor();
      expect(/17 \/ 20[\s\S]*My essay[\s\S]*Well done/.test(await page.getByTestId("deleted-work-one").innerText()), await page.getByTestId("deleted-work-one").innerText());
    });
    await as("adminA", async (go, c) => {
      const page = await go("/dashboard/admin/deleted-work");
      await page.getByTestId("deleted-work-list").waitFor();
      await fits(page, c, "deleted work, small phone, French", true);
      await page.screenshot({ path: path.join(SHOTS, "keep-deleted-work-320.png"), fullPage: true });
      await page.getByTestId("deleted-work-open").first().click();
      await page.getByTestId("deleted-work-one").waitFor();
      await fits(page, c, "one deleted work, small phone, French", true);
    }, { dev: "iPhone SE", lang: "fr" });
    await as("tA2", async (go) => {
      const page = await go("/dashboard/admin/deleted-work");
      expect(!(await page.getByTestId("deleted-work-list").count()) && !/deleted-work/.test(page.url()), `a teacher got ${page.url()}`);
    });
  });

  await kcheck("Danger Zone: what the school owes is said and the request stays closed; the books can be downloaded; settled, it opens", async () => {
    sql(`delete from course_enrollments; delete from quizzes; delete from assignments; delete from courses where school_id = '${u("sA")}'; delete from school_memberships where school_id = '${u("sA")}' and role in ('student','teacher'); update profiles set school_id = null where role in ('student','teacher') and school_id = '${u("sA")}'`);
    books("sA"); refundOwed();
    for (const [dev, lang, phone] of [["Desktop", "en", false], ["iPhone SE", "sw", true]]) await as("adminA", async (go, c) => {
      const page = await go("/dashboard/admin/danger-zone");
      await page.getByTestId("money-owed-refund").waitFor();
      expect(/50/.test(await page.getByTestId("money-owed-refund").innerText()), await page.getByTestId("money-owed").innerText());
      expect(!(await page.getByTestId("money-owed-balance").count()), "a student's unpaid tuition stands in the way");
      const [file] = await Promise.all([page.waitForEvent("download"), page.getByTestId("books-download-payments").click()]);
      expect(/\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
      await fits(page, c, `danger zone (${dev}, ${lang})`, phone);
      await page.screenshot({ path: path.join(SHOTS, `keep-danger-${dev === "Desktop" ? 1280 : 320}.png`), fullPage: true });
      if (lang === "en") expect(await page.getByRole("button", { name: /^request deletion$/i }).isDisabled(), "can be asked for");
    }, { dev, lang });
    sql("delete from admission_payments");
    await as("adminA", async (go) => {
      const page = await go("/dashboard/admin/danger-zone");
      await page.getByTestId("books-before-deletion").waitFor();
      expect(!(await page.getByTestId("money-owed").count()) && await page.getByRole("button", { name: /^request deletion$/i }).isEnabled(), "still closed");
    });
  });

  await kcheck("a former owner without a school finds the books of their deleted school, reads and downloads them; a super admin finds them in the console; nobody else has the link", async () => {
    books("sA");
    sql(`select keep_school_money_records('${u("sA")}')`);
    sql(`delete from school_memberships where user_id = '${u("adminA")}'; update profiles set school_id = null where id = '${u("adminA")}'`);
    const read = async (page, c, what, phone) => {
      await page.getByTestId("kept-records-open").first().click();
      const it = page.getByTestId("school-records-one");
      await it.waitFor();
      expect(/Alpha/.test(await it.innerText()) && /R-1/.test(await it.innerText()) && /Sam One/.test(await it.innerText()), await it.innerText());
      await fits(page, c, what, phone);
      const [file] = await Promise.all([page.waitForEvent("download"), page.getByTestId("books-download-payments").click()]);
      expect(/\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
      await page.getByTestId("school-records-tab-balances").click();
      await page.getByTestId("school-records-rows").filter({ hasText: "60" }).waitFor();
    };
    for (const [dev, lang, phone] of [["Desktop", "en", false], ["iPhone SE", "pt", true]]) await as("adminA", async (go, c) => {
      const home = await go("/dashboard/admin");
      await home.getByTestId("no-school-records").click();
      await home.getByTestId("kept-records").waitFor();
      await fits(home, c, `kept records (${dev})`, phone);
      await read(home, c, `the books (${dev})`, phone);
      await home.screenshot({ path: path.join(SHOTS, `keep-books-${phone ? 320 : 1280}.png`), fullPage: true });
    }, { dev, lang });
    await as("superP", async (go, c) => {
      const page = await go("/super_admin?section=archive");
      await page.getByTestId("kept-records").waitFor();
      await read(page, c, "the books, super admin", false);
    });
    await as("adminB", async (go) => {
      const page = await go("/profile");
      expect(!(await page.getByTestId("profile-school-records").count()), "someone else is told of them");
      await page.goto(BASE + `/school-records?id=${one("select id from school_money_records")}`, { waitUntil: "load" });
      await page.getByTestId("load-failed").waitFor({ timeout: 20000 });
      expect(!/Sam One|R-1/.test(await page.locator("body").innerText()), "someone else reads them");
    });
  });

  await kcheck("the console lists nobody until two letters are typed; deleting an account says which schools and roles, and is closed while they own one or money is open", async () => {
    refundOwed();
    await as("superP", async (go, c) => {
      const page = await go("/super_admin?section=users");
      await page.getByTestId("people-search-hint").waitFor();
      expect(!/@x\.test/.test(await page.locator("table").first().innerText()), "people before a search");
      const box = page.getByRole("textbox", { name: /search/i }).last();
      await box.fill("s");
      await page.waitForTimeout(900);
      expect(await page.getByTestId("people-search-hint").isVisible(), "one letter lists people");
      const open = async (name, words) => {
        await box.fill(words);
        const row = page.locator("tr", { hasText: name }).first();
        await row.waitFor();
        await row.getByRole("button", { name: /^delete$/i }).click();
        const d = page.getByRole("dialog");
        await d.getByTestId("sa-delete-preview").waitFor();
        return d;
      };
      let d = await open("Ada Admin", "Ada Ad");
      expect(/Alpha: Owner, Admin/i.test(await d.innerText()) && await d.getByTestId("sa-delete-owns").isVisible() && await d.getByTestId("sa-delete-user-submit").isDisabled(), await d.innerText());
      await page.screenshot({ path: path.join(SHOTS, "keep-delete-owner.png") });
      await d.getByRole("button", { name: /cancel/i }).click();
      d = await open("Sue Two", "s2@x");
      expect(/Alpha: Student/i.test(await d.innerText()) && /Refund to give/.test(await d.innerText()) && await d.getByTestId("sa-delete-user-submit").isDisabled(), await d.innerText());
      await d.getByRole("button", { name: /cancel/i }).click();
      d = await open("Sid NotEnrolled", "sid");
      await d.getByTestId("sa-delete-user-submit").click();
      await d.waitFor({ state: "detached" });
      expect(one(`select count(*) from profiles where id = '${u("s3")}'`) === "0", "not deleted");
      await fits(page, c, "people search", false);
    });
  });

  // A page that can be opened from a link by someone who is signed in already is drawn before the
  // server has said who they are, and every page starts afresh when it does: what was typed meanwhile was gone.
  await kcheck("opened from a link while signed in, with a slow server: what is typed before the person's profile arrives stays (an invitation, a donation); a server that doesn't answer leaves no empty screen, and a visitor waits for nothing", async () => {
    sql(`insert into invitations (school_id, email, role, token, invited_by, status, expires_at) values ('${u("sB")}', 'p1@x.test', 'parent', 'slow-link-token-1', '${u("adminB")}', 'pending', now() + interval '3 days');
      insert into school_giving_settings (school_id, donations_enabled, donation_instructions) values ('${u("sA")}', true, 'Bring it to the office') on conflict (school_id) do update set donations_enabled = true, donation_instructions = 'Bring it to the office'`);
    const lost = [];
    for (const [who, link, box] of [
      ["p1", "/invite/slow-link-token-1", 'input[type="password"]'],
      ["p1", "/schools/alpha/donate", '[data-testid="donate-form"] input'],
    ]) {
      await as(who, async (_go, c) => {
        const page = await newPage(c);
        let held = 0;
        await page.route("**/api/auth/me", async (r) => { held++; await new Promise((ok) => setTimeout(ok, 1500)); await r.fallback().catch(() => {}); });
        await page.goto(BASE + link, { waitUntil: "commit" });
        const field = page.locator(box).first();
        await field.waitFor({ timeout: 15000 });
        await field.fill("12345678");
        await page.waitForTimeout(2600); // the profile is there by now
        expect(held > 0, `${link}: the profile was never asked for, so nothing was tested`);
        const kept = await page.locator(box).first().inputValue().catch(() => "(the box is gone)");
        if (kept !== "12345678") lost.push(`${link}: typed 12345678, the box holds "${kept}"`);
      }, { dev: "iPhone 13" });
    }
    expect(!lost.length, lost.join("; "));
    // The server never says who it is: the page comes all the same.
    await as("p1", async (_go, c) => {
      const page = await newPage(c);
      await page.route("**/api/auth/me", async (r) => { await new Promise((ok) => setTimeout(ok, 30000)); await r.abort().catch(() => {}); });
      const t0 = Date.now();
      await page.goto(BASE + "/schools/alpha/donate", { waitUntil: "commit" });
      await page.getByTestId("donate-form").waitFor({ timeout: 12000 });
      expect(Date.now() - t0 < 10000, `the donation page took ${Date.now() - t0} ms without the profile`);
    }, { dev: "iPhone 13" });
    // Nobody signed in: nothing to wait for, also when that request would hang.
    const c = await newContext("iPhone 13", { lang: "en" });
    try {
      const page = await newPage(c);
      let waited = false;
      await page.exposeFunction("__sawWait", () => { waited = true; });
      await page.addInitScript(() => new MutationObserver(() => { if (document.querySelector('[data-testid="who-is-coming"]')) window.__sawWait(); }).observe(document, { childList: true, subtree: true }));
      await page.goto(BASE + "/schools/alpha/donate", { waitUntil: "commit" });
      await page.getByTestId("donate-form").waitFor({ timeout: 12000 });
      expect(!waited, "a visitor who isn't signed in was shown the wait for a profile");
    } finally { await c.close(); }
  });
}
