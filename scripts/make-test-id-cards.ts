// Draws plain SYNTHETIC test cards for scripts/eval-id-auto-check.ts (10 Dec 2026).
//
//   npx tsx --tsconfig tsconfig.json scripts/make-test-id-cards.ts <output folder>
//
// Writes one PNG per case and the matching cases.json into <output folder>.
// These are NOT IDs and do not look like them: black text on white, no photo,
// no seal, no design, every name and number made up, and each card stamped
// "TEST SPECIMEN - NOT A VALID ID". They carry only the printed words the
// automatic check reads (heading, labels, number, dates), so they test the
// RULES and the number reading on clean input. How the check copes with real
// photos (glare, lamination, angles) is only measured with real cards.

import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import sharp from "sharp"

export type IdType = "NATIONAL_ID" | "DRIVERS_LICENCE" | "PASSPORT" | "UMID" | "PHILHEALTH" | "POSTAL_ID" | "VOTERS_ID"

export interface Person { last: string; given: string; dob: string /* YYYY-MM-DD */ }
interface Card { type: IdType; number: string; lines: (p: Person) => string[] }

export const JUAN: Person = { last: "DELA CRUZ", given: "JUAN", dob: "1995-01-15" }
export const MARIA: Person = { last: "SANTOS", given: "MARIA", dob: "1998-06-14" }

const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"]
const long = (ymd: string) => { const [y, m, d] = ymd.split("-"); return `${MONTHS[+m - 1]} ${+d}, ${y}` }
const slash = (ymd: string) => ymd.replace(/-/g, "/")

// Passport code line check digit (ICAO 9303), so the code line on the test
// passport is one the check can trust.
const mrzValue = (c: string) => (c === "<" ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55)
const check = (s: string) => String([...s].reduce((sum, c, i) => sum + mrzValue(c) * [7, 3, 1][i % 3], 0) % 10)
const yymmdd = (ymd: string) => ymd.slice(2).replace(/-/g, "")
function mrz(p: Person, number: string, expiry: string): string[] {
  const name = `P<PHL${p.last.replace(/ /g, "<")}<<${p.given.replace(/ /g, "<")}`.padEnd(44, "<")
  const birth = yymmdd(p.dob)
  const exp = yymmdd(expiry)
  const line2 = `${number}${check(number)}PHL${birth}${check(birth)}M${exp}${check(exp)}`.padEnd(42, "<") + "<0"
  return [name, line2]
}

export const CARDS: Card[] = [
  { type: "NATIONAL_ID", number: "4821-7730-1956-2084", lines: (p) => [
    "REPUBLIKA NG PILIPINAS", "Republic of the Philippines", "PAMBANSANG PAGKAKAKILANLAN", "Philippine Identification Card",
    "4821-7730-1956-2084",
    `Apelyido/Last Name: ${p.last}`, `Mga Pangalan/Given Names: ${p.given}`,
    `Petsa ng Kapanganakan/Date of Birth: ${long(p.dob)}`] },
  { type: "DRIVERS_LICENCE", number: "D07-19-482215", lines: (p) => [
    "REPUBLIC OF THE PHILIPPINES", "LAND TRANSPORTATION OFFICE", "NON-PROFESSIONAL DRIVER'S LICENSE",
    `Last Name, First Name: ${p.last}, ${p.given}`,
    `Date of Birth: ${slash(p.dob)}`,
    "License No.: D07-19-482215", "Expiration Date: 2030/03/01"] },
  { type: "PASSPORT", number: "P4729163B", lines: (p) => [
    "REPUBLIKA NG PILIPINAS / REPUBLIC OF THE PHILIPPINES", "PASAPORTE / PASSPORT",
    "Passport No.: P4729163B",
    `Apelyido/Surname: ${p.last}`, `Mga Pangalan/Given names: ${p.given}`,
    `Petsa ng Kapanganakan/Date of birth: ${long(p.dob)}`,
    "Date of expiry: MARCH 1, 2032",
    ...mrz(p, "P4729163B", "2032-03-01")] },
  { type: "UMID", number: "0111-4827391-5", lines: (p) => [
    "REPUBLIC OF THE PHILIPPINES", "UNIFIED MULTI-PURPOSE ID",
    "CRN-0111-4827391-5",
    `Surname: ${p.last}`, `Given Name: ${p.given}`,
    `Date of Birth: ${slash(p.dob)}`] },
  { type: "PHILHEALTH", number: "19-284736105-7", lines: (p) => [
    "REPUBLIC OF THE PHILIPPINES", "PHILIPPINE HEALTH INSURANCE CORPORATION", "PHILHEALTH",
    "19-284736105-7",
    `${p.last}, ${p.given}`,
    `Date of Birth: ${long(p.dob)}`] },
  { type: "POSTAL_ID", number: "300271849362P", lines: (p) => [
    "REPUBLIC OF THE PHILIPPINES", "PHILIPPINE POSTAL CORPORATION", "POSTAL IDENTITY CARD",
    `Surname: ${p.last}`, `Given Name: ${p.given}`,
    `Date of Birth: ${long(p.dob)}`,
    "PRN 300271849362P", "Valid Until: MARCH 1, 2029"] },
  { type: "VOTERS_ID", number: "5931-0047B-C2846DEF20000-1", lines: (p) => [
    "REPUBLIC OF THE PHILIPPINES", "COMMISSION ON ELECTIONS", "VOTER'S IDENTIFICATION CARD",
    "VIN: 5931-0047B-C2846DEF20000-1",
    `Surname: ${p.last}`, `Given Name: ${p.given}`,
    `Date of Birth: ${long(p.dob)}`] },
]

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;")

function svg(lines: string[]): string {
  const W = 1400
  const top = 70
  const step = 58
  const H = top + lines.length * step + 110
  const text = lines.map((l, i) =>
    `<text x="50" y="${top + i * step}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" fill="#111">${esc(l)}</text>`).join("")
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<rect width="100%" height="100%" fill="#fff"/>
<rect x="10" y="10" width="${W - 20}" height="${H - 20}" fill="none" stroke="#999" stroke-width="3"/>
${text}
<text x="50" y="${H - 40}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="30" font-weight="bold" fill="#b00">TEST SPECIMEN - NOT A VALID ID</text>
</svg>`
}

/**
 * One card as PNG bytes, for a harness that sends it straight to the route
 * (scripts/verify-id-identity-rules.ts). `number` replaces the card's printed
 * number, so two cards can differ by one digit; `withoutNumber` leaves the
 * number line off, a card on which no number can be read.
 */
export async function renderCard(type: IdType, person: Person, opts: { number?: string; withoutNumber?: boolean } = {}): Promise<Buffer> {
  const card = CARDS.find((c) => c.type === type)!
  let lines = card.lines(person)
  if (opts.withoutNumber) lines = lines.filter((l) => !l.includes(card.number))
  else if (opts.number) lines = lines.map((l) => l.split(card.number).join(opts.number!))
  return sharp(Buffer.from(svg(lines))).png().toBuffer()
}

async function main() {
  const out = process.argv[2]
  if (!out) throw new Error("Usage: make-test-id-cards.ts <output folder>")
  mkdirSync(out, { recursive: true })
  const cases: object[] = []
  const write = async (file: string, lines: string[], tilt: boolean) => {
    let img = sharp(Buffer.from(svg(lines)))
    // A second, rougher copy: turned a little and softened, as a phone photo is.
    if (tilt) img = sharp(await img.png().toBuffer()).rotate(2.5, { background: "#ffffff" }).blur(0.8)
    await img.png().toFile(path.join(out, file))
  }
  for (const c of CARDS) {
    const base = c.type.toLowerCase()
    for (const tilt of [false, true]) {
      const file = `${base}${tilt ? "-tilted" : ""}.png`
      await write(file, c.lines(JUAN), tilt)
      cases.push({ file, kind: tilt ? "genuine-tilted" : "genuine", expect: "APPROVED", selectedType: c.type,
        typedNumber: c.number, accountName: "Juan Dela Cruz", accountDob: JUAN.dob })
    }
  }
  // Somebody else's card: a different name, and the right name with a
  // different date of birth. Both must be refused.
  const nid = CARDS[0]
  await write("national_id-someone-else.png", nid.lines(MARIA), false)
  cases.push({ file: "national_id-someone-else.png", kind: "other-person", expect: "NAME_MISMATCH", selectedType: "NATIONAL_ID",
    typedNumber: nid.number, accountName: "Juan Dela Cruz", accountDob: JUAN.dob })
  await write("national_id-other-birthdate.png", nid.lines({ ...JUAN, dob: "1990-02-02" }), false)
  cases.push({ file: "national_id-other-birthdate.png", kind: "other-birthdate", expect: "NAME_MISMATCH", selectedType: "NATIONAL_ID",
    typedNumber: nid.number, accountName: "Juan Dela Cruz", accountDob: JUAN.dob })

  writeFileSync(path.join(out, "cases.json"), JSON.stringify(cases, null, 2))
  console.log(`Wrote ${cases.length} test cards and cases.json to ${out}`)
}
// Only when run directly, not when a harness imports renderCard().
if (process.argv[1] && /make-test-id-cards/.test(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1) })
