## Context

Heuristic 2 (fork `open-asl`, bot id `heuristic2`) has 41 parameters in one flat record (`Heuristic2Params`); a variant is the hash
of the full merged vector. The arena (`@asl-rl/arena`) plays bot-vs-bot games in a worker pool and records every game with bot
name, parameters, git state and the full trajectory, but it accepts only registry ids or `remote:` URLs, plays every pair
(including self-play) and has no attacker notion, no per-game watchdog and no way to return per-game results to a caller.
Measured facts (survey, 486 timed games): 2.5 s/game vs `pass`, 3.6 s vs a live H2 defender, 63% of the time in three long
scenarios; 16 of 25 rated scenarios are already 10/10 vs `pass`, so win rate alone is a staircase; the SE of a 250-game
attacker aggregate is 0.015-0.023. Current state: attacker vs `pass` 0.81, vs live H2 defender 0.32, vs live R1 defender 0.38.

## Goals / Non-Goals

**Goals:** a reproducible, resumable tuning harness; a pre-registered protocol that protects against winner's curse, seed
overfit, reckless drift and defender regression; a tuned bot only if it passes explicit acceptance criteria.
**Non-goals:** bot logic or rules changes; per-scenario/per-side overrides (global vector only); defender-gene tuning (Stage
B, later); a Python tuner; goal-progress as an objective term (no new measurement feature without the user's consent).

## Experiment protocol (the pre-registered run)

- **Hypothesis H1:** a global vector of the 22 searched genes exists whose attacker win rate against the frozen default H2
  defender is at least 0.05 higher (paired, fresh seeds, 1000+ games) than the default's, without breaking the guards (V2-V6 in TUN-007).
  **H0:** no such vector is found within the budget; then "no accepted improvement" is the result.
- **Independent variable:** the 22-dimensional vector (bounds from the survey table; start at the default; probes: default and ALL_IN in generation 0).
- **Controls:** the default vector is evaluated in generation 0 as a probe and 5 more times in the calibration (its noise); common random
  numbers inside a generation; pinned engine commit `53dda1f`; `grid` LOS; `--max-steps` 3000; watchdog.
- **Dependent measures:** training objective J = 0.6 · W(frozen default H2 defender, a reacting opponent) + 0.4 · W(`pass`) over 20 training scenarios;
  validation: V1-V6; diagnostics: flagged candidates, failed games, per-scenario wins.
- **Phases:** (0) pin + variant bots + gauntlet + tuner implemented with tests; (1) calibration (5 repeats of the default under
  different seed prefixes, plus one ALL_IN) and gate; (2) campaign (background, resumable, stopping rules TUN-006); (3) validation of the top 3
  vectors on fresh seeds; (4) delivery and leaderboard re-run only if accepted.
- **Data split:** train = 20 scenarios (25 rated minus held-out `sk-s34, sk-s36, lma-10, sk-s35` minus the long canary `sk-s28`); every
  generation uses a new seed prefix; validation = fresh prefix `val` on all 25 rated scenarios; held-out scenarios are never seen in training;
  `arena-*` and `d*` seeds already on disk are reserved for baselines.
- **Analysis plan:** paired difference per scenario × seed with a bootstrap 95% CI for V1; Wilson intervals for rates; winner's-curse control by re-evaluating the top 3
  of ~350 candidates on fresh seeds; report all numbers including negative results.
- **Budget (initial estimate, calibration decides):** one candidate = 20 training scenarios × (6 games vs the defender + 4 vs `pass`) = 200 games. Measured basis (survey): a
  22-scenario sweep without the three longest scenarios (`sk-s34`, `sk-s28`, `sk-s36`) costs ~235 core-seconds per 220 games vs `pass` (`lma-8`, ~4.9 s per game, is the fourth longest: queued early by ARN-003 but part of the sweep) (~1.1 s/game) and a live defender costs ~1.4×, so a candidate is ~260-300 core-seconds.
  Population 14 × 25 generations = 350 candidates ≈ 90-105 k core-seconds ≈ 25-29 core-hours ≈ 4.2-4.9 h at perfect parallelism on 6 workers, ≈ 5-6 h with the ~20% overhead to be measured. If the
  calibration shows more, reduce games per scenario or the training scenario list (to a subset of the 20, e.g. the headroom cells in it plus up to 6 canaries from it), not the acceptance criteria.

## Decisions

1. **Objective = frozen default H2 defender (a reacting opponent) + `pass`, not `pass` alone.** Alternatives: (a) `pass` only: 16 flat cells and ALL_IN already scores 0.92 vs 0.84, so the search would drift to recklessness; (b) R1 as the only opponent: R1 is a weaker target and
   would not transfer; (c) goal progress as a continuous term: rejected for v1 (new measurement feature, needs consent).
   Weights 0.6/0.4 keep both terms informative; a frozen default H2 keeps the target stationary.
2. **CMA-ES in TypeScript inside the arena.** Alternatives: Python `cma` (not available offline; adds a process hop; the evaluator is TypeScript);
   random search (needs more games for 22 dimensions); Bayesian optimisation (noisy, higher complexity). The core exposes ask/tell and a JSON state, so a Python driver can reuse it later.
3. **Gauntlet expander instead of `arena run`.** The CLI plays all pairs (about 2/3 wasted) and has no per-game result hook; `runTasks` is already a clean library entry.
4. **Self-describing variant spec.** Alternatives: register each variant (workers have no shared registry; per-thread state); `remote:` serving (single process, one HTTP round trip
   per decision, not parameterisable per request).
5. **Global vector only.** Per-scenario overrides would fit heterogeneity (sk-s31 wants ALL_IN, lma-4 wants caution) but change what `paramsHash` hashes and the bot; deferred.
6. **Stage split.** Defender genes (pCounterattackRatio, wPreserve, pDefFireEndBelow) are tuned later on a defender objective; shared fire/move genes move both seats, hence the V5 defender regression guard.
7. **Failure = loss, watchdog, cap 3000.** A degenerate vector can burn ~100 s in a long scenario; undetected hangs would stall a generation.

## Risks / Trade-offs

- Winner's curse and noise: mitigated by fresh-seed validation with 1000+ games and the calibration gate; accepted risk: the 0.05 threshold is about 3-5 SE of the paired difference at 1000 games (SE roughly 0.010-0.015, scaled from the survey's 0.02-0.03 per 250 games).
- Reduced headroom: only 9 scenarios are informative, a scenario holdout leaves little; the held-out check (V4) therefore has few games per scenario and is a guard, not a proof.
- Shared machine: other processes (dev server, emulators) inflate wall time; the 6-worker default and checkpoints bound the damage.
- Identity drift: a submodule bump changes every task key; the pin is fixed for the campaign and recorded.
- Silent passivity of a broken vector: planner errors are swallowed; the worker reply now carries the counters and flags candidates.
- Hash drift when integer genes are not rounded before hashing: handled in the decoder (TUN-001).

## Migration Plan

New code only (arena package, new subcommand); no data migration. The pin bump to fork `53dda1f` is its own commit. Delivery to the fork is a registry entry; rollback = remove the entry.

## Open Questions

- Is a night-long background run acceptable on this machine (the plan assumes 6 workers, 5-6 h)?
- Should a goal-progress term be added after v1 (needs the user's consent)?
