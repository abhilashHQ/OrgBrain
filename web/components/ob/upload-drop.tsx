"use client"

import Link from "next/link"
import { FileText, Upload } from "lucide-react"
import { useState } from "react"

import { errorText } from "@/lib/format"
import { orgbrain } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

const ACCEPT = [".md", ".txt", ".pdf", ".docx"]

type Item = { name: string; state: "uploading" | "saved" | "skipped" | "indexed"; reason?: string }

/** Drop zone for the uploads folder. After an upload it waits until the worker has indexed the files. */
export function UploadDrop({ onUploaded, waitIndexed }: { onUploaded: () => void; waitIndexed: () => Promise<boolean> }) {
  const [items, setItems] = useState<Item[]>([])
  const [over, setOver] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const upload = async (files: File[]) => {
    if (!files.length) return
    setError(null)
    const supported = files.filter((f) => ACCEPT.some((s) => f.name.toLowerCase().endsWith(s)))
    const rejected: Item[] = files
      .filter((f) => !supported.includes(f))
      .map((f) => ({ name: f.name, state: "skipped", reason: "It isn’t a .md, .txt, .pdf or .docx file." }))
    setItems([...supported.map((f): Item => ({ name: f.name, state: "uploading" })), ...rejected])
    if (!supported.length) return
    try {
      const report = await orgbrain.upload(supported)
      const saved = new Set(report.saved ?? [])
      const parseSkipped = new Set(report.skipped)
      setItems((its) =>
        its.map((it) =>
          it.state !== "uploading"
            ? it
            : parseSkipped.has(it.name)
              ? { ...it, state: "skipped", reason: "I couldn’t read it." }
              : saved.has(it.name)
                ? { ...it, state: "saved" }
                : { ...it, state: "skipped", reason: "It wasn’t saved." },
        ),
      )
      onUploaded()
      const indexed = await waitIndexed()
      setItems((its) =>
        its.map((it) =>
          it.state !== "saved" ? it : indexed ? { ...it, state: "indexed" } : { ...it, reason: "The indexer hasn’t picked it up yet." },
        ),
      )
    } catch (e) {
      setItems((its) => its.map((it) => (it.state === "uploading" ? { ...it, state: "skipped", reason: "The upload failed." } : it)))
      setError(errorText(e, "The upload failed. Try again."))
    }
  }

  return (
    <>
      <label className={cn("drop", over && "over")}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          void upload([...e.dataTransfer.files])
        }}>
        <Upload className="i" aria-hidden />
        <span>
          Drop .md, .txt, .pdf or .docx files here, or <u>browse</u>
        </span>
        <input type="file" multiple accept={ACCEPT.join(",")} aria-label="Upload files"
          onChange={(e) => {
            void upload([...(e.target.files ?? [])])
            e.target.value = ""
          }} />
      </label>
      {error ? <p className="er mt-3" role="alert">{error}</p> : null}
      {items.length ? (
        <ul className="list mt-6" aria-label="Uploaded files">
          {items.map((it) => (
            <li key={it.name} className="cn" data-upload={it.state}>
              <div className="ch">
                <FileText className="i" aria-hidden />
                <div className="grow">
                  <b className="t">{it.name}</b>
                  {it.state === "indexed" ? (
                    <p>
                      <Link href={`/?q=${encodeURIComponent(`What’s in ${it.name}?`)}`} className="lk">Indexed, ask me about it</Link>
                    </p>
                  ) : (
                    <p className={cn(it.state === "skipped" && "er")}>
                      {it.state === "saved" ? "Saved, indexing." : it.state === "skipped" ? "Skipped." : "Uploading"}
                      {it.reason ? ` ${it.reason}` : ""}
                    </p>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}
