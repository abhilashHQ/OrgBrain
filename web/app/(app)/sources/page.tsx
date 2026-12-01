"use client"

import { useCallback, useEffect, useState } from "react"

import { Critter, Scene } from "@/components/cast/cast"
import { ConnectorRow, SourceCard } from "@/components/ob/source-card"
import { UploadDrop } from "@/components/ob/upload-drop"
import { orgbrain, type SourcesOverview } from "@/lib/orgbrain"

export default function SourcesPage() {
  const [overview, setOverview] = useState<SourcesOverview | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const o = await orgbrain.sources()
      setOverview(o)
      setError(null)
      return o
    } catch {
      setError("couldn't load sources. is the api running?")
      return null
    }
  }, [])

  useEffect(() => {
    let live = true
    orgbrain
      .sources()
      .then((o) => live && setOverview(o))
      .catch(() => live && setError("couldn't load sources. is the api running?"))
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

  return (
    <div className="mx-auto w-full max-w-[920px] px-6 pt-16 pb-16">
      <div className="relative mb-8 h-[132px] overflow-hidden rounded-[28px]" aria-hidden>
        <Scene kind="library" width={920} height={132} cell={8} fade={false} className="absolute inset-0 h-full w-full" />
        <div className="absolute inset-x-0 bottom-[22px] flex items-end justify-center gap-3 max-sm:hidden">
          {corpus.map(([source]) => (
            <Critter key={source} source={source} size={26} />
          ))}
        </div>
      </div>
      <div className="flex items-start justify-between gap-6">
        <h1>sources</h1>
        {overview ? (
          <p className="ob-mono mt-3 flex items-center gap-2 text-ob-muted" role="status">
            <span aria-hidden className={`size-2 rounded-full ${overview.pending ? "bg-ob-pending" : "bg-ob-ok"}`} />
            {overview.pending ? `${overview.pending} waiting to be indexed` : "all caught up"}
          </p>
        ) : null}
      </div>
      <p className="mt-3 text-ob-ink-2">everything i can read. new files are searchable a few seconds after they&apos;re indexed.</p>
      {error ? <p className="mt-6 text-ob-muted">{error}</p> : null}

      <section className="mt-10" aria-labelledby="record">
        <h2 id="record" className="text-[20px] font-medium tracking-[-0.03em]">
          the record
        </h2>
        <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4" aria-label="sources in the index">
          {corpus.map(([source, count]) => (
            <SourceCard key={source} source={source} count={count} />
          ))}
        </ul>
      </section>

      <section className="mt-12" aria-labelledby="folders">
        <h2 id="folders" className="text-[20px] font-medium tracking-[-0.03em]">
          connected folders
        </h2>
        {overview && !overview.connectors.length ? (
          <p className="ob-mono mt-3 text-ob-muted">no folders yet. upload a file below and i&apos;ll make one.</p>
        ) : (
          <ul className="ob-card mt-4 px-5">
            {overview?.connectors.map((c) => <ConnectorRow key={c.id} connector={c} onSynced={() => void load()} />)}
          </ul>
        )}
      </section>

      <section className="mt-12" aria-labelledby="upload">
        <h2 id="upload" className="mb-4 text-[20px] font-medium tracking-[-0.03em]">
          upload
        </h2>
        <UploadDrop onUploaded={() => void load()} waitIndexed={waitIndexed} />
      </section>
    </div>
  )
}
