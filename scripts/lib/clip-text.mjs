// The CLIP text model, for the training scripts (1 Dec 2026). Same model as
// /api/ai/identify's image half (Xenova/clip-vit-base-patch32). Loaded from
// @huggingface/transformers, installed once in ../ml-tools next to the repo
// (installing it into this repo's node_modules hangs on Windows).
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

export const CLIP_MODEL = "Xenova/clip-vit-base-patch32"

export async function loadTransformers(root) {
  for (const from of [resolve(root, "package.json"), resolve(root, "../ml-tools/package.json")]) {
    try {
      const entry = createRequire(from).resolve("@huggingface/transformers")
      return await import(pathToFileURL(entry).href)
    } catch { /* try the next place */ }
  }
  return null
}

const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n) }

const seen = new Map()
export const progress_callback = (p) => {
  if (p.status === "initiate") console.log(`[clip] getting ${p.file} ...`)
  else if (p.status === "progress" && p.total) {
    const pct = Math.floor(p.progress / 10) * 10
    if (seen.get(p.file) !== pct) { seen.set(p.file, pct); console.log(`  ${p.file} ${pct}% of ${(p.total / 1e6).toFixed(1)} MB`) }
  }
}

let text
/** Unit-length CLIP text embeddings, one per prompt. */
export async function textEmbeddings(tf, prompts) {
  text ??= {
    tok: await tf.AutoTokenizer.from_pretrained(CLIP_MODEL, { progress_callback }),
    // fp32 (3 Dec 2026): the 8-bit text model distorts prompts (cosine 0.84
    // against the real numbers). Text runs only in these scripts, so size and
    // speed do not matter; the category model's prompts were always fp32.
    model: await tf.CLIPTextModelWithProjection.from_pretrained(CLIP_MODEL, { dtype: "fp32", progress_callback }),
  }
  const out = []
  for (let i = 0; i < prompts.length; i += 32) {
    const batch = prompts.slice(i, i + 32)
    const { text_embeds } = await text.model(text.tok(batch, { padding: true, truncation: true }))
    const d = text_embeds.dims[1]
    batch.forEach((_, j) => out.push(unit(Array.from(text_embeds.data.slice(j * d, (j + 1) * d)))))
  }
  return out
}
