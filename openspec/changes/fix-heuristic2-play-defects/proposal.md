## Why

Two read-only analyses of recorded games (`open-asl/experiments/M1-vspass-failures.md`, `M1-defender-failures.md`, 2026-11-23)
found concrete play defects in Heuristic 2 (H2), not weight problems. Against `pass` (a defender that never acts) the best
attacker vector wins 222/250 games; the 28 losses sit in a few scenarios and have identifiable causes: a tank alone in a
one-hex target building makes it useless to every infantry stack (lma-4: 17 of 17 losses; sk-s33: 22 missing buildings),
the `losFp` goal moves 2 of 10 stacks and accepts firing hexes beyond the squads' normal range (sk-s31: 0/40, while the
ALL_IN preset wins 4/4 replays), and H2 fires into Melee hexes that hold its own units (lma-10: 122 shots, 68 own units hit
in 10 games). As a defender H2 beats R1 almost always (R1 won 2 of 1000 games, both against H2 2.0), but in `lma-6` and
`sk-s17` it concedes 3x R1's attacker wins because the `clear` and `presence` postures freeze the force, and no
non-MANEUVER unit ever attacks in Close Combat. Tuning cannot fix a logic defect; it only works around it (the tuned vectors
win more in lma-4 only because they happen to put infantry in earlier).

## What Changes

- Six behaviour fixes in `packages/bots/src/heuristic2/` of the fork, each behind its own 0/1 parameter (the pattern of
  `pDefKeepAchieved`), default 0 so that every existing bot (`heuristic2`, `heuristic2-v20`, `heuristic2-t0`, `heuristic2-d1/-d2`,
  the tuned vectors, search presets) keeps its decisions bit for bit:
  1. `fixVehicleInTarget`: a vehicle does not count as "own unit in the target" for Control of a building hex.
  2. `fixLosFp`: the `losFp` goal asks for the movers it needs and for firing hexes within each stack's normal range.
  3. `fixOwnMeleeFire`: fire scoring excludes own units in a Melee hex and subtracts their expected loss.
  4. `fixSmallArmsVsVehicles`: infantry small-arms fire at vehicle-only hexes is not scored as fire at a morale-7 unit.
  5. `fixCcAttack`: every unit that may attack in Close Combat declares the attack (the MANEUVER-only rule is dropped).
  6. `fixClearPosture`: a defender against `noGoodOrderEnemyIn` / `clearAreas` walks into the area instead of freezing.
- A new registry bot `heuristic2-f1` (Heuristic 2.4, play fixes) = defaults with the six flags at 1, **only if** a pre-registered
  validation on fresh seeds passes (no scenario regresses, attacker-vs-`pass` and defender-vs-H2/R1 improve, `random` and
  default-H2 guards hold); otherwise the flags stay off and the result is "no accepted improvement" per fix.
- Out of scope (recorded, not built): the `presence` posture (sk-s17, medium confidence), force split across the targets of an
  `atLeast k` condition (lma-10), exit-hex avoidance, tempo/caution (a tuning matter), a new tuning run on the fixed bot.

## Capabilities

### New Capabilities
- `heuristic2-play-fixes`: the six gated behaviour fixes, the neutrality of the old bots, the validation protocol and the delivery of `heuristic2-f1`.

### Modified Capabilities
<!-- none: no canonical specs exist yet; ARN-001/ARN-003 of `tune-heuristic2-parameters` are used, not modified -->

## Impact

- Fork `open-asl` (branch off `feat/rl-training`): `heuristic2/{params,move,fire,plan,defend,vc,index}.ts`, tests, registry entry at delivery. The only change to existing bots is the new parameter keys, so every `paramsHash` changes (decisions do not; an identity test on recorded games proves it).
- RL repo `open-asl-rl` (branch `feat/h2-fixes` off `feat/r2b-tuning`): validation run/analysis on arena records, report. The pinned engine commit stays `53dda1f` for Stage B; the pin is bumped only in the delivery commit.
- Compute: validation of one candidate bot is about 6000 games (hours on 5 workers); not before the Stage B validation finishes.
- Interacts with: R3 (rollouts use H2: calibration waits for these fixes), Stage B (defender tuning keeps the unfixed defender).
