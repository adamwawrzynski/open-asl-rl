## ADDED Requirements

### Requirement: VEX-001 — Pre-registered protocol and seed discipline
The experiment needs the R3 calibration's `experiments/r3-search.json` (primary budget P and engine pin); without it, or when it says
"search not affordable", the change does not start. It SHALL run in this order, each phase writing its result before the next starts: (1) data play and extraction (VAL-004);
(2) training (VAL-005); (3) the predictive gate (VEX-002); (4) the cost measurement (VEX-003); (5) the configuration choice on selection
seeds (VEX-004); (6) the acceptance run (VEX-005); (7) delivery (VEX-006). All games SHALL be played in the `grid` line-of-sight mode
with `--max-steps` 3000 and a per-game watchdog (a limit of 300000 ms or less is refused). Seed prefixes SHALL be `r4trn` (training and
validation data), `r4sel` (configuration choice) and `r4acc` (acceptance); each SHALL be accepted only by the command of its phase and
refused by every other command, and SHALL be disjoint from every earlier prefix (`tune-g*`, `cal*`, `val*`, `valb*`, `fixv*`, `arena-*`,
`d*`, `gate*`, `scal*`, `sval*`). The engine commit SHALL be frozen at the one recorded in `experiments/r4-value.json` for every
phase, and that commit SHALL equal the engine pin of `experiments/r3-search.json` (SEA-006); a run at another commit SHALL be refused. The
test rows of the predictive gate are positions replayed from the second R3 gate's records at this pin, with the checkpoint-hash check of
VAL-004 (they are not new games, and a record that does not replay at the pin is excluded and counted). Every game record SHALL carry the bot specs (including the model hash), scenario, seed,
git commit, command and local diff of the existing arena records.

#### Scenario: Seed prefix guard
- **WHEN** the acceptance command is given the prefix `r4sel`, or the selection command the prefix `r4acc`
- **THEN** it exits with a usage error before any game is played

#### Scenario: Engine pin mismatch
- **WHEN** a phase is started at an engine commit other than the recorded pin
- **THEN** it is refused with a message naming both commits, and there is no override option

#### Scenario: Watchdog floor
- **WHEN** a per-game watchdog of 300000 ms or less is requested
- **THEN** the command is refused

### Requirement: VEX-002 — Predictive gate
After training, the learned value SHALL be compared with `evaluate` on the test rows (VAL-004; turn 2 and turn 4 rows of the second R3 gate,
as in EVL-003, and all turns as a reported extra). Both values SHALL be taken for the attacker at the same positions. The gate SHALL pass
only if the AUC of the learned value is higher than that of `evaluate` and the 95% cluster bootstrap interval of the AUC difference
(resampling `(scenario, seed)` clusters, 2000 resamples, seeded) lies above 0. Otherwise the result SHALL be "learned value not better"
and the change SHALL stop after reporting (no search validation, no delivery). The report SHALL give both AUCs, the difference with its
interval, log-loss and a calibration table (ten bins) for the learned value, and the per-scenario AUCs of both.

#### Scenario: Pass
- **WHEN** the learned value has AUC 0.72 and `evaluate` 0.66 with a difference interval 0.02 to 0.10
- **THEN** the gate passes

#### Scenario: Interval touches zero
- **WHEN** the AUC difference is 0.03 with an interval from -0.01 to 0.07
- **THEN** the result is "learned value not better" and the change stops

#### Scenario: Lower AUC
- **WHEN** the learned value has a lower AUC than `evaluate`
- **THEN** the result is "learned value not better" whatever the interval

#### Scenario: Reproduces the baseline
- **WHEN** `evaluate` is scored on the test rows
- **THEN** its pooled AUC equals the 0.656 of the second R3 gate

### Requirement: VEX-003 — Cost of the value
The calibration SHALL report the median and 90th-percentile milliseconds per `evaluateLearned` call and per `evaluate` call on the
five calibration scenarios of SEA-003 (`sk-s7, sk-s28, lma-6, lma-8, demo-crossroads`), measured on positions taken from the `r4trn` games in a
separate single-worker pass, with the machine load recorded. The share of a rollout spent in the value (evaluate time divided by rollout
time) SHALL be reported for both values.

#### Scenario: Both values measured on the same positions
- **WHEN** the cost measurement runs
- **THEN** both values are called on the same set of positions and the report lists the number of calls per scenario

### Requirement: VEX-004 — Configuration choice
The candidate arms SHALL be `mcts2` with `value` (the trained model) over a grid fixed before the first game: `sims` in
{P, P/2, P/4} with P the primary budget of `experiments/r3-search.json` (values below 4 are dropped), crossed with `opponentTurns` in
{0, 1}. The comparator arm A0 SHALL be R3's `mcts2` (hand-weighted evaluation) at P. Each arm SHALL play the attacker seat against the
frozen default Heuristic 2 defender on the 14 `SEARCH_SCENARIOS` with 8 seeds per scenario (`r4sel`, plain and mirrored). The configuration
SHALL be the one with the lowest median core-seconds per game among those whose win rate is not below A0's by more than 0.03; if none
qualifies the result SHALL be "no configuration chosen" and the change SHALL stop after reporting. The choice is written to
`experiments/r4-value.json` before any acceptance game is played.

#### Scenario: Cheapest qualifying
- **WHEN** three arms are within 0.03 of A0's win rate with median core-seconds 40, 25 and 60
- **THEN** the arm with 25 is chosen

#### Scenario: None qualifies
- **WHEN** every candidate's win rate is more than 0.03 below A0's
- **THEN** the result is "no configuration chosen" and no acceptance game is played

#### Scenario: Frozen before acceptance
- **WHEN** the acceptance command starts
- **THEN** it reads the chosen configuration from the committed config and refuses to run if it is absent

### Requirement: VEX-005 — Acceptance (same strength, cheaper)
The chosen configuration SHALL be accepted only if all of the following hold on `r4acc` seeds, every arm on the same seeds, plain and
mirrored, with the play settings of SEA-004 (`grid`, `--max-steps` 3000, a per-game watchdog, the same 14 scenarios and game counts). The
acceptance criteria are those of this requirement alone: SEA-004's SV1-SV5 are not applied to the candidate (its question is
"same strength, cheaper", not "better than plain H2"; the gain over plain H2 is a condition of delivery, VEX-006):
- VC1 (strength): as attacker against the frozen default Heuristic 2 defender over the 14 scenarios with 44 games per scenario, the
  lower bound of the paired 95% interval of (candidate win rate - A0 win rate) is above -0.03;
- VC2 (cost): the median core-seconds per game of the candidate is at most half of A0's;
- VC3 (`pass`): as attacker against `pass`, 28 games per scenario, the lower bound of the paired interval of (candidate - default H2
  attacker) is above -0.02;
- VC4 (canaries): on every canary scenario of the 14 (the same set as SEA-004), in the first 20 games of VC3 at most 2 fewer wins than the
  default Heuristic 2 attacker on the same seeds;
- VC5 (defender): as defender against the default Heuristic 2 attacker, 28 games per scenario, the lower bound of the paired interval of
  (candidate - default H2 defender) is above -0.03;
- VC6 (integrity): zero failed, crashed or timed-out games and zero swallowed errors over all games.
The arms of VC1 SHALL be the candidate, A0 and the default Heuristic 2 attacker (to state the candidate's gain over plain H2 whatever
R3's outcome was). Verdict precedence (the rule of the H2 fixes validation and of the search validation tool, stated here because SEA-004 does not define it): a
"capped" game is a game that reached `--max-steps` without a result; a capped candidate game gives "rejected" (a capped game of a comparator arm
is treated as a failed one); otherwise a failed or timed-out game of any
arm gives "insufficient data (rerun the same --out)"; otherwise any failed check gives "rejected" and all passing gives "accepted". Median and p90
core-seconds per game SHALL be reported next to the win rate of every arm. If not accepted, the report SHALL say "no accepted
improvement" and give the numbers. The paired intervals SHALL be bootstrap over `(scenario, seed)` clusters.

#### Scenario: Accept
- **WHEN** the candidate's VC1 lower bound is -0.01, its median core-seconds are 40% of A0's and VC3 to VC6 hold
- **THEN** the report marks it accepted and names its full `mcts2+...` spec, model hash and parameter hash

#### Scenario: Reject on cost
- **WHEN** VC1 holds but the median core-seconds are 70% of A0's
- **THEN** the result is "rejected" with the numbers

#### Scenario: Reject on a canary
- **WHEN** VC1 and VC2 hold but the candidate loses 4 of 20 wins more than default H2 on a canary
- **THEN** the result is "rejected"

#### Scenario: Insufficient data
- **WHEN** a game of any arm times out and no candidate game is capped
- **THEN** the verdict is "insufficient data (rerun the same --out)" and VC6 fails

#### Scenario: Gain over plain H2 reported
- **WHEN** the acceptance run finishes
- **THEN** the report states the candidate's win-rate gain over the default H2 attacker with its paired interval, whatever the verdict

### Requirement: VEX-006 — Delivery
Whatever the outcome, the artifacts of the phases that were completed (the trained model, the chosen configuration, the verdict or the
stop result of VEX-002 / VEX-004) SHALL be committed in the RL repo as the record; a stopped change commits only what it has produced.
The fork's registry SHALL gain a bot only if the acceptance verdict is "accepted" AND the candidate's win rate exceeds that of the default
Heuristic 2 attacker by at least 0.05 with a paired 95% interval above 0 (the form of SEA-004's SV1, from the VC1 arms): a cheaper search
that is no better than plain Heuristic 2 is not delivered. The entry is its own bot `mcts2v` (the R3 `mcts2` entry of SEA-006, when it
exists, is neither replaced nor changed), with the model embedded and its default `sims` and `opponentTurns` taken from the chosen
configuration (the chosen budget is part of this bot's definition; SEA-004's rule that other budgets never grant acceptance concerns the
R3 `mcts2` and is not applied here). It is listed after the R3 `mcts2` entry when that exists, otherwise after `heuristic2-t0` (and
`heuristic2-t1` when it exists), and in every case before `heuristic2-v20`; a failing identity test is written first (every existing bot's decisions
unchanged) and there is no logic edit. Otherwise nothing is registered.

#### Scenario: Not accepted
- **WHEN** the verdict is "rejected" or "insufficient data"
- **THEN** the fork's registry is unchanged

#### Scenario: Accepted but no gain over plain H2
- **WHEN** the verdict is "accepted" but the gain over the default Heuristic 2 attacker is 0.02 with an interval including 0
- **THEN** the registry is unchanged and the report says the cheaper search is not better than plain Heuristic 2

#### Scenario: Accepted and better than plain H2
- **WHEN** the verdict is "accepted" and the gain is at least 0.05 with a paired interval above 0
- **THEN** the registry lists `mcts2v` with the chosen configuration, before `heuristic2-v20`, and the decisions of every other registered bot are unchanged
