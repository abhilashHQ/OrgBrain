"use client"

import { useCallback, useEffect, useState } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { APPS, AppCard, ConnectorRow, Dot, NUMBER } from "@/components/ob/source-card"
import { UploadDrop } from "@/components/ob/upload-drop"
import { orgbrain, type SourcesOverview } from "@/lib/orgbrain"

const ERROR = "couldn't load connectors. is the api running?"

export default function ConnectorsPage() {
  const [overview, setOverview] = useState<SourcesOverview | null>(null)
  const [error, setError] = useState<string | null>(null)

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
  const countFor = (sources: string[]) => sources.reduce((n, s) => n + (corpus[s] ?? 0), 0)
  const total = Object.values(corpus).reduce((a, b) => a + b, 0)
  const live = APPS.filter((a) => countFor(a.sources) > 0).length
  const files = (overview?.connectors ?? []).filter((c) => c.kind === "folder" || c.kind === "uploads")
  const apps = [...APPS].sort((a, b) => Number(countFor(b.sources) > 0) - Number(countFor(a.sources) > 0))

  return (
    <div className="mx-auto w-full max-w-[880px] px-6 pt-14 pb-16">
      <h1>connectors</h1>
      <p className="mt-2 max-w-[560px] text-ob-ink-2">
        sync your apps into the brain. everything is copied to this machine only, then indexed so orgbrain can search and cite it.
      </p>
      {error ? <p className="mt-6 text-ob-muted">{error}</p> : null}

      <dl className="mt-7 grid grid-cols-3 gap-2.5 max-sm:grid-cols-1">
        <div className="ob-card px-4 py-3">
          <dt className="ob-mono text-ob-muted">documents</dt>
          <dd className="mt-0.5 text-[22px] font-medium tracking-[-0.02em] tabular-nums">{overview ? NUMBER.format(total) : "–"}</dd>
        </div>
        <div className="ob-card px-4 py-3">
          <dt className="ob-mono text-ob-muted">apps with data</dt>
          <dd className="mt-0.5 text-[22px] font-medium tracking-[-0.02em] tabular-nums">{overview ? `${live} of ${APPS.length}` : "–"}</dd>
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
        <ul className="mt-3 grid grid-cols-2 gap-3 max-md:grid-cols-1" aria-label="apps">
          {apps.map((a) => (
            <AppCard key={a.id} app={a} count={countFor(a.sources)} />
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
