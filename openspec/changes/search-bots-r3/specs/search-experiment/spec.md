## ADDED Requirements

### Requirement: SEA-001 — Search bot specs in the arena
The arena SHALL accept bot specs `greedy2+<base64url(JSON config)>` and `mcts2+<base64url(JSON config)>` wherever a bot id is accepted
by the worker pool, resolving them to the corresponding search bot with that configuration. This adds two kinds to the arena's
variant mechanism (ARN-001, which keeps resolving `heuristic2+<…>` unchanged); each kind validates its payload against its own default
configuration (SRC-008) instead of the Heuristic 2 parameter vector. The configuration may carry `base` (Heuristic 2 parameter
overrides) and, for `mcts2`, `presets` whose entries are the built-in names `default` and `allin` (SRC-005) or override vectors; `base` and every override vector are validated key by key against the Heuristic 2 parameter vector exactly as in ARN-001, and an unknown preset name is rejected. A spec without a payload SHALL resolve to the default configuration of SRC-008 and have the same
parameter hash as a bot built directly from that configuration (and, after delivery, as the registered bot of that kind). Unknown keys, non-finite numbers, wrong types and a malformed spec SHALL be
rejected with an error naming the offending keys, and a malformed spec SHALL never fall back to the `random` bot. The fingerprint
SHALL be independent of the key order of the configuration.

#### Scenario: Round trip
- **WHEN** the configuration `{sims: 32}` is encoded and decoded
- **THEN** the decoded configuration equals the original and `describe()` reports `sims` 32

#### Scenario: Invalid configuration
- **WHEN** a spec carries an unknown key or `sims` as a string
- **THEN** the arena rejects it naming the key and starts no game with it

#### Scenario: Malformed spec
- **WHEN** the spec is `mcts2+garbage`
- **THEN** resolution fails with an error instead of playing `random`

### Requirement: SEA-002 — Search statistics in records
Every game record, and the worker reply for it, SHALL carry the search statistics of SRC-007 for each seat that played a
search bot, in addition to the existing bot name, parameters and trajectory. A game that failed, crashed or timed out SHALL count as
a non-win for the search bot and stay in its game count, and its search statistics SHALL be reported as unavailable.

#### Scenario: Statistics reach the controller
- **WHEN** a game with `mcts2` finishes
- **THEN** the record and the worker reply carry its searches, rollouts, search milliseconds and chosen-preset counts

#### Scenario: Failed game keeps the denominator
- **WHEN** one of 20 games of a search bot fails
- **THEN** its win rate is wins divided by 20

### Requirement: SEA-003 — Cost calibration and affordability gate
Once the validity gate of EVL-003 has passed, and before any validation, the cost of search SHALL be measured: median and 90th-percentile milliseconds per rollout and per `evaluate`
call on `sk-s7, sk-s28, lma-6, lma-8, demo-crossroads`, the standard deviation of the rollout value for the default preset, and the
core-seconds per game of `mcts2` at 4, 8, 16, 32 and 128 simulations on the same scenarios. The primary budget SHALL be 32 simulations
if the 90th-percentile core-seconds per game at 32 simulations is at most 300; otherwise it SHALL be the largest of 16, 8 and 4 that
fits, and if even 4 does not fit the change SHALL stop with "search not affordable". The primary budget and the exploratory grid (8, 32, 128 or the reduced one)
SHALL be written to the committed experiment config before validation.

#### Scenario: Budget fits
- **WHEN** the p90 core-seconds per game at 32 simulations is 210
- **THEN** the primary budget is 32

#### Scenario: Budget reduced
- **WHEN** the p90 at 32 simulations is 420 and at 16 simulations 250
- **THEN** the primary budget is 16

#### Scenario: Not affordable
- **WHEN** even 4 simulations exceed 300 core-seconds at p90
- **THEN** the change stops and reports "search not affordable"

### Requirement: SEA-004 — Acceptance validation
A search bot configuration at the primary budget of SEA-003 SHALL be accepted only if all of the following hold on fresh seeds (`sval-*`), disjoint from every earlier seed, with
every arm played on the same seeds, plain and mirrored, in the `grid` line-of-sight mode with `--max-steps` 3000 and a per-game watchdog.
SV1: as attacker against the frozen default Heuristic 2 defender over the 14 `SEARCH_SCENARIOS`, with 44 games per scenario (at least 600 games per arm),
the search bot's win rate exceeds that of the default Heuristic 2 attacker by at least 0.05 with a paired 95% confidence interval above
0; when `heuristic2-t1` exists it SHALL also be an arm, and the search bot SHALL exceed it with a paired 95% confidence interval above 0,
otherwise the result SHALL say that the comparison with tuned Heuristic 2 was not possible. SV2: as attacker against `pass` over the 14 scenarios (28 games per scenario, at least
392 games) not lower than the default by more than 0.02. SV3: on every canary scenario among the 14 (canary here means those the default attacker wins
10 of 10 plain-seed games against `pass`), 20 games, at most 2 fewer wins than the default on the same seeds. SV4: as defender
against the default Heuristic 2 attacker over the 14 scenarios (28 games per scenario, at least 392 games) at most 0.03 lower win rate than the default defender. SV5: over all games of SV1-SV4, zero failed,
crashed or timed-out games and zero swallowed errors. Core-seconds per game (median and p90) of every arm SHALL be reported next to its
win rate. Other budgets are exploratory and never grant acceptance. If the primary budget does not pass, the result SHALL be reported as "no accepted improvement" with the numbers.

#### Scenario: Reject on a canary
- **WHEN** a search bot gains 0.07 on SV1 but loses 4 of 20 wins on a canary scenario
- **THEN** it is rejected

#### Scenario: Accept
- **WHEN** a search bot passes SV1 to SV5
- **THEN** the validation report marks it accepted and names its configuration and parameter hash

#### Scenario: Compute is reported
- **WHEN** the validation report is written
- **THEN** it lists median and p90 core-seconds per game next to the win rate of every arm

### Requirement: SEA-005 — Leaderboard rows and strength-versus-compute
A leaderboard run, played at the engine pin of SEA-006 (search bots are reached through arena specs, so no registry change and no pin bump is needed for it), SHALL rate, with the arena's Bradley-Terry rating, the bots `random, pass, heuristic, heuristic2`, `heuristic2-t1` when it exists, `greedy2` and
`mcts2` at 8, 32 and 128 simulations (or the calibrated grid of SEA-003, which SHALL always include the primary budget chosen by SEA-003, so that the default application level has a rated row), per scenario and side and overall, and the report SHALL contain a
table of rating and win rate against the default Heuristic 2 versus core-seconds per game. The ratings of the search budgets SHALL be
labelled as candidate difficulty levels; fixing the levels themselves is not part of this change.

#### Scenario: Budgets are separate rows
- **WHEN** the leaderboard is produced
- **THEN** `mcts2` at each budget is a separate row with its own rating and core-seconds per game

### Requirement: SEA-006 — Frozen engine and delivery
The engine commit SHALL be pinned for the calibration, validation and leaderboard run of this change and recorded in every run. It
SHALL be a descendant of the pin used by the R2b tuning change, with no edit of the rules or of Heuristic 2 decisions at default parameters between them (the gated play fixes of change `fix-heuristic2-play-defects` default to off and are covered by its identity test, so they do not count as such an edit), and
every comparator arm (default Heuristic 2, and `heuristic2-t1` when it exists) SHALL be played afresh at this pin, never reused from
earlier runs. Only `mcts2` is delivered, and only if its primary-budget configuration passed SEA-004: it SHALL be added to the fork's
registry as an entry whose default `sims` equals that primary budget, covered by a test of its identity (id, name, version,
parameters, hash differing from `heuristic2`), listed after `heuristic2-t0` and, when it exists, after `heuristic2-t1` (R2b delivery),
and before `heuristic2-v20`. `greedy2` is an exploratory arm reachable through arena specs and SHALL NOT be registered by this change.
Heuristic 2 decisions at default parameters, game rules and the application's default opponent SHALL NOT be changed by this change. If validation fails, nothing SHALL be
registered. Application difficulty levels (change `app-search-bots`) are app-side configurations of the delivered bot, each rated by a measured leaderboard row of SEA-005; they are not registrations, grant no acceptance, and the validated primary budget SHALL be among them as the default level.

#### Scenario: Registry after acceptance
- **WHEN** the registry is read after delivery
- **THEN** `mcts2` exists with default `sims` equal to the validated primary budget and a parameter hash different from `heuristic2`, and `greedy2` is not registered

#### Scenario: No logic edits
- **WHEN** the delivery diff in the fork is reviewed
- **THEN** it touches only the registry entry, the bot constants, and their tests
