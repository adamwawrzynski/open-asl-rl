## Why

Heuristic 2 attacks well against a passive opponent (81% vs `pass`, R1: 13%) but only wins 32-38% against a live defender, and
its 41 hand-set parameters have never been tuned: 9 of 25 rated scenarios still have headroom (sk-s31 0/10, sk-s33 0/10, lma-4,
lma-10, sk-s30, sk-s35, sk-s28 ...). The next rung of the experiment ladder (R2, "tune the heuristic with an evolution
strategy, judged by the leaderboard") needs a reproducible tuning harness and a pre-registered protocol, so that any gain is real
(not seed overfit or winner's curse) and the tuned bot can be offered to players and used as a difficulty level.

## What Changes

- The arena can evaluate a **parameter variant** of Heuristic 2 given only a self-describing bot spec (no registry entry), in
  parallel workers, with every game still recording bot name, parameters and parameter hash.
- A **gauntlet** task expander plays a candidate only on the attacker side of every scenario against chosen opponents (no
  self-play, no trivial defender games), with a per-game watchdog and exact failure accounting.
- A **tuning run** (`arena tune`): CMA-ES over a bounded search space, a composite objective (live defender + passive
  opponent), generation checkpoints, exact resume, full provenance of both repositories and local MLflow logging.
- A **pre-registered experiment protocol**: calibration of noise and cost first, a bounded campaign with stopping rules, and a
  validation on fresh seeds, canary scenarios, held-out scenarios and the defender seat; only a vector that passes all
  acceptance criteria is delivered.
- Delivery of an accepted vector as a new selectable bot (`heuristic2-t1`) in the fork, then a leaderboard re-run.

Non-goals: changing bot logic or game rules; per-scenario or per-side parameter overrides; tuning the defender parameters
(a later stage); a Python tuner; training any learned model.

## Capabilities

### New Capabilities
- `arena-variant-gauntlet`: variant bot specs, attacker mapping, gauntlet task expansion, watchdog and failure accounting in the arena.
- `heuristic2-tuning`: search space, objective, CMA-ES, resumable tuning runs with provenance, calibration, campaign limits, acceptance validation and delivery of the tuned bot.

### Modified Capabilities
<!-- none: no OpenSpec specs exist yet in this repository -->

## Impact

- RL repository `open-asl-rl`: `packages/arena/src/{variant,attacker,gauntlet,pool,worker,play,tasks,cli}.ts`, new `packages/arena/src/tune/`, tests, `experiments/tune/*.json`, `reports/`.
- Fork `open-asl`: only a registry entry and a test at the end (`packages/bots`), after acceptance; bot logic and rules stay untouched.
- Compute: roughly 5-6 hours of background work on 6 workers (measured in calibration); the machine is shared with the dev server.
- Source documents: `experiments/M1-r2b-survey.md`, `experiments/M1-plan-E-r2b-tuning.md` (fork, untracked).
