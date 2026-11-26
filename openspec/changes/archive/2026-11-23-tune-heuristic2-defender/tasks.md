## 1. Workspace and defender seat

- [x] 1.1 Worktree `.superpowers/wt/r2b-stageb`, branch `feat/r2b-stageb` off `feat/r2b-tuning` (done), install offline, record the pinned engine commit
- [x] 1.2 Write failing test: a generation expanded for an opponent with the role `attacker` seats the candidate as the scenario's defender and counts defender wins; failed game = loss [DEF-002]
- [x] 1.3 Fix the attacker-centred wording/assumptions of `tune/evaluate.ts` found by 1.2 (no behaviour change for role `defender`)

## 2. Search space and config

- [x] 2.1 Write failing tests: `stageB.space.json` loads, three genes within bounds, base held, base values decode to the base hash, `pDefKeepAchieved` 1 [DEF-001]
- [x] 2.2 Write `experiments/tune/stageB.space.json` and `stageB.config.json` (two attacker opponents 0.5/0.5, 10 games each, prefix `tune-d`); the base vector is filled in from the Stage A outcome at launch, tests use a fixture base [DEF-001, DEF-002]
- [x] 2.3 Write failing test: the generation report counts flat scenarios; implement [DEF-002]

## 3. Neutrality check

- [x] 3.1 Write failing tests: identical winner and action count passes, one differing game fails and names scenario and seed [DEF-004]
- [x] 3.2 Implement the check (a helper used by validation W5 and a standalone `arena tune-neutrality` or validate step) and test it on a real vector of the space against the base on 3 scenarios [DEF-004]

## 4. Validation mode

- [x] 4.1 Write failing tests for the W1-W6 plan (counts, shared games, estimated core-seconds, `--plan` plays nothing) and for default-mode equality with Stage A [DEF-006]
- [x] 4.2 Write failing tests for the W1-W6 verdict arithmetic with stub results: reject on a canary, accept, insufficient data, W1 gain threshold 0.03 and CI, casualty VP 10% [DEF-005]
- [x] 4.3 Implement `--mode defender` in `validate/{plan,verdicts,run,report}.ts` and the CLI flag; Stage A tests stay green [DEF-005, DEF-006]

## 5. Calibration and campaign

- [x] 5.1 After the Stage A validation has finished and the base vector is fixed: write the base into the space file (own commit), run the calibration (5 repeats of the base), report noise and cost; stop if SD > 0.03 [DEF-003]
- [x] 5.2 Launch the campaign in the background (done at population 6, 5 generations by the 5 h cost rule; local MLflow), watch for completion, write `experiments/M1-r2b-stageB-report.md` (untracked) [DEF-003]

## 6. Validation and delivery

- [x] 6.1 Run `arena validate --mode defender` on the top 3 vectors; check the base's failed/capped counts first; write `experiments/M1-r2b-stageB-validation.md` [DEF-005]
- [x] 6.2 (not applicable: no accepted improvement, nothing registered) If accepted: failing identity test in the fork, then register `heuristic2-t2` (id, name, version, order, hash, no logic edits) [DEF-007]
- [x] 6.3 (reported "no accepted improvement" in M1-r2b-stageB-validation.md and M1-r2b-stageB-report.md; no t2 to add) Leaderboard/matrix re-run including `heuristic2-t2` (also report "no accepted improvement" when nothing passed) [DEF-007]

## 7. Verify

- [x] 7.1 `pnpm test` and `pnpm typecheck` in the RL repo; fork bots tests if the registry changed, all green
- [x] 7.2 Requirement coverage: DEF-001..006 appear in test titles (`scripts/check-requirement-coverage.mjs`, DEF prefix); DEF-007 (delivery of an accepted `heuristic2-t2`) is not applicable: no candidate was accepted, nothing was delivered, so there is no registry entry or delivery diff to test (Ruling: no artificial test tag; cost if wrong: none, the requirement stays in the canonical spec for a future accepted vector)
- [x] 7.3 Commit locally with explicit staging; the user pushes (no push or PR step)
