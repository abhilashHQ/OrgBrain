import { describe, expect, it } from "vitest"

import { dayGroup, plural, relativeTime, sentence } from "@/lib/format"

const NOW = Date.parse("2026-11-27T12:00:00Z")
const ago = (s: number) => new Date(NOW - s * 1000).toISOString()

describe("relativeTime", () => {
  it("reads like a person", () => {
    expect(relativeTime(ago(10), NOW)).toBe("just now")
    expect(relativeTime(ago(60), NOW)).toBe("1 minute ago")
    expect(relativeTime(ago(5 * 60), NOW)).toBe("5 minutes ago")
    expect(relativeTime(ago(3 * 3600), NOW)).toBe("3 hours ago")
    expect(relativeTime(ago(26 * 3600), NOW)).toBe("yesterday")
    expect(relativeTime(ago(2 * 86400), NOW)).toBe("2 days ago")
    expect(relativeTime(ago(8 * 86400), NOW)).toBe("last week")
    expect(relativeTime(ago(400 * 86400), NOW)).toBe("last year")
  })

  it("handles postgres timestamps with an offset", () => {
    expect(relativeTime("2026-11-27T11:00:00.123456+00:00", NOW)).toBe("1 hour ago")
  })
})

describe("dayGroup", () => {
  const now = new Date(2026, 10, 27, 9).getTime()
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString()

  it("groups by calendar day, not by 24 hours", () => {
    expect(dayGroup(at(27, 0), now)).toBe("Today")
    expect(dayGroup(at(27, 10), now)).toBe("Today")
    expect(dayGroup(at(26, 23), now)).toBe("Yesterday")
    expect(dayGroup(at(26, 1), now)).toBe("Yesterday")
    expect(dayGroup(at(25, 23), now)).toBe("Past week")
    expect(dayGroup(at(20, 9), now)).toBe("Past week")
    expect(dayGroup(at(19, 23), now)).toBe("Older")
  })
})

describe("copy helpers", () => {
  it("counts and capitalises", () => {
    expect(plural(1, "document")).toBe("1 document")
    expect(plural(1234, "document")).toBe("1,234 documents")
    expect(sentence("no such repo")).toBe("No such repo")
  })
})
