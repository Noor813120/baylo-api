import { NextRequest } from "next/server"
import { z } from "zod"
import { resolveSession } from "@/lib/api-auth"
import { ok, unauthenticated } from "@/lib/v1/envelope"
import { parseJsonBody } from "@/lib/v1/body"
import { MEDICINE_BLOCKED_MESSAGE, medicineWord } from "@/lib/prohibited"
import { medicineFlagLine, recordMedicineFlag } from "@/lib/prohibited-flags"

export const dynamic = "force-dynamic"

const schema = z.object({
  title: z.string().max(200).optional(),
  description: z.string().max(5000).optional(),
})

/**
 * POST /api/v1/items/medicine-check (1 Dec 2026) — the posting wizard asks
 * this before leaving the Details step. A hit counts a flag against the
 * person (the third files a report) and returns the pop-up's words; a miss
 * counts nothing. Item create runs the same check, so skipping this call
 * gets nobody past it.
 */
export async function POST(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()
  const parsed = await parseJsonBody(req, schema)
  if (!parsed.ok) return parsed.response
  const { title, description } = parsed.data
  const word = medicineWord(title, description)
  if (!word) return ok({ blocked: false })
  const { flags, reported } = await recordMedicineFlag(session.user.id, title ?? word)
  return ok({ blocked: true, word, flags, reported, message: `${MEDICINE_BLOCKED_MESSAGE} ${medicineFlagLine(flags)}` })
}
