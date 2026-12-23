import { SOURCE_LABEL } from "@/lib/format"

// Mirrors SOURCE_HELP in src/orgbrain/sources.py.
export const SOURCE_HELP: Record<string, string> = {
  confluence: "wiki pages: playbooks, prds, runbooks, policies, design docs",
  jira: "tickets: it, security and support incidents with root causes and resolutions",
  linear: "engineering issues and project tasks",
  github: "pull requests and code changes",
  slack: "team chat channel threads",
  gmail: "email, mostly with customers, partners and vendors",
  google_drive: "docs, sheets and notes: plans, backlogs, handoff notes",
  hubspot: "crm records for customer and prospect companies",
  fireflies: "meeting transcripts",
  memory: "facts and decisions the team asked orgbrain to remember",
  files: "uploaded files that are not from one of the apps above",
}

const NAMES: Record<string, string> = { ...SOURCE_LABEL, notion: "Notion", memory: "Team memory", files: "Files" }

export function sourceName(source: string): string {
  const words = source.replace(/_/g, " ")
  return NAMES[source] ?? words.charAt(0).toUpperCase() + words.slice(1)
}
