import type { Components } from "react-markdown"

import { Markdown } from "@/components/ui/markdown"

// Code keeps the page's own colours in both themes, so no syntax highlighter here.
const COMPONENTS: Partial<Components> = {
  code: ({ className, children }) => <code className={className}>{children}</code>,
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
}

export function Prose({ children, className = "md" }: { children: string; className?: string }) {
  return (
    <Markdown className={className} components={COMPONENTS}>
      {children}
    </Markdown>
  )
}
