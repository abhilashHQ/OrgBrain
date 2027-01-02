// The brain as a distance field: negative inside. x runs front (left) to back, y up, z side to side.
import * as THREE from 'three';
import { D, CORDS } from '../brain-data.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
export const APPS = ['linear', 'github', 'confluence', 'jira', 'slack', 'google_drive', 'gmail', 'hubspot', 'fireflies', 'memory'];
let s = 7; export const nz = new SimplexNoise({ random: () => (s = (s * 16807) % 2147483647) / 2147483647 });
const ell = (x, y, z, a, b, c) => { const k = Math.hypot(x / a, y / b, z / c), q = Math.hypot(x / a / a, y / b / b, z / c / c); return q ? k * (k - 1) / q : -Math.min(a, b, c); };
export const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k / 4; };
export const smax = (a, b, k) => -smin(-a, -b, k);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// The folds: nine grown cords per side, from ../brain-data.js, 1.4 times bigger.
const K = 1.4, R = D * K / 2, CELL = .16, grid = new Map(), cell = (x, y, z) => (Math.floor(x / CELL) + 50) * 10000 + (Math.floor(y / CELL) + 50) * 100 + Math.floor(z / CELL) + 50;
for (const a in CORDS) for (const text of CORDS[a]) {
  const b = Uint8Array.from(atob(text), (c) => c.charCodeAt(0)), n = new Int16Array(b.buffer); let last;
  for (let k = 0; k < n.length; k += 3) { const p = [-n[k + 2] / 20000 * K, n[k + 1] / 20000 * K, n[k] / 20000 * K]; if (last) for (const t of [0, .5]) { const q = [0, 1, 2].map((m) => last[m] + (p[m] - last[m]) * t), c = cell(...q); (grid.get(c) ?? grid.set(c, []).get(c)).push([...q, a]); } last = p; }
}
let near = null;
function cords(x, y, z) { let best = .16 * .16; near = null; const ci = Math.floor(x / CELL), cj = Math.floor(y / CELL), ck = Math.floor(z / CELL);
  for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) for (const p of grid.get((ci + i + 50) * 10000 + (cj + j + 50) * 100 + ck + k + 50) ?? []) { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2; if (d < best) { best = d; near = p[3]; } }
  return Math.sqrt(best); }
/** The smooth surface the folds sit on. */
export function hull(x, y, z) {
  const u = Math.abs(z) / K, v = y / K, w = -x / K, e = (cx, cy, cz, a, b, c) => (Math.hypot((u - cx) / a, (v - cy) / b, (w - cz) / c) - 1) * Math.min(a, b, c) * 1.15;
  let m = smin(e(.06, .1, -.02, .72, .76, 1.08), e(.22, .06, .56, .46, .58, .56), .12); m = smin(smax(m, -(v + .3), .16), e(.4, -.32, .12, .27, .25, .6), .05); return smax(m, .035 - u, .07) * K;
}
export const cerebrum = (x, y, z) => { const h = hull(x, y, z); return h > .22 ? h - .1 : Math.min(h + .055, cords(x, y, z) - R * 1.04); };
export const cerebellum = (x, y, z) => ell(x - .92, y + .74, z, .6, .4, .78) + .022 * Math.sin(y * 42 + x * 6);
export const stem = (x, y, z) => { const t = Math.min(1, Math.max(0, -(y + .5) / 1.1)); return Math.hypot(x - .4 - t * .12, y + .5 + t * 1.1, z) - .21 + t * .05; };
/** How deep in a fold a point is, 0 to 1. */
export function groove(x, y, z) { const h = hull(x, y, z); return cerebellum(x, y, z) < h - .06 ? .5 + .5 * Math.sin(y * 42 + x * 6) : smooth(.06, -.035, h); }
export const brain = (x, y, z) => Math.min(cerebrum(x, y, z), cerebellum(x, y, z), stem(x, y, z));
/** The app whose fold is here. */
export const owner = (x, y, z) => { if (Math.min(cerebellum(x, y, z), stem(x, y, z)) < hull(x, y, z) - .03) return 'memory'; cords(x, y, z); return near; };
export function loops(f, x0, x1, y0, y1, s = .025) {
  const next = new Map(), pts = new Map(), nx = Math.round((x1 - x0) / s), ny = Math.round((y1 - y0) / s), v = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v.push(f(x0 + i * s, y0 + j * s));
  const at = (i, j) => v[j * (nx + 1) + i];
  const edge = (i, j, k, l) => { const a = at(i, j), b = at(k, l), t = a / (a - b), id = `${Math.min(i, k)},${Math.min(j, l)},${i === k ? 'v' : 'h'}`; pts.set(id, new THREE.Vector2(x0 + (i + (k - i) * t) * s, y0 + (j + (l - j) * t) * s)); return id; };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], ins = c.map((p) => at(...p) < 0); let from, to;
    for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; if (ins[k] && !ins[n]) from = edge(...c[k], ...c[n]); if (!ins[k] && ins[n]) to = edge(...c[k], ...c[n]); }
    if (from && to) next.set(from, to);
  }
  const all = [];
  while (next.size) { const loop = [], a = next.keys().next().value; let k = a; while (next.has(k)) { loop.push(pts.get(k)); const n = next.get(k); next.delete(k); k = n; } if (loop.length > 7) all.push(loop); }
  return all;
}
const holds = (l, p) => { let c = false; for (let i = 0, j = l.length - 1; i < l.length; j = i++) if (l[i].y > p.y !== l[j].y > p.y && p.x < (l[j].x - l[i].x) * (p.y - l[i].y) / (l[j].y - l[i].y) + l[i].x) c = !c; return c; };
/** Closed shapes with their holes. */
export function shapes(f, ...box) {
  const all = loops(f, ...box).map((l) => ({ l, a: THREE.ShapeUtils.area(l) })), sign = Math.sign(all.reduce((m, l) => (Math.abs(l.a) > Math.abs(m) ? l.a : m), 0));
  const outer = all.filter((l) => l.a * sign > .012).map((l) => ({ ...l, s: new THREE.Shape(l.l) }));
  for (const h of all) if (h.a * sign < -.0008) { const o = outer.filter((o) => holds(o.l, h.l[0])).sort((a, b) => Math.abs(a.a) - Math.abs(b.a))[0]; if (o) o.s.holes.push(new THREE.Path(h.l)); }
  return outer.map((o) => o.s);
}
export const ease = (a, b, dt, k = 7) => a + (b - a) * (1 - Math.exp(-k * dt));
