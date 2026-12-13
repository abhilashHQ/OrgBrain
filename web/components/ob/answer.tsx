"use client"

import { useMemo } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { Markdown } from "@/components/ui/markdown"
import type { Citation } from "@/lib/orgbrain"
import { numberCitations, stripRefs } from "@/lib/refs"
import { sourceName } from "@/lib/sources"

export const PROSE =
  "min-w-0 break-words text-[15px] leading-[1.7] [&_a]:underline [&_a]:underline-offset-2 [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-[17px] [&_h1]:font-medium [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:font-medium [&_h3]:mt-3 [&_h3]:font-medium [&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_strong]:font-medium [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_table]:my-3 [&_td]:border-t [&_td]:border-ob-line [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left"

export type OpenDoc = (citation: Citation, trigger: HTMLElement | null) => void

/** The answer as clean prose, then one row of the documents it cited, each with its app logo. */
export function Answer({
  text,
  citations,
  unknownRefs = [],
  onOpen,
}: {
  text: string
  citations: Citation[]
  unknownRefs?: string[]
  onOpen: OpenDoc
}) {
  const body = useMemo(() => stripRefs(text), [text])
  const cited = useMemo(() => {
    const numbers = numberCitations(text, citations)
    const unknown = new Set(unknownRefs)
    return citations
      .filter((c) => numbers.has(c.ref) && !unknown.has(c.ref))
      .sort((a, b) => numbers.get(a.ref)! - numbers.get(b.ref)!)
  }, [text, citations, unknownRefs])

  return (
    <div className="flex flex-col gap-2">
      <div className={PROSE} data-role="answer">
        <Markdown>{body}</Markdown>
      </div>
      {cited.length ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5 border-t border-ob-line pt-3" aria-label="sources">
          {cited.map((c) => (
            <li key={c.ref} className="min-w-0">
              <button
                type="button"
                onClick={(e) => onOpen(c, e.currentTarget)}
                data-cite={c.ref}
                data-source={c.source}
                title={`${sourceName(c.source)}: ${c.title}`}
                className="flex max-w-[300px] items-center gap-1.5 text-[12.5px] text-ob-ink-2 underline decoration-ob-line underline-offset-[3px] hover:text-ob-ink hover:decoration-current"
              >
                <AppIcon source={c.source} size={14} />
                <span className="truncate">{c.title}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ob-meta">no sources found for this</p>
      )}
    </div>
  )
}
