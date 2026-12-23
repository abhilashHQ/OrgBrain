"use client"

import { useState } from "react"

export function SlackApprove() {
  const [said, setSaid] = useState("")
  return (
    <p className="door-s" role="status">
      {said ? <span className="muted">{said} by you</span> : (
        <>
          <button type="button" className="btn pri" onClick={() => setSaid("Approved")}>Approve</button>
          <button type="button" className="btn sec" onClick={() => setSaid("Rejected")}>Reject</button>
        </>
      )}
    </p>
  )
}
