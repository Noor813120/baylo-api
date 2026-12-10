# Photo category model: accuracy report

Generated 2026-12-10 13:05 UTC by `npm run retrain:category`.

**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (0.5 x classifier + 0.5 x zero-shot prompts). Only Baylo listing photos are ever tested on.

| | Result |
|---|---|
| Listings tested | 217 (229 photos) |
| **Per listing**, right on the first guess | **79.7%** |
| **Per listing**, right category in the top 3 (the app offers these three) | **89.4%** |
| How a listing is read | up to 3 photos, averaged (best of: first photo 79.3%; first photo and its mirror 78.3%; up to 3 photos, averaged 79.7%; up to 3 photos and their mirrors, averaged 78.8%) |
| Per photo, right on the first guess | 80.3% |
| Per photo, right category in the top 3 | 90.0% |
| Labels corrected by a person | none |
| Previous model, first guess | 78.3% |
| Mix used | both, averaged, classifier weight 0.5 |
| Outside photos in training | none |

## With Claude as a backup (AI_IDENTIFY_CATEGORY_FALLBACK=on)

The model answers; when its first guess is under the line, Claude Haiku 5.5 picks the category from the photo instead. Same held-out listings, same call identify makes.

| Claude decides when the model is | Per listing, first guess right | Listings Claude decided |
|---|---:|---:|
| Never (the model alone) | 79.7% | 0 |
| Under 35% | **80.2%** | 7 of 217 (3%) |
| Under 45% (identify's default) | **80.6%** | 11 of 217 (5%) |
| Under 55% | **80.6%** | 19 of 217 (9%) |
| Under 65% | **80.6%** | 23 of 217 (11%) |

## By category (per photo)

| Category | Photos | First guess right | In top 3 |
|---|---:|---:|---:|
| ELECTRONICS | 50 | 96% | 96% |
| OTHER | 29 | 72% | 90% |
| BAGS | 14 | 86% | 100% |
| ACCESSORIES | 13 | 77% | 100% |
| CLOTHING | 13 | 85% | 100% |
| ART | 12 | 50% | 67% |
| FOOD | 11 | 82% | 91% |
| TOOLS | 11 | 73% | 91% |
| BOOKS | 9 | 89% | 89% |
| FURNITURE | 9 | 100% | 100% |
| SPORTS | 8 | 63% | 75% |
| BEAUTY | 7 | 57% | 71% |
| GAMING | 7 | 100% | 100% |
| MUSIC | 7 | 100% | 100% |
| PLANTS | 7 | 100% | 100% |
| TOYS | 7 | 71% | 86% |
| BIKES | 6 | 83% | 83% |
| COLLECTIBLES | 5 | 0% | 20% |
| PETS | 4 | 50% | 75% |

## Most common mix-ups

| Actual -> guessed | Times |
|---|---:|
| OTHER -> ART | 2 |
| TOOLS -> PLANTS | 2 |
| ACCESSORIES -> ELECTRONICS | 2 |
| OTHER -> ELECTRONICS | 2 |
| OTHER -> BOOKS | 2 |
| FOOD -> PETS | 1 |
| BAGS -> CLOTHING | 1 |
| TOYS -> OTHER | 1 |
| TOYS -> COLLECTIBLES | 1 |
| PETS -> BAGS | 1 |

Categories with few photos are the least reliable; every new listing is more training data for the next run.
