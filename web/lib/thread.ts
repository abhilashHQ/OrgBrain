export type Message = { who: string; text: string }

/** A Slack thread stored as "name: message" blocks, or null when the text isn't one. */
export function slackMessages(content: string): Message[] | null {
  const out: Message[] = []
  for (const block of content.trim().split(/\n{2,}/)) {
    const m = block.match(/^([\p{L}\d][\p{L}\d ._'-]{0,39}): (?!\/\/)([\s\S]+)$/u)
    if (m) out.push({ who: m[1], text: m[2] })
    else if (out.length) out[out.length - 1].text += `\n\n${block}`
    else return null
  }
  return out.length ? out : null
}
