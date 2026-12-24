"use client"

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react"

import { sourceName } from "@web/lib/sources"

import { COLOR } from "~/lib/colors"
import { CORPUS, TOTAL, type CorpusApp } from "~/lib/demo"
import { calm, smooth, tween } from "~/lib/motion"
import { bundle, context2d, winding, type Point } from "~/lib/lines"

const ROWS = 12

/** Every document of the demo company on one winding path, each app's stretch as long as its share. */
export function Field() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const points = useRef<Point[]>([])
  const grown = useRef(0)
  const [hot, setHot] = useState<CorpusApp | null>(null)

  const draw = useCallback(() => {
    const el = canvas.current
    if (!el || !points.current.length) return
    const g = context2d(el)
    const last = points.current.length - 1
    let end = 0
    const stretches = CORPUS.map(([app, n]) => [app, end, (end += (n / TOTAL) * last)] as const)
    for (const [app, from, to] of stretches.reverse()) {
      g.globalAlpha = hot && hot !== app ? 0.16 : 1
      bundle(g, points.current, (el.clientHeight / ROWS) * 0.84, COLOR[app], Math.round(from), Math.min(Math.round(to), Math.round(grown.current * last)))
    }
  }, [hot])

  useEffect(() => {
    const el = canvas.current!
    const lay = () => {
      points.current = winding(el.clientWidth, el.clientHeight, ROWS)
      draw()
    }
    const resize = new ResizeObserver(lay)
    resize.observe(el)
    return () => resize.disconnect()
  }, [draw])

  const drawLatest = useRef(draw)
  useEffect(() => {
    drawLatest.current = draw
  }, [draw])
  useEffect(() => {
    if (calm()) grown.current = 1
    let stop = () => {}
    const arrive = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      arrive.disconnect()
      stop = tween(2600, (k) => {
        grown.current = smooth(k)
        drawLatest.current()
      })
    }, { threshold: 0.3 })
    arrive.observe(canvas.current!)
    return () => {
      arrive.disconnect()
      stop()
    }
  }, [])

  function point(e: PointerEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - box.left
    const y = e.clientY - box.top
    let nearest = 0
    let best = Infinity
    for (let i = 0; i < points.current.length; i += 6) {
      const distance = (points.current[i][0] - x) ** 2 + (points.current[i][1] - y) ** 2
      if (distance < best) [nearest, best] = [i, distance]
    }
    let sum = 0
    setHot(CORPUS.find(([, n]) => nearest / points.current.length <= (sum += n) / TOTAL)?.[0] ?? null)
  }

  return (
    <>
      <canvas ref={canvas} className="field" role="img" aria-label="One winding path split by app, to scale"
        onPointerMove={point} onPointerLeave={() => setHot(null)} />
      <div className="leg">
        {CORPUS.map(([app, n]) => (
          <button key={app} type="button" aria-pressed={hot === app} style={{ "--c": COLOR[app] } as CSSProperties}
            onPointerEnter={(e) => e.pointerType === "mouse" && setHot(app)} onPointerLeave={(e) => e.pointerType === "mouse" && setHot(null)}
            onClick={() => setHot(app)} onFocus={() => setHot(app)} onBlur={() => setHot(null)}>
            <i className="lines" />
            <b className="num">{n.toLocaleString("en-US")}</b>
            <small>{sourceName(app)}</small>
          </button>
        ))}
      </div>
    </>
  )
}
