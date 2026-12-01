import type { Metadata } from "next"

import { Avatar, Brain, CAST, Critter, Scene, SourceChip, type CritterId } from "@/components/cast/cast"

export const metadata: Metadata = { title: "orgbrain, the cast" }

const ORDER: CritterId[] = ["brain", "chat", "mail", "tickets", "meetings", "docs", "crm", "code", "memory", "files"]
const SOURCES = ["slack", "gmail", "linear", "jira", "fireflies", "google_drive", "confluence", "hubspot", "github", "memory", "files"]

const mono = { fontFamily: "var(--font-geist-mono), ui-monospace, monospace" }
const label = { ...mono, fontSize: 12, color: "#6E6E78" }

export default function BrandPage() {
  return (
    <main style={{ fontFamily: '"General Sans", system-ui, sans-serif', color: "#131316", background: "#fff" }}>
      <link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=general-sans@400,450,500&display=swap" precedence="default" />
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Pixelify+Sans:wght@500;700&display=swap" precedence="default" />

      <section style={{ position: "relative", height: 560, overflow: "hidden" }}>
        <Scene kind="library" className="absolute inset-0 h-full w-full" />
        <div style={{ position: "relative", textAlign: "center", paddingTop: 72 }}>
          <div style={label}>the cast, for review</div>
          <h1 style={{ fontSize: "clamp(48px, 9vw, 96px)", fontWeight: 450, letterSpacing: "-0.055em", lineHeight: 1, marginTop: 14 }}>
            meet <Brain size={84} className="inline-block size-[0.88em] align-[-0.08em]" /> orgbrain
          </h1>
          <p style={{ fontSize: 18, lineHeight: 1.8, color: "#44444D", maxWidth: 560, margin: "16px auto 0" }}>
            one coral brain and nine critters, one per source family. the chrome stays ink and gray. every bit of color on
            screen means a source.
          </p>
        </div>
        <div
          style={{
            position: "absolute",
            left: "50%",
            transform: "translateX(-50%)",
            bottom: -1,
            width: "min(760px, calc(100% - 32px))",
            background: "#fff",
            borderRadius: "28px 28px 0 0",
            padding: "22px 26px 8px",
            boxShadow: "0 18px 40px -16px rgba(0,0,0,.25)",
          }}
        >
          <div style={label}>what orgbrain knows, 2 notes waiting for you</div>
          <Note source="slack" text="perf-canary alerts go to #sre-pager." line="from monica in slack, approved just now" fresh />
          <Note source="google_drive" text="noah patel owns the v2.9 rollout." line="from the rollout checklist in drive, last tuesday" />
        </div>
      </section>

      <section style={{ maxWidth: 1160, margin: "0 auto", padding: "72px 24px" }}>
        <h2 style={{ fontSize: 56, fontWeight: 500, letterSpacing: "-0.045em" }}>the cast.</h2>
        <p style={{ ...label, marginTop: 6 }}>12-cell grid max, flat fill, one tint for detail, two ink eyes. shown at 96, 40 and 20px.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 20, marginTop: 28 }}>
          {ORDER.map((id) => {
            const c = CAST[id]
            return (
              <div key={id} style={{ background: "#F5F5F3", borderRadius: 28, padding: 22 }}>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 14 }}>
                  <Critter id={id} size={96} />
                  <Critter id={id} size={40} />
                  <Critter id={id} size={20} />
                </div>
                <div style={{ fontSize: 20, fontWeight: 500, marginTop: 14, letterSpacing: "-0.02em" }}>{c.name}</div>
                <div style={{ fontSize: 14, lineHeight: 1.6, color: "#55555F", marginTop: 2 }}>{c.job}</div>
                <div style={{ display: "flex", gap: 6, marginTop: 12, ...mono, fontSize: 11 }}>
                  <Swatch hex={c.body} name="body" />
                  <Swatch hex={c.tint} name="tint" />
                  <Swatch hex={c.ink} name="ink" />
                </div>
              </div>
            )
          })}
        </div>

        <h2 style={{ fontSize: 40, fontWeight: 500, letterSpacing: "-0.045em", marginTop: 72 }}>every source, mapped.</h2>
        <p style={{ ...label, marginTop: 6 }}>citation chips: critter plus the source in its ink step (all clear 4.5:1 on white, wash and #F5F5F3).</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 18 }}>
          {SOURCES.map((s) => (
            <SourceChip key={s} source={s} />
          ))}
        </div>

        <h2 style={{ fontSize: 40, fontWeight: 500, letterSpacing: "-0.045em", marginTop: 72 }}>states.</h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 40, marginTop: 20, alignItems: "flex-start" }}>
          <State title="brain, open"><Brain size={64} /></State>
          <State title="brain, thinking"><Brain size={64} eyes="up" /></State>
          <State title="brain, asleep"><Brain size={64} eyes="closed" /></State>
          <State title="waiting for you"><Avatar id="brain" status="waiting" size={44} /></State>
          <State title="working"><Avatar source="slack" status="live" size={44} /></State>
          <State title="idle"><Avatar source="gmail" status="idle" size={44} /></State>
        </div>

        <h2 style={{ fontSize: 40, fontWeight: 500, letterSpacing: "-0.045em", marginTop: 72 }}>approval in chat.</h2>
        <div style={{ maxWidth: 560, marginTop: 18, background: "#F5F5F3", borderRadius: 28, padding: 20 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <Avatar id="brain" status="waiting" size={32} />
            <div style={{ fontWeight: 500 }}>remember this for the team?</div>
          </div>
          <p style={{ fontSize: 16, lineHeight: 1.7, marginTop: 10 }}>perf-canary alerts go to #sre-pager, not #eng-runtime.</p>
          <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
            <Choice k="A" text="yes, remember it" />
            <Choice k="B" text="no, it was a one-off" />
          </div>
        </div>

        <h2 style={{ fontSize: 40, fontWeight: 500, letterSpacing: "-0.045em", marginTop: 72 }}>scenes.</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 20, marginTop: 18 }}>
          {(["sky", "meadow", "library"] as const).map((k) => (
            <div key={k} style={{ position: "relative", height: 220, borderRadius: 28, overflow: "hidden" }}>
              <Scene kind={k} width={480} height={220} cell={12} fade={false} className="absolute inset-0 h-full w-full" />
              <span style={{ position: "absolute", left: 16, top: 14, ...mono, fontSize: 12, background: "#fff", padding: "2px 10px", borderRadius: 999 }}>{k}</span>
            </div>
          ))}
        </div>

        <h2 style={{ fontSize: 40, fontWeight: 500, letterSpacing: "-0.045em", marginTop: 72 }}>the pixel lockup.</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 18 }}>
          <Brain size={56} />
          <span style={{ fontFamily: '"Pixelify Sans", monospace', fontSize: 56, fontWeight: 500, letterSpacing: "-0.01em" }}>orgbrain</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 24, marginTop: 24 }}>
          {[16, 24, 32, 48].map((s) => (
            <span key={s} style={{ display: "inline-grid", placeItems: "center", width: s, height: s, background: "#131316", borderRadius: s * 0.22 }}>
              <Brain size={Math.round(s * 0.78)} />
            </span>
          ))}
          <span style={label}>favicon candidates on ink</span>
        </div>
      </section>
    </main>
  )
}

function Note({ source, text, line, fresh }: { source: string; text: string; line: string; fresh?: boolean }) {
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "12px 0", borderTop: "1px solid #EFEFEC" }}>
      <Critter source={source} size={24} className="mt-0.5 shrink-0" />
      <div>
        <span style={{ fontWeight: 500, fontSize: 16 }}>{text}</span>
        {fresh && (
          <span style={{ ...mono, fontSize: 11, background: "#FFF3C4", color: "#6B5200", padding: "1px 7px", borderRadius: 7, marginLeft: 8 }}>new</span>
        )}
        <span style={{ ...mono, display: "block", fontSize: 12, color: "#6E6E78", marginTop: 2 }}>{line}</span>
      </div>
      <button style={{ marginLeft: "auto", ...mono, fontSize: 12, background: "#F5F5F3", borderRadius: 999, padding: "3px 12px" }}>edit</button>
    </div>
  )
}

function Swatch({ hex, name }: { hex: string; name: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#55555F" }}>
      <i style={{ width: 12, height: 12, borderRadius: 4, background: hex, display: "inline-block" }} />
      {name}
    </span>
  )
}

function State({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <figure style={{ display: "grid", justifyItems: "center", gap: 10 }}>
      {children}
      <figcaption style={label}>{title}</figcaption>
    </figure>
  )
}

function Choice({ k, text }: { k: string; text: string }) {
  return (
    <button style={{ display: "flex", alignItems: "center", gap: 12, background: "#fff", borderRadius: 14, padding: "10px 14px", textAlign: "left", fontSize: 15 }}>
      <span style={{ ...mono, fontSize: 12, width: 22, height: 22, display: "inline-grid", placeItems: "center", borderRadius: 7, background: "#131316", color: "#fff" }}>{k}</span>
      {text}
    </button>
  )
}
