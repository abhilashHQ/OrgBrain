import { Avatar } from "@/components/ob/bits"
import { Prose } from "@/components/ob/markdown"
import type { Doc } from "@/lib/orgbrain"
import { slackMessages } from "@/lib/thread"

/** A document's text. Slack threads read as messages, everything else as Markdown. */
export function DocBody({ doc }: { doc: Pick<Doc, "source" | "content"> }) {
  const messages = doc.source === "slack" ? slackMessages(doc.content) : null
  if (!messages) return <Prose className="doc md">{doc.content}</Prose>
  return (
    <div className="doc">
      {messages.map((m, i) => (
        <div className="msg" key={i}>
          <Avatar name={m.who.replace(/[._-]+/g, " ")} />
          <div>
            <div className="by">
              <b>{m.who}</b>
            </div>
            <Prose>{m.text}</Prose>
          </div>
        </div>
      ))}
    </div>
  )
}
