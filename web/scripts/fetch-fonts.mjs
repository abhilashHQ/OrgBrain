// General Sans is free under the ITF Free Font License, which forbids redistributing the font file (so it can't live
// in this repo) but allows self-hosting. Every install fetches its own copy from Fontshare into a gitignored folder.
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "fonts")
const out = path.join(dir, "GeneralSans-Variable.woff2")

if (existsSync(out)) process.exit(0)

const css = await (await fetch("https://api.fontshare.com/v2/css?f[]=general-sans@1&display=swap")).text()
const url = css.match(/url\('([^']+\.woff2)'\)/)?.[1]
if (!url) {
  console.error("fetch-fonts: no woff2 in the Fontshare response for general-sans")
  process.exit(1)
}
const res = await fetch(url.startsWith("//") ? `https:${url}` : url)
if (!res.ok) {
  console.error(`fetch-fonts: ${res.status} for ${url}`)
  process.exit(1)
}
mkdirSync(dir, { recursive: true })
writeFileSync(out, Buffer.from(await res.arrayBuffer()))
console.log(`fetch-fonts: saved ${path.relative(process.cwd(), out)}`)
