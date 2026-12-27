import { outsideRequest } from "./dbFailures";
import { isSmtpConfigured } from "./email";
import { logger } from "./logger";
import { maintenanceOn } from "./maintenance";
import { SQL_OBJECTS } from "./sqlObjects.gen";
import { isStripeConfigured } from "./stripe";
import { schemaList, supabaseAdmin } from "./supabase";

/**
 * THE CONSOLE'S HEALTH PAGE (super admins; GET /super-admin/health)
 * ================================================================
 * Reads only, a handful of small questions asked at once, each given up on
 * after CHECK_MS, and the answer is shared and kept for a moment: opening it
 * again and again costs nothing. A check that can't be made says so instead
 * of failing the page. No person, address or content is ever in it: the log
 * it reads (lib/healthLog.ts) holds none.
 *
 * Each part answers a state and a code; the web app has the sentences.
 */
export type HealthState = "ok" | "attention" | "problem" | "unknown";
export interface HealthItem {
  id: string;
  state: HealthState;
  /** Which sentence to show: superAdmin.health.<id>.<code>. */
  code: string;
  at?: string | null;
  params?: Record<string, string | number>;
  list?: { name: string; state?: HealthState; at?: string | null; day?: number; week?: number }[];
}

const CHECK_MS = 4_000;
const KEEP_MS = 20_000;
const SCHEMA_KEEP_MS = 10 * 60_000;
const DAY = 86_400_000;
const SLOW_MS = 1_500;
/** Work that runs at least once a day even when nobody opens the app. */
const JOB_LATE_MS = 26 * 3_600_000;
const MANY_ERRORS_A_DAY = 50;
const BUCKETS = ["school-assets", "course-resources"];

interface LogRow {
  kind: string;
  name: string;
  recent: number;
  day: number;
  last_at: string;
}

async function within<T>(what: string, run: (signal: AbortSignal) => PromiseLike<T>): Promise<T | null> {
  const signal = AbortSignal.timeout(CHECK_MS);
  try {
    return await Promise.race([
      (async () => await run(signal))(),
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("took too long")), { once: true })),
    ]);
  } catch (err) {
    logger.warn({ what, err: (err as Error).message }, "[health] a check could not be made");
    return null;
  }
}
const ok = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

const latest = (rows: LogRow[]): string | null => rows.reduce<string | null>((m, r) => (!m || r.last_at > m ? r.last_at : m), null);
const sum = (rows: LogRow[], k: "day" | "recent"): number => rows.reduce((n, r) => n + Number(r[k]), 0);
const after = (a: string | null, b: string | null): boolean => !!a && (!b || a > b);

async function database(): Promise<HealthItem> {
  const t0 = Date.now();
  const r = await within("database", async (signal) => ok(await supabaseAdmin.from("schools").select("id").limit(1).abortSignal(signal)));
  const ms = Date.now() - t0;
  if (!r) return { id: "database", state: "problem", code: "down" };
  return ms > SLOW_MS ? { id: "database", state: "attention", code: "slow", params: { ms } } : { id: "database", state: "ok", code: "ok", params: { ms } };
}

let schema: { item: HealthItem; at: number } | null = null;
async function sqlFiles(): Promise<HealthItem> {
  if (schema && Date.now() - schema.at < SCHEMA_KEEP_MS) return schema.item;
  const have = await within("sql", async (signal) => {
    const s = await schemaList(signal);
    if (!s.definitions || !s.paths || !s.definitions.profiles) throw new Error("no list");
    return new Set([
      ...Object.entries(s.definitions).flatMap(([t, d]) => [`t:${t}`, ...Object.keys(d.properties ?? {}).map((c) => `c:${t}.${c}`)]),
      ...Object.keys(s.paths).filter((p) => p.startsWith("/rpc/")).map((p) => `f:${p.slice(5)}`),
    ]);
  });
  if (!have) return { id: "sql", state: "unknown", code: "unknown" };
  const missing = Object.entries(SQL_OBJECTS).filter(([, objects]) => objects.split(" ").some((o) => !have.has(o))).map(([file]) => file);
  const item: HealthItem = missing.length
    ? { id: "sql", state: "problem", code: "missing", params: { count: missing.length }, list: missing.map((name) => ({ name })) }
    : { id: "sql", state: "ok", code: "ok" };
  // A file run just now shows at once; "all there" needn't be asked again and again.
  if (!missing.length) schema = { item, at: Date.now() };
  return item;
}

function email(log: LogRow[] | null): HealthItem {
  const base = { id: "email" };
  if (!isSmtpConfigured()) return { ...base, state: "problem", code: "off" };
  if (!log) return { ...base, state: "unknown", code: "unknown" };
  const sent = latest(log.filter((r) => r.kind === "email_ok"));
  const bad = log.filter((r) => r.kind === "email_failed");
  const failedToday = sum(bad, "day");
  // Refused for one address (it doesn't exist): that person's, not the server's.
  const lastFault = latest(bad.filter((r) => !/^(EENVELOPE|EMESSAGE)/.test(r.name)));
  const params = { failed: failedToday, sent: sum(log.filter((r) => r.kind === "email_ok"), "day") };
  if (after(lastFault, sent)) {
    const login = bad.some((r) => r.last_at === lastFault && r.name.startsWith("EAUTH"));
    return { ...base, state: "problem", code: login ? "login" : "failing", at: sent, params };
  }
  if (failedToday > 0) return { ...base, state: "attention", code: "some", at: sent, params };
  return sent ? { ...base, state: "ok", code: "ok", at: sent, params } : { ...base, state: "unknown", code: "none", params };
}

function jobs(log: LogRow[] | null, runs: { job: string; last_run_at: string }[] | null): HealthItem {
  if (!log && !runs) return { id: "jobs", state: "unknown", code: "unknown" };
  const names = [...new Set((log ?? []).filter((r) => r.kind.startsWith("job_")).map((r) => r.name))].sort();
  const late = (at: string | null) => !!at && Date.now() - Date.parse(at) > JOB_LATE_MS;
  const list: NonNullable<HealthItem["list"]> = names.map((name) => {
    const mine = log!.filter((r) => r.name === name);
    const good = latest(mine.filter((r) => r.kind === "job_ok"));
    const bad = latest(mine.filter((r) => r.kind === "job_failed"));
    return { name, at: good, state: after(bad, good) ? "problem" : late(good) ? "attention" : "ok" };
  });
  const daily = runs?.find((r) => r.job === "retention");
  if (daily) list.push({ name: "daily_cleanup", at: daily.last_run_at, state: late(daily.last_run_at) ? "attention" : "ok" });
  if (!list.length) return { id: "jobs", state: "unknown", code: "none" };
  const worst = list.some((j) => j.state === "problem") ? "problem" : list.some((j) => j.state === "attention") ? "attention" : "ok";
  return { id: "jobs", state: worst, code: worst === "problem" ? "failing" : worst === "attention" ? "late" : "ok", list };
}

async function storage(): Promise<HealthItem> {
  const buckets = await within("storage", async () => ok(await supabaseAdmin.storage.listBuckets()));
  if (!buckets) return { id: "storage", state: "problem", code: "down" };
  const have = new Set(buckets.map((b) => b.name));
  const missing = BUCKETS.filter((b) => !have.has(b));
  return missing.length ? { id: "storage", state: "problem", code: "missing", list: missing.map((name) => ({ name })) } : { id: "storage", state: "ok", code: "ok" };
}

async function stripe(log: LogRow[] | null): Promise<HealthItem> {
  const base = { id: "stripe" };
  if (!isStripeConfigured()) return { ...base, state: "attention", code: "off" };
  if (!process.env.STRIPE_WEBHOOK_SECRET) return { ...base, state: "problem", code: "no_secret" };
  const schools = await within("stripe", async (signal) => {
    const r = await supabaseAdmin.from("schools").select("id", { count: "exact", head: true }).eq("stripe_connect_status", "connected").is("deleted_at", null).abortSignal(signal);
    if (r.error) throw new Error(r.error.message);
    return r.count ?? 0;
  });
  if (!log) return { ...base, state: "unknown", code: "unknown" };
  const at = (name: string) => latest(log.filter((r) => r.kind === "stripe" && r.name === name));
  const heard = at("heard");
  const params = { count: schools ?? 0 };
  if (after(at("failed"), heard) || log.some((r) => r.kind === "stripe" && r.name === "failed" && r.day > 0)) return { ...base, state: "problem", code: "failing", at: heard, params };
  // Anyone can send us something with a wrong signature: it only means our secret is wrong when nothing right comes.
  if (after(at("refused"), heard)) return { ...base, state: "attention", code: "refused", at: heard, params };
  if (heard) return { ...base, state: "ok", code: "ok", at: heard, params };
  return { ...base, state: "unknown", code: schools ? "never" : "no_schools", params };
}

function errors(log: LogRow[] | null): HealthItem {
  if (!log) return { id: "errors", state: "unknown", code: "unknown" };
  const rows = log.filter((r) => r.kind === "server_error" && Number(r.recent) > 0);
  const day = sum(rows, "day");
  const list = rows
    .sort((a, b) => Number(b.day) - Number(a.day) || Number(b.recent) - Number(a.recent))
    .slice(0, 15)
    .map((r) => ({ name: r.name, at: r.last_at, day: Number(r.day), week: Number(r.recent) }));
  const state: HealthState = day >= MANY_ERRORS_A_DAY ? "problem" : day > 0 ? "attention" : "ok";
  return { id: "errors", state, code: state === "problem" ? "many" : state === "attention" ? "some" : "ok", params: { count: day }, list };
}

export interface HealthReport {
  checkedAt: string;
  items: HealthItem[];
}

async function check(): Promise<HealthReport> {
  const [log, runs] = await Promise.all([
    within("log", async (signal) => ok(await supabaseAdmin.rpc("sq_health_summary", { p_since: new Date(Date.now() - 7 * DAY).toISOString() }).abortSignal(signal)) as LogRow[]),
    within("jobs", async (signal) => ok(await supabaseAdmin.from("scheduled_job_runs").select("job, last_run_at").abortSignal(signal)) as { job: string; last_run_at: string }[]),
  ]);
  const closed = await maintenanceOn();
  const items = [
    ...(closed ? [{ id: "maintenance", state: "attention", code: "on", at: closed.since } satisfies HealthItem] : []),
    ...(await Promise.all([database(), sqlFiles(), email(log), jobs(log, runs), storage(), stripe(log)])),
    errors(log),
    // Made outside the app (the backup repository's GitHub Action): it can't know.
    { id: "backup", state: "unknown", code: "elsewhere" } satisfies HealthItem,
  ];
  return { checkedAt: new Date().toISOString(), items };
}

let last: { report: HealthReport; at: number } | null = null;
let running: Promise<HealthReport> | null = null;
export async function healthReport(): Promise<HealthReport> {
  if (last && Date.now() - last.at < KEEP_MS) return last.report;
  running ??= outsideRequest(check)
    .then((report) => {
      last = { report, at: Date.now() };
      return report;
    })
    .finally(() => {
      running = null;
    });
  return running;
}
