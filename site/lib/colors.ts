/** One cord colour per app. Memory is the yellow part, made of notes the team approved. */
export const COLOR = {
  slack: "#7a45e0",
  linear: "#b4c92a",
  gmail: "#f0452f",
  hubspot: "#ff8a35",
  github: "#12a7a2",
  jira: "#2b5cf0",
  fireflies: "#ef5da8",
  confluence: "#4db4ee",
  google_drive: "#1f9d5c",
  memory: "#ffc02e",
}
export type AppId = keyof typeof COLOR
export const APP_IDS = Object.keys(COLOR) as AppId[]
