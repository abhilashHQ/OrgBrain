import { describe, expect, it } from "vitest"

import { slackMessages } from "@/lib/thread"

describe("slackMessages", () => {
  it("splits a thread into messages and keeps a message's later paragraphs with it", () => {
    expect(slackMessages("dev_patel: is the canary up?\n\nmonica.p: yes\n\n- 5%\n- 25%\n\nDev Patel: thanks")).toEqual([
      { who: "dev_patel", text: "is the canary up?" },
      { who: "monica.p", text: "yes\n\n- 5%\n- 25%" },
      { who: "Dev Patel", text: "thanks" },
    ])
  })

  it("leaves anything else alone", () => {
    expect(slackMessages("# Runbook\n\nOwner: Dev")).toBeNull()
    expect(slackMessages("https://example.com is down")).toBeNull()
    expect(slackMessages("")).toBeNull()
  })
})
