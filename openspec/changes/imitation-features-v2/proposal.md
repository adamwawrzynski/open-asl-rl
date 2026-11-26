## Why

R5 (`imitation-r5`, archived as rejected 2026-11-26) cloned the R3 teacher (`mcts2` at 16 simulations) into a candidate-scoring network and the student
lost badly: attacker win rate 3.3% against 24.7% for default Heuristic 2 (gain -0.214, interval [-0.253, -0.175]), 17.9% against 78.3% versus `pass`,
and 0 wins in 20 canary games against 6. The code, the gate (top-1 lower bound 0.0508 over the context-free baseline, against 0.05) and the cost
(0.060 of the teacher) were not the problem; the student plays, it moves a lot (94 `move.step` per game against 82 for H2) and does not reach the
objective wherever the way round terrain matters (`sk-s8` 0.00 of the objective against 1.00 for H2, `sk-s19` 0.51 against 0.92, `sk-s28` 0.33
against 0.92) while on open ground (`demo-crossroads`) it wins 22 of 28 against 27 for H2.

Checked on the stored R5 dataset (75 330 training decisions, 1.72 million candidates), the encoder (`FEATURE_SCHEMA 1`) computes what it says (the
`progress` feature equals `unitObjDist - targetObjDist` for all 56 000 steps) but is too poor to tell the teacher's moves apart:
- a candidate is 11 numbers (counts, straight-line distance to the objective, progress in {-1, 0, +1}, firepower, range, flags); no terrain, cover,
  exposure, path cost, position or unit state;
- the best top-1 any model can reach with these vectors (the "separability ceiling": the expected top-1 of an oracle that picks at random among candidates
  with identical type and numbers) is 0.746 over all decisions and 0.545 for `move.step`, which is 28% of the decisions;
- for 75% of the `move.step` decisions the teacher's chosen step has a candidate with an identical vector, and 69% of the decisions tie at maximum progress;
  with the "lowest index among equal logits" rule the student takes the same arbitrary direction every time.

The H2 planner (`findPath` with a threat map: MF plus weighted expected IFT severity, goal hexes, LOS) knows all this and the engine exposes it. This
change feeds the same information to the student and asks the R5 question again with the representation as the only thing that changes.

## What Changes

- `FEATURE_SCHEMA 2`: a strict superset of schema 1 (every old context and candidate entry is kept, in place) plus
  (A) candidate features: path cost to the goal and its change after a step, turns needed, threat and firers of the target hex, TEM and cover change,
  step direction against the goal, expected severity of a shot, stacking and adjacent enemies, normalised target and start position;
  (B) unit state of the acting stack: pinned / broken share, leader, stack size, MF left;
  (C) context: movable and visible counts, front distance, turns left, victory-condition progress fraction.
- Schema 1 stays implemented, so the rejected R5 student remains loadable and reproducible; a model carries its schema and the `imit` bot dispatches on it.
- Re-extraction of the dataset from the STORED R5 training records (`r5trn`, no new data play, same teacher, same games, same decisions, same cluster split).
- Two pre-registered checks BEFORE any training: the separability ceiling must rise clearly, and the featurisation cost must leave room under the PC3
  limit. A failing check stops the change and is reported (no feature tuning loop).
- Retrain with the committed trainer (input sizes follow the manifest), the gate of IME-002 and the acceptance `validate --mode imitation` of IME-004 with the
  SAME checks PC1-PC7 and thresholds on FRESH seeds (`r5bacc-`), so the result is comparable with R5.
- Delivery (registering `imit`) only if accepted with a gain over default H2 of at least 0.05 with the interval above 0 (as IME-005).

## Capabilities

### New Capabilities
- `imitation-features-v2`: the schema-2 features (IMF-001), model/bot dispatch by schema (IMF-002), re-extraction (IMF-003), the pre-training checks
  (IMF-004) and the experiment protocol, acceptance and report (IMF-005).

### Modified Capabilities
None. The R5 capabilities (`imitation-data`, `imitation-policy`, `imitation-experiment`) were archived without a spec sync (the change was rejected), so
there is no canonical spec to modify; this change states its own requirements and refers to the archived R5 requirements by ID where it reuses them
(the trainer IMP-001, the model artifact IMP-002, the forward pass IMP-003, the gate IME-002, the cost IME-003, the acceptance IME-004).

## Impact

- Fork (`packages/bots/src/imitation/`): new `featuresV2.ts` (or an extension of `features.ts`), schema dispatch in the model loader, the forward pass and
  the bot; the extractor takes the schema as a parameter. The heuristic2 and search modules are only READ (the planner, threat map and `expectedIftSeverity`).
- RL repo (`packages/arena`, `python/`): `imitation-ceiling` and `imitation-featcost` commands, an acceptance seed prefix as configuration (`r5bacc-`), the
  trainer reading its input sizes from the manifest; no change to the bridge (still an offline dataset).
- Compute: re-extraction (replay of the stored games, a few hours of one core at most), training on CPU, acceptance of the same size as R5 (3024 games,
  ~2.5 h with the teacher arm). No new teacher data.
- Risk stated in advance: richer features do not guarantee a better player. The label still carries what the sample cannot (the turn plan and the preset
  chosen by `mcts2` at the start of the turn) and behaviour cloning still meets states the data never covered (compounding error, DAgger deferred).
