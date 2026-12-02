# Condition suggestion: report

Generated 2026-12-02 03:08 UTC by `npm run train:condition`.

**How it works:** when a photo is added, the same photo model that picks the category also compares the photo with descriptions of each condition (New, Like new, Good, Fair, Poor) and with what it learned from Baylo listings and the condition their owners chose. The best guess pre-fills the Condition field; the person can change it.

**Tested on:** 212 photos from 202 listings (food left out: it has an amount, not a condition), with grouped 5-fold cross-validation, so every score is on listings the model did not learn from. The answer key is the condition each owner picked.

| | Exact | Within one step |
|---|---:|---:|
| Descriptions only (no training) | 28.8% | 65.6% |
| **Used: 35% trained + 65% descriptions** | **61.3%** | **82.5%** |
| Always the most common condition | 59% | |

## Every mix tried

| Trained share | Exact | Within one step |
|---:|---:|---:|
| 0% | 28.8% | 65.6% |
| 20% | 52.4% | 76.4% |
| 35% | 61.3% | 82.5% |
| 50% | 60.8% | 82.1% |
| 65% | 60.8% | 82.1% |
| 80% | 60.8% | 81.1% |

## Owners' choice (rows) against the suggestion (columns), used mix

| | New | Like new | Good | Fair | Poor |
|---|---:|---:|---:|---:|---:|
| New (39) | 17 | 3 | 17 | 2 | 0 |
| Like new (37) | 6 | 17 | 13 | 1 | 0 |
| Good (125) | 15 | 11 | 96 | 3 | 0 |
| Fair (11) | 0 | 2 | 9 | 0 | 0 |
| Poor (0) | 0 | 0 | 0 | 0 | 0 |

Condition is harder to see in a photo than category: a phone with a hairline scratch looks the same as one without at phone-photo size, and owners judge differently. That is why it is a suggestion the person confirms, never a decision.
