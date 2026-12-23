"use client"

import { Bookmark, ChevronRight, FileText, Hash, LoaderCircle, Search, Users, Wrench, type LucideIcon } from "lucide-react"
import { useState } from "react"

import { stepSummary, type StepLine } from "@/lib/steps"

const ICONS: Record<string, LucideIcon> = {
  search: Search,
  lookup: Hash,
  read_doc: FileText,
  find_people: Users,
  propose_memory: Bookmark,
}

function Line({ step }: { step: StepLine }) {
  const Icon = ICONS[step.tool] ?? Wrench
  return (
    <li className="st">
      <Icon className="i" aria-hidden />
      <span className="t">{step.text}</span>
      {step.state === "failed" ? <span className="er">failed</span> : null}
      {step.state === "running" ? <LoaderCircle className="i spin" aria-hidden />
        : step.detail ? <span className="faint whitespace-nowrap">{step.detail}</span> : null}
    </li>
  )
}

export function Steps({ steps, running, thinking, seconds }: {
  steps: StepLine[]
  running: boolean
  thinking: boolean
  seconds?: number
}) {
  const [open, setOpen] = useState(false)
  if (running) {
    const busy = steps.some((s) => s.state === "running")
    return (
      <ul className="live" aria-live="polite">
        {steps.map((s) => (
          <Line key={s.id} step={s} />
        ))}
        {thinking && !busy ? (
          <li className="st">
            <LoaderCircle className="i spin" aria-hidden />
            Thinking
          </li>
        ) : null}
      </ul>
    )
  }
  if (!steps.length) return null
  return (
    <div className="steps" data-open={open || undefined}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-role="steps-toggle">
        {stepSummary(steps)}
        {seconds !== undefined ? ` in ${Math.max(1, Math.round(seconds))} seconds` : null}
        <ChevronRight className="i chev" aria-hidden />
      </button>
      {open ? (
        <ul>
          {steps.map((s) => (
            <Line key={s.id} step={s} />
          ))}
        </ul>
      ) : null}
    </div>
  )
}
