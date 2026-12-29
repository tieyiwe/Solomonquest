// A save that is refused must not look saved. fetch() doesn't throw on 4xx or
// 5xx, so a write whose answer nobody looks at says "done" either way.
// Finds every write (POST, PUT, PATCH, DELETE) through a fetch or a helper that
// hands back the raw answer, where the answer is thrown away or its ok/status
// is never read. Reviewed exceptions: scripts/saved-answer-allow.txt
// (`file: address  why`), for things nobody is told have worked.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = fs.readdirSync(path.join(root, "src"), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f) && !/\.d\.ts$/.test(f)).map((f) => `src/${f.replaceAll("\\", "/")}`);
const trees = new Map(files.map((f) => [f, ts.createSourceFile(f, fs.readFileSync(path.join(root, f), "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)]));
const walk = (n, fn) => { fn(n); n.forEachChild((c) => walk(c, fn)); };

// Helpers named ...fetch... that throw when the server refuses: per file.
const helpers = new Map();
for (const [f, tree] of trees) {
  const here = new Map();
  walk(tree, (n) => {
    const fn = ts.isFunctionDeclaration(n) ? n : ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) ? n.initializer : null;
    const name = fn && n.name && ts.isIdentifier(n.name) ? n.name.text : "";
    if (/fetch/i.test(name)) here.set(name, /\.ok\b[\s\S]*\bthrow\b/.test(fn.getText(tree)));
  });
  helpers.set(f, here);
}
const resolveImport = (from, spec) => {
  const base = spec.startsWith("@/") ? `src/${spec.slice(2)}` : spec.startsWith(".") ? path.posix.join(path.posix.dirname(from), spec) : null;
  return base && [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => trees.has(f));
};
const throwsOnRefusal = (f, name) => {
  if (helpers.get(f).has(name)) return helpers.get(f).get(name);
  for (const s of trees.get(f).statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause?.namedBindings || !ts.isNamedImports(s.importClause.namedBindings)) continue;
    const el = s.importClause.namedBindings.elements.find((e) => e.name.text === name);
    const target = el && resolveImport(f, s.moduleSpecifier.text);
    if (target) return helpers.get(target).get((el.propertyName ?? el.name).text) ?? false;
  }
  return false;
};

const allowFile = path.join(root, "scripts/saved-answer-allow.txt");
const allow = fs.readFileSync(allowFile, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.split(/\s{2,}/));
const used = new Set(); const bad = []; let seen = 0;
for (const [f, tree] of trees) walk(tree, (n) => {
  if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !/fetch$/i.test(n.expression.text)) return;
  const init = n.arguments.find((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) => p.name?.getText(tree) === "method"));
  const method = init?.properties.find((p) => p.name?.getText(tree) === "method")?.getText(tree) ?? "";
  if (!/POST|PUT|PATCH|DELETE/.test(method) || throwsOnRefusal(f, n.expression.text)) return;
  seen++;
  let at = n; let looked = false;
  // `await x`, `(x)`, `x.catch(...)`, `void x` still hold the same answer.
  for (;;) {
    const p = at.parent;
    if (ts.isAwaitExpression(p) || ts.isParenthesizedExpression(p) || ts.isVoidExpression(p) || ts.isNonNullExpression(p) || ts.isAsExpression(p)) { at = p; continue; }
    if (ts.isPropertyAccessExpression(p) && ["catch", "finally"].includes(p.name.text) && ts.isCallExpression(p.parent)) { at = p.parent; continue; }
    break;
  }
  const p = at.parent;
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) || ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(p.left)) {
    const name = (ts.isVariableDeclaration(p) ? p.name : p.left).text;
    let fn = p; while (fn.parent && !ts.isFunctionLike(fn)) fn = fn.parent;
    walk(fn, (x) => {
      if (!ts.isIdentifier(x) || x.text !== name || x.parent === p) return;
      const q = x.parent;
      // Its ok or status read, or handed whole to something that reads it.
      if (ts.isPropertyAccessExpression(q) && q.expression === x ? ["ok", "status"].includes(q.name.text) : !ts.isPropertyAccessExpression(q)) looked = true;
    });
  } else if (!ts.isExpressionStatement(p)) looked = true; // returned, chained or passed on
  if (looked) return;
  const where = n.arguments[0].getText(tree).replace(/\s+/g, " ").slice(0, 110);
  const ok = allow.find(([k]) => k === `${f}: ${where}`);
  if (ok) { used.add(ok); return; }
  bad.push(`${f}:${tree.getLineAndCharacterOfPosition(n.getStart(tree)).line + 1}  ${where}`);
});
for (const a of allow) if (!used.has(a)) bad.push(`scripts/saved-answer-allow.txt: nothing matches "${a[0]}" any more; take it out`);
if (seen < 50) bad.push(`only ${seen} writes found: this check no longer sees them`);
if (bad.length) { console.error(`saved-answer: a refused save would look saved (read ok or status, and say so):\n  ${bad.join("\n  ")}`); process.exit(1); }
console.log(`saved-answer: ok (${seen} writes, ${allow.length} reviewed exceptions)`);
