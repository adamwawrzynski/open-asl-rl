## ADDED Requirements

### Requirement: EVL-001 — Evaluation function
The bots package SHALL provide `evaluate(view, side, engine)` returning a number in [-1, 1] (the engine is used only to build the query
environment). For a finished game the value SHALL be +1 for the winner of `side`, -1 for its loser and 0 for a draw, taken from the
engine outcome. Otherwise the value SHALL be `clip(0.4 * P + 0.3 * M + 0.3 * A, -1, 1)`, with the fixed weights 0.4, 0.3, 0.3 and
three terms. Each term is built from a per-side quantity (defined below, always in [0, 1]); `P` and `A` are the quantity of `side`
minus the quantity of the opponent, and `M` is the opponent's loss fraction minus the side's own (stated directly, because a loss is bad):
- `P`: per-side goal progress `p`, the maximum over the roots of `buildGoalTree` for that side (progress in [0, 1], the roots are
  alternatives); `p` is 0 for a side without a goal tree. `P = p(side) - p(opponent)`;
- `M`: per-side loss fraction `l`, `squadEquivalentsLost` of that side divided by that side's initial squad equivalents (0 when the
  initial value is 0). `M = l(opponent) - l(side)`;
- `A`: per-side approach `a = 1 / (1 + d / 5)`, where `d` is the mean engine hex distance of the side's units to the nearest target
  hex of its victory conditions, over the side's personnel units (leaders included; guns, vehicles and markers excluded) that are on the
  map, not broken and not eliminated. Target hexes are the hexes among the `observeVictory` targets; targets that are not hexes are
  ignored. `a` is 0 when the side has no target hex or no such unit (this discontinuity is accepted: it is the same for both seats and
  a side without units is losing anyway). `A = a(side) - a(opponent)`.
The first version of this function used only `P`; its validity gate failed (pooled AUC 0.636, `experiments/M1-r3-eval-gate.md`) and it
is kept as `evaluateProgress(view, side, engine)` for reference; it returns the same difference `P` the first gate used. The weights and
constants of this requirement SHALL NOT be changed after records for the second gate have been generated.

#### Scenario: Antisymmetry
- **WHEN** a non-terminal view is evaluated for both sides
- **THEN** `evaluate(view, a, engine)` equals `-evaluate(view, b, engine)`

#### Scenario: Terminal states
- **WHEN** a finished game is evaluated
- **THEN** the winner's value is +1, the loser's -1, and a draw 0 for both sides

#### Scenario: Side without a goal tree or without target hexes
- **WHEN** a side has no goal tree or its victory conditions name no target hex
- **THEN** that side's `p` and `a` are 0 before the differences are taken, the value is computed from the remaining quantities, and no error is raised

#### Scenario: Weights and terms
- **WHEN** a view has the terms `P` 0.5, `M` 0.2 and `A` 0.4 (already differences) for a side
- **THEN** its value is 0.4 * 0.5 + 0.3 * 0.2 + 0.3 * 0.4

#### Scenario: Material sign
- **WHEN** the opponent has lost half of its initial squad equivalents and `side` none, and the other terms are equal
- **THEN** `M` is +0.5, and with the roles swapped it is -0.5

#### Scenario: Zero initial squad equivalents
- **WHEN** a side has no initial squad equivalents
- **THEN** its `l` is 0 and no division error occurs

#### Scenario: Retained first version
- **WHEN** `evaluateProgress` is called on any non-terminal view
- **THEN** it returns `P` (own progress minus the opponent's), the value the first gate used

### Requirement: EVL-002 — Purity
`evaluate` SHALL be a pure function of its arguments (the engine is stateless for this purpose): no random numbers, no clock, no state kept between calls, and no
mutation of the view. It SHALL be fast enough to call after every rollout (cost per call reported by the calibration).

#### Scenario: Same input, same value
- **WHEN** the same view and side are evaluated twice, with other evaluations in between
- **THEN** both values are bit-identical and the view is unchanged

### Requirement: EVL-003 — Predictive validity gate
Before any search bot is built on `evaluate`, its predictive validity SHALL be measured on game records of the perfect-information
scenarios (the 14 `SEARCH_SCENARIOS` listed in requirement SRC-001 of the `search-bots` capability), played by decided bots (not `random`
and not `pass`), on seeds that are disjoint from every training, calibration and validation seed and, for a repeated gate, from the seeds
of every earlier gate: for each record the value for the attacker is computed at the end of Player Turn 2 and of Player Turn 4 (when
the game lasts that long) and compared with the final winner; games without a winner (draws) and positions at which the game is already
finished are excluded from the AUC and counted in the report. The records SHALL cover at least 12 distinct seeds per scenario. The
pooled area under the ROC curve over both turns SHALL be at least 0.65; the per-scenario AUC SHALL be reported, and the confidence
interval SHALL be bootstrapped over clusters of (scenario, seed) because games sharing a seed are correlated. If the pooled AUC is below
0.65, the change SHALL stop with the result "evaluation not predictive" and no search bot SHALL be delivered. The gate was run once on
the progress-only evaluation (failed, 0.636, on 5 seeds per scenario); the user consented to exactly one repetition with the evaluation of
EVL-001 on fresh records, defined before those records were generated; a second failure ends the change with no further revision.

#### Scenario: Gate passes
- **WHEN** the pooled AUC is 0.70
- **THEN** the gate is marked passed and the per-scenario AUCs are listed

#### Scenario: Gate fails
- **WHEN** the pooled AUC is 0.58
- **THEN** the report states "evaluation not predictive" and the remaining search tasks are not run

#### Scenario: Cluster bootstrap
- **WHEN** the same cluster (scenario, seed) contributes many correlated rows
- **THEN** the interval is wider than a game-level bootstrap on the same rows would give
