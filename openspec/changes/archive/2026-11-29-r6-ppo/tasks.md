## 1. Workspace

- [ ] 1.1 Worktrees: RL `.superpowers/wt/r6-ppo` (branch `feat/r6-ppo`, from `main`, exists) and fork `.superpowers/wt/r6-ppo` (branch `feat/rl-r6-ppo`, from `feat/rl-training`); install dependencies, init the submodule; bump the RL pin `vendor/open-asl` to the fork head in its own commit whenever the fork changes
- [ ] 1.2 Record the inputs in the ledger: R5b student model hash (`runs/r5b-student/model.json`), the engine pin, the baselines of `sk-s7` (R1, H2, `mcts2@16` win rates by side from the existing leaderboard) and the machine load before heavy work

## 2. Model format with a value head (PPO-001)

- [x] 2.1 Fork: write failing tests (`PPO-001`): R5b student unchanged (same actions and `describe()` hash), value head validated at load (width, outputs, non-finite), forward returns `{ logits, value }` with `value` null without a head
- [x] 2.2 Fork: implement the optional `value` section in `model.ts`/`forward.ts`; the bot ignores it
- [x] 2.3 Python: failing tests then `CandidateScorer` with a value head, export of the `value` section, numpy forward of logits and value in `asl_rl.parity`
- [x] 2.4 Parity fixture of a policy-value model (small model, a handful of schema 2 decisions; Python logits and value from the exported JSON only) committed in the fork and the TypeScript test at 1e-4 (`PPO-001`)

## 3. Environment, reward and rollouts (PPO-002, PPO-003; RL `packages/arena/src/ppo/`)

- [x] 3.1 Write failing tests (`PPO-002`): the potential on the full state, the shaped reward on a scripted episode (telescoping with gamma 1, terminal +1/-1/-1 for capped/0), forced decisions flagged, never an illegal index
- [x] 3.2 Implement the episode loop (learner seat natively, opponent bot, grid LOS, step limit) and the potential/reward module
- [x] 3.3 Write failing tests (`PPO-003`): shard and manifest format round trip, byte-identical rerun (1 and 4 workers), log-probability recomputed from the stored features within 1e-6, refusals (seed family, schema, no value head, existing out, unknown or remote opponent) with exit 2 before any game
- [x] 3.4 Implement `arena ppo-rollout` (worker pool, shard writer, manifest) and the seed family `r6trn-` in `seedPrefixes.ts`; add it to the CLI usage text

## 4. Trainer (PPO-004; `python/asl_rl/train_ppo.py`)

- [x] 4.1 Write failing tests (`PPO-004`): GAE by hand, positive advantage raises the probability (padding stays 0), the clip stops the gradient, ratio equals 1 at epoch 0 and the abort on stale log-probabilities, non-finite abort leaves the model, determinism on CPU, the diagnostics are present
- [x] 4.2 Implement the shard reader, GAE, the PPO update, the diagnostics, the export of `model.json` plus the optimiser state, and `--init` (builds iteration 0 from `init:model:<json>` or `init:scratch`)

## 5. Loop, configuration, selection, acceptance (PPO-005, PPO-006, PPO-007)

- [x] 5.1 Write failing tests (`PPO-005`): resume gives the same model hashes (tiny synthetic scenario fixture), seed families fenced both ways, frozen config hash and unknown keys refused
- [x] 5.2 Implement the loop driver `arena ppo-train` (rollout command, trainer subprocess with `--init` for iteration 0, export, metrics, resume, live MLflow logging, `logs/trainer.log`, provenance of the run directory, the in-loop selection evaluation) and the families `r6sel`, `r6acc`
- [x] 5.3 Write failing tests (`PPO-006`): pilot verdict arithmetic (projection above 8 h fails and names it; the importance check and the determinism check are verdict inputs; the pilot models refused by the selection)
- [x] 5.4 Implement `arena ppo-pilot` (pilot mode of the driver, `pilot.json`/`pilot.md`) and the verdict record, and `assertFullRunDir`
- [x] 5.5 Write failing tests (`PPO-007`): the selection picks the highest win rate (ties later), the arm and checkpoint are named before acceptance, acceptance refuses without it or on a hash mismatch, a second acceptance of a decided and complete verdict refused, the verdict has the thresholds (lower bound 0.47 fails PA1), the cluster bootstrap on synthetic games
- [x] 5.6 Implement `arena ppo-select` (choice written to `chosen.json` in every listed run directory) and `arena validate --mode ppo` (reuse the `validate` plan/run/verdict machinery and the recorded play path; marker `acceptance.json`)

## 6. Delivery code (PPO-008)

- [x] 6.1 Write the failing registry identity test and the `supports` test of a model-bound bot; implement the registration path WITHOUT registering any model (registration happens only after a passing acceptance, task 7.8)

## 7. Experiment (controller; one timed job at a time, nothing heavy while a timed job runs)

- [x] 7.1 Freeze the four configurations (`experiments/r6-ppo-sk-s7-am-init.json`, `-am-scratch.json`, `-ge-init.json`, `-ge-scratch.json`) with the engine pin, the R5b model hash, the seed prefixes and the defaults of D5, and commit them BEFORE the pilot
- [x] 7.2 Run the pilot of one cell (PPO-006) and read the verdict; STOP and report on a failed check (`M1-r6-pilot.md`, untracked)
- [x] 7.3 Run the full training of `am` (both arms) one after the other; monitor the metrics (no polling with sleep; background command and notifications)
- [x] 7.4 Run the full training of `ge` (both arms)
- [x] 7.5 Choose the arm and checkpoint per cell on the selection seeds (one `arena ppo-select` per cell listing all its arms; it records `chosen.json` in every run directory); apply the no-learning-signal rule of D5
- [ ] 7.6 Run the acceptance once per cell (`M1-r6-validation.md`, untracked); read the verdict, rerun the same `--out` only when a game has no record (`insufficient`), never to change a decided PA1 (NOT RUN: user decision 2026-11-29; the ge cell is a ceiling and the am cell learns (student 24 -> 85/100 at iteration 25) and then drifts to 0; the D5 "no learning signal" reading was an artefact of its baseline, corrected in runs/r6-ppo-report.md; ablations of entropy, lr, gamma, epochs and shaping only change the speed of the drift)
- [x] 7.7 Report (`runs/`, untracked): cells, arms, curves, acceptance table with the references, wall time
- [ ] 7.8 Only for a cell that passes PA1: register the model-bound bot (task 6.1 path) with its embedded model, after the failing registry test (NOT RUN: no cell passed PA1, no acceptance was run)

## 8. Verify

- [x] 8.1 `pnpm test` and `pnpm typecheck` in both repos, `uv run pytest` and `uv run ruff check` in `python/`
- [x] 8.2 Requirement coverage for PPO-001..008 (TypeScript and Python tests) clean, `openspec validate r6-ppo --strict`
- [x] 8.3 Commit locally on the two branches (explicit `git add`, never `git add -A`; the fork `.gitignore` local modification is not staged); the user pushes
