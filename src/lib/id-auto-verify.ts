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

import { MIN_SHARPNESS, autoCheckId, extractIdNumber, type AutoCheckResult, type IdTypeDb } from "@/lib/id-auto-check"
import { measureSharpness, readIdText, resetOcrWorker } from "@/lib/id-ocr"

/** The whole read must finish in this long; the route's maxDuration (60 s) is set above it. */
const TIME_LIMIT_MS = 45_000
/** The glare re-read runs only if the reads so far finished inside this. */
const SECOND_READ_BEFORE_MS = 24_000
/** The which-way-up probe runs only if the first read finished inside this. */
const ORIENT_BEFORE_MS = 12_000
/** A first read below this confidence, with no ID heading found, may be sideways. */
const LOST_READ_CONFIDENCE = 65

export function autoCheckEnabled(): boolean {
  return process.env.ID_AUTO_CHECK !== "0"
}

export async function runIdAutoCheck(
  image: Buffer,
  /**
   * `typedNumber` null: the person did not type one (10 Dec 2026), so it is
   * read off the photo with extractIdNumber() on every read below, and
   * `readNumber` in the answer is what the decision was made against (null
   * when no number could be read with confidence).
   */
  ctx: { selectedType: IdTypeDb; typedNumber: string | null; accountName: string; accountDob: Date | null; today?: Date },
): Promise<{ ok: true; result: AutoCheckResult; ms: number; readNumber: string | null } | { ok: false; error: string }> {
  const t0 = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`ID check took longer than ${TIME_LIMIT_MS} ms`)), TIME_LIMIT_MS)
    })
    // The number the latest decision was made against, when read off the photo.
    let readNumber: string | null = null
    const decide = (text: string, ocrConfidence: number, sharpness: number) => {
      if (ctx.typedNumber === null) readNumber = extractIdNumber(text, ctx.selectedType, ctx.today)
      return autoCheckId({
        text,
        ocrConfidence,
        sharpness,
        selectedType: ctx.selectedType,
        typedNumber: ctx.typedNumber ?? readNumber ?? "",
        numberFromPhoto: ctx.typedNumber === null,
        accountName: ctx.accountName,
        accountDob: ctx.accountDob,
        today: ctx.today,
      })
    }
    const work = async () => {
      const [sharpness, first] = await Promise.all([measureSharpness(image), readIdText(image)])
      let ocr = first
      let angle: 0 | 90 | 180 | 270 = 0
      let result = decide(ocr.text, ocr.confidence, sharpness)
      // Sideways or upside down (9 Dec 2026). A physical passport photographed
      // with the phone upright comes out sideways, and the first read found
      // no heading, no name and no dates: "could not read the photo". When
      // the read looks lost like that, a quick small read at each other turn
      // finds the way up, and the photo is read again that way.
      if (
        result.decision !== "APPROVED" && sharpness >= MIN_SHARPNESS && result.checks.document === "unknown" &&
        ocr.confidence < LOST_READ_CONFIDENCE && Date.now() - t0 < ORIENT_BEFORE_MS
      ) {
        let best = { angle: 0 as 0 | 90 | 180 | 270, confidence: ocr.confidence }
        // Sideways is far more common than upside down, so 180 is tried only
        // when neither quarter turn reads better: each probe costs a second
        // or two, and the whole check must fit the time limit.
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
      // Not settled on the first read: read the photo again with glare
      // correction, and decide on both readings together (4 Dec 2026). Real
      // photos of laminated cards and passports failed where clean digital
      // copies passed. Skipped for a photo too blurry to help, and when the
      // first read already used most of the time.
      if (result.decision !== "APPROVED" && sharpness >= MIN_SHARPNESS && Date.now() - t0 < SECOND_READ_BEFORE_MS) {
        const again = await readIdText(image, "glare", { angle })
        result = decide(`${ocr.text}\n${again.text}`, Math.max(ocr.confidence, again.confidence), sharpness)
      }
      return result
    }
    const result = await Promise.race([work(), timeout])
    return { ok: true, result, ms: Date.now() - t0, readNumber }
  } catch (err) {
    const error = err instanceof Error ? err.message : "unknown error"
    console.error("[id-auto-check] failed; the submission goes to an admin:", error)
    resetOcrWorker()
    return { ok: false, error }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
