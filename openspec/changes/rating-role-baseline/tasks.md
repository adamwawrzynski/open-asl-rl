## 1. Workspace
- [x] 1.1 Worktree `feat/rating-baseline` off `feat/r3-search` exists; `pnpm install --offline`; baseline `pnpm --filter @asl/arena test` for `rating`/`report` files only (single files, `nice -n 15`)

## 2. Default anchor (RBL-001)
- [x] 2.1 Write failing tests: no anchor given and `pass` present gives `pass` Elo 1000 and names it in the report; `--anchor random` gives `random` 1000 with the same bot ordering; `pass` absent or only in left-out scenarios falls back and the report names anchor and reason; the "not comparable with random-anchored reports" note appears when the anchor is not `random` [RBL-001]
- [x] 2.2 Implement the default in `report.ts` (the BT option default in `rating.ts` stays `random` for library callers) and the `cli.ts` help text for `run`, `report` and `manifest`

## 3. Statistic hook (D3)
- [x] 3.1 Write failing test: `bootstrapBt` with a statistic returns intervals of that statistic from the same resamples (seed and count unchanged: the existing global/side intervals are identical with and without the hook) [RBL-004]
- [x] 3.2 Implement the optional `statistic` argument and its interval output in `rating.ts`

## 4. Relative groups and role leaderboards (RBL-002, RBL-003)
- [x] 4.1 Write failing tests for the pure functions `relativeToPass(fit)` and `roleRatings(fit, attackerOf, {minScenarios: 3})` on hand-built fits: pass is 1000 in every group and role; differences inside a group are unchanged by the shift; the equal-weight example (+100 and +200 gives 1150); fewer than 3 scenarios gives a dash with the reason; a group without a pass rating keeps the raw rating with a note [RBL-002, RBL-003]
- [x] 4.2 Implement them in a new `packages/arena/src/roleRating.ts`, using `attackerOfScenario` from `packages/arena/src/attacker.ts`; without a `pass` rating it builds no role leaderboards and says why
- [x] 4.3 Write failing tests: intervals of the differences and of the pooled numbers come from the bootstrap hook; the ridge range uses the same factors as the global table; a planted strong-attacker/weak-defender bot has attack above defence [RBL-003]
- [x] 4.4 Implement the intervals and the ridge range; add the `roles` block to `LeaderboardData`

## 5. Report output (RBL-002, RBL-003, RBL-004)
- [x] 5.1 Write failing tests: the Markdown and HTML contain the attack and defence tables, the relative per-(scenario, side) table, the setup lines (anchor, role definition, minimum scenarios, ridge factors, bootstrap) and the prior-bounded note; two renders of one run are byte-identical; the JSON carries the same numbers [RBL-004]
- [x] 5.2 Implement the tables in `report.ts` (`renderMarkdown`, `renderHtml`)

## 6. Acceptance on real data (controller step, light on the machine: it only re-renders records)
- [ ] 6.1 Re-render `runs/leaderboard-h2-all` and the R3 leaderboard run (task 9.2 of `search-bots-r3`, when it exists) with the new default; confirm `pass` is 1000 in both role leaderboards, the ordering of the global table equals the `random`-anchored one, and read the ridge ranges; write the result into the final summary

## 7. Verify
- [ ] 7.1 `pnpm --filter @asl/arena test` (when the machine is quiet) and `pnpm typecheck`; coverage script extended to the `RBL` prefix; every RBL-001..004 appears in a test title
- [ ] 7.2 Local commit with explicit `git add`; no push
