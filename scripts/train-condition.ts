// Teach the photo model to suggest an item's CONDITION (2 Dec 2026).
//
//   One time, if not done already for the medicine check:
//     mkdir ..\ml-tools; cd ..\ml-tools; npm init -y; npm i @huggingface/transformers
//   Then, in this repo:
//     npm run train:condition
//
// The panel asked that the AI suggest the item's name, category, CONDITION
// and value. Name and category came from the photo model already; this adds
// the condition. READ-ONLY on the database.
//
// Two readings of the same CLIP photo embedding identify already makes:
//   - zero-shot: the photo against several descriptions of each condition
//     ("a brand new item still in its box", "a worn item with scratches"),
//     which needs no training data, and
//   - a classifier trained on Baylo's own listings and the condition each
//     owner chose.
// Grouped 5-fold cross-validation picks how much of each to use, so the
// score in the report is what the app gets on listings it has never seen.
// The owners' own choices are the answer key, and people mostly pick Good or
// Like new, so the report gives "exact" and "within one step" (Good when it
// was Like new) side by side.
//
// Writes models/condition-model.json (read by @/lib/item-classifier) and
// models/condition-report.md for the manuscript.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"
import { embedPhoto } from "../src/lib/item-classifier"
import { dot, fit, softmax, type Row } from "./lib/logreg"

const OUT = resolve(__dirname, "../models/condition-model.json")
const REPORT = resolve(__dirname, "../models/condition-report.md")
const CACHE = resolve(__dirname, "../ml-data/embeddings.json")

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
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0)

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
  const rows: Row[] = []
  let embedded = 0
  for (const it of items) {
    const k = CONDS.indexOf(it.condition as (typeof CONDS)[number])
    if (k < 0) continue
    for (const img of it.images) {
      if (!/^https:\/\//.test(img.url)) continue
      let e = cache[img.url]
      if (!e) {
        try {
          const res = await fetch(img.url)
          if (!res.ok) continue
          const out = await embedPhoto(Buffer.from(await res.arrayBuffer()))
          if (!out) throw new Error("Model files missing: run npm run models")
          e = cache[img.url] = out
          if (++embedded % 20 === 0) console.log(`  embedded ${embedded} new photos ...`)
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Model files")) throw err
          continue
        }
      }
      rows.push({ item: it.id, cat: k, e })
    }
  }
  mkdirSync(resolve(__dirname, "../ml-data"), { recursive: true })
  writeFileSync(CACHE, JSON.stringify(cache))
  const listings = new Set(rows.map((r) => r.item)).size
  console.log(`[condition] ${rows.length} photos from ${listings} listings (${embedded} newly embedded)`)
  if (rows.length < 20) {
    console.error("[condition] fewer than 20 photos with a condition: not enough to test it. Nothing written.")
    process.exit(1)
  }

  const K = CONDS.length, D = rows[0].e.length
  const predict = (m: { coef: number[][]; intercept: number[] } | null, w: number, e: number[]) => {
    const pZs = softmax(zs.map((t) => 100 * dot(t, e)))
    if (!m || w === 0) return pZs
    const pLr = softmax(m.coef.map((row, k) => dot(row, e) + m.intercept[k]))
    return pLr.map((x, k) => w * x + (1 - w) * pZs[k])
  }

  // Grouped 5-fold CV: all photos of one listing sit in the same fold.
  const ids = [...new Set(rows.map((r) => r.item))].sort()
  const fold = new Map(ids.map((id, i) => [id, i % 5]))
  const folds: { m: { coef: number[][]; intercept: number[] }; test: Row[] }[] = []
  for (let f = 0; f < 5; f++) {
    folds.push({ m: fit(rows.filter((r) => fold.get(r.item) !== f), K, D), test: rows.filter((r) => fold.get(r.item) === f) })
    console.log(`  fold ${f + 1}/5 done`)
  }
  type Score = { w: number; exact: number; near: number; confusion: number[][] }
  const scores: Score[] = WEIGHTS.map((w) => {
    let exact = 0, near = 0
    const confusion = CONDS.map(() => new Array(K).fill(0))
    for (const { m, test } of folds) for (const r of test) {
      const p = predict(m, w, r.e)
      const g = p.indexOf(Math.max(...p))
      confusion[r.cat][g]++
      if (g === r.cat) exact++
      if (Math.abs(g - r.cat) <= 1) near++
    }
    return { w, exact: pct(exact, rows.length), near: pct(near, rows.length), confusion }
  })
  // Best exact score; a tie goes to the one closer within a step.
  const best = [...scores].sort((a, b) => b.exact - a.exact || b.near - a.near)[0]
  const zsOnly = scores[0]
  const counts = CONDS.map((_, k) => rows.filter((r) => r.cat === k).length)
  const majority = pct(Math.max(...counts), rows.length)
  console.log(`[condition] zero-shot only: ${zsOnly.exact}% exact, ${zsOnly.near}% within one step`)
  console.log(`[condition] best mix (${Math.round(best.w * 100)}% trained): ${best.exact}% exact, ${best.near}% within one step`)
  console.log(`[condition] always answering the most common condition would score ${majority}%`)

  const m = best.w > 0 ? fit(rows, K, D) : null
  writeFileSync(OUT, JSON.stringify({
    about: `Condition suggestion for /api/ai/identify (${new Date().toISOString().slice(0, 10)}): CLIP ViT-B/32, ${Math.round(best.w * 100)}% a classifier trained on ${listings} Baylo listings, ${Math.round((1 - best.w) * 100)}% zero-shot descriptions. Cross-validated ${best.exact}% exact, ${best.near}% within one step.`,
    conds: CONDS,
    photo_weight: best.w,
    zs_text: zs,
    lr_coef: m?.coef ?? null,
    lr_intercept: m?.intercept ?? null,
    cv: { exact: best.exact, near: best.near, photos: rows.length, listings },
  }))

  const report = [
    "# Condition suggestion: report",
    "",
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train:condition\`.`,
    "",
    "**How it works:** when a photo is added, the same photo model that picks the category also compares the photo with descriptions of each condition (New, Like new, Good, Fair, Poor) and with what it learned from Baylo listings and the condition their owners chose. The best guess pre-fills the Condition field; the person can change it.",
    "",
    `**Tested on:** ${rows.length} photos from ${listings} listings (food left out: it has an amount, not a condition), with grouped 5-fold cross-validation, so every score is on listings the model did not learn from. The answer key is the condition each owner picked.`,
    "",
    "| | Exact | Within one step |",
    "|---|---:|---:|",
    `| Descriptions only (no training) | ${zsOnly.exact}% | ${zsOnly.near}% |`,
    `| **Used: ${Math.round(best.w * 100)}% trained + ${Math.round((1 - best.w) * 100)}% descriptions** | **${best.exact}%** | **${best.near}%** |`,
    `| Always the most common condition | ${majority}% | |`,
    "",
    "## Every mix tried",
    "",
    "| Trained share | Exact | Within one step |",
    "|---:|---:|---:|",
    ...scores.map((s) => `| ${Math.round(s.w * 100)}% | ${s.exact}% | ${s.near}% |`),
    "",
    "## Owners' choice (rows) against the suggestion (columns), used mix",
    "",
    `| | ${CONDS.map((c) => LABEL[c]).join(" | ")} |`,
    `|---|${CONDS.map(() => "---:").join("|")}|`,
    ...CONDS.map((c, i) => `| ${LABEL[c]} (${counts[i]}) | ${best.confusion[i].join(" | ")} |`),
    "",
    "Condition is harder to see in a photo than category: a phone with a hairline scratch looks the same as one without at phone-photo size, and owners judge differently. That is why it is a suggestion the person confirms, never a decision.",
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
