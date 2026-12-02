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
}

type Ort = typeof import("onnxruntime-web")
type Session = import("onnxruntime-web").InferenceSession
/** The medicine check (1 Dec 2026), written by scripts/train-medicine.mjs. Optional: absent means no photo check. */
const MEDICINE = path.join(process.cwd(), "models", "medicine-model.json")
interface MedicineWeights { med_text: number[][]; neg_text: number[][]; threshold: number }

/** The condition suggestion (2 Dec 2026), written by scripts/train-condition.ts. Optional: absent means no condition guess. */
const CONDITION = path.join(process.cwd(), "models", "condition-model.json")
interface ConditionWeights { conds: string[]; photo_weight: number; zs_text: number[][]; lr_coef: number[][] | null; lr_intercept: number[] | null }

let loaded: Promise<{ ort: Ort; s: Session; w: Weights; med: MedicineWeights | null; cond: ConditionWeights | null } | null> | null = null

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
      return { ort, s, w, med, cond }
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
  /** A generic item name to start the title from, e.g. "Electric fan". */
  name: string
  /** 0..1 that the photo is medicine, and whether that blocks it. Null without the medicine model. */
  medicine: { score: number; blocked: boolean } | null
  /** The suggested condition (NEW … POOR) and 0..1 confidence. Null without the condition model. */
  condition: { value: string; confidence: number } | null
}

/** The photo's category and a starting name; null when the model is unavailable. */
export async function classifyPhoto(image: Buffer): Promise<Classification | null> {
  const m = await load()
  if (!m) return null
  const e = await embed(m, image)

  const pLr = softmax(m.w.lr_coef.map((row, k) => dot(row, e) + m.w.lr_intercept[k]))
  const pZs = softmax(m.w.zs_text.map((t) => 100 * dot(t, e)))
  const p = pLr.map((x, k) => m.w.photo_weight * x + (1 - m.w.photo_weight) * pZs[k])
  const order = p.map((x, k) => [x, k] as const).sort((a, b) => b[0] - a[0])
  const top3 = order.slice(0, 3).map(([x, k]) => ({ category: m.w.cats[k], confidence: Math.round(x * 100) / 100 }))

  // The name and the category have to agree (1 Dec 2026): they used to be
  // picked separately, so a bag photo could come back "Handbag" in FOOD and be
  // marked perishable. Each name is scored by how well it matches the photo
  // PLUS how likely its category is, and the best pair wins: a clear name
  // match can lift its category from second or third place, but never from
  // nowhere (outside the top three it is not considered).
  const inTop3 = new Set(order.slice(0, 3).map(([, k]) => m.w.cats[k]))
  let bestName = -1
  let bestScore = -Infinity
  m.w.name_text.forEach((t, j) => {
    const cat = m.w.name_cats[j]
    if (!inTop3.has(cat)) return
    const score = 100 * dot(t, e) + Math.log(p[m.w.cats.indexOf(cat)] + 1e-6)
    if (score > bestScore) { bestScore = score; bestName = j }
  })
  if (bestName < 0) bestName = 0
  const category = inTop3.has(m.w.name_cats[bestName]) ? m.w.name_cats[bestName] : top3[0].category
  const confidence = Math.round(p[m.w.cats.indexOf(category)] * 100) / 100
  const n = m.w.names[bestName]
  let medicine: Classification["medicine"] = null
  if (m.med) {
    // Medicine prompts against allowed look-alikes; the medicine share of the softmax.
    const z = softmax([...m.med.med_text, ...m.med.neg_text].map((t) => 100 * dot(t, e)))
    const score = z.slice(0, m.med.med_text.length).reduce((a, b) => a + b, 0)
    medicine = { score: Math.round(score * 100) / 100, blocked: score >= m.med.threshold }
  }
  let condition: Classification["condition"] = null
  if (m.cond) {
    // Same mix as the category: a classifier trained on listings and the
    // owners' chosen condition, and zero-shot descriptions of each condition.
    const c = m.cond
    const pZs = softmax(c.zs_text.map((t) => 100 * dot(t, e)))
    const pC = c.lr_coef && c.lr_intercept && c.photo_weight > 0
      ? softmax(c.lr_coef.map((row, k) => dot(row, e) + c.lr_intercept![k])).map((x, k) => c.photo_weight * x + (1 - c.photo_weight) * pZs[k])
      : pZs
    const k = pC.indexOf(Math.max(...pC))
    condition = { value: c.conds[k], confidence: Math.round(pC[k] * 100) / 100 }
  }
  return { category, confidence, top3, name: n.charAt(0).toUpperCase() + n.slice(1), medicine, condition }
}
