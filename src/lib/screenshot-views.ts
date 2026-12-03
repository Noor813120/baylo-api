/**
 * Screenshots of another listing (3 Dec 2026). Server-only.
 *
 * The similar-photo check (@/lib/photo-similarity) compares the WHOLE new
 * photo with each stored photo. A screenshot of someone's Baylo listing is
 * mostly app: a status bar, a title, buttons, a price. The listing photo is a
 * band in the middle, and DINOv2's own centre crop (@/lib/image-embedding)
 * cuts into it, so the whole screenshot lands far from the original photo
 * and passed.
 *
 * So for the new photo only, besides the whole image, the check also looks at
 * a few CROPS of it:
 *   trimmed   solid borders (letterbox bars, a plain background) cut off
 *   windows   on a tall (or wide) image, squares that slide along the long
 *             side: the full width, and 3/4 of it for a landscape photo shown
 *             in a portrait screen. One of them sits on the listing photo.
 * The best crop counts, minus a PENALTY: more looks at one image means more
 * chances to match something by accident. The penalty, and whether crops are
 * used at all, come from models/screenshot-model.json, which
 * `npm run train:screenshots` measures on Baylo's own photos so false flags
 * between different listings stay where they were. No file: crops are off and
 * the check works exactly as before.
 *
 * Stored photos are unchanged: nothing is re-embedded.
 */

import path from "node:path"
import { existsSync, readFileSync } from "node:fs"
import sharp from "sharp"

export interface ScreenshotSettings {
  /** False when the measurement found no setting that helps without more false flags. */
  enabled: boolean
  /** Subtracted from a crop's cosine before it is compared with the lines. */
  crop_penalty: number
}

/** A long side at least this many times the short side gets sliding windows: a phone screenshot (about 2:1), or one cropped with some app left above or below the photo. */
export const TALL_RATIO = 1.2
/** At most this many crops per photo (each one costs a model run, ~0.3 s). */
export const MAX_CROPS = 14
/** Trim counts when it removes at least this share of a side. */
const MIN_TRIM = 0.04

const FILE = path.join(process.cwd(), "models", "screenshot-model.json")
let cached: ScreenshotSettings | null | undefined

/** The measured settings; null when the file is missing or crops are off. */
export function screenshotSettings(): ScreenshotSettings | null {
  if (cached === undefined) {
    try {
      const s = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as ScreenshotSettings) : null
      cached = s && s.enabled && typeof s.crop_penalty === "number" ? s : null
    } catch {
      cached = null
    }
  }
  return cached
}

/** Square windows of side `side` along the long axis, centred on the short one. */
function windows(w: number, h: number, side: number, stride: number) {
  const out: { left: number; top: number; width: number; height: number }[] = []
  const tall = h >= w
  const long = tall ? h : w
  const short = tall ? w : h
  const across = Math.floor((short - side) / 2)
  const steps = Math.max(1, Math.floor((long - side) / stride) + 1)
  for (let i = 0; i < steps; i++) {
    // The last window ends at the far edge so nothing is skipped.
    const along = i === steps - 1 ? long - side : i * stride
    out.push(tall ? { left: across, top: along, width: side, height: side } : { left: along, top: across, width: side, height: side })
  }
  return out
}

/**
 * The crops of a photo worth comparing besides the whole image (none for an
 * ordinary photo with no border). Each is a PNG buffer at most
 * 512 px, ready for embedImage.
 */
export async function screenshotCrops(image: Buffer): Promise<Buffer[]> {
  const upright = await sharp(image).rotate().removeAlpha().toBuffer({ resolveWithObject: true })
  let base = upright.data
  let { width: w, height: h } = upright.info
  const crops: Buffer[] = []

  try {
    const t = await sharp(base).trim({ threshold: 18 }).toBuffer({ resolveWithObject: true })
    if (t.info.width < w * (1 - MIN_TRIM) || t.info.height < h * (1 - MIN_TRIM)) {
      if (t.info.width >= 64 && t.info.height >= 64) {
        base = t.data
        w = t.info.width
        h = t.info.height
        crops.push(await sharp(base).resize(512, 512, { fit: "inside" }).png().toBuffer())
      }
    }
  } catch {
    // A photo sharp cannot trim (one flat colour) just has no trimmed crop.
  }

  const long = Math.max(w, h)
  const short = Math.min(w, h)
  if (long >= short * TALL_RATIO) {
    const rects = [
      ...windows(w, h, short, Math.round(short / 4)),
      ...windows(w, h, Math.round(short * 0.75), Math.round(short / 4)),
    ]
    // Evenly thinned if there are too many (a very long scrolling screenshot).
    const room = MAX_CROPS - crops.length
    const keep = rects.length <= room ? rects : Array.from({ length: room }, (_, i) => rects[Math.round((i * (rects.length - 1)) / Math.max(1, room - 1))])
    for (const r of keep) {
      crops.push(await sharp(base).extract(r).resize(512, 512, { fit: "inside" }).png().toBuffer())
    }
  }
  return crops.slice(0, MAX_CROPS)
}
