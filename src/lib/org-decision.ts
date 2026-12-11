import type { Prisma } from "@/generated/prisma/client"
import { writeAudit } from "@/lib/moderation"
import { ORG_WELCOME_LEAVES } from "@/lib/task-constants"
import { ORG_REJECTION_FIX, type OrgRejectionReason } from "@/lib/organizations"

/**
 * One shop decision: the status flip, the once-only welcome grant, the audit
 * row and the owner's notification, written in the caller's transaction.
 *
 * Moved out of POST /api/admin/organizations/[id] (11 Dec 2026) so the
 * automatic check makes exactly the same decision an admin used to: read that
 * route's header for why these move together. The Cloudinary destroy of any
 * stored document stays with the caller, after the commit.
 *
 * Conditional on the row still being PENDING; `moved: false` means somebody
 * else decided it first.
 */
export async function applyOrgDecision(
  tx: Prisma.TransactionClient,
  input: {
    org: { id: string; name: string; orgUserId: string; ownerId: string }
    verify: boolean
    rejectionReason?: OrgRejectionReason
    /** The admin, or for the automatic check the owner who sent the document. */
    actorId: string
    reason: string
    /** Extra audit detail (the automatic check puts its findings here). */
    detail?: Record<string, unknown>
    now?: Date
  },
): Promise<{ moved: boolean; welcomeLeaves: number }> {
  const { org, verify } = input
  const now = input.now ?? new Date()
  const updated = await tx.organization.updateMany({
    where: { id: org.id, verificationStatus: "PENDING" },
    data: {
      verificationStatus: verify ? "VERIFIED" : "REJECTED",
      rejectionReason: verify ? null : input.rejectionReason,
      reviewedById: input.actorId,
      reviewedAt: now,
      // Nothing may render a stored document once decided; the public id
      // survives as the delete key.
      businessDocUrl: null,
    },
  })
  if (updated.count !== 1) return { moved: false, welcomeLeaves: 0 }

  // The verified-MSME welcome grant, to the shop's own balance, once ever:
  // the ledger row itself is the guard (see the admin route's header).
  let welcomeLeaves = 0
  if (verify && ORG_WELCOME_LEAVES > 0) {
    const alreadyPaid = await tx.leafTransaction.findFirst({
      where: { userId: org.orgUserId, type: "SIGNUP_GRANT" },
      select: { id: true },
    })
    if (!alreadyPaid) {
      await tx.user.update({
        where: { id: org.orgUserId },
        data: {
          leaves: { increment: ORG_WELCOME_LEAVES },
          lifetimeLeaves: { increment: ORG_WELCOME_LEAVES },
        },
      })
      await tx.leafTransaction.create({
        data: {
          userId: org.orgUserId,
          type: "SIGNUP_GRANT",
          amount: ORG_WELCOME_LEAVES,
          description: "Verified MSME welcome grant",
          eventAt: now,
        },
      })
      welcomeLeaves = ORG_WELCOME_LEAVES
    }
  }

  await writeAudit(tx, {
    actorId: input.actorId,
    action: verify ? "ORGANIZATION_VERIFIED" : "ORGANIZATION_REJECTED",
    targetType: "ORGANIZATION",
    targetId: org.id,
    reason: input.reason,
    detail: {
      organizationName: org.name,
      orgUserId: org.orgUserId,
      ...(verify ? { welcomeLeaves } : { rejectionReason: input.rejectionReason }),
      ...input.detail,
    },
  })

  // To the human owner, never the backing row; no actorId, so the owner does
  // not learn which moderator handled it. Reuses the ID notification types
  // (no new enum values); entityType says which document this was.
  await tx.notification.create({
    data: {
      userId: org.ownerId,
      type: verify ? "ID_VERIFICATION_APPROVED" : "ID_VERIFICATION_REJECTED",
      message: verify
        ? `${org.name} is now a verified organisation. The badge is on your profile` +
          (welcomeLeaves > 0 ? `, and ${welcomeLeaves} welcome points are in the shop's balance.` : ".")
        : ORG_REJECTION_FIX[input.rejectionReason ?? "NOT_A_BUSINESS_DOCUMENT"],
      entityType: "organization",
      entityId: org.id,
      link: `/admin/organizations/${org.id}`,
    },
  })

  return { moved: true, welcomeLeaves }
}
