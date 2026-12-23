"use client"

import Link from "next/link"
import { useState } from "react"

import { relativeTime } from "@/lib/format"
import type { Memory } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

export type Decide = (m: Memory, action: "approve" | "reject" | "forget") => void

/** Who the note came from, where, and who signed off. */
function Meta({ m, admin }: { m: Memory; admin: boolean }) {
  const when = (iso: string | null) => (iso ? ` ${relativeTime(iso)}` : "")
  return (
    <p className="mm">
      From {m.proposed_by_name ?? "someone"}{" "}
      {m.conversation_id ? <Link href={`/c/${m.conversation_id}`} className="lk">in a chat</Link> : "on this page"}
      {m.status === "pending" ? (
        <>
          {when(m.created_at)}
          {admin ? null : ", waiting for an admin"}
        </>
      ) : `, ${m.status} by ${m.decided_by_name ?? "an admin"}${when(m.decided_at)}`}
    </p>
  )
}

export function MemoryCard({ memory, admin, error, onDecide }: {
  memory: Memory
  admin: boolean
  error?: string
  onDecide: Decide
}) {
  const [confirming, setConfirming] = useState(false)
  const gone = memory.status === "rejected" || memory.status === "forgotten"
  return (
    <li className="mem" data-memory={memory.id} data-status={memory.status}>
      <div className="grow">
        <p className={cn("mt", gone && "gone")}>{memory.text}</p>
        <Meta m={memory} admin={admin} />
        {confirming ? (
          <div className="ask" role="group" aria-label="Forget this note">
            <p>Forget this? I’ll stop using it and drop it from the index.</p>
            <button type="button" className="btn sec" autoFocus onClick={() => setConfirming(false)}>Keep</button>
            <button type="button" className="btn bad" onClick={() => {
              setConfirming(false)
              onDecide(memory, "forget")
            }}>
              Forget
            </button>
          </div>
        ) : null}
        {error ? <p className="er mt-1" role="alert">{error}</p> : null}
      </div>
      {admin && memory.status === "pending" ? (
        <div className="mb">
          <button type="button" className="btn pri" onClick={() => onDecide(memory, "approve")}>Approve</button>
          <button type="button" className="btn sec" onClick={() => onDecide(memory, "reject")}>Reject</button>
        </div>
      ) : admin && memory.status === "approved" && !confirming ? (
        <div className="mb">
          <button type="button" className="btn sec" onClick={() => setConfirming(true)}>Forget</button>
        </div>
      ) : null}
    </li>
  )
}
