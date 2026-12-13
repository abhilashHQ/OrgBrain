"use client"

import { useState } from "react"

import { orgbrain } from "@/lib/orgbrain"

export function toggleRepo(selected: string[], repo: string) {
  return selected.includes(repo) ? selected.filter((name) => name !== repo) : [...selected, repo]
}

export function matchingRepos(repos: string[], search: string) {
  const query = search.trim().toLowerCase()
  return repos.filter((repo) => repo.toLowerCase().includes(query))
}

export function RepoPicker({ id, reload }: { id: string; reload: () => void }) {
  const [repos, setRepos] = useState<string[] | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function open() {
    setBusy(true)
    setError("")
    try {
      const options = await orgbrain.repoOptions(id)
      setRepos([...new Set([...options.repos, ...options.selected])])
      setSelected(options.selected)
      setSearch("")
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn’t load repos.")
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    setBusy(true)
    setError("")
    try {
      await orgbrain.saveRepos(id, selected)
      setRepos(null)
      reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn’t save repos.")
    } finally {
      setBusy(false)
    }
  }

  const matches = matchingRepos(repos ?? [], search)
  return (
    <div className="mt-2 text-[13px]">
      {repos === null ? (
        <button className="underline" disabled={busy} onClick={open}>{busy ? "loading repos…" : "pick repos"}</button>
      ) : (
        <fieldset disabled={busy}>
          <legend>everyone in this workspace can search the selected repos, including private ones.</legend>
          <input type="search" aria-label="search repos" placeholder="search repos" value={search}
            className="my-2 w-full rounded-lg border border-ob-line px-2 py-1" onChange={(event) => setSearch(event.target.value)} />
          <div className="max-h-52 space-y-1 overflow-y-auto">
            {matches.map((repo) => (
              <label key={repo} className="flex items-center gap-2 break-all">
                <input type="checkbox" checked={selected.includes(repo)} onChange={() => setSelected((current) => toggleRepo(current, repo))} />
                {repo}
              </label>
            ))}
            {!matches.length ? <p>{repos.length ? "no matches." : "no repos available."}</p> : null}
          </div>
          <div className="mt-2 flex items-center gap-3">
            <button className="underline" onClick={save}>save</button>
            <button onClick={() => { setRepos(null); setError("") }}>cancel</button>
            <span className="ob-meta">{selected.length} selected</span>
          </div>
        </fieldset>
      )}
      {error ? <p role="alert" className="mt-1 text-ob-error-ink">{error}</p> : null}
    </div>
  )
}
