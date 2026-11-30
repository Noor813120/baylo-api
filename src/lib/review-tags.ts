/**
 * REVIEW TAGS (1 Dec 2026, owner-approved column Review.tags).
 *
 * The quick tags a trader can pick with the stars. Stored as these CODES, so
 * the wording can change without rewriting rows and nobody can store free
 * text in a field the profile counts. Labels are sent with every response, so
 * the phone never compiles them in.
 */
export const REVIEW_TAGS = ["ON_TIME", "AS_DESCRIBED", "FRIENDLY", "EASY_TO_TALK_TO"] as const
export type ReviewTag = (typeof REVIEW_TAGS)[number]

export const REVIEW_TAG_LABEL: Record<ReviewTag, string> = {
  ON_TIME: "On time",
  AS_DESCRIBED: "Item as described",
  FRIENDLY: "Friendly",
  EASY_TO_TALK_TO: "Easy to talk to",
}

/** Known codes only, each once, in REVIEW_TAGS order. Anything else is dropped. */
export function cleanReviewTags(raw: unknown): ReviewTag[] {
  if (!Array.isArray(raw)) return []
  const picked = new Set(raw.filter((t): t is string => typeof t === "string"))
  return REVIEW_TAGS.filter((t) => picked.has(t))
}

/** Tag counts over a set of reviews, most-given first, zero counts left out. */
export function countReviewTags(rows: { tags: string[] }[]): { tag: ReviewTag; label: string; count: number }[] {
  const counts = new Map<ReviewTag, number>()
  for (const r of rows) for (const t of cleanReviewTags(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1)
  return REVIEW_TAGS.filter((t) => counts.has(t))
    .map((t) => ({ tag: t, label: REVIEW_TAG_LABEL[t], count: counts.get(t)! }))
    .sort((a, b) => b.count - a.count)
}
