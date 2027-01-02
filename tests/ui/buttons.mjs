// Every button on every page, pressed by the person who has it, with a server that refuses every
// change (503). `UI_FILTER="buttons:" pnpm test:ui`.
//   - a button that does nothing at all is dead
//   - a box that opens has a name, takes the keyboard, closes on Escape and gives the keyboard back
//   - a change the server refused is said so (a toast, an alert), never quietly "done"
// tests/ui/walk.mjs gives the people, their pages and the tabs.
export const LEAVES = /sign out|log out|d[ée]connexion|toka|exit (school|view)|quitter|print|imprimer|chapisha/i;

/** What `page` does when each of its buttons is pressed: a list of what is wrong. */
export async function pressAll({ page, c, url, settle, max = 40, shell = new Set() }) {
  const bad = [], seen = new Set();
  if (process.env.BUTTONS_SLOW) await (await c.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.BUTTONS_SLOW) }); // as on a busy machine
  await page.route((x) => /^\/(api|rest|storage)\//.test(x.pathname), (r) => (r.request().method() === "GET" ? r.fallback() : r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Service temporarily unavailable. Please try again."}' })));
  await page.addInitScript(() => {
    window.__did = 0;
    for (const [o, k] of [[window, "open"], [window, "print"], [navigator.clipboard ?? {}, "writeText"]]) try { o[k] = () => { window.__did++; return Promise.resolve(); }; } catch { /* not here */ }
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () { window.__did++; if (this.type !== "file") click.call(this); };
    HTMLInputElement.prototype.showPicker = function () { window.__did++; };
    const a = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { window.__did++; if (!this.download) a.call(this); };
  });
  const asked = [];
  page.on("request", (r) => { const x = new URL(r.url()); if (/^\/(api|rest|storage)\//.test(x.pathname) && !/presence|heartbeat|activity\/|\/locate|typing|\/seen|realtime|channels\/[^/]+\/read$|chat\/translate$|video\/sessions\/[^/]+\/join$/.test(x.pathname)) asked.push(`${r.method()} ${x.pathname}`); });
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  page.on("filechooser", () => {});
  // A move the last button started may still be under way and stops this one: asked again.
  const go = () => page.goto(url, { waitUntil: "load" });
  const moves = [];
  page.on("request", (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) moves.push(r.url()); });
  const start = async () => {
    for (let i = 1; ; i++) {
      try { await go(); break; } catch (e) {
        if (!/ERR_ABORTED|interrupted by another/.test(String(e))) throw e;
        if (i === 6) throw new Error(`${e.message.split("\n")[0]} (on its way: ${moves.slice(-4).join(" , ")})`);
        if (process.env.UI_MOVES) console.log("interrupted by", moves.slice(-3).join(" , "));
        await page.waitForTimeout(400 * i);
      }
    }
    await settle(page, 700);
  };
  /** The visible, enabled buttons (with their names), in a box when one is open. */
  const list = () => page.evaluate(() => {
    const box = [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].filter((e) => e.getClientRects().length).at(-1);
    const from = box ?? document;
    window.__buttons = [...from.querySelectorAll("button,[role=button],[role=tab],[role=switch],[role=checkbox],[role=combobox],summary")].filter((b) => {
      const cs = getComputedStyle(b);
      return b.getClientRects().length && cs.visibility !== "hidden" && cs.pointerEvents !== "none" && !b.disabled && b.getAttribute("aria-disabled") !== "true" && !b.closest("[aria-hidden=true],[inert]") && !b.closest("nav,[data-testid=mobile-tabbar]");
    });
    const name = (b) => (b.getAttribute("aria-label") || b.innerText || b.title || b.id || b.getAttribute("aria-labelledby") || "?").replace(/\s+/g, " ").trim().slice(0, 60);
    // One of each: the same button on every row of a list is pressed once.
    return window.__buttons.map((b, i) => ({ i, name: name(b), key: `${b.getAttribute("role") ?? "button"}:${b.dataset.testid?.replace(/[0-9a-f-]{30,}/g, "") ?? ""}:${name(b).replace(/\d+/g, "#").replace(/QX_\S+|(?<= )\p{Lu}\w+ \p{Lu}\w+$/gu, "X")}`, on: b.getAttribute("aria-selected") === "true" || b.getAttribute("aria-pressed") === "true" || b.getAttribute("aria-current") === "true" || b.getAttribute("data-state") === "on" || (b.getAttribute("role") === "radio" && b.getAttribute("aria-checked") === "true"), bar: !b.closest("main,[role=dialog],[role=alertdialog]") }));
  });
  const press = async (b, where) => {
    if (seen.has(where + b.key) || LEAVES.test(b.name) || b.on) return "skip";
    seen.add(where + b.key);
    // The bars around the page are the same on every page: once per person.
    if (b.bar && !where) { if (shell.has(b.key)) return "skip"; shell.add(b.key); }
    const was = page.url();
    asked.length = 0;
    await page.evaluate((i) => {
      window.__changed = 0; window.__did = 0; window.__openerText = null;
      window.__watch?.disconnect();
      window.__watch = new MutationObserver((l) => { window.__changed += l.filter((m) => m.type !== "attributes" || !/^(class|style|tabindex|data-focus-visible-added)$/.test(m.attributeName)).length; });
      const b = window.__buttons[i];
      window.__opener = b;
      b.scrollIntoView({ block: "center" });
      window.__top = scrollY;
      window.__values = [...document.querySelectorAll("input,textarea,select")].map((e) => e.value + e.checked).join("|");
    }, b.i);
    const h = await page.evaluateHandle((i) => window.__buttons[i], b.i);
    await page.evaluate(() => window.__watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }));
    if (!(await h.asElement()?.click({ timeout: 1500 }).then(() => true, () => false))) return "skip";
    await page.waitForTimeout(450);
    if (page.url() !== was) return "left";
    const r = await page.evaluate(() => {
      const box = [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].filter((e) => e.getClientRects().length).at(-1);
      const label = box && (box.getAttribute("aria-label") || (box.getAttribute("aria-labelledby") ?? "").split(" ").map((i) => document.getElementById(i)?.innerText ?? "").join(" ")).trim();
      return { changed: window.__changed, did: window.__did, moved: Math.abs(scrollY - window.__top) > 5, box: !!box, label, inside: !!box?.contains(document.activeElement), menu: !!document.querySelector("[role=menu],[role=listbox]"), focus: document.activeElement?.tagName, invalid: !!document.querySelector("input:invalid,textarea:invalid,select:invalid") && document.activeElement?.matches("input,textarea,select") };
    }).catch(() => null);
    if (!r) return "left";
    const writes = asked.filter((x) => !x.startsWith("GET"));
    if (!r.changed && !r.did && !r.moved && !asked.length && !r.box && !r.menu && !r.invalid) bad.push(`${where}"${b.name}" does nothing`);
    if (writes.length) {
      await page.waitForTimeout(900);
      const said = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast],[role=alert],[role=status],[aria-live]")].map((e) => e.innerText.trim()).filter(Boolean).join(" / "));
      if (!said) bad.push(`${where}"${b.name}": ${writes[0].replace(/[0-9a-f-]{36}/g, "ID")} was refused and nothing says so`);
    }
    return { ...r, writes };
  };

  await start();
  let todo = await list();
  for (let n = 0; n < Math.min(todo.length, max); n++) {
    const now = await list();
    const b = now.find((x) => x.key === todo[n].key) ?? null;
    if (!b) continue;
    const r = await press(b, "");
    if (r === "skip") continue;
    if (r === "left") { await start(); continue; }
    if (r.box) {
      if (!r.label) bad.push(`the box of "${b.name}" has no name`);
      if (!r.inside) bad.push(`the box of "${b.name}" doesn't take the keyboard`);
      // What is in the box: its last buttons are the ones that act.
      for (const inner of (await list()).slice(0, 14)) {
        const again = (await list()).find((x) => x.key === inner.key);
        if (!again) break;
        const q = await press(again, `${b.name} > `);
        if (q === "left") break;
        if (q !== "skip" && !q.box) break;
        if (q !== "skip" && q.menu) await page.keyboard.press("Escape");
      }
      if (page.url() !== url && new URL(page.url()).pathname !== new URL(url).pathname) { await start(); continue; }
      // Closes on Escape, and the keyboard is back at the button.
      await start();
      const re = (await list()).find((x) => x.key === b.key);
      if (re) {
        const h = await page.evaluateHandle((i) => { window.__opener = window.__buttons[i]; return window.__opener; }, re.i);
        await h.asElement().focus().catch(() => {});
        await page.keyboard.press("Enter");
        // Escape once the box is there and has the keyboard, not after so many milliseconds: a busy machine opens it later.
        // (functions, not text: the page's security policy refuses text, and the wait would end at once)
        await page.waitForFunction(() => [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].some((x) => x.getClientRects().length && x.contains(document.activeElement)), null, { timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(250);
        await page.keyboard.press("Escape");
        // Closed, and the keyboard back: at once for a person, up to half a second on a busy machine (the box slides away first).
        await page.waitForFunction(() => ![...document.querySelectorAll("[role=dialog],[role=alertdialog]")].some((x) => x.getClientRects().length) && (document.activeElement === window.__opener || !window.__opener.isConnected), null, { timeout: 2000 }).catch(() => {});
        const e = await page.evaluate(() => ({ open: [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].filter((x) => x.getClientRects().length).length, back: document.activeElement === window.__opener || !window.__opener.isConnected, at: document.activeElement === document.body ? "nowhere" : (document.activeElement.getAttribute("aria-label") || document.activeElement.innerText || document.activeElement.tagName).slice(0, 40) })).catch(() => null);
        if (e?.open) { bad.push(`the box of "${b.name}" doesn't close on Escape`); await start(); }
        else if (e && !e.back) bad.push(`after the box of "${b.name}" the keyboard is at "${e.at}"`);
      }
    } else if (r.menu) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
    }
  }
  c.__problems.length = 0;
  return [...new Set(bad)];
}
