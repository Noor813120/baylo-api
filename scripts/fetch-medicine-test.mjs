// Download medicine test photos for train:medicine (1 Dec 2026).
//
//   npm run medicine:test-photos      (fills ml-data/medicine-test/)
//
// Searches Wikimedia Commons, which is freely licensed, for real photos of
// medicine (blister packs, tablets, capsules, syrup bottles, medicine boxes)
// and saves a 640 px copy of each. They stay on this PC: ml-data/ is not in git.
import { mkdirSync, writeFileSync, readdirSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = resolve(root, "ml-data/medicine-test")
const PER_QUERY = 4
const QUERIES = [
  "blister pack tablets",
  "paracetamol tablets",
  "medicine capsules",
  "cough syrup bottle",
  "medicine box pharmacy",
  "pills on table",
  "antibiotic tablets",
  "prescription medicine bottle",
]
const API = "https://commons.wikimedia.org/w/api.php"
const HEADERS = { "User-Agent": "BayloTraining/1.0 (school project; model test photos)" }

mkdirSync(OUT, { recursive: true })
const have = new Set(readdirSync(OUT))
let saved = 0
for (const q of QUERIES) {
  const url = `${API}?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=12&gsrsearch=${encodeURIComponent(`${q} filetype:bitmap`)}&prop=imageinfo&iiprop=url|mime&iiurlwidth=640`
  let pages
  try {
    const res = await fetch(url, { headers: HEADERS })
    pages = Object.values((await res.json()).query?.pages ?? {})
  } catch (err) {
    console.log(`[medicine-test] search failed for "${q}": ${err instanceof Error ? err.message : err}`)
    continue
  }
  let got = 0
  for (const p of pages) {
    if (got >= PER_QUERY) break
    const info = p.imageinfo?.[0]
    if (!info?.thumburl || !/image\/(jpeg|png)/.test(info.mime ?? "")) continue
    const name = `${q.replace(/\W+/g, "-")}-${got + 1}.jpg`
    if (have.has(name)) { got++; continue }
    try {
      const img = await fetch(info.thumburl, { headers: HEADERS })
      if (!img.ok) continue
      writeFileSync(resolve(OUT, name), Buffer.from(await img.arrayBuffer()))
      console.log(`  saved ${name}  (${p.title})`)
      got++; saved++
    } catch { /* next one */ }
  }
}
console.log(`[medicine-test] ${saved} new photos in ml-data/medicine-test. Open the folder and delete any that aren't medicine, then run npm run train:medicine.`)
