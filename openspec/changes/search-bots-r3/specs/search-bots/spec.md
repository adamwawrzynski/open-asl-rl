## ADDED Requirements

### Requirement: SRC-001 — Search only where the view is the whole state
The search bots SHALL search only in the 14 `SEARCH_SCENARIOS`, namely `sk-s7, sk-s8, sk-s19, sk-s28, sk-s29, sk-s31, sk-s33, lma-6,
lma-7, lma-8, lma-9, lma-10, demo-crossroads, demo-armor`. They are the 25 rated scenarios (the 27 playable Starter Kit scenarios
minus `lma-5` and `sk-s32`) without the six hidden-information scenarios `lma-2, lma-4, sk-s34, sk-s36, demo-jungle, demo-pacific` and
without the five scenarios in which an emplaced gun crew starts hidden (HIP), `sk-s17, sk-s18, sk-s30, sk-s35, demo-gun-line` (the
enemy view omits those pieces; found by the view check of this requirement). In every other scenario (these eleven and the two
unrated ones) a search bot SHALL return exactly the decisions of plain Heuristic 2 with the same base parameters and SHALL count each such decision as a fallback. Search SHALL use only the redacted view
the bot receives (`redactState`), never the true state; in every `SEARCH_SCENARIO` the view SHALL equal the true state except for
its random number generator.

#### Scenario: Fallback equals H2
- **WHEN** a search bot plays a scripted game in `lma-2`
- **THEN** every decision equals the decision of plain Heuristic 2 and the fallback counter equals the number of decisions

#### Scenario: View is the whole state
- **WHEN** the first 40 decision points of each `SEARCH_SCENARIO` are replayed
- **THEN** the redacted view equals the true state in every field except the random number generator

### Requirement: SRC-002 — Determinism and simulation budget
A search bot's decision SHALL be a pure function of its configuration, the view, the seat and the match seed: no wall-clock time,
no `Math.random`, no state kept across games. The search effort SHALL be counted in simulations (rollouts) only: a configured budget of
`sims` simulations per search SHALL execute exactly `sims` rollouts, regardless of how long they take; `sims` SHALL be 0 or at least
the number of presets raised to `depthTurns` (so that every preset, or every pair of presets at depth 2, can be tried once), and any other value SHALL be rejected when the configuration is built. A wall-clock budget MAY exist
only in the application layer, converting milliseconds to simulations from a calibrated cost, and is not part of this change.

#### Scenario: Reproducible decision
- **WHEN** the same bot, view, seat and seed are asked twice in separate processes
- **THEN** the decisions are identical

#### Scenario: Exact budget
- **WHEN** `sims` is 32
- **THEN** the search reports exactly 32 rollouts

#### Scenario: Budget below the preset count
- **WHEN** `sims` is 1 and there are 2 presets, or `sims` is 3 with 2 presets and `depthTurns` 2
- **THEN** building the configuration fails with an error naming `sims`

### Requirement: SRC-003 — Rollout dice
Each rollout SHALL start from the view with its random number generator replaced by a fresh generator seeded from the match seed,
the seat, the search index and the rollout index; the constant generator that redacted views carry SHALL never be used to roll
dice. Rollouts of different macro-actions at the same rollout index SHALL use the same seed (common random numbers).

#### Scenario: Rollouts diverge
- **WHEN** two rollouts of the same macro-action start from one view with different rollout indices
- **THEN** their dice sequences differ

#### Scenario: Common random numbers
- **WHEN** two different macro-actions are simulated at rollout index 3
- **THEN** both start from the same generator state

### Requirement: SRC-004 — Greedy bot (`greedy2`)
`greedy2` SHALL, at each decision of a `SEARCH_SCENARIO`, take the `K` best-scored legal actions of Heuristic 2 (`K` configurable,
default 3), apply each to the view, and choose the one whose resulting view has the highest `evaluate` value (EVL-001) for its seat;
ties and equal values SHALL be broken by Heuristic 2's own order. With `K` = 1 its decisions SHALL equal those of plain Heuristic 2.
It SHALL report the share of decisions where the candidates' values were not all equal.

#### Scenario: K = 1 equals H2
- **WHEN** `greedy2` with `K` 1 and plain Heuristic 2 play the same recorded game with the same seed
- **THEN** every decision is identical

#### Scenario: Tie broken by H2 order
- **WHEN** all candidates have the same value
- **THEN** the first candidate of Heuristic 2's order is chosen

### Requirement: SRC-005 — Turn-level search bot (`mcts2`)
`mcts2` SHALL search at most once per own Player Turn, at its first decision of that Player Turn. Its macro-actions are
Heuristic 2 parameter presets (`presets`, default `default` and `allin`). Each entry is a built-in name, `default` (no override) or
`allin` (the overrides `wPathExposure` 0, `pStopThreat` 1e9, `pAllInTurns` 99, `pManeuverSurplus` 99, `wVetoRisk` 0, `wLossRatio` 0), or an
override vector given in the configuration. For each search it SHALL run `sims` rollouts distributed by UCB1 over the presets (each preset tried once first, the
exploration constant configurable, default sqrt(2)); a rollout plays the rest of the own Player Turn with the preset, then
`opponentTurns` (default 1) Player Turns of the opponent with default Heuristic 2, with Heuristic 2 on both seats and the evaluation
`evaluate` of EVL-001 at the end as the rollout value. With `depthTurns` 2 the tree SHALL contain a second level of own presets, chosen
by the same rule, before the evaluation. The preset with the highest mean value SHALL then be used by Heuristic 2 for the rest of the
Player Turn and for the bot's decisions in the following opponent Player Turn, until its next search (this is the policy the rollouts valued). With `sims` 0, or with the single preset `default`, its decisions SHALL equal those of plain Heuristic 2; with a single preset other than `default`, that preset SHALL be used for the whole game without a search.

#### Scenario: Degenerates to H2
- **WHEN** `mcts2` has `sims` 0, or `presets` is only `default`
- **THEN** its decisions equal those of plain Heuristic 2 on the same game and seed

#### Scenario: One search per own Player Turn
- **WHEN** a game of 8 own Player Turns is played in a `SEARCH_SCENARIO`
- **THEN** the search counter is at most 8 and every search ran exactly `sims` rollouts

#### Scenario: Single non-default preset
- **WHEN** `presets` is only `allin` and `sims` is at least 1
- **THEN** its decisions equal those of Heuristic 2 played with the `allin` overrides on the same game and seed

#### Scenario: Picks the winning preset
- **WHEN** a scripted evaluator makes one preset strictly better than the others in every rollout
- **THEN** that preset has the most rollouts and is chosen

### Requirement: SRC-006 — Seat symmetry
Both search bots SHALL work in either seat of a `SEARCH_SCENARIO`. A rollout SHALL model the opponent with Heuristic 2 at its default parameters (not the bot's `base`) in the
opposite seat; this assumption SHALL be stated in `describe()`. Legal actions inside a rollout SHALL be computed by the engine on the simulated view, never taken from the true state.

#### Scenario: Defender seat
- **WHEN** `mcts2` is seated as the defender of a `SEARCH_SCENARIO`
- **THEN** it completes a game, searches in its own Player Turns, and `evaluate` is taken for its seat

### Requirement: SRC-007 — Description and statistics
`describe()` of a search bot SHALL list its configuration (`sims`, `presets` with their overrides, `depthTurns`, `opponentTurns`, `K`,
exploration constant, the base Heuristic 2 parameters) so that the parameter hash covers all of them, and the bot SHALL expose
per-game statistics: searches, rollouts, wall milliseconds spent in search, chosen-preset counts, fallback decisions, and swallowed
errors. Statistics SHALL NOT influence any decision.

#### Scenario: Hash covers the configuration
- **WHEN** two `mcts2` bots differ only in `sims`
- **THEN** their parameter hashes differ

#### Scenario: Statistics do not change play
- **WHEN** the same game is played with statistics reading enabled and disabled
- **THEN** the actions are identical

### Requirement: SRC-008 — Default configuration
The package SHALL define one constant default configuration per search bot kind: `greedy2` with `K` 3; `mcts2` with `sims` 32,
`presets` `default` and `allin`, `depthTurns` 1, `opponentTurns` 1, exploration constant sqrt(2). A bot built without a configuration
SHALL use it. The default `sims` of `mcts2` is 32 until delivery; delivery (SEA-006) sets it to the primary budget that passed
validation (SEA-003, SEA-004) and no other value SHALL be delivered; every other default SHALL change only by amending this requirement.

#### Scenario: Defaults
- **WHEN** `mcts2` is built without a configuration, before delivery
- **THEN** `describe()` reports `sims` 32, presets `default` and `allin`, `depthTurns` 1, `opponentTurns` 1 and exploration sqrt(2)

### Requirement: SRC-009 — Application interface
The bots package SHALL export (a) `makeMcts2Bot(config?)` building the `mcts2` bot from a configuration object (SRC-008, validated as in SEA-001) and (b) `searchesIn(scenario)`, true exactly for the `SEARCH_SCENARIOS` of SRC-001. The search SHALL be cooperative: the simulator checks elapsed work between engine actions, including inside a rollout, and awaits a yield to the event loop whenever 30 ms of work have passed since the last yield, and `choose` SHALL check its abort `signal` at every yield and, when it is aborted, stop at once by rejecting with an `AbortError` (as `remote.ts` does; `BotSession.choose` keeps its type `Promise<Action>`). Yielding SHALL NOT change any decision: the same seed and state give the same action with any slice length, including none; the wall-clock check only decides when to yield and never enters a decision (SRC-002). The arena runs with yielding disabled (calibration costs and leaderboard runs are measured that way), and a driver never asks one bot instance to choose again while a choose is pending.

#### Scenario: Factory and predicate
- **WHEN** `makeMcts2Bot({sims: 8})` is called and `searchesIn` is asked about `sk-s7` and `lma-4`
- **THEN** the bot's `describe()` reports `sims` 8, `searchesIn('sk-s7')` is true and `searchesIn('lma-4')` is false

#### Scenario: Same action with any slice length
- **WHEN** one state and seed are searched with a 30 ms slice and with no yielding
- **THEN** both return the same action

#### Scenario: Abort
- **WHEN** the abort signal fires during a search
- **THEN** `choose` stops at the next yield and rejects with an `AbortError`
