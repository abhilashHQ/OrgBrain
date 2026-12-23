"use client"

import { Check, Lock } from "lucide-react"
import { useEffect, useState } from "react"

import { AppLogo } from "~/components/app-logo"
import { useBrain } from "~/components/use-brain"
import type { AppId } from "~/lib/colors"

const PEOPLE = ["Monica", "Dev", "Ethan"] as const
type Person = (typeof PEOPLE)[number]

// Who can search what follows docs/google.md, docs/slack.md and docs/github.md.
const ITEMS: { app: AppId; name: string; where: string; who: readonly Person[] }[] = [
  { app: "slack", name: "#incidents", where: "Public channel", who: PEOPLE },
  { app: "slack", name: "#leads", where: "Private channel", who: ["Monica"] },
  { app: "gmail", name: "Re: renewal terms", where: "Monica’s mailbox", who: ["Monica"] },
  { app: "google_drive", name: "Q1 capacity plan", where: "Shared with Dev", who: ["Monica", "Dev"] },
  { app: "github", name: "redwood/runtime", where: "Selected private repo", who: PEOPLE },
  { app: "memory", name: "perf-canary alerts go to #sre-pager", where: "Approved note", who: PEOPLE },
]

/** The same brain with only the cords one person is allowed to search. */
export function Access() {
  const [canvas, brain] = useBrain(() => ({ size: (w) => Math.min(520, w * 0.84), at: () => [0.5, 0.46], yaw: -1.2, pitch: 0.22, floor: 0.05 }))
  const [person, setPerson] = useState<Person>("Monica")
  const open = ITEMS.filter((item) => item.who.includes(person))

  useEffect(() => {
    const apps = [...new Set(ITEMS.filter((item) => item.who.includes(person)).map((item) => item.app))]
    brain.light(apps)
    const timers = apps.map((app, i) => setTimeout(() => brain.pulse(app), i * 80))
    return () => timers.forEach(clearTimeout)
  }, [brain, person])

  return (
    <>
      <div>
        <h2>Everyone asks the same brain and gets their own view</h2>
        <p className="sub">
          Each app’s sharing rules run inside the search, before the model sees anything. The files are examples and the rules are the real ones.
        </p>
        <div className="acc-h">
          <div className="seg" role="group" aria-label="Who is asking">
            {PEOPLE.map((name) => (
              <button key={name} type="button" aria-pressed={person === name} onClick={() => setPerson(name)}>{name} asks</button>
            ))}
          </div>
          <span className="muted" role="status">{open.length} of {ITEMS.length} searchable</span>
        </div>
        <ul className="acc">
          {ITEMS.map((item) => {
            const allowed = item.who.includes(person)
            const Icon = allowed ? Check : Lock
            return (
              <li key={item.name} className={allowed ? undefined : "no"}>
                <AppLogo app={item.app} />
                <span>
                  <b>{item.name}</b>
                  <small>{item.where}</small>
                </span>
                <span className="acc-s">
                  <Icon className="i" aria-hidden />
                  {allowed ? "Searchable" : "Hidden"}
                </span>
              </li>
            )
          })}
        </ul>
      </div>
      <canvas ref={canvas} aria-hidden />
    </>
  )
}
