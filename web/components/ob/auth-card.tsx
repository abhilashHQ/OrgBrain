"use client"

import Link from "next/link"
import { useEffect, useState, type FormEvent, type ReactNode } from "react"

import { Mark, Skeleton } from "@/components/ob/bits"
import { errorText } from "@/lib/format"
import { orgbrain, OrgbrainError, type Preview } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"
import "@/app/(app)/orgbrain.css"

type Props = { mode: "setup" | "login" } | { mode: "invite"; token: string }

export function AuthCard(props: Props) {
  const { mode } = props
  const token = props.mode === "invite" ? props.token : null
  const [preview, setPreview] = useState<Preview | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!token) return
    let live = true
    orgbrain.preview(token)
      .then((data) => live && setPreview(data))
      .catch(() => live && setUnavailable(true))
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
      setError(e instanceof OrgbrainError ? errorText(e, "That didn’t work. Try again.") : "Couldn’t reach orgbrain. Try again.")
    }
  }

  const [title, about] = mode === "login" ? ["Log in"]
    : mode === "setup" ? ["Set up orgbrain", "This makes your workspace and its first admin, which is you."]
    : unavailable ? ["This invite doesn’t work", "It was already used or revoked. Ask your admin for a new link."]
    : !preview ? ["Checking your invite"]
    : preview.expired ? ["This invite has expired", "Links last 7 days. Ask your admin for a new one."]
    : [`Join ${preview.workspace}`]

  return (
    <AuthPage>
      <h1>{title}</h1>
      {about ? <p className="p">{about}</p> : null}
      {preview && !preview.expired ? (
        <p className="p">You’re invited as <b>{preview.email}</b>. If you already have an account, enter your current password.</p>
      ) : null}
      {token && !preview && !unavailable ? <div className="pt-4"><Skeleton rows={[80, 56]} /></div> : null}
      {!token || (preview && !preview.expired) ? (
        <form onSubmit={submit}>
          {mode === "setup" ? (
            <label>Workspace name
              <input name="workspace" autoComplete="organization" required maxLength={128} />
            </label>
          ) : null}
          {mode !== "login" ? (
            <label>Your name
              <input name="name" autoComplete="name" required maxLength={128} />
            </label>
          ) : null}
          {!token ? (
            <label>Email
              <input name="email" type="email" autoComplete="username" required />
            </label>
          ) : null}
          <label>Password
            <input name="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required />
          </label>
          {error ? <p role="alert" className="er">{error}</p> : null}
          <button type="submit" disabled={saving} className="btn pri lg">
            {mode === "setup" ? "Create workspace" : token ? "Accept invite" : "Log in"}
          </button>
        </form>
      ) : null}
      <p className="alt">
        {mode === "login" ? "No account? Ask an admin for an invite link." : (
          <>{mode === "setup" ? "Already set up?" : "Already joined?"} <Link href="/login">Log in</Link></>
        )}
      </p>
    </AuthPage>
  )
}

export function AuthPage({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="ob auth">
      <div className="top">
        <Link href="/" className="brand">
          <Mark />
          orgbrain
        </Link>
      </div>
      <main>
        <div className={cn("a", wide && "w")}>{children}</div>
      </main>
    </div>
  )
}
