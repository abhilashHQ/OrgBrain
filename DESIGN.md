---
version: alpha
name: orgbrain
description: brain town. ink and gray chrome, a pixel cast where every color means a source, pixel scene bands behind white cards.
colors:
  primary: "#131316"
  ink: "#131316"
  ink-2: "#44444D"
  ink-3: "#55555F"
  quiet: "#6E6E78"
  line: "#EFEFEC"
  surface: "#F5F5F3"
  paper: "#FFFFFF"
  cream: "#FFF8E8"
  status:
    waiting: "#F5A524"
    live: "#10A760"
    idle: "#B4B4BB"
    error: "#E5484D"
    error-ink: "#C9282D"
  cast:
    brain: "#FF6B57"
    brain-tint: "#FFB3A6"
    brain-ink: "#C23A27"
    brain-wash: "#FFEDEA"
    chat: "#286EF9"
    chat-ink: "#1F5CD6"
    chat-wash: "#E8F0FF"
    mail: "#FB9A1A"
    mail-ink: "#A35C00"
    mail-wash: "#FFF1DE"
    tickets: "#10A760"
    tickets-ink: "#0B7A45"
    tickets-wash: "#E3F6EC"
    meetings: "#894EF0"
    meetings-ink: "#6A2FD6"
    meetings-wash: "#F1EAFF"
    docs: "#E5B315"
    docs-ink: "#8A6A00"
    docs-wash: "#FFF7D6"
    crm: "#F12B93"
    crm-ink: "#C4126F"
    crm-wash: "#FFE8F3"
    code: "#1CB7D8"
    code-ink: "#0C7690"
    code-wash: "#E2F7FB"
    memory: "#7AC70F"
    memory-ink: "#4A7A06"
    memory-wash: "#EFF9DF"
    files: "#9A9AA3"
    files-ink: "#5F5F68"
    files-wash: "#F0F0F2"
  scene:
    sky-1: "#D9F0FF"
    sky-2: "#BFE6FF"
    sky-3: "#A6DCFF"
    sky-4: "#8FD3FF"
    meadow: "#B8E06A"
    meadow-fleck: "#D8F28F"
    meadow-deep: "#A8D45A"
    cloud-under: "#FFE0EA"
typography:
  display:
    fontFamily: "General Sans"
    fontSize: 96px
    fontWeight: 450
    lineHeight: 0.95
    letterSpacing: -0.055em
  h2:
    fontFamily: "General Sans"
    fontSize: 56px
    fontWeight: 500
    lineHeight: 1.03
    letterSpacing: -0.045em
  app-title:
    fontFamily: "General Sans"
    fontSize: 32px
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: -0.035em
  body-lead:
    fontFamily: "General Sans"
    fontSize: 17.5px
    fontWeight: 450
    lineHeight: 1.8
  body-app:
    fontFamily: "General Sans"
    fontSize: 15px
    fontWeight: 450
    lineHeight: 1.65
  label:
    fontFamily: "Geist Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
  pixel:
    fontFamily: "Pixelify Sans"
    fontSize: 56px
    fontWeight: 500
rounded:
  sm: 14px
  lg: 28px
  full: 999px
spacing:
  section: 112px
  card-gap: 20px
  card-pad: 28px
  column: 1160px
motion:
  enter:
    duration: 280ms
    timingFunction: cubic-bezier(0.2, 0.7, 0.2, 1)
  hover:
    duration: 120ms
    timingFunction: ease-out
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.full}"
    height: 48px
    padding: 0 22px
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    height: 48px
    padding: 0 22px
  card:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.lg}"
    padding: 28px
  tile:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: 22px
  source-chip:
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: 2px 10px 2px 4px
  choice:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: 10px 14px
---

## Overview

orgbrain is a company brain you run yourself. It reads slack, mail, tickets, meetings, docs, crm and code, answers with
sources, and remembers what the team approves.

The direction is **brain town**. The chrome is ink and gray. All color lives in a pixel cast, one critter per source
family, and in pixel scene bands (sky, meadow, library). The coral brain is the brand. Because every critter maps to a
source, color on screen always carries information: a blue critter on a citation means slack, a gold one means a doc.

The cast and scenes are code, in `web/components/cast/` (`sprites.ts` holds the grids and palette, `cast.tsx` the React
components). The site imports the same module through `@web/components/cast/cast`. `/brand` in the web app renders the
whole cast for review.

## Colors

- Chrome is `ink`, three grays, `surface` and white. Nothing in the UI chrome is colored: no colored buttons, no colored
  focus rings, no accent links.
- Each critter owns one body color, one tint for detail, an `ink` step for text and a `wash` for chip backgrounds.
  Every `ink` step clears 4.5:1 on white, on its own wash and on `surface`. Never set text in a body color.
- Status colors only appear as avatar dots and one-line status text: `waiting` amber, `live` green, `idle` gray.
- Scene colors stay inside scene bands.

| critter | sources | shape | body |
|---|---|---|---|
| brain | orgbrain itself | coral brain with two fold arcs and a mouth | `#FF6B57` |
| chat | slack | speech bubble with a tail | `#286EF9` |
| mail | gmail | envelope with a flap | `#FB9A1A` |
| tickets | linear, jira | ticket stub with notches and a perforation | `#10A760` |
| meetings | fireflies | microphone on a stand | `#894EF0` |
| docs | google drive, confluence | page with a dog-ear and lines | `#E5B315` |
| crm | hubspot | briefcase | `#F12B93` |
| code | github | terminal window with a prompt | `#1CB7D8` |
| memory | approved memory notes | sticky note with a folded corner | `#7AC70F` |
| files | folder connectors, uploads, anything unknown | folder | `#9A9AA3` |

## Typography

- General Sans for display and body. Its license (ITF FFL) allows self-hosting but forbids redistributing the file, so
  it is not in git: `web/scripts/fetch-fonts.mjs` downloads the variable woff2 from Fontshare before every dev and build,
  and `web/lib/fonts.ts` loads it with `next/font/local`. Display 92 to 106px at weight 450 with -0.055em
  tracking on the landing page; section heads 56px at 500.
- Landing body is 17.5px with line-height 1.8. App body is 15px with line-height 1.65, because the app is dense and
  shows long answers.
- Geist Mono for sources, times, ids, provenance lines and labels.
- Pixelify Sans only for pixel lockups (the wordmark next to the brain, giant pixel numbers). Never for running text.

## Layout

- Landing content column is 1160px. Sections are 90 to 130px apart. Card gap 20px, card padding about 28px.
- Scene bands are full-bleed. A white card overlaps the band's bottom edge by 40 to 60px so the scene reads as a
  backdrop and the card as the product.
- App: left rail, center thread, right panel for the doc viewer. Scenes never sit behind reading text in the app.

## Elevation & Depth

One shadow: `0 18px 40px -16px rgba(0,0,0,.25)`, on the card that overlaps a scene and on floating panels. Everything
else separates with fills (`surface` on white) and 1px `line` borders.

## Shapes

- Radii are 14px (small cards, choice rows, inputs), 28px (large cards, panels, scene frames) and 999px (buttons,
  chips, dots). Avatar tiles are 28% rounded squares.
- Sprites draw with `shape-rendering: crispEdges` on a fixed grid of at most 12 cells. Flat fill, one tint, no outline,
  two 2x2 ink eye cutouts. They must read at 20px.

## Motion & Micro-interaction

- No ambient animation on control surfaces: the composer, lists, chips, settings and the memory queue never move on
  their own.
- Character motion belongs on the landing page and in empty states only.
- The thinking state is the brain with its eyes up (`eyes="up"`); asleep and idle use closed eyes. A thinking brain may
  blink between open and up; nothing else loops.
- Enter transitions are 280ms eased; hover is one step darker, 120ms.

## Voice & Content Strategy

- Lowercase, short, dry. Headlines are sentence fragments with a period.
- Specific beats general: "perf-canary alerts go to #sre-pager." over "routes alerts intelligently."
- Provenance is always a plain line in mono: "from monica in slack, approved just now", "from the rollout checklist in
  drive, last tuesday".
- Honest about limits: "it only keeps what someone said yes to." "v1 needs an nvidia gpu."
- No emoji. No exclamation marks.

## Components

- **Source chip**: critter at 16px plus the source name in mono, text in the critter's ink on its wash. Used for
  citations, search results, the doc viewer header and connector rows.
- **Memory note**: the memory critter (or, on the landing page, the critter of the source it was taught in), the fact in
  16px medium, a mono provenance line ("from monica patel in a chat, approved by monica patel 3 days ago"), a `new` badge
  on cream, and a `forget` pill for admins. Pending notes show the brain avatar with an amber dot. There is no `edit`
  until the API can edit a note.
- **Avatar**: critter on a `surface` tile with a status dot top right (amber waiting, green live, gray idle). Idle
  critters close their eyes.
- **Choice card**: the question, then stacked rows with an ink `A` / `B` key badge. Used for memory approvals in chat.
- **Scene band**: `<Scene kind="sky | meadow | library" />`, fades into white at the top, grain on top.
- **Buttons**: ink pill primary, surface pill secondary, 48px tall on the landing page and 36 to 40px in the app.

## Do's and Don'ts

- Do give people ink initials on a gray tile. Color belongs to sources, never to a person.
- Do give every critter a job tied to a source. Don't use a critter as decoration.
- Do use the critter's ink step for any colored text. Don't set text in a body color.
- Do keep the chrome ink and gray. Don't add a brand-colored button, link or focus ring.
- Do keep sprites on the grid with crisp edges. Don't scale them to sizes where cells fall below 1.5px.
- Don't use gradients, glows, gradient text or glassmorphism anywhere, including on pixel art.
- Don't use stock icons where a critter belongs (sources, connectors, empty states, the logo).
- Don't animate controls. Motion lives on the landing page and in empty states.
