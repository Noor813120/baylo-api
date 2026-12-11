// The physical-card check end to end (11 Dec 2026), against a dev server on a
// scratch database started with ID_CARD_CHECK_FAKE set (see @/lib/id-card-check):
//
//   CARD_FAKE=not_physical  (server: ID_CARD_CHECK_FAKE=not_physical)
//   CARD_FAKE=error         (server: ID_CARD_CHECK_FAKE=error, or no API key)
//
//   CARD_FAKE=... DATABASE_URL=...?schema=scratch_x npx tsx --tsconfig tsconfig.json scripts/verify-id-card-check-http.ts
//
// Synthetic test cards only (make-test-id-cards). With physical_card the
// whole of verify-id-identity-rules.ts applies unchanged.

import prisma from "../src/lib/prisma"
import { signAccessToken } from "../src/lib/auth-tokens"
import { requireScratchSchema } from "./lib/live-guard"
import { MARIA, renderCard } from "./make-test-id-cards"

requireScratchSchema("verify-id-card-check-http")
const BASE = process.env.ACCEPT_BASE ?? "http://127.0.0.1:3100"
const MODE = process.env.CARD_FAKE
let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`) }
}

async function main() {
  const u = await prisma.user.create({
    data: { name: "Maria Santos", email: `zzcard-${Date.now()}@test.local`, isVerified: true, role: "USER", leaves: 0, lifetimeLeaves: 0, dateOfBirth: new Date(`${MARIA.dob}T00:00:00Z`) },
    select: { id: true },
  })
  const form = new FormData()
  form.append("idType", "umid")
  form.append("file", new Blob([new Uint8Array(await renderCard("UMID", MARIA))], { type: "image/png" }), "id.png")
  const res = await fetch(`${BASE}/api/v1/id-verification`, { method: "POST", headers: { Authorization: `Bearer ${await signAccessToken(u.id)}` }, body: form })
  const body = (await res.json()) as { meta?: { rule?: string } }
  const rows = await prisma.idVerification.findMany({ where: { userId: u.id } })

  if (MODE === "not_physical") {
    console.log("a card the text checks pass, judged not a physical card")
    check("REJECTED as NOT_GOVERNMENT_ID", rows.length === 1 && rows[0].status === "REJECTED" && rows[0].rejectionReason === "NOT_GOVERNMENT_ID", { status: res.status, rows: rows.map((r) => [r.status, r.rejectionReason]) })
    check("a try was used, no number claimed", rows[0]?.attemptCount === 1 && rows[0]?.claimKey === null)
    check("the verdict is kept with the checks", JSON.stringify(rows[0]?.autoChecks ?? {}).includes('"not_physical"'))
  } else if (MODE === "error") {
    console.log("the physical-card check could not run")
    check("503 ID_CHECK_UNAVAILABLE", res.status === 503 && body.meta?.rule === "ID_CHECK_UNAVAILABLE", { status: res.status, body })
    check("never approved, nothing written, no try used", rows.length === 0)
  } else {
    throw new Error("set CARD_FAKE to not_physical or error")
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}
void main()
