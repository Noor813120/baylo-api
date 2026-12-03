// Teach the photo model to spot medicine (1 Dec 2026).
//
//   One time, in a folder NEXT TO this repo (so the API's node_modules is
//   never touched; installing into it can hang on Windows file locks):
//     mkdir ..\ml-tools; cd ..\ml-tools; npm init -y; npm i @huggingface/transformers
//   Then, back in this repo:
//   node scripts/train-medicine.mjs                 (writes models/medicine-model.json)
//   node scripts/train-medicine.mjs --test a.jpg b.jpg   (scores your own photos)
//
// Runs on a PC that can reach Hugging Face. It uses the SAME CLIP model as
// /api/ai/identify (Xenova/clip-vit-base-patch32), reads it with text prompts:
// "medicine" prompts against "allowed look-alike" prompts, so vitamins,
// lotion, candy, a tablet computer and phone cases are not caught.
//
// Calibration: if ml-data/embeddings.json exists (npm run retrain:category
// writes it: every live listing photo, embedded by the same model), every
// Baylo listing photo is scored and the threshold is set ABOVE the highest-
// scoring real listing, so nothing already on Baylo would be blocked.
// Without it the threshold is a cautious 0.6.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createRequire } from "node:module"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = resolve(root, "models/medicine-model.json")
const MODEL = "Xenova/clip-vit-base-patch32"

const MEDICINE = [
  "a photo of medicine tablets in a blister pack",
  "a photo of pills and capsules",
  "a photo of a box of medicine from a pharmacy",
  "a photo of a bottle of cough syrup",
  "a photo of a prescription medicine bottle",
  "a photo of antibiotics",
  "a photo of paracetamol tablets",
  "a photo of an asthma inhaler",
  "a photo of an insulin pen or syringe",
  "a photo of medicine drops in a small bottle",
  "a photo of ointment cream in a medicine tube",
  "a photo of a strip of tablets",
  // Over-the-counter boxes and bottles (3 Dec 2026): pharmacy-shelf medicine
  // photos were the ones most often missed.
  "a photo of a box of pain reliever tablets",
  "a photo of allergy medicine",
  "a photo of children's liquid medicine",
  "a photo of cold and flu medicine",
  "a photo of a box of ibuprofen",
  "a photo of an over-the-counter medicine package",
  "a photo of antacid tablets",
  "a photo of a medicine bottle with a dosage label",
]
const ALLOWED = [
  "a photo of a vitamin supplement bottle",
  "a photo of candy and sweets",
  "a photo of a lotion bottle",
  "a photo of shampoo and soap",
  "a photo of makeup and cosmetics",
  "a photo of a tablet computer",
  "a photo of a phone",
  "a photo of a phone case",
  "a photo of a water bottle",
  "a photo of food",
  "a photo of a drink",
  "a photo of clothes",
  "a photo of shoes",
  "a photo of a bag",
  "a photo of a book",
  "a photo of school supplies",
  "a photo of toys",
  "a photo of electronics",
  "a photo of a laptop",
  "a photo of kitchen utensils",
  "a photo of furniture",
  "a photo of plants and flowers",
  "a photo of tools",
  "a photo of sports equipment",
  "a photo of jewelry",
  "a photo of a perfume bottle",
  "a photo of a first aid kit bandage",
  "a photo of a face mask",
  // Packaged things that look like medicine packs to the model (1 Dec 2026:
  // a pack of seaweed snacks scored 89.5% before these were added).
  "a photo of packaged snacks",
  "a photo of seaweed snack packs",
  "a photo of a bag of chips",
  "a photo of instant noodles packs",
  "a photo of coffee sachets",
  "a photo of candy wrappers",
  "a photo of biscuits in a pack",
  "a photo of a chocolate bar",
  "a photo of canned goods",
  "a photo of a juice box",
  "a photo of grocery items",
  "a photo of sauce bottles and condiments",
  "a photo of dumbbells and gym weights",
  "a photo of a cooler box",
  "a photo of a bluetooth speaker",
  "a photo of a small box product package",
  "a photo of stationery and pens",
  "a photo of a charger and cables",
  "a photo of skincare products",
  "a photo of a toothbrush and toothpaste",
  "a photo of pet food",
  "a photo of seeds and gardening supplies",
  // 3 Dec 2026: dairy cartons, toiletries and supplement bottles were the
  // allowed things most often blocked, and a snack pack laid on a bed (the
  // bibigo photo) still scored as medicine.
  "a photo of a carton of milk",
  "a photo of a juice carton",
  "a photo of a yogurt cup",
  "a photo of a dairy product package",
  "a photo of vitamin gummies",
  "a photo of a protein powder tub",
  "a photo of a bottle of hand soap",
  "a photo of deodorant",
  "a photo of mouthwash",
  "a photo of a Korean snack package",
  "a photo of snack packs on a bed",
  "a photo of a pack of dried seaweed",
  "a photo of fish supplement softgels in a bottle",
  "a photo of a multivitamin bottle",
  "a photo of a herbal supplement bottle",
  "a photo of body wash",
  "a photo of a shaving product",
  "a photo of toiletries",
  "a photo of a household cleaning product bottle",
  "a photo of a spray bottle",
]

let tf
for (const from of [resolve(root, "package.json"), resolve(root, "../ml-tools/package.json")]) {
  try {
    const entry = createRequire(from).resolve("@huggingface/transformers")
    tf = await import(pathToFileURL(entry).href)
    break
  } catch { /* try the next place */ }
}
if (!tf) {
  console.error("Install it once, next to this repo:\n  mkdir ..\\ml-tools; cd ..\\ml-tools; npm init -y; npm i @huggingface/transformers")
  process.exit(1)
}
const { AutoTokenizer, AutoProcessor, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage } = tf

const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n) }
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0)

// Shows each file as it downloads (the first run fetches ~100 MB from Hugging Face).
const seen = new Map()
const progress_callback = (p) => {
  if (p.status === "initiate") console.log(`[medicine] getting ${p.file} ...`)
  else if (p.status === "progress" && p.total) {
    const pct = Math.floor(p.progress / 10) * 10
    if (seen.get(p.file) !== pct) { seen.set(p.file, pct); console.log(`  ${p.file} ${pct}% of ${(p.total / 1e6).toFixed(1)} MB`) }
  } else if (p.status === "done") console.log(`  ${p.file} done`)
}

let text
async function textEmbeddings(prompts) {
  text ??= {
    tok: await AutoTokenizer.from_pretrained(MODEL, { progress_callback }),
    // fp32, NOT q8 (3 Dec 2026). The 8-bit text model moves each prompt's
    // numbers far from the real ones (cosine 0.84 on these prompts), and with
    // 90 prompts in one comparison that was enough to block a pack of seaweed
    // snacks. The text model only runs here, never on the server.
    model: await CLIPTextModelWithProjection.from_pretrained(MODEL, { dtype: "fp32", progress_callback }),
  }
  const inputs = text.tok(prompts, { padding: true, truncation: true })
  const { text_embeds } = await text.model(inputs)
  const d = text_embeds.dims[1]
  return prompts.map((_, i) => unit(Array.from(text_embeds.data.slice(i * d, (i + 1) * d))))
}

let vision
async function imageEmbedding(src) {
  vision ??= {
    proc: await AutoProcessor.from_pretrained(MODEL, { progress_callback }),
    model: await CLIPVisionModelWithProjection.from_pretrained(MODEL, { dtype: "q8", progress_callback }),
  }
  const img = await RawImage.read(src)
  const { image_embeds } = await vision.model(await vision.proc(img))
  return unit(Array.from(image_embeds.data))
}

function score(w, e) {
  const z = [...w.med_text, ...w.neg_text].map((t) => 100 * dot(t, e))
  const m = Math.max(...z)
  const ex = z.map((x) => Math.exp(x - m))
  const total = ex.reduce((a, b) => a + b, 0)
  return ex.slice(0, w.med_text.length).reduce((a, b) => a + b, 0) / total
}

const args = process.argv.slice(2)
if (args[0] === "--test") {
  if (!existsSync(OUT)) { console.error("Run without --test first."); process.exit(1) }
  const w = JSON.parse(readFileSync(OUT, "utf8"))
  for (const f of args.slice(1)) {
    const s = score(w, await imageEmbedding(resolve(f)))
    console.log(`${s >= w.threshold ? "BLOCK" : "ok   "}  ${(s * 100).toFixed(1)}%  ${f}`)
  }
  process.exit(0)
}

console.log("[medicine] loading the CLIP text model (first run downloads it) ...")
const w = { med_text: await textEmbeddings(MEDICINE), neg_text: await textEmbeddings(ALLOWED), threshold: 0.6 }

const cachePath = resolve(root, "ml-data/embeddings.json")
if (existsSync(cachePath)) {
  const cache = JSON.parse(readFileSync(cachePath, "utf8"))
  const scores = Object.entries(cache).map(([u, e]) => [score(w, e), u]).sort((a, b) => b[0] - a[0])
  console.log(`[medicine] scored ${scores.length} Baylo listing photos. Highest (these should NOT be medicine):`)
  for (const [s, u] of scores.slice(0, 5)) console.log(`  ${(s * 100).toFixed(1)}%  ${u}`)
  const top = scores[0]?.[0] ?? 0
  w.threshold = Math.min(0.9, Math.max(0.6, Math.round((top + 0.05) * 100) / 100))

  // Real medicine photos (1 Dec 2026): ml-data/medicine-test/, any jpg/png/webp.
  // With them the line can sit just above the highest real listing instead of
  // at a cautious 60%, and the report says how many medicines it catches.
  const testDir = resolve(root, "ml-data/medicine-test")
  const medScores = []
  if (existsSync(testDir)) {
    const files = readdirSync(testDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    if (files.length) console.log(`[medicine] scoring ${files.length} medicine test photos (first run downloads the image model) ...`)
    for (const f of files) {
      try { medScores.push([score(w, await imageEmbedding(resolve(testDir, f))), f]) } catch (err) { console.log(`  skipped ${f}: ${err instanceof Error ? err.message : err}`) }
    }
    medScores.sort((a, b) => a[0] - b[0])
    if (medScores.length) {
      w.threshold = Math.min(0.9, Math.max(0.45, Math.round((top + 0.03) * 100) / 100))
      const caught = medScores.filter(([s]) => s >= w.threshold).length
      console.log(`[medicine] catches ${caught} of ${medScores.length} medicine photos at ${(w.threshold * 100).toFixed(0)}%`)
      for (const [s, f] of medScores.filter(([s]) => s < w.threshold)) console.log(`  missed: ${(s * 100).toFixed(1)}%  ${f}`)
    }
  }
  const blocked = scores.filter(([s]) => s >= w.threshold).length
  const caught = medScores.filter(([s]) => s >= w.threshold).length
  const band = (lo, hi) => scores.filter(([s]) => s >= lo && s < hi).length
  writeFileSync(resolve(root, "models/medicine-report.md"), [
    "# Medicine check: report",
    "",
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train:medicine\`.`,
    "",
    `**How it works:** each photo is compared with ${MEDICINE.length} descriptions of medicine and ${ALLOWED.length} descriptions of allowed things that look similar (vitamins, snack packs, lotion, gym gear...). The medicine share of that comparison is the score; a photo at or above the line is blocked.`,
    "",
    "| | Result |",
    "|---|---|",
    `| Block line | **${Math.round(w.threshold * 100)}%** |`,
    `| Real Baylo listing photos checked | ${scores.length} |`,
    `| Of those, wrongly blocked | **${blocked}** |`,
    `| Highest real listing | ${(top * 100).toFixed(1)}% |`,
    medScores.length ? `| Medicine test photos caught | **${caught} of ${medScores.length}** (${Math.round((caught / medScores.length) * 100)}%) |` : `| Medicine test photos | none yet: put some in ml-data/medicine-test/ |`,
    "",
    "## How real listings scored",
    "",
    "| Score | Photos |",
    "|---|---:|",
    `| under 20% | ${band(0, 0.2)} |`,
    `| 20 to 40% | ${band(0.2, 0.4)} |`,
    `| 40 to 60% | ${band(0.4, 0.6)} |`,
    `| 60% and over (blocked) | ${band(0.6, 2)} |`,
    "",
    ...(medScores.length ? ["## Medicine test photos", "", "| Photo | Score | Result |", "|---|---:|---|", ...medScores.map(([s, f]) => `| ${f} | ${(s * 100).toFixed(1)}% | ${s >= w.threshold ? "blocked" : "missed"} |`), ""] : []),
    "## Highest-scoring real listings (none of these are medicine)",
    "",
    ...scores.slice(0, 5).map(([s, u]) => `- ${(s * 100).toFixed(1)}%: ${u}`),
    "",
    "Test your own photos with `npx tsx scripts/check-identify.ts <photo>`.",
    "",
  ].join("\n"))
  console.log("[medicine] wrote models/medicine-report.md")
} else {
  console.log("[medicine] no ml-data/embeddings.json (run npm run retrain:category first to calibrate); using 0.6")
}
w.about = `Medicine check for /api/ai/identify (${new Date().toISOString().slice(0, 10)}): CLIP ViT-B/32 zero-shot, ${MEDICINE.length} medicine prompts vs ${ALLOWED.length} allowed look-alikes. Blocks at ${w.threshold}.`
writeFileSync(OUT, JSON.stringify(w))
console.log(`[medicine] wrote models/medicine-model.json (blocks at ${(w.threshold * 100).toFixed(0)}%)`)
