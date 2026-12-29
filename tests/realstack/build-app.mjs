// Bundles the REAL api-server app (real supabase-js + real verifyToken) for in-process scenario runs.
// Only nodemailer (captured) and the logger (to a file) are stubbed.
// Usage: node build-app.mjs [repo-root]   (default: this checkout)
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { REPO } from "./config.mjs";
const repo = path.resolve(process.argv[2] || REPO);
const root = path.join(repo, "artifacts/api-server");
const here = path.dirname(new URL(import.meta.url).pathname);
// The api-server's own esbuild (a devDependency there).
const { build } = createRequire(path.join(root, "package.json"))("esbuild");
fs.mkdirSync(path.join(here, "out"), { recursive: true });
fs.writeFileSync(path.join(here, "stubs/entry.gen.ts"), fs.readFileSync(path.join(here, "stubs/entry.ts"), "utf8").replaceAll("API_ROOT", root));
await build({
  entryPoints: [path.join(here, "stubs/entry.gen.ts")],
  bundle: true, platform: "node", format: "esm", outfile: process.env.APP_OUT || path.join(here, "out/app.mjs"),
  absWorkingDir: root, nodePaths: [path.join(root, "node_modules")], logLevel: "warning",
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  plugins: [{
    name: "stubs",
    setup(b) {
      b.onResolve({ filter: /(^|\/)logger$/ }, (a) => a.importer.includes("/api-server/src/") ? { path: path.join(here, "stubs/logger.ts") } : undefined);
      b.onResolve({ filter: /^nodemailer$/ }, () => ({ path: path.join(here, "stubs/fake-nodemailer.ts") }));
    },
  }],
});
// The PDF reader is loaded by its own thread while the app runs (lib/pdfText.ts), from beside the bundle.
const beside = path.join(path.dirname(process.env.APP_OUT || path.join(here, "out/app.mjs")), "node_modules");
fs.mkdirSync(beside, { recursive: true });
fs.rmSync(path.join(beside, "pdf-parse"), { force: true, recursive: true });
fs.symlinkSync(fs.realpathSync(path.join(root, "node_modules/pdf-parse")), path.join(beside, "pdf-parse"));
console.log("built out/app.mjs");
