"use client"

import { useSearchParams } from "next/navigation"
import { Suspense, useCallback, useEffect, useState } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { APPS, AppCard, ConnectorRow, Dot, NUMBER, TeamAppCard } from "@/components/ob/source-card"
import { UploadDrop } from "@/components/ob/upload-drop"
import { connectorApp } from "@/lib/connect"
import { useMe } from "@/lib/identity"
import { orgbrain, type Connection, type ConnectorKind, type SourcesOverview } from "@/lib/orgbrain"

const ERROR = "couldn't load connectors. is the api running?"

function CallbackNotice() {
  const query = useSearchParams()
  const error = query.get("error")
  if (error) {
    const message = error === "invalid_state" ? "that sign-in link expired." : error === "access_denied" ? "access denied." : "connection failed."
    return <p role="alert" className="mt-4 text-[14px] text-ob-error-ink">{message} try connecting again.</p>
  }
  return query.get("connected") ? <p role="status" className="mt-4 text-[14px] text-ob-ink-2">account connected.</p> : null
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
  const [error, setError] = useState<string | null>(null)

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
        if (live) setTeamError(e instanceof Error ? e.message : ERROR)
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
      setError(null)
      return o
    } catch {
      setError(ERROR)
      return null
    }
  }, [])

  useEffect(() => {
    let live = true
    orgbrain
      .sources()
      .then((o) => live && setOverview(o))
      .catch(() => live && setError(ERROR))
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

  const corpus = overview?.corpus ?? {}
  const demoSlack = demo && showConnections ? team?.kinds[0] : null
  const countFor = (sources: string[]) => sources.reduce((n, s) => n + (corpus[s] ?? 0), 0)
  const total = Object.values(corpus).reduce((a, b) => a + b, 0) + (team?.accounts.reduce((sum, a) => sum + a.docs_count, 0) ?? 0)
  const live = demo ? APPS.filter((a) => countFor(a.sources) > 0).length
    : new Set(team?.accounts.filter((a) => a.docs_count > 0).map((a) => connectorApp(a.kind))).size
  const teamApps = new Set(team?.kinds.map((kind) => connectorApp(kind.kind)))
  const appCount = demo ? APPS.length : teamApps.size
  const ready = overview && (demo || team)
  const files = (overview?.connectors ?? []).filter((c) => c.kind === "folder" || c.kind === "uploads")
  const apps = [...APPS].sort((a, b) => Number(countFor(b.sources) > 0) - Number(countFor(a.sources) > 0))

  return (
    <div className="mx-auto w-full max-w-[880px] px-6 pt-14 pb-16">
      <h1>connectors</h1>
      <p className="mt-2 max-w-[560px] text-ob-ink-2">
        sync your apps into the brain. everything is copied to this machine only, then indexed so orgbrain can search and cite it.
      </p>
      {error ? <p className="mt-6 text-ob-muted">{error}</p> : null}
      {!demo ? <Suspense><CallbackNotice /></Suspense> : null}

      <dl className="mt-7 grid grid-cols-3 gap-2.5 max-sm:grid-cols-1">
        <div className="ob-card px-4 py-3">
          <dt className="ob-mono text-ob-muted">documents</dt>
          <dd className="mt-0.5 text-[22px] font-medium tracking-[-0.02em] tabular-nums">{ready ? NUMBER.format(total) : "–"}</dd>
        </div>
        <div className="ob-card px-4 py-3">
          <dt className="ob-mono text-ob-muted">apps with data</dt>
          <dd className="mt-0.5 text-[22px] font-medium tracking-[-0.02em] tabular-nums">{ready ? `${live} of ${appCount}` : "–"}</dd>
        </div>
        <div className="ob-card px-4 py-3">
          <dt className="ob-mono text-ob-muted">index</dt>
          <dd className="mt-0.5 flex items-center gap-2 text-[22px] font-medium tracking-[-0.02em]" role="status">
            {overview ? (
              <>
                <Dot tone={overview.pending ? "run" : "ok"} />
                {overview.pending ? `${overview.pending} waiting` : "up to date"}
              </>
            ) : (
              "–"
            )}
          </dd>
        </div>
      </dl>

      <section className="mt-9" aria-labelledby="apps">
        <h2 id="apps" className="text-[15px] font-medium">
          apps
        </h2>
        {teamError ? (
          <p role="alert" className="mt-3 text-[14px] text-ob-error-ink">
            {teamError} <button className="ml-2 underline" onClick={reload}>retry</button>
          </p>
        ) : null}
        {!demo && !teamError && !team?.kinds.length ? (
          <p className="ob-meta mt-3">{team ? "no apps are available on this server." : "loading apps…"}</p>
        ) : null}
        <ul className="mt-3 grid grid-cols-2 gap-3 max-md:grid-cols-1" aria-label="apps">
          {demo ? apps.map((a) => a.id === "slack" && demoSlack ? (
            <TeamAppCard key={a.id} appId={a.id} kinds={[demoSlack]} accounts={team?.accounts ?? []} reload={reload} demoCount={countFor(a.sources)} />
          ) : (
            <AppCard key={a.id} app={a} count={countFor(a.sources)} />
          )) : team && [...teamApps].map((appId) => (
            <TeamAppCard key={appId} appId={appId} kinds={team.kinds.filter((kind) => connectorApp(kind.kind) === appId)}
              accounts={team.accounts} reload={reload} />
          ))}
        </ul>
      </section>

      <section className="mt-10" aria-labelledby="files">
        <h2 id="files" className="text-[15px] font-medium">
          files
        </h2>
        <p className="mt-1 text-[13px] text-ob-ink-2">folders on this machine and anything you upload.</p>
        {files.length ? (
          <ul className="ob-card mt-3 px-4">
            {files.map((c) => (
              <ConnectorRow key={c.id} connector={c} onSynced={() => void load()} />
            ))}
          </ul>
        ) : null}
        <div className="mt-3">
          <UploadDrop onUploaded={() => void load()} waitIndexed={waitIndexed} />
        </div>
      </section>

      <div className="mt-10 flex items-center gap-3.5 rounded-[18px] border border-dashed border-[#dcdce0] px-4 py-3.5 text-[13px] text-ob-ink-2">
        <span className="flex gap-1.5">
          {["notion", "linear", "github", "hubspot"].map((s) => (
            <AppIcon key={s} source={s} size={15} />
          ))}
        </span>
        <p>
          <span className="font-medium text-ob-ink">actions over mcp, soon.</span> let orgbrain file the linear issue or draft the reply, not
          just find things.
        </p>
      </div>
    </div>
  )
}
