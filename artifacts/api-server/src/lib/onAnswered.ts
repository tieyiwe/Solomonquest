import type { Response } from "express";

/**
 * Runs `fn` once, when the route has given its answer.
 *
 * Not `res.on("finish")`: that never fires when the caller hangs up first,
 * and the route carries on regardless. A change sent and dropped at once was
 * made, and written down nowhere (a helper's actions, School assist, the
 * school's change log).
 */
export function onAnswered(res: Response, fn: () => void): void {
  let done = false;
  const end = res.end as (...args: unknown[]) => Response;
  res.end = function (this: Response, ...args: unknown[]) {
    const r = end.apply(this, args);
    if (!done) {
      done = true;
      fn();
    }
    return r;
  } as typeof res.end;
}
