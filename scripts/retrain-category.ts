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
//
// --external (10 Dec 2026): also train on the outside photos Claude labelled
// with scripts/label-external-photos.ts (ml-data/external-labels.json), at
// most --external-per-cat of them a category (default 200). They are added to
// the TRAINING side of every fold only; every score printed is still on
// Baylo's own listing photos. Each outside photo is tried at a weight of 0.5
// and 1 against Baylo's own (and none at all), and the best of those is kept,
// so outside photos that do not help are left out.
//
// Also since 10 Dec 2026:
//   - ml-data/label-review.csv, when present: the categories a person typed in
//     its `correct` column (scripts/review-category-labels.ts) replace the
//     listing's for training AND scoring. The report says how many.
//   - The score a LISTING gets is reported as well as the score per photo,
//     and two ways of reading a listing are tried: averaging its photos (up to
//     three, as the app sends) and reading each photo mirrored too. Whichever
//     scores best is written into the model for identify to use.
//   - --claude-fallback: also measures "ask Claude when the model is unsure"
//     (AI_IDENTIFY_CATEGORY_FALLBACK=on) on the same held-out listings, with
//     the same call identify makes, at several confidence lines. Needs
//     ANTHROPIC_API_KEY; answers are kept in ml-data/claude-categories.json.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"
import { embedPhoto, embedPhotoFlipped, meanProbs } from "../src/lib/item-classifier"
import { describeEnabled, describeListingPhoto, FALLBACK_BELOW, PROMPT_VERSION, UNCLEAR_BELOW } from "../src/lib/item-describe"
import { parseCsv, toCsv } from "./lib/csv"
import { CATEGORY_PROMPTS } from "./lib/category-prompts"

const MODEL_JSON = resolve(__dirname, "../models/category-model.json")
const CACHE = resolve(__dirname, "../ml-data/embeddings.json")
const FORCE = process.argv.includes("--force")
const EXTERNAL = process.argv.includes("--external")
const PER_CAT = Number(process.argv[process.argv.indexOf("--external-per-cat") + 1]) || 200
const EXTERNAL_LABELS = resolve(__dirname, "../ml-data/external-labels.json")
const LABEL_REVIEW = resolve(__dirname, "../ml-data/label-review.csv")
const CLAUDE_FALLBACK = process.argv.includes("--claude-fallback")
const TUNE = process.argv.includes("--tune")
// One file per version of identify's instructions to Claude: a change to
// them is measured with fresh answers, and older answers stay on disk.
const CLAUDE_ANSWERS = resolve(__dirname, `../ml-data/claude-categories-${PROMPT_VERSION}.json`)
const MISSES_CSV = resolve(__dirname, "../ml-data/misses.csv")
// 1 = whenever Claude is sure (identify calls Claude for every photo anyway,
// for the title and description, so a higher line costs nothing extra).
const FALLBACK_LINES = [0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 1]
// For photos Claude calls unclear (10 Dec 2026): 0 = never use Claude there.
const UNCLEAR_LINES = [0, 0.3, 0.4, 0.5, 0.6, 0.7]

import { dot, fit, softmax, type Row } from "./lib/logreg"

async function main() {
  const current = JSON.parse(readFileSync(MODEL_JSON, "utf8"))
  const cats: string[] = current.cats
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null },
    select: { id: true, title: true, category: true, images: { select: { url: true }, orderBy: { position: "asc" } } },
  })
  const cache: Record<string, number[]> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {}

  // Corrections a person typed after scripts/review-category-labels.ts:
  // a category, or SKIP to leave the listing out.
  const fixes = new Map<string, string>()
  if (existsSync(LABEL_REVIEW)) {
    for (const r of parseCsv(readFileSync(LABEL_REVIEW, "utf8"))) {
      const c = (r.correct ?? "").trim().toUpperCase()
      if (!r.item || !c) continue
      // SKIP: the photo shows no item to sell (a test listing, a selfie);
      // such a listing is left out of training and of the score.
      if (c !== "SKIP" && !cats.includes(c)) { console.log(`[retrain] label-review.csv: "${r.correct}" for ${r.item} is not a category, ignored`); continue }
      fixes.set(r.item, c)
    }
  }
  // Listings with a corrected label that made it into the data (have a photo).
  const fixedItems = new Set<string>()

  const rows: Row[] = []
  let embedded = 0
  for (const it of items) {
    const label = fixes.get(it.id) ?? it.category
    const k = cats.indexOf(label)
    if (k < 0) continue
    for (const img of it.images) {
      if (!/^https:\/\//.test(img.url)) continue
      let e = cache[img.url]
      let ef = cache[`flip:${img.url}`]
      if (!e || !ef) {
        try {
          const res = await fetch(img.url)
          if (!res.ok) continue
          const buf = Buffer.from(await res.arrayBuffer())
          const out = e ?? (await embedPhoto(buf))
          const outF = ef ?? (await embedPhotoFlipped(buf))
          if (!out || !outF) throw new Error("Model files missing: run npm run models")
          e = cache[img.url] = out
          ef = cache[`flip:${img.url}`] = outF
          if (++embedded % 20 === 0) console.log(`  embedded ${embedded} new photos ...`)
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Model files")) throw err
          continue
        }
      }
      rows.push({ item: it.id, cat: k, e, ef, url: img.url })
      if (label !== it.category) fixedItems.add(it.id)
    }
  }
  const fixed = fixedItems.size
  const skipped = items.filter((it) => fixes.get(it.id) === "SKIP").length
  if (fixes.size > 0) console.log(`[retrain] ${fixed} listing categories corrected${skipped ? `, ${skipped} left out (SKIP)` : ""} from ml-data/label-review.csv`)
  // ── Outside photos (--external): training only, never tested on ──
  const extRows: Row[] = []
  if (EXTERNAL) {
    if (!existsSync(EXTERNAL_LABELS)) throw new Error("No ml-data/external-labels.json: run scripts/label-external-photos.ts first")
    const labels: Record<string, { file: string; category: string | null }> = JSON.parse(readFileSync(EXTERNAL_LABELS, "utf8"))
    const perCat = new Map<number, number>()
    // Sorted by key (a hash), so the capped subset is the same every run.
    for (const [key, l] of Object.entries(labels).sort(([a], [b]) => a.localeCompare(b))) {
      const k = l.category ? cats.indexOf(l.category) : -1
      if (k < 0 || (perCat.get(k) ?? 0) >= PER_CAT || !existsSync(l.file)) continue
      let e = cache[`sha1:${key}`]
      if (!e) {
        const buf = readFileSync(l.file)
        if (createHash("sha1").update(buf).digest("hex") !== key) continue // the file changed since it was labelled
        const out = await embedPhoto(buf).catch(() => null)
        if (!out) continue
        e = cache[`sha1:${key}`] = out
        if (++embedded % 20 === 0) console.log(`  embedded ${embedded} new photos ...`)
      }
      perCat.set(k, (perCat.get(k) ?? 0) + 1)
      extRows.push({ item: `ext:${key}`, cat: k, e })
    }
    console.log(`[retrain] ${extRows.length} outside photos for training: ${cats.map((c, k) => `${c} ${perCat.get(k) ?? 0}`).join(", ")}`)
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
  type Fold = { m: { coef: number[][]; intercept: number[] }; test: Row[] }
  // One set of folds per training setup. Always: each outside-photo weight
  // (0 is Baylo's photos alone). With --tune (10 Dec 2026), also the
  // regularisation strength, and training on each photo's mirror image as a
  // second example ("mirror-trained"), which doubles the few photos a
  // category has. Every setup is scored on the same held-out listings.
  const EXT_WEIGHTS = extRows.length > 0 ? [0, 0.5, 1] : [0]
  const L2S = TUNE ? [1e-4, 1e-3, 1e-2, 3e-2] : [1e-3]
  const AUGS = TUNE ? [false, true] : [false]
  type Setup = { xw: number; l2: number; aug: boolean }
  const setups: Setup[] = EXT_WEIGHTS.flatMap((xw) => L2S.flatMap((l2) => AUGS.map((aug) => ({ xw, l2, aug }))))
  const setupName = (u: Setup) => [
    u.xw > 0 ? `outside photos at ${u.xw}` : extRows.length > 0 ? "no outside photos" : "",
    TUNE ? `L2 ${u.l2}` : "",
    u.aug ? "mirror-trained" : "",
  ].filter(Boolean).join(", ")
  const mirrored = (rs: Row[]) => rs.flatMap((r) => (r.ef ? [r, { ...r, e: r.ef }] : [r]))
  const foldsBy = new Map<Setup, Fold[]>()
  for (const u of setups) {
    const extra = u.xw > 0 ? extRows.map((r) => ({ ...r, w: u.xw })) : []
    const fs: Fold[] = []
    for (let f = 0; f < 5; f++) {
      const train = [...rows.filter((r) => fold.get(r.item) !== f), ...extra]
      fs.push({ m: fit(u.aug ? mirrored(train) : train, K, D, { l2: u.l2 }), test: rows.filter((r) => fold.get(r.item) === f) })
      console.log(`  ${setupName(u) ? `${setupName(u)}: ` : ""}fold ${f + 1}/5 done`)
    }
    foldsBy.set(u, fs)
  }
  let best = { zs: zsOptions[0], w: current.photo_weight as number, u: setups[0], top1: -1 }
  for (const u of setups) {
    for (const opt of zsOptions) {
      for (const w of WEIGHTS) {
        let t1 = 0
        for (const { m, test } of foldsBy.get(u)!) for (const r of test) {
          const p = predictWith(m, opt.zs, w, r.e)
          if (p.indexOf(Math.max(...p)) === r.cat) t1++
        }
        console.log(`  ${setupName(u) ? `${setupName(u)}, ` : ""}${opt.name}, classifier weight ${w}: ${((t1 / rows.length) * 100).toFixed(1)}% top-1`)
        if (t1 > best.top1) best = { zs: opt, w, u, top1: t1 }
      }
    }
  }
  console.log(`[retrain] best mix: ${best.zs.name}, classifier weight ${best.w}${setupName(best.u) ? `, ${setupName(best.u)}` : ""}`)
  const zs = best.zs.zs
  const w = best.w
  const folds = foldsBy.get(best.u)!
  const extUsed = best.u.xw > 0 ? extRows.length : 0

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

  // ── Per listing: what identify answers for a whole listing ──
  // Its photos in order; the first is the one the app sends first.
  const listingTests: { m: Fold["m"]; photos: Row[] }[] = []
  for (const { m, test } of folds) {
    const by = new Map<string, Row[]>()
    for (const r of test) by.set(r.item, [...(by.get(r.item) ?? []), r])
    for (const photos of by.values()) listingTests.push({ m, photos })
  }
  type Read = { multi: boolean; flip: boolean; name: string }
  const READS: Read[] = [
    { multi: false, flip: false, name: "first photo" },
    { multi: false, flip: true, name: "first photo and its mirror" },
    { multi: true, flip: false, name: "up to 3 photos, averaged" },
    { multi: true, flip: true, name: "up to 3 photos and their mirrors, averaged" },
  ]
  const readListing = (m: Fold["m"], photos: Row[], o: Read) => {
    const ps: number[][] = []
    for (const v of o.multi ? photos.slice(0, 3) : photos.slice(0, 1)) {
      ps.push(predictWith(m, zs, w, v.e))
      if (o.flip && v.ef) ps.push(predictWith(m, zs, w, v.ef))
    }
    return meanProbs(ps)
  }
  const scoreReads = READS.map((o) => {
    let t1 = 0, t3 = 0
    for (const { m, photos } of listingTests) {
      const order = readListing(m, photos, o).map((x, k) => [x, k]).sort((a, b) => b[0] - a[0]).map(([, k]) => k)
      if (order[0] === photos[0].cat) t1++
      if (order.slice(0, 3).includes(photos[0].cat)) t3++
    }
    console.log(`  per listing, ${o.name}: ${((t1 / listingTests.length) * 100).toFixed(1)}% top-1, ${((t3 / listingTests.length) * 100).toFixed(1)}% top-3`)
    return { o, t1, t3 }
  })
  // The simplest read wins a tie: it is the cheapest to run.
  const bestRead = scoreReads.reduce((a, b) => (b.t1 > a.t1 ? b : a))
  const L = listingTests.length
  const lacc1 = bestRead.t1 / L, lacc3 = bestRead.t3 / L
  console.log(`[retrain] per listing, ${bestRead.o.name}: ${(lacc1 * 100).toFixed(1)}% top-1, ${(lacc3 * 100).toFixed(1)}% top-3`)

  // ── With Claude as the backup when the model is unsure (--claude-fallback) ──
  let fallbackRows: string[] = []
  if (CLAUDE_FALLBACK) {
    if (!describeEnabled()) {
      console.log("[retrain] --claude-fallback needs ANTHROPIC_API_KEY (and AI_IDENTIFY_DESCRIBE not off); skipped")
    } else {
      const answers: Record<string, { category: string; clear: boolean; medicine?: boolean }> = existsSync(CLAUDE_ANSWERS) ? JSON.parse(readFileSync(CLAUDE_ANSWERS, "utf8")) : {}
      const read = listingTests.map(({ m, photos }) => {
        const p = readListing(m, photos, bestRead.o)
        const order = p.map((x, k) => [x, k]).sort((a, b) => b[0] - a[0])
        return { photos, conf: order[0][0], top: order[0][1], top3: order.slice(0, 3).map(([x, k]) => ({ category: cats[k], confidence: x })) }
      })
      const ask = read.filter((r) => r.photos[0].url && !answers[r.photos[0].url!])
      console.log(`[retrain] asking Claude about ${ask.length} listings ...`)
      // Each failure is printed with its reason, and tried up to three times;
      // a listing Claude never answers counts as the model's answer, so a
      // gap only ever understates the backup. Rerun to fill gaps: answers
      // already given are kept.
      let missed = 0
      for (const r of ask) {
        const url = r.photos[0].url!
        let why = ""
        for (let attempt = 1; attempt <= 3 && !answers[url]; attempt++) {
          try {
            const res = await fetch(url)
            if (!res.ok) { why = `photo download ${res.status}`; if (res.status === 404 || res.status === 410) break; continue }
            // The same call identify makes, with the same hint.
            const d = await describeListingPhoto(Buffer.from(await res.arrayBuffer()), { category: cats[r.top], top3: r.top3, brand: null })
            if (d) answers[url] = { category: d.claudeCategory, clear: d.clear, medicine: d.medicine }
            else why = "no answer from Claude (see the line above)"
          } catch (err) {
            why = `photo download failed: ${err instanceof Error ? err.message : "error"}`
          }
          if (!answers[url] && attempt < 3) await new Promise((ok) => setTimeout(ok, 1500 * attempt))
        }
        if (!answers[url]) { missed++; console.log(`  no Claude answer for ${r.photos[0].item}: ${why}`) }
      }
      writeFileSync(CLAUDE_ANSWERS, JSON.stringify(answers))
      const unsure = read.length
      console.log(`[retrain] Claude answered ${unsure - missed} of ${unsure} listings${missed ? ` (${missed} counted as the model's answer; rerun to retry them)` : ""}`)
      let bestRight = -1, bestLine = 0
      fallbackRows = FALLBACK_LINES.map((line) => {
        let right = 0, sent = 0
        for (const r of read) {
          const a = line >= 1 || r.conf < line ? answers[r.photos[0].url ?? ""] : undefined
          const guess = a && a.clear ? cats.indexOf(a.category) : r.top
          if (a && a.clear) sent++
          if (guess === r.photos[0].cat) right++
        }
        const name = line >= 1 ? "always (when Claude is sure)" : `under ${Math.round(line * 100)}%`
        console.log(`  with Claude ${name}: ${((right / L) * 100).toFixed(1)}% top-1 (${sent} of ${L} listings decided by Claude)`)
        if (right > bestRight) { bestRight = right; bestLine = line }
        return `| ${name[0].toUpperCase() + name.slice(1)}${line === FALLBACK_BELOW ? " (identify's default)" : ""} | **${((right / L) * 100).toFixed(1)}%** | ${sent} of ${L} (${((sent / L) * 100).toFixed(0)}%) |`
      })
      if (bestLine > 0) console.log(`[retrain] best: AI_IDENTIFY_FALLBACK_BELOW=${bestLine} -> ${((bestRight / L) * 100).toFixed(1)}% top-1 per listing`)
      // Unclear photos (10 Dec 2026): Claude's category even when it says the
      // photo is not one clear item, when the model is under the line. A tie
      // keeps the lower line (fewer changes).
      const pick = (r: (typeof read)[number], uLine: number) => {
        const a = bestLine >= 1 || r.conf < bestLine ? answers[r.photos[0].url ?? ""] : undefined
        if (a && a.clear) return { guess: cats.indexOf(a.category), by: "claude" }
        const u = answers[r.photos[0].url ?? ""]
        if (u && !u.clear && r.conf < uLine) return { guess: cats.indexOf(u.category), by: "claude (unclear photo)" }
        return { guess: r.top, by: "model" }
      }
      let bestUnclear = 0, bestURight = -1
      for (const uLine of UNCLEAR_LINES) {
        const right = read.filter((r) => pick(r, uLine).guess === r.photos[0].cat).length
        const sent = read.filter((r) => pick(r, uLine).by === "claude (unclear photo)").length
        console.log(`  unclear photos to Claude ${uLine === 0 ? "never" : `under ${Math.round(uLine * 100)}%`}: ${((right / L) * 100).toFixed(1)}% top-1 (${sent} unclear listings decided by Claude)`)
        if (right > bestURight) { bestURight = right; bestUnclear = uLine }
      }
      console.log(`[retrain] best: AI_IDENTIFY_UNCLEAR_BELOW=${bestUnclear} -> ${((bestURight / L) * 100).toFixed(1)}% top-1 per listing${bestUnclear === UNCLEAR_BELOW ? " (identify's default)" : ""}`)
      // Medicine (10 Dec 2026): identify lets Claude decide when it sees the
      // photo clearly, so a real listing Claude calls medicine would now be
      // BLOCKED. These are the false blocks to look at (none is the goal).
      const medTitles = new Map(items.map((it) => [it.id, it.title]))
      const claudeMed = read.filter((r) => { const a = answers[r.photos[0].url ?? ""]; return a?.clear && a.medicine })
      console.log(`[retrain] medicine: Claude would block ${claudeMed.length} of ${read.length} real listings${claudeMed.length ? ":" : " (none)"}`)
      for (const r of claudeMed) console.log(`  ${r.photos[0].item}  "${medTitles.get(r.photos[0].item) ?? ""}"  label ${cats[r.photos[0].cat]}  ${r.photos[0].url ?? ""}`)

      // The listings still wrong at the best line, to see why (10 Dec 2026):
      // a wrong label, a photo nobody can read, or a confusion between two
      // categories. Only the cached answers are used: no new Claude calls.
      const titles = new Map(items.map((it) => [it.id, it.title]))
      const misses: string[][] = []
      for (const r of read) {
        const { guess, by } = pick(r, bestUnclear)
        if (guess === r.photos[0].cat) continue
        const ans = answers[r.photos[0].url ?? ""]
        misses.push([r.photos[0].item, titles.get(r.photos[0].item) ?? "", r.photos[0].url ?? "", cats[r.photos[0].cat], cats[r.top], String(Math.round(r.conf * 100)), ans ? ans.category : "", ans ? (ans.clear ? "yes" : "no") : "", by])
      }
      writeFileSync(MISSES_CSV, toCsv(["item", "title", "photo", "label", "model", "model_pct", "claude", "claude_sure", "used"], misses))
      console.log(`[retrain] wrote ml-data/misses.csv: the ${misses.length} listings still wrong`)
    }
  }

  // The report (1 Dec 2026): a file to open and show, committed with the model.
  const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(0)}%` : "-")
  const report = [
    `# Photo category model: accuracy report`,
    ``,
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run retrain:category\`.`,
    ``,
    `**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (${w} x classifier + ${+(1 - w).toFixed(2)} x zero-shot prompts). Only Baylo listing photos are ever tested on.`,
    ``,
    `| | Result |`,
    `|---|---|`,
    `| Listings tested | ${L} (${rows.length} photos) |`,
    `| **Per listing**, right on the first guess | **${(lacc1 * 100).toFixed(1)}%** |`,
    `| **Per listing**, right category in the top 3 (the app offers these three) | **${(lacc3 * 100).toFixed(1)}%** |`,
    `| How a listing is read | ${bestRead.o.name} (best of: ${scoreReads.map((x) => `${x.o.name} ${((x.t1 / L) * 100).toFixed(1)}%`).join("; ")}) |`,
    `| Per photo, right on the first guess | ${(acc1 * 100).toFixed(1)}% |`,
    `| Per photo, right category in the top 3 | ${(acc3 * 100).toFixed(1)}% |`,
    ...(skipped > 0 ? [`| Listings left out (photo shows no item) | ${skipped} (marked SKIP in ml-data/label-review.csv) |`] : []),
    `| Labels corrected by a person | ${fixed > 0 ? `${fixed} listings (ml-data/label-review.csv: Claude flagged a disagreement, a person typed the right category)` : "none"} |`,
    `| Previous model, first guess | ${(prev * 100).toFixed(1)}% |`,
    `| Mix used | ${best.zs.name}, classifier weight ${w}${TUNE ? `, L2 ${best.u.l2}${best.u.aug ? ", trained on each photo and its mirror" : ""}` : ""} |`,
    `| Outside photos in training | ${extUsed > 0 ? `${extUsed}, labelled by Claude Haiku 5.5, weight ${best.u.xw} (never in the test)` : extRows.length > 0 ? `${extRows.length} tried, left out: they did not help` : "none"} |`,
    ``,
    ...(fallbackRows.length > 0
      ? [
          `## With Claude as a backup (AI_IDENTIFY_CATEGORY_FALLBACK=on)`,
          ``,
          `The model answers; when its first guess is under the line, Claude Haiku 5.5 picks the category from the photo instead. Same held-out listings, same call identify makes.`,
          ``,
          `| Claude decides when the model is | Per listing, first guess right | Listings Claude decided |`,
          `|---|---:|---:|`,
          `| Never (the model alone) | ${(lacc1 * 100).toFixed(1)}% | 0 |`,
          ...fallbackRows,
          ``,
        ]
      : []),
    `## By category (per photo)`,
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
  const finalRows = [...rows, ...(best.u.xw > 0 ? extRows.map((r) => ({ ...r, w: best.u.xw })) : [])]
  const final = fit(best.u.aug ? mirrored(finalRows) : finalRows, K, D, { l2: best.u.l2 })
  const date = new Date().toISOString().slice(0, 10)
  writeFileSync(MODEL_JSON, JSON.stringify({
    ...current,
    lr_coef: final.coef,
    lr_intercept: final.intercept,
    zs_text: zs,
    photo_weight: w,
    average_photos: bestRead.o.multi,
    flip_average: bestRead.o.flip,
    about: `Category classifier for /api/ai/identify (retrained ${date}): CLIP ViT-B/32 image embeddings -> ${w} x logistic regression trained on Baylo listing photos${extUsed > 0 ? ` (plus ${extUsed} outside product photos labelled by Claude, weight ${best.u.xw})` : ""} + ${+(1 - w).toFixed(2)} x zero-shot text prompts. Cross-validated on ${rows.length} photos from ${listings} listings through the production pipeline: ${(acc1 * 100).toFixed(1)}% top-1, ${(acc3 * 100).toFixed(1)}% top-3 per photo; per listing (${bestRead.o.name}) ${(lacc1 * 100).toFixed(1)}% top-1, ${(lacc3 * 100).toFixed(1)}% top-3.`,
  }))
  console.log("[retrain] wrote models/category-model.json. Restart dev to use it; commit the file to ship it.")
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
