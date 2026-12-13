"use client"

import { useState } from "react"

import { AppTile } from "@/components/ob/app-icon"
import { relativeTime } from "@/lib/format"
import { orgbrain, type SourcesOverview, type SyncReport } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

export const NUMBER = new Intl.NumberFormat("en-US")

export type App = {
  id: string
  name: string
  /** Corpus source ids this app fills. */
  sources: string[]
  syncs: string
  /** How a self-hoster connects it, from the connector plan. */
  how: string
}

export const APPS: App[] = [
  { id: "slack", name: "slack", sources: ["slack"], syncs: "public channels and threads the bot is in.", how: "app manifest" },
  { id: "google", name: "gmail and drive", sources: ["gmail", "google_drive"], syncs: "mail, docs, sheets and slides you can open.", how: "google sign-in" },
  { id: "github", name: "github", sources: ["github"], syncs: "issues, prs, discussions and readmes.", how: "device code" },
  { id: "linear", name: "linear", sources: ["linear"], syncs: "issues, projects and comments.", how: "api key" },
  { id: "notion", name: "notion", sources: ["notion"], syncs: "pages your integration is shared on.", how: "integration token" },
  { id: "atlassian", name: "jira and confluence", sources: ["jira", "confluence"], syncs: "tickets, spaces and pages.", how: "api token" },
  { id: "hubspot", name: "hubspot", sources: ["hubspot"], syncs: "companies, contacts and deal notes.", how: "private app token" },
  { id: "fireflies", name: "fireflies", sources: ["fireflies"], syncs: "meeting transcripts and summaries.", how: "api key" },
]

export function Dot({ tone }: { tone: "ok" | "run" | "err" | "off" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-[7px] shrink-0 rounded-full",
        tone === "ok" && "bg-ob-ok",
        tone === "run" && "bg-ob-pending",
        tone === "err" && "bg-ob-error",
        tone === "off" && "bg-ob-off",
      )}
    />
  )
}

export function AppCard({ app, count }: { app: App; count: number }) {
  const has = count > 0
  return (
    <li className="ob-card flex items-start gap-3.5 p-4" data-app-card={app.id} data-source={app.sources[0]}>
      <AppTile sources={app.sources} size={42} />
      <div className="min-w-0 flex-1">
        <p className="text-[14.5px] font-medium">{app.name}</p>
        <p className="mt-0.5 text-[12.5px] leading-snug text-ob-ink-2">{app.syncs}</p>
        <p className="ob-mono mt-2.5 flex items-center gap-2 text-ob-muted">
          <Dot tone={has ? "ok" : "off"} />
          {has ? `${NUMBER.format(count)} docs · redwood demo data` : "not connected"}
          {!has ? <span className="rounded-full border border-dashed border-ob-line px-2 leading-[18px]">{app.how}</span> : null}
        </p>
      </div>
      {has ? null : (
        <span
          className="ob-pill shrink-0 border border-ob-line px-3 text-[12px] leading-7 text-ob-muted"
          title="connecting your own account lands with the connector framework"
        >
          soon
        </span>
      )}
    </li>
  )
}

type Connector = SourcesOverview["connectors"][number]

export function ConnectorRow({ connector, onSynced }: { connector: Connector; onSynced: () => void }) {
  const [report, setReport] = useState<SyncReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const sync = async () => {
    setBusy(true)
    setError(null)
    try {
      setReport(await orgbrain.sync(connector.id))
      setTimeout(() => setReport(null), 4000)
      onSynced()
    } catch (e) {
      setError(e instanceof Error ? e.message : "sync failed")
    } finally {
      setBusy(false)
    }
  }

  const behind = connector.indexed < connector.files
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ob-line py-3 first:border-t-0" data-connector={connector.id}>
      <AppTile sources={["files"]} size={34} />
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-medium">{connector.id === "uploads" ? "uploads" : connector.id}</p>
        <p className="ob-mono truncate text-ob-muted">{connector.path ?? connector.kind}</p>
      </div>
      <p className="ob-mono flex items-center gap-2 text-ob-muted tabular-nums">
        <Dot tone={busy || behind ? "run" : "ok"} />
        {connector.indexed} of {connector.files} indexed
        {connector.last_synced_at ? ` · ${relativeTime(connector.last_synced_at)}` : ""}
      </p>
      {connector.kind === "folder" ? (
        <div className="flex w-[140px] justify-end">
          {report ? (
            <span className="ob-mono text-ob-muted tabular-nums" role="status">
              +{report.added} ~{report.updated} -{report.deleted}
            </span>
          ) : (
            <button
              type="button"
              onClick={sync}
              disabled={busy}
              className="ob-pill border border-ob-line px-3 text-[12.5px] leading-7 hover:bg-ob-side disabled:opacity-50"
            >
              {busy ? "syncing" : "sync now"}
            </button>
          )}
        </div>
      ) : null}
      {error ? <p className="w-full text-[13px] text-ob-error-ink">{error}</p> : null}
    </li>
  )
}
