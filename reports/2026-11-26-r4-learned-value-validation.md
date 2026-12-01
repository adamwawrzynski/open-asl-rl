# Learned state value: acceptance (VEX-005, VEX-006)

**no accepted improvement**

No accepted improvement: the candidate is not accepted; the numbers are in the tables below. Nothing is registered and the registry is unchanged.

Delivery (VEX-006): not eligible. not accepted.

Date: 2026-11-26. Engine at fork `35a3629bded1a30fdbb9aa8d4762215d2952f5e7` (the pin of `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r3-config-at-r4-pin.json` and of `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r4-value.json`: `35a3629bded1a30fdbb9aa8d4762215d2952f5e7`); RL repository at `f69a21e5a60366188b7a9d69274b6c9277f6938d` with a local diff (`92dedde03230a45292d61be3c93560dcc23f481d2d868face079fbfb36b27444`, stored as `diffs/92dedde03230a45292d61be3c93560dcc23f481d2d868face079fbfb36b27444.patch` next to the games).
Command: `pnpm arena validate --mode value --phase accept --out /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r4-accept --config experiments/r4-value.json --r3-config experiments/r3-config-at-r4-pin.json --workers 7`. Raw data: `validation.json`, `games-*.jsonl.gz`, `run.json` in the output directory.
Model: `experiments/r4-value-model.json`, model hash `ed4bce830c9e55c7613a3041144be480d0310ccd75813f1b33b9f54aa59c4c10`. Primary budget P = 16 simulations (from `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r3-config-at-r4-pin.json`).

Candidate: `mcts2+eyJvcHBvbmVudFR1cm5zIjowLCJzaW1zIjo0LCJ2YWx1ZSI6Ii9Vc2Vycy9hZGFtLndhd3J6eW5za2kvUHJ5d2F0bmUvb3Blbi1hc2wtYWktZW5naW5lL29wZW4tYXNsLXJsLy5zdXBlcnBvd2Vycy93dC9yNC12YWx1ZS9leHBlcmltZW50cy9yNC12YWx1ZS1tb2RlbC5qc29uIn0`. 1400 unique games, 0 failed, 0 capped, 0 swallowed errors. Search statistics of its games (1400 with statistics): 8262 searches, 33048 rollouts, 17039.7 s in search, 0 fallback decisions, 0 swallowed errors, 0 truncated rollouts.

## The six checks

| Check | Value | Interval (paired cluster 95%) | Threshold | Verdict | Reason |
| --- | --- | --- | --- | --- | --- |
| VC1 strength: candidate - A0, attacker vs the default H2 defender | -0.0195 | [-0.0503, 0.0114] | lower bound above -0.03 | FAIL | candidate - A0, attacker vs the default H2 defender: the lower bound -0.0503 of the paired cluster 95% interval [-0.0503, 0.0114] (difference -0.0195) is not above -0.03 |
| VC2 cost: median core-seconds, candidate over A0 | 0.2492 | n/a | at most 0.5 of A0's | PASS | median core-seconds 13.3490 against A0's 53.5681: 0.2492 of A0's, at most 0.5 |
| VC3 pass: candidate - default H2 attacker, attacker vs pass | +0.1276 | [0.0816, 0.1735] | lower bound above -0.02 | PASS | candidate - default H2 attacker, attacker vs pass: difference 0.1276, lower bound 0.0816 above -0.02 |
| VC4 canaries: first 20 games of PASS | no canary regresses | n/a | at most 2 wins fewer than the default in each of 8 canary scenarios | PASS | 8 canary scenarios, none with more than 2 wins fewer than the default in its first 20 games |
| VC5 defender: candidate - default H2 defender, defender vs the default H2 attacker | -0.0077 | [-0.0255, 0.0128] | lower bound above -0.03 | PASS | candidate - default H2 defender, defender vs the default H2 attacker: difference -0.0077, lower bound -0.0255 above -0.03 |
| VC6 integrity: all games of all arms | 0 failed, 0 capped, 0 swallowed | n/a | zero failed, capped or swallowed | PASS | 3416 games over all arms: no failed, crashed, timed-out or capped game, no swallowed error |

Completeness: every game of every arm ended with a record, and no game of a comparator arm hit the step cap.

Verdict precedence: (1) a capped game of the candidate is "rejected"; (2) otherwise a failed, crashed or timed-out game of any arm, or a capped game of a comparator arm (A0, the default H2), is "insufficient data (rerun the same --out)" even when a check failed; (3) otherwise a swallowed error or a failed check is "rejected"; (4) all six checks passing is "accepted".

## Gain over plain Heuristic 2 (VEX-006)

Gain over the default H2 attacker (the same SV1 games, attacker vs the default H2 defender): candidate win rate 0.2581, default H2 attacker 0.2256, gain +0.0325, paired cluster 95% interval [-0.0114, 0.0731] (616 games in 308 clusters). Delivery needs a verdict "accepted" and a gain of at least 0.05 with the interval above 0: not accepted.

## Win rate and core-seconds per game

Win rate (wins over the games of the arm; a failed or capped game is a non-win that stays in the denominator) with the core-seconds per game of every arm: median and p90 (nearest rank, over the games that have a record), and the total of the arm. Core-seconds are the record's wall time in its worker thread.

| Group | Arm | Games | Wins | Win rate | Median core-s | p90 core-s | Total core-s | Failed | Capped | Swallowed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SV1 | candidate sims 4, opponentTurns 0 | 616 | 159 | 0.2581 | 13.3 | 47.9 | 12810 | 0 | 0 | 0 |
| SV1 | A0: mcts2 at 16 simulations (R3, hand-weighted evaluation) | 616 | 171 | 0.2776 | 53.6 | 293.3 | 62537 | 0 | 0 | 0 |
| SV1 | the default Heuristic 2 | 616 | 139 | 0.2256 | 4.2 | 20.4 | 5279 | 0 | 0 | 0 |
| PASS | candidate sims 4, opponentTurns 0 | 392 | 361 | 0.9209 | 11.0 | 42.1 | 6539 | 0 | 0 | 0 |
| PASS | the default Heuristic 2 | 392 | 311 | 0.7934 | 2.2 | 12.0 | 2025 | 0 | 0 | 0 |
| DEF | candidate sims 4, opponentTurns 0 | 392 | 302 | 0.7704 | 8.5 | 28.8 | 4617 | 0 | 0 | 0 |
| DEF | the default Heuristic 2 | 392 | 305 | 0.7781 | 4.2 | 20.8 | 3371 | 0 | 0 | 0 |

Core-seconds per group, all arms: SV1 80625, PASS 8564, DEF 7989.

**SV1 per scenario** (attacker vs the default H2 defender, wins on the same games):

| Scenario | Games | Candidate wins | A0 wins | Default H2 wins | Candidate - A0 |
| --- | --- | --- | --- | --- | --- |
| sk-s7 | 44 | 10 | 8 | 8 | +2 |
| sk-s8 | 44 | 15 | 19 | 10 | -4 |
| sk-s19 | 44 | 22 | 22 | 19 | +0 |
| sk-s28 | 44 | 7 | 11 | 1 | -4 |
| sk-s29 | 44 | 18 | 14 | 19 | +4 |
| sk-s31 | 44 | 7 | 6 | 0 | +1 |
| sk-s33 | 44 | 21 | 24 | 16 | -3 |
| lma-6 | 44 | 23 | 25 | 22 | -2 |
| lma-7 | 44 | 1 | 1 | 2 | +0 |
| lma-8 | 44 | 3 | 3 | 0 | +0 |
| lma-9 | 44 | 2 | 2 | 6 | +0 |
| lma-10 | 44 | 5 | 7 | 9 | -2 |
| demo-crossroads | 44 | 16 | 21 | 19 | -5 |
| demo-armor | 44 | 9 | 8 | 8 | +1 |

Canary scenarios among the 14: demo-armor, lma-6, lma-7, lma-8, lma-9, sk-s19, sk-s29, sk-s8. Derived from the pre-registered survey canaries (open-asl/experiments/M1-r2b-survey.md, section 4: the default attacker won 10 of 10 plain-seed games against pass) that are among the 14 SEARCH_SCENARIOS.

**VC4 canaries** (attacker vs pass, wins on the first 20 games of each scenario: the same games for the candidate and the default H2 attacker):

| Scenario | Games | Candidate wins | Default H2 wins | Fewer wins | Verdict |
| --- | --- | --- | --- | --- | --- |
| demo-armor | 20 | 20 | 20 | 0 | PASS |
| lma-6 | 20 | 20 | 20 | 0 | PASS |
| lma-7 | 20 | 20 | 20 | 0 | PASS |
| lma-8 | 20 | 18 | 18 | 0 | PASS |
| lma-9 | 20 | 20 | 20 | 0 | PASS |
| sk-s19 | 20 | 20 | 20 | 0 | PASS |
| sk-s29 | 20 | 20 | 20 | 0 | PASS |
| sk-s8 | 20 | 20 | 20 | 0 | PASS |

Failed games: 0; capped games: 0; swallowed errors: 0.

Swallowed errors over all games of all arms: 0 (searchStats of the search seats: 0; engine diagnostics: dispatchErrors 0, outcomeThrows 0, read from `diagnostics.jsonl`).

## Protocol

Seeds `r4acc-0`, `r4acc-1`, ... (the accept phase's prefix; disjoint from the prefixes of every earlier phase), each seed played plain and mirrored in the `grid` line-of-sight mode; every arm of a group plays the same games, so every comparison is paired by (scenario, seed, mirror). Step cap 3000, per-game watchdog 1800000 ms (a slow game is never censored: a limit of 300000 ms or less is refused), 7 workers, records `actions`. The comparators are played afresh at this pin.

| Group | Games per arm | Seeds per scenario |
| --- | --- | --- |
| SV1: attacker vs the default H2 defender (VC1, VC2, the gain over plain H2) | 616 | 22 |
| PASS: attacker vs pass (VC3, VC4) | 392 | 14 |
| DEF: defender vs the default H2 attacker (VC5) | 392 | 14 |

Games: 3024 unique games in all (the default H2's DEF games are SV1 games of the same seeds, played once). Estimated core-seconds of the calibrated arms from the R3 p90: 176621 (1 arm(s) not calibrated and not in it).

Load average (1, 5, 15 minutes) before the play: 3.98, 4.83, 9.95; after: 20.49, 21.66, 22.13. Core-seconds are the record's wall time in its worker thread, so they depend on the load of the machine.

Confidence intervals: the paired bootstrap is over (scenario, seed) clusters (the plain and the mirrored game of a seed in a scenario are one cluster; both arms of a comparison are resampled with the same cluster draw), seeded, 95% percentile intervals, 2000 resamples.

