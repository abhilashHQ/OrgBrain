"use client"

import { Bookmark, Clock, RotateCw } from "lucide-react"
import { useEffect, useState } from "react"

import { Answer, type OpenDoc } from "@/components/ob/answer"
import { Fail } from "@/components/ob/bits"
import { Steps } from "@/components/ob/steps"
import { sentence } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, OrgbrainError, type Memory } from "@/lib/orgbrain"
import type { TurnState } from "@/lib/turn"

export function memoriesChanged() {
  window.dispatchEvent(new Event("orgbrain:memories"))
}

function Note({ id }: { id: number }) {
  const { role, workspace } = useMe()
  const [memory, setMemory] = useState<Memory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    orgbrain
      .memories()
      .then((rows) => live && setMemory(rows.find((m) => m.id === id) ?? null))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [id])

  const decide = async (action: "approve" | "reject") => {
    setBusy(true)
    setError(null)
    try {
      setMemory(await orgbrain.decide(id, action))
      memoriesChanged()
    } catch (e) {
      setError(e instanceof OrgbrainError && e.status === 403 ? "You need to be an admin for that." : "That didn’t go through. Try again.")
    } finally {
      setBusy(false)
    }
  }

  if (!memory) return null
  const pending = memory.status === "pending"
  return (
    <div className="note" data-role="memory-proposal" data-status={memory.status}>
      <div className="who">
        <Bookmark className="i" aria-hidden />
        <span>{pending ? "Remember this for the team?" : "Team note"}</span>
      </div>
      <p className="txt px-4">{memory.text}</p>
      <footer>
        {memory.status === "approved" ? <span className="ok">Approved. Everyone in {workspace.name} can find it now.</span>
          : !pending ? <span className="muted">{memory.status === "rejected" ? "Rejected. I won’t use it." : "Forgotten. I stopped using it."}</span>
          : role === "admin" ? (
            <>
              <button type="button" className="btn pri" disabled={busy} onClick={() => decide("approve")}>Approve</button>
              <button type="button" className="btn sec" disabled={busy} onClick={() => decide("reject")}>Reject</button>
            </>
          ) : <span className="muted">Waiting for an admin to approve it.</span>}
        {error ? <span className="er" role="alert">{error}</span> : null}
      </footer>
    </div>
  )
}

export function Turn({ turn, first, openDocId, onOpen, onRetry, onRerun }: {
  turn: TurnState
  /** The chat's first question is the page heading. Later ones are bubbles. */
  first: boolean
  openDocId?: string
  onOpen: OpenDoc
  onRetry: () => void
  onRerun?: () => void
}) {
  const running = turn.status === "running"
  const notes = [...new Set(turn.steps.flatMap((s) => (s.memoryId ? [s.memoryId] : [])))]

  return (
    <section data-role="turn">
      {first ? <h1 data-role="question">{turn.question}</h1> : <h2 className="bub" data-role="question">{turn.question}</h2>}
      {running && turn.ahead !== undefined ? (
        <p className="st" role="status">
          <Clock className="i" aria-hidden />
          Waiting, {turn.ahead} {turn.ahead === 1 ? "question" : "questions"} ahead of yours
        </p>
      ) : (
        <Steps steps={turn.steps} running={running} thinking={running && !turn.draft} seconds={turn.seconds} />
      )}
      {turn.answer ? (
        <Answer text={turn.answer.text} citations={turn.answer.citations} unknownRefs={turn.answer.unknown_refs}
          openDocId={openDocId} onOpen={onOpen} />
      ) : running && turn.draft ? <p className="draft mt-4">{turn.draft}</p> : null}
      {notes.map((id) => (
        <Note key={id} id={id} />
      ))}
      {turn.status === "done" && turn.fromCache ? (
        <p className="meta">
          Saved answer from an earlier ask.
          {onRerun ? (
            <button type="button" className="lk flex items-center gap-1" onClick={onRerun}>
              <RotateCw className="i" aria-hidden />
              Ask again
            </button>
          ) : null}
        </p>
      ) : null}
      {turn.status === "error" ? <Fail title="I couldn’t answer that" onAction={onRetry}>{sentence(turn.error || "something went wrong.")}</Fail> : null}
      {turn.status === "dropped" ? (
        <Fail title="Lost the connection before the answer" onAction={onRetry}>The server stopped responding partway through.</Fail>
      ) : null}
      {turn.status === "aborted" ? (
        <Fail quiet title="You stopped this answer" action="Ask again" onAction={onRetry}>Nothing was saved from it.</Fail>
      ) : null}
    </section>
  )
}
