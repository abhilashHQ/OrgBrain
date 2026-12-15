import Image from "next/image"
import { AudioLines, FileText, type LucideIcon } from "lucide-react"

import { Brain } from "@/components/cast/cast"
import { cn } from "@/lib/utils"

/** Sources with an official logo in public/apps. Everything else gets a plain glyph. */
const LOGOS = new Set(["slack", "gmail", "google_drive", "github", "linear", "jira", "confluence", "notion", "hubspot"])

const GLYPHS: Record<string, LucideIcon> = {
  fireflies: AudioLines,
  files: FileText,
  folder: FileText,
  uploads: FileText,
}

/** The app a document came from, as its real logo. Memory is the brain itself. */
export function AppIcon({ source, size = 16, className }: { source: string; size?: number; className?: string }) {
  if (source === "memory") return <Brain size={size} className={className} />
  if (LOGOS.has(source)) {
    return (
      <Image
        src={`/apps/${source}.svg`}
        alt=""
        aria-hidden
        width={size}
        height={size}
        unoptimized
        className={cn("shrink-0", className)}
        data-app={source}
      />
    )
  }
  const Glyph = GLYPHS[source] ?? FileText
  return <Glyph aria-hidden className={cn("shrink-0 text-ob-ink-2", className)} style={{ width: size, height: size }} data-app={source} />
}

/** A logo on a white rounded tile, for cards and lists. */
export function AppTile({ sources, size = 40, className }: { sources: string[]; size?: number; className?: string }) {
  const icon = sources.length > 1 ? Math.round(size * 0.36) : Math.round(size * 0.52)
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center gap-px rounded-[12px] border border-ob-line bg-white", className)}
      style={{ height: size, width: size }}
    >
      {sources.map((s) => (
        <AppIcon key={s} source={s} size={icon} />
      ))}
    </span>
  )
}
