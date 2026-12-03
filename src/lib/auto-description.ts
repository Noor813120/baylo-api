/**
 * A proper description for a standard listing when the owner leaves it blank
 * or writes only a few words (2 Dec 2026). Pure, no I/O.
 *
 * The panel asked to "enhance the description for Standard Item". Before, a
 * blank description was saved as a copy of the title, so the listing page
 * said "Electric fan" twice. Now the server writes it from what the listing
 * already knows: the title and the condition in plain words. (Until 3 Dec
 * 2026 it also listed the category, the bracket with its leaves value, what
 * comes with it and what the owner wants back; the page shows those itself.) A description
 * of 20 characters or more is the owner's own and is kept exactly as typed;
 * a shorter one is kept after the title and the details follow it.
 *
 * Perishables are not touched: their page shows the amount and the closing
 * time instead, and they keep the old title fallback.
 */

/** Under this many characters, the owner's text is a start, not a description. */
export const SHORT_DESCRIPTION = 20

const CONDITION_LINE: Record<string, string> = {
  NEW: "Brand new and unused.",
  LIKE_NEW: "Like new: used only a few times, with no visible wear.",
  GOOD: "In good condition, with light signs of use. Works as it should.",
  FAIR: "In fair condition: it shows wear, but it is fully usable.",
  POOR: "In poor condition: heavy wear or damage. Best for parts or repair.",
}

export interface DescriptionInput {
  title: string
  description?: string | null
  category: string
  condition: string
  valueLeaves?: number | null
  included?: readonly string[]
  wantedItems?: string | null
}

const sentence = (s: string) => {
  const t = s.trim()
  return /[.!?]$/.test(t) ? t : `${t}.`
}

/** The description to save for a standard listing. */
export function describeListing(input: DescriptionInput): string {
  // App builds before 2 Dec 2026 send the TITLE as the description when the
  // box is left empty. That is a blank box, not the owner's words: without
  // this a title of 20 characters or more was saved as the whole description,
  // and a shorter one came out as "Water bottle. Water bottle."
  const typed = input.description?.trim() ?? ""
  const own = typed.toLowerCase() === input.title.trim().toLowerCase() ? "" : typed
  if (own.length >= SHORT_DESCRIPTION) return own

  const lines: string[] = []
  lines.push(own ? `${sentence(input.title)} ${sentence(own)}` : sentence(input.title))
  const cond = CONDITION_LINE[input.condition]
  if (cond) lines.push(cond)
  // Nothing else (3 Dec 2026, john): the listing page already shows the
  // category, the bracket, "Comes with", "Looking for" and the Safe Hubs on
  // their own, so the text repeated them, and "(520 leaves)" told everyone
  // the value, which other people are never shown.
  return lines.join("\n")
}
