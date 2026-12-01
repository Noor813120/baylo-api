/**
 * Medicines are not allowed on Baylo (1 Dec 2026, owner's rule).
 *
 * The TEXT half of the check: the title and description. The photo half is
 * the "medicine" class on the identify model. Either one blocks the listing.
 *
 * Whole words only, so "drugstore-style shelf" and "capsule wardrobe" don't
 * trip it: the generic words ("tablet", "capsule", "syrup") count only next
 * to a dose ("500mg", "10 ml") or a medicine word. A tablet computer is
 * fine; "paracetamol 500mg tablet" is not.
 */

/** Brand and generic names that are a medicine on their own. Lower case. */
const MEDICINE_NAMES = [
  "paracetamol", "acetaminophen", "biogesic", "tempra", "calpol", "panadol",
  "ibuprofen", "advil", "medicol", "alaxan", "dolfenal", "mefenamic",
  "aspirin", "naproxen", "diclofenac", "celecoxib",
  "amoxicillin", "amoxil", "cefalexin", "cephalexin", "azithromycin", "ciprofloxacin",
  "clarithromycin", "doxycycline", "metronidazole", "cotrimoxazole", "antibiotic", "antibiotics",
  "loperamide", "diatabs", "imodium", "kremil", "omeprazole", "ranitidine", "buscopan",
  "cetirizine", "loratadine", "diphenhydramine", "benadryl", "allerkid", "claritin",
  "neozep", "bioflu", "decolgen", "solmux", "carbocisteine", "ambroxol", "lagundi", "robitussin",
  "salbutamol", "ventolin", "losartan", "amlodipine", "metformin", "insulin", "atorvastatin",
  "simvastatin", "prednisone", "dexamethasone", "betamethasone", "hydrocortisone",
  "tramadol", "codeine", "morphine", "diazepam", "alprazolam", "clonazepam", "sertraline",
  "fluoxetine", "sildenafil", "viagra", "misoprostol", "cytotec", "levonorgestrel",
  "contraceptive", "contraceptives",
  "medicine", "medicines", "medication", "medications", "prescription", "rx",
]

/** Words that mean medicine only next to a dose or a medicine name. */
const FORM_WORDS = ["tablet", "tablets", "capsule", "capsules", "syrup", "suspension", "drops", "ointment", "pills", "pill", "blister"]

const DOSE = /\b\d+(?:\.\d+)?\s?(?:mg|mcg|µg|ml|iu)\b/i

function words(text: string): string[] {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9µ.\s-]/g, " ").split(/[\s-]+/).filter(Boolean)
}

/** The word that tripped the check, or null. */
export function medicineWord(...texts: (string | null | undefined)[]): string | null {
  const joined = texts.filter(Boolean).join(" \n ")
  if (!joined.trim()) return null
  const ws = words(joined)
  const name = ws.find((w) => MEDICINE_NAMES.includes(w))
  if (name) return name
  // Vitamins and supplements are allowed, dose and all.
  if (ws.some((w) => /^(multi)?vitamins?$|^supplements?$/.test(w))) return null
  const form = ws.find((w) => FORM_WORDS.includes(w))
  if (form && DOSE.test(joined)) return form
  return null
}

export const MEDICINE_BLOCKED_MESSAGE =
  "Medicines aren't allowed on Baylo. Getting flagged 3 times will get your account reported or suspended."
