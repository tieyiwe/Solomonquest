#!/usr/bin/env node
// Tenant check: flags code that decides whether a PERSON belongs to a school
// (or what role they have there) from their profile row instead of the
// shared helpers in src/lib/tenant.ts.
//
// Why: one account can belong to several schools (school_memberships).
// profiles.school_id / profiles.role are only the person's ACTIVE school and
// role. "Is this student in my school?" answered from profiles.school_id is
// wrong both ways: a member who is working in another of their schools right
// now looks like a stranger, and someone whose active school is yours is
// treated as yours only, while their other school is reachable through them.
//
// What it flags (src/**/*.ts):
//   profile-school  <p>.school_id compared (=== !== == !=) with anything,
//                   where <p> is a row read from the `profiles` table for
//                   someone other than the caller, or an element of such rows
//                   inside .filter/.find/.some/.every/.map callbacks.
//   profile-role    <p>.role compared with a school role literal
//                   ("admin" "teacher" "staff" "student" "parent") on such a
//                   row (platform roles super_admin / platform_supervisor are
//                   global, so comparing with those is fine).
//   other-school    a route handler that checks req.userRole against a school
//                   role while the request names a school itself
//                   (req.params/body/query schoolId or school_id), without
//                   requireSchoolRole()/callerHasSchoolRole() or a comparison
//                   of that id with req.schoolId.
//
// The caller's own profile (a profiles query filtered by req.userId) is not
// flagged: the caller acts in their active school, which is what
// req.schoolId / req.userRole are.
//
// Reviewed exceptions live in scripts/tenant-check-allow.txt, one per line:
//   <file relative to api-server>:<rule>:<text of the flagged expression>  # reason
// Keep that list short; prefer the helper.
//
//   node scripts/tenant-check.mjs            exit 1 when anything new is flagged
//   node scripts/tenant-check.mjs --list     print every finding, allowed or not
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const require = createRequire(path.join(ROOT, "package.json"));
let ts;
try {
  ts = require("typescript");
} catch {
  ts = createRequire(path.join(ROOT, "../../package.json"))("typescript");
}

const SCHOOL_ROLES = new Set(["admin", "teacher", "staff", "student", "parent"]);
const LIST = process.argv.includes("--list");
const ALLOW_FILE = path.join(ROOT, "scripts/tenant-check-allow.txt");

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

const norm = (s) => s.replace(/\s+/g, " ").trim();

/** The chain `a.b().c()` flattened into call names + their first args' text. */
function chainCalls(node) {
  const calls = [];
  let n = node;
  while (n) {
    if (ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) { n = n.expression; continue; }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        calls.push({ name: callee.name.text, args: n.arguments });
        n = callee.expression;
        continue;
      }
      if (ts.isIdentifier(callee)) calls.push({ name: callee.text, args: n.arguments });
      break;
    }
    if (ts.isPropertyAccessExpression(n)) { n = n.expression; continue; }
    break;
  }
  return calls;
}

// A row named for the caller (caller, callerProfile, me, self) is the caller's own profile.
const SELF_NAME = /^(caller|me$|self|own)/i;
const isSelfExpr = (text) => /\breq\.userId\b|\breq\.user\b|\bcallerId\b|\bme\b/.test(text);

/** For a variable initializer: is it a read of profiles rows for someone other than the caller? */
function profilesRead(init, src) {
  const calls = chainCalls(init);
  const from = calls.find((c) => c.name === "from");
  if (!from || !from.args[0] || !ts.isStringLiteralLike(from.args[0]) || from.args[0].text !== "profiles") return false;
  if (calls.some((c) => ["update", "insert", "upsert", "delete"].includes(c.name))) return false;
  const byId = calls.find((c) => c.name === "eq" && c.args[0] && ts.isStringLiteralLike(c.args[0]) && c.args[0].text === "id");
  if (byId && byId.args[1] && isSelfExpr(byId.args[1].getText(src))) return false;
  return true;
}

function lineOf(src, node) {
  return src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
}

const findings = [];
const files = walk(path.join(ROOT, "src")).filter((f) => {
  const rel = path.relative(ROOT, f);
  return rel !== path.join("src", "lib", "tenant.ts") && rel !== path.join("src", "lib", "memberships.ts");
});
// A program only for symbol binding (which declaration a name refers to).
const program = ts.createProgram(files, { noResolve: true, noLib: true, allowJs: false, target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, types: [] });
const checker = program.getTypeChecker();

/** The declaration a name refers to: a VariableDeclaration / BindingElement / Parameter. */
function declOf(id) {
  const sym = checker.getSymbolAtLocation(id);
  return sym?.valueDeclaration ?? sym?.declarations?.[0] ?? null;
}

/** Is this declaration a profiles row (or rows) of someone other than the caller? */
function isProfileDecl(decl, src) {
  if (!decl) return false;
  if (ts.isBindingElement(decl)) {
    if (!ts.isIdentifier(decl.name) || SELF_NAME.test(decl.name.text)) return false;
    const prop = decl.propertyName && ts.isIdentifier(decl.propertyName) ? decl.propertyName.text : decl.name.text;
    if (prop !== "data") return false;
    let vd = decl.parent;
    while (vd && !ts.isVariableDeclaration(vd)) vd = vd.parent;
    return !!vd?.initializer && profilesRead(vd.initializer, src);
  }
  if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name)) {
    // const rows = (await ...from("profiles")...).data  /  const rows = data ?? []
    if (SELF_NAME.test(decl.name.text) || !decl.initializer) return false;
    let init = decl.initializer;
    while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isNonNullExpression(init)) init = init.expression;
    if (ts.isBinaryExpression(init) && init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) init = init.left;
    while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init)) init = init.expression;
    if (ts.isIdentifier(init)) return isProfileDecl(declOf(init), src);
    if (ts.isPropertyAccessExpression(init) && init.name.text === "data") return profilesRead(init.expression, src);
    return false;
  }
  if (ts.isParameter(decl) && ts.isIdentifier(decl.name)) {
    // (p) => ... inside rows.filter/find/some/every/map/forEach over profile rows
    const fn = decl.parent;
    const call = fn?.parent;
    if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
    if (!["filter", "find", "some", "every", "map", "forEach", "findIndex"].includes(call.expression.name.text)) return false;
    let base = call.expression.expression;
    while (ts.isParenthesizedExpression(base) || ts.isNonNullExpression(base) || ts.isAsExpression(base)) base = base.expression;
    if (ts.isBinaryExpression(base) && base.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) base = base.left;
    while (ts.isParenthesizedExpression(base) || ts.isAsExpression(base)) base = base.expression;
    return ts.isIdentifier(base) && isProfileDecl(declOf(base), src);
  }
  return false;
}

const CMP = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const strLit = (e) => {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isStringLiteralLike(e) ? e.text : null;
};

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const src = program.getSourceFile(file);
  const propOf = (e, name) => {
    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression;
    if (!ts.isPropertyAccessExpression(e) || e.name.text !== name) return false;
    let obj = e.expression;
    while (ts.isParenthesizedExpression(obj) || ts.isNonNullExpression(obj)) obj = obj.expression;
    return ts.isIdentifier(obj) && isProfileDecl(declOf(obj), src);
  };

  (function visit(n) {
    if (ts.isBinaryExpression(n) && CMP.has(n.operatorToken.kind)) {
      if (propOf(n.left, "school_id") || propOf(n.right, "school_id")) {
        findings.push({ rel, line: lineOf(src, n), rule: "profile-school", text: norm(n.getText(src)) });
      } else if ((propOf(n.left, "role") && SCHOOL_ROLES.has(strLit(n.right))) || (propOf(n.right, "role") && SCHOOL_ROLES.has(strLit(n.left)))) {
        findings.push({ rel, line: lineOf(src, n), rule: "profile-role", text: norm(n.getText(src)) });
      }
    }
    // other-school: route handlers
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "router" && ["get", "post", "put", "patch", "delete"].includes(n.expression.name.text)) {
      const handler = n.arguments[n.arguments.length - 1];
      if (handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) {
        const body = handler.getText(src);
        const namesSchool = /\breq\.(params|body|query)(\??\.\s*|\s*\[\s*["'])(schoolId|school_id)\b|\{[^}]*\b(schoolId|school_id)\b[^}]*\}\s*=\s*req\.(params|body|query)\b/.test(body);
        const roleCheck = /\breq\.userRole\s*(===|!==)\s*["'](admin|teacher|staff|student|parent)["']|\b(role|userRole)\s*(===|!==)\s*["'](admin|teacher|staff|student|parent)["']/.test(body);
        const usesHelper = /\b(requireSchoolRole|callerHasSchoolRole|assertSameSchool)\s*\(/.test(body);
        const comparesActive = /\b(schoolId|school_id)\b\s*(!==|===)\s*req\.schoolId\b|\breq\.schoolId\s*(!==|===)\s*[\w.]*\b(schoolId|school_id)\b/.test(body);
        if (namesSchool && roleCheck && !usesHelper && !comparesActive) {
          const route = n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) ? n.arguments[0].text : "?";
          findings.push({ rel, line: lineOf(src, n), rule: "other-school", text: `${n.expression.name.text.toUpperCase()} ${route}` });
        }
      }
    }
    ts.forEachChild(n, visit);
  })(src);
}

// Allow-list
const allow = new Map();
if (fs.existsSync(ALLOW_FILE)) {
  for (const raw of fs.readFileSync(ALLOW_FILE, "utf8").split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const [file, rule, ...rest] = line.split(":");
    allow.set(`${file}:${rule}:${norm(rest.join(":"))}`, false);
  }
}
const fresh = [];
for (const f of findings) {
  const key = `${f.rel}:${f.rule}:${f.text}`;
  if (allow.has(key)) { allow.set(key, true); if (LIST) console.log(`allowed  ${f.rel}:${f.line} [${f.rule}] ${f.text}`); continue; }
  fresh.push(f);
}
for (const f of fresh) console.log(`${f.rel}:${f.line} [${f.rule}] ${f.text}`);
const stale = [...allow].filter(([, used]) => !used).map(([k]) => k);
for (const k of stale) console.log(`stale allow-list entry (nothing matches it any more, remove it): ${k}`);
if (fresh.length) {
  console.log(`\ntenant-check: ${fresh.length} finding(s). A person's school or role must come from the helpers in src/lib/tenant.ts`);
  console.log("(schoolRoleOf / requireSchoolRole / otherSchoolsOf), not from their profile row. If a use is reviewed and right, add it to scripts/tenant-check-allow.txt with the reason.");
  process.exit(1);
}
if (stale.length) process.exit(1);
console.log(`tenant-check: ok (${findings.length - fresh.length} reviewed exception(s))`);
