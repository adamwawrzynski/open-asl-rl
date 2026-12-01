## 1. Pin and variant bots (ARN-001)

- [ ] 1.1 Bump the submodule `vendor/open-asl` to fork `53dda1f` (own commit), reinstall offline, typecheck
- [ ] 1.2 Write failing tests `variant.test.ts`: round trip, key-order independence, invalid overrides rejected, empty overrides hash equals plain `heuristic2`, malformed spec does not fall back to `random` [ARN-001]
- [ ] 1.3 Implement `variant.ts` and wire `resolveSpec`, `fingerprintOf`, `assertKnownBot`, `supported`, `resolveBots`

## 2. Attacker mapping, gauntlet, watchdog (ARN-002, ARN-003, ARN-004)

- [ ] 2.1 Write failing tests: `attackerOfScenario` matches the 27-scenario fixture [ARN-002]; gauntlet task count, seating, no self-play, long scenarios first, unique keys [ARN-003]
- [ ] 2.2 Write failing tests: watchdog timeout reported as failed and pool continues; failed game keeps the denominator; record hook fires once per record; diagnostics in worker reply [ARN-004]
- [ ] 2.3 Implement `attacker.ts`, `gauntlet.ts`, `pool.ts` (`onRecord`, `taskTimeoutMs`), `worker.ts` (diagnostics deltas)

## 3. Search space and evaluator (TUN-001, TUN-002)

- [ ] 3.1 Write failing tests `tune-space.test.ts`: scale mapping, integer rounding and hash dedupe, fixed fields untouched, 22-gene default space [TUN-001]
- [ ] 3.2 Write failing tests `tune-evaluate.test.ts` (stub `runTasks`): objective arithmetic, failed games, flagged candidate, duplicates evaluated once, common seed prefix per generation, training scenario list equals the 20 listed scenarios and contains no held-out or excluded scenario [TUN-002]
- [ ] 3.3 Implement `tune/space.ts`, `tune/config.ts`, `tune/evaluate.ts`

## 4. CMA-ES core (TUN-003)

- [ ] 4.1 Write failing tests `cmaes.test.ts`: sphere, ellipsoid, Rosenbrock benchmarks, determinism, state round trip with identical later populations, bounds, positive-definite covariance [TUN-003]
- [ ] 4.2 Implement `tune/cmaes.ts` (Jacobi eigensolver in file, seeded RNG, reflection at bounds)

## 5. `arena tune` (TUN-004)

- [ ] 5.1 Write failing tests `tune-run.test.ts` with a toy evaluator: files written, resume equals uninterrupted, atomic state, best equals history best, MLflow down does not abort, probes in generation 0 [TUN-004]
- [ ] 5.2 Implement `tune/run.ts`, `tune/log.ts`, the `tune` subcommand, `experiments/tune/stageA.space.json` and `stageA.config.json`

## 6. Calibration (TUN-005)

- [ ] 6.1 Start local MLflow (README command, port 5055) or record that it cannot start offline
- [ ] 6.2 Evaluate the default vector 5 times with 5 seed prefixes and the ALL_IN probe once; write `experiments/M1-r2b-calibration.md` with mean, SD, wall time, core-seconds per candidate, failures [TUN-005]
- [ ] 6.3 Decide population, generations, games per scenario within the 6 h budget; stop and report if the SD of the default's objective exceeds 0.03; commit the calibrated config

## 7. Campaign (TUN-006)

- [ ] 7.1 Run the Stage A campaign in the background with `--workers 6 --mlflow`; resume with `--resume` after any interruption
- [ ] 7.2 Apply the stopping rules each generation (budget, plateau 8 generations < 0.01, > 5% failed games)
- [ ] 7.3 Write `experiments/M1-r2b-stageA-report.md` (curve, five best vectors as deltas, moved genes, per-scenario wins) [TUN-006]

## 8. Validation and delivery (TUN-007, TUN-008)

- [ ] 8.1 Write the validation script for V1-V6 on `val-*` seeds with paired bootstrap; run it for the top 3 vectors [TUN-007]
- [ ] 8.2 Write `experiments/M1-r2b-validation.md`; if no vector passes, report "no accepted improvement" and stop here
- [ ] 8.3 If accepted: in the fork add `heuristic2-t1` (id, name "Heuristic 2.2 (tuned)", version 2.2) with a failing test first (params equal the tuned vector, hash differs from `heuristic2`, registry order); no logic edits [TUN-008]
- [ ] 8.4 Leaderboard run with `random,pass,heuristic,heuristic2,heuristic2-t1` after bumping the pin; report in `reports/`

## 9. Verify (adapted to this TypeScript repository)

- [ ] 9.1 `pnpm test` and `pnpm typecheck` in the RL repo and `pnpm --filter @asl/bots test` plus bots and web typecheck in the fork, all green
- [ ] 9.2 Requirement coverage: every requirement ID of this change (ARN-001..004, TUN-001..008) appears in at least one test title; add a small script `scripts/check-requirement-coverage.mjs` that fails on a missing or unknown ID and run it
- [ ] 9.3 Commit locally on a branch off `feat/m1-arena` (explicit file staging); the user pushes (the agent has no push access), so there is no PR step
