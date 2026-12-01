# heuristic2-play-fixes Specification

## Purpose
TBD - created by archiving change fix-heuristic2-play-defects. Update Purpose after archive.
## Requirements
### Requirement: FIX-001 — Vehicle in a target building
With `fixVehicleInTarget` = 1, a vehicle (any non-personnel unit) SHALL NOT make a Control target hex "useless" to other own stacks:
a target hex that holds own units only counts as held when it holds at least one own personnel unit (a vehicle does not gain building Control;
whether the personnel unit itself is Good Order or a leader-only stack is not tested by this fix), and infantry stacks SHALL keep that hex as a goal until an own personnel unit
holds it. With 0 the behaviour SHALL be the current one.

#### Scenario: Tank alone in the target building
- **WHEN** an own tank is alone in a one-hex target building, no enemy is visible there, and an own infantry stack can reach it
- **THEN** with the flag 1 the hex is still a goal hex of the infantry stack, and with 0 it is not

#### Scenario: Infantry already holds the building
- **WHEN** an own personnel unit stands in the target building next to the tank
- **THEN** the hex is treated as held under both flag values

### Requirement: FIX-002 — Line-of-sight firepower goal
With `fixLosFp` = 1 the plan for a `losFp` leaf (a firepower requirement against Locations in line of sight, not counting Area Fire)
SHALL (a) demand as many MANEUVER stacks as are needed to bring the missing firepower to bear (at least the number of stacks whose
normal-range firepower covers the missing amount, never fewer than `pMinDemand`), and (b) accept as goal hexes only hexes from
which the stack's own normal range, not Long Range, reaches a counted target hex with a clear line of sight. With 0 the
behaviour SHALL be the current one.

#### Scenario: Goal hexes within normal range
- **WHEN** a squad with normal range 4 plans for a `losFp` leaf whose target is 5 hexes from a candidate hex
- **THEN** with the flag 1 that hex is not a goal hex, and with 0 it is

#### Scenario: Demand follows the missing firepower
- **WHEN** a `losFp` leaf needs 12 firepower and each stack in range brings about 3
- **THEN** with the flag 1 the demand is at least 4 stacks, and with 0 it is `pMinDemand`

### Requirement: FIX-003 — No fire into own Melee
With `fixOwnMeleeFire` = 1 the fire score SHALL exclude own units from the target set of an attack on a Location in Melee (an own
unit in the hex is never counted as a hit target), SHALL subtract the expected own loss (break, reduction, elimination weighted
like an enemy equivalent) from the value, and SHALL therefore not choose a fire whose expected value is only the breaking of own
units. With 0 the behaviour SHALL be the current one.

#### Scenario: Only own units gain
- **WHEN** an attack on a Melee hex holding the enemy's unbroken unit and two own units would break the own units more likely than the enemy
- **THEN** with the flag 1 the score is below that of the same attack without own units, and with 0 it is not

#### Scenario: Hex without own units
- **WHEN** a Location holds only enemy units
- **THEN** the score is identical under both flag values

### Requirement: FIX-004 — Small arms against vehicles
With `fixSmallArmsVsVehicles` = 1 an attack that can only affect vehicles, made with weapons that cannot harm them (infantry small
arms and machine guns fired as Infantry Fire Table attacks, including an anti-tank rifle declared in such an attack when the rules give it no effect on the target; not ordnance and not the To Hit / To Kill actions of anti-tank weapons), SHALL score 0 for the vehicle targets instead of the outcome of a
fire at a morale-`pStandInMorale` unit. Targets that the weapon can affect (ordnance, AT weapons, flame, CE or unarmoured vehicle
crews as the rules define) SHALL keep their score. With 0 the behaviour SHALL be the current one.

#### Scenario: Rifle fire at a tank
- **WHEN** a rifle squad considers a fire at a hex that holds only an armoured tank
- **THEN** with the flag 1 the fire scores 0 and with 0 it scores like a fire at a morale-7 squad

#### Scenario: Ordnance at a tank
- **WHEN** an AT gun considers the same hex
- **THEN** the score is identical under both flag values

### Requirement: FIX-005 — Close Combat attack
With `fixCcAttack` = 1, at a Close Combat declaration every own unit that the rules allow to attack in the hex SHALL declare the
attack (choosing among the legal options by the existing MANEUVER preference, otherwise the first option), regardless of the unit's
role and of whether the hex is a plan goal hex. With 0 the behaviour SHALL be the current one (only MANEUVER units on goal hexes attack).

#### Scenario: Holding unit in Melee
- **WHEN** a HOLD unit of the defender is in Close Combat and may attack
- **THEN** with the flag 1 it declares the attack and with 0 it declares none

#### Scenario: Unit that may not attack
- **WHEN** the rules allow no attack declaration for a unit (for example a broken unit)
- **THEN** it declares none under both flag values

### Requirement: FIX-006 — Defender against area-clearing conditions
With `fixClearPosture` = 1, a side that defends against `noGoodOrderEnemyIn` or `clearAreas` conditions (verb `clear` produced by
those kinds) SHALL set the `hold` posture with the condition's area hexes as goal hexes: a stack outside the area SHALL move toward
the nearest free area hex that is not exposed beyond `pStopThreat`, and stacks inside the area SHALL stay; the `inPlace` posture
SHALL remain for the verbs `afv` and `killCvp`. Only the `clear` branch changes: the `hold` posture that `pDefKeepAchieved` keeps for an achieved reversible goal is not touched. With 0 the behaviour SHALL be the current one.

#### Scenario: Reinforcements outside the area
- **WHEN** a defender stack stands outside the area an attacker must clear, with a free area hex within reach
- **THEN** with the flag 1 its goal is that hex, and with 0 the stack holds its own hex

#### Scenario: Armour-lead condition
- **WHEN** the attacker's condition has the verb `afv`
- **THEN** the posture and the assignments are identical under both flag values

### Requirement: FIX-007 — Neutrality of existing bots and flag defaults
The six flags SHALL be 0 in `DEFAULT_PARAMS2` and in every registered bot except `heuristic2-f1` and a search bot whose delivered configuration was validated with them (SEA-004 of `search-bots-r3`, by an amendment of its SRC-008). With all six at 0 every decision of
Heuristic 2 SHALL equal the decision before this change: an identity test SHALL replay recorded games of `heuristic2`,
`heuristic2-t0` and `heuristic2-v20` in at least 8 scenarios, both seats, and compare every action. The flags SHALL be 0/1 numbers
accepted by `mergeParams2`; the new keys change `describe().paramsHash` of every bot and nothing else, and a merged parameter set then has
47 fields instead of 41 (the 41-field count of TUN-004 and the base hashes recorded by earlier tuning runs refer to the key set before this
change and stay valid for the runs that recorded them under their pinned engine commit; no earlier run directory, space file or
recorded base hash is edited). The base vector and the comparator of the Stage B defender tuning (DEF-001, DEF-005) SHALL keep the six flags at 0, so
those canaries and validations keep measuring the unfixed default defender.

#### Scenario: Identity with the flags off
- **WHEN** recorded games of `heuristic2`, `heuristic2-t0` and `heuristic2-v20` are replayed with this change in place
- **THEN** every action equals the recorded action

#### Scenario: Stage B reference stays unfixed
- **WHEN** the Stage B defender validation runs
- **THEN** its base vector is the default Heuristic 2 of its pinned engine commit (on an engine that carries this change: the defaults with the six flags at 0), and its decisions equal the recorded ones

#### Scenario: One flag at a time
- **WHEN** exactly one flag is set to 1
- **THEN** no code path of the other five fixes is taken (verified by a unit test per flag on a position where only that fix applies)

### Requirement: FIX-008 — Pre-registered validation
Before `heuristic2-f1` is delivered, the candidate (defaults + six flags at 1) SHALL be compared with the default `heuristic2` on fresh
seeds (prefix `fixv`, disjoint from every other seed prefix in use: `tune-g`, `tune-d`, `cal`, `scal`, `gate`, `val`, `valb`, `sval`, `arena`, `d`), plain and mirrored, in the 25 rated scenarios, with these checks (paired by seed, bootstrap 95% intervals):
- F1: the attacker seat against `pass`, 40 games per scenario (1000 games): the pooled win rate is not lower than the default's,
  and in each of sk-s31, lma-4, sk-s33 the wins are higher than the default's (a paired interval above 0 pooled over the three).
- F2: the attacker seat against the default H2 defender, 1000 games: the paired gain has a lower bound above -0.02.
- F3: the defender seat against the default H2 attacker and against R1, 500 games each: the attacker's win rate against the
  candidate is not higher than against the default (paired lower bound of the reduction above -0.02), and in lma-6 it is lower.
- F4: against `random` on both seats, 500 games each: no drop larger than 0.03, zero errors, no capped game.
- F5 (canaries): in each of the 25 scenarios the candidate's attacker-vs-`pass` wins are not lower than the default's by more than 3 of 40.
A candidate with any failed game of the candidate or the default, or any capped game of the default, is "insufficient data (rerun the same --out)", never accepted; a capped game of the candidate itself is "rejected" (as DEF-005). If the full
candidate fails, each fix SHALL be validated alone (flag by flag) with the same checks, and the accepted subset, if any, becomes
`heuristic2-f1`; the result with no accepted fix is "no accepted improvement". In the flag-by-flag stage the two target-specific clauses of F1 (the
gain in sk-s31, lma-4 and sk-s33) and of F3 (lower in lma-6) apply to a single flag only in the scenarios that flag's fix targets, fixed here before
any validation game is played: `fixLosFp` in sk-s31, `fixVehicleInTarget` in lma-4 and sk-s33 (F1 clause, pooled over those scenarios), and
`fixClearPosture` and `fixCcAttack` in lma-6 (F3 clause); a flag with no target in a clause is not required to pass that clause. Every other check (the pooled
F1 and F2 non-inferiority, the rest of F3, F4, F5 and the data rules) applies to every flag unchanged. The full six-flag candidate keeps every clause as written.

#### Scenario: Regression in a scenario
- **WHEN** the candidate wins more than 3 of 40 games fewer than the default in one scenario against `pass`
- **THEN** the candidate is not accepted and the report names the scenario

#### Scenario: Flag alone and its target
- **WHEN** the flag-by-flag stage validates `fixLosFp` alone
- **THEN** its F1 target clause is judged on sk-s31 only, its F3 lma-6 clause is not required, and the other checks apply as written

#### Scenario: Insufficient data
- **WHEN** a game of the candidate or of the default ends with an error, or a game of the default is capped
- **THEN** the verdict is "insufficient data (rerun the same --out)"

#### Scenario: Capped candidate game
- **WHEN** a game of the candidate ends capped
- **THEN** the verdict is "rejected"

### Requirement: FIX-009 — Delivery
If a candidate passes FIX-008, the fork SHALL register exactly one new bot `heuristic2-f1`, name "Heuristic 2.4 (play fixes)", version
`2.4`, listed after `heuristic2-d2` and before `heuristic2-v20` (its order relative to `heuristic2-t1`, `heuristic2-t2` and `mcts2` follows the order of delivery), whose parameters are the defaults with the accepted flags at 1; its
identity (id, name, version, parameters, hash) SHALL be asserted by a test written first, with no logic edits in the delivery commit. A
leaderboard run including `heuristic2-f1` SHALL follow, and the submodule pin of the RL repo is bumped in its own commit. If no candidate
passes, no bot is registered and the validation report states it.

#### Scenario: Registry order
- **WHEN** the registry is listed after delivery
- **THEN** `heuristic2-f1` follows `heuristic2-d2` and precedes `heuristic2-v20`, and `heuristic2` is unchanged

#### Scenario: Nothing accepted
- **WHEN** no flag set passes FIX-008
- **THEN** the registry is unchanged and the report says "no accepted improvement"

### Requirement: FIX-010 — Matrix re-run and report
After the validation (whether or not a candidate was accepted), the attacker-versus-defender matrix SHALL be played again on the 25 rated
scenarios, 10 games per (attacker bot, defender bot, scenario) with the seeds of the previous matrix (`arena-0` to `arena-4`, plain and mirrored, so cells are comparable; disjoint from FIX-008's `fixv`), for these bots: `random`, `pass`,
`heuristic` (R1), `heuristic2`, `heuristic2-v20`, `heuristic2-t0`, the gen-10 vector, `heuristic2-d1`, `heuristic2-d2`, the validated
candidate (`heuristic2-f1`, or the full six-flag candidate when nothing was accepted, labelled as unaccepted), and `heuristic2-t1`, `heuristic2-t2` or `mcts2` when registered. Cells of pairs of bots that are unchanged by this change (flags off, FIX-007) MAY be taken from the previous matrix's records (same seeds, identical decisions) and SHALL then be marked as carried over; all cells involving a new bot SHALL be played. The report SHALL give, in
`reports/` of the RL repo (English), the win-rate matrix with Wilson 95% intervals and the number of games per cell, the per-scenario
attacker-versus-`pass` table with the earlier numbers beside it, the change of each cell against the previous matrix of the same
bots, and the number of failed or capped games (excluded from nothing: they stay in the denominators).

#### Scenario: Matrix includes the new bots
- **WHEN** the matrix is reported after delivery
- **THEN** every bot listed above appears as an attacker row and a defender column, each cell with its game count and interval

#### Scenario: Comparison with the previous matrix
- **WHEN** a cell exists in the previous 7x7 matrix
- **THEN** the report shows the old and the new rate side by side

