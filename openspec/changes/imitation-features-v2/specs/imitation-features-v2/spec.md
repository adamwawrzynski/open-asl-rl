## ADDED Requirements

### Requirement: IMF-001 — Feature schema 2
The bots package SHALL provide `FEATURE_SCHEMA_V2 = 2` with `candidateFeaturesV2(view, action, side, engine)` returning `{ typeIndex, numeric }` and
`contextFeaturesV2(view, side, engine)`, with the name lists `CANDIDATE_FEATURE_NAMES_V2` and `CONTEXT_FEATURE_NAMES_V2`. Schema 2 SHALL be a strict superset of
schema 1: the first 11 candidate entries and the first 47 context entries are exactly those of `candidateFeatures` and `contextFeatures` of schema 1 (same
order, same values), `ACTION_TYPES`, `PHASES` and `DECISION_KINDS` are unchanged, and the schema 1 functions and constants stay exported and unchanged. The new
entries SHALL be appended, in this order, and defined as follows (a candidate is an action of `side` in the redacted `view` the bot sees; "goal hexes" are
the union of `goalHexesFor` of the Heuristic 2 planner over the non-achieved, non-veto leaves of the goal tree of the victory conditions of `side`, the same set for every candidate of the decision; "path cost" is the `cost` of `findPath` of
the Heuristic 2 planner with the threat map of `side`, capped at `PATH_COST_CAP` = 99, and "reachable" is its `reachable`):
- Candidate (group A, for an action with an end hex `to` of a step, else for its target hex, else 0 and `hasPath` 0):
  `hasPath` (1 when the action has a start and an end hex on the map and a goal hex exists); `pathCostEnd` (path cost from the end hex to the nearest
  goal hex); `pathCostDelta` (path cost from the stack's start hex minus `pathCostEnd`); `pathTurnsEnd` (`turnsNeeded` of `findPath` from the end hex, capped at `PATH_COST_CAP`; it may differ by one only where two paths of exactly equal cost have different MF);
  `goalReachable` (1 when the end hex reaches a goal hex); `stepCos` (the cosine between the step vector, start hex to end hex, and the vector start hex to
  the nearest goal hex BY HEX DISTANCE (not by path), both in Cartesian coordinates of the map; 0 for an action that is not a step); `targetThreat` (`ThreatMap.at` of the target hex);
  `targetFirers` (the number of `ThreatMap.sources` of the target hex); `targetTem` (the terrain effects modifier of the target hex as the rules' query gives
  it for a unit standing there; 0 off the map); `temDelta` (`targetTem` minus the same for the stack's start hex); `fireSeverity` (for a fire action,
  `expectedIftSeverity` of the shot's firepower at its range against the TEM of the target hex, the same function the threat map uses, with the schema 1 `firepower` and `range` rules (an ordnance or gun action uses the gun's `ife` at the threat map's default range); 0 for any other
  action); `friendsOnTarget` (own pieces on the target hex; only support weapons are excluded, as `enemyOnTarget` of schema 1, so guns, wrecks and the acting stack itself count); `enemiesAdjacent` (enemy pieces on the six hexes around the target hex);
  `targetX`, `targetY`, `startX`, `startY` (the target hex and the stack's start hex in map coordinates, minus the map's minimum and divided by the map's extent, in [0, 1]; 0 when absent).
- Candidate (group B, for the pieces the action names, or for the moving stack as in schema 1): `pinnedShare` and `brokenShare` (the fraction of the acting pieces
  that are pinned / broken, as `isPinned` / `isBroken`); `leaderPresent` (1 when a leader is among them); `stackSize` (the number of units on the start hex);
  `mfLeft` (the remaining movement factors of the moving stack, as the rules' `unit.mf` query minus the spent ones that `moveState` records, the minimum over the stack's units that are not stopped, for an action that names a unit of the stack; 0 when no move is
  in progress).
- Context (group C): `nOwnMovable` (own pieces on the map that are neither pinned nor broken); `nEnemyVisible` (enemy pieces in the view); both count pieces of every kind except weapons (counters of kind `sw`); `frontDist` (the smallest
  hex distance between an own and an enemy piece of the view, capped at 30; 30 when there is no enemy in the view or `side` has no piece on the map); `turnsLeft` (`scenario.turns - view.turn`,
  at least 0); `victoryFrac` (the mean over the victory observations of `side` of `min(1, current / required)` of their first metric; 0 when `side` has none or the
  rules cannot observe them; nested `all` / `any` observations count; a `required` of 0 or less counts as 1 and a hidden requirement as 0; the ratio is not inverted for a `<` or `<=` condition).
A piece that the action names and the view lacks keeps the schema 1 rule (`unknownPiece` 1, its piece-dependent entries 0). Every entry SHALL be finite. All functions
SHALL be pure: no random numbers, no clock, no mutation of the view, nothing observable kept between calls (a memo keyed by the immutable view object is allowed).

#### Scenario: Superset of schema 1
- **WHEN** the features of 30 positions of two search scenarios are computed with both schemas
- **THEN** the first 11 candidate entries and the first 47 context entries of schema 2 equal the schema 1 vectors, and `FEATURE_SCHEMA_V2` is 2 while `FEATURE_SCHEMA` is 1

#### Scenario: Shape and finiteness
- **WHEN** every legal action of 30 positions of two search scenarios is featurised with schema 2
- **THEN** every candidate vector has `CANDIDATE_FEATURE_NAMES_V2.length` finite entries, the context has `CONTEXT_FEATURE_NAMES_V2.length` finite entries and every type index is within the vocabulary

#### Scenario: Path cost separates steps that tie on progress
- **WHEN** a unit stands where two neighbouring hexes are both one hex closer to the goal in a straight line but only one of them leads round a wall to it
- **THEN** their `progress` entries are equal while their `pathCostEnd` and `pathCostDelta` entries differ and the step on the short path has the lower `pathCostEnd`

#### Scenario: Unreachable goal
- **WHEN** no path leads from the end hex of a step to a goal hex
- **THEN** `goalReachable` is 0, `pathCostEnd` is `PATH_COST_CAP` and no entry is infinite or NaN

#### Scenario: Threat and terrain of the target hex
- **WHEN** one candidate steps into a hex in an enemy stack's LOS and another into a hex without a firer
- **THEN** `targetThreat` and `targetFirers` are greater for the first, and `targetTem` and `temDelta` equal the rules' modifiers of the two hexes

#### Scenario: Unit state
- **WHEN** a move action names a stack of which one of two units is broken and a leader is among them
- **THEN** `brokenShare` is 0.5, `leaderPresent` is 1 and `stackSize` is 2

#### Scenario: Hidden piece
- **WHEN** a legal action names a piece that the redacted view does not contain
- **THEN** `unknownPiece` is 1 and the entries that depend on that piece are 0

#### Scenario: Purity
- **WHEN** the same view and action are featurised twice with other calls in between, once after the planner functions were called for another view
- **THEN** the results are identical and the view is unchanged

### Requirement: IMF-002 — Model and bot dispatch by feature schema
A model (IMP-002 of the archived R5 change) SHALL carry its `featureSchema` (1 or 2) and its input sizes. This GENERALISES the rule of IMP-002 that the model's schema and
feature names equal "the code's": they SHALL equal those of the schema the model names (schema 1: `FEATURE_SCHEMA` and the schema 1 lists; schema 2: `FEATURE_SCHEMA_V2` and the
schema 2 lists), and the loader SHALL accept both schemas and refuse any other value and any input size that does not match the name lists of the model's schema. The forward pass SHALL be unchanged (the sizes come from the model). The `imit` bot SHALL featurise
with the schema of the model it holds (a schema 1 model with `contextFeatures` / `candidateFeatures`, a schema 2 model with the schema 2 functions), so the rejected R5 student
plays exactly as before (same actions on the same views). `describe()` of `imit` SHALL include the schema (its `params` and so its hash); the arena spec string keeps naming the model file only (as in R5) and the schema is read from that file, so the run records carry it through `describe()`. The Python trainer SHALL read its
input sizes from the dataset manifest (no schema 1 constant), write the schema into the model, and a TypeScript / Python parity fixture SHALL exist for a schema 2
model with logits equal to within 1e-4 absolute, as for schema 1 (IMP-003). A model of one schema and a dataset of the other SHALL be refused by the gate.

#### Scenario: The R5 student is unchanged
- **WHEN** the schema 1 student of the R5 experiment plays 20 recorded decisions after this change
- **THEN** it chooses the same actions it chose before the change

#### Scenario: Schema mismatch refused
- **WHEN** a schema 2 model is loaded with a name list of schema 1 sizes, or the gate is given a schema 1 model and a schema 2 dataset
- **THEN** it is refused with a message naming both schemas, and nothing is scored

#### Scenario: Parity of a schema 2 model
- **WHEN** the parity fixture of a schema 2 model is scored by the TypeScript forward pass and by the Python model
- **THEN** all logits agree to within 1e-4 absolute

### Requirement: IMF-003 — Re-extraction from the stored R5 records
The extractor of IMD-003 of the archived R5 change SHALL take the feature schema as a parameter and, with schema 2, SHALL re-extract the dataset from the SAME stored training
records (`r5trn`, the records of the R5 experiment, identified by their run id and verified by their checkpoints as before), with the same teacher seat, the same
exclusions and the same split rule (clusters by scenario and base seed). The result SHALL have, sample for sample, the same decisions, the same recorded action
index, the same metadata and the same split as the R5 dataset (the numbers of games, samples, forced decisions, exclusions and the per-split counts SHALL equal those
of the R5 manifest); the manifest SHALL name `featureSchema` 2, the new name lists, the R5 dataset hash it was derived from and the engine commit. A mismatch
of any count with the R5 manifest SHALL stop the extraction and be reported (a defect of the replay or of the features, never accepted as data). No game is played.

#### Scenario: Same decisions as R5
- **WHEN** the stored records are extracted with schema 2
- **THEN** the games, samples, forced and excluded counts and the per-split counts equal the R5 manifest, and for 1000 sampled decisions the chosen index and metadata equal those of the R5 dataset

#### Scenario: Count mismatch stops
- **WHEN** a replay yields a different number of samples than the R5 manifest for the same games
- **THEN** the extraction is refused with the counts of both and writes no manifest

#### Scenario: Determinism
- **WHEN** the same records are extracted twice with schema 2
- **THEN** the outputs are byte-identical

### Requirement: IMF-004 — Checks before any training
`arena imitation-ceiling` SHALL report, for a dataset and a split, the separability ceiling: the expected top-1 of an oracle that, for every decision, picks uniformly at
random among the candidates whose (type index, numeric vector) is identical to the recorded one, over all decisions and per action type for the types with at
least 100 decisions. `arena imitation-featcost` SHALL report, on 2000 decisions drawn by a fixed seed from the training split and replayed to their views, the
median and p90 wall time of featurising one decision (context plus all candidates) with schema 2 and schema 1, with the machine load before and after, and the projected cost of
one game: the MEAN per-decision time (the median would understate it: a few large fire decisions with hundreds of candidates dominate a game's cost) multiplied by the median number of decisions per game of the R5 student arm (read from the R5 acceptance record). Both commands SHALL read only the TRAIN and VALIDATION splits (the test split of IMD-004 is opened once, by the gate of IME-002, and never before the model file is written, IMP-001);
the ceiling command SHALL refuse the test split always (it is not an option of the command). The experiment SHALL stop,
before any training, and report when any of these holds on the schema 2 dataset: the ceiling over all decisions of the VALIDATION split is below 0.90; the ceiling of `move.step` on
the VALIDATION split is below 0.85; the projected cost of one game is above 3.0 core-seconds (a margin under the PC3 limit, which for the teacher of this experiment, `mcts2` at 16 simulations as in R5, is 0.25 of its median, 4.2 core-seconds at the R5 measurement; PC3 itself is decided by the acceptance, not by this projection).
A ceiling is "below" a threshold when it is strictly smaller; a `move.step` with fewer than 100 decisions in the validation split counts as a FAILED condition (no ceiling can be stated); identity of two numeric vectors is exact equality of the stored values (0 and -0 are equal); the decisions per game of the projection include forced and fallback decisions, which makes the projection an upper bound. The thresholds are fixed here, before the result is known; they are not revised after the numbers are seen. The gate of IME-002 SHALL add the ceiling of the TEST split to its report (the gate is the single opening of the test split). A passing ceiling is a necessary condition (a feature
that only memorises a position also raises it) and not evidence of strength: IMF-005 decides.

#### Scenario: Ceiling arithmetic
- **WHEN** a synthetic dataset has decisions with 2 identical-vector candidates (one chosen), with all vectors distinct, and with 4 identical (one chosen)
- **THEN** the ceilings are 0.5, 1.0 and 0.25 for them and the overall ceiling is their decision-weighted mean

#### Scenario: Ceiling below the threshold stops
- **WHEN** the VALIDATION ceiling of `move.step` is 0.80
- **THEN** the command exits with the refusal code, names the failed condition and the threshold, and the run does not proceed to training

#### Scenario: Test split is not opened
- **WHEN** `arena imitation-ceiling` is asked for the test split
- **THEN** it refuses with the refusal code and reads no test-split sample

#### Scenario: Test ceiling in the gate report
- **WHEN** the gate of IME-002 runs on a schema 2 model
- **THEN** its report contains the ceiling of the test split, computed in the same single opening of that split

#### Scenario: Cost projection
- **WHEN** the mean featurisation time is 4 ms per decision and the student arm's median is 600 decisions per game
- **THEN** the projected cost is 2.4 core-seconds and the check passes; at 6 ms it is 3.6 and the check fails

### Requirement: IMF-005 — Experiment, acceptance and report
The experiment SHALL be one attempt: the schema 2 list is frozen by this specification and by the checkpoint that approves it; no entry is added, removed or redefined after
a ceiling, a gate or an acceptance number has been seen (a change of the list is a new change with a new schema number). The student SHALL be trained with the trainer
configuration of R5 (IMP-001: the same hyperparameters and seed; only the input sizes follow the manifest), gated with IME-002 (the same four baselines and thresholds, on the
schema 2 dataset and the same test split) and accepted with `validate --mode imitation` (IME-004) with the same checks PC1-PC7, thresholds, groups, arms, game counts and
precedence as R5, on fresh seeds with the prefix `r5bacc-` (at the same engine pin for every arm). `r5bacc-` is a FOURTH seed family next to the three of IME-001 (`r5trn-`, `r5cost`, `r5acc-`):
it SHALL be accepted only by the acceptance command (`arena validate --mode imitation` with this experiment's configuration, which names it as its acceptance prefix instead of `r5acc-`), and the
prefix guard of the arena SHALL reject it in every other command, SHALL reject `r5acc-`, `r5trn-`, `r5cost` and every prefix owned by another command in this acceptance, and SHALL refuse a
prefix equal to that of any earlier run. Delivery SHALL follow IME-005: the student is registered as `imit` only when the verdict is accepted
and its gain over the default Heuristic 2 attacker is at least 0.05 with the paired cluster interval above 0. The report SHALL contain the leaderboard per scenario
and side and overall as in R5, the ceilings of IMF-004, the cost pass, and a reference line of the R5 student taken from the R5 validation record (labelled as measured on
other seeds and not paired), and SHALL state that the result concerns the representation (the data, teacher, trainer and thresholds are those of R5) and the known weaknesses that
remain (the plan and preset of the teacher are not in the sample; compounding error; DAgger deferred). The R5 verdict "rejected" is not altered by this change.

#### Scenario: Frozen list
- **WHEN** the acceptance run starts
- **THEN** the model's feature name lists equal those of `FEATURE_SCHEMA_V2` committed at the approval of this specification, and the run refuses on a difference

#### Scenario: Fresh seeds
- **WHEN** the acceptance is planned with the seed prefix `r5acc-` or any prefix of the R5 data play or cost pass, or `r5bacc-` is given to the data-play or cost command
- **THEN** it is refused before any game is played

#### Scenario: Same protocol as R5
- **WHEN** the acceptance plan is printed
- **THEN** it has the same arms, group sizes (616 / 392 / 392) and checks PC1-PC7 with the same thresholds as the R5 plan

#### Scenario: Delivery only on a gain
- **WHEN** the verdict is accepted but the gain over the default Heuristic 2 attacker is below 0.05 or its interval includes 0
- **THEN** nothing is registered and the report says so
