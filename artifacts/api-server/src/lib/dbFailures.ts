import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";
import { logger } from "./logger";
import { errorLang, translateError } from "../i18n/errors";

/**
 * "The database didn't answer" is never the person's mistake.
 *
 * Most routes read `if (error || !row) -> 404` and `if (error) -> 400`: while
 * the database was down people were told that their course doesn't exist, that
 * they are not a member, or that what they typed was refused. A refusal of the
 * database itself (a duplicate, a missing reference, a bad value) comes back
 * as 4xx and stays what the route makes of it. When a database, sign-in or
 * storage request FAILED (5xx, or no answer at all) while a request was being
 * handled, a 4xx answer to it becomes a plain 500: try again.
 *
 * A page that READS (GET) is held to the same: hundreds of lookups ignore
 * their error, and a course whose roster couldn't be read was shown as a
 * course without students. A 2xx answer to a GET during which a table read
 * failed becomes the same 500 (the pages offer Retry). What a write answers
 * when it succeeded is left alone: its routes decide what must not be lost.
 *
 * restFetch() (every Supabase client's fetch) notes the failures; the
 * middleware is mounted in app.ts after the body parsers, which would lose
 * the request's context.
 */
type Response_ = globalThis.Response;
interface Failures {
  what: string | null;
  messages: string[];
  /** Table reads that failed and weren't made up for. */
  reads: number;
  /** A page about money: a read given up for taking too long counts as well. */
  money?: boolean;
}
/**
 * Where a figure that is missing is a wrong figure: the balances said nobody
 * had paid, and income and expenses 0.00, when the ledger was slow to answer.
 */
const MONEY = /^\/api\/((accounting|tuition|zelle|giving)(\/|-|$)|schools\/[^/]+\/(standalone-courses|admissions\/public)(\?|$))/;
const requests = new AsyncLocalStorage<Failures>();

export const PLAIN_FAILURE = "Something went wrong. Please try again.";

function note(what: string, message: string): void {
  const f = requests.getStore();
  if (!f) return;
  f.what ??= what;
  if (message.length > 3) f.messages.push(message);
}

/** Runs one call to Supabase, remembering for this request that it failed. */
export async function noteFailure(path: string, method: string, run: () => Promise<Response_>): Promise<Response_> {
  const read = () => {
    const f = requests.getStore();
    if (f && (method === "GET" || method === "HEAD") && path.startsWith("/rest/v1/") && !path.startsWith("/rest/v1/rpc/")) f.reads++;
  };
  let r: Response_;
  try {
    r = await run();
  } catch (err) {
    note(path, String((err as Error)?.message ?? err));
    read();
    throw err;
  }
  if (r.status >= 500 && requests.getStore()) {
    const text = await r.clone().text().catch(() => "");
    let message = text;
    // One slow optional lookup (a statement timeout) must not close a whole page for good; except where it is money.
    if (!text.includes('"57014"') || requests.getStore()?.money) read();
    try {
      message = String((JSON.parse(text) as { message?: unknown }).message ?? text);
    } catch {
      /* not JSON */
    }
    note(`${path} ${r.status}`, message);
  }
  return r;
}

/** How many reads failed so far in this request (0 outside one): what was made of them must not be kept. */
export const failedReads = (): number => requests.getStore()?.reads ?? 0;

/** A failed read that was made up for (the last known value was used): it doesn't spoil the answer. */
export function readRecovered(): void {
  const f = requests.getStore();
  if (f && f.reads > 0) f.reads--;
}

/** True once a request to the database, sign-in or storage has failed while this request was handled: what was worked out may have holes. */
export function somethingFailed(): boolean {
  return !!requests.getStore()?.what;
}

/** Runs `fn` apart from the request being answered: what fails in it says nothing about that answer (a settings read, the Health page's own checks). */
export function outsideRequest<T>(fn: () => T): T {
  return requests.exit(fn);
}

/** Runs `fn` on its own and says whether the database (or storage, or sign-in) failed under it, also when it swallowed that. */
export async function failedDuring<T>(fn: () => Promise<T>): Promise<{ value: T; failed: string | null }> {
  const f: Failures = { what: null, messages: [], reads: 0 };
  const value = await requests.run(f, fn);
  return { value, failed: f.what };
}

export function honestFailures(req: Request, res: Response, next: NextFunction): void {
  const f: Failures = { what: null, messages: [], reads: 0, money: MONEY.test(req.originalUrl) };
  const json = res.json.bind(res);
  const send = res.send.bind(res);
  const incomplete = () => {
    if (req.method !== "GET" || !f.reads || res.statusCode >= 300 || res.headersSent) return false;
    logger.error({ path: req.path, failed: f.what }, "A read failed: answered 500 instead of a page with something missing");
    res.status(500);
    res.removeHeader("Content-Disposition");
    return true;
  };
  // Files made from what was read (CSV exports, calendars). res.json() ends here too, already decided.
  res.send = (body: unknown) => (incomplete() ? res.type("json") && send(JSON.stringify({ error: translateError(PLAIN_FAILURE, errorLang(req) ?? "en") })) : send(body));
  res.json = (body: unknown) => {
    if (incomplete()) return json({ error: PLAIN_FAILURE });
    if (!f.what || res.statusCode < 400 || res.statusCode === 429) return json(body);
    if (res.statusCode < 500) {
      logger.error({ path: req.path, status: res.statusCode, failed: f.what }, "A database failure would have been answered as the person's mistake");
      res.status(500);
      return json({ error: PLAIN_FAILURE });
    }
    // Already a server error: the route's own words stay, the database's don't.
    const said = (body as { error?: unknown } | null)?.error;
    if (typeof said === "string" && f.messages.some((m) => said.includes(m))) return json({ ...(body as object), error: PLAIN_FAILURE });
    return json(body);
  };
  requests.run(f, next);
}
