import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { matchingRepos, RepoPicker, toggleRepo } from "@/components/ob/repo-picker"
import { appOf } from "@/lib/connect"
import { createOrgbrain } from "@/lib/orgbrain"

describe("GitHub repo picker", () => {
  it("offers repo selection on the shared GitHub card", () => {
    expect(["github", "github_pat"].map(appOf)).toEqual(["github", "github"])
    expect(renderToStaticMarkup(createElement(RepoPicker, { id: "c", onSaved: vi.fn(), onClose: vi.fn() }))).toContain("including private ones")
  })

  it("keeps hidden selections when searching and allows clearing every repo", () => {
    const repos = ["org/api", "other/Web"]
    expect(matchingRepos(repos, " WEB ")).toEqual(["other/Web"])
    expect(matchingRepos(repos, "org/")).toEqual(["org/api"])
    expect(matchingRepos(repos, "missing")).toEqual([])
    const selected = toggleRepo(["org/api"], "other/Web")
    expect(selected).toEqual(repos)
    expect(toggleRepo(toggleRepo(selected, "org/api"), "other/Web")).toEqual([])
  })

  it("loads saved choices and puts the new list on the same connection", async () => {
    const options = { repos: ["org/a", "org/b"], selected: ["org/a"] }
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(options)).mockResolvedValueOnce(Response.json({ ok: true }))
    const api = createOrgbrain({ fetch })
    expect(await api.repoOptions("a/b")).toEqual(options)
    await api.saveRepos("a/b", [])
    expect(fetch.mock.calls[0][0]).toBe("/api/connections/a%2Fb/options")
    expect(fetch.mock.calls[1][0]).toBe("/api/connections/a%2Fb/config")
    expect(fetch.mock.calls[1][1].method).toBe("PUT")
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ repos: [] })
  })
})
