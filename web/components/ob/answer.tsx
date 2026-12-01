"use client"

import { useMemo } from "react"
import type { Components } from "react-markdown"

import { Critter, critterFor } from "@/components/cast/cast"
import { Markdown } from "@/components/ui/markdown"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Citation } from "@/lib/orgbrain"
import { linkRefs, numberCitations } from "@/lib/refs"
import { sourceName } from "@/lib/sources"

export const PROSE =
  "min-w-0 break-words text-[15.5px] leading-[1.75] [&_a]:underline [&_a]:underline-offset-2 [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-[18px] [&_h1]:font-medium [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:font-medium [&_h3]:mt-3 [&_h3]:font-medium [&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_strong]:font-medium [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_table]:my-3 [&_td]:border-t [&_td]:border-ob-line [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left"

const TIP = "ob max-w-xs rounded-[14px] bg-ob-ink px-3 py-1.5 text-[12.5px] leading-snug text-white"

export type OpenDoc = (citation: Citation, trigger: HTMLElement | null) => void

function Chip({ n, citation, onOpen }: { n: number; citation?: Citation; onOpen: OpenDoc }) {
  if (!citation) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={<span />}
          className="ob-mono mx-0.5 inline-flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-ob-panel px-1.5 align-[1px] text-[11px] text-ob-muted tabular-nums"
          aria-label={`citation ${n}, not retrieved`}
        >
          {n}
        </TooltipTrigger>
        <TooltipContent className={TIP}>orgbrain cited something it didn&apos;t retrieve</TooltipContent>
      </Tooltip>
    )
  }
  const c = critterFor(citation.source)
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" />}
        data-cite={citation.ref}
        data-source={citation.source}
        onClick={(e) => onOpen(citation, e.currentTarget)}
        aria-label={`citation ${n}: ${sourceName(citation.source)}, ${citation.title}`}
        style={{ backgroundColor: c.wash, color: c.ink }}
        className="ob-mono mx-0.5 inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-full pr-1.5 pl-1 align-[1px] text-[11px] font-medium tabular-nums hover:outline-1 hover:outline-current"
      >
        <Critter source={citation.source} size={13} />
        {n}
      </TooltipTrigger>
      <TooltipContent className={TIP}>
        <span>
          <span className="opacity-70">{sourceName(citation.source)}</span> {citation.title}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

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
  const numbers = useMemo(() => numberCitations(text, citations), [text, citations])
  const body = useMemo(() => linkRefs(text, numbers), [text, numbers])
  const byRef = useMemo(() => new Map(citations.map((c) => [c.ref, c])), [citations])
  const unknown = useMemo(() => new Set(unknownRefs), [unknownRefs])
  const components = useMemo<Partial<Components>>(
    () => ({
      a({ href, children }) {
        const target = typeof href === "string" ? href : ""
        if (target.startsWith("#cite-")) {
          const ref = target.slice("#cite-".length)
          const c = unknown.has(ref) ? undefined : byRef.get(ref)
          return <Chip n={numbers.get(ref) ?? 0} citation={c} onOpen={onOpen} />
        }
        return (
          <a href={target} target="_blank" rel="noreferrer">
            {children}
          </a>
        )
      },
    }),
    [byRef, numbers, onOpen, unknown],
  )
  const cited = citations.filter((c) => numbers.has(c.ref)).sort((a, b) => numbers.get(a.ref)! - numbers.get(b.ref)!)

  return (
    <div className="flex flex-col gap-3">
      <div className={PROSE} data-role="answer">
        <Markdown components={components}>{body}</Markdown>
      </div>
      {cited.length ? (
        <div className="flex flex-col gap-2">
          <p className="ob-mono text-ob-muted">sources</p>
          <ul className="flex flex-wrap gap-2" aria-label="sources">
            {cited.map((c) => {
              const who = critterFor(c.source)
              return (
                <li key={c.ref} className="min-w-0">
                  <button
                    type="button"
                    onClick={(e) => onOpen(c, e.currentTarget)}
                    data-source={c.source}
                    className="ob-pill flex max-w-[360px] items-center gap-2 bg-ob-panel py-1 pr-3.5 pl-1.5 text-[13.5px] hover:bg-ob-line"
                  >
                    <span className="inline-grid size-6 shrink-0 place-items-center rounded-full" style={{ backgroundColor: who.wash }}>
                      <Critter source={c.source} size={16} />
                    </span>
                    <span className="ob-mono shrink-0 tabular-nums" style={{ color: who.ink }}>
                      {numbers.get(c.ref)} {sourceName(c.source)}
                    </span>
                    <span className="truncate text-ob-ink">{c.title}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        <p className="ob-mono text-ob-muted">no sources found for this</p>
      )}
    </div>
  )
}
