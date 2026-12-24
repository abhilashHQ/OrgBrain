"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { cn } from "@web/lib/utils"

import { AppLogo } from "~/components/app-logo"
import { COLOR } from "~/lib/colors"
import { DEMO_DOCS } from "~/lib/demo"
import { smooth, tween } from "~/lib/motion"
import { along, bundle, context2d } from "~/lib/lines"

const OLD = { title: DEMO_DOCS.ttl24.title, date: "Feb 8, 2025", text: "Handshake tokens are single-use and TTL-limited (default 180s)." }
const NEW = { title: DEMO_DOCS.ttl25.title, date: "Nov 3, 2025", text: "Handshake tokens now default to TTL 120 seconds (was 180s) due to replay-risk hardening." }

/** The same question asked before and after a runbook was replaced. The lines run to the one that holds. */
export function Versions() {
  const root = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(true)
  /** 0 when the lines end at the older runbook, 1 at the newer one. */
  const at = useRef(1)

  const draw = useCallback(() => {
    const canvas = root.current?.querySelector("canvas")
    if (!canvas) return
    const g = context2d(canvas)
    const origin = canvas.getBoundingClientRect()
    const answer = root.current!.querySelector(".ver-a")!.getBoundingClientRect()
    const docs = [...root.current!.querySelectorAll(".dc")].map((el) => el.getBoundingClientRect())
    if (window.innerWidth <= 960) {
      const x = answer.left - origin.left + 40
      const top = Math.min(docs[0].top, docs[1].top)
      bundle(g, along(`M${x} ${answer.bottom - origin.top - 6}V${top - origin.top + 6}`), 14, COLOR.confluence)
      return
    }
    const [older, newer] = docs.map((r) => r.top + r.height / 2 - origin.top)
    const x1 = answer.right - origin.left - 24
    const y1 = answer.top + answer.height / 2 - origin.top
    const x2 = docs[0].left - origin.left + 24
    const y2 = older + (newer - older) * at.current
    const bend = (x2 - x1) * 0.55
    bundle(g, along(`M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`), 18, COLOR.confluence)
  }, [])

  useEffect(() => {
    const resize = new ResizeObserver(draw)
    resize.observe(root.current!)
    return () => resize.disconnect()
  }, [draw])

  useEffect(() => {
    const from = at.current
    const to = now ? 1 : 0
    return tween(520, (k) => {
      at.current = from + (to - from) * smooth(k)
      draw()
    })
  }, [now, draw])

  return (
    <>
      <div className="seg" role="group" aria-label="When you ask">
        <button type="button" aria-pressed={!now} onClick={() => setNow(false)}>Asked in March 2025</button>
        <button type="button" aria-pressed={now} onClick={() => setNow(true)}>Asked today</button>
      </div>
      <div className="ver" ref={root} data-new={now || undefined}>
        <canvas aria-hidden />
        <div className="ver-a" aria-live="polite">
          <p className="q">What’s the default TTL for the handoff token?</p>
          <div className="big num">{now ? "120 seconds" : "180 seconds"}</div>
          <p>
            {now ? "The 2025 runbook lowered it. The older one still says 180, so it shows up as history."
              : "The on-call runbook is the only version in the record, and it says 180."}
          </p>
        </div>
        <div className="docs">
          {[OLD, NEW].map((doc) => {
            const unwritten = doc === NEW && !now
            return (
              <article key={doc.title} className={cn("dc", unwritten && "none")}>
                <header>
                  <AppLogo app="confluence" />
                  <span className="t">{doc.title}</span>
                </header>
                <blockquote aria-hidden={unwritten || undefined}>{doc.text}</blockquote>
                <footer>
                  <span>{doc.date}</span>
                  <b>{unwritten ? "Not written yet" : doc === OLD && now ? "Replaced" : "Holds"}</b>
                </footer>
              </article>
            )
          })}
        </div>
      </div>
    </>
  )
}
