import { COLOR } from './brain.js';
export { COLOR };
export const calm = STILL;
export const mark = MARK;
export const col = (app) => `--c:${COLOR[app] || COLOR.memory}`;
export const srcOf = (pid) => DOCS[PASSAGES[pid].doc].source;
export const cited = (t) => [...new Set(cites(t).map(srcOf))];
export const marksFor = (t, k) => cites(t).map((id) => ({ id, style: col(DOCS[k].source) })).filter((m) => PASSAGES[m.id].doc === k);

// braided cord on a 2D canvas, along points spaced evenly; from..to are point indexes
export function rope(g, P, w, color, from = 0, to = P.length - 1, step = 2) {
  if (to <= from) return;
  const path = () => { g.beginPath(); g.moveTo(...P[from]); for (let i = from + 1; i <= to; i++) g.lineTo(...P[i]); };
  g.lineCap = g.lineJoin = 'round'; path(); g.strokeStyle = color; g.lineWidth = w; g.stroke();
  g.lineWidth = 1.2; g.strokeStyle = 'rgba(8,10,20,.3)'; g.beginPath(); const k = Math.max(1, Math.round(w * .36 / step)), h = w * .46;
  for (let i = from + k; i < to - 1; i += k) { const [x, y] = P[i], [a, b] = P[i + 1], l = Math.hypot(a - x, b - y) || 1, tx = (a - x) / l, ty = (b - y) / l, d = w * .26; g.moveTo(x - ty * h - tx * d, y + tx * h - ty * d); g.lineTo(x + tx * d * .5, y + ty * d * .5); g.lineTo(x + ty * h - tx * d, y - tx * h - ty * d); }
  g.stroke();
  path(); g.save(); g.translate(0, -w * .2); g.strokeStyle = 'rgba(255,255,255,.13)'; g.lineWidth = w * .4; path(); g.stroke(); g.restore();
}
export function canvas2d(c) { const d = Math.min(devicePixelRatio || 1, 2), w = c.clientWidth, h = c.clientHeight; c.width = w * d; c.height = h * d; const g = c.getContext('2d'); g.scale(d, d); return [g, w, h]; }
// points every `s` px along an SVG path
export function along(d, s = 2) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); const n = Math.ceil(p.getTotalLength() / s); return Array.from({ length: n + 1 }, (_, i) => { const q = p.getPointAtLength(i * s); return [q.x, q.y]; }); }
export function tween(ms, f) { if (calm) { f(1); return () => {}; } let id, t0; const go = (t) => { t0 ??= t; const k = Math.min(1, (t - t0) / ms); f(k); if (k < 1) id = requestAnimationFrame(go); }; id = requestAnimationFrame(go); return () => cancelAnimationFrame(id); }
export const smooth = (k) => k * k * (3 - 2 * k);
