// Download the outside training photos listed in ml/abo-sample.csv (10 Dec 2026).
//
//   node scripts/fetch-abo-sample.mjs D:\photos\abo-sample
//   (npm run fetch:abo -- D:\photos\abo-sample)
//
// 2,196 product photos from Amazon Berkeley Objects (ABO), up to 150 per
// Baylo category, picked by ABO's product type. ABO's single 3 GB archive is
// slow to download; these are the same photos, fetched one by one, a few at
// a time (about 30 MB in all). A rerun skips photos already downloaded.
//
// ABO is by Amazon.com, licensed CC BY 4.0 (https://amazon-berkeley-objects.s3.amazonaws.com/index.html);
// the folder gets an ATTRIBUTION.txt saying so. The `hint` column is only how
// the photo was picked: the category used for training is the one Claude
// gives it in scripts/label-external-photos.ts.
//
// Then:
//   npm run label:photos -- --dir D:\photos\abo-sample --limit 2200
//   npm run retrain:category -- --external --claude-fallback
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const BASE = "https://amazon-berkeley-objects.s3.amazonaws.com/images/small/"
const out = process.argv[2]
if (!out) {
  console.error("Give the folder to download into: node scripts/fetch-abo-sample.mjs <folder>")
  process.exit(1)
}
const rows = readFileSync(resolve(here, "../ml/abo-sample.csv"), "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(","))
mkdirSync(out, { recursive: true })
writeFileSync(join(out, "ATTRIBUTION.txt"), "Photos from Amazon Berkeley Objects (ABO), Amazon.com, licensed CC BY 4.0.\nhttps://amazon-berkeley-objects.s3.amazonaws.com/index.html\n")

const todo = rows.filter(([p]) => !existsSync(join(out, p)))
console.log(`[abo] ${rows.length} photos; ${rows.length - todo.length} already here, downloading ${todo.length} ...`)
let done = 0, failed = 0
async function one([p]) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(BASE + p, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const file = join(out, p)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, Buffer.from(await res.arrayBuffer()))
      if (++done % 200 === 0) console.log(`  ${done} downloaded ...`)
      return
    } catch (e) {
      if (attempt === 3) { failed++; console.warn(`  skipped ${p}: ${e instanceof Error ? e.message : e}`) }
      else await new Promise((ok) => setTimeout(ok, 1000 * attempt))
    }
  }
}
const queue = [...todo]
await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length) await one(queue.shift()) }))
console.log(`[abo] done: ${done} downloaded, ${failed} skipped${failed ? " (rerun to retry)" : ""}.`)
console.log(`[abo] next: npm run label:photos -- --dir ${out} --limit 2200`)
