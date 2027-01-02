// Real-stack scenario harness: runs the fake-backed scenario suites against
// the REAL Express app (built from src with the real supabase-js client and
// real token verification), talking through the in-process gateway to real
// PostgREST + Postgres.
//
// What it provides to ported scenarios (same shape as the fake harness):
//   db      sync proxy over Postgres: db.table -> rows (array), row.field = v -> UPDATE,
//           db.table.push(row) -> INSERT, db.table = [...] -> DELETE + INSERT, db.table.length = 0 -> DELETE
//   seed(S) truncate everything and insert seed object S (alias ids like "sA" mapped to fresh uuids)
//   call()  HTTP to the app; "tok-<alias>" users become real HS256 JWTs; aliases in path/body -> uuids,
//           uuids in the response -> aliases
//   G       globalThis.__fake stand-in: authUsers overrides, generatedLinks, generateLinkFails
//   emails  captured outgoing mail (nodemailer stubbed — the only fake left)
import { spawnSync } from "node:child_process";
import path from "node:path";
import { signJwt } from "./jwt.mjs";
import { SECRET, SERVICE_KEY, ANON_KEY } from "./keys.mjs";
import { psqlArgs } from "./config.mjs";

export const HERE = path.dirname(new URL(import.meta.url).pathname);
const PSQL = [...psqlArgs(), "-At", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"];
export const dbErrors = [];

export function sql(q) {
  const r = spawnSync("psql", PSQL, { input: q, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status) throw new Error("SQL: " + r.stderr.trim().split("\n").filter((l) => !/NOTICE/.test(l)).join(" ").slice(0, 600));
  return r.stdout;
}
const ident = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const lit = (s) => { const tag = "$j" + Math.random().toString(36).slice(2, 8) + "$"; return tag + s + tag; };

// ── schema metadata ─────────────────────────────────────────────────────────
const meta = { cols: new Map(), pk: new Map(), fk: [] };
for (const line of sql(`select table_name, column_name, udt_name from information_schema.columns where table_schema='public' order by ordinal_position`).trim().split("\n")) {
  const [t, c, u] = line.split("|");
  if (!meta.cols.has(t)) meta.cols.set(t, new Map());
  meta.cols.get(t).set(c, u);
}
for (const line of sql(`select c.relname, string_agg(a.attname, ',' order by array_position(i.indkey::int[], a.attnum::int)) from pg_index i join pg_class c on c.oid=i.indrelid join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid and a.attnum=any(i.indkey) where i.indisprimary and n.nspname='public' group by c.relname`).trim().split("\n")) {
  const [t, cols] = line.split("|");
  meta.pk.set(t, cols.split(","));
}
for (const line of sql(`select conrelid::regclass::text, confrelid::regclass::text from pg_constraint where contype='f' and connamespace='public'::regnamespace`).trim().split("\n")) {
  const [a, b] = line.split("|");
  meta.fk.push([a.replace(/^public\./, ""), b.replace(/^public\./, "")]);
}
meta.fkCols = [];
for (const line of sql(`select c.conrelid::regclass::text, a.attname, c.confrelid::regclass::text from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum = c.conkey[1] where c.contype='f' and c.connamespace='public'::regnamespace and array_length(c.conkey,1)=1`).trim().split("\n")) {
  const [t, col, ref] = line.split("|");
  meta.fkCols.push({ t: t.replace(/^public\./, ""), col, ref: ref.replace(/^public\./, "") });
}
meta.required = new Map(); // NOT NULL columns without a default
for (const line of sql(`select table_name, column_name, udt_name from information_schema.columns where table_schema='public' and is_nullable='NO' and column_default is null and is_generated='NEVER' and identity_generation is null`).trim().split("\n")) {
  const [t, c, u] = line.split("|");
  if (!meta.required.has(t)) meta.required.set(t, []);
  meta.required.get(t).push([c, u]);
}
let autoSeq = 0;
// (Whoever set one in an earlier run is gone by now.)
const savedPlatformSettings = sql(`select coalesce(json_agg(to_jsonb(p) || '{"updated_by": null}'), '[]') from platform_settings p`).trim();
const allTables = [...meta.cols.keys()].filter((t) => !["keepalive"].includes(t));
const isTable = (t) => meta.cols.has(t);

// ── alias <-> uuid ──────────────────────────────────────────────────────────
let checkSeq = Math.floor(Date.now() / 1000) % 0xfffff;
export const A = { toU: new Map(), toA: new Map() };
let aliasSeq = 0;
// Always with a letter (the "a"): the checks that write an id in capitals need one, and the clock alone sometimes gave none.
function freshUuid() {
  aliasSeq++;
  return `${checkSeq.toString(16).padStart(8, "0")}-0000-4000-a000-${aliasSeq.toString(16).padStart(12, "0")}`;
}
export function alias(a) {
  if (!A.toU.has(a)) { const u = freshUuid(); A.toU.set(a, u); A.toA.set(u, a); }
  return A.toU.get(a);
}
export const uuidOf = (a) => A.toU.get(a) ?? a;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
export function fromDb(v) {
  if (typeof v === "string") return v.replace(UUID_RE, (m) => A.toA.get(m.toLowerCase()) ?? m);
  if (Array.isArray(v)) return v.map(fromDb);
  if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) o[fromDb(k)] = fromDb(x); return o; }
  return v;
}
export function toDb(v) {
  if (typeof v === "string") return A.toU.has(v) ? A.toU.get(v) : v.includes("/") ? translatePath(v) : v;
  if (Array.isArray(v)) return v.map(toDb);
  if (v && typeof v === "object" && !(v instanceof Date)) { const o = {}; for (const [k, x] of Object.entries(v)) o[A.toU.has(k) ? A.toU.get(k) : k] = toDb(x); return o; }
  return v;
}

// ── sync table access ───────────────────────────────────────────────────────
export const seedWarnings = [];
function orderClause(t) {
  const c = meta.cols.get(t);
  const parts = [];
  if (c.has("created_at")) parts.push("created_at nulls first");
  for (const k of meta.pk.get(t) ?? []) parts.push(ident(k));
  return parts.length ? "order by " + parts.join(", ") : "";
}
function selectRows(t) {
  return JSON.parse(sql(`select coalesce(json_agg(x), '[]') from (select * from ${ident(t)} ${orderClause(t)}) x`).trim() || "[]");
}
function insertRow(t, row, upsert = true) {
  const c = meta.cols.get(t);
  const dbRow = toDb(row);
  // the fake had no NOT NULL constraints: fill required columns the seed left out with a plausible value
  for (const [col, u] of meta.required.get(t) ?? []) {
    if (dbRow[col] !== undefined && dbRow[col] !== null) continue;
    const v = { text: `auto-${t.replace(/_/g, "-")}-${++autoSeq}`, int4: 1, int8: 1, numeric: 1, bool: false, jsonb: {}, json: {}, date: new Date().toISOString().slice(0, 10), timestamptz: new Date().toISOString() }[u];
    if (v !== undefined) { dbRow[col] = v; seedWarnings.push(`${t}.${col} auto-filled (NOT NULL)`); }
  }
  const keys = Object.keys(dbRow).filter((k) => dbRow[k] !== undefined);
  const unknown = keys.filter((k) => !c.has(k));
  if (unknown.length) seedWarnings.push(`${t}: ignoring unknown column(s) ${unknown.join(",")}`);
  const cols = keys.filter((k) => c.has(k));
  let stubs = "";
  for (const k of cols) if (c.get(k) === "uuid" && typeof dbRow[k] === "string" && !/^[0-9a-f-]{36}$/i.test(dbRow[k])) {
    dbRow[k] = alias(dbRow[k]);
    if (t !== "profiles" && meta.fkCols.some((f) => f.t === t && f.col === k && f.ref === "profiles")) {
      seedWarnings.push(`stub profile for ${t}.${k}=${fromDb(dbRow[k])}`);
      stubs += `insert into auth.users (id) values ('${dbRow[k]}') on conflict do nothing;\n`;
    }
  }
  const j = lit(JSON.stringify(Object.fromEntries(cols.map((k) => [k, dbRow[k]]))));
  if (t === "profiles") {
    const email = dbRow.email ?? `${fromDb(dbRow.id)}@seed.test`.toLowerCase();
    return `insert into auth.users (id, email, email_confirmed_at, last_sign_in_at, raw_user_meta_data) values ('${dbRow.id}', ${lit(email)}, now(), now(), '{}') on conflict do nothing;
      insert into profiles (${cols.map(ident).join(",")}) select ${cols.map(ident).join(",")} from json_populate_record(null::profiles, ${j}::json)
      on conflict (id) do update set ${cols.filter((k) => k !== "id").map((k) => `${ident(k)} = excluded.${ident(k)}`).join(", ") || "id = excluded.id"};`;
  }
  if (!cols.length) return `insert into ${ident(t)} default values;`;
  if (stubs) return stubs + insertRow(t, fromDb(dbRow), upsert);
  const pk = meta.pk.get(t) ?? [];
  const upd = cols.filter((k) => !pk.includes(k));
  const conflict = upsert && pk.length && pk.every((k) => cols.includes(k))
    ? ` on conflict (${pk.map(ident).join(",")}) do ${upd.length ? `update set ${upd.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(", ")}` : "nothing"}` : "";
  return `insert into ${ident(t)} (${cols.map(ident).join(",")}) select ${cols.map(ident).join(",")} from json_populate_record(null::${ident(t)}, ${j}::json)${conflict};`;
}
function pkWhere(t, row) {
  const pk = meta.pk.get(t) ?? Object.keys(row);
  return pk.map((k) => (row[k] === null || row[k] === undefined ? `${ident(k)} is null` : `${ident(k)}::text = ${lit(String(toDb(row[k])))}`)).join(" and ");
}
function wrapRow(t, row) {
  const orig = { ...row };
  return new Proxy(row, {
    deleteProperty(target, k) { if (meta.cols.get(t).has(k)) this.set(target, k, null); delete target[k]; return true; },
    set(target, k, v) {
      target[k] = v;
      if (!meta.cols.get(t).has(k)) { seedWarnings.push(`${t}: set of unknown column ${String(k)} ignored`); return true; }
      const j = lit(JSON.stringify({ [k]: toDb(v) }));
      sql(`update ${ident(t)} set ${ident(k)} = (json_populate_record(null::${ident(t)}, ${j}::json)).${ident(k)} where ${pkWhere(t, orig)}`);
      if ((meta.pk.get(t) ?? []).includes(k)) orig[k] = v;
      return true;
    },
  });
}
function wrapTable(t) {
  const rows = selectRows(t).map((r) => wrapRow(t, fromDb(r)));
  return new Proxy(rows, {
    get(target, k) {
      if (k === "push") return (...items) => { sql(items.map((r) => insertRow(t, r)).join("\n")); target.push(...items); return target.length; };
      if (k === "splice") return (start, n, ...items) => {
        const removed = target.slice(start, start + (n ?? target.length));
        if (removed.length) sql(removed.map((r) => `delete from ${ident(t)} where ${pkWhere(t, r)};`).join("\n"));
        if (items.length) sql(items.map((r) => insertRow(t, r)).join("\n"));
        return Array.prototype.splice.call(target, start, n, ...items);
      };
      return Reflect.get(target, k);
    },
    set(target, k, v) {
      if (k === "length" && v === 0) { sql(`delete from ${ident(t)}`); target.length = 0; return true; }
      return Reflect.set(target, k, v);
    },
  });
}
export const db = new Proxy({}, {
  get(_, t) {
    if (typeof t !== "string") return undefined;
    if (!isTable(t)) return undefined;
    return wrapTable(t);
  },
  set(_, t, arr) {
    if (!isTable(t)) { seedWarnings.push(`db.${t} = ... ignored (no such table)`); return true; }
    // keep rows that are still in the new set (other tables reference them); delete the rest
    const pk = meta.pk.get(t) ?? [];
    const rows = (arr ?? []).map((r) => toDb(r));
    const keep = pk.length ? rows.filter((r) => pk.every((k) => r[k] != null)).map((r) => "(" + pk.map((k) => `${ident(k)}::text = ${lit(String(r[k]))}`).join(" and ") + ")") : [];
    sql(`delete from ${ident(t)}${keep.length ? " where not (" + keep.join(" or ") + ")" : ""};\n` + (arr ?? []).map((r) => insertRow(t, r)).join("\n"));
    return true;
  },
  has(_, t) { return isTable(t); },
  deleteProperty(_, t) { if (isTable(t)) sql(`delete from ${ident(t)}`); return true; },
  ownKeys() { return allTables; },
  getOwnPropertyDescriptor(_, t) { return isTable(t) ? { enumerable: true, configurable: true, value: undefined, writable: true } : undefined; },
});

function topo(tables) {
  const set = new Set(tables), out = [], seen = new Set();
  const visit = (t, stack = new Set()) => {
    if (seen.has(t) || stack.has(t)) return;
    stack.add(t);
    for (const [a, b] of meta.fk) if (a === t && b !== t && set.has(b)) visit(b, stack);
    seen.add(t); out.push(t);
  };
  for (const t of tables) visit(t);
  return out;
}

/** Set `reset.quick` by a suite that seeds thousands of times: truncating every table syncs each file to disk (a second or more on a busy machine). */
export const reset = { quick: false };
let quickResets = 0;
const sequences = sql(`select quote_ident(c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'S' and n.nspname = 'public'`).trim().split("\n").filter(Boolean);
export function truncateAll() {
  // A real one now and then: deleted rows are only cleared up later.
  if (reset.quick && quickResets++ % 100) {
    sql(`set synchronous_commit = off; begin; set local session_replication_role = replica; ${[...allTables.map((t) => `public.${ident(t)}`), "auth.users", "storage.objects"].map((t) => `delete from ${t};`).join(" ")}
       ${sequences.map((q) => `select setval('public.${q}', 1, false);`).join(" ")}
       insert into platform_settings select * from json_populate_recordset(null::platform_settings, ${lit(savedPlatformSettings)}::json) on conflict do nothing; commit;`);
    return;
  }
  sql(`truncate table ${allTables.map(ident).join(", ")} restart identity cascade; delete from auth.users; delete from storage.objects;
       insert into platform_settings select * from json_populate_recordset(null::platform_settings, ${lit(savedPlatformSettings)}::json) on conflict do nothing;`);
}

/** Truncates everything and inserts the seed object (alias ids -> fresh uuids). */
export function applySeed(S) {
  checkSeq++; aliasSeq = 0; A.toU.clear(); A.toA.clear();
  // every `id` value in the seed is an alias; so is anything referenced like one
  for (const rows of Object.values(S)) for (const r of rows ?? []) if (typeof r.id === "string" && !/^[0-9a-f-]{36}$/i.test(r.id)) alias(r.id);
  // rows referencing a profile the seed doesn't define get a bare stub profile (the fake had no FKs)
  const profIds = new Set((S.profiles ?? []).map((p) => p.id));
  for (const [t, rows] of Object.entries(S)) for (const r of rows ?? []) for (const fk of meta.fkCols) {
    if (fk.t === t && fk.ref === "profiles" && typeof r[fk.col] === "string" && !profIds.has(r[fk.col]) && !/^[0-9a-f-]{36}$/i.test(r[fk.col])) {
      profIds.add(r[fk.col]); alias(r[fk.col]); (S.profiles ??= []).push({ id: r[fk.col] }); seedWarnings.push(`seed: stub profile for ${t}.${fk.col}=${r[fk.col]}`);
    }
  }
  truncateAll();
  const tables = Object.keys(S).filter((t) => { if (!isTable(t)) { if ((S[t] ?? []).length) seedWarnings.push(`seed: no table ${t}`); return false; } return true; });
  const stmts = [];
  for (const t of topo(tables)) for (const r of S[t] ?? []) stmts.push(insertRow(t, r));
  sql("begin;\n" + stmts.join("\n") + "\ncommit;");
}

// ── test hooks ─────────────────────────────────────────────────────────────
export function makeG(gw) {
  const authUsers = new Proxy({}, {
    set(_, a, over) {
      if (over === null) { sql(`delete from auth.users where id='${uuidOf(a)}'`); return true; }
      const o = { email_confirmed_at: new Date().toISOString(), last_sign_in_at: new Date().toISOString(), ...(over ?? {}) };
      const sets = Object.entries(o).map(([k, v]) => `${ident(k)} = ${v === null ? "null" : lit(String(v))}`);
      if (sets.length) sql(`update auth.users set ${sets.join(", ")} where id='${uuidOf(a)}'`);
      return true;
    },
    get(_, a) { const r = sql(`select row_to_json(u) from auth.users u where id::text='${uuidOf(String(a))}'`).trim(); return r ? fromDb(JSON.parse(r)) : undefined; },
  });
  return {
    get authUsers() { return authUsers; },
    set authUsers(v) { sql(`update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()), last_sign_in_at = coalesce(last_sign_in_at, now())`); },
    get generatedLinks() { return gw.generatedLinks; },
    set generatedLinks(v) { gw.generatedLinks.length = 0; },
    get generateLinkFails() { return gw.generateLinkFails; },
    set generateLinkFails(v) { gw.generateLinkFails = !!v; },
    get storageLog() { return gw.storageLog; },
    rpcCalls: [], overviewRpc: null, failNext: null, // fake-only fault injection: not available on the real stack
  };
}

export const tokenFor = (user) => {
  const id = uuidOf(user);
  return signJwt({ sub: id, role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
};
export function translatePath(p) {
  return p.replace(/[^/?&=,]+/g, (seg) => (A.toU.has(decodeURIComponent(seg)) ? A.toU.get(decodeURIComponent(seg)) : seg));
}
export { SERVICE_KEY, ANON_KEY, SECRET };
