// Video calls, on screen: they open on Jitsi's own page in their own tab.
// meet.jit.si refuses to be shown in a frame ("refused to connect"), so here it answers like that too.
// `UI_FILTER="video calls:" pnpm test:ui`.
import path from "node:path";

export async function callJourneys(env) {
  const { check, expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, audit } = env;
  let cA; const ch = "cccc0001-0000-4000-8000-000000000001";
  const open = async (who, p, dev, lang = "en") => {
    const c = await newContext(dev, { lang });
    let page; c.asked = []; // what was asked of Jitsi: [address, inside a frame?]
    await c.route("https://meet.jit.si/**", (r) => {
      c.asked.push([r.request().url(), r.request().headers()["sec-fetch-dest"] === "iframe" || page?.frames().some((f) => f.url().includes("jit.si")) === true]);
      return r.fulfill({ contentType: "text/html", headers: { "x-frame-options": "SAMEORIGIN" }, body: "<title>Jitsi</title>room" });
    });
    await signInScript(c, who);
    page = await newPage(c);
    await page.goto(BASE + p, { waitUntil: "load" });
    await settle(page, 1200);
    return { c, page };
  };
  /** Taps it, and gives the address of the tab that opens. */
  const tabOf = async (c, press) => {
    const [tab] = await Promise.all([c.waitForEvent("page", { timeout: 8000 }), press()]);
    await tab.waitForLoadState();
    const at = tab.url();
    await tab.close();
    return at;
  };
  const noFrames = (c, what) => expect(c.asked.length > 0 && c.asked.every(([, framed]) => !framed), `${what}: Jitsi asked ${JSON.stringify(c.asked)}`);
  const room = () => sql(`select room_name from video_sessions where course_id = '${cA}' and is_active order by started_at desc limit 1`).trim();
  const clean = () => { cA = u("cA"); sql(`update courses set teacher_id = '${u("tA")}' where id = '${cA}'; insert into course_enrollments (course_id, student_id, status) values ('${cA}', '${u("s1")}', 'active') on conflict (course_id, student_id) do update set status = 'active'`); sql(`delete from video_sessions where course_id = '${cA}'; delete from chat_calls where channel_id = '${ch}'`); };

  for (const [dev, lang] of [["iPhone SE", "es"], ["Desktop", "en"]]) {
    await check(`video calls: a teacher starts a class, leaves the page and comes back to the same room, and ends it for the students (${dev}, ${lang})`, async () => {
      clean();
      const t = await open("tA", "/dashboard/teacher", dev, lang);
      try {
        await t.page.getByTestId(`start-live-${cA}`).filter({ visible: true }).first().click({ timeout: 10000 });
        await t.page.getByTestId("open-call").waitFor({ timeout: 8000 });
        const mine = room();
        expect((await tabOf(t.c, () => t.page.getByTestId("open-call").click())) === `https://meet.jit.si/${mine}`, "the teacher's tab is another room");
        await audit(t.page, t.c, "the class started from the dashboard", { phone: dev !== "Desktop" });
        await t.page.screenshot({ path: path.join(SHOTS, `calls-teacher-${dev.replace(/ /g, "")}.png`) });
        // The course page knows the class that runs: no second room.
        await t.page.goto(`${BASE}/dashboard/teacher/courses/${cA}`, { waitUntil: "load" });
        await t.page.getByRole("tab", { name: /video/i }).click({ timeout: 10000 });
        await t.page.getByTestId("open-call").waitFor({ timeout: 8000 });
        expect((await t.page.getByTestId("open-call").getAttribute("href")) === `https://meet.jit.si/${mine}` && room() === mine, "a second room");

        const s = await open("s1", `/dashboard/student/courses/${cA}/video`, dev, lang);
        expect((await tabOf(s.c, () => s.page.getByTestId("open-call").click({ timeout: 8000 }))) === `https://meet.jit.si/${mine}`, "the student's tab is another room");
        await audit(s.page, s.c, "the student's class page", { phone: dev !== "Desktop" });
        await t.page.getByTestId("end-live-class").click();
        await t.page.getByTestId("end-live-class").waitFor({ state: "detached", timeout: 8000 });
        expect(room() === "", "the class still runs");
        await s.page.reload({ waitUntil: "load" });
        await s.page.getByTestId("no-live-class").waitFor({ timeout: 8000 });
        noFrames(t.c, "teacher"); noFrames(s.c, "student");
        await s.c.close();
      } finally { await t.page.screenshot({ path: path.join(SHOTS, `calls-last-${dev.replace(/ /g, "")}.png`) }).catch(() => {}); await t.c.close(); clean(); }
    });

    await check(`video calls: a chat call opens in its own tab for who starts it and who joins, in the same room (${dev}, ${lang})`, async () => {
      clean();
      sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${ch}', '${u("sA")}', 'QX call', 'private', '${u("tA")}') on conflict do nothing;
           insert into chat_channel_members (channel_id, user_id) values ('${ch}', '${u("tA")}'), ('${ch}', '${u("s1")}') on conflict do nothing`);
      const a = await open("tA", `/chat?channel=${ch}`, dev, lang);
      let b;
      try {
        await a.page.getByTestId("start-call").click({ timeout: 10000 });
        const first = await tabOf(a.c, () => a.page.getByTestId("open-call").click({ timeout: 8000 }));
        await audit(a.page, a.c, "a chat call", { phone: dev !== "Desktop" });
        await a.page.screenshot({ path: path.join(SHOTS, `calls-chat-${dev.replace(/ /g, "")}.png`) });
        b = await open("s1", `/chat?channel=${ch}`, dev, lang);
        const second = await tabOf(b.c, () => b.page.getByTestId("join-call").click({ timeout: 10000 }));
        expect(first === second && /^https:\/\/meet\.jit\.si\/solomonquest-chat-/.test(first), `two rooms: ${first} ${second}`);
        await b.page.getByTestId("open-call").waitFor({ timeout: 8000 }); // the way back in, for a phone that blocked the tab
        // Who joined leaves: the call goes on, and they can come back. Who started it ends it.
        await b.page.getByTestId("leave-call").click(); await b.page.getByTestId("join-call").waitFor({ timeout: 8000 });
        expect(sql(`select status from chat_calls where channel_id = '${ch}'`).trim() === "active", "the first to leave ended it for everyone");
        await a.page.getByTestId("leave-call").click(); await a.page.getByTestId("start-call").waitFor({ timeout: 8000 }); await settle(a.page, 500);
        expect(sql(`select status from chat_calls where channel_id = '${ch}'`).trim() === "ended", "who started it can't end it");
        noFrames(a.c, "who started"); noFrames(b.c, "who joined");
      } finally { await b?.c.close(); await a.c.close(); clean(); sql(`delete from chat_channel_members where channel_id = '${ch}'; delete from chat_channels where id = '${ch}'`); }
    });
  }
}
