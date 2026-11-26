## Context

R3 built `mcts2` (turn-level MCTS over H2 presets). A rollout = the rest of the own Player Turn played by H2 with a preset, plus
`opponentTurns` (default 1) opponent turns, then `evaluate`. The evaluation is hand-weighted (0.4 progress + 0.3 material + 0.3 approach)
and barely passed its gate (AUC 0.656 vs 0.65; per scenario 0.42 to 0.95). Its three terms are already computed per side
(`sideQuantities`, `evaluationTerms` in `search/eval.ts`), so a learned model on top costs no new engine queries beyond a few counters.
Game records with actions already exist (`runs/r3-gate2`: 1792 games, 3584 rows, seed prefix `gate`; the larger `runs/h2f-matrix`
and `runs/leaderboard-h2-all` carry other seeds) and the replay extractor of R3 (`eval/gate-extract.eval.ts` in the fork) shows how to
turn a record into positions. `PLAN.md` R4 says: "regression of the state value from the games of R1-R3 ... instead of rollouts;
success: a faster MCTS of the same strength; needs: R3 and a Node-Python bridge". This change deliberately reads the "bridge" as not
needed yet (Decision 1).

## Goals / Non-Goals

**Goals:** a learned state value that is trustworthy enough to replace `evaluate` in `mcts2`, a pre-registered answer to "is the same
strength available for less compute", measured the same way as R3 (win rate next to core-seconds per game); a model artifact that ships
with the bots (no runtime dependency).
**Non-goals:** neural networks, a Node-Python bridge, GPU training (R5-R8); hidden-information search; policy learning; changing H2 or
the rules; an application feature.

## Experiment protocol (pre-registered)

- **H1:** a configuration of `mcts2` with the learned value plays the attacker seat at a win rate not lower than `mcts2`'s at the primary
  budget by more than 0.03 (paired, fresh seeds) at no more than half its median core-seconds per game, and keeps the `pass`, canary and
  defender guards. **H0:** no configuration of the pre-registered grid does; the result is "no accepted improvement" with the numbers.
- **Predictive gate first (VEX-002):** a value that does not beat `evaluate` on held-out positions cannot make a search better; stopping
  there costs minutes, not hours. The test rows are the second R3 gate, which no fit ever touches.
- **Two levers, one grid (VEX-004):** `sims` in {P, P/2, P/4} (a better value should survive fewer simulations) times `opponentTurns` in {0, 1}
  (a value trustworthy right after the own segment halves a rollout). 6 arms plus the comparator, on 8 seeds per scenario, chosen
  by a stated rule before any acceptance game.
- **"Same strength":** operationalised as a non-inferiority margin of 0.03 on the paired attacker win rate (the margin SEA-004 already
  uses for the defender seat), with the gain over plain H2 reported separately so that a result is readable even if R3 itself was not
  accepted.
- **Data split:** train and validation from new games (`r4trn-*`) of decided bots, split by `(scenario, seed)` cluster; test = the rows
  of `runs/r3-gate2`; selection `r4sel-*`; acceptance `r4acc-*`.
- **Analysis plan:** paired cluster bootstrap for every comparison (as the gate statistics of R3 do), Wilson intervals for rates, per-
  scenario tables, all numbers reported including negative results.

## Decisions

1. **TypeScript-only, logistic regression, no bridge.** The features already exist in TS, the model is a dot product and a sigmoid (a
   microsecond), it ships as JSON inside the bots package (the app can use it as is), and training is a convex problem a deterministic
   Newton or gradient solver handles in seconds. Alternatives: (a) a PyTorch MLP behind a Node-Python bridge (the PLAN's reading; needs
   the pending `python/` scaffold decision and a serving path to the bot at inference, and gains nothing until the features carry more
   than a linear model can use; kept for R5); (b) gradient-boosted trees in TS (more capacity, a second implementation to maintain, no
   evidence yet that linear is the limit); (c) keep `evaluate` (the baseline). Cost if wrong: a linear model on these features may
   saturate near `evaluate`'s signal; the gate says so in minutes, and that outcome is itself the finding that justifies (a).
2. **Label = the attacker's final result; one row per Player Turn end.** Rows from every turn give the model the whole trajectory of a
   game, and the gate still scores the same turn-2 and turn-4 rows as EVL-003. Alternative: regress a continuous final margin (rejected:
   the engine outcome is binary and a margin adds a second definition to maintain). Cost: rows of one game are correlated, hence cluster
   splits and cluster bootstrap everywhere.
3. **Attacker point of view; value for a side is `2p - 1` or `1 - 2p`.** Antisymmetry is exact by construction instead of by a
   symmetrising trick, and the scenario is the unit that carries the side asymmetry (a scenario one-hot lets the model learn that sk-s31's
   attacker wins 2 of 256 games). Alternative: a seat-symmetric model with side-relative features (rejected: seat asymmetry is the main
   signal in this game, 15% attacker wins in the gate rows).
4. **The data is H2 play, as the rollouts are.** A position inside a rollout comes from H2-vs-H2 play, so the training distribution
   matches what the value will be asked about; positions from `mcts2`-guided games are not needed (and would make the value depend on the
   search it serves). Alternative: self-play data from the search itself (R7/R8 territory). Cost: H2 variants pairs (heuristic,
   heuristic2 and the tuned vectors) are a narrow family of play styles.
5. **The test set is the R3 gate, frozen.** The AUC of `evaluate` is already known on it (0.656), no model or hyperparameter is ever
   fitted on it, and the comparison is paired on identical positions. Alternative: a fresh test set (more games, but then `evaluate`'s
   baseline has to be recomputed and the old number loses its meaning).
6. **Config choice and acceptance on separate seeds.** A configuration picked on `r4sel` is judged on `r4acc`, so the acceptance has no
   selection bias. Cost: two arm sets to play; the selection set is small (8 seeds per scenario) on purpose.
7. **Reuse R3's validation machinery.** Plan, run, verdict and report scaffolding of `arena validate --mode search` (seeds,
   resumability, verdict precedence, paired bootstrap, core-seconds tables) are reused with a new mode, not copied (a small shared helper is
   extracted if the duplication is more than the plan generator).
8. **Where code lives:** features, `evaluateLearned`, loader and the `mcts2` `value` option in the fork (the app will need them);
   extraction orchestration, training, gate, selection, validation and reports in the RL repo; the model JSON in the RL repo and embedded
   in the fork only at delivery.

## Dependency on R3

R3 is not archived (its capabilities are delta specs of `search-bots-r3`), so this change cannot MODIFY `SRC-005`/`SRC-008` and adds the
`mcts2` `value` option as its own requirement (VAL-006). Archive order: `search-bots-r3` first, then this change; if R3's acceptance
reorganises the config (for example the default `sims`), VAL-006 is reconciled at R4's archive. The R3 calibration (primary budget P),
its `experiments/r3-search.json` and its validation code are inputs; nothing of R3's code is changed except the additive option.
**No ADR:** every requirement here is ADDED, no existing canonical spec is modified, and the new mcts2 option is additive with a
bit-identity guarantee (VAL-006).

## Risks / Trade-offs

- **A linear value is not better than the hand weights:** the gate catches it in minutes; the finding then motivates R5 (more capacity,
  the Python path), and nothing downstream is spent.
- **Rows of one game are correlated and scenarios are few (14):** splits and bootstrap by cluster; the gate set has 224 clusters.
- **Overfitting to H2's own style:** only positions H2 reaches are covered; reported as a limit, and the acceptance run is played by
  the search bot, not by H2, so a value that fails off-distribution shows up there.
- **Machine is shared and the R3 calibration is running:** data play, training runs that take cores, the cost measurement and every arm
  wait until it has finished; code and small-fixture tests are fine meanwhile. Same single-worker rule for timing passes.
- **Cheaper may not mean accepted:** a half-cost configuration that loses 0.04 is "rejected"; the grid is wide enough (6 arms) to find a
  frontier point, and the curve of win rate vs core-seconds is reported either way.
- **`opponentTurns` 0:** a rollout that stops at the end of the own segment sees the position before the opponent replies; the value
  has to be good at that moment (the model has a turn-fraction feature and was trained on exactly such end-of-Player-Turn positions).
- **Pin:** the engine commit of the calibration is the pin of this change (VEX-001); the fork's `value.ts` adds no engine dependency.

## Migration Plan

New code only: `search/value.ts` and an optional config field in the fork, `packages/arena/src/value/` in the RL repo. The `value` field is
additive (absent = R3 behaviour, proven by an identity test). Delivery adds one registry entry only on acceptance; rollback = remove it.
Fork work on a new branch off `feat/rl-r3-search`, RL work on `feat/r4-value` (off `feat/r3-search`); the user pushes.

## Open Questions

- Is a linear model the right first step, or should the first experiment already include a small MLP trained in TS (a second model
  family behind the same gate)? This draft says linear first, because the gate decides in minutes.
- Is "half the median core-seconds" the right cost target, or should the acceptance be on a stated absolute budget (for instance under
  60 core-seconds per game), which is what a difficulty ladder would use?
- Should training games include games between tuned vectors (`heuristic2-t0`, `gen10`) for more variety, at the cost of a noisier
  distribution?
