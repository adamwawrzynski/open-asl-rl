# Learned value: cost of the value (VEX-003)

Milliseconds per call of `evaluateLearned` (the learned value) and of `evaluate` (the hand-weighted value of R3), measured in a separate single-worker pass on positions replayed from the `r4trn` games. Both values are called on the same set of positions, in the same order: each position is timed for `evaluate`, `evaluateLearned`, `valueFeatures` alone and one rollout, and every call is one sample.

## Milliseconds per call

Median and 90th percentile (nearest rank), per scenario and pooled over the five scenarios (all samples together). The rollout is the default preset with one opponent Player Turn, as `mcts2` runs it, including its own final valuation by `evaluate`.

| scenario | evaluate median | evaluate p90 | learned median | learned p90 | features median | features p90 | rollout median | rollout p90 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| sk-s7 | 0.394 | 0.482 | 0.839 | 0.999 | 0.848 | 0.976 | 124.639 | 180.015 |
| sk-s28 | 0.018 | 0.046 | 0.039 | 0.051 | 0.036 | 0.053 | 1397.440 | 2587.071 |
| lma-6 | 0.093 | 0.127 | 0.206 | 0.242 | 0.201 | 0.248 | 284.149 | 364.286 |
| lma-8 | 0.113 | 0.140 | 0.269 | 0.321 | 0.263 | 0.291 | 472.817 | 603.079 |
| demo-crossroads | 0.008 | 0.027 | 0.020 | 0.029 | 0.018 | 0.021 | 67.813 | 168.335 |
| pooled | 0.094 | 0.402 | 0.206 | 0.840 | 0.201 | 0.849 | 285.845 | 1397.440 |

## Ratio and share of a rollout

The ratio learned / evaluate is the median of the learned call divided by the median of the evaluate call. The share of a rollout spent in the value is the median of the value call divided by the median of the rollout: it is a ratio of medians, not a per-rollout share (a rollout calls the value once, at its end, so this is the share of one value call in one rollout). `n/a` when the denominator median is 0.

The timed rollout is valued by `evaluate` (its own final valuation), so the share of `evaluate` is the share in the rollout as timed, and the learned share is not the cost of a rollout valued by the learned value. The last column adjusts for that: learned median / (rollout median - evaluate median + learned median), the share the learned call would have in a rollout whose final valuation is the learned value (`n/a` when that denominator is not positive).

| scenario | ratio learned / evaluate | share in a rollout: evaluate | share in a rollout: learned | share: learned (rollout valued by learned) |
|---|---:|---:|---:|---:|
| sk-s7 | 2.13 | 0.32% | 0.67% | 0.67% |
| sk-s28 | 2.22 | 0.00% | 0.00% | 0.00% |
| lma-6 | 2.21 | 0.03% | 0.07% | 0.07% |
| lma-8 | 2.38 | 0.02% | 0.06% | 0.06% |
| demo-crossroads | 2.45 | 0.01% | 0.03% | 0.03% |
| pooled | 2.19 | 0.03% | 0.07% | 0.07% |

## Positions and calls

Positions per scenario: the first state of a Player Turn of the scenario attacker after the previous Player Turn ended (never a finished position), at most 40 per scenario, spread evenly over the positions of the replayed games in record order. Timed calls per position and kind: 5 (the rollout: 1); 5 untimed warm-up calls per kind at the start of the run.

| scenario | positions | evaluate calls | learned calls | features calls | rollout calls |
|---|---:|---:|---:|---:|---:|
| sk-s7 | 40 | 200 | 200 | 200 | 40 |
| sk-s28 | 40 | 200 | 200 | 200 | 40 |
| lma-6 | 40 | 200 | 200 | 200 | 40 |
| lma-8 | 40 | 200 | 200 | 200 | 40 |
| demo-crossroads | 40 | 200 | 200 | 200 | 40 |
| pooled | 200 | 1000 | 1000 | 1000 | 200 |

## Setup

- command: `arena value-cost-report --samples /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r4-cost/samples.json --report experiments/M1-r4-cost.md --out /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r4-cost/cost.json`
- sampler: `eval/value-cost.eval.ts` of the fork (env `COST_DIR`, `COST_MODEL`, `COST_OUT`, `PER_SCENARIO`, `CALLS`, `WARMUP`), one process, one thread
- model hash: `ed4bce830c9e55c7613a3041144be480d0310ccd75813f1b33b9f54aa59c4c10`
- engine pin: `35a3629bded1a30fdbb9aa8d4762215d2952f5e7`
- source: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r4trn`, 4 record file(s) read (games-0001.jsonl.gz, games-0002.jsonl.gz, games-0003.jsonl.gz, games-0004.jsonl.gz), 200 verified decided games gave the positions; seed prefixes of those games: r4trn
- machine load average before the timed pass: 10.07, 10.39, 9.41 (1, 5, 15 minutes)
- machine load average after the timed pass: 11.39, 10.97, 9.77 (1, 5, 15 minutes)
- the numbers are wall time of one process: a busy machine inflates them, so read them together with the load averages above

## Limits of the measurement

- Each value is called 5 times in a row on the same position, so every call after the first runs on a warm cache: the numbers are optimistic for the values, the same way for both of them.
- Every sample includes one microtask hop of the timing wrapper (each call is awaited between the two clock readings); for the sub-millisecond value calls this is a small constant added to both values.
- Only the rollout of the default preset is timed; `mcts2` alternates the `default` and `allin` presets, whose rollouts can cost differently.
- The rollout is timed once per position, so the rollout p90 rests on about 40 samples per scenario (the positions per scenario above) and about 200 pooled.

