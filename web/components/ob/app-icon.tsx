import Image from "next/image"
import { AudioLines, Bookmark, FileText, Folder, type LucideIcon } from "lucide-react"

/** Sources with an official logo in public/apps. Everything else gets a plain glyph. */
const LOGOS = new Set(["slack", "gmail", "google_drive", "github", "linear", "jira", "confluence", "notion", "hubspot"])

const GLYPHS: Record<string, LucideIcon> = { memory: Bookmark, fireflies: AudioLines, folder: Folder }

/** The app a document came from, as its real logo. Sized by the row it sits in. */
export function AppIcon({ source }: { source: string }) {
  if (LOGOS.has(source)) {
    return <Image src={`/apps/${source}.svg`} alt="" width={24} height={24} unoptimized className="app" data-app={source} />
  }
  const Glyph = GLYPHS[source] ?? FileText
  return <Glyph aria-hidden className="i" data-app={source} />
}
