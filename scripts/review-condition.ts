// Find the listings whose condition label is most likely wrong, so a person
// can check them before retraining (3 Dec 2026).
//
//   npm run review:condition            (the 100 most doubtful listings)
//   npm run review:condition -- 60      (or any other number)
//
// The condition model learns from the condition each owner picked, and owners
// are not always right. This script asks the model, trained WITHOUT each
// listing (grouped 5-fold, as in training), what it thinks of that listing,
// and ranks the listings where it disagrees most with the label. It writes
// ml-data/condition-review.html: open it in a browser, look at the photos,
// pick the right condition (or "Photos don't show it"), and press
// "Save corrections". That downloads condition-labels.json; move it to
// ml/condition-labels.json and run `npm run train:condition`.
//
// Every listing you look at is recorded, even when you keep the owner's
// choice, so the next run shows new listings. READ-ONLY on the database:
// corrections change what the model learns, never the listing.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { classifierInput, listingProbs, type ConditionWeights } from "../src/lib/condition-model"
import { CONDS, LABEL, LABELS_FILE, disconnect, loadConditionData, readCorrections, type Photo } from "./lib/condition-data"
import { fit } from "./lib/logreg"

const MODEL = resolve(__dirname, "../models/condition-model.json")
const OUT = resolve(__dirname, "../ml-data/condition-review.html")

async function main() {
  const limit = Math.max(1, Number(process.argv[2]) || 100)
  if (!existsSync(MODEL)) {
    console.error("[review] models/condition-model.json is missing: run npm run train:condition first.")
    process.exit(1)
  }
  const saved = JSON.parse(readFileSync(MODEL, "utf8")) as ConditionWeights
  const features = saved.features ?? "global"
  // A model that ended up all zero-shot still needs the trained half to find
  // labels that disagree with the rest of Baylo's listings.
  const w = saved.photo_weight > 0 ? saved.photo_weight : 0.5
  const corrections = readCorrections()

  const { photos, listings } = await loadConditionData()
  console.log(`[review] ${photos.length} photos from ${listings.length} listings, ${Object.keys(corrections).length} already reviewed`)
  if (listings.length < 20) {
    console.error("[review] fewer than 20 listings with a condition: nothing to compare. Nothing written.")
    process.exit(1)
  }

  // Out-of-fold probabilities: each listing is judged by a model that never saw it.
  const K = CONDS.length
  const ids = [...new Set(photos.map((r) => r.item))].sort()
  const fold = new Map(ids.map((id, i) => [id, i % 5]))
  const probsOf = new Map<string, number[]>()
  for (let f = 0; f < 5; f++) {
    const train = photos.filter((r) => fold.get(r.item) !== f)
    const rows = train.map((r) => ({ item: r.item, cat: r.cat, e: classifierInput({ features }, r.view) }))
    const m = fit(rows, K, rows[0].e.length)
    const c: ConditionWeights = { ...saved, features, photo_weight: w, lr_coef: m.coef, lr_intercept: m.intercept }
    const byItem = new Map<string, Photo[]>()
    for (const r of photos) if (fold.get(r.item) === f) byItem.set(r.item, [...(byItem.get(r.item) ?? []), r])
    for (const [id, group] of byItem) probsOf.set(id, listingProbs(c, group.map((r) => r.view)))
    console.log(`  fold ${f + 1}/5 done`)
  }

  // Doubt: how much more the model believes its own guess than the label.
  // Steps apart count too: New listed for a cracked item matters more than
  // Good against Like new.
  const ranked = listings
    .filter((l) => !(l.id in corrections) && probsOf.has(l.id))
    .map((l) => {
      const p = probsOf.get(l.id)!
      const guess = p.indexOf(Math.max(...p))
      const label = l.corrected ?? l.owner
      const doubt = (p[guess] - p[label]) * (1 + 0.25 * Math.abs(guess - label))
      return { ...l, p, guess, label, doubt }
    })
    .filter((l) => l.guess !== l.label)
    .sort((a, b) => b.doubt - a.doubt)
    .slice(0, limit)

  if (!ranked.length) {
    console.log("[review] the model agrees with every listing not yet reviewed. Nothing to check.")
    await disconnect()
    return
  }

  writeFileSync(OUT, page(ranked, corrections))
  console.log(`[review] ${ranked.length} listings to check. Open this file in your browser:\n  ${OUT}`)
  console.log(`[review] when done, press "Save corrections" and move the downloaded condition-labels.json to\n  ${LABELS_FILE}\n  then run: npm run train:condition`)
  await disconnect()
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!)
const pct = (x: number) => `${Math.round(x * 100)}%`

/** A smaller copy of a Cloudinary photo for the page; other URLs as they are. */
const thumb = (url: string) => url.replace(/\/image\/upload\//, "/image/upload/c_limit,w_480,q_auto,f_auto/")

type Row = { id: string; title: string; owner: number; corrected: number | null; urls: string[]; p: number[]; guess: number; label: number }

function page(rows: Row[], existing: Record<string, string>): string {
  const cards = rows.map((r, i) => {
    const options = [...CONDS.map((c, k) => [c, LABEL[c], k] as const), ["SKIP", "Photos don't show it", -1] as const]
      .map(([value, text, k]) => {
        const note = k === r.owner ? " (owner)" : k === r.guess ? ` (AI ${pct(r.p[k])})` : ""
        return `<label class="opt${k === r.guess ? " ai" : ""}"><input type="radio" name="c${i}" value="${value}"${k === r.label ? " checked" : ""}> ${esc(text)}${note}</label>`
      })
      .join("")
    const pics = r.urls.map((u) => `<a href="${esc(u)}" target="_blank" rel="noreferrer"><img loading="lazy" src="${esc(thumb(u))}" alt=""></a>`).join("")
    const was = r.corrected !== null && r.corrected !== r.owner ? ` · corrected before to ${LABEL[CONDS[r.corrected]]}` : ""
    return `<section class="card" data-id="${esc(r.id)}" data-i="${i}">
  <h2>${i + 1}. ${esc(r.title)}</h2>
  <p class="meta">Owner chose <b>${LABEL[CONDS[r.owner]]}</b>${was} · AI thinks <b>${LABEL[CONDS[r.guess]]}</b> (${pct(r.p[r.guess])}; owner's choice ${pct(r.p[r.label])})</p>
  <div class="pics">${pics}</div>
  <div class="opts">${options}</div>
</section>`
  })
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Baylo: check condition labels</title>
<style>
  body { font: 15px/1.45 system-ui, sans-serif; margin: 0; background: #f5f5f4; color: #1c1917; }
  header { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #e7e5e4; padding: 12px 20px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; z-index: 1; }
  header p { margin: 0; flex: 1 1 320px; }
  button { font: inherit; padding: 8px 16px; border-radius: 8px; border: 0; background: #0f766e; color: #fff; cursor: pointer; }
  main { max-width: 980px; margin: 0 auto; padding: 16px 20px 80px; }
  .card { background: #fff; border-radius: 12px; padding: 14px 16px; margin: 0 0 14px; border: 2px solid transparent; }
  .card.changed { border-color: #f59e0b; }
  .card.done { opacity: .75; }
  h2 { font-size: 16px; margin: 0 0 4px; }
  .meta { margin: 0 0 10px; color: #57534e; }
  .pics { display: flex; gap: 8px; overflow-x: auto; }
  .pics img { height: 220px; border-radius: 8px; background: #e7e5e4; }
  .opts { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
  .opt { border: 1px solid #d6d3d1; border-radius: 999px; padding: 4px 12px; cursor: pointer; }
  .opt.ai { border-color: #0f766e; }
  .opt:has(input:checked) { background: #ccfbf1; border-color: #0f766e; }
  .opt input { margin: 0 4px 0 0; }
</style></head>
<body>
<header>
  <p><b>Check ${rows.length} condition labels.</b> Look at the photos and pick the condition you would give the item. The owner's choice is selected; leave it if it is right. Choose "Photos don't show it" when you cannot tell. Your picks are kept in this browser if you stop halfway. <span id="count"></span></p>
  <button id="save">Save corrections</button>
</header>
<main>
${cards.join("\n")}
</main>
<script>
  const EXISTING = ${JSON.stringify(existing)};
  const KEY = "baylo-condition-review";
  const kept = JSON.parse(localStorage.getItem(KEY) || "{}");
  const cards = [...document.querySelectorAll(".card")];
  const ownerOf = (card) => card.querySelector("input[checked]").value;
  function refresh() {
    let changed = 0;
    for (const card of cards) {
      const v = card.querySelector("input:checked").value;
      const isChanged = v !== ownerOf(card);
      card.classList.toggle("changed", isChanged);
      if (isChanged) changed++;
    }
    document.getElementById("count").textContent = changed + " changed so far.";
  }
  for (const card of cards) {
    const id = card.dataset.id;
    if (kept[id]) { const el = card.querySelector('input[value="' + kept[id] + '"]'); if (el) el.checked = true; }
    card.addEventListener("change", (e) => { kept[id] = e.target.value; localStorage.setItem(KEY, JSON.stringify(kept)); refresh(); });
  }
  refresh();
  document.getElementById("save").addEventListener("click", () => {
    // Every listing on this page counts as reviewed, so the next run shows new ones.
    const out = { ...EXISTING };
    for (const card of cards) out[card.dataset.id] = card.querySelector("input:checked").value;
    const blob = new Blob([JSON.stringify(out, null, 2) + "\\n"], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "condition-labels.json";
    a.click();
    for (const card of cards) card.classList.add("done");
  });
</script>
</body></html>
`
}

main().catch(async (err) => {
  console.error(err)
  await disconnect()
  process.exit(1)
})
