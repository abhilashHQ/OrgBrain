import Link from "next/link"

import { Brain, Scene } from "@/components/cast/cast"
import "./(app)/orgbrain.css"

export default function NotFound() {
  return (
    <main className="ob relative flex min-h-dvh flex-col items-center overflow-hidden">
      <Scene kind="meadow" className="absolute inset-x-0 bottom-0 h-[46vh] w-full" />
      <div className="relative mt-[18vh] flex flex-col items-center px-6 text-center">
        <Brain size={88} eyes="closed" />
        <h1 className="mt-8 text-[56px]! tracking-[-0.05em]!">nothing here.</h1>
        <p className="mt-3 max-w-[420px] text-[17px] leading-[1.8] text-ob-ink-2">
          i looked everywhere i can read. this page was never written down, or it moved.
        </p>
        <Link href="/" className="ob-pill mt-7 bg-ob-ink px-6 text-[15px] leading-[44px] font-medium text-white hover:bg-black/80">
          back to chat
        </Link>
      </div>
    </main>
  )
}
