"use client"

import { Dialog } from "@base-ui/react/dialog"
import { X } from "lucide-react"
import { useEffect, useEffectEvent, useState, type FormEvent } from "react"

import { connectorApp, connectScopes, watchDevice } from "@/lib/connect"
import { useMe } from "@/lib/identity"
import { orgbrain, type Connection, type ConnectorKind, type Device, type Flow } from "@/lib/orgbrain"

type Props = {
  kind: ConnectorKind
  name: string
  existing: Connection | null
  close: () => void
  connected: () => void
}

function DeviceStep({ device }: { device: Device }) {
  const [feedback, setFeedback] = useState("")
  async function copy() {
    try {
      await navigator.clipboard.writeText(device.user_code)
      setFeedback("copied")
    } catch {
      setFeedback("select the code and copy it manually")
    }
  }

  return (
    <div className="mt-5 text-[14px]">
      <div className="ob-panel flex flex-wrap items-center justify-between gap-2 p-4">
        <code className="text-[26px] tracking-wider select-all">{device.user_code}</code>
        <button type="button" className="underline" onClick={copy}>copy code</button>
      </div>
      <p className="ob-meta mt-1" role="status">{feedback}</p>
      <p className="mt-4">
        <a href={device.verification_uri} target="_blank" rel="noreferrer" className="font-medium underline">open verification page</a>
        {" "}and enter the code if asked.
      </p>
      <p className="ob-meta mt-2" role="status">waiting for approval…</p>
    </div>
  )
}

export function ConnectDialog({ kind, name, existing, close, connected }: Props) {
  const { role } = useMe()
  const scopes = existing ? [existing.scope] : connectScopes(kind, role)
  const [scope, setScope] = useState(scopes[0])
  const [device, setDevice] = useState<Device | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const finish = useEffectEvent((flow: Flow) => {
    if (flow.status === "connected") return connected()
    setDevice(null)
    if (flow.status === "expired") setError("that code expired. request a new one.")
    else if (flow.error === "access_denied") setError("access denied. try again.")
    else setError("couldn’t confirm the connection. check its status and try again.")
  })

  useEffect(() => {
    if (device) return watchDevice(device, orgbrain.connectionFlow, finish)
  }, [device])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError("")
    setBusy(true)
    const form = new FormData(event.currentTarget)
    const fields = kind.auth === "token"
      ? Object.fromEntries(kind.fields.map(({ name }) => [name, String(form.get(name))]))
      : undefined
    try {
      const result = existing ? await orgbrain.reconnect(existing.id, fields) : await orgbrain.connect(kind.kind, scope, fields)
      if (result.type === "redirect") window.location.assign(result.url)
      else if (result.type === "device") setDevice(result)
      else connected()
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn’t connect. try again.")
    } finally {
      setBusy(false)
    }
  }

  const action = existing ? "reconnect" : "connect"
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20" />
        <Dialog.Popup className="ob fixed top-[15vh] left-1/2 z-50 max-h-[70vh] w-[min(430px,calc(100vw-32px))] -translate-x-1/2 overflow-y-auto rounded-[28px] bg-ob-bg p-6 shadow-[var(--ob-shadow)]">
          <div className="flex items-start justify-between gap-3">
            <Dialog.Title className="text-[22px] font-medium tracking-[-0.03em]">{action} {name}</Dialog.Title>
            <Dialog.Close aria-label="close" disabled={busy} className="ob-pill grid size-8 place-items-center hover:bg-ob-panel">
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="ob-meta mt-1">
            {existing ? existing.account_label : scope === "personal" ? "only you can access this connection." : "shared with the workspace."}
          </Dialog.Description>
          {device ? <DeviceStep device={device} /> : (
            <form onSubmit={submit} className="mt-5 space-y-4 text-[14px]">
              {scopes.length > 1 || (!existing && connectorApp(kind.kind) === "google") ? (
                <fieldset className="flex flex-wrap gap-4" disabled={busy}>
                  <legend className="sr-only">who is this for?</legend>
                  {scopes.map((value) => (
                    <label key={value} className="flex items-center gap-2">
                      <input type="radio" name="scope" value={value} checked={scope === value} onChange={() => setScope(value)} />
                      {value === "workspace" ? "for the workspace" : "just me"}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {kind.fields.map((field) => (
                <label key={field.name} className="block">
                  {field.label}
                  <input type={field.secret ? "password" : "text"} name={field.name} autoComplete="off" required disabled={busy}
                    className="mt-1.5 block h-10 w-full rounded-[14px] bg-ob-panel px-3" />
                  {field.help ? <span className="ob-meta mt-1 block">{field.help}</span> : null}
                </label>
              ))}
              {error ? <p role="alert" className="text-ob-error-ink">{error}</p> : null}
              <button disabled={busy} className="ob-pill w-full bg-ob-ink px-4 font-medium leading-10 text-white disabled:opacity-50">
                {busy ? "connecting…" : kind.auth === "device_code" ? "get device code" : kind.auth === "token" ? action : `continue to ${name}`}
              </button>
            </form>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
