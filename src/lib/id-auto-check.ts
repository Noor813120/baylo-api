/**
 * The automatic ID check: the RULES (28 Nov 2026). Pure, no I/O.
 *
 * The panel asked that ID validation be automatic instead of approved by an
 * admin. @/lib/id-ocr reads the photo with an open-source OCR model
 * (Tesseract, run on our own server; no paid API, nothing leaves Baylo) and
 * measures how sharp it is; this module decides from what was read.
 *
 * ── WHAT IS CHECKED ─────────────────────────────────────────────────────────
 *
 *   1  readable     enough text and a sharp enough photo (else: retake)
 *   2  document     the words printed on the selected ID type are there
 *                   ("LAND TRANSPORTATION OFFICE", "PHILHEALTH", …); another
 *                   type's words → wrong type; no government words at all →
 *                   not a government ID
 *   3  number       the number the user typed appears on the card, allowing
 *                   for OCR's usual confusions (O/0, I/1, S/5, B/8) and one
 *                   misread character on long numbers
 *   4  name         every part of the account name is on the card
 *   5  age          the date of birth on the card makes the holder 18+
 *   6  expiry       a licence, passport or postal ID is not past its date
 *   7  dob          the date of birth on the card IS the account's date of
 *                   birth (10 Dec 2026: was only recorded, now required). A
 *                   card whose birth date was surely read and differs is
 *                   refused; one whose birth date could not be surely read is
 *                   a retake, never an approval. With the name check this is
 *                   what stops one person verifying with somebody else's ID.
 *
 * Each check is "pass", "fail" or "unknown" (could not be read). The decision:
 *   - every check passes → APPROVED
 *   - a check fails on a well-read photo → REJECTED with that reason
 *   - only unknowns → REJECTED as "retake" (blurry / unreadable)
 * The route turns a non-approval on the user's LAST attempt into PENDING for
 * an admin instead (the agreed last resort), so a misread can never lock a
 * real person out.
 *
 * Only the outcome of each check is stored (IdVerification.autoChecks), never
 * the text read from the card.
 */

export type IdTypeDb = "NATIONAL_ID" | "DRIVERS_LICENCE" | "PASSPORT" | "UMID" | "PHILHEALTH" | "POSTAL_ID" | "VOTERS_ID"
export type AutoReason =
  | "BLURRY_PHOTO"
  | "NAME_MISMATCH"
  | "EXPIRED_ID"
  | "WRONG_DOCUMENT_TYPE"
  | "NOT_GOVERNMENT_ID"
  | "NUMBER_MISMATCH"
  | "UNDERAGE"
export type CheckResult = "pass" | "fail" | "unknown"

export interface AutoCheckInput {
  text: string
  /** Tesseract's mean word confidence, 0..100. */
  ocrConfidence: number
  /** Laplacian variance of the photo (higher = sharper). See @/lib/id-ocr. */
  sharpness: number
  selectedType: IdTypeDb
  typedNumber: string
  /**
   * `typedNumber` was read off this same photo (extractIdNumber), not typed
   * by the person (10 Dec 2026). Its presence on the card then proves nothing
   * about whose card it is, so it does not count towards "own card".
   */
  numberFromPhoto?: boolean
  accountName: string
  accountDob: Date | null
  today?: Date
}

export interface AutoCheckResult {
  decision: "APPROVED" | "REJECTED"
  reason: AutoReason | null
  /** 0..1, how sure the system is of `decision`. */
  confidence: number
  checks: {
    readable: CheckResult
    document: CheckResult
    number: CheckResult
    name: CheckResult
    age: CheckResult
    expiry: CheckResult | "n/a"
    /** The card's date of birth is the account's (strict since 10 Dec 2026). */
    dob: CheckResult
  }
  detail: {
    sharpness: number
    ocrConfidence: number
    textChars: number
    selectedTypeScore: number
    bestOtherType: IdTypeDb | null
    bestOtherTypeScore: number
    governmentScore: number
    numberEdits: number | null
    /** Where the number checked came from: typed by the person, or read off the photo. */
    numberSource: "typed" | "photo"
    nameMatched: string
    dobFound: boolean
    dobMatchesAccount: boolean | null
    ageYears: number | null
    expiryFound: boolean
    /** A passport code line was read with at least one check digit holding. */
    mrzRead: boolean
  }
}

// ── Thresholds (tuned on synthetic IDs; see scripts/eval-id-auto-check.ts) ──

/** Below this Laplacian variance the photo is treated as blurry. */
export const MIN_SHARPNESS = 25
/** Fewer alphanumeric characters read than this = unreadable. */
export const MIN_TEXT_CHARS = 25
/** Fuzzy phrase match counted as "present". */
export const PHRASE_PRESENT = 0.8
/** A name part counts as matched at this similarity. */
export const NAME_TOKEN_MATCH = 0.8

/** Words printed on each ID type. Any one phrase present identifies it. */
export const TYPE_PHRASES: Record<IdTypeDb, string[]> = {
  NATIONAL_ID: ["PAMBANSANG PAGKAKAKILANLAN", "PHILIPPINE IDENTIFICATION", "PHILSYS", "PHILID"],
  DRIVERS_LICENCE: ["LAND TRANSPORTATION OFFICE", "DRIVERS LICENSE", "DRIVER S LICENSE", "NON PROFESSIONAL", "PROFESSIONAL DRIVER"],
  PASSPORT: ["PASAPORTE", "PASSPORT", "P PHL", "DEPARTMENT OF FOREIGN AFFAIRS", "UGNAYANG PANLABAS"],
  UMID: ["UNIFIED MULTI PURPOSE", "UMID"],
  PHILHEALTH: ["PHILHEALTH", "PHILIPPINE HEALTH INSURANCE"],
  POSTAL_ID: ["POSTAL IDENTITY CARD", "PHILIPPINE POSTAL", "PHLPOST"],
  VOTERS_ID: ["COMMISSION ON ELECTIONS", "COMELEC", "VOTER S IDENTIFICATION", "VOTERS IDENTIFICATION"],
}
const GOVERNMENT_PHRASES = ["REPUBLIC OF THE PHILIPPINES", "REPUBLIKA NG PILIPINAS"]

/**
 * Words printed on (nearly) every Philippine ID whatever its holder's name:
 * the country heading ("REPUBLIKA NG PILIPINAS / REPUBLIC OF THE
 * PHILIPPINES", the same words the government score above reads) and the
 * national ID's title and field labels (10 Dec 2026).
 *
 * An account NAMED with these ("Republic Pilipinas") matched every part of
 * its name against any card's heading, so the name check passed on anybody's
 * ID. So they are refused as account names (@/lib/validation) and, for an
 * account that already has one, never count as a matched name part below.
 * Short connectives ("NG", "OF", "THE") are not listed: "Ng" is a real
 * surname, and a name part needs two letters to be checked at all.
 */
export const ID_HEADER_WORDS = [
  "REPUBLIC", "REPUBLIKA", "PHILIPPINES", "PHILIPPINE", "PILIPINAS",
  "PAMBANSANG", "PAGKAKAKILANLAN", "APELYIDO", "PANGALAN", "SURNAME", "KAPANGANAKAN",
] as const

/**
 * True when one word of a name reads as an ID header word, at the same
 * similarity the name check uses: "Republik" or "Pilipnas" would match the
 * heading on a card just as the exact word does.
 */
export function isIdHeaderWord(word: string): boolean {
  const w = cleanText(word).replace(/ /g, "")
  if (w.length < 2) return false
  return ID_HEADER_WORDS.some((h) => similarity(w, h) >= NAME_TOKEN_MATCH)
}

/** Any word of `name` (split the way the name check splits it) is an ID header word. */
export function nameHasIdHeaderWord(name: string): boolean {
  return cleanText(name).split(" ").some(isIdHeaderWord)
}
export const HAS_EXPIRY: ReadonlySet<IdTypeDb> = new Set(["DRIVERS_LICENCE", "PASSPORT", "POSTAL_ID"])

// ── Text helpers ─────────────────────────────────────────────────────────────

/** Uppercase letters/digits and single spaces; punctuation becomes a space. */
export function cleanText(s: string): string {
  return s.toUpperCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z0-9]+/g, " ").trim()
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[n]
}

export function similarity(a: string, b: string): number {
  const L = Math.max(a.length, b.length)
  return L === 0 ? 1 : 1 - levenshtein(a, b) / L
}

/**
 * Best similarity of `phrase` to any run of the same number of words in
 * `text` (both cleaned). Word runs ±1 word long are tried too, because OCR
 * splits and joins words.
 */
export function phraseScore(text: string, phrase: string): number {
  const words = text.split(" ").filter(Boolean)
  const p = cleanText(phrase)
  const k = p.split(" ").length
  let best = 0
  for (const len of [k - 1, k, k + 1]) {
    if (len < 1) continue
    for (let i = 0; i + len <= words.length; i++) {
      const s = similarity(words.slice(i, i + len).join(" "), p)
      if (s > best) best = s
      if (best === 1) return 1
    }
  }
  // Joined form: "LANDTRANSPORTATIONOFFICE" when OCR drops the spaces.
  const joined = p.replace(/ /g, "")
  if (joined.length >= 6) {
    const flat = words.join("")
    if (flat.includes(joined)) return 1
  }
  return best
}

/** Shape key: characters OCR confuses map to one symbol, so "C8O" ≈ "CBO". */
const SHAPE: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", T: "1", S: "5", B: "8", Z: "2", G: "6" }
export const shapeKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/[A-Z]/g, (c) => SHAPE[c] ?? c)

/**
 * Fewest edits needed to find `needle` anywhere inside `hay` (approximate
 * substring match, Sellers' algorithm).
 */
export function substringEdits(needle: string, hay: string): number {
  const m = needle.length
  if (!m) return 0
  let prev = Array.from({ length: m + 1 }, (_, i) => i)
  let best = prev[m]
  for (let j = 1; j <= hay.length; j++) {
    const cur = [0]
    for (let i = 1; i <= m; i++) {
      cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (needle[i - 1] === hay[j - 1] ? 0 : 1))
    }
    if (cur[m] < best) best = cur[m]
    prev = cur
  }
  return best
}

/** Length of the longest run of characters `a` and `b` share. */
export function longestCommonRun(a: string, b: string): number {
  let best = 0
  let prev = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1
        if (cur[j] > best) best = cur[j]
      }
    }
    prev = cur
  }
  return best
}

const MONTHS: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12,
  // Filipino, as printed on passports ("14 HUN/JUN 1999") and other IDs.
  ENE: 1, PEB: 2, ABR: 4, HUN: 6, HUL: 7, AGO: 8, SET: 9, OKT: 10, NOB: 11, DIS: 12,
  ENERO: 1, PEBRERO: 2, MARSO: 3, ABRIL: 4, MAYO: 5, HUNYO: 6, HULYO: 7, AGOSTO: 8, SETYEMBRE: 9, OKTUBRE: 10, NOBYEMBRE: 11, DISYEMBRE: 12,
  JANUARY: 1, FEBRUARY: 2, MARCH: 3, APRIL: 4, JUNE: 6, JULY: 7, AUGUST: 8, SEPTEMBER: 9, OCTOBER: 10, NOVEMBER: 11, DECEMBER: 12,
}

export interface FoundDate {
  date: Date
  index: number
  /** Printed with a two-digit year ("15 Jan 95"); pushed as both 19yy and 20yy. */
  twoDigit?: boolean
}

/** Dates in the raw OCR text: 1990/01/31, 1990-01-31, 01/31/1990, JANUARY 31, 1990, 31 JAN 1990. */
export function findDates(raw: string): FoundDate[] {
  const t = raw
    .toUpperCase()
    .replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, "0")
    // A day misread as letters before a month: "ol MAR 2032" is "01 MAR 2032".
    .replace(/\b([0-9OIL|]{1,2})(?=\s*([A-Z]{3,9})\b)/g, (day, _d, month: string) =>
      MONTHS[month] && /[OIL|]/.test(day) ? day.replace(/O/g, "0").replace(/[IL|]/g, "1") : day)
  const out: FoundDate[] = []
  const push = (y: number, m: number, d: number, index: number, twoDigit = false) => {
    if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return
    const date = new Date(Date.UTC(y, m - 1, d))
    if (date.getUTCMonth() !== m - 1) return
    out.push({ date, index, ...(twoDigit ? { twoDigit } : {}) })
  }
  for (const r of t.matchAll(/\b(\d{4})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{1,2})\b/g)) push(+r[1], +r[2], +r[3], r.index ?? 0)
  for (const r of t.matchAll(/\b(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4})\b/g)) push(+r[3], +r[1], +r[2], r.index ?? 0)
  for (const r of t.matchAll(/\b([A-Z]{3,9})\.?\s+(\d{1,2})[,.]?\s+(\d{4})\b/g)) if (MONTHS[r[1]]) push(+r[3], MONTHS[r[1]], +r[2], r.index ?? 0)
  for (const r of t.matchAll(/\b(\d{1,2})\s*([A-Z]{3,9})\.?,?\s*(\d{4})\b/g)) if (MONTHS[r[2]]) push(+r[3], MONTHS[r[2]], +r[1], r.index ?? 0)
  // Two-digit year, as on the postal ID ("15 Jan 95", "Valid Until 15 Jan 29").
  // Which century is not knowable here, so both go in; the birth and expiry
  // picks below keep only the one that makes sense.
  for (const r of t.matchAll(/\b(\d{1,2})\s*([A-Z]{3,9})\.?,?\s+(\d{2})(?![\d/.-])/g)) {
    if (!MONTHS[r[2]]) continue
    push(1900 + +r[3], MONTHS[r[2]], +r[1], r.index ?? 0, true)
    push(2000 + +r[3], MONTHS[r[2]], +r[1], r.index ?? 0, true)
  }
  // Bilingual month, as on the Philippine passport: "14 HUN/JUN 1999". Either
  // half may be misread, so whichever is a real month counts.
  for (const r of t.matchAll(/\b(\d{1,2})\s*([A-Z]{3,9})\s*[/|I1l]\s*([A-Z]{3,9})\.?,?\s*(\d{4})\b/g)) {
    const m = MONTHS[r[3]] ?? MONTHS[r[2]]
    if (m) push(+r[4], m, +r[1], r.index ?? 0)
  }
  // OCR often reads a slash as 1, 4, 7 or |: "12/24/2027" -> "1212412027".
  // Tried only when no separator survived and the result is a real date.
  for (const r of t.matchAll(/\b(\d{2})[147|I](\d{2})[147|I](\d{4})\b/g)) push(+r[3], +r[1], +r[2], r.index ?? 0)
  for (const r of t.matchAll(/\b(\d{4})[147|I](\d{2})[147|I](\d{2})\b/g)) push(+r[1], +r[2], +r[3], r.index ?? 0)
  return out
}

// ── Passport code lines (MRZ) ───────────────────────────────────────────────
//
// The two lines of letters, digits and "<" at the foot of a passport's photo
// page (ICAO 9303). Line 2 carries the number, birth date and expiry, each
// with a check digit, so a field that passes its check digit was read right
// even when the printed dates above it are under glare.

const MRZ_VALUE = (c: string) => (c === "<" ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55)
function mrzCheck(field: string, digit: string): boolean {
  const w = [7, 3, 1]
  let sum = 0
  for (let i = 0; i < field.length; i++) sum += MRZ_VALUE(field[i]) * w[i % 3]
  return String(sum % 10) === digit
}
/** Digits a field must hold: O/D/Q read for 0, I/L for 1, S for 5, B for 8, Z for 2. */
const mrzDigits = (s: string) => s.replace(/[ODQ]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2")

export interface MrzRead { number: string | null; birth: Date | null; expiry: Date | null }

export function readMrz(raw: string, today: Date = new Date()): MrzRead | null {
  const lines = raw.toUpperCase().split(/\n/).map((l) => l.replace(/\s+/g, "").replace(/[«‹(\[{]/g, "<"))
  for (const line of lines) {
    // number(9) check, nationality(3), birth YYMMDD check, sex, expiry YYMMDD check
    const m = line.match(/([A-Z0-9<]{9})([0-9ODQILSBZ])([A-Z<]{3})([0-9ODQILSBZ]{6})([0-9ODQILSBZ])([MF<X])([0-9ODQILSBZ]{6})([0-9ODQILSBZ])/)
    if (!m) continue
    const num = m[1]
    const birthS = mrzDigits(m[4])
    const expS = mrzDigits(m[7])
    const toDate = (yymmdd: string, future: boolean) => {
      const yy = +yymmdd.slice(0, 2)
      const mm = +yymmdd.slice(2, 4)
      const dd = +yymmdd.slice(4, 6)
      const century = today.getUTCFullYear() - (today.getUTCFullYear() % 100)
      let y = century + yy
      if (!future && y > today.getUTCFullYear()) y -= 100
      if (future && y < today.getUTCFullYear() - 20) y += 100
      const d = new Date(Date.UTC(y, mm - 1, dd))
      return mm >= 1 && mm <= 12 && d.getUTCDate() === dd ? d : null
    }
    const birth = mrzCheck(birthS, mrzDigits(m[5])) ? toDate(birthS, false) : null
    const expiry = mrzCheck(expS, mrzDigits(m[8])) ? toDate(expS, true) : null
    const number = mrzCheck(num, mrzDigits(m[2])) ? num.replace(/<+$/, "") : null
    if (birth || expiry || number) return { number, birth, expiry }
  }
  return null
}

/**
 * The name from a passport's first code line, "P<PHLDELA<CRUZ<<JUAN<CARLO",
 * as one run of letters ("DELACRUZJUANCARLO"); null when no such line was
 * read (9 Dec 2026). The printed name lines sit in the middle of the page,
 * where a passport's film throws its glare, while the code line at the foot
 * often stays readable. OCR reads "<" as K, C or nothing at random, so the
 * fillers are dropped and a name part is looked for inside the run.
 */
export function readMrzName(raw: string): string | null {
  for (const l of raw.toUpperCase().split(/\n/)) {
    const line = l.replace(/\s+/g, "").replace(/[«‹(\[{]/g, "<")
    const m = line.match(/^P.{0,2}PHL([A-Z<]{6,})/)
    if (!m) continue
    // Trailing filler read as K/C: cut at the first run of three or more.
    const body = m[1].replace(/(<|K|C){5,}.*$/, "")
    const letters = body.replace(/[^A-Z]/g, "")
    if (letters.length >= 4) return letters
  }
  return null
}

// ── Reading the ID number off the card (10 Dec 2026) ────────────────────────
//
// So a person only picks the ID type and sends the photo. THE NUMBER READ
// HERE BECOMES THE claimKey, the one-ID-one-account rule, so a misread is not
// a small thing: the same card read two ways would hash two ways and could
// verify two accounts. Hence:
//   - a number is looked for only in the printed layout of the SELECTED type
//     (or, on a passport, taken from the code line when its check digit holds);
//   - exactly ONE distinct number must be found: two readings that disagree
//     are no answer, and the person is asked to retake or type it;
//   - the route still runs its one-character-away claim check on it.
// Not finding a number never refuses an ID; the person can type it instead.
// The layouts FIND a number; they are never used to reject a typed one (the
// note on MIN_ID_NUMBER_LENGTH in @/lib/id-verification says why).

/**
 * The printed number's layout on each type: `9` a digit, `A` a letter, `-`
 * where the card prints a dash or a space. Types with no fixed layout on the
 * cards in circulation are found by their label instead (NUMBER_LABELS).
 */
export const NUMBER_LAYOUTS: Record<IdTypeDb, string[]> = {
  NATIONAL_ID: ["9999-9999-9999-9999"], // PhilSys Card Number (PCN)
  DRIVERS_LICENCE: ["A99-99-999999"],
  PASSPORT: ["A9999999A", "AA9999999"], // since 2016, and the older brown/maroon books
  UMID: ["9999-9999999-9"], // Common Reference Number (CRN)
  PHILHEALTH: ["99-999999999-9"], // PhilHealth Identification Number (PIN)
  POSTAL_ID: [],
  VOTERS_ID: [],
}
/** The label printed before the number, for the types read that way. */
export const NUMBER_LABELS: Record<IdTypeDb, string[]> = {
  NATIONAL_ID: [], DRIVERS_LICENCE: [], PASSPORT: [], UMID: [], PHILHEALTH: [],
  POSTAL_ID: ["PRN"],
  VOTERS_ID: ["VIN"],
}

// Characters OCR reads in place of a digit, and in place of a letter.
const AS_DIGIT: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", S: "5", B: "8", Z: "2", G: "6" }
const AS_LETTER: Record<string, string> = { "0": "O", "1": "I", "2": "Z", "5": "S", "8": "B" }
const DIGIT_CLASS = "[0-9OQDILSBZG]"
const LETTER_CLASS = "[A-Z01258]"

function layoutRegex(layout: string): RegExp {
  const body = layout
    .split("-")
    .map((g) => [...g].map((c) => (c === "9" ? DIGIT_CLASS : LETTER_CLASS)).join(""))
    .join("[\\s.\\-\u2013\u2014]{0,2}")
  return new RegExp(`(?<![A-Z0-9])${body}(?![A-Z0-9])`, "g")
}

/** A layout match as the number it most likely is, or null when it looks like a word. */
function fromLayout(match: string, layout: string): string | null {
  const shape = layout.replace(/-/g, "")
  const chars = match.replace(/[^A-Z0-9]/g, "")
  if (chars.length !== shape.length) return null
  let out = ""
  let realDigits = 0
  let digitSlots = 0
  for (let i = 0; i < shape.length; i++) {
    const c = chars[i]
    if (shape[i] === "9") {
      digitSlots++
      if (/[0-9]/.test(c)) realDigits++
      out += AS_DIGIT[c] ?? c
    } else {
      out += AS_LETTER[c] ?? c
    }
  }
  // Mostly real digits, or it is a run of words that happens to fit.
  return realDigits >= Math.ceil(digitSlots * 0.75) ? out : null
}

/**
 * The ID number printed on the card, normalised (letters and digits only), or
 * null when it cannot be read with confidence: none found, or more than one
 * distinct candidate.
 */
export function extractIdNumber(raw: string, type: IdTypeDb, today: Date = new Date()): string | null {
  const upper = raw.toUpperCase()
  // A passport's code line carries the number with a check digit: when that
  // holds, it is the number, whatever the printed line above it looks like.
  if (type === "PASSPORT") {
    const n = readMrz(raw, today)?.number
    if (n) return n.replace(/[^A-Z0-9]/g, "")
  }
  const found = new Set<string>()
  for (const layout of NUMBER_LAYOUTS[type]) {
    for (const m of upper.matchAll(layoutRegex(layout))) {
      const n = fromLayout(m[0], layout)
      if (n) found.add(n)
    }
  }
  for (const label of NUMBER_LABELS[type]) {
    const re = new RegExp(`(?<![A-Z])${label}(?![A-Z])[\\s:.#]*(?:NO\\.?\\s*)?([A-Z0-9](?:[A-Z0-9]|-(?=[A-Z0-9])){7,35})`, "g")
    for (const m of upper.matchAll(re)) {
      const n = m[1].replace(/[^A-Z0-9]/g, "")
      if ((n.match(/[0-9]/g)?.length ?? 0) >= 6) found.add(n)
    }
  }
  return found.size === 1 ? [...found][0] : null
}

const sameDay = (a: Date, b: Date) =>
  a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate()

function yearsBetween(from: Date, to: Date): number {
  let y = to.getUTCFullYear() - from.getUTCFullYear()
  if (to.getUTCMonth() < from.getUTCMonth() || (to.getUTCMonth() === from.getUTCMonth() && to.getUTCDate() < from.getUTCDate())) y--
  return y
}

/** The label nearest BEFORE `index` decides what a date is. */
function labelBefore(raw: string, index: number): "birth" | "expiry" | "other" {
  const before = raw.slice(Math.max(0, index - 80), index).toUpperCase()
  const b = Math.max(before.lastIndexOf("BIRTH"), before.lastIndexOf("KAPANGANAKAN"), before.lastIndexOf("DOB"))
  const e = Math.max(before.lastIndexOf("EXPIR"), before.lastIndexOf("VALID"), before.lastIndexOf("UNTIL"), before.lastIndexOf("PAGKAWALANG"))
  // "Date of issue" sits between birth and expiry on a passport; without this
  // the issue date counted as a second birth date.
  const o = Math.max(before.lastIndexOf("ISSUE"), before.lastIndexOf("PAGKAKALOOB"), before.lastIndexOf("ISSUANCE"))
  if (b < 0 && e < 0) return "other"
  if (o > b && o > e) return "other"
  return b > e ? "birth" : "expiry"
}

/** An issue-date label on the label line just above the date at `index`. */
function issueLabelOnLineBefore(raw: string, index: number): boolean {
  const before = raw.slice(Math.max(0, index - 120), index).toUpperCase()
  return /ISSUE|PAGKAKALOOB|ISSUANCE/.test(before)
}

/** True when the card's name labels were read, i.e. the name area was not lost by OCR. */
function nameAreaRead(text: string): boolean {
  return ["LAST NAME", "GIVEN NAMES", "APELYIDO", "PANGALAN", "SURNAME"].some((p) => phraseScore(text, p) >= PHRASE_PRESENT)
}

// ── The decision ─────────────────────────────────────────────────────────────

export function autoCheckId(input: AutoCheckInput): AutoCheckResult {
  const today = input.today ?? new Date()
  const text = cleanText(input.text)
  const textChars = text.replace(/ /g, "").length

  // 1 readable
  const blurry = input.sharpness < MIN_SHARPNESS
  const readable: CheckResult = !blurry && textChars >= MIN_TEXT_CHARS ? "pass" : "fail"

  // 2 document type
  const typeScore = (t: IdTypeDb) => Math.max(...TYPE_PHRASES[t].map((p) => phraseScore(text, p)))
  const selectedTypeScore = typeScore(input.selectedType)
  let bestOtherType: IdTypeDb | null = null
  let bestOtherTypeScore = 0
  for (const t of Object.keys(TYPE_PHRASES) as IdTypeDb[]) {
    if (t === input.selectedType) continue
    const s = typeScore(t)
    if (s > bestOtherTypeScore) { bestOtherTypeScore = s; bestOtherType = t }
  }
  // The country's name, as a phrase or (when glare breaks the line up) as two
  // of its words read on their own.
  const words = text.split(" ").filter((w) => w.length >= 2)
  const countryWords = ["REPUBLIC", "PHILIPPINES", "REPUBLIKA", "PILIPINAS"].filter((c) => words.some((w) => similarity(w, c) >= 0.8)).length
  const governmentScore = Math.max(...GOVERNMENT_PHRASES.map((p) => phraseScore(text, p)), countryWords >= 2 ? PHRASE_PRESENT : 0)

  // Read before the document decision: a card that shows the typed number or
  // the account's name is the person's own card, so a missed heading on it is
  // a bad photo (retake), never "not a government ID" (4 Dec 2026, a
  // laminated national ID refused that way while its digital copy passed).
  const typedKey = shapeKey(input.typedNumber)
  const hayKey = shapeKey(input.text)
  const mrz = readMrz(input.text, today)
  const mrzNumberMatch = !!mrz?.number && typedKey.length > 0 && shapeKey(mrz.number) === typedKey
  const numberEdits = typedKey.length ? (mrzNumberMatch ? 0 : substringEdits(typedKey, hayKey)) : null
  const allowed = typedKey.length >= 10 ? 1 : 0
  const parts = cleanText(input.accountName).split(" ").filter((w) => w.length >= 2)
  const mrzName = input.selectedType === "PASSPORT" ? readMrzName(input.text) : null
  // A header word in the account's name is never "found": it is on every card
  // (see ID_HEADER_WORDS), so it proves nothing about whose card this is.
  const matched = parts.filter((p) => !isIdHeaderWord(p)).filter((p) =>
    words.some((w) => similarity(w, p) >= NAME_TOKEN_MATCH) ||
    // A passport's code line spells every name part (see readMrzName).
    (!!mrzName && p.length >= 3 && substringEdits(p.replace(/[^A-Z]/g, ""), mrzName) <= (p.length >= 6 ? 1 : 0)))
  const ownCard = (!input.numberFromPhoto && numberEdits !== null && numberEdits <= allowed + 1) || (parts.length > 0 && matched.length >= Math.min(2, parts.length))
  // A read good enough to refuse on: confident, plenty of text.
  const strongRead = readable === "pass" && input.ocrConfidence >= 70 && textChars >= 80

  let document: CheckResult = "unknown"
  if (selectedTypeScore >= PHRASE_PRESENT) document = "pass"
  else if (bestOtherTypeScore >= 0.85 && selectedTypeScore < 0.6) document = "fail"
  else if (strongRead && !ownCard && governmentScore < 0.6 && bestOtherTypeScore < 0.6) document = "fail"

  // 3 number
  let number: CheckResult = "unknown"
  if (numberEdits !== null && numberEdits <= allowed) number = "pass"
  // A refusal needs proof the card was read well (the name on it was) and a
  // number that is not merely a digit or two off: glare on a laminate turns
  // one or two digits into others, and that is a retake.
  // A long piece of the typed number on the card means the rest was cut off
  // or washed out (a long voter's VIN half under shadow), not a wrong number.
  else if (strongRead && document === "pass" && matched.length === parts.length && parts.length > 0 && numberEdits !== null && numberEdits >= 3 && longestCommonRun(typedKey, hayKey) < Math.max(6, Math.ceil(typedKey.length / 2))) number = "fail"

  // 4 name
  // All parts found = pass. NONE found on a well-read card = a different
  // person. Some found = unknown: OCR often drops a short name ("LIM", "TAN"),
  // so that is a retake, not a refusal.
  let name: CheckResult = "unknown"
  // Somebody else's card that shares part of the name (11 Dec 2026): a
  // relative's ID, "MARIA DELA CRUZ" for the account "Juan Dela Cruz", was a
  // retake because the surname matched. Now the account's FIRST or LAST name
  // part missing outright from a well-read card refuses it: nothing on the
  // card even resembles it (under 0.6 alike, so a glare-misread "JUAM" for
  // "JUAN" is still only a retake). Middle parts never refuse, since cards
  // print them as initials, and parts under 4 letters never do, since OCR
  // drops those.
  const named = parts.filter((p) => !isIdHeaderWord(p))
  const clearlyAbsent = (p: string) =>
    p.length >= 4 && !matched.includes(p) && !words.some((w) => similarity(w, p) >= 0.6) &&
    !(mrzName && substringEdits(p.replace(/[^A-Z]/g, ""), mrzName) <= 2)
  const endsAbsent = named.length >= 2 && [named[0], named[named.length - 1]].some(clearlyAbsent)
  // A phone photo of a laminated card reads under strongRead's confidence bar
  // (11 Dec 2026), so a stranger's card came back "couldn't read" every time.
  // The card recognised AND its number read is a good enough read to say a
  // first or last name is clearly absent (the same clearlyAbsent bar).
  const cardRead = document === "pass" && nameAreaRead(text) && (strongRead || number === "pass")
  if (parts.length && matched.length === parts.length) name = "pass"
  else if (matched.length === 0 && strongRead && document === "pass" && nameAreaRead(text)) name = "fail"
  else if (endsAbsent && cardRead) name = "fail"

  // 5 + 6 dates
  const dates = findDates(input.text)
  const births = dates.filter((d) => labelBefore(input.text, d.index) === "birth")
  const expiries = dates.filter((d) => labelBefore(input.text, d.index) === "expiry")
  // A two-digit year is read as both centuries; for a birth date the 19yy
  // reading of an expiry ("29" → 1929) would pass at 110, so it gets 90.
  const plausibleBirthOf = (d: FoundDate) => d.date < today && yearsBetween(d.date, today) <= (d.twoDigit ? 90 : 110)
  const plausibleBirth = (d: Date) => d < today && yearsBetween(d, today) <= 110
  // No ID runs longer than ten years; twenty leaves room and drops 2095.
  const plausibleExpiry = (d: FoundDate) => yearsBetween(today, d.date) < 20
  // A passport's code line, when its check digit holds, is the surest reading.
  const mrzBirth = mrz?.birth && plausibleBirth(mrz.birth) ? mrz.birth : null
  // Earliest of the dates labelled as a birth date: on a two-column card the
  // line under "Date of birth | Date of issue" carries both dates.
  const labelledBirth = births.filter(plausibleBirthOf).sort((a, b) => +a.date - +b.date)[0]?.date ?? null
  const dob = mrzBirth ?? labelledBirth ?? dates.filter(plausibleBirthOf).sort((a, b) => +a.date - +b.date)[0]?.date ?? null
  // Refusing on a date (under 18, expired) needs a date that is surely the
  // one meant: from a passport code line, or under its own label on a clean,
  // confident read. Otherwise a glare-hidden birth date let the issue date
  // stand in for it and a passport was refused as a four-year-old's.
  const sureRead = strongRead && input.ocrConfidence >= 80
  // Matched against the card's BIRTH date only (10 Dec 2026): the code line's
  // when it holds, else the chosen birth date and any other date under a birth
  // label (a two-column "birth | issue" row). It used to accept any date on
  // the card, issue and expiry included.
  const birthCandidates = mrzBirth ? [mrzBirth] : [dob, ...births.filter(plausibleBirthOf).map((d) => d.date)].filter((d): d is Date => !!d)
  const dobMatchesAccount = input.accountDob && birthCandidates.length ? birthCandidates.some((d) => sameDay(d, input.accountDob as Date)) : null
  // 7 dob: strict. Refused only on a birth date that is surely the one meant,
  // the same bar the under-18 refusal uses; otherwise not matching is a retake.
  let dobCheck: CheckResult = "unknown"
  if (dobMatchesAccount === true) dobCheck = "pass"
  else if (dobMatchesAccount === false && (mrzBirth || (labelledBirth && sureRead))) dobCheck = "fail"
  const ageYears = dob ? yearsBetween(dob, today) : null
  let age: CheckResult = "unknown"
  if (ageYears !== null) age = ageYears >= 18 ? "pass" : mrzBirth || (labelledBirth && sureRead) ? "fail" : "unknown"
  if (age === "unknown" && input.accountDob && dates.some((d) => sameDay(d.date, input.accountDob as Date))) {
    age = yearsBetween(input.accountDob, today) >= 18 ? "pass" : "fail"
  }

  let expiry: CheckResult | "n/a" = "n/a"
  let expiryFound = false
  if (HAS_EXPIRY.has(input.selectedType)) {
    // The LATEST date labelled as an expiry: on a passport the line under
    // "Date of issue | Date of expiry" holds both dates, and the issue date is
    // nearer the expiry label in reading order (4 Dec 2026: valid passports
    // were refused as expired).
    const labelledExps = expiries.filter(plausibleExpiry)
    const labelledExp = labelledExps.map((d) => d.date).sort((a, b) => +b - +a)[0]
    // Under a two-column "Date of issue | Valid until" heading, a lone date
    // may be the ISSUE date with the expiry beside it lost to glare. That
    // date is fine to approve on when it is in the future, but never to
    // refuse a passport as expired on (9 Dec 2026).
    const loneUnderTwoColumns = labelledExps.length === 1 && issueLabelOnLineBefore(input.text, labelledExps[0].index)
    const exp = mrz?.expiry ?? labelledExp ?? dates.filter((d) => plausibleExpiry(d) && (!dob || +d.date > +dob + 10 * 365.25 * 864e5)).sort((a, b) => +b.date - +a.date)[0]?.date
    expiryFound = !!exp
    expiry = !exp ? "unknown" : exp >= today ? "pass" : mrz?.expiry || (labelledExp && sureRead && !loneUnderTwoColumns) ? "fail" : "unknown"
  }

  const checks = { readable, document, number, name, age, expiry, dob: dobCheck }
  const detail = {
    sharpness: Math.round(input.sharpness),
    ocrConfidence: Math.round(input.ocrConfidence),
    textChars,
    selectedTypeScore: Math.round(selectedTypeScore * 100) / 100,
    bestOtherType,
    bestOtherTypeScore: Math.round(bestOtherTypeScore * 100) / 100,
    governmentScore: Math.round(governmentScore * 100) / 100,
    numberEdits,
    numberSource: input.numberFromPhoto ? "photo" as const : "typed" as const,
    nameMatched: `${matched.length}/${parts.length}`,
    dobFound: !!dob,
    dobMatchesAccount,
    ageYears,
    expiryFound,
    mrzRead: !!mrz,
  }

  const reject = (reason: AutoReason, confidence: number): AutoCheckResult => ({ decision: "REJECTED", reason, confidence, checks, detail })

  // Order: the most fundamental problem is the one the user is told about.
  if (blurry) return reject("BLURRY_PHOTO", 0.9)
  if (readable === "fail") return reject("BLURRY_PHOTO", 0.6)
  if (document === "fail") {
    if (bestOtherTypeScore >= 0.85) return reject("WRONG_DOCUMENT_TYPE", 0.85)
    return reject("NOT_GOVERNMENT_ID", 0.75)
  }
  if (document === "unknown") return reject("BLURRY_PHOTO", 0.5)
  if (age === "fail") return reject("UNDERAGE", 0.85)
  if (expiry === "fail") return reject("EXPIRED_ID", 0.85)
  if (number === "fail") return reject("NUMBER_MISMATCH", 0.8)
  if (name === "fail") return reject("NAME_MISMATCH", 0.8)
  // A different date of birth is the same refusal as a different name: the
  // card is not this account's. NAME_MISMATCH and not a reason of its own
  // because the reason set is a database enum and the schema is frozen; its
  // wording covers both (@/lib/id-verification REJECTION_FIX).
  if (dobCheck === "fail") return reject("NAME_MISMATCH", 0.8)
  // Approval needs every check read and passed, including the birth date and
  // that it is the account's: an ID whose date of birth could not be read is
  // not approved on the strength of the date typed at sign-up.
  if (number !== "pass" || name !== "pass" || age !== "pass" || dobCheck !== "pass" || expiry === "unknown") return reject("BLURRY_PHOTO", 0.5)

  // Approved. Confidence rises with how clean the read was.
  const conf = Math.min(0.99, 0.75 + (input.ocrConfidence / 100) * 0.15 + (numberEdits === 0 ? 0.05 : 0) + (dobMatchesAccount ? 0.04 : 0))
  return { decision: "APPROVED", reason: null, confidence: Math.round(conf * 100) / 100, checks, detail }
}
