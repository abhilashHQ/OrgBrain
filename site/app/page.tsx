import { readFileSync } from "node:fs"
import path from "node:path"

import { BookOpen, KeyRound, Plug, Terminal } from "lucide-react"

import { Brain, CAST, Critter, critterFor, Scene, SourceChip, type CritterId } from "@web/components/cast/cast"
import { sourceName } from "@web/lib/sources"

import { CopyBlock } from "~/components/copy-block"
import { Replay } from "~/components/replay"

const REPO = "https://github.com/abhilashHQ/OrgBrain"
const QUESTION = "what did we decide about the canary rollout?"
const QUICKSTART = `git clone ${REPO}.git orgbrain && cd orgbrain
cp .env.example .env
docker compose up -d
docker compose run --rm api orgbrain demo`

type Saved = { doc_id: string; source: string; title: string; content: string }

function savedDocs(): Saved[] {
  const dir = path.join(process.cwd(), "public/demo")
  const manifest = JSON.parse(readFileSync(path.join(dir, "docs.json"), "utf8")) as string[]
  return manifest.map((id) => JSON.parse(readFileSync(path.join(dir, "docs", `${id}.json`), "utf8")) as Saved)
}

// Real approved notes from the redwood demo, with the place each one was taught.
const NOTES = [
  {
    text: "As of 2026-11-24, perf-canary alerts go to #sre-pager. Monica Patel stated this.",
    from: "slack",
    meta: "from monica patel in a slack dm, approved with the slack button",
    fresh: true,
  },
  {
    text: "the billing service moved to the payments team in october",
    from: "memory",
    meta: "from monica patel on the memory page, approved by monica patel",
    fresh: false,
  },
  {
    text: "the staging cluster was renamed from blue-stage to stg-west in november",
    from: "memory",
    meta: "from monica patel on the memory page, approved by monica patel",
    fresh: false,
  },
]

const CAST_ORDER: { id: CritterId; sources: string }[] = [
  { id: "chat", sources: "slack" },
  { id: "mail", sources: "gmail" },
  { id: "tickets", sources: "linear, jira" },
  { id: "meetings", sources: "fireflies" },
  { id: "docs", sources: "drive, confluence" },
  { id: "crm", sources: "hubspot" },
  { id: "code", sources: "github" },
  { id: "memory", sources: "approved notes" },
  { id: "files", sources: "folders, uploads" },
]

const WORKS_WITH = [
  { icon: Terminal, label: "codex cli on a chatgpt plan" },
  { icon: KeyRound, label: "any openai-compatible api" },
  { icon: Plug, label: "any mcp client" },
]

const H2 = "text-[40px] leading-[1.03] font-medium tracking-[-0.045em] sm:text-[56px]"
const LEAD = "mt-4 max-w-[560px] text-[17.5px] leading-[1.8] text-ob-ink-2"
const COLUMN = "mx-auto w-full max-w-[1160px] px-5 sm:px-6"

function Hero() {
  return (
    <section className="relative overflow-hidden pt-16 sm:pt-20">
      <Scene kind="library" className="absolute inset-x-0 top-0 h-[calc(100%-56px)] w-full" />
      <div className={`${COLUMN} relative flex flex-col items-center text-center`}>
        <p className="ob-mono rounded-full bg-ob-bg/80 px-3 py-1 text-ob-ink-2">open source, self-hosted, yours</p>
        <h1 className="mt-5 text-[56px] leading-[0.95] font-[450] tracking-[-0.055em] sm:text-[106px]">
          meet{" "}
          <Brain size={96} title="the orgbrain brain" className="ob-bob inline-block size-[0.86em] align-[-0.1em]" /> orgbrain
        </h1>
        <p className="mt-6 max-w-[580px] text-[17.5px] leading-[1.8] text-ob-ink-2">
          a brain for your company. it reads your slack, mail, tickets and docs, answers with sources, and remembers what
          the team approves. it runs on your machine.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-2.5">
          <a href="#quickstart" className="ob-pill bg-ob-ink px-6 text-[16px] leading-[48px] font-medium text-white hover:bg-black/80">
            run it on your machine
          </a>
          <a href={REPO} className="ob-pill bg-ob-panel px-6 text-[16px] leading-[48px] font-medium hover:bg-ob-line">
            star on github
          </a>
        </div>
        <p className="ob-mono mt-4 text-ob-ink-2">mit licensed. needs docker and an nvidia gpu.</p>

        <div className="relative mt-14 w-full max-w-[780px] rounded-[28px] bg-ob-bg px-5 pt-5 pb-2 text-left shadow-[var(--ob-shadow)] sm:px-7 sm:pt-6">
          <p className="ob-mono text-ob-muted">what orgbrain knows, 3 notes the team approved</p>
          <ul className="mt-1">
            {NOTES.map((n) => (
              <li key={n.text} className="flex gap-3.5 border-t border-ob-line py-4 first:border-t-0">
                <span className="inline-grid size-9 shrink-0 place-items-center rounded-[28%]" style={{ backgroundColor: critterFor(n.from).wash }}>
                  <Critter source={n.from} size={24} />
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] leading-snug font-medium">
                    {n.text}
                    {n.fresh ? (
                      <span className="ob-mono ml-2 inline-block rounded-[7px] bg-ob-new px-1.5 align-[2px] text-[11px] leading-[18px] font-normal text-ob-new-ink">
                        new
                      </span>
                    ) : null}
                  </p>
                  <p className="ob-mono mt-1 text-ob-muted">{n.meta}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

function Cast() {
  return (
    <section className={`${COLUMN} py-24 sm:py-28`} aria-labelledby="cast">
      <h2 id="cast" className={H2}>
        one critter per source.
      </h2>
      <p className={LEAD}>
        every color on screen means something. a blue citation came from slack, a gold one from a doc, a green one from a
        ticket. you know where an answer came from before you click it.
      </p>
      <ul className="mt-10 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {CAST_ORDER.map(({ id, sources }) => (
          <li key={id} className="flex flex-col gap-3 rounded-[28px] bg-ob-panel p-5">
            <Critter id={id} size={48} />
            <div>
              <p className="text-[17px] font-medium tracking-[-0.02em]">{CAST[id].name}</p>
              <p className="ob-mono" style={{ color: CAST[id].ink }}>
                {sources}
              </p>
            </div>
          </li>
        ))}
        <li className="flex flex-col gap-3 rounded-[28px] bg-ob-ink p-5 text-white">
          <Brain size={48} />
          <div>
            <p className="text-[17px] font-medium tracking-[-0.02em]">orgbrain</p>
            <p className="ob-mono text-white/70">reads all of them</p>
          </div>
        </li>
      </ul>
    </section>
  )
}

function Demo() {
  return (
    <section className="relative pt-24 pb-16" aria-labelledby="demo">
      <Scene kind="meadow" className="absolute inset-x-0 top-0 h-[460px] w-full" />
      <div className={`${COLUMN} relative`}>
        <h2 id="demo" className={H2}>
          a real answer, replayed.
        </h2>
        <p className={LEAD}>recorded on the redwood demo and played back through the app&apos;s own components, about 9x faster.</p>
        <div className="mt-10 rounded-[28px] bg-ob-bg p-5 shadow-[var(--ob-shadow)] sm:p-8" aria-label="a recorded orgbrain answer, replayed">
          <div className="mx-auto max-w-[760px]">
            <Replay question={QUESTION} src="/demo/canary.jsonl" />
          </div>
        </div>
      </div>
    </section>
  )
}

function SourcesStill({ docs }: { docs: Saved[] }) {
  const doc = docs[0]
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-wrap gap-2">
        {docs.map((d, i) => (
          <li key={d.doc_id} className="ob-pill flex max-w-full items-center gap-2 bg-ob-bg py-1 pr-3.5 pl-1.5 text-[13.5px]">
            <span className="inline-grid size-6 shrink-0 place-items-center rounded-full" style={{ backgroundColor: critterFor(d.source).wash }}>
              <Critter source={d.source} size={16} />
            </span>
            <span className="ob-mono shrink-0" style={{ color: critterFor(d.source).ink }}>
              {i + 1} {sourceName(d.source)}
            </span>
            <span className="truncate">{d.title}</span>
          </li>
        ))}
      </ol>
      {doc ? (
        <article className="flex flex-col gap-2 rounded-[14px] bg-ob-bg p-5">
          <SourceChip source={doc.source} label={sourceName(doc.source)} className="self-start" />
          <h3 className="text-[17px] font-medium tracking-[-0.02em]">{doc.title}</h3>
          <p className="ob-mono break-all text-ob-muted">{doc.doc_id}</p>
          <p className="line-clamp-5 text-[14px] whitespace-pre-line text-ob-ink-2">{doc.content}</p>
        </article>
      ) : null}
    </div>
  )
}

function ApprovalStill() {
  return (
    <div className="flex flex-col gap-3 rounded-[14px] bg-ob-bg p-5" aria-label="an approval card from the app">
      <div className="flex items-center gap-2.5">
        <span className="relative inline-grid size-8 place-items-center rounded-[28%] bg-ob-panel">
          <Brain size={22} />
          <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-ob-pending ring-2 ring-white" aria-hidden />
        </span>
        <p className="font-medium">remember this for the team?</p>
      </div>
      <p className="text-[16px] leading-relaxed">the staging cluster was renamed from blue-stage to stg-west in november</p>
      {[
        ["A", "approve, remember it"],
        ["B", "reject, leave it out"],
      ].map(([k, t]) => (
        <p key={k} className="flex items-center gap-3 rounded-[14px] bg-ob-panel px-3.5 py-2.5 text-[15px]">
          <span className="ob-mono inline-grid size-[22px] place-items-center rounded-[7px] bg-ob-ink text-white">{k}</span>
          {t}
        </p>
      ))}
    </div>
  )
}

function SlackStill() {
  return (
    <figure className="flex flex-col gap-3">
      <div className="flex flex-col gap-4 rounded-[14px] bg-ob-bg p-5 text-[14px]">
        <p className="ob-mono text-ob-muted"># eng-runtime</p>
        <div className="flex gap-3">
          <span aria-hidden className="ob-mono grid size-8 shrink-0 place-items-center rounded-[28%] bg-ob-panel font-medium">
            mp
          </span>
          <div>
            <p className="font-medium">monica patel</p>
            <p>
              <span className="rounded-[7px] bg-ob-panel px-1">@orgbrain</span> how do I roll back perf-canary?
            </p>
          </div>
        </div>
        <div className="flex gap-3">
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-[28%] bg-ob-ink">
            <Brain size={22} />
          </span>
          <div className="flex min-w-0 flex-col gap-2">
            <p className="font-medium">
              orgbrain <span className="ob-meta font-normal">app</span>
            </p>
            <p>find the last good revision, roll back with helm, then watch the pods and metrics settle [1]:</p>
            <pre tabIndex={0} aria-label="rollback commands" className="overflow-x-auto rounded-[14px] bg-ob-panel px-3 py-2 font-mono text-[12.5px] leading-6">
              {"helm history perf-canary\nhelm rollback perf-canary <REVISION>"}
            </pre>
            <p className="ob-mono text-ob-muted">[1] Runbook: Deploy / Upgrade / Roll Back perf-canary (Prod) (confluence)</p>
          </div>
        </div>
      </div>
      <figcaption className="ob-mono text-ob-muted">a mock of a thread in the redwood demo workspace. the steps are the ones in the runbook it cites.</figcaption>
    </figure>
  )
}

function Card({ id, title, lead, children }: { id: CritterId; title: string; lead: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-5 rounded-[28px] bg-ob-panel p-6 sm:p-8">
      <div className="flex items-start gap-3">
        <Critter id={id} size={32} className="mt-1 shrink-0" />
        <div>
          <h3 className="text-[24px] leading-tight font-medium tracking-[-0.035em]">{title}</h3>
          <p className="mt-2 text-[15.5px] leading-[1.7] text-ob-ink-2">{lead}</p>
        </div>
      </div>
      {children}
    </div>
  )
}

function Features({ docs }: { docs: Saved[] }) {
  return (
    <section className={`${COLUMN} py-24`} aria-labelledby="features">
      <h2 id="features" className={H2}>
        what it does all day.
      </h2>
      <div className="mt-10 grid gap-4 lg:grid-cols-2">
        <Card id="docs" title="every answer shows its sources" lead="each claim links to the message, ticket or doc it came from. click one and the whole document opens next to the answer.">
          <SourcesStill docs={docs} />
        </Card>
        <Card id="memory" title="memory the team controls" lead="tell it something worth keeping and it proposes a note. nothing counts until an admin says yes, and every note says where it came from.">
          <ApprovalStill />
        </Card>
        <Card id="chat" title="it lives in slack too" lead="mention it, dm it, or let it join a thread when it has something useful. it shows what it's searching while it works.">
          <SlackStill />
        </Card>
        <Card id="tickets" title="how good is the search" lead="measured on enterprise-rag-bench, 512k documents from a made-up company, judged by gpt-oss-120b.">
          <dl className="grid gap-3 sm:grid-cols-3">
            {[
              ["81.8", "orgbrain end to end", "codex gpt-6.2-sol, medium effort, 150 dev questions"],
              ["91.5", "pipeshub, best on the leaderboard", "its published answers, same judge, same questions"],
              ["73.4", "search recall@10", "141 dev questions with labelled documents"],
            ].map(([n, what, how]) => (
              <div key={what} className="flex flex-col gap-1 rounded-[14px] bg-ob-bg p-4">
                <dt className="order-2 text-[14px] leading-snug font-medium">{what}</dt>
                <dd className="order-1 text-[36px] leading-none font-medium tracking-[-0.04em] tabular-nums">{n}</dd>
                <dd className="ob-mono order-3 text-ob-muted">{how}</dd>
              </div>
            ))}
          </dl>
          <p className="text-[14px] text-ob-ink-2">
            orgbrain trails the best leaderboard entry by about 10 points on the same questions and judge.{" "}
            <a href={`${REPO}/blob/main/docs/benchmark.md`} className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-ob-ink">
              <BookOpen className="size-3.5" aria-hidden />
              the full benchmark write-up
            </a>
          </p>
        </Card>
      </div>
      <div className="mt-12 flex flex-col gap-3" aria-labelledby="works-with">
        <h3 id="works-with" className="ob-mono text-ob-muted">
          works with
        </h3>
        <ul className="flex flex-wrap gap-2">
          {WORKS_WITH.map(({ icon: Icon, label }) => (
            <li key={label} className="ob-pill flex items-center gap-2 bg-ob-panel px-4 text-[14px] leading-10">
              <Icon className="size-4 text-ob-ink-2" aria-hidden />
              {label}
            </li>
          ))}
          <li className="ob-pill flex items-center gap-2 bg-ob-panel px-4 text-[14px] leading-10">
            <Critter source="slack" size={16} />
            slack
          </li>
        </ul>
      </div>
    </section>
  )
}

function Quickstart() {
  return (
    <section id="quickstart" className="relative scroll-mt-6 overflow-hidden pt-24 pb-20" aria-labelledby="quickstart-title">
      <Scene kind="sky" fade={false} className="absolute inset-0 h-full w-full" />
      <div className={`${COLUMN} relative`}>
        <div className="mx-auto max-w-[760px] rounded-[28px] bg-ob-bg p-6 shadow-[var(--ob-shadow)] sm:p-10">
          <Brain size={56} className="ob-bob" />
          <h2 id="quickstart-title" className="mt-5 text-[40px] leading-[1.03] font-medium tracking-[-0.045em] sm:text-[48px]">
            meet your own brain.
          </h2>
          <p className="mt-3 text-[17px] leading-[1.8] text-ob-ink-2">
            you need docker, an nvidia gpu, and a chatgpt plan with codex (or an openai-compatible api key). the demo
            download is about 9 gb. then open http://localhost:3000.
          </p>
          <div className="mt-6">
            <CopyBlock code={QUICKSTART} />
          </div>
        </div>
      </div>
    </section>
  )
}

export default function Page() {
  const docs = savedDocs()
  return (
    <div className="flex flex-col">
      <nav className={`${COLUMN} relative z-10 flex items-center justify-between py-5`}>
        <a href="#" className="flex items-center gap-2 text-[19px] font-medium tracking-[-0.035em]">
          <Brain size={28} />
          orgbrain
        </a>
        <div className="flex items-center gap-1 text-[15px] sm:gap-2">
          <a href={REPO} className="rounded-full px-3 py-1.5 hover:bg-ob-panel">
            github
          </a>
          <a href={`${REPO}#readme`} className="rounded-full px-3 py-1.5 hover:bg-ob-panel">
            docs
          </a>
          <a href="#quickstart" className="ob-pill bg-ob-ink px-4 py-1.5 font-medium text-white hover:bg-black/80">
            run it
          </a>
        </div>
      </nav>

      <main>
        <Hero />
        <Cast />
        <Demo />
        <Features docs={docs} />
        <Quickstart />
      </main>

      <footer className={`${COLUMN} ob-mono flex flex-wrap items-center justify-between gap-3 py-8 text-ob-muted`}>
        <p>mit licensed. built by abhilash, a student. the notes and chats on this page come from the redwood demo.</p>
        <a href={REPO} className="hover:text-ob-ink">
          github
        </a>
      </footer>
    </div>
  )
}
