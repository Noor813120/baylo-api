import { NextRequest, NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import { resolveSession } from "@/lib/api-auth"
import { revokeUserFamilies } from "@/lib/auth-tokens"
import prisma from "@/lib/prisma"
import { awardTaskAsync } from "@/lib/tasks"
import { parseBody, updateUserSchema, deleteUserSchema } from "@/lib/validation"
import { deleteAccount } from "./delete-account"
import { destroyIdImage } from "@/lib/id-verification-image"
import { isAllowedImageUrl } from "@/lib/safe-image-url"

export async function PATCH(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const parsed = await parseBody(req, updateUserSchema)
  if (!parsed.ok) return parsed.response
  const { name, bio, location, avatar, coverUrl, currentPassword, newPassword } = parsed.data

  const user = await prisma.user.findUnique({ where: { id: session.user.id } })
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 })

  const data: Record<string, unknown> = {}

  if (typeof name === "string") {
    const trimmed = name.trim()
    if (!trimmed) return NextResponse.json({ error: "Name cannot be empty" }, { status: 400 })
    data.name = trimmed
  }
  if (typeof bio === "string") data.bio = bio.trim() || null
  if (typeof location === "string") data.location = location.trim() || null
  // Avatar was accepted by the UI but dropped here, which made COMPLETE_PROFILE
  // unreachable for credentials users: the award below requires a non-empty
  // avatar, and no request could ever set one. Google users got theirs from the
  // OAuth profile and so were the only ones who could complete the task.
  if (typeof avatar === "string") {
    const next = avatar.trim() || null
    // A new avatar must be one of our Cloudinary uploads -- not an arbitrary URL
    // every viewer's phone would fetch (a tracking pixel, an internal host).
    // Unchanged is allowed, so a Google user's existing photo still round-trips.
    if (next && next !== user.avatar && !isAllowedImageUrl(next).ok) {
      return NextResponse.json({ error: "Avatar must be an uploaded image" }, { status: 400 })
    }
    data.avatar = next
  }
  // The profile cover (1 Dec 2026): same rule as the avatar, an upload of ours
  // or nothing. An empty string removes it.
  if (typeof coverUrl === "string") {
    const next = coverUrl.trim() || null
    if (next && next !== user.coverUrl && !isAllowedImageUrl(next).ok) {
      return NextResponse.json({ error: "Cover must be an uploaded image" }, { status: 400 })
    }
    data.coverUrl = next
  }

  if (newPassword) {
    // Length is enforced by passwordSchema before we get here.
    if (user.password) {
      if (!currentPassword) {
        return NextResponse.json({ error: "Current password is required" }, { status: 400 })
      }
      const valid = await bcrypt.compare(currentPassword, user.password)
      if (!valid) return NextResponse.json({ error: "Current password is incorrect" }, { status: 400 })
    }
    data.password = await bcrypt.hash(newPassword, 12)
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 })
  }

  // ── The identity lock (10 Dec 2026) ──────────────────────────────────────
  //
  // Once an ID is submitted (PENDING) or approved, the account's name is the
  // one the ID was checked against, and it stays that: otherwise a person could
  // rename themselves to the holder of somebody else's card, get it approved,
  // and rename back. A REJECTED submission does not lock it, because the fix
  // for a name mismatch is exactly to correct the name and send again. The
  // date of birth needs nothing here: no route edits it once set.
  //
  // A CONDITIONAL write, like /api/auth/date-of-birth: a findFirst-then-update
  // would let a submission committed in between slip past. The submit route
  // covers the other order (a rename during its OCR) by re-reading the name.
  const renaming = typeof data.name === "string" && data.name !== user.name
  let updated
  if (renaming) {
    const written = await prisma.user.updateMany({
      where: { id: user.id, idVerifications: { none: { status: { in: ["PENDING", "APPROVED"] } } } },
      data,
    })
    if (written.count === 0) {
      return NextResponse.json(
        {
          error: "Your name is locked once you have sent an ID for verification, so it always matches that ID. Contact support if it needs correcting.",
          code: "NAME_LOCKED_BY_ID",
        },
        { status: 409 },
      )
    }
    updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
  } else {
    updated = await prisma.user.update({ where: { id: user.id }, data })
  }

  // A new password signs out every OTHER device. This one stays: the caller
  // just proved the current password, and logging them out of the screen they
  // changed it on would be a punishment. session.sid is null on the web cookie
  // path, which keeps no phone session -- every refresh family goes.
  if (data.password) await revokeUserFamilies(user.id, session.sid)

  // COMPLETE_PROFILE is awarded the moment avatar, bio and location are all
  // filled in — one-time, enforced by the task unique constraint on LeafTransaction.
  const profileComplete =
    !!updated.avatar?.trim() && !!updated.bio?.trim() && !!updated.location?.trim()
  if (profileComplete) {
    awardTaskAsync(user.id, "COMPLETE_PROFILE", "", {
      description: "Task reward: completed your profile",
    })
  }

  return NextResponse.json({
    name: updated.name,
    bio: updated.bio,
    location: updated.location,
    avatar: updated.avatar,
    coverUrl: updated.coverUrl,
  })
}

/**
 * DELETE /api/user — the account deletion Google Play requires.
 *
 * See ./delete-account.ts for why this anonymises rather than removes the row:
 * the Leaf ledger cascades from User, and destroying it would break
 * SUM(User.leaves) == SUM(LeafTransaction.amount).
 */
export async function DELETE(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // A typed confirmation plus, for password accounts, the password itself.
  // Deletion is irreversible, so a stray DELETE must not be able to trigger it.
  const parsed = await parseBody(req, deleteUserSchema)
  if (!parsed.ok) return parsed.response

  const outcome = await deleteAccount(session.user.id, parsed.data.password)
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status })
  }

  // Any ID photo still awaiting review, destroyed AFTER the deletion has
  // committed. Deliberately not inside deleteAccount()'s transaction: a
  // Cloudinary round trip in there would hold the transaction open against a
  // third party, and a third party having a bad afternoon would roll back a
  // deletion the user asked for. Best-effort, and each call is already
  // non-throwing — the deletion is not being undone over a stuck file.
  for (const publicId of outcome.pendingIdImages) {
    await destroyIdImage(publicId)
  }

  return NextResponse.json({ deleted: true, ...outcome.summary })
}
