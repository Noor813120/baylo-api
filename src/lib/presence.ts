/**
 * ONLINE DOTS AND "ACTIVE NOW" (1 Dec 2026, owner-approved column
 * User.lastSeenAt, stamped by resolveSession() at most once a minute).
 *
 * The server sends the timestamp and nothing else; the phone decides what
 * "now" means (ONLINE_WINDOW_MS in the app) so the two cannot disagree about a
 * label that would otherwise be computed twice.
 *
 * A shop's backing account never signs in itself, so a shop is as active as
 * its owner: pass `organization.owner.lastSeenAt` in the select and this
 * prefers it.
 */
export const PRESENCE_SELECT = {
  lastSeenAt: true,
  organization: { select: { owner: { select: { lastSeenAt: true } } } },
} as const

export function lastSeenIso(row: {
  lastSeenAt?: Date | null
  organization?: { owner?: { lastSeenAt: Date | null } | null } | null
}): string | null {
  const at = row.organization?.owner?.lastSeenAt ?? row.lastSeenAt ?? null
  return at ? at.toISOString() : null
}
