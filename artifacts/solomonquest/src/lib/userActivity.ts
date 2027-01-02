/**
 * "Is someone actually using this tab?" A tab left open and visible (e.g. on
 * a classroom computer) shouldn't keep pinging the usage-billed API all day.
 * Background work (presence heartbeat, slow polls) pauses after IDLE_MS with
 * no mouse, keyboard, touch or scroll input, and resumes on the next input.
 */
import { useEffect, useState } from "react";

export const IDLE_MS = 15 * 60 * 1000;

let lastInput = Date.now();
let wasIdle = false;
const listeners = new Set<() => void>();
let installed = false;

function onInput() {
  const now = Date.now();
  // Throttle: scroll/pointermove fire a lot.
  if (now - lastInput < 5_000 && !wasIdle) return;
  lastInput = now;
  if (wasIdle) {
    wasIdle = false;
    for (const l of listeners) l();
  }
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  for (const ev of ["pointerdown", "keydown", "touchstart", "wheel", "scroll", "pointermove"]) {
    window.addEventListener(ev, onInput, { passive: true, capture: true });
  }
  // Notice the switch to idle so listeners can stop timers.
  window.setInterval(() => {
    if (!wasIdle && Date.now() - lastInput > IDLE_MS) {
      wasIdle = true;
      for (const l of listeners) l();
    }
  }, 60_000);
}

export function isUserActive(): boolean {
  install();
  return Date.now() - lastInput <= IDLE_MS;
}

/** Called when the user goes idle or comes back. Returns an unsubscribe function. */
export function onActivityChange(cb: () => void): () => void {
  install();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** React hook: true while the user has interacted in the last 15 minutes. */
export function useUserActive(): boolean {
  const [active, setActive] = useState(isUserActive);
  useEffect(() => onActivityChange(() => setActive(isUserActive())), []);
  return active;
}
