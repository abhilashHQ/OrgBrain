// Measures the brain once, so the page only has to draw it. Writes lib/brain-data.ts: for every line around the brain, how far
// out it runs at each angle and how thick it is there. The folds come from folds.json, centre lines grown over a brain shape,
// base64 int16 xyz scaled by 20000 (x outward, y up, z forward).
//   node scripts/build-brain.mjs
import { readFileSync, writeFileSync } from "node:fs"

const LINES = 120
const ANGLES = 320
const TOP = 1.27
const BOTTOM = -1.12
const SCALE = 1.4
const CELL = 0.16

const { diameter, paths } = JSON.parse(readFileSync(new URL("folds.json", import.meta.url)))
const FOLD = (diameter * SCALE) / 2

// From here on x runs front (left) to back, y up and z side to side.
const cells = new Map()
const cellOf = (x, y, z) => (Math.floor(x / CELL) + 50) * 10000 + (Math.floor(y / CELL) + 50) * 100 + Math.floor(z / CELL) + 50
for (const path of paths) {
  const bytes = Buffer.from(path, "base64")
  const points = Array.from({ length: bytes.length / 6 }, (_, i) => {
    const [out, up, forward] = [0, 2, 4].map((at) => (bytes.readInt16LE(i * 6 + at) / 20000) * SCALE)
    return [-forward, up, out]
  })
  for (let i = 1; i < points.length; i++) {
    for (const t of [0, 0.5]) {
      const p = points[i].map((v, axis) => points[i - 1][axis] + (v - points[i - 1][axis]) * t)
      const cell = cellOf(...p)
      if (!cells.has(cell)) cells.set(cell, [])
      cells.get(cell).push(p)
    }
  }
}

const blend = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - (h * h * k) / 4
}
const cut = (a, b, k) => -blend(-a, -b, k)

function toFold(x, y, z) {
  let best = CELL * CELL
  for (const dx of [-CELL, 0, CELL]) for (const dy of [-CELL, 0, CELL]) for (const dz of [-CELL, 0, CELL]) {
    for (const p of cells.get(cellOf(x + dx, y + dy, z + dz)) ?? []) best = Math.min(best, (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2)
  }
  return Math.sqrt(best)
}

/** Distance to the smooth surface the folds sit on, negative inside. */
function hull(x, y, z) {
  const out = Math.abs(z) / SCALE, up = y / SCALE, forward = -x / SCALE
  const egg = (cx, cy, cz, a, b, c) => (Math.hypot((out - cx) / a, (up - cy) / b, (forward - cz) / c) - 1) * Math.min(a, b, c) * 1.15
  let d = blend(egg(0.06, 0.1, -0.02, 0.72, 0.76, 1.08), egg(0.22, 0.06, 0.56, 0.46, 0.58, 0.56), 0.12)
  d = blend(cut(d, -(up + 0.3), 0.16), egg(0.4, -0.32, 0.12, 0.27, 0.25, 0.6), 0.05)
  return cut(d, 0.035 - out, 0.07) * SCALE
}

const ripple = (x, y) => Math.sin(y * 42 + x * 6)
function cerebellum(x, y, z) {
  const px = x - 0.92, py = y + 0.74
  const k = Math.hypot(px / 0.6, py / 0.4, z / 0.78)
  const slope = Math.hypot(px / 0.36, py / 0.16, z / 0.6084)
  return (slope ? (k * (k - 1)) / slope : -0.4) + 0.022 * ripple(x, y)
}
function stem(x, y, z) {
  const t = Math.min(1, Math.max(0, -(y + 0.5) / 1.1))
  return Math.hypot(x - 0.4 - t * 0.12, y + 0.5 + t * 1.1, z) - 0.21 + t * 0.05
}
function brain(x, y, z) {
  const h = hull(x, y, z)
  const folds = h > 0.22 ? h - 0.1 : Math.min(h + 0.055, toFold(x, y, z) - FOLD * 1.04)
  return Math.min(folds, cerebellum(x, y, z), stem(x, y, z))
}

/** How deep in a fold a point on the surface is, 0 to 1. */
function depth(x, y, z) {
  const h = hull(x, y, z)
  if (cerebellum(x, y, z) < h - 0.06) return 0.5 + 0.5 * ripple(x, y)
  const t = Math.min(1, Math.max(0, (h - 0.06) / -0.095))
  return t * t * (3 - 2 * t)
}

const LIGHT = [-0.5, 0.75, 0.55].map((v) => v / Math.hypot(0.5, 0.75, 0.55))
const reach = new Uint16Array(LINES * ANGLES)
const look = new Uint8Array(LINES * ANGLES)
for (let line = 0; line < LINES; line++) {
  const y = TOP + ((BOTTOM - TOP) * (line + 0.5)) / LINES
  const cx = y < -0.72 ? 0.8 : 0.1
  for (let i = 0; i < ANGLES; i++) {
    const angle = Math.PI + (i / ANGLES) * Math.PI * 2
    const dx = Math.cos(angle), dz = Math.sin(angle) * 0.74
    let r = 2.1
    let hit = false
    for (let step = 0; step < 80 && r > 0.02 && !hit; step++) {
      const d = brain(cx + dx * r, y, dz * r)
      if (d < 0.003) hit = true
      else r -= Math.max(0.004, d * 0.75)
    }
    const at = line * ANGLES + i
    reach[at] = Math.round(Math.max(0, r) * 20000)
    if (!hit) continue
    const x = cx + dx * r, z = dz * r, e = 0.05
    const normal = [brain(x + e, y, z) - brain(x - e, y, z), brain(x, y + e, z) - brain(x, y - e, z), brain(x, y, z + e) - brain(x, y, z - e)]
    const lit = normal.reduce((sum, v, axis) => sum + v * LIGHT[axis], 0) / (Math.hypot(...normal) || 1)
    const ink = depth(x, y, z)
    const width = Math.min(4.1, 0.7 + 1.4 * Math.max(0, 0.75 - lit) + 3 * ink * ink)
    look[at] = (Math.max(1, Math.round((width / 4.1) * 15)) << 4) | Math.round(ink * 15)
  }
}

const base64 = (array) => Buffer.from(array.buffer).toString("base64")
writeFileSync(new URL("../lib/brain-data.ts", import.meta.url), `// Built by scripts/build-brain.mjs.
export const LINES = ${LINES}
export const ANGLES = ${ANGLES}
export const TOP = ${TOP}
export const BOTTOM = ${BOTTOM}
/** Distance from the line's centre at each angle, uint16 scaled by 20000. */
export const REACH = "${base64(reach)}"
/** Line width out of 15 in the high four bits, fold depth out of 15 in the low four. 0 where the line misses the brain. */
export const LOOK = "${base64(look)}"
`)
