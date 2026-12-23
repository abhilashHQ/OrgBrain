"use client"

import { Dialog } from "@base-ui/react/dialog"
import { Search, X } from "lucide-react"
import { useEffect, useState } from "react"

import { Avatar } from "@/components/ob/bits"
import { useMe } from "@/lib/identity"
import { orgbrain, type Person } from "@/lib/orgbrain"

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export function PersonPicker({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { acting_as, workspace } = useMe()
  const [q, setQ] = useState("")
  const query = useDebounced(q.trim(), 200)
  const [people, setPeople] = useState<Person[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    let live = true
    orgbrain
      .people(query, query ? 20 : 100)
      .then((rows) => live && (setPeople(rows), setError(null)))
      .catch(() => live && setError("Couldn’t load people. Is the API running?"))
    return () => {
      live = false
    }
  }, [open, query])

  const pick = async (id: string | null) => {
    setSaving(true)
    try {
      await orgbrain.actAs(id)
      window.location.reload()
    } catch {
      setError("Couldn’t change who you’re acting as. Try again.")
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <div className="ob">
          <Dialog.Backdrop className="veil" />
          <Dialog.Popup className="dlg">
            <header>
              <Dialog.Title className="grow">Act as a teammate</Dialog.Title>
              <Dialog.Close aria-label="Close" className="ib">
                <X className="i" aria-hidden />
              </Dialog.Close>
            </header>
            <Dialog.Description className="muted">
              See {workspace.name} the way someone there would. What you’re allowed to change stays the same.
            </Dialog.Description>
            <div className="find mt-4">
              <Search className="i" aria-hidden />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" />
            </div>
            {error ? <p className="er mt-3" role="alert">{error}</p> : null}
            <ul className="people" aria-label="People">
              {acting_as ? (
                <li>
                  <button type="button" className="row" disabled={saving} onClick={() => pick(null)}>
                    <X className="i" aria-hidden />
                    <span className="t">Stop acting as {acting_as.name}</span>
                  </button>
                </li>
              ) : null}
              {people?.map((p) => (
                <li key={p.id}>
                  <button type="button" className="row" disabled={saving} onClick={() => pick(p.id)}>
                    <Avatar name={p.name} />
                    <span className="t">{p.name}</span>
                    <span className="ct t">{[p.role, p.team].filter(Boolean).join(", ")}</span>
                  </button>
                </li>
              ))}
              {people && !people.length ? <li className="muted p-3">Nobody by that name. Try a team or a topic.</li> : null}
            </ul>
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
