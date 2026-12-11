import { NextRequest } from "next/server"
import { resolveSession } from "@/lib/api-auth"
import prisma from "@/lib/prisma"
import { enforceRateLimit } from "@/lib/rate-limit-config"
import { sanitizeImage } from "@/lib/image-sanitize"
import { writeAudit } from "@/lib/moderation"
import { ok, unauthenticated, invalid, conflict, forbidden, fail } from "@/lib/v1/envelope"
import {
  ID_TYPES,
  ID_TYPE_LABEL,
  MAX_ID_NUMBER_LENGTH,
  MAX_ID_SUBMISSIONS,
  MIN_ID_NUMBER_LENGTH,
  REJECTION_LABEL,
  REJECTION_REASONS,
  devAutoApprove,
  hashIdNumber,
  loadIdVerificationState,
  nextTryLine,
  normaliseIdNumber,
  nearIdNumberHashes,
  findSameIdentityAccounts,
  REJECTION_FIX,
  toWireRejectionReason,
  type RejectionReasonWire,
  publicIdVerification,
  toDbIdType,
  type IdTypeWire,
} from "@/lib/id-verification"
import { destroyIdImage, uploadIdImage } from "@/lib/id-verification-image"
import { autoCheckEnabled, runIdAutoCheck } from "@/lib/id-auto-verify"
import { cardCheckEnabled, runCardCheck, type CardCheck } from "@/lib/id-card-check"
import type { AutoCheckResult } from "@/lib/id-auto-check"

export const dynamic = "force-dynamic"
// The automatic ID check reads the photo with OCR (about 1–3 s, longer on a
// cold start); its own limit is 30 s.
export const maxDuration = 60

/**
 * /api/v1/id-verification — submit a government ID, and read where yours stands.
 *
 * The user-facing half of the gate described in @/lib/id-verification. The
 * admin half is /api/admin/id-verification/[id].
 *
 * MULTIPART, NOT JSON, AND NOT A TWO-STEP UPLOAD. Every other image in this app
 * goes through POST /api/upload first and arrives here as a URL, and that shape
 * is wrong for this one in a way that matters: /api/upload writes PUBLIC assets
 * to the `baylo` folder, so an ID routed through it would be world-readable at
 * a guessable URL for the whole time it sat in the review queue — and would
 * stay readable if the submission was then abandoned and no row was ever
 * created to point at it. The file arrives in this request, goes straight to an
 * `authenticated`-type Cloudinary asset, and its public_id is written to the
 * row in the same handler. There is no window in which an uploaded ID exists
 * with nothing tracking it.
 *
 * The UPLOAD LIMITS are still the shared ones — enforceRateLimit("upload"), the
 * 10 MB ceiling, and sanitizeImage() for the metadata strip. Same budget, same
 * decoder, different destination.
 */

const MAX_IMAGE_BYTES = 10 * 1024 * 1024

// ── GET: where do I stand? ───────────────────────────────────────────────────

/**
 * The state, plus everything the submission screen needs to render itself.
 *
 * The vocabulary travels WITH the state rather than being compiled into the
 * client. A shipped mobile build that hard-codes the seven ID types is a build
 * that has to be replaced through the Play Store the day an eighth is accepted
 * or a seventh is withdrawn; served here, that is a server deploy.
 */
export async function GET() {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()

  const state = await loadIdVerificationState(session.user.id)

  return ok({
    ...publicIdVerification(state),
    idTypes: ID_TYPES.map((t) => ({ value: t, label: ID_TYPE_LABEL[t] })),
    rejectionReasons: REJECTION_REASONS.map((r) => ({ value: r, label: REJECTION_LABEL[r] })),
    // The number can be left out and is read off the photo (10 Dec 2026).
    // False while the automatic check is off: then it must be typed.
    numberFromPhoto: autoCheckEnabled() && !devAutoApprove(),
    limits: {
      maxAttempts: MAX_ID_SUBMISSIONS,
      maxImageBytes: MAX_IMAGE_BYTES,
      minIdNumberLength: MIN_ID_NUMBER_LENGTH,
      maxIdNumberLength: MAX_ID_NUMBER_LENGTH,
    },
  })
}

// ── POST: submit ─────────────────────────────────────────────────────────────

/**
 * POST /api/v1/id-verification — one submission.
 *
 * THE ORDER OF THE CHECKS IS THE DESIGN. Everything that can refuse the request
 * runs BEFORE the image is uploaded, so a refused submission never puts a
 * photograph of a government ID onto a third party's servers:
 *
 *   401  no session
 *   429  the shared upload budget
 *   409  already verified — nothing to do
 *   409  a submission is already pending
 *   403  three attempts used in the last 7 days  (ID_ATTEMPT_WINDOW_DAYS)
 *   400  bad idType / ID number / missing file / too large / not an image
 *   409  that ID number is live on another account (the uniqueness rule)
 *        (a number READ OFF THE PHOTO is checked after the read, below, and
 *        a photo whose number cannot be read is a 400 ID_NUMBER_UNREADABLE)
 *   503  the automatic check could not run        (ID_CHECK_UNAVAILABLE)
 *   409  another verified account has this name and birth date
 *                                                 (ID_SAME_IDENTITY)
 *   ---- only now is anything uploaded ----
 *   409  lost the race for the ID number          (the unique index)
 *   409  name or date of birth changed during the check (the row is undone)
 *
 * The last one is the same refusal as the seventh, reached a different way. The
 * pre-check is a courtesy that gives a good error without an upload; the unique
 * index is what actually enforces it, because two accounts can pass the
 * pre-check in the same millisecond and only one row can win. An upload made in
 * a lost race is destroyed before the response is written — the one place in
 * this file where an image exists without a row, and it lives for milliseconds.
 */
export async function POST(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()
  const userId = session.user.id

  // Before formData(). The body is buffered into memory by that call, so a
  // limit applied afterwards has already paid the cost it was meant to avoid —
  // the same note /api/upload carries, and the same shared budget.
  // Returned verbatim, in the limiter's own bare shape rather than the v1
  // envelope — the same thing /api/v1/blocks, /reports, /like and /comments do.
  // The Retry-After header is the part clients actually use, and it survives.
  const limited = enforceRateLimit("upload", userId)
  if (limited) return limited

  const state = await loadIdVerificationState(userId)

  if (state.verified) {
    return conflict(
      state.grandfathered
        ? "This account was verified when ID checks launched. There is nothing to submit."
        : "Your ID is already approved.",
      { idVerification: publicIdVerification(state) },
    )
  }

  if (state.status === "pending") {
    return conflict(
      "You already have an ID under review. We usually get to it within a day.",
      { idVerification: publicIdVerification(state) },
    )
  }

  // The cap: three in the last ID_ATTEMPT_WINDOW_DAYS days. A count over
  // durable rows, not the in-memory limiter, so it holds across restarts.
  // Since 11 Dec 2026 nothing goes to an admin, so the answer is a date, not
  // "contact support".
  if (state.attemptsRemaining <= 0) {
    return forbidden(
      `You have used all ${MAX_ID_SUBMISSIONS} ID attempts for now. ${nextTryLine(state.nextAttemptAt)}`,
      { rule: "ID_VERIFICATION_ATTEMPTS_EXHAUSTED", nextAttemptAt: state.nextAttemptAt, idVerification: publicIdVerification(state) },
    )
  }

  // ── The body ───────────────────────────────────────────────────────────────

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return invalid("Send this as multipart/form-data with idType, idNumber and file.")
  }

  const idTypeRaw = String(form.get("idType") ?? "")
  if (!(ID_TYPES as readonly string[]).includes(idTypeRaw)) {
    return invalid(`"${idTypeRaw}" is not an ID type we accept.`)
  }
  const idType = idTypeRaw as IdTypeWire

  // The number is OPTIONAL when the automatic check runs (10 Dec 2026): left
  // out, it is read off the photo (extractIdNumber in @/lib/id-auto-check)
  // and everything below runs on that. A typed number still works exactly as
  // before, which is also what an app built before this change sends.
  const devApprove = devAutoApprove()
  const typedRaw = String(form.get("idNumber") ?? "").trim()
  const typed = typedRaw.length > 0
  if (!typed && (devApprove || !autoCheckEnabled())) {
    return invalid("Type the number printed on the ID.", { rule: "ID_NUMBER_REQUIRED" })
  }
  if (typed) {
    const normalised = normaliseIdNumber(typedRaw)
    if (normalised.length < MIN_ID_NUMBER_LENGTH || normalised.length > MAX_ID_NUMBER_LENGTH) {
      return invalid(
        `Enter the number printed on the ID — between ${MIN_ID_NUMBER_LENGTH} and ${MAX_ID_NUMBER_LENGTH} letters and digits.`,
      )
    }
  }

  const file = form.get("file")
  if (!(file instanceof File)) return invalid("Attach a photo of the ID.")
  if (file.size > MAX_IMAGE_BYTES) return invalid("The photo must be under 10 MB.")

  // The client's declared MIME type is not consulted. sanitizeImage() decodes
  // the actual bytes — that is the content check — and re-encodes them WITHOUT
  // metadata. On this route that strip is doing more work than usual: a photo
  // of an ID is taken at home, and a phone camera writes the coordinates of
  // wherever it was taken into the file.
  let sanitized: { buffer: Buffer }
  try {
    sanitized = await sanitizeImage(Buffer.from(await file.arrayBuffer()))
  } catch {
    return invalid("That file is not an image we can read. Send a JPEG or PNG photo.")
  }

  // ── The uniqueness rule, checked before anything is uploaded ───────────────
  //
  // THE PLAINTEXT NUMBER STOPS HERE. It exists in the request body (or, read
  // off the photo, in memory) and in these variables, and from here on only
  // the digest travels: not into the row, not into the response, not into a
  // log line.
  //
  // Deliberately the SAME message whether the live claim belongs to a
  // stranger or to this user's own earlier row. Saying "that ID is already
  // registered to another account" would turn this endpoint into an oracle
  // that answers "is this ID number on Baylo?" for any number somebody cares
  // to type — which is exactly the lookup a person holding a stolen wallet
  // would want.
  const alreadyRegistered = () =>
    conflict(
      "That ID number is already registered. Each government ID can verify one account.",
      { rule: "ID_ALREADY_REGISTERED" },
    )

  // A typed number is checked here, before the photo is read. A number read
  // off the photo is checked once it has been read, below; nothing is
  // uploaded before either check.
  if (typed) {
    const claimed = await prisma.idVerification.findUnique({
      where: { claimKey: hashIdNumber(typedRaw) },
      select: { id: true },
    })
    if (claimed) return alreadyRegistered()
  }

  // ── The automatic check (29 Nov 2026; every case automatic 11 Dec 2026) ──
  //
  // The system decides; nothing waits for an admin (@/lib/id-auto-check):
  //   approved by the check                   → APPROVED, now
  //   refused                                 → REJECTED with the reason, now,
  //                                             the last try included: after
  //                                             three, a try comes back after
  //                                             ID_ATTEMPT_WINDOW_DAYS days
  //   the check could not run                 → 503, nothing written, no try
  //                                             spent: "try again in a few
  //                                             minutes"
  //   approved, but another verified account
  //   has the same name and birth date        → 409, nothing written, no try
  //                                             spent (see below)
  //   ID_AUTO_CHECK=0 (the emergency switch)  → PENDING, for an admin: the
  //                                             one path left that needs a
  //                                             person, used only in an outage
  //
  // A decided submission's photo is never uploaded at all: it is read here, in
  // memory, and dropped. Only a PENDING one is stored for the admin to see.

  const attemptCount = state.attemptsUsed + 1

  // The name and date of birth this submission is judged against. Read once,
  // and compared again once the row exists (below).
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, dateOfBirth: true } })

  let auto: AutoCheckResult | null = null
  let autoError: string | null = null
  let readNumber: string | null = null
  let card: CardCheck | null = null
  if (!devApprove && autoCheckEnabled()) {
    // Is it a photo of a PHYSICAL card? (11 Dec 2026; @/lib/id-card-check.)
    // Started first and awaited after, so it runs alongside the text reader
    // and adds no waiting.
    const cardRun = cardCheckEnabled() ? runCardCheck(sanitized.buffer, ID_TYPE_LABEL[idType]) : null
    const run = await runIdAutoCheck(sanitized.buffer, {
      selectedType: toDbIdType(idType),
      typedNumber: typed ? typedRaw : null,
      accountName: account?.name ?? "",
      accountDob: account?.dateOfBirth ?? null,
    })
    const cardResult = cardRun ? await cardRun : null
    if (run.ok) {
      auto = run.result
      readNumber = run.readNumber
      // Only an approval depends on it: a refusal stands on its own.
      if (auto.decision === "APPROVED" && cardResult) {
        if (!cardResult.ok) {
          // Never approved without the check: 503 below, nothing used up.
          autoError = `card check: ${cardResult.error}`
        } else {
          card = cardResult.check
          if (card.verdict === "not_physical") {
            auto = { ...auto, decision: "REJECTED", reason: "NOT_GOVERNMENT_ID", confidence: 0.8 }
          }
        }
      } else if (cardResult?.ok) card = cardResult.check
    } else autoError = run.error
  }

  // The check could not run (a crash, a timeout): nothing is decided, so
  // nothing is written and no try is spent (11 Dec 2026; it used to wait for
  // an admin). The photo was never uploaded.
  if (autoError) {
    console.error("[id-verification] automatic check failed:", autoError.slice(0, 200))
    return fail(
      "UNAVAILABLE",
      "We could not check your ID just now. Nothing was used up; try again in a few minutes.",
      { rule: "ID_CHECK_UNAVAILABLE" },
    )
  }

  // ── The number read off the photo (10 Dec 2026) ────────────────────────────
  //
  // None read with confidence (or the check could not run): ask for a retake
  // or the typed number. No row is written, so no attempt is spent, and the
  // photo was never uploaded. A misread here would become the claimKey, so it
  // is checked against every live claim one character away as well as the
  // exact one: the same card read once as ...3456 and once as ...3458 must
  // not verify two accounts.
  let idNumberRaw = typedRaw
  // A clear refusal (somebody else's name or birth date, expired, under 18,
  // not a government ID) does not need the number, and is not a retake: it
  // used to come back as "could not read the number", free and unlimited, so
  // a stranger's card could be tried again and again (11 Dec 2026). It is
  // recorded as the refusal it is, and counts as a try. Its claimKey is null.
  const definiteRefusal = auto?.decision === "REJECTED" && auto.reason !== "BLURRY_PHOTO"
  if (!typed) {
    const n = readNumber ? normaliseIdNumber(readNumber) : ""
    const unreadable = n.length < MIN_ID_NUMBER_LENGTH || n.length > MAX_ID_NUMBER_LENGTH
    if (unreadable && definiteRefusal) {
      idNumberRaw = n
    } else if (unreadable) {
      return invalid(
        "We could not read the ID number on the photo. Retake it flat and in good light with the number sharp, or type the number instead.",
        { rule: "ID_NUMBER_UNREADABLE" },
      )
    } else {
      idNumberRaw = n
      const claimed = await prisma.idVerification.findFirst({
        where: { claimKey: { in: [hashIdNumber(n), ...nearIdNumberHashes(n)] } },
        select: { id: true },
      })
      if (claimed) return alreadyRegistered()
    }
  }
  const idNumberHash = hashIdNumber(idNumberRaw)

  // A number accepted with one character read differently could be a card
  // already registered with one digit typed wrong (see nearIdNumberHashes).
  // (A number read off the photo had this check just above.)
  if (typed && auto?.decision === "APPROVED" && (auto.detail.numberEdits ?? 0) > 0) {
    const near = await prisma.idVerification.findFirst({
      where: { claimKey: { in: nearIdNumberHashes(idNumberRaw) } },
      select: { id: true },
    })
    if (near) {
      return alreadyRegistered()
    }
  }

  // One person, two IDs (10 Dec 2026): another verified (or pending) account
  // with this name and birth date. Refused automatically since 11 Dec 2026
  // (it used to wait for an admin): the same full name AND the same birthday
  // with a second, different ID is almost always one person opening a second
  // account. Nothing is written and no try is spent, since a retake cannot
  // change the answer. The known cost: a real namesake born the same day
  // cannot verify until a face match exists. Only someone whose ID passed
  // the check with this name and birth date ever sees this message.
  const sameIdentity = !devApprove && auto?.decision === "APPROVED" && account
    ? await findSameIdentityAccounts(userId, account.name, account.dateOfBirth)
    : []
  if (sameIdentity.length > 0) {
    console.log(`[id-verification] same name and birth date as ${sameIdentity.length} verified account(s); refused`)
    return conflict(
      "An account with this name and birth date is already verified. If it's yours, sign in to that account instead.",
      { rule: "ID_SAME_IDENTITY" },
    )
  }

  // PENDING only when the automatic check is switched off (ID_AUTO_CHECK=0).
  const status: "APPROVED" | "REJECTED" | "PENDING" = devApprove || auto?.decision === "APPROVED"
    ? "APPROVED"
    : auto
      ? "REJECTED"
      : "PENDING"
  const reason = status === "REJECTED" ? (auto?.reason ?? "BLURRY_PHOTO") : null
  const decided = status !== "PENDING"
  const now = new Date()

  // ── Upload (only for an admin), then write the row ─────────────────────────

  let image: { url: string; publicId: string } | null = null
  if (!decided) {
    try {
      image = await uploadIdImage(sanitized.buffer)
    } catch (err) {
      console.error(
        "[id-verification] upload failed:",
        err instanceof Error ? err.message : "unknown error",
      )
      return invalid("We could not store that photo. Try again in a moment.")
    }
  }

  let created: { id: string }
  try {
    created = await prisma.idVerification.create({
      data: {
        userId,
        idType: toDbIdType(idType),
        idNumberHash,
        // The claim, written in the SAME statement as the status. Never on its
        // own — see the note on the column. A refusal frees it at once, as an
        // admin's refusal does, so the same ID can be sent again.
        claimKey: status === "REJECTED" ? null : idNumberHash,
        status,
        rejectionReason: reason,
        attemptCount,
        submittedAt: now,
        imageUrl: image?.url ?? null,
        imagePublicId: image?.publicId ?? null,
        ...(decided ? { reviewedAt: now } : {}),
        ...(devApprove ? { reviewedById: userId } : {}),
        autoDecision: auto ? auto.decision : null,
        autoConfidence: auto?.confidence ?? null,
        autoChecks: auto
          ? { reason: auto.reason, checks: auto.checks, detail: auto.detail, ...(card ? { card: { verdict: card.verdict, kind: card.kind } } : {}) }
          : undefined,
        autoCheckedAt: auto ? now : null,
      },
      select: { id: true },
    })
  } catch (err) {
    // The unique index on claimKey is what actually enforces one-ID-one-account;
    // the pre-check above is a courtesy. Losing here means another account
    // claimed the same number in the milliseconds since that check.
    if (image) await destroyIdImage(image.publicId)
    const code = (err as { code?: string })?.code
    if (code === "P2002") {
      return conflict(
        "That ID number is already registered. Each government ID can verify one account.",
        { rule: "ID_ALREADY_REGISTERED" },
      )
    }
    throw err
  }

  // ── The identity lock, against a race (10 Dec 2026) ────────────────────────
  //
  // Once this row exists, PATCH /api/user refuses a new name (and the date of
  // birth is write-once), so the identity the card was checked against stays
  // the account's. But the OCR above takes seconds, and a rename sent in that
  // window found no row to be locked by: "rename to the card's holder, submit,
  // rename back" would have worked. So the account is read again now that the
  // row is committed; a rename that landed in between undoes the submission
  // (no attempt is spent), and any later rename is refused by the lock.
  const after = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, dateOfBirth: true } })
  if (
    !after || !account ||
    after.name !== account.name ||
    (after.dateOfBirth?.getTime() ?? null) !== (account.dateOfBirth?.getTime() ?? null)
  ) {
    await prisma.idVerification.delete({ where: { id: created.id } }).catch(() => undefined)
    if (image) await destroyIdImage(image.publicId)
    return conflict(
      "Your name or date of birth changed while your ID was being checked. Nothing was used up; send it again.",
      { rule: "ID_IDENTITY_CHANGED" },
    )
  }

  if (decided) {
    // The same trail an admin's decision leaves: an audit row and a
    // notification, in one transaction. The audit's actor is the submitter
    // (there is no person behind the decision) and its reason says so, so a
    // system decision can never be mistaken for one a moderator made.
    const remaining = Math.max(0, MAX_ID_SUBMISSIONS - attemptCount)
    // For the date a try comes back, when this was the last one.
    const stateNow = remaining > 0 ? null : await loadIdVerificationState(userId)
    const wireReason = reason ? toWireRejectionReason(reason) : null
    await prisma.$transaction(async (tx) => {
      await writeAudit(tx, {
        actorId: userId,
        action: status === "APPROVED" ? "ID_VERIFICATION_APPROVED" : "ID_VERIFICATION_REJECTED",
        targetType: "ID_VERIFICATION",
        targetId: created.id,
        reason: devApprove
          ? "Development auto-approval (ID_VERIFICATION_DEV_AUTO_APPROVE=1). Nobody reviewed this ID."
          : `Decided by the automatic ID check (system), not by a person. ${status === "APPROVED" ? "Approved" : `Refused: ${REJECTION_LABEL[wireReason as RejectionReasonWire]}`}, confidence ${auto?.confidence ?? "n/a"}.`,
        detail: devApprove
          ? { devAutoApprove: true, idType, attemptCount }
          : { system: "id-auto-check", idType, attemptCount, decision: status, rejectionReason: wireReason, confidence: auto?.confidence, checks: auto?.checks },
      })
      await tx.notification.create({
        data: {
          userId,
          type: status === "APPROVED" ? "ID_VERIFICATION_APPROVED" : "ID_VERIFICATION_REJECTED",
          message: status === "APPROVED"
            ? "Your ID was approved. You can post items and propose deferred agreements now."
            : remaining > 0
              ? `${REJECTION_FIX[wireReason as RejectionReasonWire]} You have ${remaining} of ${MAX_ID_SUBMISSIONS} attempts left.`
              : `${REJECTION_FIX[wireReason as RejectionReasonWire]} That was your last attempt for now. ${nextTryLine(stateNow?.nextAttemptAt ?? null)}`,
          link: "/dashboard",
          entityType: "id_verification",
          entityId: created.id,
        },
      })
    })
  }

  const stateAfter = await loadIdVerificationState(userId)
  return ok(
    {
      submissionId: created.id,
      ...publicIdVerification(stateAfter),
    },
    {
      autoApproved: status === "APPROVED",
      // Who decided: "system" (the automatic check), or "admin" (pending:
      // only while the automatic check is switched off, ID_AUTO_CHECK=0).
      decidedBy: decided ? "system" : "admin",
    },
  )
}
