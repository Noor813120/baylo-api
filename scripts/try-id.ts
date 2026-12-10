// Try the automatic ID check on ID photos from this computer (10 Dec 2026):
//   npm run try:id -- D:\ids\my-national-id.jpg --type NATIONAL_ID --name "Juan Dela Cruz" --dob 2001-05-14
//   npm run try:id -- D:\ids --type DRIVERS_LICENCE --name "..." --dob ...   (every photo in the folder)
//
// The same check the server runs on a submission (@/lib/id-auto-verify):
// Tesseract reads the card here, on this computer; the photo is not sent
// anywhere and nothing is saved. --name and --dob stand for the account's.
//
// Printed: the decision and each check's pass / fail / unknown, plus how
// sharp and how readable the photo was. NOT printed, so the output can be
// shared: the text read off the card, the ID number, the name. --show-text
// adds those for you to look at; do not share that part.
import { existsSync, readFileSync } from "node:fs"
import { photoFiles } from "./lib/photo-files"
import { runIdAutoCheck } from "../src/lib/id-auto-verify"
import { readIdText } from "../src/lib/id-ocr"
import type { IdTypeDb } from "../src/lib/id-auto-check"

const TYPES: IdTypeDb[] = ["NATIONAL_ID", "DRIVERS_LICENCE", "PASSPORT", "UMID", "PHILHEALTH", "POSTAL_ID", "VOTERS_ID"]

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const type = (arg("--type") ?? "").toUpperCase() as IdTypeDb
  const name = arg("--name") ?? ""
  const dobText = arg("--dob")
  const dob = dobText && /^\d{4}-\d{2}-\d{2}$/.test(dobText) ? new Date(`${dobText}T00:00:00Z`) : null
  const showText = process.argv.includes("--show-text")
  const values = new Set([arg("--type"), arg("--name"), arg("--dob")])
  const paths = process.argv.slice(2).filter((a) => !a.startsWith("--") && !values.has(a))

  if (!TYPES.includes(type) || !name.trim() || !dob || paths.length === 0) {
    console.log("Usage: npm run try:id -- <photo or folder> --type <TYPE> --name \"Full Name\" --dob YYYY-MM-DD [--show-text]")
    console.log(`  TYPE is one of: ${TYPES.join(", ")}`)
    console.log("  --name and --dob: as on the account (the check compares the card with them).")
    process.exit(1)
  }

  const files = photoFiles(paths)
  for (const f of files) {
    console.log(`\n${f}`)
    if (!existsSync(f)) { console.log(`  not found: is the path right? (dir "${f}" in PowerShell to check)`); continue }
    const image = readFileSync(f)
    const r = await runIdAutoCheck(image, { selectedType: type, typedNumber: null, accountName: name, accountDob: dob })
    if (!r.ok) { console.log(`  the check could not run: ${r.error} (the server would send this one to an admin)`); continue }
    const { result: x, ms } = r
    const d = x.detail
    console.log(`  decision: ${x.decision}${x.reason ? ` (${x.reason})` : ""}, ${(ms / 1000).toFixed(1)} s`)
    console.log(`  checks:   ${Object.entries(x.checks).map(([k, v]) => `${k}=${v}`).join("  ")}`)
    console.log(`  photo:    sharpness ${Math.round(d.sharpness)} (needs 25+), text read with ${Math.round(d.ocrConfidence)}% confidence, ${d.textChars} characters`)
    console.log(`  found:    ID type score ${Math.round(d.selectedTypeScore * 100)}%${d.bestOtherType ? ` (closest other type ${d.bestOtherType} ${Math.round(d.bestOtherTypeScore * 100)}%)` : ""}, ID number ${r.readNumber ? "read" : "not read"}, birth date ${d.dobFound ? (d.dobMatchesAccount ? "read and matches" : "read, does NOT match") : "not read"}, expiry ${d.expiryFound ? "read" : "not read"}${d.mrzRead ? ", passport code line read" : ""}`)
    if (x.decision !== "APPROVED") {
      console.log("  in the app: not approved, the person sees the reason and can try again; on the last attempt it goes to an admin instead")
    }
    if (showText) {
      const ocr = await readIdText(image)
      console.log("  ---- read off the card (private: do not share) ----")
      console.log(`  ID number read: ${r.readNumber ?? "(none)"}`)
      console.log(`  name matched:   ${d.nameMatched || "(none)"}`)
      console.log(ocr.text.split("\n").filter((l) => l.trim()).map((l) => `  | ${l}`).join("\n"))
      console.log("  ---------------------------------------------------")
    }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
