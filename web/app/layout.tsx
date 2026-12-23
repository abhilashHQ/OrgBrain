import type { Metadata } from "next"
import { GeistMono } from "geist/font/mono"
import { GeistSans } from "geist/font/sans"

import { TooltipProvider } from "@/components/ui/tooltip"
import { orgbrainFonts } from "@/lib/fonts"
import "./globals.css"

export const metadata: Metadata = {
  title: "orgbrain",
  description: "One brain for everything your company knows",
}

// Runs before first paint. Theme: ?theme= wins, then the benchmark pages use their stored choice and the app follows the
// system. Also ?record=1 recording mode, with a cursor that hides after 2 s without movement.
const INIT_SCRIPT = `(function(){var d=document.documentElement,q=new URLSearchParams(location.search),t=q.get("theme");
if(t!=="light"&&t!=="dark"){if(location.pathname.indexOf("/benchmark")===0){try{t=localStorage.getItem("theme")}catch(e){}}
else{var m=matchMedia("(prefers-color-scheme: dark)");t=m.matches?"dark":"light";m.addEventListener("change",function(e){d.classList.toggle("dark",e.matches)})}}
if(t==="dark")d.classList.add("dark");
if(q.get("record")==="1"){d.dataset.record="";var h;var wake=function(){delete d.dataset.idle;clearTimeout(h);h=setTimeout(function(){d.dataset.idle=""},2000)};
addEventListener("mousemove",wake,{passive:true});addEventListener("mousedown",wake,{passive:true});wake()}})()`

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${orgbrainFonts} h-full antialiased`} suppressHydrationWarning>
      <body className="flex min-h-full flex-col">
        <script dangerouslySetInnerHTML={{ __html: INIT_SCRIPT }} />
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  )
}
