# Attacker vs defender matrix: heuristics and search bots (R3)

Cell = win rate of the **attacker** (row) against the **defender** (column), Wilson 95% interval in brackets, `n` = games of the cell. The attacker side of a scenario is the side named by its first victory condition. Failed games, capped games, games without a result and draws are not wins and stay in the denominators; nothing is left out.

- Line of sight: grid. Scenarios: 14. Rules versions: 12 (one per scenario ruleset; a report refuses any change inside a scenario).
- Games: 2268 in the matrix (2268 played now, 0 carried over and not played again); 28 expected per cell.
- Engine commits: played 078a6ff674d93cf7109f9d547703fc45845ba19d.
- Records: played: `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r3-leaderboard`.

## Win-rate matrix

| attacker \ defender | Pass | Random | Heuristic R1 | H2 2.1 | H2 t0 | greedy2 | mcts2 sims 8 | mcts2 sims 16 | mcts2 sims 32 | vs others (pooled) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Pass** | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% n=224 |
| **Random** | 10.7% (3.7-27.2) n=28 | 3.6% (0.6-17.7) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 1.3% n=224 |
| **Heuristic R1** | 25.0% (12.7-43.4) n=28 | 21.4% (10.2-39.5) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 0.0% (0.0-12.1) n=28 | 5.8% n=224 |
| **H2 2.1** | 78.6% (60.5-89.8) n=28 | 67.9% (49.3-82.1) n=28 | 32.1% (17.9-50.7) n=28 | 28.6% (15.3-47.1) n=28 | 25.0% (12.7-43.4) n=28 | 14.3% (5.7-31.5) n=28 | 21.4% (10.2-39.5) n=28 | 21.4% (10.2-39.5) n=28 | 25.0% (12.7-43.4) n=28 | 35.7% n=224 |
| **H2 t0** | 85.7% (68.5-94.3) n=28 | 60.7% (42.4-76.4) n=28 | 42.9% (26.5-60.9) n=28 | 17.9% (7.9-35.6) n=28 | 17.9% (7.9-35.6) n=28 | 28.6% (15.3-47.1) n=28 | 21.4% (10.2-39.5) n=28 | 25.0% (12.7-43.4) n=28 | 21.4% (10.2-39.5) n=28 | 37.9% n=224 |
| **greedy2** | 82.1% (64.4-92.1) n=28 | 57.1% (39.1-73.5) n=28 | 17.9% (7.9-35.6) n=28 | 14.3% (5.7-31.5) n=28 | 10.7% (3.7-27.2) n=28 | 7.1% (2.0-22.6) n=28 | 10.7% (3.7-27.2) n=28 | 10.7% (3.7-27.2) n=28 | 10.7% (3.7-27.2) n=28 | 26.8% n=224 |
| **mcts2 sims 8** | 89.3% (72.8-96.3) n=28 | 71.4% (52.9-84.7) n=28 | 28.6% (15.3-47.1) n=28 | 28.6% (15.3-47.1) n=28 | 21.4% (10.2-39.5) n=28 | 28.6% (15.3-47.1) n=28 | 35.7% (20.7-54.2) n=28 | 32.1% (17.9-50.7) n=28 | 28.6% (15.3-47.1) n=28 | 41.1% n=224 |
| **mcts2 sims 16** | 89.3% (72.8-96.3) n=28 | 64.3% (45.8-79.3) n=28 | 32.1% (17.9-50.7) n=28 | 35.7% (20.7-54.2) n=28 | 21.4% (10.2-39.5) n=28 | 21.4% (10.2-39.5) n=28 | 32.1% (17.9-50.7) n=28 | 28.6% (15.3-47.1) n=28 | 28.6% (15.3-47.1) n=28 | 40.6% n=224 |
| **mcts2 sims 32** | 92.9% (77.4-98.0) n=28 | 67.9% (49.3-82.1) n=28 | 39.3% (23.6-57.6) n=28 | 35.7% (20.7-54.2) n=28 | 21.4% (10.2-39.5) n=28 | 32.1% (17.9-50.7) n=28 | 32.1% (17.9-50.7) n=28 | 32.1% (17.9-50.7) n=28 | 32.1% (17.9-50.7) n=28 | 44.2% n=224 |

The diagonal is a bot against itself; "vs others" pools the row without the diagonal.

Bots (a name is one bot under every parameter hash listed; the `version` of a bot is not part of its identity):

| name | bot id | paramsHash |
| --- | --- | --- |
| Pass | `pass` | `44136fa3` |
| Random | `random` | `44136fa3` |
| Heuristic R1 | `heuristic` | `94331861` |
| H2 2.1 | `heuristic2` | `a234c819` |
| H2 t0 | `heuristic2-t0` | `4d0dae13` |
| greedy2 | `greedy2` | `56b8b8cb` |
| mcts2 sims 8 | `mcts2` | `b49db101` |
| mcts2 sims 16 | `mcts2` | `ddbffe80` |
| mcts2 sims 32 | `mcts2` | `eff0b5e5` |

## Attacker versus Pass, per scenario

Attacker wins / games (the earlier numbers of the previous matrix in brackets where it has them); "(N missing)" = expected games without a record, in the denominator.

| scenario | Random | Heuristic R1 | H2 2.1 | H2 t0 | greedy2 | mcts2 sims 8 | mcts2 sims 16 | mcts2 sims 32 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sk-s7 | 0/2 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| sk-s8 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| sk-s19 | 0/2 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| sk-s28 | 0/2 | 0/2 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 | 2/2 |
| sk-s29 | 0/2 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| sk-s31 | 1/2 | 0/2 | 0/2 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| sk-s33 | 0/2 | 0/2 | 0/2 | 0/2 | 1/2 | 0/2 | 0/2 | 0/2 |
| lma-6 | 0/2 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| lma-7 | 1/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| lma-8 | 0/2 | 0/2 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 | 2/2 |
| lma-9 | 0/2 | 0/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| lma-10 | 0/2 | 0/2 | 0/2 | 2/2 | 0/2 | 1/2 | 1/2 | 2/2 |
| demo-crossroads | 0/2 | 1/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| demo-armor | 1/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| all | 3/28 | 7/28 | 22/28 | 24/28 | 23/28 | 25/28 | 25/28 | 26/28 |

## Failed and capped games

Failed = a game without a record or with a record that has no result; capped = stopped at the step limit. Both count as non-wins in the denominators.

No failed and no capped game in any cell.

Total: 2268 games, 566 wins, 0 failed, 0 capped (0 draws); all in the denominators.
