// Rebuild the photo model's DETAIL vocabulary (2 Dec 2026): specific item
// names and brands, so a Stanley tumbler comes back as "Stanley Quencher
// tumbler" and not just "water bottle".
//
//   One time, if not done already for the medicine check:
//     mkdir ..\ml-tools; cd ..\ml-tools; npm init -y; npm i @huggingface/transformers
//   Then, in this repo, after editing ml/detail-vocab.json:
//     npm run train:detail
//
// Zero-shot, like the category prompts: every entry is a sentence turned into
// CLIP text numbers, compared at run time with the photo's numbers. Nothing is
// learned from listings, so it needs no database and no photos. Adding a brand
// or a product is one line in ml/detail-vocab.json and one run of this script.
//
// Writes models/detail-model.json (read by @/lib/item-classifier). The brand
// thresholds were measured on 247 test photos; see models/detail-report.md.
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadTransformers, textEmbeddings } from "./lib/clip-text.mjs"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const vocab = JSON.parse(readFileSync(resolve(root, "ml/detail-vocab.json"), "utf8"))
const OUT = resolve(root, "models/detail-model.json")

const tf = await loadTransformers(root)
if (!tf) {
  console.error("Install the text model once, next to this repo:\n  mkdir ..\\ml-tools; cd ..\\ml-tools; npm init -y; npm i @huggingface/transformers")
  process.exit(1)
}

const round = (v) => v.map((x) => Math.round(x * 1e5) / 1e5)
const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n) }
const mean = (es) => unit(es[0].map((_, d) => es.reduce((a, e) => a + e[d], 0) / es.length))

// Item names use the same sentence as the category model's names, so the two
// lists are scored on one scale and can compete for the same photo.
console.log(`[detail] ${vocab.items.length} item names ...`)
const itemText = await textEmbeddings(tf, vocab.items.map((i) => `a photo of a ${i.name}`))

// A product is two sentences averaged: the product, and the product with its
// brand's logo, which is how a brand usually shows in a listing photo.
const products = []
const productText = []
for (const b of vocab.brands) {
  for (const p of b.products) {
    const es = await textEmbeddings(tf, [`a photo of a ${p.prompt}`, `a photo of a ${p.prompt} with the ${b.brand} logo`])
    products.push({ brand: b.brand, title: p.title, cat: p.cat })
    productText.push(mean(es))
  }
}
console.log(`[detail] ${products.length} products from ${vocab.brands.length} brands`)

const previous = JSON.parse(readFileSync(OUT, "utf8"))
writeFileSync(OUT, JSON.stringify({
  about: previous.about,
  item_names: vocab.items.map((i) => i.name),
  item_cats: vocab.items.map((i) => i.cat),
  item_text: itemText.map(round),
  products,
  product_text: productText.map(round),
  // Kept from the file: changing them needs the test photos, not this script.
  brand_rule: previous.brand_rule,
}))
console.log(`[detail] wrote ${OUT}`)
