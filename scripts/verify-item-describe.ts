// Checks @/lib/item-describe (the Claude title and description step of
// /api/ai/identify) against a local stand-in for the Anthropic API, so it
// needs no key and spends nothing (10 Dec 2026):
//
//   npx tsx --tsconfig tsconfig.json scripts/verify-item-describe.ts
//
// Covers: the request (Haiku 5.5, thinking off, no temperature, structured
// output, the photo downscaled, the model's category in the prompt), the
// title cut to length at a word, the category rule with the fallback off and
// on, and that every failure is null so identify keeps the model's answer.
/* eslint-disable @typescript-eslint/no-explicit-any -- a test double for HTTP JSON */
import http from "node:http"
import sharp from "sharp"
let lastBody: any = null
let reply: any = { title: "  Blue   insulated tumbler with handle and straw, 40 oz, Stanley Quencher style extra words here ", description: "A blue stainless steel tumbler with a handle and a straw.", category: "OTHER", clear: true, medicine: false }
let status = 200
const server = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    lastBody = JSON.parse(b)
    if (status !== 200) { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "x" } })); return }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 900, output_tokens: 60 } }))
  })
})
let pass = 0, fail = 0
const ok = (c: boolean, m: string) => { if (c) pass++; else fail++; console.log(`${c ? "PASS" : "FAIL"} ${m}`) }
server.listen(0, async () => {
  const port = (server.address() as any).port
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`
  process.env.ANTHROPIC_API_KEY = "test-dummy"
  const { describeListingPhoto, chooseCategory, medicineVerdict, TITLE_MAX, CATEGORIES, CATEGORY_GUIDE, PROMPT_VERSION, tidyTitle } = await import("@/lib/item-describe")
  ok(tidyTitle("School uniform set: dark green blazer, white blouse, plaid skirt") === "School uniform set: dark green blazer, white blouse", "long title cut at a clause")
  ok(tidyTitle("Ceiling-mounted motion sensor unit with two round sensor heads") === "Ceiling-mounted motion sensor unit with two round sensor", "no clause: cut at a word as before")
  ok(tidyTitle("Blue ballpoint pen with brass tip") === "Blue ballpoint pen with brass tip", "short title untouched")
  ok(tidyTitle("Pen, " + "x".repeat(70)).length <= TITLE_MAX, "a clause too early is not used, still fits")
  const guided = CATEGORY_GUIDE.map((g) => g.split(":")[0])
  ok(guided.length === CATEGORIES.length && CATEGORIES.every((c) => guided.filter((x) => x === c).length === 1), "category guide: one line for each of the 19 categories")
  ok(/^[0-9a-f]{8}$/.test(PROMPT_VERSION), "prompt version is an 8-character hash")
  const img = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: "#3366cc" } }).jpeg().toBuffer()
  const model = { category: "SPORTS", confidence: 0.3, top3: [{ category: "SPORTS", confidence: 0.3 }, { category: "OTHER", confidence: 0.25 }, { category: "TOYS", confidence: 0.1 }], brand: null }
  const d = await describeListingPhoto(img, model)
  ok(!!d, "returns a description")
  ok(d!.title.length <= TITLE_MAX && !/\s{2}/.test(d!.title) && !/\s$/.test(d!.title), `title tidied to ${d!.title.length} chars: "${d!.title}"`)
  ok(lastBody.model === "claude-haiku-5-5", "uses Haiku 5.5")
  ok(lastBody.thinking?.type === "disabled" && lastBody.temperature === undefined, "thinking off, no temperature")
  ok(lastBody.output_config?.format?.type === "json_schema", "structured output schema sent")
  const imgBlock = lastBody.messages[0].content[0]
  const sent = await sharp(Buffer.from(imgBlock.source.data, "base64")).metadata()
  ok(imgBlock.type === "image" && Math.max(sent.width!, sent.height!) <= 768, `photo downscaled to ${sent.width}x${sent.height}`)
  ok(/SPORTS/.test(lastBody.messages[0].content[1].text), "model's category is in the prompt")
  // category choice
  delete process.env.AI_IDENTIFY_CATEGORY_FALLBACK
  ok(chooseCategory(model, d).category === "SPORTS", "fallback off: model's category kept even when unsure")
  for (const v of ["1", "true", "YES", " on "]) { process.env.AI_IDENTIFY_CATEGORY_FALLBACK = v; ok(chooseCategory(model, d).by === "claude", `AI_IDENTIFY_CATEGORY_FALLBACK="${v}" counts as on`) }
  process.env.AI_IDENTIFY_CATEGORY_FALLBACK = "0"
  ok(chooseCategory(model, d).by === "baylo-model", 'AI_IDENTIFY_CATEGORY_FALLBACK="0" is off')
  process.env.AI_IDENTIFY_CATEGORY_FALLBACK = "on"
  ok(chooseCategory(model, d).category === "OTHER" && chooseCategory(model, d).by === "claude", "fallback on + unsure: Claude's category")
  process.env.AI_IDENTIFY_FALLBACK_BELOW = "0.65"
  ok(chooseCategory({ ...model, confidence: 0.8 }, d).category === "SPORTS", "line 0.65 + model sure: model's category")
  delete process.env.AI_IDENTIFY_FALLBACK_BELOW
  ok(chooseCategory({ ...model, confidence: 0.99 }, d).category === "OTHER", "default line: Claude's category whenever Claude is sure")
  // medicine: Claude decides when it sees the photo clearly, the model otherwise
  ok(d!.medicine === false, "Claude's medicine answer is read")
  ok(/medicine: true if the item is medicine/.test(lastBody.system), "prompt asks about medicine")
  const blockedByModel = { medicine: { score: 0.7, blocked: true } }
  const allowedByModel = { medicine: { score: 0.2, blocked: false } }
  ok(medicineVerdict(blockedByModel, d).blocked === false && medicineVerdict(blockedByModel, d).overruledByClaude, "model blocks, Claude clearly says not medicine (a pen): not blocked")
  ok(medicineVerdict(allowedByModel, { ...d!, medicine: true }).blocked && medicineVerdict(allowedByModel, { ...d!, medicine: true }).by === "claude", "model misses, Claude clearly says medicine (ibuprofen): blocked")
  ok(medicineVerdict(blockedByModel, { ...d!, medicine: true }).blocked && !medicineVerdict(blockedByModel, { ...d!, medicine: true }).overruledByClaude, "both say medicine: blocked")
  ok(medicineVerdict(blockedByModel, { ...d!, clear: false }).blocked && medicineVerdict(blockedByModel, { ...d!, clear: false }).by === "model", "unclear photo: the model decides (blocked)")
  ok(!medicineVerdict(allowedByModel, { ...d!, clear: false, medicine: true }).blocked, "unclear photo: the model decides (allowed)")
  ok(medicineVerdict(blockedByModel, null).blocked, "no answer from Claude: the model decides (blocked)")
  process.env.AI_IDENTIFY_MEDICINE_SECOND_OPINION = "off"
  ok(medicineVerdict(blockedByModel, d).blocked && !medicineVerdict(allowedByModel, { ...d!, medicine: true }).blocked, "switched off: the model alone")
  delete process.env.AI_IDENTIFY_MEDICINE_SECOND_OPINION
  ok(medicineVerdict({ medicine: null }, d).blocked === false, "no medicine model: not blocked")
  ok(chooseCategory(model, { ...d!, clear: false }).category === "OTHER", "fallback on + unclear photo + model at 30%: Claude's category (default line 0.5)")
  ok(chooseCategory({ ...model, confidence: 0.6 }, { ...d!, clear: false }).category === "SPORTS", "fallback on + unclear photo + model at 60%: model's category")
  ok(chooseCategory(model, null).category === "SPORTS", "no description: model's category")
  process.env.AI_IDENTIFY_FALLBACK_BELOW = "1"
  ok(chooseCategory({ ...model, confidence: 0.99 }, d).category === "OTHER", "line 1: Claude's category whenever Claude is sure")
  ok(chooseCategory({ ...model, confidence: 0.99 }, { ...d!, clear: false }).category === "SPORTS", "line 1 + unclear photo: model's category")
  delete process.env.AI_IDENTIFY_FALLBACK_BELOW
  process.env.AI_IDENTIFY_UNCLEAR_BELOW = "0.5"
  ok(chooseCategory({ ...model, confidence: 0.3 }, { ...d!, clear: false }).by === "claude", "unclear line 0.5 + model at 30%: Claude's category")
  ok(chooseCategory({ ...model, confidence: 0.6 }, { ...d!, clear: false }).by === "baylo-model", "unclear line 0.5 + model at 60%: model's category")
  process.env.AI_IDENTIFY_UNCLEAR_BELOW = "junk"
  ok(chooseCategory({ ...model, confidence: 0.4 }, { ...d!, clear: false }).by === "claude" && chooseCategory({ ...model, confidence: 0.6 }, { ...d!, clear: false }).by === "baylo-model", "unclear line not a number: default line 0.5")
  delete process.env.AI_IDENTIFY_UNCLEAR_BELOW
  delete process.env.AI_IDENTIFY_CATEGORY_FALLBACK
  // failures
  status = 529
  ok((await describeListingPhoto(img, model)) === null, "API error -> null (identify keeps the model's name)")
  status = 200
  reply = { title: "", description: "", category: "OTHER", clear: false }
  ok((await describeListingPhoto(img, model)) === null, "empty title -> null")
  process.env.AI_IDENTIFY_DESCRIBE = "off"
  lastBody = null
  ok((await describeListingPhoto(img, model)) === null && lastBody === null, "AI_IDENTIFY_DESCRIBE=off -> no call")
  console.log(`${pass} passed, ${fail} failed`)
  server.close(); process.exit(fail ? 1 : 0)
})
