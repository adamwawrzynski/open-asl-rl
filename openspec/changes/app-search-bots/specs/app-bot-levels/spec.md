## ADDED Requirements

### Requirement: APP-001 — Level table and selector
The app SHALL keep one table of strength levels per built-in bot id that has levels; a level has an id, a label, a simulation count
(`sims`, accepted by the factory, i.e. valid under SRC-002) and the measured rating taken from the leaderboard report that defined it. When the bot chosen for "The
computer" has a table and is present in the bot registry, the picker SHALL (except as APP-004 provides) show a "Strength" selector listing its levels in increasing
`sims`, each with its label and rating, and SHALL build the bot for the chosen level through the factory exported by `@asl/bots`, never by
copying bot code. A table SHALL list only levels that meet the bound of APP-005 and that the leaderboard (SEA-005) rated (SEA-003's affordability rule concerns arena compute for the primary budget and does not apply to the other levels), SHALL contain exactly one default level, the one whose `sims` equals the registered default of the bot (the validated primary budget, SEA-006), (a table without exactly one default level is a build-time error caught by tests). The table is consumed through injected dependencies (the factory and the predicate), so that the mechanism can be built before the real bot exists.

#### Scenario: Selector lists the levels
- **WHEN** the chosen bot has a table of three levels and is registered
- **THEN** the selector shows the three levels in increasing `sims` with label and rating, and the default level is selected

#### Scenario: Table without a single default
- **WHEN** a table has no level, or two levels, whose `sims` equals the registered default
- **THEN** the table-shape test fails

#### Scenario: Level builds the bot
- **WHEN** the player picks the level with `sims` 128
- **THEN** the bot that plays is the search bot built by the factory with `sims` 128 and `describe()` reports `sims` 128

### Requirement: APP-002 — Remembered level choice
The player's level choice SHALL be remembered per bot id in this browser (`asl.computerBotLevel`, a map from bot id to level id), read and
written with the same failure tolerance as `asl.computerBot` (unavailable or corrupt storage means no remembered choice, writing may
silently fail). Without a remembered choice the bot's default level SHALL be used and SHALL NOT be written to storage; choosing the default level again SHALL remove the stored entry rather than write it. A remembered level id that is no longer in
the table SHALL fall back to the default level.

#### Scenario: Choice survives a reload
- **WHEN** the player picks a level and the page is reloaded
- **THEN** the selector shows that level

#### Scenario: Unknown remembered level
- **WHEN** storage holds a level id that the table does not contain
- **THEN** the default level is used and no error is shown

#### Scenario: Choosing the default again
- **WHEN** the player picks a non-default level and then the default level
- **THEN** no entry for the bot remains in `asl.computerBotLevel`

#### Scenario: Default is not stored
- **WHEN** the player has never chosen a level
- **THEN** nothing is written to `asl.computerBotLevel` and a later change of the default reaches this browser

### Requirement: APP-003 — Bot identity with level
In the version string the app keeps with a game (the arena report and the match caption name bots by registry name only and stay unchanged) a bot
built for a level whose `sims` differs from the registered default SHALL be identified by its id, version and simulation count
(`mcts2@<version>+sims=<n>`), so that games at different levels are distinguishable; the default level SHALL keep the registry identity
(`mcts2@<version>`); in a scenario where the bot does not search (APP-004) the identity is the registry identity whatever level is stored, because no search happens. This identity is the app's own and is separate from the arena spec and the parameter hash of `search-bots-r3`.

#### Scenario: Identity differs by level
- **WHEN** games are played against the same bot at `sims` 8 and `sims` 128, neither being the registered default
- **THEN** their recorded bot identities differ in the simulation count and are otherwise equal

#### Scenario: Default level keeps the registry identity
- **WHEN** a game is played at the default level
- **THEN** the recorded identity equals the registry identity, without a simulation count

### Requirement: APP-004 — Note where the bot plays as Heuristic 2
For a scenario that the chosen search bot supports but in which `searchesIn(scenario)` (SRC-009) is false, the app SHALL show next to the
picker the note "Plays as Heuristic 2 in this scenario" and SHALL hide the strength selector. Where the bot does not support the scenario at
all, the existing greying-out applies and no note is shown. The decision SHALL come from the predicate exported by `@asl/bots`, with no scenario list in the app.

#### Scenario: Fallback scenario
- **WHEN** the scenario is `lma-4` and the chosen bot is the search bot
- **THEN** the note is shown and the strength selector is hidden

#### Scenario: Unsupported scenario
- **WHEN** the chosen bot does not support the scenario
- **THEN** it is greyed out as today and no note is shown

#### Scenario: Search scenario
- **WHEN** the scenario is `sk-s7` and the chosen bot is the search bot
- **THEN** no note is shown and the strength selector is visible

### Requirement: APP-005 — Responsive search
Any decision of a levelled bot (every tabled level and the registered default, in every scenario the bot supports, including the fallback scenarios and the cost of planning and `redactState`) SHALL NOT occupy the page's main thread for more than 100 ms at a time, measured over the slowest scenarios. A tabled level that cannot meet the bound SHALL be removed from the table; when the default level cannot meet it, the bot SHALL be withheld (APP-006). Decisions in the fallback scenarios are plain Heuristic 2 decisions, covered by measurement only (no yielding is required of them); a bot whose fallback decision exceeds the bound is withheld as well. Exception (owner decision): a bot whose measured slices exceed the bound MAY be offered anyway when the decision is recorded in the app's list of known-slow bots (APP-006); the rule above still decides what is withheld, and the owner chooses which bots are withheld and which are listed as known slow. The yielding is the cooperative one of SRC-009 (the search yields to the event loop whenever 30 ms of work
have passed, also inside a rollout, and checks the abort signal at every yield); the app SHALL abort it when the match is left, on undo and on pause,
and the search SHALL stop within one slice. While a
search runs, the existing `thinking` indication SHALL stay on, and a move computed for a state that has moved on SHALL be discarded as today.
Yielding SHALL NOT change the chosen action: the same seed and state give the same action with or without yielding.

#### Scenario: Bounded slices
- **WHEN** a stub search bot does 400 ms of work in 1 ms steps inside one rollout, with the 30 ms slice
- **THEN** no single uninterrupted slice exceeds 100 ms and the answer arrives after all the work

#### Scenario: Bound not met
- **WHEN** the measured slices of a level exceed 100 ms
- **THEN** the level is removed from the table, and when it is the default level the bot is withheld with a reason

#### Scenario: Abort stops the search
- **WHEN** the match is left while a search runs
- **THEN** the search stops within one slice and no move is applied

#### Scenario: Yielding does not change the move
- **WHEN** the same state and seed are searched through the app driver with the 30 ms slice and with the stub's `sliceMs` set to infinity (no yielding)
- **THEN** both return the same action

### Requirement: APP-006 — Dormant without a delivered search bot, withheld when unbounded
When the registry holds no bot with a level table, or a bot with a table is withheld under APP-005, the picker, the stored keys and the default opponent SHALL be exactly as before this change
(no selector, no note, no new storage key written). A withheld bot SHALL be recorded with its id and a non-empty reason in the app's list of withheld bots, which the computer picker consults. The default opponent SHALL remain `DEFAULT_COMPUTER_BOT` until the user decides otherwise.

A bot whose measured slices exceed the bound of APP-005 MAY be offered instead of withheld when the owner records that decision in the app's list of known-slow bots, each entry giving the bot id, the measured maximum slice in ms and a non-empty reason. A known-slow bot is not withheld: the picker lists it and its strength selector works as for any levelled bot (APP-001, APP-002 unchanged; the default level is still not written to storage), and the picker SHALL show a short note whenever such a bot is chosen, saying that the page can freeze for a moment while it thinks. The default opponent is unchanged. The withheld mechanism stays for the bots the owner chooses to withhold; a bot is never in both lists.

#### Scenario: Withheld bot
- **WHEN** `mcts2` is registered but listed as withheld with a reason
- **THEN** the computer picker does not list it, the stored keys are untouched and the reason is available from the list

#### Scenario: Known-slow bot is offered with a note
- **WHEN** a bot whose slices exceed the bound is in the list of known-slow bots (with id, measured maximum and reason) and not in the list of withheld bots
- **THEN** the computer picker lists it, its strength selector is shown, a note says the page can freeze for a moment, and no storage key is written until the player changes the level

#### Scenario: No search bot registered
- **WHEN** the registry lacks `mcts2`
- **THEN** the picker lists the same bots as before and renders no strength selector
