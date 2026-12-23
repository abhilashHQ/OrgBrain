import { plural } from "@/lib/format"
import { sourceName } from "@/lib/sources"

export type StepLine = {
  id: number
  tool: string
  text: string
  detail?: string
  state: "running" | "done" | "failed"
  memoryId?: number
}

const MAX = 60

function quoted(v: unknown): string | undefined {
  if (typeof v !== "string" || !v.trim()) return undefined
  const s = v.trim().replace(/\s+/g, " ")
  return s.length > MAX ? `${s.slice(0, MAX)}…` : s
}

/** One readable line per MCP tool call (tools from src/orgbrain/mcp_server.py). */
export function stepText(
  tool: string,
  args: Record<string, unknown>,
): { text: string; detail?: string } {
  switch (tool) {
    case "search": {
      const q = quoted(args.query)
      const sources = Array.isArray(args.sources) ? args.sources.map((s) => sourceName(String(s))) : []
      return { text: q ? `Searched for “${q}”` : "Searched", detail: sources.length ? `in ${sources.join(", ")}` : undefined }
    }
    case "lookup": {
      const q = quoted(args.phrase)
      return { text: q ? `Looked up the exact phrase “${q}”` : "Looked up a phrase" }
    }
    case "read_doc":
      return { text: "Read a document" }
    case "find_people": {
      const q = quoted(args.query)
      return { text: q ? `Looked for people: “${q}”` : "Looked for people" }
    }
    case "propose_memory":
      return { text: "Proposed a note" }
    default:
      return { text: sourceName(tool) }
  }
}

/** "Searched 6 times, read 2 documents" for the collapsed step list. */
export function stepSummary(steps: StepLine[]): string {
  const n = (tool: string) => steps.filter((s) => s.tool === tool).length
  const parts: string[] = []
  const searched = n("search") + n("lookup")
  if (searched) parts.push(`searched ${plural(searched, "time")}`)
  if (n("read_doc")) parts.push(`read ${plural(n("read_doc"), "document")}`)
  if (n("find_people")) parts.push(`looked for people ${plural(n("find_people"), "time")}`)
  if (n("propose_memory")) parts.push("proposed a note")
  const other = steps.length - searched - n("read_doc") - n("find_people") - n("propose_memory")
  if (other) parts.push(`took ${plural(other, "other step")}`)
  const line = parts.join(", ") || "no tools used"
  return line.charAt(0).toUpperCase() + line.slice(1)
}
