import { expect, it } from "vitest"

import { winding } from "../lib/lines"

it("winds through the box in even steps", () => {
  const points = winding(1200, 384, 12)
  const steps = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]))
  expect(Math.min(...steps)).toBeGreaterThan(1.8)
  expect(Math.max(...steps)).toBeLessThan(2.2)
  for (const [x, y] of points) {
    expect(x).toBeGreaterThanOrEqual(16)
    expect(x).toBeLessThanOrEqual(1184)
    expect(y).toBeGreaterThanOrEqual(16)
    expect(y).toBeLessThanOrEqual(368)
  }
  expect(points.at(-1)).toEqual([32, 368])
})
