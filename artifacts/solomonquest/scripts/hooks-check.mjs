// React's rule that broke pages into "Something went wrong": a component calls
// the same hooks every time it is drawn. One called after an early return, in
// an if, a loop, a && or a callback crashes the page the moment that changes
// (someone signs in, a list arrives). Finds them all; no exceptions list.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const isHook = (n) => ts.isCallExpression(n) && /^(use[A-Z]|use$)/.test(ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText() === "React" ? n.expression.name.text : "");
const isFn = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);
const nameOf = (f) => {
  if (f.name) return f.name.getText();
  for (let p = f.parent; p; p = p.parent) {
    if (ts.isVariableDeclaration(p)) return p.name.getText();
    if (!ts.isCallExpression(p) && !ts.isParenthesizedExpression(p) && !ts.isAsExpression(p)) return "";
  }
  return "";
};

export function hookFaults(file, text) {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const faults = [];
  const say = (n, why) => faults.push(`${file}:${tree.getLineAndCharacterOfPosition(n.getStart()).line + 1}  ${n.expression.getText()}: ${why}`);
  const visit = (n) => {
    if (isHook(n)) {
      let child = n, p = n.parent, why = "";
      for (; p && !isFn(p); child = p, p = p.parent) {
        if ((ts.isIfStatement(p) && child !== p.expression) || (ts.isConditionalExpression(p) && child !== p.condition) || ts.isCaseClause(p) || ts.isDefaultClause(p)) why ||= "only when a condition holds";
        if (ts.isBinaryExpression(p) && child === p.right && ["&&", "||", "??"].includes(p.operatorToken.getText())) why ||= "only when a condition holds";
        if (ts.isIterationStatement(p, false)) why ||= "in a loop";
        if (ts.isBlock(p) && p.statements.slice(0, p.statements.indexOf(child)).some(returns)) why ||= "after an early return";
      }
      if (!p) why ||= "outside a component";
      else if (!/^(use)?[A-Z]/.test(nameOf(p)) && !/^use$/.test(nameOf(p))) why ||= "in a callback";
      if (why) say(n, why);
    }
    n.forEachChild(visit);
  };
  visit(tree);
  return faults;
}
// A statement that can leave the function before what follows it.
function returns(s) {
  if (ts.isReturnStatement(s)) return true;
  if (isFn(s) || ts.isClassDeclaration(s)) return false;
  let found = false;
  s.forEachChild((c) => { if (!found && !isFn(c)) found = returns(c); });
  return found;
}

const files = fs.readdirSync(path.join(root, "src"), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f) && !/\.d\.ts$/.test(f));
const faults = files.flatMap((f) => hookFaults(`src/${f.replaceAll("\\", "/")}`, fs.readFileSync(path.join(root, "src", f), "utf8")));
// The check itself still sees each kind.
const probes = ["function A(){ if (x) return null; useB(); }", "function A(){ x && useB(); }", "function A(){ for (;;) useB(); }", "function A(){ const f = () => useB(); }", "function A(){ if (x) { useB(); } }"];
const blind = probes.filter((p) => hookFaults("p.tsx", p).length !== 1);
if (blind.length || hookFaults("p.tsx", "const A = memo(function A(){ const a = useB(); useEffect(() => { if (x) return; }, []); return a; });").length) throw new Error(`hooks-check is blind: ${blind.join(" | ")}`);
if (faults.length) {
  console.error(`A hook that isn't called every time crashes the page:\n  ${faults.join("\n  ")}`);
  process.exit(1);
}
console.log(`hooks-check: ok (${files.length} files)`);
