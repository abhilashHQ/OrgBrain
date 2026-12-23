"use client"

import { Search } from "lucide-react"
import { useEffect, useState } from "react"

import { Skeleton } from "@/components/ob/bits"
import { errorText } from "@/lib/format"
import { orgbrain } from "@/lib/orgbrain"

export function toggleRepo(selected: string[], repo: string) {
  return selected.includes(repo) ? selected.filter((name) => name !== repo) : [...selected, repo]
}

export function matchingRepos(repos: string[], search: string) {
  const query = search.trim().toLowerCase()
  return repos.filter((repo) => repo.toLowerCase().includes(query))
}

export function RepoPicker({ id, onSaved, onClose }: { id: string; onSaved: () => void; onClose: () => void }) {
  const [repos, setRepos] = useState<string[] | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let live = true
    orgbrain
      .repoOptions(id)
      .then((options) => {
        if (!live) return
        setRepos([...new Set([...options.repos, ...options.selected])])
        setSelected(options.selected)
      })
      .catch((e) => live && setError(errorText(e, "Couldn’t load the repos.")))
    return () => {
      live = false
    }
  }, [id])

  async function save() {
    setBusy(true)
    setError("")
    try {
      await orgbrain.saveRepos(id, selected)
      onSaved()
    } catch (e) {
      setError(errorText(e, "Couldn’t save the repos."))
      setBusy(false)
    }
  }

  const matches = matchingRepos(repos ?? [], search)
  return (
    <fieldset className="repos" disabled={busy}>
      <legend>Everyone in this workspace can search the repos you pick, including private ones.</legend>
      {repos ? (
        <>
          <div className="find">
            <Search className="i" aria-hidden />
            <input type="search" aria-label="Search repos" placeholder="Search repos" value={search} autoFocus
              onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="repo-l">
            {matches.map((repo) => (
              <label key={repo}>
                <input type="checkbox" checked={selected.includes(repo)} onChange={() => setSelected((s) => toggleRepo(s, repo))} />
                <span className="t">{repo}</span>
              </label>
            ))}
            {!matches.length ? <p className="muted">{repos.length ? "No matches." : "No repos available."}</p> : null}
          </div>
        </>
      ) : error ? null : <Skeleton rows={[60, 44, 72]} />}
      {error ? <p role="alert" className="er mb-3">{error}</p> : null}
      <div className="rb">
        <span className="grow muted num">{repos ? `${selected.length} selected` : null}</span>
        <button type="button" className="btn sec" onClick={onClose}>Cancel</button>
        {repos ? <button type="button" className="btn pri" onClick={save}>Save</button> : null}
      </div>
    </fieldset>
  )
}
