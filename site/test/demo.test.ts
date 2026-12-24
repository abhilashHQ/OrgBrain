import { describe, expect, it } from "vitest"

import { APP_IDS } from "../lib/colors"
import { DEMO_DOCS, TOTAL, TURNS } from "../lib/demo"
import docs from "../lib/demo-docs.json"

describe("demo data", () => {
  it("has the text of every document it cites or reads", () => {
    const used = TURNS.flatMap((t) => [...t.answer.map((a) => a.doc), ...t.steps.flatMap(([kind, id]) => (kind === "read" ? [id] : []))])
    for (const id of new Set(used)) expect(docs[id as keyof typeof docs]?.content.length, id).toBeGreaterThan(500)
    expect(Object.keys(docs).sort()).toEqual(Object.keys(DEMO_DOCS).sort())
  })

  it("has a line colour for every cited app", () => {
    for (const { source } of Object.values(DEMO_DOCS)) expect(APP_IDS).toContain(source)
  })

  it("adds up to the whole corpus", () => {
    expect(TOTAL).toBe(511962)
  })
})
