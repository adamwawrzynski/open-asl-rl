## ADDED Requirements

### Requirement: VAL-001 — Feature vector
The bots package SHALL provide `valueFeatures(view, side, engine)` returning a vector of finite numbers in a fixed, named order
(`VALUE_FEATURE_NAMES`). Features SHALL be taken from the point of view of the **attacker of the scenario**, a seat fixed for the whole game: the
side of the first victory condition of the scenario that names a side, else the side that moves first (the rule of the R3 gate's
`attackerOf`); it is NOT the side whose Player Turn it is, which alternates. `side` does not change the features (it only serves as
the attacker when that rule names no seat of the view). The vector SHALL contain at least: the three terms `P`, `M`, `A` of EVL-001
for the attacker (the bots package exposes them as `evaluationTerms`); the six per-side quantities `p`, `l`, `a` of EVL-001 for the
attacker and for the defender (exposed as `sideQuantities`); the turn divided by the scenario's last turn (in [0, 1], 0 when the scenario has no turn limit); the attacker's share of the remaining squad
equivalents (attacker's remaining divided by the sum of both sides' remaining, 0.5 when the sum is 0; the per-side remaining fraction is
1 - `l`, so it is not repeated); and a one-hot group of the scenario among the 14
`SEARCH_SCENARIOS` (all zeros for any other scenario). Computing the features SHALL NOT mutate the view and SHALL NOT use random
numbers or a clock.

#### Scenario: Fixed order and finiteness
- **WHEN** features are computed for any non-terminal view of a search scenario
- **THEN** the vector has exactly `VALUE_FEATURE_NAMES.length` entries, every one finite, in the order of the names

#### Scenario: Attacker point of view
- **WHEN** features are computed for the same view with `side` set to each seat
- **THEN** the two vectors are identical

#### Scenario: Scenario group
- **WHEN** features are computed in `sk-s7` and in a scenario outside the 14
- **THEN** exactly the `sk-s7` one-hot entry is 1 in the first, and all one-hot entries are 0 in the second

#### Scenario: Terms of the first evaluation
- **WHEN** features are computed for a view
- **THEN** the entries named `P`, `M`, `A` equal `evaluationTerms(view, attacker, engine)`

### Requirement: VAL-002 — Learned evaluation
The bots package SHALL provide `evaluateLearned(view, side, engine, model)` returning a number in [-1, 1]. For a finished game it SHALL
return +1 for the winner of `side`, -1 for its loser and 0 for a draw from the engine outcome, as `evaluate` does. Otherwise, with `p`
the model's probability that the attacker wins the view, the value SHALL be `2p - 1` for the attacker and `1 - 2p` for the defender.
It SHALL be a pure function of its arguments: no random numbers, no clock, no state kept between calls, no mutation of the view or of
the model.

#### Scenario: Antisymmetry
- **WHEN** a non-terminal view is evaluated for both sides
- **THEN** `evaluateLearned(view, a, engine, model)` equals `-evaluateLearned(view, b, engine, model)` exactly

#### Scenario: Terminal states
- **WHEN** a finished game is evaluated
- **THEN** the winner's value is +1, the loser's -1 and a draw 0 for both sides, whatever the model

#### Scenario: Probability to value
- **WHEN** a model gives the probability 0.75 for the attacker
- **THEN** the attacker's value is 0.5 and the defender's -0.5

#### Scenario: Same input, same value
- **WHEN** the same view, side and model are evaluated twice with other evaluations in between
- **THEN** both values are bit-identical and neither the view nor the model has changed

### Requirement: VAL-003 — Model artifact and loader
A model SHALL be a JSON document with: `schema` (an integer version), `featureNames` (the ordered names it was trained on), per-feature
`mean` and `scale` (standardisation, a scale of 0 stored as 1), `weights`, `bias`, and `provenance` (the hash of the training data, the
seed prefix and number of games, the number of rows, the regularisation, the trainer commit, the engine pin). `loadValueModel(json)`
SHALL return a model and SHALL throw a descriptive error when the schema is unknown, the feature names differ from `VALUE_FEATURE_NAMES`
in content or order, or any array length or number is not as declared. A model SHALL have a stable hash (`paramsHash` of its canonical
JSON) usable in bot specs and reports.

#### Scenario: Feature list mismatch
- **WHEN** a model whose feature names are a permutation of `VALUE_FEATURE_NAMES` is loaded
- **THEN** loading throws and names the first differing feature

#### Scenario: Unknown schema or bad length
- **WHEN** a model with an unknown `schema` or a `weights` array of the wrong length is loaded
- **THEN** loading throws and no model is returned

#### Scenario: Stable hash
- **WHEN** the same model JSON is loaded twice, with its keys in another order the second time
- **THEN** both models have the same hash

### Requirement: VAL-004 — Training data
The RL repo SHALL provide an extractor that replays recorded games of decided bots (not `random`, not `pass`) and writes one row per
Player Turn end (the position after a Player Turn finished, for every turn from 1 up to the last turn played, excluding the
position after the game result) with: scenario, seed, mirror, turn, the feature vector, the attacker's final result (1 the attacker
won, 0 the defender won; games without a winner are excluded and counted). Every replay SHALL check the engine checkpoint hashes and
the result of the record, and a game that does not match SHALL be excluded and counted, never silently used. Rows SHALL be split by
`(scenario, seed)` cluster (all rows of a cluster in one split) into train, validation (selection of the regularisation) and test; the
test split SHALL be the rows of the second R3 gate (`runs/r3-gate2`, seed prefix `gate`): every Player Turn end of those records is a
test row, of which the Player Turn 2 and 4 rows are the ones EVL-003 scores (the predictive gate of VEX-002 reports those, as EVL-003 does,
and all rows as an extra), and no train or validation row SHALL share a seed with it. The extractor SHALL report the numbers of games, rows, exclusions and clusters per split and per scenario.

#### Scenario: One row per Player Turn end
- **WHEN** a game that ended during its fifth Player Turn is extracted
- **THEN** it yields four rows with turn indices 1 to 4 (the position that ends the fifth Player Turn is the finished position and gives no row), all with the same label

#### Scenario: Cluster split
- **WHEN** rows of both mirror variants of one seed in one scenario are split
- **THEN** all of them are in the same split

#### Scenario: Test split is the second gate
- **WHEN** the splits are built
- **THEN** every test row comes from `runs/r3-gate2`, and no train or validation row has a seed that appears there

#### Scenario: Mismatching replay
- **WHEN** a replay's checkpoint hash or result differs from the record
- **THEN** the game yields no rows and is counted in the exclusions

### Requirement: VAL-005 — Training procedure
The trainer SHALL fit an L2-regularised logistic regression (standardised features, bias unpenalised) to the training rows by a
deterministic optimiser (no random initialisation, no random shuffling: the same rows give the same weights bit-for-bit). The
regularisation strength SHALL be chosen from a fixed list recorded in the config by the lowest log-loss on the validation split only; the
test split SHALL NOT be read before the model is written. The trainer SHALL write the model of VAL-003 with its provenance and report the
log-loss and the AUC on train and validation per scenario.

#### Scenario: Determinism
- **WHEN** the trainer is run twice on the same rows
- **THEN** the two models are identical byte for byte

#### Scenario: Recovers a planted signal
- **WHEN** rows are generated whose label depends only on a known linear combination of two features
- **THEN** the fitted weights of those two features have the planted signs and the other weights are smaller in magnitude

#### Scenario: Regularisation chosen on validation only
- **WHEN** the trainer picks the regularisation from the list
- **THEN** the choice is the one with the lowest validation log-loss, and a test split that is not provided does not change the result

### Requirement: VAL-006 — `mcts2` value option
`Mcts2Config` SHALL accept an optional `value` (a loaded model); the arena spec `mcts2+<base64url JSON>`
SHALL accept the path of a model JSON file as `value` (the model hash is part of the bot's description and of its parameter hash). When `value` is absent play SHALL be bit-identical to the `mcts2` of R3 (same decisions, same
search statistics). When present, every rollout SHALL be valued by `evaluateLearned` for the bot's seat in place of `evaluate`;
`opponentTurns` SHALL then be allowed to be 0 for a search of one own Player Turn (`depthTurns` 1; the rollout ends at the end of the own
segment; 0 with `depthTurns` 2 is rejected at construction, as a second level needs an opponent turn between the segments); without `value` the validation of
`opponentTurns` SHALL be exactly R3's (its code accepts a whole number of at least 1 only), so 0 is rejected. Search scenarios, fallbacks, determinism, dice seeding and search statistics SHALL be unchanged. A model whose loading
fails SHALL make the bot's construction fail, never fall back to `evaluate` silently.

#### Scenario: Identity without value
- **WHEN** `mcts2` is played without `value` on the games of the R3 identity test
- **THEN** its actions equal those of R3's `mcts2` exactly

#### Scenario: Value changes the valuation only
- **WHEN** `mcts2` is played with `value` and `sims` 0
- **THEN** its actions equal plain Heuristic 2's (no search is made, so the value is never called)

#### Scenario: Zero opponent turns
- **WHEN** `opponentTurns` 0 is configured with `value` and without it
- **THEN** the first is accepted and plays, the second is rejected with a clear message

#### Scenario: Zero opponent turns with two own turns
- **WHEN** `opponentTurns` 0 and `depthTurns` 2 are configured with `value`
- **THEN** constructing the bot throws with a clear message

#### Scenario: Broken model
- **WHEN** the configured model fails to load
- **THEN** constructing the bot throws and no game is started

### Requirement: VAL-007 — Declared amendments of the R3 requirements
R3's requirements are not yet canonical (change `search-bots-r3` is pending), so this change cannot MODIFY them; it declares here
exactly which clauses it amends, and at its archive these amendments SHALL be applied as MODIFIED requirements against the canonical R3
specs (R3 is archived first). The amendments are: (a) SRC-005: the rollout value is `evaluate` of EVL-001 unless the configuration has a
`value`, in which case it is `evaluateLearned` (VAL-002); (b) SEA-001 and SRC-008: `value` is a known key of the `mcts2` configuration (a
model file path in an arena spec, a loaded model in the bot's configuration), absent by default, and every other key is still rejected as unknown; (c) SRC-007: `describe()` of an
`mcts2` with a `value` SHALL list the model hash and schema, and the parameter hash of that bot SHALL include the model hash; a bot
without `value` has the same `describe()` and parameter hash as in R3; (d) SRC-005: `opponentTurns` 0 is allowed when `value` is set
(VAL-006). Nothing else of R3's requirements is changed.

#### Scenario: Spec with a value key
- **WHEN** a spec `mcts2+<base64url {"value": "<model file path>"}>` is resolved
- **THEN** it resolves to an `mcts2` with that model, while a spec with any other unknown key is still rejected naming the key

#### Scenario: Hashes without value
- **WHEN** an `mcts2` without `value` is built
- **THEN** its `describe()` and parameter hash equal those of R3's `mcts2` with the same configuration

#### Scenario: Describe with value
- **WHEN** an `mcts2` with a `value` describes itself
- **THEN** `describe()` lists the model hash and schema, and two bots differing only in the model have different parameter hashes
