import type { AppId } from "~/lib/colors"

export type Step = [kind: "search" | "lookup" | "read", argument: string]
export type Turn = {
  id: string
  question: string
  /** How long the real run took. Missing when the answer was written for this page instead of recorded. */
  seconds?: number
  steps: Step[]
  answer: { text: string; doc: DocId }[]
}

/** The demo company documents these answers cite. Their text is in demo-docs.json, which loads with the reading pane. */
export const DEMO_DOCS = {
  bill: {
    source: "jira",
    title: "Optimization Suggestions: estimated savings does not match billing/usage totals (Arkadia Finance)"
  },
  support: {
    source: "slack",
    title: "#support"
  },
  estimator: {
    source: "github",
    title: "Savings estimator v0 for batching + caching suggestions (cost + latency deltas)"
  },
  canary: {
    source: "slack",
    title: "#eng-releases"
  },
  ttl25: {
    source: "confluence",
    title: "GPU Warm-Pool Cross-Account Handoff Runbook (2025)"
  },
  ttl24: {
    source: "confluence",
    title: "Inter-account GPU Warm-Pool Handoff Protocol (Oncall Runbook)"
  },
  ledger: {
    source: "confluence",
    title: "Eval Budget Ledger and Cost Attribution Framework"
  },
  lodestar: {
    source: "fireflies",
    title: "Lodestar telemetry & finance control-room demo"
  },
  q4ops: {
    source: "fireflies",
    title: "Q4 Ops Roundup: IT, Finance Ops & Security Coordination"
  }
} as const satisfies Record<string, { source: AppId; title: string }>
export type DocId = keyof typeof DEMO_DOCS

export const TURNS: Turn[] = [
  {
    id: "arkadia",
    question: "Why didn’t Arkadia’s savings estimate match their bill?",
    steps: [
      [
        "search",
        "Arkadia Finance savings estimate does not match billing"
      ],
      [
        "lookup",
        "SUP-48271"
      ],
      [
        "read",
        "bill"
      ],
      [
        "read",
        "support"
      ],
      [
        "read",
        "estimator"
      ]
    ],
    answer: [
      {
        text: "They measure different things. The estimate is compute cost from telemetry. Arkadia compared it with invoice totals, which are net of credits and discounts.",
        doc: "bill"
      },
      {
        text: "The rollout was partial. Caching ran on 50% of traffic for about 12 hours, so they should have seen roughly 25% of the headline number that day.",
        doc: "bill"
      },
      {
        text: "The dollar figure was also too high. Their contracted rate was missing from the price feed, so the estimator used list price.",
        doc: "support"
      },
      {
        text: "That check doesn’t happen on its own, because the first version of the estimator never reads billing tables.",
        doc: "estimator"
      }
    ]
  },
  {
    id: "canary",
    question: "What did we decide about the canary rollout?",
    seconds: 64,
    steps: [
      [
        "search",
        "What did we decide about the canary rollout?"
      ],
      [
        "search",
        "What was the final decision after the 18:15 UTC canary rollout review in eng-releases?"
      ],
      [
        "search",
        "ben open PR and link here, matt resume canary and watch, ashley push RN and customer notification, kira coordinate account ops, legal signoff included. reconvene at 18:15 UTC to decide on wider rollout"
      ],
      [
        "read",
        "canary"
      ]
    ],
    answer: [
      {
        text: "We approved a controlled canary for v2.9.3: 10% traffic in us-west-2 for internal and beta users, with a 45-minute watch and automatic rollback if errors exceed 0.5% or policy is breached.",
        doc: "canary"
      },
      {
        text: "Global rollout stays blocked until PR #4821 merges and passes CI and verification.",
        doc: "canary"
      },
      {
        text: "The thread says the team would reconvene at 18:15 UTC to decide on widening rollout, but it doesn’t record that follow-up decision.",
        doc: "canary"
      }
    ]
  },
  {
    id: "ttl",
    question: "What’s the default TTL for the GPU warm-pool handoff token?",
    steps: [
      [
        "search",
        "default TTL for the GPU warm-pool handoff handshake token"
      ],
      [
        "read",
        "ttl25"
      ],
      [
        "read",
        "ttl24"
      ]
    ],
    answer: [
      {
        text: "120 seconds. The 2025 runbook lowered it to make replayed tokens less useful.",
        doc: "ttl25"
      },
      {
        text: "The older runbook still says 180 seconds. It predates the November 2025 refresh, so go with 120.",
        doc: "ttl24"
      }
    ]
  },
  {
    id: "gl",
    question: "What’s the full mapping from billing_tag to GL code?",
    steps: [
      [
        "search",
        "billing_tag to Finance GL code mapping for chargebacks"
      ],
      [
        "lookup",
        "GL code"
      ],
      [
        "read",
        "ledger"
      ],
      [
        "read",
        "lodestar"
      ],
      [
        "read",
        "q4ops"
      ]
    ],
    answer: [
      {
        text: "I couldn’t find the full mapping. The ledger doc only says Finance owns it.",
        doc: "ledger"
      },
      {
        text: "Customers can define their own tag rules under Billing mapping in Route Settings.",
        doc: "lodestar"
      },
      {
        text: "The closest lead is a chargeback spreadsheet Alex was due to share. The file itself isn’t in the record, so ask Alex.",
        doc: "q4ops"
      }
    ]
  }
]

/** Documents per app in the Redwood Inference corpus. */
export const COUNTS = { slack: 285605, gmail: 121390, linear: 35308, google_drive: 25108, hubspot: 15017, fireflies: 10173, github: 8052, jira: 6120, confluence: 5189 } as const
export type CorpusApp = keyof typeof COUNTS
export const CORPUS = Object.entries(COUNTS) as [CorpusApp, number][]
export const TOTAL = CORPUS.reduce((sum, [, n]) => sum + n, 0)
