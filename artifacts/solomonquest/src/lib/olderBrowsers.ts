/**
 * Loaded first (main.tsx). The build runs on Safari 14 and later, but a few
 * things the app calls arrived after that: AbortSignal.timeout (iOS 16),
 * Object.hasOwn, Array.prototype.at and crypto.randomUUID (iOS 15.4). On an
 * iPhone that stops at iOS 15 the first one threw inside the look at the
 * platform's status, which was then never read: a maintenance notice stayed on
 * screen for good after the platform had opened again, and the limits a super
 * admin sets (password length, upload size, sign-ups closed) were unknown.
 * Each is added only where it is missing.
 */
if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
  (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout = (ms: number) => {
    const c = new AbortController();
    setTimeout(() => {
      let reason: unknown;
      try { reason = new DOMException("The operation timed out.", "TimeoutError"); } catch { reason = new Error("The operation timed out."); }
      c.abort(reason);
    }, ms);
    return c.signal;
  };
}

if (typeof Object.hasOwn !== "function") {
  (Object as unknown as { hasOwn: (o: object, k: PropertyKey) => boolean }).hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(Object(o), k);
}

if (typeof Array.prototype.at !== "function") {
  Object.defineProperty(Array.prototype, "at", {
    configurable: true,
    writable: true,
    value: function at(this: unknown[], n: number) {
      const i = Math.trunc(n) || 0;
      return this[i < 0 ? this.length + i : i];
    },
  });
}

if (typeof crypto !== "undefined" && typeof crypto.randomUUID !== "function" && typeof crypto.getRandomValues === "function") {
  (crypto as unknown as { randomUUID: () => string }).randomUUID = () => {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0"));
    return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h.slice(6, 8).join("")}-${h.slice(8, 10).join("")}-${h.slice(10).join("")}`;
  };
}

export {};
