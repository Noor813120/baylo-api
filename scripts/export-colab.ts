// Everything the Colab notebook needs to retrain and test ALL of Baylo's AI (2 Dec 2026).
//
//   npm run export:colab
//
// READ-ONLY on the database. Writes one folder, ml-data/colab/ (git-ignored).
// It also packs that folder into ml-data/colab.zip: upload that ONE file to
// ml/baylo_all_models.ipynb in Google Colab.
//
// What it writes:
//   listings.csv        one row per listing photo: category, condition, value,
//                       the suggested value and its source. No titles, no
//                       people, no locations.
//   embeddings.json     every listing photo (and every photo in
//                       ml-data/medicine-test/) turned into 512 numbers by the
//                       SAME CLIP model and code the live app uses, so Colab
//                       trains on exactly what production sees. Reuses
//                       ml-data/embeddings.json and only embeds new photos.
//   category-model.json, condition-model.json, medicine-model.json
//                       the live model files: Colab reuses their prompt
//                       embeddings and compares its results with them.
//   recommender.csv     the recommender replay: one row per candidate listing
//                       per moment, with each signal's value, so Colab can
//                       score any weights. People are P01, P02, ...
//   brackets.json       the listing values the bracket system uses, and the
//                       live and hand-set tables.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from "node:fs"
import { resolve } from "node:path"
import { deflateRawSync } from "node:zlib"
import prisma from "../src/lib/prisma"
import { embedPhoto } from "../src/lib/item-classifier"
import { rawPopularity, recencyOf } from "../src/lib/recommend"
import { LEARNED_WEIGHTS, scoreLearned } from "../src/lib/recommend-learned"
import { listingValuesForBrackets } from "../src/lib/bracket-scheme"
import { DEFAULT_BRACKET_CEILINGS } from "../src/lib/brackets"
import { loadReplay, rankOf } from "./lib/recommender-replay"

const ROOT = resolve(__dirname, "..")
const OUT = resolve(ROOT, "ml-data/colab")
const CACHE = resolve(ROOT, "ml-data/embeddings.json")
const MED_DIR = resolve(ROOT, "ml-data/medicine-test")
const DEMO_PREFIXES = ["demo-", "def-", "defb-", "seed-"]

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// A plain .zip writer (deflate), so Colab gets one file without a zip package.
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name), body = deflateRawSync(f.data), crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10)
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(f.data.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42)
    parts.push(local, name, body); central.push(cen, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cd, end])
}

async function main() {
  mkdirSync(OUT, { recursive: true })

  // ── Listings and photos ──
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null },
    select: {
      id: true, category: true, condition: true, valueLeaves: true, suggestedLeaves: true, valueSetByUser: true,
      valuationSource: true, isPerishable: true,
      images: { select: { url: true, position: true }, orderBy: { position: "asc" } },
    },
    orderBy: { createdAt: "asc" },
  })
  const cache: Record<string, number[]> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {}
  const emb: Record<string, number[]> = {}
  let embedded = 0, failed = 0
  const embedUrl = async (url: string) => {
    if (cache[url]) return cache[url]
    try {
      const res = await fetch(url)
      if (!res.ok) return null
      const e = await embedPhoto(Buffer.from(await res.arrayBuffer()))
      if (!e) throw new Error("Model files missing: run npm run models")
      cache[url] = e
      if (++embedded % 20 === 0) console.log(`  embedded ${embedded} new photos ...`)
      return e
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Model files")) throw err
      return null
    }
  }

  const header = ["item_id", "photo_index", "image_url", "category", "condition", "value", "suggested_value", "value_set_by_user", "valuation_source", "is_perishable", "is_demo"]
  const lines = [header.join(",")]
  let photos = 0
  for (const it of items) {
    const row = (position: unknown, url: string) => [
      it.id, position, url, it.category, it.condition, it.valueLeaves, it.suggestedLeaves,
      it.valueSetByUser ? 1 : 0, it.valuationSource, it.isPerishable ? 1 : 0, DEMO_PREFIXES.some((p) => it.id.startsWith(p)) ? 1 : 0,
    ].map(csv).join(",")
    let kept = 0
    for (const img of it.images) {
      if (!/^https:\/\//.test(img.url)) continue
      const e = await embedUrl(img.url)
      if (!e) { failed++; continue }
      emb[img.url] = e
      lines.push(row(img.position, img.url))
      kept++
    }
    photos += kept
    // A listing without a usable photo still counts for the value check.
    if (kept === 0) lines.push(row("", ""))
  }
  writeFileSync(CACHE, JSON.stringify(cache))
  console.log(`[colab] ${items.length} listings, ${photos} photos (${embedded} newly embedded, ${failed} could not be fetched)`)

  // Medicine test photos, embedded the same way.
  let med = 0
  if (existsSync(MED_DIR)) {
    for (const f of readdirSync(MED_DIR).filter((x) => /\.(jpe?g|png|webp)$/i.test(x))) {
      const e = await embedPhoto(readFileSync(resolve(MED_DIR, f)))
      if (e) { emb[`medicine-test/${f}`] = e; med++ }
    }
  }
  console.log(`[colab] ${med} medicine test photos${med ? "" : " (put some in ml-data/medicine-test/ to test the medicine block)"}`)
  writeFileSync(resolve(OUT, "listings.csv"), lines.join("\n") + "\n")
  writeFileSync(resolve(OUT, "embeddings.json"), JSON.stringify(emb))
  for (const f of ["category-model.json", "condition-model.json", "medicine-model.json"]) {
    if (existsSync(resolve(ROOT, "models", f))) copyFileSync(resolve(ROOT, "models", f), resolve(OUT, f))
  }

  // ── Recommender replay: every signal per candidate, so any weights can be scored ──
  const { moments } = await loadReplay(prisma)
  const people = new Map<string, string>()
  const person = (id: string) => {
    if (!people.has(id)) people.set(id, `P${String(people.size + 1).padStart(2, "0")}`)
    return people.get(id)!
  }
  const rh = ["moment", "person", "held_out", "kind", "picked", "listing", "created_ms", "recency", "popularity", "known_owner", "aff_trade", "aff_offer", "aff_like", "aff_comment", "aff_own"]
  const rl = [rh.join(",")]
  let mismatch = 0
  moments.forEach((m, i) => {
    const s = m.ls
    const raws = new Map(m.cands.map((c) => [c.id, rawPopularity(m.eng.get(c.id) ?? { offers: 0, likes: 0, comments: 0 })]))
    const maxLog = Math.log1p(Math.max(0, ...raws.values()))
    const tot = Math.max(1, s.totalEvents)
    const share = (mm: Map<string, number>, cat: string, n: number) => (mm.get(cat) ?? 0) / Math.max(1, n)
    const feats = m.cands.map((c) => ({
      c,
      recency: recencyOf(c.createdAt, m.e.at),
      popularity: maxLog === 0 ? 0 : Math.log1p(raws.get(c.id)!) / maxLog,
      known: c.ownerId && s.knownOwners.has(c.ownerId) ? 1 : 0,
      aff: [share(s.trades, c.category, tot), share(s.offers, c.category, tot), share(s.likes, c.category, tot), share(s.comments, c.category, tot), share(s.own, c.category, s.ownCount)],
    }))
    // Self-check: the features times the live weights must rank the pick where scoreLearned does.
    const W = LEARNED_WEIGHTS
    const sc = (f: (typeof feats)[number]) =>
      W.recency * f.recency + W.popularity * f.popularity + W.knownOwner * f.known +
      W.affinityTrade * f.aff[0] + W.affinityOffer * f.aff[1] + W.affinityLike * f.aff[2] + W.affinityComment * f.aff[3] + W.affinityOwn * f.aff[4]
    const order = [...feats].sort((a, b) => sc(b) - sc(a) || b.c.createdAt.getTime() - a.c.createdAt.getTime() || (a.c.id < b.c.id ? -1 : 1))
    const mine = order.findIndex((f) => f.c.id === m.e.item) + 1
    if (mine !== rankOf(m, scoreLearned(m.cands, m.ls, m.eng, m.e.at))) mismatch++
    for (const f of feats) {
      rl.push([i + 1, person(m.e.user), m.later ? 1 : 0, m.e.kind, f.c.id === m.e.item ? 1 : 0, f.c.id, f.c.createdAt.getTime(), f.recency, f.popularity, f.known, ...f.aff].map(csv).join(","))
    }
  })
  writeFileSync(resolve(OUT, "recommender.csv"), rl.join("\n") + "\n")
  console.log(`[colab] recommender: ${moments.length} moments, ${rl.length - 1} candidate rows, ${people.size} people${mismatch ? `, WARNING ${mismatch} moments rank differently from the app` : " (matches the app's ranking)"}`)

  // ── Brackets ──
  const { values, sample } = await listingValuesForBrackets()
  const active = await prisma.bracketScheme.findFirst({ where: { status: "ACTIVE" }, select: { ceilings: true } })
  writeFileSync(resolve(OUT, "brackets.json"), JSON.stringify({ values, sample, live: active?.ceilings ?? null, hand_set: DEFAULT_BRACKET_CEILINGS }))
  console.log(`[colab] brackets: ${values.length} listing values (${sample})`)

  const ZIP = resolve(ROOT, "ml-data/colab.zip")
  writeFileSync(ZIP, zip(readdirSync(OUT).sort().map((name) => ({ name, data: readFileSync(resolve(OUT, name)) }))))
  console.log(`\nDone. In Google Colab, open ml/baylo_all_models.ipynb, Run all, and upload this one file:\n  ${ZIP}\n`)
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
