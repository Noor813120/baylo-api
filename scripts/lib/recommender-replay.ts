// The recommender replay, shared by scripts/recommender-pack.ts and
// scripts/tune-recommender.ts (2 Dec 2026). READ-ONLY.
//
// Every first engagement (a like, comment, offer or trade on a listing that
// person had not touched before) becomes a MOMENT: every listing on Baylo at
// that time (not theirs, not perishable) is a candidate, and the person's
// signals and each listing's popularity are rebuilt from what had happened
// BEFORE it. Rapid "like everything" test likes (under 10 s apart) are left
// out. The later 30% of moments (by time) are the held-out test set.
import type { PrismaClient } from "@/generated/prisma/client"
import { POPULARITY_WINDOW_DAYS, type Candidate, type Engagement, type Signal } from "../../src/lib/recommend"
import type { LearnedSignals } from "../../src/lib/recommend-learned"

const DAY = 86_400_000

export type Kind = "like" | "comment" | "offer" | "trade"
export interface Ev { user: string; item: string; kind: Kind; at: Date }
export interface It { id: string; owner: string; title: string; category: string; leaves: number | null; created: Date; status: string; perishable: boolean }
export interface Moment {
  e: Ev
  cands: Candidate[]
  eng: Map<string, Engagement>
  /** For the learned ranker. */
  ls: LearnedSignals
  /** For the old hand-set formula. */
  sig: Signal[]
  /** How many actions the person had taken before this moment. */
  history: number
  /** True for the later 30% of moments: held out from tuning. */
  later: boolean
}

export const tally = (cats: string[]) => {
  const m = new Map<string, number>()
  for (const c of cats) m.set(c, (m.get(c) ?? 0) + 1)
  return m
}

export async function loadReplay(prisma: PrismaClient) {
  const [likes, comments, offers, trades, rows] = await Promise.all([
    prisma.like.findMany({ select: { userId: true, postId: true, createdAt: true } }),
    prisma.comment.findMany({ select: { userId: true, postId: true, createdAt: true } }),
    prisma.trade.findMany({ where: { offerStatus: { not: null } }, select: { senderId: true, requestedItemId: true, createdAt: true } }),
    prisma.trade.findMany({
      where: { status: "COMPLETED" },
      select: { senderId: true, receiverId: true, offeredItemId: true, requestedItemId: true, completedAt: true, tradeCreatedAt: true },
    }),
    prisma.item.findMany({ select: { id: true, userId: true, title: true, category: true, valueLeaves: true, createdAt: true, status: true, isPerishable: true } }),
  ])
  const items: It[] = rows.map((i) => ({ id: i.id, owner: i.userId, title: i.title, category: i.category, leaves: i.valueLeaves, created: i.createdAt, status: i.status, perishable: i.isPerishable }))
  const byId = new Map(items.map((i) => [i.id, i]))

  const evs: Ev[] = [
    ...likes.map((l) => ({ user: l.userId, item: l.postId, kind: "like" as const, at: l.createdAt })),
    ...comments.map((c) => ({ user: c.userId, item: c.postId, kind: "comment" as const, at: c.createdAt })),
    ...offers.map((o) => ({ user: o.senderId, item: o.requestedItemId, kind: "offer" as const, at: o.createdAt })),
    ...trades.flatMap((t) => {
      const at = t.completedAt ?? t.tradeCreatedAt
      if (!at) return []
      // Each side RECEIVED the other's item: that is what they wanted.
      const out: Ev[] = [{ user: t.senderId, item: t.requestedItemId, kind: "trade", at }]
      if (t.offeredItemId) out.push({ user: t.receiverId, item: t.offeredItemId, kind: "trade", at })
      return out
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime())
  const known = evs.filter((e) => byId.has(e.item))

  // First engagements, minus rapid test likes.
  const lastLike = new Map<string, number>()
  const touched = new Set<string>()
  const firsts: { e: Ev; rapid: boolean }[] = []
  for (const e of known) {
    let rapid = false
    if (e.kind === "like") {
      const prev = lastLike.get(e.user)
      rapid = prev !== undefined && e.at.getTime() - prev < 10_000
      lastLike.set(e.user, e.at.getTime())
    }
    const key = `${e.user}|${e.item}`
    if (touched.has(key)) continue
    touched.add(key)
    if (byId.get(e.item)!.owner === e.user) continue
    firsts.push({ e, rapid })
  }
  const used = firsts.filter((m) => !m.rapid)
  const cut = Math.floor(used.length * 0.7)

  const cat = (x: Ev) => byId.get(x.item)!.category
  const moments: Moment[] = []
  used.forEach(({ e }, idx) => {
    const t = e.at
    const before = known.filter((x) => x.user === e.user && x.at < t)
    const cands: Candidate[] = items
      .filter((i) => i.created <= t && i.owner !== e.user && !i.perishable)
      .map((i) => ({ id: i.id, category: i.category, createdAt: i.created, ownerId: i.owner }))
    if (!cands.some((c) => c.id === e.item)) return // a perishable, or posted after (clock skew)
    const since = t.getTime() - POPULARITY_WINDOW_DAYS * DAY
    const eng = new Map<string, Engagement>()
    for (const x of known) {
      if (x.at >= t || x.at.getTime() < since || x.kind === "trade") continue
      const g = eng.get(x.item) ?? { offers: 0, likes: 0, comments: 0 }
      if (x.kind === "offer") g.offers++
      else if (x.kind === "like") g.likes++
      else g.comments++
      eng.set(x.item, g)
    }
    const own = items.filter((i) => i.owner === e.user && i.created < t)
    const ls: LearnedSignals = {
      likes: tally(before.filter((x) => x.kind === "like").map(cat)),
      comments: tally(before.filter((x) => x.kind === "comment").map(cat)),
      offers: tally(before.filter((x) => x.kind === "offer").map(cat)),
      trades: tally(before.filter((x) => x.kind === "trade").map(cat)),
      own: tally(own.map((i) => i.category)),
      totalEvents: before.length,
      ownCount: own.length,
      knownOwners: new Set(before.map((x) => byId.get(x.item)!.owner).filter((o) => o !== e.user)),
    }
    const sig: Signal[] = [
      ...before.filter((x) => x.kind === "trade").map((x) => ({ kind: "completedTrade" as const, category: cat(x) })),
      ...before.filter((x) => x.kind === "offer").map((x) => ({ kind: "offerSent" as const, category: cat(x) })),
      ...before.filter((x) => x.kind === "like").map((x) => ({ kind: "like" as const, category: cat(x) })),
      ...own.map((i) => ({ kind: "ownListing" as const, category: i.category })),
    ]
    moments.push({ e, cands, eng, ls, sig, history: before.length, later: idx >= cut })
  })

  return { items, byId, known, moments, rapid: firsts.length - used.length }
}

/** 1-based rank of the engaged listing in a ranked list. */
export const rankOf = (m: Moment, list: readonly { id: string }[]) => list.findIndex((s) => s.id === m.e.item) + 1

/** Newest first: the plain feed's order. */
export const newestFirst = (cands: readonly Candidate[]) =>
  [...cands].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
