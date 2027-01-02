// Builds the scenario ctx (call/check/expect/ok/show/seed/db/emails/...) on the real stack.
import fs from "node:fs";
import path from "node:path";
import { HERE, db, applySeed, makeG, tokenFor, translatePath, toDb, fromDb, seedWarnings, A, sql } from "./harness.mjs";
import { SERVICE_KEY, ANON_KEY } from "./keys.mjs";
import { startGateway, gw } from "./gateway.mjs";

export async function makeCtx({ seedObject, filter = process.argv[2] ?? "", name = "suite", afterSeed = null }) {
  // Port 0: the system hands out a free port. A random port in a range
  // sometimes hit one still in use (EADDRINUSE) when suites run back to back.
  const gwServer = startGateway(0);
  await new Promise((resolve, reject) => {
    if (gwServer.listening) return resolve();
    gwServer.once("listening", resolve);
    gwServer.once("error", reject);
  });
  const GW_PORT = gwServer.address().port;
  gw.port = GW_PORT;
  process.env.SUPABASE_URL = `http://127.0.0.1:${GW_PORT}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
  process.env.SUPABASE_ANON_KEY = ANON_KEY;
  process.env.ALLOWED_ORIGINS ??= "http://localhost:3000";
  process.env.SMTP_HOST = "smtp.test"; process.env.SMTP_USER = "u"; process.env.SMTP_PASS = "p";
  process.env.APP_URL ??= "https://app.test";
  process.env.NODE_ENV ??= "development"; // unset counts as live (lib/runMode.ts)
  process.env.CRON_SECRET ??= "cron-secret-test";
  process.env.APP_LOG ??= path.join(HERE, `logs/${name}.app.log`);
  fs.mkdirSync(path.join(HERE, "logs"), { recursive: true });
  fs.writeFileSync(process.env.APP_LOG, "");
  const mod = await import(process.env.APP_OUT || path.join(HERE, "out/app.mjs"));
  const app = mod.app;
  const emails = (globalThis.__emails ??= []);
  const G = makeG(gw);
  globalThis.__fake = G;
  const schemaErrors = [];
  const server = app.listen(0);
  server.keepAliveTimeout = 120000; // the sync psql proxy can block the loop; don't let idle sockets race-close
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const seen = new Set();
  function seed(extra) {
    for (const id of seen) mod.invalidateCachedProfile(id);
    seen.clear();
    mod.invalidateSchoolCaches();
    emails.length = 0; gw.storageLog.length = 0; gw.generatedLinks.length = 0; gw.generateLinkFails = false;
    applySeed(seedObject(extra));
    afterSeed?.();
  }
  let ipSeq = 1;
  // Past 3000 calls a minute from one address the API answers 429, and a sweep
  // that skips refusals would pass having checked nothing: a new address every
  // 1000 calls (and per check, below). What is still refused is printed.
  let fromThisIp = 0;
  const refused = new Map();
  const serverErrors = [];
  /** Called inside a check that breaks something on purpose, where 500 is the right answer. */
  let crashAllowed = false;
  const allow500 = () => { crashAllowed = true; };
  async function call(method, p, user, body, extraHeaders = {}) {
    if (++fromThisIp > 1000) { fromThisIp = 1; ipSeq++; }
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const headers = { "X-Forwarded-For": `10.9.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`, ...extraHeaders };
    if (user) {
      const raw = String(user);
      headers.Authorization = `Bearer ${tokenFor(raw)}`;
      seen.add(A.toU.get(raw) ?? raw);
    }
    if (body && !isForm) headers["Content-Type"] = "application/json";
    const r = await fetch(base + translatePath(p), { method, headers, body: body ? (isForm ? body : JSON.stringify(toDb(body))) : undefined });
    const text = await r.text();
    let json = null;
    try { json = fromDb(JSON.parse(text)); } catch {}
    // fire-and-forget side effects (notifications, audit log) land a few ms after the response
    if (method !== "GET") await new Promise((res) => setTimeout(res, Number(process.env.POST_SETTLE_MS ?? 80)));
    if (r.status === 429) refused.set(`${method} ${p.split("?")[0]}`, (refused.get(`${method} ${p.split("?")[0]}`) ?? 0) + 1);
    if (r.status >= 500) serverErrors.push(`${method} ${p} -> ${r.status} ${text.slice(0, 200)}`);
    return { status: r.status, json, text: fromDb(text), headers: r.headers };
  }
  /** GET for sweeps: the per-person limit counts per token, and a token changes every second here, so a refused call is asked again. */
  async function sweepGet(p, user) {
    let r = await call("GET", p, user);
    for (let i = 0; r.status === 429 && i < 3; i++) { await new Promise((res) => setTimeout(res, 1100)); ipSeq++; fromThisIp = 0; r = await call("GET", p, user); }
    return r;
  }
  async function callText(method, p, user) { const r = await call(method, p, user); return { status: r.status, text: r.text, type: r.headers.get("content-type") }; }
  const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  // What the app still does after answering (tell members, e-mail them) is over: at least `ms`, then until it has
  // asked the database nothing for 120 ms. A fixed wait was too short on a slow machine, and the next request got the blame.
  const quiet = async (ms = 150) => {
    await settle(ms);
    for (const end = Date.now() + 5000; Date.now() < end && (gw.open > 0 || Date.now() - gw.lastAt < 120); ) await settle(20);
  };
  const results = [];
  const tooMany = () => { const n = [...refused.values()].reduce((a, b) => a + b, 0); return n ? `  [429 x${n}: ${[...refused.keys()].slice(0, 4).join(", ")}]` : ""; };
  // RS_PART=2/3 runs every third check from the second one (each check starts
  // from its own fresh seed), so a long suite can run in parts side by side.
  const partText = process.env.RS_PART || "";
  const [part, parts] = partText ? partText.split("/").map(Number) : [1, 1];
  if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) throw new Error(`RS_PART must look like 2/3, not "${partText}"`);
  let position = 0;
  let finished = false;
  async function check(nm, fn) {
    // Written under the finish() line it ran, failed, and nobody was told.
    if (finished) throw new Error(`"${nm}" comes after finish(): it would not be counted`);
    if (filter && !nm.includes(filter)) return;
    if (position++ % parts !== part - 1) return;
    try { seed(); } catch (e) { results.push(["FAIL", `${nm}: SEED ERROR ${e.message}`]); return; }
    ipSeq++; fromThisIp = 0;
    refused.clear();
    serverErrors.length = 0;
    crashAllowed = false;
    try {
      await fn();
      await settle();
      // A 500 is a crash the person sees, however well the rest of the check went.
      const crashed = serverErrors.filter((e) => e.includes(" -> 500 "));
      if (crashed.length && !crashAllowed) throw new Error("the server answered 500 (use allow500() only where the check breaks something on purpose)");
      results.push(["ok  ", nm + (serverErrors.length ? `  [5xx seen: ${serverErrors.join(" | ")}]` : "") + tooMany()]);
    } catch (e) {
      results.push(["FAIL", `${nm}: ${e.message}${serverErrors.length ? `  [5xx: ${serverErrors.join(" | ")}]` : ""}`]);
    }
  }
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
  const show = (r) => `${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`;
  const ok = (r, what, code) => { expect(code ? r.status === code : r.status < 300, `${what}: ${show(r)}`); return r.json; };
  const DAY = 86400000;
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  function finish() {
    finished = true;
    server.close(); gwServer.close();
    for (const [s, n] of results) console.log(s, n);
    const failed = results.filter((r) => r[0] === "FAIL").length;
    const warn = [...new Set(seedWarnings)];
    if (warn.length) console.log("\nseed warnings:\n  " + warn.slice(0, 40).join("\n  "));
    if (parts > 1) console.log(`\npart ${part} of ${parts}: ${results.length} of ${position} checks`);
    console.log(`\n${results.length - failed}/${results.length} passed`);
    // A filter that matches nothing (a renamed check) looked like a suite that passed.
    if (!results.length && parts === 1) { console.log(`No check ran${filter ? `: none has "${filter}" in its name` : ""}.`); return 1; }
    return failed;
  }
  return { quiet, callText, call, sweepGet, check, allow500, expect, ok, show, seed, db, iso, DAY, settle, emails, storageLog: gw.storageLog, schemaErrors, results, G, F: G, finish, base, sql, A, createAssignment: (u, c, b) => call("POST", `/courses/${c}/assignments`, u, b) };
}
