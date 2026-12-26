// Typed client for the orgbrain API (src/orgbrain/api.py), reached same-origin through the /api rewrite.

import { z } from "zod"

import { readSse } from "@/lib/sse"

const Citation = z.object({ ref: z.string(), doc_id: z.string(), source: z.string(), title: z.string() })
export type Citation = z.infer<typeof Citation>

const StepEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool_call"), tool: z.string(), arguments: z.record(z.string(), z.unknown()) }),
  z.object({
    kind: z.literal("tool_result"),
    tool: z.string(),
    count: z.number().nullable(),
    error: z.string().nullable(),
    memory_id: z.number().optional(),
  }),
])
export type StepEvent = z.infer<typeof StepEvent>

const AnswerEvent = z.object({
  text: z.string(),
  citations: z.array(Citation),
  abstained: z.boolean().optional(),
  unknown_refs: z.array(z.string()).optional(),
  conversation_id: z.string(),
  from_cache: z.boolean().optional(),
})
export type AnswerEvent = z.infer<typeof AnswerEvent>

const DoneEvent = z.object({
  seconds: z.number(),
  usage: z.record(z.string(), z.unknown()).nullish(),
  from_cache: z.boolean().optional(),
})
export type DoneEvent = z.infer<typeof DoneEvent>

const Run = z.object({ run_id: z.string(), conversation_id: z.string() })
const ActiveRun = Run.extend({ question: z.string(), status: z.enum(["queued", "running"]) })

const EVENTS = {
  queued: z.object({ ahead: z.number() }),
  started: z.object({}),
  cancelled: z.object({}),
  step: StepEvent,
  message: z.object({ text: z.string() }),
  answer: AnswerEvent,
  done: DoneEvent,
  error: z.object({ message: z.string() }),
} as const

export type TurnEvent = {
  [K in keyof typeof EVENTS]: { event: K; data: z.infer<(typeof EVENTS)[K]> }
}[keyof typeof EVENTS]

const Person = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  role: z.string().nullable(),
  team: z.string().nullable(),
  topics: z.array(z.string()),
  doc_count: z.number(),
  is_admin: z.boolean(),
})
export type Person = z.infer<typeof Person>

const Role = z.enum(["admin", "member"])
export type Role = z.infer<typeof Role>
const User = z.object({ id: z.string(), name: z.string(), email: z.string() })
const Workspace = z.object({ id: z.string(), name: z.string(), kind: z.enum(["team", "demo"]) })
const Me = z.object({
  user: User,
  workspace: Workspace,
  role: Role,
  acting_as: Person.nullable(),
  workspaces: z.array(Workspace.extend({ role: Role })),
})
export type Me = z.infer<typeof Me>
const Member = User.extend({ role: Role })
export type Member = z.infer<typeof Member>
const Invite = z.object({ token_hash: z.string(), email: z.string(), role: Role, expires_at: z.string() })
export type Invite = z.infer<typeof Invite>
const Preview = z.object({ workspace: z.string(), email: z.string(), expired: z.boolean() })
export type Preview = z.infer<typeof Preview>
const Token = z.object({ id: z.string(), name: z.string(), created_at: z.string(), last_used_at: z.string().nullable() })
export type Token = z.infer<typeof Token>
const Ok = z.object({ ok: z.literal(true) })

const Memory = z.object({
  id: z.number(),
  text: z.string(),
  status: z.enum(["pending", "approved", "rejected", "forgotten"]),
  proposed_by: z.string().nullable(),
  proposed_by_name: z.string().nullable(),
  conversation_id: z.string().nullable(),
  decided_by: z.string().nullable(),
  decided_by_name: z.string().nullable(),
  decided_at: z.string().nullable(),
  created_at: z.string().nullable(),
})
export type Memory = z.infer<typeof Memory>

const Doc = z.object({ doc_id: z.string(), source: z.string(), title: z.string(), content: z.string() })
export type Doc = z.infer<typeof Doc>

const ConversationRow = z.object({ id: z.string(), title: z.string().nullable(), updated_at: z.string() })
export type ConversationRow = z.infer<typeof ConversationRow>

const Conversation = z.object({
  id: z.string(),
  title: z.string().nullable(),
  user_id: z.string().nullable(),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string(), citations: z.array(Citation) })),
})
export type Conversation = z.infer<typeof Conversation>

const SourcesOverview = z.object({
  corpus: z.record(z.string(), z.number()),
  pending: z.number(),
  connectors: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      path: z.string().nullable(),
      last_synced_at: z.string().nullable(),
      files: z.number(),
      indexed: z.number(),
    }),
  ),
})
export type SourcesOverview = z.infer<typeof SourcesOverview>

const ConnectionScope = z.enum(["workspace", "personal"])
export type ConnectionScope = z.infer<typeof ConnectionScope>
const ConnectorKind = z.object({
  kind: z.string(),
  auth: z.enum(["oauth_web", "oauth_loopback", "device_code", "token"]),
  configured: z.boolean(),
  reason: z.string().nullish(),
  scopes: z.array(ConnectionScope),
  fields: z.array(z.object({ name: z.string(), label: z.string(), secret: z.boolean(), help: z.string() })),
})
export type ConnectorKind = z.infer<typeof ConnectorKind>

const Connection = z.object({
  id: z.string(),
  kind: z.string(),
  scope: ConnectionScope,
  account_label: z.string(),
  status: z.enum(["active", "needs_auth", "paused", "error"]),
  docs_count: z.number(),
  skipped_unsupported: z.number().optional(),
  note: z.string().nullish(),
  last_error: z.string().nullish(),
  lanes: z.record(z.string(), z.object({ last_ok_at: z.string().nullish() })),
})
export type Connection = z.infer<typeof Connection>
const VendorURL = z.url({ protocol: /^https?$/ })
const Device = z.object({
  type: z.literal("device"),
  flow_id: z.string(),
  user_code: z.string(),
  verification_uri: VendorURL,
  expires_in: z.number().positive(),
  interval: z.number().positive(),
})
export type Device = z.infer<typeof Device>
const ConnectResult = z.discriminatedUnion("type", [
  z.object({ type: z.literal("redirect"), url: VendorURL }),
  Device,
  z.object({ type: z.literal("connected"), connection: Connection }),
])
const Flow = z.object({
  status: z.enum(["pending", "connected", "failed", "expired"]),
  error: z.string().optional(),
  connection: Connection.optional(),
})
export type Flow = z.infer<typeof Flow>

const SyncReport = z.object({
  saved: z.array(z.string()).optional(),
  added: z.number(),
  updated: z.number(),
  deleted: z.number(),
  skipped: z.array(z.string()),
})
export type SyncReport = z.infer<typeof SyncReport>

const RuntimeConfig = z.object({
  runtime: z.enum(["codex", "api"]),
  model: z.string(),
  effort: z.string(),
  base_url: z.string().nullable(),
  api_key_env: z.string(),
})
export type RuntimeConfig = z.infer<typeof RuntimeConfig>

const Health = z.object({ status: z.string(), runtime: z.string(), model: z.string().nullish() })
export type Health = z.infer<typeof Health>

export class OrgbrainError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "OrgbrainError"
  }
}

export type AskBody = {
  message: string
  conversation_id?: string | null
  rerun?: boolean
  cache?: boolean
}
export type AskOutcome = "done" | "error" | "aborted" | "dropped"

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json()
    if (typeof body?.error === "string") return body.error
    if (typeof body?.detail === "string") return body.detail
    if (Array.isArray(body?.detail) && typeof body.detail[0]?.msg === "string") return body.detail[0].msg
  } catch {}
  return res.statusText || `http ${res.status}`
}

const isAbort = (e: unknown) => e instanceof Error && e.name === "AbortError"

export function createOrgbrain(opts: { base?: string; fetch?: typeof fetch } = {}) {
  const base = opts.base ?? ""
  const f: typeof fetch = opts.fetch ?? ((...a) => fetch(...a))

  async function call<T>(schema: z.ZodType<T>, path: string, init?: RequestInit): Promise<T> {
    const res = await f(`${base}${path}`, init)
    if (!res.ok) throw new OrgbrainError(res.status, await errorMessage(res))
    return schema.parse(await res.json())
  }
  const send = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const query = (params: Record<string, string | number | undefined>) => {
    const s = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") s.set(k, String(v))
    const str = s.toString()
    return str ? `?${str}` : ""
  }

  async function follow(runId: string, onEvent: (e: TurnEvent) => void, signal?: AbortSignal): Promise<AskOutcome> {
    let cursor: string | undefined
    let retries = 0
    let resumable = true
    while (!signal?.aborted) {
      try {
        const headers = new Headers({ accept: "text/event-stream" })
        if (cursor) headers.set("Last-Event-ID", cursor)
        const res = await f(`${base}/api/runs/${encodeURIComponent(runId)}/events`, { headers, signal })
        if (!res.ok && res.status < 500) throw new OrgbrainError(res.status, await errorMessage(res))
        if (res.ok && res.body) {
          for await (const raw of readSse(res.body)) {
            if (signal?.aborted) return "aborted"
            const schema = EVENTS[raw.event as keyof typeof EVENTS]
            if (!schema) continue
            const parsed = schema.safeParse(JSON.parse(raw.data))
            if (!parsed.success) {
              onEvent({ event: "error", data: { message: `unexpected ${raw.event} event from the api` } })
              return "error"
            }
            onEvent({ event: raw.event, data: parsed.data } as TurnEvent)
            if (raw.event === "done" || raw.event === "error") return raw.event
            if (raw.event === "cancelled") return "aborted"
            resumable = !!raw.id
            cursor = raw.id
            retries = 0
          }
        }
      } catch (e) {
        if (isAbort(e) || signal?.aborted) return "aborted"
        if (e instanceof OrgbrainError) throw e
      }
      if (!resumable || retries >= 3) return "dropped"
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** retries++))
    }
    return "aborted"
  }

  return {
    follow,
    activeRuns: () => call(z.array(ActiveRun), "/api/runs?status=active"),
    cancel: (id: string) => call(Ok, `/api/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
    async ask(body: AskBody, onEvent: (e: TurnEvent) => void, signal?: AbortSignal,
              onAccepted?: (runId: string) => void): Promise<AskOutcome> {
      try {
        const run = await call(Run, "/api/ask", { ...send("POST", body), signal })
        onAccepted?.(run.run_id)
        return follow(run.run_id, onEvent, signal)
      } catch (e) {
        if (isAbort(e) || signal?.aborted) return "aborted"
        if (e instanceof OrgbrainError) throw e
        throw new OrgbrainError(0, e instanceof Error ? e.message : String(e))
      }
    },
    authState: () => call(z.object({ needs_setup: z.boolean() }), "/api/auth/state"),
    setup: (data: { workspace_name: string; name: string; email: string; password: string }) =>
      call(Ok, "/api/auth/setup", send("POST", data)),
    login: (email: string, password: string) => call(Ok, "/api/auth/login", send("POST", { email, password })),
    logout: () => call(Ok, "/api/auth/logout", { method: "POST" }),
    preview: (token: string) => call(Preview, `/api/invites/${encodeURIComponent(token)}`),
    accept: (token: string, name: string, password: string) =>
      call(Ok, `/api/invites/${encodeURIComponent(token)}/accept`, send("POST", { name, password })),
    me: () => call(Me, "/api/me", { cache: "no-store" }),
    switchWorkspace: (workspace_id: string) => call(Ok, "/api/me/workspace", send("POST", { workspace_id })),
    actAs: (person_id: string | null) => call(Ok, "/api/me/acting-as", send("POST", { person_id })),
    members: () => call(z.array(Member), "/api/members"),
    setRole: (id: string, role: Role) => call(Ok, `/api/members/${encodeURIComponent(id)}`, send("PATCH", { role })),
    removeMember: (id: string) => call(Ok, `/api/members/${encodeURIComponent(id)}`, { method: "DELETE" }),
    invites: () => call(z.array(Invite), "/api/invites"),
    invite: (email: string, role: Role) => call(z.object({ url: z.string() }), "/api/invites", send("POST", { email, role })),
    revokeInvite: (hash: string) => call(Ok, `/api/invites/${encodeURIComponent(hash)}`, { method: "DELETE" }),
    tokens: () => call(z.array(Token), "/api/tokens"),
    createToken: (name: string) => call(z.object({ token: z.string() }), "/api/tokens", send("POST", { name })),
    revokeToken: (id: string) => call(Ok, `/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
    conversations: () => call(z.array(ConversationRow), "/api/conversations"),
    conversation: (id: string) => call(Conversation, `/api/conversations/${encodeURIComponent(id)}`),
    document: (docId: string) =>
      call(Doc, `/api/documents/${docId.split("/").map(encodeURIComponent).join("/")}`),
    people: (q: string, k = 20) => call(z.array(Person), `/api/people${query({ q, k })}`),
    person: (id: string) => call(Person, `/api/people/${encodeURIComponent(id)}`),
    memories: (status?: string) => call(z.array(Memory), `/api/memories${query({ status })}`),
    propose: (text: string, conversationId?: string | null) =>
      call(
        z.object({ id: z.number() }),
        "/api/memories",
        send("POST", { text, conversation_id: conversationId ?? null }),
      ),
    decide: (id: number, action: "approve" | "reject" | "forget") =>
      call(Memory, `/api/memories/${id}/${action}`, { method: "POST" }),
    sources: () => call(SourcesOverview, "/api/sources"),
    connectorKinds: () => call(z.array(ConnectorKind), "/api/connectors/kinds"),
    connections: () => call(z.array(Connection), "/api/connections", { cache: "no-store" }),
    repoOptions: (id: string) =>
      call(z.object({ repos: z.array(z.string()), selected: z.array(z.string()) }),
        `/api/connections/${encodeURIComponent(id)}/options`, { cache: "no-store" }),
    saveRepos: (id: string, repos: string[]) =>
      call(Ok, `/api/connections/${encodeURIComponent(id)}/config`, send("PUT", { repos })),
    connect: (kind: string, scope: ConnectionScope, fields?: Record<string, string>) =>
      call(ConnectResult, "/api/connections", send("POST", { kind, scope, fields })),
    connectionFlow: (id: string, signal?: AbortSignal) =>
      call(Flow, `/api/connections/flows/${encodeURIComponent(id)}`, { cache: "no-store", signal }),
    reconnect: (id: string, fields?: Record<string, string>) =>
      call(ConnectResult, `/api/connections/${encodeURIComponent(id)}/reconnect`, send("POST", { fields })),
    connectionAction: (id: string, action: "sync" | "pause" | "resume") =>
      call(Ok, `/api/connections/${encodeURIComponent(id)}/${action}`, { method: "POST" }),
    disconnect: (id: string) => call(Ok, `/api/connections/${encodeURIComponent(id)}`, { method: "DELETE" }),
    upload(files: File[]) {
      const form = new FormData()
      for (const file of files) form.append("files", file, file.name)
      return call(SyncReport, "/api/sources/uploads", { method: "POST", body: form })
    },
    sync: (sourceId: string) =>
      call(SyncReport, `/api/sources/${encodeURIComponent(sourceId)}/sync`, { method: "POST" }),
    settings: () => call(z.object({ runtime: RuntimeConfig, env_present: z.boolean() }), "/api/settings"),
    saveSettings: (cfg: RuntimeConfig) => call(RuntimeConfig, "/api/settings", send("PUT", cfg)),
    health: () => call(Health, "/api/health"),
  }
}

export type OrgbrainClient = ReturnType<typeof createOrgbrain>

export const orgbrain = createOrgbrain()
