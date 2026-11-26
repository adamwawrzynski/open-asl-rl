# Learned state value: configuration choice (VEX-004)

**chosen: sims 4, opponentTurns 0 (win rate 0.2857, median 3.7022087500002234 core-seconds)**

Chosen configuration: sims 4, opponentTurns 0 (win rate 0.2857, median 3.7022087500002234 core-seconds per game), spec `mcts2+eyJvcHBvbmVudFR1cm5zIjowLCJzaW1zIjo0LCJ2YWx1ZSI6Ii9Vc2Vycy9hZGFtLndhd3J6eW5za2kvUHJ5d2F0bmUvb3Blbi1hc2wtYWktZW5naW5lL29wZW4tYXNsLXJsLy5zdXBlcnBvd2Vycy93dC9yNC12YWx1ZS9leHBlcmltZW50cy9yNC12YWx1ZS1tb2RlbC5qc29uIn0`. It is written into `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r4-value.json` as `chosen` after this report, before any acceptance game is played.

Date: 2026-11-25. Engine at fork `35a3629bded1a30fdbb9aa8d4762215d2952f5e7` (the pin of `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r3-config-at-r4-pin.json` and of `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r4-value.json`: `35a3629bded1a30fdbb9aa8d4762215d2952f5e7`); RL repository at `93009a687baab169eda24268e9c2557d7b57021a` with a local diff (`92dedde03230a45292d61be3c93560dcc23f481d2d868face079fbfb36b27444`, stored as `diffs/92dedde03230a45292d61be3c93560dcc23f481d2d868face079fbfb36b27444.patch` next to the games).
Command: `pnpm arena validate --mode value --phase select --out /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/r4-select --config experiments/r4-value.json --r3-config experiments/r3-config-at-r4-pin.json --workers 7`. Raw data: `validation.json`, `games-*.jsonl.gz`, `run.json` in the output directory.
Model: `experiments/r4-value-model.json`, model hash `ed4bce830c9e55c7613a3041144be480d0310ccd75813f1b33b9f54aa59c4c10`. Primary budget P = 16 simulations (from `/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl-rl/.superpowers/wt/r4-value/experiments/r3-config-at-r4-pin.json`).

## The rule

The grid was fixed before the first game: `sims` in {P, P/2, P/4} (P = 16; values below 4 are dropped) crossed with `opponentTurns` in {1, 0}. A0 is R3's `mcts2` (hand-weighted evaluation) at P. Every arm plays the attacker seat against the default H2 defender on the 14 `SEARCH_SCENARIOS`. A candidate qualifies when its win rate is not below A0's by more than 0.03 (exactly that much below qualifies) and it has no failed and no capped game; among the qualifiers the lowest median core-seconds per game wins, ties to the smaller `sims`, then to `opponentTurns` 0. A0 with a failed or capped game is insufficient data; no qualifier is "no configuration chosen".

## Arms

Win rate with the Wilson 95% interval of the proportion (a failed or capped game is a non-win that stays in the denominator), median and p90 core-seconds per game (nearest rank, over the games that have a record), whether the arm qualifies and why.

| Arm | Games | Win rate | Wilson 95% | Median core-s | p90 core-s | Failed | Capped | Qualifies | Why |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A0 | 224 | 0.3125 | [0.2554, 0.3759] | 17.6 | 148.5 | 0 | 0 | comparator | the comparator |
| sims 16, opponentTurns 1 | 224 | 0.2857 | [0.2306, 0.3481] | 16.5 | 108.5 | 0 | 0 | yes | qualifies: win rate 0.2857 against A0's 0.3125, median 16.460551500000058 core-seconds |
| sims 16, opponentTurns 0 | 224 | 0.2991 | [0.2429, 0.3620] | 11.6 | 86.1 | 0 | 0 | yes | qualifies: win rate 0.2991 against A0's 0.3125, median 11.603014790999703 core-seconds |
| sims 8, opponentTurns 1 | 224 | 0.3214 | [0.2637, 0.3852] | 9.0 | 67.7 | 0 | 0 | yes | qualifies: win rate 0.3214 against A0's 0.3125, median 8.962631708000787 core-seconds |
| sims 8, opponentTurns 0 | 224 | 0.2991 | [0.2429, 0.3620] | 6.5 | 46.3 | 0 | 0 | yes | qualifies: win rate 0.2991 against A0's 0.3125, median 6.475256167000159 core-seconds |
| sims 4, opponentTurns 1 | 224 | 0.3125 | [0.2554, 0.3759] | 4.9 | 37.3 | 0 | 0 | yes | qualifies: win rate 0.3125 against A0's 0.3125, median 4.87140258400049 core-seconds |
| sims 4, opponentTurns 0 | 224 | 0.2857 | [0.2306, 0.3481] | 3.7 | 29.1 | 0 | 0 | yes | qualifies: win rate 0.2857 against A0's 0.3125, median 3.7022087500002234 core-seconds |

Core-seconds of all arms: SELECT 39115. Swallowed errors by arm (searchStats plus engine diagnostics): a0 0, s16o1 0, s16o0 0, s8o1 0, s8o0 0, s4o1 0, s4o0 0.

Swallowed errors over all games of all arms: 0 (searchStats of the search seats: 0; engine diagnostics: dispatchErrors 0, outcomeThrows 0, read from `diagnostics.jsonl`).

## Protocol

Seeds `r4sel-0`, `r4sel-1`, ... (the select phase's prefix; disjoint from the prefixes of every earlier phase), each seed played plain and mirrored in the `grid` line-of-sight mode; every arm of a group plays the same games, so every comparison is paired by (scenario, seed, mirror). Step cap 3000, per-game watchdog 1800000 ms (a slow game is never censored: a limit of 300000 ms or less is refused), 7 workers, records `actions`. The comparators are played afresh at this pin.

| Group | Games per arm | Seeds per scenario |
| --- | --- | --- |
| SELECT: attacker vs the default H2 defender, 14 scenarios | 224 | 8 |

Games: 1568 unique games in all. Estimated core-seconds of the calibrated arms from the R3 p90: 179326 (3 arm(s) not calibrated and not in it).

Load average (1, 5, 15 minutes) before the play: 11.17, 10.95, 9.8; after: 8.39, 9.45, 14.71. Core-seconds are the record's wall time in its worker thread, so they depend on the load of the machine.

