## 1. Workspace

- [x] 1.1 RL worktree `feat/r4-value` (done: off `feat/r3-search` e313dee); create the fork worktree and branch off `feat/rl-r3-search` (`feat/rl-r4-value`), install offline (`git submodule update --init` from the local fork, `pnpm install --offline --frozen-lockfile`); record the pinned engine commit
- [x] 1.2 Reserve the seed prefixes `r4trn`, `r4sel`, `r4acc` in the arena's prefix guard, each accepted only by its own command [VEX-001]

## 2. Features and learned evaluation (fork, `search/value.ts`)

- [x] 2.1 Write failing tests `value-features.test.ts`: fixed order and finiteness, attacker point of view, scenario one-hot, terms equal `evaluationTerms`, view not mutated [VAL-001]
- [x] 2.2 Implement `VALUE_FEATURE_NAMES` and `valueFeatures`
- [x] 2.3 Write failing tests `value-model.test.ts`: feature-list mismatch, unknown schema, bad lengths, stable hash with reordered keys [VAL-003]
- [x] 2.4 Implement `loadValueModel` and the model hash
- [x] 2.5 Write failing tests `value-eval.test.ts`: antisymmetry, terminal states, probability to value (0.75 -> 0.5 / -0.5), purity [VAL-002]
- [x] 2.6 Implement `evaluateLearned`

## 3. The `mcts2` option (fork)

- [x] 3.1 Write failing tests: identity without `value` (R3 identity games), `sims` 0 equals plain H2, `opponentTurns` 0 accepted only with `value`, broken model throws at construction [VAL-006]
- [x] 3.2 Implement the `value` option and the `opponentTurns` 0 rule in `mcts.ts` / `sim.ts` (no change of decisions without `value`)
- [x] 3.3 Write failing tests then implement the declared amendments: `value` accepted as a known key (other unknown keys still rejected), `describe()` and parameter hash with and without `value` [VAL-007]
- [x] 3.4 Arena spec support: `mcts2+<base64url>` accepts a model path or hash; the record keeps the model hash [VAL-006, VEX-001]

## 4. Data and training (RL repo, `packages/arena/src/value/`)

- [x] 4.1 Write failing tests for the row extractor on a synthetic record: one row per Player Turn end, finished position excluded, mismatching replay excluded and counted [VAL-004]
- [x] 4.2 Write failing tests for the cluster split (both mirrors in one split) and the test split being exactly the gate rows with disjoint seeds [VAL-004]
- [x] 4.3 Implement the extractor (replay in the fork with checkpoint checks) and the splitter
- [x] 4.4 Write failing tests for the trainer: byte-identical reruns, planted signal recovered, regularisation chosen on validation only [VAL-005]
- [x] 4.5 Implement the deterministic L2 logistic regression and the model writer with provenance
- [ ] 4.6 After the R3 calibration has finished: play the training games (decided bots, `--record actions`, grid, seed prefix `r4trn`), extract, train, commit the model and `experiments/r4-value.json` (data hash, regularisation list, pin)

## 5. Predictive gate and cost (VEX-002, VEX-003)

- [x] 5.1 Write failing tests for the AUC difference with a cluster bootstrap interval and the decision (pass, interval touching 0, lower AUC), and that `evaluate` reproduces 0.656 on the gate rows [VEX-002]
- [ ] 5.2 Implement `arena value-gate` and run it; write `experiments/M1-r4-gate.md` (untracked); if the result is "learned value not better" stop and report
- [x] 5.3 Write failing tests for the cost measurement report (same positions for both values, calls per scenario) [VEX-003]
- [ ] 5.4 Implement and run the single-worker cost measurement (after the R3 calibration)

## 6. Selection and acceptance (VEX-004, VEX-005)

- [x] 6.1 Write failing tests for the choice rule (cheapest qualifying, none qualifies, frozen before acceptance) [VEX-004]
- [x] 6.2 Write failing tests for the acceptance checks VC1-VC6 and the verdict precedence, with synthetic records, reusing the arithmetic of `validate/search-verdicts.ts` [VEX-005]
- [x] 6.3 Implement `arena validate --mode value` (`--select`, `--accept`, `--plan-only`, resumable `--out`, reports, early refusals: seed prefix, pin, missing config)
- [ ] 6.4 Run the selection (6 arms + A0, 8 seeds per scenario), commit the choice; then the acceptance; write `experiments/M1-r4-validation.md` (untracked)

## 7. Delivery (VEX-006)

- [ ] 7.1 If accepted AND better than plain H2 (gain >= 0.05, paired interval above 0): write the failing registry identity test, embed the model, register `mcts2v` (after the R3 `mcts2` if present, before `heuristic2-v20`) [VEX-006]; otherwise commit only the model, config and verdict record in the RL repo

## 8. Verify

- [ ] 8.1 `pnpm test` and `pnpm typecheck` in both repos (the known `play.test.ts` 5 s flake: rerun alone)
- [ ] 8.2 Extend the requirement coverage script to VAL and VEX and run it clean; `openspec validate learned-value-r4`
- [ ] 8.3 At archive (after `search-bots-r3` is archived): turn the amendments of VAL-007 into MODIFIED requirements against the canonical R3 specs and re-run the conflict check
- [ ] 8.4 Commit locally on the two branches (explicit `git add`, never `git add -A`); the user pushes
