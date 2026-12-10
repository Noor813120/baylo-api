// Try /api/ai/identify on photos from this computer (10 Dec 2026):
//   npm run try:identify -- pen.jpg "D:\photos\mini fan.jpg"
//   npm run try:identify -- D:\photos        (every photo in the folder)
// Same steps as the route: the Baylo photo model, then Claude for the title,
// description and (with the backup on, as here) the category when the model
// is unsure. Needs ANTHROPIC_API_KEY in .env for the Claude part; without it
// only the model's answer is shown. Nothing is saved or posted.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { classifyPhoto } from "../src/lib/item-classifier"
import { chooseCategory, describeListingPhoto, fallbackLine } from "../src/lib/item-describe"

async function main() {
  // A folder stands for every photo in it.
  const files = process.argv.slice(2).flatMap((a) =>
    existsSync(a) && statSync(a).isDirectory()
      ? readdirSync(a).filter((n) => /\.(jpe?g|png|webp|heic|heif)$/i.test(n)).map((n) => join(a, n))
      : [a],
  )
  if (files.length === 0) {
    console.log('Give photos or a folder of photos: npm run try:identify -- D:\\photos')
    process.exit(1)
  }
  // As deployed: the backup on, at the server's line unless .env says otherwise.
  process.env.AI_IDENTIFY_CATEGORY_FALLBACK ??= "on"
  for (const f of files) {
    console.log(`\n${f}`)
    if (!existsSync(f)) { console.log(`  not found: is the path right? (dir "${f}" in PowerShell to check)`); continue }
    const buf = readFileSync(f)
    const model = await classifyPhoto(buf)
    if (!model) { console.log("  the photo model could not read this file"); continue }
    if (model.medicine?.blocked) { console.log("  blocked: looks like medicine (the app refuses these)"); continue }
    const words = await describeListingPhoto(buf, model)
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
}

main().catch((e) => { console.error(e); process.exit(1) })
