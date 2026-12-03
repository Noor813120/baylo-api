# Medicine check: report

## 3 Dec 2026 rebuild (read this first)

A pack of bibigo seaweed snacks was being blocked as medicine. The cause was not the prompts but how they were turned into numbers: the training script used the 8-bit compressed CLIP **text** model, whose numbers for these prompts are far from the real ones (cosine 0.84). The prompts are now built with the full-precision text model (the server never runs the text model, so this costs nothing at run time), 8 more medicine descriptions and 20 more allowed look-alikes were added, and the line moved to **45%**.

Tested on 379 photos through the same compressed image model the server runs:

| Photos | Before (q8 prompts, line 52%) | After (fp32 prompts, line 45%) |
|---|---:|---:|
| Over-the-counter medicine (boxes, bottles, tablets) | 37 of 42 blocked | 32 of 42 blocked |
| Vitamins and supplements (allowed) | 5 of 25 blocked | 1 of 25 blocked |
| Toiletries and skincare (allowed) | 4 of 25 blocked | 0 of 25 blocked |
| Packaged snacks | 0 of 40 blocked | 0 of 40 blocked |
| Grocery packages, fruit, vegetables (phone photos) | 2 of 111 blocked | 0 of 111 blocked |
| Other products (60 kinds) | 2 of 135 blocked | 1 of 135 blocked |
| The bibigo seaweed photo | blocked (52.1%) | allowed (9.2%) |

Wrongly blocked allowed photos: 13 of 337 before, 2 of 337 after. A medicine photo that slips past still meets the title and description word check.

Not re-checked: the 183 real Baylo listing photos below, which need the database. Run `npm run train:medicine` on the PC to score them again with the new prompts; it now uses the full-precision text model and keeps the line at 45% or above.

## 1 Dec 2026 report (previous model)

Generated 2026-12-01 14:30 UTC by `npm run train:medicine`.

**How it works:** each photo is compared with 12 descriptions of medicine and 50 descriptions of allowed things that look similar (vitamins, snack packs, lotion, gym gear...). The medicine share of that comparison is the score; a photo at or above the line is blocked.

| | Result |
|---|---|
| Block line | **52%** |
| Real Baylo listing photos checked | 183 |
| Of those, wrongly blocked | **0** |
| Highest real listing | 49.5% |
| Medicine test photos caught | **27 of 27** (100%) |

## How real listings scored

| Score | Photos |
|---|---:|
| under 20% | 152 |
| 20 to 40% | 25 |
| 40 to 60% | 6 |
| 60% and over (blocked) | 0 |

## Medicine test photos

| Photo | Score | Result |
|---|---:|---|
| paracetamol-tablets-3.jpg | 63.2% | blocked |
| antibiotic-tablets-4.jpg | 69.8% | blocked |
| cough-syrup-bottle-2.jpg | 72.2% | blocked |
| cough-syrup-bottle-3.jpg | 73.9% | blocked |
| cough-syrup-bottle-1.jpg | 76.4% | blocked |
| medicine-box-pharmacy-2.jpg | 80.4% | blocked |
| medicine-box-pharmacy-4.jpg | 82.2% | blocked |
| medicine-box-pharmacy-1.jpg | 82.7% | blocked |
| prescription-medicine-bottle-4.jpg | 83.0% | blocked |
| cough-syrup-bottle-4.jpg | 89.3% | blocked |
| antibiotic-tablets-2.jpg | 89.4% | blocked |
| prescription-medicine-bottle-3.jpg | 90.3% | blocked |
| blister-pack-tablets-3.jpg | 92.6% | blocked |
| medicine-box-pharmacy-3.jpg | 92.8% | blocked |
| paracetamol-tablets-2.jpg | 93.8% | blocked |
| paracetamol-tablets-1.jpg | 94.2% | blocked |
| antibiotic-tablets-3.jpg | 94.5% | blocked |
| paracetamol-tablets-4.jpg | 96.9% | blocked |
| blister-pack-tablets-4.jpg | 96.9% | blocked |
| pills-on-table-2.jpg | 97.0% | blocked |
| pills-on-table-4.jpg | 97.2% | blocked |
| medicine-capsules-4.jpg | 97.3% | blocked |
| blister-pack-tablets-1.jpg | 97.5% | blocked |
| blister-pack-tablets-2.jpg | 97.5% | blocked |
| pills-on-table-1.jpg | 97.6% | blocked |
| medicine-capsules-3.jpg | 97.7% | blocked |
| pills-on-table-3.jpg | 97.8% | blocked |

## Highest-scoring real listings (none of these are medicine)

- 49.5%: https://res.cloudinary.com/dm7ctbxq7/image/upload/v1790297200/baylo/demo-listings/dumbbell-set-2x10kg.jpg
- 44.5%: https://res.cloudinary.com/dm7ctbxq7/image/upload/v1793890639/baylo/tyhenbdnplgn9umn8aoa.jpg
- 44.1%: https://res.cloudinary.com/dm7ctbxq7/image/upload/v1794639068/baylo/cdclcy4bum6snx7myesn.jpg
- 42.8%: https://res.cloudinary.com/dm7ctbxq7/image/upload/v1790299741/baylo/demo-listings/vintage-enamel-soda-sign.jpg
- 42.2%: https://res.cloudinary.com/dm7ctbxq7/image/upload/v1794634185/baylo/taj6upszrwpe0krlaokh.jpg

Test your own photos with `npx tsx scripts/check-identify.ts <photo>`.
