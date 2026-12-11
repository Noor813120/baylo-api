/**
 * Is this a photo of a PHYSICAL ID? (11 Dec 2026)
 *
 * The automatic ID check (@/lib/id-auto-check) reads the words on the photo:
 * heading, name, birth date, number, expiry. It cannot tell a real card from
 * a page typed on a computer, a screenshot, or a photo of a screen, and an
 * audit showed all three typed fakes it was given were approved. So Claude
 * looks at the same photo and answers one question: is this a camera photo of
 * a real card or passport page?
 *
 * Runs alongside the text reader (the route starts both together), so it adds
 * no waiting. Its answer only matters when the text checks would approve:
 *   physical_card  approve as before
 *   not_physical   refused as NOT_GOVERNMENT_ID (a try is used)
 *   unsure         approve as before: a dark or awkward photo of a real card
 *                  is not refused on a doubt
 *   error          the route answers 503, nothing used up, never approved
 *                  without the check
 *
 * Not a forgery detector: a convincing printed fake card can still pass. Only
 * a government database check could catch that (stated as a limitation).
 *
 * ID_CARD_CHECK=0 turns it off (the switch-off if Claude misbehaves). The
 * photo goes to Anthropic for this one request and is not stored by Baylo.
 */

import Anthropic from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import sharp from "sharp"
import { z } from "zod"
import { anthropic } from "@/lib/anthropic"

export const CARD_CHECK_MODEL = "claude-opus-5-5"
/** Answer within this, so the text reader (45 s) stays the longest step. */
const TIMEOUT_MS = 30_000

export function cardCheckEnabled(): boolean {
  return process.env.ID_CARD_CHECK !== "0"
}

const outputSchema = z.object({
  verdict: z.enum(["physical_card", "not_physical", "unsure"]),
  kind: z.enum([
    "card_photo",
    "typed_or_digital_document",
    "screenshot_or_screen_photo",
    "printout_or_photocopy",
    "edited_image",
    "not_an_id",
    "other",
  ]),
  reason: z.string(),
})
export type CardCheck = z.infer<typeof outputSchema>

const SYSTEM = `You check photos that people send to verify their identity on Baylo, a Philippine barter app. Another system has already read the text on the ID. Your only job is to say whether the image is a real camera photo of a physical government ID card or passport page.

physical_card: a camera photo of a real, physical card or passport page. Signs: a physical edge or thickness, a background around it or fingers holding it, natural light, glare or shadow, the printed card design with patterns and a photo of the holder.

not_physical: anything else, including
- a document typed or designed on a computer: plain text on a blank background, no card design;
- a screenshot or digital image of an ID;
- a photo of an ID shown on a phone or computer screen: visible pixels, moire stripes, a screen edge;
- a paper printout or photocopy of an ID;
- an image that looks edited: text pasted over the card, mismatched fonts, patches;
- something that is not an ID at all.

unsure: the photo is too dark, blurred or cropped to tell.

A real card photographed badly (glare, a tilt, a worn or laminated card, a cheap phone camera) is still physical_card. Do not judge whose ID it is. Write "reason" as one short plain sentence, and never repeat a name, number or date from the ID.`

/** Downscaled JPEG: enough to see the card's material, small enough to be quick. */
async function forClaude(image: Buffer): Promise<string> {
  const out = await sharp(image).rotate().resize({ width: 1568, height: 1568, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer()
  return out.toString("base64")
}

/**
 * For the end-to-end tests only, never in production: ID_CARD_CHECK_FAKE set
 * to physical_card, not_physical or error answers without calling Claude, so
 * the route can be tested on a machine with no API key.
 */
function fakeAnswer(): { ok: true; check: CardCheck } | { ok: false; error: string } | null {
  if (process.env.NODE_ENV === "production") return null
  const v = process.env.ID_CARD_CHECK_FAKE
  if (v === "physical_card") return { ok: true, check: { verdict: "physical_card", kind: "card_photo", reason: "test" } }
  if (v === "not_physical") return { ok: true, check: { verdict: "not_physical", kind: "typed_or_digital_document", reason: "test" } }
  if (v === "error") return { ok: false, error: "test error" }
  return null
}

export async function runCardCheck(
  image: Buffer,
  idTypeLabel: string,
): Promise<{ ok: true; check: CardCheck } | { ok: false; error: string }> {
  const fake = fakeAnswer()
  if (fake) return fake
  try {
    // The same call shape as describeListingPhoto() in @/lib/item-describe,
    // which already runs in production. A safety decline (stop_reason
    // "refusal") is an error here: the person is asked to try again.
    const message = await anthropic().messages.parse(
      {
        model: CARD_CHECK_MODEL,
        max_tokens: 2000,
        // A yes/no look at one photo: low effort is enough, and keeps it quick.
        output_config: { effort: "low", format: zodOutputFormat(outputSchema) },
        system: SYSTEM,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: await forClaude(image) } },
            { type: "text", text: `The person chose: ${idTypeLabel}.` },
          ],
        }],
      },
      // One try: with a retry it could outlast the text reader.
      { timeout: TIMEOUT_MS, maxRetries: 0 },
    )
    // The verdict and token counts only; never the photo or what is on it.
    console.info(`[id-card-check] stop=${message.stop_reason} model=${message.model} in=${message.usage.input_tokens} out=${message.usage.output_tokens} verdict=${message.parsed_output?.verdict ?? "-"} kind=${message.parsed_output?.kind ?? "-"}`)
    if (message.stop_reason === "refusal") return { ok: false, error: "refused" }
    if (message.stop_reason !== "end_turn" || !message.parsed_output) return { ok: false, error: `no answer (${message.stop_reason})` }
    return { ok: true, check: message.parsed_output }
  } catch (e) {
    const status = e instanceof Anthropic.APIError ? e.status : undefined
    // The error's class and status; never its message, which can quote the body.
    const error = `${e instanceof Error ? e.constructor.name : "unknown"} ${status ?? ""}`.trim()
    console.error(`[id-card-check] failed: ${error}`)
    return { ok: false, error }
  }
}
