// Shared by the photo-model training scripts (2 Dec 2026): multinomial
// logistic regression on unit-length CLIP embeddings, and its helpers.

/** `w` (10 Dec 2026): how much the row counts, 1 when absent; outside photos train at less than Baylo's own. */
export type Row = { item: string; cat: number; e: number[]; w?: number; /** the mirrored photo's embedding */ ef?: number[]; url?: string }

export function softmax(z: number[]): number[] {
  const m = Math.max(...z)
  const ex = z.map((x) => Math.exp(x - m))
  const t = ex.reduce((a, b) => a + b, 0)
  return ex.map((x) => x / t)
}
export const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i], 0)

/** Multinomial logistic regression, balanced class weights, L2, full-batch gradient descent with momentum. */
// `l2` (10 Dec 2026): the regularisation strength, tunable by retrain --tune.
export function fit(rows: Row[], K: number, D: number, opts: { l2?: number } = {}) {
  const W = Array.from({ length: K }, () => new Array(D).fill(0))
  const b = new Array(K).fill(0)
  const vW = Array.from({ length: K }, () => new Array(D).fill(0))
  const vb = new Array(K).fill(0)
  const counts = new Array(K).fill(0)
  // Weighted counts, so balancing sees a half-weight photo as half a photo.
  // With no `w` anywhere this is the plain count, as before.
  rows.forEach((r) => (counts[r.cat] += r.w ?? 1))
  const total = counts.reduce((a, b) => a + b, 0)
  const present = counts.filter((c) => c > 0).length
  const weight = counts.map((c) => (c > 0 ? total / (present * c) : 0))
  const SCALE = 10 // embeddings are unit length; scaled so the steps are sensible
  const LR = 0.5, MOM = 0.9, L2 = opts.l2 ?? 1e-3, EPOCHS = 400
  for (let ep = 0; ep < EPOCHS; ep++) {
    const gW = Array.from({ length: K }, () => new Array(D).fill(0))
    const gb = new Array(K).fill(0)
    for (const r of rows) {
      const x = r.e.map((v) => v * SCALE)
      const p = softmax(W.map((w, k) => dot(w, x) + b[k]))
      const sw = weight[r.cat] * (r.w ?? 1)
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
        vW[k][d] = MOM * vW[k][d] - LR * (gW[k][d] / total + L2 * W[k][d])
        W[k][d] += vW[k][d]
      }
      vb[k] = MOM * vb[k] - LR * (gb[k] / total)
      b[k] += vb[k]
    }
  }
  // A category with no photos keeps a low intercept: the zero-shot half still covers it.
  for (let k = 0; k < K; k++) if (counts[k] === 0) b[k] = -5
  // Fold the scale into the weights so the server can use raw unit embeddings.
  return { coef: W.map((w) => w.map((v) => v * SCALE)), intercept: b }
}

