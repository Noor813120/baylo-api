import { NextRequest } from "next/server"
import { z } from "zod"
import { resolveSession } from "@/lib/api-auth"
import prisma from "@/lib/prisma"
import { dealByAnyId, expireStaleOffers } from "@/lib/offers"
import { ok, unauthenticated, notFound, conflict, fail, invalid } from "@/lib/v1/envelope"
import { resolveTradeParticipant } from "@/lib/trade-participant"
import { parseJsonBody } from "@/lib/v1/body"
import { POST as propose } from "@/app/api/offers/route"
import { PATCH as respond } from "@/app/api/offers/[id]/route"

export const dynamic = "force-dynamic"

/**
 * POST /api/v1/offers/[id]/counter — the RECEIVER answers an offer with a
 * different listing of the proposer's (1 Dec 2026, owner-approved column
 * Trade.counterOfId).
 *
 * ── A COUNTER IS AN ORDINARY OFFER GOING THE OTHER WAY ──────────────────────
 *
 * "Kim countered: your storage bins instead." Kim offers the listing she was
 * asked for, in exchange for the proposer's storage bins. That is exactly a
 * new offer from Kim, so it is made by the propose route itself (POST
 * /api/offers, called in-process with this request's own auth and shop
 * context): brackets, the bridging fee, consent, the Premium gate, duplicate
 * checks and the bell all apply unchanged, and nothing about money is
 * re-implemented here. The proposer then answers it like any offer (accept or
 * decline), from the same screens.
 *
 * Then, in order: the new offer is linked to the one it answers
 * (counterOfId), and the answered offer is declined through the decline route,
 * which returns any fee the proposer paid. If the decline fails the counter
 * still stands; the old offer expires on its own clock.
 *
 * Body: { itemId: the proposer's listing asked for instead, message?, consent? }
 * `consent` is the propose route's: needed when the counter itself carries a
 * bridging fee that Kim pays.
 */
const bodySchema = z.object({
  itemId: z.string().min(1).max(64),
  message: z.string().trim().max(500).optional(),
  consent: z.object({ accepted: z.literal(true), policyVersion: z.string().min(1).max(32) }).optional(),
})

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()
  const { id } = await params

  const parsed = await parseJsonBody(req, bodySchema)
  if (!parsed.ok) return parsed.response
  const { itemId, message, consent } = parsed.data

  await expireStaleOffers(prisma)

  const offer = await prisma.trade.findFirst({
    where: dealByAnyId(id),
    select: {
      id: true,
      offerStatus: true,
      senderId: true,
      receiverId: true,
      requestedItemId: true,
      offeredItemId: true,
      counteredBy: { select: { id: true } },
    },
  })
  if (!offer || offer.offerStatus === null) return notFound("Offer not found")

  // Only the receiver counters (the person, or the shop they act as).
  const who = await resolveTradeParticipant(session.user.id, req.headers, offer, "receiver")
  if (!who.ok) return who.kind === "org_refused" ? fail("ORG_CONTEXT_REFUSED", who.message) : notFound("Offer not found")

  if (offer.offerStatus !== "PENDING") return conflict(`This offer is already ${offer.offerStatus.toLowerCase()}.`)
  if (offer.counteredBy) return conflict("You already countered this offer.", { counterOfferId: offer.counteredBy.id })
  if (itemId === offer.offeredItemId) return invalid("That's the item they already offered. Accept the offer instead.")

  // The listing asked for must be the proposer's own, and live.
  const item = await prisma.item.findUnique({ where: { id: itemId }, select: { userId: true, status: true, moderationHiddenAt: true } })
  if (!item || item.userId !== offer.senderId) return invalid("Pick one of their listings.")
  if (item.status !== "AVAILABLE" || item.moderationHiddenAt) return conflict("That listing isn't available any more.")

  // ── The counter: a normal offer, by the normal route. ──
  const proposeReq = new NextRequest(new URL("/api/offers", req.url), {
    method: "POST",
    headers: req.headers,
    body: JSON.stringify({ postId: itemId, offeredItemId: offer.requestedItemId, ...(message ? { message } : {}), ...(consent ? { consent } : {}) }),
  })
  const proposed = await propose(proposeReq)
  const proposedBody = (await proposed.json().catch(() => ({}))) as { offerId?: string; error?: string; code?: string }
  if (!proposed.ok || !proposedBody.offerId) {
    // The propose route's own refusal (fee short, consent needed, duplicate...),
    // passed on with its status so the phone can act on the code.
    // The v1 envelope, with the propose route's whole answer (need/have,
    // policyVersion...) in meta.
    return Response.json(
      {
        data: null,
        error: { code: proposedBody.code ?? "COUNTER_REFUSED", message: proposedBody.error ?? "That counter could not be sent." },
        meta: proposedBody,
      },
      { status: proposed.status >= 400 ? proposed.status : 400 },
    )
  }
  const counterId = proposedBody.offerId

  await prisma.trade.update({ where: { id: counterId }, data: { counterOfId: offer.id } })

  // ── The answered offer: declined by the decline route (fee back if held). ──
  const declineReq = new NextRequest(new URL(`/api/offers/${offer.id}`, req.url), {
    method: "PATCH",
    headers: req.headers,
    body: JSON.stringify({ action: "decline" }),
  })
  const declined = await respond(declineReq, { params: Promise.resolve({ id: offer.id }) })
  if (!declined.ok) console.error("[counter] decline of the answered offer failed", offer.id, declined.status)

  return ok({ offerId: counterId, counterOf: offer.id, answeredDeclined: declined.ok })
}
