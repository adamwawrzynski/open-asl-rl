# R4 learned state value: verdict (2026-11-26)

**No accepted improvement.** Nothing is registered; the registry is unchanged (VEX-006 not eligible).

- Gate (VEX-002): passed, AUC 0.8099 against 0.6560 for the hand-weighted evaluation.
- Cost (VEX-003): `evaluateLearned` median 0.206 ms against 0.094 ms for `evaluate` (about 2.2x), about 0.07% of one rollout.
- Selection (7 arms, 224 games each): all arms within noise of each other (win rates 0.286 to 0.321, SE about 0.03); the cheapest within 0.03 of A0 was chosen: 4 simulations, opponentTurns 0.
- Acceptance (3416 games, 0 failed, 0 capped, 0 swallowed): VC1 FAIL (candidate - mcts2@16: -0.0195, paired interval [-0.0503, 0.0114], needs lower bound above -0.03); VC2 to VC6 pass.
  The candidate costs a quarter of mcts2@16 (median 13.3 against 53.6 core-seconds per game) and beats the default H2 attacker against Pass by +0.128, but its gain over plain H2 in SV1 is +0.0325 with interval [-0.0114, 0.0731], below the 0.05 needed.
- Reading: the learned value makes 4-simulation search roughly as strong as 16-simulation search for a quarter of the compute, but not demonstrably stronger than plain Heuristic 2 on these 14 scenarios. The model (`experiments/r4-value-model.json`), config and verdict stay in the RL repo as the record.

Full reports in this directory: `...-validation.md` (acceptance), `...-selection.md`, `...-cost.md`, `...-gate.md`. Raw data: `runs/r4-accept`, `runs/r4-select`, `runs/r4-cost` (outside the repo).
