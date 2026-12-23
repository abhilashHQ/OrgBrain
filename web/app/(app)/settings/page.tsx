"use client"

import { useCallback, useEffect, useState } from "react"

import { Dot, PageHead, Screen, ServerDown, Skeleton } from "@/components/ob/bits"
import { Invites, Members, Section, Tokens } from "@/components/ob/account-settings"
import { errorText, sentence } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, type Health, type RuntimeConfig } from "@/lib/orgbrain"

const EFFORTS = ["minimal", "low", "medium", "high"]
const MODELS = ["gpt-6-luna", "gpt-6.2-sol"]
const RUNTIMES = [["codex", "ChatGPT plan"], ["api", "API key"]] as const

function AnswerModel({ initial, onSaved }: { initial: RuntimeConfig; onSaved: (cfg: RuntimeConfig) => void }) {
  const [cfg, setCfg] = useState(initial)
  const [envPresent, setEnvPresent] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  const edit = (patch: Partial<RuntimeConfig>) => {
    setCfg((c) => ({ ...c, ...patch }))
    setSaved(false)
  }

  const save = async () => {
    setSaving(true)
    setError("")
    try {
      setCfg(await orgbrain.saveSettings(cfg))
      const current = await orgbrain.settings()
      setEnvPresent(current.env_present)
      setSaved(true)
      onSaved(current.runtime)
    } catch (e) {
      setError(errorText(e, "Couldn’t save. Try again."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="seg" role="radiogroup" aria-label="Runtime">
        {RUNTIMES.map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={cfg.runtime === value} onClick={() => edit({ runtime: value })}>
            {label}
          </button>
        ))}
      </div>
      {cfg.runtime === "api" ? (
        <label className="fl">
          Base URL
          <input value={cfg.base_url ?? ""} placeholder="https://openrouter.ai/api/v1" onChange={(e) => edit({ base_url: e.target.value })} />
        </label>
      ) : null}
      <label className="fl">
        Model
        <input list="model-suggestions" value={cfg.model} onChange={(e) => edit({ model: e.target.value })} />
      </label>
      <datalist id="model-suggestions">
        {MODELS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      {cfg.runtime === "codex" ? (
        <div className="fl">
          <span id="effort-label">Effort</span>
          <div className="seg" role="radiogroup" aria-labelledby="effort-label">
            {EFFORTS.map((e) => (
              <button key={e} type="button" role="radio" aria-checked={cfg.effort === e} onClick={() => edit({ effort: e })}>
                {sentence(e)}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <label className="fl">
          Environment variable holding the key
          <input className="mono" value={cfg.api_key_env} onChange={(e) => edit({ api_key_env: e.target.value })} />
          {!saved ? <small>The key itself stays on the server. Only its name goes here.</small>
            : envPresent ? <small className="ok">Set on the server</small>
            : <small className="er">Not set on the server, so questions will fail.</small>}
        </label>
      )}
      <div className="sv">
        <button type="button" className="btn pri" onClick={save} disabled={saving}>Save</button>
        {saved ? <span className="ok in" role="status">Saved. The next question uses it.</span> : null}
        {error ? <span className="er" role="alert">{error}</span> : null}
      </div>
    </>
  )
}

export default function SettingsPage() {
  const { role, workspace } = useMe()
  const admin = role === "admin"
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null)
  const [health, setHealth] = useState<Health | "down" | null>(null)
  const [error, setError] = useState(false)

  const load = useCallback(
    () =>
      Promise.all([orgbrain.settings(), orgbrain.health().catch(() => "down" as const)]).then(
        ([settings, current]) => (setCfg(settings.runtime), setHealth(current), setError(false)),
        () => setError(true),
      ),
    [],
  )
  useEffect(() => {
    void load()
  }, [load])

  return (
    <Screen>
      <PageHead title="Settings">{workspace.name}{workspace.kind === "demo" ? ", demo workspace" : ""}</PageHead>
      {error && !cfg ? <ServerDown what="settings" onRetry={() => void load()} />
        : !cfg ? <Skeleton rows={[40, 86, 62, 30, 74, 58]} /> : (
        <>
          {admin ? (
            <>
              <Members />
              <Invites />
            </>
          ) : null}
          <Section title="Answer model" about={admin
            ? "Used for the next question onward. Using a personal ChatGPT plan for a team bot is between you and OpenAI’s terms."
            : "Admins choose this."}>
            {admin ? <AnswerModel initial={cfg} onSaved={(saved) => {
              setCfg(saved)
              void load()
            }} /> : null}
            <p className="as" data-role="health">
              <Dot tone={health === "down" ? "err" : "ok"} />
              {health === "down" ? "Can’t reach the server"
                : `Server is up, answering with ${cfg.runtime === "codex" ? "Codex" : "an API key"} on ${cfg.model}`}
            </p>
          </Section>
          <Tokens />
        </>
      )}
    </Screen>
  )
}
