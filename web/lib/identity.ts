"use client"

import { createContext, useContext, useEffect, useState } from "react"

import { orgbrain, OrgbrainError, type Me } from "@/lib/orgbrain"

export const MeContext = createContext<Me | null>(null)

export function useMe(): Me {
  const me = useContext(MeContext)
  if (!me) throw new Error("useMe requires the signed-in shell")
  return me
}

export function useSession() {
  const [me, setMe] = useState<Me | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let live = true
    async function load() {
      try {
        const current = await orgbrain.me()
        if (live) setMe(current)
      } catch (e) {
        if (!live) return
        if (!(e instanceof OrgbrainError && e.status === 401)) throw e
        const state = await orgbrain.authState()
        if (live) window.location.replace(state.needs_setup ? "/setup" : "/login")
      }
    }
    void load().catch(() => live && setError(true))
    return () => {
      live = false
    }
  }, [])

  return { me, error }
}

const CHATS_CHANGED = "orgbrain:chats"

/** Tells the nav to reload the signed-in person's chat list. */
export function chatsChanged() {
  window.dispatchEvent(new Event(CHATS_CHANGED))
}

export function onChatsChanged(fn: () => void) {
  window.addEventListener(CHATS_CHANGED, fn)
  return () => window.removeEventListener(CHATS_CHANGED, fn)
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/)
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toLowerCase()
}
