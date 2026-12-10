# Photo category model: accuracy report

Generated 2026-12-10 14:54 UTC by `npm run retrain:category`.

**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (0.4 x classifier + 0.6 x zero-shot prompts). Only Baylo listing photos are ever tested on.

| | Result |
|---|---|
| Listings tested | 216 (228 photos) |
| **Per listing**, right on the first guess | **80.1%** |
| **Per listing**, right category in the top 3 (the app offers these three) | **88.9%** |
| How a listing is read | up to 3 photos, averaged (best of: first photo 79.6%; first photo and its mirror 78.2%; up to 3 photos, averaged 80.1%; up to 3 photos and their mirrors, averaged 78.7%) |
| Per photo, right on the first guess | 80.3% |
| Per photo, right category in the top 3 | 89.5% |
| Listings left out (photo shows no item) | 3 (marked SKIP in ml-data/label-review.csv) |
| Labels corrected by a person | 11 listings (ml-data/label-review.csv: Claude flagged a disagreement, a person typed the right category) |
| Previous model, first guess | 80.1% |
| Mix used | current prompts, classifier weight 0.4 |
| Outside photos in training | none |

## With Claude as a backup (AI_IDENTIFY_CATEGORY_FALLBACK=on)

The model answers; when its first guess is under the line, Claude Haiku 5.5 picks the category from the photo instead. Same held-out listings, same call identify makes.

| Claude decides when the model is | Per listing, first guess right | Listings Claude decided |
|---|---:|---:|
| Never (the model alone) | 80.1% | 0 |
| Under 35% | **82.9%** | 20 of 216 (9%) |
| Under 45% (identify's default) | **84.3%** | 41 of 216 (19%) |
| Under 55% | **85.6%** | 53 of 216 (25%) |
| Under 65% | **87.0%** | 76 of 216 (35%) |
| Under 75% | **87.5%** | 95 of 216 (44%) |
| Under 85% | **87.5%** | 121 of 216 (56%) |
| Always (when Claude is sure) | **87.5%** | 173 of 216 (80%) |

## By category (per photo)

| Category | Photos | First guess right | In top 3 |
|---|---:|---:|---:|
| ELECTRONICS | 55 | 91% | 95% |
| OTHER | 23 | 65% | 83% |
| ACCESSORIES | 14 | 86% | 100% |
| BAGS | 14 | 86% | 100% |
| ART | 13 | 62% | 69% |
| CLOTHING | 13 | 85% | 100% |
| FOOD | 11 | 82% | 91% |
| TOOLS | 11 | 64% | 73% |
| FURNITURE | 9 | 78% | 100% |
| BOOKS | 8 | 100% | 100% |
| GAMING | 8 | 100% | 100% |
| MUSIC | 8 | 100% | 100% |
| SPORTS | 8 | 63% | 75% |
| BIKES | 7 | 71% | 71% |
| PLANTS | 7 | 100% | 100% |
| TOYS | 6 | 67% | 100% |
| BEAUTY | 5 | 80% | 80% |
| COLLECTIBLES | 4 | 0% | 25% |
| PETS | 4 | 75% | 75% |

## Most common mix-ups

| Actual -> guessed | Times |
|---|---:|
| OTHER -> ELECTRONICS | 4 |
| ELECTRONICS -> OTHER | 4 |
| TOOLS -> PLANTS | 2 |
| OTHER -> ART | 2 |
| ART -> COLLECTIBLES | 2 |
| FURNITURE -> BOOKS | 2 |
| BEAUTY -> OTHER | 1 |
| BIKES -> ACCESSORIES | 1 |
| OTHER -> BOOKS | 1 |
| SPORTS -> CLOTHING | 1 |

Categories with few photos are the least reliable; every new listing is more training data for the next run.
