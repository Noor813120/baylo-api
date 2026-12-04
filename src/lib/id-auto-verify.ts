/**
 * Runs the automatic ID check on one submitted photo (29 Nov 2026).
 *
 * Joins @/lib/id-ocr (reads the photo) and @/lib/id-auto-check (decides).
 * Never throws: an engine failure or a slow read comes back as `ok: false`,
 * and the route sends that submission to an admin rather than guessing.
 *
 * On by default. ID_AUTO_CHECK=0 turns it off, which puts every submission
 * back in the admin queue as before (the switch-off if the check misbehaves).
 */

import { MIN_SHARPNESS, autoCheckId, type AutoCheckResult, type IdTypeDb } from "@/lib/id-auto-check"
import { measureSharpness, readIdText, resetOcrWorker } from "@/lib/id-ocr"

/** The whole read must finish in this long; Vercel's function limit is set above it. */
const TIME_LIMIT_MS = 30_000
/** The glare re-read runs only if the first read finished inside this. */
const SECOND_READ_BEFORE_MS = 14_000

export function autoCheckEnabled(): boolean {
  return process.env.ID_AUTO_CHECK !== "0"
}

export async function runIdAutoCheck(
  image: Buffer,
  ctx: { selectedType: IdTypeDb; typedNumber: string; accountName: string; accountDob: Date | null; today?: Date },
): Promise<{ ok: true; result: AutoCheckResult; ms: number } | { ok: false; error: string }> {
  const t0 = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`ID check took longer than ${TIME_LIMIT_MS} ms`)), TIME_LIMIT_MS)
    })
    const decide = (text: string, ocrConfidence: number, sharpness: number) =>
      autoCheckId({
        text,
        ocrConfidence,
        sharpness,
        selectedType: ctx.selectedType,
        typedNumber: ctx.typedNumber,
        accountName: ctx.accountName,
        accountDob: ctx.accountDob,
        today: ctx.today,
      })
    const work = async () => {
      const [sharpness, ocr] = await Promise.all([measureSharpness(image), readIdText(image)])
      let result = decide(ocr.text, ocr.confidence, sharpness)
      // Not settled on the first read: read the photo again with glare
      // correction, and decide on both readings together (4 Dec 2026). Real
      // photos of laminated cards and passports failed where clean digital
      // copies passed. Skipped for a photo too blurry to help, and when the
      // first read already used most of the time.
      if (result.decision !== "APPROVED" && sharpness >= MIN_SHARPNESS && Date.now() - t0 < SECOND_READ_BEFORE_MS) {
        const again = await readIdText(image, "glare")
        result = decide(`${ocr.text}\n${again.text}`, Math.max(ocr.confidence, again.confidence), sharpness)
      }
      return result
    }
    const result = await Promise.race([work(), timeout])
    return { ok: true, result, ms: Date.now() - t0 }
  } catch (err) {
    const error = err instanceof Error ? err.message : "unknown error"
    console.error("[id-auto-check] failed; the submission goes to an admin:", error)
    resetOcrWorker()
    return { ok: false, error }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
