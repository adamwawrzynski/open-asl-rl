## Context

The two analyses (`open-asl/experiments/M1-vspass-failures.md`, `M1-defender-failures.md`) separate logic defects from tuning
problems. Evidence per fix (measured = read off records or traces): vehicle-in-target (`move.ts usefulControlHexes`): 17/17 lma-4
losses and 22 sk-s33 buildings; `losFp` (`plan.ts`, `vc.ts`): sk-s31 40/40 losses, ALL_IN wins 4/4 replays by moving 10 stacks instead
of 2; own-Melee fire (`fire.ts outcomeVector`, `scoreFire2`): 3398 defender shots with 265 own hits in 5000 games and 122 attacker shots
in lma-10; small arms at vehicles: 26% of H2's rifle/MG fire with 1.6% effect; Close Combat (`move.ts chooseCc`): 0 attacks in lma-6/7/10;
clear posture (`defend.ts`): 0 on-map steps after entry in 160/160 lma-6 games. H2 already has the pattern for a gated fix:
`pDefKeepAchieved` (default 1, `heuristic2-v20` overrides it to 0).

## Goals / Non-Goals

**Goals:** remove the six defects with the smallest code, prove existing bots unchanged, measure the effect with a pre-registered
validation, and report the new matrix.
**Non-Goals:** the `presence` posture (D3, medium confidence, bigger redesign), force split over `atLeast k` targets (lma-10), exit-hex
avoidance (no harm measured), tempo/caution (tuning), per-scenario presets, a new tuning campaign on the fixed bot, changes to rules or
engine.

## Decisions

1. **Gated fixes (numeric 0/1 parameters, default 0) instead of in-place edits.** Every existing bot keeps its decisions bit for bit, so
   the benchmark history (leaderboard rows, matrix, Stage A/B, the R3 evaluation gate) stays valid and the effect of each fix can be
   measured alone. Alternative: fix in place and make `heuristic2-v20`/`t0`/`gen10` opt out (the 2.1 precedent) — rejected: it would
   silently change `heuristic2` and every tuned vector whose measurements we publish. Cost: six extra parameters in the parameter set
   (never tuned here; the optimiser's space files list searched genes explicitly), and every `paramsHash` changes because the key set
   changes (decisions do not; FIX-007's identity test proves it, and the pinned engine commit of finished runs is unaffected until the
   delivery pin bump).
2. **Fixes are independent, one code path each**, so the flag-by-flag fallback of FIX-008 is meaningful: `fixVehicleInTarget` in
   `usefulControlHexes`, `fixLosFp` in the plan/`vc` for `losFp`, `fixOwnMeleeFire` and `fixSmallArmsVsVehicles` in `fire.ts`,
   `fixCcAttack` in `chooseCc`, `fixClearPosture` in `defend.ts` plus the area hexes kept on the `Goal` in `vc.ts`.
3. **Neutrality test by replay** of recorded games (the records exist: `vspass-h2-21`, `best10-*`), not by reasoning: a flags-off bot must
   reproduce every action.
4. **Validation on pass-seats and defender seats.** The evidence is of two kinds (attacker losses vs `pass`; defender concessions vs R1/H2),
   so FIX-008 has both and a per-scenario canary rule (F5) that makes any regression visible, since the fixes mostly touch a few scenarios
   and a pooled rate would hide a loss.
5. **R3 and the fixes.** R3 rollouts use H2; calibration and validation of R3 wait for this change so that `mcts2`'s `base` can carry the
   accepted flags. R3 code (simulator, UCB, bots) proceeds in parallel; it does not touch H2. SEA-006 of `search-bots-r3` forbids edits of H2 logic
   between the R2b pin and the R3 pin: this change's edits are inert at the defaults (flags 0, FIX-007 identity test), so SEA-006 SHALL be amended
   (task 1.5, a Ruling in the R3 ledger), both its pin-window sentence and its closing sentence "Heuristic 2 code ... SHALL NOT be changed", to read
   "no edit of rules or of Heuristic 2 decisions at default parameters (the flags of `fix-heuristic2-play-defects` default to 0)"; the R3 pin then
   descends from the fixes' delivery pin. Whether `mcts2`'s default `base` carries accepted flags is a separate decision of R3 (an amendment of SRC-008
   validated under SEA-004), which is why FIX-007 allows it only for such a validated configuration.
6. **Matrix re-run (FIX-010) is part of the change** (user request 2026-11-23): the whole attacker-versus-defender matrix is replayed with
   the new bots and compared with the previous one.

## Risks / Trade-offs

- A fix may help one scenario and hurt another (e.g. `fixCcAttack` changes both seats; `fixClearPosture` sends units onto the hills of lma-7 whose
  `fewerLosses` clause matters). Mitigation: F5 canaries per scenario, flag-by-flag fallback, the accepted subset only.
- 10-40 games per cell cannot resolve small effects; FIX-008 pools by seed pairs and states the minimum detectable difference in the report.
- `fixLosFp` and `fixClearPosture` need design detail from the code (goal hexes by normal range; area hexes on the goal): the tasks start
  with a failing test on a constructed position, so an under-specified rule shows up as an unwritable test and is reported, not guessed.
- Shared machine: validation (about 6000 games) and the matrix (with the 10 bots of FIX-010 without t1, t2, mcts2: 51 new pairs x 250 games = 12 750 games, the 49 unchanged pairs of the previous matrix carried over; each further registered bot adds 2N-1 pairs, N being the bot count) start only when the Stage B validation has finished.

## Migration Plan

New flags default off; delivery adds one registry entry and one pin bump. Rollback: remove the registry entry (flags stay inert).

## Open Questions

- Should `heuristic2` itself adopt the accepted fixes later (a 2.4 default) once a leaderboard exists for `heuristic2-f1`? Not decided here.
- Which of the deferred items (presence posture, force split, tempo) is next after the matrix? Depends on the report.
