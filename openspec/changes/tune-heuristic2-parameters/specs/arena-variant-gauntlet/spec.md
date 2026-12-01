## ADDED Requirements

### Requirement: ARN-001 — Self-describing Heuristic 2 variant bots
The arena SHALL accept a bot spec of the form `heuristic2+<base64url(JSON overrides)>` anywhere a bot id is accepted by the
worker pool, and SHALL resolve it to Heuristic 2 built with those overrides. A variant SHALL NOT need to be registered in any
registry. The overrides SHALL be validated against the default parameter vector: unknown keys, non-finite numbers and values of
the wrong type are rejected with an error that names the offending keys. The bot fingerprint (`id@version#paramsHash`) SHALL be
independent of the key order of the overrides.

#### Scenario: Round trip
- **WHEN** overrides `{wKill: 2}` are encoded and decoded
- **THEN** the decoded overrides equal the originals and the resolved bot reports `wKill` 2 in `describe().params`

#### Scenario: Invalid override is rejected
- **WHEN** a spec carries an unknown key, `Infinity`, `NaN`, or a string for a numeric parameter
- **THEN** validation returns an error naming the key and the pool never starts a game with that spec

#### Scenario: Empty overrides equal the plain bot
- **WHEN** the spec has no overrides
- **THEN** its parameter hash equals the hash of plain `heuristic2`

#### Scenario: A malformed variant never falls back to a random bot
- **WHEN** the spec is `heuristic2+garbage`
- **THEN** resolution fails with an error instead of silently playing the `random` bot

### Requirement: ARN-002 — Attacker side of a scenario
The arena SHALL provide `attackerOfScenario(scenario)` returning the side of the first victory condition that names a side,
and the scenario's first side to move when none does. Its result for the 27 playable Starter Kit scenarios SHALL equal a fixed
fixture (`sk-s7 am, sk-s8 am, sk-s17 br, sk-s18 ge, sk-s19 am, sk-s28 ge, sk-s29 am, sk-s30 am, sk-s31 it, sk-s32 ge, sk-s33 ge,
sk-s34 ge, sk-s35 ge, sk-s36 ru, lma-2 am, lma-4 am, lma-5 am, lma-6 br, lma-7 br, lma-8 br, lma-9 ge, lma-10 br,
demo-crossroads am, demo-gun-line am, demo-armor am, demo-pacific am, demo-jungle am`).

#### Scenario: Fixture match
- **WHEN** `attackerOfScenario` is evaluated for every playable Starter Kit scenario
- **THEN** each result equals the fixture entry

### Requirement: ARN-003 — Gauntlet task expansion
The arena SHALL expand candidates, opponents, scenarios and seeds into game tasks in which the candidate plays only the
scenario's attacker side (or the defender side when the opponent role is `attacker`), with `count` plain and `count`
mirrored seeds per (candidate, opponent, scenario). Every task SHALL seat exactly one candidate and one opponent: there SHALL be no candidate-versus-candidate and no opponent-versus-opponent task. A candidate whose spec equals an opponent's spec (the default vector against the frozen default defender) is allowed. Task keys
SHALL be unique and stable, and the longest scenarios (`sk-s34`, `sk-s28`, `sk-s36`, `lma-8`) SHALL be queued first.

#### Scenario: Task count and seating
- **WHEN** 2 candidates, 1 opponent, 3 scenarios and 2 seeds are expanded with mirroring
- **THEN** 24 tasks result, each with the candidate on the attacker side and no self-play task

#### Scenario: Long scenarios first
- **WHEN** a mixed scenario list is expanded
- **THEN** all tasks of the long scenarios precede all others

### Requirement: ARN-004 — Watchdog, failure accounting and diagnostics
The worker pool SHALL accept a per-task wall-clock limit; a task that exceeds it SHALL terminate and replace its worker and be
reported as failed with reason `timeout`, without stopping the other tasks. A game that failed, crashed or timed out SHALL
count as a non-win for the candidate and SHALL remain in the candidate's game count. The pool SHALL expose a hook that is
called once for every written record, and every worker reply SHALL carry the per-game counts of swallowed planner errors
(`dispatchErrors`) and fire-outcome errors (`outcomeThrows`).

#### Scenario: Hung game
- **WHEN** a bot never answers within the limit
- **THEN** the task is reported as failed with reason `timeout` and all other tasks complete

#### Scenario: Denominator is never reduced
- **WHEN** one of 10 games of a candidate fails
- **THEN** the candidate's win rate is wins divided by 10

#### Scenario: Diagnostics reach the controller
- **WHEN** a game finishes
- **THEN** the record hook and the worker reply carry the game's `dispatchErrors` and `outcomeThrows`
