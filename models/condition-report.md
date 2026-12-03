# Condition suggestion: report

Generated 2026-12-03 05:44 UTC by `npm run train:condition`.

**How it works:** the photo model compares each photo with descriptions of each condition (New, Like new, Good, Fair, Poor) and with what it learned from Baylo listings and the condition their owners chose. Since 3 Dec 2026 it can also read four close-ups of each photo, where wear is easier to see, and it averages over all of a listing's photos. When it is not confident enough, the Condition field starts at Good and the app asks the person to check it instead of presenting a guess.

**Tested on:** 209 photos from 199 listings (food left out: it has an amount, not a condition), with grouped 5-fold cross-validation, so every score is on listings the model did not learn from. Scores are per listing. The answer key is the condition each owner picked, with 42 corrected by hand after review (`npm run review:condition`, ml/condition-labels.json); 4 listing(s) whose photos do not show the condition were left out.

| | Exact | Within one step |
|---|---:|---:|
| Descriptions only (no training) | 40.7% | 75.9% |
| Best with the whole photo only (50% trained) | 78.9% | 91.5% |
| **Used: photo only, 50% trained** | **78.9%** | **91.5%** |
| Always the most common condition | 66.3% | |

## When the guess is pre-filled

The guess is pre-filled when the model is at least **30%** sure: that is **99.5%** of listings, and those guesses are right **78.8%** of the time. The rest start at Good, and the app asks the person to check.

| Line | Listings pre-filled | Right |
|---:|---:|---:|
| 30% | 198 (99.5%) | 78.8% |
| 35% | 193 (97%) | 79.8% |
| 40% | 187 (94%) | 81.3% |
| 45% | 179 (89.9%) | 82.7% |
| 50% | 160 (80.4%) | 83.1% |
| 55% | 125 (62.8%) | 84.8% |
| 60% | 99 (49.7%) | 84.8% |
| 65% | 67 (33.7%) | 85.1% |
| 70% | 42 (21.1%) | 83.3% |
| 75% | 24 (12.1%) | 83.3% |
| 80% | 12 (6%) | 83.3% |
| 85% | 7 (3.5%) | 100% |
| 90% | 5 (2.5%) | 100% |

## Every reading and mix tried

| Reading | Trained share | Exact (listing) | Within one step | Exact (single photo) |
|---|---:|---:|---:|---:|
| photo only | 0% | 40.7% | 75.9% | 39.2% |
| photo only | 20% | 59.8% | 81.9% | 58.4% |
| photo only | 35% | 75.9% | 87.9% | 76.1% |
| photo only | 50% | 78.9% | 91.5% | 78.9% |
| photo only | 65% | 78.9% | 91.5% | 78.9% |
| photo only | 80% | 77.9% | 91.5% | 78% |
| photo + close-ups | 0% | 40.7% | 75.9% | 39.2% |
| photo + close-ups | 20% | 59.8% | 81.9% | 58.4% |
| photo + close-ups | 35% | 75.9% | 88.9% | 75.6% |
| photo + close-ups | 50% | 78.4% | 91% | 78.5% |
| photo + close-ups | 65% | 77.4% | 90.5% | 77.5% |
| photo + close-ups | 80% | 76.9% | 91.5% | 77% |

## Owners' choice (rows) against the suggestion (columns), used reading

| | New | Like new | Good | Fair | Poor |
|---|---:|---:|---:|---:|---:|
| New (25) | 14 | 1 | 10 | 0 | 0 |
| Like new (30) | 1 | 18 | 10 | 1 | 0 |
| Good (132) | 4 | 6 | 121 | 1 | 0 |
| Fair (10) | 0 | 0 | 6 | 4 | 0 |
| Poor (2) | 0 | 0 | 2 | 0 | 0 |

Condition is harder to see in a photo than category, and owners judge differently. That is why it is a suggestion the person confirms, never a decision.
