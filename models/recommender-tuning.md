# Recommender tuning: report

Generated 2026-12-02 03:44 UTC by `npm run tune:recommender`.

**How:** "how new" keeps weight 1. 504 mixes of "owner you know", "popularity" and "your interests" were scored on the earlier 48 moments (mean reciprocal rank), and the best one is reported on the later 16 moments, which the search never saw.

**Chosen weights:** owner you know 0.1, popularity 0, each interest signal 0.002, how new 1.

**Result:** the tuned mix beats newest-first on the held-out moments.

| Held-out moments | Mean reciprocal rank | Top 1 | Top 5 | Top 10 |
|---|---:|---:|---:|---:|
| Tuned (new) | 0.492 | 37.5% | 62.5% | 68.8% |
| Current learned weights | 0.425 | 31.3% | 56.3% | 68.8% |
| Newest first (plain feed) | 0.491 | 37.5% | 62.5% | 68.8% |

Before: current learned 0.425, newest first 0.491.
