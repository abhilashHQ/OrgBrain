export type Point = [x: number, y: number]

/** Draws fine lines side by side along a path, from one point index to another. `width` covers all of them. */
export function bundle(g: CanvasRenderingContext2D, points: Point[], width: number, color: string, from = 0, to = points.length - 1) {
  if (to <= from) return
  const lines = Math.max(2, Math.round(width / 4))
  g.strokeStyle = color
  g.lineWidth = 1.6
  g.lineJoin = "round"
  g.beginPath()
  for (let line = 0; line < lines; line++) {
    const off = (line / (lines - 1) - 0.5) * (width - 1.6)
    for (let i = from; i <= to; i++) {
      const [ax, ay] = points[Math.max(0, i - 1)]
      const [bx, by] = points[Math.min(points.length - 1, i + 1)]
      const length = Math.hypot(bx - ax, by - ay) || 1
      const x = points[i][0] - ((by - ay) / length) * off
      const y = points[i][1] + ((bx - ax) / length) * off
      if (i === from) g.moveTo(x, y)
      else g.lineTo(x, y)
    }
  }
  g.stroke()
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
