## Why

Stage A (`tune-heuristic2-parameters`) tuned Heuristic 2 as an **attacker** only: the objective counted attacker wins against a
frozen default H2 defender and against `pass`. The defender side was left to chance: the three defender-only parameters
(`pCounterattackRatio`, `wPreserve`, `pDefFireEndBelow`) were fixed at their defaults, and Stage A's validation only guards that
the tuned bot is **not worse** as a defender (V5). The attacker-vs-defender matrix of 2026-11-20 shows the headroom: the default H2
defender holds 62-70% of the games against H2 attackers, never 100%, and the defender postures (`hold`, `exit`, `clear`) are
exactly where those three parameters act. This change runs the deferred Stage B: tune the defender, with the same discipline as
Stage A (pre-registered protocol, fresh-seed validation, a guard on the other seat, delivery only when accepted).

## What Changes

- A **defender search space** (`experiments/tune/stageB.space.json`): the three defender-only genes with bounds, every other
  parameter held at the **base vector** (the accepted Stage A vector, else the default).
- A **defender objective** for the existing tuner: the candidate plays the defender against two frozen attackers (the default H2
  attacker and a stronger tuned one), scored by defender wins over the 20 training scenarios. No new measurement feature: the
  gauntlet already seats a candidate as defender when an opponent has the role `attacker`; this change proves it with tests and
  adds the config.
- A **defender validation** (`arena validate --mode defender`): paired, fresh seeds `val-*`, with a defender gain threshold, a
  strength guard, canaries, held-out scenarios, an **attacker-seat neutrality check** (the three genes must not change attacker
  play) and a `random` guard. Accepted only with zero failed or capped games.
- Delivery only if accepted: one registry bot `heuristic2-t2` in the fork (identity and ordering fixed in the spec), no logic edits.

Non-goals: shared fire/path/weight genes (a later Stage B2 if the three genes give too little: they move the attacker too and need a
two-sided guard); per-side overrides in the hash; new bot logic; learning; changing Stage A's results; the app default opponent.

## Capabilities

### New Capabilities
- `heuristic2-defender-tuning`: the defender search space, objective, campaign, validation, neutrality check and delivery.

### Modified Capabilities
<!-- none: ARN-001..004 and TUN-001..008 live in the still-pending change `tune-heuristic2-parameters` and are reused, not modified -->

## Impact

- RL repo `open-asl-rl`, branch `feat/r2b-stageb` (off `feat/r2b-tuning`): `experiments/tune/stageB.{config,space}.json`,
  `packages/arena/src/validate/{plan,verdicts,run,report}.ts` (a `defender` mode), tests, reports.
- Fork `open-asl`: a registry entry at delivery only (`heuristic2-t2`); H2 logic untouched.
- Compute: about 3 h of background work for the campaign at 5 workers and about 2-3 h for the validation (estimates, calibration decides);
  nothing starts before the Stage A validation (`runs/r2b-validation`) has finished, because the machine is shared.
- Depends on: the Stage A validation outcome (it fixes the base vector and the second frozen attacker); the pinned engine commit
  `53dda1f`, as in Stage A.
