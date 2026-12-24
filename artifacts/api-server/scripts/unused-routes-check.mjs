#!/usr/bin/env node
// Unused-routes check (CLAUDE.md rule 4: "If the UI doesn't call an endpoint,
// delete it rather than leaving it reachable").
//
// Lists every API route (router.get/post/put/patch/delete("...") and
// bulkRoute("...") in src/routes/*.ts) and every call the web app makes
// (string and template literals starting with /api/ in
// artifacts/solomonquest/src, plus the generated client hooks it uses from
// lib/api-client-react). A route nothing calls must be either deleted or
// listed in scripts/unused-routes-allow.txt with the reason it is reachable on
// purpose (cron/maintenance, webhooks, links in emails, public pages,
// scripts, the keepalive job...). It also fails when the web app calls a
// route that doesn't exist (removed while still in use, or a typo).
//
//   node scripts/unused-routes-check.mjs          exit 1 on an unlisted unused route or a stale allow-list entry
//   node scripts/unused-routes-check.mjs --list   also print the routes the web app calls
import fs from "node:fs";
import path from "node:path";

const API = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REPO = path.resolve(API, "../..");
const WEB = path.join(REPO, "artifacts/solomonquest/src");
const CLIENT = path.join(REPO, "lib/api-client-react/src/generated/api.ts");
const ALLOW_FILE = path.join(API, "scripts/unused-routes-allow.txt");
const LIST = process.argv.includes("--list");

function walk(dir, exts, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) { if (f !== "node_modules") walk(p, exts, out); }
    else if (exts.some((e) => p.endsWith(e))) out.push(p);
  }
  return out;
}

// ── backend routes ──────────────────────────────────────────────────────────
const routes = [];
for (const file of walk(path.join(API, "src/routes"), [".ts"])) {
  const src = fs.readFileSync(file, "utf8");
  const rel = path.relative(API, file);
  for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)) routes.push({ method: m[1].toUpperCase(), path: m[2], file: rel });
  for (const m of src.matchAll(/bulkRoute\(\s*["'`]([^"'`]+)["'`]/g)) routes.push({ method: "POST", path: m[1], file: rel });
}

// ── what the web app calls ──────────────────────────────────────────────────
// A call is (method or null, path with "*" for dynamic segments). null = the
// method could not be read from the code: it matches any method of the path.
const calls = [];
/** ${...} expressions (nested braces and templates included) -> "*". */
function stripExpressions(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "$" && raw[i + 1] === "{") {
      let depth = 1;
      i += 2;
      for (; i < raw.length && depth > 0; i++) {
        if (raw[i] === "{") depth++;
        else if (raw[i] === "}") depth--;
      }
      i--;
      out += "*";
      continue;
    }
    out += raw[i];
  }
  return out;
}
const normalise = (raw) => {
  let p = stripExpressions(raw).split("?")[0].split("#")[0];
  p = p.replace(/^\/api(?=\/|$)/, "").replace(/\/+$/, "");
  return p || "/";
};

/** String and template literals of a source file: { start, end, text } (template text keeps its ${...}). */
function literals(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue; }
    if (ch === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2); if (i < 0) break; i += 2; continue; }
    if (ch === "/" && /[(,=:[!&|?{};]\s*$|^\s*$|\breturn\s*$/.test(src.slice(Math.max(0, i - 20), i).replace(/^[^\n]*\n/, "") || "")) {
      // a regex literal: skip it (it can hold quotes and backticks)
      let j = i + 1, inClass = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") inClass = true;
        else if (src[j] === "]") inClass = false;
        else if (src[j] === "/" && !inClass) break;
        j++;
      }
      if (j < n && src[j] === "/") { i = j + 1; continue; }
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && src[j] !== ch && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      out.push({ start: i, end: j + 1, text: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (ch === "`") {
      let j = i + 1, depth = 0;
      while (j < n) {
        if (src[j] === "\\") { j += 2; continue; }
        if (depth === 0 && src[j] === "`") break;
        if (src[j] === "$" && src[j + 1] === "{") { depth++; j += 2; continue; }
        if (depth > 0 && src[j] === "}") { depth--; j++; continue; }
        if (depth > 0 && src[j] === "`") { // nested template inside ${...}
          j++;
          while (j < n && src[j] !== "`") j += src[j] === "\\" ? 2 : 1;
          j++;
          continue;
        }
        j++;
      }
      out.push({ start: i, end: j + 1, text: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** The method given in the same call as the literal at `end` (the rest of the call's arguments), or null. */
function methodAfter(src, end) {
  let depth = 1;
  let j = end;
  for (; j < src.length && depth > 0; j++) {
    if (src[j] === "(" || src[j] === "{" || src[j] === "[") depth++;
    else if (src[j] === ")" || src[j] === "}" || src[j] === "]") depth--;
    if (j - end > 2000) break;
  }
  const rest = src.slice(end, j);
  const m = rest.match(/method:\s*["'`]([A-Za-z]+)["'`]/);
  if (m) return m[1].toUpperCase();
  // No other argument: a GET. Options passed in a variable: unknown (matches any method).
  return /^\s*\)$/.test(rest) ? "GET" : null;
}
/** Is the literal the first argument of a call (`name(` or `name<T>(` right before it)? */
function calledBy(src, start) {
  let i = start - 1;
  while (i >= 0 && /\s/.test(src[i])) i--;
  if (src[i] !== "(") return null;
  i--;
  while (i >= 0 && /\s/.test(src[i])) i--;
  if (src[i] === ">") {
    // generic arguments: name<...>( ; walk back to the matching "<"
    let depth = 0;
    for (; i >= 0; i--) {
      if (src[i] === ">") depth++;
      else if (src[i] === "<" && --depth === 0) break;
      if (start - i > 400) return null;
    }
    i--;
    while (i >= 0 && /\s/.test(src[i])) i--;
  }
  const m = src.slice(Math.max(0, i - 60), i + 1).match(/([A-Za-z_$][\w$]*)$/);
  return m ? m[1] : null;
}

const webFiles = walk(WEB, [".ts", ".tsx"]).map((f) => ({ f, src: fs.readFileSync(f, "utf8") }));
// Helpers that prefix "/api" themselves (authedApi("/x"), modulesApi(`/x/${id}`),
// postBulk("/bulk/..."), ...): any function whose body fetches `/api${p}` with
// p its first parameter. Their calls with a literal path are API calls too.
const helpers = new Set();
for (const { src } of webFiles) {
  for (const m of src.matchAll(/`\/api\$\{(\w+)\}/g)) {
    const param = m[1];
    const defs = [...src.slice(0, m.index).matchAll(new RegExp(`(?:function\\s+(\\w+)\\s*(?:<[^>]*>)?\\s*\\(\\s*${param}\\b|(?:const|let)\\s+(\\w+)\\s*=\\s*(?:async\\s*)?(?:<[^>]*>)?\\s*\\(\\s*${param}\\b)`, "g"))];
    const last = defs[defs.length - 1];
    if (last) helpers.add(last[1] ?? last[2]);
  }
}
// ownCall (lib/helpSession.ts) takes the whole path and always posts.
const ALWAYS_POST = new Set(["ownCall", "postBulk", "post", "postToken"]);
for (const { f, src } of webFiles) {
  const where = path.relative(REPO, f);
  const lits = literals(src);
  // const base = `/api/x/${id}` used later as `${base}/y`
  const prefixes = new Map();
  for (const l of lits) {
    if (!/^\/api\//.test(l.text)) continue;
    const decl = src.slice(Math.max(0, l.start - 80), l.start).match(/(?:const|let)\s+(\w+)\s*=\s*$/);
    if (decl) prefixes.set(decl[1], l.text);
  }
  for (const l of lits) {
    let text = l.text;
    const viaPrefix = text.match(/^\$\{(\w+)\}(.*)$/);
    if (viaPrefix && prefixes.has(viaPrefix[1])) text = prefixes.get(viaPrefix[1]) + viaPrefix[2];
    const caller = calledBy(src, l.start);
    const isApi = /^\/api(\/|$)/.test(text) || (text.startsWith("/") && caller && helpers.has(caller));
    if (!isApi) continue;
    const method = caller && ALWAYS_POST.has(caller) && (caller === "ownCall" || helpers.has(caller)) ? "POST" : caller ? methodAfter(src, l.end) : null;
    calls.push({ method, path: normalise(text), where: `${where}${caller ? ` (${caller})` : ""}` });
  }
}
if (LIST) console.log("API helpers in the web app: " + [...helpers].sort().join(", "));

// Generated hooks (orval): only those the web app uses. get<X>Url() holds the
// path; <x>() calls customFetch(get<X>Url(...), { method }); the hook is use<X>.
if (fs.existsSync(CLIENT)) {
  const client = fs.readFileSync(CLIENT, "utf8");
  const webSrc = webFiles.map((w) => w.src).join("\n");
  const urlOf = new Map();
  for (const m of client.matchAll(/export const (get\w+Url) = \([^)]*\) => \{([\s\S]*?)\n\}/g)) {
    const lit = m[2].match(/`(\/api\/[^`]*)`(?![\s\S]*`\/api\/)/) ?? m[2].match(/`(\/api\/[^`]*)`/);
    if (lit) urlOf.set(m[1], lit[1]);
  }
  for (const m of client.matchAll(/export const (\w+) = async \([^)]*\)[^{]*\{\s*return customFetch<[^>]*>\((get\w+Url)\([^)]*\),\s*\{[\s\S]*?method:\s*['"](\w+)['"]/g)) {
    const fn = m[1];
    const hook = "use" + fn[0].toUpperCase() + fn.slice(1);
    if (!urlOf.has(m[2]) || !new RegExp(`\\b(${fn}|${hook})\\b`).test(webSrc)) continue;
    calls.push({ method: m[3].toUpperCase(), path: normalise(urlOf.get(m[2])), where: `generated ${hook}` });
  }
}

function matches(route, call) {
  if (call.method && call.method !== route.method) return false;
  const r = route.path.replace(/\/+$/, "").split("/");
  const c = call.path.split("/");
  if (r.length !== c.length) return false;
  return r.every((seg, i) => seg.startsWith(":") || c[i] === "*" || c[i] === seg || (c[i].includes("*") && new RegExp("^" + c[i].replace(/[.+?^$()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(seg)));
}

// ── allow-list ──────────────────────────────────────────────────────────────
const allow = new Map();
for (const raw of fs.existsSync(ALLOW_FILE) ? fs.readFileSync(ALLOW_FILE, "utf8").split("\n") : []) {
  const line = raw.replace(/\s+#.*$/, "").trim();
  if (!line || line.startsWith("#")) continue;
  allow.set(line.replace(/\s+/g, " "), false);
}

// --why "<METHOD> <path>": the web app calls that look like this route (any method).
const why = process.argv.indexOf("--why");
if (why > 0) {
  const [m, p] = String(process.argv[why + 1] ?? "").split(" ");
  for (const c of calls) if (matches({ method: m, path: p }, { ...c, method: null })) console.log(`${c.method ?? "?"} ${c.path}   ${c.where}`);
  process.exit(0);
}

// The other way round: a web app call no route answers (a route removed
// that the web app still uses, or a typo) is an error too.
const missing = [];
for (const c of calls) {
  const any = routes.filter((r) => matches(r, { ...c, method: null }));
  if (!any.length) missing.push(`${c.method ?? "?"} /api${c.path}   (${c.where}): no such route`);
  else if (c.method && !any.some((r) => r.method === c.method)) missing.push(`${c.method} /api${c.path}   (${c.where}): the route only answers ${[...new Set(any.map((r) => r.method))].join("/")}`);
}

const unused = [];
for (const r of routes) {
  const key = `${r.method} ${r.path}`;
  const used = calls.some((c) => matches(r, c));
  if (used) { if (LIST) console.log(`used     ${key}`); if (allow.has(key)) allow.set(key, "used"); continue; }
  if (allow.has(key)) { allow.set(key, true); if (LIST) console.log(`allowed  ${key}`); continue; }
  unused.push(`${key}   (${r.file})`);
}
const stale = [...allow].filter(([, v]) => v !== true).map(([k, v]) => (v === "used" ? `${k}: the web app calls it now, remove it from the allow-list` : `${k}: no such route any more, remove it from the allow-list`));

for (const m of missing) console.log(`web app calls a missing route: ${m}`);
for (const u of unused) console.log(`unused route: ${u}`);
for (const s of stale) console.log(`stale allow-list entry: ${s}`);
if (unused.length) console.log(`\nunused-routes-check: ${unused.length} route(s) the web app never calls. Delete them, or list them in scripts/unused-routes-allow.txt with who calls them (cron, webhook, email link, public page, script).`);
if (missing.length) console.log(`\nunused-routes-check: ${missing.length} web app call(s) no API route answers.`);
if (unused.length || stale.length || missing.length) process.exit(1);
console.log(`unused-routes-check: ok (${routes.length} routes, ${routes.length - [...allow.values()].filter((v) => v === true).length} called by the web app, ${[...allow.values()].filter((v) => v === true).length} allowed non-UI routes)`);
