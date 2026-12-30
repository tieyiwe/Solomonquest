// Minimal Supabase-compatible gateway for the real-stack tests.
//   /rest/v1/*     -> PostgREST (real)
//   /auth/v1/*     -> tiny GoTrue backed by auth.users (HS256 JWTs, same secret as PostgREST)
//   /storage/v1/*  -> tiny Storage API backed by storage.buckets/objects (metadata only)
// Connection settings: config.mjs (PGHOST/PGPORT/PGUSER/PGPASSWORD, RS_DB, RS_PGRST_PORT, JWT_SECRET).
import http from "node:http";
import crypto from "node:crypto";
import pg from "pg";
import { PG, DB, PGRST, JWT_SECRET } from "./config.mjs";

const PORT = Number(process.env.PORT || 54720);
const SECRET = JWT_SECRET;
const pool = new pg.Pool({ ...PG, database: DB, max: 10 });

const b64u = (b) => Buffer.from(b).toString("base64url");
export function signJwt(payload, secret = SECRET) {
  const h = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64u(JSON.stringify(payload));
  const s = crypto.createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${s}`;
}
function verifyJwt(tok) {
  const [h, p, s] = String(tok || "").split(".");
  if (!h || !p || !s) return null;
  const exp = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
  if (exp.length !== s.length || !crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(s))) return null;
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  if (payload.exp && payload.exp < Date.now() / 1000) return null;
  return payload;
}

// Sign-ins, as Supabase Auth keeps them (auth.sessions): one row each, gone
// when it ends. Only those opened here are known; most tests sign their own tokens.
const opened = new Set();
async function openSession(userId, sid = crypto.randomUUID()) {
  opened.add(sid);
  await pool.query("insert into auth.sessions (id, user_id) values ($1, $2)", [sid, userId]);
  return sid;
}
const sessionOver = async (p) => !!p?.session_id && opened.has(p.session_id) && !(await pool.query("select 1 from auth.sessions where id = $1", [p.session_id])).rows.length;
/**
 * One change to an account, in one transaction. A new password ends every
 * other sign-in of the person in the same transaction (every one when an
 * administrator does it), as in GoTrue: models.User.UpdatePassword.
 */
async function changeUser(id, sets, vals, { password = false, keep = null } = {}) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const { rows } = await c.query(`update auth.users set ${sets.join(",")} where id=$1 returning *`, [id, ...vals]);
    if (password) await c.query("delete from auth.sessions where user_id = $1 and ($2::uuid is null or id <> $2::uuid)", [id, keep]);
    if (gw.beforeCommit) await gw.beforeCommit();
    await c.query("commit");
    return rows[0];
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}

const stats = { rest: 0, auth: 0, storage: 0 };
// Test hooks (used when the gateway runs in-process with a scenario harness).
export const gw = { open: 0, lastAt: 0, generatedLinks: [], generateLinkFails: false, storageLog: [], port: PORT, linkTokens: new Map(), hashedTokens: new Map(), logouts: [], authErrors: [], beforeCommit: null, signatureOnly: false };
function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
const authErr = (res, status, msg, code = "unexpected_failure") => send(res, status, { code: status, error_code: code, msg });

function userJson(u) {
  if (!u) return null;
  return {
    id: u.id, aud: u.aud || "authenticated", role: u.role || "authenticated", email: u.email,
    email_confirmed_at: u.email_confirmed_at, phone: u.phone || "", confirmed_at: u.email_confirmed_at,
    last_sign_in_at: u.last_sign_in_at, app_metadata: u.raw_app_meta_data || { provider: "email", providers: ["email"] },
    user_metadata: u.raw_user_meta_data || {}, identities: [], created_at: u.created_at, updated_at: u.updated_at,
    banned_until: u.banned_until, is_anonymous: false,
  };
}
async function getUser(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await pool.query("select * from auth.users where id=$1", [id]);
  return rows[0] || null;
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}
function isService(req) {
  const tok = (req.headers.authorization || "").replace(/^Bearer /i, "") || req.headers.apikey;
  const p = verifyJwt(tok);
  return p && p.role === "service_role";
}
async function createUser({ email, password, user_metadata, email_confirm, invited }) {
  const { rows } = await pool.query(
    `insert into auth.users (email, encrypted_password, raw_user_meta_data, email_confirmed_at, invited_at, raw_app_meta_data)
     values (lower($1), $2, $3, $4, $5, '{"provider":"email","providers":["email"]}') returning *`,
    [email, password ? crypto.createHash("sha256").update(password).digest("hex") : null, user_metadata || {},
     email_confirm ? new Date() : null, invited ? new Date() : null]);
  return rows[0];
}

// "recovery" (forgot password, set-up) and "magiclink" (View as) share ONE place per account in GoTrue
// (users.recovery_token, and a row of one_time_tokens): each new one replaces the last, and only the one
// that stands there opens.
const oneSlot = (type) => type === "recovery" || type === "magiclink";
async function keepLink(userId, tok) {
  await pool.query("update auth.users set recovery_token = $2 where id = $1", [userId, tok]);
  await pool.query(`do $$ begin if to_regclass('auth.one_time_tokens') is not null then delete from auth.one_time_tokens where user_id = '${userId}' and token_type::text = 'recovery_token'; end if; end $$`);
  if (tok) await pool.query("insert into auth.one_time_tokens (user_id, token_type, token_hash, relates_to) values ($1, 'recovery_token', $2, '')", [userId, tok]).catch(() => {});
}
async function linkStands(rec) {
  if (!oneSlot(rec.type)) return true;
  const { rows } = await pool.query("select recovery_token from auth.users where id = $1", [rec.userId]);
  if (rows[0]?.recovery_token !== rec.tok) return false;
  const t = await pool.query("select token_hash from auth.one_time_tokens where user_id = $1 and token_type::text = 'recovery_token'", [rec.userId]).catch(() => null);
  return !t || t.rows[0]?.token_hash === rec.tok;
}

async function handleAuth(req, res, path, url) {
  stats.auth++;
  const body = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) ? (await readBody(req)).toString() : "";
  const json = body ? (() => { try { return JSON.parse(body); } catch { return {}; } })() : {};
  if (path === "/.well-known/jwks.json") return send(res, 404, { msg: "not found" });
  if (path === "/user" && req.method === "GET") {
    const p = verifyJwt((req.headers.authorization || "").replace(/^Bearer /i, ""));
    if (!p || !p.sub) return authErr(res, 403, "invalid JWT: unable to parse or verify signature", "bad_jwt");
    // gw.signatureOnly: the API's own check (it sends the service key along) answers as a
    // check of the token's signature does, in a project with published signing keys: an
    // ended sign-in's token stays good until it runs out. Browsers are still told the truth.
    const byApi = gw.signatureOnly && !!verifyJwt(String(req.headers.apikey ?? ""))?.role?.includes("service");
    if (!byApi && (await sessionOver(p))) return authErr(res, 403, "Session from session_id claim in JWT does not exist", "session_not_found");
    const u = await getUser(p.sub);
    if (!u) return authErr(res, 403, "User from sub claim in JWT does not exist", "user_not_found");
    return send(res, 200, userJson(u));
  }
  if (path === "/signup" && req.method === "POST") {
    try {
      const u = await createUser({ email: json.email, password: json.password, user_metadata: json.data, email_confirm: true });
      const token = signJwt({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp: Math.floor(Date.now() / 1000) + 3600 });
      return send(res, 200, { access_token: token, token_type: "bearer", expires_in: 3600, refresh_token: "r", user: userJson(u) });
    } catch (e) { return authErr(res, 422, "User already registered", "user_already_exists"); }
  }
  // Renewing a session (supabase-js does this about hourly, and when its token
  // is close to running out). A refresh token "r:<user id>" is honoured; the
  // plain "r" most tests seed is not (as before: they never renew).
  if (path === "/token" && req.method === "POST" && url.searchParams.get("grant_type") === "refresh_token") {
    stats.refreshes = (stats.refreshes ?? 0) + 1;
    const m = /^r:([0-9a-f-]{36})(?::([0-9a-f-]{36}))?$/i.exec(String(json.refresh_token ?? ""));
    const u = m ? await getUser(m[1]) : null;
    if (!u) return authErr(res, 400, "Invalid Refresh Token: Refresh Token Not Found", "refresh_token_not_found");
    if (m[2] && (await sessionOver({ session_id: m[2] }))) return authErr(res, 400, "Invalid Refresh Token: Session Expired", "session_expired");
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = signJwt({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp, iat: Math.floor(Date.now() / 1000), jti: crypto.randomUUID(), ...(m[2] ? { session_id: m[2] } : {}) });
    return send(res, 200, { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: json.refresh_token, user: userJson(u) });
  }
  if (path === "/token" && req.method === "POST") {
    const { rows } = await pool.query("select * from auth.users where lower(email)=lower($1)", [json.email]);
    const u = rows[0];
    if (!u || u.encrypted_password !== crypto.createHash("sha256").update(json.password || "").digest("hex"))
      return authErr(res, 400, "Invalid login credentials", "invalid_credentials");
    await pool.query("update auth.users set last_sign_in_at=now() where id=$1", [u.id]);
    const token = signJwt({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp: Math.floor(Date.now() / 1000) + 3600, session_id: await openSession(u.id) });
    return send(res, 200, { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r", user: userJson(u) });
  }
  // Sign-out: remembered with its scope ("global" ends the person's sessions
  // on all their devices, "local" only this one), so a test can tell them apart.
  if (path === "/logout") {
    const p = verifyJwt((req.headers.authorization || "").replace(/^Bearer /i, ""));
    const scope = url.searchParams.get("scope") || "global";
    gw.logouts.push({ userId: p?.sub ?? null, scope });
    if (p?.sub && scope === "global") await pool.query("delete from auth.sessions where user_id = $1", [p.sub]);
    else if (p?.session_id && scope === "local") await pool.query("delete from auth.sessions where id = $1", [p.session_id]);
    return send(res, 204);
  }
  // A one-time token redeemed by the page itself (View as / Test Mode: verifyOtp({ token_hash })).
  if (path === "/verify" && req.method === "POST") {
    const rec = gw.hashedTokens.get(String(json.token_hash ?? ""));
    if (!rec || rec.used || !(await linkStands(rec))) return authErr(res, 403, "Email link is invalid or has expired", "otp_expired");
    rec.used = true;
    if (oneSlot(rec.type)) await keepLink(rec.userId, "");
    const u = await getUser(rec.userId);
    if (!u) return authErr(res, 403, "User not found", "user_not_found");
    const exp = Math.floor(Date.now() / 1000) + 3600;
    // As GoTrue: a link that was opened proves the address, and counts as having signed in.
    await pool.query("update auth.users set email_confirmed_at=coalesce(email_confirmed_at, now()), last_sign_in_at=now() where id=$1", [rec.userId]);
    // Every sign-in has an id of its own, kept through renewals, as in GoTrue.
    const sid = await openSession(u.id);
    const token = signJwt({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp, session_id: sid });
    return send(res, 200, { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: `r:${u.id}:${sid}`, user: userJson(u) });
  }
  if (path === "/verify" && req.method === "GET") {
    const tok = url.searchParams.get("token") || "";
    const rec = gw.linkTokens.get(tok);
    const redirectTo = url.searchParams.get("redirect_to") || "/";
    if (!rec || rec.used || !(await linkStands(rec))) { res.writeHead(303, { location: `${redirectTo}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired` }); return res.end(); }
    rec.used = true;
    if (oneSlot(rec.type)) await keepLink(rec.userId, "");
    await pool.query("update auth.users set email_confirmed_at=coalesce(email_confirmed_at, now()), last_sign_in_at=now() where id=$1", [rec.userId]);
    const u = await getUser(rec.userId);
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = signJwt({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp });
    res.writeHead(303, { location: `${redirectTo}#access_token=${token}&expires_at=${exp}&expires_in=3600&refresh_token=r&token_type=bearer&type=${rec.type}` });
    return res.end();
  }
  if (path === "/user" && req.method === "PUT") {
    const p = verifyJwt((req.headers.authorization || "").replace(/^Bearer /i, ""));
    if (!p || !p.sub) return authErr(res, 403, "invalid JWT", "bad_jwt");
    if (await sessionOver(p)) return authErr(res, 403, "Session from session_id claim in JWT does not exist", "session_not_found");
    if ((json.password || json.email) && !p.aal2 && (await pool.query("select 1 from auth.mfa_factors where user_id = $1 and status = 'verified'", [p.sub]).catch(() => ({ rows: [] }))).rows.length) return authErr(res, 401, "AAL2 session is required to update email or password when MFA is enabled.", "insufficient_aal");
    const sets = ["updated_at=now()"], vals = [];
    const set = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length + 1}`); };
    if (json.password) set("encrypted_password", crypto.createHash("sha256").update(json.password).digest("hex"));
    // Only asked for: the address changes when the link sent to it is opened.
    if (json.email) set("email_change", String(json.email).toLowerCase());
    if (json.data) { vals.push(json.data); sets.push(`raw_user_meta_data=coalesce(raw_user_meta_data,'{}')||$${vals.length + 1}`); }
    try { await changeUser(p.sub, sets, vals, { password: !!json.password, keep: p.session_id ?? "00000000-0000-0000-0000-000000000000" }); }
    catch (e) { gw.authErrors.push(e.message); return authErr(res, 500, "Error updating user"); }
    return send(res, 200, userJson(await getUser(p.sub)));
  }
  // A code app (two-step sign-in): any sign-in may register one. Once it is confirmed, the account's
  // password and e-mail change only from a sign-in that gave a code.
  if (path === "/factors" && req.method === "POST") {
    const p = verifyJwt((req.headers.authorization || "").replace(/^Bearer /i, ""));
    if (!p?.sub || (await sessionOver(p))) return authErr(res, 403, "invalid JWT", "bad_jwt");
    try { const { rows } = await pool.query("insert into auth.mfa_factors (user_id, friendly_name, factor_type, status, secret) values ($1, $2, 'totp', 'verified', 's') returning id", [p.sub, json.friendly_name ?? null]); return send(res, 200, { id: rows[0].id, type: "totp" }); }
    catch (e) { gw.authErrors.push(e.message); return authErr(res, 500, "Database error"); }
  }
  if (!isService(req)) return authErr(res, 401, "This endpoint requires a valid Bearer token", "no_authorization");

  if (path === "/admin/users" && req.method === "GET") {
    const page = Number(url.searchParams.get("page") || 1), per = Number(url.searchParams.get("per_page") || 50);
    const { rows } = await pool.query("select * from auth.users order by created_at limit $1 offset $2", [per, (page - 1) * per]);
    return send(res, 200, { users: rows.map(userJson), aud: "authenticated" });
  }
  if (path === "/admin/users" && req.method === "POST") {
    if (gw.createUserFails) return authErr(res, 500, "Database error creating new user (test hook)");
    try { const u = await createUser(json); return send(res, 200, userJson(u)); }
    catch (e) { return authErr(res, 422, "A user with this email address has already been registered", "email_exists"); }
  }
  let m = path.match(/^\/admin\/users\/([^/]+)$/);
  if (m) {
    const u = await getUser(m[1]);
    if (!u) return authErr(res, 404, "User not found", "user_not_found");
    if (req.method === "GET") return send(res, 200, userJson(u));
    if (req.method === "PUT") {
      const sets = [], vals = [u.id];
      if (json.email) { vals.push(json.email); sets.push(`email=lower($${vals.length})`); }
      if (json.password) { vals.push(crypto.createHash("sha256").update(json.password).digest("hex")); sets.push(`encrypted_password=$${vals.length}`); }
      if (json.user_metadata) { vals.push(json.user_metadata); sets.push(`raw_user_meta_data=coalesce(raw_user_meta_data,'{}')||$${vals.length}`); }
      if (json.email_confirm) sets.push("email_confirmed_at=coalesce(email_confirmed_at, now())");
      if (json.ban_duration) {
        if (json.ban_duration === "none") sets.push("banned_until=null");
        else { const h = parseInt(json.ban_duration, 10) || 876000; vals.push(h); sets.push(`banned_until=now() + ($${vals.length} || ' hours')::interval`); }
      }
      sets.push("updated_at=now()");
      try {
        return send(res, 200, userJson(await changeUser(u.id, sets, vals.slice(1), { password: !!json.password })));
      } catch (e) { return authErr(res, 422, e.message); }
    }
    if (req.method === "DELETE") {
      try { await pool.query("delete from auth.users where id=$1", [u.id]); return send(res, 200, {}); }
      catch (e) { console.error("[gateway] delete user failed:", e.message); return authErr(res, 500, "Database error deleting user"); }
    }
  }
  if (path === "/admin/generate_link" && req.method === "POST") {
    gw.generatedLinks.push({ type: json.type, email: json.email, options: { redirectTo: json.redirectTo ?? url.searchParams.get("redirect_to") ?? undefined } });
    if (gw.generateLinkFails) return authErr(res, 500, "generateLink failed");
    const { rows } = await pool.query("select * from auth.users where lower(email)=lower($1)", [json.email]);
    let u = rows[0];
    if (!u && (json.type === "invite" || json.type === "signup")) u = await createUser({ email: json.email, user_metadata: json.data, invited: true });
    if (!u) return authErr(res, 404, "User with this email not found", "user_not_found");
    const hashed = "h" + gw.generatedLinks.length;
    // One-time link token (/verify below signs the user in, like GoTrue's implicit flow).
    const linkTok = "tok" + gw.generatedLinks.length; // same format as the original gateway (suites check tok<n>)
    gw.linkTokens.set(linkTok, { userId: u.id, type: json.type, used: false, tok: linkTok });
    gw.hashedTokens.set(hashed, { userId: u.id, type: json.type, used: false, tok: linkTok });
    for (const [k, v] of gw.linkTokens) if (v.userId === u.id && v.type === json.type && k !== linkTok) v.used = true; // a new link replaces the old one
    if (oneSlot(json.type)) await keepLink(u.id, linkTok);
    return send(res, 200, { ...userJson(u), action_link: `http://127.0.0.1:${gw.port}/auth/v1/verify?token=${linkTok}&type=${json.type}&redirect_to=${encodeURIComponent(json.redirectTo ?? url.searchParams.get("redirect_to") ?? "")}`, email_otp: "123456", hashed_token: hashed, redirect_to: json.redirectTo || url.searchParams.get("redirect_to") || "", verification_type: json.type });
  }
  if (path === "/invite" && req.method === "POST") {
    try { const u = await createUser({ email: json.email, user_metadata: json.data, invited: true }); return send(res, 200, userJson(u)); }
    catch { return authErr(res, 422, "A user with this email address has already been registered", "email_exists"); }
  }
  return authErr(res, 404, `gateway: unhandled auth ${req.method} ${path}`);
}

async function handleStorage(req, res, path, url) {
  stats.storage++;
  gw.storageLog.push({ method: req.method, path, type: req.headers["content-type"] ?? null });
  const raw = ["POST", "PUT", "DELETE"].includes(req.method) ? await readBody(req) : Buffer.alloc(0);
  const json = (() => { try { return JSON.parse(raw.toString()); } catch { return {}; } })();
  if (!isService(req)) return send(res, 403, { statusCode: "403", error: "Unauthorized", message: "service role only in this gateway" });
  if (path === "/bucket" && req.method === "POST") {
    try { await pool.query("insert into storage.buckets (id,name,public,file_size_limit) values ($1,$1,$2,$3)", [json.id || json.name, !!json.public, json.file_size_limit || null]); return send(res, 200, { name: json.id || json.name }); }
    catch { return send(res, 400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }); }
  }
  if (path === "/bucket" && req.method === "GET") return send(res, 200, (await pool.query("select * from storage.buckets")).rows);
  let m = path.match(/^\/bucket\/([^/]+)$/);
  if (m && req.method === "GET") {
    const { rows } = await pool.query("select * from storage.buckets where id=$1", [m[1]]);
    return rows[0] ? send(res, 200, rows[0]) : send(res, 400, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
  }
  if (m && req.method === "PUT") return send(res, 200, { message: "Successfully updated" });
  m = path.match(/^\/object\/sign\/([^/]+)$/);
  if (m && req.method === "POST") {
    const out = (json.paths || []).map((p) => ({ path: p, signedURL: `/object/sign/${m[1]}/${p}?token=t`, error: null }));
    return send(res, 200, out);
  }
  m = path.match(/^\/object\/sign\/([^/]+)\/(.+)$/);
  if (m && req.method === "POST") return send(res, 200, { signedURL: `/object/sign/${m[1]}/${m[2]}?token=t` });
  m = path.match(/^\/object\/list\/([^/]+)$/);
  if (m && req.method === "POST") {
    const prefix = (json.prefix || "").replace(/\/$/, "");
    const { rows } = await pool.query("select name, id, created_at, updated_at, metadata from storage.objects where bucket_id=$1 and name like $2 order by name", [m[1], prefix + "/%"]);
    // As Supabase Storage: what is directly in the folder; a folder in it once, without an id.
    const here = new Map();
    for (const r of rows) {
      const [name, ...deeper] = r.name.slice(prefix.length + 1).split("/");
      if (!here.has(name)) here.set(name, deeper.length ? { name, id: null, created_at: null, updated_at: null, metadata: null } : { ...r, name });
    }
    return send(res, 200, [...here.values()].slice(0, json.limit || 100));
  }
  m = path.match(/^\/object\/([^/]+)$/);
  if (m && req.method === "DELETE") {
    const { rows } = await pool.query("delete from storage.objects where bucket_id=$1 and name = any($2) returning name", [m[1], json.prefixes || []]);
    return send(res, 200, rows);
  }
  m = path.match(/^\/object\/([^/]+)\/(.+)$/);
  if (m && (req.method === "POST" || req.method === "PUT")) {
    const { rows: b } = await pool.query("select * from storage.buckets where id=$1", [m[1]]);
    if (!b[0]) return send(res, 400, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
    if (b[0].file_size_limit && raw.length > b[0].file_size_limit) return send(res, 400, { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" });
    try {
      const { rows } = await pool.query("insert into storage.objects (bucket_id,name,metadata) values ($1,$2,$3) returning id", [m[1], decodeURIComponent(m[2]), { size: raw.length, mimetype: req.headers["content-type"] }]);
      return send(res, 200, { Key: `${m[1]}/${m[2]}`, Id: rows[0].id });
    } catch { return send(res, 400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }); }
  }
  return send(res, 404, { statusCode: "404", error: "not_found", message: `gateway: unhandled storage ${req.method} ${path}` });
}

/**
 * Test hook for all three services: gw.fault(service, method, path) says what
 * becomes of a request: null (nothing), "fail" (not done, answered 500),
 * "slow" (the same, given up for taking too long),
 * "lose" (done, and the connection cut before the answer), { hold: promise }
 * (done, answered when the promise is), "never" (not done, not answered: the
 * server that asks is gone). True when the request ends here.
 */
async function faulty(service, req, res, path) {
  const what = gw.fault?.(service, req.method, path);
  if (!what) return false;
  if (what === "never") return true;
  if (what === "fail" || what === "slow") {
    if (!["GET", "HEAD"].includes(req.method)) await readBody(req);
    if (service === "rest") send(res, 500, what === "slow" ? { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } : { code: "XX000", message: "temporary failure (test)", details: null, hint: null });
    else authErr(res, 500, "temporary failure (test)");
    return true;
  }
  const end = res.end.bind(res), writeHead = res.writeHead.bind(res);
  if (what === "lose") {
    res.writeHead = () => res;
    res.end = () => { req.socket.destroy(); return res; };
  } else {
    let head;
    res.writeHead = (...a) => { head = a; return res; };
    res.end = (...a) => { void Promise.resolve(what.hold).then(() => { if (head) writeHead(...head); end(...a); }); return res; };
  }
  return false;
}

async function proxyRest(req, res, path, url) {
  stats.rest++;
  const headers = { ...req.headers };
  delete headers.host; delete headers.connection; delete headers["content-length"];
  if (!headers.authorization && headers.apikey) headers.authorization = `Bearer ${headers.apikey}`;
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
  // Test hook: the database doesn't answer this one (nothing is read or written).
  // (An object { status, body } is its answer: a refusal, say.)
  const faked = gw.failRest?.(req.method, path + url.search);
  if (faked && typeof faked === "object") return send(res, faked.status, faked.body);
  if (faked) return send(res, 500, { code: "XX000", message: "temporary failure (test)", details: null, hint: null });
  try {
    const r = await fetch(PGRST + path + url.search, { method: req.method, headers, body });
    const buf = Buffer.from(await r.arrayBuffer());
    // Test hook: an answer already read from the database, kept back until the test lets it go.
    const hold = gw.holdRest;
    if (hold?.match.test(path + url.search)) { hold.caught(); await hold.until; }
    const out = {};
    r.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "connection", "content-length"].includes(k)) out[k] = v; });
    res.writeHead(r.status, out); res.end(buf);
  } catch (e) { send(res, 502, { message: "gateway: PostgREST unreachable: " + e.message }); }
}

export function startGateway(port = PORT) {
 gw.port = port;
 return http.createServer(async (req, res) => {
  gw.open++; gw.lastAt = Date.now();
  res.once("close", () => { gw.open--; gw.lastAt = Date.now(); });
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/__stats") return send(res, 200, stats);
    const service = /^\/(rest|auth|storage)\/v1/.exec(url.pathname)?.[1];
    if (service && gw.fault && (await faulty(service, req, res, url.pathname.slice(service.length + 4) + url.search))) return;
    if (url.pathname.startsWith("/rest/v1")) return await proxyRest(req, res, url.pathname.slice(8) || "/", url);
    if (url.pathname.startsWith("/auth/v1")) return await handleAuth(req, res, url.pathname.slice(8), url);
    if (url.pathname.startsWith("/storage/v1")) return await handleStorage(req, res, url.pathname.slice(11), url);
    send(res, 404, { message: "gateway: unknown path " + url.pathname });
  } catch (e) { console.error("[gateway]", e); send(res, 500, { message: String(e.message) }); }
}).listen(port, "127.0.0.1");
}
if (import.meta.url === `file://${process.argv[1]}`) { startGateway(); console.log("gateway on", PORT); }
