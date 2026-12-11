import { NextRequest } from "next/server"
import { resolveSession } from "@/lib/api-auth"
import prisma from "@/lib/prisma"
import { enforceRateLimit } from "@/lib/rate-limit-config"
import { sanitizeImage } from "@/lib/image-sanitize"
import { ok, unauthenticated, invalid, conflict, forbidden, fail } from "@/lib/v1/envelope"
import { activeOrgsFor, createOrganization } from "@/lib/organizations"
import { destroyOrgDocument, uploadOrgDocument } from "@/lib/org-document"
import { isIdVerified, manilaDay } from "@/lib/id-verification"
import { autoCheckEnabled } from "@/lib/id-auto-verify"
import { runOrgAutoCheck } from "@/lib/org-auto-verify"
import { applyOrgDecision } from "@/lib/org-decision"
import { writeAudit } from "@/lib/moderation"

export const dynamic = "force-dynamic"
/** The automatic check reads the photo in this request; see @/lib/org-auto-verify. */
export const maxDuration = 60

/**
 * ── AUTOMATIC SINCE 11 DEC 2026 ─────────────────────────────────────────────
 *
 * With the automatic check on (the default; ID_AUTO_CHECK=0 is the switch-off
 * back to the admin queue below), POST decides the shop at once:
 *
 *   403  ORG_OWNER_ID_REQUIRED   the owner's own ID is verified first: a DTI
 *        certificate names its owner, and that name is checked against the
 *        name the verified ID locked
 *   403  ORG_CHECK_EXHAUSTED     3 refused certificates in 7 days
 *   409  ORG_NUMBER_TAKEN        one registration number, one shop
 *   400  ORG_DOCUMENT_REFUSED    the certificate failed a check; the reason and
 *        what to fix are in the message. Nothing is created; the refusal is
 *        kept as an audit row, which is what the 3-in-7-days cap counts
 *   503  ORG_CHECK_UNAVAILABLE   the reader failed; nothing is used up
 *   200  VERIFIED                created (or, for an older PENDING/REJECTED
 *        shop of this owner, re-checked) and verified in one transaction
 *
 * The certificate photo is read in memory and never uploaded or stored.
 */
export const ORG_ATTEMPTS = 3
export const ORG_ATTEMPT_WINDOW_DAYS = 7
/** Marks an automatic refusal's audit row; the attempt count reads it. */
const AUTO_MARK = '"auto":true'

/** Registration numbers compared without spaces, dashes or case. */
const numberKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "")

/**
 * /api/v1/organizations — create one, and list the ones I may act as.
 *
 * ── MULTIPART, FOR THE REASON /api/v1/id-verification IS ────────────────────
 *
 * The business document goes straight from this request into an
 * `authenticated`-type Cloudinary asset. Routing it through POST /api/upload
 * first — which every LISTING photo does — would write a DTI registration
 * carrying somebody's home address to a world-readable URL and leave it there
 * for the whole time it sat in the review queue, and leave it there forever if
 * the applicant then abandoned the form and no row was ever created to point
 * at it. See the header of @/lib/org-document.
 *
 * ── THE ORDER OF THE CHECKS IS THE DESIGN ───────────────────────────────────
 *
 * Everything that can refuse runs BEFORE the upload, so a refused application
 * never puts a business registration onto a third party's servers:
 *
 *   401  no session
 *   429  the shared upload budget
 *   403  this account is itself an organisation's backing row
 *   409  already an owner of an organisation
 *   400  bad name / category / DTI number / missing file / too large /
 *        not an image
 *   ---- only now is anything uploaded ----
 */

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_NAME = 120
const MAX_DTI = 64

/**
 * The DTI registration number, as typed. SHAPE ONLY, deliberately loose.
 *
 * Nothing here asks DTI whether the number exists -- the reviewer compares it
 * with the photographed document, and that comparison is the whole check. So
 * this only refuses input that cannot be a registration number at all (empty,
 * a paragraph, emoji) and keeps the separators people actually type. Internal
 * whitespace is collapsed so "1234  567" and "1234 567" are one value in the
 * admin queue.
 */
const DTI_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ./-]*$/

export function normaliseDti(raw: unknown): string | null {
  const value = String(raw ?? "").trim().replace(/\s+/g, " ")
  if (value.length < 3 || value.length > MAX_DTI) return null
  return DTI_PATTERN.test(value) ? value : null
}

export const BUSINESS_CATEGORIES = [
  "SARI_SARI",
  "FOOD_AND_BEVERAGE",
  "AGRICULTURE",
  "HANDICRAFT",
  "APPAREL",
  "ELECTRONICS_REPAIR",
  "SERVICES",
  "RETAIL",
  "COOPERATIVE",
  "NONPROFIT",
  "OTHER",
] as const

/**
 * The categories a NEW shop may pick, or a shop may change to. Non-profit is
 * left out (john, 1 Dec 2026): Baylo is item-for-item barter between traders.
 * The enum value stays in the schema and the labels, so an older shop that
 * already holds it still reads correctly.
 */
export const PICKABLE_BUSINESS_CATEGORIES = BUSINESS_CATEGORIES.filter(
  (c): c is Exclude<(typeof BUSINESS_CATEGORIES)[number], "NONPROFIT"> => c !== "NONPROFIT",
)

export const BUSINESS_CATEGORY_LABEL: Record<(typeof BUSINESS_CATEGORIES)[number], string> = {
  SARI_SARI: "Sari-sari store",
  FOOD_AND_BEVERAGE: "Food & beverage",
  AGRICULTURE: "Agriculture & farming",
  HANDICRAFT: "Handicraft",
  APPAREL: "Apparel",
  ELECTRONICS_REPAIR: "Electronics & repair",
  SERVICES: "Services",
  RETAIL: "Retail",
  COOPERATIVE: "Cooperative",
  NONPROFIT: "Non-profit",
  OTHER: "Other",
}

/**
 * GET — the organisations this person may act as, plus the vocabulary the
 * creation form needs.
 *
 * The taxonomy travels WITH the response rather than being compiled into the
 * client, the same call /api/v1/id-verification makes: a shipped mobile build
 * that hard-codes eleven business categories is one that has to go through the
 * Play Store the day a twelfth is accepted.
 */
export async function GET() {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()

  const [organizations, ownerIdVerified] = await Promise.all([
    activeOrgsFor(prisma, session.user.id),
    isIdVerified(session.user.id),
  ])

  return ok({
    organizations,
    // 11 Dec 2026: a shop is checked against its owner's verified ID, so the
    // form asks for that first. `autoCheck` false: the old admin review.
    ownerIdVerified,
    autoCheck: autoCheckEnabled(),
    // Staff invitations were removed in schema v2. Always empty; kept on the
    // wire because shipped clients read the field.
    invitations: [],
    businessCategories: PICKABLE_BUSINESS_CATEGORIES.map((v) => ({
      value: v,
      label: BUSINESS_CATEGORY_LABEL[v],
    })),
    limits: { maxNameLength: MAX_NAME, maxImageBytes: MAX_IMAGE_BYTES, maxDtiLength: MAX_DTI },
  })
}

/** POST — register an organisation. The caller becomes its first OWNER. */
export async function POST(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()
  const userId = session.user.id

  // Before formData(), which buffers the whole body into memory — a limit
  // applied after it has already paid the cost it was meant to avoid.
  const limited = enforceRateLimit("upload", userId)
  if (limited) return limited

  const me = await prisma.user.findUnique({
    where: { id: userId },
    select: { isOrgAccount: true, name: true },
  })
  // An organisation cannot found an organisation. The backing row has no way
  // to reach this endpoint today — it cannot log in — but the rule belongs
  // where it is enforced rather than where it is currently unreachable.
  if (me?.isOrgAccount) {
    return forbidden("An organisation account cannot create another organisation.")
  }

  // ONE ORGANISATION PER FOUNDER, for now. Not a technical limit — the schema
  // allows a person to own several — but a deliberate one: an account that can
  // mint organisations at will is an account that can mint listing identities
  // at will, and every one of them is a fresh, unreviewed profile. Raising this
  // is a product decision that should come with a reason.
  const auto = autoCheckEnabled()
  const existingOwnership = await prisma.organization.findFirst({
    where: { ownerId: userId },
    select: { id: true, name: true, orgUserId: true, verificationStatus: true, businessDocPublicId: true },
  })
  // Automatic: an older shop still PENDING or REJECTED from the admin days is
  // re-checked with this certificate rather than left waiting for nobody.
  const recheck = auto && existingOwnership && existingOwnership.verificationStatus !== "VERIFIED" ? existingOwnership : null
  if (existingOwnership && !recheck) {
    return conflict("You already run an organisation on this account.", {
      organization: { id: existingOwnership.id, name: existingOwnership.name },
    })
  }

  let attemptWindowStart: Date | null = null
  if (auto) {
    if (!(await isIdVerified(userId))) {
      return forbidden(
        "Verify your own ID first. A shop is checked against its owner's verified ID, so the name on the DTI certificate must match it.",
        { rule: "ORG_OWNER_ID_REQUIRED" },
      )
    }
    attemptWindowStart = new Date(Date.now() - ORG_ATTEMPT_WINDOW_DAYS * 864e5)
    const refusals = await prisma.adminAction.findMany({
      where: {
        actorId: userId,
        action: "ORGANIZATION_REJECTED",
        createdAt: { gte: attemptWindowStart },
        detail: { contains: AUTO_MARK },
      },
      select: { createdAt: true },
      orderBy: { createdAt: "asc" },
    })
    if (refusals.length >= ORG_ATTEMPTS) {
      const nextAttemptAt = new Date(refusals[refusals.length - ORG_ATTEMPTS].createdAt.getTime() + ORG_ATTEMPT_WINDOW_DAYS * 864e5)
      return forbidden(
        `Your certificate was not approved ${ORG_ATTEMPTS} times this week. You can try again on ${manilaDay(nextAttemptAt)}.`,
        { rule: "ORG_CHECK_EXHAUSTED", nextAttemptAt: nextAttemptAt.toISOString() },
      )
    }
  }

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return invalid(
      "Send this as multipart/form-data with name, businessCategory, dtiRegistrationNumber and file.",
    )
  }

  const name = String(form.get("name") ?? "").trim()
  if (name.length < 2 || name.length > MAX_NAME) {
    return invalid(`Enter the business name — between 2 and ${MAX_NAME} characters.`)
  }

  const categoryRaw = String(form.get("businessCategory") ?? "")
  if (!(PICKABLE_BUSINESS_CATEGORIES as readonly string[]).includes(categoryRaw)) {
    return invalid(`"${categoryRaw}" is not a business category we accept.`)
  }

  // REQUIRED, and checked here with the other refusals so a bad number never
  // costs an upload. See normaliseDti() for how little "valid" means.
  const dtiRegistrationNumber = normaliseDti(form.get("dtiRegistrationNumber"))
  if (!dtiRegistrationNumber) {
    return invalid(
      `Enter the DTI or SEC registration number shown on your certificate — letters, digits, spaces, "-", "/" or ".", up to ${MAX_DTI} characters.`,
    )
  }

  const file = form.get("file")
  if (!(file instanceof File)) {
    return invalid("Attach a photo of your DTI or SEC certificate.")
  }
  if (file.size > MAX_IMAGE_BYTES) return invalid("The document must be under 10 MB.")

  // The declared MIME type is not consulted. sanitizeImage() decodes the actual
  // bytes — that IS the content check — and re-encodes without metadata. A
  // permit photographed at the shop carries the shop's coordinates in EXIF.
  let sanitized: { buffer: Buffer }
  try {
    sanitized = await sanitizeImage(Buffer.from(await file.arrayBuffer()))
  } catch {
    return invalid("That file is not an image we can read. Send a JPEG or PNG photo.")
  }

  if (auto) {
    return autoRegister({
      userId,
      ownerName: me?.name ?? "",
      name,
      businessCategory: categoryRaw,
      registrationNumber: dtiRegistrationNumber,
      image: sanitized.buffer,
      recheck,
    })
  }

  // ── ID_AUTO_CHECK=0: the admin review, unchanged ──────────────────────────

  let document: { url: string; publicId: string }
  try {
    document = await uploadOrgDocument(sanitized.buffer)
  } catch (err) {
    console.error(
      "[organizations] document upload failed:",
      err instanceof Error ? err.message : "unknown error",
    )
    return invalid("We could not store that document. Try again in a moment.")
  }

  // THE UPLOAD IS NOW AHEAD OF THE ROW, AND THAT WINDOW HAS TO BE CLOSED.
  //
  // createOrganization() is one transaction, so a failure here leaves no
  // half-made organisation — but it does leave the document sitting in
  // Cloudinary with nothing on Baylo pointing at it. That file cannot be
  // swept: sweepUndeletedOrgDocuments() finds work by reading Organization
  // rows, and the whole failure is that no Organization row exists. It would
  // be a business registration, carrying somebody's name and address, retained
  // indefinitely and invisibly.
  //
  // So the asset is destroyed on the way out and the error is re-thrown
  // unchanged — the caller still gets its 500, and nothing is swallowed. The
  // ID submission route makes exactly this call for exactly this reason.
  let created: { organizationId: string; orgUserId: string }
  try {
    created = await createOrganization({
      founderUserId: userId,
      name,
      businessCategory: categoryRaw,
      businessDocUrl: document.url,
      businessDocPublicId: document.publicId,
      dtiRegistrationNumber,
    })
  } catch (err) {
    await destroyOrgDocument(document.publicId)
    console.error(
      "[organizations] create failed after upload; document destroyed:",
      err instanceof Error ? err.message : "unknown error",
    )
    throw err
  }

  // PENDING: the org exists and can trade, but posting as it waits for the
  // review (see orgPostingRefusal). Saying so here, at creation, is what stops
  // the first refused post from being a surprise.
  return ok(
    {
      organizationId: created.organizationId,
      name,
      verificationStatus: "PENDING",
      verified: false,
      notice:
        "Your organisation is set up. You can post as it once we have checked " +
        "your business document, and the verified badge appears then too.",
    },
    { created: true },
  )
}

/** One registration number, one shop: another VERIFIED or PENDING shop holding it. */
async function numberTaken(
  registrationNumber: string,
  exceptOrgId: string | null,
  db: Pick<typeof prisma, "organization"> = prisma,
): Promise<boolean> {
  const key = numberKey(registrationNumber)
  const rows = await db.organization.findMany({
    where: {
      dtiRegistrationNumber: { not: null },
      verificationStatus: { in: ["VERIFIED", "PENDING"] },
      ...(exceptOrgId ? { id: { not: exceptOrgId } } : {}),
    },
    select: { dtiRegistrationNumber: true },
  })
  return rows.some((r) => numberKey(r.dtiRegistrationNumber ?? "") === key)
}

/** The automatic path of POST. See the header at the top of this file. */
async function autoRegister(input: {
  userId: string
  ownerName: string
  name: string
  businessCategory: string
  registrationNumber: string
  image: Buffer
  recheck: { id: string; name: string; orgUserId: string; businessDocPublicId: string | null } | null
}) {
  const { userId, recheck } = input
  const taken = () =>
    conflict("A shop with this registration number is already on Baylo.", { rule: "ORG_NUMBER_TAKEN" })
  if (await numberTaken(input.registrationNumber, recheck?.id ?? null)) return taken()

  const check = await runOrgAutoCheck(input.image, {
    businessName: input.name,
    registrationNumber: input.registrationNumber,
    ownerName: input.ownerName,
  })
  if (!check.ok) {
    return fail("UNAVAILABLE", "We could not check your certificate just now. Nothing was used up; try again in a few minutes.", {
      rule: "ORG_CHECK_UNAVAILABLE",
    })
  }
  const result = check.result
  const findings = { auto: true, docType: result.docType, checks: result.checks, ms: check.ms }

  if (!result.approved) {
    // Kept as an audit row (no new table in the schema freeze): the record of
    // what was decided, and what the 3-in-7-days cap counts.
    await writeAudit(prisma, {
      actorId: userId,
      action: "ORGANIZATION_REJECTED",
      targetType: "ORGANIZATION",
      targetId: recheck?.id ?? userId,
      reason: "Automatic certificate check",
      detail: { ...findings, organizationName: input.name, rejectionReason: result.reason },
    })
    const since = new Date(Date.now() - ORG_ATTEMPT_WINDOW_DAYS * 864e5)
    const used = await prisma.adminAction.count({
      where: { actorId: userId, action: "ORGANIZATION_REJECTED", createdAt: { gte: since }, detail: { contains: AUTO_MARK } },
    })
    const attemptsLeft = Math.max(0, ORG_ATTEMPTS - used)
    return invalid(
      `${result.message} ` +
        (attemptsLeft > 0
          ? `${attemptsLeft} of ${ORG_ATTEMPTS} tries left this week.`
          : `That was the last try this week; you can try again on ${manilaDay(new Date(Date.now() + ORG_ATTEMPT_WINDOW_DAYS * 864e5))}.`),
      { rule: "ORG_DOCUMENT_REFUSED", rejectionReason: result.reason, attemptsLeft },
    )
  }

  // Approved: created (or re-checked) and verified in one transaction, so a
  // shop never exists half-decided. The number is checked again inside it.
  const decided = await prisma.$transaction(async (tx) => {
    if (await numberTaken(input.registrationNumber, recheck?.id ?? null, tx)) return null
    let org: { id: string; orgUserId: string }
    if (recheck) {
      await tx.organization.update({
        where: { id: recheck.id },
        data: {
          name: input.name,
          businessCategory: input.businessCategory as never,
          dtiRegistrationNumber: input.registrationNumber,
          verificationStatus: "PENDING",
          rejectionReason: null,
        },
      })
      await tx.user.update({ where: { id: recheck.orgUserId }, data: { name: input.name } })
      org = { id: recheck.id, orgUserId: recheck.orgUserId }
    } else {
      const created = await createOrganization(
        { founderUserId: userId, name: input.name, businessCategory: input.businessCategory, dtiRegistrationNumber: input.registrationNumber },
        tx,
      )
      org = { id: created.organizationId, orgUserId: created.orgUserId }
    }
    const decision = await applyOrgDecision(tx, {
      org: { id: org.id, name: input.name, orgUserId: org.orgUserId, ownerId: userId },
      verify: true,
      actorId: userId,
      reason: "Automatic certificate check",
      detail: { ...findings, validUntil: result.validUntil?.toISOString() ?? null },
    })
    if (!decision.moved) throw new Error("shop decision did not apply")
    return { organizationId: org.id, welcomeLeaves: decision.welcomeLeaves }
  })

  if (!decided) return taken()

  // An older shop's stored document from the admin days goes, as the admin
  // route does after its decision.
  if (recheck?.businessDocPublicId) {
    const deleted = await destroyOrgDocument(recheck.businessDocPublicId)
    await prisma.organization.update({
      where: { id: recheck.id },
      data: deleted
        ? { businessDocPublicId: null, docDeletedAt: new Date(), docDeleteFailedAt: null }
        : { docDeleteFailedAt: new Date() },
    })
  }

  return ok(
    {
      organizationId: decided.organizationId,
      name: input.name,
      verificationStatus: "VERIFIED",
      verified: true,
      welcomeLeaves: decided.welcomeLeaves,
      notice:
        `${input.name} is verified. You can post as it now, and the verified badge is on its profile.` +
        (decided.welcomeLeaves > 0 ? ` ${decided.welcomeLeaves} welcome points are in the shop's balance.` : ""),
    },
    { created: !recheck },
  )
}
