## 1. Workspace and tooling

- [x] 1.1 RL worktree `feat/r5-imitation` (done: off `feat/r4-value` 317651b); create the fork worktree and branch off `feat/rl-r4-value` (`feat/rl-r5-imitation`), install offline (`git submodule update --init` from the local fork, `pnpm install --offline --frozen-lockfile`); record the pinned engine commit
- [x] 1.2 Reserve the seed prefixes `r5trn` and `r5acc` in the arena's prefix guard, each accepted only by its own command, and refuse `sval-*`, `r4trn`, `r4sel`, `r4acc` in the imitation commands (write the failing tests first) [IME-001]
- [x] 1.3 Python scaffold: verify `uv`, Python 3.13 and torch wheels are available offline (report, do not download silently); write the failing toolchain test (`uv run pytest` collects, `import torch` works, one seeded op is reproducible), then add `python/pyproject.toml`, `uv.lock`, package `asl_rl` and a `README` with the two commands [IMP-001]

## 2. Action key and features (fork, `packages/bots/src/imitation/`)

- [x] 2.1 Write failing tests `action-key.test.ts`: stable key across `decisionId`/`side`, key distinguishes actions, legal list from the true state with a hidden piece, collision reported [IMD-001]
- [x] 2.2 Implement `actionKey` and `decisionSample`
- [x] 2.3 Write failing tests `features.test.ts`: fixed shape and finiteness over 30 positions of two scenarios, unknown type maps to 0, acting side swaps the roles, progress +1/-1, hidden piece gives `unknownPiece`, purity [IMD-002]
- [x] 2.4 Implement `ACTION_TYPES`, `FEATURE_SCHEMA`, `CANDIDATE_FEATURE_NAMES`, `CONTEXT_FEATURE_NAMES`, `candidateFeatures`, `contextFeatures`

## 3. Extractor and dataset (fork extractor, RL repo `packages/arena/src/imitation/`, Python reader)

- [x] 3.1 Write failing tests for the decision extractor on synthetic and recorded games: one sample per non-forced teacher decision, only the teacher seat, chosen-not-legal excluded and counted, exclusion reasons counted, byte-identical reruns [IMD-003]
- [x] 3.2 Implement the extractor (`eval/decision-extract.ts`, reusing the R4 `replayVerified` and the checkpoint checks)
- [x] 3.3 Write failing tests for the dataset writer and reader: round trip, cluster split with both mirrors in one split and manifest counts equal to the shard counts, tamper detection by sha256 [IMD-004]
- [x] 3.4 Implement the TypeScript writer and reader and the split
- [x] 3.5 Write failing Python test: the Python reader decodes a TypeScript-written fixture dataset to the same counts, checksum and chosen indices; implement `asl_rl.dataset` [IMD-004]

## 4. Model, forward pass and trainer

- [x] 4.1 Write failing tests for `loadImitationModel`: vocabulary mismatch, shape or non-finite mismatch, stable hash with reordered keys [IMP-002]
- [x] 4.2 Implement the model loader and `scoreCandidates` (plain forward pass) with tests for permutation order and purity [IMP-002, IMP-003]
- [x] 4.3 Write failing Python tests for the trainer: permutation invariance, planted rule above 0.95 validation top-1, byte-identical reruns, test split not opened before the model is written, early stopping picks the lowest validation loss, size limit refusal [IMP-001, IMP-005]
- [x] 4.4 Implement `asl_rl.model`, `asl_rl.train_bc` (config JSON, report, JSON export with provenance)
- [x] 4.5 Generate the parity fixture (at least 200 decisions and their Python logits, committed under the fork tests) and write the TypeScript parity test; make it pass [IMP-003]

## 5. The `imit` bot (fork) and its arena spec (RL repo)

- [x] 5.1 Write failing tests: legal answer over 200 decisions, forced decision without scoring, fall-back outside the 14 scenarios, greedy tie-break and determinism, error becomes Heuristic 2 with counters [IMP-004]
- [x] 5.2 Implement `makeImitationBot` with `describe()` and parameter hash including the model hash and the search-statistics fields
- [x] 5.3 Write failing tests for the arena spec `imit+<base64url>` (resolution, unknown key rejected, missing model fails before any pool); implement it in `variant.ts` [IMP-004]

## 6. Data play, gate and cost tooling

- [x] 6.1 Write failing tests for the teacher resolution (accepted R3 verdict gives `mcts2` at P, otherwise the best Heuristic 2 variant, with `source`) and for the data-play refusals (no teacher, over budget, wrong prefix) and resume [IME-001]
- [x] 6.2 Implement `arena imitation-play` (`--plan-only`, resumable `--out`, `--record actions`) and the extract-and-write command `arena imitation-extract`
- [x] 6.3 Write failing tests for the gate arithmetic (baselines on synthetic decisions, pass, not better than a baseline, top-3 too low, dataset hash mismatch); implement `arena imitation-gate` and its report [IME-002]
- [x] 6.4 Write failing tests for the cost report (same positions for every arm, load recorded); implement `arena imitation-cost` and the fork's per-decision timer [IME-003, IMP-005]

## 7. Acceptance tooling (RL repo, `validate/imitation-*.ts`, mirroring the R4 value validation)

- [x] 7.1 Write failing tests for the plan (arms, counts 616/392/392, seeds `r5acc-*`, same seeds across arms, spec strings, teacher arm in group ATT only) and the refusals of IME-004 (all exit 2 before any pool) [IME-004]
- [x] 7.2 Write failing tests for the verdicts PC1-PC7 and their precedence (capped gives rejected, failed gives insufficient data, PC2 not applicable, PC3 by teacher kind) [IME-004, IME-005]
- [x] 7.3 Implement `arena validate --mode imitation` (plan, resumable run with a fake-runner test, report with the leaderboard and the limits paragraph, records with provenance) [IME-004, IME-006]

## 8. Experiment (controller; starts only after the R3 calibration and validation and the R4 experiment have finished, one timed job at a time)

- [x] 8.1 Freeze the teacher and the data budget in `experiments/r5-imitation.json` from the R3 verdict; run `imitation-play --plan-only` and record the estimate
- [x] 8.2 Play the training games (`r5trn`), extract the dataset, train with the committed config, commit the model, the config and the dataset manifest
- [x] 8.3 Run `arena imitation-gate`; if it fails, stop and report (`M1-r5-gate.md`, untracked)
- [x] 8.4 Run the single-worker cost pass (`M1-r5-cost.md`, untracked)
- [x] 8.5 Run the acceptance (`M1-r5-validation.md`, untracked)

## 9. Delivery

- [ ] 9.1 Only if accepted AND gain over default Heuristic 2 at least 0.05 with the interval above 0: write the failing registry identity test, embed the model, register `imit` (after the search bots, before `heuristic2-v20`); otherwise commit only the model, config and verdict record [IME-005] — NOT DONE, by design: the acceptance verdict is rejected (2026-11-26), nothing is registered

## 10. Verify

- [x] 10.1 `pnpm test` and `pnpm typecheck` in both repos, `uv run pytest` and `uv run ruff check` in `python/` (the known `play.test.ts` 5 s flake: rerun alone)
- [x] 10.2 Extend the requirement coverage script to IMD, IMP and IME (TypeScript and Python tests) and run it clean; `openspec validate imitation-r5 --strict`
- [ ] 10.3 At archive (after `search-bots-r3` and `learned-value-r4` are archived): re-run the conflict check against the canonical specs — NOT DONE: archived without spec sync as a rejected change, so there is nothing to compare against the canonical specs
- [x] 10.4 Commit locally on the two branches (explicit `git add`, never `git add -A`; the fork `.gitignore` local modification is not staged); the user pushes
