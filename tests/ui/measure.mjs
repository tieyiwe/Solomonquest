/** What runs off the screen, is cut by its box or is squeezed to one letter per line (large text on small phones). */
export const measure = (page) => page.evaluate(() => {
  const vw = window.innerWidth;
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest("[aria-hidden=true]"); };
  const scrolled = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll") return true; } return false; };
  const narrowScroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === "auto" || o === "scroll") && (p.getBoundingClientRect().width < vw - 4 || (p.tagName !== "MAIN" && p.scrollWidth > p.clientWidth + 2))) return true; } return false; };
  const off = [];
  for (const el of document.querySelectorAll("a[href],button,input,select,textarea,h1,h2,h3,[role=switch],[role=radio],[role=checkbox]")) {
    if (!visible(el) || narrowScroller(el)) continue;
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 2 && r.left < vw - 2) || (r.left < -2 && r.right > 2)) off.push(`${el.tagName.toLowerCase()}[${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24)}] ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  // Words cut by a box that hides what doesn't fit (a price running out of its card), or by the screen.
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length || !(el.textContent || "").trim() || !visible(el) || el.closest("[class*=sr-only]")) continue;
    const r = el.getBoundingClientRect();
    let why = r.right > vw + 2 && r.left < vw - 2 && !narrowScroller(el) ? "the screen" : null;
    for (let p = el.parentElement; p && !why; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX; if (o === "visible") continue;
      const pr = p.getBoundingClientRect();
      if ((o === "hidden" || o === "clip") && r.top >= pr.bottom - 1) break; // wrapped out of sight on purpose (the name beside the emblem): nobody sees it cut
      if ((o === "auto" || o === "scroll") && (pr.width < vw - 4 || (p.tagName !== "MAIN" && p.scrollWidth > p.clientWidth + 2))) break;
      if ((o === "hidden" || o === "clip") && r.right > pr.right + 2 && r.left < pr.right && getComputedStyle(p).textOverflow !== "ellipsis") why = "its box";
    }
    // A name squeezed into a column one letter wide.
    const fs = parseFloat(getComputedStyle(el).fontSize) || 16, words = el.textContent.trim();
    if (!why && words.length >= 4 && r.width < fs * 1.7 && r.height > fs * 4) off.push(`text "${words.slice(0, 24)}" is one letter per line (${Math.round(r.width)}px wide)`);
    if (why) off.push(`text "${el.textContent.trim().slice(0, 24)}" cut by ${why} ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  return { overflow: document.documentElement.scrollWidth - vw, off: [...new Set(off)].slice(0, 8) };
});
