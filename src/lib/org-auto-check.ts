/**
 * The automatic shop check (11 Dec 2026): decides one DTI or SEC certificate
 * photo, with no person in the loop.
 *
 * Same engine and the same rules as the automatic ID check (@/lib/id-ocr reads
 * the photo, @/lib/id-auto-check supplies the text helpers): the photo is read
 * in memory, decided at once, and never stored.
 *
 * ── WHAT IS ACCEPTED ────────────────────────────────────────────────────────
 *
 * Only a DTI Certificate of Business Name Registration or an SEC certificate.
 * Both are printed national forms with fixed headings, which is what lets a
 * machine tell them apart from anything else. Barangay and mayor's permits are
 * not accepted any more: every LGU prints its own, so no fixed check can read
 * them.
 *
 * ── WHAT IS CHECKED ─────────────────────────────────────────────────────────
 *
 *   readable      sharp enough, enough text read
 *   document      DTI or SEC headings present
 *   name          the business name typed is on the certificate
 *   number        the registration number typed is on the certificate
 *   owner         DTI only: the owner named on it is the account's verified
 *                 name (the owner's personal ID is verified first, and the
 *                 name is locked from then on)
 *   valid         DTI only: not past its 5-year validity
 *
 * SEC certificates name a corporation, not one owner, so the owner check is
 * not made for them; that is a stated limitation.
 */

import {
  MIN_SHARPNESS,
  MIN_TEXT_CHARS,
  PHRASE_PRESENT,
  NAME_TOKEN_MATCH,
  cleanText,
  findDates,
  phraseScore,
  shapeKey,
  similarity,
  substringEdits,
} from "@/lib/id-auto-check"
import type { OrgRejectionReason } from "@/lib/organizations"

export type OrgDocType = "DTI" | "SEC"
export type OrgCheck = "pass" | "fail" | "n/a"

export interface OrgCheckInput {
  text: string
  ocrConfidence: number
  sharpness: number
  /** The business name as typed on the form. */
  businessName: string
  /** The registration number as typed on the form. */
  registrationNumber: string
  /** The owner's account name, which their verified ID matched. */
  ownerName: string
  today?: Date
}

export interface OrgCheckResult {
  approved: boolean
  docType: OrgDocType | null
  /** Set when not approved: the closed reason stored with the refusal. */
  reason: OrgRejectionReason | null
  /** The sentence the person is shown when not approved. */
  message: string | null
  checks: {
    readable: OrgCheck
    document: OrgCheck
    name: OrgCheck
    number: OrgCheck
    owner: OrgCheck
    valid: OrgCheck
  }
  /** DTI: the last day the certificate is valid, as read. */
  validUntil: Date | null
}

export const DTI_PHRASES = [
  "DEPARTMENT OF TRADE AND INDUSTRY",
  "CERTIFICATE OF BUSINESS NAME REGISTRATION",
  "BUSINESS NAME REGISTRATION",
]
export const SEC_PHRASES = [
  "SECURITIES AND EXCHANGE COMMISSION",
  "CERTIFICATE OF INCORPORATION",
]
/** Words on a document we no longer accept: a permit, not a registration. */
const OTHER_BUSINESS_PHRASES = ["BUSINESS PERMIT", "MAYORS PERMIT", "BARANGAY", "BUSINESS CLEARANCE", "PERMIT TO OPERATE"]

/**
 * Words printed on every DTI/SEC certificate. A part of the owner's name that
 * is one of these is never "found", because it is on every certificate.
 */
const CERT_WORDS = new Set([
  "REPUBLIC", "PHILIPPINES", "DEPARTMENT", "TRADE", "INDUSTRY", "BUSINESS", "NAME", "CERTIFICATE",
  "REGISTRATION", "REGISTERED", "SECURITIES", "EXCHANGE", "COMMISSION", "INCORPORATION", "OWNER", "VALID",
])

/** DTI business name registrations run five years. */
export const DTI_VALID_YEARS = 5

export const ORG_CHECK_MESSAGE: Record<string, string> = {
  BLURRY: "We could not read your certificate. Retake the photo in good light, flat, with the whole page in frame.",
  NOT_ACCEPTED:
    "We accept a DTI Certificate of Business Name Registration or an SEC certificate. Barangay and mayor's permits cannot be checked automatically.",
  NOT_A_CERT: "That does not look like a DTI or SEC certificate. Send a photo of the whole certificate.",
  NAME: "The business name you typed is not the one on the certificate. Type it exactly as the certificate shows it.",
  NUMBER: "The registration number you typed is not on the certificate. Check it against the certificate and try again.",
  OWNER: "The owner named on this certificate is not you. The certificate must be in the name on your verified ID.",
  EXPIRED: "That registration has expired. Renew it with DTI, then send the new certificate.",
  NO_DATES: "We could not read the certificate's validity dates. Retake the photo with the dates clearly in frame.",
}


export function autoCheckOrgDocument(input: OrgCheckInput): OrgCheckResult {
  const today = input.today ?? new Date()
  const text = cleanText(input.text)
  const textChars = text.replace(/ /g, "").length
  const words = text.split(" ").filter((w) => w.length >= 2)

  const checks: OrgCheckResult["checks"] = { readable: "n/a", document: "n/a", name: "n/a", number: "n/a", owner: "n/a", valid: "n/a" }
  const refuse = (reason: OrgRejectionReason, key: keyof typeof ORG_CHECK_MESSAGE, docType: OrgDocType | null, validUntil: Date | null = null): OrgCheckResult => ({
    approved: false, docType, reason, message: ORG_CHECK_MESSAGE[key], checks, validUntil,
  })

  // 1 readable
  if (input.sharpness < MIN_SHARPNESS || textChars < MIN_TEXT_CHARS) {
    checks.readable = "fail"
    return refuse("BLURRY_DOCUMENT", "BLURRY", null)
  }
  checks.readable = "pass"

  // 2 document type
  const best = (phrases: string[]) => Math.max(...phrases.map((p) => phraseScore(text, p)))
  const dti = best(DTI_PHRASES)
  const sec = best(SEC_PHRASES)
  const docType: OrgDocType | null = dti >= PHRASE_PRESENT && dti >= sec ? "DTI" : sec >= PHRASE_PRESENT ? "SEC" : null
  if (!docType) {
    checks.document = "fail"
    if (best(OTHER_BUSINESS_PHRASES) >= PHRASE_PRESENT) return refuse("WRONG_DOCUMENT_TYPE", "NOT_ACCEPTED", null)
    // A weak read with no heading is a bad photo, not a wrong document.
    if (input.ocrConfidence < 60 || textChars < 80) return refuse("BLURRY_DOCUMENT", "BLURRY", null)
    return refuse("NOT_A_BUSINESS_DOCUMENT", "NOT_A_CERT", null)
  }
  checks.document = "pass"

  // 3 business name: as a phrase, or every word of it found on its own
  // (OCR breaks long names across lines).
  const nameParts = cleanText(input.businessName).split(" ").filter((w) => w.length >= 2)
  const nameFound =
    phraseScore(text, input.businessName) >= PHRASE_PRESENT ||
    (nameParts.length > 0 && nameParts.every((p) => words.some((w) => similarity(w, p) >= NAME_TOKEN_MATCH)))
  checks.name = nameFound ? "pass" : "fail"
  if (!nameFound) return refuse("NAME_MISMATCH", "NAME", docType)

  // 4 registration number: OCR-confusable characters folded, one slip
  // allowed on a long number.
  const typedKey = shapeKey(input.registrationNumber)
  const allowed = typedKey.length >= 8 ? 1 : 0
  const numberFound = typedKey.length > 0 && substringEdits(typedKey, shapeKey(input.text)) <= allowed
  checks.number = numberFound ? "pass" : "fail"
  if (!numberFound) return refuse("NAME_MISMATCH", "NUMBER", docType)

  if (docType === "SEC") return { approved: true, docType, reason: null, message: null, checks, validUntil: null }

  // 5 owner (DTI): every part of the verified name, certificate words aside.
  const ownerParts = cleanText(input.ownerName).split(" ").filter((w) => w.length >= 2 && !CERT_WORDS.has(w))
  const ownerFound = ownerParts.length > 0 && ownerParts.every((p) => words.some((w) => similarity(w, p) >= NAME_TOKEN_MATCH))
  checks.owner = ownerFound ? "pass" : "fail"
  if (!ownerFound) return refuse("NAME_MISMATCH", "OWNER", docType)

  // 6 valid (DTI): a certificate prints "valid from" and "valid until",
  // five years apart. The pair is found by that gap, so an expired
  // certificate's end date is never mistaken for a start date. With no pair,
  // a single date ahead of today (at most five years and a month away) is the
  // end date. A lone past date proves nothing either way: retake.
  const YEAR = 365.25 * 864e5
  const dates = [...new Set(findDates(input.text).map((d) => +d.date))].sort((a, b) => a - b)
  let end: number | null = null
  for (const a of dates) for (const b of dates) {
    const gap = (b - a) / YEAR
    if (gap >= 4.9 && gap <= 5.1 && (end === null || b > end)) end = b
  }
  if (end === null) {
    const latestEnd = +today + (DTI_VALID_YEARS * YEAR) + 31 * 864e5
    const ahead = dates.filter((d) => d > +today && d <= latestEnd)
    end = ahead.length ? ahead[ahead.length - 1] : null
  }
  const validUntil = end === null ? null : new Date(end)
  if (!validUntil) {
    checks.valid = "fail"
    return refuse("BLURRY_DOCUMENT", "NO_DATES", docType)
  }
  if (validUntil < today) {
    checks.valid = "fail"
    return refuse("EXPIRED_REGISTRATION", "EXPIRED", docType, validUntil)
  }
  checks.valid = "pass"
  return { approved: true, docType, reason: null, message: null, checks, validUntil }
}
