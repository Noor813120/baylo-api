// How close the value suggestion is to what people actually listed at (1 Dec 2026).
//
//   npm run report:pricer      (writes models/pricer-report.md)
//
// READ-ONLY. For every live listing with a suggestion, compares the
// suggestion (Item.suggestedLeaves) with the value the owner kept
// (Item.valueLeaves): kept as suggested, how far off, same bracket or not,
// and by category and by source (comparables or category band).
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"

async function main() {
  const items = await prisma.item.findMany({
    where: { status: { in: ["AVAILABLE", "IN_TRADE", "TRADED", "OWNED"] as never }, moderationHiddenAt: null, suggestedLeaves: { not: null }, valueLeaves: { not: null } },
    select: { category: true, suggestedLeaves: true, valueLeaves: true, valueSetByUser: true, valuationSource: true, bracket: true },
  })
  const rows = items.filter((i) => (i.suggestedLeaves ?? 0) > 0)
  if (rows.length === 0) { console.log("No listings with a suggestion yet."); return }
  const off = (i: (typeof rows)[number]) => Math.abs(i.valueLeaves! - i.suggestedLeaves!) / i.suggestedLeaves!
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "-")
  const summarise = (rs: typeof rows) => ({
    n: rs.length,
    kept: rs.filter((i) => !i.valueSetByUser || i.valueLeaves === i.suggestedLeaves).length,
    within20: rs.filter((i) => off(i) <= 0.2).length,
    median: median(rs.map(off)),
  })
  const all = summarise(rows)
  const by = (key: (i: (typeof rows)[number]) => string) => {
    const m = new Map<string, typeof rows>()
    for (const i of rows) m.set(key(i), [...(m.get(key(i)) ?? []), i])
    return [...m.entries()].map(([k, rs]) => ({ k, ...summarise(rs) })).sort((a, b) => b.n - a.n)
  }
  const line = (x: { k: string; n: number; kept: number; within20: number; median: number }) =>
    `| ${x.k} | ${x.n} | ${pct(x.kept, x.n)} | ${pct(x.within20, x.n)} | ${Math.round(x.median * 100)}% |`
  const report = [
    "# Value suggestion: accuracy report",
    "",
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run report:pricer\`.`,
    "",
    "**How it was measured:** for every live listing, the value Baylo suggested compared with the value the owner finally listed at. An owner who keeps the suggestion agrees with it; one who changes it shows how far off it was.",
    "",
    "| | Result |",
    "|---|---|",
    `| Listings compared | ${all.n} |`,
    `| Owner kept the suggested value | **${pct(all.kept, all.n)}** |`,
    `| Final value within 20% of the suggestion | **${pct(all.within20, all.n)}** |`,
    `| Typical difference (median) | ${Math.round(all.median * 100)}% |`,
    "",
    "## By source",
    "",
    "| Source | Listings | Kept | Within 20% | Median difference |",
    "|---|---:|---:|---:|---:|",
    ...by((i) => i.valuationSource ?? "unknown").map(line),
    "",
    "## By category",
    "",
    "| Category | Listings | Kept | Within 20% | Median difference |",
    "|---|---:|---:|---:|---:|",
    ...by((i) => i.category).map(line),
    "",
  ].join("\n")
  writeFileSync(resolve(__dirname, "../models/pricer-report.md"), report)
  console.log(`[pricer] ${all.n} listings: kept ${pct(all.kept, all.n)}, within 20% ${pct(all.within20, all.n)}. Wrote models/pricer-report.md`)
}

main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => prisma.$disconnect())
