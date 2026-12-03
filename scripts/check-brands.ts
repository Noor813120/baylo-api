// Score the brand recognition on your own photos (3 Dec 2026).
//
//   1. Make a folder per brand under ml-data/brand-test/, named with the brand
//      you expect, and put photos of that brand's items in it:
//        ml-data/brand-test/Stanley/tumbler.jpg
//        ml-data/brand-test/Nike/shoes-1.jpg
//        ml-data/brand-test/none/plain-mug.jpg   ("none": no brand expected)
//   2. npm run check:brands
//      (or: npm run check:brands -- D:\some\other\folder)
//
// For each photo it prints what /api/ai/identify would name it, then a score:
// how often the right brand is named, how often a WRONG brand is named (the
// mistake that matters most: a listing titled with someone else's brand), how
// often no brand is named, and for "none" photos how often a brand is added.
// Only brands in models/detail-model.json can be named; a folder for any
// other brand is reported as "not in the brand list". Needs `npm run models`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { classifyPhoto } from "../src/lib/item-classifier"

const DEFAULT_DIR = resolve(__dirname, "../ml-data/brand-test")
const NONE = new Set(["none", "no brand", "nobrand", "unbranded"])
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "-")

async function main() {
  const dir = resolve(process.argv[2] ?? DEFAULT_DIR)
  if (!existsSync(dir)) {
    console.error(`No folder at ${dir}.\nMake one folder per brand in it, named with the brand, with photos inside (see the top of scripts/check-brands.ts).`)
    process.exit(1)
  }
  const detail = JSON.parse(readFileSync(resolve(__dirname, "../models/detail-model.json"), "utf8")) as { products: { brand: string }[] }
  const known = new Map(detail.products.map((p) => [norm(p.brand), p.brand]))

  const folders = readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory()).sort()
  if (!folders.length) {
    console.error(`${dir} has no brand folders in it.`)
    process.exit(1)
  }
  let right = 0, wrong = 0, missed = 0, branded = 0, unknown = 0, wrongUnknown = 0
  let noneTotal = 0, noneAdded = 0
  const wrongs: string[] = []
  for (const folder of folders) {
    const isNone = NONE.has(folder.toLowerCase())
    const expected = isNone ? null : norm(folder)
    const listed = isNone || known.has(expected!)
    const photos = readdirSync(join(dir, folder)).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort()
    if (!photos.length) continue
    console.log(`\n${folder}${isNone ? " (no brand expected)" : listed ? "" : "  (not in the brand list: it cannot be named yet)"}`)
    for (const f of photos) {
      const r = await classifyPhoto(readFileSync(join(dir, folder, f)))
      if (!r) {
        console.error("Model files missing: run npm run models")
        process.exit(1)
      }
      let verdict: string
      if (isNone) {
        noneTotal++
        if (r.brand) { noneAdded++; verdict = `ADDED ${r.brand}` } else verdict = "ok"
      } else if (!listed) {
        unknown++
        verdict = r.brand ? `WRONG (${r.brand})` : "no brand"
        if (r.brand) { wrongUnknown++; wrongs.push(`${folder}/${f} named ${r.brand}`) }
      } else {
        branded++
        if (r.brand && norm(r.brand) === expected) { right++; verdict = "RIGHT" }
        else if (r.brand) { wrong++; verdict = `WRONG (${r.brand})`; wrongs.push(`${folder}/${f} named ${r.brand}`) }
        else { missed++; verdict = "no brand" }
      }
      console.log(`  ${verdict.padEnd(18)} ${f}: "${r.name}"`)
    }
  }

  const listedBranded = branded
  console.log("\n── Score ─────────────────────────────────────────")
  if (listedBranded) {
    console.log(`Brands in the list: ${listedBranded} photos`)
    console.log(`  right brand named   ${right}  (${pct(right, listedBranded)})`)
    console.log(`  wrong brand named   ${wrong}  (${pct(wrong, listedBranded)})`)
    console.log(`  no brand named      ${missed}  (${pct(missed, listedBranded)}; the plain name is used, which is safe)`)
  }
  if (unknown) console.log(`Brands not in the list: ${unknown} photos, ${wrongUnknown} given a wrong brand`)
  if (noneTotal) console.log(`No brand expected: ${noneTotal} photos, a brand added to ${noneAdded} (${pct(noneAdded, noneTotal)})`)
  if (wrongs.length) console.log(`\nWrong brands:\n  ${wrongs.join("\n  ")}`)
  const brands = [...new Set(detail.products.map((p) => p.brand))].sort((a, b) => a.localeCompare(b))
  console.log(`\nThe ${brands.length} brands it can name: ${brands.join(", ")}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
