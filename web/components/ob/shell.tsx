"use client"

import { Popover } from "@base-ui/react/popover"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useCallback, useEffect, useState } from "react"
import { Menu, X } from "lucide-react"

import { newChat } from "@/components/ob/chat"
import { Brain } from "@/components/cast/cast"
import { Nav } from "@/components/ob/nav"
import { AdminPill, PersonAvatar, PersonPicker } from "@/components/ob/person-picker"
import { MeContext, onChatsChanged, useMe, useSession } from "@/lib/identity"
import { orgbrain, type ConversationRow } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

/** The benchmark's init script may have set dark mode; the app is light only in v1. */
export function LightOnly() {
  useEffect(() => {
    document.documentElement.classList.remove("dark")
  }, [])
  return null
}

function useChats(): ConversationRow[] {
  const [chats, setChats] = useState<ConversationRow[]>([])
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
  if (error) return <p role="alert" className="m-auto">couldn&apos;t load your account. reload to try again.</p>
  if (!me) return null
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
    try {
      if (id) await orgbrain.switchWorkspace(id)
      else await orgbrain.logout()
      window.location.replace(id ? "/" : "/login")
    } catch {
      setError(true)
      setPending(false)
    }
  }
  const item = "block w-full truncate rounded-[9px] px-3 py-2 text-left text-[13px] hover:bg-ob-panel disabled:opacity-60"

  return (
    <div className="flex items-center gap-2.5 px-2 pt-3 pb-1.5">
      <PersonAvatar person={user} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{user.name}</p>
        <p className="flex items-center gap-1.5 text-[11.5px] text-ob-ink-2">
          {role === "admin" ? <AdminPill className="shrink-0" /> : null}
          <span className="truncate">{workspace.name}</span>
        </p>
        {acting_as ? <p className="ob-meta truncate">as {acting_as.name}</p> : null}
      </div>
      <Popover.Root>
        <Popover.Trigger className="ob-pill shrink-0 border border-ob-line bg-ob-bg px-2.5 text-[11.5px] leading-6 text-ob-ink-2 hover:text-ob-ink">
          switch
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="end" sideOffset={12} className="z-50">
            <Popover.Popup className="ob ob-card max-h-[70vh] w-[218px] overflow-y-auto p-1.5 shadow-[var(--ob-shadow)]">
              <Popover.Title className="ob-meta px-3 py-1">workspaces</Popover.Title>
              {workspaces.map((w) => (
                <button key={w.id} className={cn(item, w.id === workspace.id && "bg-ob-panel font-medium")}
                  aria-current={w.id === workspace.id} disabled={pending || w.id === workspace.id} onClick={() => change(w.id)}>
                  {w.name}{w.kind === "demo" ? " (demo)" : ""}
                </button>
              ))}
              <div className="my-1.5 border-t border-ob-line" />
              {workspace.kind === "demo" ? (
                <Popover.Close className={item} onClick={onPick}>act as</Popover.Close>
              ) : null}
              <button className={item} disabled={pending} onClick={() => change()}>log out</button>
              {error ? <p className="px-3 text-ob-error-ink" role="alert">couldn&apos;t save. try again.</p> : null}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

function SignedInShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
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

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? "close menu" : "open menu"}
        aria-expanded={open}
        className="ob-pill fixed top-3 left-3 z-40 flex size-10 items-center justify-center border border-ob-line bg-ob-bg min-[900px]:hidden"
      >
        {open ? <X className="size-4" aria-hidden /> : <Menu className="size-4" aria-hidden />}
      </button>
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-30 flex w-[252px] shrink-0 flex-col border-r border-ob-line bg-ob-side px-2.5 pt-3.5 pb-2.5",
          "transition-transform min-[900px]:sticky min-[900px]:top-0 min-[900px]:h-dvh min-[900px]:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <Link href="/" onClick={fresh} className="flex items-center gap-2 px-2 pt-1 pb-3.5 max-[899px]:pl-12">
          <Brain size={24} />
          <span className="text-[16px] font-semibold tracking-[-0.02em]">orgbrain</span>
        </Link>
        <Nav onNavigate={close} onNewChat={fresh} badges={{ memory: pending }} />
        <div className="mt-5 min-h-0 flex-1 overflow-y-auto">
          <h2 className="px-2.5 pb-1.5 text-[11.5px] text-ob-muted">recent</h2>
          {chats.length ? (
            <ul aria-label="chats" className="flex flex-col gap-px">
              {chats.map((c) => {
                const href = `/c/${c.id}`
                return (
                  <li key={c.id}>
                    <Link
                      href={href}
                      onClick={close}
                      aria-current={pathname === href ? "page" : undefined}
                      className={cn(
                        "block truncate rounded-[9px] px-2.5 py-1.5 text-[13px]",
                        pathname === href ? "bg-[#ececef] text-ob-ink" : "text-ob-ink-2 hover:bg-[#ececef] hover:text-ob-ink",
                      )}
                    >
                      {c.title || "untitled"}
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="ob-meta px-2.5">your chats show up here.</p>
          )}
        </div>
        <AccountMenu onPick={() => setPicking(true)} />
      </aside>
      {open ? <div className="fixed inset-0 z-20 bg-black/10 min-[900px]:hidden" onClick={close} aria-hidden /> : null}
      {workspace.kind === "demo" ? <PersonPicker open={picking} onOpenChange={setPicking} /> : null}
      <main className="min-w-0 flex-1">{children}</main>
    </>
  )
}
