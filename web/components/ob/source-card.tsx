"use client"

import { useState } from "react"

import { Avatar, Critter, critterFor } from "@/components/cast/cast"
import { relativeTime } from "@/lib/format"
import { orgbrain, type SourcesOverview, type SyncReport } from "@/lib/orgbrain"
import { SOURCE_HELP, sourceName } from "@/lib/sources"

const NUMBER = new Intl.NumberFormat("en-US")

export function SourceCard({ source, count }: { source: string; count: number }) {
  const who = critterFor(source)
  return (
    <li className="ob-panel flex flex-col gap-1 p-5" data-source={source}>
      <div className="flex items-center gap-2.5">
        <span className="inline-grid size-9 place-items-center rounded-[28%]" style={{ backgroundColor: who.wash }}>
          <Critter source={source} size={24} />
        </span>
        <p className="ob-mono text-[13px]" style={{ color: who.ink }}>
          {sourceName(source)}
        </p>
      </div>
      <p className="mt-2 text-[32px] leading-tight font-medium tracking-[-0.04em] tabular-nums">{NUMBER.format(count)}</p>
      <p className="text-[13.5px] leading-snug text-ob-ink-2">{SOURCE_HELP[source] ?? "documents"}</p>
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

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ob-line py-3.5 first:border-t-0" data-connector={connector.id}>
      <Avatar
        source={connector.kind}
        status={busy ? "live" : connector.indexed < connector.files ? "waiting" : "idle"}
        size={36}
      />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium">{connector.id === "uploads" ? "uploads" : connector.id}</p>
        {connector.path ? <p className="ob-mono truncate text-ob-muted">{connector.path}</p> : <p className="ob-mono text-ob-muted">{connector.kind}</p>}
      </div>
      <p className="ob-mono text-ob-muted">
        {connector.last_synced_at ? `last synced ${relativeTime(connector.last_synced_at)}` : "never synced"}
      </p>
      <p className="ob-mono text-ob-muted tabular-nums">
        {connector.indexed} of {connector.files} indexed
      </p>
      {connector.kind === "folder" ? (
        <div className="flex w-[150px] justify-end">
          {report ? (
            <span className="ob-mono text-ob-muted tabular-nums" role="status">
              +{report.added} updated {report.updated} removed {report.deleted}
            </span>
          ) : (
            <button
              type="button"
              onClick={sync}
              disabled={busy}
              className="ob-pill bg-ob-panel px-4 text-[13.5px] leading-8 hover:bg-ob-line disabled:opacity-50"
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
