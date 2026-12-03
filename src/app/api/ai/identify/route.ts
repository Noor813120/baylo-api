import { NextRequest, NextResponse } from "next/server"
import { resolveSession } from "@/lib/api-auth"
import { fetchAllowedImage, isAllowedImageUrl } from "@/lib/safe-image-url"
import { enforceRateLimit } from "@/lib/rate-limit-config"
import { identifySchema, parseBody } from "@/lib/validation"
import { classifyPhoto } from "@/lib/item-classifier"

const PERISHABLE_MIN_CONFIDENCE = 0.5
import { MEDICINE_BLOCKED_MESSAGE } from "@/lib/prohibited"
import { medicineFlagLine, recordMedicineFlag } from "@/lib/prohibited-flags"

export const dynamic = "force-dynamic"

/**
 * POST /api/ai/identify — what is in a listing photo (29 Nov 2026: Baylo's own model).
 *
 * The category is decided by the SYSTEM from the photo (@/lib/item-classifier:
 * CLIP image embeddings, a classifier trained on Baylo's own listing photos,
 * and zero-shot prompts), run on this server. No paid API and no third party
 * sees the photo. It replaces the paid vision call, which also suggested
 * tags and a brand; tags are now the person's to fill in, and the brand
 * comes back from the same model since 2 Dec 2026 (models/detail-model.json). The condition is
 * suggested by the same model (2 Dec 2026, models/condition-model.json).
 *
 * The response keeps the shape older app builds read:
 *   name        an item name to start the title from ("Electric fan",
 *               "Insulated tumbler with handle", and with a recognised brand
 *               "Stanley Quencher tumbler").
 *               Never empty on success: an empty name is the app's "could not
 *               identify" signal.
 *   category    the first guess
 *   condition   the model's guess (NEW … POOR), or "GOOD" for food, when
 *               the condition model is missing, or when the guess is unsure
 *               (conditionSure false); a pre-fill the person changes
 *   perishable  true for FOOD, as a suggestion
 * and adds, for the new app:
 *   categoryConfidence  0..100 for the first guess
 *   categoryTop3        the three best, with confidence: the app offers them
 *                       as one-tap choices (the right one is in the top three
 *                       about 85% of the time)
 *   source              "baylo-model"
 *
 * A model that cannot run answers 503 AI_UNAVAILABLE, as before: the app then
 * asks the person to type, and the outage is visible in logs.
 */
export async function POST(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // The model runs on our CPU; the limit keeps one account from hogging it.
  const limited = enforceRateLimit("aiIdentify", session.user.id)
  if (limited) return limited

  // `moreImageUrls` (3 Dec 2026): optional, the listing's other photos.
  const parsed = await parseBody(req, identifySchema)
  if (!parsed.ok) return parsed.response
  const { imageUrl } = parsed.data
  // The listing's other photos (3 Dec 2026), for the condition guess only.
  // Same allowlist; one that fails it is dropped rather than failing the call.
  const moreImageUrls = (parsed.data.moreImageUrls ?? []).filter((u) => u !== imageUrl && isAllowedImageUrl(u).ok)

  // The allowlist runs BEFORE the fetch: a blocked URL is a bad request, and
  // without it this endpoint would fetch any host it is given.
  const allowed = isAllowedImageUrl(imageUrl)
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 400 })

  try {
    const more = (await Promise.all(moreImageUrls.map((u) => fetchAllowedImage(u).catch(() => null)))).filter((b): b is Buffer => b !== null)
    const result = await classifyPhoto(await fetchAllowedImage(imageUrl), more)
    if (!result) throw new Error("model unavailable")
    // Medicines are not allowed (1 Dec 2026): the photo step stops here, and
    // the attempt counts toward the three that file a report.
    if (result.medicine?.blocked) {
      const { flags, reported } = await recordMedicineFlag(session.user.id, `photo (${Math.round(result.medicine.score * 100)}% medicine)`)
      return NextResponse.json(
        { error: `${MEDICINE_BLOCKED_MESSAGE} ${medicineFlagLine(flags)}`, code: "MEDICINE_NOT_ALLOWED", flags, reported },
        { status: 422 },
      )
    }
    return NextResponse.json({
      name: result.name,
      category: result.category,
      // The photo model's condition guess (2 Dec 2026) pre-fills the field;
      // the person changes it. Since 3 Dec it is averaged over every photo
      // sent and only used when it clears the model's confidence line: under
      // it the field starts at the neutral GOOD and `conditionSure` is false,
      // which the app shows as "check this". Food has an amount instead.
      condition: result.category !== "FOOD" && result.condition?.sure ? result.condition.value : "GOOD",
      conditionConfidence: result.category !== "FOOD" && result.condition ? Math.round(result.condition.confidence * 100) : null,
      conditionSure: result.category !== "FOOD" && result.condition ? result.condition.sure : false,
      tags: [],
      // 2 Dec 2026: the photo model names a brand when it matches one clearly
      // (@/lib/item-classifier, models/detail-report.md). The name already
      // carries it ("Stanley Quencher tumbler"); the app offers to put it back
      // if the person retypes the title without it.
      brand: result.brand,
      brandEvidence: result.brand ? "photo" : null,
      // Only a confident FOOD answer pre-ticks "perishable" (1 Dec 2026); a
      // shaky one leaves it for the person to tick.
      perishable: result.category === "FOOD" && result.confidence >= PERISHABLE_MIN_CONFIDENCE,
      quantity: null,
      unit: null,
      categoryConfidence: Math.round(result.confidence * 100),
      categoryTop3: result.top3.map((t) => ({ category: t.category, confidence: Math.round(t.confidence * 100) })),
      source: "baylo-model",
    })
  } catch (e) {
    // Neither the URL nor the upstream error goes back to the caller; see the
    // note on the 503 below.
    console.error("[identify] classification failed:", e instanceof Error ? e.message : "unknown error")
    // A 503, NOT a 200 with empty defaults (27 Sep 2026): an outage must be
    // visible. The phone treats a thrown identify call like an empty name and
    // asks the person to type what it is.
    return NextResponse.json(
      { error: "Photo identification is unavailable right now", code: "AI_UNAVAILABLE" },
      { status: 503 },
    )
  }
}
