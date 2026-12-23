// An in-memory stand-in for the orgbrain API, for checking the app's screens without Docker, models or an index.
// Everything it serves is made up. Used by e2e/ui.mjs, or on its own next to `npm run dev`:
//   PORT=8791 node e2e/fake-api.mjs      then      ORGBRAIN_API_URL=http://127.0.0.1:8791 npm run dev
// POST /api/fake {"scenario": "own" | "demo" | "member" | "down" | "empty" | "signedout"} resets it.
// Each value of the "fake" cookie gets its own copy, so checks can run side by side.

import { createServer } from "node:http"

const PORT = Number(process.env.PORT ?? 8791)
const ago = (hours) => new Date(Date.now() - hours * 3600e3).toISOString()
const DOCS = {
  "dsid_runbook/2025": { source: "confluence", title: "GPU Warm-Pool Handoff Runbook (2025)", content: "# Handoff\n\nTokens now default to **TTL 120**.\n\n| Step | Command |\n|---|---|\n| 1 | `rw pool handoff --region us-east --token-ttl 120 --confirm-both-accounts` |\n\n```sh\nhelm history perf-canary\nhelm rollback perf-canary <REVISION>\n```\n\n- Check both accounts\n- Watch the pods\n" },
  dsid_thread: { source: "slack", title: "#eng-platform: handoff token", content: "marisol_ortega: token's good for 3 minutes right?\n\ndev_patel: it's 120 seconds now\n\nsee the runbook\n\nMonica Patel: thanks" },
}
const cite = (ref, doc_id) => ({ ref, doc_id, source: DOCS[doc_id].source, title: DOCS[doc_id].title })
const ANSWER = "Handoff tokens last **120 seconds** by default. [a1b2c3]\n\nThe older runbook said 180, and people still quote it:\n\n- Marisol asked about 3 minutes [d4e5f6]\n- Dev corrected it [d4e5f6]\n\nI didn't find anyone who overrides it."
const CITATIONS = [cite("a1b2c3", "dsid_runbook/2025"), cite("d4e5f6", "dsid_thread")]
const PEOPLE = [["p1", "Dev Patel", "Staff engineer", "Platform"], ["p2", "Marisol Ortega", "SRE", "Infrastructure"]]
  .map(([id, name, role, team]) => ({ id, name, email: `${id}@redwood.example`, role, team, topics: [], doc_count: 3, is_admin: false }))

const states = new Map()
function fresh(scenario) {
  const demo = scenario === "demo"
  const empty = scenario === "empty"
  const note = (id, text, status, hours, chat = null) => ({ id, text, status, proposed_by: "u2", proposed_by_name: "Dev Patel", conversation_id: chat,
    decided_by: status === "pending" ? null : "u1", decided_by_name: status === "pending" ? null : "Monica Patel",
    decided_at: status === "pending" ? null : ago(hours - 1), created_at: ago(hours) })
  const account = (id, kind, label, scope, status, docs, more = {}) => ({ id, kind, account_label: label, scope, status, docs_count: docs, lanes: docs ? { a: { last_ok_at: ago(0.1) } } : {}, ...more })
  return {
    scenario, demo, signedIn: scenario !== "signedout", runs: {}, repos: { a4: ["harbor-labs/api"] }, nextId: 100,
    role: scenario === "member" ? "member" : "admin", acting: null,
    chats: empty ? [] : [["c1", "What’s the default TTL for the handoff token in us-east, and who still quotes the old one?", 1], ["c2", "Who owns the billing service?", 26], ["c3", "Which GL code does Brightline use for batch inference?", 90], ["c4", "Refund policy", 900]]
      .map(([id, title, hours]) => ({ id, title, updated_at: ago(hours) })),
    memories: empty ? [] : [note(1, "perf-canary alerts go to #sre-pager.", "pending", 3, "c1"), note(2, "Finance owns the billing_tag to GL code mapping.", "approved", 800), note(3, "Handoff tokens last 180 seconds.", "forgotten", 700)],
    accounts: demo || empty ? [] : [account("a1", "slack", "Harbor Labs · orgbrain", "workspace", "active", 1840),
      account("a2", "gmail", "monica@harborlabs.example", "personal", "needs_auth", 612, { last_error: "google signed this account out" }),
      account("a3", "google_drive", "monica@harborlabs.example", "workspace", "active", 327, { skipped_unsupported: 14 }),
      account("a4", "github", "monica-harbor", "workspace", "active", 0)],
    members: [{ id: "u1", name: "Monica Patel", email: "monica@harborlabs.example", role: "admin" }, { id: "u2", name: "Dev Patel", email: "dev@harborlabs.example", role: "member" }],
    invites: [{ token_hash: "h1", email: "ethan@harborlabs.example", role: "member", expires_at: ago(-120) }],
    tokens: [{ id: "t1", name: "Editor on my laptop", created_at: ago(400), last_used_at: ago(30) }],
    runtime: { runtime: "codex", model: "gpt-6.2-sol", effort: "medium", base_url: null, api_key_env: "OPENAI_API_KEY" },
  }
}
const KINDS = [
  { kind: "slack", auth: "token", scopes: ["workspace"], fields: [{ name: "token", label: "bot user oauth token", secret: true, help: "Paste the xoxb- token from Install App." }] },
  { kind: "gmail", auth: "oauth_web", scopes: ["personal"], fields: [] },
  { kind: "google_drive", auth: "oauth_web", scopes: ["workspace", "personal"], fields: [] },
  { kind: "github", auth: "device_code", scopes: ["workspace"], fields: [] },
  { kind: "github_pat", auth: "token", scopes: ["workspace"], fields: [{ name: "token", label: "personal access token", secret: true, help: "Fine-grained or classic." }] },
  { kind: "notion", auth: "token", scopes: ["workspace"], fields: [], configured: false, reason: "NOTION_CLIENT_ID is not set" },
].map((k) => ({ configured: true, ...k }))
const WORKSPACES = [{ id: "w1", name: "Harbor Labs", kind: "team", role: "admin" }, { id: "w2", name: "Redwood Inference", kind: "demo", role: "admin" }]
const CORPUS = { slack: 285605, gmail: 121390, linear: 35308, google_drive: 25108, hubspot: 15017, fireflies: 10173, github: 8052, jira: 6120, confluence: 5189 }

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function stream(res, state, run) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store, no-transform" })
  let id = 0
  const send = (event, data) => res.write(`id: ${++id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  const call = (tool, args) => send("step", { kind: "tool_call", tool, arguments: args })
  const done = (tool, count = null, more = {}) => send("step", { kind: "tool_result", tool, count, error: null, ...more })
  const q = run.question.toLowerCase()
  if (q.includes("queue")) {
    send("queued", { ahead: 2 })
    await wait(1500)
  }
  send("started", {})
  call("search", { query: "handoff token TTL", sources: ["confluence", "slack"] })
  await wait(300)
  done("search", 8)
  if (q.includes("fail")) return send("error", { message: "the model refused the request" }), res.end()
  call("read_doc", { doc_id: "dsid_runbook/2025" })
  for (let i = 0; q.includes("slow") && i < 100 && !run.cancelled; i++) await wait(100)
  if (run.cancelled) return send("cancelled", {}), res.end()
  await wait(300)
  done("read_doc")
  const memory = q.includes("remember")
  if (memory) {
    call("propose_memory", { fact: "x" })
    state.memories.unshift({ ...state.memories[0], id: 50, text: "Tokens last 120 seconds in us-east.", status: "pending", decided_by: null, decided_by_name: null, decided_at: null, created_at: ago(0) })
    done("propose_memory", null, { memory_id: 50 })
  }
  send("message", { text: "Handoff tokens last" })
  await wait(300)
  if (!state.chats.some((c) => c.id === run.conversation_id)) state.chats.unshift({ id: run.conversation_id, title: run.question, updated_at: ago(0) })
  const nothing = q.includes("nothing")
  send("answer", { text: nothing ? "I couldn't find anything about that." : ANSWER, citations: nothing ? [] : CITATIONS, abstained: nothing, unknown_refs: [], conversation_id: run.conversation_id, from_cache: q.includes("cached") })
  send("done", { seconds: 6.2, usage: null, from_cache: q.includes("cached") })
  run.finished = true
  res.end()
}

const ok = { ok: true }
const fail = (status, error) => ({ status, error })
function route(s, method, path, body) {
  const [, a, b, c] = path.split("/")
  const key = `${method} ${a}${b ? "/" + (["me", "auth", "connectors"].includes(a) ? b : ":id") : ""}${c ? "/" + c : ""}`
  switch (key) {
    case "GET auth/state": return { needs_setup: false }
    case "POST auth/login": return body.password === "wrong" ? fail(401, "wrong email or password") : (s.signedIn = true, ok)
    case "POST auth/setup": return s.signedIn = true, ok
    case "POST auth/logout": return s.signedIn = false, ok
    case "GET invites/:id": return b === "bad" ? fail(404, "not found") : { workspace: "Harbor Labs", email: "ethan@harborlabs.example", expired: b === "expired" }
    case "POST invites/:id/accept": return s.signedIn = true, ok
  }
  if (!s.signedIn) return fail(401, "sign in first")
  switch (key) {
    case "GET me": return { user: s.members[0], workspace: WORKSPACES[s.demo ? 1 : 0], role: s.role, acting_as: s.acting, workspaces: WORKSPACES }
    case "POST me/workspace": return s.demo = body.workspace_id === "w2", ok
    case "POST me/acting-as": return s.acting = PEOPLE.find((p) => p.id === body.person_id) ?? null, ok
    case "GET people": return PEOPLE.filter((p) => p.name.toLowerCase().includes((body.q ?? "").toLowerCase()))
  }
  if (s.scenario === "down") return fail(500, "database is gone")
  switch (key) {
    case "GET conversations": return s.chats
    case "GET conversations/:id": {
      const chat = s.chats.find((row) => row.id === b)
      return chat ? { ...chat, user_id: "u1", messages: [{ role: "user", text: chat.title, citations: [] }, { role: "assistant", text: ANSWER, citations: CITATIONS }] } : fail(404, "no such chat")
    }
    case "GET runs": return []
    case "POST ask": {
      const id = `run${s.nextId++}`
      s.runs[id] = { question: body.message, conversation_id: body.conversation_id ?? `c${s.nextId++}` }
      return { run_id: id, conversation_id: s.runs[id].conversation_id }
    }
    case "POST runs/:id/cancel": return s.runs[b].cancelled = true, ok
    case "GET memories": return s.memories.filter((m) => !body.status || m.status === body.status)
    case "POST memories": return s.memories.unshift({ ...s.memories[0], id: ++s.nextId, text: body.text, status: "pending", proposed_by_name: "Monica Patel", conversation_id: null, decided_by_name: null, decided_at: null, created_at: ago(0) }), { id: s.nextId }
    case "POST memories/:id/approve": case "POST memories/:id/reject": case "POST memories/:id/forget": {
      if (s.role !== "admin") return fail(403, "admins only")
      return Object.assign(s.memories.find((m) => m.id === Number(b)), { status: { approve: "approved", reject: "rejected", forget: "forgotten" }[c], decided_by_name: "Monica Patel", decided_at: ago(0) })
    }
    case "GET sources": return { corpus: s.demo ? CORPUS : {}, pending: 0, connectors: s.scenario === "empty" ? [] : [{ id: "handbook", kind: "folder", path: "/data/folders/handbook", last_synced_at: ago(2), files: 42, indexed: 42 }, { id: "uploads", kind: "uploads", path: null, last_synced_at: null, files: 1, indexed: 1 }] }
    case "POST sources/:id": return { saved: ["notes.md"], added: 1, updated: 0, deleted: 0, skipped: [] }
    case "POST sources/:id/sync": return { added: 0, updated: 1, deleted: 0, skipped: [] }
    case "GET connectors/kinds": return KINDS
    case "GET connections": return s.accounts
    case "POST connections": {
      if (body.kind === "github") return { type: "device", flow_id: "f1", user_code: "WXYZ-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 1 }
      if (body.fields?.token === "bad") return fail(400, "slack rejected that token")
      const row = { id: `a${s.nextId++}`, kind: body.kind, account_label: "Harbor Community", scope: body.scope, status: "active", docs_count: 0, lanes: {} }
      return s.accounts.push(row), { type: "connected", connection: row }
    }
    case "GET connections/:id/f1": {
      const row = { id: `a${s.nextId++}`, kind: "github", account_label: "monica-new", scope: "workspace", status: "active", docs_count: 0, lanes: {} }
      return s.accounts.push(row), { status: "connected", connection: row }
    }
    case "GET connections/:id/options": return { repos: ["harbor-labs/api", "harbor-labs/web", "harbor-labs/infra-with-a-fairly-long-repository-name", "monica/dotfiles"], selected: s.repos[b] ?? [] }
    case "PUT connections/:id/config": return s.repos[b] = body.repos, Object.assign(s.accounts.find((x) => x.id === b), { docs_count: 214, lanes: { a: { last_ok_at: ago(0) } } }), ok
    case "POST connections/:id/pause": return s.accounts.find((x) => x.id === b).status = "paused", ok
    case "POST connections/:id/resume": return s.accounts.find((x) => x.id === b).status = "active", ok
    case "POST connections/:id/sync": return ok
    case "POST connections/:id/reconnect": return { type: "connected", connection: Object.assign(s.accounts.find((x) => x.id === b), { status: "active", last_error: null }) }
    case "DELETE connections/:id": return s.accounts = s.accounts.filter((x) => x.id !== b), ok
    case "GET members": return s.members
    case "PATCH members/:id": case "DELETE members/:id": {
      const i = s.members.findIndex((m) => m.id === b)
      if (body.role !== "admin" && !s.members.some((m, j) => j !== i && m.role === "admin")) return fail(400, "a workspace needs at least one admin")
      return method === "DELETE" ? s.members.splice(i, 1) : (s.members[i].role = body.role), ok
    }
    case "GET invites": return s.invites
    case "POST invites": return s.invites.unshift({ token_hash: `h${s.nextId++}`, email: body.email, role: body.role, expires_at: ago(-168) }), { url: "http://localhost:3000/invite/made-up" }
    case "DELETE invites/:id": return s.invites = s.invites.filter((x) => x.token_hash !== b), ok
    case "GET tokens": return s.tokens
    case "POST tokens": return s.tokens.unshift({ id: `t${s.nextId++}`, name: body.name, created_at: ago(0), last_used_at: null }), { token: "made-up-token" }
    case "DELETE tokens/:id": return s.tokens = s.tokens.filter((x) => x.id !== b), ok
    case "GET settings": return { runtime: s.runtime, env_present: s.runtime.api_key_env === "OPENAI_API_KEY" }
    case "PUT settings": return s.runtime = body
    case "GET health": return { status: "ok", runtime: s.runtime.runtime, model: s.runtime.model }
  }
  return fail(404, `no fake for ${key}`)
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x")
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  let body = Object.fromEntries(url.searchParams)
  try {
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch {}
  const path = url.pathname.replace(/^\/api/, "")
  const json = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data))
  const who = req.headers.cookie?.match(/fake=(\w+)/)?.[1] ?? ""
  if (!states.has(who)) states.set(who, fresh("own"))
  const state = states.get(who)
  if (path === "/fake") return states.set(who, fresh(body.scenario)), json(200, ok)
  const events = path.match(/^\/runs\/(\w+)\/events$/)
  if (events) return stream(res, state, state.runs[events[1]])
  if (path.startsWith("/documents/")) {
    const doc_id = decodeURIComponent(path.slice(11))
    return DOCS[doc_id] ? json(200, { doc_id, ...DOCS[doc_id] }) : json(404, { error: "no such document" })
  }
  const parts = path.split("/").map(decodeURIComponent).join("/")
  const out = route(state, req.method, parts.startsWith("/connections/flows/") ? "/connections/flows/f1" : parts, body)
  json(out.error && out.status ? out.status : 200, out)
}).listen(PORT, () => console.log(`fake orgbrain API on http://127.0.0.1:${PORT}`))
