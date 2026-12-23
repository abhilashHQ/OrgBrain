import type { Metadata } from "next"

import { orgbrainFonts } from "@web/lib/fonts"
import "./globals.css"

export const metadata: Metadata = {
  title: "orgbrain: one brain for everything your company knows",
  description:
    "Plug in your chat, email, tickets and docs. Ask anything, see the source behind every line, and it remembers what you approve. Open source, runs on your machine.",
}

// Runs before first paint: ?theme= wins, otherwise the page follows the system.
const THEME_SCRIPT = `(function(){var d=document.documentElement,t=new URLSearchParams(location.search).get("theme");
if(t!=="light"&&t!=="dark"){var m=matchMedia("(prefers-color-scheme: dark)");t=m.matches?"dark":"light";m.addEventListener("change",function(e){d.classList.toggle("dark",e.matches)})}
if(t==="dark")d.classList.add("dark")})()`

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${orgbrainFonts} antialiased`} suppressHydrationWarning>
      <body className="ob site">
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {children}
      </body>
    </html>
  )
}
