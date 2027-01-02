// Work that must never be lost, in a real browser against the real API and
// database: taking a quiz, the attendance roll, and an admin's way back from
// "View as"
// (tests/ui/run.mjs runs these; `UI_FILTER="quiz:" pnpm test:ui`).
//
// What a student loses if this page is wrong is their work, so each journey
// checks the database, not only the screen: the clock against the server's
// deadline while typing steadily and after the tab was frozen, a reload
// mid-attempt, the session renewing mid-attempt (bank questions must stay),
// time running out with no connection, and a device whose clock is wrong.
const MC = (ok) => ["Alpha", "Beta", "Gamma"].map((text, i) => ({ id: `opt${i}`, text, is_correct: `opt${i}` === ok }));

/** Quizzes added to the core world of tests/ui/run.mjs. */
// ("essay" is the id of an assignment in that world, so no question is of type essay here.)
export function quizSeed(S) {
  const q = (id, quiz, type, question, extra, i) => ({ id, quiz_id: quiz, type, question_type: type, question, question_text: question, points: 1, order_index: i, sort_order: i, created_at: "2026-01-01T00:00:00Z", ...extra });
  S.quizzes.push(
    { id: "uq", course_id: "cA", title: "QX_timed_quiz", is_published: true, time_limit_minutes: 10, release_scores_immediately: true },
    { id: "ub", course_id: "cA", title: "QX_bank_quiz", is_published: true, release_scores_immediately: true },
  );
  S.quiz_questions.push(
    q("uq1", "uq", "short_answer", "QX_question_essay", { points: 5 }, 0),
    q("uq2", "uq", "true_false", "QX_question_tf", { correct_answer: "True" }, 1),
    q("ub1", "ub", "short_answer", "QX_bank_fixed_essay", { points: 5 }, 0),
  );
  S.question_banks = [{ id: "ubank", school_id: "sA", course_id: "cA", name: "QX bank" }];
  S.question_bank_questions = [1, 2, 3, 4].map((n) => ({ id: `ubq${n}`, bank_id: "ubank", type: "multiple_choice", question: `QX_drawn_${n}`, options: MC("opt2"), correct_answer: "opt2", points: 1, position: n }));
  S.quiz_bank_draws = [{ id: "udraw", quiz_id: "ub", bank_id: "ubank", draw_count: 2 }];
  return S;
}

export async function quizJourneys(env) {
  const { ctx, check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, sessionFor, settle, SB_KEY } = env;
  const one = (q) => sql(q).trim();
  const shot = (page, name) => page.screenshot({ path: `${SHOTS}/quiz-${name}.png` }).catch(() => {});
  /** Seconds on the page's countdown. */
  const onScreen = async (page) => {
    const text = (await page.locator('[role="timer"]').first().innerText()).trim();
    const m = /(\d+):(\d\d)/.exec(text);
    if (!m) throw new Error(`no countdown on the page: "${text}"`);
    return Number(m[1]) * 60 + Number(m[2]);
  };
  /** Seconds the server still allows this student on this quiz. */
  const onServer = (who, quiz) => Number(one(`select extract(epoch from (a.started_at + make_interval(mins => q.time_limit_minutes) - now())) from quiz_attempts a join quizzes q on q.id = a.quiz_id where a.quiz_id = '${u(quiz)}' and a.student_id = '${u(who)}' and a.status = 'in_progress'`));
  const attempt = (who, quiz) => JSON.parse(one(`select coalesce((select row_to_json(a) from quiz_attempts a where a.quiz_id = '${u(quiz)}' and a.student_id = '${u(who)}' order by started_at desc limit 1), 'null')`));
  const clockAgrees = async (page, who, quiz, when) => {
    const [shown, real] = [await onScreen(page), onServer(who, quiz)];
    expect(Math.abs(shown - real) <= 3, `${when}: the page shows ${shown}s left, the server allows ${Math.round(real)}s`);
  };
  const openQuiz = async (who, quiz, { dev = "Desktop", init = null, session = null } = {}) => {
    const c = await newContext(dev);
    if (init) await c.addInitScript(init);
    if (session) await c.addInitScript(([key, s, id]) => { localStorage.setItem("sq_lang_chosen_" + id, "1"); if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(s)); }, [SB_KEY, session, u(who)]);
    else await signInScript(c, who);
    const page = await newPage(c);
    page.on("dialog", (d) => d.accept().catch(() => {})); // "leave the page?" on reload
    const requests = [];
    page.on("request", (r) => { const x = new URL(r.url()); if (x.pathname.startsWith("/api/") || x.pathname.includes("/auth/v1/token")) requests.push({ at: Date.now(), m: r.method(), p: x.pathname + x.search }); });
    await page.goto(`${BASE}/dashboard/student/quiz/${u(quiz)}`, { waitUntil: "load" });
    await settle(page, 800);
    return { c, page, requests };
  };
  const begin = async (page) => {
    await page.getByRole("button", { name: /^(start quiz|resume quiz)$/i }).click({ timeout: 15000 });
    await page.locator("textarea").first().waitFor({ timeout: 15000 });
  };
  const savedOnServer = async (page, who, quiz, text, what) => {
    const t0 = Date.now();
    for (;;) {
      if (JSON.stringify(attempt(who, quiz)?.answers ?? {}).includes(text)) return;
      if (Date.now() - t0 > 12000) throw new Error(`${what}: "${text}" never reached the server (${JSON.stringify(attempt(who, quiz)?.answers)})`);
      await page.waitForTimeout(300);
    }
  };

  await check("quiz: the countdown follows the server while typing steadily and after the tab was frozen; a reload resumes with the answers and the same clock", async () => {
    const { c, page } = await openQuiz("s1", "uq");
    try {
      const before = await page.locator("body").innerText();
      expect(/QX_timed_quiz/.test(before) && !/QX_question_essay|QX_question_tf/.test(before), "the start screen shows the questions before the clock starts");
      await begin(page);
      await clockAgrees(page, "s1", "uq", "at the start");
      // Fourteen seconds of steady typing: a key every 90 ms.
      await page.locator("textarea").first().click();
      await page.keyboard.type("QX_typed " + "steady typing keeps the clock honest ".repeat(4), { delay: 90 });
      await clockAgrees(page, "s1", "uq", "after 14 s of steady typing");
      await savedOnServer(page, "s1", "uq", "QX_typed", "autosave");
      // The tab frozen for 9 s (another app in front, the phone locked).
      const cdp = await c.newCDPSession(page);
      await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
      await new Promise((r) => setTimeout(r, 9000));
      await cdp.send("Page.setWebLifecycleState", { state: "active" });
      await page.waitForTimeout(1200);
      await clockAgrees(page, "s1", "uq", "after the tab was frozen for 9 s");
      // Reload mid-attempt.
      await page.reload({ waitUntil: "load" });
      await settle(page, 800);
      await begin(page);
      const back = await page.locator("textarea").first().inputValue();
      expect(back.startsWith("QX_typed steady typing"), `after a reload the answer box holds "${back.slice(0, 40)}"`);
      await clockAgrees(page, "s1", "uq", "after a reload");
      expect(Number(one(`select count(*) from quiz_attempts where quiz_id = '${u("uq")}' and student_id = '${u("s1")}'`)) === 1, "the reload started a second attempt");
      // Hand in.
      await page.getByRole("button", { name: /^submit quiz$/i }).first().click();
      await page.getByRole("alertdialog").getByRole("button", { name: /^submit quiz$/i }).click();
      await page.getByText("Quiz Submitted!").waitFor({ timeout: 15000 });
      const row = attempt("s1", "uq");
      expect(row.status === "submitted" && String(row.answers[u("uq1")]).startsWith("QX_typed"), `handed in: ${row.status} ${JSON.stringify(row.answers).slice(0, 80)}`);
      expect(!(await page.getByTestId("quiz-late-note").count()), "a hand-in in time is called late");
    } catch (e) { await shot(page, "clock"); throw e; } finally { await c.close(); }
  });

  await check("quiz: the session renewing mid-attempt (it does about hourly) leaves the quiz alone: the bank's questions, the typed answer and the page stay, and saving goes on with the new session", async () => {
    // A session with 2 min 20 s left: the auth client renews it when 90 s are
    // left, so about 50 s from now, well after the attempt has started.
    const s = await sessionFor("s1");
    const session = { ...s, refresh_token: `r:${u("s1")}`, expires_in: 140, expires_at: Math.floor(Date.now() / 1000) + 140 };
    const { c, page, requests } = await openQuiz("s1", "ub", { session });
    try {
      await begin(page);
      const numbers = () => page.locator('nav button[aria-label^="Question "]:visible').count();
      expect((await numbers()) === 3, `1 fixed + 2 drawn questions, the page shows ${await numbers()}`);
      await page.locator("textarea").first().click();
      await page.keyboard.type("QX_before_renewal");
      await page.evaluate(() => { document.querySelector("textarea").dataset.same = "1"; });
      const t0 = Date.now();
      expect(!requests.some((r) => /grant_type=refresh_token/.test(r.p)), "the session renewed before the attempt started (the test's premise)");
      const renewal = () => requests.find((r) => r.at >= t0 && /grant_type=refresh_token/.test(r.p));
      while (!renewal()) {
        if (Date.now() - t0 > 90000) throw new Error("the session was never renewed in 90 s (the test's premise)");
        await page.waitForTimeout(500);
      }
      const renewedAt = renewal().at;
      await page.waitForTimeout(2500);
      const reloads = requests.filter((r) => r.at >= renewedAt && r.m === "GET" && new RegExp(`/api/quizzes/${u("ub")}(/attempts)?$`).test(r.p));
      expect(reloads.length === 0, `the quiz was loaded again when the session renewed: ${reloads.map((r) => r.p).join(", ")}`);
      expect((await numbers()) === 3, `after the session renewed the page shows ${await numbers()} of the attempt's 3 questions`);
      expect(await page.evaluate(() => document.querySelector("textarea")?.dataset.same === "1"), "the quiz was taken off the screen and drawn again when the session renewed");
      expect((await page.locator("textarea").first().inputValue()) === "QX_before_renewal", "the typed answer changed");
      // Saving and handing in go on with the renewed session.
      await page.keyboard.type(" QX_after_renewal");
      await savedOnServer(page, "s1", "ub", "QX_after_renewal", "autosave after the renewal");
      const drawn = attempt("s1", "ub").drawn_question_ids;
      await page.getByRole("button", { name: /^submit quiz$/i }).first().click();
      await page.getByRole("alertdialog").getByRole("button", { name: /^submit quiz$/i }).click();
      await page.getByText("Quiz Submitted!").waitFor({ timeout: 15000 });
      const row = attempt("s1", "ub");
      expect(row.status === "submitted" && row.graded_answers.length === 3 && JSON.stringify(row.drawn_question_ids) === JSON.stringify(drawn), `handed in with its own questions: ${row.status} ${row.graded_answers.length}`);
    } catch (e) { await shot(page, "renewal"); throw e; } finally { await c.close(); }
  });

  await check("quiz: begun on a phone, carried on at a laptop: opening the phone again shows the laptop's newer answer, not the phone's old one on top of it", async () => {
    sql(`delete from quiz_attempts where student_id = '${u("s2")}'`);
    const a = await openQuiz("s2", "ub", { dev: "iPhone 13" });
    try {
      await begin(a.page);
      await a.page.locator("textarea").first().fill("QX_from_the_phone");
      await savedOnServer(a.page, "s2", "ub", "QX_from_the_phone", "the phone");
      await a.page.waitForTimeout(700);
      const id = attempt("s2", "ub").id;
      const r = await ctx.call("PATCH", `/quizzes/ub/attempts/${id}/answers`, "s2", { answers: { ub1: "QX_better_from_the_laptop" } });
      expect(r.status === 200, `the laptop's save: ${r.status}`);
      await a.page.reload({ waitUntil: "load" });
      await settle(a.page, 800);
      await begin(a.page);
      await a.page.waitForTimeout(2500);
      const shown = await a.page.locator("textarea").first().inputValue(), kept = JSON.stringify(attempt("s2", "ub").answers);
      expect(shown === "QX_better_from_the_laptop" && kept.includes("QX_better_from_the_laptop"), `the phone shows "${shown}" and the server now has ${kept}`);
      // Answered with no connection: still put back on top.
      await a.c.setOffline(true);
      await a.page.locator("textarea").first().fill("QX_typed_offline");
      await a.page.waitForTimeout(1500);
      await a.c.setOffline(false);
      await savedOnServer(a.page, "s2", "ub", "QX_typed_offline", "back online");
    } finally {
      await a.c.close();
    }
  });

  for (const dev of ["iPhone SE", "iPhone 13"]) await check(`quiz: scrolled to the end on a phone (${dev}), the last answer lies clear above the bar with Next and Submit`, async () => {
    sql(`delete from quiz_attempts where student_id = '${u("s2")}'`);
    const { c, page } = await openQuiz("s2", "ub", { dev });
    try {
      await begin(page);
      // A question longer than the screen.
      await page.locator("textarea").last().evaluate((e) => { e.style.height = `${innerHeight}px`; });
      await page.evaluate(() => { for (const e of [document.scrollingElement, ...document.querySelectorAll("main, [class*=overflow-y-auto]")]) e.scrollTop = e.scrollHeight; });
      await page.waitForTimeout(300);
      const at = await page.evaluate(() => {
        const bar = document.querySelector("[data-testid=quiz-action-bar]").getBoundingClientRect();
        const last = [...document.querySelectorAll("textarea")].at(-1).getBoundingClientRect();
        return { bar: bar.top, last: last.bottom, inside: bar.bottom <= innerHeight + 1 };
      });
      expect(at.inside, "the bar isn't on the screen");
      expect(at.last <= at.bar, `the answer ends at ${Math.round(at.last)}, the bar begins at ${Math.round(at.bar)}`);
    } catch (e) { await shot(page, "bar"); throw e; } finally { await c.close(); }
  });

  for (const [on, dev] of [["phone", "iPhone 13"], ["computer", undefined]]) await check(`quiz: time runs out with no connection (${on}): the page says so, keeps the answers, tries again calmly, and hands in by itself when the connection is back`, async () => {
    // Sue started on another device 9 min 45 s ago: 15 s are left.
    sql(`delete from quiz_attempts where quiz_id = '${u("uq")}' and student_id = '${u("s2")}'`);
    const started = await ctx.call("POST", "/quizzes/uq/attempts", "s2");
    expect(started.status === 201, `start: ${started.status}`);
    sql(`update quiz_attempts set started_at = now() - interval '9 minutes 45 seconds' where id = '${started.json.id}'`);
    const { c, page, requests } = await openQuiz("s2", "uq", { dev });
    try {
      await begin(page);
      await clockAgrees(page, "s2", "uq", `resuming on the ${on}`);
      await page.locator("textarea").first().click();
      await page.keyboard.type("QX_typed_just_before_the_signal_dropped");
      await c.setOffline(true);
      await page.getByText(/Time is up/).first().waitFor({ timeout: 25000 });
      const upAt = Date.now();
      await page.waitForTimeout(13000);
      const tries = requests.filter((r) => r.at >= upAt - 1500 && r.m === "PUT");
      const toasts = await page.evaluate(() => document.querySelectorAll("[data-sonner-toast]").length);
      expect(tries.length <= 3, `${tries.length} hand-ins were fired in 13 s without a connection`);
      expect(toasts <= 3, `${toasts} messages piled up on the screen`);
      expect(await page.getByTestId("quiz-time-up").isVisible(), "nothing on the page says the time is up and the answers are waiting to go");
      expect((await page.locator("textarea").first().inputValue()) === "QX_typed_just_before_the_signal_dropped", "the answer left the page");
      expect(attempt("s2", "uq").status === "in_progress", "handed in without a connection?");
      await c.setOffline(false);
      await page.getByText("Quiz Submitted!").waitFor({ timeout: 20000 });
      const row = attempt("s2", "uq");
      expect(row.status === "submitted" && row.answers[u("uq1")] === "QX_typed_just_before_the_signal_dropped", `after the connection came back: ${row.status} ${JSON.stringify(row.answers)}`);
    } catch (e) { await shot(page, "offline"); throw e; } finally { await c.close(); }
  });

  for (const [label, shift] of [["eleven minutes fast", 11 * 60000], ["eleven minutes slow", -11 * 60000]]) {
    await check(`quiz: a device whose clock is ${label} still shows the time the server allows, and nothing is handed in early`, async () => {
      const init = `(() => { const real = Date.now.bind(Date); Date.now = () => real() + (${shift}); })();`;
      const { c, page } = await openQuiz("s2", "uq", { init });
      try {
        await begin(page);
        await page.waitForTimeout(2500);
        expect(attempt("s2", "uq").status === "in_progress" && !(await page.getByText("Quiz Submitted!").count()), "the quiz was handed in the moment it started");
        await clockAgrees(page, "s2", "uq", `clock ${label}`);
      } catch (e) { await shot(page, "skew"); throw e; } finally { await c.close(); }
    });
  }
}

// ── Attendance: marks must never be left behind on the device ───────────────
export async function attendanceJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle } = env;
  const marks = () => Object.fromEntries(sql(`select student_id || '=' || status from attendance where course_id = '${u("cA")}'`).trim().split("\n").filter(Boolean).map((l) => l.split("=")));
  const openRoll = async (query = "") => {
    const c = await newContext("Desktop");
    await signInScript(c, "tA");
    const page = await newPage(c);
    page.on("dialog", (d) => d.accept().catch(() => {}));
    await page.goto(`${BASE}/dashboard/teacher/attendance?course=${u("cA")}${query}`, { waitUntil: "load" });
    await page.getByTestId("roll-row").first().waitFor({ timeout: 20000 });
    await settle(page, 600);
    return { c, page };
  };
  const tap = (page, student, status) => page.locator(`[data-testid="roll-row"][data-student="${u(student)}"]`).getByTestId(`mark-${status}`).click();
  const rollPut = /\/api\/courses\/[^/]+\/attendance\/roll$/;

  await check("attendance: a mark tapped while a save is on its way still reaches the school when the teacher moves to another day at once", async () => {
    const { c, page } = await openRoll();
    try {
      // A slow connection: every save takes three seconds to come back.
      await page.route(rollPut, async (route) => { if (route.request().method() === "PUT") await new Promise((r) => setTimeout(r, 3000)); await route.fallback(); });
      await tap(page, "s1", "present");
      await page.waitForTimeout(900); // the save of Sam's mark is on its way
      await tap(page, "s2", "absent");
      await page.getByRole("button", { name: /previous day/i }).click();
      await page.waitForTimeout(9000);
      const m = marks();
      expect(m[u("s1")] === "present", `Sam's mark: ${m[u("s1")]}`);
      expect(m[u("s2")] === "absent", `Sue was tapped absent while Sam's mark was being saved, then the teacher moved to yesterday: her mark is ${m[u("s2")] ?? "not on the server"}, and the page no longer shows it waiting`);
      const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_att_pending:")));
      expect(left.length === 0, `marks still waiting on the device: ${left}`);
    } catch (e) { await page.screenshot({ path: `${SHOTS}/att-inflight.png` }).catch(() => {}); throw e; } finally { await c.close(); }
  });

  await check("attendance: marks made with no connection are sent from whichever roll the teacher opens next, and the page says so until they are", async () => {
    const { c, page } = await openRoll();
    try {
      let down = true;
      await page.route(rollPut, async (route) => { if (down && route.request().method() === "PUT") return route.abort("internetdisconnected"); await route.fallback(); });
      await tap(page, "s1", "late");
      await tap(page, "s2", "absent");
      await page.waitForTimeout(1500);
      expect(Object.keys(marks()).length === 0, "saved without a connection?");
      // The teacher closes the page and next opens another day's roll (the saves still fail).
      const y = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      await page.goto(`${BASE}/dashboard/teacher/attendance?course=${u("cA")}&date=${y}`, { waitUntil: "load" });
      await page.getByTestId("roll-row").first().waitFor({ timeout: 20000 });
      await settle(page, 1200);
      const banner = page.getByTestId("att-waiting-elsewhere");
      expect(await banner.isVisible().catch(() => false), "two marks of another day are waiting on this device and nothing on the page says so");
      expect(/\b2\b/.test(await banner.innerText()), `the notice doesn't count them: ${await banner.innerText()}`);
      // The connection is back.
      down = false;
      await banner.getByRole("button").click();
      await page.waitForTimeout(2500);
      const m = marks();
      expect(m[u("s1")] === "late" && m[u("s2")] === "absent", `after the connection came back the marks made earlier are ${JSON.stringify(m)}`);
      expect(!(await banner.isVisible().catch(() => false)), "the notice stays after the marks were sent");
      const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sq_att_pending:")));
      expect(left.length === 0, `still on the device: ${left}`);
    } catch (e) { await page.screenshot({ path: `${SHOTS}/att-waiting.png` }).catch(() => {}); throw e; } finally { await c.close(); }
  });
}

// ── View as: the admin's way back, and the tabs that didn't start the view ──
export async function viewAsJourneys(env) {
  const { check, expect, u, BASE, SHOTS, newContext, newPage, signInScript, settle, SB_KEY } = env;
  const { gw } = await import("../realstack/gateway.mjs");
  const who = (page) => page.evaluate((key) => { try { return JSON.parse(localStorage.getItem(key))?.user?.id ?? null; } catch { return null; } }, SB_KEY);
  /** Ada (admin of Alpha) starts "View As" for Sam from the Users page. */
  const startView = async () => {
    const c = await newContext("Desktop");
    await signInScript(c, "adminA");
    await c.addInitScript((id) => localStorage.setItem("sq_lang_chosen_" + id, "1"), u("s1"));
    const page = await newPage(c);
    await page.goto(`${BASE}/dashboard/admin/users`, { waitUntil: "load" });
    await page.getByRole("tab", { name: /students/i }).click();
    const row = page.locator("tr", { hasText: "Sam One" }).first();
    await row.waitFor({ timeout: 20000 }).catch(async (e) => { await page.screenshot({ path: `${SHOTS}/viewas-users.png`, fullPage: true }).catch(() => {}); throw new Error(`the Users page has no row for Sam One (${page.url()}): ${(await page.locator("body").innerText().catch(() => "")).slice(-900).replace(/\s+/g, " ")} :: ${e.message.split("\n")[0]}`); });
    await row.getByRole("button").last().click();
    await page.getByRole("menuitem", { name: /^view as$/i }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /view as sam one/i }).click();
    await page.waitForURL(/\/dashboard\/student/, { timeout: 20000 });
    await page.getByRole("button", { name: /return to my account/i }).waitFor({ timeout: 15000 });
    await settle(page, 600);
    expect((await who(page)) === u("s1"), "the view didn't start");
    return { c, page };
  };

  await check("view as: a return that fails (bad connection) keeps the banner and the way back; trying again returns the admin to their own account", async () => {
    const { c, page } = await startView();
    try {
      let down = true;
      await page.route(/\/auth\/v1\/(user|token)/, async (route) => { if (down) return route.abort("internetdisconnected"); await route.fallback(); });
      await page.getByRole("button", { name: /return to my account/i }).click();
      await page.waitForTimeout(2500);
      const state = await page.evaluate(() => ({ saved: !!sessionStorage.getItem("sq_impersonation_admin_session"), path: location.pathname }));
      expect(await page.getByText(/viewing as/i).first().isVisible().catch(() => false), `after a failed return the "Viewing as" banner is gone: the admin is signed in as the student (${await who(page) === u("s1")}) with no way back`);
      expect(state.saved, "the admin's saved session was thrown away though it was never restored");
      expect((await who(page)) === u("s1"), "half returned");
      const said = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((e) => e.textContent).join(" | "));
      expect(/return to your account/i.test(said), `nothing told the admin the return failed: "${said}"`);
      down = false;
      await page.getByRole("button", { name: /return to my account/i }).click();
      await page.waitForURL(/\/dashboard\/admin/, { timeout: 20000 });
      await settle(page, 800);
      expect((await who(page)) === u("adminA"), "not back in the admin's account");
      const left = await page.evaluate(() => [sessionStorage.getItem("sq_impersonation_admin_session"), sessionStorage.getItem("sq_impersonation_target"), localStorage.getItem("sq_impersonation_marker")]);
      expect(left.every((v) => v === null) && !(await page.getByTestId("view-as-banner").count()), `view-as state left behind: ${JSON.stringify(left)}`);
      c.__problems.length = 0; // the cut connection is the point
    } catch (e) { await page.screenshot({ path: `${SHOTS}/viewas-return.png` }).catch(() => {}); throw e; } finally { await c.close(); }
  });

  await check("view as: the admin's other tab says whose account it now shows, and signing out there doesn't sign the student out of their own devices", async () => {
    const { c, page } = await startView();
    try {
      const other = await newPage(c);
      await other.goto(`${BASE}/dashboard/student`, { waitUntil: "load" });
      await settle(other, 1200);
      expect((await who(other)) === u("s1"), "the other tab shares the session");
      const banner = other.getByTestId("view-as-banner");
      expect(await banner.isVisible().catch(() => false), "the admin's other tab is now Sam's account and nothing on it says so");
      expect(/Sam One/.test(await banner.innerText()) && (await other.getByTestId("view-as-other-tab").count()) === 1 && (await other.getByTestId("view-as-return").count()) === 0, `the other tab's banner: ${await banner.innerText().catch(() => "")}`);
      gw.logouts.length = 0;
      await other.getByRole("button", { name: /^sign out$/i }).last().click();
      await other.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 15000 });
      await other.waitForTimeout(800);
      const global = gw.logouts.filter((l) => l.userId === u("s1") && l.scope === "global");
      expect(global.length === 0, `signing out of the other tab ended Sam's sessions everywhere (${JSON.stringify(gw.logouts)})`);
      expect((await other.evaluate(() => localStorage.getItem("sq_impersonation_marker"))) === null, "the marker stays after signing out");
      c.__problems.length = 0;
    } catch (e) { await page.screenshot({ path: `${SHOTS}/viewas-tabs.png` }).catch(() => {}); throw e; } finally { await c.close(); }
  });
}
