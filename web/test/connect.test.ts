import { afterEach, describe, expect, it, vi } from "vitest"

import { connectorApp, connectScopes, watchDevice } from "@/lib/connect"
import { createOrgbrain, type ConnectorKind, type Device, type Flow } from "@/lib/orgbrain"

const kind: ConnectorKind = {
  kind: "test", auth: "token", configured: true, scopes: ["workspace", "personal"],
  fields: [{ name: "token", label: "token", secret: true, help: "paste here" }],
}
const connection = {
  id: "c", kind: "test", scope: "personal", account_label: "demo", status: "active", docs_count: 2,
  lanes: { incremental: { last_ok_at: null } },
}
const device: Device = {
  type: "device", flow_id: "abc", user_code: "1234", verification_uri: "https://test/verify", interval: 2, expires_in: 10,
}

describe("connector client", () => {
  it("uses the three start responses and sends only the selected scope and fields", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json([kind]))
      .mockResolvedValueOnce(Response.json([connection]))
      .mockResolvedValueOnce(Response.json({ type: "connected", connection }))
      .mockResolvedValueOnce(Response.json({ type: "redirect", url: "https://test/auth" }))
      .mockResolvedValueOnce(Response.json(device))
      .mockResolvedValueOnce(Response.json({ status: "connected", connection }))
    const api = createOrgbrain({ fetch })
    expect(await api.connectorKinds()).toEqual([kind])
    expect(await api.connections()).toEqual([connection])
    expect(await api.connect("test", "personal", { token: "paste" })).toEqual({ type: "connected", connection })
    expect(await api.connect("oauth", "workspace")).toEqual({ type: "redirect", url: "https://test/auth" })
    expect(await api.reconnect("c")).toEqual(device)
    expect(await api.connectionFlow("abc")).toEqual({ status: "connected", connection })
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/connectors/kinds", "/api/connections", "/api/connections", "/api/connections",
      "/api/connections/c/reconnect", "/api/connections/flows/abc",
    ])
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ kind: "test", scope: "personal", fields: { token: "paste" } })
    expect(JSON.parse(fetch.mock.calls[4][1].body)).toEqual({})
  })

  it("routes actions to the existing account and propagates offline errors", async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true }))
    const api = createOrgbrain({ fetch })
    for (const action of ["sync", "pause", "resume"] as const) await api.connectionAction("a/b", action)
    await api.disconnect("a/b")
    expect(fetch.mock.calls).toEqual([
      ["/api/connections/a%2Fb/sync", { method: "POST" }],
      ["/api/connections/a%2Fb/pause", { method: "POST" }],
      ["/api/connections/a%2Fb/resume", { method: "POST" }],
      ["/api/connections/a%2Fb", { method: "DELETE" }],
    ])
    fetch.mockResolvedValueOnce(Response.json({ detail: "sync engine offline" }, { status: 503 }))
    await expect(api.connections()).rejects.toMatchObject({ message: "sync engine offline", status: 503 })
  })

  it("rejects non-web redirects", async () => {
    const api = createOrgbrain({ fetch: async () => Response.json({ type: "redirect", url: "javascript:void(0)" }) })
    await expect(api.connect("oauth", "personal")).rejects.toThrow()
  })
})

describe("connect dialog", () => {
  afterEach(() => { vi.useRealTimers() })

  it("only offers permitted scopes", () => {
    expect(connectScopes(kind, "admin")).toEqual(["workspace", "personal"])
    expect(connectScopes(kind, "member")).toEqual(["personal"])
    expect(connectScopes({ ...kind, scopes: ["workspace"] }, "member")).toEqual([])
    expect(connectScopes({ ...kind, scopes: ["personal"] }, "admin")).toEqual(["personal"])
  })

  it("groups Google accounts with workspace access only for Drive admins", () => {
    const gmail: ConnectorKind = { ...kind, kind: "gmail", scopes: ["personal"] }
    const drive: ConnectorKind = { ...kind, kind: "google_drive", scopes: ["personal", "workspace"] }
    expect([gmail, drive].map((source) => connectorApp(source.kind))).toEqual(["google", "google"])
    expect(connectScopes(gmail, "admin")).toEqual(["personal"])
    expect(connectScopes(gmail, "member")).toEqual(["personal"])
    expect(connectScopes(drive, "member")).toEqual(["personal"])
    expect(connectScopes(drive, "admin")).toEqual(["personal", "workspace"])
  })

  it.each(["connected", "failed", "expired"] as const)("stops after %s", async (status) => {
    vi.useFakeTimers()
    const poll = vi.fn().mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status })
    const done = vi.fn()
    watchDevice(device, poll, done)
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(12000)
    expect(poll).toHaveBeenCalledTimes(2)
    expect(done).toHaveBeenCalledExactlyOnceWith({ status })
  })

  it("expires locally even with an outstanding poll", async () => {
    vi.useFakeTimers()
    const done = vi.fn()
    const poll = vi.fn(() => new Promise<Flow>(() => {}))
    watchDevice(device, poll, done)
    await vi.advanceTimersByTimeAsync(10000)
    expect(poll).toHaveBeenCalledOnce()
    expect(done).toHaveBeenCalledExactlyOnceWith({ status: "expired" })
  })

  it("continues after a network interruption without starting another device flow", async () => {
    vi.useFakeTimers()
    const poll = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce({ status: "connected" })
    const done = vi.fn()
    watchDevice(device, poll, done)
    await vi.advanceTimersByTimeAsync(5000)
    expect(poll).toHaveBeenCalledTimes(2)
    expect(done).toHaveBeenCalledExactlyOnceWith({ status: "connected" })
  })

  it("cancels an in-flight poll on close", async () => {
    vi.useFakeTimers()
    const done = vi.fn()
    const poll = vi.fn((_id: string, signal?: AbortSignal) => new Promise<Flow>((_, reject) => signal?.addEventListener("abort", () => reject())))
    const close = watchDevice(device, poll, done)
    await vi.advanceTimersByTimeAsync(2000)
    close()
    await vi.advanceTimersByTimeAsync(12000)
    expect(poll.mock.calls[0][1]?.aborted).toBe(true)
    expect(done).not.toHaveBeenCalled()
  })
})
