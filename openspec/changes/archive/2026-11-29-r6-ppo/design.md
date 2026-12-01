## Context

R5/R5b produced a candidate-scoring network (context encoder + candidate encoder + action-type embedding + head) with a TypeScript forward pass (parity 1e-4) and the schema 2 encoder (33 candidate / 52 context
features; projected featurisation 0.75 core-s per game). The arena plays deterministic seeded games on a worker pool; `observeVictory` gives the potential. R6 adds the optimiser (PPO) and the loop. The R5b result
that matters here: candidate features carry most of the signal (a context-free scorer reaches 0.70 top-1 against 0.75 with context), so the schema 2 candidate encoding is the observation and nothing richer is built now.

## Decisions

### D1 — The bridge is iteration-synchronous, not a live per-step server (the one decision the user should check)
Options:
- (A) **Live per-step bridge**: a Python process owns the policy; N Node workers send each observation over stdio/socket/HTTP and wait for the action. Matches the plan's wording ("most Node-Python") and is what R8 needs
  (a GPU server batching inference for a large network). Cost: an IPC round trip per decision (about 0.1-1 ms plus Python scheduling, against ~1 ms for the engine step and a ~0.05 ms forward pass of a 200k-weight MLP
  in TypeScript), a protocol and a failure mode (a dead worker or server mid-game), and rollouts that depend on the timing of a live service (harder to make byte-identical and to resume).
- (B) **Iteration-synchronous (chosen)**: Node plays the learner with the exported `model.json` (the forward pass already exists and is parity-tested), writes transitions as shards, Python updates and exports the
  next model. The "bridge" is two file formats (model, shards) and one command. On-policy by construction (all rollouts of an iteration use the same weights), deterministic, resumable, trivially parallel, no service.
- (C) Hybrid (a long-lived Node process fed by stdin JSON lines per iteration): saves a process start per iteration (seconds) at the price of state in the process; not worth it at ~30 s iterations.
Choice: (B). Consequence: the policy must stay small enough to run in TypeScript (the 200k-weight limit of the R5 trainer stays) and (A) is built when R8 needs a big network. Cost of being wrong: a rewrite of the driver,
not of the trainer or of the formats; (A) can reuse PPO-001/PPO-002/PPO-004 unchanged.

### D2 — Policy, value and observation
The policy is the R5b candidate scorer over the legal candidate list with the schema 2 features. The "action mask" is the list itself; the trainer masks padding. The value head is an MLP on the context embedding (the context
encoder output), so one forward pass gives logits and value. The context-free variant is not used (context is what the value needs). Initialisation arms: (i) the R5b student's weights with a freshly initialised value head
(the plan says "start from R5"; R5 failed, R5b is its schema 2 successor, strength unmeasured), (ii) scratch (seeded orthogonal/default init). Both arms per cell, compared on the selection seeds only; reporting the pair is
also the measurement of whether imitation helps PPO. Greedy play (the argmax, as `imit`) is the delivered behaviour and the evaluated one; the training samples the softmax. Known risk: a policy trained stochastically can play
worse greedily; the selection evaluates the greedy model, so it is what is selected, and the risk shows in the numbers instead of being assumed away.

### D3 — Reward
Potential-based shaping (Ng, Harada, Russell): `F = gamma*Phi(s') - Phi(s)` with `Phi = victoryFrac` of the learner's side leaves the optimal policy unchanged. It is applied on the SMDP of the learner's decisions (the
opponent's moves in between are part of the environment), with the trainer's `gamma` so the equivalence holds. Terminal +1/-1/0 (capped = loss) carries the real objective: the shaping is a hint, not the goal.
`victoryFrac` was designed (schema 2) as a context feature; as a potential it is read from the FULL state, as the arena's loop sees it. Credit assignment over ~100-300 learner decisions with a sparse terminal is the main
difficulty of the whole change; the potential gives dense signal for objective-bound scenarios like `sk-s7` (attack: control hexes / noGoodOrderEnemyIn).

### D4 — Cells and opponents
`sk-s7` (one of the two scenarios the plan names; the objective is control of hexes with a CVP condition, no vehicles, no hidden information, ~0.3 s per random game in `grid`). Each side is its own training run: attacker
`am` against R1 as the defender, defender `ge` against R1 as the attacker. R1 is the criterion's opponent and also the training opponent (the plan: "przeciwnicy z R1/R3"); R3 (`mcts2@16`) is the stretch and is NOT in
training (it is ~20-30x slower; with 64 games per iteration it would dominate the wall time). Training against R1 only risks a policy that exploits R1's habits; the acceptance against `mcts2` and `pass`
(different behaviours) is what reveals it, which is why they are in the acceptance and not left out. Training against a mixture of opponents is R7 (league).

### D5 — Budget, stopping and the one-attempt rule
Per arm: 250 iterations of 64 games (`~12k` learner decisions per iteration, 3M in total), PPO defaults (gamma 0.999 per learner decision, lambda 0.95, epsilon 0.2, 4 epochs, minibatch 1024, Adam 3e-4, entropy
0.01, value 0.5, gradient clip 0.5) frozen in the configuration BEFORE the pilot; these are defaults, not tuned on the acceptance seeds (nothing is tuned on them). The wall time of the budget is projected by the pilot and must
be at most 8 hours per arm (expected: ~30 s per iteration, ~2 hours). Selection every 25 iterations (100 games on `r6sel-`). One acceptance per cell; a failed criterion is a result, not a reason to retrain on the same seeds. A rerun of the same acceptance output directory only plays games that lack a record, on the same seeds (no additional clusters, no extension); a decided PA1 is final.
If both arms of a cell show no learning at all in the selection (win rate not above the first evaluation's by more than its interval) the cell is reported as "no learning signal" and the controller asks the user before anything else
(hyperparameter work is a new change, not a tuning loop inside this one).

### D6 — Evaluation protocol
Evaluation games go through the same play path as every bot game (full records, provenance, seeds and mirrors), so they feed the leaderboard per scenario and side. Intervals are cluster bootstraps over seed
clusters (the mirror pair is one cluster), as in R5/R5b; the acceptance table has the references (default Heuristic 2 as the learner on the same seeds) so the PPO bot is read against a known bot and not against a number.

### D7 — Training games are not stored as records
The rule of the repo is that every bot game is stored with trajectory and provenance. Training rollouts are ~64 games per iteration x 250 iterations x 2 arms x 2 cells = 64 000 games; the records would be tens of GB
and carry no information the shards and the manifest do not. Ruling: the training games are reproducible from `(seed, model sha256, opponent, engine commit)` (PPO-003 determinism) and are deterministically
replayable by the rollout command; the evaluation games (selection and acceptance) are stored in full. The controller records this as a ruling and the user sees it at the checkpoint.

## Risks / Trade-offs
- PPO may not learn within the budget (sparse reward, long episodes, a hard-to-model engine). Mitigation: dense potential, pilot, no-learning-signal rule (D5). It is an acceptable outcome of the change: reported, archived as rejected.
- A bug in the reward or in the behaviour log-probability would silently train garbage. Mitigation: PPO-002 telescoping test, PPO-003 log-probability recomputation, PPO-004 ratio-equals-1 abort, hand-computed GAE.
- Greedy vs sampled mismatch (D2); R1 exploitation (D4). Both show in the acceptance.
- The Mac has ~2 free CPUs worth of headroom beyond 6 workers; one timed job at a time, `nice`, nothing heavy in parallel with a timed run.

## Open questions (decided here, revisit at the checkpoint)
- Bridge form (D1), the two arms (D2), the cells (D4), and the training-game storage ruling (D7) are the decisions of this draft that the user may overrule.
