/** One line colour per app. Memory is the yellow part, made of notes the team approved. */
export const COLOR = {
  slack: "#7a45e0",
  linear: "#a3bd12",
  gmail: "#f0452f",
  hubspot: "#ff8a35",
  github: "#0fa39e",
  jira: "#2b5cf0",
  fireflies: "#ef5da8",
  confluence: "#3fa9e8",
  google_drive: "#1f9d5c",
  memory: "#ffb81c",
}
export type AppId = keyof typeof COLOR
/** From the top of the brain to the bottom. */
export const APP_IDS: AppId[] = ["linear", "github", "confluence", "jira", "slack", "google_drive", "gmail", "hubspot", "fireflies", "memory"]
