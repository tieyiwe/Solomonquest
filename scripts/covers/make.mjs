#!/usr/bin/env node
// Draws the built-in school covers (artifacts/solomonquest/public/covers):
// 12 pictures made from code, so there is no licence to track, each saved as
// a 1600x900 WebP and a small thumbnail. Run again after changing a scene:
//   node scripts/covers/make.mjs [id]
// Needs Playwright's Chromium. The ids are also listed in
// artifacts/solomonquest/src/lib/coverLibrary.ts.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../artifacts/solomonquest/public/covers");
const W = 1600, H = 900;

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const between = (a, b) => a + rnd() * (b - a);
const n = (x) => Math.round(x * 10) / 10;
const grad = (id, stops, dir = 'x1="0" y1="0" x2="0" y2="1"') => `<linearGradient id="${id}" ${dir}>${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join("")}</linearGradient>`;
const glow = (id, stops) => `<radialGradient id="${id}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join("")}</radialGradient>`;
const bg = (id) => `<rect width="${W}" height="${H}" fill="url(#${id})"/>`;
const blur = (id, s) => `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${s}"/></filter>`;
/** A mountain-like ridge: midpoint displacement, filled to the bottom. */
function ridge(y, rough, steps = 7) {
  let p = [y + between(-rough, rough) * 0.5, y + between(-rough, rough) * 0.5];
  let r = rough;
  for (let s = 0; s < steps; s++) {
    const q = [];
    for (let i = 0; i < p.length - 1; i++) q.push(p[i], (p[i] + p[i + 1]) / 2 + between(-r, r));
    q.push(p[p.length - 1]);
    p = q;
    r *= 0.52;
  }
  return `M0 ${H} ` + p.map((v, i) => `L${n((i / (p.length - 1)) * W)} ${n(v)}`).join(" ") + ` L${W} ${H}Z`;
}
const wave = (y, amp, len, phase) => {
  let d = `M0 ${H} L0 ${n(y + Math.sin(phase) * amp)}`;
  for (let x = 0; x <= W; x += 40) d += ` L${x} ${n(y + Math.sin((x / len) * Math.PI * 2 + phase) * amp + Math.sin((x / len) * 3.1 + phase * 2) * amp * 0.35)}`;
  return d + ` L${W} ${H}Z`;
};

const scenes = {
  "dawn-mountains"() {
    const cols = ["#8d7aa8", "#6c5f97", "#4d4a80", "#343766", "#20274a", "#121a33"];
    return `<defs>${grad("s", [[0, "#2b2f63"], [0.38, "#a0638c"], [0.62, "#f0a27a"], [0.8, "#fbd9a3"]])}${glow("sun", [[0, "#fff6dc"], [0.12, "#ffe7b0", 0.95], [0.4, "#ffc98a", 0.4], [1, "#ffb27a", 0]])}${grad("m", [[0, "#ffd9ae", 0], [1, "#ffd9ae", 0.42]])}</defs>${bg("s")}
    <circle cx="800" cy="452" r="430" fill="url(#sun)"/><circle cx="800" cy="452" r="54" fill="#fff8e6"/>
    ${cols.map((c, i) => `<path d="${ridge(470 + i * 72, 120 - i * 12)}" fill="${c}"/>${i < 4 ? `<rect y="${500 + i * 72}" width="${W}" height="130" fill="url(#m)" opacity="${0.55 - i * 0.12}"/>` : ""}`).join("")}`;
  },
  "golden-harvest"() {
    let stalks = "";
    for (let layer = 0; layer < 3; layer++)
      for (let i = 0; i < 90 + layer * 10; i++) {
        const x = between(-20, W + 20), h = between(120, 200) * (0.7 + layer * 0.45), y = H + 20, lean = between(-26, 40), c = ["#a86a1e", "#c98a2c", "#5e3510"][layer];
        const tx = x + lean, ty = y - h - 40 + layer * 40;
        stalks += `<path d="M${n(x)} ${y} Q${n(x + lean * 0.2)} ${n((y + ty) / 2)} ${n(tx)} ${n(ty)}" stroke="${c}" stroke-width="${1.6 + layer}" fill="none"/>`;
        const k = 0.75 + layer * 0.35, tilt = Math.atan2(lean, h) * 57 * 1.4;
        let ear = `<ellipse cy="-62" rx="4.6" ry="11"/>`;
        for (let j = 0; j < 6; j++) for (const d of [-1, 1]) ear += `<ellipse cx="${d * 6}" cy="${-j * 10}" rx="4.4" ry="10" transform="rotate(${d * 22} ${d * 6} ${-j * 10})"/><path d="M${d * 8} ${-j * 10 - 8}l${d * 9} -34" stroke="${c}" stroke-width="1"/>`;
        stalks += `<g transform="translate(${n(tx)} ${n(ty)}) rotate(${n(tilt)}) scale(${n(k)})" fill="${["#c98a34", "#e9b04a", "#7a4818"][layer]}">${ear}</g>`;
      }
    return `<defs>${grad("s", [[0, "#3c4a7c"], [0.35, "#d98a5e"], [0.62, "#ffd48a"], [1, "#e9a548"]])}${glow("sun", [[0, "#fffbe8"], [0.15, "#ffeab0", 0.95], [0.5, "#ffc566", 0.35], [1, "#ffb347", 0]])}${grad("f", [[0, "#d39a3c"], [1, "#7a4a14"]])}${blur("b", 14)}</defs>${bg("s")}
    <circle cx="1080" cy="470" r="480" fill="url(#sun)"/>
    ${[0, 1, 2, 3].map((i) => `<ellipse cx="${200 + i * 420}" cy="${170 + (i % 2) * 70}" rx="${240}" ry="16" fill="#ffd9b0" opacity=".35" filter="url(#b)"/>`).join("")}
    <path d="${wave(545, 16, 1500, 1)}" fill="#8c5a3a"/><path d="${wave(590, 20, 1300, 3)}" fill="url(#f)"/>
    ${Array.from({ length: 13 }, (_, i) => `<path d="M${1080} 575 L${-700 + i * 270} 900" stroke="#6d4212" stroke-width="3" opacity=".25"/>`).join("")}${stalks}`;
  },
  "grand-library"() {
    const spine = ["#7a2f2a", "#23405e", "#4b5d3a", "#8a6428", "#3b2a4d", "#a3553a", "#2c5a58", "#c49a55"];
    const wall = (side) => {
      let o = "";
      // A receding wall of shelves, bay by bay.
      for (let b = 0; b < 5; b++) {
        const z0 = 1 / (1 + b * 0.62), z1 = 1 / (1 + (b + 1) * 0.62);
        const X = (z) => (side < 0 ? 800 - 800 * z : 800 + 800 * z), Y = (t, z) => 430 + (t - 0.5) * 1180 * z;
        const q = (t0, t1, u0, u1, f, op = 1) => { const a = z0 + (z1 - z0) * u0, c = z0 + (z1 - z0) * u1; return `<path d="M${n(X(a))} ${n(Y(t0, a))}L${n(X(c))} ${n(Y(t0, c))}L${n(X(c))} ${n(Y(t1, c))}L${n(X(a))} ${n(Y(t1, a))}Z" fill="${f}" opacity="${op}"/>`; };
        o += q(0, 1, 0, 1, "#2a1a10");
        for (let s = 0; s < 8; s++) {
          const t0 = 0.06 + s * 0.112;
          let u = 0.1;
          while (u < 0.88) { const w = between(0.022, 0.05); o += q(t0 + between(0.008, 0.032), t0 + 0.094, u, Math.min(u + w * 0.9, 0.9), spine[Math.floor(rnd() * spine.length)], 0.95); u += w; }
          o += q(t0 + 0.094, t0 + 0.108, 0.06, 0.94, "#6b4423");
        }
        o += q(0, 1, 0, 0.07, "#7d5229") + q(0, 1, 0.93, 1, "#4d3018") + q(0, 1, 0, 1, "#0d0704", b * 0.02);
      }
      return o;
    };
    return `<defs>${grad("c", [[0, "#3a2415"], [1, "#6b431f"]])}${grad("fl", [[0, "#f3c878"], [0.5, "#8a5626"], [1, "#2d1a0c"]])}${glow("l", [[0, "#fffaf0"], [0.25, "#ffe9bb", 0.95], [0.6, "#ffcf85", 0.35], [1, "#ffb95e", 0]])}${glow("v", [[0.5, "#000", 0], [1, "#120904", 0.65]])}</defs><rect width="${W}" height="${H}" fill="url(#c)"/>
    <path d="M0 1020L606 575H994L1600 1020Z" fill="url(#fl)"/>
    ${wall(-1)}${wall(1)}
    <path d="M606 575V330a194 194 0 0 1 388 0V575Z" fill="#fff1cd"/><path d="M606 575V330a194 194 0 0 1 388 0V575" fill="none" stroke="#8a5a2a" stroke-width="16"/>
    ${[-97, 0, 97].map((x) => `<path d="M${800 + x} 575V${x ? 162 : 140}" stroke="#a87a44" stroke-width="6"/>`).join("")}${[260, 370, 480].map((y) => `<path d="M612 ${y}H988" stroke="#a87a44" stroke-width="5"/>`).join("")}
    ${[0, 1, 2, 3, 4].map((i) => { const z = 1 / (1 + i * 0.62), r = 800 * z; return `<path d="M${n(800 - r)} ${n(430 - 420 * z)}A${n(r)} ${n(r * 0.78)} 0 0 1 ${n(800 + r)} ${n(430 - 420 * z)}" fill="none" stroke="#a8743a" stroke-width="${n(34 * z)}"/>`; }).join("")}
    <circle cx="800" cy="380" r="520" fill="url(#l)" opacity=".85"/><rect width="${W}" height="${H}" fill="url(#v)"/>`;
  },
  "campus-columns"() {
    const cols = Array.from({ length: 8 }, (_, i) => 412 + i * 111);
    return `<defs>${grad("s", [[0, "#0e1a3a"], [0.5, "#38508a"], [0.78, "#d99a7c"], [1, "#f6cfa0"]])}${grad("st", [[0, "#fff3dd"], [1, "#d8b995"]])}${grad("co", [[0, "#a98768"], [0.3, "#fff1da"], [0.6, "#f0d6b4"], [1, "#94745a"]], 'x1="0" y1="0" x2="1" y2="0"')}${grad("in", [[0, "#40281f"], [1, "#c8803e"]])}${grad("g", [[0, "#5b5a78"], [1, "#1c2444"]])}${glow("l", [[0, "#ffd68c", 0.8], [1, "#ffb050", 0]])}</defs>${bg("s")}
    ${Array.from({ length: 70 }, () => `<circle cx="${n(between(0, W))}" cy="${n(between(0, 330))}" r="${n(between(0.6, 1.8))}" fill="#fff" opacity="${n(between(0.3, 0.9))}"/>`).join("")}
    <path d="M700 262a100 92 0 0 1 200 0Z" fill="url(#st)"/><rect x="684" y="258" width="232" height="26" fill="#e9cfae"/><path d="M794 170h12v-46h-12Z" fill="#e9cfae"/>
    <path d="M330 402L800 250L1270 402Z" fill="url(#st)"/><path d="M430 388L800 272L1170 388Z" fill="#cba987"/><circle cx="800" cy="344" r="28" fill="#f7e3c4"/>
    <rect x="330" y="402" width="940" height="34" fill="#f5dfc0"/><rect x="348" y="436" width="904" height="22" fill="#cfae8c"/>
    <rect x="372" y="458" width="856" height="262" fill="url(#in)"/><rect x="744" y="520" width="112" height="200" fill="#ffd894"/><path d="M800 520V720" stroke="#7a4a24" stroke-width="5"/><ellipse cx="800" cy="650" rx="360" ry="150" fill="url(#l)"/>
    ${cols.map((x) => `<rect x="${x - 27}" y="476" width="54" height="232" fill="url(#co)"/>${[-14, -5, 5, 14].map((k) => `<path d="M${x + k} 480V704" stroke="#8d6d52" stroke-width="1.6" opacity=".45"/>`).join("")}<rect x="${x - 35}" y="458" width="70" height="18" fill="#fbe9cc"/><rect x="${x - 35}" y="704" width="70" height="16" fill="#e2c5a2"/>`).join("")}
    ${[0, 1, 2, 3, 4].map((i) => `<rect x="${330 - i * 34}" y="${720 + i * 17}" width="${940 + i * 68}" height="17" fill="${["#f7e2c3", "#e6cba9", "#d4b592", "#bf9f7f", "#a4866c"][i]}"/>`).join("")}
    <path d="M0 805H${W}V900H0Z" fill="url(#g)"/><path d="M194 805H1406L1650 900H-50Z" fill="#7d7089"/>
    ${[[90, 1.2], [240, 0.85], [1360, 0.85], [1510, 1.2]].map(([x, k]) => `<path d="M${x} 812C${x - 70 * k} 760 ${x - 46 * k} ${640 - 60 * k} ${x} ${560 - 130 * k}C${x + 46 * k} ${640 - 60 * k} ${x + 70 * k} 760 ${x} 812Z" fill="#16233f"/>`).join("")}`;
  },
  "book-of-light"() {
    return `<defs>${glow("s", [[0, "#3a4f9a"], [0.55, "#1a2456"], [1, "#0a0f28"]])}${glow("l", [[0, "#fffbe6"], [0.2, "#ffe7a3", 0.9], [0.55, "#ffbf5a", 0.3], [1, "#ffab3d", 0]])}${grad("r", [[0, "#ffe9b0", 0], [1, "#ffe9b0", 0.5]])}${grad("pl", [[0, "#fffdf4"], [0.8, "#f0dcb0"], [1, "#a97f45"]], 'x1="0" y1="0" x2="1" y2="0"')}${grad("pr", [[0, "#a97f45"], [0.2, "#f0dcb0"], [1, "#fffdf4"]], 'x1="0" y1="0" x2="1" y2="0"')}${blur("b", 6)}${blur("d", 26)}</defs><rect x="-300" y="-200" width="2200" height="1500" fill="url(#s)"/>
    ${Array.from({ length: 11 }, (_, i) => { const a = -62 + i * 12.4; return `<path d="M800 640L${n(800 + Math.tan(((a - 2.6) * Math.PI) / 180) * 760)} -120H${n(800 + Math.tan(((a + 2.6) * Math.PI) / 180) * 760)}Z" fill="url(#r)" opacity="${i % 2 ? 0.35 : 0.7}" filter="url(#b)"/>`; }).join("")}
    <circle cx="800" cy="600" r="470" fill="url(#l)"/>
    ${Array.from({ length: 95 }, () => { const a = between(-1.1, 1.1), r = between(90, 620); return `<circle cx="${n(800 + Math.sin(a) * r)}" cy="${n(620 - Math.cos(a) * r)}" r="${n(between(1, 4.4))}" fill="#ffeeb8" opacity="${n(between(0.4, 1))}"/>`; }).join("")}
    <ellipse cx="800" cy="800" rx="520" ry="36" fill="#03061a" opacity=".7" filter="url(#d)"/>
    <path d="M800 792C690 742 500 740 338 776L372 590C520 560 700 570 800 640C900 570 1080 560 1228 590L1262 776C1100 740 910 742 800 792Z" fill="#6b3f1c"/>
    ${[0, 1, 2, 3].map((i) => `<path d="M800 ${776 - i * 5}C690 ${726 - i * 6} 510 ${722 - i * 6} 356 ${756 - i * 6}L${386 + i * 3} ${578 - i * 3}C530 ${548 - i * 5} 705 ${556 - i * 4} 800 ${626 - i * 4}Z" fill="url(#pl)" stroke="#c9a365" stroke-width="1"/><path d="M800 ${776 - i * 5}C910 ${726 - i * 6} 1090 ${722 - i * 6} 1244 ${756 - i * 6}L${1214 - i * 3} ${578 - i * 3}C1070 ${548 - i * 5} 895 ${556 - i * 4} 800 ${626 - i * 4}Z" fill="url(#pr)" stroke="#c9a365" stroke-width="1"/>`).join("")}
    ${[0, 1, 2, 3, 4, 5, 6].map((i) => `<path d="M${418 - i * 4} ${590 + i * 19}Q600 ${552 + i * 21} 762 ${620 + i * 19}M${1182 + i * 4} ${590 + i * 19}Q1000 ${552 + i * 21} 838 ${620 + i * 19}" stroke="#9c7a48" stroke-width="3" fill="none" opacity=".5"/>`).join("")}`;
  },
  "nations-globe"() {
    const R = 330, cx = 800, cy = 470, dots = [];
    const land = [[48, 10, 26, 34], [52, 70, 24, 46], [28, 95, 20, 26], [8, 20, 26, 26], [-16, 24, 20, 14], [48, -100, 22, 36], [22, -98, 10, 10], [-10, -60, 22, 18], [-36, -66, 14, 8], [-25, 134, 11, 18], [0, 112, 7, 18], [64, -42, 9, 14]];
    const on = (la, lo) => land.some(([a, b, h, w]) => ((la - a) / h) ** 2 + ((lo - b) / w) ** 2 < 1);
    const proj = (la, lo) => { const f = (la * Math.PI) / 180, l = ((lo - 12) * Math.PI) / 180, t = 0.24; const x = Math.cos(f) * Math.sin(l), y0 = Math.sin(f), z0 = Math.cos(f) * Math.cos(l); const y = y0 * Math.cos(t) - z0 * Math.sin(t), z = y0 * Math.sin(t) + z0 * Math.cos(t); return [cx + x * R, cy - y * R, z]; };
    for (let la = -80; la <= 80; la += 3.6) for (let lo = -180; lo < 180; lo += 3.6 / Math.max(0.2, Math.cos((la * Math.PI) / 180))) { const [x, y, z] = proj(la, lo); if (z > 0.04 && on(la, lo)) dots.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(1.6 + z * 3)}" fill="#ffd98f" opacity="${n(0.35 + z * 0.65)}"/>`); }
    const pts = [[51, 0], [6, 3], [-1, 36], [40, -50], [-15, -40], [28, 60], [-26, 28], [48, 44]].map(([a, b]) => proj(a, b)).filter((p) => p[2] > 0);
    const arcs = pts.flatMap((p, i) => pts.slice(i + 1).filter((_, k) => k % 2 === 0).map((q) => { const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2, d = Math.hypot(p[0] - q[0], p[1] - q[1]); const ux = (mx - cx) / R, uy = (my - cy) / R; return `<path d="M${n(p[0])} ${n(p[1])}Q${n(mx + ux * d * 0.7)} ${n(my + uy * d * 0.7 - d * 0.25)} ${n(q[0])} ${n(q[1])}" stroke="#8fe3ff" stroke-width="2.4" fill="none" opacity=".75"/>`; }));
    return `<defs>${glow("s", [[0, "#1f5a86"], [0.5, "#0f2c55"], [1, "#071229"]])}${glow("a", [[0.66, "#7fd6ff", 0.75], [0.8, "#4aa8e8", 0.25], [1, "#2a6db8", 0]])}<radialGradient id="o" cx=".36" cy=".3" r=".85"><stop offset="0" stop-color="#2f86b8"/><stop offset=".55" stop-color="#12406f"/><stop offset="1" stop-color="#061631"/></radialGradient></defs><rect x="-300" y="-350" width="2200" height="1600" fill="url(#s)"/>
    ${Array.from({ length: 160 }, () => `<circle cx="${n(between(0, W))}" cy="${n(between(0, H))}" r="${n(between(0.6, 2))}" fill="#fff" opacity="${n(between(0.2, 0.9))}"/>`).join("")}
    <circle cx="${cx}" cy="${cy}" r="490" fill="url(#a)"/><circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#o)"/>
    ${dots.join("")}${arcs.join("")}${pts.map((p) => `<circle cx="${n(p[0])}" cy="${n(p[1])}" r="11" fill="#fff" opacity=".25"/><circle cx="${n(p[0])}" cy="${n(p[1])}" r="5" fill="#fff"/>`).join("")}
    <ellipse cx="${cx}" cy="${cy}" rx="620" ry="150" fill="none" stroke="#ffd98f" stroke-width="1.6" opacity=".4" transform="rotate(-14 ${cx} ${cy})"/>`;
  },
  "stained-glass"() {
    const pal = ["#b3243b", "#1f4fa3", "#e0a526", "#1d7a5a", "#6a2f92", "#e2662c", "#2a90b8", "#8f1d4e"];
    const cx = 800, cy = 450;
    let g = "";
    const seg = (r0, r1, a0, a1, f) => { const p = (r, a) => `${n(cx + r * Math.cos(a))} ${n(cy + r * Math.sin(a))}`; return `<path d="M${p(r0, a0)}L${p(r1, a0)}A${r1} ${r1} 0 0 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 0 0 ${p(r0, a0)}Z" fill="${f}" stroke="#120d1c" stroke-width="7"/>`; };
    [[60, 150, 12], [150, 250, 12], [250, 330, 24], [330, 470, 24], [470, 620, 24], [620, 800, 36], [800, 1000, 36]].forEach(([a, b, k], ring) => { for (let i = 0; i < k; i++) g += seg(a, b, ((i + (ring % 2) / 2) / k) * Math.PI * 2, ((i + 1 + (ring % 2) / 2) / k) * Math.PI * 2, pal[(i * (ring % 3 + 1) + ring * 3) % pal.length]); });
    for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; g += `<circle cx="${n(cx + 400 * Math.cos(a))}" cy="${n(cy + 400 * Math.sin(a))}" r="44" fill="${i % 2 ? "#f4d27a" : "#f1ece0"}" stroke="#120d1c" stroke-width="7"/><ellipse cx="${n(cx + 200 * Math.cos(a))}" cy="${n(cy + 200 * Math.sin(a))}" rx="40" ry="17" transform="rotate(${i * 30} ${n(cx + 200 * Math.cos(a))} ${n(cy + 200 * Math.sin(a))})" fill="#ffe7a6" stroke="#120d1c" stroke-width="6"/>`; }
    return `<defs>${glow("l", [[0, "#fffbe8", 0.95], [0.18, "#fff0bd", 0.5], [0.5, "#ffdc90", 0.12], [1, "#0b0614", 0.72]])}</defs><rect width="${W}" height="${H}" fill="#120d1c"/>${g}<circle cx="${cx}" cy="${cy}" r="60" fill="#fff3c9" stroke="#120d1c" stroke-width="7"/><circle cx="${cx}" cy="${cy}" r="980" fill="url(#l)"/>`;
  },
  "graduation-sky"() {
    const cap = (x, y, s, r, c) => `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(r)}) scale(${n(s)})"><path d="M-34 6V28Q0 48 34 28V6Z" fill="${c}"/><path d="M0 -26L74 2L0 30L-74 2Z" fill="${c}" stroke="#fff" stroke-opacity=".18" stroke-width="2"/><path d="M0 2L56 14V46" stroke="#f3bd4d" stroke-width="4" fill="none"/><path d="M51 44h10l3 24H48Z" fill="#f3bd4d"/></g>`;
    let caps = "";
    [[800, 210, 1.5, -12], [520, 300, 1.15, 18], [1090, 290, 1.2, 24], [310, 180, 0.8, -24], [1320, 190, 0.85, -18], [660, 420, 0.8, 30], [960, 430, 0.75, -28], [170, 380, 0.65, 14], [1450, 390, 0.65, 22], [420, 90, 0.5, 30], [1180, 90, 0.5, -30], [800, 70, 0.55, 14]].forEach(([x, y, s, r]) => (caps += cap(x, y, s, r, "#151d3d")));
    let crowd = "";
    for (let i = 0; i < 24; i++) { const x = 30 + i * 67, y = 800 + Math.sin(i * 1.7) * 22, up = i % 3 !== 1; crowd += `<g fill="#0f1530"><circle cx="${x}" cy="${n(y - 34)}" r="23"/><path d="M${x - 46} 910Q${x - 44} ${n(y - 8)} ${x} ${n(y - 10)}Q${x + 44} ${n(y - 8)} ${x + 46} 910Z"/>${up ? `<path d="M${x + 24} ${n(y + 10)}Q${x + 46} ${n(y - 40)} ${x + 36} ${n(y - 106)}" stroke="#0f1530" stroke-width="15" stroke-linecap="round" fill="none"/>` : ""}</g>`; }
    return `<defs>${grad("s", [[0, "#5a3d8a"], [0.4, "#d9688a"], [0.72, "#ffae70"], [1, "#ffe0a0"]])}${glow("sun", [[0, "#fffdf0"], [0.2, "#fff0c0", 0.85], [0.6, "#ffd080", 0.25], [1, "#ffc060", 0]])}</defs>${bg("s")}<circle cx="800" cy="720" r="640" fill="url(#sun)"/>
    ${Array.from({ length: 80 }, () => `<rect x="${n(between(0, W))}" y="${n(between(0, 700))}" width="${n(between(5, 12))}" height="${n(between(3, 6))}" fill="${["#fff3c4", "#ffd257", "#ffffff", "#ff9db0"][Math.floor(rnd() * 4)]}" opacity=".8" transform="rotate(${n(between(0, 180))} 800 450)"/>`).join("")}${caps}${crowd}`;
  },
  "paper-waves"() {
    const c = ["#f4e6cc", "#e8c98e", "#d3a452", "#4f7f8c", "#2c5a72", "#1b3d5a", "#112a44", "#0b1c33"];
    return `<defs><filter id="sh" x="-5%" y="-20%" width="110%" height="140%"><feDropShadow dx="0" dy="-7" stdDeviation="12" flood-color="#081426" flood-opacity=".42"/></filter>${grad("s", [[0, "#fdf7ea"], [1, "#f0dcb8"]])}${glow("sun", [[0, "#f3b34c"], [0.98, "#e59a34"], [1, "#e59a34", 0]])}</defs>${bg("s")}<circle cx="1010" cy="290" r="135" fill="url(#sun)" filter="url(#sh)"/>
    ${c.map((f, i) => `<path d="${wave(330 + i * 74, 62 - i * 3, 900 + ((i * 370) % 700), i * 1.9 + 0.6)}" fill="${f}" filter="url(#sh)"/>`).join("")}`;
  },
  "emerald-deco"() {
    // Overlapping fans, each row in front of the one above, lit from the middle.
    let g = "";
    const r = 170;
    for (let row = 0; row < 14; row++)
      for (let col = -1; col < 7; col++) {
        const x = col * r * 2 + (row % 2 ? r : 0) - 50, y = row * r * 0.5 + 60;
        g += `<circle cx="${x}" cy="${y}" r="${r}" fill="${["#0b5548", "#0a473d", "#0e6353"][(row + col + 7) % 3]}" stroke="url(#au)" stroke-width="7"/>`;
        for (const k of [0.76, 0.5]) g += `<circle cx="${x}" cy="${y}" r="${n(r * k)}" fill="none" stroke="url(#au)" stroke-width="${k > 0.6 ? 3 : 5}"/>`;
      }
    return `<defs><linearGradient id="au" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff0bf"/><stop offset=".45" stop-color="#d8a548"/><stop offset="1" stop-color="#8d6320"/></linearGradient>${glow("v", [[0, "#ffe9b0", 0.16], [0.45, "#062720", 0.2], [1, "#02110e", 0.88]])}</defs><rect width="${W}" height="${H}" fill="#083a32"/>${g}<rect x="-250" y="-300" width="2100" height="1500" fill="url(#v)"/>`;
  },
  "star-atlas"() {
    const st = Array.from({ length: 330 }, () => [between(0, W), between(0, H), between(0.6, 2.2), between(0.3, 1)]);
    const groups = [[[430, 230], [520, 180], [610, 240], [700, 210], [760, 300], [690, 370], [600, 340], [610, 240]], [[930, 330], [1010, 250], [1120, 230], [1200, 310], [1170, 420], [1050, 450], [930, 330]], [[620, 560], [710, 500], [800, 540], [890, 490], [980, 560], [900, 640], [780, 650], [710, 500]]];
    return `<defs>${grad("s", [[0, "#070b22"], [0.55, "#1b2259"], [1, "#4b2f7c"]])}${blur("b", 70)}${glow("h", [[0, "#fff", 0.9], [0.25, "#cfe0ff", 0.4], [1, "#9ab8ff", 0]])}</defs>${bg("s")}
    <g filter="url(#b)"><path d="M-100 760Q400 420 800 480T1750 110L1750 330Q1200 520 820 640T-100 980Z" fill="#8658c9" opacity=".55"/><path d="M100 720Q500 470 850 500T1600 220" stroke="#f3a6c8" stroke-width="70" fill="none" opacity=".35"/><path d="M300 650Q600 510 900 520T1500 300" stroke="#bfe0ff" stroke-width="36" fill="none" opacity=".5"/></g>
    ${st.map(([x, y, r, o]) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="#fff" opacity="${n(o)}"/>`).join("")}
    ${[250, 390, 540].map((r) => `<circle cx="800" cy="450" r="${r}" fill="none" stroke="#e8c67a" stroke-width="1.5" opacity=".35" stroke-dasharray="${r === 390 ? "2 12" : "none"}"/>`).join("")}${Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * Math.PI * 2, l = i % 6 ? 10 : 24; return `<path d="M${n(800 + 540 * Math.cos(a))} ${n(450 + 540 * Math.sin(a))}L${n(800 + (540 - l) * Math.cos(a))} ${n(450 + (540 - l) * Math.sin(a))}" stroke="#e8c67a" stroke-width="1.6" opacity=".5"/>`; }).join("")}
    ${groups.map((g) => `<path d="M${g.map((p) => p.join(" ")).join("L")}" stroke="#ffe3a0" stroke-width="2" fill="none" opacity=".7"/>${g.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 2 ? 20 : 30}" fill="url(#h)"/><circle cx="${x}" cy="${y}" r="${i % 2 ? 3.6 : 5.4}" fill="#fff"/>`).join("")}`).join("")}`;
  },
  "quiet-gradient"() {
    return `<defs>${blur("b", 120)}${grad("s", [[0, "#2a1a5e"], [1, "#0f2c5c"]], 'x1="0" y1="0" x2="1" y2="1"')}${grad("l", [[0, "#fff", 0], [0.5, "#fff", 0.5], [1, "#fff", 0]], 'x1="0" y1="0" x2="1" y2="0"')}</defs>${bg("s")}<g filter="url(#b)"><ellipse cx="280" cy="180" rx="420" ry="260" fill="#7a3fd0"/><ellipse cx="1330" cy="240" rx="420" ry="280" fill="#e0608a"/><ellipse cx="930" cy="620" rx="430" ry="240" fill="#f2a65a"/><ellipse cx="300" cy="800" rx="460" ry="230" fill="#1f7fb8"/><ellipse cx="1430" cy="860" rx="360" ry="220" fill="#5a2a9a"/></g>
    ${Array.from({ length: 22 }, (_, i) => { let d = ""; for (let x = 0; x <= W; x += 40) d += `${x ? "L" : "M"}${x} ${n(330 + i * 13 + Math.sin(x / 260 + i * 0.11) * (90 - i * 2) + Math.sin(x / 120 + i * 0.2) * 14)}`; return `<path d="${d}" stroke="url(#l)" stroke-width="1.6" fill="none"/>`; }).join("")}`;
  },
};

const only = process.argv[2];
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
let total = 0;
for (const [i, [id, draw]] of Object.entries(scenes).entries()) {
  if (only && only !== id) continue;
  seed = 1000 + i * 77;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${draw()}</svg>`;
  for (const [suffix, w, h, q] of [["", W, H, 0.72], ["-s", 400, 225, 0.6]]) {
    const b64 = await page.evaluate(async ({ svg, w, h, q }) => {
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      await img.decode();
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(img, 0, 0, w, h);
      return c.toDataURL("image/webp", q).split(",")[1];
    }, { svg, w, h, q });
    const buf = Buffer.from(b64, "base64");
    total += buf.length;
    writeFileSync(path.join(OUT, `${id}${suffix}.webp`), buf);
    if (!suffix) console.log(id, `${Math.round(buf.length / 1024)} KB`);
  }
}
await browser.close();
console.log(`all: ${Math.round(total / 1024)} KB`);
