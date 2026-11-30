import prisma from "@/lib/prisma"
import { countReviewTags } from "@/lib/review-tags"

/**
 * Two profile numbers the app used to estimate from what it had loaded
 * (30 Nov 2026, no schema change):
 *
 *   stars        reviews per star over ALL of a person's reviews, for the
 *                split bars. The profile sends only the newest 20 reviews.
 *   achievements every badge earned, shown on the profile or not, so the
 *                badges row can say "N earned" instead of "N on show".
 */
export type StarCounts = Record<"1" | "2" | "3" | "4" | "5", number>

export async function loadProfileStats(userId: string): Promise<{
  stars: StarCounts
  achievements: number
  /** Review tags given to this person, most-given first (1 Dec 2026). */
  reviewTags: { tag: string; label: string; count: number }[]
}> {
  const [starRows, earnedRows, tagRows] = await Promise.all([
    prisma.review.groupBy({ by: ["rating"], where: { revieweeId: userId }, _count: { _all: true } }),
    prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT COUNT(*) AS n FROM "UserProgress"
      WHERE "type" = 'ACHIEVEMENT' AND "userId" = ${userId} AND "unlockedAt" IS NOT NULL
    `,
    // Only reviews that carry tags; most reviews will not.
    prisma.review.findMany({ where: { revieweeId: userId, NOT: { tags: { isEmpty: true } } }, select: { tags: true } }),
  ])
  const stars: StarCounts = { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 }
  for (const r of starRows) {
    const k = String(Math.round(r.rating)) as keyof StarCounts
    if (k in stars) stars[k] += r._count._all
  }
  return { stars, achievements: Number(earnedRows[0]?.n ?? 0), reviewTags: countReviewTags(tagRows) }
}
