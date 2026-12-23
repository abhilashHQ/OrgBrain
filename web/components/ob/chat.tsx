"use client"

import { ArrowUp, CornerDownRight, Plug, Square } from "lucide-react"
import Link from "next/link"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"

import type { OpenDoc } from "@/components/ob/answer"
import { Fail, Skeleton } from "@/components/ob/bits"
import { DocViewer } from "@/components/ob/doc-viewer"
import { Turn } from "@/components/ob/turn"
import { ChatContainerContent, ChatContainerRoot } from "@/components/ui/chat-container"
import { chatsChanged, useMe } from "@/lib/identity"
import { orgbrain, OrgbrainError, type Citation, type Conversation, type TurnEvent } from "@/lib/orgbrain"
import { startTurn, turnReducer, type TurnAction, type TurnState } from "@/lib/turn"

const SUGGESTIONS = [
  "Who owns the billing service?",
  "What did we decide about the canary rollout?",
  "Summarize the last incident with the us-east pool",
  "Who should I ask about HubSpot data quality?",
]

const NEW_CHAT = "orgbrain:new-chat"

function Composer({ value, onChange, onSubmit, running, onStop }: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  running: boolean
  /** Missing until the server has accepted the question. */
  onStop?: () => void
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "40px"
    if (value) el.style.height = `${Math.min(el.scrollHeight, 184)}px`
  }, [value])

  return (
    <div className="box">
      <textarea ref={area} rows={1} value={value} aria-label="Ask orgbrain" placeholder="Ask, or teach me something"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          onSubmit()
        }} />
      {running ? (
        <button type="button" className="btn pri send" aria-label="Stop" disabled={!onStop} onClick={onStop}>
          <Square className="i fill-current" aria-hidden />
        </button>
      ) : (
        <button type="button" className="btn pri send" aria-label="Send" onClick={onSubmit}>
          <ArrowUp className="i" aria-hidden />
        </button>
      )}
    </div>
  )
}

/** The shell's "new chat" button: resets the chat even when the URL was only replaced, not navigated. */
export function newChat() {
  window.dispatchEvent(new Event(NEW_CHAT))
}

function fromHistory(c: Conversation): TurnState[] {
  const out: TurnState[] = []
  for (let i = 0; i < c.messages.length; i++) {
    const m = c.messages[i]
    if (m.role !== "user") continue
    const a = c.messages[i + 1]?.role === "assistant" ? c.messages[i + 1] : null
    out.push({
      ...startTurn(m.text, 0),
      status: "done",
      answer: a ? { text: a.text, citations: a.citations, conversation_id: c.id } : null,
    })
  }
  return out
}

export function Chat({ conversationId, initialInput = "" }: { conversationId?: string; initialInput?: string }) {
  const me = useMe()
  const person = me.acting_as ?? me.user
  const [cid, setCid] = useState<string | null>(conversationId ?? null)
  const [turns, setTurns] = useState<TurnState[]>([])
  const [loadError, setLoadError] = useState<"missing" | "failed" | null>(null)
  const [stopError, setStopError] = useState(false)
  const [input, setInput] = useState(initialInput)
  const [viewing, setViewing] = useState<{ citation: Citation; trigger: HTMLElement | null } | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const cidRef = useRef(cid)
  const running = turns.some((t) => t.status === "running")

  useEffect(() => {
    if (conversationId) return
    const reset = () => {
      abort.current?.abort()
      setRunId(null)
      cidRef.current = null
      setCid(null)
      setTurns([])
      setViewing(null)
      setInput("")
    }
    window.addEventListener(NEW_CHAT, reset)
    return () => window.removeEventListener(NEW_CHAT, reset)
  }, [conversationId])

  const send = useCallback(
    async (message: string, opts: { rerun?: boolean; replace?: number; resume?: string } = {}) => {
      const text = message.trim()
      if (!text) return
      abort.current?.abort()
      const controller = new AbortController()
      abort.current = controller
      setRunId(opts.resume ?? null)
      setTurns((ts) => {
        const next = ts.slice()
        if (opts.replace !== undefined) next.splice(opts.replace, 1)
        return [...next, startTurn(text, Date.now())]
      })
      const update = (action: TurnAction) => {
        if (!controller.signal.aborted) {
          setTurns((ts) => ts.map((turn, i) => (i === ts.length - 1 ? turnReducer(turn, action) : turn)))
        }
      }
      const onEvent = (event: TurnEvent) => {
        if (controller.signal.aborted) return
        if (event.event === "answer" && cidRef.current !== event.data.conversation_id) {
          cidRef.current = event.data.conversation_id
          window.history.replaceState(null, "", `/c/${event.data.conversation_id}`)
          setCid(event.data.conversation_id)
          chatsChanged()
        }
        update({ type: "event", event })
      }
      try {
        const outcome = opts.resume
          ? await orgbrain.follow(opts.resume, onEvent, controller.signal)
          : await orgbrain.ask(
              { message: text, conversation_id: cidRef.current, rerun: opts.rerun },
              onEvent,
              controller.signal,
              (id) => { if (!controller.signal.aborted) setRunId(id) },
            )
        if (outcome === "dropped") update({ type: "fail", status: outcome })
        if (outcome === "done") chatsChanged()
      } catch (e) {
        update({ type: "fail", status: "error", error: e instanceof Error ? e.message : String(e) })
      }
    },
    [],
  )

  useEffect(() => {
    const loading = new AbortController()
    abort.current = loading
    async function restore() {
      const runs = await orgbrain.activeRuns().catch(() => [])
      if (loading.signal.aborted) return
      const active = runs.find((run) => !conversationId || run.conversation_id === conversationId)
      const id = conversationId ?? active?.conversation_id
      if (!id) return
      try {
        const history = await orgbrain.conversation(id)
        if (!loading.signal.aborted) setTurns(fromHistory(history))
      } catch (e) {
        // A first turn creates its conversation only when the answer is saved.
        if (!active && !loading.signal.aborted) {
          setLoadError(e instanceof OrgbrainError && e.status === 404 ? "missing" : "failed")
        }
      }
      if (active && !loading.signal.aborted) void send(active.question, { resume: active.run_id })
    }
    void restore()
    return () => abort.current?.abort()
  }, [conversationId, send])

  const stop = async () => {
    if (!runId) return
    setStopError(false)
    try {
      await orgbrain.cancel(runId)
    } catch {
      setStopError(true)
    }
  }

  const submit = () => {
    if (running || !input.trim()) return
    const text = input
    setInput("")
    void send(text)
  }

  const rerun = (i: number) => {
    // A cached answer only ever comes back on a conversation's first question, so the re-run starts a fresh one.
    cidRef.current = null
    setCid(null)
    setTurns([])
    void send(turns[i].question, { rerun: true })
  }

  const openDoc: OpenDoc = useCallback((citation, trigger) => setViewing({ citation, trigger }), [])
  const closeDoc = useCallback(() => setViewing(null), [])
  const composer = <Composer value={input} onChange={setInput} onSubmit={submit} running={running} onStop={runId ? () => void stop() : undefined} />

  if (!turns.length && !conversationId) {
    return (
      <div className="mid">
        <div className="bar" />
        <div className="empty">
          <h1>What do you want to know, {person.name.split(" ")[0]}?</h1>
          {composer}
          <ul>
            {me.workspace.kind === "demo" ? SUGGESTIONS.map((s) => (
              <li key={s}>
                <button type="button" onClick={() => void send(s)}>
                  <CornerDownRight className="i" aria-hidden />
                  <span>{s}</span>
                </button>
              </li>
            )) : (
              <li>
                <Link href="/connectors">
                  <Plug className="i" aria-hidden />
                  <span>Connect your apps, or upload some files</span>
                </Link>
              </li>
            )}
          </ul>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="mid">
        <div className="bar" />
        <ChatContainerRoot className="min-h-0 flex-1">
          <ChatContainerContent className="chat">
            <div className="col">
              {loadError === "missing" ? (
                <>
                  <h1>This chat doesn’t exist</h1>
                  <p className="say">It may belong to another workspace, or the link is wrong.</p>
                  <Link href="/" className="btn pri self-start">Start a new chat</Link>
                </>
              ) : loadError ? (
                <Fail title="Couldn’t load this chat" onAction={() => window.location.reload()}>
                  orgbrain’s server didn’t answer. Check that the API is running, then try again.
                </Fail>
              ) : !turns.length ? <Skeleton rows={[62, 40, 96, 90, 52, 94, 70]} /> : null}
              {turns.map((t, i) => (
                <Turn
                  key={`${i}-${t.startedAt}`}
                  turn={t}
                  first={i === 0}
                  openDocId={viewing?.citation.doc_id}
                  onOpen={openDoc}
                  onRetry={() => void send(t.question, { replace: i })}
                  onRerun={t.fromCache && i === 0 && !running ? () => rerun(i) : undefined}
                />
              ))}
            </div>
          </ChatContainerContent>
        </ChatContainerRoot>
        {loadError ? null : (
          <div className="comp">
            {stopError ? <p className="er mb-2 text-center" role="alert">Couldn’t stop this answer. Try again.</p> : null}
            {composer}
          </div>
        )}
      </div>
      <DocViewer citation={viewing?.citation ?? null} trigger={viewing?.trigger ?? null} onClose={closeDoc} />
    </>
  )
}
