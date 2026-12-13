"use client"

import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"

import { Brain } from "@/components/cast/cast"
import { LightOnly } from "@/components/ob/shell"
import { orgbrain, OrgbrainError, type Preview } from "@/lib/orgbrain"
import "@/app/(app)/orgbrain.css"

const INPUT = "mt-1.5 h-11 w-full rounded-[14px] bg-ob-panel px-4 text-[15px]"

type Props = { mode: "setup" | "login" } | { mode: "invite"; token: string }

export function AuthCard(props: Props) {
  const { mode } = props
  const token = props.mode === "invite" ? props.token : null
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const title = { setup: "set up orgbrain", login: "log in", invite: "join a workspace" }[mode]

  useEffect(() => {
    if (!token) return
    let live = true
    orgbrain.preview(token)
      .then((data) => live && setPreview(data))
      .catch(() => live && setError("this invite is unavailable. ask your admin for a new link."))
    return () => {
      live = false
    }
  }, [token])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const email = String(form.get("email") ?? "")
    const name = String(form.get("name") ?? "")
    const password = String(form.get("password"))
    setSaving(true)
    setError("")
    try {
      if (mode === "setup") {
        await orgbrain.setup({ workspace_name: String(form.get("workspace")), name, email, password })
      } else if (token) {
        await orgbrain.accept(token, name, password)
      } else {
        await orgbrain.login(email, password)
      }
      window.location.replace("/")
    } catch (e) {
      if (mode === "setup" && e instanceof OrgbrainError && e.status === 409) {
        window.location.replace("/login")
        return
      }
      setSaving(false)
      setError(e instanceof OrgbrainError ? e.message : "couldn't reach orgbrain. try again.")
    }
  }

  return (
    <main className="ob grid min-h-dvh place-items-center bg-ob-side px-4 py-10">
      <LightOnly />
      <section className="ob-card ob-lift w-full max-w-[396px] p-7 shadow-[var(--ob-shadow)] sm:p-9">
        <div className="flex items-center gap-2 text-[16px] font-semibold tracking-[-0.02em]">
          <Brain size={28} /> orgbrain
        </div>
        <h1 className="mt-7 break-words">{preview ? `join ${preview.workspace}` : title}</h1>
        {preview ? (
          <p className="mt-3 text-ob-ink-2">
            {preview.expired ? "this invite has expired. ask your admin for a new link." : (
              <>invited as <strong className="break-all font-medium">{preview.email}</strong>. if you already have an account, enter your current password.</>
            )}
          </p>
        ) : token && !error ? <p className="ob-meta mt-3">checking invite…</p> : null}
        {!token || (preview && !preview.expired) ? (
          <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
            {mode === "setup" ? (
              <label>workspace name
                <input name="workspace" autoComplete="organization" required maxLength={128} className={INPUT} />
              </label>
            ) : null}
            {mode !== "login" ? (
              <label>your name
                <input name="name" autoComplete="name" required maxLength={128} className={INPUT} />
              </label>
            ) : null}
            {!token ? (
              <label>email
                <input name="email" type="email" autoComplete="username" required className={INPUT} />
              </label>
            ) : null}
            <label>password
              <input name="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"}
                required className={INPUT} />
            </label>
            <button type="submit" disabled={saving} className="ob-pill mt-2 h-11 bg-ob-ink font-medium text-white hover:bg-black/80 disabled:opacity-50">
              {mode === "setup" ? "create workspace" : token ? "accept invite" : "log in"}
            </button>
          </form>
        ) : null}
        {error ? <p role="alert" className="mt-4 text-ob-error-ink">{error}</p> : null}
        {mode !== "login" ? <Link href="/login" className="mt-5 block text-center text-[13px] text-ob-ink-2 underline">log in</Link> : null}
      </section>
    </main>
  )
}
