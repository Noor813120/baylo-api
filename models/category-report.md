# Photo category model: accuracy report

Generated 2026-12-10 14:29 UTC by `npm run retrain:category`.

**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (0.5 x classifier + 0.5 x zero-shot prompts). Only Baylo listing photos are ever tested on.

| | Result |
|---|---|
| Listings tested | 219 (231 photos) |
| **Per listing**, right on the first guess | **79.5%** |
| **Per listing**, right category in the top 3 (the app offers these three) | **89.0%** |
| How a listing is read | up to 3 photos, averaged (best of: first photo 79.0%; first photo and its mirror 78.1%; up to 3 photos, averaged 79.5%; up to 3 photos and their mirrors, averaged 78.5%) |
| Per photo, right on the first guess | 80.1% |
| Per photo, right category in the top 3 | 89.6% |
| Labels corrected by a person | none |
| Previous model, first guess | 80.3% |
| Mix used | current prompts, classifier weight 0.5 |
| Outside photos in training | 1977 tried, left out: they did not help |

## With Claude as a backup (AI_IDENTIFY_CATEGORY_FALLBACK=on)

The model answers; when its first guess is under the line, Claude Haiku 5.5 picks the category from the photo instead. Same held-out listings, same call identify makes.

| Claude decides when the model is | Per listing, first guess right | Listings Claude decided |
|---|---:|---:|
| Never (the model alone) | 79.5% | 0 |
| Under 35% | **81.7%** | 19 of 219 (9%) |
| Under 45% (identify's default) | **84.0%** | 37 of 219 (17%) |
| Under 55% | **84.9%** | 52 of 219 (24%) |
| Under 65% | **85.4%** | 71 of 219 (32%) |

## By category (per photo)

| Category | Photos | First guess right | In top 3 |
|---|---:|---:|---:|
| ELECTRONICS | 51 | 96% | 96% |
| OTHER | 29 | 72% | 90% |
| BAGS | 14 | 86% | 100% |
| ACCESSORIES | 13 | 77% | 100% |
| CLOTHING | 13 | 85% | 100% |
| ART | 12 | 50% | 67% |
| FOOD | 11 | 82% | 91% |
| TOOLS | 11 | 64% | 91% |
| BOOKS | 9 | 89% | 89% |
| FURNITURE | 9 | 100% | 100% |
| SPORTS | 8 | 63% | 75% |
| BEAUTY | 7 | 57% | 71% |
| BIKES | 7 | 71% | 71% |
| GAMING | 7 | 100% | 100% |
| MUSIC | 7 | 100% | 100% |
| PLANTS | 7 | 100% | 100% |
| TOYS | 7 | 71% | 86% |
| COLLECTIBLES | 5 | 0% | 20% |
| PETS | 4 | 75% | 75% |

## Most common mix-ups

| Actual -> guessed | Times |
|---|---:|
| OTHER -> ELECTRONICS | 3 |
| OTHER -> ART | 2 |
| TOOLS -> PLANTS | 2 |
| ACCESSORIES -> ELECTRONICS | 2 |
| OTHER -> BOOKS | 2 |
| FOOD -> PETS | 1 |
| BAGS -> CLOTHING | 1 |
| TOYS -> OTHER | 1 |
| TOYS -> COLLECTIBLES | 1 |
| PETS -> BAGS | 1 |

Categories with few photos are the least reliable; every new listing is more training data for the next run.
