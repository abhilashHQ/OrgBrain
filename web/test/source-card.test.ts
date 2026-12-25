import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { TeamAppCard } from "@/components/ob/source-card"
import { createOrgbrain, type ConnectorKind } from "@/lib/orgbrain"

vi.mock("@/lib/identity", () => ({ useMe: () => ({ role: "admin" }) }))

it("shows which atlassian products are enabled", async () => {
  const note = "jira enabled, confluence unavailable (status 404)"
  const row = { id: "c", kind: "atlassian", scope: "workspace", account_label: "redwood.atlassian.net", status: "active", docs_count: 2, lanes: {} }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json([{ ...row, note }, { ...row, id: "d", note: null }]))
  const accounts = await createOrgbrain({ fetch }).connections()
  const kind: ConnectorKind = { kind: "atlassian", auth: "token", configured: true, scopes: ["workspace"], fields: [] }
  const html = renderToStaticMarkup(createElement(TeamAppCard, { appId: "atlassian", kinds: [kind], accounts, reload: vi.fn() }))
  expect(html).toContain("jira and confluence")
  expect(html.split(note)).toHaveLength(2)
})
