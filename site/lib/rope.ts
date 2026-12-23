export type Point = [x: number, y: number]

/** Draws a braided cord through points spaced `spacing` px apart, from one point index to another. */
export function rope(g: CanvasRenderingContext2D, points: Point[], width: number, color: string, from = 0, to = points.length - 1, spacing = 2) {
  if (to <= from) return
  const line = () => {
    g.beginPath()
    g.moveTo(...points[from])
    for (let i = from + 1; i <= to; i++) g.lineTo(...points[i])
  }
  g.lineCap = g.lineJoin = "round"
  line()
  g.strokeStyle = color
  g.lineWidth = width
  g.stroke()

  g.lineWidth = 1.2
  g.strokeStyle = "rgba(8,10,20,.3)"
  g.beginPath()
  const gap = Math.max(1, Math.round((width * 0.36) / spacing))
  const half = width * 0.46
  const lean = width * 0.26
  for (let i = from + gap; i < to - 1; i += gap) {
    const [x, y] = points[i]
    const [nextX, nextY] = points[i + 1]
    const length = Math.hypot(nextX - x, nextY - y) || 1
    const tx = (nextX - x) / length
    const ty = (nextY - y) / length
    g.moveTo(x - ty * half - tx * lean, y + tx * half - ty * lean)
    g.lineTo(x + tx * lean * 0.5, y + ty * lean * 0.5)
    g.lineTo(x + ty * half - tx * lean, y - tx * half - ty * lean)
  }
  g.stroke()

  g.save()
  g.translate(0, -width * 0.2)
  g.strokeStyle = "rgba(255,255,255,.13)"
  g.lineWidth = width * 0.4
  line()
  g.stroke()
  g.restore()
}

/** Sizes the canvas to its box and returns a context that draws in CSS pixels. */
export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ratio = Math.min(devicePixelRatio || 1, 2)
  canvas.width = canvas.clientWidth * ratio
  canvas.height = canvas.clientHeight * ratio
  const g = canvas.getContext("2d")!
  g.scale(ratio, ratio)
  return g
}

/** Points every `spacing` px along a short SVG path. The browser walks the path again for every point. */
export function along(d: string, spacing = 2): Point[] {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
  path.setAttribute("d", d)
  const count = Math.ceil(path.getTotalLength() / spacing)
  return Array.from({ length: count + 1 }, (_, i) => {
    const { x, y } = path.getPointAtLength(i * spacing)
    return [x, y]
  })
}

/** Points about `spacing` px apart along one line that winds left and right down a box, `rows` rows deep. */
export function winding(width: number, height: number, rows: number, spacing = 2): Point[] {
  const pitch = height / rows
  const r = pitch / 2
  const points: Point[] = []
  let x = r
  for (let row = 0; row < rows; row++) {
    const y = r + row * pitch
    const way = row % 2 ? -1 : 1
    const end = way > 0 ? width - pitch : pitch
    const steps = Math.max(1, Math.round(Math.abs(end - x) / spacing))
    for (let i = 0; i < steps; i++) points.push([x + ((end - x) * i) / steps, y])
    x = end
    if (row === rows - 1) points.push([x, y])
    else {
      const turns = Math.max(1, Math.round((Math.PI * r) / spacing))
      for (let i = 0; i < turns; i++) {
        const angle = (Math.PI * i) / turns
        points.push([x + way * r * Math.sin(angle), y + r - r * Math.cos(angle)])
      }
    }
  }
  return points
}
