# Photo category model: accuracy report

Generated 2026-12-10 22:03 UTC by `npm run retrain:category`.

**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (0.4 x classifier + 0.6 x zero-shot prompts). Only Baylo listing photos are ever tested on.

| | Result |
|---|---|
| Listings tested | 215 (227 photos) |
| **Per listing**, right on the first guess | **80.9%** |
| **Per listing**, right category in the top 3 (the app offers these three) | **89.3%** |
| How a listing is read | up to 3 photos, averaged (best of: first photo 80.5%; first photo and its mirror 77.7%; up to 3 photos, averaged 80.9%; up to 3 photos and their mirrors, averaged 78.1%) |
| Per photo, right on the first guess | 81.1% |
| Per photo, right category in the top 3 | 89.9% |
| Listings left out (photo shows no item) | 4 (marked SKIP in ml-data/label-review.csv) |
| Labels corrected by a person | 11 listings (ml-data/label-review.csv: Claude flagged a disagreement, a person typed the right category) |
| Previous model, first guess | 81.1% |
| Mix used | current prompts, classifier weight 0.4 |
| Outside photos in training | none |

## With Claude as a backup (AI_IDENTIFY_CATEGORY_FALLBACK=on)

The model answers; when its first guess is under the line, Claude Haiku 5.5 picks the category from the photo instead. Same held-out listings, same call identify makes.

| Claude decides when the model is | Per listing, first guess right | Listings Claude decided |
|---|---:|---:|
| Never (the model alone) | 80.9% | 0 |
| Under 35% | **85.6%** | 19 of 215 (9%) |
| Under 45% | **89.3%** | 44 of 215 (20%) |
| Under 55% | **88.8%** | 55 of 215 (26%) |
| Under 65% (identify's default) | **90.2%** | 79 of 215 (37%) |
| Under 75% | **90.7%** | 94 of 215 (44%) |
| Under 85% | **91.2%** | 128 of 215 (60%) |
| Always (when Claude is sure) | **91.6%** | 180 of 215 (84%) |

## By category (per photo)

| Category | Photos | First guess right | In top 3 |
|---|---:|---:|---:|
| ELECTRONICS | 55 | 89% | 95% |
| OTHER | 22 | 73% | 86% |
| ACCESSORIES | 14 | 86% | 100% |
| BAGS | 14 | 93% | 100% |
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
| ELECTRONICS -> OTHER | 5 |
| OTHER -> ELECTRONICS | 4 |
| ART -> COLLECTIBLES | 2 |
| FURNITURE -> BOOKS | 2 |
| TOOLS -> PLANTS | 2 |
| ACCESSORIES -> ELECTRONICS | 1 |
| COLLECTIBLES -> TOYS | 1 |
| COLLECTIBLES -> TOOLS | 1 |
| CLOTHING -> BAGS | 1 |
| ART -> SPORTS | 1 |

Categories with few photos are the least reliable; every new listing is more training data for the next run.
