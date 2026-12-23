"use client"

import { Popover } from "@base-ui/react/popover"
import { Check, ChevronDown, Menu } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Fragment, useCallback, useEffect, useState } from "react"

import { Avatar, Fail, Mark, Skeleton } from "@/components/ob/bits"
import { newChat } from "@/components/ob/chat"
import { Nav } from "@/components/ob/nav"
import { PersonPicker } from "@/components/ob/person-picker"
import { dayGroup } from "@/lib/format"
import { MeContext, onChatsChanged, useMe, useSession } from "@/lib/identity"
import { orgbrain, type ConversationRow } from "@/lib/orgbrain"

function useChats(): ConversationRow[] | null {
  const [chats, setChats] = useState<ConversationRow[] | null>(null)
  const load = useCallback(() => {
    orgbrain
      .conversations()
      .then(setChats)
      .catch(() => {})
  }, [])
  useEffect(() => {
    load()
    return onChatsChanged(load)
  }, [load])
  return chats
}

function usePendingCount(enabled: boolean): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let live = true
    const load = () =>
      orgbrain
        .memories("pending")
        .then((rows) => live && setCount(rows.length))
        .catch(() => {})
    load()
    const t = setInterval(load, 15000)
    window.addEventListener("orgbrain:memories", load)
    return () => {
      live = false
      clearInterval(t)
      window.removeEventListener("orgbrain:memories", load)
    }
  }, [enabled])
  return enabled ? count : 0
}

export function Shell({ children }: { children: React.ReactNode }) {
  const { me, error } = useSession()
  if (error || !me) {
    return (
      <main className="scroll">
        <div className="col pt-14">
          {error ? (
            <Fail title="Couldn’t load your account" onAction={() => window.location.reload()}>
              orgbrain’s server didn’t answer. Check that the API is running, then try again.
            </Fail>
          ) : (
            <Skeleton rows={[62, 40, 96, 90, 52]} />
          )}
        </div>
      </main>
    )
  }
  return (
    <MeContext.Provider value={me}>
      <SignedInShell>{children}</SignedInShell>
    </MeContext.Provider>
  )
}

function AccountMenu({ onPick }: { onPick: () => void }) {
  const { user, workspace, workspaces, role, acting_as } = useMe()
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const change = async (id?: string) => {
    setPending(true)
    setError(false)
    try {
      if (id) await orgbrain.switchWorkspace(id)
      else await orgbrain.logout()
      window.location.replace(id ? "/" : "/login")
    } catch {
      setError(true)
      setPending(false)
    }
  }

  return (
    <Popover.Root>
      <Popover.Trigger className="acct" aria-label={`Account: ${user.name}`}>
        <Avatar name={user.name} />
        <span className="grow">
          <b className="t">{user.name}</b>
          <small className="t">
            {acting_as ? `Acting as ${acting_as.name}` : `${role === "admin" ? "Admin" : "Member"}, ${workspace.name}`}
          </small>
        </span>
        <ChevronDown className="i muted" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="center" sideOffset={0} className="ob z-30">
          <Popover.Popup className="menu up">
            <Popover.Title>Workspaces</Popover.Title>
            {workspaces.map((w) => (
              <button key={w.id} type="button" aria-current={w.id === workspace.id || undefined}
                disabled={pending} onClick={() => w.id !== workspace.id && change(w.id)}>
                <span className="t">{w.name}{w.kind === "demo" ? " (demo)" : ""}</span>
                {w.id === workspace.id ? <Check className="i" aria-hidden /> : null}
              </button>
            ))}
            <hr />
            {workspace.kind === "demo" ? <Popover.Close onClick={onPick}>Act as a teammate</Popover.Close> : null}
            <button type="button" disabled={pending} onClick={() => change()}>Log out</button>
            {error ? <p className="er" role="alert">That didn’t go through. Try again.</p> : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

function Chats({ chats, onNavigate }: { chats: ConversationRow[]; onNavigate: () => void }) {
  const pathname = usePathname()
  if (!chats.length) return <p>Your chats show up here.</p>
  const groups = Map.groupBy(chats, (c) => dayGroup(c.updated_at))
  return [...groups].map(([day, rows]) => (
    <Fragment key={day}>
      <h2>{day}</h2>
      <ul aria-label={`Chats, ${day.toLowerCase()}`}>
        {rows.map((c) => (
          <li key={c.id}>
            <Link href={`/c/${c.id}`} onClick={onNavigate} className="row" aria-current={pathname === `/c/${c.id}` ? "page" : undefined}>
              <span className="t">{c.title || "Untitled"}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Fragment>
  ))
}

function SignedInShell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const { role, workspace } = useMe()
  const chats = useChats()
  const pending = usePendingCount(role === "admin")
  const close = () => setOpen(false)
  const fresh = () => {
    close()
    newChat()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [open])

  return (
    <>
      <aside className="side" data-open={open || undefined} aria-label="Sidebar">
        <div className="bar">
          <Link href="/" onClick={fresh} className="brand">
            <Mark />
            orgbrain
          </Link>
        </div>
        <Nav onNavigate={close} onNewChat={fresh} waiting={pending} />
        <div className="chats">{chats ? <Chats chats={chats} onNavigate={close} /> : null}</div>
        <AccountMenu onPick={() => setPicking(true)} />
      </aside>
      {open ? <div className="fixed inset-0 z-10" onClick={close} aria-hidden /> : null}
      {workspace.kind === "demo" ? <PersonPicker open={picking} onOpenChange={setPicking} /> : null}
      <main className="main">
        <button type="button" className="ib menu-b" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}>
          <Menu className="i" aria-hidden />
        </button>
        {children}
      </main>
    </>
  )
}
