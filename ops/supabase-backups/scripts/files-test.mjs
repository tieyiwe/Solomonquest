// Tests scripts/files.mjs against a pretend Supabase Storage and a throwaway
// git remote. Nothing outside a temporary directory is touched.
//   node scripts/files-test.mjs
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = fs.mkdtempSync(path.join(os.tmpdir(), "files-test-"));
process.on("exit", () => fs.rmSync(T, { recursive: true, force: true }));
const KEY = "sb_secret_test_only", PASS = "correct horse battery staple";
let fails = 0;
const check = (name, ok, more = "") => { console.log(`${ok ? "ok   " : "FAIL "} ${name}${ok ? "" : `  ${more}`}`); if (!ok) fails++; };
const git = (...a) => execFileSync("git", a, { encoding: "utf8", cwd: T, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(T, "gc") } });

// --- A pretend Storage: buckets -> path -> {data, type, at}. ----------------------
const make = () => ({ buckets: new Map(), broken: new Set(), down: false, short: new Set(), gets: 0 });
const put = (s, b, p, data, type = "text/plain") => { if (!s.buckets.has(b)) s.buckets.set(b, new Map()); s.buckets.get(b).set(p, { data: Buffer.from(data), type, at: new Date(Date.now() + Math.random() * 1e6).toISOString() }); };
function serve(s) {
  const srv = http.createServer(async (q, r) => {
    const chunks = []; for await (const c of q) chunks.push(c);
    const body = Buffer.concat(chunks), url = q.url.replace("/storage/v1", "");
    const send = (c, b, h = {}) => { r.writeHead(c, h); r.end(Buffer.isBuffer(b) ? b : JSON.stringify(b)); };
    if (q.headers.apikey !== KEY || q.headers.authorization !== `Bearer ${KEY}`) return send(403, { message: "no" });
    if (s.down) return send(503, {});
    if (url === "/bucket" && q.method === "GET") return send(200, [...s.buckets.keys()].map((id) => ({ id, name: id, public: id === "logos", file_size_limit: 5, allowed_mime_types: null })));
    if (url === "/bucket") { const b = JSON.parse(body); s.buckets.set(b.id, new Map()); s.made = b; return send(200, {}); }
    const parts = url.split("/").slice(1).map(decodeURIComponent);
    if (parts[1] === "list") {
      const { prefix, limit, offset } = JSON.parse(body), files = s.buckets.get(parts[2]), seen = new Map();
      for (const [p, f] of files) {
        if (prefix && !p.startsWith(`${prefix}/`)) continue;
        const rest = p.slice(prefix ? prefix.length + 1 : 0), name = rest.split("/")[0];
        seen.set(name, rest.includes("/") ? { name, id: null, metadata: null } : { name, id: p, updated_at: f.at, metadata: { size: f.data.length, mimetype: f.type, eTag: f.at } });
      }
      return send(200, [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).slice(offset, offset + limit));
    }
    if (q.method === "GET") {
      s.gets++;
      const p = parts.slice(3).join("/"), f = s.buckets.get(parts[2])?.get(p);
      if (!f) return send(400, { statusCode: "404", error: "not_found", message: "Object not found" });
      if (s.broken.has(p)) return send(500, {});
      return send(200, s.short.has(p) ? f.data.subarray(1) : f.data);
    }
    put(s, parts[1], parts.slice(2).join("/"), body, q.headers["content-type"]);
    return send(200, {});
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}

git("init", "-q", "--bare", "remote.git");
git("init", "-q", "-b", "main", "seed");
const inSeed = (...a) => git("-C", "seed", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a);
inSeed("commit", "-q", "--allow-empty", "-m", "init"); inSeed("push", "-q", path.join(T, "remote.git"), "main");
git("--git-dir=remote.git", "symbolic-ref", "HEAD", "refs/heads/main");

let n = 0;
/** One run in a fresh checkout, as the workflow gets one each week. */
function run(url, args, env = {}) {
  const w = `w${++n}`;
  git("clone", "-q", "--depth=1", `file://${T}/remote.git`, w);
  return new Promise((ok) => {
    const p = spawn("node", [path.join(HERE, "files.mjs"), ...args], { cwd: path.join(T, w), env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(T, "gc"), SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_PASSPHRASE: PASS, RETRY_WAIT_MS: "5", ...env } });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => ok({ code, out }));
  });
}
const tip = () => { try { return git("--git-dir=remote.git", "rev-parse", "file-backups").trim(); } catch { return ""; } };
const onBranch = () => git("--git-dir=remote.git", "ls-tree", "-r", "--name-only", "file-backups").split("\n").filter((l) => l.startsWith("files/"));
const readAll = (dir) => { const o = {}; const go = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? go(path.join(d, e.name)) : (o[path.relative(dir, path.join(d, e.name))] = fs.readFileSync(path.join(d, e.name), "latin1")); }; if (fs.existsSync(dir)) go(dir); return o; };

const s = make(), { srv, url } = await serve(s);
const odd = "homework/Zoë O'Brien #1 50%?.txt";
put(s, "submissions", odd, "Zoe's essay");
put(s, "submissions", "homework/deep/er/b.pdf", "%PDF b", "application/pdf");
put(s, "submissions", "twin.txt", "Zoe's essay");
put(s, "logos", "logo.png", "PNG", "image/png");
put(s, "logos", "empty.txt", "");
for (let i = 0; i < 1203; i++) put(s, "avatars", `many/${String(i).padStart(4, "0")}.txt`, `a${i}`);

let r = await run(url, ["backup"]);
check("the first copy makes the branch, with more than 1,000 files in one folder", r.code === 0 && /Files in the app: 1208\. Copied now: 1208 /.test(r.out), r.out);
check("two equal files are kept once", onBranch().length === 1207, String(onBranch().length));
git("clone", "-q", "-b", "file-backups", `file://${T}/remote.git`, "look");
const raw = Object.entries(readAll(path.join(T, "look"))).filter(([f, v]) => !f.startsWith(".git") && /essay|O'Brien|homework|%PDF b|twin\.txt|logo\.png/.test(f + v)).map(([f]) => f).join();
check("nothing on the branch, nor in the log, shows a name or a content", raw === "" && !/Zo|homework|twin/.test(r.out) && !onBranch().join().match(/Zo|home|twin/));
r = await run(url, ["check"]);
check("every saved file opens", r.code === 0 && /1208 files, and 0/.test(r.out), r.out);
r = await run(url, ["check"], { BACKUP_PASSPHRASE: "another long passphrase" });
check("not with another passphrase", r.code !== 0 && /does not open/.test(r.out), r.out);

s.gets = 0;
let was = tip();
r = await run(url, ["backup"], { BACKUP_PASSPHRASE: "another long passphrase" });
check("a copy with a mistyped passphrase changes nothing", r.code !== 0 && tip() === was, r.out);
r = await run(url, ["backup"]);
check("an ordinary week downloads nothing again", r.code === 0 && s.gets === 0 && onBranch().length === 1207, `${s.gets} ${r.out}`);
check("the branch holds one commit, no history", git("--git-dir=remote.git", "rev-list", "--count", "file-backups").trim() === "1");

// A file changed, one deleted, one that can't be downloaded, one cut short.
put(s, "logos", "logo.png", "PNG2", "image/png");
s.buckets.get("submissions").delete("homework/deep/er/b.pdf");
put(s, "submissions", odd, "Zoe's second essay"); s.broken.add(odd);
put(s, "avatars", "many/0000.txt", "a0-new"); s.short.add("many/0000.txt");
r = await run(url, ["backup"]);
check("files that fail don't stop the others, and the run ends red", r.code !== 0 && /Saved, but/.test(r.out) && /2 file\(s\) could not be downloaded/.test(r.out) && !/Zo|0000/.test(r.out), r.out);
let d = path.join(T, "out1");
r = await run(url, ["restore", "--folder", d]);
let got = readAll(d);
check("they keep their older copy", got[`submissions/${odd}`] === "Zoe's essay" && got["avatars/many/0000.txt"] === "a0", r.out);
check("the changed one is the new one, the deleted one is left out", got["logos/logo.png"] === "PNG2" && !("submissions/homework/deep/er/b.pdf" in got) && got["logos/empty.txt"] === "" && Object.keys(got).length === 1207, String(Object.keys(got).length));
d = path.join(T, "out2");
await run(url, ["restore", "--folder", d, "--deleted", "--only", "submissions/homework"]); got = readAll(d);
check("a deleted file comes back when asked for, from its folder alone", got["submissions/homework/deep/er/b.pdf"] === "%PDF b" && Object.keys(got).length === 2, Object.keys(got).join());
s.broken.clear(); s.short.clear();
r = await run(url, ["backup"]);
check("the next run catches up", r.code === 0 && /Copied now: 2 /.test(r.out), r.out);

// Nothing is lost when something is wrong.
was = tip();
s.down = true; r = await run(url, ["backup"]); s.down = false;
check("Supabase down: red, branch as it was", r.code !== 0 && tip() === was, r.out);
r = await run(url, ["backup"], { SUPABASE_SERVICE_ROLE_KEY: "wrong" });
check("a wrong key: red, branch as it was", r.code !== 0 && tip() === was && !/wrong/.test(r.out), r.out);
r = await run(url, ["backup"], { BACKUP_REMOTE: path.join(T, "nowhere.git") });
check("the repository can't be asked: red, no second first copy", r.code !== 0 && tip() === was, r.out);
r = await run(url, ["backup"], { SUPABASE_SERVICE_ROLE_KEY: "" });
check("a missing secret is named", r.code !== 0 && /SUPABASE_SERVICE_ROLE_KEY is not set/.test(r.out) && tip() === was, r.out);
const all = s.buckets.get("avatars"); s.buckets.set("avatars", new Map());
r = await run(url, ["backup"]);
check("most files vanish from the app: kept, and the run ends red", r.code !== 0 && /More than half/.test(r.out) && onBranch().length >= 1207, r.out);
s.buckets.set("avatars", all);
r = await run(url, ["backup"]);
check("they come back: green again", r.code === 0, r.out);

// A saved file damaged on the branch.
const spoil = (file) => { git("clone", "-q", "-b", "file-backups", `file://${T}/remote.git`, `x${++n}`); const x = path.join(T, `x${n}`); fs.writeFileSync(path.join(x, file), "garbage"); git("-C", x, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "x"); git("-C", x, "push", "-q", "origin", "file-backups"); };
spoil(onBranch()[0]);
r = await run(url, ["check"]);
check("a damaged copy is noticed", r.code !== 0 && /1 of them|do not open/.test(r.out), r.out);
r = await run(url, ["backup"]);
const again = await run(url, ["check"]);
check("and fetched again while the app has the file", again.code === 0 || /left as it was/.test(r.out), r.out + again.out);
put(s, "logos", "only.txt", "only here"); await run(url, ["backup"]);
const names = new Set(onBranch()); s.buckets.get("logos").delete("only.txt"); await run(url, ["backup"]);
put(s, "logos", "later.txt", "later");
r = await run(url, ["backup"], { KEEP_DAYS: "0.00000001" });
check("KEEP_DAYS of nothing is refused", r.code !== 0 && onBranch().length >= names.size, r.out);

// Its days are over: move the clock of the script on by 40 days.
fs.writeFileSync(path.join(T, "clock.cjs"), "const n = Date.now; Date.now = () => n() + 40 * 86400000;");
r = await run(url, ["backup"], { NODE_OPTIONS: `--require ${path.join(T, "clock.cjs")}` });
check("a deleted file is dropped once its days are over", r.code === 0 && /Dropped after that: [1-9]/.test(r.out), r.out);
d = path.join(T, "out3"); await run(url, ["restore", "--folder", d, "--deleted"]); got = readAll(d);
check("then it doesn't come back", !("logos/only.txt" in got) && got["logos/later.txt"] === "later");

// Into a new project whose database already lists the files.
const s2 = make(), two = await serve(s2);
put(s2, "submissions", "twin.txt", "newer here");
r = await run(two.url, ["restore", "--project"]);
const same = [...s.buckets].every(([b, m]) => [...m].every(([p, f]) => (b === "submissions" && p === "twin.txt") || (s2.buckets.get(b)?.get(p)?.data.equals(f.data) && s2.buckets.get(b).get(p).type === f.type)));
check("a new project gets its buckets and every file, with their types", r.code === 0 && same, r.out);
check("and a file that is there is left alone", s2.buckets.get("submissions").get("twin.txt").data.toString() === "newer here");

// Two runs at once: one wins, nothing is mixed.
put(s, "logos", "race.txt", "r");
const both = await Promise.all([run(url, ["backup"]), run(url, ["backup"])]);
r = await run(url, ["check"]);
check("two runs at once leave a whole copy", both.some((x) => x.code === 0) && r.code === 0, both.map((x) => x.out).join() + r.out);

srv.close(); two.srv.close();
console.log(fails ? `${fails} file backup check(s) FAILED` : "all file backup checks passed");
process.exit(fails ? 1 : 0);
