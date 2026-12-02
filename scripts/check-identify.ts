// Run the photo identify model on your own photos, without the app (1 Dec 2026).
//
//   npx tsx scripts/check-identify.ts bag.jpg bread.jpg
//
// Prints what /api/ai/identify would answer for each: name, category,
// confidence, top three, and whether it would pre-tick perishable or block
// it as medicine. Needs `npm run models` once.
import { readFileSync } from "node:fs"
import { classifyPhoto } from "../src/lib/item-classifier"

async function main() {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.error("Usage: npx tsx scripts/check-identify.ts photo1.jpg [photo2.jpg ...]")
    process.exit(1)
  }
  for (const f of files) {
    const r = await classifyPhoto(readFileSync(f))
    if (!r) { console.error("Model files missing: run npm run models"); process.exit(1) }
    const perishable = r.category === "FOOD" && r.confidence >= 0.5
    const top = r.top3.map((t) => `${t.category} ${Math.round(t.confidence * 100)}%`).join(", ")
    const med = r.medicine ? ` · medicine ${Math.round(r.medicine.score * 100)}%${r.medicine.blocked ? " BLOCKED" : ""}` : ""
    const cond = r.condition ? ` · condition ${r.condition.value} ${Math.round(r.condition.confidence * 100)}%` : ""
    const brand = r.brand ? ` · brand ${r.brand}` : ""
    console.log(`${f}\n  ${r.name}${brand} · ${r.category} ${Math.round(r.confidence * 100)}% · perishable: ${perishable ? "yes" : "no"}${cond}${med}\n  top 3: ${top}`)
  }
}
main()
