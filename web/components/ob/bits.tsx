"use client"

import { useState, type ReactNode } from "react"
import { ChevronDown, CircleAlert, Copy } from "lucide-react"

import { initials } from "@/lib/identity"
import type { Role } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

export function Mark() {
  return (
    <svg className="mk" viewBox="0 0 24 24" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path stroke="#2b5cf0" d="M6 12.5a3.2 3.2 0 0 0 0 6.4h7.2v2" />
      <path stroke="#ffc02e" d="M17.6 12.5H6" />
      <path stroke="#f0452f" d="M8 6h9.6a3.2 3.2 0 0 1 0 6.4" />
    </svg>
  )
}

export function Avatar({ name }: { name: string }) {
  return (
    <span className="av" aria-hidden>
      {initials(name)}
    </span>
  )
}

export function Dot({ tone }: { tone: "ok" | "run" | "err" | "off" }) {
  return <i className={cn("dot", tone)} aria-hidden />
}

export function Screen({ children }: { children: ReactNode }) {
  return (
    <div className="mid">
      <div className="bar" />
      <div className="scroll">
        <div className="pg">{children}</div>
      </div>
    </div>
  )
}

export function PageHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="ph">
      <h1>{title}</h1>
      <p>{children}</p>
    </header>
  )
}

/** Grey lines, one per width in percent, while something loads. */
export function Skeleton({ rows }: { rows: number[] }) {
  return (
    <div className="sk" role="status" aria-label="Loading">
      {rows.map((width, i) => (
        <i key={i} style={{ width: `${width}%` }} />
      ))}
    </div>
  )
}

export function Fail({ title, children, action = "Try again", onAction, quiet }: {
  title: string
  children: ReactNode
  action?: string
  onAction?: () => void
  /** For something the reader did on purpose, like stopping an answer. */
  quiet?: boolean
}) {
  return (
    <div className="fail" role={quiet ? undefined : "alert"}>
      <CircleAlert className="i" aria-hidden />
      <div>
        <b>{title}</b>
        <p>{children}</p>
      </div>
      {onAction ? (
        <button type="button" className="btn sec" onClick={onAction}>
          {action}
        </button>
      ) : null}
    </div>
  )
}

export function ServerDown({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <Fail title={`Couldn’t load ${what}`} onAction={onRetry}>
      orgbrain’s server didn’t answer. Check that the API is running, then try again.
    </Fail>
  )
}

export function RoleSelect({ label, role, onChange }: { label: string; role: Role; onChange: (role: Role) => void }) {
  return (
    <span className="sel">
      <select aria-label={label} value={role} onChange={(e) => onChange(e.target.value as Role)}>
        <option value="member">Member</option>
        <option value="admin">Admin</option>
      </select>
      <ChevronDown className="i" aria-hidden />
    </span>
  )
}

export function CopyButton({ value }: { value: string }) {
  const [said, setSaid] = useState("Copy")
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setSaid("Copied")
    } catch {
      setSaid("Select and copy")
    }
  }
  return (
    <button type="button" className="btn sec" onClick={copy}>
      <Copy className="i" aria-hidden />
      <span aria-live="polite">{said}</span>
    </button>
  )
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  return (
    <div className="cp">
      <label>
        {label}
        <input className="mono" readOnly value={value} onFocus={(e) => e.target.select()} />
      </label>
      <CopyButton value={value} />
    </div>
  )
}
