import { useSyncExternalStore } from "react"

const REDUCED = "(prefers-reduced-motion: reduce)"

/** True when the reader asked for less motion. Only call it in the browser. */
export const calm = () => window.matchMedia(REDUCED).matches

function onThemeChange(changed: () => void) {
  const observer = new MutationObserver(changed)
  observer.observe(document.documentElement, { attributeFilter: ["class"] })
  return () => observer.disconnect()
}

export function useDark(): boolean {
  return useSyncExternalStore(onThemeChange, () => document.documentElement.classList.contains("dark"), () => false)
}

/** Calls `frame` with 0 to 1 over `ms`, or once with 1 when motion is off. Returns a stop function. */
export function tween(ms: number, frame: (k: number) => void): () => void {
  if (calm()) {
    frame(1)
    return () => {}
  }
  let start: number | undefined
  let id = requestAnimationFrame(function step(now) {
    start ??= now
    const k = Math.min(1, (now - start) / ms)
    frame(k)
    if (k < 1) id = requestAnimationFrame(step)
  })
  return () => cancelAnimationFrame(id)
}

export const smooth = (k: number) => k * k * (3 - 2 * k)
