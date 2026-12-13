"use client"

import { useEffect, useState } from "react"

import { Avatar } from "@/components/cast/cast"
import { AccountSettings } from "@/components/ob/account-settings"
import { useMe } from "@/lib/identity"
import { orgbrain, type Health, type RuntimeConfig } from "@/lib/orgbrain"
import { cn } from "@/lib/utils"

const EFFORTS = ["minimal", "low", "medium", "high"]
const MODELS = ["gpt-6-luna", "gpt-6.2-sol"]

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[14px] font-medium">
        {label}
      </label>
      {children}
    </div>
  )
}

const INPUT =
  "h-11 rounded-[14px] bg-ob-panel px-4 text-[15px] outline-none placeholder:text-ob-muted focus-visible:outline-2 focus-visible:outline-ob-ink"

export default function SettingsPage() {
  const { role, workspace } = useMe()
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null)
  const [envPresent, setEnvPresent] = useState<boolean | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)

  function refreshHealth(runtime: RuntimeConfig) {
    return orgbrain.health()
      .then(({ status }) => setHealth({ status, runtime: runtime.runtime, model: runtime.model }))
      .catch(() => setHealth(null))
  }

  useEffect(() => {
    let live = true
    orgbrain
      .settings()
      .then((s) => {
        if (!live) return
        setCfg(s.runtime)
        setEnvPresent(s.env_present)
        void refreshHealth(s.runtime)
      })
      .catch(() => live && setError("couldn't load settings. is the api running?"))
    return () => {
      live = false
    }
  }, [])

  const edit = (patch: Partial<RuntimeConfig>) => {
    setCfg((c) => c && { ...c, ...patch })
    setSaved(false)
  }

  const save = async () => {
    if (!cfg) return
    setSaving(true)
    setError(null)
    try {
      setCfg(await orgbrain.saveSettings(cfg))
      const s = await orgbrain.settings()
      setEnvPresent(s.env_present)
      setSaved(true)
      await refreshHealth(s.runtime)
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn't save")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-[920px] px-6 pt-16 pb-16">
      <h1>settings</h1>
      <p className="mt-3 text-ob-ink-2">{workspace.name}</p>
      <AccountSettings />

      {cfg && role === "admin" ? (
        <section className="ob-card mt-8 flex flex-col gap-6 p-6" aria-label="model">
          <h2 className="text-[16px] font-medium">answer model</h2>
          <div role="radiogroup" aria-label="runtime" className="ob-pill inline-flex self-start bg-ob-panel p-1">
            {(
              [
                ["codex", "chatgpt plan (codex cli)"],
                ["api", "api key"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={cfg.runtime === value}
                onClick={() => edit({ runtime: value })}
                className={cn(
                  "ob-pill px-4 text-[14px] leading-9",
                  cfg.runtime === value ? "bg-ob-bg font-medium shadow-[0_1px_3px_rgb(0_0_0/0.08)]" : "text-ob-ink-2 hover:text-ob-ink",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {cfg.runtime === "api" ? (
            <Field label="base url" id="base-url">
              <input
                id="base-url"
                className={INPUT}
                value={cfg.base_url ?? ""}
                placeholder="https://openrouter.ai/api/v1"
                onChange={(e) => edit({ base_url: e.target.value })}
              />
            </Field>
          ) : null}

          <Field label="model" id="model">
            <input
              id="model"
              list="model-suggestions"
              className={INPUT}
              value={cfg.model}
              onChange={(e) => edit({ model: e.target.value })}
            />
            <datalist id="model-suggestions">
              {MODELS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>

          {cfg.runtime === "codex" ? (
            <div className="flex flex-col gap-1.5">
              <span id="effort-label" className="text-[14px] font-medium">
                effort
              </span>
              <div role="radiogroup" aria-labelledby="effort-label" className="flex gap-2">
                {EFFORTS.map((e) => (
                  <button
                    key={e}
                    type="button"
                    role="radio"
                    aria-checked={cfg.effort === e}
                    onClick={() => edit({ effort: e })}
                    className={cn(
                      "ob-pill px-4 text-[14px] leading-9",
                      cfg.effort === e ? "bg-ob-ink text-white" : "bg-ob-panel hover:bg-ob-line",
                    )}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <Field label="key env var" id="key-env">
              <input
                id="key-env"
                className={cn(INPUT, "font-mono text-[14px]")}
                value={cfg.api_key_env}
                onChange={(e) => edit({ api_key_env: e.target.value })}
              />
              {envPresent !== null && saved ? (
                <p className={cn("text-[13px]", envPresent ? "text-ob-ok-ink" : "text-ob-error-ink")}>
                  {envPresent ? "set on the server" : "not set on the server, the api will refuse this"}
                </p>
              ) : null}
            </Field>
          )}

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="ob-pill bg-ob-ink px-6 text-[14px] leading-10 font-medium text-white hover:bg-black/80 disabled:opacity-50"
            >
              save
            </button>
            {saved ? (
              <span className="ob-meta" role="status">
                saved. the next question uses it.
              </span>
            ) : null}
          </div>
          {error ? (
            <p className="text-[14px] text-ob-error-ink" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      ) : error ? (
        <p className="mt-8 text-ob-muted">{error}</p>
      ) : null}

      <section className="ob-panel mt-6 flex items-center gap-4 p-6" aria-label="health" data-role="health">
        <Avatar id="brain" status={health ? "live" : "idle"} size={44} />
        <div>
          <p className="text-[15px] font-medium">health</p>
          {health ? (
            <p className="text-[15px]">
              {health.status}, answering with <span className="ob-mono text-[13px]">{health.runtime}</span>
              {health.model ? (
                <>
                  {" "}
                  on <span className="ob-mono text-[13px]">{health.model}</span>
                </>
              ) : null}
            </p>
          ) : (
            <p className="text-[15px] text-ob-muted">can&apos;t reach the api</p>
          )}
        </div>
      </section>

      <section className="mt-6 px-1">
        <p className="ob-mono text-ob-muted">using a personal chatgpt plan for a team bot is between you and openai&apos;s terms.</p>
      </section>
    </div>
  )
}
