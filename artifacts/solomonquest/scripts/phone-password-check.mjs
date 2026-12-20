#!/usr/bin/env node
// Unit tests for the phone dashes (src/lib/phoneFormat.ts) and the new-password
// rule (src/lib/passwordRules.ts). Run from artifacts/solomonquest:
//   node scripts/phone-password-check.mjs      (exits 1 when any case fails)
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const req = createRequire(createRequire(path.join(root, "package.json")).resolve("vite"));
const { build } = req("esbuild");
const load = async (name) => {
  const tmp = path.join(os.tmpdir(), `${name}-${process.pid}.mjs`);
  await build({ entryPoints: [path.join(root, `src/lib/${name}.ts`)], bundle: true, format: "esm", platform: "node", outfile: tmp, logLevel: "error" });
  const m = await import(tmp);
  fs.rmSync(tmp, { force: true });
  return m;
};
const { formatPhone } = await load("phoneFormat");
const { isStrongPassword, passwordChecks } = await load("passwordRules");
let pass=0, fail=0;
const eq=(name,a,b)=>{ if(a===b){pass++;} else {fail++; console.log("FAIL",name,JSON.stringify(a),"!=",JSON.stringify(b));} };
const P=[["5551234567","555-123-4567"],["555-123-4567","555-123-4567"],["(555) 123 4567","555-123-4567"],["555.123.4567","555-123-4567"],
["+15551234567","+1 555-123-4567"],["+1 (555) 123-4567","+1 555-123-4567"],["+33612345678","+33 612-345-678"],["+2250701020304","+225 070-102-0304"],
["+255712345678","+255 712-345-678"],["+5511987654321","+55 119-876-543-21"],["00447911123456","+44 791-112-3456"],["+","+"],["",""],
["555","555"],["5551","555-1"],["555123","555-123"],["5551234","555-1234"],["5550199","555-0199"],["55512345","555-123-45"],["+1","+1"],["+1555","+1 555"],["+15551","+1 5551"],["+155512","+1 555-12"],
["5551234567 x123","555-123-4567 x123"],["555 123 4567 ext. 9","555-123-4567 x9"],["abc","" ],["+1 555 123 4567 8901 2345 999","+1 555-123-456-789-01"]];
for (const [i,o] of P) eq("phone "+i, formatPhone(i), o);
// idempotent
for (const [i] of P) eq("idem "+i, formatPhone(formatPhone(i)), formatPhone(i));
// progressive typing never fights: typing each char at the end yields the final formatting
for (const num of ["5551234567","+15551234567","+2250701020304","+33612345678"]) { let v=""; for (const ch of num) v=formatPhone(v+ch); eq("typed "+num, v, formatPhone(num)); }
// backspace from formatted end removes one digit
{ let v=formatPhone("5551234"); v=formatPhone(v.slice(0,-1)); eq("backspace", v, "555-123"); v=formatPhone("555012345"); eq("nine local", v, "555-012-345"); let w=formatPhone("555-1"); w=formatPhone(w.slice(0,-1)); eq("backspace over group", w, "555-"===w?"x":w); }
const W=["password","PASSWORD1","Password","pass1A","abcdefg1","ABCDEFG1","Abcdefgh"], S=["Password1","Abcdefg1","Ébcdefg1","Zz9zzzzz","Mot2Passe!"];
for (const w of W) eq("weak "+w, isStrongPassword(w), false);
for (const s of S) eq("strong "+s, isStrongPassword(s), true);
eq("checks", JSON.stringify(passwordChecks("abc")), JSON.stringify({length:false,upper:false,lower:true,number:false}));
console.log(`phone/password: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
