## Why

Heuristic 2 (H2) plays every decision with a fixed rule-based policy: its only "look-ahead" is a static goal tree and a threat map.
The ladder's next rung (R3, "search without learning") asks whether spending computation at decision time beats a better-tuned
rule policy. The evidence that search can pay is already in the project: choosing one H2 parameter preset per Player Turn flips
results (default vs all-in H2: sk-s31 0/10 vs 10/10, sk-s30 5/10 vs 10/10, lma-4 5/10 vs 2/10), but no single preset wins everywhere
and the choice is currently made once per game by nobody. A search bot that picks the preset per Player Turn from simulated outcomes
is also the natural source of **difficulty levels** (the same bot at 8 / 32 / 128 simulations per decision, rated on the leaderboard).

## What Changes

- A **state evaluation** with fixed weights (goal progress, material, approach to the target hexes, each as own minus opponent's) with a
  pre-registered **validity gate** on game records: if the evaluation does not predict the final winner, no search bot is delivered. The
  first version (goal progress only) failed the gate (AUC 0.636 < 0.65); the user consented to one repetition with the richer version on
  fresh records.
- A **rollout simulator** (view-only, own dice per rollout, truncated H2-vs-H2 play) and two search bots built on it: `greedy2`
  (one-step look-ahead over H2's best candidate actions; mostly a probe of the evaluation) and `mcts2` (turn-level Monte-Carlo tree
  search whose macro-actions are H2 parameter presets, UCB1, depth 1-2 own Player Turns, budget counted in simulations, never in
  wall-clock time).
- **Scope limit:** only scenarios where the player's view is the whole state. In the 11 scenarios whose view hides pieces (6 hidden-information, 5 HIP gun crews; and the
  two H2-excluded ones) the search bots play plain H2. ISMCTS is a separate, later change.
- Arena support for search bot specs (`greedy2+…`, `mcts2+…`), per-game search statistics, and a **pre-registered experiment
  protocol**: evaluation gate, cost calibration, attacker-seat validation on fresh seeds with canary, defender-seat and `pass` guards, a
  leaderboard with search budgets as rated rows, and a strength-versus-compute table.
- Delivery as registry bots in the fork only if validation passes; no change to H2 logic or game rules.

Non-goals: hidden-information search (ISMCTS, belief models); action-level MCTS; learning anything (value networks, imitation, RL);
changing H2 policy code or the rules; per-scenario tuned presets; the app default opponent.

## Capabilities

### New Capabilities
- `state-evaluation`: the evaluation function, its terminal/antisymmetry rules and the predictive-validity gate.
- `search-bots`: rollout simulator rules (view-only, dice reseeding, determinism, simulation budget), the `greedy2` and `mcts2` bots, hidden-information fallback and search statistics.
- `search-experiment`: arena bot specs for search bots, statistics in records, cost calibration, acceptance validation, leaderboard/difficulty ladder and delivery.

### Modified Capabilities
<!-- none: this repository has no canonical specs yet; ARN-001/ARN-003 of the pending change `tune-heuristic2-parameters` are reused, not modified -->

## Impact

- Fork `open-asl`: new `packages/bots/src/search/` (evaluation, simulator, greedy, mcts), registry entries at delivery, tests. Work happens in a fork worktree on its own branch; H2 files are untouched (internals imported by path as today).
- RL repo `open-asl-rl` (branch `feat/r3-search`, off `feat/r2b-tuning`): search spec resolution and statistics in `packages/arena/src/{variant,play,worker,pool}.ts`, validity-gate script, calibration and validation scripts, reports.
- Compute: rollout cost is the open number (calibration decides); expect hours of background work on 6 workers per validation arm. Not started before the R2b campaign ends (the machine is shared).
- Depends on: R2b outcome for the comparator (`heuristic2-t1` if accepted, else default H2); pinned engine commit recorded per run as in R2b.
- Source documents: `open-asl/experiments/M1-r3-recon.md` (read-only recon, untracked), `experiments/PLAN.md` §4-§5 and §7 R3.
