#!/usr/bin/env node
// Messages the server answers people with, in every language.
//
// Routes answer in English ({ error: "…" }): the text is also what tests and
// other callers read. src/i18n/errors.ts puts it in the reader's language on
// its way out, from src/i18n/errors/<lang>.json, whose keys are the English
// texts ({{1}}, {{2}} stand for the values put in). This check reads the code
// and fails (exit 1) when
//   - a sentence people can be shown is not in those files. Add it to all of
//     them (pt, fr, es, sw), or, when nobody is ever shown it, to
//     scripts/error-texts-allow.txt with the reason;
//   - a translation is missing in one language, has other {{n}} than its
//     English text, or is still the English text;
//   - a file holds a text the code no longer says.
//
// What counts as a sentence people can be shown: a string of two words or
// more that starts with a capital letter (or a value) anywhere in src/routes,
// src/lib, src/middlewares and app.ts, except what is logged, sent to the
// database, HTML, or in the files that write e-mails and documents (they use
// src/i18n/locales). A text that starts in lower case names a field of the
// request ("amountCents must be …"): only a hand-made request gets it, and in
// other languages the general sentence for its status is shown instead.
//
//   node scripts/error-texts-check.mjs          the check
//   node scripts/error-texts-check.mjs --list   every text found, with its place
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
let ts;
try {
  ts = createRequire(path.join(ROOT, "package.json"))("typescript");
} catch {
  ts = createRequire(path.join(ROOT, "../../package.json"))("typescript");
}
const SRC = path.join(ROOT, "src");
const LANGS = ["pt", "fr", "es", "sw"];

// Files whose sentences are e-mails, documents, prompts or notifications, not answers.
const NOT_ANSWERS = /^(lib\/(email|digestContent|digestSchedule|tuitionEmails|admissionEmail|admissionPaymentEmails|givingEmails|anthropic|chatTranslate|helpAreas)\.ts|i18n\/|sops\/)/;
// Calls whose text goes to the log or the database, never to a person.
// (iss.error / iss.warn: an import's row problems carry a code, translated by the page: onboard.issue.*.)
const NOT_SHOWN = /(^|\.)(log|logger|console)\b|\blog\?\.|\.(select|eq|or|not|is|order|rpc|from|setHeader|set|header|includes|startsWith|endsWith|test|match|split|join|replace|query)$|^(RegExp|iss\.(error|warn)|item)$/;
// Properties that name or describe a thing (a line in the books, a CSV column, a tool for the assistant).
const NOT_ANSWER_PROPS = new Set(["description", "name", "label", "title", "note", "category", "text", "headline", "buttonLabel", "target_name", "targetName", "inviterName", "studentName", "schoolName", "userName", "waiver_reason", "review_notes", "statusText", "details", "action", "productName", "programName"]);

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** The texts one expression can be: both sides of a ternary, templates with {{n}} for the values. */
function texts(n) {
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) n = n.expression;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return [[n.text]];
  if (ts.isConditionalExpression(n)) return [...texts(n.whenTrue), ...texts(n.whenFalse)];
  if (ts.isTemplateExpression(n)) {
    let out = [[n.head.text]];
    for (const span of n.templateSpans) out = combine(out, texts(span.expression).map((t) => [...t, span.literal.text]));
    return out;
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return combine(texts(n.left), texts(n.right));
  return [[null]];
}
/** Pieces side by side; null is a value. */
const combine = (a, b) => a.flatMap((x) => b.map((y) => [...x, ...y])).slice(0, 16);
function template(parts) {
  let n = 0;
  return parts.map((p) => (p === null ? `{{${++n}}}` : p)).join("");
}
const hasText = (n) => texts(n).some((t) => t.some((p) => p));

export function collect() {
  const found = new Map(); // English text -> places
  for (const file of walk(SRC)) {
    const rel = path.relative(SRC, file);
    if (NOT_ANSWERS.test(rel)) continue;
    const src = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isImportDeclaration(n) || ts.isTypeNode(n)) return;
      if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && NOT_SHOWN.test(n.expression.getText().replace(/\s+/g, ""))) {
        // The chain it hangs on may still hold something: supabaseAdmin.from(…).select(…).
        visit(n.expression);
        return;
      }
      if (ts.isPropertyAssignment(n) && NOT_ANSWER_PROPS.has(n.name.getText())) return;
      const isText = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && hasText(n));
      if (isText) {
        for (const parts of texts(n)) {
          const text = template(parts);
          if (!isSentence(text)) continue;
          const at = `${rel}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
          (found.get(text) ?? found.set(text, []).get(text)).push(at);
        }
        // Values inside a template can hold texts of their own (`${x ?? "Your school"}`).
        if (ts.isTemplateExpression(n)) n.templateSpans.forEach((s) => !hasText(s.expression) && visit(s.expression));
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return found;
}

function isSentence(text) {
  const words = text.replace(/\{\{\d+\}\}/g, " ").trim();
  if (!/[A-Za-z’']{2,}[^A-Za-z]+[A-Za-z]/.test(text.replace(/\{\{\d+\}\}/g, "Xx"))) return false;
  if (/<[a-z/!$]|[^ ]>|^\W*$/i.test(words) || /\n/.test(text)) return false;
  if (!/[a-z]{2}/.test(words)) return false;
  if (!/ /.test(text) || /^\{\{1\}\}, \w+(_|:)/.test(text)) return false; // a cache key, a list of columns
  if (/^[A-Z][\w-]*( [A-Z][\w-]*){0,3}$/.test(text) && !/^(No|Not|Access|Bad|Invalid)\b/.test(text)) return false; // Title Case: a name, a heading, a font
  // Names a field of the request (target_role, endDate), not a file (tuition-ledger.sql) or a key of the server (STRIPE_SECRET_KEY).
  if (/\b[a-z]+_[a-z]|\b[a-z]+[A-Z][a-z]/.test(text.replace(/\{\w+\}/g, ""))) return false;
  return /^["“(]?[A-Z]/.test(text) || /^["“(]?\{\{1\}\} ?["”)]?[ ,:]/.test(text);
}
if (process.argv.includes("--list")) {
  for (const [t, at] of [...collect()].sort((a, b) => (a[1][0] < b[1][0] ? -1 : 1))) console.log(`${at[0]}${at.length > 1 ? "+" + (at.length - 1) : ""}|${t}`);
  process.exit(0);
}

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const problems = [];
const found = collect();
const catalogs = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(read(`src/i18n/errors/${l}.json`))]));
const allow = new Set(
  read("scripts/error-texts-allow.txt")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => {
      const i = l.lastIndexOf(" | ");
      if (i < 0 || !l.slice(i + 3).trim()) problems.push(`scripts/error-texts-allow.txt: no reason given for: ${l}`);
      return i < 0 ? l : l.slice(0, i);
    }),
);

const sentences = new Set(LANGS.flatMap((l) => Object.keys(catalogs[l]).filter((k) => !k.startsWith("@"))));
for (const [text, at] of found) {
  if (sentences.has(text) || allow.has(text)) continue;
  problems.push(`src/${at[0]} answers people in English only: "${text}"\n      add it to src/i18n/errors/{${LANGS.join(",")}}.json, or to scripts/error-texts-allow.txt when nobody is shown it`);
}
for (const text of sentences) if (!found.has(text)) problems.push(`src/i18n/errors: the code no longer says "${text}"`);
for (const text of allow) {
  if (!found.has(text)) problems.push(`scripts/error-texts-allow.txt: the code no longer says "${text}"`);
  if (sentences.has(text)) problems.push(`scripts/error-texts-allow.txt: "${text}" is translated, take it off the list`);
}

const marks = (s) => [...String(s).matchAll(/\{\{(\d+)(?::\w+)?\}\}/g)].map((m) => m[1]);
const compare = (what, keys, of) => {
  for (const key of keys) {
    for (const l of LANGS) {
      const said = of(catalogs[l])[key];
      if (typeof said !== "string" || !said.trim()) problems.push(`src/i18n/errors/${l}.json: ${what} "${key}" is missing`);
      else if (marks(said).some((m) => !marks(key).includes(m))) problems.push(`src/i18n/errors/${l}.json: "${said}" uses a {{n}} its English text doesn't have`);
      else if (/\{\{(?!\d+(:term|:date)?\}\})/.test(said)) problems.push(`src/i18n/errors/${l}.json: a {{…}} that isn't {{n}}, {{n:term}} or {{n:date}} in "${said}"`);
      else if (what === "sentence" && said === key) problems.push(`src/i18n/errors/${l}.json: "${key}" is still in English`);
      else if (what === "sentence" && marks(key).some((m) => !marks(said).includes(m)) && !DROPS.test(key)) problems.push(`src/i18n/errors/${l}.json: "${said}" lost a name or number of "${key}"`);
    }
  }
};
// Sentences whose value says nothing to a person (an id, the name of a field, an error of a converter): left out on purpose.
const DROPS = /^(Invalid member id: |Member not found in your school: |Failed to convert PDF: |Opening )?\{\{1\}\}( must be a number|\.\.\.)?$/;
compare("sentence", sentences, (c) => c);
for (const part of ["@terms", "@status"]) compare(part, new Set(LANGS.flatMap((l) => Object.keys(catalogs[l][part] ?? {}))), (c) => c[part] ?? {});

if (problems.length) {
  console.error(`error-texts: ${problems.length} problem(s)\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`error-texts: ${sentences.size} sentences of the server in ${LANGS.length} languages (${allow.size} nobody is shown)`);
