# M1 R4 predictive gate (task 5.2, VEX-002)

Run 2026-11-25 by the experiment runner. Verdict: **pass** (learned AUC 0.8099 vs evaluate 0.6560 on the Player Turn 2 and 4 rows of the second R3 gate; difference 0.1538, 95% cluster-bootstrap interval 0.1101 to 0.1987). The change continues.

Provenance: training data `runs/r4trn` (6720 games, seed prefix r4trn, heuristic/heuristic2, grid, max-steps 3000) -> `runs/r4trn-rows/rows.json` (71478 rows, 0 exclusions, data hash cbbd434e...2573); model `experiments/r4-value-model.json` (lambda 10, hash ed4bce83...4c10, committed 580a21e); test rows `runs/r4-gate/test-rows.json` from `runs/r3-gate2` by `value-extract.eval.ts` at the fork pin 35a3629 (1792 games replayed, 0 excluded). Command: `pnpm arena value-gate --model experiments/r4-value-model.json --rows runs/r4-gate/test-rows.json --out runs/r4-gate`.

Reading note (analyst, not part of the verdict): the pooled gain comes largely from the scenario one-hot and the turn fraction (base rates differ per scenario and turn). Within a scenario the learned value is about as good as `evaluate` (per-scenario table below: better in 9 of 13 scored scenarios, worse in lma-6, sk-s28, sk-s7 and clearly in sk-s31; sk-s7, sk-s28 and lma-8 are at chance for both). Whether this transfers into better search decisions is for the later phases to show.

---


## Verdict

**pass**: pass: learned AUC 0.810 > evaluate 0.656, difference interval 0.110 to 0.199 lies above 0

- model: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r4-value-model.json`, hash `ed4bce830c9e55c7613a3041144be480d0310ccd75813f1b33b9f54aa59c4c10` (trained on 71478 rows of 6720 games, lambda 10, seed prefix r4trn)
- test rows: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r4-gate/test-rows.json`, sha256 `d968b94a7d331603a6d28374f54fa2c1db8b44fa5e54516c17dec859785fb6ca`
- bootstrap: 2000 resamples of the 224 (scenario, baseSeed) clusters of the gate rows, seed 1, 95% percentile interval; 2000 resamples used (a resample with one class has no AUC and is dropped)
- pass iff the learned AUC is higher than the AUC of evaluate AND the lower bound of the interval of the difference is above 0; fewer than 90% usable resamples is insufficient data

## Gate rows

The Player Turn 2 and 4 rows of the second R3 gate (3584 rows, 1792 games, 224 clusters). Both values score the same positions; the positive class is "the scenario attacker wins".

| rows | learned AUC | evaluate AUC | difference | 95% interval of the difference | resamples used |
|---:|---:|---:|---:|---:|---:|
| 3584 | 0.8099 | 0.6560 | 0.1538 | 0.1101 to 0.1987 | 2000 |

## Baseline check

The pooled AUC of evaluate on the gate rows is 0.6560; rounded to 3 decimals it must equal the 0.656 of the second R3 gate: **reproduced**.

## All Player Turns

A reported extra, not part of the verdict.

| rows | learned AUC | evaluate AUC | difference | 95% interval of the difference | resamples used |
|---:|---:|---:|---:|---:|---:|
| 19066 | 0.8737 | 0.7362 | 0.1375 | 0.1085 to 0.1678 | 2000 |

## Per Player Turn

Pooled AUC of both values on all rows of the turn.

| turn | rows | learned AUC | evaluate AUC |
|---:|---:|---:|---:|
| 1 | 1792 | 0.7676 | 0.5732 |
| 2 | 1792 | 0.7799 | 0.6174 |
| 3 | 1792 | 0.8314 | 0.6828 |
| 4 | 1792 | 0.8365 | 0.6948 |
| 5 | 1792 | 0.8774 | 0.7531 |
| 6 | 1792 | 0.8795 | 0.7577 |
| 7 | 1792 | 0.9108 | 0.8072 |
| 8 | 1792 | 0.9192 | 0.8129 |
| 9 | 1408 | 0.9237 | 0.8416 |
| 10 | 1408 | 0.9303 | 0.8502 |
| 11 | 893 | 0.9650 | 0.9236 |
| 12 | 637 | 0.9307 | 0.8795 |
| 13 | 256 | 0.9286 | 0.9227 |
| 14 | 128 | 0.8469 | 0.8525 |

## Per scenario

On the gate rows; n/a when a scenario has rows of one class only.

| scenario | rows | learned AUC | evaluate AUC |
|---|---:|---:|---:|
| demo-armor | 256 | 0.8627 | 0.8495 |
| demo-crossroads | 256 | 0.7161 | 0.6728 |
| lma-10 | 256 | 0.8052 | 0.7797 |
| lma-6 | 256 | 0.6107 | 0.6222 |
| lma-7 | 256 | n/a | n/a |
| lma-8 | 256 | 0.4408 | 0.4161 |
| lma-9 | 256 | 0.5865 | 0.5258 |
| sk-s19 | 256 | 0.9088 | 0.9002 |
| sk-s28 | 256 | 0.4859 | 0.4899 |
| sk-s29 | 256 | 0.7244 | 0.7096 |
| sk-s31 | 256 | 0.8740 | 0.9449 |
| sk-s33 | 256 | 0.8236 | 0.8134 |
| sk-s7 | 256 | 0.4516 | 0.4820 |
| sk-s8 | 256 | 0.5039 | 0.4895 |

## Log-loss

Mean log-loss of the learned probability and of (evaluate + 1) / 2 read as a probability (both clipped to [1e-12, 1 - 1e-12]); lower is better.

| rows | learned | evaluate |
|---|---:|---:|
| gate rows | 0.330578 | 0.847840 |
| all rows | 0.269282 | 0.869506 |

## Calibration

The learned probability on the gate rows in ten bins.

| bin | n | mean predicted | observed attacker win rate |
|---|---:|---:|---:|
| 0.0 to 0.1 | 2236 | 0.0408 | 0.0595 |
| 0.1 to 0.2 | 788 | 0.1350 | 0.1739 |
| 0.2 to 0.3 | 204 | 0.2352 | 0.3137 |
| 0.3 to 0.4 | 124 | 0.3473 | 0.3306 |
| 0.4 to 0.5 | 49 | 0.4504 | 0.5306 |
| 0.5 to 0.6 | 36 | 0.5426 | 0.4722 |
| 0.6 to 0.7 | 27 | 0.6450 | 0.7037 |
| 0.7 to 0.8 | 61 | 0.7331 | 0.7377 |
| 0.8 to 0.9 | 56 | 0.8352 | 0.7679 |
| 0.9 to 1.0 (incl.) | 3 | 0.9302 | 1.0000 |

## Test rows

1792 games, 19066 rows, 224 clusters (3584 gate rows).

| scenario | games | rows | clusters |
|---|---:|---:|---:|
| demo-armor | 128 | 1024 | 16 |
| demo-crossroads | 128 | 1024 | 16 |
| lma-10 | 128 | 1280 | 16 |
| lma-6 | 128 | 1280 | 16 |
| lma-7 | 128 | 1536 | 16 |
| lma-8 | 128 | 1792 | 16 |
| lma-9 | 128 | 1664 | 16 |
| sk-s19 | 128 | 1408 | 16 |
| sk-s28 | 128 | 1530 | 16 |
| sk-s29 | 128 | 1536 | 16 |
| sk-s31 | 128 | 1280 | 16 |
| sk-s33 | 128 | 1024 | 16 |
| sk-s7 | 128 | 1280 | 16 |
| sk-s8 | 128 | 1408 | 16 |
