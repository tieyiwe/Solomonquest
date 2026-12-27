/**
 * fetch() for the Supabase clients that makes two PostgREST limits
 * transparent to the rest of the code:
 *
 *  1. Max rows. Supabase caps every response at its "Max rows" setting
 *     (1000 by default), silently. A read without an explicit limit/range
 *     (a course roster, a school's students, a fan-out audience, a ledger)
 *     stopped at 1000 rows for a bigger school. Such reads are now paged
 *     (limit/offset) until a short page comes back, in an order that ends in
 *     the table's own key: rows that tie (same date, same name) or a read with
 *     no order at all may come in another order for each page, and then some
 *     rows were read twice and others not at all.
 *
 *  2. URL length. `.in("id", ids)` puts every id in the query string; a few
 *     hundred uuids exceed the gateway's URL/header limit and the request
 *     fails outright. A GET/PATCH/DELETE whose URL is too long is split
 *     into several requests over chunks of its largest in.() list, and the
 *     results are merged (re-sorted when the query has an order).
 *
 *  3. Malformed filter values. A filter whose value Postgres can't read for
 *     the column's type (a non-uuid id in ?courseId=, '' for a user with no
 *     school, ?from=notadate) failed the whole query (22P02/22007/22008)
 *     and the route answered 500.
 *     No row can match such a value, so reads answer "no rows" instead (and
 *     .single() its usual "0 rows" error). Writes keep the error.
 *
 * Only plain table reads/writes are touched: single-object reads
 * (.single()), .range(), a .limit() within the cap, HEAD counts, CSV and RPC calls
 * go straight through.
 */

import { logger } from "./logger";
import { noteFailure } from "./dbFailures";

const MAX_ROWS = Number(process.env.SUPABASE_MAX_ROWS ?? 1000) || 1000;
const MAX_URL = 6000;
const MAX_PAGES = 200;

type Json = Record<string, unknown>;

/** fetch(), answering "no rows" when Postgres rejects a filter value as malformed (22P02/22007/22008). */
async function fetchRest(input: string | URL | Request, init: RequestInit, method: string): Promise<Response> {
  const res = await fetch(input, init);
  // Reads only: a write's 22P02 may come from a bad value in its body, which
  // must still fail loudly.
  if (res.status !== 400 || (method !== "GET" && method !== "HEAD")) return res;
  let text = await res.text();
  if (method === "HEAD" && !text) {
    // A HEAD error has no body: ask for the same rows (none) to learn why.
    const probe = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    probe.searchParams.set("limit", "0");
    text = await (await fetch(probe, { ...init, method: "GET" })).text();
  }
  let code: string | undefined;
  try {
    code = (JSON.parse(text) as { code?: string }).code;
  } catch {
    /* not JSON */
  }
  // 22P02 invalid text (uuid, number, boolean...), 22007/22008 invalid or out-of-range date/time.
  if (code !== "22P02" && code !== "22007" && code !== "22008") {
    return new Response(method === "HEAD" ? null : text, { status: res.status, statusText: res.statusText, headers: res.headers });
  }
  logger.warn({ path: new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url).pathname, method }, "[rest] malformed filter value; answering no rows");
  const headers = new Headers(init.headers);
  const accept = headers.get("accept") ?? "";
  const out = new Headers({ "content-type": "application/json; charset=utf-8", "content-range": "*/0" });
  if (method === "GET" && accept.includes("vnd.pgrst.object")) {
    return new Response(
      JSON.stringify({ code: "PGRST116", details: "The result contains 0 rows", hint: null, message: "JSON object requested, multiple (or no) rows returned" }),
      { status: 406, statusText: "Not Acceptable", headers: out }
    );
  }
  if (method === "HEAD") return new Response(null, { status: 200, statusText: "OK", headers: out });
  return new Response("[]", { status: 200, statusText: "OK", headers: out });
}

function parseInList(value: string): { prefix: string; items: string[] } | null {
  const m = /^(in)\.\((.*)\)$/s.exec(value);
  if (!m) return null;
  const items: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < m[2].length; i++) {
    const ch = m[2][i];
    if (ch === '"' && m[2][i - 1] !== "\\") quoted = !quoted;
    if (ch === "," && !quoted) {
      items.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur !== "" || items.length) items.push(cur);
  return { prefix: m[1], items };
}

/** The request's URL split over chunks of its largest in.() list, or null when it fits. */
function splitUrl(url: URL): URL[] | null {
  if (url.toString().length <= MAX_URL) return null;
  let best: { key: string; index: number; items: string[] } | null = null;
  const entries = [...url.searchParams.entries()];
  if (url.searchParams.has("offset")) return null;
  entries.forEach(([key, value], index) => {
    // Top-level filters only: a filter on an embedded resource (courses.id)
    // doesn't narrow the parent rows, so chunks would repeat them.
    if (key.includes(".")) return;
    const parsed = parseInList(value);
    if (parsed && (!best || parsed.items.length > best.items.length)) best = { key, index, items: parsed.items };
  });
  if (!best) return null;
  const { key, index, items } = best as { key: string; index: number; items: string[] };
  const without = new URL(url.toString());
  without.search = "";
  entries.forEach(([k, v], i) => {
    if (i !== index) without.searchParams.append(k, v);
  });
  const budget = Math.max(500, MAX_URL - without.toString().length - key.length - 10);
  const chunks: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const item of items) {
    const cost = encodeURIComponent(item).length + 3;
    if (cur.length && len + cost > budget) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(item);
    len += cost;
  }
  if (cur.length) chunks.push(cur);
  if (chunks.length < 2) return null;
  return chunks.map((c) => {
    const u = new URL(without.toString());
    u.searchParams.append(key, `in.(${c.join(",")})`);
    return u;
  });
}

function compareBy(order: string): ((a: Json, b: Json) => number) | null {
  const keys = order.split(",").map((part) => {
    const [col, ...mods] = part.split(".");
    return { col, desc: mods.includes("desc"), nullsFirst: mods.includes("nullsfirst") ? true : mods.includes("nullslast") ? false : null };
  });
  if (keys.some((k) => !/^[a-z_][a-z0-9_]*$/i.test(k.col))) return null;
  return (a, b) => {
    for (const k of keys) {
      const x = a[k.col] as string | number | null | undefined;
      const y = b[k.col] as string | number | null | undefined;
      if (x === y) continue;
      const xNull = x === null || x === undefined;
      const yNull = y === null || y === undefined;
      // PostgreSQL default: NULLS LAST for ASC, NULLS FIRST for DESC.
      const nullsFirst = k.nullsFirst ?? k.desc;
      if (xNull || yNull) return (xNull ? -1 : 1) * (nullsFirst ? 1 : -1);
      const c = (x as string | number) < (y as string | number) ? -1 : 1;
      return k.desc ? -c : c;
    }
    return 0;
  };
}

function totalFrom(res: Response): number | null {
  const range = res.headers.get("content-range");
  const total = range?.split("/")[1];
  return total && total !== "*" ? Number(total) : null;
}

function jsonResponse(first: Response, rows: unknown[], total: number | null): Response {
  const headers = new Headers(first.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("content-range", `${rows.length ? `0-${rows.length - 1}` : "*"}/${total ?? "*"}`);
  return new Response(JSON.stringify(rows), { status: 200, statusText: "OK", headers });
}

/** Tables whose rows are told apart by something else than an `id`. */
const ROW_KEYS: Record<string, string[]> = {
  course_enrollments: ["course_id", "student_id"],
  course_leavers: ["course_id", "student_id"],
  school_memberships: ["user_id", "school_id"],
  school_member_suspensions: ["user_id", "school_id"],
  school_member_numbers: ["school_id", "user_id"],
  school_presence: ["user_id", "school_id"],
  school_owner_power_grants: ["school_id", "user_id", "power"],
  chat_channel_members: ["channel_id", "user_id"],
  chat_direct_hides: ["channel_id", "user_id"],
  chat_message_translations: ["message_id", "lang"],
  platform_announcement_people: ["announcement_id", "user_id"],
  platform_supervisor_permissions: ["user_id"],
  school_money_record_rows: ["record_id", "section", "n"],
  user_activity_days: ["user_id", "day"],
};

/** The same read in an order no two rows share, or null when it already is. */
function inFixedOrder(url: URL): URL | null {
  const order = url.searchParams.get("order");
  const have = new Set((order ?? "").split(",").map((part) => part.split(".")[0]));
  const missing = (ROW_KEYS[url.pathname.split("/").pop() ?? ""] ?? ["id"]).filter((col) => !have.has(col));
  if (!missing.length) return null;
  const next = new URL(url.toString());
  next.searchParams.set("order", [...(order ? [order] : []), ...missing].join(","));
  return next;
}

/** A GET read, paged past the max-rows cap. */
async function fetchAllPages(url: URL, init: RequestInit): Promise<{ res: Response; rows?: unknown[]; total: number | null }> {
  // An explicit limit above the cap ("up to 10,000 rows"): page up to it.
  const want = Number(url.searchParams.get("limit")) || Infinity;
  let first = await fetchRest(url, init, "GET");
  if (!first.ok) return { res: first, total: null };
  let body = await first.text();
  let rows: unknown;
  try {
    rows = JSON.parse(body);
  } catch {
    return { res: new Response(body, { status: first.status, statusText: first.statusText, headers: first.headers }), total: null };
  }
  if (!Array.isArray(rows)) return { res: new Response(body, { status: first.status, statusText: first.statusText, headers: first.headers }), total: null };
  // More than one page: from the start again, in an order that is the same for every page.
  const ordered = rows.length >= MAX_ROWS && rows.length < want ? inFixedOrder(url) : null;
  if (ordered) {
    const again = await fetchRest(ordered, init, "GET");
    if (again.status >= 500) return { res: again, total: null };
    // Refused (a table or view without that column): as it was.
    if (again.ok) {
      url = ordered;
      first = again;
      body = await again.text();
      rows = JSON.parse(body) as unknown[];
    }
  }
  const all = rows as unknown[];
  let page = rows as unknown[];
  for (let n = 1; page.length >= MAX_ROWS && all.length < want && n < MAX_PAGES; n++) {
    const next = new URL(url.toString());
    next.searchParams.set("limit", String(Math.min(MAX_ROWS, want - all.length)));
    next.searchParams.set("offset", String(n * MAX_ROWS));
    const r = await fetchRest(next, init, "GET");
    if (!r.ok) return { res: r, total: null };
    page = (await r.json()) as unknown[];
    all.push(...page);
  }
  if (all.length > want) all.length = want;
  return { res: first, rows: all, total: totalFrom(first) };
}

/** Every request of the Supabase clients; one that fails is noted (lib/dbFailures.ts). */
export function restFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const href = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
  return noteFailure(href.split("?")[0].replace(/^https?:\/\/[^/]+/, ""), method, () => send(input, init, href));
}

async function send(input: string | URL | Request, init: RequestInit, href: string): Promise<Response> {
  const method = (init.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
  if (!href.includes("/rest/v1/") || href.includes("/rest/v1/rpc/") || !["GET", "HEAD", "PATCH", "DELETE"].includes(method)) {
    return fetch(input, init);
  }
  const url = new URL(href);
  const headers = new Headers(init.headers);
  const accept = headers.get("accept") ?? "";
  // A limit above the cap was cut at the cap without a word: an export "of up
  // to 10,000 rows" held the first 1,000. Such a read is paged up to its limit.
  const overCap = Number(url.searchParams.get("limit")) > MAX_ROWS;
  const pageable =
    method === "GET" &&
    (!url.searchParams.has("limit") || overCap) &&
    !url.searchParams.has("offset") &&
    !headers.has("range") &&
    !accept.includes("vnd.pgrst") &&
    !accept.includes("text/csv");
  const parts = splitUrl(url);
  if (!parts && !pageable) return fetchRest(input, init, method);

  if (method === "HEAD") {
    // A count over a long id list: add up the chunks' counts.
    let total: number | null = 0;
    let last: Response | null = null;
    for (const part of parts!) {
      const r = await fetchRest(part, init, method);
      if (!r.ok) return r;
      const t = totalFrom(r);
      total = total !== null && t !== null ? total + t : null;
      last = r;
    }
    const h = new Headers(last!.headers);
    h.set("content-range", `*/${total ?? "*"}`);
    return new Response(null, { status: 200, statusText: "OK", headers: h });
  }

  if (method !== "GET") {
    // A long PATCH/DELETE filter: run it per chunk and merge any returned rows.
    let last: Response | null = null;
    const rows: unknown[] = [];
    for (const part of parts!) {
      const r = await fetchRest(part, init, method);
      if (!r.ok) return r;
      const text = await r.text();
      if (text) {
        try {
          const j = JSON.parse(text);
          if (Array.isArray(j)) rows.push(...j);
        } catch {
          /* not JSON: nothing to merge */
        }
      }
      last = new Response(text || null, { status: r.status, statusText: r.statusText, headers: r.headers });
    }
    return rows.length ? jsonResponse(last!, rows, null) : last!;
  }

  const urls = parts ?? [url];
  let first: Response | null = null;
  const all: unknown[] = [];
  let total: number | null = 0;
  for (const u of urls) {
    const got = pageable ? await fetchAllPages(u, init) : { res: await fetchRest(u, init, method), total: null as number | null };
    if (!got.res.ok) return got.res;
    let rows = got.rows;
    if (!rows) {
      const text = await got.res.text();
      try {
        const j = JSON.parse(text);
        if (!Array.isArray(j)) return new Response(text, { status: got.res.status, statusText: got.res.statusText, headers: got.res.headers });
        rows = j;
      } catch {
        return new Response(text, { status: got.res.status, statusText: got.res.statusText, headers: got.res.headers });
      }
      got.total = totalFrom(got.res);
    }
    first ??= got.res;
    all.push(...rows!);
    total = total !== null && got.total !== null ? total + got.total : null;
  }
  const order = url.searchParams.get("order");
  if (urls.length > 1 && order) {
    const cmp = compareBy(order);
    if (cmp) (all as Json[]).sort(cmp);
  }
  const limit = Number(url.searchParams.get("limit"));
  if (urls.length > 1 && limit > 0 && all.length > limit) all.length = limit;
  return jsonResponse(first!, all, total);
}
