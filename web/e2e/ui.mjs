// Clicks through every orgbrain screen against e2e/fake-api.mjs, in light and dark, on a laptop and a phone. Checks what
// each click does, that nothing overflows sideways, and that axe finds nothing serious. Needs no stack.
//
//   ORGBRAIN_API_URL=http://127.0.0.1:8791 npm run build && node e2e/ui.mjs
//
// Env: PLAYWRIGHT_CHROMIUM_PATH. ONLY=chat runs the checks whose name contains it. Screenshots go to e2e/screenshots/.

import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import AxeBuilder from "@axe-core/playwright"
import { chromium } from "playwright"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SHOTS = path.join(ROOT, "e2e", "screenshots")
const BASE = "http://localhost:3055"
mkdirSync(SHOTS, { recursive: true })

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, args: ["--no-proxy-server"] })
const servers = [
  spawn(process.execPath, ["e2e/fake-api.mjs"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, PORT: "8791" } }),
  spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--port", "3055"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] }),
]
for (let i = 0; ; i++) {
  if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) break
  if (i > 100) throw new Error("the servers did not start")
  await new Promise((r) => setTimeout(r, 200))
}

let total = 0
const failures = []
const LAPTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

/** Everything a check needs: a page signed in to `scenario`, plus helpers that record what went wrong. */
async function run(browser, name, { scenario, theme, viewport }, steps) {
  const label = `${name} ${theme} ${viewport === PHONE ? "phone" : "laptop"}`
  const context = await browser.newContext({ viewport, colorScheme: theme, reducedMotion: "reduce" })
  await context.addCookies([{ name: "fake", value: label.replace(/\W/g, "_"), url: BASE }])
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()))
  const check = (ok, what, detail = "") => {
    total++
    if (!ok) failures.push(`${label}: ${what}${detail ? ` (${detail})` : ""}`)
  }
  const look = async (shot) => {
    await page.waitForTimeout(150)
    await page.screenshot({ path: path.join(SHOTS, `ui-${shot}-${theme}-${viewport === PHONE ? "phone" : "laptop"}.png`) })
    const wide = await page.evaluate(() => {
      const scrolls = (e) => { for (let p = e.parentElement; p; p = p.parentElement) if (["auto", "scroll", "hidden"].includes(getComputedStyle(p).overflowX) && p !== document.body && !p.matches(".scroll,.mid,.shell,.main")) return true }
      return [...document.querySelectorAll("body *")].filter((e) => {
        const r = e.getBoundingClientRect()
        return r.width && r.right > innerWidth + 1 && !scrolls(e) && getComputedStyle(e).visibility !== "hidden" && !e.closest(".sr-only")
      }).map((e) => `${e.tagName}.${e.className}`).slice(0, 3)
    })
    const frame = await page.evaluate(() => {
      const box = (q) => document.querySelector(q)?.getBoundingClientRect()
      const [shell, side, main, auth] = [".shell", ".side", ".main", ".auth main"].map(box)
      if (auth) return auth.width === innerWidth
      return !shell || (shell.height === innerHeight && main.height === innerHeight && (innerWidth < 1100 || (side.height === innerHeight && main.left === side.right)))
    })
    check(frame, `${shot} fills the frame`)
    check(!wide.length, `${shot} fits the window`, wide.join(", "))
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
    const bad = violations.filter((v) => ["serious", "critical"].includes(v.impact))
    check(!bad.length, `${shot} passes axe`, bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`).join("; "))
  }
  const see = (what, locator) => locator.first().waitFor().then(() => check(true, what), () => check(false, what))
  const button = (text, scope = page) => scope.getByRole("button", { name: text, exact: true })
  try {
    await context.request.post(`${BASE}/api/fake`, { data: { scenario }, maxRetries: 2 })
    await steps({ page, check, look, see, button, go: (p) => page.goto(BASE + p), text: (t) => page.getByText(t) })
  } catch (e) {
    check(false, "ran to the end", String(e.message).split("\n").slice(0, 3).join(" "))
    await page.screenshot({ path: path.join(SHOTS, `ui-FAILED-${label.replace(/\W/g, "-")}.png`) }).catch(() => {})
  }
  check(!errors.length, "no page errors", errors.join("; ").slice(0, 300))
  await context.close()
}

const ask = async (page, text) => {
  await page.getByRole("textbox", { name: "Ask orgbrain" }).fill(text)
  await page.keyboard.press("Enter")
}

const CHECKS = {
  chat: ["demo", async ({ page, check, look, see, button, go, text }) => {
    await go("/")
    await see("greets by first name", page.getByRole("heading", { name: "What do you want to know, Monica?" }))
    await look("chat-empty")
    await button("What did we decide about the canary rollout?").click()
    await see("shows live steps", text("Searched for “handoff token TTL”"))
    await page.locator('[data-role="answer"]').waitFor()
    check(await page.locator("h1").innerText() === "What did we decide about the canary rollout?", "the question is the heading")
    check(!/\[a1b2c3\]/.test(await page.locator('[data-role="answer"]').innerText()), "no raw refs in the answer")
    check(await page.locator('ul[aria-label="Sources"] [data-cite]').count() === 2, "two sources")
    await page.waitForURL(/\/c\/\w+$/)
    await look("chat-answer")
    await page.locator('[data-role="steps-toggle"]').click()
    await see("steps open", text("Read a document"))
    await page.locator(".claim[data-refs]").first().click()
    await see("a paragraph opens its document", page.locator("#ob-doc-title", { hasText: "Runbook (2025)" }))
    await page.locator('[data-role="document"] table').waitFor()
    check(await page.locator(".claim[data-on]").count() === 1, "the clicked paragraph is marked")
    check(await page.locator("mark").count() === 0, "no passage highlight")
    await look("chat-document")
    await page.keyboard.press("Escape")
    await page.locator("#ob-doc-title").waitFor({ state: "detached" })
    check(await page.evaluate(() => document.activeElement?.textContent?.startsWith("Open ")), "focus goes back to the paragraph")
    await page.locator('[data-cite="d4e5f6"]').click()
    await page.locator(".docb .msg").first().waitFor()
    check(await page.locator(".docb .msg").count() === 3, "a slack thread reads as messages")
    await look("chat-slack-document")
  }],
  "chat follow-ups": ["demo", async ({ page, check, look, see, button, go, text }) => {
    await go("/c/c1")
    await page.locator('[data-role="answer"]').waitFor()
    await ask(page, "remember that for later")
    const settled = await page.waitForFunction(() => {
      const note = document.querySelector(".note")
      return note && document.querySelector(".comp").getBoundingClientRect().top >= note.getBoundingClientRect().bottom
    }).then(() => true, () => false)
    check(settled, "the chat scrolls to the newest part")
    await see("a proposal shows up", page.locator('[data-role="memory-proposal"][data-status="pending"]'))
    await look("chat-proposal")
    await button("Approve").click()
    await see("the proposal can be approved", page.locator('[data-role="memory-proposal"][data-status="approved"]'))
    await ask(page, "a slow one")
    await see("reading shows while it runs", page.locator(".live", { hasText: "Read a document" }))
    await look("chat-running")
    await button("Stop").click()
    await see("stopping says so", text("You stopped this answer"))
    await ask(page, "please fail")
    await see("an error says so", page.getByRole("alert").filter({ hasText: "I couldn’t answer that" }))
    await look("chat-failed")
    await ask(page, "queue this")
    await see("the queue shows", text("2 questions ahead of yours"))
    await page.locator('[data-role="answer"]').nth(2).waitFor()
  }],
  "chat extras": ["demo", async ({ page, look, see, button, go, text }) => {
    await go("/")
    await ask(page, "a cached one")
    await see("a cached answer says so", text("Saved answer from an earlier ask."))
    await button("Ask again").click()
    await see("asking again runs it", page.locator(".live"))
    await go("/")
    await ask(page, "nothing at all")
    await see("no sources says so", text("No sources found for this."))
    await look("chat-no-sources")
    await go("/c/nope")
    await see("an unknown chat says so", page.getByRole("heading", { name: "This chat doesn’t exist" }))
    await look("chat-missing")
    await go("/c/c2")
    await see("an old chat loads", page.getByRole("heading", { name: "Who owns the billing service?" }))
  }],
  sidebar: ["demo", async ({ page, check, look, see, button, go }) => {
    const phone = page.viewportSize().width < 1100
    await go("/c/c1")
    if (phone) await button("Open menu").click()
    await see("days group the chats", page.getByRole("heading", { name: "Yesterday" }))
    await see("waiting notes are counted", page.locator("aside").getByText("1 to approve"))
    await look("sidebar")
    await button("Account: Monica Patel").click()
    await see("the account menu opens", button("Log out"))
    await look("sidebar-account")
    await button("Act as a teammate").click()
    await page.getByLabel("Search people").fill("dev")
    await see("people can be searched", page.getByRole("button", { name: /Dev Patel/ }))
    await look("sidebar-people")
    await page.getByRole("button", { name: /Dev Patel/ }).click()
    await page.waitForLoadState("load")
    if (phone) await button("Open menu").click()
    await see("acting as someone shows", page.locator("aside").getByText("Acting as Dev Patel"))
    await page.getByRole("link", { name: "New chat" }).click()
    await see("new chat opens", page.getByRole("heading", { name: /What do you want to know, Dev/ }))
    if (phone) {
      await button("Open menu").click()
      await page.keyboard.press("Escape")
      check(!(await page.locator("aside").isVisible()), "Escape closes the menu")
      await button("Open menu").click()
    }
    await button("Account: Monica Patel").click()
    await button("Harbor Labs").click()
    await see("switching workspace works", page.getByRole("link", { name: "Connect your apps, or upload some files" }))
    await look("chat-empty-own")
    if (phone) await button("Open menu").click()
    await button("Account: Monica Patel").click()
    await button("Log out").click()
    await see("logging out lands on login", page.getByRole("heading", { name: "Log in" }))
  }],
  memory: ["own", async ({ page, check, look, see, button, go, text }) => {
    await go("/memory")
    await page.locator('[data-memory="1"]').waitFor()
    await look("memory")
    await page.getByLabel("Teach orgbrain").fill("The staging cluster is stg-west now.")
    await button("Propose").click()
    const card = page.locator("[data-memory]", { hasText: "stg-west" })
    await see("a new note waits", card)
    await button("Approve", card).click()
    await card.waitFor({ state: "detached" })
    await page.getByRole("tab", { name: /Remembered/ }).click()
    await see("an approved note is remembered", card.filter({ hasText: "approved by Monica Patel" }))
    await button("Forget", card).click()
    await see("forgetting asks first", text("Forget this? I’ll stop using it"))
    await look("memory-forget")
    await button("Forget", card).click()
    await card.waitFor({ state: "detached" })
    await page.getByRole("tab", { name: /History/ }).click()
    await see("a forgotten note is in history", card)
    check(await card.getByRole("button").count() === 0, "history has no buttons")
    await look("memory-history")
  }],
  connectors: ["own", async ({ page, check, look, see, button, go, text }) => {
    await go("/connectors")
    await page.locator("[data-app-card]").first().waitFor()
    check(await page.locator("[data-app-card]").count() === 5, "github shows once")
    await see("an app that isn't set up says why", text("Not set up on this server. NOTION_CLIENT_ID is not set"))
    await look("connectors")
    await button("Add another Slack account").click()
    await page.getByLabel(/Bot user oauth token/).fill("bad")
    await button("Connect").click()
    await see("a bad token says so", page.getByRole("alert").filter({ hasText: "Slack rejected that token" }))
    await look("connect-token")
    await page.getByLabel(/Bot user oauth token/).fill("fine")
    await button("Connect").click()
    await see("a good token connects", page.locator("[data-connection]", { hasText: "Harbor Community" }))
    await button("Add another Google Drive account").click()
    await see("drive asks who it's for", text("Who can search it?"))
    await look("connect-drive")
    await page.keyboard.press("Escape")
    await button("Add another GitHub account").click()
    await button("Use a personal access token instead").click()
    await see("github takes a token", page.getByLabel(/Personal access token/))
    await button("Use a sign-in code instead").click()
    await button("Get a code").click()
    await see("the code shows", text("WXYZ-1234"))
    await look("connect-code")
    const picker = page.locator("fieldset.repos")
    await picker.getByLabel("harbor-labs/web").waitFor()
    await look("connect-repos")
    await picker.getByLabel("Search repos").fill("web")
    check(await picker.locator("label").count() === 1, "repos can be searched")
    await picker.getByLabel("harbor-labs/web").check()
    await button("Save", picker).click()
    await see("picked repos sync", page.locator("[data-connection]", { hasText: "monica-new" }).getByText("214 documents"))
    await button("Reconnect").click()
    await button("Reconnect", page.getByRole("dialog")).or(button("Continue to Google", page.getByRole("dialog"))).click()
    await page.locator('[data-connection="a2"]', { hasText: "Connected" }).waitFor()
    await page.locator('[data-connection="a1"]').getByRole("button", { name: /^Manage/ }).click()
    await look("connectors-menu")
    await button("Pause").click()
    await see("an account can pause", page.locator('[data-connection="a1"]', { hasText: "Paused" }))
    await page.locator('[data-connection="a1"]').getByRole("button", { name: /^Manage/ }).click()
    await button("Disconnect").click()
    await see("disconnecting asks first", text("Disconnect and remove its 1,840 synced documents?"))
    await look("connectors-disconnect")
    await button("Disconnect").click()
    await page.locator('[data-connection="a1"]').waitFor({ state: "detached" })
    await page.locator('[data-connector="handbook"]').getByRole("button", { name: "Sync now" }).click()
    await see("a folder sync reports", text("1 updated"))
    await page.getByLabel("Upload files").setInputFiles([{ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# hi") }, { name: "photo.png", mimeType: "image/png", buffer: Buffer.from("x") }])
    await see("a wrong file type is skipped", text("Skipped. It isn’t a .md, .txt, .pdf or .docx file."))
    await see("an upload gets indexed", page.getByRole("link", { name: "Indexed, ask me about it" }))
    await page.getByLabel("Upload files").scrollIntoViewIfNeeded()
    await look("connectors-files")
    await go("/connectors?error=access_denied")
    await see("a failed sign-in says so", text("Access was denied. Try connecting again."))
  }],
  "connectors demo": ["demo", async ({ page, check, look, go }) => {
    await go("/connectors")
    await page.locator('[data-app-card="slack"]').getByRole("button", { name: "Connect Slack" }).waitFor()
    check(await page.locator("[data-app-card]").count() === 9, "nine demo apps")
    await look("connectors-demo")
  }],
  settings: ["own", async ({ page, check, look, see, button, go, text }) => {
    await go("/settings")
    await see("members load", page.getByLabel("Role for Dev Patel"))
    await look("settings")
    await page.getByLabel("Role for Dev Patel").selectOption("admin")
    await page.getByLabel("Role for Monica Patel").waitFor()
    await button("Remove Dev Patel").click()
    await page.getByLabel("Role for Dev Patel").waitFor({ state: "detached" })
    await page.getByLabel("Role for Monica Patel").selectOption("member")
    await see("the last admin can't step down", text("A workspace needs at least one admin"))
    await page.getByLabel("Invite email").fill("new@harborlabs.example")
    await button("Create link").click()
    await see("an invite gives a link", page.getByLabel("Send this link to your teammate"))
    await button("Revoke the invite for ethan@harborlabs.example").click()
    await page.getByText("ethan@harborlabs.example").waitFor({ state: "detached" })
    await page.getByRole("radio", { name: "High" }).click()
    await button("Save").click()
    await see("the model saves", text("Saved. The next question uses it."))
    await page.getByRole("radio", { name: "API key" }).click()
    await page.getByLabel(/Environment variable/).fill("MISSING_KEY")
    await button("Save").click()
    await see("a missing key says so", text("Not set on the server, so questions will fail."))
    check((await page.locator('[data-role="health"]').innerText()).includes("an API key"), "the server line follows the saved runtime")
    await page.getByLabel(/Environment variable/).scrollIntoViewIfNeeded()
    await look("settings-api")
    await page.getByLabel("Token name").fill("ci")
    await button("Create token").click()
    await see("a token shows once", page.getByLabel("Copy it now, you won’t see it again"))
    await look("settings-token")
    await button("Revoke ci").click()
    await page.getByText("made-up-token").waitFor({ state: "detached" })
  }],
  member: ["member", async ({ page, check, look, see, go, text }) => {
    await go("/memory")
    await see("a member sees who decides", text("waiting for an admin"))
    check(await page.getByRole("button", { name: "Approve" }).count() === 0, "a member can't approve")
    await look("member-memory")
    await go("/connectors")
    await page.locator("[data-app-card]").first().waitFor()
    check(await page.getByRole("button", { name: /Slack/ }).count() === 0, "a member can't add slack")
    await look("member-connectors")
    await go("/settings")
    await see("a member sees tokens", page.getByRole("heading", { name: "API tokens" }))
    check(await page.getByRole("heading", { name: "Members" }).count() === 0, "a member doesn't manage members")
    await look("member-settings")
  }],
  "server down": ["down", async ({ look, see, go, text }) => {
    for (const [p, what] of [["/memory", "memory"], ["/connectors", "connectors"], ["/settings", "settings"], ["/c/c1", "this chat"]]) {
      await go(p)
      await see(`${what} says the server is down`, text(`Couldn’t load ${what}`))
      if (p !== "/memory") await look(`down${p.replace(/\//g, "-")}`)
    }
  }],
  empty: ["empty", async ({ look, see, go, text }) => {
    await go("/memory")
    await see("no notes says so", text("Nothing waiting"))
    await look("memory-empty")
    await go("/connectors")
    await see("connect shows for each app", text("Threads in the public and private channels the bot is in"))
    await look("connectors-empty")
  }],
  "signed out": ["signedout", async ({ page, check, look, see, button, go }) => {
    await go("/")
    await see("signed out lands on login", page.getByRole("heading", { name: "Log in" }))
    await page.getByLabel("Email").fill("monica@harborlabs.example")
    await page.getByLabel("Password").fill("wrong")
    await button("Log in").click()
    await see("a wrong password says so", page.getByRole("alert").filter({ hasText: "Wrong email or password" }))
    await look("login")
    for (const [p, title] of [["/setup", "Set up orgbrain"], ["/invite/good", "Join Harbor Labs"], ["/invite/expired", "This invite has expired"], ["/invite/bad", "This invite doesn’t work"], ["/no/such/page", "There’s nothing at this address"]]) {
      await go(p)
      await see(`${p} opens`, page.getByRole("heading", { name: title }))
      await look(p.slice(1).replace(/\W/g, "-"))
    }
    await go("/invite/good")
    await page.getByLabel("Your name").fill("Ethan")
    await page.getByLabel("Password").fill("made-up")
    await button("Accept invite").click()
    await page.locator("aside").waitFor({ state: "attached" })
    check(new URL(page.url()).pathname === "/", "accepting signs in")
  }],
  benchmark: ["own", async ({ page, check, look, go }) => {
    await go("/benchmark")
    await page.locator("h1, h2").first().waitFor()
    check(!(await page.evaluate(() => document.documentElement.classList.contains("dark"))), "the benchmark keeps its own theme choice")
    await look("benchmark")
  }],
}

const jobs = Object.entries(CHECKS).filter(([name]) => name.includes(process.env.ONLY ?? "")).flatMap(([name, [scenario, steps]]) =>
  [["light", LAPTOP], ["dark", LAPTOP], ["light", PHONE], ["dark", PHONE]].map(([theme, viewport]) => [name, { scenario, theme, viewport }, steps]))
try {
  await Promise.all(Array.from({ length: 10 }, async () => {
    for (let job; (job = jobs.shift()); ) await run(browser, ...job)
  }))
} finally {
  await browser.close()
  for (const server of servers) server.kill()
}
for (const f of failures) console.log(`FAIL ${f}`)
console.log(`${total - failures.length}/${total} checks passed`)
process.exit(failures.length ? 1 : 0)
