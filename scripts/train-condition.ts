// Teach the photo model to suggest an item's CONDITION (2 Dec 2026; close-ups,
// all photos and a confidence line added 3 Dec 2026).
//
//   One time, if not done already for the medicine check:
//     mkdir ..\ml-tools; cd ..\ml-tools; npm init -y; npm i @huggingface/transformers
//   Then, in this repo:
//     npm run train:condition
//
// The panel asked that the AI suggest the item's name, category, CONDITION
// and value. READ-ONLY on the database.
//
// Two readings of each photo:
//   - zero-shot: the photo against several descriptions of each condition
//     ("a brand new item still in its box", "a worn item with scratches"),
//     which needs no training data, and
//   - a classifier trained on Baylo's own listings and the condition each
//     owner chose. It can read the whole photo only, or the whole photo plus
//     four close-ups (see @/lib/condition-model); both are tried.
// A listing's guess is the average over its photos. Grouped 5-fold
// cross-validation picks the reading and the mix, scored per LISTING, so the
// score in the report is what the app gets on listings it has never seen.
// It then picks the confidence line under which the app says "check this"
// instead of pre-filling a guess.
//
// The owners' own choices are the answer key, and people mostly pick Good or
// Like new, so the report gives "exact" and "within one step" side by side.
//
// Writes models/condition-model.json (read by @/lib/item-classifier) and
// models/condition-report.md for the manuscript. The math is shared with the
// server in @/lib/condition-model, so the report's numbers are the app's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"
import { embedPhotoView } from "../src/lib/item-classifier"
import { classifierInput, decide, listingProbs, type ConditionWeights, type PhotoView } from "../src/lib/condition-model"
import { fit } from "./lib/logreg"

const OUT = resolve(__dirname, "../models/condition-model.json")
const REPORT = resolve(__dirname, "../models/condition-report.md")
const CACHE = resolve(__dirname, "../ml-data/embeddings.json")
/** The mean of each photo's four close-ups, by URL (3 Dec 2026). */
const TILE_CACHE = resolve(__dirname, "../ml-data/embeddings-tiles.json")

const CONDS = ["NEW", "LIKE_NEW", "GOOD", "FAIR", "POOR"] as const
const LABEL: Record<(typeof CONDS)[number], string> = { NEW: "New", LIKE_NEW: "Like new", GOOD: "Good", FAIR: "Fair", POOR: "Poor" }

const PROMPTS: Record<(typeof CONDS)[number], string[]> = {
  NEW: [
    "a photo of a brand new item still in its sealed box",
    "a photo of a new product in its original packaging",
    "a photo of an unopened product with tags still attached",
    "a photo of a brand new item with plastic film on it",
    "a product photo of a new item on a clean background",
  ],
  LIKE_NEW: [
    "a photo of an item that looks almost new",
    "a photo of a barely used item in excellent condition",
    "a photo of a clean, shiny item with no marks",
    "a photo of a used item that looks like new, without its box",
  ],
  GOOD: [
    "a photo of a used item in good condition",
    "a photo of a second-hand item with light signs of use",
    "a photo of a used item that still works well",
    "a photo of a pre-owned item with small marks",
  ],
  FAIR: [
    "a photo of a worn item with scratches and scuffs",
    "a photo of an old used item with visible wear",
    "a photo of a faded, well-used second-hand item",
    "a photo of an item with stains or chipped paint",
  ],
  POOR: [
    "a photo of a broken item",
    "a photo of a damaged item with cracks",
    "a photo of a very worn, torn item",
    "a photo of an item for parts or repair",
  ],
}

const WEIGHTS = [0, 0.2, 0.35, 0.5, 0.65, 0.8]
const FEATURES = ["global", "global+tiles"] as const
/** The guesses the app pre-fills should be right at least this often. */
const TARGET_PRECISION = 0.75
const LINES = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9]
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0)

type Photo = { item: string; cat: number; view: PhotoView }

async function main() {
  const { loadTransformers, textEmbeddings } = await import("./lib/clip-text.mjs")
  const tf = await loadTransformers(resolve(__dirname, ".."))
  if (!tf) {
    console.error("Install the text model once, next to this repo:\n  mkdir ..\\ml-tools; cd ..\\ml-tools; npm init -y; npm i @huggingface/transformers")
    process.exit(1)
  }
  console.log("[condition] embedding the condition descriptions ...")
  const zs: number[][] = []
  for (const c of CONDS) {
    const es: number[][] = await textEmbeddings(tf, PROMPTS[c])
    const mean = es[0].map((_, d) => es.reduce((a, e) => a + e[d], 0) / es.length)
    const n = Math.hypot(...mean) || 1
    zs.push(mean.map((x) => x / n))
  }

  // Food has no condition in the app (it has an amount instead), so it is left out.
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null, category: { not: "FOOD" as never } },
    select: { id: true, condition: true, images: { select: { url: true }, orderBy: { position: "asc" } } },
  })
  const cache: Record<string, number[]> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {}
  const tileCache: Record<string, number[]> = existsSync(TILE_CACHE) ? JSON.parse(readFileSync(TILE_CACHE, "utf8")) : {}
  const photos: Photo[] = []
  let embedded = 0
  for (const it of items) {
    const k = CONDS.indexOf(it.condition as (typeof CONDS)[number])
    if (k < 0) continue
    for (const img of it.images) {
      if (!/^https:\/\//.test(img.url)) continue
      if (!cache[img.url] || !tileCache[img.url]) {
        // The close-ups are new on 3 Dec, so every photo is fetched once more.
        try {
          const res = await fetch(img.url)
          if (!res.ok) continue
          const v = await embedPhotoView(Buffer.from(await res.arrayBuffer()))
          if (!v) throw new Error("Model files missing: run npm run models")
          cache[img.url] = v.global
          tileCache[img.url] = v.tiles!
          if (++embedded % 20 === 0) console.log(`  embedded ${embedded} photos ...`)
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Model files")) throw err
          continue
        }
      }
      photos.push({ item: it.id, cat: k, view: { global: cache[img.url], tiles: tileCache[img.url] } })
    }
  }
  mkdirSync(resolve(__dirname, "../ml-data"), { recursive: true })
  writeFileSync(CACHE, JSON.stringify(cache))
  writeFileSync(TILE_CACHE, JSON.stringify(tileCache))
  const listings = new Set(photos.map((r) => r.item)).size
  console.log(`[condition] ${photos.length} photos from ${listings} listings (${embedded} newly embedded)`)
  if (photos.length < 20) {
    console.error("[condition] fewer than 20 photos with a condition: not enough to test it. Nothing written.")
    process.exit(1)
  }

  const K = CONDS.length
  const weightsFor = (features: (typeof FEATURES)[number], w: number, m: { coef: number[][]; intercept: number[] } | null): ConditionWeights => ({
    conds: [...CONDS], photo_weight: w, zs_text: zs, lr_coef: m?.coef ?? null, lr_intercept: m?.intercept ?? null, features,
  })

  // Grouped 5-fold CV: all photos of one listing sit in the same fold.
  const ids = [...new Set(photos.map((r) => r.item))].sort()
  const fold = new Map(ids.map((id, i) => [id, i % 5]))
  type Score = { features: (typeof FEATURES)[number]; w: number; photoExact: number; exact: number; near: number; confusion: number[][]; guesses: { p: number; right: boolean }[] }
  const scores: Score[] = []
  for (const features of FEATURES) {
    const folds: { m: { coef: number[][]; intercept: number[] }; test: Photo[] }[] = []
    for (let f = 0; f < 5; f++) {
      const train = photos.filter((r) => fold.get(r.item) !== f)
      const rows = train.map((r) => ({ item: r.item, cat: r.cat, e: classifierInput({ features }, r.view) }))
      folds.push({ m: fit(rows, K, rows[0].e.length), test: photos.filter((r) => fold.get(r.item) === f) })
      console.log(`  ${features}: fold ${f + 1}/5 done`)
    }
    for (const w of WEIGHTS) {
      let photoExact = 0, exact = 0, near = 0, n = 0
      const confusion = CONDS.map(() => new Array(K).fill(0))
      const guesses: Score["guesses"] = []
      for (const { m, test } of folds) {
        const c = weightsFor(features, w, m)
        for (const r of test) if (decide(c, listingProbs(c, [r.view])).value === CONDS[r.cat]) photoExact++
        // Per listing: the average over its photos, as the app now asks.
        const byItem = new Map<string, Photo[]>()
        for (const r of test) byItem.set(r.item, [...(byItem.get(r.item) ?? []), r])
        for (const group of byItem.values()) {
          const probs = listingProbs(c, group.map((r) => r.view))
          const g = probs.indexOf(Math.max(...probs))
          const truth = group[0].cat
          confusion[truth][g]++
          n++
          if (g === truth) exact++
          if (Math.abs(g - truth) <= 1) near++
          guesses.push({ p: probs[g], right: g === truth })
        }
      }
      scores.push({ features, w, photoExact: pct(photoExact, photos.length), exact: pct(exact, n), near: pct(near, n), confusion, guesses })
    }
  }
  // Best per-listing exact score; a tie goes to the one closer within a step.
  const best = [...scores].sort((a, b) => b.exact - a.exact || b.near - a.near)[0]
  const zsOnly = scores.find((s) => s.w === 0)!
  const bestGlobal = [...scores].filter((s) => s.features === "global").sort((a, b) => b.exact - a.exact || b.near - a.near)[0]
  const counts = CONDS.map((_, k) => ids.filter((id) => photos.find((r) => r.item === id)!.cat === k).length)
  const majority = pct(Math.max(...counts), ids.length)

  // The confidence line: the lowest one at which the pre-filled guesses are
  // right at least TARGET_PRECISION of the time, over at least 10 listings.
  // If none reaches it, the guess is never pre-filled (line 1): the field
  // starts at Good and the app asks the person to check.
  const lineRows = LINES.map((t) => {
    const used = best.guesses.filter((g) => g.p >= t)
    return { t, used: used.length, right: used.filter((g) => g.right).length }
  })
  const chosen = lineRows.find((r) => r.used >= 10 && r.right / r.used >= TARGET_PRECISION)
  const minConfidence = chosen ? chosen.t : 1
  const coverage = chosen ? pct(chosen.used, best.guesses.length) : 0
  const precision = chosen ? pct(chosen.right, chosen.used) : 0

  console.log(`[condition] zero-shot only: ${zsOnly.exact}% exact, ${zsOnly.near}% within one step`)
  console.log(`[condition] best with the whole photo only: ${bestGlobal.exact}% exact (${Math.round(bestGlobal.w * 100)}% trained)`)
  console.log(`[condition] best overall (${best.features}, ${Math.round(best.w * 100)}% trained): ${best.exact}% exact, ${best.near}% within one step, per listing`)
  console.log(`[condition] always answering the most common condition would score ${majority}%`)
  console.log(chosen
    ? `[condition] pre-fills when ${Math.round(minConfidence * 100)}%+ sure: ${coverage}% of listings, right ${precision}% of those; the rest start at Good with "check this"`
    : `[condition] no confidence line reaches ${TARGET_PRECISION * 100}% right: the guess is never pre-filled, every listing starts at Good with "check this"`)

  const finalRows = photos.map((r) => ({ item: r.item, cat: r.cat, e: classifierInput({ features: best.features }, r.view) }))
  const m = best.w > 0 ? fit(finalRows, K, finalRows[0].e.length) : null
  writeFileSync(OUT, JSON.stringify({
    about: `Condition suggestion for /api/ai/identify (${new Date().toISOString().slice(0, 10)}): CLIP ViT-B/32 reading ${best.features === "global+tiles" ? "the photo and four close-ups" : "the photo"}, ${Math.round(best.w * 100)}% a classifier trained on ${listings} Baylo listings, ${Math.round((1 - best.w) * 100)}% zero-shot descriptions, averaged over a listing's photos. Cross-validated ${best.exact}% exact, ${best.near}% within one step, per listing. Pre-filled only at ${Math.round(minConfidence * 100)}%+ confidence.`,
    conds: CONDS,
    photo_weight: best.w,
    zs_text: zs,
    lr_coef: m?.coef ?? null,
    lr_intercept: m?.intercept ?? null,
    features: best.features,
    min_confidence: minConfidence,
    cv: { exact: best.exact, near: best.near, photo_exact: best.photoExact, photos: photos.length, listings, coverage, precision },
  }))

  const report = [
    "# Condition suggestion: report",
    "",
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train:condition\`.`,
    "",
    "**How it works:** the photo model compares each photo with descriptions of each condition (New, Like new, Good, Fair, Poor) and with what it learned from Baylo listings and the condition their owners chose. Since 3 Dec 2026 it can also read four close-ups of each photo, where wear is easier to see, and it averages over all of a listing's photos. When it is not confident enough, the Condition field starts at Good and the app asks the person to check it instead of presenting a guess.",
    "",
    `**Tested on:** ${photos.length} photos from ${listings} listings (food left out: it has an amount, not a condition), with grouped 5-fold cross-validation, so every score is on listings the model did not learn from. Scores are per listing. The answer key is the condition each owner picked.`,
    "",
    "| | Exact | Within one step |",
    "|---|---:|---:|",
    `| Descriptions only (no training) | ${zsOnly.exact}% | ${zsOnly.near}% |`,
    `| Best with the whole photo only (${Math.round(bestGlobal.w * 100)}% trained) | ${bestGlobal.exact}% | ${bestGlobal.near}% |`,
    `| **Used: ${best.features === "global+tiles" ? "photo + close-ups" : "photo only"}, ${Math.round(best.w * 100)}% trained** | **${best.exact}%** | **${best.near}%** |`,
    `| Always the most common condition | ${majority}% | |`,
    "",
    "## When the guess is pre-filled",
    "",
    chosen
      ? `The guess is pre-filled when the model is at least **${Math.round(minConfidence * 100)}%** sure: that is **${coverage}%** of listings, and those guesses are right **${precision}%** of the time. The rest start at Good, and the app asks the person to check.`
      : `No confidence line made the pre-filled guesses right ${TARGET_PRECISION * 100}% of the time, so the guess is never pre-filled: every listing starts at Good and the app asks the person to check.`,
    "",
    "| Line | Listings pre-filled | Right |",
    "|---:|---:|---:|",
    ...lineRows.map((r) => `| ${Math.round(r.t * 100)}% | ${r.used} (${pct(r.used, best.guesses.length)}%) | ${r.used ? pct(r.right, r.used) + "%" : "-"} |`),
    "",
    "## Every reading and mix tried",
    "",
    "| Reading | Trained share | Exact (listing) | Within one step | Exact (single photo) |",
    "|---|---:|---:|---:|---:|",
    ...scores.map((s) => `| ${s.features === "global+tiles" ? "photo + close-ups" : "photo only"} | ${Math.round(s.w * 100)}% | ${s.exact}% | ${s.near}% | ${s.photoExact}% |`),
    "",
    "## Owners' choice (rows) against the suggestion (columns), used reading",
    "",
    `| | ${CONDS.map((c) => LABEL[c]).join(" | ")} |`,
    `|---|${CONDS.map(() => "---:").join("|")}|`,
    ...CONDS.map((c, i) => `| ${LABEL[c]} (${counts[i]}) | ${best.confusion[i].join(" | ")} |`),
    "",
    "Condition is harder to see in a photo than category, and owners judge differently. That is why it is a suggestion the person confirms, never a decision.",
    "",
  ].join("\n")
  writeFileSync(REPORT, report)
  console.log("[condition] wrote models/condition-model.json and models/condition-report.md")
  await prisma.$disconnect()
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect()
  process.exit(1)
})
