"use client"

import { Dialog } from "@base-ui/react/dialog"
import { LoaderCircle, X } from "lucide-react"
import { useEffect, useEffectEvent, useState, type FormEvent } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { CopyButton } from "@/components/ob/bits"
import { appOf, connectorApp, connectScopes, watchDevice } from "@/lib/connect"
import { errorText, sentence } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, type Connection, type ConnectorKind, type Device, type Flow } from "@/lib/orgbrain"

type Props = {
  /** The ways to connect this app. The first is offered, the rest are one click away. */
  kinds: ConnectorKind[]
  name: string
  existing: Connection | null
  close: () => void
  connected: (connection?: Connection) => void
}

const ALTERNATIVE = { token: "Use a personal access token instead", device_code: "Use a sign-in code instead" } as Record<string, string>

function DeviceStep({ device, name }: { device: Device; name: string }) {
  return (
    <div className="stack">
      <p>Open {name} and enter this code to approve orgbrain.</p>
      <div className="code mono">
        <b className="select-all">{device.user_code}</b>
        <CopyButton value={device.user_code} />
      </div>
      <a href={device.verification_uri} target="_blank" rel="noreferrer" className="btn pri lg">Open {name}</a>
      <p className="st" role="status">
        <LoaderCircle className="i spin" aria-hidden />
        Waiting for approval on {name}
      </p>
    </div>
  )
}

export function ConnectDialog({ kinds, name, existing, close, connected }: Props) {
  const { role } = useMe()
  const [kind, setKind] = useState(kinds[0])
  const scopes = existing ? [existing.scope] : connectScopes(kind, role)
  const [scope, setScope] = useState(scopes[0])
  const [device, setDevice] = useState<Device | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const finish = useEffectEvent((flow: Flow) => {
    if (flow.status === "connected") return connected(flow.connection)
    setDevice(null)
    if (flow.status === "expired") setError("That code expired. Get a new one.")
    else if (flow.error === "access_denied") setError("Access was denied. Try again.")
    else setError("Couldn’t confirm the connection. Check its status and try again.")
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
      else connected(result.connection)
    } catch (e) {
      setError(errorText(e, "Couldn’t connect. Try again."))
    } finally {
      setBusy(false)
    }
  }

  const action = existing ? "Reconnect" : "Connect"
  const other = existing ? undefined : kinds.find((k) => k.kind !== kind.kind)
  const vendor = connectorApp(kind.kind) === "google" ? "Google" : name
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <Dialog.Portal>
        <div className="ob">
          <Dialog.Backdrop className="veil" />
          <Dialog.Popup className="dlg">
            <header>
              <AppIcon source={appOf(kind.kind)} />
              <Dialog.Title className="grow">{action} {name}</Dialog.Title>
              <Dialog.Close aria-label="Close" disabled={busy} className="ib">
                <X className="i" aria-hidden />
              </Dialog.Close>
            </header>
            {device ? <DeviceStep device={device} name={name} /> : (
              <form onSubmit={submit}>
                {scopes.length > 1 ? (
                  <fieldset disabled={busy}>
                    <legend>Who can search it?</legend>
                    {scopes.map((value) => (
                      <label key={value} className="rad">
                        <input type="radio" name="scope" value={value} checked={scope === value} onChange={() => setScope(value)} />
                        <span>
                          <b>{value === "workspace" ? "The workspace" : "Just me"}</b>
                          <small>
                            {value === "personal" ? "Only you, whatever the sharing settings say"
                              : kind.kind === "google_drive" ? "People each file is shared with" : "Shared with the workspace"}
                          </small>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <Dialog.Description>
                    {existing ? existing.account_label : scope === "personal" ? "Only you can search this account." : "Shared with the workspace."}
                  </Dialog.Description>
                )}
                {kind.fields.map((field) => (
                  <label key={field.name} className="fl">
                    {sentence(field.label)}
                    <input type={field.secret ? "password" : "text"} name={field.name} autoComplete="off" required disabled={busy} />
                    {field.help ? <small>{field.help}</small> : null}
                  </label>
                ))}
                {error ? <p role="alert" className="er">{error}</p> : null}
                <footer>
                  <button disabled={busy} className="btn pri">
                    {busy ? "Connecting" : kind.auth === "device_code" ? "Get a code" : kind.auth === "token" ? action : `Continue to ${vendor}`}
                  </button>
                </footer>
                {other ? (
                  <button type="button" className="alt" disabled={busy} onClick={() => {
                    setKind(other)
                    setScope(connectScopes(other, role)[0])
                    setError("")
                  }}>
                    {ALTERNATIVE[other.auth] ?? "Connect another way"}
                  </button>
                ) : null}
              </form>
            )}
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
