"use client"

import { Check, FileText, Hash, Search } from "lucide-react"
import dynamic from "next/dynamic"
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties } from "react"

import { Skeleton } from "@web/components/ob/bits"
import { plural } from "@web/lib/format"
import { sourceName } from "@web/lib/sources"

import { AppLogo } from "~/components/app-logo"
import { useBrain } from "~/components/use-brain"
import { APP_IDS, COLOR, type AppId } from "~/lib/colors"
import { COUNTS, DEMO_DOCS, TURNS, type Step, type Turn } from "~/lib/demo"
import { calm } from "~/lib/motion"

const DemoDoc = dynamic(() => import("~/components/demo-doc").then((m) => m.DemoDoc), {
  loading: () => <Skeleton rows={[92, 96, 70, 88, 94, 60]} />,
})

const LEFT: AppId[] = ["linear", "slack", "gmail", "hubspot", "fireflies"]
const RIGHT: AppId[] = ["github", "jira", "confluence", "google_drive", "memory"]
const STEP_ICON = { search: Search, lookup: Hash, read: FileText }

const phone = () => window.innerWidth <= 960
const sourceOf = (turn: Turn, i: number): AppId => DEMO_DOCS[turn.answer[i].doc].source
const sourcesOf = (turn: Turn) => [...new Set(turn.answer.map((_, i) => sourceOf(turn, i)))]

function stepText([kind, argument]: Step) {
  if (kind === "read") return `Read ${DEMO_DOCS[argument as keyof typeof DEMO_DOCS].title}`
  return kind === "lookup" ? `Looked up the exact phrase “${argument}”` : `Searched for “${argument}”`
}

function summary({ steps, seconds }: Turn) {
  const read = steps.filter(([kind]) => kind === "read").length
  return `Searched ${plural(steps.length - read, "time")}, read ${plural(read, "document")}${seconds ? ` in ${seconds} seconds` : ""}`
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })
}

/** The brain with a cord to every app, and a demo under it that lights the apps each answer reads. */
export function Hero() {
  const stage = useRef<HTMLElement>(null)
  const play = useRef<HTMLElement>(null)
  const [canvas, brain] = useBrain(() => ({
    size: (w) => (phone() ? Math.min(w * 0.8, 420) : Math.min(512, w * 0.44)),
    at: () => (phone() ? [0.5, 0.46] : [0.47, 0.49]),
    floor: 0.62,
    onStem: (x) => play.current?.style.setProperty("--stem", `${x}px`),
    cables: [...stage.current!.querySelectorAll<HTMLElement>("[data-app-tile]")].map((el) => {
      const left = LEFT.includes(el.dataset.appTile as AppId)
      return { app: el.dataset.appTile as AppId, el, side: () => (phone() ? (left ? "top" : "bottom") : left ? "left" : "right") }
    }),
  }))
  const [turn, setTurn] = useState(TURNS[0])
  /** The step on screen while an answer plays. Null once the answer starts. */
  const [step, setStep] = useState<number | null>(null)
  const [shown, setShown] = useState(TURNS[0].answer.length)
  const [picked, setPicked] = useState(0)
  /** Apps the demo lights, and the one the reader points at, which wins. */
  const [lit, setLit] = useState<AppId[] | null>(null)
  const [hover, setHover] = useState<AppId | null>(null)
  const running = useRef<AbortController | null>(null)
  const apps = useMemo(() => (hover ? [hover] : lit), [hover, lit])

  useEffect(() => brain.light(apps), [brain, apps])

  const start = useCallback(async (next: Turn, auto: boolean) => {
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    const { signal } = controller
    try {
      for (let t = next; ; t = TURNS[(TURNS.indexOf(t) + 1) % TURNS.length]) {
        setTurn(t)
        setPicked(0)
        setLit(null)
        if (calm()) {
          setStep(null)
          setShown(t.answer.length)
          return
        }
        setShown(0)
        const read: AppId[] = []
        for (const [i, [kind, argument]] of t.steps.entries()) {
          setStep(i)
          if (kind === "read") {
            const { source } = DEMO_DOCS[argument as keyof typeof DEMO_DOCS]
            read.push(source)
            setLit([...read])
            brain.pulse(source)
          } else {
            APP_IDS.forEach((app, k) => setTimeout(() => !signal.aborted && brain.pulse(app), k * 50))
          }
          await wait(850, signal)
        }
        setStep(null)
        setLit(sourcesOf(t))
        for (let i = 0; i < t.answer.length; i++) {
          setShown(i + 1)
          setPicked(i)
          brain.pulse(sourceOf(t, i))
          await wait(1100, signal)
        }
        setPicked(0)
        await wait(3200, signal)
        setLit(null)
        if (!auto) return
        await wait(3800, signal)
      }
    } catch (e) {
      if (!signal.aborted) throw e
    }
  }, [brain])

  const begin = useEffectEvent(() => void start(TURNS[0], true))
  useEffect(() => {
    const id = requestAnimationFrame(begin)
    return () => {
      cancelAnimationFrame(id)
      running.current?.abort()
    }
  }, [])

  function pick(i: number) {
    running.current?.abort()
    setStep(null)
    setShown(turn.answer.length)
    setPicked(i)
    setLit(sourcesOf(turn))
    brain.pulse(sourceOf(turn, i))
  }

  const doc = DEMO_DOCS[turn.answer[picked].doc]
  const live = step === null ? null : turn.steps[step]
  const LiveIcon = live ? STEP_ICON[live[0]] : Check
  const tile = (app: AppId) => (
    <button key={app} type="button" className="tile" data-app-tile={app} data-dim={(apps && !apps.includes(app)) || undefined}
      style={{ "--c": COLOR[app] } as CSSProperties}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return
        setHover(app)
        brain.pulse(app)
      }}
      onPointerLeave={() => setHover(null)}
      onClick={() => {
        setLit([app])
        brain.pulse(app)
      }}>
      <AppLogo app={app} />
      <span>
        <b>{sourceName(app)}</b>
        <small className="num">{app in COUNTS ? `${COUNTS[app as keyof typeof COUNTS].toLocaleString("en-US")} docs` : "What you approve"}</small>
      </span>
    </button>
  )

  return (
    <>
      <section className="stage" ref={stage} aria-label="The brain, with an app on every cord">
        <canvas ref={canvas} aria-hidden />
        <div className="apps l">{LEFT.map(tile)}</div>
        <div className="apps r">{RIGHT.map(tile)}</div>
      </section>
      <section className="play" ref={play} aria-label="Demo answers">
        <div className="play-a">
          <div className="ask-q" role="group" aria-label="Pick a question">
            {TURNS.map((t) => (
              <button key={t.id} type="button" aria-pressed={t === turn} onClick={() => void start(t, false)}>{t.question}</button>
            ))}
          </div>
          <div className="ask-a">
            <p className="st ask-s" key={step}>
              <LiveIcon className="i" aria-hidden />
              <span className="t">{live ? stepText(live) : summary(turn)}</span>
            </p>
            {turn.answer.slice(0, shown).map(({ text }, i) => (
              <button key={text} type="button" className="claim in" aria-pressed={picked === i} onClick={() => pick(i)}
                style={{ "--c": COLOR[sourceOf(turn, i)] } as CSSProperties}>
                <i className="cord" />
                {text}
              </button>
            ))}
          </div>
          <p className="ask-n">
            {turn.seconds ? `Recorded run, sped up. The real one took ${turn.seconds} seconds.`
              : "Sample answer, written from the demo company’s real documents."}
          </p>
        </div>
        <div className="play-d">
          <header>
            <p>
              <AppLogo app={doc.source} />
              {sourceName(doc.source)}
            </p>
            <h3 className="doc-t">{doc.title}</h3>
          </header>
          <div className="b" tabIndex={0} role="region" aria-label="The cited document" key={turn.answer[picked].doc}>
            <DemoDoc id={turn.answer[picked].doc} />
          </div>
        </div>
      </section>
    </>
  )
}
