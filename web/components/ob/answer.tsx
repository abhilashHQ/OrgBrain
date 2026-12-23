"use client"

import { marked } from "marked"
import { useMemo, useState, type MouseEvent } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { Prose } from "@/components/ob/markdown"
import type { Citation } from "@/lib/orgbrain"
import { numberCitations, refsIn, stripRefs } from "@/lib/refs"
import { sourceName } from "@/lib/sources"

export type OpenDoc = (citation: Citation, trigger: HTMLElement | null) => void

/** The answer as plain paragraphs, then a row per cited document. A paragraph that cites something opens its document. */
export function Answer({ text, citations, unknownRefs = [], openDocId, onOpen }: {
  text: string
  citations: Citation[]
  unknownRefs?: string[]
  /** The document open next to the answer, if any. */
  openDocId?: string
  onOpen: OpenDoc
}) {
  const [picked, setPicked] = useState<number | null>(null)
  const { blocks, cited } = useMemo(() => {
    const numbers = numberCitations(text, citations)
    const known = new Map(citations.filter((c) => !unknownRefs.includes(c.ref)).map((c) => [c.ref, c]))
    return {
      blocks: marked.lexer(text).filter((token) => token.type !== "space").map((token) => ({
        body: stripRefs(token.raw),
        docs: refsIn(token.raw).flatMap((ref) => known.get(ref) ?? []),
      })),
      cited: [...known.values()].sort((a, b) => numbers.get(a.ref)! - numbers.get(b.ref)!),
    }
  }, [text, citations, unknownRefs])

  function open(i: number, trigger: HTMLElement | null) {
    setPicked(i)
    onOpen(blocks[i].docs[0], trigger)
  }

  function onBlockClick(event: MouseEvent<HTMLDivElement>, i: number) {
    if ((event.target as HTMLElement).closest("a, button, pre") || window.getSelection()?.toString()) return
    open(i, event.currentTarget.querySelector("button"))
  }

  return (
    <>
      <div data-role="answer">
        {blocks.map(({ body, docs }, i) => docs.length ? (
          <div key={i} className="claim in" data-refs={docs.length} onClick={(e) => onBlockClick(e, i)}
            data-on={(picked === i && docs[0].doc_id === openDocId) || undefined}>
            <Prose>{body}</Prose>
            <button type="button" className="btn sec" onClick={(e) => open(i, e.currentTarget)}>
              Open {docs[0].title}
            </button>
          </div>
        ) : (
          <div key={i} className="claim in">
            <Prose>{body}</Prose>
          </div>
        ))}
      </div>
      {cited.length ? (
        <ul className="srcs" aria-label="Sources">
          {cited.map((c) => (
            <li key={c.ref}>
              <button type="button" className="src w-full" data-cite={c.ref} data-source={c.source}
                aria-pressed={c.doc_id === openDocId}
                onClick={(e) => {
                  setPicked(null)
                  onOpen(c, e.currentTarget)
                }}>
                <AppIcon source={c.source} />
                <span className="t grow">{c.title}</span>
                <span className="faint">{sourceName(c.source)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta">No sources found for this.</p>
      )}
    </>
  )
}
