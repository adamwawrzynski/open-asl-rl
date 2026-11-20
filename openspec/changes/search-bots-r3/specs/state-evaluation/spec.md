## ADDED Requirements

### Requirement: EVL-001 — Evaluation function
The bots package SHALL provide `evaluate(view, side, engine)` returning a number in [-1, 1] (the engine is used only to build the query environment of the goal tree): the root goal progress of `side` minus the
root goal progress of the opponent, both read from `buildGoalTree` (parameter-free, progress in [0, 1]) on the same view, clipped to
[-1, 1]. A side without a goal tree SHALL contribute progress 0. For a finished game the value SHALL be +1 for the winner of
`side`, -1 for its loser and 0 for a draw, taken from the engine outcome and not from the goal tree.

#### Scenario: Antisymmetry
- **WHEN** a non-terminal view is evaluated for both sides
- **THEN** `evaluate(view, a)` equals `-evaluate(view, b)`

#### Scenario: Terminal states
- **WHEN** a finished game is evaluated
- **THEN** the winner's value is +1, the loser's -1, and a draw 0 for both sides

#### Scenario: Side without a goal tree
- **WHEN** a side has no goal tree
- **THEN** its progress is taken as 0, the value equals minus the other side's progress, and no error is raised

### Requirement: EVL-002 — Purity
`evaluate` SHALL be a pure function of its arguments (the engine is stateless for this purpose): no random numbers, no clock, no state kept between calls, and no
mutation of the view. It SHALL be fast enough to call after every rollout (cost per call reported by the calibration).

#### Scenario: Same input, same value
- **WHEN** the same view and side are evaluated twice, with other evaluations in between
- **THEN** both values are bit-identical and the view is unchanged

### Requirement: EVL-003 — Predictive validity gate
Before any search bot is built on `evaluate`, its predictive validity SHALL be measured on existing game records of the
perfect-information scenarios (the 14 `SEARCH_SCENARIOS` listed in requirement SRC-001 of the `search-bots` capability), played by decided bots (not `random`), on seeds that are
disjoint from every training and validation seed: for each record the value for the attacker is computed at the end of Player Turn 2
and of Player Turn 4 (when the game lasts that long) and compared with the final winner. The pooled area under the ROC curve over
both turns SHALL be at least 0.65, and the per-scenario AUC SHALL be reported. If the pooled AUC is below 0.65, the change SHALL
stop with the result "evaluation not predictive" and no search bot SHALL be delivered.

#### Scenario: Gate passes
- **WHEN** the pooled AUC is 0.70
- **THEN** the gate is marked passed and the per-scenario AUCs are listed

#### Scenario: Gate fails
- **WHEN** the pooled AUC is 0.58
- **THEN** the report states "evaluation not predictive" and the remaining search tasks are not run
