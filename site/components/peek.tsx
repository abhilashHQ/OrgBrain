"use client"

import { useBrain } from "~/components/use-brain"

const width = (w: number) => Math.min(1000, w * 1.05)

export function Peek() {
  const [canvas] = useBrain(() => ({ size: width, at: (w, h) => [0.5, (width(w) * 0.5) / h], yaw: -0.9, pitch: 0.5, sway: 0.4 }))
  return <canvas ref={canvas} aria-hidden />
}
