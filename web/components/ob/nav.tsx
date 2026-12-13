"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { Link2, Notebook, Settings2, SquarePen, type LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"

const ITEMS: { href: string; label: string; icon: LucideIcon; fresh?: boolean }[] = [
  { href: "/", label: "new chat", icon: SquarePen, fresh: true },
  { href: "/memory", label: "memory", icon: Notebook },
  { href: "/connectors", label: "connectors", icon: Link2 },
  { href: "/settings", label: "settings", icon: Settings2 },
]

export function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href)
}

export const ROW = "flex h-8 items-center gap-2.5 rounded-[9px] px-2.5 text-[13.5px] transition-colors"

export function Nav({
  badges = {},
  onNavigate,
  onNewChat,
}: {
  badges?: Record<string, number>
  onNavigate?: () => void
  onNewChat?: () => void
}) {
  const pathname = usePathname()
  return (
    <nav aria-label="main" className="flex flex-col gap-px">
      {ITEMS.map(({ href, label, icon: Icon, fresh }) => {
        const active = isActive(pathname, href)
        const badge = badges[label]
        return (
          <Link
            key={href}
            href={href}
            onClick={fresh ? onNewChat : onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(ROW, active ? "bg-[#ececef] font-medium text-ob-ink" : "text-ob-ink-2 hover:bg-[#ececef] hover:text-ob-ink")}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
            <span className="flex-1">{label}</span>
            {badge ? (
              <span
                className="rounded-full bg-ob-accent px-1.5 text-[11px] leading-[18px] font-medium text-white tabular-nums"
                aria-label={`${badge} waiting`}
              >
                {badge}
              </span>
            ) : null}
          </Link>
        )
      })}
    </nav>
  )
}
