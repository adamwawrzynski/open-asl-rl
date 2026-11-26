## Why

R3's search bot `mcts2` values every rollout with `evaluate`, a hand-weighted sum (0.4 goal progress + 0.3 material + 0.3 approach). Its
validity gate passed only narrowly (pooled AUC 0.656 against a threshold of 0.65, interval 0.604-0.707) and it is flat or wrong in
several scenarios (AUC 0.42-0.53 in lma-8, lma-9, sk-s28, sk-s7, sk-s8). A rollout is also the dominant cost of a search (a truncated
H2-vs-H2 play of the rest of the own Player Turn plus `opponentTurns` opponent turns), and `evaluate` is what makes it possible to stop
a rollout early. The ladder's next rung (R4, `experiments/PLAN.md`) asks for a **learned state value** from the games of R1-R3 in
place of the hand-weighted one, with the success criterion **"a faster MCTS of the same strength"**.

Two independent levers follow: a better value raises the strength per rollout, and a value that is trustworthy right after the own
Player Turn lets a rollout stop one opponent turn earlier (about half the rollout cost). R4 tests whether either buys a cheaper search
of equal strength, priced the same way as R3 (win rate next to core-seconds per game).

## What Changes

- A **learned value** `evaluateLearned(view, side, engine, model)`: a fixed feature vector of the position (the existing quantities
  of `evaluate`, material, turn, scenario group) and a regularised **logistic regression** that predicts the probability that the
  attacker wins, trained offline in TypeScript. Value for a side is `2p - 1` (sign flipped for the defender), so it is antisymmetric by
  construction; terminal states are read from the engine outcome exactly as in `evaluate`. Pure and deterministic.
- A **versioned model artifact** (JSON: feature names, weights, normalisation, training provenance) committed in the RL repo; the loader
  refuses a model whose feature list does not match the code.
- A **data pipeline**: positions at the end of every Player Turn are extracted by replaying recorded games of decided bots (seeds
  `r4trn-*`, disjoint from every earlier seed); labels are the final winner; the train / validation / test split is by `(scenario, seed)`
  cluster; the test rows are the rows of the second R3 gate (`gate-*`), never used for fitting.
- An optional `value` in the `mcts2` configuration that swaps `evaluate` for the learned value; `opponentTurns` 0 is allowed with it.
  Without `value`, play is bit-identical to R3.
- A **pre-registered protocol**: a predictive gate (the learned value must beat `evaluate` on the held-out rows with a paired interval
  above 0), cost per `evaluateLearned` call, a configuration choice on selection seeds, and an acceptance run on fresh seeds
  ("same strength, at most half the core-seconds", with the `pass`, canary and defender guards of R3). Delivery only if accepted.

Non-goals: neural networks and any Python bridge (R5+); learning a policy; hidden-information scenarios (the 11 fall-back scenarios of
R3 stay plain H2); changing H2 or the rules; wall-clock budgets in a bot; the app default opponent.

## Capabilities

### New Capabilities
- `learned-value`: the feature vector, `evaluateLearned`, the model artifact and its loader, the data extraction and the training procedure, the `value` option of `mcts2`.
- `value-experiment`: the pre-registered gate, the cost measurement, the configuration choice, the acceptance run and delivery.

### Modified Capabilities
<!-- none in the canonical specs (the repository's canonical specs do not yet contain R3's `state-evaluation`, `search-bots`, `search-experiment`: change `search-bots-r3` is not archived). The `value` option extends SRC-005/SRC-008 of that pending change and is reconciled when R3 is archived; see design.md "Dependency on R3". -->

## Impact

- Fork `open-asl` (new branch off `feat/rl-r3-search`): `packages/bots/src/search/value.ts` (features, `evaluateLearned`, loader), a `value` option in `mcts.ts`, tests. H2 files untouched.
- RL repo `open-asl-rl` (branch `feat/r4-value`, off `feat/r3-search`): `packages/arena/src/value/` (extraction, training, gate, selection, validation), CLI subcommands, the committed model `experiments/r4-value-model.json` and config `experiments/r4-value.json`, tests, untracked reports.
- Compute: data play and every measurement start only after the R3 calibration has finished (it measures time on this machine). Code, tests on small fixtures and spec work are fine meanwhile. Expect hours of background play for data, then hours for the acceptance arms at a reduced budget.
- Depends on: R3 (the engine pin, `mcts2`, the calibration's primary budget and the validation code of SEA-004 that this change reuses); R3's acceptance is not required, because the comparator is `mcts2` at its primary budget as measured.
- Source documents: `open-asl/experiments/M1-r3-eval-gate.md`, `experiments/PLAN.md` §7 R4.
