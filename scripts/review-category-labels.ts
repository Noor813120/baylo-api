// Find listings whose category looks wrong, for a person to check (10 Dec
// 2026). Wrong labels teach the photo model the wrong thing AND mark right
// guesses as misses when it is scored.
//
//   npx tsx --tsconfig tsconfig.json --env-file=.env scripts/review-category-labels.ts
//   (npm run review:labels)
//
// READ-ONLY on the database. For every listing the retrain uses, Claude Haiku
// 5.5 reads the first photo and the title and names a category. Where it
// disagrees with the listing's category, a row goes into
// ml-data/label-review.csv:
//
//   item, title, photo, current, claude, claude_says, correct
//
// Open it in Excel, look at each photo (the link), and in `correct` type the
// right category, or leave it blank to keep the current one. Claude is a
// second opinion, never the answer: only what you type is used. Save as CSV.
// Then `npm run retrain:category` trains AND scores with your corrections, and
// the report says how many there were. The listings themselves are not
// changed.
//
// A rerun asks Claude only about new listings (answers are kept in
// ml-data/label-claude.json) and keeps everything already typed in `correct`.
// Cost: about US$0.10 per 1,000 listings.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import Anthropic from "@anthropic-ai/sdk"
import prisma from "../src/lib/prisma"
import { CATEGORIES } from "../src/lib/item-describe"
import { labelPhoto, pool, type Category } from "./lib/claude-label"
import { parseCsv, toCsv } from "./lib/csv"

const DATA = resolve(__dirname, "../ml-data")
const ANSWERS = resolve(DATA, "label-claude.json")
const REVIEW_CSV = resolve(DATA, "label-review.csv")

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set (put it in .env)")
    process.exitCode = 1
    return
  }
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null },
    select: { id: true, title: true, category: true, images: { select: { url: true }, orderBy: { position: "asc" }, take: 1 } },
  })
  const listings = items
    .map((it) => ({ id: it.id, title: it.title, current: it.category, url: it.images[0]?.url ?? "" }))
    .filter((l) => (CATEGORIES as readonly string[]).includes(l.current) && /^https:\/\//.test(l.url))

  const answers: Record<string, { url: string; category: Category; name: string; clear: boolean }> = existsSync(ANSWERS) ? JSON.parse(readFileSync(ANSWERS, "utf8")) : {}
  const todo = listings.filter((l) => answers[l.id]?.url !== l.url)
  console.log(`[review] ${listings.length} listings; asking Claude about ${todo.length} new ones`)

  let inTok = 0, outTok = 0, failed = 0, done = 0
  mkdirSync(DATA, { recursive: true })
  await pool(todo, 4, async (l) => {
    try {
      const res = await fetch(l.url)
      if (!res.ok) throw new Error(`photo ${res.status}`)
      const o = await labelPhoto(Buffer.from(await res.arrayBuffer()), l.title)
      inTok += o.usage.input
      outTok += o.usage.output
      answers[l.id] = { url: l.url, category: o.category, name: o.name, clear: o.clear }
      if (++done % 25 === 0) { writeFileSync(ANSWERS, JSON.stringify(answers)); console.log(`  ${done} done ...`) }
    } catch (e) {
      failed++
      console.warn(`  skipped ${l.id}: ${e instanceof Anthropic.APIError ? `API ${e.status}` : e instanceof Error ? e.message : "error"}`)
    }
  })
  writeFileSync(ANSWERS, JSON.stringify(answers))

  // What a person already typed is kept, by listing id.
  const typed = new Map<string, string>()
  if (existsSync(REVIEW_CSV)) for (const r of parseCsv(readFileSync(REVIEW_CSV, "utf8"))) if (r.item && r.correct) typed.set(r.item, r.correct)

  const rows = listings
    .filter((l) => answers[l.id] && answers[l.id].url === l.url && answers[l.id].category !== l.current)
    .sort((a, b) => a.current.localeCompare(b.current) || a.title.localeCompare(b.title))
    .map((l) => [l.id, l.title, l.url, l.current, answers[l.id].category, `${answers[l.id].name}${answers[l.id].clear ? "" : " (photo unclear)"}`, typed.get(l.id) ?? ""])
  writeFileSync(REVIEW_CSV, toCsv(["item", "title", "photo", "current", "claude", "claude_says", "correct"], rows))

  const asked = listings.filter((l) => answers[l.id]?.url === l.url).length
  console.log(`[review] Claude agreed with ${asked - rows.length} of ${asked} listings; ${rows.length} to check${failed ? `, ${failed} skipped (rerun to retry)` : ""}.`)
  console.log(`[review] ${inTok} input + ${outTok} output tokens (about US$${((inTok * 0.1 + outTok * 0.5) / 1e6).toFixed(2)}).`)
  console.log("[review] Open ml-data/label-review.csv, type the right category in `correct` where the current one is wrong, save as CSV, then: npm run retrain:category")
  console.log(`[review] Categories: ${CATEGORIES.join(", ")}`)
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
