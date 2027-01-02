import type { IRouter, NextFunction, Response } from "express";
import { honestFailures } from "./dbFailures";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";

/**
 * Bulk actions (routes/bulk-actions.ts) run each item through the SAME
 * Express handler the single-item route uses, so every business rule
 * (tenant checks, fee gate, approval email, purge_user, audit log,
 * notifications) is applied per item exactly as it is for one click, and a
 * fix to the single route is automatically a fix to the bulk one.
 *
 * The handler is looked up in the route file's own router by method + path,
 * then called with a request that inherits the caller's authenticated
 * request (userId, userRole, schoolId, log) and a response that only
 * records what the handler answered. requireAuth is skipped: the bulk
 * request has already been authenticated.
 */

type Handler = (req: AuthenticatedRequest, res: Response, next: NextFunction) => unknown;

interface RouteLayer {
  method?: string;
  handle: Handler;
}

export function routeHandlers(router: IRouter, method: "get" | "post" | "put" | "patch" | "delete", path: string): Handler[] {
  const stack = (router as unknown as { stack?: { route?: { path: string; methods?: Record<string, boolean>; stack: RouteLayer[] } }[] }).stack ?? [];
  for (const layer of stack) {
    const route = layer.route;
    if (route && route.path === path && route.methods?.[method]) {
      return route.stack
        .filter((l) => !l.method || l.method === method)
        .map((l) => l.handle)
        .filter((h) => h !== (requireAuth as unknown) && h !== (requireAuthAnySchool as unknown));
    }
  }
  throw new Error(`bulk: no ${method.toUpperCase()} ${path} route to reuse`);
}

/** Lazily resolved (route modules finish registering before the first bulk request). */
export function lazyRoute(router: () => IRouter, method: "get" | "post" | "put" | "patch" | "delete", path: string): () => Handler[] {
  let cached: Handler[] | null = null;
  return () => (cached ??= routeHandlers(router(), method, path));
}

export interface InvokeResult {
  status: number;
  body: Record<string, unknown> | null;
}

/** Calls a route's handlers for one item and returns what it answered. Never throws. */
export async function invokeRoute(
  handlers: Handler[],
  base: AuthenticatedRequest,
  init: { params?: Record<string, string>; body?: unknown; query?: Record<string, string> }
): Promise<InvokeResult> {
  const req = Object.create(base) as AuthenticatedRequest;
  // Express 5 defines some of these as getters on the request prototype; own
  // data properties shadow them without touching the real request.
  Object.defineProperty(req, "params", { value: { ...(init.params ?? {}) }, writable: true, configurable: true });
  Object.defineProperty(req, "body", { value: init.body ?? {}, writable: true, configurable: true });
  Object.defineProperty(req, "query", { value: { ...(init.query ?? {}) }, writable: true, configurable: true });

  let finished = false;
  let onFinish: () => void = () => {};
  const captured: InvokeResult = { status: 200, body: null };
  const finish = () => {
    finished = true;
    onFinish();
  };
  const res = {
    statusCode: 200,
    locals: {},
    get headersSent() {
      return finished;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      captured.body = (body ?? null) as Record<string, unknown> | null;
      finish();
      return this;
    },
    send(body?: unknown) {
      if (body && typeof body === "object") captured.body = body as Record<string, unknown>;
      finish();
      return this;
    },
    sendStatus(code: number) {
      this.statusCode = code;
      finish();
      return this;
    },
    end() {
      finish();
      return this;
    },
    setHeader() { return this; },
    set() { return this; },
    header() { return this; },
    type() { return this; },
    getHeader() { return undefined; },
    on() { return this; },
    once() { return this; },
  };

  const run = async () => {
    for (const handler of handlers) {
      let calledNext = false;
      await new Promise<void>((resolve, reject) => {
        onFinish = resolve;
        const next: NextFunction = (err?: unknown) => {
          if (err && err !== "route" && err !== "router") reject(err);
          else {
            calledNext = true;
            resolve();
          }
        };
        Promise.resolve(handler(req, res as unknown as Response, next)).then(() => resolve(), reject);
      });
      if (finished || !calledNext) break;
    }
  };
  try {
    // Each item on its own: a database failure isn't this person's fault, nor the next one's.
    await new Promise<void>((resolve, reject) => honestFailures(req, res as unknown as Response, () => void run().then(resolve, reject)));
  } catch (err) {
    base.log?.warn?.({ err: (err as Error)?.message }, "bulk item handler threw");
    return { status: 500, body: { error: "Something went wrong with this item." } };
  }
  captured.status = res.statusCode;
  if (!finished) return { status: 500, body: { error: "No response for this item." } };
  return captured;
}
