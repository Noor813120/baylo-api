/**
 * WHAT'S INCLUDED (1 Dec 2026, owner-approved column Item.included).
 *
 * The owner ticks what comes with a listing ("Charger", "Box") or types their
 * own. The listing shows it, and on the swap-code screen each trader ticks
 * off what the other's listing promised. Free text, so it is cleaned here:
 * trimmed, one space between words, no repeats (case ignored), at most
 * MAX_INCLUDED entries of MAX_INCLUDED_LENGTH characters.
 */
export const MAX_INCLUDED = 8
export const MAX_INCLUDED_LENGTH = 32

export function cleanIncluded(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of raw) {
    if (typeof value !== "string") continue
    const label = value.replace(/\s+/g, " ").trim().slice(0, MAX_INCLUDED_LENGTH)
    const key = label.toLowerCase()
    if (!label || seen.has(key)) continue
    seen.add(key)
    out.push(label)
    if (out.length === MAX_INCLUDED) break
  }
  return out
}
