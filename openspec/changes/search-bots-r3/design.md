## Context

The engine is pure and immutable (`Engine.submit(state, action)` uses immer, states share structure, no clone needed), deterministic
given `state.rng`, and fast enough for search only in the `grid` line-of-sight mode: 0.64 ms/action in sk-s7 (~3400 expansions/s) and
2.25 ms/action in sk-s35 (~280/s); `pixel` is 20-30x slower. `legalActions` is 54-89% of an expansion. One decision is one action
(a unit step, a shot), so an action-level tree is very deep. H2 plays a full game in 2.5 s against `pass` and 3.6 s against a live H2
(measured; 16 of 25 scenarios under 1 s, sk-s34 20 s). A bot receives `redactState(engine, state, side)`; `legal` comes from the true
state and cannot be reused on a different state. In 11 of the 27 scenarios the view hides pieces: 6 with secret information (HIP, secret weapons, concealment,
secret length) and 5 whose emplaced gun crews start hidden (found by the view check, `sk-s17, sk-s18, sk-s30, sk-s35, demo-gun-line`). A redacted view carries the constant `VIEW_RNG`, so rollouts must reseed. Details and file references:
`open-asl/experiments/M1-r3-recon.md`. Choosing between H2 presets per Player Turn already matters (sk-s31 0/10 vs 10/10 between
default and all-in; lma-4 the other way), and H2 rebuilds its plan every Player Turn, so a preset is a natural macro-action.

## Goals / Non-Goals

**Goals:** a search bot family that beats plain H2 per unit of *stated* compute in the perfect-information scenarios, with a
pre-registered protocol that detects a non-predictive evaluation early and prices the compute honestly; a strength-versus-compute
curve usable as difficulty levels.
**Non-goals:** hidden-information search (ISMCTS, belief models: follow-up change); action-level MCTS; any learning; changes to H2
logic or the rules; per-scenario presets; the application's default opponent; wall-clock budgets in the bot.

## Experiment protocol (pre-registered)

- **Hypothesis H1:** `mcts2` at the primary budget raises the attacker win rate over the default H2 attacker by at least 0.05 (paired,
  fresh seeds, 600+ games per arm) on the 14 perfect-information scenarios, exceeds `heuristic2-t1` with a paired confidence interval above 0 when that bot exists, and does not break SV2-SV5 (SEA-004). **H0:** the primary budget does not;
  the result is "no accepted improvement" and, with the curve, still informs R4 (a learned value).
- **Phases:** (0) evaluation validity gate (EVL-003): the first run on existing records (no new games, failed 0.636), then exactly one
  repetition with the evaluation of EVL-001 on freshly played records (user consent 2026-11-20; a second failure ends the change); (1) simulator + bots with tests; (2) cost
  calibration and affordability gate (SEA-003); (3) validation of the primary budget, then the curve at 8 and 128 simulations with
  200 games per arm (exploratory, not part of acceptance); (4) the leaderboard run (after validation, whether or not anything is accepted: it also serves as the strength-versus-compute record when nothing is accepted); delivery only if accepted.
- **Arms:** default H2 attacker, `greedy2` (K 3), `mcts2` at 8/32/128, plus `heuristic2-t1` when R2b delivers it. Defender is the frozen
  default H2 (a reacting opponent), as in R2b. Same seeds across arms (paired), plain and mirrored.
- **"Equal time":** H2 has no time knob, so a literal equal-time comparison is degenerate. The protocol compares at **stated compute**:
  win rate next to median and p90 core-seconds per game for every arm, acceptance at one stated budget, and the curve for the rest.
  (Flagged for the user at the checkpoint.)
- **Data split:** validity gate on existing records with seeds not used before; the repeated gate on fresh records with seed prefix
  `gate` (disjoint from the seeds of the first gate, which are listed in `M1-r3-eval-gate.md`); calibration seeds `scal-*`; validation
  `sval-*`; none overlap `tune-g*`, `cal*`, `val-*`, `arena-*`, `d*`, `gate*` (reserved for the repeated gate only).
- **Analysis plan:** paired bootstrap 95% CI per arm pair; Wilson intervals for rates; per-scenario table; all numbers reported
  including negative results.

## Decisions

1. **Macro-actions are H2 presets chosen once per own Player Turn; the tree is over Player Turns.** Alternatives: (a) action-level
   MCTS over `legalActions` (branching 10-100+, depth hundreds per Player Turn; 3400 expansions/s would give a few rollouts per
   decision at best; rejected); (b) phase-level macros from H2 handlers (needs a new phase-plan layer and has no existing diversity
   to choose among; kept as a later experiment); (c) preset-level (chosen: zero new policy code, diversity already shown to matter, and
   each rollout is a truncated H2 play, cheap enough). Cost: gain is capped by preset diversity; deliberately small and measurable.
2. **Rollouts are truncated H2-vs-H2 play of the rest of the own Player Turn plus `opponentTurns` opponent turns, valued by `evaluate`.**
   A full-game rollout costs ~3.6 s (0.3 rollouts per core-second), a truncated one is expected at 0.2-0.3 s (to be measured, SEA-003).
   Alternative: full rollouts to a terminal (rejected on cost); alternative: no rollout, evaluate immediately (this is `greedy2`).
3. **Evaluation = 0.4 goal progress + 0.3 material + 0.3 approach (EVL-001), each own minus opponent's; fixed weights, no fitting.** The
   first version (progress only, from `buildGoalTree`) failed its gate (AUC 0.636: progress stays flat until a late binary event in 5 of
   14 scenarios), hence the continuous terms (squad-equivalent losses, mean hex distance to the targets). Alternatives: terminal-only value
   (degenerate: 25 of 29 scenarios are decided by side); weights fitted on game data (rejected: overfits the gate, and the gate data must stay
   untouched); a learned value (R4). The validity gate
   (EVL-003) is the pre-registered brake: a non-predictive evaluation stops the change before any compute is spent on validation.
4. **Search only where the view is the whole state; fall back to H2 elsewhere.** Alternative: determinization from the view in the six
   hidden-information scenarios (needs a sampler that does not exist and `legal` from the true state; ISMCTS is a separate change).
   Cost: 11 of 25 rated scenarios (and `lma-5`, `sk-s32`) play as H2.
5. **Budget counted in simulations, determinism over wall-clock.** Alternative: `budgetMs` in the bot (non-reproducible, records would
   not replay). The application layer may convert ms to simulations from calibration later.
6. **Search specs as `greedy2+…` / `mcts2+…` in the arena**, like `heuristic2+…` variants (no registry entry per budget); budgets are
   leaderboard rows. Alternative: register 3 budgets in the fork (clutters the picker; chosen only for the accepted default).
7. **Common random numbers across presets inside a search** to compare macro-actions on identical dice; seeds derived from match seed,
   seat, search index, rollout index (`derivedSeed`).
8. **Where code lives:** bots and simulator in the fork (`packages/bots/src/search/`, needed by the app later); arena spec resolution,
   statistics, gate/calibration/validation scripts and reports in the RL repo. Two worktrees, one branch each.

## Risks / Trade-offs

- **Evaluation not predictive:** caught by EVL-003 before spending compute; the first run failed and one consented repetition with the
  richer evaluation follows; if that fails too, the change reports it and stops.
- **Rollout cost higher than expected:** SEA-003 reduces the budget or stops with "search not affordable"; nothing else is relaxed.
- **View is not the whole state in some "perfect-information" scenario:** this happened: the SRC-001 view check moved 5 scenarios
  (HIP gun crews) to the fallback set, so the search set is 14, not 19; the per-arm game counts were recomputed (44 per scenario for SV1).
- **Preset diversity too small / opponent model too crude:** gain could be near zero; H0 is a valid outcome and the curve says so.
- **H2 per-session memory:** every rollout needs a fresh H2 policy (plan rebuilt per Player Turn, loop caps restart); cost of
  `redactState` + plan per decision is unmeasured and is part of calibration.
- **Shared machine:** the R2b campaign occupies 6 of 10 cores until about 18:00; nothing in this change that measures time or plays games
  starts before it ends; unit tests and code are fine meanwhile.
- **Dependency on R2b:** the comparator `heuristic2-t1` exists only if R2b is accepted; SV1 handles both cases; `PLAN.md` R2->R3 order is
  not a hard dependency (R3 depends on R1 only).
- **Pin:** engine pinned at the commit used by the calibration (recorded in every run); the delivery commit adds only registry entries.

## Migration Plan

New code only (a new `search` folder in the fork's bots package, arena spec kinds). Delivery is registry entries; rollback = remove them.
The fork work lives on a branch off `feat/rl-training`, the RL work on `feat/r3-search` (off `feat/r2b-tuning`); the user pushes.

## Open Questions

- Is "stated compute" (win rate per core-second) acceptable as the reading of PLAN's "beats R2 at equal time"?
- Should ISMCTS stay a separate later change (this draft) or be pulled in?
- Which presets beyond `default` and `allin` are worth adding (the tuned vector when it exists; a cautious preset to be defined by the
  calibration from the lma-4-style scenarios)?
