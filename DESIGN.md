---
version: beta
name: orgbrain
description: One brain, engraved in fine lines, twelve per app. Plain white or near black pages, one cobalt for actions, and colour only where it says which app something came from.
colors:
  light: { bg: "#FFFFFF", side: "#F6F7FA", hover: "#F1F2F6", selected: "#E9EBF1", line: "#E7E8EE", line-strong: "#D3D5DE", text: "#13151B", muted: "#555A67", faint: "#686D7A", primary: "#2648D8", ok: "#137245", bad: "#C02A1B" }
  dark: { bg: "#0D0F13", side: "#111419", hover: "#1C2028", selected: "#252A34", line: "#21252E", line-strong: "#363C48", text: "#EFF1F6", muted: "#A5ABB9", faint: "#8F95A4", primary: "#93A8FF", ok: "#5FCB93", bad: "#FF8F80" }
  lines: { slack: "#7A45E0", linear: "#A3BD12", gmail: "#F0452F", hubspot: "#FF8A35", github: "#0FA39E", jira: "#2B5CF0", fireflies: "#EF5DA8", confluence: "#3FA9E8", google_drive: "#1F9D5C", memory: "#FFB81C" }
typography:
  display: { fontFamily: "Funnel Display", fontWeight: 500 }
  body: { fontFamily: "Funnel Sans", fontSize: 14px, lineHeight: 20px }
  mono: { fontFamily: "Spline Sans Mono" }
rounded: { sm: 8px, md: 12px, lg: 20px, full: 999px }
spacing: { unit: 4px }
---

## Overview

orgbrain is a company brain you run yourself. The landing page has one object: a brain drawn in fine
lines like a banknote, a band of lines per app, with yellow for the notes a team approved. The app itself stays plain, so the chat and the sources get
the attention.

The styles live in `web/app/(app)/orgbrain.css`, scoped under `.ob`, and the site imports the same file. Light and dark
follow the computer's setting, and `?theme=light` or `?theme=dark` forces one.

## Rules

- **The brain stays on the landing page.** The app has the small mark in the sidebar and nothing else.
- **Colour is an element, never a background.** Pages are white or near black. In the app, colour comes from the real app
  logos, the status dots and the one cobalt used for the main action. On the landing page it also comes from the lines.
- **One main action per group.** It's the filled cobalt pill. Everything else is an outlined pill or plain text.
- **Sizes sit on a 4px grid.** Buttons are pills, inputs and menus use 12px corners, cards use 20px.
- **Real logos for apps.** Files in `web/public/apps/`. Fireflies has no official mark there, so it gets a plain glyph.

## Chat

- The first question is the page heading. Follow-ups are grey bubbles on the right.
- Answers are plain paragraphs without citation chips. Clicking a paragraph that cites something opens its document next
  to the answer, and every cited document has its own row underneath.
- Nothing is highlighted inside the document. The API cites whole documents, so a mark on one passage would be a guess.
- Slack threads read as messages, everything else as Markdown.

## Voice

- Sentence case, short, first person when orgbrain talks about itself.
- Say what happened and what to do next: "Couldn’t load memory. Check that the API is running, then try again."
- Status is a word next to its dot, so colour is never the only signal.
- No emoji, no exclamation marks.

## Checking a change

`web/e2e/ui.mjs` clicks through every screen against a fake API, in both themes, on a laptop and a phone, and fails on
sideways overflow or serious axe findings. `site/e2e/check.mjs` does the same for the landing page.
