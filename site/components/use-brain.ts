"use client"

import { useEffect, useEffectEvent, useMemo, useRef, type RefObject } from "react"

import type { Brain, BrainOptions } from "~/lib/brain"
import type { AppId } from "~/lib/colors"
import { useDark } from "~/lib/motion"

export type BrainHandle = {
  light: (apps: readonly AppId[] | null) => void
  pulse: (app: AppId) => void
}

/** Draws a brain in the returned canvas. three.js loads after the page does, and nothing breaks without WebGL. */
export function useBrain(options: () => BrainOptions): [RefObject<HTMLCanvasElement | null>, BrainHandle] {
  const canvas = useRef<HTMLCanvasElement>(null)
  const brain = useRef<Brain | null>(null)
  const lit = useRef<readonly AppId[] | null>(null)
  const dark = useDark()
  const current = useEffectEvent(options)

  useEffect(() => {
    let live = true
    import("~/lib/brain")
      .then(({ Brain }) => {
        if (!live || !canvas.current) return
        brain.current = new Brain(canvas.current, dark, current())
        brain.current.light(lit.current)
      })
      .catch((e) => console.warn("the brain needs WebGL", e))
    return () => {
      live = false
      brain.current?.destroy()
      brain.current = null
    }
  }, [dark])

  const handle = useMemo<BrainHandle>(() => ({
    light: (apps) => {
      lit.current = apps
      brain.current?.light(apps)
    },
    pulse: (app) => brain.current?.pulse(app),
  }), [])
  return [canvas, handle]
}
