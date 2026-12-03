// The listing photos and conditions the condition model learns from (3 Dec 2026),
// shared by scripts/train-condition.ts and scripts/review-condition.ts.
// READ-ONLY on the database.
//
// ── CORRECTED LABELS ────────────────────────────────────────────────────────
//
// The answer key is the condition each owner picked, and owners are not
// always right: a scuffed bag listed as Like new teaches the model that scuffs
// are Like new. ml/condition-labels.json holds corrections made with
// `npm run review:condition`: { "<item id>": "FAIR", ... }. "SKIP" means the
// photos do not show the condition (a stock photo, a blurry shot) and the
// listing is left out of training. A correction equal to the owner's choice
// records that it was checked. They change what the model LEARNS, never the
// listing itself, which stays as its owner set it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../../src/lib/prisma"
import { embedPhotoView } from "../../src/lib/item-classifier"
import type { PhotoView } from "../../src/lib/condition-model"

export const CONDS = ["NEW", "LIKE_NEW", "GOOD", "FAIR", "POOR"] as const
export type Cond = (typeof CONDS)[number]
export const LABEL: Record<Cond, string> = { NEW: "New", LIKE_NEW: "Like new", GOOD: "Good", FAIR: "Fair", POOR: "Poor" }

const ROOT = resolve(__dirname, "../..")
const CACHE = resolve(ROOT, "ml-data/embeddings.json")
/** The mean of each photo's four close-ups, by URL. */
const TILE_CACHE = resolve(ROOT, "ml-data/embeddings-tiles.json")
export const LABELS_FILE = resolve(ROOT, "ml/condition-labels.json")

export type Photo = {
  item: string
  /** The label the model learns: the correction if there is one, else the owner's. */
  cat: number
  view: PhotoView
}
export type Listing = { id: string; title: string; owner: number; corrected: number | null; urls: string[] }

export type Correction = Cond | "SKIP"

export function readCorrections(): Record<string, Correction> {
  if (!existsSync(LABELS_FILE)) return {}
  const raw = JSON.parse(readFileSync(LABELS_FILE, "utf8")) as Record<string, string>
  return Object.fromEntries(Object.entries(raw).filter(([, c]) => c === "SKIP" || (CONDS as readonly string[]).includes(c))) as Record<string, Correction>
}

export async function loadConditionData(): Promise<{ photos: Photo[]; listings: Listing[]; embedded: number; corrections: number; skipped: number }> {
  const corrections = readCorrections()
  // Food has no condition in the app (it has an amount instead), so it is left out.
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null, category: { not: "FOOD" as never } },
    select: { id: true, title: true, condition: true, images: { select: { url: true }, orderBy: { position: "asc" } } },
  })
  const cache: Record<string, number[]> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {}
  const tileCache: Record<string, number[]> = existsSync(TILE_CACHE) ? JSON.parse(readFileSync(TILE_CACHE, "utf8")) : {}
  const photos: Photo[] = []
  const listings: Listing[] = []
  let embedded = 0
  let used = 0
  let skipped = 0
  for (const it of items) {
    const owner = CONDS.indexOf(it.condition as Cond)
    if (owner < 0) continue
    const fix = corrections[it.id]
    if (fix === "SKIP") {
      skipped++
      continue
    }
    const corrected = fix ? CONDS.indexOf(fix) : null
    if (corrected !== null && corrected !== owner) used++
    const urls: string[] = []
    for (const img of it.images) {
      if (!/^https:\/\//.test(img.url)) continue
      if (!cache[img.url] || !tileCache[img.url]) {
        try {
          const res = await fetch(img.url)
          if (!res.ok) continue
          const v = await embedPhotoView(Buffer.from(await res.arrayBuffer()))
          if (!v) throw new Error("Model files missing: run npm run models")
          cache[img.url] = v.global
          tileCache[img.url] = v.tiles!
          if (++embedded % 20 === 0) console.log(`  embedded ${embedded} photos ...`)
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Model files")) throw err
          continue
        }
      }
      urls.push(img.url)
      photos.push({ item: it.id, cat: corrected ?? owner, view: { global: cache[img.url], tiles: tileCache[img.url] } })
    }
    if (urls.length) listings.push({ id: it.id, title: it.title, owner, corrected, urls })
  }
  mkdirSync(resolve(ROOT, "ml-data"), { recursive: true })
  writeFileSync(CACHE, JSON.stringify(cache))
  writeFileSync(TILE_CACHE, JSON.stringify(tileCache))
  return { photos, listings, embedded, corrections: used, skipped }
}

export async function disconnect() {
  await prisma.$disconnect()
}
