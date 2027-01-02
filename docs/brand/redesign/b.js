// The mark: a short core with one bright layer
const markB = `<svg class="mk" viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M4 7V5c0-1.7 2.7-3 6-3s6 1.3 6 3v2H4Z"/><path fill="var(--pri)" d="M4 8.5h12v4H4z"/><path fill="currentColor" d="M4 14h12v1c0 1.700-2.700 3-6 3s-6-1.300-6-3v-1Z"/></svg>`;
// One mineral per app: [base, dark vein, light vein]
const MIN = {
  slack: ['#b5562f', '#7e3318', '#dd8a5e'], gmail: ['#8d3b46', '#5c232c', '#c1737c'], google_drive: ['#c79a3a', '#8f6a1e', '#ecca7c'], github: ['#3d444b', '#22272c', '#6d7780'],
  jira: ['#38658a', '#20415d', '#7ba6c6'], confluence: ['#4f7f86', '#2f565c', '#8fb9bd'], linear: ['#6b6488', '#453f60', '#a29bc0'], hubspot: ['#c98468', '#94543c', '#ebb9a3'], fireflies: ['#6d7f4d', '#475630', '#a5b684'], rock: ['#b9bcb8', '#8b908c', '#dcdeda'],
};
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
// Paints one stretch of core: layers run across the length, light falls across the width. bands: [{ at, size, kind }]
function paintCore(c, len, dia, { vertical = false, bands = [], seed = 1, fill = 'rock' } = {}) {
  const S = Math.min(2, devicePixelRatio || 1), L = Math.max(1, Math.round(len * S)), D = Math.round(dia * S);
  c.width = vertical ? D : L; c.height = vertical ? L : D;
  const g = c.getContext('2d'), im = g.createImageData(c.width, c.height), px = im.data, r = rng(seed);
  const cols = new Array(L); let kind = null, left = 0, cur = null, tone = 0;
  for (let i = 0; i < L; i++) {
    const b = bands.find((x) => i >= x.at * S && i < (x.at + x.size) * S), k = b ? b.kind : fill;
    if (k !== kind || left <= 0) { kind = k; left = (1 + r() ** 3 * 16) * S; const [m, d, l] = MIN[k].map(hex), v = r(); tone = v; cur = v < .22 ? mix(m, d, .3 + r() * .5) : v > .8 ? mix(m, l, .3 + r() * .5) : mix(m, r() > .5 ? d : l, r() * .18); }
    left--; cols[i] = cur;
  }
  const shade = new Float32Array(D), wob = new Float32Array(D);
  const p1 = r() * 6, p2 = r() * 6;
  for (let y = 0; y < D; y++) { const t = (y + .5) / D * 2 - 1, n = Math.sqrt(1 - t * t), lit = Math.max(0, n * .8 - t * .52); shade[y] = .34 + lit * .78 + Math.max(0, lit - .84) * .7; wob[y] = (Math.sin(t * 2.2 + p1) * 2.2 + Math.sin(t * 7 + p2) * .8 + (1 - n) * 5) * S; }
  for (let y = 0; y < D; y++) for (let i = 0; i < L; i++) {
    const q = cols[Math.min(L - 1, Math.max(0, Math.round(i + wob[y])))], gr = r(), f = shade[y] * (.93 + gr * .14) * (gr > .992 ? 1.3 : gr < .008 ? .68 : 1), o = (vertical ? i * D + y : y * L + i) * 4;
    px[o] = q[0] * f; px[o + 1] = q[1] * f; px[o + 2] = q[2] * f; px[o + 3] = 255;
  }
  g.putImageData(im, 0, 0);
}
