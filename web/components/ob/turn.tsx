"use client"

import { RotateCw } from "lucide-react"
import { useEffect, useState } from "react"

import { Answer, type OpenDoc } from "@/components/ob/answer"
import { Steps } from "@/components/ob/steps"
import { Avatar } from "@/components/cast/cast"
import { useMe } from "@/lib/identity"
import { orgbrain, OrgbrainError, type Memory } from "@/lib/orgbrain"
import type { TurnState } from "@/lib/turn"

export function memoriesChanged() {
  window.dispatchEvent(new Event("orgbrain:memories"))
}

function MemoryProposal({ id }: { id: number }) {
  const { role } = useMe()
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
      setError(e instanceof OrgbrainError && e.status === 403 ? "you need to be an admin for that" : "that didn't go through, try again")
    } finally {
      setBusy(false)
    }
  }

  if (!memory) return null
  const pending = memory.status === "pending"
  return (
    <div className="ob-panel ob-lift flex flex-col gap-3 p-5" data-role="memory-proposal" data-status={memory.status}>
      <div className="flex items-center gap-2.5">
        <Avatar
          id="brain"
          status={pending ? "waiting" : undefined}
          eyes={memory.status === "rejected" ? "closed" : undefined}
          size={32}
        />
        <p className="font-medium">{pending ? "remember this for the team?" : "i proposed a memory"}</p>
      </div>
      <p className="text-[16px] leading-relaxed">{memory.text}</p>
      {!pending ? (
        <p className="ob-mono text-ob-muted">
          {memory.status}
          {memory.decided_by_name ? ` by ${memory.decided_by_name}` : ""}
        </p>
      ) : role === "admin" ? (
        <div className="grid gap-2" role="group" aria-label="decide">
          <Choice k="A" disabled={busy} onClick={() => decide("approve")} text="approve, remember it" />
          <Choice k="B" disabled={busy} onClick={() => decide("reject")} text="reject, leave it out" />
        </div>
      ) : (
        <p className="ob-mono text-ob-pending-ink">waiting for an admin to approve</p>
      )}
      {error ? <p className="text-[13px] text-ob-error-ink">{error}</p> : null}
    </div>
  )
}

/** One answer row in a choice card: a letter key badge and the answer, A/B style. */
function Choice({
  k,
  text,
  disabled,
  onClick,
}: {
  k: string
  text: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex items-center gap-3 rounded-[14px] bg-ob-bg px-3.5 py-2.5 text-left text-[15px] hover:outline-1 hover:outline-ob-ink disabled:opacity-50"
    >
      <span className="ob-mono inline-grid size-[22px] shrink-0 place-items-center rounded-[7px] bg-ob-ink text-white">{k}</span>
      {text}
    </button>
  )
}

const FAILURES: Partial<Record<TurnState["status"], string>> = {
  dropped: "lost the connection before the answer",
  aborted: "stopped",
}

export function Turn({
  turn,
  onOpen,
  onRetry,
  onRerun,
}: {
  turn: TurnState
  onOpen: OpenDoc
  onRetry?: () => void
  onRerun?: () => void
}) {
  const running = turn.status === "running"
  const failure = turn.status === "error" ? turn.error || "something went wrong" : FAILURES[turn.status]
  const memoryIds = [...new Set(turn.steps.flatMap((s) => (s.memoryId ? [s.memoryId] : [])))]

  return (
    <section className="flex flex-col gap-4" data-role="turn">
      <div className="flex justify-end">
        <p className="max-w-[85%] rounded-[18px] bg-ob-side px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap" data-role="question">
          {turn.question}
        </p>
      </div>
      {running && turn.ahead !== undefined ? (
        <p className="text-[14px] text-ob-muted" role="status">waiting, {turn.ahead} ahead</p>
      ) : (
        <Steps steps={turn.steps} running={running} thinking={running && !turn.draft} seconds={turn.seconds} />
      )}
      {turn.answer ? (
        <Answer
          text={turn.answer.text}
          citations={turn.answer.citations}
          unknownRefs={turn.answer.unknown_refs}
          onOpen={onOpen}
        />
      ) : running && turn.draft ? (
        <p className="text-[15px] leading-[1.7] text-ob-muted">{turn.draft}</p>
      ) : null}
      {memoryIds.map((id) => (
        <MemoryProposal key={id} id={id} />
      ))}
      {turn.status === "done" && turn.answer && !turn.steps.length && (turn.seconds !== undefined || turn.fromCache) ? (
        <div className="ob-mono flex items-center gap-2 text-ob-muted">
          {turn.seconds !== undefined ? <span>{turn.seconds < 1 ? "under a second" : `${Math.round(turn.seconds)}s`}</span> : null}
          {turn.fromCache ? (
            <>
              <span className="ob-pill bg-ob-panel px-2 leading-5 text-ob-ink-2">from cache</span>
              {onRerun ? (
                <button type="button" onClick={onRerun} className="flex items-center gap-1 underline-offset-2 hover:text-ob-ink hover:underline">
                  <RotateCw className="size-3" aria-hidden />
                  re-run
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      {failure ? (
        <div className="flex items-center gap-3 text-[14px]" role={turn.status === "aborted" ? undefined : "alert"}>
          <span className={turn.status === "error" ? "text-ob-error-ink" : "text-ob-muted"}>{failure}</span>
          {onRetry && turn.status !== "aborted" ? (
            <button type="button" onClick={onRetry} className="ob-pill bg-ob-panel px-3 text-[13px] leading-7 hover:bg-ob-line">
              retry
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
