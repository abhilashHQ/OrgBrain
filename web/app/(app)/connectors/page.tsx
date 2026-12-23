"use client"

import { useSearchParams } from "next/navigation"
import { Suspense, useCallback, useEffect, useState } from "react"

import { Dot, PageHead, Screen, ServerDown, Skeleton } from "@/components/ob/bits"
import { AppRow, FolderRow } from "@/components/ob/source-card"
import { UploadDrop } from "@/components/ob/upload-drop"
import { appOf } from "@/lib/connect"
import { errorText, NUMBER, plural } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, type Connection, type ConnectorKind, type SourcesOverview } from "@/lib/orgbrain"

const CALLBACK_ERROR: Record<string, string> = {
  invalid_state: "That sign-in link expired.",
  access_denied: "Access was denied.",
}

function CallbackNotice() {
  const query = useSearchParams()
  const error = query.get("error")
  if (error) return <p role="alert" className="er mb-6">{CALLBACK_ERROR[error] ?? "The connection failed."} Try connecting again.</p>
  return query.get("connected") ? <p role="status" className="ok mb-6">Account connected. The first sync is starting.</p> : null
}

export default function ConnectorsPage() {
  const { workspace, role } = useMe()
  const demo = workspace.kind === "demo"
  const showConnections = !demo || role === "admin"
  const [team, setTeam] = useState<{ kinds: ConnectorKind[]; accounts: Connection[] } | null>(null)
  const [teamError, setTeamError] = useState("")
  const [revision, setRevision] = useState(0)
  const reload = () => setRevision((n) => n + 1)
  const [overview, setOverview] = useState<SourcesOverview | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!showConnections) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const [kinds, accounts] = await Promise.all([orgbrain.connectorKinds(), orgbrain.connections()])
        if (!live) return
        setTeam(demo ? {
          kinds: kinds.filter((kind) => kind.kind === "slack"),
          accounts: accounts.filter((account) => account.kind === "slack"),
        } : { kinds, accounts })
        setTeamError("")
      } catch (e) {
        if (live) setTeamError(errorText(e, "Couldn’t load your apps."))
      }
      if (live) timer = setTimeout(refresh, 15000)
    }
    void refresh()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [demo, showConnections, revision])

  const load = useCallback(async () => {
    try {
      const o = await orgbrain.sources()
      setOverview(o)
      setError(false)
      return o
    } catch {
      setError(true)
      return null
    }
  }, [])

  useEffect(() => {
    let live = true
    orgbrain
      .sources()
      .then((o) => live && (setOverview(o), setError(false)))
      .catch(() => live && setError(true))
    return () => {
      live = false
    }
  }, [])

  const waitIndexed = useCallback(async () => {
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      const o = await load()
      const up = o?.connectors.find((c) => c.id === "uploads")
      if (o && o.pending === 0 && up && up.indexed === up.files) return true
    }
    return false
  }, [load])

  const corpus = Object.entries(overview?.corpus ?? {}).sort((a, b) => b[1] - a[1])
  const files = (overview?.connectors ?? []).filter((c) => c.kind === "folder" || c.kind === "uploads")
  const total = corpus.reduce((sum, [, n]) => sum + n, 0) + (team?.accounts.reduce((sum, a) => sum + a.docs_count, 0) ?? 0)
  const appIds = [...new Set(team?.kinds.map((kind) => appOf(kind.kind)))]

  return (
    <Screen>
      <PageHead title="Connectors">
        {demo ? "The Redwood demo comes with its data already indexed. Switch to your own workspace to connect real accounts."
          : "Everything is copied to this machine only, then indexed so I can search and cite it."}
      </PageHead>
      {!demo ? <Suspense><CallbackNotice /></Suspense> : null}
      {error && !overview ? <ServerDown what="connectors" onRetry={() => void load()} />
        : !overview || (!demo && !team && !teamError) ? <Skeleton rows={[44, 80, 30, 52, 76, 36, 48, 70]} /> : (
        <>
          <p className="sum num" role="status">
            <Dot tone={overview.pending ? "run" : "ok"} />
            {plural(total, "document")}. {overview.pending ? `Indexing ${NUMBER.format(overview.pending)} now.` : "The index is up to date."}
          </p>
          {teamError ? (
            <p role="alert" className="er mb-4">
              {teamError}{" "}
              <button type="button" className="lk" onClick={reload}>Try again</button>
            </p>
          ) : null}
          {!demo && team && !appIds.length ? <p className="muted mb-6">No apps are available on this server.</p> : null}
          <ul className="list" aria-label="Apps">
            {demo ? corpus.map(([app, n]) => (
              <AppRow key={app} app={app} demoCount={n} reload={reload}
                kinds={app === "slack" ? team?.kinds : undefined} accounts={app === "slack" ? team?.accounts : undefined} />
            )) : appIds.map((app) => (
              <AppRow key={app} app={app} reload={reload} kinds={team!.kinds.filter((kind) => appOf(kind.kind) === app)}
                accounts={team!.accounts.filter((account) => appOf(account.kind) === app)} />
            ))}
          </ul>
          <h2 className="sh">Files</h2>
          {files.length ? (
            <ul className="list" aria-label="Files">
              {files.map((c) => (
                <FolderRow key={c.id} connector={c} onSynced={() => void load()} />
              ))}
            </ul>
          ) : null}
          <UploadDrop onUploaded={() => void load()} waitIndexed={waitIndexed} />
        </>
      )}
    </Screen>
  )
}
