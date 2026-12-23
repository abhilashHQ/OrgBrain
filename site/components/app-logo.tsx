import { AudioLines, Bookmark, Folder } from "lucide-react"
import Image, { type StaticImageData } from "next/image"

import confluence from "@web/public/apps/confluence.svg"
import github from "@web/public/apps/github.svg"
import gmail from "@web/public/apps/gmail.svg"
import google_drive from "@web/public/apps/google_drive.svg"
import hubspot from "@web/public/apps/hubspot.svg"
import jira from "@web/public/apps/jira.svg"
import linear from "@web/public/apps/linear.svg"
import slack from "@web/public/apps/slack.svg"

const LOGOS: Record<string, StaticImageData> = { confluence, github, gmail, google_drive, hubspot, jira, linear, slack }
const GLYPHS = { memory: Bookmark, fireflies: AudioLines, files: Folder }

/** The web app's AppIcon reads /apps from public/. Imported files get the base path that GitHub Pages needs. */
export function AppLogo({ app }: { app: string }) {
  if (LOGOS[app]) return <Image src={LOGOS[app]} alt="" width={24} height={24} unoptimized className="app" data-app={app} />
  const Glyph = GLYPHS[app as keyof typeof GLYPHS]
  return <Glyph className="i" aria-hidden />
}
