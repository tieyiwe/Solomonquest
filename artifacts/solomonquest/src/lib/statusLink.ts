import { useEffect, useRef } from "react";

/**
 * The private link of an application made without an account, on this device.
 *
 * The page it opens (/applications/status) shows the applicant's name, e-mail
 * address and what they owe, and is often opened on a shared computer. Left
 * 30 minutes without use it is cleared, and nothing of it stays here:
 *  - the code is kept for this tab only, with the time it was last used, and
 *    is refused once that is too long ago (the tab slept, was reloaded, or
 *    was opened again from the history);
 *  - it is taken out of the address as soon as it is kept, so neither the
 *    history nor the Back button has it.
 * Coming back from paying (Stripe) counts as use, however long that took.
 */
const KEY = "sq_application_status";
const IDLE_MS = 30 * 60_000;
const WRITE_EVERY_MS = 5_000;
/** Left in its place, so that reloading still says why. */
const LEFT = "left";
const CODE = /^[A-Za-z0-9_-]{32,128}$/;

interface Kept {
  token: string;
  at: number;
  /** On their way to the payment page. */
  paying?: boolean;
}

let sweep: number | undefined;
function keep(v: Kept): boolean {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    return false; // private mode: the link in the e-mail still works
  }
  // They went on to another page of the site: the code goes all the same.
  window.clearTimeout(sweep);
  sweep = window.setTimeout(() => { const k = kept(); if (k && stale(k.at)) forgetStatusLink(); }, IDLE_MS + 1000);
  return true;
}
function kept(): Kept | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Kept;
    if (CODE.test(v?.token ?? "") && typeof v.at === "number") return v;
  } catch {
    // Kept by the version before this one: the code alone, so nobody knows since when.
    if (raw && CODE.test(raw)) return { token: raw, at: 0, paying: true };
  }
  return null;
}
const stale = (at: number): boolean => Date.now() - at >= IDLE_MS;

/** Keeps the code for this tab. `paying`: about to leave for the payment page, which comes back here. */
export function rememberStatusToken(token: string, paying = false): boolean {
  return keep({ token, at: Date.now(), ...(paying ? { paying } : {}) });
}

export function forgetStatusLink(): void {
  try {
    sessionStorage.setItem(KEY, LEFT);
  } catch {
    /* storage unavailable */
  }
  dropHash();
}
function dropHash(): void {
  if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}

function wasLeft(): boolean {
  try {
    return sessionStorage.getItem(KEY) === LEFT;
  } catch {
    return false;
  }
}

/** The code in a pasted link, or the code itself. */
export function codeIn(text: string): string | null {
  const code = text.trim().replace(/^.*#/s, "").replace(/^t=/, "");
  return CODE.test(code) ? code : null;
}

/** The code this page was opened with; `expired`: there was one, left unused too long. */
export function openStatusLink(): { token: string | null; expired: boolean } {
  const fromLink = window.location.hash ? codeIn(window.location.hash) : null;
  if (fromLink) {
    if (rememberStatusToken(fromLink)) dropHash();
    return { token: fromLink, expired: false };
  }
  const k = kept();
  if (!k) return { token: null, expired: wasLeft() };
  const q = new URLSearchParams(window.location.search);
  if (stale(k.at) && !(k.paying && (q.has("checkout") || q.has("paid")))) {
    forgetStatusLink();
    return { token: null, expired: true };
  }
  rememberStatusToken(k.token);
  return { token: k.token, expired: false };
}

const USE = ["pointerdown", "keydown", "touchstart", "wheel", "scroll", "pointermove"];
const WAKE = ["focus", "pageshow", "online"];

/**
 * Calls `left` once the page has gone unused for too long: on a clock while it
 * is open, and before anything else when the tab wakes, is shown again or is
 * touched. Never while `busy` (a payment being started or checked).
 */
export function useLeftUnused(token: string | null, busy: boolean, left: () => void): void {
  const now = useRef({ busy, left });
  now.current = { busy, left };
  useEffect(() => {
    if (!token) return;
    let at = Date.now();
    let written = at;
    let done = false;
    /** True when it was left too long. */
    const check = (): boolean => {
      if (done) return true;
      if (at > Date.now()) at = Date.now(); // the device's clock was put back
      if (!stale(at)) return false;
      // Leaving to pay is use too, written down by the page itself.
      const k = kept();
      if (k?.token === token && k.at > at) at = k.at;
      if (!stale(at)) return false;
      if (now.current.busy) return true;
      done = true;
      now.current.left();
      return true;
    };
    const onWake = () => void check();
    const onUse = () => {
      // The touch that wakes a forgotten page is not use: it may be someone else's.
      if (check()) return;
      at = Date.now();
      if (at - written >= WRITE_EVERY_MS) {
        written = at;
        const k = kept();
        if (k?.token === token) keep({ ...k, at });
      }
    };
    const timer = window.setInterval(onWake, 10_000);
    for (const ev of USE) window.addEventListener(ev, onUse, { passive: true, capture: true });
    for (const ev of WAKE) window.addEventListener(ev, onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.clearInterval(timer);
      for (const ev of USE) window.removeEventListener(ev, onUse, { capture: true });
      for (const ev of WAKE) window.removeEventListener(ev, onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [token]);
}
