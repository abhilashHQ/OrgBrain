"use client"

import { useCallback, useEffect, useState, type FormEvent } from "react"

import { PageHead, Screen, ServerDown, Skeleton } from "@/components/ob/bits"
import { MemoryCard, type Decide } from "@/components/ob/memory-card"
import { memoriesChanged } from "@/components/ob/turn"
import { errorText } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, OrgbrainError, type Memory } from "@/lib/orgbrain"

const TABS = [
  { id: "waiting", label: "Waiting", statuses: ["pending"] },
  { id: "remembered", label: "Remembered", statuses: ["approved"] },
  { id: "history", label: "History", statuses: ["rejected", "forgotten"] },
] as const

type TabId = (typeof TABS)[number]["id"]

const NEXT = { approve: "approved", reject: "rejected", forget: "forgotten" } as const

const EMPTY: Record<TabId, [title: string, body: string]> = {
  waiting: ["Nothing waiting", "Teach me something above, or I’ll propose notes from chats."],
  remembered: ["No notes yet", "Approve one from Waiting and I’ll start using it."],
  history: ["No history yet", "Rejected and forgotten notes end up here."],
}

export default function MemoryPage() {
  const { user, role } = useMe()
  const [memories, setMemories] = useState<Memory[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [tab, setTab] = useState<TabId>("waiting")
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [draft, setDraft] = useState("")
  const [proposing, setProposing] = useState(false)
  const [proposeError, setProposeError] = useState<string | null>(null)
  const admin = role === "admin"

  const load = useCallback(
    () =>
      orgbrain
        .memories()
        .then((rows) => (setMemories(rows), setLoadError(false)))
        .catch(() => setLoadError(true)),
    [],
  )
  useEffect(() => {
    void load()
  }, [load])

  const decide: Decide = async (m, action) => {
    const moved: Memory = {
      ...m,
      status: NEXT[action],
      decided_by: user.id,
      decided_by_name: user.name,
      decided_at: new Date().toISOString(),
    }
    setErrors((es) => {
      const rest = { ...es }
      delete rest[m.id]
      return rest
    })
    setMemories((ms) => ms && ms.map((x) => (x.id === m.id ? moved : x)))
    try {
      const saved = await orgbrain.decide(m.id, action)
      setMemories((ms) => ms && ms.map((x) => (x.id === m.id ? saved : x)))
      memoriesChanged()
    } catch (e) {
      setMemories((ms) => ms && ms.map((x) => (x.id === m.id ? m : x)))
      const msg = e instanceof OrgbrainError && e.status === 403 ? "You need to be an admin for that." : "That didn’t go through. Try again."
      setErrors((es) => ({ ...es, [m.id]: msg }))
    }
  }

  const propose = async (event: FormEvent) => {
    event.preventDefault()
    if (!draft.trim()) return
    setProposing(true)
    setProposeError(null)
    try {
      await orgbrain.propose(draft)
      setDraft("")
      setTab("waiting")
      await load()
      memoriesChanged()
    } catch (e) {
      setProposeError(errorText(e, "That didn’t go through. Try again."))
    } finally {
      setProposing(false)
    }
  }

  const count = (id: TabId) => memories?.filter((m) => (TABS.find((t) => t.id === id)!.statuses as readonly string[]).includes(m.status)).length ?? 0
  const current = TABS.find((t) => t.id === tab)!
  const shown = memories?.filter((m) => (current.statuses as readonly string[]).includes(m.status)) ?? []

  return (
    <Screen>
      <PageHead title="Memory">
        Things the team told me to remember. I only treat a note as true once an admin approves it.
      </PageHead>
      {loadError && !memories ? <ServerDown what="memory" onRetry={() => void load()} /> : (
        <>
          <form className="teach" onSubmit={propose}>
            <label htmlFor="teach">Teach orgbrain</label>
            <textarea id="teach" rows={2} value={draft} placeholder="A decision, a new owner, a renamed system"
              onChange={(e) => setDraft(e.target.value)} />
            <div>
              {proposeError ? <span className="er grow" role="alert">{proposeError}</span>
                : <span className="muted grow">It waits for an admin before I use it.</span>}
              <button className="btn pri" disabled={!draft.trim() || proposing}>Propose</button>
            </div>
          </form>
          <div className="tabs" role="tablist" aria-label="Notes">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
                {t.label}
                {count(t.id) ? <span className="num">{count(t.id)}</span> : null}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={current.label}>
            {!memories ? <Skeleton rows={[72, 34, 88, 30, 64, 38]} /> : shown.length ? (
              <ul className="list">
                {shown.map((m) => (
                  <MemoryCard key={m.id} memory={m} admin={admin} error={errors[m.id]} onDecide={decide} />
                ))}
              </ul>
            ) : (
              <div className="none">
                <b>{EMPTY[tab][0]}</b>
                <p>{EMPTY[tab][1]}</p>
              </div>
            )}
          </div>
        </>
      )}
    </Screen>
  )
}
