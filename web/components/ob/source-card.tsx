"use client"

import { Popover } from "@base-ui/react/popover"
import { Ellipsis } from "lucide-react"
import { useEffect, useState } from "react"

import { AppIcon } from "@/components/ob/app-icon"
import { Dot } from "@/components/ob/bits"
import { ConnectDialog } from "@/components/ob/connect-dialog"
import { RepoPicker } from "@/components/ob/repo-picker"
import { appOf, connectScopes } from "@/lib/connect"
import { errorText, NUMBER, plural, relativeTime, sentence } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, type Connection, type ConnectorKind, type SourcesOverview } from "@/lib/orgbrain"
import { sourceName } from "@/lib/sources"
import { cn } from "@/lib/utils"

const SYNCS: Record<string, string> = {
  slack: "Threads in the public and private channels the bot is in",
  gmail: "Your mail, searchable only by you",
  google_drive: "Docs, sheets and slides you can open",
  github: "Issues, pull requests, discussions and Markdown docs",
}

/** One app: what it brings in, how to connect it, and the accounts already connected. */
export function AppRow({ app, kinds = [], accounts = [], reload, demoCount }: {
  app: string
  /** Every way to connect it that the server knows. Empty for demo data. */
  kinds?: ConnectorKind[]
  accounts?: Connection[]
  reload: () => void
  demoCount?: number
}) {
  const { role } = useMe()
  const [target, setTarget] = useState<Connection | "new" | null>(null)
  const [picking, setPicking] = useState<string | null>(null)
  const name = sourceName(app)
  const configured = kinds.filter((kind) => kind.configured)
  const usable = configured.filter((kind) => connectScopes(kind, role).length)
  const demo = demoCount !== undefined
  const reason = kinds.length && !configured.length ? kinds[0].reason : null

  return (
    <li className="cn" data-app-card={app} data-source={app}>
      <div className="ch">
        <AppIcon source={app} />
        <div className="grow">
          <b>{name}</b>
          <p>{demo ? "Redwood demo data" : SYNCS[app]}</p>
          {kinds.length && !configured.length ? <p>Not set up on this server{reason ? `. ${sentence(reason)}` : ""}</p>
            : configured.length && !usable.length && !accounts.length ? <p>Ask an admin to connect it.</p> : null}
        </div>
        {demo ? <span className="num">{plural(demoCount, "document")}</span> : null}
        {usable.length ? (
          <button type="button" className={accounts.length || demo ? "btn sec" : "btn pri"} onClick={() => setTarget("new")}
            aria-label={accounts.length ? `Add another ${name} account` : `Connect ${name}`}>
            {accounts.length ? "Add account" : "Connect"}
          </button>
        ) : null}
      </div>
      {accounts.map((account) => (
        <AccountRow key={account.id} account={account} configured={configured.some((kind) => kind.kind === account.kind)}
          reload={reload} reconnect={() => setTarget(account)} picking={picking === account.id} setPicking={setPicking} />
      ))}
      {target ? (
        <ConnectDialog name={name} existing={target === "new" ? null : target}
          kinds={target === "new" ? usable : kinds.filter((kind) => kind.kind === target.kind)}
          close={() => setTarget(null)}
          connected={(connection) => {
            if (target === "new" && connection && app === "github") setPicking(connection.id)
            setTarget(null)
            reload()
          }} />
      ) : null}
    </li>
  )
}

function accountState(account: Connection, synced: boolean): ["ok" | "run" | "err" | "off", string] {
  if (account.status === "needs_auth") return ["err", "Needs reconnect"]
  if (account.status === "error") return ["err", "Sync failed"]
  if (account.status === "paused") return ["off", "Paused"]
  if (synced || account.docs_count) return ["ok", "Connected"]
  return appOf(account.kind) === "github" ? ["off", "Nothing synced yet"] : ["run", "First sync running"]
}

function AccountRow({ account, configured, reload, reconnect, picking, setPicking }: {
  account: Connection
  configured: boolean
  reload: () => void
  reconnect: () => void
  /** The repo list is open for this account. */
  picking: boolean
  setPicking: (id: string | null) => void
}) {
  const { role } = useMe()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null)
  const canManage = account.scope === "personal" || role === "admin"
  const latest = Object.values(account.lanes).map((lane) => lane.last_ok_at)
    .filter((date): date is string => !!date).sort((a, b) => Date.parse(b) - Date.parse(a))[0]
  const paused = account.status === "paused"
  const needsAuth = account.status === "needs_auth"
  const github = appOf(account.kind) === "github"
  const [tone, state] = accountState(account, !!latest)

  useEffect(() => {
    if (!message || message.bad) return
    const timer = setTimeout(() => setMessage(null), 4000)
    return () => clearTimeout(timer)
  }, [message])

  async function run(action: "sync" | "pause" | "resume" | "disconnect") {
    setBusy(true)
    setMessage(null)
    try {
      if (action === "disconnect") await orgbrain.disconnect(account.id)
      else await orgbrain.connectionAction(account.id, action)
      if (action === "sync") setMessage({ text: "Sync requested" })
      reload()
    } catch (e) {
      setMessage({ text: errorText(e, "Couldn’t update this account."), bad: true })
    } finally {
      setConfirm(false)
      setBusy(false)
    }
  }

  return (
    <div data-connection={account.id}>
      <div className="ac">
        <div className="grow">
          <p className="an">
            <b className="t">{account.account_label}</b>
            <span>{account.scope === "personal" ? "Just me" : "Workspace"}</span>
          </p>
          <p className="as num">
            <Dot tone={tone} />
            <span>
              {state}
              {account.docs_count ? `, ${plural(account.docs_count, "document")}` : ""}
              {account.skipped_unsupported ? `, ${NUMBER.format(account.skipped_unsupported)} unsupported skipped` : ""}
              {latest ? `. Synced ${relativeTime(latest)}` : ""}
            </span>
          </p>
          {account.last_error ? <p className="er">{sentence(account.last_error)}</p> : null}
          {message ? <p className={message.bad ? "er" : "as"} role={message.bad ? "alert" : "status"}>{message.text}</p> : null}
        </div>
        {canManage && needsAuth && configured ? (
          <button type="button" className="btn sec" onClick={reconnect}>Reconnect</button>
        ) : canManage && github && tone === "off" && !paused && !picking ? (
          <button type="button" className="btn sec" onClick={() => setPicking(account.id)}>Choose repos</button>
        ) : null}
        {canManage ? (
          <Popover.Root>
            <Popover.Trigger aria-label={`Manage ${account.account_label}`} disabled={busy} className="ib pop">
              <Ellipsis className="i" aria-hidden />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner align="end" sideOffset={4} className="ob z-30">
                <Popover.Popup className="menu" aria-label={`Manage ${account.account_label}`}>
                  <Popover.Close disabled={account.status !== "active"} onClick={() => run("sync")}>Sync now</Popover.Close>
                  <Popover.Close disabled={needsAuth} onClick={() => run(paused ? "resume" : "pause")}>
                    {paused ? "Resume" : "Pause"}
                  </Popover.Close>
                  <Popover.Close disabled={!configured} onClick={reconnect}>Reconnect</Popover.Close>
                  {github ? (
                    <Popover.Close disabled={needsAuth} onClick={() => setPicking(account.id)}>Choose repos</Popover.Close>
                  ) : null}
                  <Popover.Close className="er" onClick={() => setConfirm(true)}>Disconnect</Popover.Close>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        ) : null}
      </div>
      {confirm ? (
        <div className="ask" role="group" aria-label={`Disconnect ${account.account_label}`}>
          <p>
            Disconnect and remove its {account.docs_count ? `${NUMBER.format(account.docs_count)} ` : ""}synced documents?
          </p>
          <button type="button" className="btn sec" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
          <button type="button" className="btn bad" disabled={busy} onClick={() => run("disconnect")}>Disconnect</button>
        </div>
      ) : null}
      {canManage && github && picking && !needsAuth ? (
        <RepoPicker id={account.id} onClose={() => setPicking(null)}
          onSaved={() => {
            setPicking(null)
            reload()
          }} />
      ) : null}
    </div>
  )
}

type Connector = SourcesOverview["connectors"][number]

export function FolderRow({ connector, onSynced }: { connector: Connector; onSynced: () => void }) {
  const [report, setReport] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  const sync = async () => {
    setBusy(true)
    setError("")
    try {
      const { added, updated, deleted } = await orgbrain.sync(connector.id)
      const parts = [[added, "added"], [updated, "updated"], [deleted, "removed"]].filter(([n]) => n)
      setReport(parts.length ? sentence(parts.map((p) => p.join(" ")).join(", ")) : "Nothing new")
      setTimeout(() => setReport(""), 4000)
      onSynced()
    } catch (e) {
      setError(errorText(e, "Sync failed."))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="cn" data-connector={connector.id}>
      <div className="ch">
        <AppIcon source="folder" />
        <div className="grow">
          <b className="t">{connector.id === "uploads" ? "Uploads" : connector.id}</b>
          {connector.path ? <p className="mono t">{connector.path}</p> : null}
          {error ? <p className="er" role="alert">{error}</p> : null}
        </div>
        <span className={cn("num", !report && "muted")} role="status">
          {report || `${NUMBER.format(connector.indexed)} of ${NUMBER.format(connector.files)} indexed`}
        </span>
        {connector.kind === "folder" ? (
          <button type="button" className="btn sec" onClick={sync} disabled={busy}>{busy ? "Syncing" : "Sync now"}</button>
        ) : null}
      </div>
    </li>
  )
}
