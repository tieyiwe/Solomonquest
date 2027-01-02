#!/usr/bin/env node
// Weekly encrypted copy of the uploaded files (Supabase Storage), kept on the
// branch "file-backups" of this private repository. The daily database backup
// only holds the LIST of files; this holds the files.
//
//   node scripts/files.mjs backup                     copy what is new, save the branch
//   node scripts/files.mjs check                      open every saved file, change nothing
//   node scripts/files.mjs restore --folder <dir>     write the files into a folder
//   node scripts/files.mjs restore --project          put the files that are missing back into
//                                                     the project in SUPABASE_URL
//     --only <bucket[/folder]>   just these          --deleted   also those deleted in the last 30 days
//
// The same rule as backup.sh: OLDER COPIES ARE NEVER REPLACED BY LESS. If the
// branch can't be fetched, or a saved file is gone from it, the run stops and
// the branch stays as it was. A file deleted or replaced in the app is kept
// for KEEP_DAYS more. A file that could not be downloaded keeps its older
// copy, the rest is saved, and the run ends red so that GitHub e-mails you.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (the secret key), BACKUP_PASSPHRASE,
//      KEEP_DAYS (30), FILES_BRANCH (file-backups), BACKUP_REMOTE (origin)
// Needs only Node 20 and git. File names are never printed: they can hold a child's name.
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const env = process.env;
const BRANCH = env.FILES_BRANCH || "file-backups";
const REMOTE = env.BACKUP_REMOTE || "origin";
const KEEP_DAYS = Number(env.KEEP_DAYS || 30);
const MAX_BLOB = 99 * 1024 * 1024; // GitHub refuses a file of 100 MB
const PAGE = 1000;
const WAIT = Number(env.RETRY_WAIT_MS || 5000);

const die = (m) => { console.error(m); process.exit(1); };
const need = (k) => (env[k] || "").trim() || die(`The secret ${k} is not set.`);
const git = (cwd, args, opts = {}) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"], ...opts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Encryption: AES-256-GCM, which also notices any changed byte. -----------
const keyFrom = (salt) => scryptSync(need("BACKUP_PASSPHRASE"), Buffer.from(salt, "hex"), 32, { N: 1 << 15, r: 8, p: 1, maxmem: 1 << 27 });
function seal(key, data) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
function open(key, sealed) {
  const d = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}
const nameOf = (key, data) => createHmac("sha256", key).update(createHash("sha256").update(data).digest()).digest("hex");

// --- The branch. --------------------------------------------------------------
/** A folder holding the branch as it is now, its commit, and its list of files. */
function fetchBranch() {
  let sha = "";
  try {
    sha = git(".", ["ls-remote", "--exit-code", "--heads", REMOTE, BRANCH]).split(/\s/)[0];
  } catch (e) {
    // 2: the repository answered and has no such branch (the first run).
    if (e.status !== 2) die(`Could not ask the repository for the "${BRANCH}" branch. Stopping: the saved files are left untouched.`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "file-backups-"));
  const ref = `refs/remotes/${REMOTE}/${BRANCH}`;
  if (sha) {
    git(".", ["fetch", "--quiet", "--depth=1", REMOTE, `+refs/heads/${BRANCH}:${ref}`]);
    if (git(".", ["rev-parse", ref]).trim() !== sha) die(`The "${BRANCH}" branch changed while it was being fetched. Run again.`);
  }
  // A worktree of its own: the checkout with the scripts isn't touched.
  if (sha) git(".", ["worktree", "add", "--quiet", "--detach", dir, sha]);
  else git(".", ["worktree", "add", "--quiet", "--detach", "--no-checkout", dir]);
  process.on("exit", () => { try { git(".", ["worktree", "remove", "--force", dir]); } catch { /* the runner is thrown away anyway */ } });

  const head = path.join(dir, "key.json"), list = path.join(dir, "list.enc");
  if (!sha) return { dir, sha, salt: randomBytes(16).toString("hex"), files: [], buckets: [] };
  if (!fs.existsSync(head) || !fs.existsSync(list)) die(`The "${BRANCH}" branch has no list of files. Stopping: it is left as it was.`);
  const { salt } = JSON.parse(fs.readFileSync(head, "utf8"));
  let saved;
  try { saved = JSON.parse(open(keyFrom(salt), fs.readFileSync(list)).toString("utf8")); }
  catch { die("The saved list does not open with BACKUP_PASSPHRASE. Is it the passphrase the first copy was made with? Nothing was changed."); }
  return { dir, sha, salt, ...saved };
}
const blobAt = (dir, blob) => path.join(dir, "files", blob.slice(0, 2), blob);
function opens(dir, key, f) {
  try { return nameOf(key, open(key, fs.readFileSync(blobAt(dir, f.blob)))) === f.blob; } catch { return false; }
}

// --- Supabase Storage. ----------------------------------------------------------
const at = () => need("SUPABASE_URL").replace(/\/+$/, "") + "/storage/v1";
const encoded = (p) => p.split("/").map(encodeURIComponent).join("/");
class Refused extends Error { constructor(status) { super(`answer ${status}`); this.status = status; } }
async function call(method, where, { headers = {}, body, read = "json" } = {}) {
  const k = need("SUPABASE_SERVICE_ROLE_KEY");
  let last;
  for (let i = 0; i < 4; i++) {
    if (i) await sleep(WAIT * i);
    try {
      const r = await fetch(at() + where, { method, body, headers: { apikey: k, authorization: `Bearer ${k}`, ...headers }, signal: AbortSignal.timeout(120_000) });
      if (r.ok) return read === "bytes" ? Buffer.from(await r.arrayBuffer()) : read === "none" ? (await r.arrayBuffer(), null) : await r.json();
      last = new Refused(r.status);
      // Storage says "not found" with 400 as well as with 404.
      if (r.status === 400 && /not.?found/i.test(await r.text())) last.status = 404;
      if (r.status < 500 && r.status !== 429) throw last;
    } catch (e) {
      if (e === last) throw e;
      last = e;
    }
  }
  throw last;
}
async function listAll() {
  const buckets = await call("GET", "/bucket"), files = [];
  for (const b of buckets) {
    const folders = [""];
    while (folders.length) {
      const prefix = folders.pop();
      for (let offset = 0; ; offset += PAGE) {
        const rows = await call("POST", `/object/list/${encodeURIComponent(b.id)}`, { headers: { "content-type": "application/json" }, body: JSON.stringify({ prefix, limit: PAGE, offset, sortBy: { column: "name", order: "asc" } }) });
        for (const r of rows) {
          const p = prefix ? `${prefix}/${r.name}` : r.name;
          if (r.id === null || r.id === undefined) folders.push(p);
          else files.push({ bucket: b.id, path: p, type: r.metadata?.mimetype || "application/octet-stream", size: Number(r.metadata?.size ?? 0), stamp: `${r.updated_at ?? ""}|${r.metadata?.eTag ?? ""}` });
        }
        if (rows.length < PAGE) break;
      }
    }
  }
  return { buckets: buckets.map((b) => ({ id: b.id, public: !!b.public, file_size_limit: b.file_size_limit ?? null, allowed_mime_types: b.allowed_mime_types ?? null })), files };
}

// --- The three jobs. ------------------------------------------------------------
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const idOf = (f) => `${f.bucket}/${f.path}`;

async function backup() {
  need("SUPABASE_URL"); need("SUPABASE_SERVICE_ROLE_KEY");
  if (need("BACKUP_PASSPHRASE").length < 12) die("BACKUP_PASSPHRASE is too short: use at least 12 characters.");
  if (!(KEEP_DAYS >= 1)) die("KEEP_DAYS must be a number of days.");
  const old = fetchBranch(), key = keyFrom(old.salt), { dir } = old;
  const now = Date.now(), problems = [];

  // Every saved copy must still be there and open. A damaged one is fetched
  // again when the app still has the file; else stop, and say so.
  const damaged = new Set(old.files.filter((f) => !opens(dir, key, f)).map((f) => f.blob));
  const lost = old.files.filter((f) => damaged.has(f.blob));
  if (lost.length) problems.push(`${lost.length} saved file(s) no longer opened and were looked for in the app again.`);

  let here;
  try { here = await listAll(); }
  catch (e) { die(`Could not list the files in Supabase (${e.message}). Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The saved files are left untouched.`); }

  const before = new Map(old.files.filter((f) => !f.gone).map((f) => [idOf(f), f]));
  const next = [], todo = [];
  for (const f of here.files) {
    const o = before.get(idOf(f));
    if (o && o.stamp === f.stamp && o.size === f.size && !damaged.has(o.blob)) next.push(o);
    else todo.push([f, o]);
  }
  let bytes = 0, added = 0, failed = 0, tooBig = 0;
  const work = async () => {
    for (let t; (t = todo.pop()); ) {
      const [f, o] = t;
      const keepOld = () => { if (o && !damaged.has(o.blob)) next.push(o); };
      try {
        const data = await call("GET", `/object/authenticated/${encodeURIComponent(f.bucket)}/${encoded(f.path)}`, { read: "bytes" });
        if (data.length + 28 > MAX_BLOB) { tooBig++; keepOld(); continue; }
        if (f.size && data.length !== f.size) throw new Error("cut short");
        const blob = nameOf(key, data), to = blobAt(dir, blob);
        if (!fs.existsSync(to) || damaged.has(blob)) {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.writeFileSync(to, seal(key, data));
          if (!opens(dir, key, { blob })) throw new Error("does not open again");
          bytes += data.length;
        }
        damaged.delete(blob);
        next.push({ ...f, blob });
        added++;
      } catch (e) {
        if (e.status === 404) continue; // deleted since it was listed
        failed++;
        keepOld();
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  if (failed) problems.push(`${failed} file(s) could not be downloaded; the older copy, where there was one, is kept.`);
  if (tooBig) problems.push(`${tooBig} file(s) are larger than GitHub takes (100 MB) and are not in the copy.`);

  // What the app no longer has, or has another version of, stays for KEEP_DAYS.
  const kept = new Set(next.map((f) => `${idOf(f)}|${f.blob}`));
  let gone = 0, dropped = 0;
  for (const f of old.files) {
    if (kept.has(`${idOf(f)}|${f.blob}`)) continue;
    if (damaged.has(f.blob)) continue;
    const since = f.gone ?? new Date(now).toISOString();
    if (now - Date.parse(since) > KEEP_DAYS * 86400000) { dropped++; continue; }
    if (!f.gone) gone++;
    next.push({ ...f, gone: since });
  }
  if (damaged.size) die(`${damaged.size} saved file(s) are missing or damaged on the "${BRANCH}" branch and could not be fetched again. Stopping: the branch is left as it was.`);
  if (before.size >= 10 && gone > before.size / 2) problems.push(`More than half of the files (${gone} of ${before.size}) disappeared from the app or changed since the last copy. They are kept here for ${KEEP_DAYS} days: look into it now.`);

  // Only what the list names stays on the branch.
  const wanted = new Set(next.map((f) => f.blob));
  for (const f of old.files) if (!wanted.has(f.blob)) fs.rmSync(blobAt(dir, f.blob), { force: true });
  next.sort((a, b) => (idOf(a) + (a.gone ?? "") < idOf(b) + (b.gone ?? "") ? -1 : 1));
  fs.writeFileSync(path.join(dir, "key.json"), JSON.stringify({ version: 1, salt: old.salt }) + "\n");
  fs.writeFileSync(path.join(dir, "list.enc"), seal(key, Buffer.from(JSON.stringify({ taken: new Date(now).toISOString(), buckets: here.buckets, files: next }))));
  fs.writeFileSync(path.join(dir, "README-files.txt"), "Encrypted copy of the uploaded files. See README.md on main for how to restore.\n");
  save(old);

  const all = [...wanted].reduce((n, b) => n + fs.statSync(blobAt(dir, b)).size, 0);
  console.log(`Files in the app: ${here.files.length}. Copied now: ${added} (${mb(bytes)}). Newly deleted or replaced, kept ${KEEP_DAYS} days: ${gone}. Dropped after that: ${dropped}. The copy holds ${wanted.size} files, ${mb(all)}.`);
  if (all > 3 * 1024 ** 3) console.log("::warning::The copy is larger than 3 GB. GitHub advises against repositories over 5 GB: plan another place for it.");
  if (problems.length) die(`Saved, but look at this:\n- ${problems.join("\n- ")}`);
}

/** One fresh commit each time, so files dropped from the copy don't live on in the history. */
function save({ dir, sha }) {
  const who = ["-c", "user.name=backup-bot", "-c", "user.email=backup-bot@users.noreply.github.com", "-c", "core.hooksPath=/dev/null"];
  if (!sha) git(dir, ["read-tree", "--empty"]);
  git(dir, ["add", "--all", "--force", "."]);
  const tree = git(dir, ["write-tree"]).trim();
  const commit = git(dir, [...who, "commit-tree", tree, "-m", `Uploaded files ${new Date().toISOString().slice(0, 16)}Z`]).trim();
  // Replace the branch only if it is still the one that was fetched ("" = still absent).
  try { git(".", ["push", "--quiet", `--force-with-lease=refs/heads/${BRANCH}:${sha}`, REMOTE, `${commit}:refs/heads/${BRANCH}`]); }
  catch { die(`Could not save: the "${BRANCH}" branch changed meanwhile, or GitHub refused. It is left as it was; run again.`); }
}

function check() {
  const s = fetchBranch();
  if (!s.sha) die("There is no copy of the files yet.");
  const key = keyFrom(s.salt), bad = s.files.filter((f) => !opens(s.dir, key, f)).length;
  console.log(`Copy of ${s.taken}: ${s.files.filter((f) => !f.gone).length} files, and ${s.files.filter((f) => f.gone).length} deleted or replaced ones.`);
  if (bad) die(`${bad} of them do not open.`);
  console.log("Every one opens.");
}

async function restore(args) {
  const val = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1] || die(`${n} needs a value.`); };
  const folder = val("--folder"), only = val("--only"), project = args.includes("--project");
  if (!!folder === project) die("Say where to: --folder <dir>, or --project.");
  const s = fetchBranch();
  if (!s.sha) die("There is no copy of the files yet.");
  const key = keyFrom(s.salt);
  // The newest of each file; a deleted one only when asked for, and never over the living one.
  const pick = new Map();
  for (const f of s.files) {
    if (f.gone && !args.includes("--deleted")) continue;
    if (only && idOf(f) !== only && !idOf(f).startsWith(only.replace(/\/*$/, "/"))) continue;
    const o = pick.get(idOf(f));
    if (!o || (o.gone && (!f.gone || f.gone > o.gone))) pick.set(idOf(f), f);
  }
  let done = 0, there = 0, failed = 0;
  if (project) {
    const have = new Set((await call("GET", "/bucket")).map((b) => b.id));
    for (const b of s.buckets) if (!have.has(b.id) && [...pick.values()].some((f) => f.bucket === b.id)) await call("POST", "/bucket", { headers: { "content-type": "application/json" }, body: JSON.stringify({ ...b, name: b.id }), read: "none" });
  }
  for (const f of pick.values()) {
    try {
      const data = open(key, fs.readFileSync(blobAt(s.dir, f.blob)));
      if (folder) {
        const root = path.resolve(folder), to = path.resolve(root, f.bucket, f.path);
        if (!to.startsWith(root + path.sep)) throw new Error("outside the folder");
        if (fs.existsSync(to)) { there++; continue; }
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, data);
      } else {
        const url = `/object/authenticated/${encodeURIComponent(f.bucket)}/${encoded(f.path)}`;
        // A restored database already LISTS the file, so ask for the file itself.
        const have = await call("GET", url, { read: "bytes" }).then(() => true, (e) => { if (e.status === 404) return false; throw e; });
        if (have) { there++; continue; }
        await call("POST", `/object/${encodeURIComponent(f.bucket)}/${encoded(f.path)}`, { headers: { "content-type": f.type, "x-upsert": "true" }, body: data, read: "none" });
      }
      done++;
    } catch { failed++; }
  }
  console.log(`Restored ${done} files. Already there, left alone: ${there}.`);
  if (failed) die(`${failed} file(s) could not be restored.`);
}

const [job, ...args] = process.argv.slice(2);
if (job === "backup") await backup();
else if (job === "check") check();
else if (job === "restore") await restore(args);
else { console.error("usage: files.mjs backup | check | restore (--folder <dir> | --project) [--only <bucket/folder>] [--deleted]"); process.exit(2); }
