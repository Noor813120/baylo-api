# Photo category model: accuracy report

Generated 2026-12-01 14:21 UTC by `npm run retrain:category`.

**How it was tested:** 5-fold cross-validation grouped by listing. Every listing's photos were guessed by a model that never saw that listing, through the same pipeline /api/ai/identify uses (0.5 x classifier trained on Baylo photos + 0.5 x zero-shot prompts).

| | Result |
|---|---|
| Photos tested | 226 (from 215 listings) |
| Right on the first guess | **78.3%** |
| Right category in the top 3 | **88.9%** |
| Previous model, first guess | 77.9% |
| Mix used | current prompts, classifier weight 0.6 |

## By category

| Category | Photos | First guess right | In top 3 |
|---|---:|---:|---:|
| ELECTRONICS | 49 | 94% | 96% |
| OTHER | 25 | 72% | 84% |
| FOOD | 14 | 79% | 93% |
| BAGS | 13 | 85% | 92% |
| CLOTHING | 13 | 92% | 100% |
| ACCESSORIES | 12 | 92% | 100% |
| ART | 12 | 42% | 67% |
| TOOLS | 11 | 45% | 91% |
| BOOKS | 9 | 89% | 89% |
| FURNITURE | 9 | 100% | 100% |
| SPORTS | 8 | 63% | 63% |
| BEAUTY | 7 | 43% | 86% |
| BIKES | 7 | 71% | 71% |
| GAMING | 7 | 100% | 100% |
| MUSIC | 7 | 100% | 100% |
| PLANTS | 7 | 100% | 100% |
| TOYS | 7 | 71% | 100% |
| COLLECTIBLES | 5 | 0% | 20% |
| PETS | 4 | 50% | 75% |

## Most common mix-ups

| Actual -> guessed | Times |
|---|---:|
| OTHER -> ART | 3 |
| ART -> TOYS | 2 |
| TOOLS -> PLANTS | 2 |
| TOOLS -> ELECTRONICS | 2 |
| ACCESSORIES -> ELECTRONICS | 1 |
| ART -> ACCESSORIES | 1 |
| ART -> SPORTS | 1 |
| COLLECTIBLES -> TOYS | 1 |
| COLLECTIBLES -> TOOLS | 1 |
| OTHER -> TOOLS | 1 |

Categories with few photos are the least reliable; every new listing is more training data for the next run.
