/**
 * CALLED-OFF REASONS (1 Dec 2026, owner-approved Trade.cancelReason).
 *
 * Codes, never free text: the trade list says one short sentence per code, and
 * a reason is about the OTHER person often enough ("didn't show up") that a
 * typed one would be a place to insult them. The phone words each code from
 * the reader's side.
 */
export const TRADE_CANCEL_REASONS = [
  "NO_SHOW",
  "CHANGED_MIND",
  "NOT_AS_DESCRIBED",
  "NO_MEETUP",
  "TRADED_ELSEWHERE",
  "OTHER",
] as const
export type TradeCancelReason = (typeof TRADE_CANCEL_REASONS)[number]

export function cleanCancelReason(raw: unknown): TradeCancelReason | null {
  return typeof raw === "string" && (TRADE_CANCEL_REASONS as readonly string[]).includes(raw)
    ? (raw as TradeCancelReason)
    : null
}
