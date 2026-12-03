/**
 * The condition suggestion's maths (3 Dec 2026), shared by the server
 * (@/lib/item-classifier) and the training script (scripts/train-condition.ts)
 * so the numbers in the report are the numbers the app gets. Pure, no I/O.
 *
 * ── WHAT CHANGED ON 3 DEC ───────────────────────────────────────────────────
 *
 * The first version looked at one 224 px thumbnail of one photo. Wear lives
 * in the details (a scuff, a frayed strap), and at that size it is mostly
 * gone: the guess was right 61-62% of the time when always answering "Good"
 * scored 59%. Three changes, each switchable in the model file so a file
 * written by the Colab notebook or before this change still works:
 *
 *   tiles        Each photo is also cut into four close-ups (a 2x2 grid of a
 *                448 px centre crop), and the classifier reads the whole photo
 *                AND the average of the close-ups (1024 numbers, not 512).
 *   all photos   The guess is averaged over every photo sent, not just the
 *                first, the way a person looks at all of them.
 *   confidence   Below `min_confidence` the guess is not used: the field
 *                starts at Good and the app asks the person to check it.
 *                Training picks the line so the guesses that ARE used are
 *                right at least 75% of the time.
 */

export interface ConditionWeights {
  conds: string[]
  /** Share of the trained classifier against the zero-shot descriptions. */
  photo_weight: number
  zs_text: number[][]
  lr_coef: number[][] | null
  lr_intercept: number[] | null
  /** "global+tiles": the classifier reads [photo, mean of close-ups]. Absent: the photo only. */
  features?: "global" | "global+tiles"
  /** Below this the guess is not shown as an answer. Absent: always shown (the old behaviour). */
  min_confidence?: number | null
}

/** One photo as the condition model sees it: the whole photo, and the mean of its four close-ups (null when not computed). */
export interface PhotoView { global: number[]; tiles: number[] | null }

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i], 0)
export function softmax(z: number[]): number[] {
  const m = Math.max(...z)
  const e = z.map((x) => Math.exp(x - m))
  const t = e.reduce((a, b) => a + b, 0)
  return e.map((x) => x / t)
}

/** The unit-length mean of the close-ups' embeddings. */
export function meanUnit(vs: number[][]): number[] {
  const mean = vs[0].map((_, d) => vs.reduce((a, v) => a + v[d], 0) / vs.length)
  const n = Math.hypot(...mean) || 1
  return mean.map((x) => x / n)
}

export const usesTiles = (c: Pick<ConditionWeights, "features">) => c.features === "global+tiles"

/** What the classifier reads for one photo. */
export function classifierInput(c: Pick<ConditionWeights, "features">, v: PhotoView): number[] {
  if (!usesTiles(c)) return v.global
  // Without close-ups (should not happen once the file asks for them) the
  // photo stands in for them, which is the closest neutral input.
  return [...v.global, ...(v.tiles ?? v.global)]
}

/** Probabilities over `conds` for one photo. */
export function photoProbs(c: ConditionWeights, v: PhotoView): number[] {
  const pZs = softmax(c.zs_text.map((t) => 100 * dot(t, v.global)))
  if (!c.lr_coef || !c.lr_intercept || c.photo_weight <= 0) return pZs
  const x = classifierInput(c, v)
  const pLr = softmax(c.lr_coef.map((row, k) => dot(row, x) + c.lr_intercept![k]))
  return pLr.map((p, k) => c.photo_weight * p + (1 - c.photo_weight) * pZs[k])
}

/** Probabilities over `conds` for a listing: the mean over its photos. */
export function listingProbs(c: ConditionWeights, views: PhotoView[]): number[] {
  const all = views.map((v) => photoProbs(c, v))
  return all[0].map((_, k) => all.reduce((a, p) => a + p[k], 0) / all.length)
}

export interface ConditionGuess {
  value: string
  /** 0..1 */
  confidence: number
  /** False when the confidence is under the model's line: show it as "check this", not as an answer. */
  sure: boolean
}

export function decide(c: ConditionWeights, probs: number[]): ConditionGuess {
  const k = probs.indexOf(Math.max(...probs))
  const confidence = Math.round(probs[k] * 100) / 100
  const line = c.min_confidence
  return { value: c.conds[k], confidence, sure: line == null ? true : probs[k] >= line }
}
