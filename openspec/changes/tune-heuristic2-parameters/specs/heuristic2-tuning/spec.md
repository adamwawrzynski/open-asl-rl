## ADDED Requirements

### Requirement: TUN-001 — Search space and decoding
The tuner SHALL read a search space (genes with bounds, `linear` or `log` scale, optional integer flag, and a map of fixed
parameters) and SHALL decode a point of the unit cube into an override vector: log scale maps 0 and 1 to the bounds, integer
genes are rounded, values are clamped to the bounds, and every decoded vector SHALL be validated (ARN-001) before dispatch. Two
points that decode to the same merged vector SHALL share one parameter hash and be evaluated once. The default Stage A space
SHALL contain exactly these 22 searched genes, with the bounds of the survey table (`experiments/M1-r2b-survey.md`):
`wPathExposure, wPathCover, pStopThreat, wUrgency, pAllInTurns, pManeuverSurplus, pMinSupportShare, pBlockerRangeFactor,
pSpareTargets, pSwitchMargin, fireEndBelow, wBreak, wPin, wKill, wBlocker, wHolder, wOtherTarget, pAlreadySuppressed, wKillVp,
wFireOpportunity, wVetoRisk, wLossRatio`. Every other field (including the defender-only `pCounterattackRatio`, `wPreserve`,
`pDefFireEndBelow`, and `pDefKeepAchieved`) SHALL be fixed at its default.

#### Scenario: Scale mapping
- **WHEN** a log gene with bounds [0.5, 16] is decoded at 0 and 1
- **THEN** the results are 0.5 and 16

#### Scenario: Integer rounding and dedupe
- **WHEN** two points differ only below the integer rounding of an integer gene
- **THEN** they decode to the same vector, hash and are evaluated once

#### Scenario: Fixed fields are never searched
- **WHEN** a vector is decoded
- **THEN** `pDefKeepAchieved`, `maxActionsPerPhase` and every other fixed field equal their default values

### Requirement: TUN-002 — Composite objective
A candidate's objective SHALL be the weighted sum of its attacker win rates against (a) the frozen default Heuristic 2
defender (a reacting opponent; weight 0.6) and (b) the `pass` defender (weight 0.4), averaged over the training scenarios.
The weights are fixed. The initial games per training scenario are 6 against the defender and 4 against `pass`; the calibration
(TUN-005) MAY change these game counts and MAY replace the training scenario list below by a subset of it (never by a scenario
outside it, and never by one of the held-out scenarios), and the final values SHALL be recorded in the committed evaluation
config before the campaign starts. All candidates of one generation SHALL play the same seeds (`tune-g<generation>`) so that
they are compared on common random numbers. A candidate with any swallowed planner error or fire-outcome error SHALL be flagged,
receive objective -1 and be logged. The rated scenarios are the 27 playable Starter Kit scenarios minus `lma-5` and `sk-s32` (25 scenarios). The training scenarios
SHALL be the rated scenarios minus the held-out scenarios (`sk-s34`, `sk-s36`, `lma-10`, `sk-s35`) and minus the long canary
`sk-s28`, i.e. by default exactly these 20: `demo-armor, demo-crossroads, demo-gun-line, demo-jungle, demo-pacific, lma-2, lma-4, lma-6,
lma-7, lma-8, lma-9, sk-s7, sk-s8, sk-s17, sk-s18, sk-s19, sk-s29, sk-s30, sk-s31, sk-s33`.

#### Scenario: Objective arithmetic
- **WHEN** a candidate wins 3 of 6 games against the defender and 4 of 4 against `pass` in one training scenario
- **THEN** its objective for that scenario is 0.6 × 0.5 + 0.4 × 1.0 (the objective is the mean of the scenario values)

#### Scenario: Failed games
- **WHEN** a game fails
- **THEN** it lowers the candidate's win rate and never its game count

#### Scenario: Flagged candidate
- **WHEN** a candidate triggers a swallowed planner error
- **THEN** its objective is -1 and it is marked flagged in the history

### Requirement: TUN-003 — CMA-ES core
The tuner SHALL include a (μ/μ_w, λ)-CMA-ES with ask/tell interface operating in the unit cube. The core MAXIMISES the fitness
it is told (higher is better, as the objective of TUN-002, where a flagged candidate's -1 is the worst value); benchmark functions
that are minimised are told their negation, with a seeded random number
generator (never `Math.random`), reflection at the bounds, and a serialisable state. Restoring a serialised state SHALL
reproduce exactly the populations of an uninterrupted run.

#### Scenario: Benchmarks
- **WHEN** the core minimises the sphere (dim 5) and a 1e4-conditioned ellipsoid (dim 5)
- **THEN** it reaches below 1e-6 and 1e-3 respectively within its generation limits

#### Scenario: Determinism and resume
- **WHEN** a run is serialised after generation k and restored
- **THEN** all later populations are bit-identical to the uninterrupted run

#### Scenario: Bounds
- **WHEN** the core samples any population
- **THEN** every coordinate lies in [0, 1]

### Requirement: TUN-004 — Resumable tuning run with provenance
`arena tune` SHALL write after every generation, atomically, a state file, append every candidate (vector, hash, objective,
per-opponent and per-scenario wins, failed games, flag) to a history file, keep each generation's game records in its own
directory, and keep the best vector with its merged 41-field parameters and hash. A run restarted with `--resume` SHALL continue
at the next generation with populations identical to an uninterrupted run. The run SHALL record the command, the git commit and
dirty-diff hash of both repositories, the pinned engine commit, the search space, the evaluation config and the host. The first
population SHALL contain the default vector and the `ALL_IN` probe. MLflow logging SHALL go only to a local server; an
unreachable server SHALL NOT abort the run (pending data is queued on disk).

#### Scenario: Resume equals uninterrupted
- **WHEN** a run is interrupted during generation 3 and resumed
- **THEN** its history equals that of an uninterrupted run

#### Scenario: Atomic state
- **WHEN** a write of the state file is interrupted
- **THEN** the previous complete state file remains valid

#### Scenario: Probes in the first generation
- **WHEN** the first population is asked
- **THEN** it contains the default vector and the `ALL_IN` probe (clamped to the bounds)

#### Scenario: MLflow down
- **WHEN** the local MLflow server is unreachable
- **THEN** the run completes and the metrics are queued in a pending file

### Requirement: TUN-005 — Calibration gate
Before any campaign the default vector SHALL be evaluated 5 times under the Stage A evaluation config with 5 different seed
prefixes, and the objective mean, standard deviation, wall time and core-seconds per candidate SHALL be reported; the `ALL_IN` probe
SHALL be evaluated once under the same config. The campaign
size (population, generations, games per scenario) SHALL be chosen so that the estimated wall time at 6 workers does not exceed
6 hours, using the parallel efficiency and core-seconds per candidate measured in the calibration (not a perfect-parallelism assumption). If the standard deviation of the default's objective at the affordable game count exceeds 0.03, the campaign SHALL NOT start.

#### Scenario: Gate on noise
- **WHEN** the measured standard deviation of the default's objective is 0.04
- **THEN** the controller stops and reports instead of starting the campaign

### Requirement: TUN-006 — Campaign stopping rules
A campaign SHALL stop at its generation budget, or when the best objective has not improved by at least 0.01 over 8
generations, or when more than 5% of its games failed. The campaign report SHALL list the objective curve, the five best vectors
as deltas from the default, the genes that moved, and per-scenario wins of the best versus the default.

#### Scenario: Plateau
- **WHEN** the best objective improved by less than 0.01 in the last 8 generations
- **THEN** the campaign stops and reports the reason

### Requirement: TUN-007 — Acceptance validation
A tuned vector SHALL be accepted only if all of the following hold on fresh seeds (`val-*`) disjoint from the training seeds
and paired against the default vector on the same seeds: V1 attacker vs the frozen default H2 defender over the 25 rated
scenarios with at least 1000 games improves the win rate by at least 0.05 with a paired 95% confidence interval above 0; V2
attacker vs `pass` (at least 500 games) is not lower than the default by more than 0.02; V3 on each of the 16 canary
scenarios (those the default wins 10 of 10 plain-seed games vs `pass`), played with 10 plain and 10 mirrored fresh seeds
(20 games), the tuned vector wins at most 2 fewer games than the default does on the same seeds; V4 the held-out scenarios (`sk-s34`,
`sk-s36`, `lma-10`, `sk-s35`, at least 200 games) are not worse than the default; V5 the tuned bot as defender vs the default H2
attacker (at least 500 games) loses at most 0.03 win rate versus the default defender and its own casualty VP and enemy
broken-unit counts do not worsen by more than 10%; V6 attacker vs `random` is not lower than the default by more than 0.03
with zero swallowed errors and no capped game. If no candidate passes, the result SHALL be reported as "no accepted improvement" with the numbers.

#### Scenario: Reject on a canary
- **WHEN** a candidate gains 0.06 on V1 but loses 4 of 20 wins on a canary scenario
- **THEN** it is rejected

#### Scenario: Accept
- **WHEN** a candidate passes V1 to V6
- **THEN** the validation report marks it accepted and names the vector and its hash

### Requirement: TUN-008 — Frozen engine and delivery
The engine commit SHALL be pinned for the whole campaign and SHALL NOT be bumped between calibration, campaign and validation
(the delivery commit in the fork adds only a registry entry on top of the pinned commit, so a later pin bump to it does not change
the engine behaviour under the tuned vector);
the bot logic and game rules SHALL NOT be edited by this change. An accepted vector SHALL be delivered to the fork only as a
registry bot with id `heuristic2-t1`, name "Heuristic 2.2 (tuned)", version `2.2`, whose `describe().params` equal the tuned
vector and whose hash differs from `heuristic2`; it SHALL be listed after `heuristic2` and before `heuristic2-v20`. A leaderboard run including it
SHALL follow.

#### Scenario: Tuned bot identity
- **WHEN** the registry is read after delivery
- **THEN** `heuristic2-t1` exists with the tuned parameters and a hash different from `heuristic2`

#### Scenario: No logic edits
- **WHEN** the delivery diff in the fork (a separate commit from the arena changes of `arena-variant-gauntlet`, which live in the RL repository) is reviewed
- **THEN** it touches only the registry entry, the tuned vector constant and their test
