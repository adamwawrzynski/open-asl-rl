## ADDED Requirements

### Requirement: PPO-001 — Policy-value model format
A model file (the JSON of IMP-002 of R5, schema 2 of R5b) SHALL be allowed an optional `value` section: a feed-forward head over the context embedding (the
output of the context encoder, the same vector the policy head consumes), `{ "hidden": [..], "layers": [{ "weights", "bias" }, ...] }`, ending in one output
(the state value, a float). `weights` of a layer SHALL be nested rows `[out][in]` (row j is output j, the encoding of the existing tensors), `bias` a list of `out` numbers; `hidden` SHALL equal the layer widths
(`layers.length == hidden.length + 1`, layer k has `hidden[k]` outputs, the last has one; `hidden: []` is a linear head). A model with no `value` section SHALL load and play exactly as before (same actions, same `describe()` hash);
`model.hash` SHALL cover the value head when there is one, and a model without one keeps its hash. The loader SHALL
refuse a `value` section whose first layer width differs from the context embedding width (the INPUT width of the first layer, rows being `[out][in]`), whose last layer does not have one output, whose `hidden` does not match its layers, or with a non-finite
number, naming the first difference. The TypeScript forward pass SHALL expose `{ logits, value }` for a decision, where `logits` are those of the policy head
(unchanged) and `value` is `null` when the model has no value head. The `imit` bot SHALL ignore the value head. The Python model SHALL export the value
head with the policy, and the Python forward (numpy, float64 on the float32 values) and the TypeScript forward SHALL agree within 1e-4 absolute on every logit and
on the value over a committed parity fixture of schema 2 decisions. The fixture lives in the engine fork under `packages/bots/test/fixtures/imitation-parity-value/` (the decisions of the schema 2 parity fixture) and the Python
parity output carries a `values` array when the model has a value head.

#### Scenario: A model without a value head is unchanged
- **WHEN** the schema 2 student of R5b (no `value` section) plays the recorded decisions of the R5b parity fixture
- **THEN** it chooses the same actions and reports the same `describe()` parameter hash as before this change

#### Scenario: The value head is validated at load
- **WHEN** a model's `value` section has a first layer of the wrong width, a last layer with two outputs, or a NaN
- **THEN** the loader refuses it naming the first difference and nothing is scored

#### Scenario: Python and TypeScript agree on logits and value
- **WHEN** the parity fixture of a trained policy-value model is scored by the TypeScript forward pass
- **THEN** every logit and the value differ from the Python numbers by at most 1e-4

### Requirement: PPO-002 — Environment, episode and reward
An episode SHALL be one game of one scenario with the learner on one side and a fixed opponent bot (a bot spec, as the arena resolves it) on the other, in the
LOS mode `grid`, seeded by the task seed (the mirrored game plays the seed's antithesis, as in the arena). The learner's DECISIONS are the requests the engine
makes of the learner's side; a decision with exactly one legal action ("forced") SHALL be played and rewarded but NEVER enter the policy loss (it is stored
flagged so the trainer can mask it). The value stored for a forced decision SHALL be the model's value head on its features (`forcedValue`), so that the advantage estimation sees the real value at forced states. The opponent's decisions are played by its bot and are not transitions. The observation of a decision SHALL be the
schema 2 features (`contextFeaturesV2`, `candidateFeaturesV2` of the redacted view of the learner's side, as the `imit` bot computes them) over the list of
legal actions; the policy chooses among the legal actions only (a softmax over the legal candidates; there is no action that is not legal, so no illegal
action is ever sampled or given probability).

The reward of the transition from one learner decision to the next (or to the end of the game) SHALL be `gamma * Phi(s') - Phi(s) + terminal`, where `Phi` is
the shaping potential, `gamma` is the discount of the trainer, `s` is the state at the decision and `s'` the state at the learner's next decision, and
`terminal` is added only at the last transition. The potential SHALL be computed on the FULL game state from the victory observations of the rules (`observeVictory`) and SHALL point in the direction of winning: a leaf observation (the first metric of a condition) has progress in [0, 1] that RESPECTS the metric's comparison: for `>=` and `>` it is `min(1, current / required)` (1 when `required` is 0 or less, 0 when the requirement is hidden); for `<=` and `<` it is `1 - min(1, current / required)` when `required` is greater than 0, and `1 / (1 + current)` when `required` is 0 or less (progress falls as the quantity that must stay low grows); `all` is the mean of its children's progress and `any` is the maximum of its children's progress; the progress of a side with conditions is the mean over its top-level conditions. A side that has victory conditions of its own has `Phi(s)` equal to that progress; a side that has NONE (it wins when the other side fails) has `Phi(s) = 1 - Phi_other(s)`, where `Phi_other` is the mean progress of the sides that do have conditions, so the potential of such a side is not identically 0. (The schema 2 feature `victoryFrac` keeps its own, direction-blind definition: it is a model input and is not changed.) `Phi` of a terminal state SHALL be 0 (the potential
of the absorbing state, so that the shaping telescopes and leaves the optimal policy unchanged); the end of an episode, whether by the scenario's end or by the step limit, is terminal. `terminal` SHALL be +1 for a win of the learner's side, -1
for a loss and -1 for a game stopped by the step limit (`capped`, so that stalling never pays), and 0 for a draw. The step limit is the arena's (6000 actions by default; the rollout command's `--max-steps` overrides it, a test hook recorded in the manifest). An episode in which the learner makes no decision has no transitions and SHALL be counted (`counts.emptyEpisodes` of the manifest).

#### Scenario: Forced decisions are flagged, not trained on
- **WHEN** a game contains decisions with a single legal action
- **THEN** each is present in the shards with the forced flag set and its reward counted in the return, and the trainer's policy and entropy masks exclude it (its value is still trained, PPO-004)

#### Scenario: Shaping telescopes to minus the potential of the start
- **WHEN** the shaped rewards of an episode are summed with `gamma` 1 and the terminal reward is excluded
- **THEN** the sum equals `-Phi(first state)`, because the potential of the terminal state is 0, so the shaping adds no preference between ways of reaching the same ending

#### Scenario: The learner never samples an illegal action
- **WHEN** the policy is sampled on a decision with N legal candidates
- **THEN** the chosen index is in [0, N) and the probabilities of the N candidates sum to 1

#### Scenario: Capped games are losses
- **WHEN** an episode ends because the step limit is reached
- **THEN** its terminal reward is -1 and the episode is counted as capped in the manifest

#### Scenario: The potential points toward winning
- **WHEN** the potential of a side is computed on a state of `sk-s7` before and after the side that must keep its casualties below a limit loses a unit, and before and after it holds one more objective hex, and for the side that has no victory conditions of its own
- **THEN** losing a unit lowers the potential of the side with conditions, holding an objective hex raises it, and the side without conditions has `1 - Phi_other` and not 0

### Requirement: PPO-003 — Rollout command (the Node side of the bridge)
`arena ppo-rollout --model <model.json> --scenario <id> --side <id> --opponent <spec> --seeds <prefix> --games <n> [--mirror] --out <dir> [--iteration <k>] [--gamma <g>] [--workers <n>] [--max-steps <n>]` SHALL play
`n` episodes (`--games` counts episodes; with `--mirror` it must be even and the episodes are `n/2` seeds each played with its mirror, otherwise `n` seeds) on the worker pool, sampling the learner's action from the softmax of the model's
logits (temperature 1) with the generator `rngFor` of the task seed (so the sampling is a function of the seed and the model; a seed and its mirror share one sampling stream), and SHALL write
into `--out` the shards of the learner's decisions and a manifest. A decision record SHALL hold the context vector, the candidate matrix (type index and
numbers), the chosen index, the behaviour log-probability of the chosen candidate and the model's value (both computed by the TypeScript forward pass on the learner's features rounded to float32 before the forward pass, so that both are reproducible from the stored shards; the log-probability SHALL equal the log-softmax of the stored candidates' logits recomputed from the model within 1e-6, which holds while its magnitude is below about 32), the shaped reward, the forced
flag, and the episode id with a done flag; the manifest SHALL hold `modelSha256` (the sha256 of the model FILE), the scenario, side, opponent spec and its fingerprint, the seed list (each task seed once: `games/2` seeds with `--mirror`), `gamma`, `maxSteps`, the engine
commit, the counts of episodes, decisions, forced decisions, candidates, wins, losses, draws, capped and empty episodes (`counts.emptyEpisodes`) of the learner, the sha256 of every shard, and for every episode its seed, mirror flag, result, number of decisions, a boolean `capped`, and three shaping diagnostics for PPO-006 check (5): `phiStart` (the potential at the first learner decision, null for an episode without a decision), `shapingSum` (the sum of the episode's shaped terms, the terminal term excluded) and `terminal` (the terminal term of the episode's rewards, 0 for an episode without a decision), written with 12 significant digits. The same model, seeds, opponent
and engine SHALL produce byte-identical shards and manifest (independent of the number of workers). The command SHALL refuse (exit 2, before playing any game, writing nothing)
a seed prefix that is not in the rollout family `r6trn` (the check is `startsWith`, so `r6trn-pilot-...` belongs to the family), an existing non-empty `--out`, a model whose feature schema is not 2 or that has no value head, an odd `--games` with `--mirror`, a scenario or side the opponent
cannot play against, an unknown opponent spec and a `remote:` opponent (a rollout must be byte-reproducible). The opponent spec SHALL be validated against what the arena resolves (the registry's silent fall-back to `random` is never used). A learner whose feature extraction or forward pass throws SHALL fail the game with the seed in the message; the game is never silently dropped.

#### Scenario: Rollouts are deterministic
- **WHEN** the command runs twice with the same model, seeds and opponent, once with one worker and once with four
- **THEN** the shards and the manifest are byte-identical

#### Scenario: The recorded log-probability is the sampling distribution
- **WHEN** the recorded logits-derived log-probability of the chosen candidate is recomputed from the stored features and the model
- **THEN** it equals the recorded one within 1e-6 and the exponentials of the log-probabilities of one decision's candidates sum to 1

#### Scenario: Wrong seed family or schema is refused
- **WHEN** the command is given the prefix `r6acc-`, `r5acc-` or no known family, or a schema 1 model
- **THEN** it exits with code 2 naming the reason and plays no game

### Requirement: PPO-004 — PPO trainer
`asl_rl.train_ppo` SHALL read rollout shards of one iteration and the current model (`.pt` state of the policy-value network and the optimiser) and produce the next model. Iteration 0 SHALL be built by the trainer with `--init <spec>`
(the driver passes it and the result is `models/iter-0.json` plus `iter-0.pt`, so every rollout starts from a `model.json`): `init:model:<json>` takes the architecture, the policy weights and the frozen normalisation constants from the R5b student and builds a freshly initialised value head (the source's own value head, if any, is discarded);
`init:scratch` uses the same normalisation constants with seeded weights. The normalisation constants SHALL never be trained. An iteration `k` is run with `--iteration k` and the state of iteration `k-1`. The update has: generalised advantage estimation over each episode with `gamma` and `lambda` (the
value after the last transition of an episode is 0; episodes are never truncated by the iteration boundary, an iteration consists of whole episodes);
advantages normalised over the non-forced decisions of the iteration; the clipped surrogate objective with clip `epsilon`; a value loss (mean squared error against the
return targets `advantage + value`, unclipped); an entropy bonus; `epochs` passes over shuffled minibatches drawn over ALL decisions of the iteration, with the policy and entropy terms masked to the non-forced decisions of each minibatch and the value loss taken over all its decisions (`minibatch` counts every decision);
gradient-norm clipping; the Adam optimiser. The policy is the candidate scorer of R5/R5b (softmax over the candidates of a decision, padded candidates masked so they
receive no probability and no gradient) with the value head of PPO-001. The trainer SHALL, at every iteration, report: mean episode return, win rate of the
learner in the rollouts, approximate KL (the `(r-1) - log r` estimator, `r` the importance ratio, measured before each minibatch step and reported as its mean and its maximum over the minibatches), clip fraction, entropy, explained variance of the value, the policy and
value losses, the gradient norm. The metrics SHALL carry no wall time (the driver times iterations). A non-finite loss or parameter SHALL abort the iteration (exit 2, `training diverged ...`) and leave the previous model untouched. Before the
first step of an iteration the importance ratio SHALL equal 1 within 1e-3 (the check that the stored behaviour log-probabilities and the model agree), as the mean absolute log-ratio over the NON-forced decisions (reported as `ratioCheck`); a larger deviation aborts
the iteration naming the mean absolute log-ratio. The trainer SHALL also refuse (exit 2, writing nothing): a rollout whose `modelSha256` is not the sha256 of the state's model, a rollout whose `gamma` differs from the configured `gamma`, a state whose configuration hash or iteration does not match,
an existing output path, a malformed state and a malformed rollout. All outputs SHALL be written atomically (all or nothing). The trainer commit SHALL be recorded once, in the state at iteration 0 (the dirty check scoped to `python/asl_rl`), and reused by every later iteration so that a resume is byte-identical.
The trainer SHALL be deterministic on CPU for a given seed and input.

#### Scenario: GAE matches a hand computation
- **WHEN** the advantages of a three-step episode with known rewards, values, `gamma` 0.9 and `lambda` 0.8 are computed
- **THEN** they equal the values computed by hand in the test, including the zero value after the last step

#### Scenario: A positive advantage raises the probability of the chosen action
- **WHEN** one update is run on a synthetic decision with a positive advantage for candidate 2 and negative for candidate 0
- **THEN** the probability of candidate 2 under the updated policy is larger and that of candidate 0 smaller, and padded candidates keep probability 0

#### Scenario: The clip bounds the step
- **WHEN** the ratio of a sample is already above 1 + epsilon with a positive advantage
- **THEN** that sample contributes no policy gradient

#### Scenario: Stale behaviour log-probabilities abort the iteration
- **WHEN** the stored log-probabilities do not match the log-probabilities of the model, before the first update step, by more than the 1e-3 tolerance on the mean absolute log-ratio
- **THEN** the trainer exits with code 2 naming the mean absolute log-ratio over the non-forced decisions and writes no model

### Requirement: PPO-005 — Loop, configuration, seed families and provenance
`arena ppo-train --config <file> --out <run dir> [--resume] [--pilot] [--workers <n>] [--mlflow] [--python-cmd <cmd>]` (a TypeScript driver that runs the Python trainer as a subprocess; the interface is: one configuration file, one output directory) SHALL run the loop: for each iteration
`k` it plays `games` episodes with the current model on the seeds of that iteration (`r6trn-<k>-<i>`: never reused across iterations of one run; two runs of the same configuration play the same seed sequence on purpose, which is what makes a rerun and a resume comparable),
trains one update, exports `models/iter-<k>.json` (the PPO-001 format) plus the optimiser state, appends the iteration's diagnostics to `metrics.jsonl`, and deletes the shards
unless the configuration keeps them. Every `selectEvery` iterations of a full run it evaluates the current model as in PPO-007 on the selection seeds (a pilot, PPO-006, runs no in-loop selection evaluation; it times one separate evaluation for its projection); `iterations` SHALL be a multiple of `selectEvery`. The loop SHALL be resumable from the last
finished iteration (the run directory is the state) and the resumed run SHALL produce the same models as an uninterrupted one. The configuration (`experiments/r6-ppo-<cell>.json`)
SHALL be frozen BEFORE the first iteration and hashed: scenario, side, opponent spec, initial model (a path and its sha256, or `scratch` with a seed), `gamma`, `lambda`, `epsilon`,
the entropy and value coefficients, learning rate, `epochs`, minibatch size, gradient clip, games per iteration, number of iterations (so a longer run is a new configuration, never an edit of a run's configuration), `selectEvery`, the selection games, the acceptance games, the
seed prefixes, workers, and the engine pin. The run directory SHALL record the config hash, the repo commits (RL and fork), the command, the local diff and the sha256 of the model
of every iteration. Every iteration's metrics and every evaluation SHALL be logged to MLflow when it is enabled, live after each iteration into one MLflow run whose id is stored in `run.json` (`mlflowRunId`) and continued on resume; an MLflow failure never fails the run.
The whole output of the trainer subprocess SHALL be kept in `<run>/logs/trainer.log`. The seed families are `r6trn`
(rollouts: accepted only by the rollout, train and pilot commands; `r6trn-pilot-...` seeds belong to the pilot), `r6sel` (selection: accepted only by the selection evaluation, which the train command runs in a full run and the pilot runs once, timed) and `r6acc` (acceptance: accepted only by the acceptance
command); the checks are `startsWith`, so `r6trn-pilot-...` belongs to the first family, disjoint from every earlier family (`r5trn-`, `r5acc-`, `r5bacc-`, the leaderboard and calibration families); every other command SHALL refuse them and each of these
commands SHALL refuse the others', before any game is played. The training games are reproducible from `(seed, model sha256, opponent)` and are not stored as game records (a stored record of
every training game would be gigabytes); the evaluation games are stored as full records with provenance, like every other bot game of the repo.

#### Scenario: Resuming gives the same models
- **WHEN** a run is stopped after iteration 3 and resumed to iteration 6, and another run goes 0 to 6 uninterrupted from the same configuration
- **THEN** the models of iterations 4 to 6 have the same sha256 in both runs

#### Scenario: Seed families are fenced
- **WHEN** the selection evaluation is given `r6acc-` seeds, the acceptance is given `r6sel-` seeds, or the leaderboard `run` command is given `r6trn-` seeds
- **THEN** each exits with code 2 naming the family and plays no game

#### Scenario: The frozen configuration is checked
- **WHEN** a run is started with a configuration whose hash differs from the one recorded in its run directory, or with an unknown key
- **THEN** the driver refuses (exit 2) before any game

### Requirement: PPO-006 — Pilot checks before the full run
Before the full run of a cell the controller SHALL run a PILOT of the same configuration with `arena ppo-pilot --config <file> --out <dir> [--workers <n>] [--mlflow] [--python-cmd <cmd>]` (it drives the `--pilot` mode of the loop of PPO-005 and adds the verdict and the no-repeat refusal; `arena ppo-train --pilot` alone only runs the three iterations and is NOT the pilot of this requirement) (3 iterations of the configured size, in an output directory of its own, on seeds of
the training family) and the run SHALL start only if checks (1) to (4) pass (the verdict is a pass only then; a check that was not measured is not a pass): (1) every iteration finishes with finite losses; (2) the importance ratio check of PPO-004
holds before the first step of every iteration (read from the trainer's `ratioCheck.meanAbsLogRatio`, at most 1e-3); (3) the rollouts of the first iteration repeat byte-identically on one worker (PPO-003); (4) the measured wall time
projects a full run of one arm of at most 8 hours on the machine at the configured workers, the projection being `(iterations * meanIterationMs + (iterations / selectEvery) * selectionMs) / 3.6e6` hours with `meanIterationMs` the mean of the three pilot iterations and
`selectionMs` the time of one evaluation of the last pilot model on the selection seeds, measured in a scratch directory inside the pilot directory (the load of the machine
is recorded before and after); (5) the share of forced decisions, the mean number of decisions per episode, the mean candidates per decision, the mean shaping potential `Phi` of the first learner decision of an episode, and the mean per-episode sums of the shaping term and of the terminal term are reported (no threshold), so that a flat or inverted potential shows in the pilot. A
failed check stops the change and is reported to the user (exit 2, with `pilot.json` and `pilot.md` written; a failure of the pilot run itself is a failed check 1); the pilot is NOT repeated on the same configuration: the command refuses to start in an `--out` that already holds `pilot.json`, and the
controller's ledger refuses a second pilot of the same configuration hash. Going on requires a new, dated configuration file (so a new configuration hash)
and a ledger ruling that names the failed check, and the new configuration gets its own pilot. The pilot's models are not candidates: a pilot run directory is marked as a pilot, uses the
seeds `r6trn-pilot-<k>-<i>` (disjoint from the full run's seeds) and the selection and acceptance commands SHALL refuse a model that is not in a full run directory (`assertFullRunDir` refuses a directory that has no readable `run.json`, is marked as a pilot or as a timing measurement, or whose run failed).

#### Scenario: A projection above the limit stops the run
- **WHEN** the measured iteration time projects a full run of 11 hours
- **THEN** the pilot verdict is a fail naming the 8 hour limit and the full run is not started

#### Scenario: The pilot is not a candidate
- **WHEN** the pilot has finished
- **THEN** its models are not offered to the selection command, which refuses a model that is not in a full run directory

### Requirement: PPO-007 — Selection and acceptance
Selection: every `selectEvery` iterations the loop SHALL play the greedy model (the argmax of the logits, ties to the lowest index, as the `imit` bot does) as the learner against the
training opponent on the fixed selection seeds (`r6sel-`, `selectGames` games = half as many seed clusters, each seed with its mirror, recorded as full game records) and record its win rate.
When the budget is spent `arena ppo-select --runs <runDir>,<runDir>,... --out <chosen.json>` SHALL choose the checkpoint with the highest selection win rate over all listed runs of one cell (ties to the later iteration; two arms of one cell are compared the same way). It SHALL refuse a run that
is not a finished full run whose configuration hash and model hashes match, runs that are not one cell, and a selection line whose `winRate` differs from `wins/games`. It SHALL write the choice (arm, checkpoint, model sha256, configuration hash and the selection line) to `--out` and into EVERY listed run directory as `<runDir>/chosen.json`,
and SHALL refuse (exit 2, writing nothing) when any listed run directory already holds one, so a cell is chosen once and a run that was chosen is never offered again. It SHALL also report the learning signal (the Wilson 95% interval of the first evaluation against the best win rate;
`noLearningSignal` is reported, never blocks, and the controller then asks the user, design D5). The arm and checkpoint are therefore named in the run directory BEFORE any acceptance game is played.
Acceptance: `arena validate --mode ppo --chosen <chosen.json> --out <dir>` SHALL play the chosen checkpoint ONCE as
the learner of its cell on the fresh seeds `r6acc-`, with `acceptGames` games (half as many seed clusters, each with its mirror), against: (A) R1, the registered `heuristic` bot as the
opponent; (B) the R3 bot `mcts2` at 16 simulations (spec `mcts2+eyJzaW1zIjoxNn0`); (C) `pass`; and, as the reference on the same seeds and cells, default Heuristic 2 as the learner against R1,
and against `mcts2` (D). The statistics SHALL be the learner's win rate with a 95% interval by the cluster bootstrap over seed clusters (the mirrored games of one seed are one cluster; 10000
resamples, a fixed generator seed). The verdict SHALL state: PA1 (the criterion): the lower bound of the learner's win rate against R1 is above 0.5; PA2 (stretch): the same against
`mcts2@16`; PA3: the win rate against `pass`, reported with its interval, no threshold; and the gain over default Heuristic 2 against R1 and against `mcts2` (difference of win rates by the
paired cluster bootstrap), reported, no threshold. The acceptance SHALL require `--chosen` to be byte-identical to `<runDir>/chosen.json`, the run to be `finished` and the chain of configuration hash and model sha256
(`chosen.json`, `run.json`, `config.json`, the model file and its selection line) to be intact, and SHALL keep a marker `<runDir>/acceptance.json` (which also records the sha256 of the choice).
The acceptance SHALL be run once per cell: after a decided and complete verdict it SHALL refuse to run again for the same configuration hash and seed prefix, and a different checkpoint is never accepted.
`insufficient` means that a game has no record (as the earlier validations define it: a failed, crashed or timed-out game leaves the verdict open and is never read as a pass); there is no extension by additional seed clusters.
Its only remedy is to rerun the SAME `--out`, which plays only the games without a record, on the same seeds. A PA1 decided on complete data of cell A (pass or fail) is final: a rerun SHALL reproduce it and cannot change it, and it only completes the other cells.
The command SHALL exit 0 only when PA1 passes and every game has a record, 1 for a failed PA1 or an open verdict, and 2 for every refusal, before any game.
The models offered to selection and acceptance SHALL come from a full run directory (never a pilot, PPO-006). The thresholds above are
fixed before any training and are not revised after the results.

#### Scenario: The checkpoint is named before acceptance
- **WHEN** the acceptance command starts for a cell
- **THEN** it reads the chosen arm and checkpoint from the run directory (`<runDir>/chosen.json`) and refuses (exit 2, no game) when none is recorded, when `--chosen` is not byte-identical to it or when the model's sha256 does not match

#### Scenario: A second acceptance for the same cell is refused
- **WHEN** a decided and complete verdict already exists for the configuration hash and the prefix `r6acc-`
- **THEN** the command refuses to play again (exit 2) and says so; only a verdict with a game without a record may be rerun, in the same `--out` on the same seeds, and it cannot change a decided PA1

#### Scenario: The verdict has the pre-registered thresholds
- **WHEN** the lower bound of the win rate against R1 is 0.47
- **THEN** PA1 is reported as failed with the number and the 0.5 threshold, whatever the point estimate

### Requirement: PPO-008 — Delivery
A policy SHALL be delivered (registered in the bots registry as a model-bound bot, made by `makePpoBot` (a wrapper of the greedy `imit` play that ignores the value head, for a schema 2 model only), whose `supports(scenario, side)` is true only for the exact cell it was trained for,
with a bot id matching `^[a-z0-9._-]{1,40}$`, the model embedded as `packages/bots/src/imitation/models/<id>.json` with a typed loader, and a failing registry identity test first) only if PA1 of PPO-007 holds for it. The cells delivered SHALL be search scenarios only
(outside them `imit` falls back to plain Heuristic 2). A cell that fails PA1 SHALL be archived as rejected with the report; no checkpoint other than the chosen
one is ever delivered, and the loop, rollout, trainer, seed fences and the model format stay in the repository either way. The report (`runs/`, untracked) SHALL name the cells, arms, selected
checkpoints, the acceptance table with intervals and the references, the training diagnostics curves (return, win rate, KL, clip fraction, entropy, explained variance), the wall time and the
computed throughput.

#### Scenario: A failed criterion delivers nothing
- **WHEN** PA1 fails for a cell
- **THEN** no registry entry for that cell is added and the change is archived with the verdict named

#### Scenario: A delivered bot is bound to its cell
- **WHEN** a delivered bot is asked whether it supports the other side of its scenario, or another scenario
- **THEN** `supports` answers false
