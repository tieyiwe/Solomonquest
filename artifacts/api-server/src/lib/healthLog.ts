import type { NextFunction, Request, Response } from "express";
import { failedDuring, outsideRequest } from "./dbFailures";
import { logger } from "./logger";
import { onAnswered } from "./onAnswered";
import { supabaseAdmin } from "./supabase";

/**
 * What the console's Health page needs to know (platform-controls.sql):
 * counts per hour, by kind and name. Names are of our own making (a route's
 * pattern, a job, a mail server's error code): never an address, an id or
 * a message. Gathered in memory and written a few seconds later, all at once;
 * when that fails they wait for the next time, up to MAX_WAITING lines, and
 * nothing else ever notices.
 */
export type HealthKind = "email_ok" | "email_failed" | "job_ok" | "job_failed" | "stripe" | "server_error";
export const HEALTH_KEEP_DAYS = 30;
const FLUSH_MS = 5_000;
const RETRY_MS = 60_000;
const MAX_WAITING = 500;

interface Waiting {
  kind: HealthKind;
  name: string;
  at: string;
  count: number;
}
let waiting = new Map<string, Waiting>();
let timer: ReturnType<typeof setTimeout> | null = null;

export function noteHealth(kind: HealthKind, name: string, count = 1, at = new Date().toISOString()): void {
  const key = `${kind}|${name}|${at.slice(0, 13)}`;
  const w = waiting.get(key);
  if (w) {
    w.count += count;
    if (at > w.at) w.at = at;
  } else if (waiting.size < MAX_WAITING) waiting.set(key, { kind, name, at, count });
  schedule(FLUSH_MS);
}

function schedule(ms: number): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushHealth();
  }, ms);
  timer.unref?.();
}

let saidMissing = false;
export async function flushHealth(): Promise<void> {
  if (!waiting.size) return;
  const batch = waiting;
  waiting = new Map();
  try {
    const { error } = await outsideRequest(async () => await supabaseAdmin.rpc("sq_note_health", { p_rows: [...batch.values()] }));
    if (!error) return;
    if (error.code === "PGRST202" || error.code === "42883") {
      if (!saidMissing) logger.warn("[health] sq_note_health missing: run platform-controls.sql (the Health page has nothing to show until then)");
      saidMissing = true;
      return;
    }
    throw new Error(error.message);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "[health] counts not written yet");
    for (const w of batch.values()) noteHealth(w.kind, w.name, w.count, w.at);
    if (timer) clearTimeout(timer);
    timer = null;
    schedule(RETRY_MS);
  }
}

const JOB_NOTE_EVERY_MS = 10 * 60_000;
const jobNoted = new Map<string, number>();
/** Runs one piece of the scheduled work: `fallback` when it fails, and either way the Health page knows. */
export async function healthJob<T>(name: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    // Most jobs log their own failure and go on: that isn't a success.
    const { value: out, failed } = await failedDuring(run);
    if (failed) {
      jobNoted.delete(name);
      noteHealth("job_failed", name);
      return out;
    }
    // It runs every minute while someone is using the app: written down now and then.
    if (Date.now() - (jobNoted.get(name) ?? 0) >= JOB_NOTE_EVERY_MS) {
      jobNoted.set(name, Date.now());
      noteHealth("job_ok", name);
    }
    return out;
  } catch (err) {
    logger.error({ err }, `[scheduled] ${name} failed`);
    jobNoted.delete(name);
    noteHealth("job_failed", name);
    return fallback;
  }
}

/** Counts the answers that were a fault of ours, by the route's pattern ("GET /courses/:id"), never by the address asked for. */
export function countServerErrors(req: Request, res: Response, next: NextFunction): void {
  onAnswered(res, () => {
    if (res.statusCode < 500 || res.locals.expected5xx) return;
    const pattern = (req.route as { path?: unknown } | undefined)?.path;
    noteHealth("server_error", typeof pattern === "string" ? `${req.method} ${pattern}` : "other");
  });
  next();
}

/** Why a mail server refused, as a short word: never its message, which can hold the address. */
export function mailErrorName(err: unknown): string {
  const e = err as { code?: unknown; responseCode?: unknown } | null;
  const code = typeof e?.code === "string" && /^[A-Z_]{2,20}$/.test(e.code) ? e.code : "OTHER";
  return typeof e?.responseCode === "number" ? `${code} ${e.responseCode}` : code;
}
