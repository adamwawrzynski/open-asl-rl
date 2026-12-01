# heuristic2-defender-tuning Specification

## Purpose
TBD - created by archiving change tune-heuristic2-defender. Update Purpose after archive.
## Requirements
### Requirement: DEF-001 — Defender search space and base vector
The defender search space SHALL consist of exactly the genes `pCounterattackRatio` (bounds 0.5 to 4, log scale), `wPreserve` (0 to 4,
linear) and `pDefFireEndBelow` (0 to 0.5, linear), loaded and decoded by the Stage A mechanism (TUN-001). Every other parameter
SHALL be held at the **base vector**: the Stage A vector accepted by its validation, or the default vector when none was accepted;
`pDefKeepAchieved` SHALL stay at 1 (the 2.1 default). The space file SHALL record the base vector and its hash. This space is separate from the Stage A space of TUN-001: the rule of TUN-001 that every non-searched field equals its default applies to the Stage A space only, here the non-searched fields equal the base vector.

#### Scenario: Three genes, base held
- **WHEN** the space file is loaded and a unit-cube point is decoded
- **THEN** at most the three searched parameters differ from the base vector, all within their bounds, every other parameter equals the base vector, and the decoded vector's hash is stable under key order

#### Scenario: Centre is the base
- **WHEN** the base values of the three genes are encoded and decoded again
- **THEN** the decoded vector equals the base vector and carries its hash

### Requirement: DEF-002 — Defender objective
The tuner SHALL score a candidate as the **defender**: the objective J SHALL be the sum over the configured attacker opponents of
`weight x defender wins / games`, averaged over the training scenarios (initially the 20 of TUN-002; DEF-003 lets the calibration change them), where each opponent has the role `attacker`
(the candidate is seated as the scenario's defender) and a failed, crashed or timed-out game counts as a game without a win. The Stage B
config SHALL list two opponents of weight 0.5: the frozen default `heuristic2` attacker and a frozen stronger attacker (the base
vector when it is not the default, else the vector of `heuristic2-t0` given as a `heuristic2+…` variant spec, because the pinned engine registry has no `heuristic2-t0`), 10 initial games per scenario each (5 plain seeds and their mirrors; DEF-003 lets the calibration change them), seed prefix
`tune-d<generation>` (all candidates of one generation play the same seeds). A candidate with any swallowed planner error or fire-outcome error SHALL be flagged and receive objective -1 (TUN-002). A scenario in which every candidate of a generation scored the same SHALL be counted and reported (flat cells), not removed.

#### Scenario: Candidate seated as defender
- **WHEN** a generation is expanded for an opponent with the role `attacker`
- **THEN** in every task the candidate holds the scenario's defender side and the opponent its attacker side

#### Scenario: Wins count the defender
- **WHEN** the defender wins 6 of 10 games against the first opponent and 8 of 10 against the second in a scenario
- **THEN** that scenario contributes 0.5 x 0.6 + 0.5 x 0.8 = 0.7 to J

#### Scenario: Failed game is a loss
- **WHEN** one of the games of a candidate crashes
- **THEN** it stays in the denominator without a win

#### Scenario: Flagged candidate
- **WHEN** a defender candidate triggers a swallowed planner error
- **THEN** its objective is -1 and it is marked flagged in the history

#### Scenario: Flat cells reported
- **WHEN** all candidates of a generation have the same wins in a scenario
- **THEN** the generation report counts that scenario as flat

### Requirement: DEF-003 — Campaign, calibration gate and stopping
The campaign SHALL reuse the Stage A tuner without new search code: CMA-ES (TUN-003), a resumable run with provenance and local-only MLflow
logging (TUN-004), population 8, a budget of 12 generations and the stopping rules of TUN-006. The first population SHALL contain the base vector as the probe in place of the default and `ALL_IN` probes of TUN-004 (`ALL_IN` is an attacker setting). Before the campaign the base vector SHALL be
evaluated 5 times under the Stage B config with 5 seed prefixes (TUN-005); the campaign SHALL NOT start when the standard deviation of the
base objective exceeds 0.03, and its size SHALL be reduced, not the acceptance criteria, when the measured cost exceeds 5 hours at 5 workers; this cap replaces the 6 hours at 6 workers of TUN-005 because the machine is shared. Of TUN-005 only the repeat-and-gate part applies, with the base vector under the Stage B config: the calibration of the default vector under the Stage A config and the `ALL_IN` probe are not repeated. The calibration MAY change the games per scenario (more games to bring the noise under the gate, fewer to fit the cost cap) and MAY replace the 20 training scenarios by a subset of them (never by a held-out scenario), as TUN-002 allows, and the final values SHALL be recorded in the committed Stage B config before the campaign starts.

#### Scenario: Gate on noise
- **WHEN** the base objective has a standard deviation of 0.04 over the five repeats
- **THEN** the controller stops and reports instead of starting the campaign

#### Scenario: Plateau
- **WHEN** the best objective improved by less than 0.01 in the last 8 generations
- **THEN** the campaign stops and reports the reason

### Requirement: DEF-004 — Attacker-seat neutrality
Because the three genes act only for a side with a defender posture, a vector of this space SHALL leave the play of its attacker
seat unchanged: for a sample of at least 250 attacker-seat games (10 seeds on each of the 25 rated scenarios, plain), played against the
default `heuristic2` defender, the winner and the number of actions SHALL equal those of the base vector on the same seeds (seed prefix `valb`, as DEF-005). Any
difference SHALL fail the check and be reported with the scenario and seed.

#### Scenario: Identical attacker play
- **WHEN** a decoded vector and the base vector play the attacker seat on the same seed
- **THEN** the games have the same winner and action count

#### Scenario: A difference fails
- **WHEN** one game of the sample differs in its action count
- **THEN** the check fails and names the scenario and seed

### Requirement: DEF-005 — Defender acceptance validation
A defender vector SHALL be accepted only if all of the following hold on fresh seeds with the prefix `valb` (`valb-<k>`), disjoint from the training seeds and from Stage A's `val-*` seeds, paired
against the base vector on the same seeds: W1 defender vs the default H2 attacker over the 25 rated scenarios with at least 1000 games
improves the defender win rate by at least 0.03 with a paired 95% confidence interval above 0; W2 defender vs the frozen stronger attacker
(at least 500 games) is not lower than the base by more than 0.02; W3 on each defender canary scenario (those rated scenarios in which the default H2 defender won every game, plain and mirrored, against the default H2
attacker in the 6x6 matrix records `runs/vspass-h2-21`, listed in `experiments/tune/stageB.canaries.json`), with 10 plain and 10 mirrored fresh seeds, the vector wins at most 2 fewer games than the
base on the same seeds; W4 the held-out scenarios (`sk-s34`, `sk-s36`, `lma-10`, `sk-s35`, at least 200 games) are not worse than the base;
W5 the attacker-seat neutrality check of DEF-004 passes; W6 defender vs `random` (at least 500 games) is not lower than the base by more than
0.03 with zero swallowed errors and no capped game. The defender's own casualty VP SHALL NOT worsen by more than 10% in W1. A vector with
any failed or capped game of the base or of itself SHALL NOT be accepted: the result is "insufficient data (rerun the same --out)" for failed games and for capped base games; a capped game of the vector itself fails W6 ("rejected").
If no vector passes, the result SHALL be reported as "no accepted improvement" with the numbers.

#### Scenario: Reject on a canary
- **WHEN** a vector gains 0.04 on W1 but loses 4 of 20 wins on a defender canary
- **THEN** it is rejected

#### Scenario: Accept
- **WHEN** a vector passes W1 to W6
- **THEN** the validation report marks it accepted and names the vector and its hash

#### Scenario: Insufficient data
- **WHEN** the base vector has one capped game
- **THEN** the verdict is "insufficient data" and no vector is accepted

### Requirement: DEF-006 — Validation tooling mode
`arena validate` SHALL accept `--mode defender` (default `attacker`, the Stage A behaviour unchanged) which builds the W1 to W6 plan
from DEF-005, shares games between arms that are the same game (W1's first seeds contain W4's), prints
the plan with the estimated core-seconds before playing, resumes with the same `--out`, and writes a report in the format of the Stage A report. With `--plan` it prints the plan and the estimates and plays nothing.
The Stage A plan, verdicts and report SHALL be unchanged for `--mode attacker`. A capped game is one stopped at the action cap (`--max-steps`, ARN-004).

#### Scenario: Default mode unchanged
- **WHEN** `arena validate` runs without `--mode`
- **THEN** its plan and verdict rules equal Stage A's

#### Scenario: Defender plan
- **WHEN** `arena validate --mode defender --plan` runs
- **THEN** it prints W1 to W6 with game counts and estimated core-seconds and plays nothing

### Requirement: DEF-007 — Frozen engine and delivery
The engine commit SHALL stay the pinned Stage A commit (`53dda1f`) for the calibration, campaign and validation, and the bot logic and
game rules SHALL NOT be edited. An accepted defender vector SHALL be delivered to the fork only as a registry bot with id `heuristic2-t2`,
name "Heuristic 2.3 (tuned)", version `2.3` (whether or not `heuristic2-t1` exists), whose `describe().params` equal the base vector with the three tuned genes and whose hash
differs from `heuristic2`, from `heuristic2-t0` and from `heuristic2-t1` when it exists; it SHALL be listed after `heuristic2-t1` (or
`heuristic2-t0` when `heuristic2-t1` does not exist) and before `heuristic2-v20`. A leaderboard re-run including it SHALL follow.

#### Scenario: Tuned defender bot identity
- **WHEN** the registry is read after delivery
- **THEN** `heuristic2-t2` exists with the vector's parameters, a hash different from the other `heuristic2*` bots, and the listed order

#### Scenario: No logic edits
- **WHEN** the delivery diff in the fork is reviewed
- **THEN** it touches only the registry entry, the vector constant and their test

