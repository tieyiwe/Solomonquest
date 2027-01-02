// Role Permissions and several roles, page by page: with one switch off at a time, everything a person can
// open agrees with it. `UI_FILTER="roles live:" pnpm test:ui`.
// Also: refusals said in words, invitations accepted by people who are here already, notices for the other
// profile, printed records, the menus clicked faster than they load, and random clicks as four roles at once.
//   ROLES_LIVE_LOG=<file>       every page's findings, also those that are fine
//   ROLES_LIVE_SWITCH=all       every switch, not only those that had something wrong once (or a,b,c)
//   ROLES_LIVE_ROLE=teacher     one role
//   ROLES_LIVE_SEEDS=1,2,3      other random clicks; ROLES_LIVE_MINUTES=3  for longer
import fs from "node:fs";
import path from "node:path";

export async function rolesLiveJourneys(env) {
  const { check, expect, u, sql, ctx, BASE, WEB, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  const log = (s) => { if (process.env.ROLES_LIVE_LOG) fs.appendFileSync(process.env.ROLES_LIVE_LOG, `${s}\n`); };

  // Which addresses belong to which area, from Router.tsx itself.
  const router = fs.readFileSync(path.join(WEB, "src/Router.tsx"), "utf8");
  const gates = [...router.matchAll(/<Route path="([^"]+)">([\s\S]*?)<\/Route>/g)].flatMap(([, p, body]) => {
    const f = body.match(/<FeatureGate feature="(\w+)"/)?.[1];
    return f ? [[new RegExp(`^${p.replace(/:\w+/g, "[^/]+")}$`), f]] : [];
  });
  const gateOf = (href) => gates.find(([re]) => re.test(href.split(/[?#]/)[0]))?.[1] ?? null;

  const src = fs.readFileSync(path.join(WEB, "src/lib/featureGroups.ts"), "utf8");
  const G = { T: ["teacher"], ALL: ["teacher", "student", "staff"], EVERYONE: ["teacher", "student", "staff", "parent"], LEARNERS: ["student", "staff"], WORKERS: ["teacher", "staff"] };
  const rolesIn = (s) => G[s.trim()] ?? [...s.matchAll(/"(\w+)"/g)].map((m) => m[1]);
  const areas = Object.fromEntries([...src.match(/export const AREAS = \{([\s\S]*?)\} satisfies/)[1].matchAll(/(\w+): (\[[^\]]*\]|\w+)/g)].map((m) => [m[1], rolesIn(m[2])]));
  const actions = Object.fromEntries([...src.match(/export const ACTIONS = \{([\s\S]*?)\} satisfies/)[1].matchAll(/^\s+(\w+): \{(?: of: "(\w+)",)? roles: (\[[^\]]*\]|\w+)(, extra)?/gm)].map((m) => [m[1], { of: m[2], roles: rolesIn(m[3]), extra: !!m[4] }]));

  const PEOPLE = () => {
    const T = "/dashboard/teacher", S = "/dashboard/student";
    const shared = ["/calendar", "/chat", "/forum", "/messages", "/notifications", "/profile", "/settings/notifications", "/help", "/help-sessions", "/school-records", "/resources"];
    const learn = [S, `${S}/assignments`, `${S}/quizzes`, `${S}/tuition`, `${S}/transcript`, `${S}/certificates`, `${S}/courses/${u("cA1")}`, `/forum/topics/${u("ft_cA1")}`];
    return {
      teacher: { as: "tA", pages: [T, ...["gradebook", "assignments", "quiz-builder", "quizzes", "analytics", "attendance", "reminders", "resources", "at-risk", "question-banks", "terms"].map((x) => `${T}/${x}`), ...shared, "/sops", `${T}/courses/${u("cA2")}`, `${T}/courses/${u("cA2")}?tab=assignments`, `/forum/topics/${u("ft_cA2")}`, `/reports/students/${u("sA1")}`] },
      student: { as: "sA1", pages: [...learn, `${S}/terms`, `${S}/quiz/${u("q_cA1")}`, ...shared, "/reports/students/me", `/certificates/${u("cert_sA")}`] },
      staff: { as: "sA2", pages: [...learn, ...shared, "/sops", "/dashboard/admin/terms", "/reports/students/me"] },
      parent: { as: "pA", pages: ["/dashboard/parent", "/dashboard/parent/tuition", ...shared, `/reports/students/${u("sA1")}`] },
    };
  };
  const set = async (role, feature, enabled) => { const r = await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, feature, enabled }); expect(r.status === 200, `${role} ${feature}: ${r.status} ${JSON.stringify(r.json)}`); };
  const reset = async (role) => { const r = await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, reset: true }); expect(r.status === 200, `reset ${role}`); };

  /** A tab that remembers what the API refused, with the refusal's code. */
  const tab = async (as, dev = "Desktop", lang = "en") => {
    const c = await newContext(dev, { lang });
    await signInScript(c, as);
    const page = await newPage(c);
    page.__refused = [];
    const out = new Set();
    // (The keepalive call "I am online": the browser never says it ended.)
    page.on("request", (r) => { if (/\/api\/(?!users\/me\/online)/.test(r.url())) out.add(r); });
    for (const e of ["requestfinished", "requestfailed"]) page.on(e, (r) => { out.delete(r); page.__last = Date.now(); });
    page.__forget = () => out.clear(); // what the page just left asked for is not waited for
    page.__open = () => [...out].map((r) => r.url().replace(/^[^/]*\/\/[^/]*/, ""));
    page.__quiet = () => !out.size && Date.now() - (page.__last ?? 0) > 150;
    page.on("response", async (res) => {
      const x = new URL(res.url());
      if (res.status() < 400 || !/^\/api\//.test(x.pathname) || /by-domain|\/locate$/.test(x.pathname)) return;
      const code = await res.json().then((j) => j.code ?? j.error, () => "");
      page.__refused.push(`${res.status()} ${res.request().method()} ${x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")} ${code}`);
    });
    return { c, page };
  };
  const move = (page, p) => (page.__forget(), page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, p));
  const look = (page) => page.evaluate(() => {
    const seen = (e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.visibility !== "hidden"; };
    const all = document.body.innerText;
    return {
      off: !!document.querySelector("[data-testid=feature-off]"), other: !!document.querySelector("[data-testid=other-role-page]"),
      failed: document.querySelectorAll("[data-testid=load-failed]").length + (/something went wrong|couldn.t (be )?load|could not load|failed to load/i.test(all) ? 1 : 0),
      blank: all.trim().length < 40, loading: [...document.querySelectorAll(".animate-spin,[aria-busy=true],.animate-pulse")].filter((e) => seen(e) && !(e.matches(".animate-pulse") && e.textContent.trim())).length,
      links: [...new Set([...document.querySelectorAll("a[href^='/']")].filter(seen).map((a) => a.getAttribute("href")))],
      buttons: [...new Set([...document.querySelectorAll("button,[role=tab]")].filter((b) => seen(b) && !b.disabled).map((b) => (b.getAttribute("aria-label") || b.innerText || "?").replace(/\s+/g, " ").trim().slice(0, 50)))],
      at: location.pathname,
    };
  });
  const ready = async (page) => {
    await page.waitForTimeout(120);
    let r = await look(page);
    for (let i = 0; i < 80 && (!page.__quiet() || r.loading || r.blank); i++) { await page.waitForTimeout(100); r = await look(page); }
    if (!page.__quiet() || r.loading) log(`WAITED ${await page.url()} loading ${r.loading} open ${page.__open().join(" ")}`);
    return r;
  };

  // ── What the server refuses to someone with several roles is said in words ───────────────────────────
  const REFUSED = { en: /about yourself as a student/, fr: /vous concerne en tant qu'élève/, es: /trata de ti como estudiante/, pt: /sobre você como aluno/, sw: /linakuhusu wewe mwenyewe/ };
  const said = async (page, re) => { for (let i = 0; i < 30; i++) { const all = (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / "); if (re.test(all)) return all; await page.waitForTimeout(200); } return (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / "); };
  const counted = (page) => { const n = {}; page.on("request", (r) => { const x = new URL(r.url()); if (/^\/api\//.test(x.pathname) && !/\/me\/online/.test(x.pathname)) { const k = `${r.method()} ${x.pathname}${x.search}`; n[k] = (n[k] ?? 0) + 1; } }); return n; };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `roles-live-${name}.png`) }).catch(() => {});
  /** Abe, second admin of Alpha (not its owner), also takes Biology. */
  const studyingAdmin = async () => {
    const r = await ctx.call("PUT", `/users/${u("adminP2")}/roles`, "adminA", { roles: ["admin", "student"], expected: ["admin"] });
    expect(r.status === 200, `a second role for Abe: ${r.status} ${JSON.stringify(r.json)}`);
    sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u("adminP2")}', 'active') on conflict do nothing`);
  };

  await check("roles live: an admin who also takes the class calls its roll: everyone else is marked, their own line is not theirs to mark and says so", async () => {
    await studyingAdmin();
    const { c, page } = await tab("adminP2", "iPhone SE", "es");
    try {
      await page.goto(`${BASE}/dashboard/admin/attendance`, { waitUntil: "load" });
      await page.getByTestId("roll-list").waitFor({ timeout: 15000 });
      if (!(await page.locator(`[data-student="${u("adminP2")}"]`).count())) { await page.locator("#att-course").click(); await page.getByRole("option", { name: /Biology/ }).click(); await page.locator(`[data-student="${u("adminP2")}"]`).waitFor(); }
      await page.getByTestId("mark-all-present").click();
      await page.waitForTimeout(2500);
      await shot(page, "roll");
      const marked = sql(`select coalesce(string_agg(p.email, ',' order by p.email), '') from attendance a join profiles p on p.id = a.student_id where a.course_id = '${u("cA")}' and a.status = 'present'`).trim();
      expect(marked === "s1@x.test,s2@x.test", `marked present: "${marked}" (${await said(page, /./)})`);
      const mine = page.locator(`[data-student="${u("adminP2")}"]`);
      expect(await mine.getByTestId("mark-present").isDisabled(), "their own line can be tapped");
      expect(await mine.getByTestId("roll-own").isVisible(), "nothing says why");
    } finally { await c.close(); }
  });

  for (const lang of ["fr", "sw"]) {
    await check(`roles live: in a teacher's account opened with View as, an admin who studies there can't mark their own work, and the gradebook and the quiz say why (${lang})`, async () => {
      await studyingAdmin();
      sql(`insert into submissions (assignment_id, student_id, content, status, submitted_at) values ('${u("essay")}', '${u("adminP2")}', 'QX_own_work', 'submitted', now());
           insert into quiz_attempts (quiz_id, student_id, status, submitted_at, answers, graded_answers) values ('${u("uq")}', '${u("adminP2")}', 'submitted', now(), '{"${u("uq1")}":"mine"}', '[{"question_id":"${u("uq1")}","type":"short_answer","manual":true,"submitted_answer":"mine","score":null,"max_score":5}]')`);
      const { c, page } = await tab("adminP2", "Desktop", lang);
      try {
        await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("tA"));
        await page.goto(`${BASE}/dashboard/admin/users?tab=teachers`, { waitUntil: "load" });
        const row = page.locator("tr", { hasText: "Tom Teach" }).first();
        await row.waitFor({ timeout: 20000 });
        await row.getByRole("button").last().click();
        await page.getByRole("menuitem").filter({ hasText: lang === "fr" ? /Voir en tant que|Voir comme/i   : /Ona kama/i }).click();
        await page.getByRole("alertdialog").getByRole("button").last().click();
        await page.waitForURL(/\/dashboard\/teacher/, { timeout: 20000 });
        await page.goto(`${BASE}/dashboard/teacher/gradebook`, { waitUntil: "load" });
        await page.locator("main").getByText("Biology").first().click();
        await page.locator("tr", { hasText: "Abe Second" }).first().waitFor({ timeout: 15000 });
        await page.locator("tr", { hasText: "Abe Second" }).first().getByRole("button").last().click();
        const box = page.getByRole("dialog").locator("input[type=number]").first();
        await box.fill("9");
        await page.getByRole("dialog").getByRole("button").filter({ hasText: lang === "fr" ? /Enregistrer/ : /Hifadhi/ }).first().click();
        const first = await said(page, REFUSED[lang]);
        await shot(page, `gradebook-${lang}`);
        const quiz = async () => { await page.goto(`${BASE}/dashboard/teacher/quiz-builder`, { waitUntil: "load" }); await page.getByRole("button", { name: /QX_timed_quiz/ }).first().click(); };
        const attempts = async () => { await page.getByRole("button", { name: lang === "fr" ? /tentatives/i : /majaribio/i }).first().click(); await page.getByTestId("quiz-attempts-panel").locator("button[aria-expanded]").first().click(); };
        // They can still take it (no limit on the tries): no answers, no boxes, and why.
        await quiz();
        await page.getByTestId("quiz-answers-hidden").waitFor({ timeout: 15000 });
        const cards = await page.getByTestId("question-read-only").count();
        expect(cards > 0 && (await page.getByTestId("quiz-bank-tools").count()) === 0 && (await page.locator("main textarea").count()) === 0, `${cards} questions to read, or something to change`);
        await shot(page, `quiz-hidden-${lang}`);
        await attempts();
        await page.getByTestId("quiz-attempts-panel").getByTestId("answer-hidden").first().waitFor({ timeout: 8000 });
        expect((await page.locator(`[id="mark-${u("uq1")}"]`).count()) === 0 && (await page.getByTestId("quiz-save-marks").count()) === 0, "a hidden answer can be marked");
        // Their only try handed in: shown again, and still not theirs to mark.
        sql(`update quizzes set attempt_limit = 1 where id = '${u("uq")}'`);
        await quiz();
        await attempts();
        await page.locator(`[id="mark-${u("uq1")}"]`).fill("5");
        await page.getByTestId("quiz-save-marks").click();
        const second = await said(page, REFUSED[lang]);
        await shot(page, `quiz-${lang}`);
        expect(REFUSED[lang].test(first) && REFUSED[lang].test(second), `the gradebook says: "${first}"; the quiz: "${second}"`);
      } catch (e) { await shot(page, `own-${lang}-stuck`); throw e; } finally { await c.close(); }
    });
  }

  await check("roles live: the profile changes on the phone while the roll is being called: the mark waits for the right profile, and pages left behind leave no error", async () => {
    await studyingAdmin();
    const use = async (role) => { const r = await ctx.call("POST", "/me/active-role", "adminP2", { schoolId: u("sA"), role }); expect(r.status === 200, `${role}: ${r.status}`); };
    const { c, page } = await tab("adminP2", "iPhone SE"), one = () => sql(`select coalesce((select status::text from attendance where course_id = '${u("cA")}' and student_id = '${u("s1")}'), 'none')`).trim();
    const open = async () => { await page.goto(`${BASE}/dashboard/admin/attendance`, { waitUntil: "load" }); await page.getByTestId("roll-list").waitFor({ timeout: 15000 }); if (!(await page.locator(`[data-student="${u("s1")}"]`).count())) { await page.locator("#att-course").click(); await page.getByRole("option", { name: /Biology/ }).click(); } await page.locator(`[data-student="${u("s1")}"]`).waitFor(); };
    try {
      await open();
      await use("student");
      await page.locator(`[data-student="${u("s1")}"]`).getByTestId("mark-absent").click();
      await page.waitForURL(/\/dashboard\/student/, { timeout: 15000 });
      await page.waitForTimeout(3500);
      expect(one() === "none", `saved as the student: ${one()}`);
      const text = await said(page, /Student profile/);
      expect(/Student profile/.test(text), `it says: ${text}`);
      await use("admin");
      await move(page, "/forum");
      let seen = "";
      for (let i = 0; i < 25; i++) { seen += ` ${(await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / ")}`; await page.waitForTimeout(150); }
      const after = (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / ");
      expect(/Admin/.test(seen) && !/failed to load/i.test(after), `after changing back: ${after}`);
      await open();
      await page.waitForTimeout(3000);
      expect(one() === "absent", `the mark made before the change: ${one()}`);
      c.__problems.length = 0;
    } finally { await c.close(); }
  });

  await check("roles live: the platform's page changes the role of someone with several: it says where that is done", async () => {
    // Given while the list is open: a list read since then offers no such change.
    const { c, page } = await tab("superP", "Desktop", "pt");
    try {
      await page.goto(`${BASE}/super_admin?section=users`, { waitUntil: "load" });
      await page.getByPlaceholder(/Buscar usuários/).fill("Sue Two");
      const row = page.locator("tr", { hasText: "Sue Two" }).first();
      await row.waitFor({ timeout: 15000 });
      const r = await ctx.call("PUT", `/users/${u("s2")}/roles`, "adminA", { roles: ["student", "staff"], expected: ["student"] });
      expect(r.status === 200, JSON.stringify(r.json));
      await row.locator("select").first().selectOption("teacher");
      await page.getByRole("dialog").getByRole("button").filter({ hasText: /Confirmar/ }).click();
      const text = await said(page, /várias funções/);
      await shot(page, "platform");
      expect(/várias funções/.test(text), `it says: "${text}"`);
    } catch (e) { await shot(page, "platform-stuck"); throw e; } finally { await c.close(); }
  });

  const flip = async (role, feature, enabled) => { const r = await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, feature, enabled }); expect(r.status === 200, `${role} ${feature}: ${r.status}`); };
  await check("roles live: a teacher who may not change or not mark quizzes is offered neither: the quiz page, and the search's shortcuts for whatever is switched off", async () => {
    sql(`insert into quiz_attempts (quiz_id, student_id, status, submitted_at, answers, graded_answers) values ('${u("uq")}', '${u("s1")}', 'submitted', now(), '{"${u("uq1")}":"a"}', '[{"question_id":"${u("uq1")}","type":"short_answer","manual":true,"submitted_answer":"a","score":null,"max_score":5}]')`);
    const issues = [];
    const open = async () => { const { c, page } = await tab("tA"); await page.goto(`${BASE}/dashboard/teacher/quiz-builder`, { waitUntil: "load" }); await page.getByRole("button", { name: /QX_timed_quiz/ }).first().click(); await page.getByRole("button", { name: /attempts/i }).first().waitFor(); await page.waitForTimeout(800); return { c, page }; };
    const usable = async (page, name) => (await Promise.all((await page.getByRole("button", { name }).all()).map((b) => b.isEnabled()))).some(Boolean);
    try {
      for (const f of ["quizzes_manage", "assignments_manage", "attendance_take", "video_start", "announcements_post"]) await flip("teacher", f, false);
      let { c, page } = await open();
      for (const [name, re] of [["create", /create quiz/i], ["delete", /delete/i], ["add a question", /multiple choice/i], ["save the dates", /save (dates|schedule)/i], ["move", /move (up|down)/i]]) if (await usable(page, re)) issues.push(`quizzes can't be changed, but "${name}" is offered`);
      await page.getByRole("button", { name: /attempts/i }).first().click();
      await page.getByTestId("quiz-attempts-panel").locator("button[aria-expanded]").first().click();
      if (!(await page.getByTestId("quiz-save-marks").isEnabled())) issues.push("marking was switched off with it");
      await shot(page, "quiz-readonly");
      const found = async (q) => { await page.keyboard.press("Control+k"); const input = page.getByTestId("search-input"); await input.fill(q); await page.waitForTimeout(700); const all = await page.locator("[data-testid^=search-][data-testid$=-item]").allInnerTexts(); await page.keyboard.press("Escape"); return all.map((x) => x.replace(/\s+/g, " ")).filter((x) => !/guide|sop|help/i.test(x)); };
      for (const [q, re] of [["new quiz", /new quiz/i], ["new assignment", /new assignment/i], ["take attendance", /take attendance/i], ["live class", /start.*live/i], ["announcement", /new announcement/i]]) { const hits = (await found(q)).filter((x) => re.test(x)); if (hits.length) issues.push(`the search offers ${hits.join(" / ")}`); }
      await c.close();
      await flip("teacher", "quizzes_manage", true); await flip("teacher", "quizzes_grade", false); await flip("teacher", "resources", false);
      ({ c, page } = await open());
      if (!(await usable(page, /create quiz/i))) issues.push("quizzes can be changed, but not created");
      await page.getByRole("button", { name: /attempts/i }).first().click();
      await page.getByTestId("quiz-attempts-panel").locator("button[aria-expanded]").first().click();
      if (await page.locator(`[id="mark-${u("uq1")}"]`).isEnabled()) issues.push("marks can't be given, but the box is open");
      if (await page.getByTestId("quiz-save-marks").count() && await page.getByTestId("quiz-save-marks").isEnabled()) issues.push("marks can't be given, but can be saved");
      await page.keyboard.press("Control+k"); await page.getByTestId("search-input").fill("resources"); await page.waitForTimeout(700);
      const links = await page.locator("[data-testid=search-pages-item]").allInnerTexts();
      if (links.length) issues.push(`resources are switched off, the search shows ${links.join(" / ").replace(/\s+/g, " ")}`);
      await c.close();
    } finally { const r = await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "teacher", reset: true }); expect(r.status === 200, "reset"); }
    expect(!issues.length, issues.join("\n     "));
  });

  await check("roles live: a notice for the student in a staff member, about something staff don't have here: the page offers the student profile", async () => {
    const r = await ctx.call("PUT", `/users/${u("s2")}/roles`, "adminA", { roles: ["student", "staff"], expected: ["student"] });
    expect(r.status === 200, JSON.stringify(r.json));
    const a = await ctx.call("POST", "/me/active-role", "s2", { schoolId: u("sA"), role: "staff" });
    expect(a.status === 200, `staff in use: ${a.status} ${JSON.stringify(a.json)}`);
    await flip("staff", "assignments", false);
    const { c, page } = await tab("s2", "iPhone SE");
    try {
      await page.goto(`${BASE}/dashboard/student/assignments`, { waitUntil: "load" });
      await page.locator("[data-testid=feature-off]").waitFor({ timeout: 15000 });
      await page.waitForTimeout(600);
      await shot(page, "off-for-staff");
      expect(await page.getByTestId("studies-elsewhere").count(), "it only says the school turned it off");
      await page.getByTestId("studies-elsewhere").getByRole("button").click();
      await page.getByText("QX_own_essay").or(page.getByRole("heading", { name: /assignments/i })).first().waitFor({ timeout: 15000 });
      expect(!(await page.locator("[data-testid=feature-off]").count()) && /student\/assignments/.test(page.url()), `after changing: ${page.url()}`);
      // Their own progress report, the same way.
      await ctx.call("POST", "/me/active-role", "s2", { schoolId: u("sA"), role: "staff" });
      await page.goto(`${BASE}/reports/students/me`, { waitUntil: "load" });
      await page.getByTestId("studies-elsewhere").waitFor({ timeout: 10000 }).catch(() => { throw new Error("the progress report doesn't say it is in the other profile"); });
      c.__problems.length = 0;
    } finally { await c.close(); await ctx.call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "staff", reset: true }); }
  });

  await check("roles live: the transcript, progress report and certificate of someone with several roles: the same words on paper whichever profile they use, for the school and for themselves", async () => {
    const issues = [], use = async (role) => { const r = await ctx.call("POST", "/me/active-role", "s1", { schoolId: u("sA"), role }); expect(r.status === 200, `${role}: ${r.status}`); };
    sql(`insert into submissions (assignment_id, student_id, content, status, submitted_at, grade, graded_at) values ('${u("essay")}', '${u("s1")}', 'x', 'graded', now(), 9, now()) on conflict (assignment_id, student_id) do update set grade = 9, status = 'graded', graded_at = now()`);
    sql(`insert into certificate_settings (school_id, enabled, configured_at, body_template, title, accent_color, signatories, issue_mode, pass_percent) values ('${u("sA")}', true, now(), '{studentName} finished {courseName}', 'Certificate', '#112233', '[]', 'approval', 60) on conflict (school_id) do update set enabled = true, configured_at = now()`);
    const cert = await ctx.call("POST", "/certificates/issue", "adminA", { studentId: u("s1"), courseId: u("cA"), title: "QX_paper" });
    expect(cert.status < 300, `the certificate: ${cert.status} ${JSON.stringify(cert.json)}`);
    const certId = sql(`select id from certificates where student_id = '${u("s1")}' order by created_at desc limit 1`).trim();
    const paper = async (as, p) => {
      const { c, page } = await tab(as, "Desktop");
      await page.setViewportSize({ width: 1280, height: 900 });
      try {
        await page.goto(BASE + p, { waitUntil: "load" }); await ready(page); await page.emulateMedia({ media: "print" });
        if (await page.locator("aside, [data-testid=email-verify-banner]").filter({ visible: true }).count()) issues.push(`${as} ${p.replace(/[0-9a-f-]{36}/, "ID")}: the menu or the request to confirm the e-mail is printed with it`);
        const seen = (await page.locator("body").innerText()).replace(/\s+/g, " ").replace(/\b\d{1,2}:\d{2}(?::\d{2})?( ?[AP]M)?/g, "(time)").trim(), pdf = await page.pdf({ printBackground: true }); if (process.env.ROLES_LIVE_LOG) fs.writeFileSync(path.join(SHOTS, `paper-${as}-${p.replace(/[^a-z]+/gi, "-").slice(0, 40)}.pdf`), pdf);
        if (pdf.length < 5000) issues.push(`${as} ${p}: an empty PDF`);
        c.__problems.length = 0;
        return seen;
      } finally { await c.close(); }
    };
    const pages = [["adminA", `/reports/students/${u("s1")}`], ["tA", `/reports/students/${u("s1")}`], ["adminA", `/dashboard/admin/students/${u("s1")}/transcript`], ["adminA", `/certificates/${certId}`]], own = ["/dashboard/student/transcript", "/reports/students/me", `/certificates/${certId}`];
    const all = async () => { const out = {}; for (const [as, p] of pages) out[`${as} ${p}`] = await paper(as, p); return out; };
    const alone = await all(), mine = {}; for (const p of own) mine[p] = await paper("s1", p);
    for (const [k, v] of [...Object.entries(alone), ...Object.entries(mine)]) if (!/Sam One/.test(v)) issues.push(`before, ${k} doesn't name them: ${v.slice(0, 120)}`);
    const r = await ctx.call("PUT", `/users/${u("s1")}/roles`, "adminA", { roles: ["staff", "student", "admin"], expected: ["student"] });
    expect(r.status === 200, JSON.stringify(r.json));
    for (const role of ["staff", "admin", "student"]) {
      await use(role);
      const now = await all();
      for (const k of Object.keys(alone)) if (now[k] !== alone[k]) { let i = 0; while (now[k][i] === alone[k][i]) i++; issues.push(`using ${role}, ${k}: "…${now[k].slice(Math.max(0, i - 40), i + 80)}" was "…${alone[k].slice(Math.max(0, i - 40), i + 80)}"`); }
    }
    for (const p of own) { const now = await paper("s1", p); if (now !== mine[p]) { let i = 0; while (now[i] === mine[p][i]) i++; issues.push(`their own ${p}: "…${now.slice(Math.max(0, i - 40), i + 80)}" was "…${mine[p].slice(Math.max(0, i - 40), i + 80)}"`); } }
    expect(!issues.length, issues.join("\n     "));
  });

  await check("roles live: courses of the same name or code in a CSV of teachers, and an invitation whose class went to somebody else: each refusal says which, in the reader's language", async () => {
    const id = (n) => `00000000-0000-4000-8000-0000000e6${String(n).padStart(3, "0")}`;
    sql(`alter table courses disable trigger sq_course_code_once; insert into courses (id, school_id, title, code, is_published, teacher_id) values ('${id(1)}', '${u("sA")}', 'Qx Twin', 'QX-1', true, '${u("tA2")}'), ('${id(2)}', '${u("sA")}', 'Qx Twin', 'QX-2', true, null), ('${id(3)}', '${u("sA")}', 'Qx One', 'QX-9', true, null), ('${id(4)}', '${u("sA")}', 'Qx Two', 'QX-9', true, null); alter table courses enable trigger sq_course_code_once`); // two of one code: from before the rule (roles-decisions.sql)
    sql(`insert into invitations (email, role, school_id, status, token, email_status, course_ids) values ('qx-gone@x.test', 'teacher', '${u("sA")}', 'pending', 'qx-gone-token', 'held', '["${id(1)}"]'::jsonb)`);
    const { c, page } = await tab("adminA", "iPhone SE", "fr");
    try {
      await page.goto(`${BASE}/dashboard/admin/users`, { waitUntil: "load" });
      await ready(page);
      await page.getByRole("button", { name: /csv/i }).filter({ visible: true }).first().click();
      const box = page.getByRole("dialog");
      await box.locator("input[type=file]").setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from("email,role,courses\nqx-t1@x.test,teacher,qx twin\nqx-t2@x.test,teacher,QX-2\nqx-t3@x.test,teacher,QX-9\nqx-t4@x.test,teacher,QX-1\n") });
      await page.waitForTimeout(1200);
      await box.locator("button").filter({ hasText: /import|invit|envoy/i }).last().click();
      await box.getByTestId("invite-row-result").nth(3).waitFor({ timeout: 10000 });
      await shot(page, "csv-twins");
      const rows = (await box.getByTestId("invite-row-result").allInnerTexts()).map((x) => x.replace(/\s+/g, " "));
      const row = (n) => rows.find((r) => r.includes(`qx-t${n}@`)) ?? "";
      log(`CSV ${JSON.stringify(rows)}`);
      expect(/Plusieurs cours s'appellent qx twin/i.test(row(1)), `the same name: ${row(1)}`);
      expect(/Plusieurs cours ont le code QX-9/i.test(row(3)), `the same code ("use its code" doesn't help): ${row(3)}`);
      expect(/enseignant/i.test(row(4)) && !/already|teacher/i.test(row(4)), `a class with a teacher: ${row(4)}`);
      const went = sql(`select coalesce(string_agg(email || ' ' || status, ', '), 'none') from invitations where email like 'qx-t%@x.test'`).trim();
      expect(went === "qx-t2@x.test pending", `only the clear row was to go: ${went}`);
      await page.goto(`${BASE}/dashboard/admin/users?tab=invitations`, { waitUntil: "load" });
      await ready(page);
      const send = page.getByTestId("send-held-invitations");
      if (!(await send.count())) await page.getByRole("tab", { name: /invitations/i }).first().click();
      await send.click();
      const dlg = page.getByRole("dialog").or(page.getByRole("alertdialog"));
      await dlg.getByRole("button", { name: /envoyer/i }).last().click();
      await page.waitForTimeout(2500);
      await shot(page, "held-taken");
      const said = (await dlg.innerText()).replace(/\s+/g, " ");
      log(`HELD ${said}`);
      expect(/qx-gone@x\.test/.test(said) && /Choisissez au moins un cours|déjà un enseignant/i.test(said), `the class went to somebody else: ${said.slice(0, 400)}`);
    } finally { await c.close(); }
  });

  await check("roles live: Edit or Questions pressed for a quiz of the second class: that quiz opens, not the first class's list", async () => {
    sql(`update courses set teacher_id = '${u("tA")}' where id = '${u("cA2")}'`);
    const q = "00000000-0000-4000-8000-0000000e6101";
    sql(`insert into quizzes (id, course_id, title, is_published) values ('${q}', '${u("cA2")}', 'QX second class quiz', true)`);
    const { c, page } = await tab("tA");
    try {
      await page.goto(`${BASE}/dashboard/teacher/quiz-builder?courseId=${u("cA2")}&quizId=${q}`, { waitUntil: "load" });
      await ready(page);
      await page.waitForTimeout(1200);
      await shot(page, "quiz-link");
      const heads = await page.locator("h1, h2, h3, input").evaluateAll((els) => els.map((e) => e.value ?? e.textContent).join(" | "));
      expect(/QX second class quiz/.test(heads), `open: ${heads.slice(0, 300)}`);
      expect(!(await page.getByRole("button", { name: /QX_timed_quiz/ }).count()), "the first class's quizzes are listed");
    } finally { await c.close(); }
  });

  for (const [who, dev, also] of [["s2", "iPhone SE", false], ["s1", "Desktop", true]]) await check(`roles live: removed from the school while a page of it is open${also ? ", with another school" : ", and in no other"}: it says so, and nothing of it stays`, async () => {
    if (also) sql(`insert into school_memberships (user_id, school_id, role) values ('${u(who)}', '${u("sB")}', 'student') on conflict do nothing`);
    const { c, page } = await tab(who, dev);
    try {
      await page.goto(`${BASE}/dashboard/student/assignments`, { waitUntil: "load" });
      await ready(page);
      const r = await ctx.call("DELETE", `/users/${u(who)}`, "adminA", {});
      expect(r.status === 200, `removing them: ${r.status} ${JSON.stringify(r.json)}`);
      await move(page, "/dashboard/student/quizzes");
      let toasts = "";
      for (let i = 0; i < 40; i++) { toasts += ` ${(await page.locator("[data-sonner-toast]").allInnerTexts()).join(" / ")}`; await page.waitForTimeout(150); }
      await shot(page, `removed-${who}`);
      const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      expect(text.length > 60 && !/something went wrong|failed to load/i.test(`${text} ${toasts}`), `on screen: ${text.slice(0, 250)}; said: ${toasts.slice(0, 200)}`);
      if (also) expect(/no longer belong to Alpha/.test(toasts) && /Beta/.test(text), `with another school: ${toasts.slice(0, 200)} | ${text.slice(0, 200)}`);
      else expect(/\/auth\/login/.test(page.url()) && /signed out/.test(toasts), `nowhere to go any more, at ${page.url()}: ${text.slice(0, 200)}; said: ${toasts.trim().slice(0, 200)}`);
      expect(!/Biology|QX_/.test(text), `still there: ${text.slice(0, 300)}`);
      log(`REMOVED ${who}: ${[...new Set(page.__refused)].join("; ")} ${page.url()} ${text.slice(0, 400)} | ${toasts.slice(0, 200)}`);
      c.__problems.length = 0;
    } finally { await c.close(); }
  });

  await check("roles live: a bell notice for a profile that isn't in use opens in the right one, or says which: every kind of page a notice leads to", async () => {
    const r = await ctx.call("PUT", `/users/${u("s1")}/roles`, "adminA", { roles: ["staff", "student", "teacher"], expected: ["student"] });
    expect(r.status === 200, JSON.stringify(r.json));
    const S = "/dashboard/student", T = "/dashboard/teacher", LINKS = { student: [`${S}/courses/${u("cA")}?tab=resources`, `${S}/assignments`, `${S}/tuition`, "/reports/students/me"], teacher: [`${T}/courses/${u("cA")}`, `${T}/attendance`], staff: ["/dashboard/admin/terms", "/sops"] }, issues = [];
    const { c, page } = await tab("s1", "iPhone SE");
    try {
      // (Not faster: 300 requests a minute is what one person may send.)
      for (const using of ["student", "staff", "teacher"]) for (const [of, links] of Object.entries(LINKS)) if (of !== using) for (const link of links) {
        const a = await ctx.call("POST", "/me/active-role", "s1", { schoolId: u("sA"), role: using }); expect(a.status === 200, `${using}: ${a.status}`);
        sql(`delete from notifications where user_id = '${u("s1")}'; insert into notifications (user_id, type, school_id, title, body, link) values ('${u("s1")}', 'announcement', '${u("sA")}', 'QX_bell', 'x', '${link}')`);
        await page.goto(`${BASE}/notifications`, { waitUntil: "load" });
        await page.getByText("QX_bell").first().click({ timeout: 10000 });
        await page.waitForURL((x) => x.pathname !== "/notifications", { timeout: 6000 }).catch(() => {});
        const seen = await ready(page), text = await page.locator("body").innerText(), offer = page.getByTestId("other-role-page").or(page.getByTestId("studies-elsewhere"));
        const what = `using ${using}, a notice for the ${of} to ${link.replace(/[0-9a-f-]{36}/, "ID")}`;
        const shared = !/^\/dashboard\/|reports/.test(link);
        await page.waitForTimeout(4500);
        if (await offer.count() && !(await offer.getByRole("button", { name: new RegExp(of, "i") }).count())) await shot(page, `bell-${using}-${of}`);
        if (seen.blank) issues.push(`${what}: blank`);
        if (/something went wrong|not found|404/i.test(text)) issues.push(`${what}: ${text.match(/.*(something went wrong|not found|404).*/i)[0].slice(0, 100)}`);
        if (await offer.count()) {
          await offer.getByRole("button", { name: shared ? /switch/i : new RegExp(of, "i") }).first().click({ timeout: 4000 }).catch(() => issues.push(`${what}: no way to the ${of} profile: ${text.replace(/\s+/g, " ").slice(0, 160)}`));
          await page.waitForTimeout(400); await ready(page);
          if (new URL(page.url()).pathname !== link.split("?")[0]) issues.push(`${what}: after changing profile at ${page.url().replace(BASE, "")}`);
          if (await offer.count()) issues.push(`${what}: still asks after changing`);
        } else if (!shared) issues.push(`${what}: at ${page.url().replace(BASE, "")} without a word: ${text.replace(/\s+/g, " ").slice(0, 120)}`);
      }
      c.__problems.length = 0;
    } catch (e) { await shot(page, "bell-stuck"); throw new Error(`${e.message.split("\n")[0]} ${issues.join("; ")} ${page.__refused.slice(-6).join("; ")}`); } finally { await c.close(); }
    expect(!issues.length, issues.join("\n     "));
  });

  // ── A teacher's invitation, accepted by someone who is here already ─────────────────────────────────
  const COURSE = "00000000-0000-4000-8000-0000000e3d01", PW = "Str0ng!pass-word9";
  const INVITED = [
    ["a student here", "s2", "sA", "Desktop", {}], ["staff here", "s2", "sA", "iPhone SE", { staff: true }],
    ["a teacher of another school", "tA", "sB", "iPhone SE", {}], ["a student here, signed in as somebody else, where new accounts confirm their e-mail", "s2", "sA", "iPhone SE", { confirm: true, other: "s1" }],
  ];
  for (const [what, who, school, dev, o] of INVITED) {
    await check(`roles live: a teacher's invitation accepted by ${what}: their class is there, as teacher`, async () => {
      sql(`update auth.users set email = lower(email) where id = '${u(who)}'; update profiles set email = lower(email) where id = '${u(who)}'`); // as the sign-in service keeps them
      const mail = sql(`select email from auth.users where id = '${u(who)}'`).trim();
      if (o.staff) { const r = await ctx.call("PUT", `/users/${u(who)}/roles`, "adminA", { roles: ["staff"], expected: ["student"] }); expect(r.status === 200, JSON.stringify(r.json)); }
      sql(`update auth.users set encrypted_password = encode(sha256('${PW}'), 'hex') where id = '${u(who)}';
           insert into courses (id, school_id, title, is_published) values ('${COURSE}', '${u(school)}', 'Qxgamma Latin', true)`);
      const inv = await ctx.call("POST", "/invitations", school === "sA" ? "adminA" : "adminB", { email: mail, role: "teacher", courseIds: [COURSE], schoolId: u(school) });
      expect(inv.status < 300, `the invitation: ${inv.status} ${JSON.stringify(inv.json)}`);
      const token = sql(`select token from invitations where lower(email) = lower('${mail}') order by created_at desc limit 1`).trim();
      const { c, page } = o.other ? await tab(o.other, dev) : await (async () => { const c = await newContext(dev, { lang: "en" }); return { c, page: await newPage(c) }; })();
      try {
        if (o.confirm) await c.route(/\/auth\/v1\/signup/, (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ id: "00000000-0000-4000-8000-00000000dead", aud: "authenticated", role: "", email: mail, phone: "", confirmation_sent_at: new Date().toISOString(), app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, identities: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString(), is_anonymous: false }) }));
        await page.goto(`${BASE}/invite/${token}`, { waitUntil: "load" });
        await page.getByTestId("invite-classes").waitFor({ timeout: 10000 });
        await page.locator("input[name=firstName]").fill("Any"); await page.locator("input[name=lastName]").fill("One");
        for (const p of await page.locator("input[type=password]").all()) await p.fill(PW);
        if (await page.locator("input[type=tel]").count()) await page.locator("input[type=tel]").first().fill("2025550123");
        await page.locator("form button[type=submit]").click();
        await page.waitForURL(/\/dashboard|\/auth\/login/, { timeout: 20000 }).catch(() => {});
        await page.waitForTimeout(2500);
        await shot(page, `accepted-${what.slice(0, 22).replace(/\W+/g, "-")}`);
        const teacher = sql(`select coalesce(teacher_id::text, '') from courses where id = '${COURSE}'`).trim();
        expect(teacher === u(who), `the class has ${teacher || "no teacher"}; on screen: ${page.url()} ${(await said(page, /./)).slice(0, 200)}`);
        expect(/\/dashboard\/teacher/.test(page.url()), `they are at ${page.url()}`);
        expect(await page.getByText("Qxgamma Latin").count(), "their class isn't on the first screen");
        const text = await page.locator("body").innerText();
        expect(!/something went wrong/i.test(text), "something went wrong");
        expect(!/another tab|another device/i.test(text), "told that they changed profile in another tab or on another device");
        const who2 = await page.evaluate(() => Object.keys(localStorage).filter((k) => /auth-token$/.test(k)).map((k) => { try { return JSON.parse(localStorage[k]).user?.email; } catch { return ""; } }).join());
        expect(!who2 || who2 === mail, `signed in as ${who2}`);
        c.__problems.length = 0;
      } finally { await c.close(); }
    });
  }

  // ── The menus, one after the other faster than the pages load, and a person who clicks anything ─────
  /** Remembers an error screen or an error text however short it was on screen. */
  const flashes = (c) => c.addInitScript(() => {
    window.__flash = [];
    const look = () => { const x = document.body?.innerText ?? ""; const m = x.match(/something went wrong|couldn.t (be )?load[^\n]*|could not load[^\n]*|failed to load[^\n]*|try again in a moment/i); const said = m && !document.querySelector("[data-testid=school-switch-cover]") && `${location.pathname}: ${m[0]}`; if (said && !window.__flash.includes(said)) window.__flash.push(said); };
    let due = 0;
    new MutationObserver(() => { if (!due) due = setTimeout(() => { due = 0; look(); }, 16); }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  const mainText = (page) => page.evaluate(() => (document.querySelector("main") ?? document.body).innerText.replace(/\d+ (seconds?|minutes?) ago|just now|less than a minute ago/g, "").replace(/\s+/g, " ").trim());
  const steady = async (page) => { await page.waitForTimeout(200); for (let i = 0; i < 100; i++) { const r = await look(page); if (page.__quiet() && !r.loading && !r.blank) return r; await page.waitForTimeout(100); } return look(page); };
  for (const [who, dev] of [["adminA", "Desktop"], ["adminA", "iPhone SE"], ["tA", "Desktop"], ["tA", "iPhone SE"], ["s1", "Desktop"], ["s1", "iPhone SE"], ["p1", "Desktop"], ["p1", "iPhone SE"], ["superP", "Desktop"], ["staff", "iPhone SE"], ["staff", "Desktop"]]) {
    await check(`roles live: every menu of ${who}, from one to the next faster than they load, there and back (${dev}): no error, no old list, no storm of requests`, async () => {
      let as = who;
      if (who === "staff") { as = "s2"; const r = await ctx.call("PUT", `/users/${u("s2")}/roles`, "adminA", { roles: ["staff"], expected: ["student"] }); expect(r.status === 200, JSON.stringify(r.json)); }
      const { c, page } = await tab(as, dev), issues = [];
      await flashes(c);
      const n = counted(page), home = { adminA: "/dashboard/admin", tA: "/dashboard/teacher", s1: "/dashboard/student", p1: "/dashboard/parent", superP: "/super_admin", staff: "/dashboard/student" }[who];
      try {
        await page.goto(BASE + home, { waitUntil: "load" });
        await steady(page);
        const phone = dev !== "Desktop", more = page.getByRole("navigation").getByRole("button", { name: /more/i }).last();
        const linksOf = () => page.evaluate(() => [...new Set([...document.querySelectorAll("aside a[href^='/'], nav a[href^='/'], header a[href^='/'], [data-testid=more-sheet] a[href^='/']")].filter((a) => a.offsetParent || a.getClientRects().length).map((a) => a.getAttribute("href")))].filter((h) => !/^\/(auth|help\/)/.test(h)));
        let menu = await linksOf();
        if (phone && await more.count()) { await more.click(); await page.waitForTimeout(500); menu = [...new Set([...menu, ...await linksOf()])]; await page.keyboard.press("Escape"); await page.waitForTimeout(300); }
        const buttons = who === "superP" ? await page.locator("aside button, nav button").count() : 0;
        // (A parent's desktop page has no menu: its own tiles and links are the way.)
        if (who === "p1" && !phone) menu = [...new Set([...menu, home, ...await page.locator("main a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href"))), "/messages", "/calendar", "/notifications"])];
        expect(menu.length + buttons > 4, `the menu has ${menu.length} entries`);
        for (const k of Object.keys(n)) delete n[k];
        // On a phone the entries under "More" are pressed the same way the sheet does it: a link of the app.
        const press = async (h) => { const a = page.locator(`aside a[href="${h}"], nav a[href="${h}"], header a[href="${h}"]`).filter({ visible: true }).first(); if (await a.count()) await a.click({ timeout: 3000, noWaitAfter: true, force: true }).catch(() => move(page, h)); else await move(page, h); };
        const t0 = Date.now(), order = [...menu, ...[...menu].reverse()];
        if (buttons) for (let i = 0; i < buttons * 2; i++) { const b = page.locator("aside button, nav button").nth(i < buttons ? i : 2 * buttons - 1 - i); if (!/sign out|log ?out/i.test(await b.innerText().catch(() => "sign out"))) await b.click({ timeout: 2000, noWaitAfter: true }).catch(() => {}); await page.waitForTimeout(60); }
        for (const [i, h] of order.entries()) { await press(h); await page.waitForTimeout([40, 90, 180, 20][i % 4]); }
        for (let i = 0; i < 6; i++) { await page.goBack({ waitUntil: "commit" }).catch(() => {}); await page.waitForTimeout(60); }
        const spent = Date.now() - t0, moves = order.length + buttons * 2 + 6;
        // Every few entries: what is on screen after the rush is what a fresh visit shows.
        const last = who === "superP" ? [] : menu.filter((_, i) => i % 5 === 1).slice(0, 4);
        for (const h of last) {
          for (const x of menu.slice(0, 4)) { await press(x); await page.waitForTimeout(25); }
          await press(h); await steady(page);
          const rushed = await mainText(page);
          if (new URL(page.url()).pathname !== h.split(/[?#]/)[0]) issues.push(`${h}: at ${page.url()}`);
          await page.goto(BASE + h, { waitUntil: "load" }); await steady(page);
          const fresh = await mainText(page);
          if (rushed !== fresh) { let i = 0; while (rushed[i] === fresh[i]) i++; issues.push(`${h}: after the rush "…${rushed.slice(Math.max(0, i - 30), i + 60)}", fresh "…${fresh.slice(Math.max(0, i - 30), i + 60)}"`); }
        }
        const total = Object.values(n).reduce((a, b) => a + b, 0), worst = Object.entries(n).sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
        log(`MENU ${who} ${dev}: ${menu.length} entries, ${moves} moves in ${spent} ms, ${total} requests, most often ${worst.join(" ×")}`);
        if (worst[1] > moves / 2 + 8) issues.push(`${worst[0]} was asked ${worst[1]} times in ${moves} moves`);
        issues.push(...await page.evaluate(() => window.__flash), ...new Set(page.__refused.filter((x) => !/^404/.test(x))), ...new Set(c.__problems));
        c.__problems.length = 0;
      } finally { c.__problems.length = 0; await c.close(); }
      expect(!issues.length, issues.join("\n     "));
    });
  }

  for (const seed of (process.env.ROLES_LIVE_SEEDS ?? "11").split(",").map(Number)) {
    await check(`roles live: someone who is admin, teacher, staff and student clicks whatever there is (seed ${seed})`, async () => {
      const r0 = await ctx.call("PUT", `/users/${u("adminP2")}/roles`, "adminA", { roles: ["admin", "teacher", "staff", "student"], expected: ["admin"] });
      expect(r0.status === 200, `four roles: ${r0.status} ${JSON.stringify(r0.json)}`);
      sql(`update courses set teacher_id = '${u("adminP2")}' where id = '${u("cA2")}'; insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u("adminP2")}', 'active') on conflict do nothing`);
      let x = seed >>> 0; const rnd = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
      const dev = seed % 2 ? "Desktop" : "iPhone SE", { c, page } = await tab("adminP2", dev), issues = [], trail = [], until = Date.now() + Number(process.env.ROLES_LIVE_MINUTES ?? 0.75) * 60_000;
      await flashes(c);
      c.on("page", (p) => { if (p !== page) p.close().catch(() => {}); });
      page.on("filechooser", () => {}); page.on("dialog", (d) => d.dismiss().catch(() => {}));
      const home = { admin: /^\/dashboard\/admin/, teacher: /^\/dashboard\/teacher/, staff: /^\/dashboard\/(student|admin\/terms)/, student: /^\/dashboard\/student/ };
      let steps = 0; const used = {};
      try {
        await page.goto(`${BASE}/dashboard/admin`, { waitUntil: "load" });
        await steady(page);
        while (Date.now() < until) {
          if (steps % 12 === 11) { // to another profile, from wherever they are
            const role = Object.keys(home)[Math.floor(rnd() * 4)];
            const a = await ctx.call("POST", "/me/active-role", "adminP2", { schoolId: u("sA"), role });
            trail.push(`(elsewhere: ${role})`); if (a.status !== 200) issues.push(`switching to ${role}: ${a.status} ${JSON.stringify(a.json)}`);
          }
          const all = await page.locator("a[href]:visible, button:visible:enabled, [role=tab]:visible, [role=menuitem]:visible, [role=option]:visible, [role=switch]:visible").all();
          const one = all[Math.floor(rnd() * all.length)];
          if (!one || rnd() < 0.06) { await page.keyboard.press("Escape"); if (rnd() < 0.3) await page.goBack({ waitUntil: "commit" }).catch(() => {}); if (page.url() === "about:blank") await page.goto(`${BASE}/dashboard/admin`); steps++; continue; }
          const about = await one.evaluate((e) => `${e.getAttribute("href") ?? ""} ${e.getAttribute("aria-label") ?? ""} ${e.innerText}`.replace(/\s+/g, " ").trim().slice(0, 60)).catch(() => "");
          if (/sign out|log ?out|https?:|mailto:|tel:|delete my account|close (my )?account|\/auth\//i.test(about)) continue;
          trail.push(about); steps++;
          await one.click({ timeout: 1200, noWaitAfter: true }).catch(() => {});
          await page.waitForTimeout(40 + rnd() * 350);
          if (steps % 6 === 0) {
            const r = await steady(page), at = new URL(page.url()).pathname;
            const role = sql(`select role from profiles where id = '${u("adminP2")}'`).trim();
            used[role] = (used[role] ?? 0) + 1;
            if (/^\/dashboard\//.test(at) && !home[role]?.test(at) && !r.other) { await page.waitForTimeout(2500); /* (moved elsewhere: this tab notices when it next asks for something) */ await move(page, "/calendar"); await steady(page); await page.waitForTimeout(500); const now = new URL(page.url()).pathname; if (!home[role]?.test(now)) issues.push(`using ${role}, on ${at}`); }
            if (r.blank) issues.push(`blank at ${at}`);
            // (As admin they may have switched something off themselves.)
            const offNow = sql(`select coalesce(string_agg(role::text || ' ' || feature, ', '), '') from role_permissions where not is_enabled`).trim();
            const here = [...await page.evaluate(() => (window.__flash ?? []).splice(0)), ...c.__problems.splice(0).filter((q) => !/document is sandboxed|context is sandboxed|frame is sandboxed|Access is denied for this document/.test(q)), ...page.__refused.splice(0).filter((q) => !(offNow && /feature_off/.test(q)) && !/Access is denied for this document/.test(q)).filter((q) => /^5|^403/.test(q) || (/^409/.test(q) && !/role_changed|school_changed|test_mode_several_roles/.test(q)))];
            if (offNow) log(`MONKEY ${seed}: switched off by now: ${offNow}`);
            if (here.length) { issues.push(`${[...new Set(here)].join("; ")} after ${trail.slice(-7).join(" > ")}`); }
          }
          if (!page.url().startsWith(BASE)) await page.goto(`${BASE}/dashboard/admin`, { waitUntil: "load" });
        }
        log(`MONKEY ${seed} ${dev}: ${steps} steps, checks per profile ${JSON.stringify(used)}, ${issues.length} issues`);
        for (const i of issues) log(`MONKEY ${seed}: ${i}`);
        await shot(page, `monkey-${seed}`);
      } finally { c.__problems.length = 0; await c.close(); }
      expect(!issues.length, issues.slice(0, 20).join("\n     "));
    });
  }

  setWorld("multi");
  await check("roles live: each Role Permissions switch off, one at a time, as teacher, student, staff and parent: menu, links, pages and what they load agree with it", async () => {
    const all = [];
    await Promise.all(["teacher", "student", "staff", "parent"].filter((r) => !process.env.ROLES_LIVE_ROLE || process.env.ROLES_LIVE_ROLE.includes(r)).map(async (role) => {
      if (role === "staff") { const r = await ctx.call("PUT", `/users/${u("sA2")}/roles`, "adminA", { roles: ["staff", "student"], expected: ["student"] }); expect(r.status === 200, JSON.stringify(r.json)); await ctx.call("POST", "/me/active-role", "sA2", { schoolId: u("sA"), role: "staff" }); }
      const me = PEOPLE()[role], bad = [], base = {};
      // Those that had something wrong once; ROLES_LIVE_SWITCH=all is every switch (about 15 minutes).
      const want = process.env.ROLES_LIVE_SWITCH ?? "assignments,quizzes,attendance,grades,reports,assignments_manage", only = want === "all" ? [] : want.split(",").filter(Boolean);
      const switches = [null, ...Object.keys(areas).filter((f) => areas[f].includes(role)), ...Object.keys(actions).filter((f) => actions[f].roles.includes(role) && !actions[f].extra)].filter((f) => !f || !only.length || only.includes(f));
      for (const f of switches) {
        await reset(role);
        if (f) await set(role, f, false);
        const { c, page } = await tab(me.as);
        try {
          await page.goto(BASE + me.pages[0], { waitUntil: "load" });
          for (const p of me.pages) {
            page.__refused.length = 0; c.__problems.length = 0;
            await move(page, p);
            const r = await ready(page);
            const say = (x) => bad.push(`${f ?? "all on"}: ${p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")}: ${x}`);
            const gate = gateOf(p);
            if (f && gate === f && !r.off) say("doesn't say it is turned off");
            if (r.off && gate !== f) say("says it is turned off");
            if (r.other) say("sent to another profile");
            if (r.blank) say("blank");
            if (r.loading) say("still loading");
            if (r.failed && !(base[p]?.failed)) say("says something went wrong");
            // (Asked before the switches are known, and nothing is shown for it: the notes. The staff member's own
            // report: refused, with the way to their student profile above it.)
            const known = (x) => /GET \/api\/notes feature_off/.test(x) || (role === "staff" && /progress-report You do not have access/.test(x));
            for (const x of new Set([...page.__refused, ...c.__problems])) if (!base[p]?.refused.includes(x) && !known(x)) say(x);
            if (f) for (const l of r.links) if (gateOf(l) === f) say(`a link to ${l.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")}`);
            if (!f) base[p] = { refused: [...page.__refused, ...c.__problems], failed: r.failed, buttons: r.buttons, links: r.links };
            else {
              const gone = base[p].buttons.filter((b) => !r.buttons.includes(b));
              log(`${role} ${f} ${p}: gone: ${gone.join(" | ")}${r.off ? " (off page)" : ""}`);
            }
            if (!f) log(`${role} BASE ${p}: ${r.buttons.join(" | ")} :: ${base[p].refused.join(", ")} ${r.failed ? "FAILED" : ""}`);
          }
        } finally { c.__problems.length = 0; await c.close(); }
      }
      await reset(role);
      for (const b of new Set(bad)) { log(`BAD ${role} ${b}`); all.push(`${role}: ${b}`); }
    }));
    expect(!all.length, `${all.length}:\n     ${all.join("\n     ")}`);
  });
  setWorld("core");
}
