// The recommender data pack for the panel (2 Dec 2026).
//
//   npm run report:recommender
//
// The chairman asked: "Provide data sets (raw data) and we will check that the
// output (recommendations) is accurate." This writes everything needed to do
// that into ml-data/recommender-pack/, READ-ONLY on the database:
//
//   README.md                what each file is, how to check it, the results
//   interactions.csv         the raw data: who liked, commented on, offered
//                            on or traded for which listing, and when
//   listings.csv             every listing: title, owner, category, bracket,
//                            when posted, status
//   replay.csv               the accuracy test, one row per moment someone
//                            engaged with a listing: where that listing sat in
//                            the "Picked for you" list Baylo would have shown
//                            them just before
//   recommendations-now.csv  what Baylo recommends each person today (top 10),
//                            the score, the reason shown, and the person's
//                            history next to it, so the panel can judge it
//
// People are "P01", "P02", ... (numbered by first activity, different from any
// account id); no names, emails, messages or locations are written. Listing
// titles are included because they are public on Baylo.
//
// THE TEST. Every first engagement (a like, comment, offer or trade on a
// listing that person had not touched before) is replayed at the moment it
// happened: every listing that was on Baylo then, not the person's own and not
// perishable, is a candidate, scored only from what had happened BEFORE that
// moment. A hit is the engaged listing landing in the top 10. Rapid "like
// everything" test sessions (likes under 10 seconds apart) are left out, as in
// training. Compared with the old hand-set formula, newest-first (the plain
// feed), and picking 10 at random.
import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import prisma from "../src/lib/prisma"
import { bracketOf } from "../src/lib/brackets"
import { categoryAffinity, scoreCandidates } from "../src/lib/recommend"
import { loadReplay, newestFirst, rankOf, tally } from "./lib/recommender-replay"
import { recommendLearnedFor, scoreLearned, LEARNED_WEIGHTS } from "../src/lib/recommend-learned"

const DIR = resolve(__dirname, "../ml-data/recommender-pack")
const TOP = 10

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const line = (vals: unknown[]) => vals.map(csv).join(",")
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "n/a")

async function main() {
  const { items, byId, known, moments, rapid } = await loadReplay(prisma)

  // P01, P02, ... by first activity (an event or a listing).
  const first = new Map<string, number>()
  const seen = (u: string, t: Date) => { if (!first.has(u) || first.get(u)! > t.getTime()) first.set(u, t.getTime()) }
  known.forEach((e) => seen(e.user, e.at))
  items.forEach((i) => seen(i.owner, i.created))
  const order = [...first.entries()].sort((a, b) => a[1] - b[1]).map(([u]) => u)
  const width = String(order.length).length
  const label = new Map(order.map((u, i) => [u, `P${String(i + 1).padStart(Math.max(2, width), "0")}`]))
  const P = (u: string) => label.get(u) ?? "P?"

  // ── The replay ──
  const replay: string[] = [line(["person", "when", "listing", "title", "category", "kind", "candidates", "rank_learned", "rank_old_formula", "rank_newest_first", "hit_learned", "hit_old_formula", "hit_newest_first", "later_30pct"])]
  const hits = { learned: [0, 0], old: [0, 0], newest: [0, 0], random: [0, 0], n: [0, 0] }
  // Every moment's ranks, for the breakdown (2 Dec 2026): top 10 alone hides
  // how high the pick sat, and lumps first-time visitors (who can only get
  // "newest" and "popular") with people who have a history to learn from.
  const ranks: { l: number; o: number; nw: number; n: number; history: number; known: boolean }[] = []
  for (const m of moments) {
    const { e, cands, eng, ls, sig } = m
    const t = e.at
    const rL = rankOf(m, scoreLearned(cands, ls, eng, t))
    const rO = rankOf(m, scoreCandidates(cands, categoryAffinity(sig), eng, t))
    const rN = rankOf(m, newestFirst(cands))
    ranks.push({ l: rL, o: rO, nw: rN, n: cands.length, history: m.history, known: ls.knownOwners.has(byId.get(e.item)!.owner) })
    const later = m.later ? 1 : 0
    for (const s of later ? [0, 1] : [0]) {
      hits.n[s]++
      if (rL <= TOP) hits.learned[s]++
      if (rO <= TOP) hits.old[s]++
      if (rN <= TOP) hits.newest[s]++
      hits.random[s] += Math.min(1, TOP / cands.length)
    }
    const it = byId.get(e.item)!
    replay.push(line([P(e.user), t.toISOString(), it.id, it.title, it.category, e.kind, cands.length, rL, rO, rN, rL <= TOP ? 1 : 0, rO <= TOP ? 1 : 0, rN <= TOP ? 1 : 0, later]))
  }

  // ── Today's recommendations, through the live pipeline ──
  const now = new Date()
  const people = order.filter((u) => known.some((e) => e.user === u))
  const rec: string[] = [line(["person", "their_history", "rank", "listing", "title", "category", "posted", "score", "reason_shown", "from_owner_they_dealt_with"])]
  for (const u of people) {
    const { scored } = await recommendLearnedFor(prisma, u, now)
    const hist = [...tally(known.filter((e) => e.user === u).map((e) => byId.get(e.item)!.category)).entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join("; ")
    const dealt = new Set(known.filter((e) => e.user === u).map((e) => byId.get(e.item)!.owner))
    scored.slice(0, TOP).forEach((s, i) => {
      const it = byId.get(s.id)
      rec.push(line([P(u), hist, i + 1, s.id, it?.title, it?.category, it?.created.toISOString().slice(0, 10), s.score.toFixed(3),
        s.reason.code === "CATEGORY" ? `For your interest in ${s.reason.category}` : s.reason.code === "KNOWN" ? "From someone you traded with" : s.reason.code === "POPULAR" ? "Popular" : "New on Baylo",
        it && dealt.has(it.owner) ? "yes" : "no"]))
    })
  }

  // ── Raw data ──
  const inter = [line(["person", "listing", "kind", "when"]), ...known.map((e) => line([P(e.user), e.item, e.kind, e.at.toISOString()]))]
  const list = [line(["listing", "title", "owner", "category", "bracket", "posted", "status", "perishable"]),
    ...items.map((i) => line([i.id, i.title, P(i.owner), i.category, i.leaves === null ? "" : bracketOf(i.leaves), i.created.toISOString(), i.status, i.perishable ? "yes" : "no"]))]

  const kinds = tally(known.map((e) => e.kind))
  type R = (typeof ranks)[number]
  const groups: [string, R[]][] = [
    ["Everyone", ranks],
    ["People with history (3+ earlier actions)", ranks.filter((r) => r.history >= 3)],
    ["New people (under 3 earlier actions)", ranks.filter((r) => r.history < 3)],
    ["Picks from an owner they had dealt with", ranks.filter((r) => r.known)],
  ]
  const at = (rs: R[], f: (r: R) => number, k: number) => pct(rs.filter((r) => f(r) <= k).length, rs.length)
  const mrr = (rs: R[], f: (r: R) => number) => (rs.length ? (rs.reduce((a, r) => a + 1 / f(r), 0) / rs.length).toFixed(3) : "n/a")
  const median = (rs: R[], f: (r: R) => number) => { const v = rs.map(f).sort((a, b) => a - b); return v.length ? String(v[Math.floor((v.length - 1) / 2)]) : "n/a" }
  const methods: [string, (r: R) => number][] = [["Learned", (r) => r.l], ["Old formula", (r) => r.o], ["Newest first", (r) => r.nw]]
  const breakdown = groups.flatMap(([g, rs]) => [
    `### ${g} (${rs.length} moments)`,
    "",
    "| Method | Top 1 | Top 3 | Top 5 | Top 10 | Mean reciprocal rank | Median rank |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...methods.map(([m, f]) => `| ${m} | ${at(rs, f, 1)} | ${at(rs, f, 3)} | ${at(rs, f, 5)} | ${at(rs, f, 10)} | ${mrr(rs, f)} | ${median(rs, f)} |`),
    "",
  ])
  for (const [g, rs] of groups) {
    console.log(`[recommender] ${g} (${rs.length}): ` + methods.map(([m, f]) => `${m} top1 ${at(rs, f, 1)} top5 ${at(rs, f, 5)} top10 ${at(rs, f, 10)} MRR ${mrr(rs, f)}`).join(" | "))
  }
  const row = (name: string, k: keyof typeof hits, d = 0) => `| ${name} | ${k === "random" ? pct(hits.random[d], hits.n[d]) : pct((hits[k] as number[])[d], hits.n[d])} | ${k === "random" ? pct(hits.random[1], hits.n[1]) : pct((hits[k] as number[])[1], hits.n[1])} |`
  const readme = [
    "# Baylo recommender: data pack for the panel",
    "",
    `Generated ${now.toISOString().slice(0, 16).replace("T", " ")} UTC from the live database by \`npm run report:recommender\` (read-only).`,
    "",
    "## What the recommender does",
    "",
    "\"Picked for you\" on Home and Market ranks every available listing (not your own, not perishable) by a score:",
    "",
    "| Signal | Weight |",
    "|---|---:|",
    ...Object.entries(LEARNED_WEIGHTS).map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "The weights were learned from Baylo's own activity (a logistic model with every weight 0 or above, so each signal can only raise a listing). `recency` is how new the listing is (1 today, 0 after 14 days), `knownOwner` is 1 when you have dealt with the owner before, `popularity` counts offers, likes and comments in the last 14 days, and the `affinity` signals are the share of your activity in that listing's category.",
    "",
    "## The raw data",
    "",
    `- **interactions.csv**: ${known.length} interactions by ${people.length} people (${[...kinds.entries()].map(([k, n]) => `${n} ${k}s`).join(", ")}).`,
    `- **listings.csv**: ${items.length} listings with title, owner, category, bracket, date and status.`,
    "",
    "People are P01, P02, ... and cannot be traced back to accounts.",
    "",
    "## Is it accurate?",
    "",
    `**The test:** each of ${hits.n[0]} first engagements (someone liking, commenting on, offering on or trading for a listing for the first time) is replayed at that exact moment. Baylo ranks every listing that existed then using only what had happened before, and we check whether the listing the person actually picked was in their top ${TOP}. ${rapid} rapid "like everything" test likes were left out. The later 30% of moments came after the data the weights were fitted on.`,
    "",
    `| Method | Hit rate, top ${TOP} (all ${hits.n[0]}) | Later 30% only (${hits.n[1]}) |`,
    "|---|---:|---:|",
    row("**Learned recommender (live)**", "learned"),
    row("Old hand-set formula", "old"),
    row("Newest first (plain feed)", "newest"),
    row(`Random ${TOP}`, "random"),
    "",
    "## Breakdown",
    "",
    "Top 10 alone hides how HIGH the pick sat. Mean reciprocal rank scores 1 when the pick was first, 0.5 when second, 0.1 when tenth. New people have no history, so for them any recommender can only use how new and how popular a listing is.",
    "",
    ...breakdown,
    "## How to check it yourself",
    "",
    "1. Open **replay.csv**. Each row is one moment: who, when, which listing they picked, how many listings were on Baylo then, and the rank the recommender gave it. Filter `hit_learned = 1` to see the hits, `0` for the misses.",
    "2. Pick any row and check it against **interactions.csv**: everything that person did before `when` is what the score was built from.",
    "3. Open **recommendations-now.csv** for each person's current top 10, the score, the reason shown under the card, and their history (categories they engaged with) in the same row, to judge whether the picks fit.",
    "4. Re-run `npm run report:recommender` at any time: the numbers come from the live database, nothing is typed in by hand.",
    "",
    "Small data: Baylo is new, so the numbers will move as activity grows. Part of the recency weight reflects that the feed shows new listings first, so people saw them most.",
    "",
  ].join("\n")

  mkdirSync(DIR, { recursive: true })
  writeFileSync(resolve(DIR, "README.md"), readme)
  writeFileSync(resolve(DIR, "interactions.csv"), inter.join("\n") + "\n")
  writeFileSync(resolve(DIR, "listings.csv"), list.join("\n") + "\n")
  writeFileSync(resolve(DIR, "replay.csv"), replay.join("\n") + "\n")
  writeFileSync(resolve(DIR, "recommendations-now.csv"), rec.join("\n") + "\n")
  console.log(`[recommender] ${hits.n[0]} moments: learned ${pct(hits.learned[0], hits.n[0])}, old formula ${pct(hits.old[0], hits.n[0])}, newest first ${pct(hits.newest[0], hits.n[0])}, random ${pct(hits.random[0], hits.n[0])} (top ${TOP})`)
  console.log(`[recommender] wrote ml-data/recommender-pack/ (README.md, interactions.csv, listings.csv, replay.csv, recommendations-now.csv)`)
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
