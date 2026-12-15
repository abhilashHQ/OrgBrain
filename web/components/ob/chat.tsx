"use client"

import Link from "next/link"
import { ArrowUp, Link2, Square } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import type { OpenDoc } from "@/components/ob/answer"
import { AppIcon } from "@/components/ob/app-icon"
import { DocViewer } from "@/components/ob/doc-viewer"
import { Turn } from "@/components/ob/turn"
import { ChatContainerContent, ChatContainerRoot } from "@/components/ui/chat-container"
import { PromptInput, PromptInputTextarea } from "@/components/ui/prompt-input"
import { chatsChanged, useMe } from "@/lib/identity"
import { orgbrain, OrgbrainError, type Citation, type Conversation, type TurnEvent } from "@/lib/orgbrain"
import { startTurn, turnReducer, type TurnAction, type TurnState } from "@/lib/turn"

const SUGGESTIONS = [
  "who owns the billing service?",
  "what did we decide about the canary rollout?",
  "summarize the last incident with the us-east pool",
  "who should i ask about hubspot data quality?",
]

const NEW_CHAT = "orgbrain:new-chat"

const CONNECTABLE = ["gmail", "google_drive", "slack", "github", "notion", "linear", "jira"]

/** Under the composer on an empty chat: the apps orgbrain can sync, linking to the connectors page. */
function ConnectStrip() {
  return (
    <Link
      href="/connectors"
      className="flex items-center gap-2 rounded-b-[18px] border-t border-ob-line bg-[#fafafa] px-3.5 py-2 text-[12.5px] text-ob-ink-2 hover:text-ob-ink"
    >
      <Link2 className="size-3.5" strokeWidth={1.7} aria-hidden />
      connect your tools
      <span className="ml-auto flex gap-1.5">
        {CONNECTABLE.map((s) => (
          <AppIcon key={s} source={s} size={15} />
        ))}
      </span>
    </Link>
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
  const [loadError, setLoadError] = useState<string | null>(null)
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
          setLoadError(e instanceof OrgbrainError && e.status === 404 ? "this chat doesn't exist" : "couldn't load this chat")
        }
      }
      if (active && !loading.signal.aborted) void send(active.question, { resume: active.run_id })
    }
    void restore()
    return () => abort.current?.abort()
  }, [conversationId, send])

  const stop = async () => {
    if (!runId) return
    try {
      await orgbrain.cancel(runId)
    } catch {
      setLoadError("couldn't stop this answer, try again")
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
  const empty = !turns.length && !conversationId
  const first = person.name.split(" ")[0]?.toLowerCase()

  const composer = (
    <div className="rounded-[18px] border border-ob-line bg-ob-bg shadow-[var(--ob-shadow)]">
      <PromptInput
        value={input}
        onValueChange={setInput}
        onSubmit={submit}
        isLoading={running}
        className="rounded-[18px] border-0 bg-transparent p-2 pl-3 shadow-none"
      >
        <div className="flex items-end gap-2">
          <PromptInputTextarea
            aria-label="ask orgbrain"
            placeholder="ask anything, or tell me something to remember"
            className="min-h-[44px] text-[14.5px] text-ob-ink placeholder:text-ob-muted"
          />
          {running ? (
            <button
              type="button"
              onClick={() => void stop()}
              disabled={!runId}
              aria-label="stop"
              className="ob-pill mb-1 flex size-8 shrink-0 items-center justify-center bg-ob-ink text-white"
            >
              <Square className="size-3 fill-current" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!input.trim()}
              aria-label="send"
              className="ob-pill mb-1 flex size-8 shrink-0 items-center justify-center bg-ob-ink text-white disabled:opacity-30"
            >
              <ArrowUp className="size-4" aria-hidden />
            </button>
          )}
        </div>
      </PromptInput>
      {empty ? <ConnectStrip /> : null}
    </div>
  )

  if (empty) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center px-6 pb-[12vh]">
        <div className="ob-lift w-full max-w-[640px]">
          <h1 className="mb-6 text-center">{first ? `how can i help, ${first}?` : "how can i help?"}</h1>
          {composer}
          <div className="mt-3.5 flex flex-wrap justify-center gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void send(s)}
                className="ob-pill border border-ob-line bg-ob-bg px-3 py-1.5 text-[12.5px] text-ob-ink-2 hover:bg-ob-side hover:text-ob-ink disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-dvh flex-col">
      <ChatContainerRoot className="min-h-0 flex-1">
        <ChatContainerContent className="mx-auto w-full max-w-[740px] px-6 pt-12 pb-6">
          <div className="flex flex-col gap-10">
            {loadError ? <p className="text-ob-muted">{loadError}</p> : null}
            {turns.map((t, i) => (
              <Turn
                key={`${i}-${t.startedAt}`}
                turn={t}
                onOpen={openDoc}
                onRetry={() => void send(t.question, { replace: i })}
                onRerun={t.fromCache && i === 0 && !running ? () => rerun(i) : undefined}
              />
            ))}
          </div>
        </ChatContainerContent>
      </ChatContainerRoot>
      <div className="mx-auto w-full max-w-[740px] px-6 pb-5">{composer}</div>
      <DocViewer citation={viewing?.citation ?? null} trigger={viewing?.trigger ?? null} onClose={closeDoc} />
    </div>
  )
}
