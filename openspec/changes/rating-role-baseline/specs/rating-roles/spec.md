## ADDED Requirements

### Requirement: RBL-001 — Pass is the default anchor
The leaderboard SHALL use `pass` as the rating anchor (strength 0, Elo 1000) whenever `pass` is among the rated bots and the caller names no
anchor. An explicit `--anchor <bot>` SHALL win. When `pass` plays only in scenarios that are left out of the rating, the existing fall-back to another anchor SHALL
apply and the report SHALL say which bot is the anchor and why. The report SHALL print the anchor and, when it is not `random`, SHALL state that its Elo
numbers are not comparable with reports anchored on `random`.

#### Scenario: Default anchor
- **WHEN** a leaderboard is built from games that include `pass` and no anchor is given
- **THEN** `pass` has global Elo 1000 and the report names it as the anchor

#### Scenario: Explicit anchor
- **WHEN** the anchor is given as `random`
- **THEN** `random` has Elo 1000 and the ordering of the other bots equals the ordering under the `pass` anchor

#### Scenario: Pass not usable
- **WHEN** `pass` is absent from the games, or plays only in scenarios that are left out of the rating
- **THEN** the leaderboard is built with the fall-back anchor and the report names it and the reason

### Requirement: RBL-002 — Rating relative to pass in each (scenario, side)
For every rated (scenario, side) group in which `pass` has a rating, the report SHALL show each bot's rating as `1000 + (400 / ln 10) * (r_bot - r_pass)` where both terms are the
`r_{i,c,s}` of the fitted model in that same scenario and side, so `pass` is exactly 1000 in every group. Its interval SHALL be the bootstrap interval of the
difference (resampled games, the same seed and number of resamples as the other intervals). A group without a `pass` rating SHALL keep its raw rating and be marked.
The shift SHALL NOT change any comparison between two bots in the same group.

#### Scenario: Pass is the zero of every group
- **WHEN** the per-(scenario, side) table is rendered
- **THEN** `pass` is 1000 in every group where it is rated, and the difference between any two bots equals the difference of the unshifted table

#### Scenario: Group without pass
- **WHEN** a (scenario, side) group has no `pass` rating
- **THEN** its rows show the raw rating with a note that no pass baseline exists there

### Requirement: RBL-003 — Attack and defence leaderboards
The report SHALL contain two leaderboards, attack and defence. The attacker of a scenario is the side returned by the arena's `attackerOfScenario` (the side of the first victory condition that names a
side, else the scenario's first side to move: the helper `matrix-report` already uses), and the other side defends; no second definition is introduced. For a bot and a role, the rating SHALL be `1000 + (400 / ln 10) * mean_c (r_{bot,c,role} - r_{pass,c,role})`, the mean over the rated
scenarios in which both the bot and `pass` have that role (equal weight per scenario), together with the number of scenarios, a 95% percentile bootstrap interval of the same
statistic (resampled games, the same seed and number of resamples as the other intervals) and the range over the ridge factors the global table uses. `pass` SHALL be exactly 1000 in
both leaderboards. A bot with fewer than 3 contributing scenarios in a role SHALL be shown with a dash and the reason. When `pass` has no rating (the fall-back anchor of RBL-001 is in use), the two leaderboards SHALL NOT be built: the report SHALL say so and name the reason, and the
per-(scenario, side) table keeps raw ratings (RBL-002). The report SHALL state that a zero-win `pass` attacker is
bounded only by the prior, so attack ratings read as "better than not moving", and that the two roles are different scales relative to the same baseline.

#### Scenario: Attack and defence are separate
- **WHEN** a bot is a strong attacker and a weak defender in the data
- **THEN** its attack rating is above 1000 by more than its defence rating

#### Scenario: Pass is the baseline of both
- **WHEN** both leaderboards are rendered
- **THEN** `pass` is 1000 in each, with no interval

#### Scenario: No pass rating
- **WHEN** `pass` is not rated and the fall-back anchor is used
- **THEN** no attack or defence leaderboard is built and the report names the reason

#### Scenario: Too few scenarios
- **WHEN** a bot has fewer than 3 contributing scenarios in a role
- **THEN** it has a dash in that leaderboard with the reason

#### Scenario: Equal weight
- **WHEN** a bot's relative rating is +100 Elo in one scenario and +200 in another, and nothing else contributes
- **THEN** its pooled rating is 1150

### Requirement: RBL-004 — Reproducible and described
Given the same records, the options and the seed, the two leaderboards and the relative groups SHALL be byte-identical in both the Markdown and the HTML output. The report's setup section SHALL name the
anchor, the role definition, the minimum of 3 scenarios, the ridge factors and the bootstrap settings. The JSON data of the report (`LeaderboardData`) SHALL carry the same numbers.

#### Scenario: Determinism
- **WHEN** the same run directory is rendered twice
- **THEN** the outputs are byte-identical

#### Scenario: Setup is stated
- **WHEN** a report is rendered
- **THEN** it contains the anchor, the role definition and the minimum number of scenarios
