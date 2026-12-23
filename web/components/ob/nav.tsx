"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { Bookmark, Plug, Plus, Settings, type LucideIcon } from "lucide-react"

const ITEMS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/", label: "New chat", icon: Plus },
  { href: "/memory", label: "Memory", icon: Bookmark },
  { href: "/connectors", label: "Connectors", icon: Plug },
  { href: "/settings", label: "Settings", icon: Settings },
]

export function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href)
}

export function Nav({ waiting, onNavigate, onNewChat }: { waiting: number; onNavigate: () => void; onNewChat: () => void }) {
  const pathname = usePathname()
  return (
    <nav aria-label="Main">
      {ITEMS.map(({ href, label, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          className="row"
          onClick={href === "/" ? onNewChat : onNavigate}
          aria-current={isActive(pathname, href) ? "page" : undefined}
        >
          <Icon className="i" aria-hidden />
          <span className="t grow">{label}</span>
          {href === "/memory" && waiting ? <span className="ct num">{waiting} to approve</span> : null}
        </Link>
      ))}
    </nav>
  )
}
