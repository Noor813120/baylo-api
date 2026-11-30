// Story placement in the caption column (30 Nov 2026). Pure functions, no
// database: `npx tsx scripts/verify-story-placement.ts`.
//
// The schema is frozen (AGENTS.md), so the sticker and caption placement is
// stored as a tag after U+2063 inside `Story.caption`. This checks that the
// tag round-trips, never shows in a decoded caption, never pushes the column
// past 200, and that old rows (no tag) read exactly as before.
import {
  STORY_CAPTION_MAX,
  STORY_CAPTION_WITH_LAYOUT_MAX,
  decodeStoryCaption,
  encodeStoryCaption,
} from "../src/lib/stories"

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${JSON.stringify(detail)}`}`)
  if (!ok) failed++
}

const layout = { sticker: { x: 0.062, y: 0.36, scale: 1 }, caption: { x: 0.051, y: 0.56, scale: 1.2 } }

// 1. Round trip.
{
  const stored = encodeStoryCaption("Fresh bread, today only", layout)
  const back = decodeStoryCaption(stored)
  check("words come back without the tag", back.caption === "Fresh bread, today only", back)
  check("sticker placement round-trips", JSON.stringify(back.layout?.sticker) === JSON.stringify(layout.sticker), back.layout)
  check("caption placement round-trips", JSON.stringify(back.layout?.caption) === JSON.stringify(layout.caption), back.layout)
}

// 2. No words, placement only.
{
  const back = decodeStoryCaption(encodeStoryCaption("", { sticker: layout.sticker }))
  check("empty caption decodes to null", back.caption === null, back)
  check("sticker-only layout survives", back.layout?.sticker?.x === 0.062 && !back.layout?.caption, back)
}

// 3. Old rows and no layout read exactly as before.
check("old caption untouched", decodeStoryCaption("hello").caption === "hello")
check("old caption has no layout", decodeStoryCaption("hello").layout === null)
check("null stays null", decodeStoryCaption(null).caption === null)
check("no layout stores the words alone", encodeStoryCaption("hi", null) === "hi")
check("nothing at all stores null", encodeStoryCaption("  ", null) === null)

// 4. Never past the column, at the widest values.
{
  const wide = { sticker: { x: -0.5, y: 1, scale: 2.4 }, caption: { x: -0.5, y: 1, scale: 2.4 } }
  const fits = "a".repeat(STORY_CAPTION_WITH_LAYOUT_MAX)
  const stored = encodeStoryCaption(fits, wide)!
  check("max caption + widest tag fits 200", stored.length <= STORY_CAPTION_MAX, stored.length)
  check("max caption keeps its placement", decodeStoryCaption(stored).layout !== null)
  const long = "b".repeat(STORY_CAPTION_MAX)
  const storedLong = encodeStoryCaption(long, wide)!
  check("a 200-char caption is kept whole", decodeStoryCaption(storedLong).caption === long)
  check("…and drops the placement instead", decodeStoryCaption(storedLong).layout === null)
}

// 5. Out-of-range input is clamped, junk tags ignored.
{
  const back = decodeStoryCaption(encodeStoryCaption("x", { sticker: { x: 9, y: -3, scale: 40 } }))
  check("clamped into range", back.layout?.sticker?.x === 1 && back.layout?.sticker?.y === 0 && back.layout?.sticker?.scale === 2.4, back)
  const junk = decodeStoryCaption("words⁣s:abc;c:1,2")
  check("junk tag: words kept", junk.caption === "words", junk)
  check("junk tag: no layout", junk.layout === null, junk)
}

if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log("\nall passed")
