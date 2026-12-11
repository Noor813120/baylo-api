// The automatic shop check on SYNTHETIC certificates (11 Dec 2026).
//
//   npx tsx --tsconfig tsconfig.json scripts/verify-org-auto-check.ts
//
// Plain black-on-white pages carrying only the printed words the check reads,
// every name and number made up, each stamped "TEST SPECIMEN - NOT A VALID
// CERTIFICATE". No real DTI or SEC certificate is used. They test the rules and
// the reading on clean input; real photos (glare, angles) are measured only
// with real certificates.

import { autoCheckOrgDocument } from "@/lib/org-auto-check"
import { runOrgAutoCheck } from "@/lib/org-auto-verify"
import { dti, permit, renderPage, sec } from "./make-test-certificates"

const TODAY = new Date(Date.UTC(2026, 11, 11))
let passed = 0
let failed = 0
function expect(label: string, got: unknown, want: unknown) {
  if (got === want) { passed++; console.log(`  ok    ${label}`) }
  else { failed++; console.log(`  FAIL  ${label}: got ${String(got)}, want ${String(want)}`) }
}

const base = { businessName: "Tindahan ni Aling Nena", registrationNumber: "4827193", ownerName: "Maria Santos", today: TODAY }
const decide = (lines: string[], over: Partial<typeof base> = {}) =>
  autoCheckOrgDocument({ text: lines.join("\n"), ocrConfidence: 90, sharpness: 100, ...base, ...over })

console.log("rules, on text")
const r = decide(dti())
expect("valid DTI approved", r.approved, true)
expect("valid DTI reads to 3 Mar 2029", r.validUntil?.toISOString().slice(0, 10), "2029-03-03")
expect("expired DTI refused", decide(dti({ from: "JANUARY 5, 2019", to: "JANUARY 5, 2024" })).reason, "EXPIRED_REGISTRATION")
expect("lone past date: retake", decide(dti({ from: "", to: "JANUARY 5, 2024" }).map((l) => l.replace("valid from  to", "valid to"))).reason, "BLURRY_DOCUMENT")
expect("wrong owner refused", decide(dti({ owner: "JUAN DELA CRUZ" })).message?.startsWith("The owner"), true)
expect("wrong business name refused", decide(dti(), { businessName: "Sari Store ni Pedro" }).message?.startsWith("The business name"), true)
expect("wrong number refused", decide(dti(), { registrationNumber: "9911223" }).message?.startsWith("The registration number"), true)
expect("number with dashes typed matches", decide(dti(), { registrationNumber: "482-7193" }).approved, true)
expect("SEC approved", decide(sec(), { businessName: "Bayanihan Trading Corporation", registrationNumber: "CS202418377" }).approved, true)
expect("SEC: no owner check", decide(sec(), { businessName: "Bayanihan Trading Corporation", registrationNumber: "CS202418377", ownerName: "Juan Dela Cruz" }).approved, true)
expect("mayor's permit: not accepted", decide(permit).reason, "WRONG_DOCUMENT_TYPE")
expect("a receipt: not a business document", decide(["OFFICIAL RECEIPT", "ITEM 1 COFFEE 120.00", "ITEM 2 BREAD 45.00", "ITEM 3 RICE 5KG 320.00", "ITEM 4 SARDINES 3PCS 75.00", "TOTAL 560.00 CASH 600.00 CHANGE 40.00", "THANK YOU FOR SHOPPING WITH US"]).reason, "NOT_A_BUSINESS_DOCUMENT")
expect("blurry refused", autoCheckOrgDocument({ text: dti().join("\n"), ocrConfidence: 90, sharpness: 5, ...base }).reason, "BLURRY_DOCUMENT")

console.log("\nreading, on synthetic certificate images")
const read = async (label: string, img: Buffer, ctx: Partial<typeof base>, want: { approved: boolean; reason?: string | null }) => {
  const out = await runOrgAutoCheck(img, { ...base, ...ctx })
  if (!out.ok) { failed++; console.log(`  FAIL  ${label}: reader error ${out.error}`); return }
  expect(`${label} (${out.ms} ms)`, out.result.approved, want.approved)
  if (want.reason !== undefined) expect(`${label}: reason`, out.result.reason, want.reason)
}
async function main() {
await read("DTI image approved", await renderPage(dti()), {}, { approved: true })
await read("expired DTI image refused", await renderPage(dti({ from: "JANUARY 5, 2019", to: "JANUARY 5, 2024" })), {}, { approved: false, reason: "EXPIRED_REGISTRATION" })
await read("someone else's DTI image refused", await renderPage(dti({ owner: "JUAN DELA CRUZ" })), {}, { approved: false, reason: "NAME_MISMATCH" })
await read("SEC image approved", await renderPage(sec()), { businessName: "Bayanihan Trading Corporation", registrationNumber: "CS202418377" }, { approved: true })
await read("permit image refused", await renderPage(permit), {}, { approved: false, reason: "WRONG_DOCUMENT_TYPE" })
await read("very blurry image refused", await renderPage(dti(), { blur: 12 }), {}, { approved: false })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
}
void main()
