// Label a folder of product photos with Baylo's 19 categories, using Claude
// Haiku 5.5, so the photo category model can train on more than Baylo's own
// listings (10 Dec 2026).
//
//   npx tsx --tsconfig tsconfig.json --env-file=.env scripts/label-external-photos.ts --dir D:\photos\abo
//   ... --limit 3000       stop after this many new photos (default 2000)
//   ... --concurrency 4    calls at a time (default 4)
//
// Reads every .jpg/.jpeg/.png/.webp under --dir (any public dataset whose
// licence allows training, e.g. Amazon Berkeley Objects, CC BY 4.0, or photos
// you took). Writes ml-data/external-labels.json, keyed by the photo's SHA-1,
// so a rerun skips what is already labelled and a copied photo is labelled
// once. Then:
//
//   npm run retrain:category -- --external
//
// trains on these photos as well. They are TRAINING data only: the accuracy it
// prints is still measured on Baylo's own listing photos, never on these.
//
// Needs ANTHROPIC_API_KEY. Cost: about 1,000 input tokens a photo, so about
// US$0.10 per 1,000 photos at Haiku 5.5 prices; the total is printed.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { labelPhoto, pool, why, type Category } from "./lib/claude-label"

const OUT = resolve(__dirname, "../ml-data/external-labels.json")
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }
const DIR = arg("--dir")
const LIMIT = Number(arg("--limit") ?? 2000)
const CONCURRENCY = Math.max(1, Math.min(8, Number(arg("--concurrency") ?? 4)))

interface ExternalLabel {
  /** Where the photo was when labelled (absolute). */
  file: string
  /** Null when Claude said the photo is not one listable item. */
  category: Category | null
  name: string
  labelledAt: string
}

function photosUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) out.push(...photosUnder(p))
    else if (/\.(jpe?g|png|webp)$/i.test(name)) out.push(p)
  }
  return out
}

async function main() {
  if (!DIR || !existsSync(DIR)) {
    console.error(DIR ? `Folder not found: ${resolve(DIR)}. Put the photos there first, or give the folder they are in.` : "Give the folder of photos: --dir <folder>")
    process.exitCode = 1
    return
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set (put it in .env)")
    process.exitCode = 1
    return
  }
  const labels: Record<string, ExternalLabel> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {}
  const files = photosUnder(resolve(DIR))
  console.log(`[label] ${files.length} photos under ${DIR}; ${Object.keys(labels).length} already labelled`)

  const todo: { file: string; key: string }[] = []
  const seen = new Set<string>()
  for (const file of files) {
    if (todo.length >= LIMIT) break
    const key = createHash("sha1").update(readFileSync(file)).digest("hex")
    if (labels[key] || seen.has(key)) continue
    seen.add(key)
    todo.push({ file, key })
  }
  console.log(`[label] labelling ${todo.length} new photos, ${CONCURRENCY} at a time`)

  let done = 0, failed = 0, inTok = 0, outTok = 0, stopped = false
  const save = () => { mkdirSync(resolve(__dirname, "../ml-data"), { recursive: true }); writeFileSync(OUT, JSON.stringify(labels)) }
  await pool(todo, CONCURRENCY, async (job) => {
    try {
      const o = await labelPhoto(readFileSync(job.file))
      inTok += o.usage.input
      outTok += o.usage.output
      labels[job.key] = { file: job.file, category: o.clear ? o.category : null, name: o.name, labelledAt: new Date().toISOString() }
      if (++done % 50 === 0) { save(); console.log(`  ${done} labelled ...`) }
    } catch (e) {
      failed++
      console.warn(`  skipped ${relative(DIR!, job.file)}: ${why(e)}`)
      // Ten failures in a row with nothing labelled is not one bad photo:
      // stop, rather than spend twenty minutes failing.
      if (done === 0 && failed >= 10 && !stopped) {
        stopped = true
        todo.length = 0
        console.error("[label] stopping: the first 10 photos all failed. Fix the reason above, then rerun (nothing is lost).")
        process.exitCode = 1
      }
    }
  })
  save()

  const counts = new Map<string, number>()
  for (const l of Object.values(labels)) counts.set(l.category ?? "(not one clear item)", (counts.get(l.category ?? "(not one clear item)") ?? 0) + 1)
  console.log(`[label] ${done} labelled, ${failed} skipped. ${inTok} input + ${outTok} output tokens (about US$${((inTok * 0.1 + outTok * 0.5) / 1e6).toFixed(2)}).`)
  console.log("[label] photos per category, all runs:")
  for (const [c, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${c.padEnd(22)} ${n}`)
  console.log("[label] wrote ml-data/external-labels.json. Next: npm run retrain:category -- --external")
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
