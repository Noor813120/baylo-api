/**
 * What is in a listing photo: its CATEGORY, with confidence, and a plain item
 * name to start from (29 Nov 2026). Server-only. Replaces the paid vision call
 * behind /api/ai/identify; the panel asked for categorisation done by the
 * system.
 *
 * ── THE MODEL ───────────────────────────────────────────────────────────────
 *
 * CLIP ViT-B/32 (OpenAI, open-source) turns the photo into 512 numbers in the
 * same space as text. Two readings of those numbers are averaged:
 *   - a logistic-regression classifier TRAINED ON BAYLO'S OWN LISTING PHOTOS
 *     (19 categories), and
 *   - zero-shot matching against a sentence per category ("a photo of a bag,
 *     backpack or luggage"), which carries it for things the listings have
 *     few examples of.
 * Cross-validated on 218 listing photos, through this exact pipeline (quantised
 * model, sharp, onnxruntime-web): the first guess is right 69.7% of the time
 * and the right category is in the top three 84.9% of the time. So the app
 * shows the top three with their confidence and the person confirms or picks.
 *
 * The NAME is the closest of about 160 generic item names ("electric fan",
 * "backpack"); it shares a word with the real title about half the time, so
 * it is a starting point the person edits, never a claim.
 *
 * Weights: models/category-model.json (in git, 2 MB). Vision model:
 * models/clip-vision-q.onnx (downloaded at build, checksum-verified by
 * scripts/fetch-models.mjs). Retrain with the ml/ notebook as listings grow.
 */

import path from "node:path"
import { existsSync, readFileSync } from "node:fs"
import sharp from "sharp"
import { decide, listingProbs, meanUnit, usesTiles, type ConditionGuess, type ConditionWeights, type PhotoView } from "@/lib/condition-model"

const MODEL = path.join(process.cwd(), "models", "clip-vision-q.onnx")
const WEIGHTS = path.join(process.cwd(), "models", "category-model.json")
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

interface Weights {
  cats: string[]
  photo_weight: number
  lr_coef: number[][]
  lr_intercept: number[]
  zs_text: number[][]
  names: string[]
  name_cats: string[]
  name_text: number[][]
  /**
   * Written by scripts/retrain-category.ts when cross-validation showed it
   * helps (10 Dec 2026). average_photos: the category is averaged over the
   * listing's photos sent (up to three). flip_average: each photo is also read
   * mirrored and the two averaged. Absent means off, as before.
   */
  average_photos?: boolean
  flip_average?: boolean
}

type Ort = typeof import("onnxruntime-web")
type Session = import("onnxruntime-web").InferenceSession
/** The medicine check (1 Dec 2026), written by scripts/train-medicine.mjs. Optional: absent means no photo check. */
const MEDICINE = path.join(process.cwd(), "models", "medicine-model.json")
interface MedicineWeights {
  med_text: number[][]
  neg_text: number[][]
  threshold: number
  /** 3 Dec 2026: a confident FOOD photo needs `extra` more to be blocked. Absent in older files. */
  food_guard?: { min_food: number; extra: number }
}

/** The condition suggestion (2 Dec 2026), written by scripts/train-condition.ts. Optional: absent means no condition guess. Maths in @/lib/condition-model. */
const CONDITION = path.join(process.cwd(), "models", "condition-model.json")

/**
 * Specific item names and brands (2 Dec 2026), written by scripts/train-detail.mjs
 * from ml/detail-vocab.json. Optional: absent means the 160 generic names only.
 */
const DETAIL = path.join(process.cwd(), "models", "detail-model.json")
interface DetailWeights {
  item_names: string[]
  item_cats: string[]
  item_text: number[][]
  products: { brand: string; title: string; cat: string }[]
  product_text: number[][]
  /** How far the best product must beat the best plain name, and the best other brand. */
  brand_rule: { margin: number; gap: number }
}

let loaded: Promise<{ ort: Ort; s: Session; w: Weights; med: MedicineWeights | null; cond: ConditionWeights | null; detail: DetailWeights | null } | null> | null = null

function load() {
  if (!loaded) {
    loaded = (async () => {
      if (!existsSync(MODEL) || !existsSync(WEIGHTS)) {
        console.warn("[classifier] model files missing (run npm run models); photo identification is unavailable")
        return null
      }
      const ort = (await import("onnxruntime-web")) as Ort
      ort.env.wasm.numThreads = 1
      const s = await ort.InferenceSession.create(MODEL, { executionProviders: ["wasm"] })
      const w = JSON.parse(readFileSync(WEIGHTS, "utf8")) as Weights
      const med = existsSync(MEDICINE) ? (JSON.parse(readFileSync(MEDICINE, "utf8")) as MedicineWeights) : null
      const cond = existsSync(CONDITION) ? (JSON.parse(readFileSync(CONDITION, "utf8")) as ConditionWeights) : null
      const detail = existsSync(DETAIL) ? (JSON.parse(readFileSync(DETAIL, "utf8")) as DetailWeights) : null
      return { ort, s, w, med, cond, detail }
    })().catch((err) => {
      console.error("[classifier] could not load:", err)
      loaded = null
      return null
    })
  }
  return loaded
}

/** CLIP's preprocessing: short side to 224 (bicubic), centre crop 224, CLIP mean/std. Two passes: sharp applies one resize per pipeline. */
async function pixels(image: Buffer): Promise<Float32Array> {
  const scaled = await sharp(image).rotate().removeAlpha().resize(224, 224, { fit: "outside", kernel: "cubic" }).toBuffer({ resolveWithObject: true })
  const { width, height } = scaled.info
  const { data } = await sharp(scaled.data)
    .extract({ left: Math.floor((width - 224) / 2), top: Math.floor((height - 224) / 2), width: 224, height: 224 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const out = new Float32Array(3 * 224 * 224)
  for (let i = 0; i < 224 * 224; i++) {
    for (let c = 0; c < 3; c++) out[c * 224 * 224 + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c]
  }
  return out
}

type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>

/** The photo's unit-length CLIP embedding. */
async function embed(m: Loaded, image: Buffer): Promise<number[]> {
  const out = await m.s.run({ [m.s.inputNames[0]]: new m.ort.Tensor("float32", await pixels(image), [1, 3, 224, 224]) })
  const raw = Array.from(out[m.s.outputNames[0]].data as Float32Array)
  const norm = Math.hypot(...raw) || 1
  return raw.map((x) => x / norm)
}

/** For scripts/retrain-category.ts: the embedding alone; null without the model. */
export async function embedPhoto(image: Buffer): Promise<number[] | null> {
  const m = await load()
  return m ? embed(m, image) : null
}

const TILE = 224
/**
 * Four close-ups (3 Dec 2026): the photo's short side to 448, the centre
 * 448 x 448, cut into a 2 x 2 grid of 224 px tiles, each embedded like a
 * photo. They see wear at twice the detail of the whole-photo thumbnail.
 * Returned as their unit-length mean. One batched run of the model.
 */
async function embedTiles(m: Loaded, image: Buffer): Promise<number[]> {
  const S = 2 * TILE
  const scaled = await sharp(image).rotate().removeAlpha().resize(S, S, { fit: "outside", kernel: "cubic" }).toBuffer({ resolveWithObject: true })
  const { width, height } = scaled.info
  const left = Math.floor((width - S) / 2)
  const top = Math.floor((height - S) / 2)
  const batch = new Float32Array(4 * 3 * TILE * TILE)
  let t = 0
  for (const [dx, dy] of [[0, 0], [TILE, 0], [0, TILE], [TILE, TILE]]) {
    const { data } = await sharp(scaled.data).extract({ left: left + dx, top: top + dy, width: TILE, height: TILE }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const base = t * 3 * TILE * TILE
    for (let i = 0; i < TILE * TILE; i++) {
      for (let c = 0; c < 3; c++) batch[base + c * TILE * TILE + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c]
    }
    t++
  }
  const out = await m.s.run({ [m.s.inputNames[0]]: new m.ort.Tensor("float32", batch, [4, 3, TILE, TILE]) })
  const raw = out[m.s.outputNames[0]].data as Float32Array
  const d = raw.length / 4
  const tiles = [0, 1, 2, 3].map((i) => {
    const v = Array.from(raw.slice(i * d, (i + 1) * d))
    const n = Math.hypot(...v) || 1
    return v.map((x) => x / n)
  })
  return meanUnit(tiles)
}

/** For scripts/train-condition.ts: the photo and the mean of its close-ups; null without the model. */
export async function embedPhotoView(image: Buffer): Promise<PhotoView | null> {
  const m = await load()
  if (!m) return null
  return { global: await embed(m, image), tiles: await embedTiles(m, image) }
}

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i], 0)
function softmax(z: number[]): number[] {
  const m = Math.max(...z)
  const e = z.map((x) => Math.exp(x - m))
  const t = e.reduce((a, b) => a + b, 0)
  return e.map((x) => x / t)
}

export interface Classification {
  category: string
  /** 0..1 */
  confidence: number
  /** Best three, highest first. */
  top3: { category: string; confidence: number }[]
  /**
   * The item name to start the title from: "Insulated tumbler with handle", or
   * with a brand when one is recognised, "Stanley Quencher tumbler".
   */
  name: string
  /** The brand, only when the photo matches it clearly (see detail-report.md). */
  brand: string | null
  /** 0..1 that the photo is medicine, and whether that blocks it. Null without the medicine model. */
  medicine: { score: number; blocked: boolean } | null
  /**
   * The suggested condition (NEW … POOR), its 0..1 confidence, and whether it
   * clears the model's confidence line. Averaged over every photo given.
   * Null without the condition model.
   */
  condition: ConditionGuess | null
}

/**
 * The photo's category and a starting name; null when the model is unavailable.
 * `morePhotos` (3 Dec 2026): the listing's other photos. They are used only
 * for the condition, which is averaged over all of them; the category, name,
 * brand and medicine check read the first photo, as before.
 */
/** The category probabilities for one embedding: classifier and zero-shot, mixed. Shared with scripts/retrain-category.ts. */
export function categoryProbs(w: Pick<Weights, "lr_coef" | "lr_intercept" | "zs_text" | "photo_weight">, e: readonly number[]): number[] {
  const pLr = softmax(w.lr_coef.map((row, k) => dot(row, e) + w.lr_intercept[k]))
  const pZs = softmax(w.zs_text.map((t) => 100 * dot(t, e)))
  return pLr.map((x, k) => w.photo_weight * x + (1 - w.photo_weight) * pZs[k])
}

/** The mean of several probability vectors. */
export function meanProbs(ps: readonly number[][]): number[] {
  return ps[0].map((_, k) => ps.reduce((a, p) => a + p[k], 0) / ps.length)
}

/** The photo mirrored left to right, embedded like a photo. */
async function embedFlipped(m: Loaded, image: Buffer): Promise<number[]> {
  return embed(m, await sharp(image).rotate().flop().toBuffer())
}

/** For scripts/retrain-category.ts: the mirrored photo's embedding; null without the model. */
export async function embedPhotoFlipped(image: Buffer): Promise<number[] | null> {
  const m = await load()
  return m ? embedFlipped(m, image) : null
}

export async function classifyPhoto(image: Buffer, morePhotos: Buffer[] = []): Promise<Classification | null> {
  const m = await load()
  if (!m) return null
  const e = await embed(m, image)

  // The other photos' embeddings, once: the category average and the
  // condition both read them. One that will not decode is skipped.
  const moreE: { buf: Buffer; e: number[] }[] = []
  if (m.w.average_photos || m.cond) {
    for (const more of morePhotos) {
      try { moreE.push({ buf: more, e: await embed(m, more) }) } catch { /* costs the guess nothing */ }
    }
  }
  // The category: from the first photo, or (when the retrain measured that it
  // helps) averaged over the photos sent and/or each photo and its mirror.
  // The name, brand and medicine check still read the first photo.
  const views: { buf: Buffer; e: number[] }[] = [{ buf: image, e }, ...(m.w.average_photos ? moreE.slice(0, 2) : [])]
  const ps: number[][] = []
  for (const v of views) {
    ps.push(categoryProbs(m.w, v.e))
    if (m.w.flip_average) {
      try { ps.push(categoryProbs(m.w, await embedFlipped(m, v.buf))) } catch { /* the photo alone */ }
    }
  }
  const p = meanProbs(ps)
  const order = p.map((x, k) => [x, k] as const).sort((a, b) => b[0] - a[0])
  const top3 = order.slice(0, 3).map(([x, k]) => ({ category: m.w.cats[k], confidence: Math.round(x * 100) / 100 }))

  // The name and the category have to agree (1 Dec 2026): they used to be
  // picked separately, so a bag photo could come back "Handbag" in FOOD and be
  // marked perishable. Each name is scored by how well it matches the photo
  // PLUS how likely its category is, and the best pair wins: a clear name
  // match can lift its category from second or third place, but never from
  // nowhere (outside the top three it is not considered).
  //
  // 2 Dec 2026: the candidates are the 160 generic names PLUS about 500
  // specific ones from the detail vocabulary ("insulated tumbler with handle",
  // "mechanical keyboard"), scored the same way, so the more exact name wins
  // when the photo supports it.
  const inTop3 = new Set(order.slice(0, 3).map(([, k]) => m.w.cats[k]))
  const logP = (cat: string) => Math.log(p[m.w.cats.indexOf(cat)] + 1e-6)
  const names = m.detail ? [...m.w.names, ...m.detail.item_names] : m.w.names
  const nameCats = m.detail ? [...m.w.name_cats, ...m.detail.item_cats] : m.w.name_cats
  const nameText = m.detail ? [...m.w.name_text, ...m.detail.item_text] : m.w.name_text
  let bestName = -1
  let bestScore = -Infinity
  nameText.forEach((t, j) => {
    const cat = nameCats[j]
    if (!inTop3.has(cat)) return
    const score = 100 * dot(t, e) + logP(cat)
    if (score > bestScore) { bestScore = score; bestName = j }
  })
  if (bestName < 0) bestName = 0
  let category = inTop3.has(nameCats[bestName]) ? nameCats[bestName] : top3[0].category
  let n = names[bestName]

  // The brand (2 Dec 2026). Each branded product ("Stanley Quencher tumbler")
  // is scored like a name. It is used only when it beats the best plain name
  // by `margin` AND the best product of any OTHER brand by `gap`: a photo that
  // looks like "a tumbler" but not like any one brand's tumbler keeps the plain
  // name. Measured on 247 photos: 45% of known brands are named, and a brand
  // is put on 1% of photos that have none. A wrong guess is one tap
  // to fix in the title, so precision is what the thresholds protect.
  let brand: string | null = null
  if (m.detail) {
    const d = m.detail
    let best = -1
    const scores = d.product_text.map((t, j) => (inTop3.has(d.products[j].cat) ? 100 * dot(t, e) + logP(d.products[j].cat) : -Infinity))
    scores.forEach((x, j) => { if (best < 0 || x > scores[best]) best = j })
    if (best >= 0 && Number.isFinite(scores[best])) {
      const top = d.products[best]
      const otherBrand = Math.max(...scores.filter((_, j) => d.products[j].brand !== top.brand))
      if (scores[best] - bestScore >= d.brand_rule.margin && scores[best] - otherBrand >= d.brand_rule.gap) {
        brand = top.brand
        n = top.title
        category = top.cat
      }
    }
  }
  const confidence = Math.round(p[m.w.cats.indexOf(category)] * 100) / 100
  let medicine: Classification["medicine"] = null
  if (m.med) {
    // Medicine prompts against allowed look-alikes; the medicine share of the softmax.
    const z = softmax([...m.med.med_text, ...m.med.neg_text].map((t) => 100 * dot(t, e)))
    const score = z.slice(0, m.med.med_text.length).reduce((a, b) => a + b, 0)
    // A pack of seaweed snacks scored just over the line while the category
    // model was 81% sure it was food (3 Dec 2026). A confident food photo
    // has to clear a higher line; real medicine read as food still scores far
    // above it.
    const g = m.med.food_guard
    const line = m.med.threshold + (g && p[m.w.cats.indexOf("FOOD")] >= g.min_food ? g.extra : 0)
    medicine = { score: Math.round(score * 100) / 100, blocked: score >= line }
  }
  let condition: Classification["condition"] = null
  if (m.cond) {
    // A classifier trained on listings and the owners' chosen condition, mixed
    // with zero-shot descriptions; see @/lib/condition-model. With a model
    // trained on close-ups, each photo also costs one batched run for its
    // four tiles (about 0.2 s more per photo on the server).
    const c = m.cond
    const tiles = usesTiles(c)
    const condViews: PhotoView[] = [{ global: e, tiles: tiles ? await embedTiles(m, image) : null }]
    for (const more of moreE) {
      try {
        condViews.push({ global: more.e, tiles: tiles ? await embedTiles(m, more.buf) : null })
      } catch {
        // A second photo that will not decode costs the guess nothing.
      }
    }
    condition = decide(c, listingProbs(c, condViews))
  }
  // A brand keeps its own spelling ("bibigo", "iPhone"); a plain name gets a capital.
  const name = brand || /^[a-z][A-Z]/.test(n) ? n : n.charAt(0).toUpperCase() + n.slice(1)
  return { category, confidence, top3, name, brand, medicine, condition }
}
