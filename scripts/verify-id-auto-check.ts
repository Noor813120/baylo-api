// Pure checks on the ID rules (4 Dec 2026): passport dates and code lines,
// two-digit years, two-column date rows, and the softer refusals.
//   npx tsx --tsconfig tsconfig.json scripts/verify-id-auto-check.ts
import assert from "node:assert/strict"
import { autoCheckId, findDates, isIdHeaderWord, nameHasIdHeaderWord, readMrz } from "../src/lib/id-auto-check"
import { personNameSchema } from "../src/lib/validation"

let n = 0
const ok = (name: string, fn: () => void) => { fn(); n++; console.log("ok", name) }
const ymd = (d: Date | null | undefined) => d?.toISOString().slice(0, 10)
const today = new Date("2026-12-04T00:00:00Z")

ok("bilingual passport month", () => {
  assert.deepEqual(findDates("Date of birth\n15 ENE/JAN 1995").map((d) => ymd(d.date)), ["1995-01-15"])
  assert.ok(findDates("14 HUN/JUN 1999").some((d) => ymd(d.date) === "1999-06-14"))
})
ok("day misread as letters", () => {
  assert.ok(findDates("ol MAR/MAR 2032").some((d) => ymd(d.date) === "2032-03-01"))
})
ok("two-digit year gives both centuries", () => {
  const got = findDates("15 Jan 95").map((d) => ymd(d.date))
  assert.deepEqual(got.sort(), ["1995-01-15", "2095-01-15"])
})
ok("MRZ with check digits", () => {
  const m = readMrz("P<PHLDELA<CRUZ<<JUAN<<<<<<<<<<<<<<<<<<<<<<<<\nP1234567A1PHL9501153M3203019<<<<<<<<<<<<<<04", today)
  assert.equal(m?.number, "P1234567A")
  assert.equal(ymd(m?.birth), "1995-01-15")
  assert.equal(ymd(m?.expiry), "2032-03-01")
})
ok("MRZ with a bad check digit is ignored", () => {
  const m = readMrz("P1234567A1PHL9501151M3203019<<<<<<<<<<<<<<04", today)
  assert.equal(m?.birth, null)
})

const passport = (extra: string) => `REPUBLIKA NG PILIPINAS REPUBLIC OF THE PHILIPPINES PASAPORTE PASSPORT
P PHL P1234567A Apelyido/Surname DELA CRUZ Mga Pangalan/Given names JUAN
${extra}`
const base = { ocrConfidence: 88, sharpness: 500, selectedType: "PASSPORT" as const, typedNumber: "P1234567A", accountName: "Juan Dela Cruz", accountDob: new Date("1995-01-15T00:00:00Z"), today }

ok("two-column issue/expiry row: the later date is the expiry", () => {
  const r = autoCheckId({ ...base, text: passport("Petsa ng Kapanganakan/Date of birth\n15 ENE/JAN 1995\nDate of issue    Date of expiry\n02 MAR/MAR 2022   01 MAR/MAR 2032") })
  assert.equal(r.decision, "APPROVED", JSON.stringify(r.checks))
})
ok("unlabelled recent date never refuses as under 18", () => {
  const r = autoCheckId({ ...base, ocrConfidence: 74, text: passport("Place of birth MANILA\n02 MAR/MAR 2022 01 MAR/MAR 2032") })
  assert.notEqual(r.reason, "UNDERAGE")
})
ok("own card with heading missed is a retake, not 'not a government ID'", () => {
  const r = autoCheckId({ ...base, selectedType: "NATIONAL_ID", typedNumber: "1234-5678-9012-3456", ocrConfidence: 85,
    text: "Apelyido/Last Name DELA CRUZ Mga Pangalan/Given Names JUAN Gitnang Apelyido REYES 1234-5678-9012-3456 Petsa ng Kapanganakan/Date of Birth JANUARY 15, 1995 some more text on the card here" })
  assert.equal(r.reason, "BLURRY_PHOTO")
})
ok("a stranger's card still fails on name", () => {
  const r = autoCheckId({ ...base, selectedType: "NATIONAL_ID", typedNumber: "1234-5678-9012-3456",
    text: "REPUBLIKA NG PILIPINAS PAMBANSANG PAGKAKAKILANLAN Philippine Identification Card 1234-5678-9012-3456 Apelyido/Last Name SANTOS Mga Pangalan/Given Names PEDRO Petsa ng Kapanganakan/Date of Birth JANUARY 15, 1995" })
  assert.equal(r.reason, "NAME_MISMATCH")
})

// ── 10 Dec 2026: the card's birth date must be the account's ────────────────
const nationalId = (dob: string, name = "Apelyido/Last Name DELA CRUZ Mga Pangalan/Given Names JUAN") =>
  `REPUBLIKA NG PILIPINAS PAMBANSANG PAGKAKAKILANLAN Philippine Identification Card 1234-5678-9012-3456 ${name} Petsa ng Kapanganakan/Date of Birth ${dob}`
const nid = { ...base, selectedType: "NATIONAL_ID" as const, typedNumber: "1234-5678-9012-3456" }

ok("own card, same birth date: approved, dob passes", () => {
  const r = autoCheckId({ ...nid, text: nationalId("JANUARY 15, 1995") })
  assert.equal(r.decision, "APPROVED", JSON.stringify(r.checks))
  assert.equal(r.checks.dob, "pass")
  assert.equal(r.detail.dobMatchesAccount, true)
})
ok("right name, different birth date, clean read: refused", () => {
  const r = autoCheckId({ ...nid, accountDob: new Date("1990-02-02T00:00:00Z"), text: nationalId("JANUARY 15, 1995") })
  assert.equal(r.decision, "REJECTED")
  assert.equal(r.reason, "NAME_MISMATCH")
  assert.equal(r.checks.dob, "fail")
  assert.equal(r.detail.dobMatchesAccount, false)
})
ok("different birth date on a code line: refused", () => {
  const r = autoCheckId({ ...base, accountDob: new Date("1990-02-02T00:00:00Z"),
    text: passport("P<PHLDELA<CRUZ<<JUAN<<<<<<<<<<<<<<<<<<<<<<<<\nP1234567A1PHL9501153M3203019<<<<<<<<<<<<<<04") })
  assert.equal(r.checks.dob, "fail", JSON.stringify(r.checks))
  assert.notEqual(r.decision, "APPROVED")
})
ok("different birth date on a shaky read: a retake, never approved", () => {
  const r = autoCheckId({ ...nid, ocrConfidence: 72, accountDob: new Date("1990-02-02T00:00:00Z"), text: nationalId("JANUARY 15, 1995") })
  assert.equal(r.checks.dob, "unknown")
  assert.equal(r.reason, "BLURRY_PHOTO")
})
ok("account's birth date only as the issue date: not a match", () => {
  const r = autoCheckId({ ...base, accountDob: new Date("2000-03-02T00:00:00Z"),
    text: passport("Petsa ng Kapanganakan/Date of birth\n15 ENE/JAN 1995\nDate of issue    Date of expiry\n02 MAR/MAR 2000   01 MAR/MAR 2032") })
  assert.notEqual(r.decision, "APPROVED", JSON.stringify(r.checks))
})
ok("no date of birth on the account: never approved", () => {
  const r = autoCheckId({ ...nid, accountDob: null, text: nationalId("JANUARY 15, 1995") })
  assert.equal(r.checks.dob, "unknown")
  assert.notEqual(r.decision, "APPROVED")
})

// ── 10 Dec 2026: ID header words in account names ───────────────────────────
ok("header words are recognised, case and small misspellings included", () => {
  for (const w of ["Republic", "REPUBLIKA", "pilipinas", "Philippines", "Philippine", "Republik", "Pilipnas", "Apelyido", "Pangalan"]) assert.ok(isIdHeaderWord(w), w)
  for (const w of ["Juan", "Dela", "Cruz", "Ng", "Pangilinan", "Felipe", "Philip", "Santos", "Reyes", "Pia"]) assert.ok(!isIdHeaderWord(w), w)
  assert.ok(nameHasIdHeaderWord("Republic-Pilipinas"))
  assert.ok(!nameHasIdHeaderWord("Maria Clara Ng-Pangilinan"))
})
ok("an account named with header words does not pass the name check on anybody's card", () => {
  const r = autoCheckId({ ...nid, accountName: "Republic Pilipinas",
    text: nationalId("JANUARY 15, 1995", "Apelyido/Last Name SANTOS Mga Pangalan/Given Names PEDRO") })
  assert.notEqual(r.checks.name, "pass")
  assert.notEqual(r.decision, "APPROVED")
})
ok("header words are refused as an account name", () => {
  assert.equal(personNameSchema.safeParse("Republic Pilipinas").success, false)
  assert.equal(personNameSchema.safeParse("juan REPUBLIKA").success, false)
  assert.equal(personNameSchema.safeParse("Juan Dela Cruz").success, true)
  assert.equal(personNameSchema.safeParse("Maria Ng").success, true)
})
console.log(`verify-id-auto-check: all ${n} checks passed`)
