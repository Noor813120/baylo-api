/**
 * A proper description for a standard listing when the owner leaves it blank
 * or writes only a few words (2 Dec 2026). Pure, no I/O.
 *
 * The panel asked to "enhance the description for Standard Item". Before, a
 * blank description was saved as a copy of the title, so the listing page
 * said "Electric fan" twice. Now the server writes it from what the listing
 * already knows, in plain sentences: the condition, what comes with it and
 * what the owner wants back. (Until 3 Dec 2026 it also wrote "Category: …",
 * "Bracket N on Baylo (N leaves)" and "Swap at a Baylo Safe Hub."; the
 * leaves value is never shown to other people, and the page shows the rest.) A description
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

const joinAnd = (xs: string[]) =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`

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
  // The rest as plain sentences (3 Dec 2026, john): what comes with it and
  // what the owner wants back. No "Category:" label, no bracket, never the
  // leaves value (other people are never shown it), and no Safe Hub line:
  // the page shows those itself.
  const included = (input.included ?? []).map((x) => x.trim()).filter(Boolean)
  if (included.length > 0) lines.push(`Comes with ${joinAnd(included)}.`)
  const wants = input.wantedItems?.trim().replace(/[.\s]+$/, "")
  if (wants) lines.push(`Open to ${wants} in exchange.`)
  return lines.join("\n")
}
