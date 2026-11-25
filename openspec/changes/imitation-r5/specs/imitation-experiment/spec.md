## ADDED Requirements

### Requirement: IME-001 — Seeds, teacher rule and data play
The experiment SHALL use three disjoint seed families, each accepted only by its own command: `r5trn-*` for the training games (only by the data-play
command), `r5acc-*` for the acceptance run (only by `arena validate --mode imitation`); the test split of IMD-004 is carved out of the `r5trn`
clusters and is never used for training or for choosing the epoch. The prefix guard of the arena SHALL reject each family in any other command and
SHALL reject every seed prefix owned by another command (including `sval-*`, `r4trn`, `r4sel`, `r4acc`, the R3 gate prefixes and the tuning prefixes) in the imitation commands. The TEACHER SHALL be frozen in
`experiments/r5-imitation.json` BEFORE any training game is played, with `teacher: { id, spec, reason, source }`: if the R3 verdict of SEA-004 is
`accepted` the teacher is `mcts2` at the primary budget of `experiments/r3-search.json` (`source` is the validation record); otherwise it is the
registered Heuristic 2 variant with the best attacker win rate in the committed R2 leaderboard (`source` names that leaderboard). The training games
SHALL be played with the teacher as attacker against default Heuristic 2 as defender and with the teacher as defender against default Heuristic 2 as attacker
(two groups, each seed in plain and mirrored form; samples come only from the teacher's seat, IMD-003), on the 14 `SEARCH_SCENARIOS`, with
`--record actions`, in `grid` line of sight, with the number of seeds per scenario and the total core-second budget stated in the config and checked
by a `--plan-only` estimate before the run. A data-play command SHALL refuse a config whose teacher is missing or whose estimate exceeds the stated
budget, and SHALL be resumable on the same `--out`.

#### Scenario: Prefix families
- **WHEN** `r5trn-3` is given to the acceptance command, `r5acc-3` to the data-play command, or `sval-3` / `r4acc-3` to either
- **THEN** each is refused with exit code 2 before any game is played and nothing is written

#### Scenario: Teacher frozen first
- **WHEN** the data-play command runs with a config that has no `teacher`
- **THEN** it refuses before any pool starts and names the missing field

#### Scenario: Teacher rule
- **WHEN** the R3 verdict is `accepted`, and then when it is `rejected`
- **THEN** the teacher resolution returns `mcts2` at the primary budget in the first case and the best registered Heuristic 2 variant of the leaderboard in the second, each with its `source`

#### Scenario: Budget refusal
- **WHEN** the `--plan-only` estimate of core-seconds exceeds the budget in the config
- **THEN** the command refuses with exit code 2 and prints the estimate and the budget

#### Scenario: Resume
- **WHEN** the data-play command is rerun on the same `--out`
- **THEN** only the missing games are played

### Requirement: IME-002 — Offline gate on teacher agreement
Before any acceptance game is played, `arena imitation-gate` SHALL evaluate the trained model on the test split of IMD-004 (opened for the first time here) and
compare the top-1 agreement of the student with the teacher's choice against four baselines on the same samples: uniform choice (the expected agreement
`1/n` per decision), the first legal action, the most frequent action type in the train split followed by the first legal action of that type, and
a context-free scorer (the same candidate network without the context input, trained with the same configuration). The gate passes when the paired
cluster-bootstrap lower bound (clusters `(scenario, baseSeed)`, 2000 resamples, seed fixed in the config) of student top-1 minus the top-1 of EACH of the four baselines
is above 0.05 (every baseline, not only the best) AND the student's top-3 agreement is above 0.70. The gate report SHALL list per scenario and per action type the top-1 and top-3 agreement of the student
and of every baseline, the counts, the forced decisions excluded, and the exact decision (`pass`, `fail: not better than baseline`, `fail: top-3 too
low`; when both checks fail the label is `fail: not better than baseline`, and the report also lists the low top-3). A failing gate SHALL stop the experiment (no acceptance run), and the report says so.

#### Scenario: Pass
- **WHEN** the student beats every baseline by a lower bound above 0.05 and has top-3 above 0.70
- **THEN** the decision is `pass`

#### Scenario: Not better than a baseline
- **WHEN** the lower bound is 0.05 or lower against at least one baseline
- **THEN** the decision is `fail: not better than baseline`, every baseline that was not beaten is named and the exit code is 1

#### Scenario: Top-3 too low
- **WHEN** the student beats the baselines but top-3 is 0.70 or lower
- **THEN** the decision is `fail: top-3 too low`

#### Scenario: Test split opened once
- **WHEN** the gate runs
- **THEN** it records the dataset hash and the model hash it evaluated and refuses a model whose provenance dataset hash differs from the manifest it is given

#### Scenario: Baseline arithmetic
- **WHEN** the gate is given synthetic decisions where the teacher always picks the first legal action
- **THEN** the first-legal baseline has agreement 1.0 and the uniform baseline equals the mean of `1/n`

### Requirement: IME-003 — Cost
A single-worker cost pass SHALL measure, on the same scenarios and seeds for every arm (one full game per arm, scenario and seed), the core-seconds of a full game (median and 90th percentile by
nearest rank, `record.ms / 1000`) of the student, of default Heuristic 2 and of the teacher, on the five calibration scenarios of SEA-003, with the machine load
recorded, and the per-decision milliseconds of IMP-005. It SHALL be run after every other timed job on the machine has finished (including the R3 calibration and validation and the R4 cost pass, which use the same scenarios) and SHALL print the load average
before and after. The cost ratios `studentMedian / teacherMedian` and `studentMedian / h2Median` of this pass are reported next to the acceptance numbers; PC3 of IME-004 is decided on the core-seconds
of the acceptance games themselves (all 14 scenarios), and the pass is the cross-check that the two agree within a factor of 1.5, else the report says so.

#### Scenario: Same positions for every arm
- **WHEN** the cost report is produced
- **THEN** each arm lists the same scenarios and seeds and the report gives median and p90 per arm

#### Scenario: Load recorded
- **WHEN** the report is written
- **THEN** it holds the load average before and after the measurement

### Requirement: IME-004 — Acceptance checks
`arena validate --mode imitation` SHALL play, on `r5acc` seeds, in `grid` line of sight, with `--max-steps` 3000 and a per-game watchdog, with the
same seeds in every arm (paired) and plain and mirrored games on the 14 `SEARCH_SCENARIOS`: group ATT (the attacker group, same design as SV1 of SEA-004 of the R3 change but a separate label and without its tuned-H2 arm; the arm as attacker against default H2; arms student,
default H2 and teacher; `r5acc-0 .. r5acc-21`, 44 games per scenario and arm), group PASS (attacker against `pass`; arms student and default H2;
`r5acc-0 .. r5acc-13`) and group DEF (the arm as defender against default H2; arms student and default H2; `r5acc-0 .. r5acc-13`). Seven checks decide:
PC1 (strength): the paired cluster-bootstrap lower bound of student minus default H2 attacker win rate is above -0.05. PC2 (teacher gap): if the teacher's gain over default
H2 is at least 0.05 with its interval above 0, then `(student - H2) / (teacher - H2)` is at least 0.5 (point estimate); otherwise PC2 is
`not applicable` and says why. PC3 (cost): the median core-seconds of a student game is at most 0.25 times the teacher's median when the teacher is a
search bot, and at most 2 times default Heuristic 2's median when the teacher is a Heuristic 2 variant. PC4 (pass guard): the paired lower bound of the student's win rate against `pass` minus default
H2's is above -0.02. PC5 (defender guard): the student as defender minus default H2 as defender is above -0.05 (paired lower bound). PC6 (integrity): zero engine
rejections of an action, zero fall-backs inside the 14 scenarios, zero swallowed errors, zero failed games and zero games capped at the step limit in the student
arm. PC7 (canaries): on the canary set of SEA-004 (`searchCanaries()` of the R3 change, scored from the group ATT games) the student wins at most 2 fewer of the 20 canary games than default H2 (pooled over the 20, not per scenario), where the 20 games are the ones VC4 of VEX-005 selects from the same canary set (the same selection rule, applied to the group ATT games). The verdict `accepted` needs PC1, PC3, PC4, PC5, PC6, PC7 and (PC2 or `not applicable`) all to pass. Precedence as in VEX-005: a capped student game gives `rejected` (a capped game of a comparator arm is treated as a failed one); otherwise a failed or timed-out game of any arm gives
`insufficient data (rerun the same --out)`; a failed or timed-out game is a placeholder so that keys always pair. All arithmetic SHALL reuse the paired
cluster-bootstrap of the R4 change (`validate/stats.ts`), and the clusters are `(scenario, baseSeed)`, as in IMD-004 and IME-002.

#### Scenario: Plan and counts
- **WHEN** `--plan-only` is run
- **THEN** it prints the arms with their spec strings, games per arm (616, 392, 392 for the three groups), the estimate in core-seconds and exits 0 without playing or writing anything

#### Scenario: Accepted
- **WHEN** synthetic outcomes satisfy all seven checks (PC2 may be `not applicable`)
- **THEN** the verdict is `accepted` and the report names the full student spec, the model hash and the parameter hash

#### Scenario: Strength failure
- **WHEN** the student's attacker win rate is far below default Heuristic 2's
- **THEN** PC1 fails, the verdict is `rejected` and the report says `no accepted improvement` with all numbers

#### Scenario: Teacher gap
- **WHEN** the teacher's gain is 0.12 and the student closes 0.04 of it
- **THEN** PC2 fails; and when the teacher's gain is 0.02 PC2 is `not applicable` with the reason

#### Scenario: Cost check by teacher kind
- **WHEN** the teacher is `mcts2` and the student median is 0.30 times the teacher's, and when the teacher is a Heuristic 2 variant and the student median is 2.5 times default Heuristic 2's
- **THEN** PC3 fails in both cases

#### Scenario: Guards
- **WHEN** the student loses 0.03 against `pass` relative to default Heuristic 2, or loses 0.08 as defender
- **THEN** PC4 (respectively PC5) fails

#### Scenario: Integrity
- **WHEN** one student game is capped at the step limit, and when instead one game fails or times out
- **THEN** the first gives `rejected` and the second gives `insufficient data (rerun the same --out)`; with both at once the result is `rejected`

#### Scenario: Canaries
- **WHEN** the student wins 3 fewer of the 20 canary games than default Heuristic 2
- **THEN** PC7 fails

#### Scenario: Refusals before any pool
- **WHEN** the config is missing, the model hash or the dataset hash differs from the config, the engine pin differs from the running checkout, from `experiments/r3-search.json` or, when that file exists, from `experiments/r4-value.json` (all that exist must be equal, as the registry is shared; R4's file is not required, R5 does not need R4's chosen configuration, only its committed feature code), the gate record is missing or says `fail`, the seed prefix belongs to another command, or the timeout is 300000 ms or less
- **THEN** the command exits 2 before any game is played and writes nothing

### Requirement: IME-005 — Delivery
The bot `imit` SHALL be registered in the fork's `BOTS` registry (in the order `mcts2`, `mcts2v`, `imit` among those that exist, that is immediately after `mcts2v` when it exists, else after `mcts2`, else after `heuristic2-t0` (and `heuristic2-t1` when it exists), and in every case before `heuristic2-v20`, with the model embedded as a JSON
file under the bots package) only when the verdict of IME-004 is `accepted` AND the student's gain over default Heuristic 2 in group ATT is at least 0.05 with the
paired interval above 0. When the verdict is `accepted` but the gain is smaller, or when it is `rejected` or `insufficient data`, only the model, the config and the verdict record
are committed in the RL repo and nothing is registered. The report SHALL state which of the cases occurred and the delivery decision with its reason.

#### Scenario: Registered
- **WHEN** the verdict is `accepted` and the gain over default Heuristic 2 is 0.08 with a lower bound above 0
- **THEN** the registry test finds `imit` in `BOTS` at the stated position with the embedded model's hash in its description, and all existing registry entries are unchanged

#### Scenario: Accepted but not better
- **WHEN** the verdict is `accepted` and the gain is 0.03
- **THEN** `deliveryEligible` is false, the note says the student is cheaper but not stronger, and `BOTS` is unchanged

#### Scenario: Not accepted
- **WHEN** the verdict is `rejected` or `insufficient data`
- **THEN** nothing is registered and the report says `no accepted improvement`

### Requirement: IME-006 — Reproducibility record and report
Every game of the experiment SHALL be stored with the bot name and parameters (the model hash and path for the student), the scenario, the git commit of the
RL repo and of the pinned engine, the command, the parameters and the local diff (as the arena already records) and the full trajectory. Each report (gate, cost,
acceptance) SHALL be written in English, SHALL list the plan, the command, the engine pin, the dataset and model hashes, the load average before and
after, and a leaderboard per scenario and side and overall with Wilson 95% intervals for the arms played. The acceptance report SHALL contain a limits paragraph that
states: the student is trained on teacher states only (no correction of its own distribution shift), the 13 scenarios outside the 14 `SEARCH_SCENARIOS` (the hidden-information and unrated ones) are not played by the student and the bot plays plain Heuristic 2 there, and the
results hold only for the 14 `SEARCH_SCENARIOS` and for the default Heuristic 2 opponent.

#### Scenario: Records carry provenance
- **WHEN** a student game is recorded
- **THEN** the record names the bot `imit` with the model hash and path, the scenario, the commits, the command and the local diff

#### Scenario: Leaderboard
- **WHEN** the acceptance report is written
- **THEN** it holds a table per scenario and side and an overall table with Wilson intervals and the limits paragraph
