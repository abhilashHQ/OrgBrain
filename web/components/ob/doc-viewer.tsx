"use client"

import { X } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { Skeleton } from "@/components/ob/bits"
import { DocBody } from "@/components/ob/doc-body"
import { orgbrain, OrgbrainError, type Citation, type Doc } from "@/lib/orgbrain"
import { sourceName } from "@/lib/sources"

type Loaded = { docId: string; doc: Doc | null; error: string | null }

/** One document next to the answer. Escape or the close button closes it and focus goes back to the trigger. */
export function DocViewer({ citation, trigger, onClose }: {
  citation: Citation | null
  trigger: HTMLElement | null
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const docId = citation?.doc_id

  useEffect(() => {
    if (!docId) return
    let live = true
    orgbrain
      .document(docId)
      .then((doc) => live && setLoaded({ docId, doc, error: null }))
      .catch((e) => {
        if (!live) return
        const missing = e instanceof OrgbrainError && e.status === 404
        setLoaded({ docId, doc: null, error: missing ? "This document isn’t in the index anymore." : "Couldn’t load this document." })
      })
    return () => {
      live = false
    }
  }, [docId])

  useEffect(() => {
    if (!docId) return
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.preventDefault()
      onClose()
      trigger?.focus()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [docId, onClose, trigger])

  if (!citation) return null
  const current = loaded?.docId === citation.doc_id ? loaded : null
  const source = current?.doc?.source ?? citation.source
  return (
    <section className="docp" aria-labelledby="ob-doc-title" data-source={source}>
      <div className="bar">
        <AppIcon source={source} />
        <span className="t grow">{sourceName(source)}</span>
        <button ref={closeRef} type="button" className="ib" aria-label="Close document"
          onClick={() => {
            onClose()
            trigger?.focus()
          }}>
          <X className="i" aria-hidden />
        </button>
      </div>
      <div className="head">
        <h2 id="ob-doc-title" className="doc-t">{current?.doc?.title || citation.title}</h2>
        <p className="id mono t" title={citation.doc_id}>{citation.doc_id}</p>
      </div>
      <div className="docb" tabIndex={0} key={citation.doc_id}>
        {!current ? <Skeleton rows={[92, 96, 70, 88, 94, 60]} />
          : current.error ? <p className="muted" role="alert">{current.error}</p>
          : <div data-role="document"><DocBody doc={current.doc!} /></div>}
      </div>
    </section>
  )
}
