"use client"

import { Check, Copy } from "lucide-react"
import { useState } from "react"

export function CopyBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="relative">
      <pre tabIndex={0} aria-label="quickstart commands" className="overflow-x-auto rounded-[14px] bg-ob-ink p-5 pr-14 font-mono text-[13.5px] leading-7 text-white">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        aria-label={copied ? "copied" : "copy the commands"}
        onClick={() =>
          navigator.clipboard.writeText(code).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }
        className="ob-pill absolute top-3 right-3 grid size-8 place-items-center bg-white/10 text-white hover:bg-white/20"
      >
        {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      </button>
    </div>
  )
}
