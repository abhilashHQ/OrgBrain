import { useId } from "react"

import { CAST, cells, critterFor, size, type CritterId, type Eyes } from "./sprites"

export { CAST, critterFor, type CritterId } from "./sprites"

type CritterProps = {
  id?: CritterId
  /** A corpus source or connector kind; resolved to its critter. Ignored when `id` is set. */
  source?: string
  /** Height of the sprite box in px. Width follows the grid. */
  size?: number
  eyes?: Eyes
  className?: string
  title?: string
}

export function Critter({ id, source, size: px = 20, eyes = "open", className, title }: CritterProps) {
  const c = id ? CAST[id] : critterFor(source ?? "files")
  const { w, h } = size(c)
  const side = Math.max(w, h)
  return (
    <svg
      viewBox={`${(w - side) / 2} ${(h - side) / 2} ${side} ${side}`}
      width={px}
      height={px}
      shapeRendering="crispEdges"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      data-critter={c.id}
    >
      {cells(c, eyes).map((p) => (
        <rect key={`${p.x}-${p.y}`} x={p.x} y={p.y} width={1.02} height={1.02} fill={p.fill} />
      ))}
    </svg>
  )
}

export function Brain(props: Omit<CritterProps, "id" | "source">) {
  return <Critter id="brain" {...props} />
}

export type Status = "waiting" | "live" | "idle"

const STATUS_FILL: Record<Status, string> = { waiting: "#F5A524", live: "#10A760", idle: "#B4B4BB" }
const STATUS_LABEL: Record<Status, string> = { waiting: "waiting for you", live: "working", idle: "idle" }

/** A critter on a surface tile with a status dot in the top right: amber waiting, green working, gray idle. */
export function Avatar({
  status,
  size: px = 32,
  eyes,
  ...critter
}: CritterProps & { status?: Status }) {
  return (
    <span
      className="relative inline-grid shrink-0 place-items-center rounded-[28%] bg-[#F5F5F3]"
      style={{ width: px, height: px }}
      data-status={status}
    >
      <Critter {...critter} size={Math.round(px * 0.68)} eyes={eyes ?? (status === "idle" ? "closed" : "open")} />
      {status && (
        <span
          className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full ring-2 ring-white"
          style={{ backgroundColor: STATUS_FILL[status] }}
          role="img"
          aria-label={STATUS_LABEL[status]}
        />
      )}
    </span>
  )
}

/** A source name with its critter, in the critter's text-safe ink. */
export function SourceChip({ source, label, className }: { source: string; label?: string; className?: string }) {
  const c = critterFor(source)
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full py-0.5 pl-1 pr-2.5 font-mono text-[12px] leading-5 ${className ?? ""}`}
      style={{ backgroundColor: c.wash, color: c.ink }}
      data-source={source}
    >
      <Critter source={source} size={16} />
      {label ?? source.replace(/_/g, " ")}
    </span>
  )
}

/* Scenes: pixel color fields that sit behind white cards. Deterministic, so server and client render the same. */

export type SceneKind = "sky" | "meadow" | "library"

const SKY = ["#D9F0FF", "#BFE6FF", "#A6DCFF", "#8FD3FF"]
const GRASS = { top: "#B8E06A", fleck: "#D8F28F", deep: "#A8D45A", deepFleck: "#93C24A" }
const BOOKS = ["#FF6B57", "#286EF9", "#E5B315", "#10A760", "#894EF0", "#FB9A1A", "#F12B93", "#1CB7D8"]

type Run = { x: number; y: number; w: number; fill: string }

function sceneRuns(kind: SceneKind, W: number, H: number): Run[] {
  const grid: string[][] = []
  const horizon = kind === "sky" ? H + 1 : Math.round(H * 0.62)
  for (let y = 0; y < H; y++) {
    const row: string[] = []
    const band = Math.min(SKY.length - 1, Math.floor((y / Math.max(1, horizon)) * SKY.length))
    for (let x = 0; x < W; x++) {
      const hill = horizon + Math.round(Math.sin(x / 7) * 1.6 + Math.sin(x / 3.1 + 1) * 0.8)
      let f = SKY[band]
      if (kind !== "sky" && y >= hill) f = (x * 5 + y * 3) % 13 === 0 ? GRASS.fleck : GRASS.top
      if (kind !== "sky" && y >= hill + 4) f = (x * 3 + y) % 11 === 0 ? GRASS.deepFleck : GRASS.deep
      row.push(f)
    }
    grid.push(row)
  }
  const put = (x: number, y: number, f: string) => {
    if (y >= 0 && y < H && x >= 0 && x < W) grid[y][x] = f
  }
  const cloud = (cx: number, cy: number) => {
    const shape = ["..xxx...", ".xxxxxx.", "xxxxxxxx", "pppppppp"]
    shape.forEach((r, dy) => [...r].forEach((c, dx) => c !== "." && put(cx + dx, cy + dy, c === "p" ? "#FFE0EA" : "#FFFFFF")))
  }
  for (let i = 0; i * 23 < W; i++) cloud(i * 23 + ((i * 7) % 9) + 2, 2 + ((i * 5) % 4))
  if (kind === "library") {
    const shelf = (start: number, count: number) => {
      for (let i = 0; i < count; i++) {
        const tall = 3 + ((i * 7 + start) % 3)
        const base = horizon + 1
        const color = BOOKS[(i * 3 + start) % BOOKS.length]
        for (let k = 0; k < tall; k++) put(start + i, base - k, k === tall - 2 ? "#FFF8E8" : color)
      }
    }
    shelf(3, 9)
    shelf(Math.max(14, W - 14), 10)
    if (W > 70) shelf(Math.round(W / 2) - 4, 7)
  }
  const runs: Run[] = []
  grid.forEach((row, y) => {
    let x = 0
    while (x < W) {
      let w = 1
      while (x + w < W && row[x + w] === row[x]) w++
      runs.push({ x, y, w, fill: row[x] })
      x += w
    }
  })
  return runs
}

/**
 * A full-bleed pixel band. `cell` is the pixel size in px at the reference width; the band covers its box and
 * stays anchored to the bottom so the horizon line survives any aspect ratio. Grain keeps it from reading as flat vector.
 */
export function Scene({
  kind,
  width = 1440,
  height = 520,
  cell = 16,
  fade = true,
  className,
}: {
  kind: SceneKind
  width?: number
  height?: number
  cell?: number
  fade?: boolean
  className?: string
}) {
  const uid = useId().replace(/:/g, "")
  const W = Math.ceil(width / cell)
  const H = Math.ceil(height / cell)
  const runs = sceneRuns(kind, W, H)
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMax slice"
      shapeRendering="crispEdges"
      className={className}
      aria-hidden
      data-scene={kind}
    >
      <defs>
        <filter id={`grain-${uid}`} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="2.2" numOctaves="2" seed="7" />
          <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.09 0" />
        </filter>
        {fade && (
          <linearGradient id={`fade-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="1" />
            <stop offset="0.38" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        )}
      </defs>
      {runs.map((r) => (
        <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w + 0.02} height={1.02} fill={r.fill} />
      ))}
      <rect width={W} height={H} filter={`url(#grain-${uid})`} />
      {fade && <rect width={W} height={H} fill={`url(#fade-${uid})`} />}
    </svg>
  )
}
