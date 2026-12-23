// Serves the static export in out/, plays the demo, presses every control, and checks the brains draw, nothing overflows
// sideways and axe finds nothing serious. Light and dark, laptop and phone. Screenshots go to screenshots/.
// Run after `npm run build`. ONLY=laptop, phone or motion runs one part.
//   node e2e/check.mjs            env: PLAYWRIGHT_CHROMIUM_PATH, NEXT_PUBLIC_BASE_PATH (the one the build used)
import { createServer } from "node:http"
import { mkdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import AxeBuilder from "@axe-core/playwright"
import { chromium } from "playwright"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const OUT = path.join(ROOT, "out")
const SHOTS = path.join(ROOT, "screenshots")
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".jsonl": "text/plain", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain" }
const PREFIX = process.env.NEXT_PUBLIC_BASE_PATH ?? ""
mkdirSync(SHOTS, { recursive: true })

const server = createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname)
  if (!url.startsWith(PREFIX)) return res.writeHead(404).end("not found")
  let file = path.join(OUT, url.slice(PREFIX.length))
  try {
    if (statSync(file).isDirectory()) file = path.join(file, "index.html")
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" })
    res.end(readFileSync(file))
  } catch {
    res.writeHead(404).end("not found")
  }
}).listen(0)
const BASE = `http://127.0.0.1:${server.address().port}${PREFIX}/`

let total = 0
let failed = 0
function check(ok, label, detail = "") {
  total++
  if (ok) return
  failed++
  console.log(`FAIL ${label}${detail ? `: ${detail}` : ""}`)
}

/** Share of a canvas that has something drawn on it. */
const ink = (canvas) => canvas.evaluate((el) => {
  const { data } = el.getContext("2d").getImageData(0, 0, el.width, el.height)
  let drawn = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] > 40) drawn++
  return drawn / (data.length / 4)
})
const drawn = async (canvas, least) => {
  await canvas.scrollIntoViewIfNeeded()
  for (let i = 0; i < 40; i++) {
    if ((await ink(canvas)) > least) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

async function visit(browser, theme, size, viewport) {
  const label = `${theme} ${size}`
  const context = await browser.newContext({ viewport, colorScheme: theme, reducedMotion: "reduce" })
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const page = await context.newPage()
  page.setDefaultTimeout(8_000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
  page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`))
  const button = (name) => page.getByRole("button", { name, exact: true })
  const sees = async (text, scope = page) =>
    check(await scope.getByText(text).first().waitFor().then(() => true, () => false), `${label}: shows "${text}"`)
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}-${theme}-${size}.png`) })
  try {
    await page.goto(BASE)
    check(await page.evaluate((t) => document.documentElement.classList.contains("dark") === (t === "dark"), theme), `${label}: follows the system theme`)
    check(await drawn(page.locator(".stage canvas"), 0.08), `${label}: the brain draws`)
    await page.evaluate(() => scrollTo(0, 0))
    await shot("hero")

    const pane = page.locator(".play-d")
    const questions = page.locator(".ask-q button")
    for (let q = 0; q < (await questions.count()); q++) {
      await questions.nth(q).click()
      const claims = page.locator(".claim")
      check((await claims.count()) > 1, `${label}: question ${q + 1} has an answer`)
      for (let c = 0; c < (await claims.count()); c++) {
        await claims.nth(c).click()
        check((await claims.nth(c).getAttribute("aria-pressed")) === "true", `${label}: question ${q + 1} line ${c + 1} is picked`)
        await page.waitForFunction(() => document.querySelector(".play-d .b").innerText.length > 200)
      }
    }
    check(!(await pane.locator("mark").count()), `${label}: nothing is highlighted in the document`)
    await questions.first().click()
    await page.locator(".play").scrollIntoViewIfNeeded()
    await shot("play")
    await page.locator("[data-app-tile=jira]").click()
    check((await page.locator(".tile[data-dim]").count()) === 9, `${label}: a tile lights only its own app`)

    check(await drawn(page.locator(".field"), 0.5), `${label}: the corpus line draws`)
    await page.locator(".leg button").first().click()
    check((await page.locator(".leg [aria-pressed=true]").count()) === 1, `${label}: the legend picks one app`)

    await button("Asked in March 2025").click()
    await sees("180 seconds")
    await sees("Not written yet")
    await button("Asked today").click()
    await sees("120 seconds")
    check(await drawn(page.locator(".ver canvas"), 0.001), `${label}: the version cord draws`)

    const memory = page.locator("#memory")
    check(await drawn(memory.locator("canvas"), 0.1), `${label}: the memory brain draws`)
    await button("Approve").first().click()
    await sees("team note from Dev Patel", memory)
    await memory.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await shot("memory")
    await button("Start over").click()
    await memory.getByRole("button", { name: "Reject", exact: true }).click()
    await sees("Rejected by you", memory)

    check(await drawn(page.locator("#access canvas"), 0.1), `${label}: the access brain draws`)
    for (const [name, count] of [["Dev", 4], ["Ethan", 3], ["Monica", 6]]) {
      await button(`${name} asks`).click()
      await sees(`${count} of 6 searchable`)
    }
    await page.locator("#doors").getByRole("button", { name: "Approve", exact: true }).click()
    await sees("Approved by you", page.locator("#doors"))
    await page.locator("#run").getByRole("button", { name: /copy/i }).click()
    check((await page.evaluate(() => navigator.clipboard.readText())).startsWith("git clone"), `${label}: copy copies the commands`)
    check(await drawn(page.locator(".end canvas"), 0.1), `${label}: the last brain draws`)

    for (const href of await page.locator('a[href^="#"]').evaluateAll((all) => all.map((a) => a.getAttribute("href"))))
      check((await page.locator(href).count()) === 1, `${label}: ${href} exists`)
    const wide = await page.evaluate(() => {
      const clipped = (e) => {
        for (let p = e.parentElement; p; p = p.parentElement) if (p !== document.body && getComputedStyle(p).overflowX !== "visible") return true
      }
      return [...document.querySelectorAll("body *")]
        .filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !clipped(e)).map((e) => `${e.tagName}.${e.className}`).slice(0, 4)
    })
    check(!wide.length, `${label}: fits the window`, wide.join(", "))
    await page.evaluate(() => scrollTo(0, 0))
    await page.screenshot({ path: path.join(SHOTS, `page-${theme}-${size}.png`), fullPage: true })
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
    const bad = violations.filter((v) => ["serious", "critical"].includes(v.impact))
    check(!bad.length, `${label}: no serious or critical axe violations`,
      bad.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`).join("; "))
  } catch (e) {
    check(false, `${label}: ran to the end`, e.message.split("\n").slice(0, 4).join(" "))
  }
  check(!errors.length, `${label}: no page errors`, errors.join("; "))
  await context.close()
}

/** With motion on, the demo plays by itself, and a system theme change redraws the brain. */
async function moving(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light" })
  page.setDefaultTimeout(30_000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(BASE)
  try {
    await page.locator(".ask-s", { hasText: "Searched for" }).waitFor()
    await page.locator(".tile[data-dim]").first().waitFor()
    await page.locator(".ask-s", { hasText: "documents" }).waitFor()
    await page.locator(".claim").nth(1).waitFor()
    await page.locator('.ask-q button:nth-child(2)[aria-pressed="true"]').waitFor()
    await page.emulateMedia({ colorScheme: "dark" })
    await page.waitForFunction(() => document.documentElement.classList.contains("dark"))
    check(await drawn(page.locator(".stage canvas"), 0.08), "motion: the brain draws again after a theme change")
  } catch (e) {
    check(false, "motion: the demo plays by itself", e.message.split("\n").slice(0, 4).join(" "))
  }
  check(!errors.length, "motion: no page errors", errors.join("; "))
  await page.close()
}

/** Without WebGL the page still works, minus the brains. */
async function flat(browser) {
  const page = await browser.newPage({ reducedMotion: "reduce" })
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
      return kind.startsWith("webgl") ? null : real.call(this, kind, ...rest)
    }
  })
  await page.goto(BASE)
  await page.locator(".ask-q button").nth(1).click()
  await page.locator(".claim").nth(1).click()
  await page.locator("#memory").getByRole("button", { name: "Approve", exact: true }).click()
  check(await page.getByText("team note from Dev Patel").isVisible(), "no WebGL: the controls work")
  check(!errors.length, "no WebGL: no page errors", errors.join("; "))
  await page.close()
}

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, args: ["--no-proxy-server"] })
const LAPTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }
const part = (name, ...runs) => (!process.env.ONLY || process.env.ONLY === name ? Promise.all(runs.map((run) => run())) : null)
await part("laptop", () => visit(browser, "light", "laptop", LAPTOP), () => visit(browser, "dark", "laptop", LAPTOP))
await part("phone", () => visit(browser, "light", "phone", PHONE), () => visit(browser, "dark", "phone", PHONE))
await part("motion", () => moving(browser), () => flat(browser))
await browser.close()
server.close()
console.log(`${total - failed} of ${total} checks passed`)
process.exit(failed ? 1 : 0)
