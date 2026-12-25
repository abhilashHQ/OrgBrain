"use client"

import { Popover } from "@base-ui/react/popover"
import { Ellipsis } from "lucide-react"
import { useEffect, useState } from "react"

import { AppTile } from "@/components/ob/app-icon"
import { ConnectDialog } from "@/components/ob/connect-dialog"
import { RepoPicker } from "@/components/ob/repo-picker"
import { connectorApp, connectScopes } from "@/lib/connect"
import { relativeTime } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, type Connection, type ConnectorKind, type SourcesOverview, type SyncReport } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

export const NUMBER = new Intl.NumberFormat("en-US")

export type App = {
  id: string
  name: string
  /** Corpus source ids this app fills. */
  sources: string[]
  syncs: string
  /** How a self-hoster connects it, from the connector plan. */
  how: string
}

export const APPS: App[] = [
  { id: "slack", name: "slack", sources: ["slack"], syncs: "threads in public and private channels the bot is in.", how: "bot token" },
  { id: "google", name: "gmail and drive", sources: ["gmail", "google_drive"], syncs: "mail, docs, sheets and slides you can open.", how: "google sign-in" },
  { id: "github", name: "github", sources: ["github"], syncs: "issues, prs, discussions and readmes.", how: "device code" },
  { id: "linear", name: "linear", sources: ["linear"], syncs: "issues, projects and comments.", how: "api key" },
  { id: "notion", name: "notion", sources: ["notion"], syncs: "pages your integration is shared on.", how: "integration token" },
  { id: "atlassian", name: "jira and confluence", sources: ["jira", "confluence"], syncs: "tickets, spaces and pages.", how: "api token" },
  { id: "hubspot", name: "hubspot", sources: ["hubspot"], syncs: "companies, contacts and deal notes.", how: "private app token" },
  { id: "fireflies", name: "fireflies", sources: ["fireflies"], syncs: "meeting transcripts and summaries.", how: "api key" },
]

export function Dot({ tone }: { tone: "ok" | "run" | "err" | "off" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-[7px] shrink-0 rounded-full",
        tone === "ok" && "bg-ob-ok",
        tone === "run" && "bg-ob-pending",
        tone === "err" && "bg-ob-error",
        tone === "off" && "bg-ob-off",
      )}
    />
  )
}

export function AppCard({ app, count }: { app: App; count: number }) {
  const has = count > 0
  return (
    <li className="ob-card flex items-start gap-3.5 p-4" data-app-card={app.id} data-source={app.sources[0]}>
      <AppTile sources={app.sources} size={42} />
      <div className="min-w-0 flex-1">
        <p className="text-[14.5px] font-medium">{app.name}</p>
        <p className="mt-0.5 text-[12.5px] leading-snug text-ob-ink-2">{app.syncs}</p>
        <p className="ob-mono mt-2.5 flex items-center gap-2 text-ob-muted">
          <Dot tone={has ? "ok" : "off"} />
          {has ? `${NUMBER.format(count)} docs · redwood demo data` : "not connected"}
          {!has ? <span className="rounded-full border border-dashed border-ob-line px-2 leading-[18px]">{app.how}</span> : null}
        </p>
      </div>
      {has ? null : (
        <span
          className="ob-pill shrink-0 border border-ob-line px-3 text-[12px] leading-7 text-ob-muted"
          title="connecting your own account lands with the connector framework"
        >
          soon
        </span>
      )}
    </li>
  )
}

type TeamAppProps = {
  kind: ConnectorKind
  accounts: Connection[]
  reload: () => void
  demoCount?: number
}

export function TeamAppCard({ appId, kinds, accounts, reload, demoCount }: Omit<TeamAppProps, "kind"> & {
  appId: string
  kinds: ConnectorKind[]
}) {
  const app = APPS.find((a) => a.id === appId)
  return (
    <li className="ob-card min-w-0 p-4" data-app-card={appId} data-source={app?.sources[0] ?? appId}>
      {appId === "google" ? <p className="mb-3 text-[15px] font-medium">google</p> : null}
      {kinds.filter((kind) => kind.kind !== "github" || kind.configured || accounts.some((a) => a.kind === "github")).map((kind) => (
        <ConnectorControls key={kind.kind} kind={kind} accounts={accounts.filter((a) => a.kind === kind.kind)}
          reload={reload} demoCount={demoCount} />
      ))}
    </li>
  )
}

function ConnectorControls({ kind, accounts, reload, demoCount }: TeamAppProps) {
  const { role } = useMe()
  const [target, setTarget] = useState<Connection | "new" | null>(null)
  const github = connectorApp(kind.kind) === "github"
  const app = APPS.find((a) => a.id === (github ? "github" : kind.kind))
  const name = github ? (kind.auth === "token" ? "github with personal access token" : "github with device code")
    : app?.name ?? kind.kind.replaceAll("_", " ")
  const sources = app?.sources ?? [kind.kind]
  const allowed = connectScopes(kind, role).length > 0

  return (
    <div className="[&+div]:mt-4 [&+div]:border-t [&+div]:border-ob-line [&+div]:pt-4">
      <div className="flex items-start gap-3.5">
        <AppTile sources={sources} size={42} />
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-medium">{name}</p>
          {app ? <p className="mt-0.5 text-[12.5px] leading-snug text-ob-ink-2">{app.syncs}</p> : null}
          {demoCount !== undefined ? (
            <p className="ob-mono mt-2.5 flex items-center gap-2 text-ob-muted">
              <Dot tone={demoCount ? "ok" : "off"} />
              {NUMBER.format(demoCount)} docs · redwood demo data
            </p>
          ) : null}
          {!kind.configured ? (
            <p className="ob-mono mt-2 break-words text-ob-muted">not configured · {kind.reason}</p>
          ) : !accounts.length ? (
            <p className="ob-mono mt-1 text-ob-muted">not connected{allowed ? "" : " · admin required"}</p>
          ) : null}
        </div>
        {kind.configured && allowed ? (
          <button className="ob-pill shrink-0 border border-ob-line px-3 text-[12.5px] leading-7 hover:bg-ob-side"
            aria-label={github || connectorApp(kind.kind) === "google" ? `connect ${name}` : undefined}
            onClick={() => setTarget("new")}>connect</button>
        ) : null}
      </div>
      {accounts.map((account) => (
        <AccountRow key={account.id} account={account} configured={kind.configured} reload={reload} reconnect={() => setTarget(account)} />
      ))}
      {target ? (
        <ConnectDialog kind={kind} name={name} existing={target === "new" ? null : target} close={() => setTarget(null)}
          connected={() => { setTarget(null); reload() }} />
      ) : null}
    </div>
  )
}

function AccountRow({ account, configured, reload, reconnect }: {
  account: Connection
  configured: boolean
  reload: () => void
  reconnect: () => void
}) {
  const { role } = useMe()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const canManage = account.scope === "personal" || role === "admin"
  const latest = Object.values(account.lanes).map((lane) => lane.last_ok_at)
    .filter((date): date is string => !!date).sort((a, b) => Date.parse(b) - Date.parse(a))[0]
  const paused = account.status === "paused"
  const needsAuth = account.status === "needs_auth"
  const item = "block w-full rounded-[9px] px-3 py-2 text-left text-[13px] hover:bg-ob-panel disabled:opacity-50"

  useEffect(() => {
    if (message !== "sync requested") return
    const timer = setTimeout(() => setMessage(""), 4000)
    return () => clearTimeout(timer)
  }, [message])

  async function run(action: "sync" | "pause" | "resume" | "disconnect") {
    setBusy(true)
    setMessage("")
    try {
      if (action === "disconnect") await orgbrain.disconnect(account.id)
      else await orgbrain.connectionAction(account.id, action)
      if (action === "sync") setMessage("sync requested")
      reload()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "couldn’t update connection.")
    } finally {
      setConfirm(false)
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 border-t border-ob-line pt-3" data-connection={account.id}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{account.account_label} · {account.scope === "personal" ? "just me" : "workspace"}</p>
          <p className="ob-mono mt-1 flex items-center gap-2 text-ob-muted">
            <Dot tone={paused ? "off" : account.status === "active" ? "ok" : "err"} />
            {needsAuth ? "needs reconnect" : account.status} · {NUMBER.format(account.docs_count)} docs
            {account.skipped_unsupported ? ` · ${NUMBER.format(account.skipped_unsupported)} unsupported skipped` : null}
            {" · "}{latest ? `synced ${relativeTime(latest)}` : "never synced"}
          </p>
        </div>
        {canManage ? (
          <Popover.Root>
            <Popover.Trigger aria-label={`manage ${account.account_label}`} disabled={busy}
              className="ob-pill grid size-8 shrink-0 place-items-center hover:bg-ob-panel">
              <Ellipsis className="size-4" />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner align="end" sideOffset={6} className="z-50">
                <Popover.Popup className="ob ob-card w-40 p-1.5 shadow-[var(--ob-shadow)]">
                  <Popover.Close className={item} disabled={account.status !== "active"} onClick={() => run("sync")}>sync now</Popover.Close>
                  <Popover.Close className={item} disabled={needsAuth} onClick={() => run(paused ? "resume" : "pause")}>
                    {paused ? "resume" : "pause"}
                  </Popover.Close>
                  <Popover.Close className={item} disabled={!configured} onClick={reconnect}>reconnect</Popover.Close>
                  <Popover.Close className={cn(item, "text-ob-error-ink")} onClick={() => setConfirm(true)}>disconnect</Popover.Close>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        ) : null}
      </div>
      {account.note ? <p className="ob-meta mt-1">{account.note}</p> : null}
      {account.last_error ? <p className="mt-1 text-[12px] text-ob-error-ink">{account.last_error}</p> : null}
      {canManage && !needsAuth && connectorApp(account.kind) === "github" ? (
        <RepoPicker id={account.id} reload={reload} />
      ) : null}
      {confirm ? (
        <div className="mt-2 flex flex-wrap gap-3 text-[13px]">
          <p>disconnect and remove synced documents?</p>
          <button className="text-ob-error-ink underline" disabled={busy} onClick={() => run("disconnect")}>disconnect</button>
          <button disabled={busy} onClick={() => setConfirm(false)}>cancel</button>
        </div>
      ) : null}
      {message ? <p role="status" className="ob-meta mt-1">{message}</p> : null}
    </div>
  )
}

type Connector = SourcesOverview["connectors"][number]

export function ConnectorRow({ connector, onSynced }: { connector: Connector; onSynced: () => void }) {
  const [report, setReport] = useState<SyncReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const sync = async () => {
    setBusy(true)
    setError(null)
    try {
      setReport(await orgbrain.sync(connector.id))
      setTimeout(() => setReport(null), 4000)
      onSynced()
    } catch (e) {
      setError(e instanceof Error ? e.message : "sync failed")
    } finally {
      setBusy(false)
    }
  }

  const behind = connector.indexed < connector.files
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ob-line py-3 first:border-t-0" data-connector={connector.id}>
      <AppTile sources={["files"]} size={34} />
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-medium">{connector.id === "uploads" ? "uploads" : connector.id}</p>
        <p className="ob-mono truncate text-ob-muted">{connector.path ?? connector.kind}</p>
      </div>
      <p className="ob-mono flex items-center gap-2 text-ob-muted tabular-nums">
        <Dot tone={busy || behind ? "run" : "ok"} />
        {connector.indexed} of {connector.files} indexed
        {connector.last_synced_at ? ` · ${relativeTime(connector.last_synced_at)}` : ""}
      </p>
      {connector.kind === "folder" ? (
        <div className="flex w-[140px] justify-end">
          {report ? (
            <span className="ob-mono text-ob-muted tabular-nums" role="status">
              +{report.added} ~{report.updated} -{report.deleted}
            </span>
          ) : (
            <button
              type="button"
              onClick={sync}
              disabled={busy}
              className="ob-pill border border-ob-line px-3 text-[12.5px] leading-7 hover:bg-ob-side disabled:opacity-50"
            >
              {busy ? "syncing" : "sync now"}
            </button>
          )}
        </div>
      ) : null}
      {error ? <p className="w-full text-[13px] text-ob-error-ink">{error}</p> : null}
    </li>
  )
}
