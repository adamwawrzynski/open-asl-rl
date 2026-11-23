## 1. Workspace and flags (FIX-007)

- [x] 1.1 Create the fork worktree and branch off `feat/rl-training` (`feat/h2-fixes`), install offline; record the pinned engine commit
- [x] 1.2 Write failing tests: the six parameters exist in `DEFAULT_PARAMS2` at 0, `mergeParams2` accepts 0/1 numbers, `describe()` lists them, `heuristic2-v20/-t0/-d1/-d2` have them at 0 [FIX-007]
- [x] 1.3 Add the six parameters (documented like `pDefKeepAchieved`), `heuristic2` unchanged otherwise
- [x] 1.5 Amend SEA-006 in `search-bots-r3` (pin-window sentence and the closing sentence) as described in design Decision 5 (Ruling in the R3 ledger) and re-run the conflict check for `search-experiment`
- [x] 1.4 Write the identity test: replay recorded games of `heuristic2`, `heuristic2-t0`, `heuristic2-v20` (at least 8 scenarios, both seats) with the flags off and compare every action [FIX-007]; keep it green after every later task

## 2. Fixes, each test first (FIX-001 ... FIX-006)

- [x] 2.1 `fixVehicleInTarget`: failing tests (tank alone in a one-hex target building; infantry already in) then implement in `move.ts usefulControlHexes` [FIX-001]
- [x] 2.2 `fixOwnMeleeFire` and `fixSmallArmsVsVehicles`: failing tests on constructed fire positions (own units in Melee; rifle at a tank; ordnance at a tank; enemy-only hex identical) then implement in `fire.ts` [FIX-003, FIX-004]
- [x] 2.3 `fixCcAttack`: failing tests (HOLD unit in Close Combat; unit that may not attack) then implement in `move.ts chooseCc` [FIX-005]
- [x] 2.4 `fixLosFp`: failing tests (goal hexes within normal range; demand from missing firepower) on a sk-s31 position, then implement in `plan.ts`/`vc.ts` [FIX-002]
- [x] 2.5 `fixClearPosture`: failing tests (reinforcements outside the area; `afv` posture unchanged) on an lma-6 position, then implement in `defend.ts` and keep the area hexes on the `Goal` [FIX-006]
- [x] 2.6 One test per flag that exactly that flag changes the decision and no other code path is taken [FIX-007]

## 3. Validation (FIX-008)

- [x] 3.1 Write failing tests for the validation arithmetic (paired bootstrap, canary rule F5, pooled sk-s31/lma-4/sk-s33 check, insufficient-data rule) with a stub; reuse the paired bootstrap of `arena validate` [FIX-008]
- [x] 3.2 Implement the plan/run/report (seed prefix `fixv`, F1-F5, flag-by-flag fallback); refuse prefixes of other phases; print the plan and a 20-game timing probe first
- [ ] 3.3 After the Stage B validation has finished: run F1-F5 for the full candidate; if it fails, run each flag alone; write `experiments/M1-h2-fixes-validation.md` (untracked in the fork)

## 4. Delivery (FIX-009)

- [ ] 4.1 If accepted: a failing identity test for `heuristic2-f1` (id, name, version, parameters, hash, order after `heuristic2-d2`, `heuristic2` unchanged), then register it, no logic edits [FIX-009]
- [x] 4.2 Bump the RL submodule pin to the fork tip in its own commit, after updating the 41-field assumptions of the RL repo in a commit of their own (done as commits 74c7a87, b8deec7, ef2c8ff; the RL code needed no change because a key a space does not list comes from the base vector, so `experiments/tune/*.space.json` are NOT edited, per FIX-007: only space tests and comments changed). The pin is bumped before the validation because the engine must know the six flags; if nothing is accepted, state "no accepted improvement" and skip 4.1

## 5. Matrix re-run (FIX-010)

- [ ] 5.1 Write a failing test that the matrix report generator lists every bot as row and column with game counts, intervals and old-vs-new cells [FIX-010]
- [ ] 5.2 Play the matrix (25 rated scenarios, 10 games per pair and scenario, seeds disjoint from `fixv`) for the bots of FIX-010 on the validation pin; write the report in `reports/` of the RL repo (English) and show the matrix to the user

## 6. Verify

- [ ] 6.1 `pnpm test` and `pnpm typecheck` in the RL repo; `pnpm --filter @asl/bots test` plus bots and web typecheck in the fork, all green
- [ ] 6.2 Requirement coverage: every FIX ID appears in at least one test title (`scripts/check-requirement-coverage.mjs`, extended to the FIX prefix); run it
- [ ] 6.3 Commit locally on the two branches with explicit staging; the user pushes
