## 1. Workspace and spikes

- [ ] 1.1 Create the fork worktree and branch off `feat/rl-training` (`feat/rl-r3-search`), install offline; record the pinned engine commit
- [ ] 1.2 Write failing test: the redacted view equals the true state except `rng` for the first 40 decision points of each of the initially listed 19 scenarios [SRC-001]; a scenario that fails moves to the fallback set and the delta spec is amended (done: 5 moved, the search set is 14)
- [x] 1.3 Write failing test: two rollouts from one redacted view with different indices diverge, equal seeds repeat, and the constant view generator is never used for dice [SRC-003]

## 2. State evaluation (EVL-001, EVL-002)

- [ ] 2.1 Write failing tests `eval.test.ts`: antisymmetry, terminal values, side without a goal tree, purity (no mutation, bit-identical repeats) [EVL-001, EVL-002]
- [ ] 2.2 Implement `packages/bots/src/search/eval.ts`

## 3. Validity gate (EVL-003)

- [x] 3.1 Write failing tests for the AUC computation and the gate decision (0.70 passes, 0.58 stops) in the RL repo [EVL-003]
- [x] 3.2 Implement the replay-based gate script (replay existing records to the end of Player Turns 2 and 4, evaluate, AUC pooled and per scenario) and run it on existing records of decided bots; write `experiments/M1-r3-eval-gate.md` (fork, untracked). If this first gate fails: report "evaluation not predictive" and go to group 3b (the one consented repetition); only a failure of the repetition stops the change and skips groups 4-9

## 3b. Second gate (user consented on 2026-11-20 to one repetition with the richer evaluation)

- [x] 3b.1 Write failing tests for the evaluation of EVL-001 (terms P, M, A, weights, antisymmetry, retained `evaluateProgress`, no target hexes) [EVL-001, EVL-002]
- [x] 3b.2 Implement `evaluate` (v2) and keep the first version as `evaluateProgress` in `search/eval.ts`; commit BEFORE any new gate record is generated
- [x] 3b.3 Write failing tests: cluster bootstrap over (scenario, seed) in the gate statistics, `seed` in the row schema [EVL-003]; extend the replay extractor to emit `seed`
- [x] 3b.4 After the R2b campaign and the matrix run have finished: play fresh records of decided bots (`heuristic`, `heuristic2` pairs, 14 scenarios, seed prefix `gate`, at least 12 seeds per scenario, `--record actions`, grid), replay them, run the gate; write the result into `experiments/M1-r3-eval-gate.md`; if it fails, stop for good

## 4. Simulator and search core

- [x] 4.1 Write failing tests `search-sim.test.ts`: rollout from a view with its own dice, truncation at the end of own and opponent Player Turns, fresh H2 policy per rollout, common random numbers across presets, reproducibility, cooperative time-slicing (async yield between actions, same decisions for slice lengths 30 ms and none, abort at a yield) [SRC-002, SRC-003, SRC-009]
- [x] 4.2 Implement `search/sim.ts` and the seed derivation, with the cooperative time-slicing of SRC-009; microbenchmark `redactState` and H2 plan cost per decision in sk-s7 and sk-s35 (results to the calibration notes)
- [x] 4.3 Write failing tests for UCB1 over presets with a scripted evaluator (picks the best, each tried once first, exact `sims` rollouts, `sims` 0 degenerates, `sims` below the preset count rejected) [SRC-002, SRC-005]
- [x] 4.4 Implement `search/ucb.ts` (pure, seeded) and the depth-2 extension

## 5. Bots

- [x] 5.1 Write failing tests `greedy2.test.ts`: K = 1 equals H2 on a recorded game, tie order, candidate value spread counter [SRC-004]
- [x] 5.2 Implement `greedy2` (`search/greedy.ts`)
- [x] 5.3 Write failing tests `mcts2.test.ts` (including SRC-009: factory, `searchesIn`, same action with any slice length, abort at a yield): degenerate cases equal H2, one search per own Player Turn, exact budget, defender seat completes a game [SRC-005, SRC-006]
- [x] 5.4 Implement `mcts2` (`search/mcts.ts`), hidden-information/excluded fallback (SRC-001 fallback test on lma-2), exports `makeMcts2Bot` and `searchesIn` (SRC-009), `describe()` with all configuration and the statistics counters and hook; the constant default configurations (SRC-008) with a defaults test, tests for hash coverage and statistics not changing play [SRC-001, SRC-007, SRC-008]

## 6. Arena support (SEA-001, SEA-002)

- [x] 6.1 Bump the RL submodule pin to the fork branch tip carrying groups 2-5 (own commit)
- [x] 6.2 Write failing tests `search-variant.test.ts`: round trip, key order, invalid keys, empty payload hash equals a bot built from the default configuration (SRC-008), `base` and `presets` validated like ARN-001, malformed spec never falls back to `random` [SEA-001]
- [x] 6.3 Write failing tests: statistics in the record and worker reply for search seats, failed game keeps the denominator [SEA-002]
- [x] 6.4 Implement spec resolution for `greedy2+…`/`mcts2+…` (reusing the `heuristic2+…` mechanism), the statistics in `play`/`worker`/`pool`

## 7. Calibration (SEA-003)

- [x] 7.1 Write failing tests for the budget-selection rule (210 -> 32, 420/250 -> 16, none fits -> "not affordable") and the cost summary [SEA-003]
- [x] 7.2 Implement the calibration script; run it only after the R2b campaign has finished (core-seconds per game of `mcts2` at 4/8/16/32/128 on the five scenarios; ms per rollout and per `evaluate`; SD of the rollout value); write `experiments/M1-r3-calibration.md`; commit the experiment config with the chosen budgets

## 8. Validation (SEA-004)

- [x] 8.1 Write failing tests for the validation arithmetic (paired bootstrap, canary rule, defender-seat rule, core-seconds table) with a stub evaluator [SEA-004]
- [x] 8.2 Implement the validation script on `sval-*` seeds; run SV1-SV5 for the primary budget, then the exploratory curve (8, 128, `greedy2`); write `experiments/M1-r3-validation.md`; if not accepted report "no accepted improvement"; then skip 9.1 (delivery) but still run 9.2

## 9. Delivery and leaderboard (SEA-005, SEA-006)

- [x] 9.1 In the fork register only `mcts2` (default `sims` = the validated primary budget), listed after `heuristic2-t0` (and `heuristic2-t1` if it exists) and before `heuristic2-v20`, with failing identity tests first, including that `greedy2` is not registered (id, name, version, parameters, hash differs from `heuristic2`); no logic edits [SEA-006]
- [x] 9.2a Write a failing test that the report generator lists `mcts2` at each budget as its own row with core-seconds per game and the rating-versus-compute table [SEA-005]
- [ ] 9.2 Leaderboard run (also when nothing was accepted) with `random, pass, heuristic, heuristic2, heuristic2-t1 (when it exists), greedy2, mcts2 at the calibrated grid (8, 32, 128 unless SEA-003 reduced it; a reduced grid always contains the primary budget)` at the validation pin (search bots through arena specs, no pin bump); report in `reports/` with the rating-versus-core-seconds table [SEA-005]

## 10. Verify

- [ ] 10.1 `pnpm test` and `pnpm typecheck` in the RL repo; `pnpm --filter @asl/bots test` plus bots and web typecheck in the fork, all green
- [ ] 10.2 Requirement coverage: every ID of this change (EVL-001..003, SRC-001..009, SEA-001..006) appears in at least one test title; reuse `scripts/check-requirement-coverage.mjs` from the R2b change (extended to the new ID prefixes); run it
- [ ] 10.3 Commit locally on the two branches with explicit staging; the user pushes (no push or PR step)
