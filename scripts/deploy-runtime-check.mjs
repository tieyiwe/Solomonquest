// Used by slim-deploy.sh: proves the slimmed node_modules still has
// everything the API bundle loads at runtime. Exits non-zero on any problem,
// and slim-deploy.sh then restores the full node_modules.
//
// Usage (from the repository root): node scripts/deploy-runtime-check.mjs <package> [<package>...]

import { readFileSync } from "node:fs";

// What the bundle really imports (not only the list we were given) must load:
// a package esbuild leaves external and slim-deploy.sh forgot would only be
// missed when the live server starts.
const list = new URL("../artifacts/api-server/dist/externals.json", import.meta.url); // written by build.mjs
const external = JSON.parse(readFileSync(list, "utf8"));
if (!external.length) throw new Error("dist/externals.json names no package: the build no longer records them");
for (const p of external) await import(p);

// Every external the bundle imports must load.
for (const p of process.argv.slice(2)) {
  await import(p);
}

// pdf-parse (PDF -> Word converter) pulls in pdfjs-dist and its worker
// lazily, so loading the module is not enough: parse a real PDF.
const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 12 Tf 20 100 Td (slim deploy ok) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;
const { PDFParse } = await import("pdf-parse");
const parser = new PDFParse({ data: Buffer.from(pdf, "latin1") });
try {
  const r = await parser.getText();
  if (!/slim deploy ok/.test(r.text) || r.total !== 1) {
    throw new Error(`unexpected PDF text: ${JSON.stringify(r.text)}`);
  }
} finally {
  await parser.destroy().catch(() => {});
}
console.log("[slim-deploy] runtime check passed (imports + PDF text extraction)");
