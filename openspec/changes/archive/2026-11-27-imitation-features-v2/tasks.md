## 1. Workspace

- [x] 1.1 Worktrees: RL `.superpowers/wt/r5b-features` (branch `feat/r5b-features`, from `main`) and fork `.superpowers/wt/r5b-features` (branch `feat/rl-r5b-features`, from `feat/rl-training`); bump the RL submodule pin to the fork head in its own commit when the fork changes
- [x] 1.2 Record the R5 inputs the change depends on in the ledger: R5 dataset manifest hash, the `r5trn` run directory and its run id, the R5 validation record, the R5 engine pin `afb82c60`

## 2. Features schema 2 (fork, `packages/bots/src/imitation/`)

- [x] 2.1 Write failing tests (titles contain `IMF-001`): superset of schema 1 (entries, order, schema numbers), shape and finiteness, unknown type, hidden piece, purity (including after planner calls for another view)
- [x] 2.2 Implement group A step features: `hasPath`, `pathCostEnd`, `pathCostDelta`, `pathTurnsEnd`, `goalReachable`, `stepCos` with the planner read-only (failing tests first: the wall case where `progress` ties and path cost does not, the unreachable goal capped at `PATH_COST_CAP`)
- [x] 2.3 Implement group A target features: `targetThreat`, `targetFirers`, `targetTem`, `temDelta`, `fireSeverity`, `friendsOnTarget`, `enemiesAdjacent`, `targetX/Y`, `startX/Y` (failing tests first: the threat/terrain scenario)
- [x] 2.4 Implement group B (`pinnedShare`, `brokenShare`, `leaderPresent`, `stackSize`, `mfLeft`) and group C (`nOwnMovable`, `nEnemyVisible`, `frontDist`, `turnsLeft`, `victoryFrac`) with failing tests first (the unit-state scenario)
- [x] 2.5 Make the per-decision cost reasonable (one cost field or a cache per view and start hex) and keep the purity test green; record the first timing on a recorded game in the ledger (not the check of 5.x)

## 3. Model, bot and trainer by schema

- [x] 3.1 Write failing tests (`IMF-002`): the R5 student plays 20 recorded decisions with the same actions; mismatch of schema and sizes refused; `describe()` carries the schema (the arena spec string names the model file only)
- [x] 3.2 Implement the model loader accepting schemas 1 and 2, the bot dispatching on `model.featureSchema`, and the acceptance seed prefix as a configuration value (`r5bacc-` a fourth family accepted only by the acceptance command and rejected by the others; the guard rejects `r5acc-`, `r5trn-`, `r5cost` and earlier prefixes there)
- [x] 3.3 Python: failing tests then the trainer reading its input sizes from the manifest and writing the schema into the model; the parity fixture and parity test for a schema 2 model (1e-4); the gate refuses a schema mismatch between model and dataset

## 4. Re-extraction

- [x] 4.1 Write failing tests (`IMF-003`): the schema as a parameter of the extractor; same counts and same decisions as a fixed small R5 fixture; count mismatch refused with both counts; byte-identical rerun
- [x] 4.2 Implement the schema parameter of `arena imitation-extract` (the manifest names `featureSchema` 2, the R5 dataset hash and the engine commit) and the comparison with the R5 manifest

## 5. Pre-training checks (RL, `packages/arena`)

- [x] 5.1 Write failing tests (`IMF-004`): the ceiling arithmetic on synthetic decisions (0.5 / 1.0 / 0.25 and the weighted mean), the stop on a failed threshold with the refusal code, the test split always refused by the ceiling command, the test ceiling in the gate report, the cost projection (2.4 pass, 3.6 fail)
- [x] 5.2 Implement `arena imitation-ceiling` and `arena imitation-featcost` (the fork-side sampler as for the R5 per-decision cost, runnable from the fork worktree); write the commands into the CLI usage text

## 6. Experiment (controller; one timed job at a time, nothing heavy while a timed job runs)

- [x] 6.1 Freeze `experiments/r5b-imitation.json` (the teacher and data of R5, the schema 2 name lists, `r5bacc-` seeds, the R5 trainer config) and the derived R3/R4 configs at the R5b engine pin (as at the R5 pin)
- [x] 6.2 Re-extract the dataset from the stored R5 records and compare it with the R5 manifest (counts and 1000 sampled decisions); stop on a mismatch
- [x] 6.3 Run `arena imitation-ceiling` (validation split) and `arena imitation-featcost`; STOP and report (`M1-r5b-checks.md`, untracked) when a threshold of IMF-004 fails
- [x] 6.4 Train with the committed config, commit the model, the config and the dataset manifest; run `arena imitation-gate` (stop and report on a fail, `M1-r5b-gate.md`)
- [ ] 6.5 Run the single-worker cost pass (`M1-r5b-cost.md`) and then the acceptance `validate --mode imitation` (`M1-r5b-validation.md`, untracked); read the verdict, rerun the same command on "insufficient data" — NOT DONE, by design: the gate of 6.4 failed (lower bound 0.0408 against the context-free baseline, threshold 0.05), so the experiment stopped before the cost pass and the acceptance (IMF-005 one attempt, thresholds not revised)

## 7. Delivery

- [ ] 7.1 Only if accepted AND the gain over the default Heuristic 2 attacker is at least 0.05 with the interval above 0: failing registry identity test, embed the model, register `imit` (after the search bots, before `heuristic2-v20`); otherwise close negatively (archive without sync, as R4 and R5) — NOT APPLICABLE: no acceptance was run, nothing is registered

## 8. Verify

- [x] 8.1 `pnpm test` and `pnpm typecheck` in both repos, `uv run pytest` and `uv run ruff check` in `python/`
- [x] 8.2 Requirement coverage for IMF-001..005 (TypeScript and Python tests) clean, `openspec validate imitation-features-v2 --strict`
- [x] 8.3 Commit locally on the two branches (explicit `git add`, never `git add -A`; the fork `.gitignore` local modification is not staged); the user pushes
