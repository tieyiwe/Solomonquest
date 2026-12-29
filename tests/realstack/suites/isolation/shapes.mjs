// The same GET as every kind of account, side by side, by what is IN the
// answer: which fields each one gets and how many rows (suites/acting/diff.mjs
// compares only who is let in).
// Only NEW private fields fail; one that is meant is added with
//   SHAPES_WRITE=1 bash run.sh isolation-shapes      (read the difference before committing it)
// SHAPES_OUT=<file> writes down every field and count, to read side by side.
import { readFileSync, writeFileSync } from "node:fs";
import { raw, routes, placeIn, ctx, check, expect } from "./lib.mjs";
import { idsOf, fillPath } from "./world.mjs";

const WHO = [null, "root", "sup", "own", "adminA", "tA", "ss", "sA1", "sA2", "sx", "pA", "px", "susp", "orph"];
const fields = (v, at = "", out = new Map()) => {
  if (Array.isArray(v)) { out.set(`${at}[]`, (out.get(`${at}[]`) ?? 0) + v.length); for (const x of v) fields(x, `${at}[]`, out); }
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    // A map by id is a list.
    const key = /^[0-9a-f]{8}-[0-9a-f]{4}-|^\d{4}-\d\d/.test(k) ? "<id>" : k;
    fields(x, at ? `${at}.${key}` : key, out);
  } else if (v !== null && v !== "" && v !== false && v !== 0) out.set(at, (out.get(at) ?? 0) + 1);
  return out;
};
ctx.seed();
for (const w of ["ss", "sx", "px", "susp"]) placeIn(w, "sA", { ss: "student", sx: "student", px: "parent", susp: "admin" }[w]);
const V = idsOf("A");
// What not everybody may see, by the name of the field.
const PRIVATE = /email|phone|address|birth|note|reason|instruction|token|secret|password|amount|cents|stripe|zelle|\bip\b|owner|grade|score|feedback|answer|correct|number|student_?id|actor|details|metadata/i;
const EXPECTED = new URL("./shapes.expected.json", import.meta.url);
const got = {}, everything = {}, broken = [];
for (const r of routes.filter((x) => x.startsWith("GET "))) {
  const p = fillPath(r.slice(4), V);
  for (const w of WHO) {
    const a = await raw("GET", p, w);
    if (a.status >= 500 || a.status === 429) broken.push(`${r} as ${w ?? "anon"}: ${a.status}`);
    if (a.status !== 200) continue;
    let j; try { j = JSON.parse(a.text); } catch { continue; }
    const f = fields(j);
    (everything[r] ??= {})[w ?? "anon"] = Object.fromEntries(f);
    for (const k of f.keys()) if (!k.endsWith("[]") && PRIVATE.test(k)) ((got[r] ??= {})[k] ??= []).push(w ?? "anon");
  }
}
if (process.env.SHAPES_OUT) writeFileSync(process.env.SHAPES_OUT, JSON.stringify(everything));
if (process.env.SHAPES_WRITE) {
  writeFileSync(EXPECTED, `{\n${Object.keys(got).sort().map((r) => `  ${JSON.stringify(r)}: {\n${Object.keys(got[r]).sort().map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(got[r][k].join(" "))}`).join(",\n")}\n  }`).join(",\n")}\n}\n`);
  console.log("expected answers written: read the difference before committing it");
}

await check("every GET as every kind of account: nobody is shown a private field they weren't shown before (shapes.expected.json)", async () => {
  expect(!broken.length, broken.join("\n   "));
  const want = JSON.parse(readFileSync(EXPECTED, "utf8"));
  const more = [];
  for (const [r, f] of Object.entries(got)) for (const [k, who] of Object.entries(f)) {
    const extra = who.filter((w) => !(want[r]?.[k] ?? "").split(" ").includes(w));
    if (extra.length) more.push(`${r}: ${k} now shown to ${extra.join(", ")}`);
  }
  expect(!more.length, `${more.length} new, if they are meant run with SHAPES_WRITE=1 and read the difference:\n   ${more.slice(0, 40).join("\n   ")}`);
  // The sweep saw something: an empty answer for everyone would pass anything.
  expect(Object.keys(got).length >= Object.keys(want).length * 0.95, `only ${Object.keys(got).length} of ${Object.keys(want).length} routes still show a private field`);
});
process.exit(ctx.finish() ? 1 : 0);
