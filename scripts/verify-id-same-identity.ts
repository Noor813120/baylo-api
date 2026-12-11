// One person, two IDs (10 Dec 2026): findSameIdentityAccounts() against real
// rows in a scratch schema. Which accounts it finds decides whether an ID the
// automatic check approved is refused as a second account
// (POST /api/v1/id-verification, ID_SAME_IDENTITY since 11 Dec 2026). The
// route itself, end to end, is cases 11 and 12 of
// scripts/verify-id-identity-rules.ts (needs a dev server).
// Also (11 Dec 2026): the three-attempt cap counts only the last 7 days, and
// says when a try comes back.
//
//   npx tsx --env-file=.env scripts/verify-id-same-identity.ts   (scratch schema only)
import prisma from "../src/lib/prisma"
import { findSameIdentityAccounts, hashIdNumber, identityName, ID_ATTEMPT_WINDOW_DAYS, loadIdVerificationState, nextTryLine } from "../src/lib/id-verification"
import { requireScratchSchema } from "./lib/live-guard"

const P = "zzsame-"
let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`) }
}

const day = (d: string) => new Date(`${d}T00:00:00Z`)
let n = 0
async function user(name: string, dob: string | null, idStatus?: "APPROVED" | "PENDING" | "REJECTED", grandfathered = false) {
  n++
  const u = await prisma.user.create({
    data: {
      name, email: `${P}${n}@test.local`, isVerified: true, role: "USER", leaves: 0, lifetimeLeaves: 0,
      dateOfBirth: dob ? day(dob) : null, idVerifiedGrandfatheredAt: grandfathered ? new Date() : null,
    },
    select: { id: true },
  })
  if (idStatus) {
    const h = hashIdNumber(`ZZSAME${String(n).padStart(6, "0")}`)
    await prisma.idVerification.create({
      data: { userId: u.id, idType: "UMID", idNumberHash: h, claimKey: idStatus === "REJECTED" ? null : h, status: idStatus, attemptCount: 1, submittedAt: new Date() },
    })
  }
  return u.id
}

async function cleanup() {
  const ids = (await prisma.user.findMany({ where: { email: { startsWith: P } }, select: { id: true } })).map((u) => u.id)
  await prisma.idVerification.deleteMany({ where: { userId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
}

async function main() {
  requireScratchSchema("scripts/verify-id-same-identity.ts")
  await cleanup()

  console.log("\nnames compared as a person reads them")
  check("case, spacing, dots and accents ignored", identityName("  JUAN  Dela-Cruz Jr. ") === identityName("juan dela cruz jr") && identityName("José Peña") === identityName("jose pena"))
  check("a different name stays different", identityName("Juan Dela Cruz") !== identityName("Juan Cruz"))

  const DOB = "1995-01-15"
  const verified = await user("Juan Dela Cruz", DOB, "APPROVED")
  const pending = await user("JUAN DELA  CRUZ", DOB, "PENDING")
  const grand = await user("juan dela cruz", DOB, undefined, true)
  await user("Juan Dela Cruz", DOB, "REJECTED") // refused: not verified
  await user("Juan Dela Cruz", DOB) // never sent an ID
  await user("Juan Dela Cruz", "1991-07-07", "APPROVED") // namesake, other birthday
  await user("Juan Santos", DOB, "APPROVED") // same birthday, other name
  const me = await user("Juan Dela Cruz", DOB)

  console.log("\nwho counts as the same identity")
  const found = await findSameIdentityAccounts(me, "Juan Dela Cruz", day(DOB))
  check("finds the verified account", found.includes(verified), found)
  check("finds the one waiting for review", found.includes(pending), found)
  check("finds a grandfathered account", found.includes(grand), found)
  check("nothing else: not refused, not unverified, not another birthday, not another name", found.length === 3, found)
  check("never the account itself", !found.includes(me))
  check("found from the other side too (the verified account's view)", (await findSameIdentityAccounts(verified, "Juan Dela Cruz", day(DOB))).includes(pending))
  check("no birth date: nothing", (await findSameIdentityAccounts(me, "Juan Dela Cruz", null)).length === 0)
  check("a unique name and birth date: nothing", (await findSameIdentityAccounts(me, "Liza Soberano Reyes", day("2000-02-29"))).length === 0)

  console.log("\nthree attempts per 7 days, not for life")
  const DAY = 24 * 60 * 60 * 1000
  const refused = async (userId: string, daysAgo: number, k: number) => {
    const h = hashIdNumber(`ZZWIN${userId.slice(-6)}${k}`)
    await prisma.idVerification.create({
      data: { userId, idType: "UMID", idNumberHash: h, claimKey: null, status: "REJECTED", rejectionReason: "BLURRY_PHOTO", attemptCount: k, submittedAt: new Date(Date.now() - daysAgo * DAY) },
    })
  }
  const old = await user("Window Old", "1990-01-01")
  for (const k of [1, 2, 3]) await refused(old, ID_ATTEMPT_WINDOW_DAYS + 1, k)
  const so = await loadIdVerificationState(old)
  check("three refusals over a week ago: three tries back", so.attemptsRemaining === 3 && so.status === "rejected" && so.nextAttemptAt === null, so)
  const recent = await user("Window Recent", "1990-01-01")
  await refused(recent, 5, 1); await refused(recent, 2, 2); await refused(recent, 0, 3)
  const sr = await loadIdVerificationState(recent)
  check("three refusals this week: none left, 'exhausted'", sr.attemptsRemaining === 0 && sr.status === "exhausted", sr)
  const back = sr.nextAttemptAt ? (sr.nextAttemptAt.getTime() - Date.now()) / DAY : -1
  check("a try comes back when the oldest is 7 days old (in 2 days)", back > 1.9 && back < 2.1, back)
  const mixed = await user("Window Mixed", "1990-01-01")
  await refused(mixed, 10, 1); await refused(mixed, 3, 2); await refused(mixed, 1, 3)
  const sm = await loadIdVerificationState(mixed)
  check("one old and two recent: one try left", sm.attemptsRemaining === 1 && sm.status === "rejected" && sm.nextAttemptAt === null, sm)
  check("the line says a date and what usually works", /^You can try again on \d{1,2} [A-Z][a-z]{2} \d{4}\. A different type of ID/.test(nextTryLine(new Date("2026-12-18T03:00:00Z"))), nextTryLine(new Date("2026-12-18T03:00:00Z")))

  await cleanup()
  console.log(`\nverify-id-same-identity: ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await cleanup().catch(() => undefined)
  process.exit(1)
})
