"use client"

import { Bookmark, RotateCw } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Mark } from "@web/components/ob/bits"

import { useBrain } from "~/components/use-brain"
import { APP_IDS } from "~/lib/colors"

type Decision = "pending" | "approved" | "rejected"
const REPLY: Record<Decision, string> = {
  pending: "I couldn’t find where they go. There’s no approved note about it.",
  approved: "To #sre-pager. That’s a team note from Dev Patel, approved by you.",
  rejected: "I couldn’t find where they go. Nothing in the record says.",
}
const WITHOUT_MEMORY = APP_IDS.filter((app) => app !== "memory")

/** The yellow part of the brain stays grey until the reader approves the note. */
export function Memory() {
  const [canvas, brain] = useBrain(() => ({ size: (w) => Math.min(520, w * 0.84), at: () => [0.5, 0.46], yaw: -1.9, pitch: 0.1, sway: 0.16, floor: 0.07 }))
  const [decision, setDecision] = useState<Decision>("pending")
  const footer = useRef<HTMLElement>(null)

  useEffect(() => {
    brain.light(decision === "approved" ? ["memory"] : WITHOUT_MEMORY)
    if (decision !== "approved") return
    brain.pulse("memory")
    const again = setTimeout(() => brain.pulse("memory"), 900)
    return () => clearTimeout(again)
  }, [brain, decision])

  function decide(next: Decision) {
    setDecision(next)
    // The pressed button goes away, so hand focus to the one that replaces it.
    requestAnimationFrame(() => footer.current?.querySelector("button")?.focus({ preventScroll: true }))
  }

  return (
    <>
      <canvas ref={canvas} aria-hidden />
      <div>
        <h2>It learns when you say yes</h2>
        <p className="sub">
          Tell it something and it writes a note. The note stays out of the brain until an admin approves it. Go ahead, you’re the admin.
        </p>
        <div className="talk">
          <p className="bub">Remember that perf-canary alerts now go to #sre-pager.</p>
          <div className="note">
            <div className="who">
              <Bookmark className="i" aria-hidden />
              From Dev Patel in a chat
            </div>
            <p className="txt">perf-canary alerts go to #sre-pager.</p>
            <footer ref={footer}>
              {decision === "pending" ? (
                <>
                  <button type="button" className="btn pri" onClick={() => decide("approved")}>Approve</button>
                  <button type="button" className="btn sec" onClick={() => decide("rejected")}>Reject</button>
                </>
              ) : (
                <>
                  <span className={decision === "approved" ? "grow ok" : "grow muted"}>{decision === "approved" ? "Approved by you" : "Rejected by you"}</span>
                  <button type="button" className="btn sec" onClick={() => decide("pending")}>
                    <RotateCw className="i" aria-hidden />
                    Start over
                  </button>
                </>
              )}
            </footer>
          </div>
          <p className="bub">Where do perf-canary alerts go?</p>
          <p className="rep">
            <Mark />
            <span role="status">{REPLY[decision]}</span>
          </p>
        </div>
      </div>
    </>
  )
}
