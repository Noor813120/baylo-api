// Acceptance harness for the ID identity rules (10 Dec 2026).
//
// Drives the REAL routes over HTTP against a dev server, and reads the
// database only to build fixtures and to check what the routes wrote, like
// scripts/verify-id-verification.ts. The ID photos are synthetic test cards
// (scripts/make-test-id-cards.ts), so the automatic check runs for real.
//
//   1  GET says the number is read off the photo
//   2  a card sent WITHOUT a typed number is approved, its claimKey is the
//      number printed on it, and the row records that it came from the photo
//   3  once approved, the name cannot be changed; other profile fields can
//   4  the same card on another account (same name and birth date copied) is
//      refused as already registered, and so is a card one digit off
//   5  a card whose number cannot be read: 400 ID_NUMBER_UNREADABLE, no row,
//      no attempt spent
//   6  a card whose birth date differs from the account's is refused, and a
//      REFUSED submission does not lock the name
//   7  a typed number (what an older app sends) still works
//   8  ID header words ("Republic", "Pilipinas") are refused as a name, on
//      registration and on profile update
//   9  a PENDING submission locks the name and a missing date of birth
//  10  a rename sent while the photo is being read never leaves an approved
//      ID on an account whose name no longer matches it
//  11  one person, two IDs: a second account with the same name and birth
//      date as a verified one, sending a DIFFERENT card, is refused
//      automatically (409 ID_SAME_IDENTITY, 11 Dec 2026): nothing written
//  12  a namesake with a different birth date is still approved automatically
//
// Run (from baylo/, with a dev server on BASE, against a scratch schema):
//   npx tsx --env-file=.env scripts/verify-id-identity-rules.ts
// The dev server must run the automatic check (ID_AUTO_CHECK not 0) and NOT
// ID_VERIFICATION_DEV_AUTO_APPROVE=1.
import prisma from "../src/lib/prisma"
import { signAccessToken } from "../src/lib/auth-tokens"
import { hashIdNumber } from "../src/lib/id-verification"
import { destroyIdImage } from "../src/lib/id-verification-image"
import { requireScratchSchema } from "./lib/live-guard"
import { CARDS, JUAN, MARIA, renderCard, type IdType, type Person } from "./make-test-id-cards"

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON from the wire and the autoChecks column
type Wire = any

const BASE = process.env.ACCEPT_BASE ?? "http://127.0.0.1:3100"
const P = "zzidr-"

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`) }
}

const NID = CARDS.find((c) => c.type === "NATIONAL_ID")!.number

async function makeUser(tag: string, name: string, dob: string | null) {
  const u = await prisma.user.create({
    data: {
      name, email: `${P}${tag}@test.local`, isVerified: true, role: "USER", leaves: 0, lifetimeLeaves: 0,
      dateOfBirth: dob ? new Date(`${dob}T00:00:00Z`) : null,
    },
    select: { id: true },
  })
  return { id: u.id, token: await signAccessToken(u.id) }
}

async function call(token: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, Wire> | null }
}

async function submit(token: string, type: IdType, png: Buffer, typedNumber?: string) {
  const form = new FormData()
  form.append("idType", type.toLowerCase())
  if (typedNumber) form.append("idNumber", typedNumber)
  form.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "id.png")
  const res = await fetch(`${BASE}/api/v1/id-verification`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form })
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, Wire> | null }
}

const rows = (userId: string) => prisma.idVerification.findMany({ where: { userId }, orderBy: { submittedAt: "asc" } })
const nameOf = async (id: string) => (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { startsWith: P } }, select: { id: true } })
  const ids = users.map((u) => u.id)
  // A PENDING submission's photo was uploaded for the admin (case 11).
  const stored = await prisma.idVerification.findMany({ where: { userId: { in: ids }, imagePublicId: { not: null } }, select: { imagePublicId: true } })
  for (const r of stored) await destroyIdImage(r.imagePublicId!).catch(() => undefined)
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } })
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } })
  await prisma.idVerification.deleteMany({ where: { userId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
}

async function main() {
  requireScratchSchema("scripts/verify-id-identity-rules.ts")
  await cleanup()

  // ── 1 ──
  console.log("\n1  the screen is told the number is read off the photo")
  const juan = await makeUser("juan", "Juan Dela Cruz", JUAN.dob)
  const g = await call(juan.token, "GET", "/api/v1/id-verification")
  check("GET numberFromPhoto is true", g.body?.data?.numberFromPhoto === true, g.body?.data?.numberFromPhoto)

  // ── 2 ──
  console.log("\n2  no typed number: read off the photo, approved, claimed")
  const card = await renderCard("NATIONAL_ID", JUAN)
  const s2 = await submit(juan.token, "NATIONAL_ID", card)
  check("200 and approved", s2.status === 200 && s2.body?.data?.status === "approved", s2.body)
  const [r2] = await rows(juan.id)
  check("row APPROVED", r2?.status === "APPROVED", r2?.status)
  check("claimKey is the digest of the printed number", r2?.claimKey === hashIdNumber(NID))
  check("autoChecks records the number came from the photo", (r2?.autoChecks as Wire)?.detail?.numberSource === "photo")
  check("birth date check passed", (r2?.autoChecks as Wire)?.checks?.dob === "pass")

  // ── 3 ──
  console.log("\n3  approved: name locked, the rest of the profile is not")
  const p3 = await call(juan.token, "PATCH", "/api/user", { name: "Juan Santos" })
  check("rename refused 409 NAME_LOCKED_BY_ID", p3.status === 409 && p3.body?.code === "NAME_LOCKED_BY_ID", p3)
  check("name unchanged", (await nameOf(juan.id)) === "Juan Dela Cruz")
  const p3b = await call(juan.token, "PATCH", "/api/user", { bio: "hello" })
  check("bio-only save still works", p3b.status === 200, p3b)
  const p3c = await call(juan.token, "PATCH", "/api/user", { name: "Juan Dela Cruz", bio: "hello again" })
  check("save resending the SAME name still works (older app)", p3c.status === 200, p3c)

  // ── 4 ──
  console.log("\n4  the same card on another account, name and birth date copied")
  const copy = await makeUser("copy", "Juan Dela Cruz", JUAN.dob)
  const s4 = await submit(copy.token, "NATIONAL_ID", card)
  check("409 ID_ALREADY_REGISTERED", s4.status === 409 && s4.body?.meta?.rule === "ID_ALREADY_REGISTERED", s4.body)
  check("no row written, no attempt spent", (await rows(copy.id)).length === 0)
  const near = await renderCard("NATIONAL_ID", JUAN, { number: NID.slice(0, -1) + (NID.endsWith("4") ? "5" : "4") })
  const s4b = await submit(copy.token, "NATIONAL_ID", near)
  check("a card one digit off is refused too", s4b.status === 409 && s4b.body?.meta?.rule === "ID_ALREADY_REGISTERED", s4b.body)
  const s4c = await submit(copy.token, "NATIONAL_ID", card, NID)
  check("typing the same number is refused too", s4c.status === 409 && s4c.body?.meta?.rule === "ID_ALREADY_REGISTERED", s4c.body)

  // ── 5 ──
  console.log("\n5  no number readable on the card")
  const maria = await makeUser("maria", "Maria Santos", MARIA.dob)
  const s5 = await submit(maria.token, "UMID", await renderCard("UMID", MARIA, { withoutNumber: true }))
  check("400 ID_NUMBER_UNREADABLE", s5.status === 400 && s5.body?.meta?.rule === "ID_NUMBER_UNREADABLE", s5.body)
  check("no row, no attempt spent", (await rows(maria.id)).length === 0)

  // ── 6 ──
  console.log("\n6  right name, different birth date")
  const ana = await makeUser("ana", "Maria Santos", "1990-02-02")
  const s6 = await submit(ana.token, "PHILHEALTH", await renderCard("PHILHEALTH", MARIA))
  const [r6] = await rows(ana.id)
  check("REJECTED as NAME_MISMATCH", r6?.status === "REJECTED" && r6?.rejectionReason === "NAME_MISMATCH", { status: s6.status, row: r6?.status, reason: r6?.rejectionReason })
  check("birth date check failed", (r6?.autoChecks as Wire)?.checks?.dob === "fail")
  check("claim freed (claimKey null)", r6?.claimKey === null)
  check("message mentions the date of birth", /date of birth/i.test(s6.body?.data?.latest?.rejectionFix ?? ""), s6.body?.data?.latest?.rejectionFix)
  const p6 = await call(ana.token, "PATCH", "/api/user", { name: "Ana Reyes" })
  check("after a refusal the name can still be corrected", p6.status === 200, p6)

  // ── 7 ──
  console.log("\n7  typed number, as an older app sends it")
  const s7 = await submit(maria.token, "PHILHEALTH", await renderCard("PHILHEALTH", MARIA), CARDS.find((c) => c.type === "PHILHEALTH")!.number)
  const [r7] = await rows(maria.id)
  check("approved", s7.status === 200 && r7?.status === "APPROVED", { status: s7.status, body: s7.body?.error, row: r7?.status })
  check("autoChecks records a typed number", (r7?.autoChecks as Wire)?.detail?.numberSource === "typed")

  // ── 8 ──
  console.log("\n8  ID header words in a name")
  const reg = await call(null, "POST", "/api/auth/register", { name: "Republic Pilipinas", email: `${P}reg@test.local`, password: "a-long-password-1", dateOfBirth: "1995-01-15" })
  // Registration is rate-limited per address: several runs in a minute get a
  // 429, which says nothing either way about the name rule.
  if (reg.status === 429) console.log("  SKIP  register refused 400 (registration rate limit hit; run again in a minute)")
  else check("register refused 400", reg.status === 400 && /Republic/.test(reg.body?.error ?? ""), reg)
  const fresh = await makeUser("fresh", "Leo Reyes", "1996-03-03")
  const p8 = await call(fresh.token, "PATCH", "/api/user", { name: "Juan republik" })
  check("rename refused 400 (fuzzy, any case)", p8.status === 400, p8)
  const p8b = await call(fresh.token, "PATCH", "/api/user", { name: "Leo Ng" })
  check("a real short surname (Ng) is fine", p8b.status === 200, p8b)

  // ── 9 ──
  console.log("\n9  PENDING locks the name and a missing date of birth")
  const pend = await makeUser("pend", "Rosa Lim", null)
  await prisma.idVerification.create({
    data: { userId: pend.id, idType: "UMID", idNumberHash: hashIdNumber("ZZPEND0001"), claimKey: hashIdNumber("ZZPEND0001"), status: "PENDING", attemptCount: 1, submittedAt: new Date() },
  })
  const p9 = await call(pend.token, "PATCH", "/api/user", { name: "Rosa Tan" })
  check("rename refused 409 NAME_LOCKED_BY_ID", p9.status === 409 && p9.body?.code === "NAME_LOCKED_BY_ID", p9)
  const d9 = await call(pend.token, "POST", "/api/auth/date-of-birth", { dateOfBirth: "1990-01-01" })
  check("adding a date of birth refused 409 DATE_OF_BIRTH_LOCKED_BY_ID", d9.status === 409 && d9.body?.code === "DATE_OF_BIRTH_LOCKED_BY_ID", d9)

  // ── 10 ──
  console.log("\n10  rename back while the photo is being read")
  const CARLO: Person = { last: "MENDOZA", given: "CARLO", dob: "1993-04-04" }
  const thief = await makeUser("thief", "Carlo Mendoza", CARLO.dob) // renamed to the card holder
  const carloCard = await renderCard("DRIVERS_LICENCE", CARLO)
  const pending = submit(thief.token, "DRIVERS_LICENCE", carloCard)
  await new Promise((r) => setTimeout(r, Number(process.env.RACE_DELAY_MS ?? 150)))
  const back = await call(thief.token, "PATCH", "/api/user", { name: "Leo Thief" })
  const s10 = await pending
  const after10 = await rows(thief.id)
  const finalName = await nameOf(thief.id)
  const approved = after10.some((r) => r.status === "APPROVED")
  console.log(`      (submit ${s10.status} ${s10.body?.meta?.rule ?? ""}, rename ${back.status}, final name "${finalName}", approved row: ${approved})`)
  check("never: approved ID with a different name on the account", !(approved && finalName !== "Carlo Mendoza"))
  // Which of the three orders happened depends on timing (RACE_DELAY_MS):
  //   rename landed before the photo was checked → checked against the new
  //     name, so not approved;
  //   rename landed DURING the read → the submission is undone;
  //   rename came after the row → the rename is refused.
  const renamedFirst = back.status === 200 && !approved && after10.every((r) => r.status === "REJECTED")
  const undone = s10.status === 409 && s10.body?.meta?.rule === "ID_IDENTITY_CHANGED" && after10.length === 0
  const lockedOut = back.status === 409 && approved && finalName === "Carlo Mendoza"
  check("the outcome is one of the three safe orders", renamedFirst || undone || lockedOut, { renamedFirst, undone, lockedOut })

  // ── 11 ──
  console.log("\n11  one person, two IDs: same name and birth date, a different card")
  // `copy` (case 4) is "Juan Dela Cruz", born the day Juan is, and Juan is
  // verified. A licence (its own number, nobody else's) passes every check.
  const s11 = await submit(copy.token, "DRIVERS_LICENCE", await renderCard("DRIVERS_LICENCE", JUAN, { number: "D11-23-905517" }))
  const [r11] = await rows(copy.id)
  check("409 ID_SAME_IDENTITY: refused automatically, no admin", s11.status === 409 && s11.body?.meta?.rule === "ID_SAME_IDENTITY", { status: s11.status, meta: s11.body?.meta, error: s11.body?.error })
  check("nothing written: no row, no attempt spent, no photo stored", r11 === undefined, r11 && { status: r11.status, image: !!r11.imagePublicId })
  check("the licence number is not claimed", !(await prisma.idVerification.findUnique({ where: { claimKey: hashIdNumber("D11-23-905517") }, select: { id: true } })))

  // ── 12 ──
  console.log("\n12  a namesake born another day is approved as before")
  const twin = await makeUser("namesake", "Juan Dela Cruz", "1991-07-07")
  const s12 = await submit(twin.token, "DRIVERS_LICENCE", await renderCard("DRIVERS_LICENCE", { ...JUAN, dob: "1991-07-07" }, { number: "D12-31-660284" }))
  const [r12] = await rows(twin.id)
  check("approved by the system", s12.status === 200 && r12?.status === "APPROVED" && s12.body?.meta?.decidedBy === "system", { status: s12.status, row: r12?.status, meta: s12.body?.meta })
  check("no review note", !(r12?.autoChecks as Wire)?.review)

  await cleanup()
  // ── 13 ──
  console.log("\n13  a relative's card with no readable number is refused, not a free retake")
  const juanR = await makeUser("juanrel", "Juan Santos", MARIA.dob)
  const s13 = await submit(juanR.token, "UMID", await renderCard("UMID", MARIA, { withoutNumber: true }))
  const [r13] = await rows(juanR.id)
  check("REJECTED as NAME_MISMATCH, not ID_NUMBER_UNREADABLE", s13.body?.meta?.rule !== "ID_NUMBER_UNREADABLE" && r13?.status === "REJECTED" && r13?.rejectionReason === "NAME_MISMATCH", { status: s13.status, body: s13.body, row: r13?.status, reason: r13?.rejectionReason })
  check("it counts as a try and claims no number", r13?.claimKey === null)

  console.log(`\nverify-id-identity-rules: ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await cleanup().catch(() => undefined)
  process.exit(1)
})
