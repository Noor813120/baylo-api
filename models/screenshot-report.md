# Screenshots of other listings: report

Generated 2026-12-03 06:39 UTC by `npm run train:screenshots`.

**What it tests:** 60 Baylo listing photos, each drawn into four Baylo-style screenshots (the whole phone screen; the same with a landscape photo fitted in a square; cut to the photo with the title and some app left on; just the photo, smaller and recompressed). A screenshot counts as caught when it reaches the "% similar" warning (80% confidence, cosine 0.775) or the block (95%, cosine 0.867) against its own listing. False flags: each screenshot against every other listing, and 150 ordinary listing photos against every other listing (photos of the same picture, such as shared stock photos, are left out of both).

**Result:** crops are **on, with a penalty of 0.12**.

## Caught (warned / blocked)

| | full screenshot | letterboxed | cropped | tight crop | False flags: screenshots | False flags: ordinary photos (warn / block) |
|---|---:|---:|---:|---:|---:|---:|
| Whole image only (before) | 83.3% / 45% | 76.7% / 35% | 100% / 100% | 100% / 100% | 12 | 6 / 6 |
| Crops, penalty 0 | 100% / 98.3% | 100% / 98.3% | 100% / 100% | 100% / 100% | 129 | 12 / 6 |
| Crops, penalty 0.02 | 100% / 93.3% | 100% / 95% | 100% / 100% | 100% / 100% | 129 | 11 / 6 |
| Crops, penalty 0.04 | 100% / 86.7% | 100% / 86.7% | 100% / 100% | 100% / 100% | 15 | 10 / 6 |
| Crops, penalty 0.06 | 98.3% / 78.3% | 98.3% / 78.3% | 100% / 100% | 100% / 100% | 15 | 7 / 6 |
| Crops, penalty 0.08 | 98.3% / 61.7% | 98.3% / 45% | 100% / 100% | 100% / 100% | 13 | 6 / 6 |
| Crops, penalty 0.1 | 96.7% / 50% | 98.3% / 36.7% | 100% / 100% | 100% / 100% | 13 | 6 / 6 |
| Crops, penalty 0.12 **(used)** | 93.3% / 45% | 96.7% / 35% | 100% / 100% | 100% / 100% | 12 | 6 / 6 |
| Crops, penalty 0.15 | 88.3% / 45% | 88.3% / 35% | 100% / 100% | 100% / 100% | 12 | 6 / 6 |
| Crops, penalty 0.2 | 83.3% / 45% | 76.7% / 35% | 100% / 100% | 100% / 100% | 12 | 6 / 6 |

The penalty used is the smallest one with no more false flags than before, of either kind. Crops are turned on only if they also catch at least 10% more full screenshots.

These are drawn screenshots, close to Baylo's listing page but not pixel-for-pixel. A real screenshot can be checked with the posting flow itself.
