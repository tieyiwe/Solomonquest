// Real journeys in the browser for people in several schools, against the real
// API and database (tests/ui/run.mjs runs these; `pnpm test:ui journey`).
//
// The world is the multi-owner one (tests/realstack/suites/multi-owner/world.mjs):
//   own     owner and admin of Alpha, Beta, Gamma (and suspended Sigma)
//   mx      admin at Alpha, teacher at Beta
//   ss      student at Alpha, staff at Gamma
//   pw      parent with a child at Beta and a child at Alpha
//   sw      student at Beta and at Alpha
//   supP    platform supervisor with the default permission
//   orphan  an account with a role but no school
// Every piece of school content is marked QX_<A|B|C>_..., so a screen can be
// checked for anything of a school other than the one its header names.
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { tokenFor } from "../realstack/harness.mjs";
import { measure } from "./measure.mjs";
import { stripe, stripeOn, stripeOff, paid } from "./stripe-standin.mjs";

const PASSWORD = "Str0ng!Passw0rd#1";
const NAMES = { sA: "Alpha", sB: "Beta", sC: "Gamma" };
const SLUGS = { sA: "alpha", sB: "beta", sC: "gamma" };
const LETTER = { sA: "A", sB: "B", sC: "C" };

export async function journeys(env) {
  const { ctx, check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit, setWorld, WEB } = env;
  const jcheck = async (name, fn) => {
    setWorld("multi");
    await check(`journey: ${name}`, fn);
    setWorld("core");
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `journey-${name}.png`) }).catch(() => {});
  /** The school the header names (the visible one of the phone and desktop bars). */
  const headerSchool = (page) => page.evaluate(() => [...new Set([...document.querySelectorAll('[data-testid="current-school-name"]')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.textContent.trim()))].join("/"));
  /** Letters of the schools whose marked content is on screen ("A", "AB", ...). */
  const marksOnScreen = (page) => page.evaluate(() => [...new Set((document.body.innerText.match(/QX_[A-C]_/g) ?? []).map((m) => m[3]))].sort().join(""));
  const toasts = (page) => page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((e) => e.textContent).join(" | "));
  const activate = async (who, school) => {
    const r = await ctx.call("POST", "/me/active-school", who, { schoolId: u(school) });
    expect(r.status === 200, `${who} works in ${school}: ${r.status}`);
  };
  /** A signed-in page; `failed` collects the API calls that answered 4xx/5xx. */
  const open = async (who, p, { dev = "iPhone 13", lang = "en", dismissInstall = true, tz = undefined } = {}) => {
    const c = await newContext(dev, { lang, dismissInstall, tz });
    if (who) await signInScript(c, who);
    const page = await newPage(c);
    const failed = [];
    page.on("response", (r) => { const x = new URL(r.url()); if (x.pathname.startsWith("/api/") && r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${x.pathname}`); });
    if (p) { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 1200); }
    return { c, page, failed };
  };
  const isPhone = (dev) => dev !== "Desktop";
  // The dock's tab is 12px wide on purpose, with a 40px touch area drawn by ::after
  // (FloatingDock.tsx); the audit measures the element box, so leave it out.
  const rawAudit = audit;
  const auditPage = async (page, c, label, opts) => { await page.evaluate(() => document.querySelector("[data-testid=dock-tab]")?.setAttribute("aria-hidden", "true")); await rawAudit(page, c, label, opts); };
  /** A click that says what couldn't be clicked. */
  const tap = async (locator, what) => {
    try { await locator.click({ timeout: 12000 }); } catch (e) {
      await shot(locator.page(), `stuck-${what.replace(/\W+/g, "-").slice(0, 40)}`);
      throw new Error(`couldn't tap ${what}: ${e.message.split("\n")[0]}`);
    }
  };
  /** The header names `school`, and nothing marked for another school is on screen. */
  const onlyThisSchool = async (page, school, label) => {
    const name = await headerSchool(page);
    expect(name === NAMES[school], `${label}: the header names "${name}", not ${NAMES[school]}`);
    const marks = await marksOnScreen(page);
    expect(marks === "" || marks === LETTER[school], `${label}: content of school ${marks} is on screen under ${NAMES[school]}'s name`);
  };
  const switchFromHeader = async (page, school) => {
    await page.locator('[data-testid="school-switcher"]:visible').first().click();
    await page.getByTestId(`switch-school-${SLUGS[school]}`).click();
    await page.getByTestId("school-switch-cover").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await settle(page, 1200);
  };
  const switchFromMore = async (page, school) => {
    await page.getByTestId("bottom-nav-more").click();
    await page.getByTestId(`more-switch-school-${SLUGS[school]}`).click();
    await page.getByTestId("school-switch-cover").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await settle(page, 1200);
  };

  // ── 1. Sign in, switch from the header and from the More sheet, the profile ──
  const HOME = { admin: "/dashboard/admin", teacher: "/dashboard/teacher", student: "/dashboard/student", staff: "/dashboard/student", parent: "/dashboard/parent" };
  // who, the school they start in, their role there, the other school, their role there
  const SWITCHERS = [["own", "sA", "admin", "sB", "admin"], ["mx", "sA", "admin", "sB", "teacher"], ["ss", "sC", "staff", "sA", "student"], ["pw", "sB", "parent", "sA", "parent"]];
  const STAFF_WORD = { en: "Staff", fr: "Personnel", sw: "Mfanyakazi", pt: "Equipe", es: "Personal" };
  for (const [dev, lang] of [["iPhone 13", "en"], ["iPhone SE", "fr"], ["Desktop", "sw"]]) {
    await jcheck(`sign in and switch schools (${dev}, ${lang}): the header always names the active school, nothing of the previous school stays, "Your schools" is right`, async () => {
      sql(`update auth.users set encrypted_password = '${crypto.createHash("sha256").update(PASSWORD).digest("hex")}'`);
      for (const [who, first, role1, second, role2] of SWITCHERS) {
        const label = `${who} ${dev} ${lang}`;
        const c = await newContext(dev, { lang });
        await c.addInitScript((id) => { try { localStorage.setItem("sq_lang_chosen_" + id, "1"); } catch { /* sandboxed frame */ } }, u(who));
        const page = await newPage(c);
        // The sign-in form.
        await page.goto(BASE + "/auth/login", { waitUntil: "load" });
        await page.locator('input[type="email"]').last().fill(`${who}@x.test`);
        await page.locator('input[type="password"]').fill(PASSWORD);
        await page.locator('button[type="submit"]').last().click();
        await page.waitForFunction(() => !location.pathname.startsWith("/auth"), null, { timeout: 20000 });
        await settle(page, 1200);
        expect(new URL(page.url()).pathname === HOME[role1], `${label}: signed in to ${page.url()}`);
        await onlyThisSchool(page, first, `${label} after signing in`);
        if (!isPhone(dev)) {
          // Nothing floats over the sidebar's Sign Out (the round Help button sat on it).
          const covered = await page.evaluate(() => {
            const out = [...document.querySelectorAll("aside button")].filter((b) => b.getBoundingClientRect().width > 0).pop();
            if (!out) return "no Sign Out button in the sidebar";
            const r = out.getBoundingClientRect();
            for (const x of [r.left + 14, r.left + r.width / 4, r.left + r.width / 2]) {
              const top = document.elementFromPoint(x, r.top + r.height / 2);
              if (top && !out.contains(top)) return `${(top.getAttribute("aria-label") || top.tagName).slice(0, 40)} covers "${out.textContent.trim()}"`;
            }
            return "";
          });
          expect(covered === "" || /no Sign Out/.test(covered) && role1 === "parent", `${label}: ${covered}`);
        }
        // The header's switcher.
        await switchFromHeader(page, second);
        expect(new URL(page.url()).pathname === HOME[role2], `${label}: switched to ${page.url()}`);
        await onlyThisSchool(page, second, `${label} after the header switch`);
        if (isPhone(dev)) {
          // The More sheet: there and back.
          await switchFromMore(page, first);
          expect(new URL(page.url()).pathname === HOME[role1], `${label}: More sheet switch went to ${page.url()}`);
          await onlyThisSchool(page, first, `${label} after the More sheet switch`);
          await switchFromMore(page, second);
          await onlyThisSchool(page, second, `${label} back again`);
        }
        // The browser's Back after a switch never brings the previous school's page back.
        await page.goBack().catch(() => {});
        await settle(page, 900);
        await onlyThisSchool(page, second, `${label} after Back`);
        // The profile's "Your schools".
        await page.goto(BASE + "/profile", { waitUntil: "load" });
        await settle(page, 1000);
        const rows = await page.getByTestId("profile-school-row").evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, " ")));
        const want = sql(`select string_agg(s.name || '|' || n.member_number, ',') from school_memberships m join schools s on s.id = m.school_id join school_member_numbers n on n.user_id = m.user_id and n.school_id = m.school_id where m.user_id = '${u(who)}' and s.deleted_at is null`).trim().split(",").map((x) => x.split("|"));
        expect(rows.length === want.length, `${label}: ${rows.length} rows in Your schools, ${want.length} schools: ${JSON.stringify(rows)}`);
        for (const [name, number] of want) expect(rows.some((r) => r.includes(name) && r.includes(number)), `${label}: ${name} ${number} missing from ${JSON.stringify(rows)}`);
        // A role is named in the person's language everywhere on the page (the staff role was left in English).
        if (who === "ss") {
          const text = await page.evaluate(() => document.body.innerText);
          expect(text.includes(STAFF_WORD[lang]) && (lang === "en" || !/\bStaff\b/.test(text)), `${label}: the staff role isn't in ${lang} on the profile: ${JSON.stringify(rows)}`);
        }
        await onlyThisSchool(page, second, `${label} on the profile`);
        await auditPage(page, c, `${label} profile`, { phone: isPhone(dev) });
        await c.close();
      }
    });
  }

  await jcheck("the install card on an iPhone after signing in sits above the app's tab bar, and \"or Continue on web\" puts it away", async () => {
    sql(`update auth.users set encrypted_password = '${crypto.createHash("sha256").update(PASSWORD).digest("hex")}'`);
    for (const dev of ["iPhone 13", "iPhone SE"]) {
      const c = await newContext(dev, { dismissInstall: false });
      await c.addInitScript((id) => { try { localStorage.setItem("sq_lang_chosen_" + id, "1"); } catch { /* sandboxed frame */ } }, u("mx"));
      const page = await newPage(c);
      await page.goto(BASE + "/auth/login", { waitUntil: "load" });
      await page.locator('input[type="email"]').last().fill("mx@x.test");
      await page.locator('input[type="password"]').fill(PASSWORD);
      expect((await page.locator('[data-testid^="install-"]').count()) === 0, `${dev}: the install card interrupts signing in`);
      await page.locator('button[type="submit"]').last().click();
      await page.getByTestId("install-ios").waitFor({ timeout: 20000 });
      await page.getByTestId("bottom-nav").waitFor({ timeout: 10000 });
      await page.waitForTimeout(800);
      const boxes = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
        return { card: r(document.querySelector('[data-testid="install-ios"]')), bar: r(document.querySelector('[data-testid="bottom-nav"]')), vw: window.innerWidth };
      });
      await shot(page, `install-card-${dev.replace(/\W/g, "")}`);
      expect(boxes.card.bottom <= boxes.bar.top + 1, `${dev}: the install card covers the tab bar (card ends at ${Math.round(boxes.card.bottom)}, the bar starts at ${Math.round(boxes.bar.top)})`);
      expect(boxes.card.left >= 0 && boxes.card.right <= boxes.vw, `${dev}: the install card runs off the screen`);
      // The tab bar's More button is reachable with the card showing.
      await page.getByTestId("bottom-nav-more").click({ timeout: 5000 });
      await page.keyboard.press("Escape");
      const web = page.getByTestId("install-continue-web");
      const size = await web.boundingBox();
      expect(size && size.height >= 40, `${dev}: "or Continue on web" is ${Math.round(size?.height ?? 0)}px tall`);
      await web.click();
      // The card slides away; on a busy machine that takes longer than a fixed pause.
      await page.locator('[data-testid^="install-"]').first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
      expect((await page.locator('[data-testid^="install-"]').count()) === 0, `${dev}: the card stays after "or Continue on web"`);
      await page.reload({ waitUntil: "load" });
      await settle(page, 1500);
      await page.goto(BASE + "/profile", { waitUntil: "load" });
      await settle(page, 1200);
      expect((await page.locator('[data-testid^="install-"]').count()) === 0, `${dev}: the card comes back right after it was put away`);
      await c.close();
    }
  });

  // ── 5. Permission switches follow the active school ─────────────────────────
  await jcheck("permission switches: off in Alpha and on in the other school, menus and pages follow the school on screen (header switch, no reload); the turned-off page names the school and lets the person leave", async () => {
    for (const f of ["chat", "forum"]) expect((await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "student", feature: f, enabled: false })).status === 200, `switch ${f} off for Alpha's students`);
    for (const [who, on, dev] of [["ss", "sC", "iPhone 13"], ["sw", "sB", "Desktop"], ["sw", "sB", "iPhone SE"]]) {
      const label = `${who} ${dev}`;
      await activate(who, on);
      const { c, page } = await open(who, "/dashboard/student", { dev });
      const menu = async () => {
        if (!isPhone(dev)) return page.evaluate(() => [...document.querySelectorAll("a[href]")].filter((a) => a.getBoundingClientRect().width > 0).map((a) => a.getAttribute("href")));
        await page.getByTestId("bottom-nav-more").click();
        await page.getByTestId("more-sheet").waitFor();
        const links = await page.evaluate(() => [...document.querySelectorAll('[data-testid="more-sheet"] a[href], [data-testid="bottom-nav"] a[href]')].map((a) => a.getAttribute("href")));
        await page.keyboard.press("Escape");
        await page.getByTestId("more-sheet").waitFor({ state: "detached" }).catch(() => {});
        return links;
      };
      let links = await menu();
      expect(links.includes("/chat") && links.includes("/forum"), `${label} in ${NAMES[on]} (on): Chat and Forum missing from the menu: ${links.join(" ")}`);
      await switchFromHeader(page, "sA");
      await onlyThisSchool(page, "sA", `${label} after switching to Alpha`);
      links = await menu();
      expect(!links.includes("/chat") && !links.includes("/forum"), `${label} in Alpha (off): the menu still offers ${links.filter((l) => l === "/chat" || l === "/forum").join(" ")}`);
      // A bookmark or notification link to the turned-off page.
      await page.goto(BASE + "/chat", { waitUntil: "load" });
      await settle(page, 1000);
      expect(await page.getByTestId("feature-off").isVisible(), `${label}: /chat in Alpha doesn't say it is turned off`);
      expect((await headerSchool(page)) === "Alpha", `${label}: the turned-off page doesn't name the school it speaks for (header: "${await headerSchool(page)}")`);
      await auditPage(page, c, `${label} turned-off page`, { phone: isPhone(dev) });
      // From there, the other school (where it is on) is one switch away, and Chat works there.
      await switchFromHeader(page, on);
      await onlyThisSchool(page, on, `${label} back in ${NAMES[on]}`);
      links = await menu();
      expect(links.includes("/chat"), `${label} back in ${NAMES[on]}: Chat didn't come back`);
      await page.goto(BASE + "/chat", { waitUntil: "load" });
      await settle(page, 1000);
      expect(!(await page.getByTestId("feature-off").isVisible().catch(() => false)), `${label}: Chat is refused in ${NAMES[on]}, where it is on`);
      await onlyThisSchool(page, on, `${label} chat in ${NAMES[on]}`);
      await c.close();
    }
  });

  // ── 8. Assignments: hand in → copies to the teacher and admins → grade → student and parent ──
  await jcheck("assignments: a student hands in on a phone, the owner who teaches and the admins open their copy (from another school too), the grade reaches the student and the parents", async () => {
    // Alpha's owner teaches QX_A_course1 (owners of small schools teach) and sets an essay.
    const made = await ctx.call("POST", `/courses/${u("cA1")}/assignments`, "own", { title: "QX_A_essay", description: "write", pointsPossible: 100, isPublished: true, dueDate: new Date(Date.now() + 5 * 86400000).toISOString() });
    expect(made.status === 201, `the essay is set: ${made.status}`);
    const essay = made.json.id;
    // Sam hands it in on an iPhone, in French.
    {
      const { c, page, failed } = await open("sA1", "/dashboard/student/assignments", { dev: "iPhone 13", lang: "fr" });
      await page.getByRole("button", { name: /Rendre le travail/ }).first().click();
      await page.locator("#comment").fill("QX_A_myanswer from Sam");
      await page.getByRole("button", { name: /Rendre à l'enseignant/ }).click();
      await page.getByText(/Rendu/).first().waitFor({ timeout: 15000 });
      await auditPage(page, c, "hand-in confirmation (fr)", { phone: true });
      expect(failed.length === 0, `handing in: ${failed.join(", ")}`);
      await c.close();
    }
    const handed = sql(`select status || '|' || content from submissions where assignment_id = '${essay}' and student_id = '${u("sA1")}'`).trim();
    expect(handed === "submitted|QX_A_myanswer from Sam", `the hand-in is stored: ${handed}`);
    let copies = "";
    for (let i = 0; i < 50 && copies.split(",").length < 3; i++) { copies = sql(`select string_agg(p.email, ',' order by p.email) from notifications n join profiles p on p.id = n.user_id where n.type = 'submission_received'`).trim(); await new Promise((r) => setTimeout(r, 100)); }
    expect(copies === "admina@x.test,mx@x.test,own@x.test", `copies went to ${copies} (want the teacher of record and both other admins)`);
    // Each of them taps the copy and sees Sam's work in Alpha: the owner and Mia start in Beta.
    for (const [who, from] of [["own", "sB"], ["mx", "sB"], ["adminA", "sA"]]) {
      await activate(who, from);
      const { c, page } = await open(who, "/notifications", { dev: "iPhone 13" });
      await page.getByTestId("notification-row").filter({ hasText: "QX_A_essay" }).first().click();
      await page.getByText("QX_A_myanswer from Sam").first().waitFor({ timeout: 15000 }).catch(() => {});
      await settle(page, 800);
      const text = await page.evaluate(() => document.body.innerText);
      expect(text.includes("QX_A_myanswer from Sam"), `${who} (from ${NAMES[from]}) tapped the copy and landed on ${new URL(page.url()).pathname} without Sam's work`);
      await onlyThisSchool(page, "sA", `${who}'s copy`);
      await c.close();
    }
    // The owner grades it from that page (desktop).
    {
      await activate("own", "sA");
      const { c, page, failed } = await open("own", `/dashboard/admin/courses/${u("cA1")}/modules?tab=assignments&assignment=${essay}`, { dev: "Desktop" });
      const row = page.locator("tr", { hasText: "Sam Alpha" }).first();
      await row.locator('input[type="number"]').fill("88");
      await row.locator('input[type="number"]').press("Enter"); // Enter saves, like leaving the box does
      let grade = "";
      for (let i = 0; i < 40 && grade !== "88"; i++) { grade = sql(`select coalesce(grade::text, '') from submissions where assignment_id = '${essay}'`).trim().replace(/\.0+$/, ""); if (grade !== "88") await page.waitForTimeout(150); }
      expect(grade === "88", `a grade typed on the admin's page and confirmed with Enter is saved: "${grade}" (${(await toasts(page)) || "no message on screen"})`);
      expect(failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `grading: ${failed.join(", ")}`);
      await c.close();
    }
    // Sam and both parents (Pat; and Pip, who is staff at Beta and starts there) see 88, in Swahili.
    const AGO = /\b(seconds?|minutes?|hours?|days?) ago\b|\bless than a\b|\babout \d/;
    {
      const { c, page } = await open("sA1", "/dashboard/student/assignments", { dev: "iPhone SE", lang: "sw" });
      const text = await page.evaluate(() => document.body.innerText);
      expect(/88\s*\/\s*100/.test(text), `Sam doesn't see 88/100: ${text.replace(/\s+/g, " ").slice(0, 300)}`);
      await auditPage(page, c, "Sam's assignments (sw, 320px)", { phone: true });
      await c.close();
    }
    for (const who of ["pA", "ps"]) {
      if (who === "ps") await activate("ps", "sB");
      const { c, page } = await open(who, who === "ps" ? `/dashboard/parent?school=${u("sA")}` : "/dashboard/parent", { dev: "iPhone SE", lang: "sw" });
      await page.getByText(/QX_A_essay/).first().waitFor({ timeout: 15000 }).catch(() => {});
      await settle(page, 600);
      const text = await page.evaluate(() => document.body.innerText);
      expect(/QX_A_essay:\s*88\s*\/\s*100/.test(text), `${who} doesn't see the grade: ${text.replace(/\s+/g, " ").slice(0, 400)}`);
      expect(!AGO.test(text), `${who}'s page in Swahili says "${text.match(AGO)?.[0]}"`);
      await onlyThisSchool(page, "sA", `${who}'s parent page`);
      await auditPage(page, c, `${who}'s parent page (sw, 320px)`, { phone: true });
      await c.close();
    }
  });

  // ── 2. Links into another school, and Back after a switch ──────────────────
  await jcheck("links into another school: a chat notice opens that conversation there; Back to a page of the school just left offers the switch, also when the role differs (admin here, teacher there)", async () => {
    // Beta's admin writes in Beta's General channel; the owner is working in Alpha.
    expect((await ctx.call("POST", `/chat/channels/${u("chGen_sB")}/messages`, "adminB", { content: "QX_B_newchat hello" })).status === 201, "Bea posts in Beta");
    await activate("own", "sA");
    for (const dev of ["iPhone 13", "Desktop"]) {
      await activate("own", "sA");
      const { c, page } = await open("own", "/notifications", { dev });
      await page.getByTestId("notification-row").filter({ hasText: "QX_B_newchat" }).first().click();
      await page.getByText("QX_B_newchat hello").first().waitFor({ timeout: 15000 }).catch(() => {});
      await settle(page, 1000);
      expect(new URL(page.url()).pathname === "/chat" && !/school=/.test(page.url()), `${dev}: the chat notice opened ${page.url()}`);
      await onlyThisSchool(page, "sB", `${dev}: the chat notice`);
      const conversation = await page.evaluate(() => document.body.innerText);
      expect(/QX_B_newchat hello/.test(conversation) && /Message #General|General/.test(conversation), `${dev}: the conversation isn't open: ${conversation.replace(/\s+/g, " ").slice(0, 200)}`);
      expect(!/no longer|isn't available|n'existe plus/i.test(await toasts(page)), `${dev}: an error was shown on the way: ${await toasts(page)}`);
      await c.close();
    }
    // Back after a switch. Sid is a student in both; Mia is a teacher at Beta and an admin at Alpha.
    for (const [who, page1, home] of [["sw", `/dashboard/student/courses/${u("cB1")}`, "/dashboard/student"], ["mx", `/dashboard/teacher/courses/${u("cB2")}`, "/dashboard/teacher"]]) {
      await activate(who, "sB");
      const { c, page } = await open(who, home, { dev: "Desktop" });
      await page.goto(BASE + page1, { waitUntil: "load" });
      await settle(page, 1000);
      await switchFromHeader(page, "sA");
      await onlyThisSchool(page, "sA", `${who} after the switch`);
      await page.goBack();
      const offer = page.locator("[data-sonner-toast]", { hasText: "Beta" }).filter({ hasText: "Alpha" });
      await offer.first().waitFor({ timeout: 8000 }).catch(() => {});
      expect((await offer.count()) > 0, `${who}: Back to a Beta page while in Alpha (now on ${new URL(page.url()).pathname}) doesn't offer to switch: "${await toasts(page)}"`);
      await onlyThisSchool(page, "sA", `${who} after Back`);
      await offer.first().getByRole("button").first().click();
      await page.getByTestId("school-switch-cover").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
      await settle(page, 1200);
      expect(new URL(page.url()).pathname === page1, `${who}: the offer's switch went to ${new URL(page.url()).pathname}`);
      await onlyThisSchool(page, "sB", `${who} after taking the offer`);
      await c.close();
    }
  });

  // ── 15. A shared device ────────────────────────────────────────────────────
  await jcheck("shared device: signing out leaves no quiz answers behind, and unsent attendance marks are never picked up and sent by the next account", async () => {
    // A student starts a quiz, types an answer and signs out.
    {
      const c = await newContext("Desktop");
      const sam = await env.sessionFor("sA1");
      await c.addInitScript(([key, s, id]) => { try { localStorage.setItem("sq_lang_chosen_" + id, "1"); if (!sessionStorage.getItem("__seeded")) { sessionStorage.setItem("__seeded", "1"); localStorage.setItem(key, JSON.stringify(s)); } } catch { /* sandboxed frame */ } }, [env.SB_KEY, sam, u("sA1")]);
      const page = await newPage(c);
      await page.goto(BASE + `/dashboard/student/quiz/${u("q_cA2")}`, { waitUntil: "load" });
      await settle(page, 1200);
      await tap(page.getByRole("button", { name: /start|begin|resume|continue|retake/i }).first(), "the quiz's Start button");
      await page.locator("textarea, input[type=text]").first().fill("QX_private_quiz_answer");
      await page.waitForTimeout(1200);
      const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => /QX_private_quiz_answer/.test(localStorage.getItem(k) ?? "")));
      expect((await kept()).length === 1, `the answer is kept on the device while Sam works: ${JSON.stringify(await kept())}`);
      await page.goto(BASE + "/profile", { waitUntil: "load" });
      await settle(page, 800);
      await tap(page.getByRole("button", { name: /^sign out$/i }).last(), "Sign Out");
      await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
      await page.waitForTimeout(500);
      expect((await kept()).length === 0, `after signing out Sam's quiz answer is still on this computer: ${JSON.stringify(await kept())}`);
      const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => !/^(sq_locale|sq_lang_chosen_|tour_done_|sq_install_|sq_pwa_|sq-chat-auto|theme|sq_theme)/.test(k)));
      expect(left.length === 0, `left on the device after signing out: ${left.join(", ")}`);
      // Back never shows the previous person's pages.
      await page.goBack().catch(() => {});
      await settle(page, 1000);
      const text = await page.evaluate(() => document.body.innerText);
      expect(!/QX_|Sam Alpha/.test(text), `Back after signing out shows ${text.match(/QX_\w+|Sam Alpha/)?.[0]}`);
      await c.close();
    }
    // A teacher marks the roll with no signal, the tab is closed; the school's admin then uses the same browser.
    {
      await activate("mx", "sB");
      await activate("own", "sB");
      const today = new Date().toISOString().slice(0, 10);
      const mark = () => sql(`select a.status || '|' || p.email from attendance a join profiles p on p.id = a.marked_by where a.course_id = '${u("cB2")}' and a.student_id = '${u("sB1")}' and a.session_date = '${today}'`).trim();
      expect(mark() === "absent|mx@x.test", `seeded mark: ${mark()}`);
      const c = await newContext("Desktop");
      const mia = await env.sessionFor("mx"), olu = await env.sessionFor("own");
      await c.addInitScript((ids) => { try { for (const id of ids) localStorage.setItem("sq_lang_chosen_" + id, "1"); } catch { /* sandboxed frame */ } }, [u("mx"), u("own")]);
      const page = await newPage(c);
      await page.goto(BASE + "/auth/login", { waitUntil: "load" });
      await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [env.SB_KEY, mia]);
      await page.goto(BASE + `/dashboard/teacher/attendance?course=${u("cB2")}&date=${today}`, { waitUntil: "load" });
      await settle(page, 1500);
      await c.setOffline(true);
      await tap(page.locator("button, [role=radio]").filter({ hasText: /^Present$/ }).first(), "Present on the roll");
      await page.waitForTimeout(800);
      const pending = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_att_pending:")));
      expect(pending.length === 1, `the unsent mark is kept on the device: ${JSON.stringify(pending)}`);
      // The next account on this browser (the session is replaced; nothing was sent yet).
      await page.goto("about:blank");
      await c.setOffline(false);
      await page.goto(BASE + "/auth/login", { waitUntil: "load" });
      await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [env.SB_KEY, olu]);
      await page.goto(BASE + `/dashboard/admin/attendance?course=${u("cB2")}&date=${today}`, { waitUntil: "load" });
      await settle(page, 2500);
      expect(mark() === "absent|mx@x.test", `the admin's visit sent the teacher's unsent mark as their own: ${mark()}`);
      // The teacher comes back: their mark is sent, under their own name.
      await page.evaluate(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [env.SB_KEY, mia]);
      await page.goto(BASE + `/dashboard/teacher/attendance?course=${u("cB2")}&date=${today}`, { waitUntil: "load" });
      for (let i = 0; i < 40 && mark() !== "present|mx@x.test"; i++) await page.waitForTimeout(250);
      expect(mark() === "present|mx@x.test", `the teacher's own unsent mark is sent when they return: ${mark()}`);
      c.__problems.length = 0; // offline requests failed on purpose
      await c.close();
    }
  });

  await jcheck("no signal is not signing out: opening the app offline after the session's hour ran out keeps the student's unsent answer; Sign Out with no signal still makes the device forget the account", async () => {
    sql(`insert into assignments (id, course_id, title, is_published, points_possible, due_date) values (gen_random_uuid(), '${u("cA1")}', 'QX_A_offline', true, 10, now() + interval '3 days')`);
    const c = await newContext("iPhone 13", { sw: "allow" });
    await signInScript(c, "sA1");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true), null, { timeout: 20000 });
    await page.reload({ waitUntil: "load" }); // now served through the installed app's cache
    await settle(page, 1500);
    await page.getByText("QX_A_offline").first().waitFor({ timeout: 15000 });
    await tap(page.getByRole("button", { name: /submit/i }).first(), "Submit on the assignment");
    await page.locator("#comment").fill("QX_typed_on_the_bus");
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    const drafts = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_draft:")).length);
    expect((await drafts()) === 1, "the draft is kept while signed in");
    // An hour later, no signal: the access token ran out and can't be renewed right now.
    await page.evaluate((key) => { const s = JSON.parse(localStorage.getItem(key)); s.expires_at = Math.floor(Date.now() / 1000) - 60; localStorage.setItem(key, JSON.stringify(s)); }, env.SB_KEY);
    await c.setOffline(true);
    await page.reload({ waitUntil: "load" }).catch(() => {});
    // The auth client keeps trying to renew for about half a minute before it gives up for now.
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 50000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const still = await page.evaluate((key) => !!localStorage.getItem(key), env.SB_KEY);
    expect(still, "the stored session survives an offline start (it is renewed when the network is back)");
    expect((await drafts()) === 1, "opening the app with no signal wiped the student's unsent answer, though they never signed out");
    const where = await page.evaluate(() => ({ waiting: !!document.querySelector('[data-testid="waiting-for-network"]'), path: location.pathname }));
    expect(where.waiting && !where.path.startsWith("/auth/login"), `with no signal and the hour run out, the student was shown ${where.path} instead of being told they're offline`);
    await c.setOffline(false);
    c.__problems.length = 0;
    await c.close();
    // Sign Out with no signal.
    const c2 = await newContext("Desktop");
    const sam = await env.sessionFor("sA1");
    await c2.addInitScript(([key, session, id]) => { try { localStorage.setItem("sq_lang_chosen_" + id, "1"); if (!sessionStorage.getItem("__seeded")) { sessionStorage.setItem("__seeded", "1"); localStorage.setItem(key, JSON.stringify(session)); } } catch { /* sandboxed frame */ } }, [env.SB_KEY, sam, u("sA1")]);
    const p2 = await newPage(c2);
    await p2.goto(BASE + "/dashboard/student", { waitUntil: "load" });
    await settle(p2, 1200);
    await c2.setOffline(true);
    await tap(p2.getByRole("button", { name: /^sign out$/i }).last(), "Sign Out with no signal");
    await p2.waitForTimeout(2500);
    // The next person opens the browser when the network is back.
    await c2.setOffline(false);
    await p2.goto(BASE + "/dashboard/student", { waitUntil: "load" }).catch(() => {});
    await settle(p2, 1500);
    const forgotten = await p2.evaluate((key) => !localStorage.getItem(key), env.SB_KEY);
    expect(forgotten && new URL(p2.url()).pathname.startsWith("/auth/login"), `Sign Out with no signal left the account signed in on this device (now on ${new URL(p2.url()).pathname})`);
    c2.__problems.length = 0;
    await c2.close();
  });

  await jcheck("Forgot password? all the way: our e-mail, its link, a new password, and signing in with it", async () => {
    const before = ctx.emails.length;
    const c = await newContext("iPhone 13", { lang: "en" });
    const page = await newPage(c);
    await page.goto(BASE + "/auth/login?reset=1", { waitUntil: "load" });
    await page.locator('input[type="email"]').fill("sa2@x.test");
    await tap(page.getByRole("button", { name: /send/i }), "Send reset link");
    await page.getByText("sa2@x.test").waitFor({ timeout: 15000 });
    let mail;
    for (let i = 0; i < 60 && !mail; i++) { mail = ctx.emails.slice(before).find((m) => m.to === "sa2@x.test"); if (!mail) await page.waitForTimeout(100); }
    expect(!!mail, "no e-mail left");
    expect(/10 minutes/.test(mail.html), "the e-mail doesn't say ten minutes");
    const link = BASE + mail.html.match(/href="([^"]*reset-password[^"]*)"/)[1].replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, "");
    // Eleven minutes later it opens nothing, and offers a new one.
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60_000;
    try {
      const late = await newContext("iPhone 13", { lang: "en" });
      const lp = await newPage(late);
      await lp.goto(link, { waitUntil: "load" });
      await lp.getByText(/link has expired|expired/i).first().waitFor({ timeout: 15000 });
      expect((await lp.locator("input[type=password]").count()) === 0, "an old link still asks for a new password");
      late.__problems.length = 0;
      await late.close();
    } finally { Date.now = realNow; }
    // No answer from the server: said, and "Try again" still opens it.
    await page.route("**/api/auth/reset-link", (r) => r.abort());
    await page.goto(link, { waitUntil: "load" });
    const again = page.getByRole("button", { name: /try again/i });
    await again.waitFor({ timeout: 15000 });
    expect(!/link=/.test(page.url()), `the link stays in the address: ${page.url()}`);
    await page.unroute("**/api/auth/reset-link");
    c.__problems.length = 0;
    await tap(again, "Try again");
    const boxes = page.locator("input[type=password]");
    await boxes.first().waitFor({ timeout: 15000 });
    // A phone drops the tab while the person looks something up: the link was used, and the page still knows it.
    await page.reload({ waitUntil: "load" });
    await boxes.first().or(page.getByText(/link has expired/i)).first().waitFor({ timeout: 15000 });
    expect((await boxes.count()) === 2, "reloading before the new password was saved says the link has expired");
    await boxes.nth(0).fill("Brand-new-Pass-2026!");
    await boxes.nth(1).fill("Brand-new-Pass-2026!");
    await tap(page.locator('button[type="submit"]').last(), "Save");
    await page.waitForURL(/\/auth\/login|\/dashboard/, { timeout: 15000 });
    await c.close();
    const c2 = await newContext("iPhone 13", { lang: "en" });
    const p2 = await newPage(c2);
    await p2.goto(BASE + "/auth/login", { waitUntil: "load" });
    await p2.locator('input[type="email"]').fill("sa2@x.test");
    await p2.locator('input[type="password"]').fill("Brand-new-Pass-2026!");
    await tap(p2.locator('button[type="submit"]').last(), "Sign in");
    await p2.waitForURL(/\/dashboard/, { timeout: 20000 });
    await c2.close();
  });

  await jcheck("Forgot password? takes the address (straight away, after typing one on the sign-in form, and again after going back), sends that one, and the sign-in form still takes typing", async () => {
    for (const [dev, typedFirst] of [["iPhone 13", false], ["Desktop", true]]) {
      const c = await newContext(dev);
      const page = await newPage(c);
      const asked = [];
      await page.route("**/api/auth/forgot-password", (r) => { asked.push(r.request().postDataJSON()?.email); return r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, body: "{}" }); });
      const box = page.locator('input[type="email"]');
      const type = async (v, where) => { await box.click(); await page.keyboard.type(v); const now = await box.inputValue(); expect(now === v, `${dev}, ${where}: typed ${v}, the box shows "${now}"`); };
      await page.goto(BASE + "/auth/login", { waitUntil: "load" });
      await box.waitFor();
      if (typedFirst) await type("first@x.test", "sign in");
      await tap(page.getByRole("button", { name: /forgot password/i }), "Forgot password?");
      await type("lost@x.test", "reset");
      await tap(page.getByRole("button", { name: /back to sign in/i }), "Back to sign in");
      if (typedFirst) expect((await box.inputValue()) === "first@x.test", "the sign-in form lost what was typed"); else await type("again@x.test", "sign in after going back");
      await page.locator('input[type="password"]').fill("some-Password1");
      await tap(page.getByRole("button", { name: /forgot password/i }), "Forgot password? again");
      await type("sent@x.test", "reset, second time");
      await tap(page.getByRole("button", { name: /send/i }), "Send reset link");
      await page.getByText("sent@x.test").waitFor({ timeout: 8000 });
      expect(asked.length === 1 && asked[0] === "sent@x.test", `${dev}: asked for ${asked}`);
      // The service can't send it (the mail server refuses us): said in words.
      await page.unroute("**/api/auth/forgot-password");
      await page.route("**/api/auth/forgot-password", (r) => r.fulfill({ status: 503, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, body: '{"code":"email_unavailable","error":"We can\'t send emails right now."}' }));
      await tap(page.getByRole("button", { name: /return to sign in/i }), "Return to sign in");
      await tap(page.getByRole("button", { name: /forgot password/i }), "Forgot password? third time");
      await type("sent@x.test", "reset, third time");
      await tap(page.getByRole("button", { name: /send/i }), "Send, and it fails");
      const said = page.locator("[data-sonner-toast]").last();
      await said.waitFor({ timeout: 8000 });
      const words = (await said.innerText()).trim();
      expect(/failed to send reset email/i.test(words), `${dev}: it says "${words}"`);
      expect((await box.inputValue()) === "sent@x.test", "the address is gone after the failure");
      c.__problems.length = 0;
      await c.close();
    }
  });

  await jcheck("a damaged saved login (cut off, empty, no way to renew it) opens the sign-in page, never an endless \"You're offline\"", async () => {
    for (const bad of ['{"access_token":"ey', "null", "{}", '{"access_token":"a.b.c","expires_at":1}']) {
      const c = await newContext("iPhone 13");
      const page = await newPage(c);
      await page.goto(BASE + "/auth/login", { waitUntil: "load" });
      await page.evaluate(([key, v]) => localStorage.setItem(key, v), [env.SB_KEY, bad]);
      await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
      await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 }).catch(() => {});
      const now = await page.evaluate(() => ({ path: location.pathname, waiting: !!document.querySelector('[data-testid="waiting-for-network"]') }));
      expect(now.path.startsWith("/auth/login") && !now.waiting, `${bad}: on ${now.path}${now.waiting ? " (You're offline)" : ""}`);
      c.__problems.length = 0;
      await c.close();
    }
  });

  // ── 3. Two tabs, two devices ────────────────────────────────────────────────
  await jcheck("two tabs and two devices: a tab left on the previous school is refused (X-SQ-School), says so and starts over in the active school; a save typed in it changes neither school and never says Saved", async () => {
    const fingerprint = () => sql(`select string_agg(name || ':' || md5(to_jsonb(s)::text), ' ' order by name) from schools s`).trim();
    // Another device moves the owner to Beta while this page shows Alpha's settings.
    await activate("own", "sA");
    {
      const { c, page } = await open("own", "/dashboard/admin/settings", { dev: "Desktop" });
      await tap(page.getByRole("tab", { name: /school/i }).first(), "the School tab");
      await page.locator("#adminsettings-description").waitFor({ timeout: 10000 });
      expect((await page.locator("#adminsettings-school-name").inputValue()) === "Alpha", "the form is Alpha's");
      const before = fingerprint();
      await activate("own", "sB");
      await page.locator("#adminsettings-description").fill("QX_typed_in_a_stale_tab");
      await tap(page.locator("[role=tabpanel]:visible").getByRole("button", { name: /^save/i }).first(), "Save");
      const said = [];
      for (let i = 0; i < 30; i++) { said.push(await toasts(page)); if ((await headerSchool(page)) === "Beta") break; await page.waitForTimeout(200); }
      await settle(page, 1500);
      said.push(await toasts(page));
      const all = [...new Set(said)].join(" | ");
      expect(fingerprint() === before, "a save from the stale tab changed a school");
      expect(!/saved/i.test(all.replace(/not saved|wasn't saved|n't saved/gi, "")), `the stale tab said the save worked: ${all}`);
      expect(/Beta/.test(all), `the tab moved to Beta without telling the person: "${all}"`);
      await onlyThisSchool(page, "sB", "the stale tab after it was refused");
      await c.close();
    }
    // Two tabs of one browser: switching in one moves the other.
    await activate("mx", "sA");
    {
      const { c, page } = await open("mx", "/dashboard/admin/users", { dev: "Desktop" });
      const tab2 = await c.newPage();
      await tab2.goto(BASE + "/dashboard/admin", { waitUntil: "load" });
      await settle(tab2, 1000);
      await switchFromHeader(tab2, "sB");
      await onlyThisSchool(tab2, "sB", "the tab that switched");
      for (let i = 0; i < 40 && (await headerSchool(page)) !== "Beta"; i++) await page.waitForTimeout(250);
      await settle(page, 1200);
      expect(new URL(page.url()).pathname === "/dashboard/teacher", `the other tab is on ${new URL(page.url()).pathname}`);
      await onlyThisSchool(page, "sB", "the other tab");
      c.__problems = c.__problems.filter((x) => !/409/.test(x));
      await c.close();
    }
    // A phone left on a list: the first tap after the account moved lands in the active school.
    await activate("pw", "sB");
    {
      const { c, page } = await open("pw", "/dashboard/parent", { dev: "iPhone 13" });
      await onlyThisSchool(page, "sB", "the parent's phone before");
      await activate("pw", "sA");
      await tap(page.locator('[data-testid="bottom-nav"] a[href="/dashboard/parent/tuition"]').first(), "Tuition in the tab bar");
      for (let i = 0; i < 40 && (await headerSchool(page)) !== "Alpha"; i++) await page.waitForTimeout(250);
      await settle(page, 1200);
      await onlyThisSchool(page, "sA", "the parent's phone after the account moved");
      c.__problems = c.__problems.filter((x) => !/409/.test(x));
      await c.close();
    }
  });

  // ── 4. The Message button ───────────────────────────────────────────────────
  await jcheck("Message on people lists: opens the 1:1 chat with that person in the school on screen (two people who share two schools get one conversation per school), Back returns to the list, thumb-sized on phones", async () => {
    const dm = (a, b, school) => sql(`select c.id from chat_channels c where c.type = 'direct' and c.school_id = '${u(school)}' and (select count(*) from chat_channel_members m where m.channel_id = c.id and m.user_id in ('${u(a)}', '${u(b)}')) = 2 and (select count(*) from chat_channel_members m where m.channel_id = c.id) = 2`).trim().split("\n").filter(Boolean);
    const message = async (page, c, target, label, { phone }) => {
      const button = page.locator(`[data-testid="message-person"][data-person="${u(target)}"]`).first();
      await button.waitFor({ timeout: 10000 }).catch(() => { throw new Error(`${label}: no Message button for ${target}`); });
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      if (phone) expect(box.width >= 40 && box.height >= 40, `${label}: the Message button is ${Math.round(box.width)}x${Math.round(box.height)}px`);
      const from = page.url();
      await tap(button, `${label}: Message`);
      await page.waitForFunction(() => location.pathname === "/chat", null, { timeout: 15000 });
      await settle(page, 1200);
      return from;
    };
    // The owner and Tia are both in Beta and in Gamma.
    for (const [school, dev] of [["sB", "iPhone 13"], ["sC", "iPhone SE"]]) {
      await activate("own", school);
      const { c, page, failed } = await open("own", "/dashboard/admin/users", { dev });
      const from = await message(page, c, "tw", `${NAMES[school]} Users list`, { phone: true });
      await onlyThisSchool(page, school, `${NAMES[school]}: the conversation`);
      const text = await page.evaluate(() => document.body.innerText);
      expect(/Tia Twoschools/.test(text) && !/Olu Owner/.test(text.split("Tia Twoschools")[0].slice(-40)), `${NAMES[school]}: the chat isn't Tia's: ${text.replace(/\s+/g, " ").slice(0, 200)}`);
      // Say something, so the other school's conversation can be told apart.
      await page.locator("textarea").last().fill(`QX_${LETTER[school]}_hello Tia`);
      // On a phone Enter is a new line: the round Send button sends.
      await tap(page.getByRole("button", { name: /^send/i }).last(), "Send");
      for (let i = 0; i < 60 && !sql(`select count(*) from chat_messages where content = 'QX_${LETTER[school]}_hello Tia'`).trim().startsWith("1"); i++) await page.waitForTimeout(150);
      await page.locator("[data-message-id], li, div").filter({ hasText: new RegExp(`^\\s*QX_${LETTER[school]}_hello Tia`) }).first().waitFor({ timeout: 10000 });
      await auditPage(page, c, `${NAMES[school]} chat with Tia`, { phone: true });
      await page.goBack();
      await settle(page, 800);
      expect(page.url() === from, `${NAMES[school]}: Back from the chat went to ${page.url()}`);
      expect(failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `${NAMES[school]}: ${failed.join(", ")}`);
      await c.close();
    }
    expect(dm("own", "tw", "sB").length === 1 && dm("own", "tw", "sC").length === 1 && dm("own", "tw", "sA").length === 0, `one conversation per school they share: Beta ${dm("own", "tw", "sB").length}, Gamma ${dm("own", "tw", "sC").length}, Alpha ${dm("own", "tw", "sA").length}`);
    const said = (school) => sql(`select string_agg(content, ',') from chat_messages where channel_id = '${dm("own", "tw", school)[0]}'`).trim();
    expect(said("sB") === "QX_B_hello Tia" && said("sC") === "QX_C_hello Tia", `each school's conversation holds its own words: Beta "${said("sB")}", Gamma "${said("sC")}"`);
    // Tia opens Gamma's from the notification while working in Beta: Gamma's words only.
    await activate("tw", "sB");
    {
      const { c, page } = await open("tw", "/notifications", { dev: "iPhone 13" });
      await tap(page.getByTestId("notification-row").filter({ hasText: "QX_C_hello" }).first(), "Tia's Gamma chat notice");
      await page.getByText("QX_C_hello Tia").first().waitFor({ timeout: 15000 });
      await settle(page, 800);
      await onlyThisSchool(page, "sC", "Tia's notice from Gamma");
      await c.close();
    }
    // A teacher: the course roster, the gradebook and the roll (Mia teaches at Beta; she is an admin at Alpha).
    await activate("mx", "sB");
    for (const dev of ["iPhone SE", "Desktop"]) {
      for (const [where, go] of [
        ["course roster", async (page) => { await page.goto(BASE + `/dashboard/teacher/courses/${u("cB2")}`, { waitUntil: "load" }); await settle(page, 1200); await tap(page.getByRole("tab", { name: /students/i }), "the Students tab"); }],
        ["gradebook", async (page) => { await page.goto(BASE + "/dashboard/teacher/gradebook", { waitUntil: "load" }); await settle(page, 1200); await tap(page.getByText("QX_B_course2").last(), "the course in the gradebook"); await settle(page, 800); }],
        ["attendance", async (page) => { await page.goto(BASE + `/dashboard/teacher/attendance?course=${u("cB2")}`, { waitUntil: "load" }); await settle(page, 1200); }],
      ]) {
        const { c, page } = await open("mx", null, { dev });
        await go(page);
        await message(page, c, "sB1", `${dev} ${where}`, { phone: isPhone(dev) });
        await onlyThisSchool(page, "sB", `${dev} ${where}: the conversation`);
        expect(/Bo Beta/.test(await page.evaluate(() => document.body.innerText)), `${dev} ${where}: the chat isn't Bo's`);
        await c.close();
      }
    }
    expect(dm("mx", "sB1", "sB").length === 1, `six starts from three lists made ${dm("mx", "sB1", "sB").length} conversations`);
    // The student's card on the Users list (phone): Sid is a student at Alpha and at Beta; the owner is in Alpha.
    await activate("own", "sA");
    {
      const { c, page } = await open("own", "/dashboard/admin/users", { dev: "iPhone 13", lang: "fr" });
      await tap(page.getByRole("tab").nth(1), "the Students tab");
      await tap(page.getByText("Sid Twoschools").first(), "Sid's row");
      const inCard = page.locator('[role=dialog] [data-testid="message-person"]').first();
      await inCard.waitFor({ timeout: 10000 });
      await tap(inCard, "Message on Sid's card");
      await page.waitForFunction(() => location.pathname === "/chat", null, { timeout: 15000 });
      await settle(page, 1000);
      await onlyThisSchool(page, "sA", "from Sid's card");
      await auditPage(page, c, "chat from the card (fr)", { phone: true });
      await c.close();
    }
    expect(dm("own", "sw", "sA").length === 1 && dm("own", "sw", "sB").length === 0, "Sid's conversation is Alpha's only");
    // Nobody messages themselves, and students and parents get no Message buttons.
    for (const [who, p] of [["sA1", `/dashboard/student/courses/${u("cA1")}`], ["pA", "/dashboard/parent"]]) {
      const { c, page } = await open(who, p, { dev: "Desktop" });
      expect((await page.locator('[data-testid="message-person"]').count()) === 0, `${who} sees Message buttons on ${p}`);
      await c.close();
    }
  });

  // ── 10 + 11. Settings and Branding: save, reload, read back; the other school untouched ──
  await jcheck("settings and branding: what is saved is there after a reload, in that school only; the home-card preview shows the school on screen (320px, 390px, 1280px; French and Swahili)", async () => {
    const row = (s) => sql(`select coalesce(description, '') || '|' || coalesce(website, '') || '|' || coalesce(tagline, '') from schools where id = '${u(s)}'`).trim();
    await activate("own", "sB");
    {
      const { c, page, failed } = await open("own", "/dashboard/admin/settings", { dev: "iPhone 13" });
      await tap(page.getByRole("tab", { name: /school/i }).first(), "the School tab");
      await page.locator("#adminsettings-description").fill("QX_B_newdescription");
      await page.locator("#adminsettings-website").fill("https://beta.example.org");
      await tap(page.locator("[role=tabpanel]:visible").getByRole("button", { name: /^save/i }).first(), "Save");
      await page.locator("[data-sonner-toast]").first().waitFor({ timeout: 10000 });
      expect(row("sB").startsWith("QX_B_newdescription|https://beta.example.org|"), `Beta after saving: ${row("sB")} ("${await toasts(page)}")`);
      expect(!/QX_B_new|beta\.example/.test(row("sA") + row("sC")), "another school got Beta's settings");
      await page.reload({ waitUntil: "load" });
      await settle(page, 1200);
      await tap(page.getByRole("tab", { name: /school/i }).first(), "the School tab");
      expect((await page.locator("#adminsettings-description").inputValue()) === "QX_B_newdescription" && (await page.locator("#adminsettings-website").inputValue()) === "https://beta.example.org", "the saved settings aren't there after a reload");
      // In Alpha the form is Alpha's.
      await switchFromMore(page, "sA");
      await page.goto(BASE + "/dashboard/admin/settings", { waitUntil: "load" });
      await settle(page, 1200);
      await tap(page.getByRole("tab", { name: /school/i }).first(), "the School tab");
      expect((await page.locator("#adminsettings-school-name").inputValue()) === "Alpha" && (await page.locator("#adminsettings-description").inputValue()) === "", "Alpha's form shows Beta's values");
      await auditPage(page, c, "Alpha settings", { phone: true });
      expect(failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `settings: ${failed.join(", ")}`);
      await c.close();
    }
    for (const [dev, lang, school, word] of [["iPhone SE", "sw", "sB", "QX_B_tag_sw"], ["iPhone 13", "fr", "sA", "QX_A_tag_fr"], ["Desktop", "en", "sB", "QX_B_tag_en"]]) {
      await activate("own", school);
      const { c, page, failed } = await open("own", "/dashboard/admin/branding", { dev, lang });
      await page.locator("#adminschoolbranding-tagline").waitFor({ timeout: 15000 });
      await page.locator("#adminschoolbranding-tagline").fill(word);
      // The Hero tab's preview of the school's card on the home page.
      await tap(page.getByRole("tab").nth(1), "the Hero tab");
      const preview = page.getByTestId("home-card-preview");
      await preview.waitFor({ timeout: 10000 });
      await preview.scrollIntoViewIfNeeded();
      const seen = await preview.evaluate((el) => { const r = el.getBoundingClientRect(); const strip = el.querySelector(".h-28"); return { text: el.innerText, left: r.left, right: r.right, vw: window.innerWidth, strip: strip ? getComputedStyle(strip).backgroundImage : "" }; });
      expect(seen.text.includes(NAMES[school]) && !seen.text.includes(NAMES[school === "sA" ? "sB" : "sA"]), `${dev} ${lang}: the preview names ${JSON.stringify(seen.text.slice(0, 120))}`);
      expect(seen.left >= 0 && seen.right <= seen.vw + 1, `${dev} ${lang}: the preview runs off the screen (${Math.round(seen.left)}..${Math.round(seen.right)} of ${seen.vw})`);
      const rgb = school === "sA" ? "170, 34, 51" : "34, 68, 170";
      expect(seen.strip.includes(rgb), `${dev} ${lang}: the preview isn't in ${NAMES[school]}'s colour: ${seen.strip}`);
      await shot(page, `branding-preview-${dev.replace(/\W/g, "")}-${lang}`);
      await auditPage(page, c, `branding ${dev} ${lang}`, { phone: isPhone(dev) });
      await tap(page.getByRole("button", { name: /^(save|enregistrer|hifadhi)/i }).first(), "Save branding");
      for (let i = 0; i < 40 && !row(school).endsWith(`|${word}`); i++) await page.waitForTimeout(150);
      expect(row(school).endsWith(`|${word}`), `${dev} ${lang}: the tagline wasn't saved: ${row(school)} ("${await toasts(page)}")`);
      await page.reload({ waitUntil: "load" });
      await page.locator("#adminschoolbranding-tagline").waitFor({ timeout: 15000 });
      await settle(page, 800);
      expect((await page.locator("#adminschoolbranding-tagline").inputValue()) === word, `${dev} ${lang}: the tagline isn't there after a reload`);
      expect(failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `branding ${dev}: ${failed.join(", ")}`);
      await c.close();
    }
    expect(row("sA").endsWith("|QX_A_tag_fr") && row("sB").endsWith("|QX_B_tag_en") && row("sC").endsWith("|QX_C_tagline"), `each school kept its own tagline: ${row("sA")} / ${row("sB")} / ${row("sC")}`);
  });

  // ── 6. Admissions: apply → email code → approve → set a password → the dashboard ──
  await jcheck("admissions: a visitor applies on a 320px phone with the emailed code, the owner approves on a phone, the applicant sets a password from the email and lands on Alpha's student dashboard, then signs in with it", async () => {
    const mailTo = (to) => ctx.emails.filter((e) => e.to === to);
    const linksIn = (mail) => [...(mail?.html ?? "").matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    await activate("own", "sA");
    // The owner opens applications from the Admissions page.
    const admin = await open("own", "/dashboard/admin/admissions", { dev: "iPhone 13" });
    await tap(admin.page.getByRole("button", { name: /publish now/i }), "Publish Now");
    for (let i = 0; i < 40 && sql(`select applications_open from schools where id = '${u("sA")}'`).trim() !== "t"; i++) await admin.page.waitForTimeout(150);
    expect(sql(`select applications_open::text || '/' || (select applications_open::text from schools where id = '${u("sB")}') from schools where id = '${u("sA")}'`).trim() === "true/false", "Publish Now opened applications somewhere other than Alpha only");
    // The visitor, in Swahili first (nothing untranslated on the way in), then in English.
    {
      const c = await newContext("iPhone 13", { lang: "sw" });
      const page = await newPage(c);
      await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
      await page.getByTestId("program-picker").waitFor({ timeout: 15000 });
      await settle(page, 600);
      await auditPage(page, c, "apply, step 1 (sw)", { phone: true });
      await page.getByRole("button", { name: /QX_A_program/ }).first().click();
      await page.getByTestId("apply-continue").click();
      await page.locator("#guest-first-name").waitFor({ timeout: 15000 });
      await settle(page, 600);
      await auditPage(page, c, "apply, your details (sw)", { phone: true });
      await c.close();
    }
    const c = await newContext("iPhone SE", { lang: "en" });
    const page = await newPage(c);
    const failed = [];
    page.on("response", (r) => { const x = new URL(r.url()); if (x.pathname.startsWith("/api/") && r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${x.pathname}`); });
    await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
    await tap(page.getByRole("button", { name: /QX_A_program/ }).first(), "the program");
    await settle(page, 500);
    expect((await marksOnScreen(page)) === "A", `the apply page shows another school's programs or courses (${await marksOnScreen(page)})`);
    await auditPage(page, c, "apply, program", { phone: true });
    await tap(page.getByTestId("apply-continue"), "Continue to your details");
    await page.locator("#guest-first-name").fill("Nia");
    await page.locator("#guest-last-name").fill("Newcomer");
    await page.locator("#guest-email").fill("nia.new@x.test");
    await tap(page.getByRole("button", { name: /email me a code/i }), "Email me a code");
    await page.locator("#guest-code").waitFor({ timeout: 10000 });
    await auditPage(page, c, "apply, code sent", { phone: true });
    const code = (mailTo("nia.new@x.test").at(-1)?.subject.match(/\b\d{6}\b/) ?? [])[0];
    expect(!!code, "no code was emailed to the applicant");
    // A wrong code says so and lets nobody through.
    await page.locator("#guest-code").fill(code === "000000" ? "111111" : "000000");
    await tap(page.getByRole("button", { name: /confirm email/i }), "Confirm email (wrong code)");
    await settle(page, 800);
    expect(!/Email confirmed/.test(await page.evaluate(() => document.body.innerText)), "a wrong code confirmed the email");
    failed.length = 0; c.__problems.length = 0;
    await page.locator("#guest-code").fill(code);
    await tap(page.getByRole("button", { name: /confirm email/i }), "Confirm email");
    await page.getByText("Email confirmed").first().waitFor({ timeout: 10000 });
    await tap(page.getByTestId("guest-continue"), "Continue to the form");
    await page.locator("textarea").first().fill("QX_A_please let me in");
    await tap(page.getByRole("button", { name: /review application/i }), "Review Application");
    await settle(page, 500);
    await auditPage(page, c, "apply, review", { phone: true });
    await tap(page.getByRole("button", { name: /submit application/i }), "Submit Application");
    await page.waitForFunction(() => location.pathname === "/applications/status", null, { timeout: 15000 });
    await settle(page, 800);
    await auditPage(page, c, "application status", { phone: true });
    await shot(page, "apply-status-320");
    const app = sql(`select status || '|' || school_id from student_applications where school_id = '${u("sA")}' order by created_at desc limit 1`).trim();
    expect(app === `submitted|${u("sA")}`, `the application: ${app}`);
    expect(sql(`select count(*) from student_applications where school_id <> '${u("sA")}' and applicant_email = 'nia.new@x.test'`).trim() === "0", "the application reached another school");
    expect(failed.length === 0, `applying: ${failed.join(", ")}`);
    // The private status link in the "we received it" email opens the same page on another device.
    const statusLink = linksIn(mailTo("nia.new@x.test").find((e) => /received/i.test(e.subject))).find((l) => /applications\/status/.test(l));
    expect(!!statusLink, "the confirmation email carries no status link");
    {
      const c2 = await newContext("Desktop", { lang: "fr" });
      const p2 = await newPage(c2);
      await p2.goto(statusLink.replace("https://app.test", BASE), { waitUntil: "load" });
      await settle(p2, 1200);
      expect(/Nia Newcomer/.test(await p2.evaluate(() => document.body.innerText)), "the emailed status link doesn't show the application");
      await auditPage(p2, c2, "status link (fr, desktop)", { phone: false });
      await c2.close();
    }
    await c.close();
    // Every admin of Alpha is told, nobody else.
    const told = ctx.emails.filter((e) => /candidature|application to/i.test(e.subject) && e.to !== "nia.new@x.test").map((e) => e.to).sort().join(",");
    expect(told === "admina@x.test,mx@x.test,own@x.test", `told about the application: ${told}`);
    // The owner approves on the phone.
    await admin.page.reload({ waitUntil: "load" });
    await settle(admin.page, 1200);
    await tap(admin.page.getByRole("button", { name: /Nia Newcomer/ }).last(), "Nia's application");
    await tap(admin.page.getByRole("button", { name: /approve application/i }), "Approve Application");
    for (let i = 0; i < 60 && !sql(`select status from student_applications where school_id = '${u("sA")}' order by created_at desc limit 1`).trim().startsWith("approved"); i++) await admin.page.waitForTimeout(200);
    const nia = sql(`select applicant_id from student_applications where school_id = '${u("sA")}' and status = 'approved' order by created_at desc limit 1`).trim();
    expect(/^[0-9a-f-]{36}$/.test(nia), `approving made no account ("${await toasts(admin.page)}")`);
    expect(sql(`select string_agg(school_id::text || ':' || role, ',') from school_memberships where user_id = '${nia}'`).trim() === `${u("sA")}:student`, "the new student belongs somewhere other than Alpha as a student");
    await settle(admin.page, 800);
    await auditPage(admin.page, admin.c, "admissions after approving", { phone: true });
    expect(admin.failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `approving: ${admin.failed.join(", ")}`);
    await admin.c.close();
    // The applicant: the link in the congratulations email, a password, the dashboard.
    const action = linksIn(mailTo("nia.new@x.test").at(-1)).find((l) => /\/auth\/v1\/verify/.test(l));
    expect(!!action, `the admission email carries no set-up link: ${mailTo("nia.new@x.test").at(-1)?.subject}`);
    const landing = (await fetch(action, { redirect: "manual" })).headers.get("location");
    const sc = await newContext("iPhone SE", { lang: "en" });
    const sp = await newPage(sc);
    await sp.goto(landing.replace("https://app.test", BASE), { waitUntil: "load" });
    await sp.locator("input[type=password]").first().waitFor({ timeout: 15000 });
    await settle(sp, 500);
    await auditPage(sp, sc, "choose a password", { phone: true });
    for (const i of [0, 1]) await sp.locator("input[type=password]").nth(i).fill(PASSWORD);
    await tap(sp.locator("button[type=submit]").last(), "Update password");
    await sp.waitForFunction(() => location.pathname === "/dashboard/student", null, { timeout: 20000 });
    await settle(sp, 1500);
    await onlyThisSchool(sp, "sA", "the new student's first dashboard");
    expect(/Nia/.test(await sp.evaluate(() => document.body.innerText)), "the dashboard doesn't greet the new student");
    await auditPage(sp, sc, "the new student's dashboard", { phone: true });
    await shot(sp, "admitted-dashboard-320");
    // The emailed link is spent: opening it again signs nobody in.
    const again = (await fetch(action, { redirect: "manual" })).headers.get("location");
    expect(/error=/.test(again), "the set-up link works twice");
    await sc.close();
    // Later, on another device: the sign-in page with the email and that password.
    const lc = await newContext("iPhone 13", { lang: "en" });
    const lp = await newPage(lc);
    await lp.goto(BASE + "/auth/login", { waitUntil: "load" });
    await lp.locator("input[type=email]").first().fill("nia.new@x.test");
    await lp.locator("input[type=password]").first().fill(PASSWORD);
    await tap(lp.locator("button[type=submit]").first(), "Sign in");
    await lp.waitForFunction(() => location.pathname.startsWith("/dashboard/student"), null, { timeout: 20000 });
    await settle(lp, 1200);
    await onlyThisSchool(lp, "sA", "after signing in with the new password");
    await lc.close();
  });

  // ── 7. Creating a school: the form with its email code, approval, the first dashboard; the "Confirm your email" banner ──
  await jcheck("creating a school: an account with no school sends the request with the emailed code on a phone, a super admin approves, the new owner's dashboard is the new school's and asks for no second code; an existing owner's \"Confirm your email\" banner goes away for good once confirmed", async () => {
    const orla = u("orphan");
    {
      const { c, page } = await open("orphan", "/onboarding/setup", { dev: "iPhone SE", lang: "sw" });
      await page.locator("form input").first().waitFor({ timeout: 15000 });
      await auditPage(page, c, "create your school (sw, 320px)", { phone: true });
      await c.close();
    }
    const { c, page, failed } = await open("orphan", "/onboarding/setup", { dev: "iPhone 13" });
    await page.locator('input[placeholder="Jane Doe"]').fill("Orla Noschool");
    await page.locator('input[placeholder="e.g. Solomon Academy"]').fill("QX_N_Newschool Academy");
    await page.getByText(/qx-n-newschool-academy is available/).first().waitFor({ timeout: 10000 });
    await tap(page.getByRole("button", { name: /send request/i }), "Send request");
    await page.getByTestId("setup-code-step").waitFor({ timeout: 10000 });
    await settle(page, 400);
    await auditPage(page, c, "create your school, code step", { phone: true });
    const code = (ctx.emails.filter((e) => e.to === "orphan@x.test").at(-1)?.subject.match(/\b\d{6}\b/) ?? [])[0];
    expect(!!code, "no code was emailed for the school request");
    expect(sql("select count(*) from school_creation_requests").trim() === "0", "a request was filed before the email was confirmed");
    await page.locator("#setup-code").fill(code === "000000" ? "111111" : "000000");
    await tap(page.getByTestId("setup-code-confirm"), "Confirm (wrong code)");
    await page.getByTestId("setup-code-error").waitFor({ timeout: 10000 });
    expect(sql("select count(*) from school_creation_requests").trim() === "0", "a wrong code filed the request");
    failed.length = 0; c.__problems.length = 0;
    await page.locator("#setup-code").fill(code);
    await tap(page.getByTestId("setup-code-confirm"), "Confirm and send request");
    await page.getByText(/reviewing your school/i).first().waitFor({ timeout: 15000 });
    await auditPage(page, c, "request received", { phone: true });
    expect(sql(`select status || '|' || requested_slug || '|' || (email_verified_at is not null)::text from school_creation_requests where requester_id = '${orla}'`).trim() === "pending|qx-n-newschool-academy|true", "the request isn't pending with a confirmed email");
    expect(ctx.emails.some((e) => e.to === "super@x.test"), "the platform team wasn't told about the request");
    // The super admin approves from the console.
    {
      const s2 = await open("superP", "/super_admin?section=school-requests", { dev: "Desktop" });
      await tap(s2.page.getByRole("button", { name: /^approve$/i }).first(), "Approve");
      await tap(s2.page.locator("[role=dialog] button, [role=alertdialog] button").filter({ hasText: /approve/i }).last(), "Approve & Create School");
      for (let i = 0; i < 60 && sql(`select count(*) from schools where slug = 'qx-n-newschool-academy'`).trim() !== "1"; i++) await s2.page.waitForTimeout(200);
      await settle(s2.page, 800);
      await auditPage(s2.page, s2.c, "console after approving", { phone: false });
      expect(s2.failed.length === 0, `approving the school: ${s2.failed.join(", ")}`);
      await s2.c.close();
    }
    const school = sql(`select id from schools where slug = 'qx-n-newschool-academy'`).trim();
    expect(sql(`select string_agg(school_id::text || ':' || role, ',') from school_memberships where user_id = '${orla}'`).trim() === `${school}:admin` && sql(`select owner_id from schools where id = '${school}'`).trim() === orla, "the requester isn't the new school's owner and admin (only)");
    expect(ctx.emails.some((e) => e.to === "orphan@x.test" && /approved/i.test(e.subject)), "the requester wasn't told the school was approved");
    // The page they were left on says so, and the dashboard is the new school's.
    await page.reload({ waitUntil: "load" });
    await page.getByText(/your school is ready/i).first().waitFor({ timeout: 15000 });
    await tap(page.getByRole("link", { name: /set up your school/i }).or(page.getByRole("button", { name: /set up your school/i })).first(), "Set up your school");
    await page.waitForFunction(() => location.pathname.startsWith("/dashboard/admin"), null, { timeout: 20000 });
    await settle(page, 1500);
    expect((await headerSchool(page)) === "QX_N_Newschool Academy" && (await marksOnScreen(page)) === "", `the new owner's dashboard: header "${await headerSchool(page)}", other schools' content "${await marksOnScreen(page)}"`);
    expect((await page.locator("#email-verify-input").count()) === 0, "the new owner, who confirmed their email to send the request, is asked to confirm it again");
    await auditPage(page, c, "the new owner's dashboard", { phone: true });
    await shot(page, "new-school-dashboard");
    expect(failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `creating a school: ${failed.join(", ")}`);
    await c.close();
    // An owner who never confirmed: the banner, the code, gone for good.
    await activate("own", "sB");
    {
      const o = await open("own", "/dashboard/admin", { dev: "iPhone 13", lang: "fr" });
      await o.page.locator("#email-verify-input").waitFor({ timeout: 15000 });
      await auditPage(o.page, o.c, "Confirm your email banner (fr)", { phone: true });
      const mine = (ctx.emails.filter((e) => e.to === "own@x.test").at(-1)?.subject.match(/\b\d{6}\b/) ?? [])[0];
      expect(!!mine, "the banner says a code was sent, but none was emailed");
      await o.page.locator("#email-verify-input").fill(mine);
      await tap(o.page.getByTestId("email-verify-banner").locator('[data-testid$="-confirm"]').first(), "Confirm");
      for (let i = 0; i < 60 && sql(`select (email_verified_at is not null)::text from profiles where id = '${u("own")}'`).trim() !== "true"; i++) await o.page.waitForTimeout(200);
      expect(sql(`select (email_verified_at is not null)::text from profiles where id = '${u("own")}'`).trim() === "true", `the code from the email didn't confirm the address ("${await toasts(o.page)}")`);
      await o.page.locator("#email-verify-input").waitFor({ state: "detached", timeout: 10000 }).catch(() => { throw new Error("the banner stays after the email was confirmed"); });
      await switchFromMore(o.page, "sA");
      await o.page.reload({ waitUntil: "load" });
      await settle(o.page, 1500);
      expect((await o.page.locator("#email-verify-input").count()) === 0, "the banner is back in the owner's other school");
      await o.c.close();
    }
  });

  // ── 9. Tuition: the pay screens, with a stand-in for Stripe ──
  await jcheck("tuition pay screens: card payment only where the school has it (Alpha yes, Beta no); the student pays on a phone through Stripe's page for Alpha's account and comes back to a paid balance; a cancelled payment says so and changes nothing; the parent sees the same balance", async () => {
    const owed = (student) => sql(`select coalesce(sum(amount_cents), 0) from tuition_ledger_entries where student_id = '${u(student)}' and kind = 'payment'`).trim();
    const text = (page) => page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
    await stripeOn();
    try {
      // Each student's plan has its one instalment, as a plan made in the app does.
      sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}';
           insert into tuition_installments (payment_id, installment_number, amount_cents, due_date) values ('${u("tp_sA")}', 1, 5000, '2031-12-05'), ('${u("tp_sB")}', 1, 5000, '2031-12-05')`);
      // Beta has no card payments: its student is told to pay the school, and has no Pay button.
      {
        const { c, page } = await open("sB1", "/dashboard/student/tuition", { dev: "iPhone 13", lang: "fr" });
        await settle(page, 800);
        expect((await page.getByRole("button", { name: /\$|€|£|payer|pay/i }).count()) === 0, `Beta's student is offered a card payment: ${(await text(page)).slice(0, 300)}`);
        await onlyThisSchool(page, "sB", "Beta's tuition page");
        await auditPage(page, c, "tuition without card payments (fr)", { phone: true });
        await c.close();
      }
      const before = owed("sA1");
      const { c, page, failed } = await open("sA1", "/dashboard/student/tuition", { dev: "iPhone SE" });
      const pay = page.getByRole("button", { name: /^pay /i }).first();
      await pay.waitFor({ timeout: 15000 }).catch(async () => { throw new Error(`Alpha's student has no Pay button: ${(await text(page)).slice(0, 300)}`); });
      await auditPage(page, c, "tuition with card payments (320px)", { phone: true });
      await shot(page, "tuition-pay-320");
      const label = (await pay.innerText()).trim();
      // Stripe's page: wherever the app sends the browser, record it instead of leaving the test.
      let sentTo = "";
      await c.route(/checkout\.stripe\.test/, (route) => { sentTo = route.request().url(); return route.fulfill({ status: 200, contentType: "text/html", body: "<title>Stripe</title><h1>Stripe test page</h1>" }); });
      await tap(pay, "Pay");
      await page.waitForURL(/checkout\.stripe\.test/, { timeout: 15000 }).catch(async () => { throw new Error(`Pay didn't open Stripe ("${await toasts(page)}", now on ${page.url()}, sent to "${sentTo}", ${failed.join(", ")}, Stripe calls ${stripe.calls.map((x) => x.path).join(",")}, ${c.__problems.join(" ; ")})`); });
      const session = [...stripe.sessions.values()].at(-1);
      const made = stripe.calls.filter((x) => x.path === "/v1/checkout/sessions" && x.method === "POST");
      expect(made.length === 1 && made[0].account === "acct_alpha", `checkout sessions made: ${made.length}, on account ${made[0]?.account}`);
      expect(label.includes((session.amount_total / 100).toFixed(2)), `the button said "${label}" and Stripe was asked for ${session.amount_total} ${session.currency}`);
      expect(session.metadata.tuition_payment_id === u("tp_sA"), `the session is for payment ${session.metadata.tuition_payment_id}`);
      // Cancel first: back on the tuition page, told so, nothing paid.
      await page.goto(session.cancel_url.replace("https://app.test", BASE), { waitUntil: "load" });
      await page.locator("[data-sonner-toast]").first().waitFor({ timeout: 10000 });
      expect(/cancel/i.test(await toasts(page)) && owed("sA1") === before, `after cancelling: "${await toasts(page)}", paid ${owed("sA1")} (was ${before})`);
      await page.getByRole("button", { name: /^pay /i }).first().waitFor({ timeout: 10000 });
      // Then pay: Stripe's signed message arrives, the browser returns.
      expect((await paid(ctx.base, session)) === 200, "the webhook refused Stripe's signed message");
      await page.goto(session.success_url.replace("https://app.test", BASE), { waitUntil: "load" });
      await settle(page, 1500);
      const after = await text(page);
      expect(Number(owed("sA1")) === Number(before) + session.amount_total, `the ledger after paying: ${owed("sA1")} (was ${before}, paid ${session.amount_total})`);
      expect(/Outstanding \$0\.00/.test(after) && (await page.getByRole("button", { name: /^pay /i }).count()) === 0, `after paying the page still asks for money: ${after.slice(0, 400)}`);
      await onlyThisSchool(page, "sA", "the tuition page after paying");
      await auditPage(page, c, "tuition after paying", { phone: true });
      expect(failed.length === 0, `paying: ${failed.join(", ")}`);
      await c.close();
      // Nothing moved in Beta, and Sam's parent (staff at Beta) sees Alpha's paid balance.
      expect(sql(`select count(*) from tuition_ledger_entries where school_id <> '${u("sA")}' and method <> 'cash'`).trim() === "0", "the card payment was written to another school's ledger");
      await activate("ps", "sA");
      {
        const { c: pc, page: pp } = await open("ps", `/dashboard/parent/tuition?student=${u("sA1")}`, { dev: "iPhone 13", lang: "sw" });
        await settle(pp, 1000);
        const seen = await text(pp);
        expect(/Kinachodaiwa US\$\s?0[.,]00/.test(seen) && /Imelipwa yote/.test(seen), `the parent still sees money owed: ${seen.slice(0, 400)}`);
        // The due date is in December: "Des" in Swahili, like every other date on the page.
        expect(/5 Des 2031/.test(seen) && !/Dec 2031/.test(seen), `a date on the Swahili page is in English: ${(seen.match(/.{30}2031.{10}/) ?? [seen.slice(0, 300)])[0]}`);
        await onlyThisSchool(pp, "sA", "the parent's tuition page");
        await auditPage(pp, pc, "parent tuition (sw)", { phone: true });
        await pc.close();
      }
    } finally { stripeOff(); }
  });

  // ── 12. Public pages and the phone bars at large text sizes ──
  await jcheck("large text: public pages and the bottom bars (Join / Create, the app's tabs) at 125% and 150% text on 320px and 390px phones, in French and Swahili: nothing runs off the screen, no label is cut, nothing hides under a bar", async () => {
    const bigger = async (page, pct) => { await page.addStyleTag({ content: `html { font-size: ${pct}% !important; }` }); await settle(page, 500); };
    /** Controls cut off by the screen edge, clipped labels in fixed bars, and how much of the screen the bars take. */
    const measure = (page) => page.evaluate(() => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest("[aria-hidden=true]"); };
      const scrolled = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll") return true; } return false; };
      const off = [];
      for (const el of document.querySelectorAll("a[href],button,input,select,textarea,h1,h2")) {
        if (!visible(el) || scrolled(el)) continue;
        const r = el.getBoundingClientRect();
        // Cut by the screen's edge (something wholly outside is a drawer put away on purpose).
        if ((r.right > vw + 2 && r.left < vw - 2) || (r.left < -2 && r.right > 2)) off.push(`${el.tagName.toLowerCase()}[${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24)}] ${Math.round(r.left)}..${Math.round(r.right)}`);
      }
      const bars = [...document.querySelectorAll("body *")].filter((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.position === "fixed" && r.height > 0 && r.width >= vw - 2 && r.bottom >= vh - 2 && r.height < vh * 0.8 && visible(el); });
      const cut = [];
      let tallest = 0;
      for (const bar of bars) {
        tallest = Math.max(tallest, bar.getBoundingClientRect().height);
        for (const el of bar.querySelectorAll("a,button")) {
          if (!visible(el)) continue;
          const label = [...el.querySelectorAll("span,div,p")].find((x) => x.children.length === 0 && x.textContent.trim()) ?? el;
          const cs = getComputedStyle(label);
          const clipped = (label.scrollWidth > label.clientWidth + 1 && cs.overflowX !== "visible") || (label.scrollHeight > label.clientHeight + 1 && cs.overflowY !== "visible");
          if (clipped) cut.push(`"${label.textContent.trim().slice(0, 24)}" ${label.clientWidth}/${label.scrollWidth}px`);
        }
      }
      return { overflow: document.documentElement.scrollWidth - vw, off: [...new Set(off)].slice(0, 5), cut: [...new Set(cut)].slice(0, 6), bar: Math.round((tallest / vh) * 100) };
    });
    const look = async (page, label) => {
      const m = await measure(page);
      const bad = [...(m.overflow > 2 ? [`sideways scroll ${m.overflow}px`] : []), ...m.off.map((x) => "off the screen: " + x), ...m.cut.map((x) => "label cut in the bottom bar: " + x), ...(m.bar > 34 ? [`the bottom bar takes ${m.bar}% of the screen`] : [])];
      if (bad.length) { await shot(page, `large-text-${label.replace(/\W+/g, "-").slice(0, 60)}`); issues.push(`${label}: ${bad.join(" | ")}`); }
    };
    const issues = [];
    sql(`update schools set applications_open = true where id = '${u("sA")}'`);
    const pages = ["/", "/alpha", "/alpha/apply", "/schools/alpha", "/auth/login", "/auth/register", "/onboarding/join", "/help", "/verify"];
    for (const [dev, lang, pct] of [["iPhone SE", "sw", 125], ["iPhone SE", "fr", 150], ["iPhone 13", "sw", 150]]) {
      const c = await newContext(dev, { lang });
      const page = await newPage(c);
      for (const p of pages) {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 500);
        await bigger(page, pct);
        await look(page, `${dev} ${lang} ${pct}% ${p}`);
        await env.nothingUnderFixedBars(page, `${dev} ${lang} ${pct}% ${p}`).catch((e) => issues.push(e.message));
      }
      c.__problems.length = 0;
      await c.close();
    }
    // Signed in: the header and the tab bar of each kind of person.
    await activate("own", "sA");
    await activate("pw", "sA");
    for (const [who, home, lang, pct] of [["own", "/dashboard/admin", "sw", 125], ["sA1", "/dashboard/student", "fr", 150], ["pw", "/dashboard/parent", "sw", 150], ["tA", "/dashboard/teacher", "fr", 125]]) {
      const { c, page } = await open(who, home, { dev: "iPhone SE", lang });
      await bigger(page, pct);
      await look(page, `${who} ${lang} ${pct}% ${home}`);
      expect((await headerSchool(page)) === "Alpha", `${who} at ${pct}%: the header no longer names the school ("${await headerSchool(page)}")`);
      await env.nothingUnderFixedBars(page, `${who} ${lang} ${pct}% ${home}`).catch((e) => issues.push(e.message));
      c.__problems.length = 0;
      await c.close();
    }
    expect(issues.length === 0, issues.join("\n     "));
  });

  // ── 14. Signed in, the signal drops, then comes back ──
  await jcheck("offline then online, signed in: a hand-in sent with no signal never says it was handed in and keeps the answer; pages already opened still open; back online the same answer goes through once", async () => {
    sql(`insert into assignments (id, course_id, title, is_published, points_possible, due_date) values (gen_random_uuid(), '${u("cA1")}', 'QX_A_tunnel', true, 10, now() + interval '3 days')`);
    const stored = () => sql(`select count(*) || '|' || coalesce(string_agg(content, ','), '') from submissions s join assignments a on a.id = s.assignment_id where a.title = 'QX_A_tunnel'`).trim();
    const c = await newContext("iPhone 13", { sw: "allow" });
    await signInScript(c, "sA1");
    const page = await newPage(c);
    await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true), null, { timeout: 20000 });
    await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await settle(page, 1500);
    const row = page.getByText("QX_A_tunnel").first().locator("xpath=ancestor::*[.//button][1]");
    await row.waitFor({ timeout: 15000 });
    await tap(row.getByRole("button", { name: /submit/i }).first(), "Submit on the assignment");
    await page.locator("#comment").fill("QX_A_written in the tunnel");
    await page.waitForTimeout(400);
    await c.setOffline(true);
    await tap(page.getByRole("button", { name: /submit to teacher|hand in|submit/i }).last(), "Submit with no signal");
    await page.waitForTimeout(3500);
    const said = `${await toasts(page)} ${await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "))}`;
    expect(stored().startsWith("0|"), `a hand-in with no signal reached the server?! ${stored()}`);
    expect(!/handed in|submitted (successfully|to)|turned in/i.test(await toasts(page)), `with no signal the app said the work was handed in: "${await toasts(page)}"`);
    const kept = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("sq_draft:")).map(([, v]) => v).join(" "));
    const inBox = await page.locator("#comment").inputValue().catch(() => "");
    expect(/written in the tunnel/.test(kept) || /written in the tunnel/.test(inBox), `the answer typed before the signal dropped is gone (box: "${inBox}", saved: "${kept.slice(0, 80)}"; the screen said: ${said.slice(0, 200)})`);
    // Opening the app again with no signal: it says so and waits; it never shows the sign-in page
    // (or a "couldn't load" error) to someone who hasn't signed out.
    await page.goto(BASE + "/dashboard/student", { waitUntil: "load" }).catch(() => {});
    await page.getByTestId("waiting-for-network").waitFor({ timeout: 25000 }).catch(() => {});
    const offline = await page.evaluate(() => ({ waiting: !!document.querySelector('[data-testid="waiting-for-network"]'), path: location.pathname, text: document.body.innerText.replace(/\s+/g, " ").slice(0, 160) }));
    await shot(page, "offline-dashboard");
    expect(offline.waiting && offline.path === "/dashboard/student", `with no signal a signed-in student was sent to ${offline.path}: "${offline.text}"`);
    await auditPage(page, c, "the no-signal screen", { phone: true }).catch((e) => { if (!/Failed to load|ERR_INTERNET|net::/.test(e.message)) throw e; });
    // The signal is back: the page opens by itself.
    await c.setOffline(false);
    c.__problems.length = 0;
    await page.locator('[data-testid="bottom-nav"]').waitFor({ timeout: 25000 }).catch(() => { throw new Error("back online, the page didn't open again by itself"); });
    // The signal is back: the answer is still there and goes through, once.
    await page.goto(BASE + "/dashboard/student/assignments", { waitUntil: "load" });
    await settle(page, 1500);
    const row2 = page.getByText("QX_A_tunnel").first().locator("xpath=ancestor::*[.//button][1]");
    await tap(row2.getByRole("button", { name: /submit/i }).first(), "Submit on the assignment (online again)");
    await page.locator("#comment").waitFor({ timeout: 10000 });
    await page.waitForTimeout(600);
    expect((await page.locator("#comment").inputValue()) === "QX_A_written in the tunnel", `back online the answer isn't in the box: "${await page.locator("#comment").inputValue()}"`);
    await tap(page.getByRole("button", { name: /submit to teacher|hand in|submit/i }).last(), "Submit");
    for (let i = 0; i < 60 && stored().startsWith("0|"); i++) await page.waitForTimeout(200);
    await settle(page, 800);
    expect(stored() === "1|QX_A_written in the tunnel", `after the signal came back: ${stored()}`);
    expect((await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_draft:")).length)) === 0, "the draft stays on the device after the work was handed in");
    await auditPage(page, c, "after handing in online", { phone: true });
    await c.close();
  });

  // ── The platform supervisor (default permission) and the account with no school, on phones ──
  await jcheck("supervisor and no-school account on phones: the supervisor's console (fr 390px, sw 320px) has only what they may use and thumb-sized links, a school link or dashboard address never puts them inside a school; the account with no school gets no school's content and no failed requests", async () => {
    for (const [dev, lang] of [["iPhone 13", "fr"], ["iPhone SE", "sw"]]) {
      const { c, page, failed } = await open("supP", "/super_admin", { dev, lang });
      await page.locator("table, [role=table]").first().waitFor({ timeout: 15000 }).catch(() => {});
      await settle(page, 800);
      await auditPage(page, c, `supervisor console (${dev}, ${lang})`, { phone: true });
      const small = await page.evaluate(() => [...document.querySelectorAll('a[href^="mailto:"]')].filter((a) => a.getBoundingClientRect().width > 0).map((a) => Math.round(a.getBoundingClientRect().height)).filter((h) => h < 40));
      expect(small.length === 0, `${dev}: the owners' email links are ${small[0]}px tall (a thumb needs 40)`);
      for (const p of ["/dashboard/admin", `/dashboard/admin/users?school=${u("sA")}`, "/dashboard/teacher", "/chat"]) {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 1200);
        const at = new URL(page.url()).pathname;
        expect(at === "/super_admin" || at === "/chat", `${dev}: ${p} took the supervisor to ${at}`);
        expect((await headerSchool(page)) === "" , `${dev}: on ${p} the supervisor's header names a school ("${await headerSchool(page)}")`);
      }
      expect(sql(`select coalesce(school_id::text, 'none') || '/' || (select count(*) from school_memberships where user_id = '${u("supP")}') from profiles where id = '${u("supP")}'`).trim() === "none/0", "a school link gave the supervisor a school");
      expect(failed.filter((f) => !/^40[34] /.test(f)).length === 0, `${dev}: ${failed.join(", ")}`);
      c.__problems.length = 0;
      await c.close();
    }
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "sw"]]) {
      const { c, page, failed } = await open("orphan", "/dashboard/student", { dev, lang });
      for (const p of ["/dashboard/student", "/dashboard/student/assignments", "/calendar", "/notifications", "/chat", "/profile", `/dashboard/admin/users?school=${u("sA")}`, `/dashboard/student/courses/${u("cA1")}`]) {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 1000);
        expect((await marksOnScreen(page)) === "", `${dev}: the account with no school sees a school's content on ${p} (${await marksOnScreen(page)})`);
        expect(!new URL(page.url()).pathname.startsWith("/dashboard/admin"), `${dev}: the account with no school is on an admin page (${p})`);
        await auditPage(page, c, `no-school account ${p} (${dev}, ${lang})`, { phone: isPhone(dev) });
      }
      expect(failed.filter((f) => !/^40[34] /.test(f)).length === 0, `${dev}: ${failed.join(", ")}`);
      await c.close();
    }
  });

  await jcheck("Settings: Branding is the menu item right after School settings (and linked beside the logo), opens the Branding page, and Back returns to the same tab; arrow keys don't open it; every tab can be reached", async () => {
    for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone 13", "en"], ["Desktop", "fr"], ["Desktop", "sw"]]) {
      const { c, page } = await open("own", "/dashboard/admin/settings?tab=school", { dev, lang });
      const tabs = page.getByRole("tab");
      await tabs.nth(5).waitFor({ timeout: 15000 });
      const names = await tabs.allInnerTexts();
      expect(names.length === 6 && (await tabs.nth(2).getAttribute("aria-selected")) === "true", `${dev}: tabs ${names.join(" | ")}`);
      if (lang === "en") expect(names[3].trim() === "Branding", `after School settings comes "${names[3]}"`);
      await tabs.nth(2).focus();
      await page.keyboard.press("ArrowRight");
      await settle(page, 400);
      expect(new URL(page.url()).pathname === "/dashboard/admin/settings", `${dev}: the arrow key opened Branding`);
// Every tab is really there to click: on a wide screen a wrapped second row was cut off (the row's fixed height).
      const cut = () => page.evaluate((phone) => [...document.querySelectorAll("[role=tab]")].filter((el) => {
        if (phone) el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2), l = el.closest("[role=tablist]").getBoundingClientRect();
        return !el.contains(at) || r.bottom > l.bottom + 1 || r.top < l.top - 1;
      }).map((el) => el.innerText), isPhone(dev));
      expect(!(await cut()).length, `${dev} ${lang}: tabs cut off on Settings: ${await cut()}`);
      await auditPage(page, c, `settings tabs (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `settings-branding-${dev.replace(/\W+/g, "")}-${lang}.png`) });
      for (const open of [() => tabs.nth(3).click(), () => page.getByTestId("settings-branding-link").click()]) {
        await open();
        await page.waitForFunction(() => location.pathname === "/dashboard/admin/branding", null, { timeout: 10000 });
        await tabs.nth(5).waitFor({ timeout: 15000 });
        await settle(page, 600);
        expect(!(await cut()).length, `${dev} ${lang}: tabs cut off on Branding: ${await cut()}`);
        if (!isPhone(dev)) await page.screenshot({ path: path.join(SHOTS, `branding-tabs-${lang}.png`) });
        await page.goBack();
        await page.getByTestId("settings-branding-link").waitFor({ timeout: 10000 }).catch(() => { throw new Error(`${dev}: Back from Branding isn't the School settings tab (${page.url()})`); });
      }
      for (const i of [0, 1, 4, 5]) {
        await tabs.nth(i).click();
        await page.waitForFunction((i) => document.querySelectorAll("[role=tab]")[i]?.getAttribute("aria-selected") === "true", i, { timeout: 5000 });
      }
      await c.close();
    }
  });

  await jcheck("applying to a program: a click on a school shows its programs first, with dates, price and description; one must be chosen; only its courses are listed; Apply on a program's own card opens with it chosen, through signing in too; a failed load says so", async () => {
    sql(`update schools set applications_open = true where id = '${u("sA")}'`);
    const P1 = "00000000-0000-4000-b000-000000000401", P2 = "00000000-0000-4000-b000-000000000402";
    const C = (n) => `00000000-0000-4000-b000-00000000041${n}`;
    sql(`insert into programs (id, school_id, name, description, is_active, start_date, end_date) values
      ('${P1}', '${u("sA")}', 'Nursing QA', 'Two years of clinical practice', true, '2027-03-01', '2027-12-31'), ('${P2}', '${u("sA")}', 'Business QA', null, true, '2027-04-01', '2028-04-30')`);
    sql(`insert into courses (id, school_id, program_id, title, is_published) values ('${C(1)}', '${u("sA")}', '${P1}', 'Anatomy QA', true), ('${C(2)}', '${u("sA")}', '${P1}', 'Ethics QA', true), ('${C(3)}', '${u("sA")}', '${P2}', 'Finance QA', true), ('${C(4)}', '${u("sA")}', null, 'Alone QA', true)`);
    const text = (page) => page.evaluate(() => document.body.innerText);
    for (const [dev, lang] of [["iPhone SE", "en"], ["Desktop", "fr"], ["iPhone 13", "sw"]]) {
      const c = await newContext(dev, { lang });
      const page = await newPage(c);
      // From the list of schools.
      await page.goto(BASE + "/onboarding/join", { waitUntil: "load" });
      await page.getByTestId("join-school-alpha").click();
      await page.getByTestId("program-picker").waitFor({ timeout: 15000 });
      await settle(page, 600);
      const picker = await page.getByTestId("program-picker").innerText();
      expect(/Nursing QA/.test(picker) && /Business QA/.test(picker) && /Two years of clinical/.test(picker) && (picker.match(/2027/g) ?? []).length >= 3, `${dev}: the programs shown: ${picker}`);
      expect((await page.locator("#guest-first-name").count()) === 0, `${dev}: asked who they are before showing the programs`);
      const go = page.getByTestId("apply-continue");
      expect((await go.isDisabled()) && (await page.getByTestId("choose-program-hint").isVisible()), `${dev}: can go on without choosing`);
      expect(!/Anatomy QA|Finance QA/.test(await text(page)) && /Alone QA/.test(await text(page)), `${dev}: courses of programs listed before one is chosen`);
      await auditPage(page, c, `apply, choose a program (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `apply-programs-${lang}.png`) });
      const pick = (name) => page.getByTestId("program-picker").getByRole("button", { name }).click();
      await pick(/Nursing QA/);
      let now = await text(page);
      expect(/Anatomy QA/.test(now) && /Ethics QA/.test(now) && !/Finance QA/.test(now), `${dev}: courses after choosing Nursing`);
      await pick(/Business QA/);
      now = await text(page);
      expect(/Finance QA/.test(now) && !/Anatomy QA/.test(now), `${dev}: courses after changing to Business`);
      await pick(/Business QA/);
      expect(await go.isDisabled(), `${dev}: un-choosing leaves it possible to go on`);
      // From the program's own card on the school's page.
      await page.goto(BASE + "/alpha", { waitUntil: "load" });
      const card = page.getByTestId(`public-program-apply-${P1}`);
      await card.waitFor({ timeout: 15000 });
      expect(/2027/.test(await page.getByTestId("public-program-dates").first().innerText()), `${dev}: no dates on the school's page`);
      await card.click();
      await page.getByTestId("program-picker").waitFor({ timeout: 15000 });
      await page.locator('[data-testid=program-picker] [aria-pressed=true]').waitFor({ timeout: 8000 });
      expect(/Nursing QA/.test(await page.locator('[data-testid=program-picker] [aria-pressed=true]').innerText()), `${dev}: another program was chosen`);
      await go.click();
      await page.locator("#guest-first-name").waitFor({ timeout: 8000 });
      expect((await page.evaluate(() => scrollY)) < 5, `${dev}: the next step opens scrolled down`);
      const signIn = await page.getByTestId("guest-details").locator('a[href*="/auth/login"]').getAttribute("href");
      expect(decodeURIComponent(signIn).endsWith(`/alpha/apply?program=${P1}`), `${dev}: signing in forgets the program: ${signIn}`);
      await c.close();
    }
    // Signed in: the program goes with the application.
    const { c, page } = await open("orphan", `/alpha/apply?program=${P2}`, { dev: "Desktop" });
    await page.locator('[data-testid=program-picker] [aria-pressed=true]').waitFor({ timeout: 15000 });
    await page.getByTestId("apply-continue").click();
    await page.getByRole("button", { name: /review application/i }).click();
    await page.getByRole("button", { name: /submit application/i }).click();
    for (let i = 0; i < 60 && sql(`select count(*) from student_applications where program_id = '${P2}'`).trim() === "0"; i++) await page.waitForTimeout(150);
    expect(sql(`select count(*) from student_applications where program_id = '${P2}' and applicant_id = '${u("orphan")}'`).trim() === "1", "the application isn't for the program they chose");
    await c.close();
    // The programs can't be loaded.
    const b = await newContext("iPhone 13", { lang: "en" });
    const p = await newPage(b);
    let broken = true;
    await p.route("**/admissions/public", (r) => (broken ? r.fulfill({ status: 500, body: "{}" }) : r.fallback()));
    await p.goto(BASE + "/alpha/apply", { waitUntil: "load" });
    await p.getByTestId("programs-failed").waitFor({ timeout: 15000 });
    expect(await p.getByTestId("apply-continue").isDisabled(), "can go on without seeing the programs");
    broken = false;
    await p.getByTestId("programs-failed").getByRole("button").click();
    await p.getByTestId("program-picker").waitFor({ timeout: 8000 });
    b.__problems = b.__problems.filter((x) => !/500/.test(x));
    await b.close();
  });

  await jcheck("a program's registration fee sits under its price: Part of the tuition works out what a family pays, in Programs and in Tuition, and a fee that doesn't fit isn't saved", async () => {
    const id = "00000000-0000-4000-b000-000000000521";
    const saved = () => sql(`select t.amount_cents || ' ' || t.registration_included || ' ' || coalesce(f.amount_cents::text, '-') from tuition_plans t left join registration_fees f on f.program_id = t.program_id where t.program_id = '${id}'`).trim();
    const digits = (x) => x.replace(/[^0-9]/g, "");
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"]]) {
      sql(`delete from tuition_plans where program_id = '${id}'; delete from registration_fees where program_id = '${id}'; delete from programs where id = '${id}'; insert into programs (id, school_id, name, is_active) values ('${id}', '${u("sA")}', 'Fee Program', true)`);
      const { c, page } = await open("own", `/dashboard/admin/programs`, { dev, lang });
      await page.getByText("Fee Program").first().waitFor({ timeout: 15000 });
      await page.locator("tr, li, div").filter({ hasText: "Fee Program" }).last().waitFor();
      await page.evaluate(() => { const el = [...document.querySelectorAll("tr, li, [data-testid^=program-]")].filter((e) => e.textContent.includes("Fee Program")).pop(); [...el.querySelectorAll("button")].find((b) => b.className.includes("inline-flex flex-col")).click(); });
      const form = page.getByTestId("program-price-form");
      await form.waitFor({ timeout: 10000 });
      await form.getByRole("radio").nth(1).click();
      await page.locator("#adminprograms-tuition-amount").fill("1000");
      const reg = page.getByTestId("registration-fields");
      await reg.getByRole("radio").nth(1).click();
      // Empty is neither free nor the school's fee: said under the box, not saved. A typed 0 is free.
      const empty = page.getByTestId("registration-empty"), keep = form.locator("button").last();
      expect((await page.locator("#adminprograms-reg-own").inputValue()) === "" && /\b0\b/.test(await empty.innerText()), `${dev}: what an empty box means isn't said`);
      await keep.click(); await settle(page, 600);
      expect(saved() === "", `${dev}: saved with the box empty: ${saved()}`);
      await page.locator("#adminprograms-reg-own").fill("0");
      expect((await empty.count()) === 0, `${dev}: still said to be empty with 0 typed`);
      await page.locator("#adminprograms-reg-own").fill("100");
      await page.locator("#adminprograms-reg-own-currency").selectOption("usd");
      const total = page.getByTestId("registration-total"), part = page.getByTestId("registration-included");
      expect(/1100/.test(digits(await total.innerText())), `${dev}: on top: ${await total.innerText()}`);
      await part.click();
      const txt = digits(await total.innerText());
      expect(/^1000/.test(txt) && /900/.test(txt) && !/1100/.test(txt), `${dev}: part of it: ${await total.innerText()}`);
      await auditPage(page, c, `program price with registration fee (${dev}, ${lang})`, { phone: isPhone(dev) });
      await total.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `registration-part-${lang}.png`) });
      // Doesn't fit: said on the spot, nothing saved.
      const save = form.locator("button").last();
      await page.locator("#adminprograms-reg-own").fill("1000");
      await page.getByTestId("registration-problem").waitFor({ timeout: 5000 });
      await save.click(); await settle(page, 600);
      expect(saved() === "", `${dev}: saved a fee as big as the price: ${saved()}`);
      await page.locator("#adminprograms-reg-own").fill("100");
      await save.click();
      await form.waitFor({ state: "detached", timeout: 10000 });
      expect(saved() === "100000 true 10000", `${dev}: ${saved()}`);
      // The same setting on the Tuition page, and switching it off there.
      await page.goto(BASE + "/dashboard/admin/tuition", { waitUntil: "load" });
      const row = page.locator('[data-testid="price-row"]:visible, [data-testid="price-card"]:visible').filter({ hasText: "Fee Program" });
      await row.waitFor({ timeout: 15000 });
      await row.getByRole("button").click();
      await page.getByTestId("price-dialog").waitFor({ timeout: 5000 });
      expect((await part.getAttribute("aria-checked")) === "true", `${dev}: Tuition doesn't show the choice`);
      await part.click();
      await page.locator("#fees-reg-own").fill("");
      await page.getByTestId("registration-empty").waitFor({ timeout: 5000 });
      await page.getByTestId("price-save").click(); await settle(page, 600);
      expect(saved() === "100000 true 10000", `${dev}: an emptied box was saved on the Tuition page: ${saved()}`);
      await page.locator("#fees-reg-own").fill("100");
      await page.getByTestId("price-save").click();
      await page.getByTestId("price-dialog").waitFor({ state: "detached", timeout: 10000 });
      expect(saved() === "100000 false 10000", `${dev}: off: ${saved()}`);
      // A typed 0 is kept as a fee of its own: free here.
      await row.getByRole("button").click();
      await page.getByTestId("price-dialog").waitFor({ timeout: 5000 });
      await page.locator("#fees-reg-own").fill("0");
      await page.getByTestId("price-save").click();
      await page.getByTestId("price-dialog").waitFor({ state: "detached", timeout: 10000 });
      expect(saved() === "100000 false 0", `${dev}: a typed 0: ${saved()}`);
      await c.close();
    }
  });

  await jcheck("home page: the schools come right after the hero, a rotating slide each; the hero link jumps there; new schools join the rotation, and Show all lists them", async () => {
    const ids = (n) => `00000000-0000-4000-b000-0000000006${String(n).padStart(2, "0")}`;
    const many = Array.from({ length: 8 }, (_, i) => i + 1);
    const clear = () => sql(`delete from schools where id in (${many.map((n) => `'${ids(n)}'`).join(",")})`);
    try {
      for (const [dev, lang] of [["iPhone SE", "sw"], ["Desktop", "en"], ["iPhone 13", "fr"]]) {
        clear();
        const { c, page } = await open(null, "/", { dev, lang });
        const box = page.getByTestId("home-schools");
        await box.locator("a").first().waitFor({ timeout: 15000 });
        const pos = await page.evaluate(() => { const s = document.querySelector('[data-testid="home-schools"]'); return { second: s.previousElementSibling && !s.previousElementSibling.previousElementSibling?.matches("section"), top: (s.getBoundingClientRect().top + scrollY) / innerHeight }; });
        expect(pos.second && pos.top < (isPhone(dev) ? 1.35 : 1.1), `${dev}: the schools start ${pos.top.toFixed(2)} screens down`);
        // The button to them is on the first screen, clear of the phones' bottom bar.
        const btn = await page.evaluate(() => { const r = document.querySelector('[data-testid="hero-see-schools"]').getBoundingClientRect(); const bar = [...document.querySelectorAll("[data-bottom-bar]")].map((e) => e.getBoundingClientRect()).find((b) => b.height > 0); return { bottom: r.bottom + scrollY, limit: bar ? bar.top : innerHeight }; });
        expect(btn.bottom <= btn.limit, `${dev}: the schools button is not on the first screen: ${JSON.stringify(btn)}`);
        await page.screenshot({ path: path.join(SHOTS, `home-first-${dev.replace(/ /g, "")}.png`) });
        await page.getByTestId("hero-see-schools").click();
        await settle(page, 1200);
        const top = await page.evaluate(() => document.querySelector("#schools-heading").getBoundingClientRect().top / innerHeight);
        expect(top > 0 && top < 0.6, `${dev}: the hero link stopped at ${top}`);
        await page.screenshot({ path: path.join(SHOTS, `home-schools-${dev.replace(/ /g, "")}.png`) });
        await auditPage(page, c, `home (${dev}, ${lang})`, { phone: isPhone(dev) });
        // Eight more, one with a very long name in one word.
        sql(`insert into schools (id, name, slug, tagline, primary_color) values ${many.map((n) => `('${ids(n)}', '${n === 1 ? "Internationalelehrerausbildungsakademie of the Nations" : `Extra ${n}`}', 'extra-${n}', 'A tagline', '#2f6b4f')`).join(",")}`);
        await page.reload({ waitUntil: "load" });
        const cards = box.locator('a[data-testid^="home-school-"]');
        await page.getByTestId("home-schools-all").waitFor({ timeout: 15000 });
        // Every new school joined the rotation; the list is closed until asked for.
        const slides = await box.locator('[data-testid^="schools-slide-school-"]').evaluateAll((a) => a.map((x) => x.dataset.testid));
        expect(many.every((n) => slides.includes(`schools-slide-school-extra-${n}`)), `${dev}: new schools without a slide: ${slides}`);
        expect((await cards.count()) === 0, `${dev}: the list is open before Show all`);
        await page.getByTestId("home-schools-all").click();
        expect((await cards.count()) >= 9, `${dev}: ${await cards.count()} cards after Show all`);
        const cut = await cards.evaluateAll((a) => a.filter((x) => x.scrollWidth > x.clientWidth + 1 || x.getBoundingClientRect().right > innerWidth + 1).map((x) => x.dataset.testid));
        expect(cut.length === 0, `${dev}: cards cut off: ${cut}`);
        await auditPage(page, c, `home, many schools (${dev}, ${lang})`, { phone: isPhone(dev) });
        await box.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, `home-many-${dev.replace(/ /g, "")}.png`) });
        await page.getByTestId("home-school-extra-2").click();
        await page.waitForURL(/\/extra-2/, { timeout: 10000 });
        await c.close();
      }
    } finally { clear(); }
  });

  await jcheck("home page, one school: its slide with a dark purple cover, an invitation to apply to HSMM and the platform rotate by themselves; the links work; a chosen colour or three schools change that", async () => {
    const hs = (n, extra = {}) => ({ id: `h${n}`, name: n === 1 ? "Harvest School of Missions and Ministry" : `School ${n}`, slug: n === 1 ? "hsmm" : `school-${n}`, primaryColor: "#141d33", tagline: null, logoUrl: null, isActive: true, ...extra });
    let list = [hs(1)];
    const NEXT = { en: "Next slide", fr: "Diapositive suivante" };
    const langs = [["iPhone SE", "fr"], ["iPhone 13", "sw"], ["Desktop", "en"], ["iPhone SE", "es"], ["Desktop", "pt"]];
    for (const [dev, lang] of langs) {
      list = [hs(1)];
      const { c, page } = await open(null, "/help", { dev, lang });
      await page.route(/\/api\/schools(\?.*)?$/, (r) => r.fulfill({ json: list }));
      await page.goto(BASE + "/", { waitUntil: "load" });
      // Test browsers ask for reduced motion, which stops the rotation (as it should).
      await page.waitForTimeout(400);
      const still = page.getByTestId("schools-slideshow");
      await still.waitFor({ timeout: 15000 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.reload({ waitUntil: "load" });
      const show = page.getByTestId("schools-slideshow");
      await show.waitFor({ timeout: 15000 });
      const keys = () => show.locator('[data-testid^="schools-slide-"]').evaluateAll((a) => a.map((x) => x.dataset.testid.replace("schools-slide-", "")).join(","));
      const active = () => show.locator('[data-testid^="schools-slide-"][aria-hidden="false"]').getAttribute("data-testid");
      expect((await keys()) === "school-hsmm,apply-hsmm,platform", `${dev}: slides ${await keys()}`);
      const cover = () => show.getByTestId("schools-slide-school-hsmm").evaluate((e) => getComputedStyle(e.firstElementChild.firstElementChild).backgroundColor);
      expect((await cover()) === "rgb(59, 26, 102)", `${dev}: cover ${await cover()}`);
      await page.evaluate(() => { location.hash = "explore"; });
      const seen = new Set();
      for (let i = 0; i < 30 && seen.size < 3; i++) {
        const now = await active();
        if (!seen.has(now)) {
          seen.add(now);
          await page.waitForTimeout(900);
          await auditPage(page, c, `${now} (${dev}, ${lang})`, { phone: isPhone(dev) });
          await page.screenshot({ path: path.join(SHOTS, `${now}-${dev.replace(/ /g, "")}-${lang}.png`) });
        }
        await page.waitForTimeout(500);
      }
      expect(seen.size === 3, `${dev}: only ${[...seen]} came round by themselves`);
      if (lang === "en" || lang === "fr") {
        const at = async (key) => { for (let i = 0; i < 4 && (await active()) !== `schools-slide-${key}`; i++) { await show.getByRole("button", { name: NEXT[lang] }).click(); await page.waitForTimeout(150); } await page.waitForTimeout(800); };
        await at("apply-hsmm");
        await page.getByTestId("home-slide-apply-hsmm").click();
        await page.waitForURL(/\/hsmm\/apply/, { timeout: 10000 });
        list = [hs(1, { primaryColor: "#0a7a3c" }), hs(2), hs(3)];
        await page.goto(BASE + "/", { waitUntil: "load" });
        await show.waitFor({ timeout: 15000 });
        expect((await keys()) === "school-hsmm,school-school-2,school-school-3", `${dev}: three schools: ${await keys()}`);
        expect((await cover()) === "rgb(10, 122, 60)", `${dev}: a chosen colour is ignored: ${await cover()}`);
      }
      await c.close();
    }
  });

  await jcheck("Explore schools in the public menu: on the home page and from the help page it lands on the schools, on phones and desktop; the desktop menu fits in every language", async () => {
    const landed = async (page, what) => {
      await page.getByTestId("home-schools").locator("a").first().waitFor({ timeout: 15000 });
      await settle(page, 1200);
      const top = await page.evaluate(() => document.querySelector("#schools-heading").getBoundingClientRect().top / innerHeight);
      expect(top > 0 && top < 0.6, `${what}: the schools' title is ${top.toFixed(2)} screens from the top`);
    };
    const spares = [];
    for (const lang of ["en", "pt", "fr", "es", "sw"]) {
      const { c, page } = await open(null, "/", { dev: "Desktop", lang });
      for (const width of [1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await settle(page, 200);
        const m = await page.evaluate(() => {
          const h = document.querySelector("header"), els = [...h.querySelectorAll("a, button, select")].filter((e) => e.offsetParent && e.getBoundingClientRect().width > 0).map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 20), r: e.getBoundingClientRect() }));
          const hits = [];
          for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) { const a = els[i].r, b = els[j].r; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) hits.push(els[i].t + " / " + els[j].t); }
          const left = Math.min(...els.map((e) => e.r.left)), right = innerWidth - Math.max(...els.map((e) => e.r.right));
          // Room to spare: fonts differ from one computer to the next.
          const bar = [...h.firstElementChild.children].filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect());
          const spare = Math.round(bar.slice(1).reduce((n, r, k) => n + r.left - bar[k].right, 0));
          return { spare, hits, uneven: Math.abs(left - right) > 3 ? [left, right] : [], cut: [...h.querySelectorAll("a, button")].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => (e.textContent || "").trim().slice(0, 20)), off: els.filter((e) => e.r.right > innerWidth + 1 || e.r.left < -1).map((e) => e.t) };
        });
        spares.push(`${lang}@${width}:${m.spare}`);
        expect(m.spare >= 60 && !m.hits.length && !m.uneven.length && !m.off.length && !m.cut.length, `${lang} ${width}px: ${JSON.stringify(m)}`);
      }
      await c.close();
    }
    console.log(`menu bar room to spare (px): ${spares.join(" ")}`);
    // The smallest phone: "Sign in" never prints over the name.
    for (const lang of ["en", "pt", "fr", "es", "sw"]) {
      const { c, page } = await open(null, "/", { dev: "iPhone SE", lang });
      const m = await page.evaluate(() => { const home = document.querySelector('header a[href="/"]').getBoundingClientRect(), sign = document.querySelector('[data-testid="btn-login"]').getBoundingClientRect(), name = document.querySelector('header a[href="/"] [translate="no"]').getBoundingClientRect(); return { over: home.right > sign.left || (name.top < home.bottom && name.right > sign.left), cut: name.top < home.bottom && name.right > home.right + 1 }; });
      expect(!m.over && !m.cut, `iPhone SE ${lang}: header ${JSON.stringify(m)}`);
      await c.close();
    }
    for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone 13", "sw"], ["Desktop", "en"]]) {
      for (const from of ["/", "/help"]) {
        const { c, page } = await open(null, from, { dev, lang });
        if (isPhone(dev)) {
          await page.locator('button[aria-controls="public-menu"]').click();
          await page.getByTestId("menu-explore-schools").waitFor({ timeout: 5000 });
          if (from === "/") { await auditPage(page, c, `public menu (${dev}, ${lang})`, { phone: true }); await page.screenshot({ path: path.join(SHOTS, `menu-explore-${lang}.png`) }); }
          await page.getByTestId("menu-explore-schools").click();
        } else await page.locator('[data-testid="nav-explore-schools"]:visible').click({ timeout: 10000 });
        await landed(page, `${dev} from ${from}`);
        expect((await page.locator("#public-menu").count()) === 0, `${dev}: the menu stayed open`);
        // The other menu links show their section's heading too.
        for (const id of ["features", "trust", "faq"]) {
          await page.evaluate((h) => { location.hash = h; }, id);
          await settle(page, 1100);
          const top = await page.evaluate((h) => document.querySelector(`#${h} h2`).getBoundingClientRect().top / innerHeight, id);
          expect(top > 0 && top < 0.7, `${dev}: #${id}'s heading is ${top.toFixed(2)} screens from the top`);
        }
        await c.close();
      }
    }
  });

  await jcheck("a finished program: Home and Programs ask the admin to close it or move its date; nothing closes by itself; closing asks for the next season's dates (Later keeps a link), saving them opens it again", async () => {
    const id = (n) => `00000000-0000-4000-b000-00000000051${n}`;
    const at = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
    const state = (n) => sql(`select is_active::text || ' ' || start_date || ' ' || end_date from programs where id = '${id(n)}'`).trim();
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"]]) {
      sql(`delete from programs where id in ('${id(1)}', '${id(2)}', '${id(3)}')`);
      sql(`insert into programs (id, school_id, name, is_active, start_date, end_date) values ('${id(1)}', '${u("sA")}', 'Fini Un', true, '${at(-90)}', '${at(-4)}'), ('${id(2)}', '${u("sA")}', 'Fini Deux', true, '${at(-90)}', '${at(-4)}'), ('${id(3)}', '${u("sA")}', 'En cours', true, '${at(-90)}', '${at(40)}')`);
      const { c, page } = await open("own", "/dashboard/admin", { dev, lang });
      const card = page.getByTestId("finished-programs"), save = page.getByTestId("season-save"), later = page.getByTestId("season-later");
      await card.waitFor({ timeout: 15000 });
      expect(!/En cours/.test(await card.innerText()), `${dev}: a running program is called finished`);
      await auditPage(page, c, `home, finished programs (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `finished-home-${lang}.png`) });
      // Postponed: from the close box to a new finish date.
      await page.getByTestId(`finished-${id(1)}`).getByTestId("finished-close").click();
      await page.getByTestId("season-postponed").click();
      await page.getByTestId("season-extend").waitFor({ timeout: 5000 });
      await page.locator("#season-end").fill(at(-1)); await save.click();
      await page.getByTestId("season-extend").getByRole("alert").waitFor({ timeout: 5000 });
      expect(state(1).endsWith(at(-4)), `${dev}: a past finish date was saved`);
      await page.locator("#season-end").fill(at(15)); await save.click();
      await page.getByTestId(`finished-${id(1)}`).waitFor({ state: "detached", timeout: 10000 });
      expect(state(1) === `true ${at(-90)} ${at(15)}`, `${dev}: postponed: ${state(1)}`);
      // Close the last one: the card goes, the question about the next dates stays.
      await page.getByTestId(`finished-${id(2)}`).getByTestId("finished-close").click();
      await save.click();
      await page.getByTestId("season-next").waitFor({ timeout: 10000 });
      await card.waitFor({ state: "detached", timeout: 10000 });
      await settle(page, 500);
      expect(await page.getByTestId("season-next").isVisible(), `${dev}: the question went away with the card`);
      expect(state(2).startsWith("false"), `${dev}: not closed: ${state(2)}`);
      await auditPage(page, c, `next season's dates (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `next-dates-${lang}.png`) });
      await later.click();
      await page.goto(BASE + "/dashboard/admin/programs", { waitUntil: "load" });
      const link = page.getByTestId(`program-next-dates-${id(2)}`);
      await link.waitFor({ timeout: 15000 });
      expect((await card.count()) === 0, `${dev}: still asked to close a closed program`);
      await link.click();
      await page.locator("#season-start").fill(at(60)); await save.click();
      await page.getByTestId("season-next").getByRole("alert").waitFor({ timeout: 5000 });
      await page.locator("#season-end").fill(at(300)); await save.click();
      await page.getByTestId("season-next").waitFor({ state: "detached", timeout: 10000 });
      expect(state(2) === `true ${at(60)} ${at(300)}`, `${dev}: next season: ${state(2)}`);
      expect(state(3).startsWith("true"), `${dev}: a running program changed`);
      await c.close();
    }
    // Active switched off in the edit form asks too.
    sql(`update programs set start_date = '${at(-90)}', end_date = '${at(-4)}', is_active = true where id = '${id(2)}'`);
    const { c, page } = await open("own", "/dashboard/admin/programs", { dev: "Desktop" });
    await page.getByRole("button", { name: /edit.*Fini Deux/i }).click();
    await page.getByRole("dialog").getByRole("switch").first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByTestId("season-next").waitFor({ timeout: 10000 });
    await c.close();
  });

  await jcheck("a program's dates: Create asks for both, refuses a finish before the start, shows them in the list and on the school page; an older program offers to add them", async () => {
    const PL = (lang) => JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), `../../artifacts/solomonquest/src/i18n/locales/${lang}/admin.json`), "utf8")).programs;
    let n = 0;
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"]]) {
      const name = `Daté ${++n}`, old = `00000000-0000-4000-b000-00000000031${n}`;
      sql(`insert into programs (id, school_id, name, is_active) values ('${old}', '${u("sA")}', 'Ancien ${n}', true)`);
      const { c, page } = await open("own", "/dashboard/admin/programs", { dev, lang });
      await page.getByTestId(`program-add-dates-${old}`).waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: PL(lang).createProgram }).first().click();
      const dialog = page.getByRole("dialog"), start = page.locator("#adminprograms-start"), end = page.locator("#adminprograms-end");
      const save = dialog.getByRole("button", { name: PL(lang).createProgram });
      const made = () => sql(`select start_date || '/' || end_date from programs where name = '${name}'`).trim();
      await page.locator("#adminprograms-program-name").fill(name);
      await settle(page, 400);
      await auditPage(page, c, `create program (${dev}, ${lang})`, { phone: isPhone(dev) });
      const boxes = await Promise.all([start.boundingBox(), end.boundingBox(), dialog.boundingBox()]);
      expect(boxes[0].x >= boxes[2].x && boxes[1].x + boxes[1].width <= boxes[2].x + boxes[2].width, `${dev}: the date boxes leave the dialog`);
      await page.screenshot({ path: path.join(SHOTS, `program-dates-${lang}.png`) });
      await save.click(); await settle(page, 400);
      expect(!made(), `${dev}: created with no dates`);
      await start.fill("2027-03-01"); await end.fill("2027-02-01"); await save.click(); await settle(page, 400);
      expect(!made() && (await dialog.isVisible()), `${dev}: created with the finish first`);
      await end.fill("2027-12-31"); await save.click();
      await dialog.waitFor({ state: "detached", timeout: 10000 });
      expect(made() === "2027-03-01/2027-12-31", `${dev}: saved ${made()}`);
      const id = sql(`select id from programs where name = '${name}'`).trim();
      const line = await page.getByTestId(`program-dates-${id}`).innerText();
      expect(/\b1\b.*2027.*\b31\b.*2027/.test(line), `${dev}: the list says "${line}"`);
      await page.getByTestId(`program-add-dates-${old}`).click();
      await start.fill("2027-04-01"); await end.fill("2027-05-01");
      await dialog.getByRole("button", { name: PL(lang).saveChanges, exact: true }).click();
      await dialog.waitFor({ state: "detached", timeout: 10000 });
      await page.getByTestId(`program-dates-${old}`).waitFor({ timeout: 8000 });
      await page.screenshot({ path: path.join(SHOTS, `program-list-${lang}.png`) });
      await c.close();
    }
  });

  await jcheck("deleting a program: Delete, then the password, then it goes; an empty program asks too; Cancel at either step, Enter and a double click delete nothing; a wrong password says so", async () => {
    sql(`update auth.users set encrypted_password = encode(sha256('correct-pw'::bytea), 'hex')`);
    let n = 0;
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"]]) {
      const id = `00000000-0000-4000-b000-00000000000${++n}`, name = `Vide ${n}`;
      sql(`insert into programs (id, school_id, name, is_active) values ('${id}', '${u("sA")}', '${name}', true)`);
      const there = () => sql(`select count(*) from programs where id = '${id}'`).trim() === "1";
      const { c, page } = await open("own", "/dashboard/admin/programs", { dev, lang });
      const del = page.getByTestId(`program-delete-${id}`).filter({ visible: true }).first();
      const first = page.getByTestId("program-delete-confirm"), last = page.getByTestId("program-delete-final"), box = page.locator("#program-delete-secret");
      const cancel = () => page.getByRole("alertdialog").getByRole("button").first().click();
      const closed = () => page.getByRole("alertdialog").waitFor({ state: "detached", timeout: 5000 });
      const openIt = async () => { await del.scrollIntoViewIfNeeded(); await del.click(); await page.waitForFunction(() => document.querySelector("[data-testid=program-delete-confirm]")?.disabled === false, null, { timeout: 10000 }); };
      await openIt();
      expect((await box.count()) === 0, `${dev}: the password is asked before Delete`);
      await auditPage(page, c, `delete program, first step (${dev}, ${lang})`, { phone: isPhone(dev) });
      await cancel(); await closed();
      await openIt();
      await first.dblclick();
      await box.waitFor({ timeout: 5000 });
      expect(there(), `${dev}: a double click deleted it`);
      expect(await last.isDisabled(), `${dev}: it can be deleted with no password`);
      await page.keyboard.press("Enter");
      await settle(page, 400);
      expect(there(), `${dev}: Enter deleted it`);
      await auditPage(page, c, `delete program, password step (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `program-delete-${lang}.png`) });
      await cancel(); await closed();
      // Asked from the start again, with nothing left in the box.
      await openIt(); await first.click(); await box.waitFor({ timeout: 5000 });
      expect((await box.inputValue()) === "", `${dev}: the box kept something`);
      await box.fill("nope"); await last.click();
      await page.locator("#program-delete-error").waitFor({ timeout: 8000 });
      expect(there(), `${dev}: a wrong password deleted it`);
      await box.fill("correct-pw"); await last.click(); await closed();
      expect(!there(), `${dev}: still there after the right password`);
      c.__problems = c.__problems.filter((p) => !/40[13]/.test(p));
      await c.close();
    }
  });

  await jcheck("deleting a course: Delete, then the password, then it goes; an empty one asks too; Cancel and Enter on an empty box delete nothing; a wrong password says so; someone who enrolls meanwhile is shown first", async () => {
    sql(`update auth.users set encrypted_password = encode(sha256('correct-pw'::bytea), 'hex')`);
    let n = 0;
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"]]) {
      const id = `00000000-0000-4000-b000-0000000001${10 + ++n}`, title = `Cours vide ${n}`;
      sql(`insert into courses (id, school_id, title) values ('${id}', '${u("sA")}', '${title}')`);
      const there = () => sql(`select count(*) from courses where id = '${id}'`).trim() === "1";
      const { c, page } = await open("own", "/dashboard/admin/courses", { dev, lang });
      const del = page.getByTestId(`course-delete-${id}`).filter({ visible: true }).first();
      const box = page.getByTestId("course-records-secret"), last = page.getByTestId("course-records-confirm"), dialog = page.getByTestId("course-records-dialog");
      const toPassword = async () => { await del.scrollIntoViewIfNeeded(); await del.click(); expect((await box.count()) === 0, `${dev}: password before Delete`); await page.getByTestId("course-delete-confirm").click(); await box.waitFor({ timeout: 10000 }); };
      await toPassword();
      expect(there() && (await last.isDisabled()), `${dev}: it can be deleted with no password`);
      expect((await page.getByTestId("course-records-list").count()) === 0, `${dev}: an empty list of records`);
      await box.press("Enter");
      await settle(page, 500);
      expect(there(), `${dev}: Enter deleted it`);
      await auditPage(page, c, `delete course, password step (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `course-delete-${lang}.png`) });
      await dialog.getByRole("button").first().click();
      await dialog.waitFor({ state: "detached", timeout: 5000 });
      expect(there(), `${dev}: Cancel deleted it`);
      await toPassword();
      expect((await box.inputValue()) === "", `${dev}: the box kept something`);
      await box.fill("nope"); await last.click();
      await dialog.getByRole("alert").waitFor({ timeout: 8000 });
      expect(there(), `${dev}: a wrong password deleted it`);
      if (n === 2) {
        sql(`insert into course_enrollments (course_id, student_id, status) values ('${id}', '${u("ss")}', 'active')`);
        await box.fill("correct-pw"); await last.click();
        await page.getByTestId("course-records-list").waitFor({ timeout: 8000 });
        expect(there() && (await box.inputValue()) === "", `${dev}: the student who had just enrolled wasn't shown first`);
      }
      await box.fill("correct-pw"); await box.press("Enter");
      await dialog.waitFor({ state: "detached", timeout: 10000 });
      expect(!there(), `${dev}: still there after the right password`);
      c.__problems = c.__problems.filter((p) => !/40[139]/.test(p));
      await c.close();
    }
  });

  await jcheck("no school yet: instead of an empty dashboard, Join a school and Create a school lead somewhere; a request being reviewed and applications are shown; someone removed from their school gets the same page; members and parents keep their dashboards", async () => {
    const at = (page) => new URL(page.url()).pathname;
    for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone 13", "en"], ["iPhone SE", "sw"], ["iPhone SE", "pt"], ["Desktop", "es"]]) {
      const { c, page } = await open("orphan", "/dashboard/student", { dev, lang });
      await page.getByTestId("no-school-home").waitFor({ timeout: 15000 });
      await page.getByTestId("no-school-create").waitFor({ timeout: 10000 });
      await auditPage(page, c, `no school (${dev}, ${lang})`, { phone: isPhone(dev) });
      if (lang === "en" || lang === "es") await page.screenshot({ path: path.join(SHOTS, `no-school-${lang}.png`), fullPage: true });
      if (lang === "en") {
        await tap(page.getByTestId("no-school-join"), "Join a school");
        await page.waitForFunction(() => location.pathname === "/onboarding/join", null, { timeout: 10000 });
        await page.goBack();
        await tap(page.getByTestId("no-school-create"), "Create a school");
        await page.waitForFunction(() => location.pathname === "/onboarding/setup", null, { timeout: 10000 });
      }
      await c.close();
    }
    // A request on its way and an application.
    sql(`insert into school_creation_requests (requester_id, requester_name, requester_email, suggested_school_name, status) values ('${u("orphan")}', 'Orla Noschool', 'orphan@x.test', 'Orla Academy', 'pending');
         insert into student_applications (school_id, applicant_id, status) values ('${u("sA")}', '${u("orphan")}', 'submitted')`);
    {
      const { c, page } = await open("orphan", "/dashboard/student", { dev: "iPhone 13" });
      await page.getByTestId("no-school-request-pending").waitFor({ timeout: 15000 });
      expect(/Orla Academy/.test(await page.getByTestId("no-school-request-pending").innerText()), "the request's school isn't named");
      expect((await page.getByTestId("no-school-create").count()) === 0, "a second request is offered while one is reviewed");
      expect(/Alpha/.test(await page.getByTestId("no-school-applications").innerText()), "the application doesn't name its school");
      await auditPage(page, c, "no school, request and application", { phone: true });
      await page.screenshot({ path: path.join(SHOTS, "no-school-request.png"), fullPage: true });
      await tap(page.getByTestId("no-school-sign-out"), "Sign out");
      await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
      await c.close();
    }
    // Their school was approved once, and they have left it since: no stale card, and Create a school opens the form.
    sql(`update school_creation_requests set status = 'approved' where requester_id = '${u("orphan")}'`);
    {
      const { c, page } = await open("orphan", "/dashboard/student", { dev: "iPhone 13" });
      await tap(page.getByTestId("no-school-create"), "Create a school again");
      await page.locator('input[name="suggestedSchoolName"]').waitFor({ timeout: 10000 }).catch(() => { throw new Error("Create a school didn't open the form for someone whose earlier school was approved"); });
      await c.close();
    }
    // A teacher removed from their only school; roles whose dashboards are elsewhere end up here too.
    for (const [role, home] of [["teacher", "/dashboard/teacher"], ["admin", "/dashboard/admin"], ["staff", "/dashboard/student"]]) {
      sql(`update profiles set role = '${role}', school_id = null where id = '${u("orphan")}'`);
      const { c, page } = await open("orphan", home, { dev: "iPhone 13" });
      await page.getByTestId("no-school-home").waitFor({ timeout: 15000 }).catch(() => { throw new Error(`${role} with no school: no page on ${at(page)}`); });
      await c.close();
    }
    for (const [who, home] of [["sA1", "/dashboard/student"], ["own", "/dashboard/admin"]]) {
      const { c, page } = await open(who, home, { dev: "iPhone 13" });
      await settle(page, 1000);
      expect((await page.getByTestId("no-school-home").count()) === 0 && at(page) === home, `${who}, a member, is on ${at(page)}`);
      await c.close();
    }
  });

  await jcheck("cover library: an admin picks a ready-made cover and it shows on the school's page and the home page after saving; their own picture is made small before it is stored, and the one it replaces is deleted; phone and desktop, French and English", async () => {
    const saved = (s) => sql(`select coalesce(branding->'banner_slides'->0->>'image_url', '') from schools where id = '${u(s)}'`).trim();
    const until = async (page, want) => { for (let i = 0; i < 60 && !want(saved("sB")); i++) await page.waitForTimeout(150); return saved("sB"); };
    const before = sql(`select coalesce(branding::text, '') from schools where id = '${u("sB")}'`).trim();
    await activate("own", "sB");
    for (const [dev, lang, id] of [["iPhone SE", "fr", "grand-library"], ["Desktop", "en", "stained-glass"]]) {
      const { c, page, failed } = await open("own", "/dashboard/admin/branding", { dev, lang });
      // Storage stands in here (the gateway only takes the server's key): what would be stored, and what is deleted.
      const stored = [], removed = [];
      await c.route(/\/storage\/v1\/object\/school-assets/, async (route) => {
        const r = route.request();
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
        if (r.method() === "OPTIONS") return route.fulfill({ status: 200, headers: cors, body: "" });
        if (r.method() === "DELETE") { removed.push(...r.postDataJSON().prefixes); return route.fulfill({ status: 200, headers: cors, json: [] }); }
        const body = r.postDataBuffer();
        const at = new URL(r.url()).pathname.split("/school-assets/")[1];
        stored.push({ path: at, size: body?.length ?? 0, webp: !!body && body.includes("WEBP") });
        return route.fulfill({ status: 200, headers: cors, json: { Key: `school-assets/${at}`, Id: "1" } });
      });
      await c.route(/\/storage\/v1\/object\/public\/school-assets/, (route) => route.fulfill({ status: 200, contentType: "image/webp", path: path.join(WEB, "public/covers/paper-waves-s.webp") }));
      const save = async () => { await tap(page.getByRole("button", { name: /^(save|enregistrer)/i }).first(), "Save branding"); };
      await tap(page.getByTestId("cover-choose"), "Choose a cover");
      const picker = page.getByTestId("cover-picker");
      await picker.waitFor({ timeout: 8000 });
      const tiles = picker.locator('button[data-testid^="cover-"][aria-pressed]');
      expect((await tiles.count()) === 12, `${dev}: ${await tiles.count()} covers`);
      await picker.getByTestId("cover-upload").scrollIntoViewIfNeeded();
      await settle(page, 500);
      const drawn = await tiles.locator("img").evaluateAll((a) => a.filter((i) => i.complete && i.naturalWidth === 400).length);
      expect(drawn === 12, `${dev}: only ${drawn} of 12 pictures load`);
      await page.screenshot({ path: path.join(SHOTS, `cover-picker-end-${lang}.png`) });
      await auditPage(page, c, `cover picker (${dev}, ${lang})`, { phone: isPhone(dev) });
      await picker.evaluate((e) => { e.scrollTop = 0; });
      await page.screenshot({ path: path.join(SHOTS, `cover-picker-${lang}.png`) });
      await tap(picker.getByTestId(`cover-${id}`), `the ${id} cover`);
      await picker.waitFor({ state: "hidden", timeout: 5000 });
      await save();
      expect((await until(page, (v) => v === `/covers/${id}.webp`)) === `/covers/${id}.webp`, `${dev}: saved ${saved("sB")} (${await toasts(page)})`);
      await settle(page, 600);
      await page.screenshot({ path: path.join(SHOTS, `cover-chosen-${lang}.png`) });
      await auditPage(page, c, `branding with a cover (${dev}, ${lang})`, { phone: isPhone(dev) });
      // A visitor sees it on the school's page and on the home page.
      const v = await open(null, "/beta", { dev, lang });
      expect(await v.page.evaluate((w) => [...document.querySelectorAll("*")].some((e) => getComputedStyle(e).backgroundImage.includes(w) || (e.currentSrc ?? "").includes(w)), `/covers/${id}.webp`), `${dev}: the school's page doesn't show the cover`);
      await v.page.screenshot({ path: path.join(SHOTS, `cover-school-${lang}.png`) });
      const list = await v.page.evaluate(async () => (await (await fetch("/api/schools")).json()).find((x) => x.name === "Beta")?.bannerUrl);
      expect(list === `/covers/${id}.webp`, `${dev}: the home page's list says ${list}`);
      await v.c.close();
      // Their own picture: 3000px and heavy in, small WebP out. Then another one: the first is deleted.
      const photo = async (seed) => Buffer.from(await page.evaluate(async (n) => {
        const k = document.createElement("canvas"); k.width = 3000; k.height = 1700;
        const g = k.getContext("2d");
        for (let i = 0; i < 900; i++) { g.fillStyle = `hsl(${(i * 47 + n) % 360} 60% ${30 + (i % 40)}%)`; g.beginPath(); g.arc((i * 137) % 3000, (i * 211) % 1700, 60 + (i % 90), 0, 7); g.fill(); }
        return (await new Promise((r) => k.toBlob(r, "image/jpeg", 0.95))).arrayBuffer().then((b) => { let s = ""; const a = new Uint8Array(b); for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192)); return btoa(s); });
      }, seed), "base64");
      for (const n of [1, 2]) {
        const buffer = await photo(n * 90);
        const sent = buffer.length;
        await tap(page.getByTestId("cover-choose"), "Choose a cover");
        await picker.waitFor({ timeout: 8000 });
        await page.getByTestId("cover-file").setInputFiles({ name: "campus.jpg", mimeType: "image/jpeg", buffer });
        await picker.waitFor({ state: "hidden", timeout: 20000 });
        const s = stored.at(-1);
        expect(stored.length === n && s.webp && s.size < sent / 2 && s.size < 400 * 1024 && s.path.startsWith(`school-logos/${u("sB")}/cover-`), `${dev}: stored ${JSON.stringify(stored)} for a picture of ${sent}`);
        await save();
        const now = await until(page, (x) => x.endsWith(s.path));
        expect(now.endsWith(s.path), `${dev}: saved ${now}, uploaded ${s.path} (${await toasts(page)})`);
        await settle(page, 500);
      }
      // Desktop comes second: the picture left from the phone's round went too, when the ready-made one replaced it.
      expect(removed.length === (dev === "Desktop" ? 2 : 1) && removed.at(-1) === stored[0].path && !removed.includes(stored[1].path), `${dev}: deleted ${JSON.stringify(removed)}, uploaded ${JSON.stringify(stored)}`);
      // Not a picture: refused with a reason, nothing stored.
      await tap(page.getByTestId("cover-choose"), "Choose a cover");
      await page.getByTestId("cover-file").setInputFiles({ name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
      await page.locator("[data-sonner-toast]", { hasText: "WebP" }).waitFor({ timeout: 5000 }).catch(() => { throw new Error(`${dev}: a PDF: no word why it's refused`); });
      expect(stored.length === 2, `${dev}: a PDF was stored`);
      expect(!failed.filter((f) => !/schools\/locate/.test(f)).length, `${dev}: ${failed.join(", ")}`);
      await c.close();
    }
    sql(`update schools set branding = nullif('${before.replace(/'/g, "''")}', '')::jsonb where id = '${u("sB")}'`);
  });

  await jcheck("School assist, live: who else is online in the school and on which page, a message on the same page, what they changed and what didn't go through; after Exit the school's admin reads \"Assistance completed\" and can dismiss it; 320px in French and desktop", async () => {
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"]]) {
      await activate("own", "sB");
      const name = `QX_B_live_${lang}`;
      const ping = async (page) => { const r = await ctx.call("PUT", "/users/me/online", "own", { page }); expect(r.status < 300, `the admin's ping: ${r.status}`); };
      await ping("/dashboard/admin/programs");
      const s = await open("superP", "/super_admin?section=school-assist", { dev, lang });
      const { c, page, failed } = s;
      await tap(page.getByTestId(`assist-${u("sB")}`), "Assist Beta");
      await tap(page.getByTestId("assist-confirm"), "Start assisting");
      await page.waitForFunction(() => location.pathname === "/dashboard/admin", null, { timeout: 15000 });
      await page.getByTestId("assist-face").first().waitFor({ timeout: 15000 });
      // While support is in there the admin does one thing that works and one that doesn't.
      const made = await ctx.call("POST", "/programs", "own", { name, startDate: "2027-01-10", endDate: "2027-06-30" });
      expect(made.status < 300, `the admin's program: ${made.status} ${JSON.stringify(made.json)}`);
      const bad = await ctx.call("PUT", `/schools/${u("sB")}/branding`, "own", { banner_slides: [{ image_url: "ftp://nope" }] });
      expect(bad.status === 400, `the admin's bad save: ${bad.status}`);
      await page.goto(BASE + "/dashboard/admin/programs", { waitUntil: "load" });
      await page.getByTestId("assist-face").first().waitFor({ timeout: 15000 });
      await page.locator("[data-sonner-toast]").first().waitFor({ timeout: 10000 });
      await page.screenshot({ path: path.join(SHOTS, `assist-live-bar-${lang}.png`) });
      const own = sql(`select first_name from profiles where id = '${u("own")}'`).trim();
      expect((await toasts(page)).includes(own), `${dev}: no word that ${own} is on this page: ${await toasts(page)}`);
      await auditPage(page, c, `assisting with someone online (${dev}, ${lang})`, { phone: isPhone(dev) });
      await tap(page.getByTestId("assist-live"), "who is here");
      const panel = page.getByTestId("assist-panel");
      await panel.waitFor({ timeout: 8000 });
      await panel.getByTestId("assist-change").first().waitFor({ timeout: 10000 });
      await settle(page, 400);
      await page.screenshot({ path: path.join(SHOTS, `assist-live-panel-${lang}.png`) });
      expect((await panel.getByTestId("assist-person").allInnerTexts()).some((x) => x.includes(own)), `${dev}: ${own} isn't in the panel`);
      const text = await panel.innerText();
      expect(text.includes(name) && (await panel.getByTestId("assist-change-failed").count()) >= 1, `${dev}: the panel says ${text.slice(0, 600)}`);
      expect(!/ftp:\/\/nope|QX_[AC]_/.test(text), `${dev}: the panel shows typed values or another school`);
      await auditPage(page, c, `the live panel (${dev}, ${lang})`, { phone: isPhone(dev) });
      await panel.getByTestId("assist-failed-only").click();
      await page.waitForFunction((n) => !document.querySelector('[data-testid="assist-panel"]').innerText.includes(n), name, { timeout: 10000 });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden", timeout: 5000 });
      // The school's help log and rules are there for a visitor; asking for help isn't.
      await page.goto(BASE + "/help-sessions");
      await page.getByTestId("help-log").waitFor({ timeout: 15000 });
      await page.getByTestId("help-enabled").waitFor({ timeout: 15000 });
      expect(!(await page.locator("#help-start").count()) && !(await page.locator("main [role=alert]").count()), `${dev}: the help page of a visited school`);
      await tap(page.getByTestId("view-only-exit"), "Exit");
      await page.waitForFunction(() => location.pathname === "/super_admin", null, { timeout: 15000 });
      const refused = failed.filter((f) => !/403 GET .*\/ownership-transfer$/.test(f));
      expect(!refused.length, `${dev}: refused calls: ${refused.join(" | ")}`);
      await c.close();
      // The school's admin.
      const o = await open("own", "/dashboard/admin", { dev, lang });
      const done = o.page.getByTestId("assist-done");
      await done.waitFor({ timeout: 10000 });
      expect((lang === "en" ? /Assistance completed/ : /Assistance terminée/).test(await done.innerText()), `${dev}: ${await done.innerText()}`);
      await o.page.screenshot({ path: path.join(SHOTS, `assist-done-${lang}.png`) });
      await auditPage(o.page, o.c, `Assistance completed (${dev}, ${lang})`, { phone: isPhone(dev) });
      await tap(o.page.getByTestId("assist-done-dismiss"), "Dismiss");
      await o.page.reload({ waitUntil: "load" });
      await settle(o.page, 1200);
      expect((await done.count()) === 0, `${dev}: it comes back after Dismiss`);
      await o.c.close();
    }
  });

  await jcheck("School assist: from the console's menu a super admin finds a school, is told changes are real, works in it as its admin (a program is really created there), can't use View as, and Exit goes back; the school's audit log names the help; a supervisor has no such page; phones and desktop", async () => {
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"]]) {
      const { c, page, failed } = await open("superP", "/super_admin?section=school-assist", { dev, lang });
      await page.getByTestId("school-assist").waitFor({ timeout: 15000 });
      const go = page.getByTestId(`assist-${u("sB")}`);
      await go.waitFor({ timeout: 15000 });
      await auditPage(page, c, `School assist (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.getByTestId("assist-search").fill("beta");
      expect((await page.locator('[data-testid="school-assist"] li').count()) === 1, `${dev}: searching beta leaves one school`);
      await page.screenshot({ path: path.join(SHOTS, `assist-list-${lang}.png`) });
      await tap(go, "Assist Beta");
      await page.getByTestId("assist-dialog").waitFor({ timeout: 5000 });
      await settle(page, 300);
      await page.screenshot({ path: path.join(SHOTS, `assist-dialog-${lang}.png`) });
      await tap(page.getByTestId("assist-confirm"), "Start assisting");
      await page.waitForFunction(() => location.pathname === "/dashboard/admin", null, { timeout: 15000 });
      const banner = page.getByTestId("assist-banner");
      await banner.waitFor({ timeout: 15000 });
      expect(/Beta/.test(await banner.innerText()), `${dev}: the banner names the school`);
      for (const p of ["/dashboard/admin", "/dashboard/admin/users", "/dashboard/admin/branding", "/dashboard/admin/settings", "/dashboard/admin/accounting", "/dashboard/admin/danger-zone"]) {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 900);
        expect(await banner.isVisible(), `${dev}: no banner on ${p}`);
        const over = await page.evaluate(() => {
          const b = document.querySelector('[data-testid="assist-banner"]').getBoundingClientRect();
          scrollTo(0, 0);
          const h = [...document.querySelectorAll("header")].map((e) => e.getBoundingClientRect()).find((r) => r.width > 0);
          return { bar: Math.round(b.bottom), header: h ? Math.round(h.top) : null };
        });
        expect(over.header === null || over.header >= over.bar - 1, `${dev}: the banner covers the page's header on ${p}: ${JSON.stringify(over)}`);
        const marks = await marksOnScreen(page);
        expect(!/[AC]/.test(marks), `${dev}: ${p} shows another school's content (${marks})`);
        await auditPage(page, c, `assisting on ${p} (${dev}, ${lang})`, { phone: isPhone(dev) });
      }
      const name = `Helped ${lang}`;
      await page.goto(BASE + "/dashboard/admin/programs", { waitUntil: "load" });
      await settle(page, 900);
      await tap(page.locator('[data-sq-action="new-program"]'), "Create Program");
      const form = page.getByRole("dialog");
      await page.locator("#adminprograms-program-name").fill(name);
      await page.locator("#adminprograms-start").fill("2027-01-10");
      await page.locator("#adminprograms-end").fill("2027-06-30");
      await tap(form.getByRole("button", { name: lang === "en" ? "Create Program" : "Créer" }), "save the program");
      await settle(page, 1200);
      await page.screenshot({ path: path.join(SHOTS, `assist-program-${lang}.png`) });
      expect(sql(`select school_id from programs where name = '${name}'`).trim() === u("sB"), `${dev}: the program isn't in Beta: ${await toasts(page)}`);
      const said = await page.evaluate(async () => {
        const token = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k)))).access_token;
        const r = await fetch("/api/admin/impersonate/x", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{}" });
        return { status: r.status, ...(await r.json()) };
      });
      expect(said.status === 403 && said.code === "assist_own_account" && (lang === "en" ? /Exit first/ : /Quittez/).test(said.error), `${dev}: View as while assisting: ${JSON.stringify(said)}`);
      await tap(page.getByTestId("view-only-exit"), "Exit");
      await page.waitForFunction(() => location.pathname === "/super_admin", null, { timeout: 15000 });
      await settle(page, 800);
      expect((await banner.count()) === 0, `${dev}: the banner stays after Exit`);
      const bad = failed.filter((f) => !/impersonate|403 GET .*\/ownership-transfer$/.test(f)); // ownership: the console's; the page hides the card, as for any admin who isn't the owner
      expect(!bad.length, `${dev}: refused or failed calls while assisting: ${[...new Set(bad)].join(" | ")}`);
      c.__problems = c.__problems.filter((p) => !/403/.test(p));
      await c.close();
    }
    await activate("own", "sB");
    const o = await open("own", "/dashboard/admin/audit-log", { dev: "Desktop", lang: "fr" });
    await settle(o.page, 1200);
    const log = await o.page.evaluate(() => document.body.innerText);
    expect(/L'assistance de la plateforme est entrée/.test(log) && /Sue Per/.test(log), "the school's audit log doesn't show the help");
    await o.c.close();
    // The guides describe it, in the person's language, and every step points at something.
    for (const [who, slug, dev, lang] of [["superP", "super-school-assist", "iPhone 13", "fr"], ["superP", "super-school-assist", "Desktop", "en"], ["own", "admin-programs", "iPhone 13", "sw"], ["own", "admin-branding", "Desktop", "pt"]]) {
      const g = await open(who, `/help/${slug}`, { dev, lang });
      expect(new URL(g.page.url()).pathname === `/help/${slug}`, `${slug} went to ${g.page.url()}`);
      await auditPage(g.page, g.c, `guide ${slug} (${dev}, ${lang})`, { phone: isPhone(dev) });
      await g.page.screenshot({ path: path.join(SHOTS, `guide-${slug}-${lang}.png`), fullPage: true });
      await g.c.close();
    }
    const s = await open("supP", "/super_admin?section=school-assist", { dev: "Desktop" });
    expect((await s.page.getByTestId("school-assist").count()) === 0, "a supervisor opens School assist");
    s.c.__problems = [];
    await s.c.close();
  });

  // ── Sponsorships and donations ──
  const until = async (page, q, want, label) => {
    for (let i = 0; i < 60 && sql(q).trim() !== want; i++) await page.waitForTimeout(150);
    const got = sql(q).trim();
    expect(got === want, `${label}: ${got} (wanted ${want}); toasts: ${await toasts(page)}`);
  };
  const mails = (to) => ctx.emails.filter((e) => e.to.toLowerCase() === to);
  const linksOf = (mail) => [...(mail?.html ?? "").matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  const bodyText = (page) => page.evaluate(() => document.body.innerText);
  const optionOf = async (page, trigger, name) => {
    await tap(page.locator(trigger), trigger);
    await page.getByRole("listbox").waitFor({ timeout: 5000 });
    // A long list stays on the screen and scrolls inside (its height limit was ignored: Tailwind 3 syntax).
    const out = await page.evaluate(() => { const r = document.querySelector("[role=listbox]").getBoundingClientRect(); return r.bottom > innerHeight + 1 || r.top < -1 ? `${Math.round(r.top)}..${Math.round(r.bottom)} of ${innerHeight}` : ""; });
    expect(!out, `the list of ${trigger} runs off the screen: ${out}`);
    await tap(page.getByRole("option", { name }).first(), `the option ${name}`);
  };
  /** From an e-mailed account link to a password and the dashboard. */
  const setUp = async (mail, dev, home) => {
    const action = linksOf(mail).find((l) => /\/auth\/v1\/verify/.test(l));
    expect(!!action, `no account link in "${mail?.subject}"`);
    const landing = (await fetch(action, { redirect: "manual" })).headers.get("location");
    const c = await newContext(dev, { lang: "en" });
    const page = await newPage(c);
    await page.goto(landing.replace("https://app.test", BASE), { waitUntil: "load" });
    await page.locator("input[type=password]").first().waitFor({ timeout: 15000 });
    for (const i of [0, 1]) await page.locator("input[type=password]").nth(i).fill(PASSWORD);
    await tap(page.locator("button[type=submit]").last(), "Update password");
    await page.waitForFunction((h) => location.pathname.startsWith(h), home, { timeout: 20000 });
    await settle(page, 1500);
    return { c, page };
  };

  await jcheck("choosing the first password: with a slow server, what is typed stays when the person's profile arrives, and a new student is asked for their language after it, not on top of it", async () => {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    sql(`update profiles set locale = null where id in ('${u("sA1")}', '${u("pw")}')`);
    for (const [who, home, dev, wait] of [["sA1", "/dashboard/student", "iPhone SE", 0], ["sA1", "/dashboard/student", "iPhone 13", 1500], ["pw", "/dashboard/parent", "iPhone 13", 1500]]) {
      const made = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/generate_link`, { method: "POST", headers: { "content-type": "application/json", apikey: key, authorization: `Bearer ${key}` }, body: JSON.stringify({ type: "recovery", email: `${who.toLowerCase()}@x.test`, redirectTo: `https://app.test/auth/reset-password?next=${home}` }) });
      const landing = (await fetch((await made.json()).action_link, { redirect: "manual" })).headers.get("location");
      const c = await newContext(dev, { lang: "en" });
      const page = await newPage(c);
      if (wait) await page.route("**/api/auth/me", async (r) => { await new Promise((ok) => setTimeout(ok, wait)); await r.fallback().catch(() => {}); });
      await page.goto(landing.replace("https://app.test", BASE), { waitUntil: "load" });
      const boxes = page.locator("input[type=password]");
      await boxes.first().waitFor({ timeout: 15000 });
      for (const i of [0, 1]) await boxes.nth(i).fill(PASSWORD);
      await page.waitForTimeout(wait + 900); // the profile is there by now
      const kept = await boxes.evaluateAll((x) => x.map((y) => y.value.length));
      expect(kept.length === 2 && kept.every((n) => n === PASSWORD.length), `${who} ${wait}ms: typed ${PASSWORD.length} characters, the boxes hold ${kept}`);
      expect((await page.getByTestId("language-welcome").count()) === 0, `${who} ${wait}ms: asked for a language on top of the password`);
      await tap(page.locator("button[type=submit]").last(), "Update password");
      await page.waitForFunction((h) => location.pathname.startsWith(h), home, { timeout: 20000 });
      if (who === "sA1") await page.getByTestId("language-welcome").waitFor({ timeout: 10000 });
      await c.close();
    }
  });

  await jcheck("sponsoring: the owner turns it on with a smallest share, a visitor sponsors a student on a 320px phone, the student hears nothing until the owner has spoken with the sponsor and approves; then both set up their accounts and see the share; ending it takes the access away", async () => {
    await activate("own", "sA");
    const prog = u("progA");
    sql(`update schools set applications_open = true where id = '${u("sA")}';
         insert into tuition_plans (school_id, program_id, amount_cents, currency, allow_full_payment) select '${u("sA")}', '${prog}', 120000, 'usd', true where not exists (select 1 from tuition_plans where program_id = '${prog}')`);
    sql(`update tuition_plans set amount_cents = 120000 where program_id = '${prog}'`);
    // Off: nothing on the page, and a link to it says so.
    {
      const { c, page } = await open(null, "/alpha", { dev: "iPhone SE" });
      expect((await page.getByTestId("giving-section").count()) === 0, "sponsoring is on the page of a school that never turned it on");
      for (const [p2, id] of [["/alpha/apply?sponsor=1", "sponsor-off"], ["/alpha/donate", "donate-off"]]) {
        await page.goto(BASE + p2, { waitUntil: "load" });
        await page.getByTestId(id).waitFor({ timeout: 15000 });
        await auditPage(page, c, `${p2} while off`, { phone: true });
      }
      await c.close();
    }
    // The owner turns it on, on a phone.
    const adm = await open("own", "/dashboard/admin/giving", { dev: "iPhone 13" });
    await tap(adm.page.getByTestId("giving-off").getByRole("button"), "Set up");
    await adm.page.getByTestId("giving-settings").waitFor({ timeout: 10000 });
    await tap(adm.page.getByRole("switch").first(), "Allow sponsorships");
    await optionOf(adm.page, "#min-school", /^50%/);
    await optionOf(adm.page, `[id="min-${prog}"]`, /^75%/);
    await adm.page.locator("#sponsor-message").fill("QX_A_sponsor invitation");
    await settle(adm.page, 300);
    await auditPage(adm.page, adm.c, "giving settings", { phone: true });
    await tap(adm.page.getByTestId("giving-save"), "Save");
    await until(adm.page, `select sponsorship_enabled::text || '/' || sponsor_min_percent || '/' || (select min_percent from program_sponsor_minimums where program_id = '${prog}') from school_giving_settings where school_id = '${u("sA")}'`, "true/50/75", "settings saved");
    expect(sql(`select count(*) from school_giving_settings where school_id <> '${u("sA")}' and sponsorship_enabled`).trim() === "0", "another school's sponsoring was turned on");
    // The visitor.
    const c = await newContext("iPhone SE", { lang: "en" });
    const page = await newPage(c);
    await page.goto(BASE + "/alpha", { waitUntil: "load" });
    await page.getByTestId("give-sponsor").waitFor({ timeout: 15000 });
    expect(/QX_A_sponsor invitation/.test(await page.getByTestId("giving-section").innerText()) && (await page.getByTestId("give-donate").count()) === 0, "the section on the school's page");
    await auditPage(page, c, "school page with sponsoring", { phone: true });
    await page.getByTestId("giving-section").screenshot({ path: path.join(SHOTS, "giving-section-320.png") });
    await tap(page.getByTestId("give-sponsor"), "Sponsor a student");
    await tap(page.getByRole("button", { name: /QX_A_program/ }).first(), "the program");
    await tap(page.getByTestId("apply-continue"), "Continue");
    await page.locator("#guest-first-name").fill("Grace");
    await page.locator("#guest-last-name").fill("Giver");
    await page.locator("#guest-email").fill("grace.gives@x.test");
    await auditPage(page, c, "sponsor, own details", { phone: true });
    await tap(page.getByRole("button", { name: /email me a code/i }), "Email me a code");
    await page.locator("#guest-code").waitFor({ timeout: 10000 });
    await page.locator("#guest-code").fill(mails("grace.gives@x.test").at(-1).subject.match(/\b\d{6}\b/)[0]);
    await tap(page.getByRole("button", { name: /confirm email/i }), "Confirm email");
    await page.getByText("Email confirmed").first().waitFor({ timeout: 10000 });
    await tap(page.getByTestId("guest-continue"), "Continue");
    await page.getByTestId("sponsor-step").waitFor({ timeout: 10000 });
    // All five steps are on the screen (the first and last were cut off at 320px).
    const cut = await page.evaluate(() => [...document.querySelectorAll("[data-testid=apply-steps] .rounded-full")].filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).length);
    expect(cut === 0, `${cut} steps cut off`);
    // Nothing can be skipped, and each gap is named.
    const next = page.getByTestId("sponsor-continue");
    const says = async (re, what) => { await tap(next, "Continue (sponsor step)"); const m = await page.getByTestId("sponsor-missing").innerText().catch(() => ""); expect(re.test(m), `${what}: says "${m}"`); const at = await page.evaluate(() => document.activeElement?.id); expect(at?.startsWith("sp-"), `${what}: the keyboard is not taken to the box (${at})`); };
    await says(/name/i, "no student");
    await page.locator("#sp-first").fill("Stella");
    await page.locator("#sp-last").fill("Star");
    await says(/email/i, "no student email");
    await page.locator("#sp-email").fill("grace.gives@x.test");
    await page.locator("#sp-email2").fill("grace.gives@x.test");
    await says(/their own email/i, "the sponsor's own address");
    await page.locator("#sp-email").fill("stella.star@x.test");
    await says(/different/i, "two addresses");
    await page.locator("#sp-email2").fill("stella.star@x.test");
    await says(/phone/i, "no phone");
    await page.locator("#sp-phone").fill("5550102030");
    await says(/how you know/i, "no relationship");
    await optionOf(page, "#sp-relationship", /church/i);
    await says(/tick/i, "not responsible");
    await tap(page.locator("#sp-percent"), "the share");
    const shares = await page.getByRole("option").allInnerTexts();
    expect(/^75%/.test(shares[0]) && /^100%/.test(shares.at(-1)) && shares.length === 6 && /900/.test(shares[0]), `the shares offered: ${shares.join(" | ")}`);
    await page.getByRole("option", { name: /^80%/ }).click();
    expect(/80%.*Stella.*Alpha.*960/s.test(await page.locator("label[for=sp-responsible]").innerText()), `the promise reads "${await page.locator("label[for=sp-responsible]").innerText()}"`);
    await page.locator("#sp-responsible").click();
    await auditPage(page, c, "sponsor, student and promise", { phone: true });
    await page.screenshot({ path: path.join(SHOTS, "sponsor-step-320.png"), fullPage: true });
    await tap(next, "Continue to the form");
    await page.locator("textarea").first().fill("She serves every week");
    await tap(page.getByRole("button", { name: /review application/i }), "Review Application");
    await settle(page, 500);
    const review = await page.getByTestId("review-sponsorship").innerText();
    expect(/Stella Star/.test(review) && /stella\.star@x\.test/.test(review) && /80%/.test(review) && /960/.test(review), `the review: ${review}`);
    await auditPage(page, c, "sponsor, review", { phone: true });
    await tap(page.getByRole("button", { name: /submit application/i }), "Submit Application");
    await page.waitForFunction(() => location.pathname === "/applications/status", null, { timeout: 15000 });
    await settle(page, 900);
    expect(/Thank you for sponsoring Stella Star/.test(await bodyText(page)), `the status page: ${(await bodyText(page)).slice(0, 400)}`);
    await auditPage(page, c, "sponsor's status page", { phone: true });
    await page.screenshot({ path: path.join(SHOTS, "sponsor-status-320.png"), fullPage: true });
    for (let i = 0; i < 40 && mails("grace.gives@x.test").length < 2; i++) await page.waitForTimeout(150);
    expect(/Stella/.test(mails("grace.gives@x.test").at(-1).html), `the thank-you e-mail: ${mails("grace.gives@x.test").map((m) => m.subject).join(" | ")}`);
    expect(mails("stella.star@x.test").length === 0, "the student was written to before approval");
    // The owner: approving asks to speak with the sponsor first.
    await adm.page.goto(BASE + "/dashboard/admin/admissions", { waitUntil: "load" });
    await settle(adm.page, 1200);
    await tap(adm.page.getByRole("button", { name: /Stella Star/ }).last(), "Stella's application");
    const panel = adm.page.getByTestId("sponsor-contact").last();
    await panel.waitFor({ timeout: 10000 });
    expect(/Grace Giver/.test(await panel.innerText()) && /church/i.test(await panel.innerText()) && (await panel.locator('a[href^="tel:"]').count()) === 1 && (await panel.locator('a[href^="mailto:grace"]').count()) === 1, `the sponsor's card: ${await panel.innerText()}`);
    await auditPage(adm.page, adm.c, "a sponsored application", { phone: true });
    await adm.page.screenshot({ path: path.join(SHOTS, "sponsored-application.png") });
    await tap(adm.page.getByRole("button", { name: /approve application/i }), "Approve Application");
    const ask = adm.page.getByTestId("sponsor-ask");
    await ask.waitFor({ timeout: 10000 });
    expect(/Grace Giver/.test(await ask.innerText()) && /Stella Star/.test(await ask.innerText()), `the question: ${await ask.innerText()}`);
    await auditPage(adm.page, adm.c, "approve before speaking with the sponsor", { phone: true });
    await tap(ask.getByRole("button", { name: /cancel/i }), "Cancel");
    await settle(adm.page, 700);
    expect(sql(`select status from student_applications where applicant_email = 'stella.star@x.test'`).trim() === "submitted" && mails("stella.star@x.test").length === 0, "Cancel approved it");
    await tap(adm.page.getByTestId("sponsor-confirm").last(), "I spoke with the sponsor");
    await until(adm.page, `select (contacted_at is not null)::text from application_sponsors`, "true", "marked as confirmed");
    await tap(adm.page.getByRole("button", { name: /approve application/i }), "Approve Application (2)");
    await until(adm.page, `select status from student_applications where applicant_email = 'stella.star@x.test'`, "approved", "approving");
    await adm.page.waitForTimeout(1500);
    adm.c.__problems.length = 0; // the 409 that asked
    const letter = mails("stella.star@x.test");
    expect(letter.length === 1 && /Grace Giver/.test(letter[0].html) && /QX_A_program/.test(letter[0].html) && /Alpha/.test(letter[0].html), `the student's letter: ${letter.map((m) => m.subject).join(" | ")}`);
    // The sponsor's private page says so too.
    await page.reload({ waitUntil: "load" });
    await settle(page, 900);
    expect(/Stella Star has been admitted/.test(await bodyText(page)), "the status page after approval");
    await auditPage(page, c, "sponsor's status page, approved", { phone: true });
    await c.close();
    // Both set up their accounts.
    const st = await setUp(letter[0], "iPhone SE", "/dashboard/student");
    await st.page.goto(BASE + "/dashboard/student/tuition", { waitUntil: "load" });
    await st.page.getByTestId("sponsorship-note").waitFor({ timeout: 15000 });
    expect(/Grace Giver sponsors 80%/.test(await st.page.getByTestId("sponsorship-note").innerText()), `the student's note: ${await st.page.getByTestId("sponsorship-note").innerText()}`);
    await auditPage(st.page, st.c, "a sponsored student's tuition", { phone: true });
    await st.c.close();
    const sp = await setUp(mails("grace.gives@x.test").at(-1), "iPhone 13", "/dashboard/parent");
    expect(/Stella/.test(await bodyText(sp.page)), "the sponsor's dashboard doesn't show the student");
    await sp.page.goto(BASE + "/dashboard/parent/tuition", { waitUntil: "load" });
    await sp.page.getByTestId("sponsorship-note").waitFor({ timeout: 15000 });
    expect(/You sponsor 80%/.test(await sp.page.getByTestId("sponsorship-note").innerText()) && /960/.test(await sp.page.getByTestId("sponsorship-note").innerText()), `the sponsor's note: ${await sp.page.getByTestId("sponsorship-note").innerText()}`);
    await auditPage(sp.page, sp.c, "a sponsor's tuition page", { phone: true });
    // Giving: change the share, then end it.
    await adm.page.goto(BASE + "/dashboard/admin/giving", { waitUntil: "load" });
    await adm.page.getByTestId("sponsorship-list").waitFor({ timeout: 15000 });
    await auditPage(adm.page, adm.c, "sponsorships", { phone: true });
    await adm.page.screenshot({ path: path.join(SHOTS, "admin-sponsorships.png"), fullPage: true });
    await tap(adm.page.getByRole("button", { name: "Change share" }), "Change share");
    await optionOf(adm.page, "#share-percent", /^90%/);
    await tap(adm.page.getByRole("alertdialog").getByRole("button", { name: /save/i }), "Save the share");
    await until(adm.page, `select percent from application_sponsors`, "90", "the new share");
    await tap(adm.page.getByRole("button", { name: "End sponsorship" }), "End sponsorship");
    await settle(adm.page, 400);
    await auditPage(adm.page, adm.c, "end a sponsorship", { phone: true });
    await tap(adm.page.getByRole("alertdialog").getByRole("button", { name: "End sponsorship" }), "End sponsorship (confirm)");
    await until(adm.page, `select (ended_at is not null)::text || '/' || (select count(*) from parent_student_links l join profiles p on p.id = l.parent_id where p.email = 'grace.gives@x.test') from application_sponsors`, "true/0", "ended");
    await sp.page.reload({ waitUntil: "load" });
    await settle(sp.page, 1200);
    expect(!/Stella/.test(await bodyText(sp.page)) && (await sp.page.getByTestId("sponsorship-note").count()) === 0, "the sponsor still sees the student after it ended");
    await sp.c.close();
    expect(adm.failed.filter((f) => !/^409 PATCH .*\/status|schools\/locate/.test(f)).length === 0, `the owner's calls: ${adm.failed.join(", ")}`);
    await adm.c.close();
  });

  await jcheck("sponsoring in other languages and signed in: the apply page switches both ways and keeps nothing of the other, a signed-in parent sponsors without a code, and nothing is untranslated or cut off", async () => {
    const prog = u("progA");
    sql(`update schools set applications_open = true where id = '${u("sA")}';
         insert into school_giving_settings (school_id, sponsorship_enabled, sponsor_min_percent, donations_enabled, donation_instructions) values ('${u("sA")}', true, 25, true, 'Bring it to the office')`);
    for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone SE", "sw"], ["iPhone 13", "pt"], ["Desktop", "es"], ["Desktop", "en"]]) {
      const { c, page, failed } = await open("pw", "/alpha", { dev, lang });
      await page.getByTestId("giving-section").waitFor({ timeout: 15000 });
      await auditPage(page, c, `school page (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.getByTestId("giving-section").screenshot({ path: path.join(SHOTS, `giving-section-${lang}.png`) });
      await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
      await tap(page.getByTestId("sponsor-switch"), "sponsor someone");
      await page.waitForFunction(() => /sponsor=1/.test(location.search), null, { timeout: 5000 });
      await tap(page.getByTestId("sponsor-switch"), "for yourself");
      await page.waitForFunction(() => !/sponsor=1/.test(location.search), null, { timeout: 5000 });
      await tap(page.getByTestId("sponsor-switch"), "sponsor someone (again)");
      await tap(page.getByRole("button", { name: /QX_A_program/ }).first(), "the program");
      await tap(page.getByTestId("apply-continue"), "Continue");
      await page.getByTestId("sponsor-step").waitFor({ timeout: 10000 });
      await auditPage(page, c, `sponsor step (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `sponsor-step-${lang}.png`), fullPage: true });
      if (lang === "fr" || lang === "en") {
        await page.locator("#sp-first").fill("Noé");
        await page.locator("#sp-last").fill("O'Neil");
        for (const id of ["#sp-email", "#sp-email2"]) await page.locator(id).fill(`noe.${lang}@x.test`);
        await page.locator("#sp-phone").fill("5550102030");
        await tap(page.locator("#sp-relationship"), "relationship");
        await page.getByRole("option").last().click(); // "Other" asks for words
        await page.locator("#sp-relationship-other").fill("Neighbour");
        await page.locator("#sp-responsible").click();
        await tap(page.getByTestId("sponsor-continue"), "Continue to the form");
        await page.locator("textarea").first().waitFor({ timeout: 8000 });
        const buttons = page.locator("main button, button").filter({ hasText: lang === "fr" ? /v[ée]rifier|revoir|relire/i : /review application/i });
        await tap(buttons.last(), "Review");
        await page.getByTestId("review-sponsorship").waitFor({ timeout: 8000 });
        await auditPage(page, c, `sponsor review (${dev}, ${lang})`, { phone: isPhone(dev) });
        await tap(page.locator("button").filter({ hasText: lang === "fr" ? /envoyer|soumettre/i : /submit application/i }).last(), "Submit");
        await page.waitForFunction(() => location.pathname === "/applications/status", null, { timeout: 15000 });
        await settle(page, 900);
        await auditPage(page, c, `sponsor status (${dev}, ${lang})`, { phone: isPhone(dev) });
        expect(sql(`select count(*) from application_sponsors s join student_applications a on a.id = s.application_id where a.applicant_email = 'noe.${lang}@x.test' and s.email = 'pw@x.test'`).trim() === "1", `${lang}: the signed-in sponsor's application isn't there`);
        expect(mails(`noe.${lang}@x.test`).length === 0, "the student was written to");
      }
      expect(failed.length === 0, `${dev} ${lang}: ${failed.join(", ")}`);
      await c.close();
    }
    // The admin's pages with real rows, in every language.
    await activate("own", "sA");
    sql(`insert into donations (school_id, donor_name, donor_email, amount_cents, currency, method, status, message, reference) values
      ('${u("sA")}', 'Dana Donor', 'dana@x.test', 5000, 'usd', 'other', 'pending', 'QX_A_for the library, with a rather long message that wraps on a phone', 'GIFT-AAAA1'),
      ('${u("sA")}', 'Dino Donor', 'dino@x.test', 1234567, 'usd', 'zelle', 'cancelled', null, 'GIFT-AAAA2')`);
    for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone SE", "sw"], ["iPhone SE", "pt"], ["Desktop", "es"], ["Desktop", "en"]]) {
      const { c, page, failed } = await open("own", "/dashboard/admin/giving", { dev, lang });
      for (const tab of ["sponsorships", "donations", "settings"]) {
        await page.goto(BASE + `/dashboard/admin/giving?tab=${tab}`, { waitUntil: "load" });
        await page.getByTestId(tab === "sponsorships" ? "sponsorship-list" : tab === "donations" ? "donation-list" : "giving-settings").waitFor({ timeout: 15000 });
        await settle(page, 700);
        await auditPage(page, c, `giving, ${tab} (${dev}, ${lang})`, { phone: isPhone(dev) });
        // No button sticks out of the box it is in ("J'ai parlé au parrain ou à la marraine" did).
        const out = await page.evaluate(() => [...document.querySelectorAll("main button, main a")].filter((b) => { const box = b.parentElement?.closest(".border"); return box && b.getBoundingClientRect().width && b.getBoundingClientRect().right > box.getBoundingClientRect().right + 1; }).map((b) => b.textContent.trim()));
        expect(!out.length, `giving, ${tab} (${dev}, ${lang}): out of its box: ${out.join(" | ")}`);
        await page.screenshot({ path: path.join(SHOTS, `giving-${tab}-${lang}.png`), fullPage: true });
      }
      await page.goto(BASE + "/help/admin-giving", { waitUntil: "load" });
      await settle(page, 700);
      await auditPage(page, c, `guide (${dev}, ${lang})`, { phone: isPhone(dev) });
      expect(failed.length === 0, `${dev} ${lang}: ${failed.join(", ")}`);
      await c.close();
    }
    // Not for others: a teacher at another school of theirs, a student, another school's page.
    for (const [who, school] of [["mx", "sB"], ["sw", "sA"], ["pw", "sA"]]) {
      await activate(who, school);
      const { c, page } = await open(who, "/dashboard/admin/giving", { dev: "Desktop" });
      await settle(page, 1000);
      expect((await page.getByTestId("sponsorship-list").count()) === 0 && !/Dana Donor|O'Neil/.test(await bodyText(page)), `${who} sees the Giving page of ${school}`);
      await c.close();
    }
  });

  await jcheck("donating: the owner must give donors a way; a gift by the school's instructions, one by Zelle and one by card; thanked only when the money is there; undo; Stripe cancelled; it counts as income", async () => {
    await activate("own", "sA");
    await stripeOn();
    try {
      const adm = await open("own", "/dashboard/admin/giving?tab=settings", { dev: "iPhone 13" });
      await adm.page.getByTestId("giving-settings").waitFor({ timeout: 15000 });
      await tap(adm.page.getByRole("switch").last(), "Allow donations");
      await tap(adm.page.getByTestId("giving-save"), "Save without a way to give");
      await adm.page.getByTestId("giving-error").waitFor({ timeout: 8000 });
      expect(/way to give/i.test(await adm.page.getByTestId("giving-error").innerText()), `says "${await adm.page.getByTestId("giving-error").innerText()}"`);
      adm.failed.length = 0;
      await adm.page.locator("#donation-instructions").fill("Bring a cheque to the office.\nOr send it by post.");
      await adm.page.locator("#donation-amounts").fill("25, abc");
      await tap(adm.page.getByTestId("giving-save"), "Save bad amounts");
      expect(/up to 6/i.test(await adm.page.getByTestId("giving-error").innerText()), "bad amounts accepted");
      await adm.page.locator("#donation-amounts").fill("25, 50, 100.50");
      // How donors send money is a payment detail: the owner's own email must be confirmed first (lib/emailGate.ts).
      await tap(adm.page.getByTestId("giving-save"), "Save");
      await adm.page.getByTestId("confirm-email-notice").waitFor({ timeout: 8000 });
      adm.failed.length = 0;
      sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id = '${u("own")}'`);
      await tap(adm.page.getByTestId("giving-save"), "Save with a confirmed email");
      await until(adm.page, `select donations_enabled::text from school_giving_settings where school_id = '${u("sA")}'`, "true", "donations on");
      sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}'`);
      const give = async ({ dev, lang, method, amount, email, pick }) => {
        const c = await newContext(dev, { lang });
        const page = await newPage(c);
        await page.goto(BASE + "/alpha", { waitUntil: "load" });
        await tap(page.getByTestId("give-donate"), "Donate");
        await page.getByTestId("donate-form").waitFor({ timeout: 15000 });
        await auditPage(page, c, `donate (${dev}, ${lang})`, { phone: isPhone(dev) });
        await page.screenshot({ path: path.join(SHOTS, `donate-${lang}.png`), fullPage: true });
        const send = page.locator('[data-testid="donate-form"] button[type=submit]');
        await tap(send, "Donate with nothing filled in");
        await page.getByTestId("donate-error").waitFor({ timeout: 5000 });
        if (pick) await tap(page.locator('[data-testid="donate-form"] button[aria-pressed]').nth(pick), "a suggested amount");
        else await page.locator("#donate-amount").fill(amount);
        await page.locator("#donate-name").fill("Dana <b>Donor</b>");
        await page.locator("#donate-email").fill(email);
        const radio = page.locator(`[data-testid="donate-form"] label:has(input[type=radio])`);
        if (await radio.count()) await tap(radio.nth(method), "the way to give");
        return { c, page, send };
      };
      // By the school's own instructions.
      {
        const { c, page, send } = await give({ dev: "iPhone SE", lang: "en", method: 1, pick: 2, email: "dana@x.test" });
        await tap(send, "Donate");
        await page.getByTestId("donate-promised").waitFor({ timeout: 10000 });
        const txt = await bodyText(page);
        expect(/100\.50/.test(txt) && /Or send it by post/.test(txt) && (await page.getByTestId("donate-reference").innerText()).length >= 5, `what a donor is told: ${txt.slice(0, 500)}`);
        await auditPage(page, c, "donation promised", { phone: true });
        await page.screenshot({ path: path.join(SHOTS, "donate-promised.png"), fullPage: true });
        await page.waitForTimeout(500);
        expect(mails("dana@x.test").length === 0, "thanked before the money arrived");
        await c.close();
      }
      // The owner confirms with the amount that came, undoes, confirms again: one thank-you.
      await adm.page.goto(BASE + "/dashboard/admin/giving?tab=donations", { waitUntil: "load" });
      await tap(adm.page.getByTestId("donation-received"), "Mark as received");
      await adm.page.locator("#received-amount").fill("90");
      await settle(adm.page, 300);
      await auditPage(adm.page, adm.c, "mark a donation as received", { phone: true });
      await tap(adm.page.getByRole("alertdialog").getByRole("button").last(), "Mark as received (confirm)");
      await until(adm.page, `select status || '/' || amount_cents from donations`, "received/9000", "received");
      for (let i = 0; i < 40 && !mails("dana@x.test").length; i++) await adm.page.waitForTimeout(150);
      expect(mails("dana@x.test").length === 1 && !/<b>Donor/.test(mails("dana@x.test")[0].html), "the thank-you e-mail");
      expect(/90/.test(await adm.page.getByTestId("donation-total").innerText()), "the total received");
      await tap(adm.page.getByTestId("donation-undo"), "Undo");
      await until(adm.page, `select status from donations`, "pending", "undone");
      await tap(adm.page.getByTestId("donation-received"), "Mark as received (again)");
      await tap(adm.page.getByRole("alertdialog").getByRole("button").last(), "Mark as received (again, confirm)");
      await until(adm.page, `select status from donations`, "received", "received again");
      await adm.page.waitForTimeout(600);
      expect(mails("dana@x.test").length === 1, "thanked twice");
      // By card: Stripe's page, back, thanked once it's paid.
      {
        const { c, page, send } = await give({ dev: "Desktop", lang: "fr", method: 0, amount: "40", email: "dino@x.test" });
        const known = new Set(stripe.sessions.keys());
        await page.route("https://checkout.stripe.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "stripe" }));
        await tap(send, "Donate by card");
        await page.waitForURL(/checkout\.stripe\.test/, { timeout: 15000 });
        const session = [...stripe.sessions.values()].find((x) => !known.has(x.id));
        expect(session?.amount_total === 4000 && session.account === "acct_alpha", `Stripe was asked for ${JSON.stringify(session)}`);
        // They come back without paying.
        await page.goto(session.cancel_url.replace("https://app.test", BASE), { waitUntil: "load" });
        await page.getByTestId("donate-form").waitFor({ timeout: 15000 });
        expect(/annulé/.test(await bodyText(page)), "a cancelled payment isn't mentioned");
        // They pay after all.
        const code = await paid(ctx.base, session);
        expect(code === 200, `the webhook answered ${code}`);
        await page.goto(session.success_url.replace("{CHECKOUT_SESSION_ID}", session.id).replace("https://app.test", BASE), { waitUntil: "load" });
        await page.getByTestId("donate-received").waitFor({ timeout: 20000 });
        await auditPage(page, c, "donation received (fr)", { phone: false });
        for (let i = 0; i < 40 && !mails("dino@x.test").length; i++) await page.waitForTimeout(150);
        expect(mails("dino@x.test").length === 1, `${mails("dino@x.test").length} thank-you e-mails for the card gift`);
        await c.close();
      }
      await adm.page.goto(BASE + "/dashboard/admin/accounting", { waitUntil: "load" });
      await settle(adm.page, 1500);
      expect(/Donations/.test(await bodyText(adm.page)) && /130/.test(await bodyText(adm.page)), "Accounting doesn't show the donations");
      await auditPage(adm.page, adm.c, "accounting with donations", { phone: true });
      // Turned off: the page says so, the old rows stay.
      await adm.page.goto(BASE + "/dashboard/admin/giving?tab=settings", { waitUntil: "load" });
      await adm.page.getByTestId("giving-settings").waitFor({ timeout: 15000 });
      await tap(adm.page.getByRole("switch").last(), "Donations off");
      await tap(adm.page.getByTestId("giving-save"), "Save (off)");
      await until(adm.page, `select donations_enabled::text || '/' || (select count(*) from donations where status = 'received') from school_giving_settings where school_id = '${u("sA")}'`, "false/2", "off");
      expect(adm.failed.filter((f) => !/schools\/locate/.test(f)).length === 0, `the owner's calls: ${adm.failed.join(", ")}`);
      await adm.c.close();
    } finally {
      stripeOff();
    }
  });

  // ── Payments that complete an admission (admission-payments.sql) ──
  let gN = 0;
  const admissionWorld = () => {
    sql(`update schools set applications_open = true, stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true, payment_instructions = 'QX_A_bring a cheque to the office' where id = '${u("sA")}';
         delete from tuition_plans where program_id = '${u("progA")}'; insert into tuition_plans (school_id, program_id, amount_cents, currency, allow_full_payment) values ('${u("sA")}', '${u("progA")}', 120000, 'usd', true);
         delete from registration_fees where school_id = '${u("sA")}'; insert into registration_fees (school_id, amount_cents, currency) values ('${u("sA")}', 20000, 'usd');
         delete from admission_payment_settings where school_id = '${u("sA")}'; delete from admission_payments where school_id = '${u("sA")}';
         insert into school_giving_settings (school_id, sponsorship_enabled, sponsor_min_percent) values ('${u("sA")}', true, 50) on conflict (school_id) do update set sponsorship_enabled = true, sponsor_min_percent = 50;
         delete from program_sponsor_minimums where school_id = '${u("sA")}'`);
  };
  const rulesNow = () => sql(`select coalesce((select applicant_when || '/' || sponsor_when || '/' || sponsor_registration || '/' || sponsor_tuition || '/' || registration_refundable from admission_payment_settings where school_id = '${u("sA")}' and program_id is null), '')`).trim();
  const setRules = async (school) => {
    const r = await ctx.call("PUT", "/admissions/payment-settings", "own", { school: { applicantWhen: "billed", sponsorWhen: "billed", sponsorRegistration: true, sponsorTuition: false, registrationRefundable: true, ...school }, programs: [] });
    expect(r.status === 200, `rules: ${r.status} ${JSON.stringify(r.json)}`);
  };
  /** An application made through the API (the form itself is walked once, below). */
  const guestApplies = async (sponsoring = false) => {
    const email = `ada${++gN}@x.test`;
    const ip = { "X-Forwarded-For": `10.99.0.${gN}` };
    await ctx.call("POST", "/guest-applications/send-code", null, { email, schoolId: u("sA") }, ip);
    const code = mails(email).at(-1).subject.match(/\b\d{6}\b/)[0];
    const v = await ctx.call("POST", "/guest-applications/verify-code", null, { email, code }, ip);
    const r = await ctx.call("POST", "/guest-applications", null, { verificationToken: v.json.verificationToken, firstName: "Ada", lastName: `Applicant${gN}`, schoolId: u("sA"), programId: u("progA"), locale: "en",
      ...(sponsoring ? { sponsorship: { student: { firstName: "Stella", lastName: `Star${gN}`, email: `st${gN}@x.test` }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } } : {}) }, ip);
    expect(r.status === 201, `applied: ${r.status} ${JSON.stringify(r.json)}`);
    return { ...r.json, email, name: `Applicant${gN}` };
  };
  const statusPage = async (a, dev, lang = "en") => {
    const c = await newContext(dev, { lang });
    const page = await newPage(c);
    await page.goto(`${BASE}/applications/status#${a.statusToken}`, { waitUntil: "load" });
    await page.getByTestId("application-status").waitFor({ timeout: 15000 });
    await settle(page, 700);
    return { c, page };
  };
  const payStatus = (id) => `select status from admission_payments where application_id = '${id}'`;
  const outOfBox = (page) => page.evaluate(() => [...document.querySelectorAll("main button, main a, [role=dialog] button")].filter((b) => { const box = b.parentElement?.closest(".border"); return box && b.getBoundingClientRect().width && b.getBoundingClientRect().right > box.getBoundingClientRect().right + 1; }).map((b) => b.textContent.trim()));

  await jcheck("admission payments: the owner asks for the registration fee with the application and makes it non-refundable; the applicant sees it on the form, can't pay before ticking the box, pays by card; a decline keeps the fee; another admin can't change any of it", async () => {
    await stripeOn();
    try {
      await activate("own", "sA");
      admissionWorld();
      const adm = await open("own", "/dashboard/admin/tuition#admission-payments", { dev: "iPhone SE" });
      const card = adm.page.getByTestId("admission-payment-settings");
      await card.waitFor({ timeout: 15000 });
      await tap(adm.page.getByTestId("applicant-school-application"), "With the application");
      await tap(adm.page.getByTestId("refundable-switch-school"), "refundable off");
      expect(/tick a box/i.test(await adm.page.getByTestId("refundable-school").innerText()), "the owner isn't told what applicants will see");
      await tap(adm.page.getByTestId("sponsor-school-approval"), "Sponsor: after approval");
      await tap(adm.page.locator("#sp-tuition-school"), "the smallest share too");
      await auditPage(adm.page, adm.c, "admission payment settings", { phone: true });
      await card.screenshot({ path: path.join(SHOTS, "admission-settings-320.png") });
      await tap(adm.page.getByTestId("admission-payment-save"), "Save");
      for (let i = 0; i < 40 && rulesNow() !== "application/approval/true/true/false"; i++) await adm.page.waitForTimeout(150);
      expect(rulesNow() === "application/approval/true/true/false", `saved: ${rulesNow()}; toasts ${await toasts(adm.page)}`);
      // The form, on a small phone.
      const c = await newContext("iPhone SE", { lang: "en" });
      const page = await newPage(c);
      await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
      await tap(page.getByRole("button", { name: /QX_A_program/ }).first(), "the program");
      const notice = await page.getByTestId("admission-payment-notice").innerText();
      expect(/\$200/.test(notice) && /not refundable/i.test(notice), `the form says: ${notice}`);
      await auditPage(page, c, "apply, with a payment", { phone: true });
      await tap(page.getByTestId("apply-continue"), "Continue");
      await page.locator("#guest-first-name").fill("Ada");
      await page.locator("#guest-last-name").fill("Payer");
      await page.locator("#guest-email").fill("ada.pays@x.test");
      await tap(page.getByRole("button", { name: /email me a code/i }), "Email me a code");
      await page.locator("#guest-code").waitFor({ timeout: 10000 });
      await page.locator("#guest-code").fill(mails("ada.pays@x.test").at(-1).subject.match(/\b\d{6}\b/)[0]);
      await tap(page.getByRole("button", { name: /confirm email/i }), "Confirm email");
      await page.getByText("Email confirmed").first().waitFor({ timeout: 10000 });
      await tap(page.getByTestId("guest-continue"), "Continue");
      await tap(page.getByRole("button", { name: /review application/i }), "Review Application");
      expect(/not refundable/i.test(await page.getByTestId("review-admission-payment").innerText()), "the review doesn't say it");
      await tap(page.getByRole("button", { name: /submit application/i }), "Submit Application");
      await page.waitForFunction(() => location.pathname === "/applications/status", null, { timeout: 15000 });
      await page.getByTestId("not-refundable").waitFor({ timeout: 15000 });
      const id = sql(`select id from student_applications where applicant_email = 'ada.pays@x.test'`).trim();
      expect((await page.getByTestId("admission-pay-card").count()) === 0 && !/bring a cheque/.test(await bodyText(page)), "a way to pay shows before the box is ticked");
      expect(await page.getByTestId("admission-terms-continue").isDisabled(), "it can go on without the tick");
      await settle(page, 500);
      await auditPage(page, c, "not refundable, before agreeing", { phone: true });
      await page.getByTestId("admission-payment").screenshot({ path: path.join(SHOTS, "admission-terms-320.png") });
      await tap(page.getByTestId("admission-terms"), "the box");
      await tap(page.getByTestId("admission-terms-continue"), "Agree and see how to pay");
      await page.getByTestId("admission-pay-card").waitFor({ timeout: 10000 });
      expect(/bring a cheque/.test(await bodyText(page)) && (await page.getByTestId("not-refundable").count()) === 1, "after agreeing");
      await auditPage(page, c, "ways to pay", { phone: true });
      const known = new Set(stripe.sessions.keys());
      await page.route("https://checkout.stripe.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "stripe" }));
      await tap(page.getByTestId("admission-pay-card"), "Pay by card");
      await page.waitForURL(/checkout\.stripe\.test/, { timeout: 15000 });
      const session = [...stripe.sessions.values()].find((x) => !known.has(x.id));
      expect(session?.amount_total === 20000 && session.account === "acct_alpha", JSON.stringify(session));
      await page.goto(session.cancel_url.replace("https://app.test", BASE), { waitUntil: "load" });
      await page.getByTestId("admission-pay-card").waitFor({ timeout: 15000 });
      expect((await paid(ctx.base, session)) === 200, "the webhook");
      await page.goto(session.success_url.replace("https://app.test", BASE), { waitUntil: "load" });
      await page.locator('[data-testid="admission-payment"][data-status="paid"]').waitFor({ timeout: 20000 });
      await auditPage(page, c, "paid with the application", { phone: true });
      // Declined: the fee stays, and everyone is told why.
      await adm.page.goto(`${BASE}/dashboard/admin/admissions?review=${id}`, { waitUntil: "load" });
      await adm.page.getByTestId("admission-payment-admin").waitFor({ timeout: 15000 });
      await settle(adm.page, 600);
      await auditPage(adm.page, adm.c, "an application with its payment", { phone: true });
      await tap(adm.page.getByRole("dialog").getByRole("button", { name: /reject application/i }), "Reject");
      await until(adm.page, payStatus(id), "kept", "the fee is kept");
      await page.reload({ waitUntil: "load" });
      await page.locator('[data-testid="admission-payment"][data-status="kept"]').waitFor({ timeout: 15000 });
      expect(/as you agreed/i.test(await bodyText(page)) && stripe.refunds.every((r) => r.payment_intent !== session.payment_intent), "the applicant's page after the decline");
      await c.close(); await adm.c.close();
    } finally { stripeOff(); }
  });

  await jcheck("admission payments: approved first, then paid: the owner approves and the student isn't enrolled until the money is there; marked as received it completes; the sponsor's page asks for the fee and the smallest share", async () => {
    await stripeOn();
    try {
      await activate("own", "sA");
      admissionWorld();
      await setRules({ applicantWhen: "approval", sponsorWhen: "approval", sponsorTuition: true });
      const a = await guestApplies();
      const me = await statusPage(a, "iPhone SE");
      expect((await me.page.getByTestId("admission-payment").getAttribute("data-status")) === "later", "asked too early");
      await auditPage(me.page, me.c, "before the decision", { phone: true });
      const adm = await open("own", `/dashboard/admin/admissions?review=${a.id}`, { dev: "iPhone 13" });
      await tap(adm.page.getByRole("dialog").getByRole("button", { name: /approve and ask for payment/i }), "Approve and ask for payment");
      await until(adm.page, `select (accepted_at is not null)::text || '/' || status from admission_payments where application_id = '${a.id}'`, "true/due", "approved, waiting");
      await adm.page.getByTestId("take-back-approval").waitFor({ timeout: 10000 });
      expect(sql(`select count(*) from profiles where email = '${a.email}'`).trim() === "0", "an account before the payment");
      await settle(adm.page, 600);
      await auditPage(adm.page, adm.c, "approved, waiting for payment", { phone: true });
      await adm.page.screenshot({ path: path.join(SHOTS, "admission-waiting.png") });
      await me.page.reload({ waitUntil: "load" });
      await me.page.getByTestId("admission-ways").waitFor({ timeout: 15000 });
      await auditPage(me.page, me.c, "approved: pay", { phone: true });
      await me.page.getByTestId("admission-payment").screenshot({ path: path.join(SHOTS, "admission-due-320.png") });
      await tap(adm.page.getByTestId("admission-received"), "Mark as received");
      await adm.page.locator("#admission-reference").fill("QX_A_Z-77");
      await settle(adm.page, 300);
      await auditPage(adm.page, adm.c, "received form", { phone: true });
      await tap(adm.page.getByTestId("admission-received-confirm"), "I received it");
      await until(adm.page, `select a.status || '/' || (p.applied_at is not null) from student_applications a join admission_payments p on p.application_id = a.id where a.id = '${a.id}'`, "approved/true", "enrolled and credited");
      // Marked as moved first, written to the account just after.
      await until(adm.page, `select string_agg(l.kind || l.amount_cents, ',') from tuition_ledger_entries l join student_applications a on a.applicant_id = l.student_id where a.id = '${a.id}'`, "payment20000", "on the tuition account once");
      await me.page.reload({ waitUntil: "load" });
      await me.page.getByTestId("guest-approved").waitFor({ timeout: 15000 });
      // A sponsor.
      const g = await guestApplies(true);
      const r = await ctx.call("PATCH", `/applications/${g.id}/status`, "own", { status: "approved", sponsorConfirmed: true });
      expect(r.status === 200 && r.json.awaitingPayment, JSON.stringify(r.json));
      const sp = await statusPage(g, "iPhone SE", "fr");
      const txt = await sp.page.getByTestId("admission-payment").innerText();
      expect(/50\s*%/.test(txt) && /800/.test(txt), `the sponsor is asked: ${txt}`);
      await auditPage(sp.page, sp.c, "sponsor's payment (fr)", { phone: true });
      for (const x of [me, sp, adm]) await x.c.close();
    } finally { stripeOff(); }
  });

  await jcheck("super admin console: Chat, Messages and SOPs are in the menu, the owner is one tap away, and the platform's own SOPs open (phone and desktop)", async () => {
    for (const [dev, lang] of [["iPhone SE", "en"], ["iPhone 13", "fr"], ["iPhone SE", "sw"], ["Desktop", "en"]]) {
      const { c, page, failed } = await open("superP", "/super_admin?section=schools", { dev, lang });
      for (const x of ["chat", "messages", "sops"]) expect((await page.getByTestId(`console-${x}`).count()) === 1, `${dev}: no ${x} in the console`);
      await auditPage(page, c, `console (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.getByTestId("console-sops").scrollIntoViewIfNeeded(); await tap(page.getByTestId("console-sops"), "SOPs");
      await page.waitForFunction(() => location.pathname === "/sops"); await settle(page, 1500);
      expect((await page.locator('[data-audience="super_admin"]:visible').count()) >= 6, `${dev}: the platform's SOPs aren't listed`);
      await auditPage(page, c, `SOPs (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `super-sops-${dev === "Desktop" ? "desktop" : lang}.png`) });
      await page.goto(BASE + "/sops/super-giving", { waitUntil: "load" }); await settle(page, 1200);
      const text = await page.locator("main").last().innerText(); expect(!/\{[a-z0-9]+\}/.test(text) && !(text.match(env.RAW_KEY) ?? []).length, `${lang}: raw text in the SOP: ${text.slice(0, 200)}`);
      await auditPage(page, c, `one SOP (${dev}, ${lang})`, { phone: isPhone(dev) });
      await page.screenshot({ path: path.join(SHOTS, `super-sop-${dev === "Desktop" ? "desktop" : lang}.png`), fullPage: true });
      expect(!failed.length, `${dev}: ${failed.join(", ")}`); await c.close();
    }
    const { c, page } = await open("superP", "/super_admin?section=schools", { dev: "iPhone 13" });
    await tap(page.getByTestId(`school-actions-${u("sB")}`), "Actions"); await tap(page.getByTestId("row-message-person"), "Message the owner");
    await page.waitForFunction(() => location.pathname === "/chat", null, { timeout: 15000 }); await settle(page, 1500);
    const box = page.locator("textarea:visible").first(); await box.fill("Hello from the platform team"); await box.press("Enter"); await settle(page, 1200);
    await page.screenshot({ path: path.join(SHOTS, "super-chat.png") });
    if (sql("select count(*) from chat_messages where content='Hello from the platform team'").trim() === "0") await page.locator('button[aria-label*="Send" i]:visible').first().click();
    await until(page, `select count(*) from chat_messages where content='Hello from the platform team'`, "1", "sent");
    await page.goto(BASE + "/messages", { waitUntil: "load" }); await settle(page, 1200); await auditPage(page, c, "messages of a super admin", { phone: true });
    await page.goto(BASE + "/chat", { waitUntil: "load" }); await settle(page, 1200); await auditPage(page, c, "chat of a super admin", { phone: true });
    await c.close();
    const o = await open("own", "/chat", { dev: "iPhone 13" }); expect(/Hello from the platform team/.test(await o.page.locator("body").innerText()), "the owner doesn't see it"); await o.c.close();
  });

  await jcheck("help sessions: a student asks, the teacher types the code, the student watches the screen and the mouse, allows and refuses, and stops (phone and desktop)", async () => {
    // [the one helped, the helper, their devices, language of the one helped]
    for (const [helped, helper, dev, dev2, lang] of [["sA1", "tA", "iPhone SE", "Desktop", "fr"], ["adminA", "own", "Desktop", "iPhone 13", "en"], ["sA1", "tA", "iPhone 13", "Desktop", "sw"]]) {
      sql("delete from help_sessions; delete from help_settings");
      for (const w of [helped, helper]) await activate(w, "sA");
      const tag = `${helped} by ${helper}`;
      const a = await open(helped, "/help-sessions", { dev, lang });
      await a.page.getByTestId(`help-person-${u(helper)}`).waitFor({ timeout: 15000 });
      await auditPage(a.page, a.c, `help sessions (${dev}, ${lang})`, { phone: isPhone(dev) });
      let out = await outOfBox(a.page); expect(!out.length, `${tag}: out of its box: ${out.join(" | ")}`);
      await a.page.screenshot({ path: path.join(SHOTS, `help-ask-${helped}-${lang}.png`), fullPage: true });
      await tap(a.page.getByTestId(`help-person-${u(helper)}`), "the helper"); await a.page.getByTestId("help-topic").fill("Where is my homework?");
      expect(await a.page.getByTestId("help-send").isDisabled(), "sent without a category"); await tap(a.page.getByTestId("help-category"), "Category"); await tap(a.page.getByRole("option").nth(1), "Assignments");
      await a.page.getByTestId("help-file").setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: await a.page.screenshot() }); await a.page.locator('[data-testid="help-start"] img[src^="data:"]').waitFor();
      await auditPage(a.page, a.c, `a request with a screenshot (${dev}, ${lang})`, { phone: isPhone(dev) }); await a.page.screenshot({ path: path.join(SHOTS, `help-request-${helped}-${lang}.png`), fullPage: true });
      await tap(a.page.getByTestId("help-send"), "Send"); await a.page.getByTestId("help-pending").waitFor();

      const b = await open(helper, "/help-sessions", { dev: dev2, lang: "en" });
      await b.page.getByTestId("help-accept").waitFor(); expect(/Where is my homework/.test(await b.page.locator("main").last().innerText()), "the topic isn't shown"); await b.page.getByTestId("help-shot").first().waitFor();
      expect(Number(sql("select max(char_length(body)) from help_shots")) < 600000, "the screenshot wasn't made small");
      await auditPage(b.page, b.c, `help request (${dev2})`, { phone: isPhone(dev2) });
      await tap(b.page.getByTestId("help-accept"), "Accept"); await b.page.getByTestId("help-code-input").waitFor();
      expect(!/\b\d{6}\b/.test(await b.page.locator("main").last().innerText()), "the helper can read a code on their own screen");
      await a.page.getByTestId("help-show-code").waitFor({ timeout: 15000 }); await tap(a.page.getByTestId("help-show-code"), "Show the code");
      const code = (await a.page.getByTestId("help-code").innerText()).trim(); expect(/^\d{6}$/.test(code), `code: ${code}`);
      await auditPage(a.page, a.c, `help code (${dev}, ${lang})`, { phone: isPhone(dev) });
      await a.page.screenshot({ path: path.join(SHOTS, `help-code-${lang}.png`) });
      await b.page.getByTestId("help-code-input").fill(code === "111111" ? "222222" : "111111"); await tap(b.page.getByTestId("help-enter"), "Start"); await b.page.locator("#help-code-error").waitFor();
      await b.page.getByTestId("help-code-input").fill(code); await tap(b.page.getByTestId("help-enter"), "Start");
      await b.page.getByTestId("helper-bar").waitFor({ timeout: 20000 });
      expect(/\/dashboard\//.test(b.page.url()), `the helper is at ${b.page.url()}`); await settle(b.page, 1500);

      const wait = (page, fn, what) => page.waitForFunction(fn, null, { timeout: 15000 }).catch(async () => { await shot(a.page, "help-stuck-helped"); await shot(b.page, "help-stuck-helper"); throw new Error(`${tag} (${lang}): ${what}; helper at ${b.page.url()} ${b.failed.slice(-6)} | ${a.failed.slice(-6)}`); });
      // What the helper sees and does is on the other screen: the page, the mouse, what they type.
      await a.page.locator('[data-testid="live-screen"][data-started]').waitFor({ timeout: 20000 });
      // The profile waits for a yes: until then its form isn't shown empty over someone else's account.
      await b.page.goto(BASE + "/profile", { waitUntil: "load" }); await b.page.getByTestId("helper-needs").waitFor({ timeout: 15000 }); expect((await b.page.locator("main textarea:visible").count()) === 0, "an empty profile form is shown before the yes");
      const where = "/help"; await b.page.goto(BASE + where, { waitUntil: "load" }); await b.page.getByTestId("helper-bar").waitFor(); await settle(b.page, 1200);
      expect(!(await b.page.getByRole("dialog").count()), "a question for the other person opened in the helper's tab");
      const typed = b.page.locator("main input:visible:not(#email-verify-input)").first(); await typed.fill("Typed by the helper");
      await wait(a.page, () => { const d = document.querySelector('[data-testid="live-screen"] iframe')?.contentDocument; return [...(d?.querySelectorAll("input") ?? [])].some((t) => t.value === "Typed by the helper"); }, "what the helper typed isn't on the picture");
      // As it is typed, not only when the box is left (a long message would be sent before anyone saw it).
      await b.page.evaluate(() => { const el = document.createElement("textarea"); el.id = "still-typing"; document.querySelector("main").prepend(el); });
      await b.page.locator("#still-typing").pressSequentially("Still typing");
      await wait(a.page, () => { const d = document.querySelector('[data-testid="live-screen"] iframe')?.contentDocument; return [...(d?.querySelectorAll("textarea") ?? [])].some((t) => t.value === "Still typing"); }, "what is being typed isn't shown until the box is left");
      await b.page.evaluate(() => document.getElementById("still-typing").remove());
      // Read through the page, never frameLocator(): that puts Playwright's own script in the sandboxed frame, and at the next
      // whole picture Chromium logs "Blocked script execution" for it (12 of 12 replays with one such call, 0 of 12 without).
      const inside = await a.page.evaluate(() => { const l = [...document.querySelector('[data-testid="live-screen"] iframe').contentDocument.querySelectorAll("*")]; return { all: l.length, bad: l.filter((x) => /^(script|object|embed)$/i.test(x.localName) || [...x.attributes].some((y) => /^on/i.test(y.name) || /^\s*javascript:/i.test(y.value))).map((x) => x.outerHTML.slice(0, 120)) }; });
      expect(inside.all > 20 && !inside.bad.length, `something that runs is in the picture (${inside.all} elements): ${inside.bad.join(" | ")}`);
      expect(/allow-same-origin/.test(await a.page.locator('[data-testid="live-screen"] iframe').getAttribute("sandbox")) && !/allow-scripts/.test(await a.page.locator('[data-testid="live-screen"] iframe').getAttribute("sandbox")), "the picture isn't sandboxed");
      if (!isPhone(dev2)) {
        await b.page.mouse.move(200, 200); for (let i = 1; i <= 6; i++) { await b.page.mouse.move(200 + i * 36, 200 + i * 20); await b.page.waitForTimeout(120); } await b.page.mouse.move(420, 330); await b.page.mouse.move(421, 330); await b.page.waitForTimeout(150); await b.page.mouse.move(420, 330);
        await wait(a.page, () => { const m = document.querySelector(".replayer-mouse"); return !!m && Math.abs(parseFloat(m.style.left) - 420) < 30 && Math.abs(parseFloat(m.style.top) - 330) < 30; }, "the mouse isn't on the picture");
      }
      await settle(a.page, 600); await auditPage(a.page, a.c, `the helper's screen (${dev}, ${lang})`, { phone: isPhone(dev) });
      await a.page.screenshot({ path: path.join(SHOTS, `help-live-${helped}-${lang}.png`), fullPage: true });
      await auditPage(b.page, b.c, `in someone's account (${dev2})`, { phone: isPhone(dev2) });
      await b.page.screenshot({ path: path.join(SHOTS, `help-helper-${helper}.png`) });
      // A picture or a password sent straight to storage would go out in the helper's own name: refused in this tab.
      const own = await b.page.evaluate(async ([h]) => { const r = await fetch(h + "/auth/v1/user", { method: "PUT", body: "{}" }); return [r.status, (await r.json()).code]; }, [fs.readFileSync(path.join(WEB, ".env.local"), "utf8").match(/VITE_SUPABASE_URL=(.*)/)[1].trim()]).catch((e) => String(e));
      expect(String(own).startsWith("403,help_never"), `password change from a helper's tab: ${own}`);
      // An upload with a progress bar (XMLHttpRequest) goes out as the person being helped too, never as the helper.
      const viaXhr = await b.page.evaluate((auth) => new Promise((done) => { const x = new XMLHttpRequest(); x.open("GET", "/api/auth/me"); x.setRequestHeader("Authorization", auth); x.onload = () => done(JSON.parse(x.responseText).id); x.onerror = () => done("error"); x.send(); }), `Bearer ${tokenFor(helper)}`);
      expect(viaXhr === u(helped), `an XMLHttpRequest from the helper's tab was answered as ${viaXhr}`);
      // A hostile helper's parcels: a page nine million pixels high, then a small parcel that unpacks to 64 MB. The screen with the Stop button stays usable.
      const boxOf = () => a.page.getByTestId("live-screen").evaluate((e) => ({ w: e.clientWidth, h: e.clientHeight }));
      const parcel = async (width, height, pad) => { sql(`insert into help_frames (session_id, body) select id, '${gzipSync(`[{"type":4,"timestamp":${Date.now()},"data":{"href":"x","width":${width},"height":${height}}}${" ".repeat(pad)}]`).toString("base64")}' from help_sessions where status='active'`); await a.page.waitForTimeout(3000); };
      await parcel(100, 9_000_000, 0); const tall = await boxOf(); expect(tall.h <= tall.w * 4 + 4 && tall.h > tall.w * 3, `the picture is ${tall.w}x${tall.h}`);
      await parcel(100, 50, 64_000_000); const still = await boxOf(); expect(still.h === tall.h, `a parcel of 64 MB was drawn: ${still.w}x${still.h}`);

      // Payments need a yes.
      const money = helped === "adminA" ? "/dashboard/admin/tuition" : "/dashboard/student/tuition";
      await b.page.goto(BASE + money, { waitUntil: "load" }); await b.page.getByTestId("helper-ask").waitFor({ timeout: 15000 });
      expect(sql(`select count(*) from help_grants`).trim() === "0", "asked without the helper pressing anything");
      await tap(b.page.getByTestId("helper-ask"), "Ask permission"); await a.page.getByTestId("help-asked-money").waitFor({ timeout: 15000 });
      await auditPage(a.page, a.c, `asked for permission (${dev}, ${lang})`, { phone: isPhone(dev) });
      await a.page.screenshot({ path: path.join(SHOTS, `help-asked-${lang}.png`) });
      await tap(a.page.getByTestId("help-allow-money"), "Allow");
      await until(b.page, `select status from help_grants where area='money'`, "allowed", "allowed");
      await wait(b.page, () => !document.querySelector('[data-testid="helper-needs"]'), "the page isn't opened after the yes");

      // On any other page the person sees the bar and can stop there. The helper is out at once.
      await a.page.goto(BASE + "/calendar", { waitUntil: "load" }); await a.page.getByTestId("helped-bar").waitFor({ timeout: 15000 });
      await auditPage(a.page, a.c, `the bar on another page (${dev}, ${lang})`, { phone: isPhone(dev) });
      await a.page.screenshot({ path: path.join(SHOTS, `help-bar-${helped}-${lang}.png`) });
      await tap(a.page.getByTestId("helped-stop"), "Stop"); await until(a.page, "select status || ' ' || ended_reason from help_sessions", "ended stopped", "stopped");
      await wait(b.page, () => location.pathname === "/help-sessions" && !sessionStorage.getItem("sq_help_session"), "the helper isn't put out");
      await settle(b.page, 1500); expect(!(await b.page.getByTestId("helper-bar").count()), "the helper's bar is still there");
      await wait(a.page, () => !document.querySelector('[data-testid="helped-bar"]'), "the bar stays after stopping");
      // Did it help? The helper sees the question too; the student's answer is the one that counts.
      await b.page.getByTestId("help-finished").waitFor({ timeout: 15000 }); await auditPage(b.page, b.c, `was it solved (${dev2})`, { phone: isPhone(dev2) });
      await a.page.goto(BASE + "/help-sessions", { waitUntil: "load" }); await a.page.getByTestId("help-finished").waitFor({ timeout: 15000 }); await a.page.screenshot({ path: path.join(SHOTS, `help-finished-${helped}-${lang}.png`), fullPage: true });
      await tap(a.page.getByTestId("help-finished").getByTestId("help-still-open"), "Still open"); await a.page.getByTestId("help-outcome-pending").waitFor();
      await tap(a.page.getByTestId("help-again"), "Ask again"); await settle(a.page, 400); expect((await a.page.getByTestId("help-topic").inputValue()) === "Where is my homework?", "asking again starts from nothing");
      await tap(a.page.getByTestId("help-solved"), "Solved"); await a.page.getByTestId("help-outcome-solved").waitFor(); expect(sql("select outcome from help_sessions").trim() === "solved", "not solved");
      if (helped === "adminA") { await a.page.getByTestId("help-log-row").first().waitFor(); expect(/asked/.test(await a.page.getByTestId("help-log-row").first().innerText()), "the log doesn't say who started it"); await a.page.getByTestId("help-log").screenshot({ path: path.join(SHOTS, "help-log.png") }); }
      await auditPage(a.page, a.c, `solved (${dev}, ${lang})`, { phone: isPhone(dev) });
      const raw = [...(await a.page.locator("body").innerText()).matchAll(/helpSessions\.[a-z.]+/gi)]; expect(!raw.length, `raw keys: ${raw}`);
      await a.c.close(); await b.c.close();
    }
  });

  await jcheck("help sessions: no picture, no help (it stops and goes on by itself, and both are told); nothing outside is fetched while watching; a change that failed is marked", async () => {
    // Counted where the browser's network would send it (a request the page's or the frame's rules stop never gets there).
    const hits = []; const evil = "https://outside.example";
    try {
      for (const [dev, dev2, lang] of [["iPhone SE", "Desktop", "fr"], ["Desktop", "iPhone SE", "en"]]) {
        const tag = `${dev}, ${lang}`; sql("delete from help_sessions; delete from help_settings"); for (const w of ["sA1", "tA"]) await activate(w, "sA");
        const api = async (who, p, body) => { const r = await ctx.call("POST", p, who, body ?? {}); expect(r.status < 300, `${p}: ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
        const r = await api("sA1", "/help/sessions", { kind: "request", personId: u("tA"), topic: "Look with me", category: "assignments" }); await api("tA", `/help/sessions/${r.id}/accept`); const { code } = await api("sA1", `/help/sessions/${r.id}/code`);
        const a = await open("sA1", "/help-sessions", { dev, lang }); const b = await open("tA", "/help-sessions", { dev: dev2 }); await a.page.route(`${evil}/**`, (x) => { hits.push(new URL(x.request().url()).pathname); return x.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "Access-Control-Allow-Origin": "*" }, body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }); });
        await b.page.getByTestId("help-code-input").fill(code); await tap(b.page.getByTestId("help-enter"), "Start"); await b.page.getByTestId("helper-bar").waitFor({ timeout: 20000 });
        await a.page.locator('[data-testid="live-screen"][data-started]').waitFor({ timeout: 20000 }); await settle(b.page, 1200);
        expect(!(await b.page.locator('[data-testid="helper-bar"]').innerText()).includes("Paused"), `${tag}: paused with a picture`);
        const paused = async (words, what) => { await b.page.waitForFunction((w) => document.querySelector('[data-testid="helper-bar"]')?.innerText.includes(w), words, { timeout: 45000 }).catch(async () => { await shot(b.page, "help-nopic-helper"); throw new Error(`${tag}: ${what}: the helper isn't told: ${await b.page.getByTestId("helper-bar").innerText()}`); }); await a.page.getByTestId("help-no-picture").waitFor({ timeout: 45000 }).catch(async () => { await shot(a.page, "help-nopic-helped"); throw new Error(`${tag}: ${what}: the person isn't told`); }); };
        const goesOn = async (what) => { await b.page.waitForFunction(() => !/Paused/.test(document.querySelector('[data-testid="helper-bar"]')?.innerText ?? "Paused"), null, { timeout: 30000 }).catch(() => { throw new Error(`${tag}: ${what}: it doesn't go on`); }); await a.page.getByTestId("help-no-picture").waitFor({ state: "detached", timeout: 30000 }); };

        // The picture stops (their connection, or somebody who blocks it). The page they open next waits, and loads by itself afterwards.
        await b.page.route("**/api/help/sessions/*/screen", (x) => (x.request().postData()?.includes('"body"') ? x.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "active", watching: true, picture: false, grants: [] }) }) : x.fallback()));
        sql("update help_sessions set helper_screen_at = now() - interval '40 seconds'"); await paused("can't see your screen", "no picture");
        await auditPage(a.page, a.c, `no picture (${tag})`, { phone: isPhone(dev) }); await auditPage(b.page, b.c, `helper without a picture (${dev2})`, { phone: isPhone(dev2) });
        const out = await outOfBox(a.page); expect(!out.length, `${tag}: out of its box: ${out.join(" | ")}`); await a.page.screenshot({ path: path.join(SHOTS, `help-no-picture-${lang}.png`), fullPage: true }); await b.page.screenshot({ path: path.join(SHOTS, `help-no-picture-helper-${dev2}.png`) });
        const refused = b.page.waitForResponse((x) => /\/api\/dashboard\/student/.test(x.url()) && x.status() === 403, { timeout: 20000 }); refused.catch(() => {}); await b.page.goto(BASE + "/dashboard/student", { waitUntil: "load" }); await refused.catch(async () => { await shot(b.page, "help-waits"); throw new Error(`${tag}: the page didn't wait for the picture: ${b.failed.slice(-8)} at ${b.page.url()}`); });
        const seen = a.page.goto(BASE + "/calendar", { waitUntil: "load" }); await seen; await a.page.getByTestId("helped-bar").waitFor({ timeout: 15000 }); await a.page.waitForFunction((l) => document.querySelector('[data-testid="helped-bar"]').innerText.includes(l), lang === "fr" ? "est en pause" : "is paused", { timeout: 15000 }); await a.page.goto(BASE + "/help-sessions", { waitUntil: "load" });
        const loaded = b.page.waitForResponse((x) => /\/api\/dashboard\/student/.test(x.url()) && x.status() === 200, { timeout: 45000 }); await b.page.unroute("**/api/help/sessions/*/screen"); await loaded; await goesOn("the picture is back");

        // A page too large to show.
        await b.page.evaluate(() => { const p = document.createElement("p"); p.id = "qx-large"; p.hidden = true; const n = new Uint32Array(16000); let x = ""; for (let i = 0; i < 40; i++) { crypto.getRandomValues(n); x += Array.from(n, (v) => v.toString(36)).join(""); } p.textContent = x; document.body.append(p); });
        await paused("too large", "a page too large"); await b.page.screenshot({ path: path.join(SHOTS, `help-too-large-${dev2}.png`) }); await b.page.evaluate(() => document.getElementById("qx-large").remove()); await goesOn("a page that fits");

        // A hostile helper's picture: every way to make the watcher's browser fetch something. (Blocked in their own tab: they don't draw it.)
        const node = (id, tagName, attributes = {}, childNodes = []) => ({ type: 2, id, tagName, attributes, childNodes }); const t0 = Date.now() + 2000;
        const page = { type: 0, id: 1, childNodes: [node(2, "html", {}, [
          node(3, "head", {}, [node(4, "base", { href: `${evil}/base/` }), node(5, "link", { rel: "stylesheet", href: `${evil}/link.css` }), node(6, "link", { rel: "preconnect", href: evil }), node(7, "link", { rel: "icon", href: `${evil}/icon` }), node(8, "meta", { "http-equiv": "refresh", content: `0;url=${evil}/refresh` }),
            node(9, "style", {}, [{ type: 3, id: 10, textContent: `@import "${evil}/import.css"; @font-face{font-family:q;src:url(${evil}/font)} body{background:url('${evil}/bg');font-family:q} li{list-style-image:url(${evil}/li)}`, isStyle: true }]), node(11, "link", { _cssText: `div{background-image:url("${evil}/csstext")}` })]),
          node(12, "body", { style: `border-image:url(${evil}/style)` }, [node(13, "img", { src: `${evil}/img` }), node(14, "img", { srcset: `${evil}/srcset 1x, ${evil}/srcset2 2x` }), node(15, "picture", {}, [node(16, "source", { srcset: `${evil}/source` }), node(17, "img", { src: `${evil.slice(6)}/noscheme` })]), node(18, "video", { src: `${evil}/video`, poster: `${evil}/poster`, preload: "auto", autoplay: "" }), node(19, "iframe", { src: `${evil}/frame`, rr_src: `${evil}/rrframe` }), node(20, "input", { type: "image", src: `${evil}/input` }),
            node(21, "svg", { isSVG: true }, [{ ...node(22, "image", { href: `${evil}/svg`, "xlink:href": `${evil}/xlink` }), isSVG: true }]), node(23, "table", { background: `${evil}/table` }), node(24, "object", { data: `${evil}/object` }), node(25, "embed", { src: `${evil}/embed` }), node(26, "div", {}, [{ type: 3, id: 27, textContent: "QX_HOSTILE" }]), node(28, "ul", {}, [node(29, "li", {}, [])]), node(30, "img", { rr_dataURL: `${evil}/dataurl` }), node(31, "audio", { src: `${evil}/audio`, preload: "auto" })])])] };
        const send = async (events) => { sql(`insert into help_frames (session_id, body, full_view) select id, '${gzipSync(JSON.stringify(events)).toString("base64")}', true from help_sessions where status='active'`); await a.page.waitForTimeout(2500); };
        await b.page.route("**/api/help/sessions/*/screen", (x) => (x.request().postData()?.includes('"body"') ? x.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "active", watching: true, picture: true, grants: [] }) }) : x.fallback()));
        // The one who watches has this tab in front of them: Chromium draws nothing (no animation frames) in a tab behind another.
        await a.page.bringToFront();
        await send([{ type: 4, timestamp: t0, data: { href: evil, width: 800, height: 600 } }, { type: 2, timestamp: t0 + 1, data: { node: page, initialOffset: { left: 0, top: 0 } } }]);
        await a.page.waitForFunction(() => /QX_HOSTILE/.test(document.querySelector('[data-testid="live-screen"] iframe')?.contentDocument?.body?.textContent ?? ""), null, { timeout: 30000, polling: 250 });
        await send([{ type: 3, timestamp: t0 + 2, data: { source: 0, texts: [], removes: [], attributes: [{ id: 13, attributes: { src: `${evil}/later`, style: { "background-image": [`url(${evil}/laterstyle)`, ""] } } }], adds: [{ parentId: 26, nextId: null, node: node(40, "img", { src: `${evil}/added` }) }] } }, { type: 3, timestamp: t0 + 3, data: { source: 8, id: 9, adds: [{ rule: `p{background:url(${evil}/rule)}`, index: 0 }, { rule: `ul{background:url(${evil}/rule2)}`, index: 0 }] } }, { type: 3, timestamp: t0 + 4, data: { source: 13, id: 26, set: { property: "background-image", value: `url(${evil}/decl)` }, index: [0] } }, { type: 3, timestamp: t0 + 5, data: { source: 10, family: "z", fontSource: `url(${evil}/fontevent)`, buffer: false } }]);
        expect(!hits.length, `${tag}: the watcher's browser fetched ${[...new Set(hits)].join(" ")}`);
        // The second lock on its own: even an address put straight into the picture isn't fetched.
        await a.page.evaluate((e) => { const d = document.querySelector('[data-testid="live-screen"] iframe').contentDocument; const i = d.createElement("img"); i.src = `${e}/direct`; d.body.append(i); d.body.style.backgroundImage = `url(${e}/directcss)`; }, evil); await a.page.waitForTimeout(800);
        expect(!hits.length, `${tag}: the frame itself lets ${hits.join(" ")} through`);
        // The count works: the same picture on the page around the frame is seen.
        await a.page.evaluate((e) => { new Image().src = `${e}/control`; }, evil); await a.page.waitForTimeout(800); expect(hits.includes("/control"), "the test doesn't see outside requests"); hits.length = 0;

        sql("insert into help_actions (session_id, method, path, area, status) select id, 'DELETE', '/assignments/x', 'learning', 500 from help_sessions where status='active'"); await a.page.waitForFunction((l) => document.body.innerText.includes(l), lang === "fr" ? "Échec." : "Failed.", { timeout: 15000 }).catch(() => { throw new Error(`${tag}: the failed change isn't marked`); });
        const raw = [...(await a.page.locator("body").innerText()).matchAll(/helpSessions\.[a-z.]+/gi)]; expect(!raw.length, `raw keys: ${raw}`);
        await a.c.close(); await b.c.close();
      }
    } finally { sql("delete from help_sessions"); }
  });

  await jcheck("help sessions: with View as the page can only be looked at; the school's activity log and the dashboards name the helper and the account", async () => {
    sql("delete from help_sessions; delete from help_settings"); for (const w of ["sA1", "adminA", "own"]) await activate(w, "sA");
    // As an admin does it: Users, the student's menu, View as.
    const a = await open("adminA", null, { dev: "Desktop" }); await a.c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("sA1")); await a.page.goto(BASE + "/dashboard/admin/users", { waitUntil: "load" }); await a.page.getByRole("tab", { name: /students/i }).click();
    const row = a.page.locator("tr", { hasText: "sa1@x.test" }).first(); await row.waitFor({ timeout: 20000 }).catch(async () => { await shot(a.page, "help-viewas-users"); throw new Error("no row for the student: " + (await a.page.locator("main").last().innerText()).slice(-500)); }); await row.getByRole("button").last().click(); await a.page.getByRole("menuitem", { name: /^view as$/i }).click();
    const answer = a.page.waitForResponse((r) => /\/admin\/impersonate\//.test(r.url())); await a.page.getByRole("alertdialog").getByRole("button", { name: /view as/i }).click(); const got = await (await answer).json(); expect(got.session?.access_token && !got.emailOtp, `the answer: ${Object.keys(got)}`);
    await a.page.waitForURL(/\/dashboard\/student/, { timeout: 20000 }); await settle(a.page, 800);
    await a.page.goto(BASE + "/help-sessions", { waitUntil: "load" }); await a.page.getByTestId("help-view-as").waitFor({ timeout: 15000 }); expect(!(await a.page.getByTestId("help-start").count()) && !(await a.page.getByTestId("help-send").count()), "a request can be written in the student's name");
    for (const width of [1280, 320]) { await a.page.setViewportSize({ width, height: 700 }); await settle(a.page, 400); await auditPage(a.page, a.c, `help sessions through View as (${width})`, { phone: width < 700 }); await a.page.screenshot({ path: path.join(SHOTS, `help-view-as-${width}.png`), fullPage: true }); }
    await a.c.close();
    const id = sql(`insert into help_sessions (school_id, helper_id, helped_id, helper_name, helped_name, helper_role, helped_role, topic, status, kind, expires_at) values ('${u("sA")}', '${u("adminA")}', '${u("own")}', 'QX_Helper Hale', 'QX_Owner Ann', 'admin', 'admin', 'x', 'ended', 'request', now()) returning id`).trim().split("\n")[0];
    sql(`insert into platform_audit_log (action, performed_by, school_id, metadata) values ('course_deleted', '${u("own")}', '${u("sA")}', jsonb_build_object('help_session', '${id}'))`);
    for (const [where, dev, lang] of [["/dashboard/admin/audit-log", "iPhone SE", "fr"], ["/dashboard/admin/audit-log", "Desktop", "en"], ["/dashboard/admin", "iPhone SE", "en"], ["/dashboard/admin/analytics", "Desktop", "pt"]]) {
      const o = await open("adminA", where, { dev, lang }); await o.page.waitForFunction(() => /QX_Helper Hale/.test(document.body.innerText) && /QX_Owner Ann/.test(document.body.innerText), null, { timeout: 15000 }).catch(async () => { await shot(o.page, "help-audit-names"); throw new Error(`${where} (${dev}, ${lang}) doesn't name both`); });
      await auditPage(o.page, o.c, `${where} with a help session (${dev}, ${lang})`, { phone: isPhone(dev) }); await o.page.screenshot({ path: path.join(SHOTS, `help-audit-${lang}-${dev}.png`) }); await o.c.close();
    }
    sql("delete from help_sessions");
  });

  await jcheck("help sessions: the school's rules, an offer from one admin to another, and declining (phone, every language)", async () => {
    sql("delete from help_sessions; delete from help_settings"); await activate("adminA", "sA"); await activate("own", "sA");
    for (const [dev, lang] of [["iPhone SE", "en"], ["iPhone SE", "fr"], ["iPhone SE", "sw"], ["iPhone SE", "pt"], ["iPhone SE", "es"]]) {
      const { c, page, failed } = await open("adminA", "/help-sessions", { dev, lang });
      await page.getByTestId("help-rules").waitFor({ timeout: 15000 }); await settle(page, 500);
      await auditPage(page, c, `help rules (${dev}, ${lang})`, { phone: true });
      const out = await outOfBox(page); expect(!out.length, `${lang}: out of its box: ${out.join(" | ")}`);
      const text = await page.locator("main").last().innerText(); expect(!/\{\{|helpSessions\./.test(text), `${lang}: raw text`);
      await page.screenshot({ path: path.join(SHOTS, `help-rules-${lang}.png`), fullPage: true });
      expect(!failed.length, `${lang}: ${failed.join(", ")}`); await c.close();
    }
    const { c, page } = await open("adminA", "/help-sessions", { dev: "iPhone 13" });
    await page.getByTestId("help-area-records").scrollIntoViewIfNeeded(); await tap(page.getByTestId("help-area-records"), "Grades"); await tap(page.getByRole("option", { name: "Never" }), "Never");
    await until(page, "select areas->>'records' from help_settings", "closed", "records closed");
    await tap(page.getByTestId("help-area-money"), "Payments"); expect((await page.getByRole("option").count()) === 2, "payments can be opened without asking"); await page.keyboard.press("Escape");
    await tap(page.getByTestId("help-kind-offer"), "Offer"); await tap(page.getByTestId(`help-person-${u("own")}`), "Second admin"); await tap(page.getByTestId("help-send"), "Send offer");
    await until(page, "select kind || ' ' || status from help_sessions", "offer pending", "offered");
    const b = await open("own", "/help-sessions", { dev: "iPhone SE", lang: "pt" }); await tap(b.page.getByTestId("help-decline"), "Decline");
    await until(b.page, "select status || ' ' || ended_reason from help_sessions", "ended declined", "declined"); await b.c.close();
    await c.close(); sql("delete from help_sessions; delete from help_settings");
  });

  await jcheck("disputed card payments: the reason, suspending the student, what they see, and letting them back in (phone, every language)", async () => {
    const dispute = (ref, extra = {}) => { const d = { kind: "tuition", student: u("sA1"), name: "Sam QX_A_One", reason: "fraudulent", status: "needs_response", taken: true, closed: false, ...extra };
      sql(`insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, student_id, person_name, amount_cents, currency, reason, status, money_taken, respond_by, opened_at, closed_at) values ('${u("sA")}', '${ref}', 'pi_${ref}', '${d.kind}', ${d.student ? `'${d.student}'` : "null"}, '${d.name}', 1234500, 'usd', '${d.reason}', '${d.status}', ${d.taken}, now() + interval '7 days', now(), ${d.closed ? "now()" : "null"})`); };
    try {
      await activate("adminA", "sA");
      dispute("dp_1QxLongStripeReference0001AbCdEfGh"); dispute("dp_2", { reason: "credit_not_processed", status: "won", taken: false, closed: true });
      dispute("dp_3", { kind: "donation", student: null, name: "A Donor With A Remarkably Long Family Name-Hyphenated", reason: "general", status: "warning_needs_response", taken: false });
      for (const [dev, lang] of [["iPhone SE", "en"], ["iPhone SE", "fr"], ["iPhone SE", "sw"], ["iPhone SE", "pt"], ["iPhone SE", "es"], ["Desktop", "en"]]) {
        const { c, page, failed } = await open("adminA", "/dashboard/admin/accounting?tab=disputes", { dev, lang });
        await page.getByTestId("dispute").first().waitFor({ timeout: 15000 }).catch(async () => { await shot(page, "disputes-none"); throw new Error(`${lang}: no disputes: ${failed.join(", ")}`); }); await settle(page, 500);
        expect((await page.getByTestId("dispute").count()) === 3 && (await page.getByTestId("dispute-suspend").count()) === 1, `${lang}: three disputes, one to suspend`);
        const text = await page.getByTestId("disputes").innerText();
        expect(!/\{\{|disputes\.|fraudulent|needs_response|credit_not/.test(text), `${lang}: raw text: ${text.slice(0, 400)}`);
        await auditPage(page, c, `disputes (${dev}, ${lang})`, { phone: isPhone(dev) });
        const out = await outOfBox(page); expect(!out.length, `${lang}: out of its box: ${out.join(" | ")}`);
        await page.screenshot({ path: path.join(SHOTS, `disputes-${dev === "Desktop" ? "desktop" : lang}.png`), fullPage: true });
        await tap(page.getByTestId("dispute-suspend"), "Suspend"); await page.getByTestId("dispute-suspend-confirm").waitFor(); await settle(page, 400);
        await auditPage(page, c, `suspend dialog (${dev}, ${lang})`, { phone: isPhone(dev) });
        expect(!failed.length, `${lang}: ${failed.join(", ")}`);
        await c.close();
      }
      const a = await open("adminA", "/dashboard/admin/accounting?tab=disputes");
      await tap(a.page.getByTestId("dispute-suspend"), "Suspend");
      await a.page.locator("#suspend-note").fill("QX_A_ private note");
      await tap(a.page.getByTestId("dispute-suspend-confirm"), "Confirm");
      await a.page.getByTestId("dispute-lift").first().waitFor({ timeout: 10000 });
      expect(sql(`select note from school_member_suspensions where user_id='${u("sA1")}' and school_id='${u("sA")}'`).trim() === "QX_A_ private note", "the note is kept");
      // The student, whose only school this is: out, told why in their language, not the school's private note.
      for (const [lang, says] of [["en", /Your access to this school has been suspended/], ["fr", /Votre accès à cette école a été suspendu/]]) {
        const s = await open(null, null, { lang }); await signInScript(s.c, "sA1"); const page = await newPage(s.c);
        await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
        await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 20000 }).catch(() => {}); await settle(page, 800);
        const text = await page.locator("body").innerText();
        expect(says.test(text) && !/private note/.test(text), `${lang}: ${await page.evaluate(() => location.pathname)}: ${text.slice(0, 300)}`);
        s.c.__problems.length = 0; await s.c.close();
      }
      // With a second school: moved there and told, not signed out.
      sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sA1")}', '${u("sB")}', 'student') on conflict do nothing`);
      const m = await open("sA1", "/dashboard/student"); await settle(m.page, 2500);
      expect((await m.page.evaluate(() => location.pathname)).startsWith("/dashboard/student") && sql(`select school_id from profiles where id='${u("sA1")}'`).trim() === u("sB"), "not moved to the other school: " + (await m.page.evaluate(() => location.pathname)));
      m.c.__problems.length = 0; await m.c.close();
      // Users shows it, and lets them back in.
      await a.page.goto(BASE + "/dashboard/admin/users?tab=students", { waitUntil: "load" });
      const badge = a.page.locator('[data-testid="suspended-here"]:visible'); await badge.first().waitFor({ timeout: 15000 }).catch(async () => { await shot(a.page, "disputes-users"); throw new Error("Users doesn't mark the suspended student: " + a.failed.join(", ")); });
      expect((await badge.count()) === 1, "one person is marked"); await auditPage(a.page, a.c, "users with a suspended student", { phone: true });
      await tap(a.page.locator("li", { has: badge }).locator('button[aria-haspopup="menu"]').last(), "row menu"); await tap(a.page.getByTestId("row-lift-suspension"), "Lift");
      await badge.first().waitFor({ state: "detached", timeout: 10000 });
      expect(sql(`select count(*) from school_member_suspensions`).trim() === "0", "lifted");
      await a.c.close();
    } finally {
      sql(`delete from school_member_suspensions; delete from payment_disputes; delete from school_memberships where user_id='${u("sA1")}' and school_id='${u("sB")}'; update profiles set school_id='${u("sA")}', role='student' where id='${u("sA1")}'`);
    }
  });

  await jcheck("admission payments: refunds to send, the pages in every language, and who may not", async () => {
    await stripeOn();
    try {
      await activate("own", "sA");
      admissionWorld();
      await setRules({ applicantWhen: "application" });
      const z = await guestApplies(), k = await guestApplies(), open3 = await guestApplies();
      const got = await ctx.call("POST", `/applications/${z.id}/admission-payment/received`, "own", { method: "zelle", reference: "QX_A_Z1" });
      expect(got.status === 200, JSON.stringify(got.json));
      const co = await ctx.call("POST", "/guest-applications/admission-payment/checkout", null, { token: k.statusToken });
      expect((await paid(ctx.base, [...stripe.sessions.values()].find((s) => s.url === co.json.url))) === 200, "paid by card");
      stripe.refuseRefunds = true;
      for (const x of [z, k]) await ctx.call("PATCH", `/applications/${x.id}/status`, "own", { status: "rejected" });
      stripe.refuseRefunds = false;
      for (const [dev, lang] of [["iPhone SE", "fr"], ["iPhone SE", "sw"], ["iPhone SE", "pt"], ["iPhone SE", "es"], ["Desktop", "en"]]) {
        const { c, page, failed } = await open("own", "/dashboard/admin/admissions", { dev, lang });
        await page.getByTestId("refunds-owed").waitFor({ timeout: 15000 });
        expect((await page.getByTestId("refund-owed").count()) === 2, "both are listed");
        await auditPage(page, c, `refunds to send (${dev}, ${lang})`, { phone: isPhone(dev) });
        let out = await outOfBox(page);
        expect(!out.length, `refunds (${lang}): out of its box: ${out.join(" | ")}`);
        await page.screenshot({ path: path.join(SHOTS, `admission-refunds-${lang}.png`), fullPage: true });
        await page.goto(`${BASE}/dashboard/admin/admissions?review=${open3.id}`, { waitUntil: "load" });
        await page.getByTestId("admission-payment-admin").waitFor({ timeout: 15000 });
        await settle(page, 600);
        await auditPage(page, c, `application payment (${dev}, ${lang})`, { phone: isPhone(dev) });
        out = await outOfBox(page);
        expect(!out.length, `application (${lang}): out of its box: ${out.join(" | ")}`);
        await page.goto(`${BASE}/dashboard/admin/tuition#admission-payments`, { waitUntil: "load" });
        await page.getByTestId("admission-payment-settings").waitFor({ timeout: 15000 });
        await settle(page, 700);
        await auditPage(page, c, `payment settings (${dev}, ${lang})`, { phone: isPhone(dev) });
        out = await outOfBox(page);
        expect(!out.length, `settings (${lang}): out of its box: ${out.join(" | ")}`);
        await page.getByTestId("admission-payment-settings").screenshot({ path: path.join(SHOTS, `admission-settings-${lang}.png`) });
        expect(failed.length === 0, `${dev} ${lang}: ${failed.join(", ")}`);
        await c.close();
        const st = await statusPage(open3, dev, lang);
        await auditPage(st.page, st.c, `status page with a payment (${dev}, ${lang})`, { phone: isPhone(dev) });
        await st.c.close();
      }
      // Approving an unpaid one asks first; the refunds are settled one by one.
      const adm = await open("own", `/dashboard/admin/admissions?review=${open3.id}`, { dev: "iPhone 13" });
      await tap(adm.page.getByRole("dialog").getByRole("button", { name: /approve application/i }), "Approve");
      await adm.page.getByTestId("payment-ask").waitFor({ timeout: 10000 });
      await settle(adm.page, 300);
      await tap(adm.page.getByTestId("payment-ask").getByRole("button").last(), "Approve without it");
      await until(adm.page, `select a.status || '/' || p.status from student_applications a join admission_payments p on p.application_id = a.id where a.id = '${open3.id}'`, "approved/waived", "approved without it");
      await adm.page.goto(BASE + "/dashboard/admin/admissions", { waitUntil: "load" });
      await tap(adm.page.getByTestId("refund-retry"), "Try the card again");
      await until(adm.page, payStatus(k.id), "refunded", "the card refund");
      await adm.page.waitForFunction(() => document.querySelectorAll("[data-testid=refund-owed]").length === 1, null, { timeout: 10000 });
      await tap(adm.page.getByTestId("refund-sent"), "I sent it back");
      await tap(adm.page.getByTestId("refund-sent-confirm"), "Mark as sent");
      await until(adm.page, payStatus(z.id), "refunded", "sent back");
      await adm.page.getByTestId("refunds-owed").waitFor({ state: "detached", timeout: 10000 });
      await adm.c.close();
      // An admin the owner hasn't allowed reads it, locked, on Tuition and on Giving.
      const plain = await open("adminA", "/dashboard/admin/tuition#admission-payments", { dev: "iPhone 13" });
      await plain.page.getByTestId("admission-payment-settings").waitFor({ timeout: 15000 });
      expect((await plain.page.getByTestId("admission-payment-settings").getByTestId("owner-only-note").count()) === 1 && (await plain.page.getByTestId("applicant-school-approval").isDisabled()), "another admin can edit it");
      await plain.page.goto(BASE + "/dashboard/admin/giving?tab=settings", { waitUntil: "load" });
      await plain.page.getByTestId("owner-only-note").waitFor({ timeout: 15000 });
      expect(await plain.page.locator("#min-school").isDisabled(), "another admin can change the smallest share");
      await auditPage(plain.page, plain.c, "giving settings, locked", { phone: true });
      await plain.c.close();
    } finally { stripe.refuseRefunds = false; stripeOff(); }
  });

  // ── Deep sweep of 2026-12-24: what people see ───────────────────────────────
  await jcheck("sweep: a calendar day is the same day in Los Angeles: a term's dates, an installment's due date on the student's page, the next class on the school page", async () => {
    await activate("own", "sA");
    sql(`update terms set start_date = '2027-01-15', end_date = '2027-06-15' where school_id = '${u("sA")}';
         update courses set is_live = true, class_date = '2027-03-15' where school_id = '${u("sA")}';
         insert into tuition_installments (payment_id, installment_number, amount_cents, due_date, status) values ('${u("tp_sA")}', 1, 5000, '2027-04-15', 'pending');`);
    const seen = async (who, p) => {
      const { c, page } = await open(who, p, { dev: "Desktop", tz: "America/Los_Angeles" });
      await settle(page, 1500);
      const text = await bodyText(page);
      await c.close();
      return text;
    };
    const terms = await seen("own", "/dashboard/admin/terms");
    expect(/Jan 15, 2027/.test(terms) && /Jun 15, 2027/.test(terms) && !/Jan 14|Jun 14/.test(terms), `the term saved as 15 Jan to 15 Jun reads: ${terms.match(/[^\n]*QX_A_term[^\n]*/)?.[0]}`);
    const mine = await seen("sA1", "/dashboard/student/tuition");
    expect(/Apr 15, 2027/.test(mine) && !/Apr 14/.test(mine), `the installment due on 15 April reads: ${mine.match(/[^\n]*Apr 1\d[^\n]*/g)?.join(" | ")}`);
    const site = await seen(null, "/alpha");
    const next = site.match(/Next class[^\n]*/)?.[0] ?? "";
    expect(/Mar 15/.test(next) && !/\d:\d\d/.test(next), `the class on 15 March (a day, no time) reads: "${next}"`);
  });

  await jcheck("sweep: an amount typed with a decimal comma is that amount (French donor: 12,50 is 12.50, never 1,250), and an unclear one is refused", async () => {
    sql(`insert into school_giving_settings (school_id, donations_enabled, donation_instructions) values ('${u("sA")}', true, 'QX_A_give at the office') on conflict (school_id) do update set donations_enabled = true, donation_instructions = 'QX_A_give at the office'`);
    const { c, page } = await open(null, "/alpha/donate", { dev: "iPhone 13", lang: "fr" });
    await page.locator("#donate-amount").waitFor({ timeout: 15000 });
    const label = async (typed) => { await page.locator("#donate-amount").fill(typed); return (await page.locator("form button[type=submit]").innerText()).replace(/[\u00a0\u202f]/g, " "); };
    for (const [typed, want] of [["12,50", "12,50 $"], ["12.50", "12,50 $"], ["1 250,50", "1 250,50 $"], ["1.250,50", "1 250,50 $"], ["1,250.50", "1 250,50 $"], ["1,250", "1 250,00 $"], ["7,5", "7,50 $"]]) {
      const got = await label(typed);
      expect(got.includes(want), `"${typed}" is offered as "${got}", not ${want}`);
    }
    for (const typed of ["1.250", "1,2,3", "12,5050", "1.2.3", "abc"]) {
      const got = await label(typed);
      expect(!/\d/.test(got), `the unclear amount "${typed}" is offered as "${got}"`);
    }
    // And it is what the school is promised.
    await page.locator("#donate-amount").fill("12,50");
    await page.locator("#donate-name").fill("Dora Donor");
    await page.locator("#donate-email").fill("dora@x.test");
    await tap(page.locator("form button[type=submit]"), "Donner");
    await page.getByTestId("donate-promised").waitFor({ timeout: 15000 });
    expect(sql(`select amount_cents from donations where donor_email = 'dora@x.test'`).trim() === "1250", `stored: ${sql(`select amount_cents from donations where donor_email = 'dora@x.test'`).trim()} cents`);
    await c.close();
  });

  await jcheck("sweep: one save, every list: the registration fee saved on Tuition shows at once under Payments to complete an admission; declining several paid applications at once lists their refunds; a refunds list that can't be read says so", async () => {
    await stripeOn();
    try {
      await activate("own", "sA");
      admissionWorld();
      const adm = await open("own", "/dashboard/admin/tuition", { dev: "Desktop" });
      const rules = adm.page.getByTestId("admission-rules-school");
      await rules.waitFor({ timeout: 15000 });
      expect(/\$200\.00/.test(await rules.innerText()), "the section doesn't start with the fee of 200");
      await adm.page.locator("#fees-reg-amount").fill("333");
      await tap(adm.page.getByTestId("registration-save"), "Save the fee");
      for (let i = 0; i < 40 && sql(`select amount_cents from registration_fees where school_id = '${u("sA")}' and program_id is null and course_id is null`).trim() !== "33300"; i++) await adm.page.waitForTimeout(150);
      await adm.page.waitForFunction(() => /\$333\.00/.test(document.querySelector('[data-testid="admission-rules-school"]')?.textContent ?? ""), null, { timeout: 6000 }).catch(() => {});
      expect(/\$333\.00/.test(await rules.innerText()), `after saving a fee of 333 the section below still says: ${(await rules.innerText()).split("\n").filter(Boolean).slice(1, 2).join(" ")}`);
      // Two paid applications, declined together from the list.
      await setRules({ applicantWhen: "application" });
      const a = await guestApplies(), b = await guestApplies();
      for (const x of [a, b]) expect((await ctx.call("POST", `/applications/${x.id}/admission-payment/received`, "own", { method: "zelle", reference: "QX_A_Z" })).status === 200, "marked as received");
      await adm.page.goto(BASE + "/dashboard/admin/admissions", { waitUntil: "load" });
      await settle(adm.page, 1200);
      expect((await adm.page.getByTestId("refunds-owed").count()) === 0, "refunds before anyone was declined");
      for (const x of [a, b]) await tap(adm.page.getByRole("checkbox", { name: new RegExp(x.name) }).first(), `select ${x.name}`);
      if (!(await adm.page.getByTestId("bulk-admissions-decline").isVisible().catch(() => false))) await tap(adm.page.getByTestId("bulk-more"), "more bulk actions");
      await tap(adm.page.getByTestId("bulk-admissions-decline").last(), "Decline (bulk)");
      if (await adm.page.getByTestId("bulk-type-confirm").count()) await adm.page.getByTestId("bulk-type-confirm").fill("2");
      await tap(adm.page.getByTestId("bulk-run"), "decline both");
      for (let i = 0; i < 60 && sql(`select count(*) from admission_payments where status = 'refund_owed'`).trim() !== "2"; i++) await adm.page.waitForTimeout(150);
      expect(sql(`select count(*) from admission_payments where status = 'refund_owed'`).trim() === "2", `declined together: ${sql(`select string_agg(status, ',') from admission_payments`).trim()}; ${await toasts(adm.page)}`);
      await tap(adm.page.getByTestId("bulk-close"), "Done");
      await adm.page.getByTestId("refunds-owed").waitFor({ timeout: 6000 }).catch(() => {});
      expect((await adm.page.getByTestId("refund-owed").count()) === 2, `after declining both, the page lists ${await adm.page.getByTestId("refund-owed").count()} refunds to send (2 are owed)`);
      await adm.c.close();
      // The list can't be read: never "nothing to send back".
      const c = await newContext("iPhone SE", { lang: "fr" });
      await signInScript(c, "own");
      const page = await newPage(c);
      let fail = true;
      await page.route("**/api/admissions/refunds", (r) => (fail ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' }) : r.fallback()));
      await page.goto(BASE + "/dashboard/admin/admissions", { waitUntil: "load" });
      await page.getByTestId("refunds-failed").waitFor({ timeout: 15000 }).catch(() => {});
      expect((await page.getByTestId("refunds-failed").count()) === 1, "with the refunds list failing, the page shows nothing at all about refunds");
      c.__problems.length = 0;
      await auditPage(page, c, "refunds unreadable (fr, 320px)", { phone: true });
      fail = false;
      await tap(page.getByTestId("refunds-failed").getByRole("button"), "Réessayer");
      await page.getByTestId("refunds-owed").waitFor({ timeout: 10000 });
      await c.close();
    } finally { stripeOff(); }
  });

  await jcheck("sweep: a status page that can't be reached says so and tries again (guest link and signed in); only a link the server refuses is called invalid", async () => {
    await activate("own", "sA");
    admissionWorld();
    const a = await guestApplies();
    for (const [dev, lang] of [["iPhone SE", "sw"], ["Desktop", "en"]]) {
      const c = await newContext(dev, { lang });
      const page = await newPage(c);
      let mode = 503;
      await page.route("**/api/guest-applications/status", (r) => (mode === 503 ? r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"down"}' }) : mode === 0 ? r.abort() : r.fallback()));
      await page.goto(`${BASE}/applications/status#${a.statusToken}`, { waitUntil: "load" });
      await settle(page, 1200);
      expect((await page.getByTestId("guest-status-unreachable").count()) === 1 && (await page.getByTestId("guest-status-invalid").count()) === 0, `${lang}: with the server failing, a good link reads: ${(await bodyText(page)).split("\n").filter((l) => l.trim()).slice(3, 5).join(" / ")}`);
      c.__problems.length = 0;
      await auditPage(page, c, `status unreachable (${dev}, ${lang})`, { phone: isPhone(dev) });
      mode = 0;
      await tap(page.getByTestId("guest-status-unreachable").getByRole("button"), "Try again");
      await settle(page, 800);
      expect((await page.getByTestId("guest-status-unreachable").count()) === 1, `${lang}: no connection is called an invalid link`);
      mode = 200;
      await tap(page.getByTestId("guest-status-unreachable").getByRole("button"), "Try again");
      await page.getByTestId("application-status").waitFor({ timeout: 15000 });
      c.__problems.length = 0;
      await c.close();
    }
    // A link the server doesn't know is invalid, as before.
    {
      const c = await newContext("iPhone 13");
      const page = await newPage(c);
      await page.goto(`${BASE}/applications/status#${"x".repeat(43)}`, { waitUntil: "load" });
      await page.getByTestId("guest-status-invalid").waitFor({ timeout: 15000 });
      c.__problems.length = 0;
      await c.close();
    }
    // Signed in.
    {
      const id = u("app_sA_1");
      const c = await newContext("iPhone 13");
      await signInScript(c, "sA1");
      const page = await newPage(c);
      let down = true;
      await page.route(`**/api/applications/${id}/summary`, (r) => (down ? r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"down"}' }) : r.fallback()));
      await page.goto(`${BASE}/applications/${id}`, { waitUntil: "load" });
      await settle(page, 1200);
      expect((await page.getByTestId("status-unreachable").count()) === 1, `signed in, with the server failing: ${(await bodyText(page)).split("\n").filter((l) => l.trim()).slice(2, 5).join(" / ")}`);
      down = false;
      await tap(page.getByTestId("status-unreachable").getByRole("button"), "Try again");
      await page.getByTestId("application-status").waitFor({ timeout: 15000 });
      c.__problems.length = 0;
      await c.close();
    }
  });

  await jcheck("sweep: changing the language in the middle of a form keeps it (applying: program, confirmed email, answers and step; donating: amount and name); leaving the page forgets it", async () => {
    await activate("own", "sA");
    admissionWorld();
    sql(`update school_giving_settings set donations_enabled = true, donation_instructions = 'QX_A_give at the office' where school_id = '${u("sA")}'`);
    const switchTo = async (page, lang) => { await page.locator(`select:has(option[value="${lang}"])`).first().selectOption(lang); await settle(page, 1200); };
    {
      const { c, page } = await open(null, "/alpha/apply", { dev: "Desktop", lang: "en" });
      await tap(page.getByRole("button", { name: /QX_A_program/ }).first(), "the program");
      await tap(page.getByTestId("apply-continue"), "Continue");
      await page.locator("#guest-first-name").fill("Ada");
      await page.locator("#guest-last-name").fill("Polyglot");
      await page.locator("#guest-email").fill("ada.poly@x.test");
      await tap(page.getByRole("button", { name: /email me a code/i }), "Email me a code");
      await page.locator("#guest-code").waitFor({ timeout: 10000 });
      // French, while the code box is open.
      await switchTo(page, "fr");
      expect((await page.locator("#guest-code").count()) === 1 && (await page.locator("#guest-first-name").inputValue().catch(() => "")) === "Ada", `after switching to French the form is back at: ${(await page.locator("h2").first().innerText().catch(() => "?"))}`);
      await page.locator("#guest-code").fill(mails("ada.poly@x.test").at(-1).subject.match(/\b\d{6}\b/)[0]);
      await tap(page.locator("#guest-code").locator("xpath=ancestor::*[.//button][1]").getByRole("button").first(), "Confirmer").catch(async () => { await page.keyboard.press("Enter"); });
      await page.getByTestId("guest-continue").waitFor({ timeout: 10000 });
      await tap(page.getByTestId("guest-continue"), "Continuer");
      await page.locator("textarea").first().fill("QX_A_my words");
      // Swahili, on the questions step: still there, still confirmed.
      await switchTo(page, "sw");
      expect((await page.locator("textarea").first().inputValue().catch(() => "")) === "QX_A_my words", "after switching to Swahili the message is gone");
      await tap(page.locator("main button, button").filter({ hasText: /kagua|pitia|hakiki/i }).first(), "Review").catch(async () => { await tap(page.locator("textarea").first().locator("xpath=following::button[2]"), "Review (second button)"); });
      await page.getByTestId("review-applicant").waitFor({ timeout: 10000 });
      const review = await bodyText(page);
      expect(/Ada Polyglot/.test(review) && /ada\.poly@x\.test/.test(review) && /QX_A_program/.test(review) && /QX_A_my words/.test(review), `the review after two language changes lacks what was filled in: ${review.replace(/\s+/g, " ").slice(200, 500)}`);
      await auditPage(page, c, "apply review after language changes (sw)", { phone: false });
      // Leaving and coming back starts an empty form (nothing waits for the next person).
      await page.goto(BASE + "/alpha", { waitUntil: "load" });
      await page.goto(BASE + "/alpha/apply", { waitUntil: "load" });
      await settle(page, 1000);
      expect((await page.locator('[data-testid="program-picker"] [aria-pressed="true"]').count()) === 0, "the form came back filled in after leaving the page");
      await c.close();
    }
    {
      const { c, page } = await open(null, "/alpha/donate", { dev: "iPhone 13", lang: "en" });
      await page.locator("#donate-amount").fill("40");
      await page.locator("#donate-name").fill("Dora Donor");
      await switchTo(page, "fr");
      expect((await page.locator("#donate-amount").inputValue()) === "40" && (await page.locator("#donate-name").inputValue()) === "Dora Donor", `after switching to French the donor's form holds "${await page.locator("#donate-amount").inputValue()}" / "${await page.locator("#donate-name").inputValue()}"`);
      // In-app navigation away and back: empty.
      await tap(page.getByRole("link", { name: /Alpha/ }).first(), "back to the school");
      await page.waitForFunction(() => location.pathname === "/alpha", null, { timeout: 10000 });
      await page.waitForTimeout(4500);
      await page.goBack();
      await page.locator("#donate-amount").waitFor({ timeout: 10000 });
      expect((await page.locator("#donate-name").inputValue()) === "", "the donor's name waits for the next person");
      await c.close();
    }
  });

  await jcheck("sweep: shared computer: the language one person chose doesn't decide the next person's, and a chat message they typed and never sent isn't in the next person's box", async () => {
    sql(`update auth.users set encrypted_password = '${crypto.createHash("sha256").update(PASSWORD).digest("hex")}'`);
    sql(`update profiles set locale = 'fr' where id = '${u("sA2")}'`);
    await activate("sA1", "sA"); await activate("sA2", "sA");
    const c = await env.browser.newContext({ ...env.DEVICES.Desktop, serviceWorkers: "block", reducedMotion: "reduce" });
    // Like newContext, without forcing a language on every page load: the first person chooses Swahili themselves.
    const helper = await newContext("Desktop");
    await helper.close();
    await c.addInitScript(() => { try { if (!sessionStorage.getItem("__once")) { sessionStorage.setItem("__once", "1"); localStorage.setItem("sq_locale", "sw"); } localStorage.setItem("sq_install_dismissed_until", String(Date.now() + 86400000)); for (const x of ["student"]) localStorage.setItem("tour_done_" + x, "true"); } catch { /* blocked */ } });
    await c.addInitScript(([a, b]) => { try { localStorage.setItem("sq_lang_chosen_" + a, "1"); localStorage.setItem("sq_lang_chosen_" + b, "1"); } catch { /* blocked */ } }, [u("sA1"), u("sA2")]);
    await env.wire(c);
    const page = await newPage(c);
    const signIn = async (who) => {
      await page.locator('input[type="email"]').last().fill(`${who}@x.test`);
      await page.locator('input[type="password"]').fill(PASSWORD);
      await page.locator('button[type="submit"]').last().click();
      await page.waitForFunction(() => !location.pathname.startsWith("/auth"), null, { timeout: 20000 });
      await settle(page, 1200);
    };
    await page.goto(BASE + "/auth/login", { waitUntil: "load" });
    await signIn("sA1");
    // Sam writes in General and doesn't send.
    await page.goto(BASE + "/chat", { waitUntil: "load" });
    await settle(page, 1200);
    await tap(page.getByText("General", { exact: true }).first(), "General");
    await page.locator("textarea").last().fill("QX_A_private unsent words");
    await page.waitForTimeout(400);
    // Signs out with the menu (no page reload), and Sue signs in on the same tab.
    await page.evaluate(() => history.pushState({}, "", "/profile")); await page.evaluate(() => dispatchEvent(new PopStateEvent("popstate")));
    await settle(page, 1000);
    await tap(page.locator("button").filter({ hasText: /^(ondoka|toka|sign out)/i }).last(), "Sign Out (sw)");
    await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
    await page.waitForTimeout(500);
    expect((await page.evaluate(() => localStorage.getItem("sq_locale"))) === null, "the language Sam chose is still this browser's own choice after Sam signed out");
    await signIn("sA2");
    await page.waitForFunction(() => document.documentElement.lang.startsWith("fr"), null, { timeout: 8000 }).catch(() => {});
    expect((await page.evaluate(() => document.documentElement.lang)).startsWith("fr"), `Sue's account is in French; after Sam (Swahili) she gets "${await page.evaluate(() => document.documentElement.lang)}"`);
    await page.evaluate(() => history.pushState({}, "", "/chat")); await page.evaluate(() => dispatchEvent(new PopStateEvent("popstate")));
    await settle(page, 1200);
    await tap(page.getByText("General", { exact: true }).first(), "General");
    await page.locator("textarea").last().waitFor({ timeout: 10000 });
    expect((await page.locator("textarea").last().inputValue()) === "", `Sue's message box in General holds Sam's unsent words: "${await page.locator("textarea").last().inputValue()}"`);
    c.__problems.length = 0;
    await c.close();
  });

  await jcheck("sweep: the live class page speaks the reader's language (French, Swahili) when no class is running", async () => {
    await activate("sA1", "sA");
    sql(`update video_sessions set is_active = false, ended_at = now() where course_id = '${u("cA2")}'`);
    for (const lang of ["fr", "sw"]) {
      const { c, page } = await open("sA1", `/dashboard/student/courses/${u("cA2")}/video`, { dev: "iPhone SE", lang });
      await page.getByTestId("no-live-class").waitFor({ timeout: 15000 }).catch(() => {});
      const text = await bodyText(page);
      expect(!/Live Video Session|There is no live class/.test(text), `${lang}: the page reads "${text.replace(/\s+/g, " ").slice(0, 120)}"`);
      await auditPage(page, c, `live class page (${lang})`, { phone: true });
      await c.close();
    }
  });

  await jcheck("sweep: large text on the new pages (150% and 125% on a 320px phone, French and Swahili): donating, sponsoring, the status page with a payment, Giving, Tuition, Admissions with refunds, Branding, Programs, Accounting, Users: nothing runs off the screen", async () => {
    await stripeOn();
    try {
      await activate("own", "sA");
      admissionWorld();
      sql(`update school_giving_settings set donations_enabled = true, donation_instructions = 'QX_A_give at the office', donation_amounts = '{2500,5000,10000,25000}' where school_id = '${u("sA")}'`);
      await setRules({ applicantWhen: "application", registrationRefundable: false, sponsorWhen: "approval", sponsorTuition: true });
      const a = await guestApplies(), z = await guestApplies(), sp = await guestApplies(true);
      await ctx.call("POST", `/applications/${z.id}/admission-payment/received`, "own", { method: "zelle", reference: "QX_A_Z1" });
      await ctx.call("PATCH", `/applications/${z.id}/status`, "own", { status: "rejected" });
      await ctx.call("POST", `/schools/${u("sA")}/donations`, null, { name: "Dora Donor-Withaverylongsurname", email: "dora@x.test", amountCents: 123456, method: "other", locale: "fr" }, { "X-Forwarded-For": "10.98.0.1" });
      const issues = [];
      const look = async (page, label, pct) => {
        await page.addStyleTag({ content: `html { font-size: ${pct}% !important; }` });
        await settle(page, 500);
        const m = await measure(page);
        const bad = [...(m.overflow > 2 ? [`sideways scroll ${m.overflow}px`] : []), ...m.off.map((x) => "off the screen: " + x)];
        const text = await bodyText(page);
        const junk = [...new Set(text.match(/\b(undefined|NaN|Invalid Date|\[object Object\])\b/g) ?? []), ...new Set(text.match(env.RAW_KEY) ?? [])];
        if (junk.length) bad.push("on screen: " + junk.join(", "));
        await page.screenshot({ path: path.join(SHOTS, `big-${label.replace(/\W+/g, "-").slice(0, 60)}.png`), fullPage: true }).catch(() => {});
        if (bad.length) issues.push(`${label}: ${bad.join(" | ")}`);
      };
      for (const [lang, pct] of [["fr", 150], ["sw", 150], ["fr", 125]]) {
        const pub = await newContext("iPhone SE", { lang });
        const page = await newPage(pub);
        for (const p of ["/alpha/donate", "/alpha/apply?sponsor=1", `/applications/status#${a.statusToken}`, `/applications/status#${sp.statusToken}`, `/applications/status#${z.statusToken}`]) {
          await page.goto("about:blank");
          await page.goto(BASE + p, { waitUntil: "load" });
          await settle(page, 900);
          await look(page, `${lang} ${pct}% ${p.split("#")[0]}${p.includes(sp.statusToken) ? " (sponsor)" : p.includes(z.statusToken) ? " (declined)" : ""}`, pct);
        }
        pub.__problems.length = 0;
        await pub.close();
        const { c, page: adm } = await open("own", "/dashboard/admin/giving", { dev: "iPhone SE", lang });
        for (const p of ["/dashboard/admin/giving", "/dashboard/admin/giving?tab=donations", "/dashboard/admin/giving?tab=settings", "/dashboard/admin/tuition", "/dashboard/admin/admissions", `/dashboard/admin/admissions?review=${a.id}`, "/dashboard/admin/branding", "/dashboard/admin/programs", "/dashboard/admin", "/dashboard/admin/courses", "/dashboard/admin/terms", "/dashboard/admin/admissions/settings", "/dashboard/admin/settings", "/dashboard/admin/accounting", "/dashboard/admin/accounting?tab=expenses", "/dashboard/admin/accounting?tab=students", "/dashboard/admin/accounting?tab=settings", "/dashboard/admin/users", "/dashboard/admin/users?tab=invitations"]) {
          await adm.goto(BASE + p, { waitUntil: "load" });
          await settle(adm, 1200);
          await look(adm, `${lang} ${pct}% ${p.replace(a.id, "ID")}`, pct);
        }
        c.__problems.length = 0;
        await c.close();
      }
      expect(issues.length === 0, issues.join("\n     "));
    } finally { stripeOff(); }
  });


  await jcheck("sweep: back from the payment page is announced once: reloading the tuition page doesn't say Payment received again; the home page isn't blank while a custom domain lookup hangs", async () => {
    await activate("sA1", "sA");
    const { c, page } = await open("sA1", "/dashboard/student/tuition?checkout=success", { dev: "iPhone 13" });
    await page.waitForFunction(() => !location.search.includes("checkout"), null, { timeout: 5000 }).catch(() => {});
    expect(!(await page.evaluate(() => location.search)).includes("checkout"), `the address still says ${await page.evaluate(() => location.href)} after the page announced it; ${(await bodyText(page)).replace(/\s+/g, " ").slice(0, 200)}`);
    await page.reload({ waitUntil: "load" });
    await settle(page, 2500);
    expect(!/payment received/i.test(await toasts(page)), "reloading the tuition page announces a payment again");
    c.__problems.length = 0;
    await c.close();
    // A visitor on an address the app doesn't know as its own: the lookup never answers.
    const v = await newContext("iPhone 13");
    const home = await newPage(v);
    await home.route("**/api/schools/by-domain/**", () => { /* never answered */ });
    await home.goto(BASE + "/", { waitUntil: "load" });
    await home.waitForFunction(() => (document.body.innerText || "").trim().length > 40, null, { timeout: 12000 }).catch(() => {});
    expect(((await bodyText(home)) || "").trim().length > 40, "12 seconds on, the home page is still blank while the custom domain lookup hangs");
    v.__problems.length = 0;
    await v.close();
  });

  await jcheck("sweep: a lookup that fails says so with Try again, never an empty form or list: My profile, notification settings, a program's price, the application questions (admin and applicant), the teacher's and admin's home, messages", async () => {
    for (const [who, school] of [["own", "sA"], ["tA", "sA"], ["pA", "sA"]]) await activate(who, school);
    await ctx.call("PUT", "/users/me/notification-prefs", "tA", { email: false, chat: false });
    const nameOf = () => sql(`select first_name || '|' || coalesce(last_name, '') from profiles where id = '${u("tA")}'`).trim();
    const prefs = () => sql(`select coalesce(notification_prefs::text, '') from profiles where id = '${u("tA")}'`).trim();
    const before = [nameOf(), prefs()];
    const issues = [];
    const look = async (who, label, p, blocked, steps) => {
      const { c, page } = await open(who, null, { dev: "Desktop" });
      let down = true;
      await page.route((x) => blocked.test(x.pathname), (r) => (down && r.request().method() === "GET" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"QX500"}' }) : r.fallback()));
      try {
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page, 1500);
        page.setDefaultTimeout(9000);
        if (steps) await steps(page).catch((e) => issues.push(`${label}: ${e.message.split("\n").slice(0, 3).join(" ")}`));
        const said = page.locator("[data-testid=load-failed]:visible, [data-testid=form-failed]:visible");
        await said.first().waitFor({ timeout: 9000 }).catch(() => {});
        if (!(await said.count())) issues.push(`${label}: nothing says it didn't load: "${((await page.evaluate(() => (document.querySelector("[role=dialog]") ?? document.querySelector("main") ?? document.body).innerText)) || "").replace(/\s+/g, " ").slice(0, 160)}"`);
        else {
          down = false;
          await said.first().getByRole("button").click();
          await said.first().waitFor({ state: "detached", timeout: 9000 }).catch(() => {});
          if (await said.count()) issues.push(`${label}: Try again doesn't load it`);
        }
      } finally { c.__problems.length = 0; await c.close(); }
    };
    await look("tA", "My profile", "/profile", /^\/api\/users\/[0-9a-f-]{36}$/);
    await look("tA", "notification settings", "/settings/notifications", /notification-prefs/);
    await look("tA", "the teacher's home", "/dashboard/teacher", /\/courses\/my$/);
    await look("pA", "a parent's home", "/dashboard/parent", /my-children/);
    await look("pA", "messages", "/messages", /messages\/inbox/);
    await look("own", "the admin's home", "/dashboard/admin", /dashboard\/admin\/stats/);
    await look("own", "the application questions in Settings", "/dashboard/admin/settings?tab=application", /application-form/, async (page) => { await page.getByRole("tab", { name: /application form/i }).click(); });
    await look("own", "a program's price", "/dashboard/admin/programs", /\/tuition-plans$/, async (page) => { await page.getByRole("button", { name: /edit price/i }).first().click(); });
    await look("own", "the payment instructions", "/dashboard/admin/accounting?tab=settings", /accounting\/payment-instructions$/);
    await look("own", "a new course's price", "/dashboard/admin/courses", /tuition\/pricing$/, async (page) => {
      await page.locator("main").getByRole("button", { name: /course/i }).first().click();
      await page.getByTestId("course-kind-standalone").click();
    });
    admissionWorld();
    await look("orphan", "the applicant's questions", "/alpha/apply", /application-form/, async (page) => {
      await page.getByRole("button", { name: /QX_A_program/ }).first().click();
      await page.getByTestId("apply-continue").click();
    });
    if (nameOf() !== before[0] || prefs() !== before[1]) issues.push(`the stored profile changed: ${before.join(" / ")} -> ${nameOf()} / ${prefs()}`);
    expect(issues.length === 0, issues.join("\n     "));
  });

  await jcheck("sweep: a platform supervisor's own pages keep their way back to the console (no school menu); closing a dialog gives the keyboard back to the button that opened it; reminders name the courses; a lesson opened again right after saving shows what was saved, not the text before", async () => {
    const { c, page } = await open("supP", "/profile", { dev: "iPhone SE", lang: "pt" });
    for (const p of ["/profile", "/notifications", "/settings/notifications", "/forum"]) {
      await page.goto(BASE + p, { waitUntil: "load" });
      await settle(page, 1500);
      const strange = await page.evaluate(() => [...document.querySelectorAll("a[href^='/dashboard/']")].filter((a) => a.getBoundingClientRect().width).map((a) => a.getAttribute("href")));
      expect(strange.length === 0, `supervisor on ${p}: links to school pages they can't open: ${strange.join(", ")}`);
      expect((await page.locator("[data-testid=platform-layout] a[href='/super_admin']").count()) > 0, `supervisor on ${p}: no way back to the console`);
      expect((await page.locator("main .animate-pulse:visible").count()) === 0, `supervisor on ${p}: still loading after 1.5 seconds`);
    }
    await c.close();
    await activate("own", "sA");
    const a = await open("own", "/dashboard/admin/terms", { dev: "Desktop" });
    const opener = a.page.getByRole("button", { name: /new term/i }).first();
    await opener.focus();
    await a.page.keyboard.press("Enter");
    await a.page.getByRole("dialog").waitFor({ timeout: 8000 });
    await a.page.keyboard.press("Escape");
    await a.page.getByRole("dialog").waitFor({ state: "detached", timeout: 8000 });
    await settle(a.page, 300);
    expect(await opener.evaluate((e) => document.activeElement === e), `after Escape the focus is on ${await a.page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}, not on New Term`);
    await a.page.goto(BASE + `/dashboard/admin/courses/${u("cA1")}/modules`, { waitUntil: "load" });
    const pencil = a.page.getByRole("button", { name: /edit lesson/i }).first();
    const title = a.page.getByRole("dialog").locator("input").first();
    await pencil.click();
    await title.waitFor({ timeout: 9000 });
    const old = await title.inputValue();
    try {
      await title.fill("QX_A_les second text");
      await a.page.getByRole("dialog").getByRole("button", { name: /save/i }).last().click();
      await a.page.getByRole("dialog").waitFor({ state: "detached", timeout: 9000 });
      await settle(a.page, 500);
      expect(await pencil.evaluate((e) => document.activeElement === e), "after saving a lesson the focus isn't on its Edit button");
      await pencil.click();
      await title.waitFor({ timeout: 9000 });
      const now = await title.inputValue();
      expect(now === "QX_A_les second text", `the lesson opened again shows "${now}": saving it now would undo the last change`);
    } finally {
      const table = sql("select table_name from information_schema.columns where column_name = 'require_video_watch' and table_schema = 'public' limit 1").trim();
      sql(`update ${table} set title = '${old}' where title = 'QX_A_les second text'`);
    }
    await a.c.close();
    await activate("tA", "sA");
    const r = await open("tA", "/dashboard/teacher/reminders", { dev: "Pixel 7" });
    await r.page.locator("main").getByRole("combobox").first().click();
    const options = (await r.page.getByRole("option").allTextContents()).map((x) => x.trim());
    expect(options.length > 0 && options.every(Boolean) && options.some((x) => /QX_A_course/.test(x)), `the reminder's course list: ${JSON.stringify(options)}`);
    await r.c.close();
  });
}
