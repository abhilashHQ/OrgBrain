"use client"

import { useBrain } from "~/components/use-brain"

export function Peek() {
  const [canvas] = useBrain(() => ({ size: (w) => Math.min(440, w * 0.8), yaw: 0, sway: 0.4 }))
  return <canvas ref={canvas} aria-hidden />
}
