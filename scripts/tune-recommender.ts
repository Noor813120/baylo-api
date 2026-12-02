// Retune "Picked for you" on the replay (2 Dec 2026).
//
//   npm run tune:recommender
//
// READ-ONLY. Why: the first data pack showed plain newest-first ranking the
// pick higher than the learned weights. Every action in the data happened
// while Home was sorted newest first, so freshness explains most choices;
// the old weights let "owner you know" lift OLDER listings above new ones,
// which cost the top spot.
//
// What it does: keeps "how new" as the main signal (weight 1) and searches
// how much "owner you know", "popularity" and "your interests" should add on
// top, so they mostly break ties between listings of a similar age. The
// search scores each mix on the EARLIER 70% of moments (mean reciprocal rank:
// 1 when the pick is first, 0.5 second, 0.1 tenth) and reports it on the
// LATER 30%, which the search never saw, next to newest-first and the current
// weights. It writes models/recommender-tuning.md and prints the weights to
// put in src/lib/recommend-learned.ts.
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"
import { LEARNED_WEIGHTS, scoreLearned } from "../src/lib/recommend-learned"
import { loadReplay, newestFirst, rankOf, type Moment } from "./lib/recommender-replay"

type W = Record<keyof typeof LEARNED_WEIGHTS, number>

const KNOWN = [0, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5]
const POP = [0, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2]
const AFF = [0, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1]

const weightsFor = (k: number, p: number, a: number): W => ({
  affinityTrade: a, affinityOffer: a, affinityLike: a, affinityComment: a, affinityOwn: a,
  popularity: p, recency: 1, bracketReach: 0, knownOwner: k,
})

interface Score { mrr: number; top1: number; top5: number; top10: number; n: number }
function score(ms: Moment[], rank: (m: Moment) => number): Score {
  const r = ms.map(rank)
  const share = (k: number) => (r.length ? r.filter((x) => x <= k).length / r.length : 0)
  return { mrr: r.length ? r.reduce((a, x) => a + 1 / x, 0) / r.length : 0, top1: share(1), top5: share(5), top10: share(10), n: r.length }
}
const learnedRank = (w: W) => (m: Moment) => rankOf(m, scoreLearned(m.cands, m.ls, m.eng, m.e.at, w))
const newestRank = (m: Moment) => rankOf(m, newestFirst(m.cands))
const f = (x: number) => `${(x * 100).toFixed(1)}%`

async function main() {
  const { moments } = await loadReplay(prisma)
  const train = moments.filter((m) => !m.later)
  const test = moments.filter((m) => m.later)
  console.log(`[tune] ${moments.length} moments: ${train.length} to tune on, ${test.length} held out`)

  let best = { w: weightsFor(0, 0, 0), s: score(train, learnedRank(weightsFor(0, 0, 0))) }
  let tried = 0
  for (const k of KNOWN) for (const p of POP) for (const a of AFF) {
    const w = weightsFor(k, p, a)
    const s = score(train, learnedRank(w))
    tried++
    // Higher MRR wins; a tie goes to the more first places, then the smaller weights.
    if (s.mrr > best.s.mrr + 1e-9 || (Math.abs(s.mrr - best.s.mrr) <= 1e-9 && s.top1 > best.s.top1)) best = { w, s }
  }
  console.log(`[tune] tried ${tried} mixes`)

  const rows: [string, Score, Score][] = [
    ["Tuned (new)", best.s, score(test, learnedRank(best.w))],
    ["Current learned weights", score(train, learnedRank(LEARNED_WEIGHTS)), score(test, learnedRank(LEARNED_WEIGHTS))],
    ["Newest first (plain feed)", score(train, newestRank), score(test, newestRank)],
  ]
  for (const [name, a, b] of rows) {
    console.log(`[tune] ${name}: tuning set MRR ${a.mrr.toFixed(3)} top1 ${f(a.top1)} | held out MRR ${b.mrr.toFixed(3)} top1 ${f(b.top1)} top5 ${f(b.top5)} top10 ${f(b.top10)}`)
  }
  const [tuned, current, newest] = rows.map((r) => r[2])
  // Within 0.01 MRR on a handful of held-out moments is a tie, not a win.
  const ties = Math.abs(tuned.mrr - newest.mrr) < 0.01
  const beatsNewest = !ties && tuned.mrr > newest.mrr
  const verdict = beatsNewest ? "beats newest-first on the held-out moments" : ties ? "is level with newest-first on the held-out moments (within 0.01)" : "does NOT beat newest-first on the held-out moments"
  console.log(`[tune] verdict: the tuned mix ${verdict}`)
  console.log(`[tune] weights: knownOwner ${best.w.knownOwner}, popularity ${best.w.popularity}, each interest ${best.w.affinityLike}, recency 1`)

  writeFileSync(resolve(__dirname, "../models/recommender-tuning.md"), [
    "# Recommender tuning: report",
    "",
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run tune:recommender\`.`,
    "",
    `**How:** "how new" keeps weight 1. ${tried} mixes of "owner you know", "popularity" and "your interests" were scored on the earlier ${train.length} moments (mean reciprocal rank), and the best one is reported on the later ${test.length} moments, which the search never saw.`,
    "",
    `**Chosen weights:** owner you know ${best.w.knownOwner}, popularity ${best.w.popularity}, each interest signal ${best.w.affinityLike}, how new 1.`,
    "",
    `**Result:** the tuned mix ${verdict}.`,
    "",
    "| Held-out moments | Mean reciprocal rank | Top 1 | Top 5 | Top 10 |",
    "|---|---:|---:|---:|---:|",
    ...rows.map(([name, , b]) => `| ${name} | ${b.mrr.toFixed(3)} | ${f(b.top1)} | ${f(b.top5)} | ${f(b.top10)} |`),
    "",
    `Before: current learned ${current.mrr.toFixed(3)}, newest first ${newest.mrr.toFixed(3)}.`,
    "",
  ].join("\n"))
  console.log("[tune] wrote models/recommender-tuning.md")
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
