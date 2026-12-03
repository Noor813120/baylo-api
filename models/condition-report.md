# Condition suggestion: report

Generated 2026-12-03 05:27 UTC by `npm run train:condition`.

**How it works:** the photo model compares each photo with descriptions of each condition (New, Like new, Good, Fair, Poor) and with what it learned from Baylo listings and the condition their owners chose. Since 3 Dec 2026 it can also read four close-ups of each photo, where wear is easier to see, and it averages over all of a listing's photos. When it is not confident enough, the Condition field starts at Good and the app asks the person to check it instead of presenting a guess.

**Tested on:** 213 photos from 203 listings (food left out: it has an amount, not a condition), with grouped 5-fold cross-validation, so every score is on listings the model did not learn from. Scores are per listing. The answer key is the condition each owner picked.

| | Exact | Within one step |
|---|---:|---:|
| Descriptions only (no training) | 37.9% | 73.4% |
| Best with the whole photo only (80% trained) | 60.6% | 83.3% |
| **Used: photo + close-ups, 65% trained** | **62.1%** | **82.8%** |
| Always the most common condition | 58.1% | |

## When the guess is pre-filled

The guess is pre-filled when the model is at least **75%** sure: that is **31.5%** of listings, and those guesses are right **75%** of the time. The rest start at Good, and the app asks the person to check.

| Line | Listings pre-filled | Right |
|---:|---:|---:|
| 30% | 203 (100%) | 62.1% |
| 35% | 203 (100%) | 62.1% |
| 40% | 200 (98.5%) | 62.5% |
| 45% | 187 (92.1%) | 63.1% |
| 50% | 176 (86.7%) | 63.6% |
| 55% | 163 (80.3%) | 67.5% |
| 60% | 151 (74.4%) | 70.2% |
| 65% | 137 (67.5%) | 70.8% |
| 70% | 107 (52.7%) | 72% |
| 75% | 64 (31.5%) | 75% |
| 80% | 30 (14.8%) | 70% |
| 85% | 14 (6.9%) | 92.9% |
| 90% | 7 (3.4%) | 100% |

## Every reading and mix tried

| Reading | Trained share | Exact (listing) | Within one step | Exact (single photo) |
|---|---:|---:|---:|---:|
| photo only | 0% | 37.9% | 73.4% | 36.6% |
| photo only | 20% | 49.3% | 75.9% | 47.9% |
| photo only | 35% | 59.1% | 81.3% | 59.2% |
| photo only | 50% | 59.1% | 83.7% | 60.1% |
| photo only | 65% | 59.6% | 83.3% | 60.6% |
| photo only | 80% | 60.6% | 83.3% | 61% |
| photo + close-ups | 0% | 37.9% | 73.4% | 36.6% |
| photo + close-ups | 20% | 46.3% | 74.4% | 45.5% |
| photo + close-ups | 35% | 58.6% | 80.3% | 58.7% |
| photo + close-ups | 50% | 62.1% | 82.3% | 62% |
| photo + close-ups | 65% | 62.1% | 82.8% | 61.5% |
| photo + close-ups | 80% | 61.6% | 82.3% | 61% |

## Owners' choice (rows) against the suggestion (columns), used reading

| | New | Like new | Good | Fair | Poor |
|---|---:|---:|---:|---:|---:|
| New (39) | 13 | 4 | 22 | 0 | 0 |
| Like new (35) | 2 | 16 | 16 | 1 | 0 |
| Good (118) | 9 | 9 | 97 | 3 | 0 |
| Fair (11) | 1 | 2 | 8 | 0 | 0 |
| Poor (0) | 0 | 0 | 0 | 0 | 0 |

Condition is harder to see in a photo than category, and owners judge differently. That is why it is a suggestion the person confirms, never a decision.
