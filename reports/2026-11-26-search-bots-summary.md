# Search bots: leaderboard and attacker x defender matrix (2026-11-26)

Games: 2268 (9 bots x 14 search-eligible scenarios, 2 games per ordered pair and scenario, grid line of sight, 0 failed, 0 capped).
Engine pinned at fork `078a6ff`, run `20261125-171254-c1dd` (raw records: `runs/r3-leaderboard`, outside the repo).
Bots: `random`, `pass`, `heuristic`, `heuristic2`, `heuristic2-t0`, `greedy2` (K=3), `mcts2` at 8, 16 and 32 simulations.

Files:
- `2026-11-26-leaderboard-search-bots.md`: full leaderboard (global, per scenario and side, attack and defence relative to Pass, rating versus compute, head to head). Rendered with the Pass anchor.
- `2026-11-26-matrix-search-bots.md`: attacker (row) x defender (column) win rates with Wilson intervals, 28 games per cell.

## Reading

- Global Elo (anchor Pass = 1000): mcts2 32 sims 1981, heuristic2-t0 1973, mcts2 8 sims 1970, mcts2 16 sims 1947, heuristic2 1916, greedy2 1852, heuristic 1553, random 1223.
  The three search budgets are not separable: their intervals overlap almost completely, and the ridge range (prior x0.25 to x4) is about 450 Elo wide for every H2-family bot, so the report itself warns that ordering inside the top group is prior-dominated.
- Win rate against default heuristic2 (56 games each): mcts2 8 sims 53.6%, 16 sims 57.1%, 32 sims 55.4% (Wilson 95% intervals all contain 50%). Search is at best a small gain over heuristic2 here; this run has too few games per cell to resolve it. The dedicated validation (SEA-004) is the instrument for that claim, not this table.
- Attack leaderboard: mcts2 32 sims 2115, mcts2 8 sims 2091, mcts2 16 sims 2064, heuristic2-t0 2050, heuristic2 2030. Defence leaderboard: heuristic2-t0 1911 leads; mcts2 8/32/16 sims 1864/1863/1846 are level with greedy2 (1847) and above heuristic2 (1817). Search helps more when attacking than when defending.
- Matrix: pooled attacker win rate against the other bots is 44.2% (32 sims), 41.1% (8 sims), 40.6% (16 sims), 37.9% (t0), 35.7% (heuristic2), 26.8% (greedy2). Nobody attacks Pass less than 78% except R1 and Random; Pass wins 0 of 224 as attacker.
- `greedy2` (one-step lookahead) is below heuristic2 as attacker and defender: it is not a useful difficulty level.
- Cost (core-seconds per game, own cost only): heuristic2 7.9, greedy2 13.9, mcts2 8 sims 69, 16 sims 132, 32 sims 265 (p90 175, 383, 722). Treat these as upper bounds: the run used 9 workers on a 10-core machine with load 23-25, so wall time is inflated compared with the calibration (mean 97 core-s at 16 sims).

## Caveats

- 2 games per ordered pair and scenario instead of 10: single matrix cells carry intervals of +-15 points. The same `--out` can be topped up with a larger `--games`.
- The 128-simulation budget of the frozen config was left out (about 870 mean / 1960 p90 core-seconds per game; no app level can use it).
- `pass` and `random` share a parameter hash (both have empty params); the matrix labels them by bot id.

## Reproduce

    pnpm arena run --bots random,pass,heuristic,heuristic2,heuristic2-t0,greedy2,mcts2+eyJzaW1zIjo4fQ,mcts2+eyJzaW1zIjoxNn0,mcts2+eyJzaW1zIjozMn0 \
      --scenarios sk-s7,sk-s8,sk-s19,sk-s28,sk-s29,sk-s31,sk-s33,lma-6,lma-7,lma-8,lma-9,lma-10,demo-crossroads,demo-armor \
      --games 2 --los grid --workers 9 --out runs/r3-leaderboard
    pnpm arena report --in runs/r3-leaderboard --out <dir>
    pnpm arena matrix-report --in runs/r3-leaderboard --out <file> --scenarios <the 14> --games-per-scenario 2 \
      --label 'pass=Pass,random=Random,heuristic=Heuristic R1,heuristic2:a234c819=H2 2.1,heuristic2-t0=H2 t0,greedy2=greedy2,mcts2:b49db101=mcts2 sims 8,mcts2:ddbffe80=mcts2 sims 16,mcts2:eff0b5e5=mcts2 sims 32'

The leaderboard was rendered from the `feat/rating-baseline` code (Pass anchor, role leaderboards, search rows); the search-row labels come from `feat/r3-search`.
