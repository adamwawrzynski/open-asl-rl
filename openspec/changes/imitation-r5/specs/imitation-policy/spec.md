## ADDED Requirements

### Requirement: IMP-001 — Python trainer
The RL repo SHALL contain a Python project `python/` (uv, `pyproject.toml`, package `asl_rl`, tests with pytest) with a command
`train_bc` that reads a dataset of IMD-004 and trains the candidate-scoring policy: a context encoder (an MLP over the context vector), a
candidate encoder (an embedding of the type index concatenated with an MLP over the numeric vector), and a scoring head over the concatenation
of both encodings, giving one logit per legal candidate; the loss is the cross-entropy of the softmax over the candidates of a decision against
the teacher's chosen index. The configuration SHALL have a switch `useContext` (default true); with `useContext` false the context encoder is omitted and the scoring head sees only the candidate encoding. That variant exists solely as the context-free baseline of IME-002: it is trained by the same command, is never exported as a bot model and is not loadable by IMP-002. The network SHALL be permutation-equivariant over the candidates (reordering a decision's candidates reorders its
logits identically). The trainer SHALL train on the train split only, choose the epoch by the lowest validation loss (early stopping with a stated
patience), never read the test split before the final model is written, be deterministic for a given dataset, configuration and seed
(fixed seeds for every generator, deterministic algorithms enabled, CPU or the machine's GPU producing the same model within the stated
tolerance of the parity test), and export the model of IMP-002 and a training report (loss curves, top-1 and top-3 agreement on train and
validation, per scenario and per action type, the dataset hash, the configuration, library versions). The configuration (hidden sizes,
embedding size, learning rate, batch size, patience, weight decay, seed) SHALL be a JSON file that is committed with the model.

#### Scenario: Permutation equivariance
- **WHEN** the candidates of a decision are shuffled
- **THEN** the logits are the same values in the shuffled order (within 1e-6) and the loss is unchanged

#### Scenario: Learns a planted rule
- **WHEN** a synthetic dataset is generated where the teacher always picks the candidate with the largest value of one numeric feature
- **THEN** the trained model reaches a validation top-1 agreement above 0.95

#### Scenario: Determinism
- **WHEN** the trainer is run twice on the same dataset, configuration and seed on the same machine
- **THEN** the two exported models are byte-identical

#### Scenario: Test split untouched
- **WHEN** the trainer runs
- **THEN** it does not open any test-split sample before the model file is written (a test asserts the reader is not asked for the test split)

#### Scenario: Early stopping on validation
- **WHEN** the validation loss stops improving for the patience
- **THEN** the exported model is the one of the epoch with the lowest validation loss

### Requirement: IMP-002 — Model artifact and loader
The model SHALL be a JSON document: `schema` 1, `featureSchema` (the `FEATURE_SCHEMA` it was trained with), `actionTypes` and the two feature name
lists (copied from the dataset), the architecture description (layer sizes and activations), every weight tensor with its shape and its values
as numbers that round-trip exactly to float32, and `provenance` (dataset hash, seed prefix, game and sample counts, configuration hash, library
versions, trainer commit, engine pin). The bots package SHALL provide `loadImitationModel(json)` which validates the schema, that
`featureSchema`, `actionTypes` and the feature names equal the code's, every tensor shape against the architecture and the finiteness of all
numbers, and returns a frozen model with a stable `hash` (`paramsHash` of the canonical JSON). A mismatch SHALL throw naming the first difference.

#### Scenario: Vocabulary mismatch
- **WHEN** a model whose `actionTypes` differ from the code's is loaded
- **THEN** loading throws and names the first differing type

#### Scenario: Shape mismatch
- **WHEN** a model with a weight tensor of the wrong shape or a non-finite value is loaded
- **THEN** loading throws and no model is returned

#### Scenario: Stable hash
- **WHEN** the same model JSON is loaded twice, with its keys in another order the second time
- **THEN** both models have the same hash

### Requirement: IMP-003 — Forward pass and parity
The bots package SHALL provide `scoreCandidates(contextVector, candidates, model)` returning the logits of the candidates, implemented as a plain
TypeScript forward pass without any dependency (so that it runs in the browser, the arena workers and a server). It SHALL be pure and allocation-light
enough for the cost claim of PC3 of IME-004. For a fixture of at least 200 decisions (the context and candidates stored in a dataset shard, with the
logits computed by the Python implementation of the same model) the TypeScript logits SHALL equal the Python logits within 1e-4 absolute, and
the argmax SHALL be identical for every decision where the two best Python logits differ by more than 1e-3.

#### Scenario: Parity with Python
- **WHEN** the committed fixture shard and its Python logits are scored by `scoreCandidates`
- **THEN** every logit is within 1e-4 of the Python value

#### Scenario: Same decision, any order
- **WHEN** the candidates are scored in a permuted order
- **THEN** the logits are the same values in the permuted order (within 1e-6)

#### Scenario: Purity
- **WHEN** the same inputs are scored twice
- **THEN** the results are bit-identical and neither the inputs nor the model change

### Requirement: IMP-004 — The `imit` bot and its arena spec
The bots package SHALL provide a bot factory `makeImitationBot(config, runtime)` with `config = { model, temperature, base }`: the loaded model, a
temperature (0 by default: greedy, the highest logit with ties broken by the lowest index of the legal list; above 0: sampling from the softmax
with `req.rand`) and Heuristic 2 `base` overrides for the fall-back play. In a `SEARCH_SCENARIO` it SHALL answer every decision by featurising the legal
list (IMD-002), scoring it and returning the chosen element of `req.legal`; a decision with exactly one legal action SHALL be answered at once
without scoring; the returned action SHALL always be an element of `req.legal`. In every other scenario it SHALL play plain Heuristic 2 with `base`
and count each decision as a fall-back. A failure inside featurising or scoring (a thrown error, a non-finite logit) SHALL be counted in
`swallowedErrors` with its message in `lastError` and the decision SHALL be Heuristic 2's, never a random action and never an unhandled error.
`describe()` SHALL list the model hash, the temperature and `base`, and its parameter hash SHALL include the model hash. The arena SHALL accept
the bot spec `imit+<base64url JSON>` where the JSON may carry `model` (the path of a model JSON file, required), `temperature` and `base`; an unknown key
SHALL be rejected naming it, and a missing or invalid model SHALL fail the resolution before any pool starts. The bot SHALL carry the search statistics
fields of R3 (`searches` 0, fallbacks, swallowed errors, wall milliseconds as the time spent featurising and scoring; rollout and chosen-preset counts are 0 and empty) so that the same record columns are filled.

#### Scenario: Returns a legal action
- **WHEN** the bot answers 200 decisions of a search scenario
- **THEN** every answer is an element of the offered legal list

#### Scenario: Forced decision
- **WHEN** only one action is legal
- **THEN** the bot returns it without scoring (the model is not called)

#### Scenario: Fall-back outside the search scenarios
- **WHEN** the scenario is outside the 14 search scenarios
- **THEN** the bot plays exactly as Heuristic 2 with the same `base` and every decision is counted as a fall-back

#### Scenario: Greedy determinism and tie-break
- **WHEN** two candidates have equal highest logits
- **THEN** the one earlier in the legal list is returned, and repeating the game gives the same actions

#### Scenario: Error becomes Heuristic 2
- **WHEN** scoring throws or yields a non-finite logit
- **THEN** the decision is Heuristic 2's, `swallowedErrors` increases by one and `lastError` holds the message

#### Scenario: Spec resolution
- **WHEN** the spec `imit+<base64url {"model": "<path>"}>` is resolved with a valid model file
- **THEN** it resolves to the bot whose `describe()` lists the model hash, while an unknown key is rejected naming it and a missing model file fails before any pool starts

### Requirement: IMP-005 — Inference cost
The cost of one decision of the bot SHALL be reported by the cost pass of IME-003 as median and 90th-percentile milliseconds per decision on the five
calibration scenarios of SEA-003 of the R3 change (`sk-s7, sk-s28, lma-6, lma-8, demo-crossroads`), split into featurisation and scoring, measured on
positions taken from recorded games in a single-worker pass with the machine load recorded. The network SHALL have at most 200000 weights (so that the cost claim of PC3 of IME-004 is about a small network); a configuration above that limit is refused by the trainer.

#### Scenario: Size limit
- **WHEN** the trainer is configured for more than 200000 weights
- **THEN** it refuses before training and names the count

#### Scenario: Cost report
- **WHEN** the cost pass runs on recorded positions
- **THEN** the report lists, per scenario, the number of decisions timed and the median and p90 milliseconds of featurisation and of scoring
