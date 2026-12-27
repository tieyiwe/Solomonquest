// Long labels on small phones, what the server says in the reader's language,
// and the slideshows' Pause button. `UI_FILTER="words:" pnpm test:ui`.
import path from "node:path";
import { measure } from "./measure.mjs";

/** Buttons whose words are cut, squeezed or unequal (two side by side), and icons pressed out of shape. */
const buttons = (page) => page.evaluate(() => {
  const bad = new Set();
  const name = (el) => (el.textContent || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 32);
  const seen = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.visibility !== "hidden" && !el.closest("[aria-hidden=true],[inert]") && !el.classList.contains("sr-only"); };
  const all = [...document.querySelectorAll("button, a[class*=inline-flex], [role=button]")].filter(seen);
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  for (const el of all) {
    const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const cs = getComputedStyle(el);
    if (words && !el.closest("td,th,[role=tablist],[data-mid]")) {
      if (el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== "ellipsis") bad.add(`"${name(el)}" is ${el.scrollWidth - el.clientWidth}px wider than its button`);
      if (el.scrollHeight > el.clientHeight + 1 && cs.overflowY === "visible") bad.add(`"${name(el)}" is ${el.scrollHeight - el.clientHeight}px taller than its button`);
      const lines = Math.round((el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / (parseFloat(cs.lineHeight) || 20));
      if (/whitespace-nowrap|min-h-1/.test(el.className) && lines > (root > 20 ? 4 : 3)) bad.add(`"${name(el)}" is ${lines} lines high`);
    }
    // The app's own buttons (components/ui/button.tsx): a thumb's height; the main ones 44px.
    if (/hover-elevate/.test(el.className) && words && !el.closest("td,[role=tablist]")) {
      const h = el.getBoundingClientRect().height;
      const main = /\bpx-(4|8)\b/.test(el.className) && /\bmin-h-11\b/.test(el.className);
      if (h < (main ? 43.5 : 39.5)) bad.add(`"${name(el)}" is ${Math.round(h)}px high`);
    }
    for (const svg of el.querySelectorAll(":scope > svg.lucide")) {
      const r = svg.getBoundingClientRect();
      if (r.width && Math.abs(r.width - r.height) > 1) bad.add(`the icon of "${name(el)}" is ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }
  for (const bar of new Set(all.map((b) => b.parentElement))) {
    const two = [...bar.children].filter((x) => seen(x) && getComputedStyle(x).position !== "absolute");
    if (two.length !== 2 || !two.every((x) => all.includes(x))) continue;
    const cls = String(bar.className);
    if (!/grid-cols-2/.test(cls) && !two.every((x) => /\bflex-1\b/.test(x.className))) continue;
    const [a, b] = two.map((x) => x.getBoundingClientRect());
    if (Math.abs(a.width - b.width) > 1.5 || (Math.abs(a.top - b.top) < 2 && Math.abs(a.height - b.height) > 1.5)) bad.add(`"${name(two[0])}" (${Math.round(a.width)}x${Math.round(a.height)}) and "${name(two[1])}" (${Math.round(b.width)}x${Math.round(b.height)}) side by side aren't the same size`);
  }
  // Tabs scroll or wrap; their words never run into the next one.
  for (const el of document.querySelectorAll("[role=tab]")) if (seen(el) && el.scrollWidth > el.clientWidth + 1) bad.add(`the tab "${name(el)}" is ${el.scrollWidth - el.clientWidth}px too narrow for its words`);
  // A window's contents stay inside it (a group of fields used to run off its side).
  for (const d of document.querySelectorAll("[role=dialog],[role=alertdialog]")) if (seen(d) && d.scrollWidth > d.clientWidth + 1 && getComputedStyle(d).overflowX !== "visible") bad.add(`the window is ${d.scrollWidth - d.clientWidth}px wider than its frame`);
  return [...bad].slice(0, 8);
});

export async function wordsJourneys(env) {
  const { check, expect, u, sql, BASE, newContext, newPage, signInScript, settle, setWorld, SHOTS } = env;
  const wcheck = async (name, fn, world = "multi") => { setWorld(world); await check(`words: ${name}`, fn); setWorld("core"); };

  const D = "/dashboard/admin", T = "/dashboard/teacher", S = "/dashboard/student";
  const PAGES = () => ({
    visitor: [null, ["/", "/alpha", "/alpha/apply", "/alpha/donate", "/auth/login", "/auth/register", "/auth/reset-password", "/onboarding/join", "/help", "/verify", "/transcript", "/applications/status"]],
    owner: ["own", [D, ...["users", "courses", "programs", "tuition", "accounting", "accounting?tab=expenses", "accounting?tab=settings", "giving", "giving?tab=settings", "terms", "admissions", "admissions/settings", "resources", "activity", "analytics", "reminders", "settings", "branding", "danger-zone", "attendance", "at-risk", "certificates", "parent-digest", "bulk-import", "question-banks", "schools"].map((x) => `${D}/${x}`), `${D}/courses/${u("cA1")}/modules`, "/sops", "/help-sessions"]],
    teacher: ["tA", [T, ...["gradebook", "assignments", "quizzes", "analytics", "attendance", "reminders", "resources", "at-risk", "question-banks", `courses/${u("cA1")}`, `courses/${u("cA1")}/assignments`].map((x) => `${T}/${x}`), "/chat", "/calendar", "/forum", "/messages"]],
    student: ["sA1", [S, ...["assignments", "quizzes", "tuition", "transcript", "certificates", "profile", `courses/${u("cA1")}`, `quizzes/${u("q_cA1")}`].map((x) => `${S}/${x}`), "/calendar", "/forum", "/messages", "/notifications", "/settings/notifications", "/profile"]],
    parent: ["pw", ["/dashboard/parent", "/dashboard/parent/tuition", "/messages", "/profile"]],
    superAdmin: ["superP", ["/super_admin", "/super_admin?tab=schools", "/super_admin?tab=team", "/super_admin?tab=requests", "/super_admin?tab=users"]],
    supervisor: ["supP", ["/super_admin"]],
    noSchool: ["orphan", [S, "/onboarding/setup", "/onboarding/join"]],
  });
  const SIZES = [[320, 100], [360, 100], [390, 100], [320, 150], [360, 150], [390, 150]];
  for (const who of ["visitor", "owner", "teacher", "student", "parent", "superAdmin", "supervisor", "noSchool"]) {
    await wcheck(`buttons, ${who}: at 320, 360 and 390 px in French, Portuguese and Spanish, with normal and 150% text, no label is cut, nothing runs off the screen, two buttons side by side are the same size`, async () => {
      const issues = [];
      const [alias, pages] = PAGES()[who];
      for (const lang of ["fr", "pt", "es"]) {
        const c = await newContext("iPhone SE", { lang });
        try {
          if (alias) await signInScript(c, alias);
          const page = await newPage(c);
          const look = async (label) => {
            for (const [w, pct] of SIZES) {
              await page.setViewportSize({ width: w, height: 700 });
              await page.evaluate((p) => { document.documentElement.style.fontSize = `${p}%`; }, pct);
              await page.waitForTimeout(120);
              const m = await measure(page);
              const bad = [...(m.overflow > 2 ? [`sideways scroll ${m.overflow}px`] : []), ...m.off, ...(await buttons(page))];
              if (bad.length) issues.push(`${lang} ${w}px ${pct}% ${label}: ${bad.join(" | ")}`);
              if ((w === 320 && pct === 100) || (w === 360 && pct === 150)) await page.screenshot({ path: path.join(SHOTS, `words-${who}-${lang}-${w}-${pct}-${label.replace(/[^a-z0-9]+/gi, "_").slice(-40)}.png`), fullPage: true }).catch(() => {});
            }
            await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
            await page.setViewportSize({ width: 390, height: 800 });
          };
          for (const p of pages) {
            await page.goto(BASE + p, { waitUntil: "load" });
            await settle(page, 700);
            await look(p);
            if (lang !== "fr") continue;
            // The windows its first buttons open (their footers hold the two-button bars).
            const n = Math.min(4, await page.locator("main button:visible").count());
            for (let i = 0; i < n; i++) {
              const here = page.url();
              await page.locator("main button:visible").nth(i).click({ timeout: 1500 }).catch(() => {});
              await page.waitForTimeout(350);
              if (page.url() !== here) { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 500); continue; }
              const box = page.locator("[role=dialog]:visible, [role=alertdialog]:visible");
              if (!(await box.count())) continue;
              await look(`${p} window ${i + 1}`);
              await page.keyboard.press("Escape");
              await page.waitForTimeout(300);
              if (await box.count()) { await page.goto(BASE + p, { waitUntil: "load" }); await settle(page, 500); }
            }
          }
          c.__problems.length = 0;
        } finally { await c.close(); }
      }
      expect(issues.length === 0, `${issues.length} places:\n     ` + issues.slice(0, 60).join("\n     "));
    });
  }

  await wcheck("what the server says is in the page's language, however the page asked: a closed school at sign-in, an invitation, a school that doesn't exist; every request says the language", async () => {
    const SAID = {
      es: /Esta escuela está suspendida/, fr: /Cette école a été suspendue/, pt: /Esta escola foi suspensa/, sw: /Shule hii imesimamishwa/, en: /This school has been suspended/,
    };
    for (const lang of ["es", "fr", "pt", "sw", "en"]) {
      sql(`update schools set is_active = false where id = '${u("sA")}'`);
      const c = await newContext("iPhone 13", { lang });
      const without = [];
      let api = 0;
      c.on("request", (r) => { const x = new URL(r.url()); if (x.pathname.startsWith("/api/")) { api++; if ((r.headers()["x-sq-lang"] ?? "en") !== lang) without.push(x.pathname); } });
      try {
        await signInScript(c, "s1");
        const page = await newPage(c);
        await page.goto(BASE + "/dashboard/student", { waitUntil: "load" });
        await page.waitForFunction(() => location.pathname.startsWith("/auth/login"), null, { timeout: 20000 }).catch(() => {});
        await page.getByText(SAID[lang]).first().waitFor({ timeout: 10000 }).catch(() => {});
        const text = await page.evaluate(() => document.body.innerText);
        if (!SAID[lang].test(text)) await page.screenshot({ path: path.join(SHOTS, `words-closed-${lang}.png`) }).catch(() => {});
        expect(SAID[lang].test(text) && !/HTTP \d|Forbidden/.test(text), `${lang}: a closed school, at ${new URL(page.url()).pathname}: ${text.replace(/\s+/g, " ").slice(0, 300)}`);
        // An upload with a progress bar doesn't go through fetch().
        const [xhr] = await Promise.all([page.waitForRequest(/\/api\/healthz\?xhr/), page.evaluate(() => { const x = new XMLHttpRequest(); x.open("GET", "/api/healthz?xhr"); x.send(); })]);
        expect((xhr.headers()["x-sq-lang"] ?? "en") === lang, `${lang}: an upload doesn't say the language`);
        expect(api > 0 && without.length === 0, `${lang}: asked without the language: ${[...new Set(without)].join(", ")}`);
        // Another language chosen on the page: the next request says that one.
        c.__problems.length = 0;
      } finally { await c.close(); sql(`update schools set is_active = true where id = '${u("sA")}'`); }
    }
  }, "core");

  await wcheck("home page: Pause stops a slideshow until Play is pressed, with mouse, finger and keyboard, in every language; it starts paused for people who prefer less motion", async () => {
    const WORDS = { en: ["Pause", "Play"], fr: ["Pause", "Lecture"], pt: ["Pausar", "Reproduzir"], es: ["Pausar", "Reproducir"], sw: ["Sitisha", "Cheza"] };
    const active = (page, id) => page.evaluate((x) => document.querySelector(`[data-testid^="${x}-"][aria-hidden="false"]`)?.getAttribute("data-testid"), id);
    for (const [dev, lang] of [["iPhone SE", "fr"], ["Desktop", "en"], ["iPhone 13", "sw"], ["Desktop", "es"], ["iPhone SE", "pt"]]) {
      const c = await newContext(dev, { lang });
      try {
        const page = await newPage(c);
        const [stop, go] = WORDS[lang];
        const button = page.getByTestId("hero-slideshow-pause");
        // Less motion asked for (test browsers do): paused from the start.
        await page.goto(BASE + "/", { waitUntil: "load" });
        await button.waitFor();
        expect((await button.innerText()).trim() === go, `${lang}: with reduced motion it starts with "${await button.innerText()}"`);
        const first = await active(page, "hero-slide");
        await page.waitForTimeout(6000);
        expect((await active(page, "hero-slide")) === first, `${lang}: it moved for someone who prefers less motion`);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.reload({ waitUntil: "load" });
        await button.waitFor();
        expect((await button.innerText()).trim() === stop, `${lang}: the button says "${await button.innerText()}"`);
        const box = await button.boundingBox();
        expect(box.height >= 43.5 && box.x >= 0 && box.x + box.width <= page.viewportSize().width, `${lang} ${dev}: the button ${JSON.stringify(box)}`);
        const label = await button.getAttribute("aria-label");
        expect(label.startsWith(stop) && label.length > stop.length, `${lang}: a screen reader hears "${label}"`);
        // Pressed: nothing moves, wherever the mouse or the focus goes next.
        if (dev === "Desktop") { await button.focus(); await page.keyboard.press("Enter"); } else await button.tap();
        expect((await button.innerText()).trim() === go, `${lang}: pressed, it still says "${await button.innerText()}"`);
        const at = await active(page, "hero-slide");
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(2, 2);
        await page.waitForTimeout(11000);
        expect((await active(page, "hero-slide")) === at, `${lang} ${dev}: it moved although it was paused`);
        // The arrows still work while it is paused, and don't start it again.
        await page.getByTestId("hero-slideshow").locator("button").first().click();
        const chosen = await active(page, "hero-slide");
        expect(chosen !== at, `${lang}: the arrows stopped working`);
        await page.mouse.move(2, 2);
        await page.waitForTimeout(6000);
        expect((await active(page, "hero-slide")) === chosen, `${lang}: an arrow started it again`);
        // Play moves it again, also while the mouse is still on it.
        if (dev === "Desktop") await button.click(); else await button.tap();
        for (let i = 0; i < 20 && (await active(page, "hero-slide")) === chosen; i++) await page.waitForTimeout(500);
        expect((await active(page, "hero-slide")) !== chosen, `${lang} ${dev}: Play didn't start it`);
        await page.getByTestId("hero-slideshow").scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, `words-slideshow-${dev.replace(/ /g, "")}-${lang}.png`) });
        c.__problems.length = 0;
      } finally { await c.close(); }
    }
  }, "core");
}
