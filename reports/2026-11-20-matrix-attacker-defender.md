# Attacker x defender matrix, six bots (2026-11-20)

Cell = win rate of the **attacker** (row) against the **defender** (column), Wilson 95% interval in brackets, n = decided games
(25 rated scenarios x 10 games per scenario and seat pairing, grid line of sight; `lma-5` and `sk-s32` are excluded as unrated;
capped games and draws are not counted). The attacker side of a scenario is the side named by the first victory condition.
All games ran on the engine pinned at fork `53dda1f`, seeds `arena-*`. Raw data: `runs/vspass-h2-21` (9231 games, 0 failed).

| attacker \ defender | Random | Pass | R1 | H2 2.0 | H2 2.1 | H2 t0 (gen 5) | avg vs others |
|---|---|---|---|---|---|---|---|
| **Random** | 4% (2-7) n=250 | 8% (5-12) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 2% |
| **Pass** | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 0% |
| **R1** | 8% (5-12) n=250 | 13% (9-18) n=250 | 0% (0-2) n=250 | 1% (0-3) n=250 | 0% (0-2) n=250 | 0% (0-2) n=250 | 4% |
| **H2 2.0** | 65% (59-70) n=250 | 82% (76-86) n=250 | 38% (32-44) n=250 | 36% (31-43) n=250 | 30% (24-36) n=250 | 26% (21-31) n=250 | 48% |
| **H2 2.1** | 64% (58-70) n=250 | 81% (75-85) n=250 | 38% (32-44) n=250 | 33% (28-39) n=250 | 32% (27-38) n=250 | 22% (18-28) n=250 | 48% |
| **H2 t0 (gen 5)** | 71% (65-76) n=250 | 88% (83-91) n=250 | 45% (39-51) n=250 | 42% (36-48) n=250 | 32% (27-38) n=250 | 34% (28-40) n=250 | 55% |

Bots: `Random`, `Pass`, `R1` = `heuristic`, `H2 2.0` = `heuristic2-v20` (before the defender fix), `H2 2.1` = `heuristic2` (the default),
`H2 t0 (gen 5)` = the unvalidated generation-5 snapshot of the R2b tuning (training objective 0.6037, params hash 599b09ff,
the app's default opponent). The diagonal is a bot against itself.

## Reading
- Against `Pass` and `Random` the H2 family wins 65-88% as attacker; against live H2 defenders only 22-45%. The scenarios are built so
  that an active defender is much harder than a passive one.
- `H2 t0` is the strongest attacker in every column (avg 55% against the others vs 48% for both H2 2.0 and 2.1) and the strongest
  defender: `H2 2.1` attacking it wins only 22% (vs 32% against its own defender kind).
- `H2 2.0` and `H2 2.1` are equal within the intervals as attackers against H2 defenders (36% vs 33%, 30% vs 32%).
- `t0` is unvalidated (selected on the same 20 training scenarios it is measured on here, which are 20 of the 25 rated ones):
  these cells are NOT evidence of improvement until the R2b validation (TUN-007, fresh `val-*` seeds) is done.
- Per-scenario cells are small (n = 10 per scenario and pairing); use the aggregated cells only.
