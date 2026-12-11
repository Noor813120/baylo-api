// The automatic shop check end to end, against a dev server on a scratch
// database (11 Dec 2026). Synthetic certificates only (make-test-certificates).
//
//   ACCEPT_BASE=http://127.0.0.1:3100 DATABASE_URL=...?schema=scratch_x \
//     npx tsx --tsconfig tsconfig.json scripts/verify-org-auto-http.ts

import prisma from "../src/lib/prisma"
import { signAccessToken } from "../src/lib/auth-tokens"
import { requireScratchSchema } from "./lib/live-guard"
import { dti, renderPage } from "./make-test-certificates"

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON from the wire
type Wire = any

requireScratchSchema("verify-org-auto-http")
const BASE = process.env.ACCEPT_BASE ?? "http://127.0.0.1:3100"
const P = `zzorg-${Date.now()}-`
let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`) }
}

async function makeUser(tag: string, name: string, idVerified: boolean) {
  const u = await prisma.user.create({
    data: {
      name, email: `${P}${tag}@test.local`, isVerified: true, role: "USER", leaves: 0, lifetimeLeaves: 0,
      idVerifiedGrandfatheredAt: idVerified ? new Date() : null,
    },
    select: { id: true },
  })
  return { id: u.id, token: await signAccessToken(u.id) }
}

async function register(token: string, fields: { name: string; number: string }, page: Buffer) {
  const form = new FormData()
  form.append("name", fields.name)
  form.append("businessCategory", "SARI_SARI")
  form.append("dtiRegistrationNumber", fields.number)
  form.append("file", new Blob([new Uint8Array(page)], { type: "image/png" }), "cert.png")
  const res = await fetch(`${BASE}/api/v1/organizations`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form })
  return { status: res.status, body: (await res.json()) as Wire }
}

async function main() {
  const good = await renderPage(dti())
  const shop = { name: "Tindahan ni Aling Nena", number: "4827193" }

  console.log("1 owner without a verified ID")
  const noId = await makeUser("noid", "Maria Santos", false)
  let r = await register(noId.token, shop, good)
  check("403 ORG_OWNER_ID_REQUIRED", r.status === 403 && r.body.meta?.rule === "ORG_OWNER_ID_REQUIRED", r)
  const g = await fetch(`${BASE}/api/v1/organizations`, { headers: { Authorization: `Bearer ${noId.token}` } }).then((x) => x.json() as Promise<Wire>)
  check("GET says ownerIdVerified false", g.data?.ownerIdVerified === false && g.data?.autoCheck === true, g.data)

  console.log("2 someone else's certificate")
  const maria = await makeUser("maria", "Maria Santos", true)
  const pedro = await makeUser("pedro", "Pedro Reyes", true)
  r = await register(pedro.token, shop, good)
  check("400 ORG_DOCUMENT_REFUSED, owner", r.status === 400 && r.body.meta?.rule === "ORG_DOCUMENT_REFUSED" && /owner named/.test(r.body.error?.message), r)
  check("says 2 of 3 tries left", /2 of 3 tries left/.test(r.body.error?.message ?? ""), r.body.error?.message)
  check("no shop created", (await prisma.organization.count({ where: { ownerId: pedro.id } })) === 0)

  console.log("3 the owner's own valid certificate")
  r = await register(maria.token, shop, good)
  check("200 VERIFIED", r.status === 200 && r.body.data?.verificationStatus === "VERIFIED" && r.body.data?.verified === true, r)
  const org = await prisma.organization.findFirst({ where: { ownerId: maria.id } })
  check("row VERIFIED, no document stored", org?.verificationStatus === "VERIFIED" && !org.businessDocUrl && !org.businessDocPublicId, org)
  const grant = org ? await prisma.leafTransaction.count({ where: { userId: org.orgUserId, type: "SIGNUP_GRANT" } }) : 0
  check("welcome grant paid once", grant === 1, grant)
  const audit = org ? await prisma.adminAction.findFirst({ where: { targetId: org.id, action: "ORGANIZATION_VERIFIED" } }) : null
  check("audit row marks it automatic", !!audit && audit.actorId === maria.id && (audit.detail ?? "").includes('"auto":true'), audit)
  const note = await prisma.notification.count({ where: { userId: maria.id, entityType: "organization", type: "ID_VERIFICATION_APPROVED" } })
  check("owner notified", note === 1, note)

  console.log("4 the same registration number again")
  r = await register(pedro.token, { name: "Another Shop", number: "482-7193" }, good)
  check("409 ORG_NUMBER_TAKEN", r.status === 409 && r.body.meta?.rule === "ORG_NUMBER_TAKEN", r)
  r = await register(maria.token, shop, good)
  check("verified owner cannot register a second shop", r.status === 409, r)

  console.log("5 three refusals in a week")
  const juan = await makeUser("juan", "Juan Dela Cruz", true)
  const other = { name: "Juan Hardware", number: "7700112" }
  for (let i = 1; i <= 3; i++) {
    r = await register(juan.token, other, good)
    check(`refusal ${i} is 400`, r.status === 400, r.status)
  }
  check("last refusal says it was the last try", /last try this week/.test(r.body.error?.message ?? ""), r.body.error?.message)
  r = await register(juan.token, other, good)
  check("4th: 403 ORG_CHECK_EXHAUSTED with a date", r.status === 403 && r.body.meta?.rule === "ORG_CHECK_EXHAUSTED" && !!r.body.meta?.nextAttemptAt, r)

  console.log("6 an older REJECTED shop is re-checked")
  const ana = await makeUser("ana", "Ana Lim", true)
  const orgUser = await prisma.user.create({ data: { name: "Old Name", email: `${P}anaorg@accounts.baylo.invalid`, isOrgAccount: true, signupGrantClaimed: true }, select: { id: true } })
  const old = await prisma.organization.create({
    data: { orgUserId: orgUser.id, name: "Old Name", businessCategory: "RETAIL", ownerId: ana.id, ownerJoinedAt: new Date(), verificationStatus: "REJECTED", rejectionReason: "BLURRY_DOCUMENT", dtiRegistrationNumber: "1112223" },
  })
  r = await register(ana.token, { name: "Lim Bakery", number: "5550001" }, await renderPage(dti({ business: "LIM BAKERY", owner: "ANA LIM", number: "5550001" })))
  const after = await prisma.organization.findUnique({ where: { id: old.id } })
  check("200, same shop now VERIFIED with the new details", r.status === 200 && r.body.data?.organizationId === old.id && after?.verificationStatus === "VERIFIED" && after.name === "Lim Bakery" && after.dtiRegistrationNumber === "5550001", { r, after })
  check("no second shop", (await prisma.organization.count({ where: { ownerId: ana.id } })) === 1)

  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}
void main()
