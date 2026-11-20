## 1. Interface and spikes

- [x] 1.1 The interface this change needs is requirement SRC-009 of `search-bots-r3` (factory, `searchesIn`, cooperative yielding, abort) with its tasks 4.2/5.3/5.4 and the SEA-006 sentence on levels (done in this draft); record it in the ledger as a Ruling
- [x] 1.2 Create the fork worktree and branch for this change (`feat/rl-app-search`) off `feat/rl-training`; install offline (phase A needs no search code)
- [x] 1.3 Write a stub search bot in the web test helpers with the SRC-009 interface (factory, `searchesIn`, configurable busy work in steps, `sliceMs` option with infinity for no yielding); it is registered in tests only, never in the shipped registry [APP-001, APP-005]

## 2. Level table and storage (APP-001, APP-002)

- [x] 2.1 Write failing tests: table shape (increasing `sims`, positive integers, rating present), default level, level -> bot via factory, only tabled bots in the registry get a selector, exactly one default level equal to the registered default, a pure `meetsBound(slices)` check with a withheld/removed decision (level removed, default level fails -> bot withheld with a reason) [APP-001, APP-005, APP-006]
- [x] 2.2 Write failing tests for `asl.computerBotLevel`: reload, unknown id falls back, corrupt/unavailable storage, default never written, choosing the default again removes the entry [APP-002]
- [x] 2.3 Implement the level module (`apps/web/src/ai/levels.ts`) and the storage functions beside `computerBotChoice`

## 3. Picker and note (APP-001, APP-004, APP-006)

- [ ] 3.1 Write failing component tests for `ModelPicker`: selector shown for a tabled registered bot, hidden otherwise, note and hidden selector in a fallback scenario (stub `searchesIn`), note absent in a search scenario (selector visible) and for an unsupported scenario (greyed out), picker unchanged without a tabled bot, a withheld bot is not listed [APP-001, APP-004, APP-006]
- [ ] 3.2 Implement the selector and note in `ModelPicker`; pass the level through `DeployPanel` and `MatchRoute` to `useComputerOpponent`

## 4. Identity with level (APP-003)

- [x] 4.1 Write failing tests: the version string, the arena report and the caption carry `+sims=<n>` for a non-default level and keep the registry identity at the default level and for a bot without levels [APP-003]
- [x] 4.2 Implement the identity in `apps/web/src/ai/index.ts` and the report code

## 5. Responsive search (APP-005)

- [ ] 5.1 Write failing tests with the stub (including a preliminary measurement of the slice bound): no slice over the bound inside one rollout, abort stops within one slice, same action with `sliceMs` 30 and infinity, `thinking` stays on [APP-005]
- [ ] 5.2 Implement the app side: abort on leaving, undo and pause, `thinking` state, using the cooperative search of SRC-009 (the yielding itself lives in `search-bots-r3` group 4, one implementation); if the bound cannot be met on the stub measurement (5.1), stop and amend design decision 4 (Worker) before continuing; on the real bot the check of 6.2 decides

## 6. Enable the real bot (gated: only after `search-bots-r3` 9.1 and 9.2)

- [ ] 6.1 Fill the level table from the SEA-005 report (levels, labels, ratings, report path and pin in a comment); drop levels SEA-003 found unaffordable; the default level must equal the registered default and be rated by a SEA-005 row; a build-time test validates the real tables with the real factory and asserts that the registered bot's `describe().params.sims` equals the table's default level
- [ ] 6.2 Measure the main-thread slices of the real `mcts2` (every tabled level, the registered default, search and fallback scenarios, including planning and `redactState`) in a browser-like run on the slowest scenarios; the bound of APP-005 must hold or the level is removed; if it fails for the default budget the bot is withheld from the picker and the reason recorded [APP-005, APP-006]
- [ ] 6.3 Manual check in the running app (picker, selector, note in a fallback scenario, a short game at the lowest and highest level)
- [ ] 6.4 If `search-bots-r3` delivered nothing: record "dormant" in this change's ledger (`.superpowers/sdd/app-search-bots/progress.md`) and skip 6.1-6.3

## 7. Verify

- [ ] 7.1 Run the web and bots test suites, typecheck and lint in the fork worktree; run the repository's requirement coverage check if it has one, otherwise keep a scenario-to-test table in the ledger, so that every APP scenario has exactly one test
