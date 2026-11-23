# Attacker x defender matrix

Cell = win rate of the **attacker** (row) against the **defender** (column), Wilson 95% interval in brackets, `n` = games of the cell. The attacker side of a scenario is the side named by its first victory condition. Failed games, capped games, games without a result and draws are not wins and stay in the denominators; nothing is left out.

- Line of sight: grid. Scenarios: 25. Rules versions: 22 (one per scenario ruleset; a report refuses any change inside a scenario).
- Games: 25000 in the matrix (14500 played now, 10500 carried over and not played again); 3560 records of other scenarios ignored; 250 expected per cell.
- Engine commits: played 541194aa8361da4223967aae708d2804c9dfd4d2; carried over 53dda1fc94a8338a93dab73df0c76035d386a2e8; previous matrix 53dda1fc94a8338a93dab73df0c76035d386a2e8.
- Records: played: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/h2f-matrix`; carried over: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/vspass-h2-21`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-h2`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-pass`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-r1`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-random`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-t0`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-v20`; previous matrix: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/vspass-h2-21`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-h2`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-pass`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-r1`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-random`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-t0`, `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/best10-vs-v20`.
- Replay check: 1750 carried-over games were played again, 1625 identical, 125 different.

**Warnings**

- REPLAY MISMATCH: 125 of 1750 carried-over games that were played again differ from the carried records (see "Replay check of carried cells"); the carried cells may not be comparable.
- 2750 carried-over records repeat a game (same scenario, seed, mirror flag and bot names) and were counted once.
- 2750 previous-matrix records repeat a game (same scenario, seed, mirror flag and bot names) and were counted once.

## Win-rate matrix

| attacker \ defender | Random | Pass | R1 | H2 2.0 | H2 2.1 | H2 t0 | H2 gen 10 | H2 d1 | H2 d2 | H2 f1 | vs others (pooled) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Random** | 4.0% (2.2-7.2) n=250 | 7.6% (4.9-11.6) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.4% (0.1-2.2) n=250 | 0.9% n=2250 |
| **Pass** | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0% n=2250 |
| **R1** | 8.0% (5.2-12.0) n=250 † | 12.8% (9.2-17.5) n=250 † | 0.0% (0.0-1.5) n=250 | 0.8% (0.2-2.9) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 † | 0.0% (0.0-1.5) n=250 | 0.4% (0.1-2.2) n=250 | 0.0% (0.0-1.5) n=250 | 2.4% n=2250 |
| **H2 2.0** | 64.8% (58.7-70.5) n=250 † | 81.6% (76.3-85.9) n=250 † | 37.6% (31.8-43.7) n=250 † | 36.4% (30.7-42.5) n=250 | 29.6% (24.3-35.5) n=250 † | 25.6% (20.6-31.4) n=250 † | 28.4% (23.2-34.3) n=250 † | 27.6% (22.4-33.4) n=250 | 29.2% (23.9-35.1) n=250 | 23.2% (18.4-28.8) n=250 | 38.6% n=2250 |
| **H2 2.1** | 64.0% (57.9-69.7) n=250 † | 80.8% (75.5-85.2) n=250 † | 38.0% (32.2-44.2) n=250 † | 33.2% (27.7-39.3) n=250 † | 32.0% (26.5-38.0) n=250 | 22.4% (17.7-28.0) n=250 † | 29.6% (24.3-35.5) n=250 † | 23.2% (18.4-28.8) n=250 | 29.2% (23.9-35.1) n=250 | 22.0% (17.3-27.5) n=250 | 38.0% n=2250 |
| **H2 t0** | 70.8% (64.9-76.1) n=250 † | 87.6% (82.9-91.1) n=250 † | 44.8% (38.8-51.0) n=250 † | 41.6% (35.7-47.8) n=250 † | 32.0% (26.5-38.0) n=250 † | 33.2% (27.7-39.3) n=250 | 29.6% (24.3-35.5) n=250 † | 35.6% (29.9-41.7) n=250 | 37.2% (31.4-43.3) n=250 | 26.8% (21.7-32.6) n=250 | 45.1% n=2250 |
| **H2 gen 10** | 73.2% (67.4-78.3) n=250 † | 88.8% (84.3-92.1) n=250 † | 43.2% (37.2-49.4) n=250 † | 39.2% (33.4-45.4) n=250 † | 35.6% (29.9-41.7) n=250 † | 34.8% (29.2-40.9) n=250 † | 38.8% (33.0-45.0) n=250 | 36.4% (30.7-42.5) n=250 | 31.2% (25.8-37.2) n=250 | 28.0% (22.8-33.9) n=250 | 45.6% n=2250 |
| **H2 d1** | 63.6% (57.5-69.3) n=250 | 79.2% (73.7-83.8) n=250 | 36.0% (30.3-42.1) n=250 | 36.0% (30.3-42.1) n=250 | 28.8% (23.5-34.7) n=250 | 22.0% (17.3-27.5) n=250 | 31.6% (26.2-37.6) n=250 | 23.6% (18.8-29.2) n=250 | 28.8% (23.5-34.7) n=250 | 22.4% (17.7-28.0) n=250 | 38.7% n=2250 |
| **H2 d2** | 62.8% (56.7-68.6) n=250 | 81.6% (76.3-85.9) n=250 | 36.4% (30.7-42.5) n=250 | 36.4% (30.7-42.5) n=250 | 31.2% (25.8-37.2) n=250 | 24.8% (19.9-30.5) n=250 | 31.2% (25.8-37.2) n=250 | 25.6% (20.6-31.4) n=250 | 30.8% (25.4-36.8) n=250 | 24.0% (19.1-29.7) n=250 | 39.3% n=2250 |
| **H2 f1** | 70.8% (64.9-76.1) n=250 | 91.2% (87.0-94.1) n=250 | 41.2% (35.3-47.4) n=250 | 44.4% (38.4-50.6) n=250 | 37.2% (31.4-43.3) n=250 | 31.6% (26.2-37.6) n=250 | 31.6% (26.2-37.6) n=250 | 31.2% (25.8-37.2) n=250 | 33.6% (28.0-39.7) n=250 | 27.2% (22.1-33.0) n=250 | 45.9% n=2250 |

† carried over from the previous matrix (same seeds, identical decisions), not played again; The diagonal is a bot against itself; "vs others" pools the row without the diagonal.

Bots (a name is one bot under every parameter hash listed; the `version` of a bot is not part of its identity):

| name | bot id | paramsHash |
| --- | --- | --- |
| Random | `random` | `44136fa3` |
| Pass | `pass` | `44136fa3` |
| R1 | `heuristic` | `94331861` |
| H2 2.0 | `heuristic2-v20` | `23a8d547`, `ad10148d` |
| H2 2.1 | `heuristic2` | `a234c819`, `f11ce67d` |
| H2 t0 | `heuristic2`, `heuristic2-t0` | `4d0dae13`, `599b09ff` |
| H2 gen 10 | `heuristic2` | `89db9431`, `af08e8e9` |
| H2 d1 | `heuristic2-d1` | `f04e82a3` |
| H2 d2 | `heuristic2-d2` | `90970b30` |
| H2 f1 | `heuristic2-f1` | `5b603e40` |

## Change against the previous matrix

| attacker | defender | previous | now | change (pp) | carried over |
| --- | --- | --- | --- | --- | --- |
| Random | Random | 4.0% (2.2-7.2) n=250 | 4.0% (2.2-7.2) n=250 | 0.0 | no |
| Random | Pass | 7.6% (4.9-11.6) n=250 | 7.6% (4.9-11.6) n=250 | 0.0 | yes |
| Random | R1 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Random | H2 2.0 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Random | H2 2.1 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Random | H2 t0 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Random | H2 gen 10 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Pass | Random | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Pass | Pass | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | no |
| Pass | R1 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Pass | H2 2.0 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Pass | H2 2.1 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Pass | H2 t0 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| Pass | H2 gen 10 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| R1 | Random | 8.0% (5.2-12.0) n=250 | 8.0% (5.2-12.0) n=250 | 0.0 | yes |
| R1 | Pass | 12.8% (9.2-17.5) n=250 | 12.8% (9.2-17.5) n=250 | 0.0 | yes |
| R1 | R1 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | no |
| R1 | H2 2.0 | 0.8% (0.2-2.9) n=250 | 0.8% (0.2-2.9) n=250 | 0.0 | yes |
| R1 | H2 2.1 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| R1 | H2 t0 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| R1 | H2 gen 10 | 0.0% (0.0-1.5) n=250 | 0.0% (0.0-1.5) n=250 | 0.0 | yes |
| H2 2.0 | Random | 64.8% (58.7-70.5) n=250 | 64.8% (58.7-70.5) n=250 | 0.0 | yes |
| H2 2.0 | Pass | 81.6% (76.3-85.9) n=250 | 81.6% (76.3-85.9) n=250 | 0.0 | yes |
| H2 2.0 | R1 | 37.6% (31.8-43.7) n=250 | 37.6% (31.8-43.7) n=250 | 0.0 | yes |
| H2 2.0 | H2 2.0 | 36.4% (30.7-42.5) n=250 | 36.4% (30.7-42.5) n=250 | 0.0 | no |
| H2 2.0 | H2 2.1 | 29.6% (24.3-35.5) n=250 | 29.6% (24.3-35.5) n=250 | 0.0 | yes |
| H2 2.0 | H2 t0 | 25.6% (20.6-31.4) n=250 | 25.6% (20.6-31.4) n=250 | 0.0 | yes |
| H2 2.0 | H2 gen 10 | 28.4% (23.2-34.3) n=250 | 28.4% (23.2-34.3) n=250 | 0.0 | yes |
| H2 2.1 | Random | 64.0% (57.9-69.7) n=250 | 64.0% (57.9-69.7) n=250 | 0.0 | yes |
| H2 2.1 | Pass | 80.8% (75.5-85.2) n=250 | 80.8% (75.5-85.2) n=250 | 0.0 | yes |
| H2 2.1 | R1 | 38.0% (32.2-44.2) n=250 | 38.0% (32.2-44.2) n=250 | 0.0 | yes |
| H2 2.1 | H2 2.0 | 33.2% (27.7-39.3) n=250 | 33.2% (27.7-39.3) n=250 | 0.0 | yes |
| H2 2.1 | H2 2.1 | 32.0% (26.5-38.0) n=250 | 32.0% (26.5-38.0) n=250 | 0.0 | no |
| H2 2.1 | H2 t0 | 22.4% (17.7-28.0) n=250 | 22.4% (17.7-28.0) n=250 | 0.0 | yes |
| H2 2.1 | H2 gen 10 | 29.6% (24.3-35.5) n=250 | 29.6% (24.3-35.5) n=250 | 0.0 | yes |
| H2 t0 | Random | 70.8% (64.9-76.1) n=250 | 70.8% (64.9-76.1) n=250 | 0.0 | yes |
| H2 t0 | Pass | 87.6% (82.9-91.1) n=250 | 87.6% (82.9-91.1) n=250 | 0.0 | yes |
| H2 t0 | R1 | 44.8% (38.8-51.0) n=250 | 44.8% (38.8-51.0) n=250 | 0.0 | yes |
| H2 t0 | H2 2.0 | 41.6% (35.7-47.8) n=250 | 41.6% (35.7-47.8) n=250 | 0.0 | yes |
| H2 t0 | H2 2.1 | 32.0% (26.5-38.0) n=250 | 32.0% (26.5-38.0) n=250 | 0.0 | yes |
| H2 t0 | H2 t0 | 34.0% (28.4-40.1) n=250 | 33.2% (27.7-39.3) n=250 | -0.8 | no |
| H2 t0 | H2 gen 10 | 29.6% (24.3-35.5) n=250 | 29.6% (24.3-35.5) n=250 | 0.0 | yes |
| H2 gen 10 | Random | 73.2% (67.4-78.3) n=250 | 73.2% (67.4-78.3) n=250 | 0.0 | yes |
| H2 gen 10 | Pass | 88.8% (84.3-92.1) n=250 | 88.8% (84.3-92.1) n=250 | 0.0 | yes |
| H2 gen 10 | R1 | 43.2% (37.2-49.4) n=250 | 43.2% (37.2-49.4) n=250 | 0.0 | yes |
| H2 gen 10 | H2 2.0 | 39.2% (33.4-45.4) n=250 | 39.2% (33.4-45.4) n=250 | 0.0 | yes |
| H2 gen 10 | H2 2.1 | 35.6% (29.9-41.7) n=250 | 35.6% (29.9-41.7) n=250 | 0.0 | yes |
| H2 gen 10 | H2 t0 | 34.8% (29.2-40.9) n=250 | 34.8% (29.2-40.9) n=250 | 0.0 | yes |
| H2 gen 10 | H2 gen 10 | 38.8% (33.0-45.0) n=250 | 38.8% (33.0-45.0) n=250 | 0.0 | no |

Cells without a previous value (a bot that was not in the previous matrix), left out of this table: 51.

## Attacker versus Pass, per scenario

Attacker wins / games (the earlier numbers of the previous matrix in brackets where it has them); "(N missing)" = expected games without a record, in the denominator.

| scenario | Random | R1 | H2 2.0 | H2 2.1 | H2 t0 | H2 gen 10 | H2 d1 | H2 d2 | H2 f1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| demo-armor | 9/10 (was 9/10) | 9/10 (was 9/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| demo-crossroads | 0/10 (was 0/10) | 3/10 (was 3/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| demo-gun-line | 0/10 (was 0/10) | 1/10 (was 1/10) | 10/10 (was 10/10) | 9/10 (was 9/10) | 9/10 (was 9/10) | 10/10 (was 10/10) | 9/10 | 9/10 | 10/10 |
| demo-jungle | 0/10 (was 0/10) | 0/10 (was 0/10) | 9/10 (was 9/10) | 9/10 (was 9/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 9/10 | 9/10 | 9/10 |
| demo-pacific | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 8/10 (was 8/10) | 10/10 | 10/10 | 10/10 |
| lma-2 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| lma-4 | 0/10 (was 0/10) | 0/10 (was 0/10) | 3/10 (was 3/10) | 3/10 (was 3/10) | 8/10 (was 8/10) | 9/10 (was 9/10) | 3/10 | 3/10 | 9/10 |
| lma-6 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| lma-7 | 5/10 (was 5/10) | 7/10 (was 7/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| lma-8 | 0/10 (was 0/10) | 0/10 (was 0/10) | 8/10 (was 8/10) | 8/10 (was 8/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 8/10 | 8/10 | 9/10 |
| lma-9 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s7 | 0/10 (was 0/10) | 0/10 (was 0/10) | 9/10 (was 9/10) | 9/10 (was 9/10) | 10/10 (was 10/10) | 9/10 (was 9/10) | 9/10 | 9/10 | 10/10 |
| sk-s8 | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s17 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s18 | 2/10 (was 2/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s19 | 0/10 (was 0/10) | 1/10 (was 1/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s29 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s30 | 0/10 (was 0/10) | 0/10 (was 0/10) | 6/10 (was 6/10) | 6/10 (was 6/10) | 9/10 (was 9/10) | 10/10 (was 10/10) | 5/10 | 8/10 | 2/10 |
| sk-s31 | 3/10 (was 3/10) | 1/10 (was 1/10) | 0/10 (was 0/10) | 0/10 (was 0/10) | 0/10 (was 0/10) | 0/10 (was 0/10) | 0/10 | 0/10 | 10/10 |
| sk-s33 | 0/10 (was 0/10) | 0/10 (was 0/10) | 0/10 (was 0/10) | 0/10 (was 0/10) | 0/10 (was 0/10) | 4/10 (was 4/10) | 0/10 | 0/10 | 7/10 |
| sk-s28 | 0/10 (was 0/10) | 0/10 (was 0/10) | 6/10 (was 6/10) | 8/10 (was 8/10) | 10/10 (was 10/10) | 9/10 (was 9/10) | 5/10 | 8/10 | 6/10 |
| sk-s34 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| sk-s36 | 0/10 (was 0/10) | 0/10 (was 0/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 (was 10/10) | 10/10 | 10/10 | 10/10 |
| lma-10 | 0/10 (was 0/10) | 0/10 (was 0/10) | 4/10 (was 4/10) | 4/10 (was 4/10) | 6/10 (was 6/10) | 7/10 (was 7/10) | 4/10 | 4/10 | 8/10 |
| sk-s35 | 0/10 (was 0/10) | 0/10 (was 0/10) | 9/10 (was 9/10) | 6/10 (was 6/10) | 7/10 (was 7/10) | 6/10 (was 6/10) | 6/10 | 6/10 | 8/10 |
| all | 19/250 (was 19/250) | 32/250 (was 32/250) | 204/250 (was 204/250) | 202/250 (was 202/250) | 219/250 (was 219/250) | 222/250 (was 222/250) | 198/250 | 204/250 | 228/250 |

## Replay check of carried cells

Carried-over records whose game (scenario, seed, mirror flag, bots by name) was also played again for this matrix: the played record counts, the two are compared by winner (side and bot) and number of actions. Games replayed: 1750; identical: 1625; different: 125.

| scenario | seed | mirror | attacker | defender | carried | played |
| --- | --- | --- | --- | --- | --- | --- |
| sk-s36 | arena-3 | yes | H2 t0 | H2 t0 | won by ru (H2 t0), 1190 actions | won by ru (H2 t0), 1305 actions |
| sk-s28 | arena-2 | no | H2 t0 | H2 t0 | won by ru (H2 t0), 1070 actions | won by ru (H2 t0), 1119 actions |
| sk-s28 | arena-0 | yes | H2 t0 | H2 t0 | won by ru (H2 t0), 1178 actions | won by ru (H2 t0), 1177 actions |
| sk-s35 | arena-4 | no | H2 t0 | H2 t0 | won by ru (H2 t0), 716 actions | won by ru (H2 t0), 754 actions |
| lma-10 | arena-3 | yes | H2 t0 | H2 t0 | won by br (H2 t0), 358 actions | won by ge (H2 t0), 387 actions |
| sk-s35 | arena-1 | no | H2 t0 | H2 t0 | won by ru (H2 t0), 839 actions | won by ru (H2 t0), 798 actions |
| sk-s30 | arena-0 | yes | H2 t0 | H2 t0 | won by am (H2 t0), 506 actions | won by ge (H2 t0), 503 actions |
| sk-s34 | arena-0 | no | H2 t0 | H2 t0 | won by am (H2 t0), 1718 actions | won by am (H2 t0), 1518 actions |
| sk-s29 | arena-1 | yes | H2 t0 | H2 t0 | won by am (H2 t0), 427 actions | won by am (H2 t0), 436 actions |
| lma-9 | arena-3 | no | H2 t0 | H2 t0 | won by br (H2 t0), 459 actions | won by br (H2 t0), 446 actions |

(115 more differing games not listed)

## Failed and capped games

Failed = a game without a record or with a record that has no result; capped = stopped at the step limit. Both count as non-wins in the denominators.

No failed and no capped game in any cell.

Total: 25000 games, 7194 wins, 0 failed, 0 capped (0 draws); all in the denominators.

Previous matrix, counted the same way: 12250 games, 0 failed, 0 capped.

## Notes

- **Bots.** `H2 d1`, `H2 d2` are the two unvalidated defender-tuned snapshots of Stage B (`heuristic2-d1`, `heuristic2-d2`); `H2 f1` is `heuristic2-f1` ("Heuristic 2.4 (play fixes)"), the full candidate of `fix-heuristic2-play-defects` that passed validation F1-F5 (`runs/h2-fixes-validation`). Engine pin of every played game: `541194aa8361da4223967aae708d2804c9dfd4d2`.
- **Why the replay check lists differences for `H2 t0`.** The per-seat random stream is seeded from `rngFor(seed, side, bot.id)` (`packages/arena/src/play.ts`), so the bot id is part of the game seed. The old `H2 t0` records were played as a `heuristic2+<spec>` variant (id `heuristic2`); this matrix plays the registered `heuristic2-t0`. Same parameter vector, same hash `4d0dae13`, different id, therefore another random stream: those games are an independent sample of the same bot, not a replay, and the t0-t0 cell moved from 34.0% to 33.2% (within noise). Every other carried bot reproduces game for game: H2 2.1 270/270, gen 10 270/270, H2 2.0 130/130.
- **Identity control (FIX-007 for a non-default vector).** The same t0 vector played as the `heuristic2+<spec>` variant on the validation pin, 270 games (`--scenarios all`: the 27 playable scenarios, 10 games each, including the two that are not rated), matches the old records of the previous pin in 270 of 270 games (winner and number of actions). With the six fix flags at 0 the decisions are unchanged.
- **Reading the intervals.** Cells have n=250 and a Wilson 95% interval of about +-6 points; the pooled rows differ by less than that between `H2 f1` (45.9%), `H2 gen 10` (45.6%) and `H2 t0` (45.1%). The clear effects are `H2 f1` against `H2 2.1` (attacker 37.2% vs 32.0% for `H2 2.1`; the defender column of `H2 f1` is the lowest among the H2 bots, 22-28% for H2 attackers) and the attacker win rate against Pass (91.2%, the others 80.8-88.8%).
