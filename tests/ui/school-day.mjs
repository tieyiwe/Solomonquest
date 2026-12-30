// The school's time zone on the real pages: Settings offers the device's zone and never
// sets it by itself, the list is searchable, and "today" on every page is the school's.
// `UI_FILTER="school day:" pnpm test:ui`.
import path from "node:path";

export async function schoolDayJourneys(env) {
  const { expect, u, sql, BASE, SHOTS, newContext, newPage, signInScript, settle, setWorld } = env;
  // The world is chosen before the check starts (that is when it is seeded) and put back for the next file.
  const check = async (name, fn) => { setWorld("multi"); await env.check(name, fn); setWorld("core"); };
  const saved = () => sql(`select coalesce(time_zone, '-') from schools where id = '${u("sA")}'`).trim();
  const open = async (dev, lang, tz, who, url) => {
    const c = await newContext(dev, { lang, tz });
    await signInScript(c, who);
    const page = await newPage(c);
    await page.goto(BASE + url, { waitUntil: "load" });
    await settle(page, 1200);
    return { c, page };
  };
  const fits = async (page) => { const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); expect(w[0] <= w[1] + 1, "sideways: " + w.join()); };

  for (const [dev, lang, save] of [["iPhone SE", "es", "Guardar cambios"], ["Desktop", "en", "Save Changes"], ["iPhone SE", "fr", null]]) {
    await check(`school day: Settings offers the device's time zone, saves only what was chosen, and the list is searched by city (${dev}, ${lang})`, async () => {
      sql(`update schools set time_zone = null where id = '${u("sA")}'`);
      const { c, page } = await open(dev, lang, "America/Los_Angeles", "adminA", "/dashboard/admin/settings?tab=school");
      const card = page.getByTestId("school-time-zone-card");
      await card.waitFor({ timeout: 8000 }); await card.scrollIntoViewIfNeeded();
      await fits(page);
      expect(/America\/Los Angeles/.test(await card.getByTestId("school-time-zone-suggest").innerText()), "the device's zone isn't offered");
      const text = await card.innerText();
      expect(!/admin\.settings|common\.|\{\{/.test(text), "raw text: " + text);
      await card.screenshot({ path: path.join(SHOTS, `school-day-${dev.replace(/ /g, "")}-${lang}.png`) });
      const button = save ? page.getByRole("button", { name: save }) : page.locator("button:has(svg)").filter({ hasText: /Enregistrer/ });
      const press = async () => { await Promise.all([page.waitForResponse((r) => /\/schools\//.test(r.url()) && r.request().method() === "PATCH", { timeout: 8000 }), button.first().click()]); await settle(page, 500); };
      await press();
      expect(saved() === "-", "set without being chosen: " + saved());
      await card.getByTestId("school-time-zone-suggest").click();
      expect(saved() === "-", "saved before Save");
      expect(/\d/.test(await card.getByTestId("school-time-zone-now").innerText()), "the time at the school isn't shown");
      await press();
      expect(saved() === "America/Los_Angeles", "saved " + saved());
      await card.getByTestId("time-zone-select").click();
      const list = page.locator("[cmdk-root]");
      await list.locator("input").fill("tokyo");
      await list.locator("[cmdk-item]").filter({ hasText: "Asia/Tokyo" }).click({ timeout: 4000 });
      await press();
      expect(saved() === "Asia/Tokyo", "the list saved " + saved());
      await card.getByTestId("time-zone-select").click();
      await list.locator("[cmdk-item]").first().click();
      await press();
      expect(saved() === "-", "not cleared: " + saved());
      await c.close();
    });
  }

  await check("school day: 'today' in Accounting is the school's, not the device's", async () => {
    // One of these two always has another day than the device (UTC).
    const [zone, day] = sql(`select z || ' ' || ((now() at time zone z)::date) from unnest(array['Pacific/Kiritimati', 'Etc/GMT+12']) z where (now() at time zone z)::date <> (now() at time zone 'UTC')::date limit 1`).trim().split(" ");
    sql(`update schools set time_zone = '${zone}' where id = '${u("sA")}'`);
    try {
      const { c, page } = await open("Desktop", "en", "UTC", "adminA", "/dashboard/admin/accounting");
      const values = await page.locator('input[type="date"]').evaluateAll((els) => els.map((e) => e.value));
      expect(values.includes(day), `${zone}: ${values.join()} instead of ${day}`);
      await c.close();
    } finally { sql(`update schools set time_zone = null where id = '${u("sA")}'`); }
  });

  await check("school day: the form for a new school shows the device's time zone, to be changed or cleared", async () => {
    const { c, page } = await open("iPhone SE", "pt", "America/Sao_Paulo", "orphan", "/onboarding/setup");
    const field = page.getByTestId("time-zone-select");
    await field.waitFor({ timeout: 8000 }); await field.scrollIntoViewIfNeeded();
    expect(/America\/Sao Paulo/.test(await field.innerText()), "shows " + (await field.innerText()));
    await fits(page);
    await page.screenshot({ path: path.join(SHOTS, "school-day-setup.png") });
    await c.close();
  });
}
