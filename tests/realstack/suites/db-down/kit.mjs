// The machinery of the db-down suites (run.mjs, money.mjs): one database request of an action
// fails, or is done and its answer lost, or the next ones fail with it; then the action is
// tried again, and the database must look as after one success.
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { reset } from "../../harness.mjs";

// Side effects nobody loses anything by (logs, notices, presence, counters): not compared.
const NOISE = new Set(["activity_log", "platform_health_log", "platform_audit_log", "platform_audit_logs", "audit_logs", "notifications", "notification_outbox", "user_activity", "chat_message_edits", "user_sessions", "keepalive", "scheduled_job_runs", "platform_usage_daily", "feature_usage_daily", "tuition_reminders", "notification_events", "attendance_audit", /* counts of the day: one that can't be made refuses nobody */ "daily_use", "people_reads"]);
// The General channel is joined on the side: opening the chat adds whoever is missing (routes/chat.ts).
// The marks are what counts; the day's session row and the alerts are worked out again at the next save.
const HEALS = new Set(["chat_channels", "chat_channel_members", "attendance_sessions", "attendance_alerts"]);
// Whether the congratulations email went is shown to the admin, with a button to send it again.
const PRESENCE = /^(session_id|congrats_email_.*|online_at|last_seen.*|last_active.*)$/;
// What the ledger says of a charge, written on the charge as well: a hint every page checks against the ledger.
// With the database gone it can lag until the next entry; one failure must not leave it behind.
// Likewise a Zelle report's link to its entry: the scheduled work puts it in (repairConfirmedWithoutEntry).
const HINTS = { tuition_installments: ["status", "paid_at"], tuition_payments: ["status"], manual_payment_reports: ["ledger_entry_id", "updated_at"] };
const RAW = /temporary failure|XX000|supabase|fetch failed|other side closed|ECONN/i;
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The ways the database can go wrong, each at request t of the healthy run:
 *   blip  t isn't answered;
 *   slow  the database gives t up after its time limit;
 *   lost  t is done and the connection cut before its answer (writes only: a lost read is a blip);
 *   pair  t and the next one (a write and what was to undo it);
 *   down  t and everything after it, until the person tries again.
 *
 * t names the request (keyOf below), not its place in the row: requests sent
 * side by side arrive in another order each time, and counting places tried
 * some twice and others never, without a word.
 */
const FAULTS = {
  blip: (t) => (i, method, key) => key === t && "fail",
  slow: (t) => (i, method, key) => key === t && "slow",
  lost: (t) => (i, method, key) => key === t && method !== "GET" && method !== "HEAD" && "lose",
  pair: (t) => { let at = Infinity; return (i, method, key) => { if (key === t) at = i; return (i === at || i === at + 1) && "fail"; }; },
  down: (t) => { let at = Infinity; return (i, method, key) => { if (key === t) at = i; return i >= at && "fail"; }; },
};
/** What a request asks, without its values: the table, the columns, the filters. */
const shape = (method, path) => {
  const [table, query = ""] = path.split("?");
  return `${method} ${table} ${[...new URLSearchParams(query)].map(([k, v]) => (k === "select" || k === "order" ? `${k}=${v}` : k)).join("&")}`.replace(UUIDS, "ID");
};

/** `services`: which requests count (rest = the database, auth = sign-in, storage). */
export async function makeKit({ name, seedObject, afterSeed, services = ["rest"], compared = [] }) {
  reset.quick = true;
  const ctx = await makeCtx({ name, seedObject, filter: "", afterSeed });
  const { call, check, expect, show, sql, A } = ctx;
  const only = process.argv[2] ?? process.env.DB_DOWN_ONLY ?? ""; // parts of cases' names, separated by |
  const picked = (n) => only.split("|").some((o) => n.includes(o));
  const alsoCompared = new Set(compared);
  const tables = sql(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`).trim().split("\n").filter((t) => alsoCompared.has(t) || (!NOISE.has(t) && !HEALS.has(t) && !/log$|logs$|activity|usage|_runs$|heartbeat/.test(t)));
  // "Today" is another day once a run passes midnight: every day from the start of the run until now reads the same.
  const began = Date.now();
  const isToday = (v) => { for (let d = began; ; d += 86400000) { const day = new Date(Math.min(d, Date.now())).toISOString().slice(0, 10); if (v === day) return true; if (d >= Date.now()) return false; } };
  function state(also = []) {
    // Ids as the seed names them, also where they are keys (a quiz's answers).
    const raw = JSON.parse(sql(`select json_object_agg(t, r) from (${[...tables, ...also].map((t) => `select '${t}' t, (select coalesce(json_agg(x order by x::text), '[]') from (select to_jsonb(y) x from "${t}" y) z) r`).join(" union all ")}) q`).replace(UUIDS, (m) => A.toA.get(m.toLowerCase()) ?? "NEW"));
    const out = {};
    for (const [t, rows] of Object.entries(raw)) {
      out[t] = rows.map((r) => JSON.stringify(r, (key, v) => (PRESENCE.test(key) ? undefined : typeof v !== "string" ? v
        : /^\d{4}-\d\d-\d\d[T ]\d\d:/.test(v) ? "T"
        : isToday(v) ? "TODAY"
        : /token|hash|code|receipt|reference|member_number|cipher|^iv$|^tag$/.test(key) ? "R"
        : v))).sort();
    }
    return out;
  }
  const diff = (a, b) => Object.keys(a).filter((t) => a[t].join() !== b[t].join()).map((t) => `${t}: ${a[t].filter((r) => !b[t].includes(r)).slice(0, 2).join(" ").slice(0, 330) || "(none)"} | expected ${b[t].filter((r) => !a[t].includes(r)).slice(0, 2).join(" ").slice(0, 330) || "(none)"} (${a[t].length} rows for ${b[t].length})`);
  const withoutHints = (s) => Object.fromEntries(Object.entries(s).map(([t, rows]) => [t, HINTS[t] ? rows.map((r) => JSON.stringify(JSON.parse(r), (key, v) => (HINTS[t].includes(key) ? undefined : v))).sort() : rows]));
  const clean = (j) => JSON.stringify(j ?? null, (key, v) => (typeof v === "string" ? (/^\d{4}-\d\d-\d\dT/.test(v) ? "T" : v.replace(UUIDS, "NEW")) : v));
  /** Every value of an answer by its path; `length` too, so a missing row shows. */
  const leaves = (j, at = "", out = {}) => {
    if (j && typeof j === "object") { if (Array.isArray(j)) { out[`${at}.length`] = j.length; if (j[0]?.id) j = [...j].sort((x, y) => (x.id < y.id ? -1 : 1)); } for (const [k, v] of Object.entries(j)) leaves(v, `${at}.${k}`, out); }
    else out[at] = clean(j);
    return out;
  };

  let ip = 0;
  // Its own address each time: no limit is ever what refuses it.
  const guest = () => ({ "X-Forwarded-For": `10.77.${Math.floor(ip / 200)}.${(ip++ % 200) + 1}` });
  async function once([who, method, path, body, , opts = {}]) {
    const r = opts.send ? await opts.send(ctx) : await call(method, path, who, body, { ...guest(), ...(opts.headers ?? {}) });
    await settle(opts.settle ?? 30);
    return r;
  }
  /** Runs the action with `fault(i, method, key)` deciding about each request. Says which it made (`order`) and what was hit. */
  async function under(sc, fault) {
    let n = 0;
    const hit = [], order = [], times = new Map();
    gw.fault = (service, m, p) => {
      if (!services.includes(service)) return null;
      n += 1;
      const s = shape(m, p), nth = (times.get(s) ?? 0) + 1;
      times.set(s, nth);
      const key = `${s} #${nth}`; // the second of the same kind is another request
      order.push(key); // also without a fault: the first run says what there is to break
      const what = fault?.(n, m, key);
      if (what) hit.push(`${what === "lose" ? "(done, answer lost) " : ""}${m} ${decodeURIComponent(p).slice(0, 110)}`);
      return what || null;
    };
    try {
      return { r: await once(sc), get n() { return n; }, hit, order };
    } finally {
      gw.fault = null;
    }
  }
  const report = (label, wrong, of) => {
    expect(of > 0, "no database request seen: nothing was tried");
    if (process.env.DB_DOWN_SHOW) for (const w of wrong) console.log(`   ${label} ${w}`);
    expect(!wrong.length, `${wrong.length} of ${of}:\n    ` + wrong.slice(0, 12).join("\n    "));
  };

  /**
   * name: [who, method, path, body, before?, opts?]. `before` runs without faults. opts:
   *   done: [409, ...]   answers that say "that is done already", right when it is;
   *   heals: true        it runs again by itself (the scheduled work): right after the next run;
   *   also: [...]        tables to compare besides the usual ones;
   *   ignore: [...]      tables not to compare;
   *   accept: /.../      requests whose failure the answer itself reports (an e-mail that has gone can't be undone);
   *   modes: [...]       instead of the suite's own;
   *   send(ctx)          the request, when it isn't a plain call;
   *   settle             how long what it starts on the side needs.
   */
  async function writes(cases, defaultModes = ["blip"]) {
    const asked = process.env.DB_DOWN_MODES?.split(",");
    for (const [label, sc] of Object.entries(cases)) {
      if (!picked(label)) continue;
      const [, , , , before, opts = {}] = sc;
      for (const mode of asked ?? opts.modes ?? defaultModes) {
        const how = { blip: "whichever database request fails", lost: "whichever write is done but its answer lost", pair: "whichever two requests fail together", down: "from whichever request on the database is gone" }[mode];
        await check(`${label}: ${how}, nobody is blamed, nothing is lost or doubled, and trying again works`, async () => {
          ctx.allow500();
          const seen = () => { const all = state(opts.also); for (const t of opts.ignore ?? []) delete all[t]; return all; };
          before?.();
          const good = await under(sc);
          expect(good.r.status < 300, "without a fault: " + show(good.r));
          const want = seen(), steps = good.order.slice();
          const wrong = [];
          for (const [at, t] of steps.entries()) {
            const k = at + 1;
            ctx.seed();
            before?.();
            const { r, hit } = await under(sc, FAULTS[mode](t));
            if (!hit.length) continue;
            if (opts.accept?.test(hit[0])) continue;
            const where = `#${k} ${hit[0]}`;
            if (RAW.test(r.text)) wrong.push(`${where}: tells ${r.text.slice(0, 120)}`);
            if (r.status >= 400 && r.status < 500) { wrong.push(`${where}: blamed: ${show(r)}`); continue; }
            // Several at once: the one it couldn't do is named in the answer.
            if (r.status < 300 && r.json?.failed > 0) r.status = 500;
            if (r.status < 300 && !opts.heals) { const now = seen(), d = mode === "down" || mode === "pair" ? diff(withoutHints(now), withoutHints(want)) : diff(now, want); if (d.length) wrong.push(`${where}: answered ${r.status}, but ${d.join("; ")}`); continue; }
            const again = await once(sc);
            const now = seen(), d = mode === "down" || mode === "pair" ? diff(withoutHints(now), withoutHints(want)) : diff(now, want);
            if ((again.status >= 300 && !(opts.done ?? []).includes(again.status)) || d.length) wrong.push(`${where}: ${r.status}, then again ${show(again).slice(0, 160)} ${d.join("; ")}`);
          }
          report(`${label} [${mode}]`, wrong, steps.length);
        });
      }
    }
  }

  /** The same request twice, the first still waiting for the answer to one of its writes (a slow database, an impatient person): done once. */
  async function twiceWhileSlow(cases) {
    for (const [label, sc] of Object.entries(cases)) {
      if (!picked(label)) continue;
      const [, , , , before] = sc;
      await check(`${label}: sent again while the first is still waiting for a slow answer, it is done once`, async () => {
        ctx.allow500();
        before?.();
        const good = await under(sc);
        expect(good.r.status < 300, "without a fault: " + show(good.r));
        const want = state(), wrong = [];
        const steps = good.order.slice();
        for (const [at, t] of steps.entries()) {
          const k = at + 1;
          ctx.seed();
          before?.();
          const times = new Map();
          let hit = "", go, reached;
          const until = new Promise((r) => { go = r; }), waiting = new Promise((r) => { reached = r; });
          gw.fault = (service, m, p) => {
            if (!services.includes(service)) return null;
            const s = shape(m, p), nth = (times.get(s) ?? 0) + 1;
            times.set(s, nth);
            if (`${s} #${nth}` !== t || m === "GET" || m === "HEAD") return null;
            hit = `${m} ${decodeURIComponent(p).slice(0, 110)}`; reached();
            return { hold: until };
          };
          const first = once(sc);
          await Promise.race([waiting, first]);
          if (!hit) { gw.fault = null; await first; continue; }
          const second = once(sc);
          await Promise.race([second, settle(1500)]);
          go();
          const [a, b] = await Promise.all([first, second]);
          gw.fault = null;
          const d = diff(state(), want);
          if (![a, b].some((r) => r.status < 300) || d.length) wrong.push(`#${k} ${hit}: ${show(a).slice(0, 110)} and ${show(b).slice(0, 110)} ${d.join("; ")}`);
        }
        report(`${label} [slow]`, wrong, steps.length);
      });
    }
  }

  /** name: [who, method, path, body, before?]: refused. A lookup that fails must never turn that into a yes. */
  async function guards(cases) {
    for (const [label, sc] of Object.entries(cases)) {
      if (!picked(`refused: ${label}`)) continue;
      await check(`refused: ${label}, whichever database request fails`, async () => {
        ctx.allow500();
        sc[4]?.();
        const no = await under(sc);
        expect(no.r.status >= 400 && no.r.status < 500, "not refused to begin with: " + show(no.r));
        const wrong = [];
        const steps = no.order.slice();
        for (const [at, t] of steps.entries()) {
          const k = at + 1;
          ctx.seed();
          sc[4]?.();
          const { r, hit } = await under(sc, FAULTS.blip(t));
          if (hit.length && r.status < 400) wrong.push(`#${k} ${hit[0]}: let through: ${show(r).slice(0, 200)}`);
        }
        report(`refused: ${label}`, wrong, steps.length);
      });
    }
  }

  /** name: [who, path, before?]. `slow`: the read is given up by the database after its time limit (57014) instead of failing at once. */
  async function reads(cases, { slow = false } = {}) {
    for (const [label0, [who, path, before]] of Object.entries(cases)) {
      const label = slow ? `${label0} (too slow)` : label0;
      if (!picked(`read: ${label}`)) continue;
      const get = [who, "GET", path, undefined, undefined, { settle: 0 }];
      await check(`read: ${label}: a list that can't be read says so instead of showing nothing`, async () => {
        ctx.allow500();
        before?.();
        const good = await under(get);
        expect(good.r.status < 300, "without a fault: " + show(good.r));
        // What differs between two healthy answers (made-up numbers) says nothing.
        ctx.seed();
        before?.();
        const value = (r) => r.json ?? r.text;
        const a = leaves(value(good.r)), b = leaves(value(await once(get)));
        const same = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] === b[k]);
        const lost = (j) => { const x = leaves(j); return same.filter((k) => x[k] !== a[k]).slice(0, 5).map((k) => `${k}=${x[k]} (${a[k]})`).join(", "); };
        const wrong = [];
        const steps = good.order.slice();
        for (const [at, t] of steps.entries()) {
          const k = at + 1;
          ctx.seed();
          before?.();
          const { r, hit } = await under(get, slow ? FAULTS.slow(t) : FAULTS.blip(t));
          // What a page writes on the side (who was seen, the General channel joined) is done at the next look.
          if (!hit.length || !/^(GET|HEAD) |\/rpc\//.test(hit[0])) continue;
          if (RAW.test(r.text) && !RAW.test(good.r.text)) wrong.push(`#${k} ${hit[0]}: tells ${r.text.slice(0, 120)}`);
          if (r.status >= 400 && r.status < 500) wrong.push(`#${k} ${hit[0]}: blamed: ${show(r)}`);
          else if (r.status < 300 && lost(value(r))) wrong.push(`#${k} ${hit[0]}: 200 with ${lost(value(r))}`);
        }
        report(`read: ${label}`, wrong, steps.length);
      });
    }
  }
  /** A check of its own, under the same filter. */
  const oneCheck = (n, fn) => (picked(n) ? check(n, fn) : undefined);
  return { ctx, only, check: oneCheck, state, diff, under, once, writes, twiceWhileSlow, guards, reads, u: (a) => A.toU.get(a) ?? a };
}
