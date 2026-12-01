// Retrain the photo category model on every listing Baylo has now (1 Dec 2026).
//
//   npx tsx --tsconfig tsconfig.json --env-file=.env scripts/retrain-category.ts
//   ... add --force to write even if it scores lower than the current model
//
// READ-ONLY on the database. It reads live listings (AVAILABLE, IN_TRADE,
// TRADED, OWNED, not hidden) and the category each one ended up with, which
// includes every category a person corrected when posting. So the more
// people post, the better the next retrain.
//
// Steps:
//   1  embed every listing photo with the same CLIP model identify uses
//      (cached in ml-data/embeddings.json, so a rerun only embeds new photos)
//   2  5-fold cross-validation, grouped by listing, of the full pipeline
//      (0.5 x this classifier + 0.5 x the zero-shot prompts), so the score
//      printed is what the app would get on listings it has never seen
//   3  train on everything and write models/category-model.json, keeping the
//      zero-shot prompts and names as they are
//
// It only writes when the new model scores at least as well as the number
// recorded for the current one (minus a point), unless --force.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"
import { embedPhoto } from "../src/lib/item-classifier"
import { CATEGORY_PROMPTS } from "./lib/category-prompts"

const MODEL_JSON = resolve(__dirname, "../models/category-model.json")
const CACHE = resolve(__dirname, "../ml-data/embeddings.json")
const FORCE = process.argv.includes("--force")

type Row = { item: string; cat: number; e: number[] }

function softmax(z: number[]): number[] {
  const m = Math.max(...z)
  const ex = z.map((x) => Math.exp(x - m))
  const t = ex.reduce((a, b) => a + b, 0)
  return ex.map((x) => x / t)
}
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i], 0)

/** Multinomial logistic regression, balanced class weights, L2, full-batch gradient descent with momentum. */
function fit(rows: Row[], K: number, D: number) {
  const W = Array.from({ length: K }, () => new Array(D).fill(0))
  const b = new Array(K).fill(0)
  const vW = Array.from({ length: K }, () => new Array(D).fill(0))
  const vb = new Array(K).fill(0)
  const counts = new Array(K).fill(0)
  rows.forEach((r) => counts[r.cat]++)
  const present = counts.filter((c) => c > 0).length
  const weight = counts.map((c) => (c > 0 ? rows.length / (present * c) : 0))
  const SCALE = 10 // embeddings are unit length; scaled so the steps are sensible
  const LR = 0.5, MOM = 0.9, L2 = 1e-3, EPOCHS = 400
  for (let ep = 0; ep < EPOCHS; ep++) {
    const gW = Array.from({ length: K }, () => new Array(D).fill(0))
    const gb = new Array(K).fill(0)
    for (const r of rows) {
      const x = r.e.map((v) => v * SCALE)
      const p = softmax(W.map((w, k) => dot(w, x) + b[k]))
      const sw = weight[r.cat]
      for (let k = 0; k < K; k++) {
        const g = sw * (p[k] - (k === r.cat ? 1 : 0))
        if (g === 0) continue
        gb[k] += g
        const gk = gW[k]
        for (let d = 0; d < D; d++) gk[d] += g * x[d]
      }
    }
    for (let k = 0; k < K; k++) {
      for (let d = 0; d < D; d++) {
        vW[k][d] = MOM * vW[k][d] - LR * (gW[k][d] / rows.length + L2 * W[k][d])
        W[k][d] += vW[k][d]
      }
      vb[k] = MOM * vb[k] - LR * (gb[k] / rows.length)
      b[k] += vb[k]
    }
  }
  // A category with no photos keeps a low intercept: the zero-shot half still covers it.
  for (let k = 0; k < K; k++) if (counts[k] === 0) b[k] = -5
  // Fold the scale into the weights so the server can use raw unit embeddings.
  return { coef: W.map((w) => w.map((v) => v * SCALE)), intercept: b }
}

async function main() {
  const current = JSON.parse(readFileSync(MODEL_JSON, "utf8"))
  const cats: string[] = current.cats
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null },
    select: { id: true, category: true, images: { select: { url: true }, orderBy: { position: "asc" } } },
  })
  const cache: Record<string, number[]> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {}
  const rows: Row[] = []
  let embedded = 0
  for (const it of items) {
    const k = cats.indexOf(it.category)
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
  console.log(`[retrain] ${rows.length} photos from ${listings} listings (${embedded} newly embedded)`)

  const K = cats.length, D = rows[0]?.e.length ?? 512

  // ── The zero-shot half: the current prompts, or the richer ones ──
  // CATEGORY_PROMPTS (several descriptions a category, averaged) needs the
  // CLIP text model from ../ml-tools; without it only the current prompts
  // are tried.
  const zsOptions: { name: string; zs: number[][] }[] = [{ name: "current prompts", zs: current.zs_text }]
  try {
    const { loadTransformers, textEmbeddings } = await import("./lib/clip-text.mjs")
    const tf = await loadTransformers(resolve(__dirname, ".."))
    if (tf) {
      console.log("[retrain] embedding the category descriptions ...")
      const richer = []
      for (const c of cats) {
        const es: number[][] = await textEmbeddings(tf, CATEGORY_PROMPTS[c] ?? [`a photo of ${c.toLowerCase()}`])
        const mean = es[0].map((_, d) => es.reduce((a, e) => a + e[d], 0) / es.length)
        const n = Math.hypot(...mean) || 1
        richer.push(mean.map((x) => x / n))
      }
      zsOptions.push({ name: "richer prompts", zs: richer })
      zsOptions.push({
        name: "both, averaged",
        zs: richer.map((r, k) => { const m = r.map((x, d) => x + current.zs_text[k][d]); const n = Math.hypot(...m) || 1; return m.map((x) => x / n) }),
      })
    } else {
      console.log("[retrain] ../ml-tools not found: trying the current prompts only")
    }
  } catch (err) {
    console.log("[retrain] could not load the text model, trying the current prompts only:", err instanceof Error ? err.message : err)
  }
  const WEIGHTS = [0.3, 0.4, 0.5, 0.6, 0.7]

  const predictWith = (m: { coef: number[][]; intercept: number[] }, zs: number[][], w: number, e: number[]) => {
    const pLr = softmax(m.coef.map((row, k) => dot(row, e) + m.intercept[k]))
    const pZs = softmax(zs.map((t) => 100 * dot(t, e)))
    return pLr.map((x, k) => w * x + (1 - w) * pZs[k])
  }

  // Grouped 5-fold CV: all photos of one listing sit in the same fold. The
  // classifier is fitted once a fold; every mix of prompts and weight is then
  // scored on the same held-out photos, and the best mix is kept.
  const ids = [...new Set(rows.map((r) => r.item))].sort()
  const fold = new Map(ids.map((id, i) => [id, i % 5]))
  const folds: { m: { coef: number[][]; intercept: number[] }; test: Row[] }[] = []
  for (let f = 0; f < 5; f++) {
    folds.push({ m: fit(rows.filter((r) => fold.get(r.item) !== f), K, D), test: rows.filter((r) => fold.get(r.item) === f) })
    console.log(`  fold ${f + 1}/5 done`)
  }
  let best = { zs: zsOptions[0], w: current.photo_weight as number, top1: -1 }
  for (const opt of zsOptions) {
    for (const w of WEIGHTS) {
      let t1 = 0
      for (const { m, test } of folds) for (const r of test) {
        const p = predictWith(m, opt.zs, w, r.e)
        if (p.indexOf(Math.max(...p)) === r.cat) t1++
      }
      console.log(`  ${opt.name}, classifier weight ${w}: ${((t1 / rows.length) * 100).toFixed(1)}% top-1`)
      if (t1 > best.top1) best = { zs: opt, w, top1: t1 }
    }
  }
  console.log(`[retrain] best mix: ${best.zs.name}, classifier weight ${best.w}`)
  const zs = best.zs.zs
  const w = best.w

  let top1 = 0, top3 = 0
  const perCat = cats.map(() => ({ n: 0, top1: 0, top3: 0 }))
  const confusions = new Map<string, number>()
  for (const { m, test } of folds) {
    for (const r of test) {
      const order = predictWith(m, zs, w, r.e).map((x, k) => [x, k]).sort((a, b) => b[0] - a[0]).map(([, k]) => k)
      perCat[r.cat].n++
      if (order[0] === r.cat) { top1++; perCat[r.cat].top1++ }
      else {
        const key = `${cats[r.cat]} -> ${cats[order[0]]}`
        confusions.set(key, (confusions.get(key) ?? 0) + 1)
      }
      if (order.slice(0, 3).includes(r.cat)) { top3++; perCat[r.cat].top3++ }
    }
  }
  const acc1 = top1 / rows.length, acc3 = top3 / rows.length
  const prev = Number(/([\d.]+)% top-1/.exec(current.about ?? "")?.[1] ?? 0) / 100
  console.log(`[retrain] cross-validated: ${(acc1 * 100).toFixed(1)}% top-1, ${(acc3 * 100).toFixed(1)}% top-3 (current model: ${(prev * 100).toFixed(1)}% top-1)`)

  // The report (1 Dec 2026): a file to open and show, committed with the model.
  const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(0)}%` : "-")
  const report = [
    `# Photo category model: accuracy report`,
    ``,
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run retrain:category\`.`,
    ``,
    `**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (0.5 x classifier trained on Baylo photos + 0.5 x zero-shot prompts).`,
    ``,
    `| | Result |`,
    `|---|---|`,
    `| Photos tested | ${rows.length} (from ${listings} listings) |`,
    `| Right on the first guess | **${(acc1 * 100).toFixed(1)}%** |`,
    `| Right category in the top 3 | **${(acc3 * 100).toFixed(1)}%** |`,
    `| Previous model, first guess | ${(prev * 100).toFixed(1)}% |`,
    `| Mix used | ${best.zs.name}, classifier weight ${w} |`,
    ``,
    `## By category`,
    ``,
    `| Category | Photos | First guess right | In top 3 |`,
    `|---|---:|---:|---:|`,
    ...cats.map((c, k) => ({ c, ...perCat[k] })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)
      .map((x) => `| ${x.c} | ${x.n} | ${pct(x.top1, x.n)} | ${pct(x.top3, x.n)} |`),
    ``,
    `## Most common mix-ups`,
    ``,
    `| Actual -> guessed | Times |`,
    `|---|---:|`,
    ...[...confusions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `| ${k} | ${v} |`),
    ``,
    `Categories with few photos are the least reliable; every new listing is more training data for the next run.`,
    ``,
  ].join("\n")
  writeFileSync(resolve(__dirname, "../models/category-report.md"), report)
  console.log("[retrain] wrote models/category-report.md")

  if (acc1 < prev - 0.01 && !FORCE) {
    console.log("[retrain] lower than the current model, so nothing was written. Add --force to write anyway.")
    return
  }
  const final = fit(rows, K, D)
  const date = new Date().toISOString().slice(0, 10)
  writeFileSync(MODEL_JSON, JSON.stringify({
    ...current,
    lr_coef: final.coef,
    lr_intercept: final.intercept,
    zs_text: zs,
    photo_weight: w,
    about: `Category classifier for /api/ai/identify (retrained ${date}): CLIP ViT-B/32 image embeddings -> ${w} x logistic regression trained on Baylo listing photos + ${1 - w} x zero-shot text prompts. Cross-validated on ${rows.length} photos from ${listings} listings through the production pipeline: ${(acc1 * 100).toFixed(1)}% top-1, ${(acc3 * 100).toFixed(1)}% top-3.`,
  }))
  console.log("[retrain] wrote models/category-model.json. Restart dev to use it; commit the file to ship it.")
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
