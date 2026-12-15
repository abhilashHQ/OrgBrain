import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { createOrgbrain, OrgbrainError, type TurnEvent } from "@/lib/orgbrain"

// A real answer stream recorded with curl -N, bytes as sse_starlette sends them (\r\n, ping comments).
const RECORDED = readFileSync(path.join(__dirname, "fixtures", "turn-billing.sse"))

type Call = { url: string; init?: RequestInit }

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = []
  const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(url), init }
    calls.push(call)
    return respond(call)
  }) as typeof fetch
  return { f, calls }
}

function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size))
      c.close()
    },
  })
}

const sse = (body: ReadableStream<Uint8Array>) =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
const bytes = (s: string) => new TextEncoder().encode(s)

function runFetch(events: (call: Call) => Response) {
  return fakeFetch((call) => call.url === "/api/ask"
    ? Response.json({ run_id: "r1", conversation_id: "c1" }, { status: 202 })
    : events(call))
}

describe("ask", () => {
  it("streams a recorded turn in order and resolves done", async () => {
    const { f, calls } = runFetch(() => sse(chunked(new Uint8Array(RECORDED), 37)))
    const events: TurnEvent[] = []
    const outcome = await createOrgbrain({ fetch: f }).ask({ message: "who owns the billing service?" }, (e) =>
      events.push(e),
    )
    expect(outcome).toBe("done")
    expect(events.map((e) => e.event)).toEqual([...Array(14).fill("step"), "message", "answer", "done"])
    const answer = events.find((e) => e.event === "answer")
    expect(answer?.event === "answer" && answer.data.citations[0].ref).toBe("a3f1ed")
    expect(calls[0].url).toBe("/api/ask")
    expect(calls[0].init?.method).toBe("POST")
    expect(calls[1].url).toBe("/api/runs/r1/events")
    expect(new Headers(calls[1].init?.headers).get("accept")).toBe("text/event-stream")
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ message: "who owns the billing service?" })
  })

  it("reports rate limiting before subscribing", async () => {
    const { f } = fakeFetch(() => Response.json({ detail: "too many questions" }, { status: 429 }))
    const err = await createOrgbrain({ fetch: f })
      .ask({ message: "q" }, () => {})
      .catch((e) => e)
    expect(err).toBeInstanceOf(OrgbrainError)
    expect(err.status).toBe(429)
  })

  it("resumes after a drop from the last complete frame without resubmitting", async () => {
    const { f, calls } = runFetch(({ init }) => {
      const cursor = new Headers(init?.headers).get("Last-Event-ID")
      const frames = cursor
        ? 'id: 2-0\nevent: started\ndata: {}\n\nid: 3-0\nevent: done\ndata: {"seconds":1}\n\n'
        : 'id: 1-0\nevent: queued\ndata: {"ahead":2}\n\nid: 2-0\nevent: started\ndata: {'
      return sse(chunked(bytes(frames), 8))
    })
    const events: TurnEvent[] = []
    expect(await createOrgbrain({ fetch: f }).ask({ message: "q" }, (e) => events.push(e))).toBe("done")
    expect(events.map((e) => e.event)).toEqual(["queued", "started", "done"])
    expect(calls.map((c) => c.url)).toEqual(["/api/ask", "/api/runs/r1/events", "/api/runs/r1/events"])
    expect(new Headers(calls[2].init?.headers).get("Last-Event-ID")).toBe("1-0")
  })

  it("reattaches and stops an active run without asking again", async () => {
    const run = { run_id: "r1", conversation_id: "c1", question: "q", status: "running" }
    const { f, calls } = fakeFetch(({ url }) => {
      if (url.endsWith("status=active")) return Response.json([run])
      if (url.endsWith("cancel")) return Response.json({ ok: true })
      return sse(chunked(bytes("id: 1-0\nevent: cancelled\ndata: {}\n\n"), 8))
    })
    const api = createOrgbrain({ fetch: f })
    const [active] = await api.activeRuns()
    await api.cancel(active.run_id)
    expect(await api.follow(active.run_id, () => {})).toBe("aborted")
    expect(calls[1].init?.method).toBe("POST")
    expect(calls.map((c) => c.url)).toEqual(["/api/runs?status=active", "/api/runs/r1/cancel", "/api/runs/r1/events"])
  })

  it("reports a dropped legacy stream when there is no id to resume from", async () => {
    const { f, calls } = runFetch(() => sse(chunked(bytes('event: message\ndata: {"text":"half"}\n\n'), 8)))
    expect(await createOrgbrain({ fetch: f }).ask({ message: "q" }, () => {})).toBe("dropped")
    expect(calls).toHaveLength(2)
  })

  it("resolves error on an error event", async () => {
    const { f } = runFetch(() => sse(chunked(bytes('event: error\r\ndata: {"message": "codex exited"}\r\n\r\n'), 100)))
    expect(await createOrgbrain({ fetch: f }).ask({ message: "q" }, () => {})).toBe("error")
  })

  it("resolves aborted when the caller aborts mid-stream", async () => {
    const controller = new AbortController()
    const step = bytes('event: step\r\ndata: {"kind": "tool_call", "tool": "search", "arguments": {}}\r\n\r\n')
    const { f } = runFetch(({ init }) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(step)
          init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")))
        },
      })
      return sse(stream)
    })
    const outcome = await createOrgbrain({ fetch: f }).ask({ message: "q" }, () => controller.abort(), controller.signal)
    expect(outcome).toBe("aborted")
  })
})

describe("json calls", () => {
  it("uses the session for chat and memory ownership", async () => {
    const { f, calls } = fakeFetch(({ url }) => {
      if (url === "/api/conversations") return Response.json([])
      if (url === "/api/memories") return Response.json({ id: 12 })
      return Response.json({ detail: "admin required" }, { status: 403 })
    })
    const api = createOrgbrain({ fetch: f })
    expect(await api.conversations()).toEqual([])
    expect(await api.propose("freeze", "chat")).toEqual({ id: 12 })
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ text: "freeze", conversation_id: "chat" })
    await expect(api.decide(12, "approve")).rejects.toMatchObject({ status: 403, message: "admin required" })
    expect(calls[2].init?.body).toBeUndefined()
  })

  it("changes workspace and demo identity through separate session operations", async () => {
    const { f, calls } = fakeFetch(() => Response.json({ ok: true }))
    const api = createOrgbrain({ fetch: f })
    await api.switchWorkspace("redwood")
    await api.actAs("maria")
    await api.actAs(null)
    expect(calls.map(({ url, init }) => [url, JSON.parse(String(init?.body))])).toEqual([
      ["/api/me/workspace", { workspace_id: "redwood" }],
      ["/api/me/acting-as", { person_id: "maria" }],
      ["/api/me/acting-as", { person_id: null }],
    ])
  })

  it("only exposes the raw token in the create response", async () => {
    const { f } = fakeFetch(({ init }) => init?.method === "POST"
      ? Response.json({ id: "1", token: "secret" })
      : Response.json([{ id: "1", name: "local", created_at: "today", last_used_at: null, token: "secret" }]))
    const api = createOrgbrain({ fetch: f })
    expect(await api.createToken("local")).toEqual({ token: "secret" })
    expect(await api.tokens()).toEqual([{ id: "1", name: "local", created_at: "today", last_used_at: null }])
  })

  it("encodes doc ids segment by segment and reports server errors", async () => {
    const { f, calls } = fakeFetch(({ url }) =>
      url.includes("missing")
        ? Response.json({ error: "no document missing" }, { status: 404 })
        : Response.json({ doc_id: "file:notes:sub/a b.md", source: "files", title: "a", content: "x" }),
    )
    const client = createOrgbrain({ fetch: f })
    expect((await client.document("file:notes:sub/a b.md")).title).toBe("a")
    expect(calls[0].url).toBe("/api/documents/file%3Anotes%3Asub/a%20b.md")
    const err = await client.document("missing").catch((e) => e)
    expect([err.status, err.message]).toEqual([404, "no document missing"])
  })

  it("reads pydantic 422 details", async () => {
    const { f } = fakeFetch(() => Response.json({ detail: [{ msg: "Value error, text is empty" }] }, { status: 422 }))
    const err = await createOrgbrain({ fetch: f })
      .propose(" ")
      .catch((e) => e)
    expect([err.status, err.message]).toEqual([422, "Value error, text is empty"])
  })
})
