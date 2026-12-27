// Malformed and random input on EVERY write route of the API (routes.txt, made
// by gen-routes.mjs), in the isolation world: wrong types, nested objects,
// arrays, nulls, huge and negative numbers, NUL bytes, lone surrogates,
// right-to-left marks, very long strings, prototype keys, bodies that aren't
// JSON objects at all, and odd ids in the path.
//
// What must hold, whatever is sent:
//   - no answer is a 500 (a refusal is a 4xx; "not set up" is a named 503);
//   - no request hangs;
//   - nothing odd is written: no "[object Object]", "undefined" or "NaN" where
//     a text belongs, no text of 100,000 characters stored as it came;
//   - Object.prototype stays as it was.
//
// Each route starts from a valid body (suites/isolation/bodies.mjs) so the
// mutation reaches the route's own code, sent by the school's owner, the super
// admin, a teacher, a student and nobody. Which field gets which value is
// drawn from a seeded generator: FUZZ_SEED replays a run (another seed tries
// other values), FUZZ_PER_KEY=3 FUZZ_KEYS=14 go deeper (half an hour),
// FUZZ_ONLY="POST /chat" keeps the routes that match.
//
//   node suites/fuzz/run.mjs                    today's quarter of the routes
//   FUZZ_PART=all node suites/fuzz/run.mjs      every route (a deep sweep)
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

process.env.ISO_NAME ??= "fuzz";
const { ctx, check, expect, sql, switchTo, HERE: ISO_HERE, snapRows, changeMark } = await import("../isolation/lib.mjs");
const { idsOf, fillPath, probeBody } = await import("../isolation/world.mjs");
const { BODIES } = await import("../isolation/bodies.mjs");
const { tokenFor, translatePath, toDb } = await import("../../harness.mjs");

const RS = path.join(ISO_HERE, "../..");
const SEED = Number(process.env.FUZZ_SEED ?? 20261227);
const PER_KEY = Number(process.env.FUZZ_PER_KEY ?? 2);
const MAX_KEYS = Number(process.env.FUZZ_KEYS ?? 5);
const ONLY = process.env.FUZZ_ONLY ?? "";
// All of it takes twenty minutes: a run takes a quarter of the routes, another one each day. FUZZ_PART=all for everything, FUZZ_PART=2 for that quarter.
const PARTS = 4;
const PART = ONLY || process.env.FUZZ_PART === "all" ? null : Number(process.env.FUZZ_PART ?? Math.floor(Date.now() / 86_400_000) % PARTS);
const mine = (line) => PART === null || hash(line) % PARTS === PART;
const TIMEOUT_MS = 20_000;

// ── what is sent ────────────────────────────────────────────────────────────
const LONG = "L".repeat(120_000);
const nested = (n) => { let o = "x"; for (let i = 0; i < n; i++) o = i % 2 ? [o] : { a: o }; return o; };
const NIL = "00000000-0000-0000-0000-000000000000";
const VALUES = [
  null, true, false, 0, -1, 1.5, 1e308, -1e308, 2147483648, -2147483649, 9007199254740993, 1e-9,
  "", " ", "a\u0000b", "\ud83d", "x\udc00y", "\u202e\u200fdlrow \u202d", "\ufeff\u200b", LONG, "' or 1=1 --", "x,y).or(id.neq.z", "*", "%_%", "a\"b\\c",
  "not-a-uuid", NIL, "00000000-0000-0000-0000-00000000000g", "<img src=x onerror=alert(1)>", "=1+1", "2026-02-30", "0000-00-00T00:00:00Z", "99999-01-01", "-1", "1e400", "nan",
  "__proto__", "constructor", "toString", "javascript:alert(1)", "https://169.254.169.254/latest", "a@b", "a@b.c\r\nBcc: x@y.z",
  {}, { a: 1 }, { $gt: "" }, { toString: 1 }, { length: 5 }, { id: NIL }, [], [[]], [null], ["x", 1, {}], [NIL], Array(3000).fill("x"), nested(60),
];
const WHOLE = [
  ["null", "null"], ["an array", "[]"], ["a string", '"x"'], ["a number", "7"], ["an empty object", "{}"], ["true", "true"],
  ["cut-off JSON", '{"a":'], ["nothing, as JSON", ""], ["a nest 6000 deep", "[".repeat(6000) + "]".repeat(6000)],
  ["a key twice", '{"email":"a@x.test","email":{"x":1},"name":"a","name":["b"]}'],
];
const PATH_IDS = ["null", "undefined", "not-a-uuid", NIL, "%00", "..%2f..%2fx", "%ED%A0%80", "x".repeat(3000), "%E2%80%AE", "0", "-1", "__proto__", "1;select 1", "a,b)(c"];

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const describe = (v) => { const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v); return s.length > 60 ? `${s.slice(0, 40)}…(${s.length})` : s; };

// The body fields each route file reads, besides the valid body's own.
const SRC = path.join(RS, "../../artifacts/api-server/src/routes");
const fieldsOfFile = new Map();
function fieldsOf(file) {
  if (!fieldsOfFile.has(file)) {
    const s = fs.existsSync(path.join(SRC, `${file}.ts`)) ? fs.readFileSync(path.join(SRC, `${file}.ts`), "utf8") : "";
    const names = new Set();
    for (const m of s.matchAll(/\{([^{}]{1,600})\}\s*=\s*(?:\(?\s*req\.body|body\b|b\b)/g)) for (const part of m[1].split(",")) { const k = /^\s*(?:\.\.\.)?([A-Za-z_]\w*)/.exec(part)?.[1]; if (k) names.add(k); }
    for (const m of s.matchAll(/\b(?:req\.body|body|b)\??\.([A-Za-z_]\w*)/g)) names.add(m[1]);
    for (const m of s.matchAll(/\b(?:req\.body|body|b)\[["']([A-Za-z_]\w*)["']\]/g)) names.add(m[1]);
    fieldsOfFile.set(file, { names, text: s });
  }
  return fieldsOfFile.get(file);
}

// ── sending ─────────────────────────────────────────────────────────────────
const appFile = pathToFileURL(process.env.APP_OUT || path.join(RS, "out/app.mjs")).href;
let base = ctx.base, instances = 1, ipSeq = 1, fromIp = 0;
const servers = [];
/** The small per-account limits (e-mails, applications, uploads) are kept per server: a fresh one when they are used up. */
async function freshServer() {
  const mod = await import(`${appFile}?instance=fuzz${++instances}`);
  const server = mod.app.listen(0);
  servers.push(server);
  base = `http://127.0.0.1:${server.address().port}/api`;
}
const hangs = [], crashes = [];
let inFlight = "";
process.on("unhandledRejection", (e) => crashes.push(`unhandled rejection during ${inFlight}: ${String(e?.message ?? e).slice(0, 160)}`));
process.on("uncaughtException", (e) => crashes.push(`uncaught exception during ${inFlight}: ${String(e?.message ?? e).slice(0, 160)}`));

async function send(method, p, who, raw, type = "application/json") {
  for (let attempt = 0; ; attempt++) {
    if (++fromIp > 900) { fromIp = 0; ipSeq++; }
    const headers = { "X-Forwarded-For": `10.7.${Math.floor(ipSeq / 250) % 250}.${ipSeq % 250}` };
    if (who) headers.Authorization = `Bearer ${tokenFor(who)}`;
    if (raw !== undefined && type) headers["Content-Type"] = type;
    inFlight = `${method} ${p}`;
    const t0 = Date.now();
    try {
      const r = await fetch(base + p, { method, headers, body: raw, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const text = await r.text();
      if (r.status === 429 && attempt < 2 && instances < 60) { await freshServer(); ipSeq++; fromIp = 0; continue; }
      return { status: r.status, text, ms: Date.now() - t0 };
    } catch (e) {
      return { status: 0, text: String(e?.name ?? e), ms: Date.now() - t0 };
    }
  }
}

// ── the run ─────────────────────────────────────────────────────────────────
const lines = fs.readFileSync(path.join(RS, "routes.txt"), "utf8").trim().split("\n").map((l) => ({ file: l.slice(0, l.indexOf(":")), line: l.slice(l.indexOf(":") + 1) }));
// Stripe's webhook reads the raw bytes and checks a signature (suites/money, public); the scheduled work has its own secret.
const SKIP = /^(POST \/stripe\/webhook|POST \/internal\/)/;
const writes = lines.filter((r) => !r.line.startsWith("GET ") && !SKIP.test(r.line) && (!ONLY || r.line.includes(ONLY)) && mine(r.line));
const gets = lines.filter((r) => r.line.startsWith("GET ") && (!ONLY || r.line.includes(ONLY)) && mine(r.line));

/** 5xx answers that are a named "not set up here" and not a fault: no model key, no Stripe key, a file that isn't a PDF. */
const EXPECTED_5XX = /"code":"(not_set_up|setup_missing|ai_not_configured|stripe_not_configured|maintenance)"|not configured|isn't set up|is not set up|not available yet|connected (on this platform )?yet|Could not create a download link/i;
const ODD = /\[object Object\]|"(undefined|NaN|Infinity|-Infinity)"/;

const found = new Map();
const add = (kind, line, what, example) => {
  const key = `${kind} | ${line} | ${what}`;
  const f = found.get(key) ?? { n: 0, example };
  f.n++;
  found.set(key, f);
};

async function fuzzRoute({ file, line }, who, V, rand, counts, full) {
  const [method, route] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
  const p = translatePath(fillPath(route, V));
  const valid = toDb({ ...probeBody(V), ...(BODIES[line]?.(V) ?? {}) });
  const { names, text } = fieldsOf(file);
  for (const k of names) if (!(k in valid)) valid[k] = "x";
  // The fields this file reads at all (a body has eighty names; most routes read five).
  let keys = Object.keys(valid).filter((k) => names.has(k) || (BODIES[line] && k in (BODIES[line](V) ?? {})) || new RegExp(`\\b${k}\\b`).test(text));
  for (let i = keys.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [keys[i], keys[j]] = [keys[j], keys[i]]; }
  keys = keys.slice(0, full ? MAX_KEYS : 3);
  const judge = (r, what, sent) => {
    counts.calls++;
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    if (r.status === 0) { hangs.push(`${line} as ${who ?? "nobody"} with ${what}: ${r.text} after ${r.ms} ms`); add("hang", line, r.text, `${who}: ${what}`); return; }
    if (r.status >= 500 && !EXPECTED_5XX.test(r.text)) add(String(r.status), line, r.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>").slice(0, 140), `${who ?? "nobody"}: ${what}${sent ? "" : ""}`);
    if (r.ms > 8000) add("slow", line, `${Math.round(r.ms / 1000)} s`, `${who ?? "nobody"}: ${what}`);
  };
  for (const [name, raw] of WHOLE) judge(await send(method, p, who, raw), `a body that is ${name}`);
  judge(await send(method, p, who, `{"__proto__":{"fuzzPolluted":1},"constructor":{"prototype":{"fuzzPolluted":1}},${JSON.stringify(valid).slice(1)}`), "prototype keys in the body");
  judge(await send(method, p, who, `a[b][c]=1&__proto__[fuzzPolluted]=1&ids[]=x&ids[]=y&name[]=z&email[x]=1`, "application/x-www-form-urlencoded"), "a form body");
  judge(await send(method, p, who, JSON.stringify(valid), "text/plain"), "JSON sent as text");
  judge(await send(method, p, who, undefined), "no body at all");
  for (const k of keys) {
    for (let i = 0; i < (full ? PER_KEY : 1); i++) {
      const v = VALUES[Math.floor(rand() * VALUES.length)];
      judge(await send(method, p, who, JSON.stringify({ ...valid, [k]: v })), `${k} = ${describe(v)}`);
    }
  }
  // Every field at once, each with a value of its own.
  if (full) for (let i = 0; i < 2; i++) judge(await send(method, p, who, JSON.stringify(Object.fromEntries(Object.keys(valid).map((k) => [k, VALUES[Math.floor(rand() * VALUES.length)]])))), `every field random (#${i})`);
  // Odd ids in the path, with the valid body.
  if (route.includes(":")) for (let i = 0; i < (full ? 4 : 1); i++) {
    const id = PATH_IDS[Math.floor(rand() * PATH_IDS.length)];
    const params = [...route.matchAll(/:\w+/g)];
    const target = params[Math.floor(rand() * params.length)][0];
    const odd = translatePath(fillPath(route.replace(target, "FUZZHERE"), V)).replace("FUZZHERE", id);
    judge(await send(method, odd, who, JSON.stringify(valid)), `${target} = ${id.slice(0, 30)} in the path`);
  }
}

const ACTORS = [["own", true], ["root", true], ["tA", false], ["sA1", false], [null, false]];
const protoBefore = Object.getOwnPropertyNames(Object.prototype).sort().join(",");

await check("every write route, sent malformed and random bodies and ids by an owner, a super admin, a teacher, a student and nobody: never a 500, never a hang, nothing odd stored, Object.prototype untouched", async () => {
  ctx.allow500(); // each one is listed below, by route: that is the check
  const counts = { calls: 0 };
  const odd = [];
  let dirty = false;
  await switchTo("own", "sA");
  for (const r of writes) {
    if (dirty) { ctx.seed(); await switchTo("own", "sA"); dirty = false; }
    const rand = rng(SEED ^ hash(r.line));
    const before = snapRows(), mark = changeMark();
    for (const [who, full] of ACTORS) await fuzzRoute(r, who, idsOf("A", who ?? "own", { openWork: true }), rand, counts, full);
    await ctx.quiet(60);
    if (changeMark() !== mark) {
      dirty = true;
      for (const row of snapRows()) {
        if (before.has(row)) continue;
        const table = row.slice(0, row.indexOf("|"));
        // (The audit log says which address was asked for, and one of those is "undefined".)
        if (table !== "platform_audit_log" && ODD.test(row)) odd.push(`${r.line} stored ${ODD.exec(row)[0]} in ${table}: ${row.slice(0, 200)}`);
        // What the change log and the audit log keep of a request is cut to size by them.
        if (row.includes("L".repeat(100_000))) odd.push(`${r.line} stored a text of 100,000 characters in ${table}`);
      }
    }
    expect(({}).fuzzPolluted === undefined, `${r.line} changed Object.prototype`);
    if (process.env.FUZZ_SHOW) console.log(`${new Date().toISOString().slice(11, 19)} ${r.line} ${counts.calls} ${instances} ${found.size}`);
  }
  const lines5 = [...found].filter(([k]) => !k.startsWith("slow")).map(([k, f]) => `${k}  x${f.n}  e.g. ${f.example}`);
  console.log(`fuzz: ${counts.calls} requests over ${writes.length} write routes (seed ${SEED}, ${PART === null ? "all" : `FUZZ_PART=${PART}`}); answers: ${Object.entries(counts).filter(([k]) => k !== "calls").map(([k, n]) => `${k}: ${n}`).join(", ")}; ${instances} server(s)`);
  for (const [k, f] of found) if (k.startsWith("slow")) console.log(`  ${k}  x${f.n}  e.g. ${f.example}`);
  expect(Object.getOwnPropertyNames(Object.prototype).sort().join(",") === protoBefore && ({}).fuzzPolluted === undefined, "Object.prototype was changed");
  expect(!crashes.length, "errors outside any request:\n   " + [...new Set(crashes)].slice(0, 20).join("\n   "));
  expect(!hangs.length, "requests that never answered:\n   " + hangs.slice(0, 20).join("\n   "));
  expect(!lines5.length, `${lines5.length} kinds of server error:\n   ` + lines5.sort().join("\n   "));
  expect(!odd.length, "odd values stored:\n   " + [...new Set(odd)].slice(0, 40).join("\n   "));
  expect((counts[429] ?? 0) < counts.calls / 20, `${counts[429]} of ${counts.calls} requests were stopped by a rate limit: they tested nothing`);
});

await check("every GET route with odd query values and ids: never a 500, never a hang", async () => {
  ctx.allow500();
  found.clear(); hangs.length = 0;
  const QUERIES = ["limit=-1&offset=-5&page=-1", "limit=1e99&offset=NaN&page=abc", "limit[]=1&limit[]=2&page[x]=1&q[]=a", `q=${"q".repeat(5000)}`, "q=%00&search=%ED%A0%80&status=%E2%80%AE", "from=2026-02-30&to=0000-00-00&date=x&month=13&year=-1",
    "courseId=not-a-uuid&studentId=null&userId=undefined&schoolId=__proto__", "q=a,b)(c.or(id.neq.x&search=*&sort=;drop&order=x.y", "__proto__[fuzzPolluted]=1&constructor[prototype][fuzzPolluted]=1", "before=x&after=y&since=1e400&days=99999999999&range=-1"];
  const counts = { calls: 0 };
  await switchTo("own", "sA");
  for (const { line } of gets) {
    const route = line.slice(4);
    const rand = rng(SEED ^ hash(line));
    for (const who of ["own", "root", "sA1"]) {
      const V = idsOf("A", who, { openWork: true });
      const p = translatePath(fillPath(route, V));
      for (const q of QUERIES) {
        const r = await send("GET", `${p}?${q}`, who);
        counts.calls++;
        counts[r.status] = (counts[r.status] ?? 0) + 1;
        if (r.status === 0) hangs.push(`${line}?${q.slice(0, 40)} as ${who}: ${r.text}`);
        else if (r.status >= 500 && !EXPECTED_5XX.test(r.text)) add(String(r.status), line, r.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>").slice(0, 140), `${who}: ?${q.slice(0, 60)}`);
      }
      if (route.includes(":")) {
        const id = PATH_IDS[Math.floor(rand() * PATH_IDS.length)];
        const params = [...route.matchAll(/:\w+/g)];
        const target = params[Math.floor(rand() * params.length)][0];
        const r = await send("GET", translatePath(fillPath(route.replace(target, "FUZZHERE"), V)).replace("FUZZHERE", id), who);
        counts.calls++;
        if (r.status === 0) hangs.push(`${line} with ${target} = ${id.slice(0, 30)} as ${who}: ${r.text}`);
        else if (r.status >= 500 && !EXPECTED_5XX.test(r.text)) add(String(r.status), line, r.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>").slice(0, 140), `${who}: ${target} = ${id.slice(0, 30)}`);
      }
    }
  }
  const lines5 = [...found].map(([k, f]) => `${k}  x${f.n}  e.g. ${f.example}`);
  console.log(`fuzz: ${counts.calls} GET requests over ${gets.length} routes; answers: ${Object.entries(counts).filter(([k]) => k !== "calls").map(([k, n]) => `${k}: ${n}`).join(", ")}`);
  expect(({}).fuzzPolluted === undefined, "a query string changed Object.prototype");
  expect(!hangs.length, "requests that never answered:\n   " + hangs.slice(0, 20).join("\n   "));
  expect(!lines5.length, `${lines5.length} kinds of server error:\n   ` + lines5.sort().join("\n   "));
});

for (const s of servers) s.close();
process.exit(ctx.finish() ? 1 : 0);
