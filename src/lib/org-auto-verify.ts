/**
 * Runs the automatic shop check on one certificate photo (11 Dec 2026).
 *
 * The shop-side twin of @/lib/id-auto-verify: @/lib/id-ocr reads the photo,
 * @/lib/org-auto-check decides. The photo stays in memory and is never
 * uploaded. Never throws: an engine failure or a slow read comes back as
 * `ok: false`, and the route answers 503 with nothing used up.
 *
 * Shares the ID_AUTO_CHECK switch: ID_AUTO_CHECK=0 turns both checks off and
 * sends shops back to the admin queue (the switch-off if a check misbehaves).
 */

import { MIN_SHARPNESS } from "@/lib/id-auto-check"
import { measureSharpness, readIdText, resetOcrWorker } from "@/lib/id-ocr"
import { autoCheckOrgDocument, type OrgCheckInput, type OrgCheckResult } from "@/lib/org-auto-check"

const TIME_LIMIT_MS = 45_000
const SECOND_READ_BEFORE_MS = 24_000
const ORIENT_BEFORE_MS = 12_000
const LOST_READ_CONFIDENCE = 65

export async function runOrgAutoCheck(
  image: Buffer,
  ctx: Omit<OrgCheckInput, "text" | "ocrConfidence" | "sharpness">,
): Promise<{ ok: true; result: OrgCheckResult; ms: number } | { ok: false; error: string }> {
  const t0 = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`shop check took longer than ${TIME_LIMIT_MS} ms`)), TIME_LIMIT_MS)
    })
    const decide = (text: string, ocrConfidence: number, sharpness: number) =>
      autoCheckOrgDocument({ ...ctx, text, ocrConfidence, sharpness })
    const work = async () => {
      const [sharpness, first] = await Promise.all([measureSharpness(image), readIdText(image)])
      let ocr = first
      let angle: 0 | 90 | 180 | 270 = 0
      let result = decide(ocr.text, ocr.confidence, sharpness)
      // Sideways: a certificate photographed landscape. Same probe as the ID check.
      if (
        !result.approved && sharpness >= MIN_SHARPNESS && result.checks.document !== "pass" &&
        ocr.confidence < LOST_READ_CONFIDENCE && Date.now() - t0 < ORIENT_BEFORE_MS
      ) {
        let best = { angle: 0 as 0 | 90 | 180 | 270, confidence: ocr.confidence }
        for (const a of [90, 270, 180] as const) {
          if (a === 180 && best.angle !== 0) break
          const probe = await readIdText(image, "plain", { angle: a, quick: true })
          if (probe.confidence > best.confidence) best = { angle: a, confidence: probe.confidence }
        }
        if (best.angle !== 0 && best.confidence >= ocr.confidence + 10) {
          angle = best.angle
          ocr = await readIdText(image, "plain", { angle })
          result = decide(ocr.text, ocr.confidence, sharpness)
        }
      }
      // Not settled: read again with glare correction and decide on both reads.
      if (!result.approved && sharpness >= MIN_SHARPNESS && Date.now() - t0 < SECOND_READ_BEFORE_MS) {
        const again = await readIdText(image, "glare", { angle })
        result = decide(`${ocr.text}\n${again.text}`, Math.max(ocr.confidence, again.confidence), sharpness)
      }
      return result
    }
    const result = await Promise.race([work(), timeout])
    return { ok: true, result, ms: Date.now() - t0 }
  } catch (err) {
    const error = err instanceof Error ? err.message : "unknown error"
    console.error("[org-auto-check] failed; nothing was used up:", error)
    resetOcrWorker()
    return { ok: false, error }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
