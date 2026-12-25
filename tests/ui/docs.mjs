// The how-to articles, done to the letter (tests/ui/run.mjs runs these;
// `UI_FILTER="docs:" pnpm test:ui`): every button and menu name an SOP gives is
// on the page it sends people to, and what it promises happens.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export async function docsJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, WEB, newContext, newPage, signInScript, settle, setWorld, SHOTS } = env;
  const SOPS = JSON.parse(fs.readFileSync(path.join(WEB, "../..", "artifacts/api-server/src/sops/content/en.json"), "utf8")).sops;
  let A;
  const dcheck = async (id, name, fn) => {
    setWorld("multi");
    await check(`docs: ${id}: ${name}`, async () => {
      A = u("sA");
      const issues = [];
      const step = async (label, run) => { try { await run(); } catch (e) { issues.push(`${label}: ${e.message.split("\n").slice(0, 2).join(" ")}`); } };
      await fn({ step, sop: SOPS.find((s) => s.id === id) });
      expect(issues.length === 0, issues.join("\n     "));
    });
    setWorld("core");
  };
  const open = async (who, p, dev = "Desktop") => {
    const c = await newContext(dev, { lang: "en" });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    page.setDefaultTimeout(8000);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 900);
    return { c, page };
  };
  const rx = (s) => new RegExp(`^\\s*${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
  /** The control the article names, by its exact name. */
  const named = (root, name) => ["button", "tab", "link", "switch", "menuitem", "radio", "combobox"].map((r) => root.getByRole(r, { name: rx(name) })).reduce((a, b) => a.or(b));
  const press = async (root, name) => { const x = named(root, name).filter({ visible: true }).first(); await x.waitFor().catch(() => { throw new Error(`there is no "${name}"`); }); await x.click(); };
  const says = async (root, ...texts) => { for (const text of texts) await root.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor().catch(() => { throw new Error(`"${text}" isn't on the page`); }); };
  const until = async (page, q, want, what) => { let got; for (let i = 0; i < 40; i++) { got = sql(q).trim(); if (got === want) return; await page.waitForTimeout(150); } throw new Error(`${what}: "${got}", not "${want}"`); };
  const inAlpha = () => ctx.call("POST", "/me/active-school", "own", { schoolId: A });
  const live = () => sql(`update schools set applications_open = true, stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true, payment_instructions = 'Bring it to the office' where id = '${A}';
    delete from registration_fees where school_id = '${A}'; insert into registration_fees (school_id, amount_cents, currency) values ('${A}', 20000, 'usd');`);
  let n = 0;
  const applies = async (sponsoring) => {
    const email = `doc${++n}@x.test`, ip = { "X-Forwarded-For": `10.98.0.${n}` };
    await ctx.call("POST", "/guest-applications/send-code", null, { email, schoolId: A }, ip);
    const code = ctx.emails.filter((e) => e.to === email).at(-1).subject.match(/\b\d{6}\b/)[0];
    const v = await ctx.call("POST", "/guest-applications/verify-code", null, { email, code }, ip);
    const r = await ctx.call("POST", "/guest-applications", null, { verificationToken: v.json.verificationToken, firstName: "Doc", lastName: `Reader${n}`, schoolId: A, programId: u("progA"), locale: "en",
      ...(sponsoring ? { sponsorship: { student: { firstName: "Stella", lastName: `Doc${n}`, email: `docst${n}@x.test` }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } } : {}) }, ip);
    if (r.status !== 201) throw new Error(`applied: ${r.status} ${JSON.stringify(r.json)}`);
    return { id: sql(`select id from student_applications where school_id = '${A}' order by created_at desc limit 1`).trim(), email };
  };

  await dcheck("admin-branding", "Identity, the cover, the slug, Colors & Fonts, Hero Banner, Preview Live and Save Branding", async ({ step, sop }) => {
    await inAlpha();
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1 Identity tab first", async () => { if ((await page.getByRole("tab", { name: rx("Identity") }).getAttribute("aria-selected")) !== "true") throw new Error("Branding doesn't start on Identity"); });
    await step("2 Choose a cover", async () => { await press(page, "Choose a cover"); await page.getByRole("dialog").waitFor(); await page.keyboard.press("Escape"); });
    await step("3 URL Slug", async () => { await says(page, "URL Slug"); await page.getByLabel(/URL Slug/i).first().fill("alpha-of-the-docs"); await says(page, "Slug is available!"); });
    for (const [k, tab] of ["Colors & Fonts", "Hero Banner", "Sections", "Announcement", "Social & Links", "Custom Domain"].entries()) await step(`tab ${k}`, () => press(page, tab));
    await step("6 Preview Live, Save Branding", async () => { await named(page, "Preview Live").first().waitFor(); await press(page, "Save Branding"); await until(page, `select slug from schools where id = '${A}'`, "alpha-of-the-docs", "the slug after Save Branding"); });
    await page.goto(`${BASE}/alpha-of-the-docs`, { waitUntil: "load" });
    await step("done: opens at the slug", () => says(page, "Alpha"));
    await page.screenshot({ path: path.join(SHOTS, "docs-branding.png") });
    await c.close();
  });

  await dcheck("admin-programs-pricing", "a program with its dates, Paid with a number of installments, and the price in the list and on the apply page", async ({ step, sop }) => {
    await inAlpha(); live();
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1 Create Program", async () => {
      await press(page, "Create Program");
      const d = page.getByRole("dialog"); await d.waitFor();
      await says(d, "Program Name", "Start date", "Finish date", "Program Code", "Level");
      await d.getByLabel(/Program Name/i).fill("QX_A_docs program");
      const day = (x) => new Date(Date.now() + x * 86400e3).toISOString().slice(0, 10);
      await d.getByLabel(/Start date/i).fill(day(5)); await d.getByLabel(/Finish date/i).fill(day(200));
      await d.getByRole("button", { name: /create|save/i }).last().click();
      await until(page, `select count(*) from programs where name = 'QX_A_docs program'`, "1", "programs made");
      await settle(page, 800);
    });
    await step("3-6 the price", async () => {
      await page.getByRole("row").filter({ hasText: "QX_A_docs program" }).or(page.locator("[data-testid^=program-]").filter({ hasText: "QX_A_docs program" })).getByRole("button", { name: /free/i }).first().click();
      const d = page.getByRole("dialog"); await d.waitFor();
      await press(d, "Paid").catch(() => d.getByText("Paid", { exact: true }).first().click());
      await says(d, "Allow full payment");
      await d.locator("input[inputmode=decimal], input[type=number]").first().fill("500");
      await says(d, "installments");
      await page.screenshot({ path: path.join(SHOTS, "docs-price.png") });
      await press(d, "Save price");
      await until(page, `select amount_cents from tuition_plans t join programs p on p.id = t.program_id where p.name = 'QX_A_docs program'`, "50000", "the price saved");
      await settle(page, 800);
      await says(page, "$500");
    });
    await step("done: applicants see it", async () => { const slug = sql(`select slug from schools where id = '${A}'`).trim(); await page.goto(`${BASE}/${slug}/apply`, { waitUntil: "load" }); await says(page, "QX_A_docs program", "$500"); });
    await c.close();
  });

  await dcheck("admin-admission-payments", "After you approve, Mark as received, Approve and ask for payment, declining a paid one and I sent it back", async ({ step, sop }) => {
    await inAlpha(); live();
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1-3 the rules", async () => {
      await says(page, "Payments to complete an admission", "refundable", "Different for one program");
      const card = page.getByTestId("admission-payment-settings").or(page.locator("main")).first();
      await card.getByText(/After you approve/i).first().click();
      await press(card, "Save").catch(async () => { await card.getByRole("button", { name: /^save/i }).last().click(); });
      await until(page, `select applicant_when from admission_payment_settings where school_id = '${A}' and program_id is null`, "after_approval", "when an applicant pays");
    });
    const one = await applies(false);
    await page.goto(`${BASE}/dashboard/admin/admissions?review=${one.id}`, { waitUntil: "load" });
    await settle(page, 900);
    await step("5 Approve and ask for payment", async () => { await press(page, "Approve and ask for payment"); await until(page, `select status from student_applications where id = '${one.id}'`, "awaiting_payment", "the application after asking"); });
    await page.goto(`${BASE}/dashboard/admin/admissions?review=${one.id}`, { waitUntil: "load" });
    await settle(page, 900);
    await step("4 Mark as received enrols", async () => {
      await press(page, "Mark as received");
      const d = page.getByRole("dialog").last();
      await d.getByRole("button", { name: /mark as received|confirm|received/i }).last().click({ timeout: 2500 }).catch(() => {});
      await until(page, `select status from student_applications where id = '${one.id}'`, "approved", "the application once paid");
    });
    await step("6 declining someone who paid", async () => {
      await ctx.call("PUT", "/admissions/payment-settings", "own", { school: { applicantWhen: "with_application", sponsorWhen: "billed", sponsorRegistration: true, sponsorTuition: false, registrationRefundable: true }, programs: [] });
      const two = await applies(false);
      await page.goto(`${BASE}/dashboard/admin/admissions?review=${two.id}`, { waitUntil: "load" });
      await settle(page, 900);
      await press(page, "Mark as received");
      await page.getByRole("dialog").last().getByRole("button", { name: /mark as received|confirm|received/i }).last().click({ timeout: 2500 }).catch(() => {});
      await until(page, `select count(*) from admission_payments where application_id = '${two.id}' and status = 'paid'`, "1", "the payment marked received");
      const r = await ctx.call("PATCH", `/applications/${two.id}/status`, "own", { status: "rejected" });
      if (r.status !== 200) throw new Error(`declining: ${r.status} ${JSON.stringify(r.json)}`);
      await page.goto(`${BASE}/dashboard/admin/admissions`, { waitUntil: "load" });
      await says(page, "Refunds to send");
      await press(page, "I sent it back");
      await page.getByRole("dialog").or(page.getByRole("alertdialog")).last().getByRole("button", { name: /sent it back|confirm/i }).last().click({ timeout: 2500 }).catch(() => {});
      await until(page, `select count(*) from admission_payments where application_id = '${two.id}' and status = 'refunded'`, "1", "the refund sent");
      await settle(page, 700);
      if (await page.getByText("Refunds to send").filter({ visible: true }).count()) throw new Error("Refunds to send isn't empty");
    });
    await page.screenshot({ path: path.join(SHOTS, "docs-admission-payments.png"), fullPage: true });
    await c.close();
  });

  await dcheck("admin-sponsorships", "Allow sponsorships, the Sponsored badge, I spoke with the sponsor, approve, Active in Giving", async ({ step, sop }) => {
    await inAlpha(); live();
    sql(`delete from admission_payment_settings where school_id = '${A}'; delete from school_giving_settings where school_id = '${A}'`);
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1 Allow sponsorships", async () => { await press(page, "Allow sponsorships"); await press(page, "Save"); await until(page, `select sponsorship_enabled from school_giving_settings where school_id = '${A}'`, "t", "sponsorships switched on"); });
    await step("2-4 the application", async () => {
      const app = await applies(true);
      await page.goto(`${BASE}/dashboard/admin/admissions`, { waitUntil: "load" });
      await settle(page, 900);
      await says(page, "Sponsored");
      await page.goto(`${BASE}/dashboard/admin/admissions?review=${app.id}`, { waitUntil: "load" });
      await settle(page, 900);
      await says(page, "80%", app.email, "555");
      await press(page, "I spoke with the sponsor");
      await until(page, `select (contacted_at is not null)::text from application_sponsors where application_id = '${app.id}'`, "true", "spoken with");
      await press(page, "Approve Application");
      await until(page, `select status from student_applications where id = '${app.id}'`, "approved", "approving");
    });
    await step("5 Active", async () => { await page.goto(`${BASE}${sop.steps[4].link}`, { waitUntil: "load" }); await press(page, "Sponsorships").catch(() => {}); await says(page, "Active"); await named(page, "Change share").first().waitFor(); await named(page, "End sponsorship").first().waitFor(); });
    await c.close();
  });

  await dcheck("admin-payment-disputes", "the dispute's facts, Suspend the student and Lift the suspension", async ({ step, sop }) => {
    await inAlpha();
    sql(`insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, student_id, person_name, amount_cents, currency, reason, status, money_taken, respond_by) values ('${A}', 'dp_docs', 'pi_docs', 'tuition', '${u("sA1")}', 'Dana Docs', 4321, 'usd', 'fraudulent', 'needs_response', true, now() + interval '7 days')`);
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1 who, amount, reference", () => says(page, "Dana Docs", "$43.21", "dp_docs"));
    const suspended = `select count(*) from school_member_suspensions where user_id = '${u("sA1")}' and school_id = '${A}'`;
    await step("5 Suspend the student", async () => {
      await press(page, "Suspend the student");
      const d = page.getByRole("dialog").or(page.getByRole("alertdialog")).last(); await d.waitFor();
      await d.locator("textarea").fill("until the bank answers");
      await d.getByRole("button", { name: /suspend/i }).last().click();
      await until(page, suspended, "1", "suspended");
      await settle(page, 700);
      await press(page, "Lift the suspension");
      await page.getByRole("dialog").or(page.getByRole("alertdialog")).last().getByRole("button", { name: /lift/i }).last().click({ timeout: 2500 }).catch(() => {});
      await until(page, suspended, "0", "lifted");
    });
    await step("done: Won", async () => { sql(`update payment_disputes set status = 'won', money_taken = false, closed_at = now() where stripe_dispute_id = 'dp_docs'`); await page.reload({ waitUntil: "load" }); await says(page, "Won"); });
    await c.close();
  });

  await dcheck("admin-donations", "Allow donations, Copy link, Mark as received with thanks, It didn't arrive, the total in Accounting", async ({ step, sop }) => {
    await inAlpha();
    sql(`delete from donations where school_id = '${A}'; update schools set stripe_connect_charges_enabled = false where id = '${A}'; delete from school_giving_settings where school_id = '${A}'`);
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1 Allow donations", async () => {
      await press(page, "Allow donations");
      await page.locator("#donation-instructions").fill("Cheques to the school office");
      await press(page, "Save");
      await until(page, `select donations_enabled || '|' || donation_instructions from school_giving_settings where school_id = '${A}'`, "true|Cheques to the school office", "saved");
      await settle(page, 600);
      if ((await page.locator("#donation-instructions").inputValue()) !== "Cheques to the school office") throw new Error("the form shows something else after saving");
    });
    await step("2 Copy link", async () => { await named(page, "Copy link").first().waitFor(); });
    for (const k of [1, 2]) await ctx.call("POST", `/schools/${A}/donations`, null, { name: "Dee Docs", email: `dee${k}@x.test`, amountCents: 7700 + k, method: "other", locale: "en" }, { "X-Forwarded-For": `10.97.0.${k}` });
    await page.goto(BASE + sop.steps[2].link, { waitUntil: "load" });
    await settle(page, 900);
    await step("3 Mark as received", async () => {
      await says(page, "Waiting for the money");
      if (ctx.emails.some((e) => e.to === "dee1@x.test" && /thank/i.test(e.subject))) throw new Error("thanked before the money came");
      await press(page, "Mark as received");
      const d = page.getByRole("dialog").or(page.getByRole("alertdialog")).last();
      await d.getByRole("button", { name: /received/i }).last().click({ timeout: 2500 }).catch(() => {});
      await until(page, `select count(*) from donations where school_id = '${A}' and status = 'received'`, "1", "received");
      await settle(page, 700);
      await named(page, "Undo").first().waitFor();
    });
    await step("4 It didn't arrive", async () => {
      await page.getByRole("button", { name: /It didn.t arrive/i }).filter({ visible: true }).first().click();
      await page.getByRole("dialog").or(page.getByRole("alertdialog")).last().getByRole("button", { name: /arrive|confirm/i }).last().click({ timeout: 2500 }).catch(() => {});
      await until(page, `select count(*) from donations where school_id = '${A}' and status = 'pending'`, "0", "still waiting");
    });
    await step("done: Accounting", async () => { await page.goto(`${BASE}/dashboard/admin/accounting`, { waitUntil: "load" }); await says(page, "Donations", "$77.0"); });
    await c.close();
  });

  await dcheck("owner-allow-admins", "the card on Users, its four switches, on and off", async ({ step, sop }) => {
    await inAlpha();
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1-2 the card", () => says(page, "What other admins are allowed", "Payment details", "Web address", "School deletion", "Admission payments and sponsorship"));
    await step("3-4 on, told, off", async () => {
      const s = page.getByRole("switch", { name: /Payment details/i }).first();
      await s.click(); await page.getByRole("dialog").or(page.getByRole("alertdialog")).last().getByRole("button").last().click({ timeout: 1500 }).catch(() => {});
      await until(page, `select count(*) from owner_delegations where school_id = '${A}'`, "1", "allowed").catch(async (e) => { if ((await s.getAttribute("aria-checked")) !== "true") throw e; });
      await settle(page, 600);
      await s.click(); await settle(page, 900);
      if ((await s.getAttribute("aria-checked")) !== "false") throw new Error("switching it off didn't stay");
    });
    await c.close();
  });

  await dcheck("owner-transfer-ownership", "Danger Zone, the request, the Transfer code card with Reveal and Make a new code", async ({ step, sop }) => {
    process.env.TRANSFER_CODE_KEY ??= randomBytes(32).toString("base64");
    await inAlpha();
    // "Before you start: confirm your email."
    sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id = '${u("own")}'`);
    const { c, page } = await open("own", sop.steps[0].link);
    await step("1 Transfer Ownership", () => says(page, "Transfer Ownership"));
    await page.goto(BASE + sop.steps[2].link, { waitUntil: "load" });
    await step("3 Transfer code", async () => { await says(page, "Transfer code"); await named(page.getByTestId("transfer-code-card"), "Reveal").first().waitFor(); await named(page.getByTestId("transfer-code-card"), "Make a new code").first().waitFor(); });
    await c.close();
  });

  await dcheck("super-assist-school", "School assist, Assist this school, Start assisting, the bar, Exit, Assistance completed; and Giving inside it (super-giving)", async ({ step, sop }) => {
    const { c, page } = await open("superP", sop.steps[0].link);
    await step("1-2 start", async () => {
      await says(page, "School assist");
      await page.getByPlaceholder(/search|find|school/i).filter({ visible: true }).last().fill("Alpha").catch(() => {});
      await settle(page, 700);
      await press(page, "Assist this school"); await press(page, "Start assisting");
      await page.waitForFunction(() => location.pathname.startsWith("/dashboard/admin"), null, { timeout: 15000 });
    });
    await step("super-giving 2-4", async () => {
      await page.goto(`${BASE}/dashboard/admin`, { waitUntil: "load" }); await settle(page, 900);
      await press(page, "Giving"); await settle(page, 900);
      await page.getByRole("tab", { name: /settings/i }).click();
      await named(page, "Allow sponsorships").first().waitFor(); await named(page, "Allow donations").first().waitFor();
      await named(page, "Sponsorships").first().waitFor(); await named(page, "Donations").first().waitFor();
    });
    await step("4 Exit", async () => {
      await press(page, "Exit"); await settle(page, 1500);
      const a = await open("own", "/dashboard/admin");
      try { await says(a.page, "Assistance completed"); } finally { await a.c.close(); }
    });
    await c.close();
  });

  await dcheck("teacher-help-sessions", "Send request, Accept, Show the code, Start helping, Ask permission, Leave, Solved, the Help log and Rules for this school (admin-help-sessions)", async ({ step, sop }) => {
    sql("delete from help_sessions");
    await inAlpha();
    const s = await open("sA1", sop.steps[0].link, "iPhone 13");
    const h = await open("tA", sop.steps[0].link);
    await step("Send request, Accept, the code", async () => {
      await s.page.getByTestId(`help-person-${u("tA")}`).click();
      await s.page.getByTestId("help-topic").fill("How do I hand in work?");
      await s.page.getByTestId("help-category").click(); await s.page.getByRole("option").nth(1).click();
      await press(s.page, "Send request");
      await s.page.getByTestId("help-pending").waitFor();
      await h.page.reload({ waitUntil: "load" });
      await press(h.page, "Accept"); await settle(h.page, 600);
      await s.page.reload({ waitUntil: "load" });
      await press(s.page, "Show the code"); await settle(s.page, 800);
      const code = ((await s.page.locator("body").innerText()).match(/\b\d{3}\s?\d{3}\b/) ?? [""])[0].replace(/\D/g, "");
      if (code.length !== 6) throw new Error("no six digits on the screen");
      await h.page.locator("input[inputmode=numeric], input[autocomplete=one-time-code]").filter({ visible: true }).first().fill(code);
      await press(h.page, "Start helping");
      await h.page.getByRole("button", { name: rx("Leave") }).first().waitFor({ timeout: 15000 });
    });
    await h.page.screenshot({ path: path.join(SHOTS, "docs-help-bar.png") });
    await step("Stop on the other side, Leave here, Solved", async () => {
      await named(s.page, "Stop").first().waitFor({ timeout: 15000 });
      await press(h.page, "Leave"); await settle(h.page, 1500);
      await h.page.goto(BASE + "/help-sessions", { waitUntil: "load" });
      await named(h.page, "Solved").first().waitFor(); await named(h.page, "Still open").first().waitFor();
      await press(h.page, "Solved");
      await until(h.page, "select outcome from help_sessions order by created_at desc limit 1", "solved", "marked");
    });
    await step("admin: the rules and the log", async () => { const a = await open("own", "/help-sessions"); try { await says(a.page, "Rules for this school", "Help log"); } finally { await a.c.close(); } });
    await s.c.close(); await h.c.close();
  });
}
