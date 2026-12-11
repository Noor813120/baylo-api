import { NextRequest } from "next/server"
import { z } from "zod"
import prisma from "@/lib/prisma"
import { requireRole } from "@/lib/api-auth"
import { ok, notFound, conflict } from "@/lib/v1/envelope"
import { parseJsonBody } from "@/lib/v1/body"
import { destroyOrgDocument } from "@/lib/org-document"
import { ORG_REJECTION_REASONS } from "@/lib/organizations"
import { applyOrgDecision } from "@/lib/org-decision"

export const dynamic = "force-dynamic"

/**
 * POST /api/admin/organizations/[id] — verify or reject one business document.
 *
 * The exact shape of /api/admin/id-verification/[id], deliberately, because it
 * is the same job on a different document and the two are worked from the same
 * queue. Read that route's header for the full reasoning; the two rules it
 * establishes hold here unchanged:
 *
 *   THE THREE THINGS THAT MOVE TOGETHER — the decision, the audit row and the
 *   notification, in ONE transaction. A decision without its audit row is
 *   indistinguishable from abuse, and a decision the applicant is never told
 *   about is one they discover by wondering why the badge never appeared.
 *
 *   AND THE ONE THAT DOES NOT — the Cloudinary destroy is after the commit. A
 *   decision must not fail because a third party is having a bad afternoon, so
 *   the commit nulls `businessDocUrl` (nothing can render it from that moment)
 *   while KEEPING `businessDocPublicId`, which is the delete key. A decided row
 *   with a non-null public id is exactly the retry set, which is what the
 *   @@index([verificationStatus, businessDocPublicId]) is for and what
 *   sweepUndeletedOrgDocuments() reads off the queue page.
 *
 * ── WHAT REJECTION DOES NOT DO ──────────────────────────────────────────────
 *
 * It does not delete the organisation, suspend it, or hide its listings. A
 * REJECTED org keeps trading exactly as a PENDING one does, and the listings
 * it already has stay up; what it loses is the checkmark it never had. That is the whole difference between this gate
 * and the ID gate, and it is deliberate: an ID verifies a PERSON and unlocks
 * the right to post at all, while this verifies a CLAIM ABOUT A BUSINESS and
 * unlocks a badge. Refusing a badge is not grounds to take away an account,
 * and a rejection that silently removed somebody's livelihood because a
 * photograph of a permit was blurry would be a far worse error than a missing
 * checkmark.
 *
 * There is no attempt cap for the same reason. An applicant may fix the photo
 * and ask again; nothing is at stake that a cap would protect.
 *
 * WHAT BOTH NON-VERIFIED STATES DO COST (24 Sep 2026): posting AS the org.
 * POST /api/items refuses a PENDING or REJECTED org outright, whatever the
 * staff member's own ID says. See orgPostingRefusal() in @/lib/organizations,
 * which is also where the reason vocabulary below now lives.
 */

const decisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("verify"),
    // REQUIRED, and not defaulted, matching AdminAction.reason. An optional
    // reason is a reason nobody fills in.
    reason: z.string().trim().min(3).max(500),
  }),
  z.strictObject({
    decision: z.literal("reject"),
    reason: z.string().trim().min(3).max(500),
    rejectionReason: z.enum(ORG_REJECTION_REASONS),
  }),
])

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // ADMIN, matching every other route under /api/admin. MODERATOR exists in
  // the Role enum but was removed from the runtime checks (e8dfd3f) and
  // ROLE_RANK does not map it, so naming it here would not compile and would
  // not mean anything if it did.
  const gate = await requireRole("ADMIN")
  if (gate.response) return gate.response
  const actor = gate.actor

  const { id } = await params

  const parsedBody = await parseJsonBody(req, decisionSchema)
  if (!parsedBody.ok) return parsedBody.response
  const body = parsedBody.data

  const row = await prisma.organization.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      orgUserId: true,
      verificationStatus: true,
      businessDocPublicId: true,
      ownerId: true,
    },
  })
  if (!row) return notFound("Organisation not found")

  // Conditional on still being PENDING, so two moderators opening the same row
  // produce one decision and one conflict rather than two audit rows that
  // disagree. The same guard the ID route uses.
  if (row.verificationStatus !== "PENDING") {
    return conflict(`This organisation has already been ${row.verificationStatus.toLowerCase()}.`)
  }

  const verify = body.decision === "verify"
  const now = new Date()

  // The decision, the once-only welcome grant, the audit row and the
  // notification, in one transaction. Shared with the automatic check
  // (11 Dec 2026); see applyOrgDecision() in @/lib/org-decision.
  const moved = await prisma.$transaction((tx) =>
    applyOrgDecision(tx, {
      org: { id: row.id, name: row.name, orgUserId: row.orgUserId, ownerId: row.ownerId },
      verify,
      rejectionReason: verify ? undefined : body.rejectionReason,
      actorId: actor.id,
      reason: body.reason,
      now,
    }),
  )

  if (!moved.moved) {
    return conflict("Somebody else decided this one first.")
  }

  // ── Outside the transaction, on purpose. See the header. ───────────────────

  let documentDeleted = false
  if (row.businessDocPublicId) {
    documentDeleted = await destroyOrgDocument(row.businessDocPublicId)
    await prisma.organization.update({
      where: { id: row.id },
      data: documentDeleted
        ? { businessDocPublicId: null, docDeletedAt: new Date(), docDeleteFailedAt: null }
        : { docDeleteFailedAt: new Date() },
    })
    if (!documentDeleted) {
      console.error(
        `[organizations] document destroy failed for ${row.id}; left for sweepUndeletedOrgDocuments()`,
      )
    }
  }

  return ok({
    id: row.id,
    verificationStatus: verify ? "VERIFIED" : "REJECTED",
    rejectionReason: verify ? null : body.rejectionReason,
    welcomeLeaves: moved.welcomeLeaves,
    documentDeleted,
  })
}
