import type { CSSProperties, ReactNode } from "react"
import { Terminal } from "lucide-react"

import { Avatar, CopyButton, Mark } from "@web/components/ob/bits"

import { Access } from "~/components/access"
import { AppLogo } from "~/components/app-logo"
import { Field } from "~/components/field"
import { Hero } from "~/components/hero"
import { Memory } from "~/components/memory"
import { Peek } from "~/components/peek"
import { SlackApprove } from "~/components/slack-approve"
import { Versions } from "~/components/versions"
import { COLOR } from "~/lib/colors"
import { TOTAL } from "~/lib/demo"

const REPO = "https://github.com/abhilashHQ/OrgBrain"
const QUICKSTART = `git clone ${REPO}.git orgbrain && cd orgbrain
cp .env.example .env
docker compose up -d
docker compose run --rm runner codex login --device-auth
docker compose run --rm api orgbrain demo`

const READS = [
  ["slack", "Slack", "Threads in the channels you invite it to"],
  ["gmail", "Gmail", "Your threads, searchable only by you"],
  ["google_drive", "Google Drive", "Docs, Slides, first sheet of a spreadsheet"],
  ["github", "GitHub", "Issues, PRs, discussions, Markdown docs"],
  ["files", "Folders and uploads", ".md, .txt, .pdf and .docx files"],
]
const NEEDS = [
  ["NVIDIA GPU", "3 GB of free VRAM. There’s no CPU mode."],
  ["6 GB of RAM", "for Docker. The stack measured 5.2 GB while answering."],
  ["40 GB of disk", "The demo index is a 9.1 GB download."],
  ["A model", "Codex on a ChatGPT plan, or an OpenAI-compatible API."],
]
const MCP = `search({
  query: "default TTL for the handoff token",
  sources: ["confluence"], k: 2
})

{ ref: "a1b2c3", source: "confluence",
  title: "GPU Warm-Pool Cross-Account…",
  snippet: "…now default to TTL 120…" }`

function PartHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="part-h">
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  )
}

function Message({ who, app, children }: { who: string; app?: boolean; children: ReactNode }) {
  return (
    <div className="msg">
      {app ? <Mark /> : <Avatar name={who} />}
      <div>
        <div className="by">
          <b>{who}</b>
          {app ? <span>App</span> : null}
        </div>
        <p>{children}</p>
      </div>
    </div>
  )
}

function Door({ icon, name, title, about, children }: { icon: ReactNode; name: string; title: string; about: string; children: ReactNode }) {
  return (
    <div className="door">
      <div className="card">
        <div className="card-h">
          {icon}
          {name}
        </div>
        {children}
      </div>
      <h3>{title}</h3>
      <p>{about}</p>
    </div>
  )
}

function Score({ name, value, color }: { name: string; value: string; color: string }) {
  return (
    <div style={{ "--w": `${value}%`, "--c": color } as CSSProperties}>
      <span>{name}</span>
      <b className="num">{value}</b>
      <i className="lines" />
    </div>
  )
}

export default function Page() {
  return (
    <>
      <header className="nav">
        <div className="wrap">
          <a className="brand" href="#top">
            <Mark />
            orgbrain
          </a>
          <nav aria-label="Site">
            <a href="#knows">What it reads</a>
            <a href="#versions">Answers</a>
            <a href="#memory">Memory</a>
            <a href="#access">Access</a>
            <a href="#quality">Quality</a>
          </nav>
          <a className="btn sec gh" href={REPO}>
            <AppLogo app="github" />
            GitHub
          </a>
          <a className="btn pri" href="#run">Run it</a>
        </div>
      </header>

      <main id="top">
        <div className="wrap hero">
          <div className="hero-h">
            <h1>One brain for everything your company knows</h1>
            <div>
              <p className="sub">Plug in your chat, email, tickets and docs. Ask anything and see the source behind every line.</p>
              <div className="cta">
                <a className="btn pri lg" href="#run">Run it yourself</a>
                <a className="btn sec lg" href={REPO}>View the code</a>
              </div>
            </div>
          </div>
          <Hero />
        </div>

        <section className="part wrap" id="knows">
          <PartHead title="A whole company, folded into one place">
            This is the demo company, Redwood Inference, drawn to scale. All {TOTAL.toLocaleString("en-US")} of its documents are on one
            line. Point at an app to find its stretch.
          </PartHead>
          <Field />
          <ul className="reads">
            {READS.map(([app, name, what]) => (
              <li key={app}>
                <AppLogo app={app} />
                <b>{name}</b>
                <span>{what}</span>
              </li>
            ))}
          </ul>
          <p className="reads-n">
            Those five connect to your own accounts today. Linear, Jira, Confluence, HubSpot and Fireflies are only in the demo data for now.
          </p>
        </section>

        <section className="part wrap" id="versions">
          <PartHead title="When two documents disagree, one of them holds">
            Runbooks get replaced. orgbrain answers from the current one and shows the old one as history. Both runbooks are from the demo
            company. The 2025 switch is a simulation.
          </PartHead>
          <Versions />
        </section>

        <section className="part wrap duo" id="memory">
          <Memory />
        </section>

        <section className="part wrap duo flip" id="access">
          <Access />
        </section>

        <section className="part wrap" id="doors">
          <PartHead title="It shows up where you already work">
            Slack, the browser and any agent that speaks MCP, all on the same brain. These are example conversations.
          </PartHead>
          <div className="doors">
            <Door icon={<AppLogo app="slack" />} name="#eng-platform" title="Speaks up in Slack"
              about="In channels you invite it to, it steps in when the record contradicts what someone said. 20 times an hour at most, by default.">
              <div className="door-b">
                <Message who="Marisol Ortega">handing off the us-east pool now. token’s good for 3 minutes right?</Message>
                <Message who="orgbrain" app>Jumping in: it’s 120 seconds now. The 2025 runbook lowered it from 180.</Message>
                <p className="st door-s">
                  <AppLogo app="confluence" />
                  <span className="t">GPU Warm-Pool Handoff Runbook (2025)</span>
                </p>
              </div>
            </Door>
            <Door icon={<AppLogo app="slack" />} name="#incidents" title="Takes notes in the thread"
              about="Admins approve or reject right there. Everyone else can ask, but can’t approve.">
              <div className="door-b">
                <Message who="Dev Patel">
                  <b>@orgbrain</b> remember that perf-canary alerts now go to #sre-pager
                </Message>
                <Message who="orgbrain" app>Proposed as a note: perf-canary alerts go to #sre-pager.</Message>
                <SlackApprove />
              </div>
            </Door>
            <Door icon={<Terminal className="i" aria-hidden />} name="MCP" title="Feeds your other agents"
              about="Five tools: search, lookup, read_doc, find_people and propose_memory. The ref here is made up.">
              <pre className="code-b" tabIndex={0}>{MCP}</pre>
            </Door>
          </div>
        </section>

        <section className="part wrap duo" id="quality">
          <div>
            <h2>Scored in public, losses included</h2>
            <p className="sub">
              150 EnterpriseRAG-Bench questions, every answer graded by the same judge. The best public entry is about 10 points ahead.
              Search alone puts a labelled document in its top 10 for 73.4% of the 141 questions that have one.{" "}
              <a className="lk" href={`${REPO}/blob/main/docs/benchmark.md`}>Read the full write-up</a>
            </p>
          </div>
          <div className="scores">
            <Score name="orgbrain, Codex gpt-6.2-sol at medium effort" value="81.8" color={COLOR.gmail} />
            <Score name="PipesHub, top of the public leaderboard" value="91.5" color="var(--line-3)" />
          </div>
        </section>

        <section className="part wrap" id="run">
          <PartHead title="Five commands and it’s yours">
            Then open localhost:3000. The demo loads all of Redwood Inference, so you can ask before you connect anything.
          </PartHead>
          <div className="card inst">
            <div className="card-h">
              <Terminal className="i" aria-hidden />
              <span className="grow">Terminal</span>
              <CopyButton value={QUICKSTART} />
            </div>
            <pre className="code-b" tabIndex={0} aria-label="Install commands">{QUICKSTART}</pre>
          </div>
          <ul className="needs">
            {NEEDS.map(([what, why]) => (
              <li key={what}>
                <b>{what}</b>
                <span>{why}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="end">
          <div className="wrap">
            <h2>Give your company a brain</h2>
            <div className="cta">
              <a className="btn pri lg" href="#run">Run it yourself</a>
            </div>
          </div>
          <Peek />
        </section>
      </main>

      <footer className="foot">
        <div className="wrap">
          <span className="brand">
            <Mark />
            orgbrain
          </span>
          <span className="grow">MIT licensed. Demo data from EnterpriseRAG-Bench by Onyx.</span>
          <a href={REPO}>GitHub</a>
        </div>
      </footer>
    </>
  )
}
