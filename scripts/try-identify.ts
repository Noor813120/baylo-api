// Try /api/ai/identify on photos from this computer (10 Dec 2026):
//   npm run try:identify -- pen.jpg "D:\photos\mini fan.jpg"
//   npm run try:identify -- D:\photos        (every photo in the folder)
//   npm run try:identify -- --search                 (everyday school items, below)
//   npm run try:identify -- --search "ballpoint pen" "mini fan"
// --search finds one photo per item on Wikimedia Commons (free, public
// photos), saves it in ml-data/try-photos so you can see what was tested,
// and runs it like the others.
// Same steps as the route: the Baylo photo model, then Claude for the title,
// description and (with the backup on, as here) the category when the model
// is unsure. Needs ANTHROPIC_API_KEY in .env for the Claude part; without it
// only the model's answer is shown. Nothing is posted.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { photoFiles } from "./lib/photo-files"
import { classifyPhoto } from "../src/lib/item-classifier"
import { chooseCategory, describeListingPhoto, fallbackLine, medicineVerdict } from "../src/lib/item-describe"

// The everyday things a student would list, and two that were mixed up before
// (a fan once came out as "wifi").
const SCHOOL_ITEMS = [
  "ballpoint pen", "pencil", "spiral notebook", "scientific calculator", "ruler",
  "handheld mini fan", "electric stand fan", "wireless router", "school backpack", "school uniform",
]
const SEARCH_DIR = resolve(__dirname, "../ml-data/try-photos")
// Wikimedia asks automated clients to say what they are.
const UA = "baylo-try-identify/1.0 (test script)"

/** One photo of `term` from Wikimedia Commons, saved in ml-data/try-photos; null if none. */
async function findPhoto(term: string): Promise<string | null> {
  const api = new URL("https://commons.wikimedia.org/w/api.php")
  const q = {
    action: "query", format: "json", generator: "search", gsrnamespace: "6", gsrlimit: "5",
    gsrsearch: `${term} filetype:bitmap`, prop: "imageinfo", iiprop: "url|mime", iiurlwidth: "800",
  }
  for (const [k, v] of Object.entries(q)) api.searchParams.set(k, v)
  try {
    const res = await fetch(api, { headers: { "User-Agent": UA } })
    if (!res.ok) { console.log(`  search failed: HTTP ${res.status}`); return null }
    const body = (await res.json()) as { query?: { pages?: Record<string, { title: string; index: number; imageinfo?: { thumburl?: string; url: string; mime: string }[] }> } }
    // Best match first; photos only (no drawings, no PDFs).
    const pages = Object.values(body.query?.pages ?? {}).sort((a, b) => a.index - b.index)
    const hit = pages.find((p) => p.imageinfo?.[0] && /^image\/(jpeg|png|webp)$/.test(p.imageinfo[0].mime))
    if (!hit) { console.log("  no photo found for this search"); return null }
    const info = hit.imageinfo![0]
    const img = await fetch(info.thumburl ?? info.url, { headers: { "User-Agent": UA } })
    if (!img.ok) { console.log(`  photo download failed: HTTP ${img.status}`); return null }
    mkdirSync(SEARCH_DIR, { recursive: true })
    const file = join(SEARCH_DIR, `${term.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${info.mime === "image/png" ? "png" : info.mime === "image/webp" ? "webp" : "jpg"}`)
    writeFileSync(file, Buffer.from(await img.arrayBuffer()))
    console.log(`  photo: ${hit.title} (Wikimedia Commons)`)
    return file
  } catch (e) {
    console.log(`  search failed: ${e instanceof Error ? e.message : "error"}`)
    return null
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.log("Give photos, a folder of photos, or --search:")
    console.log("  npm run try:identify -- D:\\photos\\test")
    console.log("  npm run try:identify -- --search")
    console.log('  npm run try:identify -- --search "ballpoint pen" "mini fan"')
    process.exit(1)
  }
  let files: string[]
  if (args.includes("--search")) {
    const terms = args.filter((a) => a !== "--search")
    files = []
    for (const term of terms.length > 0 ? terms : SCHOOL_ITEMS) {
      console.log(`\nsearching: ${term}`)
      const f = await findPhoto(term)
      if (f) files.push(f)
    }
    console.log(`\n${files.length} photos saved in ${SEARCH_DIR} (open them to see what was tested)`)
  } else {
    // A folder stands for every photo in it.
    files = photoFiles(args)
  }
  if (files.length === 0) process.exit(1)
  const tally = { photos: 0, modelBlocked: 0, overruled: 0, blocked: 0, claudeMedicine: 0 }
  // As deployed: the backup on, at the server's line unless .env says otherwise.
  process.env.AI_IDENTIFY_CATEGORY_FALLBACK ??= "on"
  for (const f of files) {
    console.log(`\n${f}`)
    if (!existsSync(f)) { console.log(`  not found: is the path right? (dir "${f}" in PowerShell to check)`); continue }
    const buf = readFileSync(f)
    const model = await classifyPhoto(buf)
    if (!model) { console.log("  the photo model could not read this file"); continue }
    const words = await describeListingPhoto(buf, model)
    // The medicine decision, as the route makes it: the photo model, then
    // Claude's second opinion when the model would block.
    const med = medicineVerdict(model, words)
    const medPct = Math.round((model.medicine?.score ?? 0) * 100)
    const claudeMed = words ? (words.medicine ? "medicine" : "not medicine") : "no answer"
    tally.photos++
    if (model.medicine?.blocked) tally.modelBlocked++
    if (med.blocked) tally.blocked++
    if (med.overruledByClaude) tally.overruled++
    if (words?.medicine) tally.claudeMedicine++
    const modelSays = model.medicine?.blocked ? "would block" : "would allow"
    const decided = `decided by ${med.by === "claude" ? "Claude" : "the photo model"}${med.overruledByClaude ? ", overruling the model" : ""}`
    if (med.blocked) { console.log(`  BLOCKED as medicine: model ${medPct}% (${modelSays}), Claude says ${claudeMed}; ${decided}`); continue }
    console.log(`  medicine: not blocked. Model ${medPct}% (${modelSays}), Claude says ${claudeMed}; ${decided}`)
    const chosen = chooseCategory(model, words)
    console.log(`  model:    ${model.category} ${Math.round(model.confidence * 100)}%  (top 3: ${model.top3.map((t) => `${t.category} ${Math.round(t.confidence * 100)}%`).join(", ")})`)
    if (words) {
      console.log(`  claude:   ${words.claudeCategory}${words.clear ? "" : " (photo unclear)"}`)
      console.log(`  title:    ${words.title}`)
      console.log(`  about:    ${words.description}`)
    } else {
      console.log(`  claude:   no answer (no ANTHROPIC_API_KEY, or it failed: see the line above)`)
      console.log(`  title:    ${model.name}  (the model's name list)`)
    }
    console.log(`  => the app shows: ${chosen.category}  (decided by ${chosen.by === "claude" ? "Claude" : "the model"}; Claude steps in under ${Math.round(Math.min(fallbackLine(), 1) * 100)}%)`)
  }
  if (tally.photos > 1) {
    console.log(`\n${tally.photos} photos. Blocked as medicine: photo model alone ${tally.modelBlocked}; with Claude deciding (as the app does) ${tally.blocked}. Claude changed ${tally.overruled} decisions.`)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
