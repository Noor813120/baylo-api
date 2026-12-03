// Measure how well the similar-photo check catches SCREENSHOTS of another
// listing, and pick the settings for the screenshot crops (3 Dec 2026).
//
//   npm run models               (once, if models/dinov2-small.onnx is missing)
//   npm run train:screenshots    (or: npm run train:screenshots -- 80 200)
//
// The two numbers are how many listing photos to turn into screenshots
// (default 60) and how many ordinary photos to check for false flags
// (default 150). It takes 10 to 20 minutes. READ-ONLY on the database: it
// reads the stored photo embeddings and fetches the photos.
//
// For each sampled listing photo it draws Baylo-style screenshots of it:
//   full screenshot    the whole phone screen: status bar, title, photo, price, buttons
//   letterboxed        the same, with a landscape photo fitted inside a square
//   cropped            cut to the photo with the title and some app left on
//   tight crop         just the photo, smaller and recompressed
// and checks whether each one is matched to its listing (the "% similar"
// warning at 80% confidence, the block at 95%), first with the whole image
// only (today's check) and then with the crops of @/lib/screenshot-views.
//
// False flags: each screenshot against every OTHER listing, and ordinary
// listing photos against every other listing. More crops means more chances
// to match by accident, so a crop's similarity is lowered by a penalty, and
// the smallest penalty is picked at which neither kind of false flag happens
// more often than with today's check.
//
// Writes models/screenshot-model.json (read by @/lib/screenshot-views) and
// models/screenshot-report.md.
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import sharp from "sharp"
import prisma from "../src/lib/prisma"
import { SIMILARITY_LOGIT, BLOCK_CONFIDENCE, NOTE_CONFIDENCE, cosine, embedImage } from "../src/lib/image-embedding"
import { screenshotCrops } from "../src/lib/screenshot-views"

const OUT = resolve(__dirname, "../models/screenshot-model.json")
const REPORT = resolve(__dirname, "../models/screenshot-report.md")
const PENALTIES = [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2]
/** Turn crops on only if they catch at least this many more full screenshots (share). */
const MIN_GAIN = 0.1
/** Two stored photos this close are the same picture (demo listings share stock photos). */
const SAME_PICTURE = 0.95

const cosAt = (conf: number) => (Math.log(conf / (1 - conf)) - SIMILARITY_LOGIT.intercept) / SIMILARITY_LOGIT.coef
const NOTE = cosAt(NOTE_CONFIDENCE)
const BLOCK = cosAt(BLOCK_CONFIDENCE)
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0)

type PoolRow = { itemId: string; url: string; e: number[] }
type Query = { full: number[]; crops: number[][] }

const VARIANTS = ["full screenshot", "letterboxed", "cropped", "tight crop"] as const
type Variant = (typeof VARIANTS)[number]

const W = 1080, H = 2340, PHOTO_TOP = 250
const svgText = (x: number, y: number, size: number, text: string, weight = 400, fill = "#1c1917") =>
  `<text x="${x}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${text}</text>`

/** A phone screenshot of a Baylo-style listing page around `photo` (W x W at PHOTO_TOP). */
async function screenshot(photo: Buffer, fit: "cover" | "contain"): Promise<Buffer> {
  const pic = await sharp(photo).rotate().resize(W, W, { fit, background: "#e7e5e4" }).removeAlpha().png().toBuffer()
  const ui = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="${W}" height="${H}" fill="#fafaf9"/>
    ${svgText(60, 80, 40, "9:41", 600)}
    <rect x="880" y="52" width="70" height="34" rx="8" fill="#1c1917"/><circle cx="830" cy="69" r="14" fill="#1c1917"/>
    <path d="M70 180 l-30 -30 l30 -30" stroke="#1c1917" stroke-width="8" fill="none"/>
    ${svgText(120, 168, 44, "Listing", 600)}
    <circle cx="990" cy="160" r="34" fill="#e7e5e4"/>
    ${svgText(60, PHOTO_TOP + W + 110, 58, "Item for trade", 700)}
    <rect x="60" y="${PHOTO_TOP + W + 150}" width="220" height="64" rx="32" fill="#ccfbf1"/>${svgText(90, PHOTO_TOP + W + 194, 34, "Like new", 600, "#0f766e")}
    <rect x="300" y="${PHOTO_TOP + W + 150}" width="200" height="64" rx="32" fill="#e7e5e4"/>${svgText(330, PHOTO_TOP + W + 194, 34, "Gadgets")}
    ${[0, 1, 2, 3].map((i) => `<rect x="60" y="${PHOTO_TOP + W + 270 + i * 60}" width="${i === 3 ? 520 : 960}" height="28" rx="14" fill="#d6d3d1"/>`).join("")}
    <rect x="0" y="${H - 230}" width="${W}" height="230" fill="#ffffff"/>
    <rect x="60" y="${H - 190}" width="460" height="120" rx="60" fill="#e7e5e4"/>${svgText(200, H - 115, 42, "Message", 600)}
    <rect x="560" y="${H - 190}" width="460" height="120" rx="60" fill="#0f766e"/>${svgText(670, H - 115, 42, "Offer trade", 600, "#ffffff")}
    <circle cx="${W / 2 - 40}" cy="${PHOTO_TOP + W - 40}" r="10" fill="#ffffff"/><circle cx="${W / 2}" cy="${PHOTO_TOP + W - 40}" r="10" fill="#ffffff" opacity=".5"/><circle cx="${W / 2 + 40}" cy="${PHOTO_TOP + W - 40}" r="10" fill="#ffffff" opacity=".5"/>
  </svg>`
  return sharp(Buffer.from(ui)).composite([{ input: pic, left: 0, top: PHOTO_TOP }]).png().toBuffer()
}

async function variant(photo: Buffer, v: Variant): Promise<Buffer> {
  if (v === "full screenshot") return screenshot(photo, "cover")
  if (v === "letterboxed") return screenshot(photo, "contain")
  const shot = await screenshot(photo, "cover")
  if (v === "cropped") {
    // The photo with the header above it and the title and chips below.
    return sharp(shot).extract({ left: 0, top: 110, width: W, height: W + 360 }).jpeg({ quality: 85 }).toBuffer()
  }
  return sharp(shot).extract({ left: 0, top: PHOTO_TOP, width: W, height: W }).resize(560).jpeg({ quality: 70 }).toBuffer()
}

async function embedQuery(image: Buffer): Promise<Query> {
  const full = await embedImage(image)
  if (!full) throw new Error("models/dinov2-small.onnx is missing: run npm run models")
  const crops: number[][] = []
  for (const c of await screenshotCrops(image)) crops.push((await embedImage(c))!)
  return { full, crops }
}

/** Best similarity of a query against a set of stored photos, with crops at `penalty` (null: whole image only). */
function best(q: Query, rows: PoolRow[], penalty: number | null): number {
  let b = -1
  for (const r of rows) {
    b = Math.max(b, cosine(q.full, r.e))
    if (penalty !== null) for (const c of q.crops) b = Math.max(b, cosine(c, r.e) - penalty)
  }
  return b
}

async function fetchPhoto(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url)
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null
  } catch {
    return null
  }
}

/** Deterministic shuffle, so two runs sample the same photos. */
function sample<T extends { itemId: string; url: string }>(rows: T[], n: number): T[] {
  const h = (s: string) => [...s].reduce((a, ch) => (Math.imul(a, 31) + ch.charCodeAt(0)) >>> 0, 7)
  return [...rows].sort((a, b) => h(a.url) - h(b.url)).slice(0, n)
}

async function main() {
  const nShots = Math.max(5, Number(process.argv[2]) || 60)
  const nPlain = Math.max(10, Number(process.argv[3]) || 150)

  const raw = await prisma.itemImage.findMany({
    where: { embedding: { isEmpty: false } },
    select: { itemId: true, url: true, embedding: true },
  })
  const pool: PoolRow[] = raw.filter((r) => /^https:\/\//.test(r.url)).map((r) => ({ itemId: r.itemId, url: r.url, e: r.embedding }))
  console.log(`[screenshots] ${pool.length} stored photo embeddings from ${new Set(pool.map((r) => r.itemId)).size} listings`)
  if (pool.length < 30) {
    console.error("[screenshots] fewer than 30 photos have an embedding. Run scripts/backfill-photo-embeddings.ts first. Nothing written.")
    process.exit(1)
  }
  /** The stored photos that are this listing or the same picture: neither a miss nor a false flag. */
  const sameAs = (src: PoolRow) => pool.filter((r) => r.itemId === src.itemId || cosine(r.e, src.e) >= SAME_PICTURE)
  const others = (src: PoolRow) => {
    const same = new Set(sameAs(src))
    return pool.filter((r) => !same.has(r))
  }

  // One photo per listing for the screenshots.
  const firsts = [...new Map(pool.map((r) => [r.itemId, r])).values()]
  const shots: { v: Variant; q: Query; same: PoolRow[]; rest: PoolRow[] }[] = []
  let done = 0
  for (const src of sample(firsts, nShots)) {
    const photo = await fetchPhoto(src.url)
    if (!photo) continue
    const same = sameAs(src), rest = others(src)
    for (const v of VARIANTS) {
      try {
        shots.push({ v, q: await embedQuery(await variant(photo, v)), same, rest })
      } catch (err) {
        if (err instanceof Error && err.message.includes("dinov2")) throw err
      }
    }
    if (++done % 10 === 0) console.log(`  screenshots: ${done} photos done`)
  }

  // Ordinary photos: false flags against other listings.
  const plain: { q: Query; rest: PoolRow[]; before: number }[] = []
  done = 0
  for (const src of sample(pool, nPlain)) {
    const photo = await fetchPhoto(src.url)
    if (!photo) continue
    const rest = others(src)
    const crops: number[][] = []
    for (const c of await screenshotCrops(photo)) crops.push((await embedImage(c))!)
    plain.push({ q: { full: src.e, crops }, rest, before: best({ full: src.e, crops: [] }, rest, null) })
    if (++done % 25 === 0) console.log(`  ordinary photos: ${done} done`)
  }
  const nSrc = shots.length / VARIANTS.length
  console.log(`[screenshots] ${nSrc} photos turned into ${shots.length} screenshots; ${plain.length} ordinary photos checked`)
  if (nSrc < 5 || plain.length < 10) {
    console.error("[screenshots] too few photos could be fetched. Nothing written.")
    process.exit(1)
  }

  type Row = { penalty: number | null; caught: Record<Variant, { note: number; block: number }>; shotFalse: number; plainFalse: number; plainFalseBlock: number }
  const evaluate = (penalty: number | null): Row => {
    const caught = Object.fromEntries(VARIANTS.map((v) => [v, { note: 0, block: 0 }])) as Row["caught"]
    let shotFalse = 0
    for (const s of shots) {
      const pos = best(s.q, s.same, penalty)
      if (pos >= NOTE) caught[s.v].note++
      if (pos >= BLOCK) caught[s.v].block++
      if (best(s.q, s.rest, penalty) >= NOTE) shotFalse++
    }
    let plainFalse = 0, plainFalseBlock = 0
    for (const p of plain) {
      const neg = penalty === null ? p.before : best(p.q, p.rest, penalty)
      if (neg >= NOTE) plainFalse++
      if (neg >= BLOCK) plainFalseBlock++
    }
    return { penalty, caught, shotFalse, plainFalse, plainFalseBlock }
  }
  const before = evaluate(null)
  const rows = PENALTIES.map(evaluate)
  const ok = rows.filter((r) => r.plainFalse <= before.plainFalse && r.plainFalseBlock <= before.plainFalseBlock && r.shotFalse <= before.shotFalse)
  const chosen = ok[0] ?? null
  const gain = chosen ? (chosen.caught["full screenshot"].note - before.caught["full screenshot"].note) / nSrc : 0
  const enabled = !!chosen && gain >= MIN_GAIN

  const line = (r: Row) => VARIANTS.map((v) => `${pct(r.caught[v].note, nSrc)}% / ${pct(r.caught[v].block, nSrc)}%`)
  console.log(`[screenshots] caught (warned / blocked), whole image only: ${VARIANTS.map((v, i) => `${v} ${line(before)[i]}`).join(", ")}`)
  if (chosen) console.log(`[screenshots] caught with crops (penalty ${chosen.penalty}): ${VARIANTS.map((v, i) => `${v} ${line(chosen)[i]}`).join(", ")}`)
  console.log(`[screenshots] false flags at the warning line, whole image only: ${before.shotFalse} of ${shots.length} screenshots, ${before.plainFalse} of ${plain.length} ordinary photos` +
    (chosen ? `; with crops: ${chosen.shotFalse} and ${chosen.plainFalse}` : ""))
  console.log(enabled
    ? `[screenshots] crops ON with penalty ${chosen!.penalty}`
    : `[screenshots] crops OFF: ${chosen ? `they catch only ${Math.round(gain * 100)}% more full screenshots` : "every penalty tried adds false flags"}`)

  writeFileSync(OUT, JSON.stringify({
    about: `Screenshot crops for the similar-photo check (${new Date().toISOString().slice(0, 10)}), measured by npm run train:screenshots on ${nSrc} Baylo photos and ${plain.length} ordinary photos. See models/screenshot-report.md.`,
    enabled,
    crop_penalty: chosen?.penalty ?? 0,
    measured: {
      photos: nSrc, ordinary: plain.length, note_cosine: Math.round(NOTE * 1000) / 1000, block_cosine: Math.round(BLOCK * 1000) / 1000,
      before: { caught_note: Object.fromEntries(VARIANTS.map((v) => [v, pct(before.caught[v].note, nSrc)])), false_flags: before.plainFalse },
      after: chosen ? { caught_note: Object.fromEntries(VARIANTS.map((v) => [v, pct(chosen.caught[v].note, nSrc)])), false_flags: chosen.plainFalse } : null,
    },
  }, null, 2) + "\n")

  const report = [
    "# Screenshots of other listings: report",
    "",
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train:screenshots\`.`,
    "",
    `**What it tests:** ${nSrc} Baylo listing photos, each drawn into four Baylo-style screenshots (the whole phone screen; the same with a landscape photo fitted in a square; cut to the photo with the title and some app left on; just the photo, smaller and recompressed). A screenshot counts as caught when it reaches the "% similar" warning (80% confidence, cosine ${NOTE.toFixed(3)}) or the block (95%, cosine ${BLOCK.toFixed(3)}) against its own listing. False flags: each screenshot against every other listing, and ${plain.length} ordinary listing photos against every other listing (photos of the same picture, such as shared stock photos, are left out of both).`,
    "",
    `**Result:** crops are **${enabled ? `on, with a penalty of ${chosen!.penalty}` : "off"}**.`,
    "",
    "## Caught (warned / blocked)",
    "",
    `| | ${VARIANTS.join(" | ")} | False flags: screenshots | False flags: ordinary photos (warn / block) |`,
    `|---|${VARIANTS.map(() => "---:").join("|")}|---:|---:|`,
    `| Whole image only (before) | ${line(before).join(" | ")} | ${before.shotFalse} | ${before.plainFalse} / ${before.plainFalseBlock} |`,
    ...rows.map((r) => `| Crops, penalty ${r.penalty}${r === chosen ? " **(used)**" : ""} | ${line(r).join(" | ")} | ${r.shotFalse} | ${r.plainFalse} / ${r.plainFalseBlock} |`),
    "",
    "The penalty used is the smallest one with no more false flags than before, of either kind. Crops are turned on only if they also catch at least " + Math.round(MIN_GAIN * 100) + "% more full screenshots.",
    "",
    "These are drawn screenshots, close to Baylo's listing page but not pixel-for-pixel. A real screenshot can be checked with the posting flow itself.",
    "",
  ].join("\n")
  writeFileSync(REPORT, report)
  console.log("[screenshots] wrote models/screenshot-model.json and models/screenshot-report.md")
  await prisma.$disconnect()
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect()
  process.exit(1)
})
