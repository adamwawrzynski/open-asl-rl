## Context

R5 was rejected (see the proposal). The diagnosis used only what R5 left on disk: the R5 dataset (75 330 training decisions), the R5 acceptance records (784 student and H2
games against `pass`) and the code of `features.ts`. It found no arithmetic defect in the encoder; it found that the candidate vector cannot distinguish moves (ceiling
0.746, `move.step` 0.545) and that the student fails exactly where a path round terrain is needed. That is a hypothesis about the cause, not a proof: nothing was replayed step by step
and no richer feature was tried. R5b is the experiment that tests it, with everything but the representation held fixed.

## Goals / Non-goals

Goals: add the information the Heuristic 2 planner and the rules already use for its moves (path cost, threat, terrain, unit state, victory progress); keep the experiment
comparable with R5 (same data, teacher, trainer, gate, checks and thresholds, fresh seeds); make the result usable as the observation of R6.

Non-goals: a raw board tensor or a graph network (D3); new teacher data or DAgger (needs the teacher online, deferred to R6); changing a threshold after seeing a number (D4); changing the
rejected R5 verdict.

## Decisions

### D1 — Schema 2 is an additive superset of schema 1
Every schema 1 entry stays in place; new entries are appended. The R5 student stays loadable and plays unchanged (IMF-002), and any difference between the two students comes from the added
entries and not from a dropped one. Alternative: redefine the vectors freely. Rejected: it would break the reproducibility of the archived R5 result and mix two effects.

### D2 — The planner is read, not copied
Path cost, threat map, goal hexes and `expectedIftSeverity` are the functions Heuristic 2 and the R3 search already use; schema 2 calls them (read-only) so the student sees the same cost
the teacher's rollouts used. Cost: the features then depend on the planner, so a planner change changes the vectors; the engine pin of a run and `FEATURE_SCHEMA_V2` in the model guard this.
Performance: a path query per candidate is the expensive part. The implementation is free to compute one cost field (backwards from the goal hexes) per decision and look candidates up, or to cache
per (view, start hex); IMF-004 measures the result, the algorithm is not part of the requirement.
- Alternative: hex coordinates and terrain codes only (cheap, no planner). Kept as a fallback ONLY through a new change if the cost check fails: with the thresholds fixed in advance, a failed cost check
  is a result, not a reason to quietly weaken the features.

### D3 — No raw board encoding in R5b
A convolutional or graph encoder needs the whole map as input and far more data than 75k decisions; failing would again not say whether the representation or the data was the problem. The features of
D2 are what the teacher's own logic uses, which makes the test of the hypothesis sharp. A board encoding is a topic for R6, where the data volume is not limited by the cost of a teacher.

### D4 — One attempt, thresholds before results
The ceiling and cost thresholds (0.90 overall and 0.85 for `move.step`, both on the VALIDATION split so the test split stays closed until the gate; 3.0 core-seconds per game) and the acceptance checks are fixed here. Otherwise a feature list could be adjusted until the acceptance
seeds are won, and the "fresh seeds" would be fresh only in name. The diagnosis looked at the R5 acceptance records, but only at aggregates (action histograms, objective fractions per scenario), which is why
the new acceptance uses new seeds. Cost if wrong: another change. The 0.90 / 0.85 values are chosen as "most of the decisions can in principle be told apart" and are the user's to confirm at the checkpoint.

### D5 — The ceiling is a necessary condition only
Adding a unique number (hex coordinates) raises the ceiling to 1 and generalises nothing. The ceiling therefore only stops a change whose features cannot separate the moves; the gate (a held-out split by game cluster)
and the acceptance (fresh games) decide. The coordinates of the start and target hex are included deliberately (the 14 scenarios are fixed and a position matters), and the gate's cluster split is what would show memorisation.

### D6 — Seeds, arms and what is reused
All arms of the acceptance are played again on `r5bacc-` seeds (about 2.5 hours at the R5 measurement), so the student, H2 and the teacher see the same games. Reusing the R5 records of H2 and the teacher on `r5acc-` seeds
would save the time but those seeds were seen in the diagnosis. The R5 student's numbers are quoted from the R5 record and marked as unpaired. The cost pass is repeated for the new student; the teacher and H2
timings may be reused from the R5 cost pass only when the tool accepts the same pin and positions, otherwise it is run again.

## Rulings

- The acceptance seed prefix becomes a configuration value (task 3.2) because the tool fixes `r5acc-`; a prefix equal to any earlier family is refused.
- IMF-003 requires the re-extraction to reproduce the R5 counts exactly; a difference is treated as a defect, never as new data.
- No ADR: the delta only ADDS requirements in a new capability and modifies no canonical spec.

## Risks

- The label still carries what the sample cannot: `mcts2` picks a preset at the start of its turn and Heuristic 2 keeps a turn plan in memory. Part of the label is unpredictable from any view; the gate measures how far.
- Compounding error is untouched: the student still meets states the teacher data never covered.
- Cost: planner calls on every candidate may exceed the budget (IMF-004 stops before training; the check is cheap).
- Coupling: schema 2 changes with the Heuristic 2 planner; the engine commit is recorded in every model and dataset.
- A fixed list can miss the information that matters; then R5b is rejected and the next step is R6 with a learned board encoding, not another round of hand-made features.
