// The orgbrain cast: one pixel critter per source family, plus the coral brain. Shared by the web app and the site.
// Grid legend: "." empty, "x" body, "t" detail tint, "e" eye (always ink), "m" mouth (always ink).
// Rules for every sprite: flat fill, no outline, two ink eye cutouts of 2x2 cells, 8 to 12 cells per side.

export type CritterId =
  | "brain"
  | "chat"
  | "mail"
  | "tickets"
  | "meetings"
  | "docs"
  | "crm"
  | "code"
  | "memory"
  | "files"

export type Critter = {
  id: CritterId
  name: string
  job: string
  body: string
  tint: string
  /** Darkest step of the body hue that clears 4.5:1 on white, for text and chips. */
  ink: string
  /** Pale step for chip and badge backgrounds. */
  wash: string
  grid: readonly string[]
}

export const INK = "#131316"

export const CAST: Record<CritterId, Critter> = {
  brain: {
    id: "brain",
    name: "orgbrain",
    job: "reads everything, answers with sources, remembers what you approve.",
    body: "#FF6B57",
    tint: "#FFB3A6",
    ink: "#C23A27",
    wash: "#FFEDEA",
    grid: [
      "..xxx..xxx..",
      ".xtttxxtttx.",
      "xxxxtxxtxxxx",
      "xttxxxxxxttx",
      "xxxxxxxxxxxx",
      "xxeexxxxeexx",
      "xxeexxxxeexx",
      ".xxxxmmxxxx.",
      "..xxxxxxxx..",
      "...xx..xx...",
    ],
  },
  chat: {
    id: "chat",
    name: "chat",
    job: "slack threads. knows who said what in which channel.",
    body: "#286EF9",
    tint: "#9CC0FF",
    ink: "#1F5CD6",
    wash: "#E8F0FF",
    grid: [
      "..xxxxxxxx..",
      ".xxxxxxxxxx.",
      "xxxxxxxxxxxx",
      "xxeexxxxeexx",
      "xxeexxxxeexx",
      "xxxxxxxxxxxx",
      ".xxxxxxxxxx.",
      "..xxxxxxxx..",
      "..xxx.......",
      "..xx........",
    ],
  },
  mail: {
    id: "mail",
    name: "mail",
    job: "email with customers, partners and vendors.",
    body: "#FB9A1A",
    tint: "#FFD596",
    ink: "#A35C00",
    wash: "#FFF1DE",
    grid: [
      "xxxxxxxxxxxx",
      "xttxxxxxxttx",
      "xxxttxxttxxx",
      "xxxxxttxxxxx",
      "xxxxxxxxxxxx",
      "xxeexxxxeexx",
      "xxeexxxxeexx",
      "xxxxxxxxxxxx",
    ],
  },
  tickets: {
    id: "tickets",
    name: "tickets",
    job: "linear and jira. bugs, incidents, who fixed what.",
    body: "#10A760",
    tint: "#86DDB0",
    ink: "#0B7A45",
    wash: "#E3F6EC",
    grid: [
      "xxxxxxxxxtxx",
      "xxxxxxxxxxxx",
      "xxxxxxxxxtxx",
      ".xeexxeexxx.",
      ".xeexxeextx.",
      "xxxxxxxxxxxx",
      "xxxxxxxxxtxx",
      "xxxxxxxxxxxx",
    ],
  },
  meetings: {
    id: "meetings",
    name: "meetings",
    job: "fireflies transcripts. what got decided out loud.",
    body: "#894EF0",
    tint: "#C9AEFA",
    ink: "#6A2FD6",
    wash: "#F1EAFF",
    grid: [
      "...xxxxxx...",
      "..xxxxxxxx..",
      "..xeexxeex..",
      "..xeexxeex..",
      "..xxxxxxxx..",
      "x..xxxxxx..x",
      "xx........xx",
      ".xxx....xxx.",
      "...xxxxxx...",
      ".....xx.....",
      "...xxxxxx...",
    ],
  },
  docs: {
    id: "docs",
    name: "docs",
    job: "drive and confluence. plans, runbooks, policies.",
    body: "#E5B315",
    tint: "#FFF0B8",
    ink: "#8A6A00",
    wash: "#FFF7D6",
    grid: [
      "xxxxxxx...",
      "xxxxxxxt..",
      "xxxxxxxtt.",
      "xxxxxxxxxx",
      "xxeexxeexx",
      "xxeexxeexx",
      "xxxxxxxxxx",
      "xttttttttx",
      "xxxxxxxxxx",
      "xttttttxxx",
      "xxxxxxxxxx",
    ],
  },
  crm: {
    id: "crm",
    name: "crm",
    job: "hubspot. customers, prospects, deal notes.",
    body: "#F12B93",
    tint: "#FFA8D4",
    ink: "#C4126F",
    wash: "#FFE8F3",
    grid: [
      "....xxxx....",
      "...x....x...",
      "xxxxxxxxxxxx",
      "xxxxxxxxxxxx",
      "xxeexxxxeexx",
      "xxeexxxxeexx",
      "xxxxxttxxxxx",
      "xxxxxxxxxxxx",
      "xxxxxxxxxxxx",
    ],
  },
  code: {
    id: "code",
    name: "code",
    job: "github. pull requests and what changed.",
    body: "#1CB7D8",
    tint: "#A4E7F5",
    ink: "#0C7690",
    wash: "#E2F7FB",
    grid: [
      "xxxxxxxxxxxx",
      "xtxtxtxxxxxx",
      "xxxxxxxxxxxx",
      "xxeexxxxeexx",
      "xxeexxxxeexx",
      "xxxxxxxxxxxx",
      "xtxxxxxxxxxx",
      "xxtxxxxxxxxx",
      "xtxtttxxxxxx",
      "xxxxxxxxxxxx",
    ],
  },
  memory: {
    id: "memory",
    name: "memory",
    job: "sticky notes the team approved. it only keeps what someone said yes to.",
    body: "#7AC70F",
    tint: "#D2F29F",
    ink: "#4A7A06",
    wash: "#EFF9DF",
    grid: [
      "xxxxxxxxxx",
      "xxxxxxxxxx",
      "xxxxxxxxxx",
      "xxeexxeexx",
      "xxeexxeexx",
      "xxxxxxxxxx",
      "xxxxxxxxxx",
      "xxxxxxxtt.",
      "xxxxxxxt..",
      "xxxxxxx...",
    ],
  },
  files: {
    id: "files",
    name: "files",
    job: "folders and uploads. anything that isn't from an app.",
    body: "#9A9AA3",
    tint: "#D4D4D9",
    ink: "#5F5F68",
    wash: "#F0F0F2",
    grid: [
      ".xxxx.......",
      "xxxxxxxxxxxx",
      "xttttttttttx",
      "xxxxxxxxxxxx",
      "xxeexxxxeexx",
      "xxeexxxxeexx",
      "xxxxxxxxxxxx",
      "xxxxxxxxxxxx",
    ],
  },
}

/** Corpus source ids and connector kinds mapped to their critter. Unknown sources fall back to files. */
const SOURCE_TO_CRITTER: Record<string, CritterId> = {
  slack: "chat",
  gmail: "mail",
  linear: "tickets",
  jira: "tickets",
  fireflies: "meetings",
  google_drive: "docs",
  confluence: "docs",
  hubspot: "crm",
  github: "code",
  memory: "memory",
  files: "files",
  folder: "files",
  uploads: "files",
}

export function critterFor(source: string): Critter {
  return CAST[SOURCE_TO_CRITTER[source] ?? "files"]
}

export type Eyes = "open" | "closed" | "up"

export type Cell = { x: number; y: number; fill: string }

/**
 * Flatten a grid to cells. "closed" keeps only the bottom row of each eye block (asleep, idle);
 * "up" moves each eye block one row up (thinking).
 */
export function cells(c: Critter, eyes: Eyes = "open"): Cell[] {
  const g = c.grid
  const isEye = (x: number, y: number) => g[y]?.[x] === "e"
  const out: Cell[] = []
  g.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === ".") return
      let fill = ch === "t" ? c.tint : ch === "e" || ch === "m" ? INK : c.body
      if (ch === "e" && eyes === "closed" && isEye(x, y + 1)) fill = c.body
      if (eyes === "up") {
        if (ch === "e" && !isEye(x, y - 1)) fill = c.body
        if (ch !== "e" && isEye(x, y + 1) && !isEye(x, y)) fill = INK
      }
      out.push({ x, y, fill })
    }),
  )
  return out
}

export function size(c: Critter): { w: number; h: number } {
  return { w: Math.max(...c.grid.map((r) => r.length)), h: c.grid.length }
}

/** A standalone SVG string, for favicons and anything outside React. */
export function toSvg(c: Critter, opts: { eyes?: Eyes; pad?: number; bg?: string; radius?: number } = {}): string {
  const { w, h } = size(c)
  const pad = opts.pad ?? 0
  const side = Math.max(w, h) + pad * 2
  const ox = (side - w) / 2
  const oy = (side - h) / 2
  const bg = opts.bg ? `<rect width="${side}" height="${side}" rx="${opts.radius ?? 0}" fill="${opts.bg}"/>` : ""
  const rects = cells(c, opts.eyes)
    .map((p) => `<rect x="${p.x + ox}" y="${p.y + oy}" width="1" height="1" fill="${p.fill}"/>`)
    .join("")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">${bg}${rects}</svg>`
}
