## ADDED Requirements

### Requirement: IMD-001 — Action key and decision sample
The bots package SHALL provide `actionKey(action)`: the canonical JSON (sorted keys, as the engine's `canonicalJson`) of the action
WITHOUT its `decisionId` and `side` fields, so that the same logical action has the same key in every position and every replay. It SHALL
provide `decisionSample(engine, state, side)` returning `{ view, legal, keys }` where `legal` is `engine.legalActions(state, side)` of the
TRUE state, `view` is `redactState(engine, state, side)` and `keys` are the action keys in the order of `legal`. Two actions of one legal list
with the same key SHALL be reported as a collision (the sample is excluded and counted by the extractor, never silently merged).

#### Scenario: Stable key
- **WHEN** the same action is submitted in two different games, with different `decisionId` values
- **THEN** its two keys are equal

#### Scenario: Key distinguishes actions
- **WHEN** two legal actions differ in the unit list, the target or the type
- **THEN** their keys differ

#### Scenario: Legal list from the true state
- **WHEN** a decision sample is taken in a scenario whose view hides a piece that appears in a legal action
- **THEN** `legal` still names it (it comes from the true state), `view` does not contain it, and no error is raised

#### Scenario: Collision
- **WHEN** a legal list contains two actions with the same key
- **THEN** the sample reports the collision

### Requirement: IMD-002 — Action vocabulary and features
The bots package SHALL provide a versioned action-type vocabulary `ACTION_TYPES` (an ordered list of the engine action `type` strings
registered by the rules, index 0 reserved for "other"; any type not in the list maps to 0) and the version `FEATURE_SCHEMA` (an integer,
bumped whenever any list below changes). It SHALL provide `candidateFeatures(view, action, side, engine)` returning `{ typeIndex, numeric }`
with `numeric` a vector of finite numbers in the fixed order of `CANDIDATE_FEATURE_NAMES`, and `contextFeatures(view, side, engine)`
returning a vector in the fixed order of `CONTEXT_FEATURE_NAMES`. The context vector SHALL contain the features of VAL-001 of the R4 change
(`valueFeatures`, UNCHANGED: they stay from the point of view of the scenario attacker and do not depend on `side`, exactly as VAL-001 requires), a
`sideIsScenarioAttacker` flag (1 when the acting `side` is the scenario attacker, so the network learns the role from this flag and not from a
re-expressed vector), a one-hot of the game phase (RPh, PFPh, MPh, DFPh, AFPh, RtPh, APh, CCPh, setup, other), a one-hot
of the kind of the current decision (the decision kinds that the engine's rules register for the 14 search scenarios, found by a static walk over the engine's rule registry: 10 at the engine pin of this change, so 11 entries with "other", never by counting
recorded games and never from the `r3-gate2` records or any test-split sample, and "other"; the list and how it was derived are written into the code and into `FEATURE_SCHEMA` by task 2.4 and printed in the dataset manifest). The turn fraction is already an entry of `valueFeatures` and is not repeated.
The candidate numeric vector SHALL contain at least: the number of units and of support weapons named by the action; whether the action is
`endPhase`; the hex distance from the action's target hex (or end hex of a step) to the nearest target hex of the acting side's victory
conditions (0 when it has none); the same distance for the acting unit(s) before the action and the difference (the progress towards the
objective); the number of enemy pieces on the target hex; the summed firepower of the acting units (from the counter definitions); and the
range to the target. A feature that cannot be computed because the action names a piece that is absent from the redacted view SHALL be 0
(and a flag `unknownPiece` SHALL be 1), never an error. All functions SHALL be pure: no random numbers, no clock, no mutation of the view.

#### Scenario: Fixed shape and finiteness
- **WHEN** the features of every legal action of 30 positions of two search scenarios are computed
- **THEN** every candidate vector has `CANDIDATE_FEATURE_NAMES.length` finite entries, the context vector has `CONTEXT_FEATURE_NAMES.length` finite entries and every type index is within the vocabulary

#### Scenario: Unknown type
- **WHEN** an action with a type that is not in `ACTION_TYPES` is featurised
- **THEN** its type index is 0 and no error is raised

#### Scenario: Acting side
- **WHEN** the context of the same view is taken for each of the two sides
- **THEN** the `valueFeatures` part is identical for both (as VAL-001 requires), the `sideIsScenarioAttacker` flags are 1 and 0, and every other entry is equal

#### Scenario: Progress towards the objective
- **WHEN** a unit steps one hex closer to the nearest target hex
- **THEN** the candidate's progress feature is +1, and -1 for a step away

#### Scenario: Hidden piece in an action
- **WHEN** a legal action names a piece that the redacted view does not contain
- **THEN** its piece-dependent features are 0 and `unknownPiece` is 1

#### Scenario: Purity
- **WHEN** the same view and action are featurised twice with other calls in between
- **THEN** the results are identical and the view is unchanged

### Requirement: IMD-003 — Decision extraction from records
The fork SHALL provide an extractor that replays recorded games (verified replays as in VAL-004 of the R4 change: engine checkpoint
hashes and result checked; a mismatching game is excluded and counted) and writes one sample per decision of the TEACHER seat, where the
teacher seat is the seat whose bot id matches the configured teacher id. A sample holds: the context vector, the candidate vectors (type index
and numeric) in the order of `legal`, the index of the recorded action in `legal` (found by `actionKey`), and metadata (scenario, seed,
mirror, turn, decision index, side, action type). Decisions with a single legal action SHALL NOT produce a sample (counted as forced).
A recorded action that is not in the regenerated legal list SHALL exclude the game and be counted as `chosen not legal` (this means a
replay or featurisation defect, never silently dropped). This extractor reuses the replay verification of VAL-004 of the R4 change but produces per-decision samples of the teacher seat, where VAL-004 produces per-Player-Turn value rows; the two outputs are separate. Only the 14 `SEARCH_SCENARIOS`, only decided games and only records whose
seats are both decided bots (neither `random` nor `pass`) are used; every other game is counted under its own exclusion reason. The extractor
SHALL report games, samples, forced decisions and exclusions per scenario and in total, and its output SHALL be byte-identical for the same records.

#### Scenario: One sample per non-forced teacher decision
- **WHEN** a game with 100 teacher actions of which 30 had a single legal action is extracted
- **THEN** it yields 70 samples, each with the recorded action's index inside its legal list, and 30 are counted as forced

#### Scenario: Only the teacher seat
- **WHEN** a game between the teacher and another bot is extracted
- **THEN** no sample comes from the other seat

#### Scenario: Chosen action not legal
- **WHEN** a recorded action is absent from the regenerated legal list
- **THEN** the game yields no samples and is counted as `chosen not legal`

#### Scenario: Exclusions are counted
- **WHEN** records with a `pass` seat, a scenario outside the 14, no winner, or a mismatching checkpoint are extracted
- **THEN** each is excluded and counted under its own reason

#### Scenario: Determinism
- **WHEN** the same records are extracted twice
- **THEN** the outputs are byte-identical

### Requirement: IMD-004 — Dataset format
The dataset SHALL be written as shards of flat little-endian binary files plus a `manifest.json`, the only interface between the TypeScript side
and the Python trainer. The manifest SHALL hold: `schema` 1, `FEATURE_SCHEMA`, the vocabulary (`ACTION_TYPES`), the context and candidate feature
names, the counts (samples, candidates, per split and per scenario), the shard list with sha256 of every shard, the teacher id and spec, the
seed prefixes, the split rule and the engine pin. Each sample SHALL be stored as: its candidate count `n` (uint32), the context vector (float32),
then `n` candidates of one uint16 type index and the float32 numeric vector, then the chosen index (uint32) and a uint32 metadata record
(scenario index in the 14, seat flag, mirror flag, turn). The split into train, validation and test SHALL be by `(scenario, baseSeed)` cluster
(FNV-1a 32 of `scenario|baseSeed` modulo 10: 0 is test, 1 is validation, the rest train), recorded in the manifest and in a per-sample split byte.
A reader in TypeScript and one in Python SHALL decode the same shard to identical values.

#### Scenario: Round trip
- **WHEN** a dataset is written by the TypeScript writer and read by the TypeScript reader
- **THEN** every sample is recovered exactly

#### Scenario: Python reads the TypeScript dataset
- **WHEN** a small fixture dataset written by the TypeScript writer is read by the Python reader
- **THEN** the counts, a checksum of all feature values and the chosen indices equal those of the TypeScript reader

#### Scenario: Cluster split
- **WHEN** samples of both mirrors of one seed and of all turns of a game are split
- **THEN** all of them are in the same split, and the manifest counts per split equal the counts found by reading the shards

#### Scenario: Tamper detection
- **WHEN** a shard differs from the sha256 in the manifest
- **THEN** both readers refuse the dataset and name the shard
