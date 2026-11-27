## ADDED Requirements

### Requirement: PPO-001 — Policy-value model format
A model file (the JSON of IMP-002 of R5, schema 2 of R5b) SHALL be allowed an optional `value` section: a feed-forward head over the context embedding (the
output of the context encoder, the same vector the policy head consumes), `{ "hidden": [..], "layers": [{ "weights", "bias" }, ...] }`, ending in one output
(the state value, a float). A model with no `value` section SHALL load and play exactly as before (same actions, same `describe()` hash). The loader SHALL
refuse a `value` section whose first layer width differs from the context embedding width, whose last layer does not have one output, or with a non-finite
number, naming the first difference. The TypeScript forward pass SHALL expose `{ logits, value }` for a decision, where `logits` are those of the policy head
(unchanged) and `value` is `null` when the model has no value head. The `imit` bot SHALL ignore the value head. The Python model SHALL export the value
head with the policy, and the Python forward (numpy, float64 on the float32 values) and the TypeScript forward SHALL agree within 1e-4 absolute on every logit and
on the value over a committed parity fixture of schema 2 decisions.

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
flagged so the trainer can mask it). The opponent's decisions are played by its bot and are not transitions. The observation of a decision SHALL be the
schema 2 features (`contextFeaturesV2`, `candidateFeaturesV2` of the redacted view of the learner's side, as the `imit` bot computes them) over the list of
legal actions; the policy chooses among the legal actions only (a softmax over the legal candidates; there is no action that is not legal, so no illegal
action is ever sampled or given probability).

The reward of the transition from one learner decision to the next (or to the end of the game) SHALL be `gamma * Phi(s') - Phi(s) + terminal`, where `Phi` is
the shaping potential, `gamma` is the discount of the trainer, `s` is the state at the decision and `s'` the state at the learner's next decision, and
`terminal` is added only at the last transition. The potential SHALL be `Phi(s) = victoryFrac(s)` of the learner's side computed on the FULL game state (the
mean over the learner's victory observations of `min(1, current / required)` of their first metric, as `victoryFrac` of schema 2), and `Phi` of a terminal state SHALL be 0 (the potential
of the absorbing state, so that the shaping telescopes and leaves the optimal policy unchanged); the end of an episode, whether by the scenario's end or by the step limit, is terminal. `terminal` SHALL be +1 for a win of the learner's side, -1
for a loss and -1 for a game stopped by the step limit (`capped`, so that stalling never pays), and 0 for a draw. The step limit is the arena's (6000 actions).

#### Scenario: Forced decisions are flagged, not trained on
- **WHEN** a game contains decisions with a single legal action
- **THEN** each is present in the shards with the forced flag set and its reward counted in the return, and the trainer's loss mask excludes it

#### Scenario: Shaping telescopes to minus the potential of the start
- **WHEN** the shaped rewards of an episode are summed with `gamma` 1 and the terminal reward is excluded
- **THEN** the sum equals `-Phi(first state)`, because the potential of the terminal state is 0, so the shaping adds no preference between ways of reaching the same ending

#### Scenario: The learner never samples an illegal action
- **WHEN** the policy is sampled on a decision with N legal candidates
- **THEN** the chosen index is in [0, N) and the probabilities of the N candidates sum to 1

#### Scenario: Capped games are losses
- **WHEN** an episode ends because the step limit is reached
- **THEN** its terminal reward is -1 and the episode is counted as capped in the manifest

### Requirement: PPO-003 — Rollout command (the Node side of the bridge)
`arena ppo-rollout --model <model.json> --scenario <id> --side <id> --opponent <spec> --seeds <prefix> --games <n> --out <dir> [--iteration <k>]` SHALL play
`n` episodes (`--games` counts episodes; with `--mirror` it must be even and the episodes are `n/2` seeds each played with its mirror, otherwise `n` seeds) on the worker pool, sampling the learner's action from the softmax of the model's
logits (temperature 1) with the per-decision generator `rngFor` of the task seed (so the sampling is a function of the seed and the model), and SHALL write
into `--out` the shards of the learner's decisions and a manifest. A decision record SHALL hold the context vector, the candidate matrix (type index and
numbers), the chosen index, the behaviour log-probability of the chosen candidate and the model's value (both computed by the TypeScript forward pass; the log-probability SHALL equal the log-softmax of the stored candidates' logits recomputed from the model within 1e-6), the shaped reward, the forced
flag, and the episode id with a done flag; the manifest SHALL hold the model's sha256, the scenario, side, opponent spec and its fingerprint, the seed list, `gamma`, the engine
commit, the counts of episodes, decisions, forced decisions, wins, losses, capped and draws of the learner, and the sha256 of every shard. The same model, seeds, opponent
and engine SHALL produce byte-identical shards and manifest (independent of the number of workers). The command SHALL refuse (exit 2, before playing any game, writing nothing)
a seed prefix that is not the rollout family `r6trn-`, an existing non-empty `--out`, a model whose feature schema is not 2, a scenario or side the opponent
cannot play against, and an unknown opponent spec. A learner whose feature extraction or forward pass throws SHALL fail the game with the seed in the message; the game is never silently dropped.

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
`asl_rl.train_ppo` SHALL read rollout shards of one iteration and the current model (`.pt` state of the policy-value network and the optimiser; for the first iteration the driver builds the initial network from the configured initial model, the
`model.json` of the R5b student with a freshly initialised value head, or from a seeded initialisation for `scratch`, and writes it as `models/iter-0.json`, so every rollout starts from a `model.json`) and produce the next model, with: generalised advantage estimation over each episode with `gamma` and `lambda` (the
value after the last transition of an episode is 0; episodes are never truncated by the iteration boundary, an iteration consists of whole episodes);
advantages normalised over the non-forced decisions of the iteration; the clipped surrogate objective with clip `epsilon`; a value loss (mean squared error against the
return targets `advantage + value`, unclipped); an entropy bonus; `epochs` passes over shuffled minibatches of the non-forced decisions;
gradient-norm clipping; the Adam optimiser. The policy is the candidate scorer of R5/R5b (softmax over the candidates of a decision, padded candidates masked so they
receive no probability and no gradient) with the value head of PPO-001. The trainer SHALL, at every iteration, report: mean episode return, win rate of the
learner in the rollouts, approximate KL (between the behaviour and the updated policy), clip fraction, entropy, explained variance of the value, the policy and
value losses, the gradient norm. A non-finite loss or parameter SHALL abort the iteration (exit 2, `training diverged ...`) and leave the previous model untouched. At the
first epoch of an iteration the importance ratio SHALL equal 1 within 1e-3 (the check that the stored behaviour log-probabilities and the model agree); a larger deviation aborts
the iteration naming the mean absolute log-ratio. The trainer SHALL be deterministic on CPU for a given seed and input.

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
- **WHEN** the stored log-probabilities do not match the log-probabilities of the model at the first epoch by more than the tolerance
- **THEN** the trainer exits with code 2 naming the mean absolute log-ratio and writes no model

### Requirement: PPO-005 — Loop, configuration, seed families and provenance
`arena ppo-train` (or the equivalent Python driver; the interface is: one configuration file, one output directory) SHALL run the loop: for each iteration
`k` it plays `games` episodes with the current model on the seeds of that iteration (`r6trn-<k>-<i>`: never reused across iterations of one run; two runs of the same configuration play the same seed sequence on purpose, which is what makes a rerun and a resume comparable),
trains one update, exports `models/iter-<k>.json` (the PPO-001 format) plus the optimiser state, appends the iteration's diagnostics to `metrics.jsonl`, and deletes the shards
unless the configuration keeps them. Every `selectEvery` iterations of a full run it evaluates the current model as in PPO-007 on the selection seeds (a pilot, PPO-006, runs no selection evaluation). The loop SHALL be resumable from the last
finished iteration (the run directory is the state) and the resumed run SHALL produce the same models as an uninterrupted one. The configuration (`experiments/r6-ppo-<cell>.json`)
SHALL be frozen BEFORE the first iteration and hashed: scenario, side, opponent spec, initial model (a path and its sha256, or `scratch` with a seed), `gamma`, `lambda`, `epsilon`,
the entropy and value coefficients, learning rate, `epochs`, minibatch size, gradient clip, games per iteration, number of iterations, `selectEvery`, the selection games, the acceptance games, the
seed prefixes, workers, and the engine pin. The run directory SHALL record the config hash, the repo commits (RL and fork), the command, the local diff and the sha256 of the model
of every iteration. Every iteration's metrics and every evaluation SHALL be logged to MLflow when it is enabled (as the other training commands do). The seed families are `r6trn-`
(rollouts: accepted only by the rollout and train commands), `r6sel-` (selection: accepted only by the selection evaluation) and `r6acc-` (acceptance: accepted only by the acceptance
command), disjoint from every earlier family (`r5trn-`, `r5acc-`, `r5bacc-`, the leaderboard and calibration families); every other command SHALL refuse them and each of these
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
Before the full run of a cell the controller SHALL run a PILOT of the same configuration (3 iterations of the configured size, in an output directory of its own, on seeds of
the training family) and the run SHALL start only if all of these pass: (1) every iteration finishes with finite losses; (2) the importance ratio check of PPO-004
holds at the first epoch of every iteration; (3) the rollouts of the first iteration repeat byte-identically on one worker (PPO-003); (4) the measured wall time
per iteration, multiplied by the configured number of iterations, projects a full run of at most 8 hours on the machine at the configured workers (the load of the machine
is recorded before and after); (5) the share of forced decisions, the mean number of decisions per episode and the mean candidates per decision are reported (no threshold). A
failed check stops the change and is reported to the user; the pilot is NOT repeated on the same configuration. Going on requires a new, dated configuration file (so a new configuration hash)
and a ledger ruling that names the failed check, and the new configuration gets its own pilot. The pilot's models are not candidates: a pilot run directory is marked as a pilot, uses the
seeds `r6trn-pilot-<k>-<i>` (disjoint from the full run's seeds) and the selection and acceptance commands SHALL refuse a model that is not in a full run directory.

#### Scenario: A projection above the limit stops the run
- **WHEN** the measured iteration time projects a full run of 11 hours
- **THEN** the pilot verdict is a fail naming the 8 hour limit and the full run is not started

#### Scenario: The pilot is not a candidate
- **WHEN** the pilot has finished
- **THEN** its models are not offered to the selection command, which refuses a model that is not in a full run directory

### Requirement: PPO-007 — Selection and acceptance
Selection: every `selectEvery` iterations the loop SHALL play the greedy model (the argmax of the logits, ties to the lowest index, as the `imit` bot does) as the learner against the
training opponent on the fixed selection seeds (`r6sel-`, `selectGames` games = half as many seed clusters, each seed with its mirror) and record its win rate. When the budget is spent
the checkpoint with the highest selection win rate SHALL be chosen (ties to the later iteration); two arms of one cell are compared the same way and the arm and checkpoint chosen are
named in the run directory BEFORE any acceptance game is played. Acceptance: `arena validate --mode ppo` (or a command of that interface) SHALL play the chosen checkpoint ONCE as
the learner of its cell on the fresh seeds `r6acc-`, with `acceptGames` games (half as many seed clusters, each with its mirror), against: (A) R1, the registered `heuristic` bot as the
opponent; (B) the R3 bot `mcts2` at 16 simulations (spec `mcts2+eyJzaW1zIjoxNn0`); (C) `pass`; and, as the reference on the same seeds and cells, default Heuristic 2 as the learner against R1,
and against `mcts2` (D). The statistics SHALL be the learner's win rate with a 95% interval by the cluster bootstrap over seed clusters (the mirrored games of one seed are one cluster; 10000
resamples, a fixed generator seed). The verdict SHALL state: PA1 (the criterion): the lower bound of the learner's win rate against R1 is above 0.5; PA2 (stretch): the same against
`mcts2@16`; PA3: the win rate against `pass`, reported with its interval, no threshold; and the gain over default Heuristic 2 against R1 and against `mcts2` (difference of win rates by the
paired cluster bootstrap), reported, no threshold. The acceptance SHALL be run once per cell: after a verdict it SHALL refuse to run again for the same configuration hash and seed prefix. The one exception is a verdict of `insufficient` evidence (as the
earlier validations define it): the command may then be run again, same checkpoint, on ADDITIONAL seed clusters (the indices of `r6acc-` that follow the ones already played, never a replay of a played seed),
each rerun adds `acceptGames / 2` clusters (the size of the first run), at most two reruns, and the verdict is computed over all clusters played for the cell; a different checkpoint is never accepted.
The models offered to selection and acceptance SHALL come from a full run directory (never a pilot, PPO-006). The thresholds above are
fixed before any training and are not revised after the results.

#### Scenario: The checkpoint is named before acceptance
- **WHEN** the acceptance command starts for a cell
- **THEN** it reads the chosen arm and checkpoint from the run directory and refuses (exit 2, no game) when none is recorded or the model's sha256 does not match

#### Scenario: A second acceptance for the same cell is refused
- **WHEN** a verdict already exists for the configuration hash and the prefix `r6acc-`
- **THEN** the command refuses to play again unless the existing verdict is `insufficient`, and says so

#### Scenario: The verdict has the pre-registered thresholds
- **WHEN** the lower bound of the win rate against R1 is 0.47
- **THEN** PA1 is reported as failed with the number and the 0.5 threshold, whatever the point estimate

### Requirement: PPO-008 — Delivery
A policy SHALL be delivered (registered in the bots registry as a model-bound bot whose `supports(scenario, side)` is true only for the cell it was trained for, with the model embedded the way `imit`
embeds a model, and a failing registry identity test first) only if PA1 of PPO-007 holds for it. A cell that fails PA1 SHALL be archived as rejected with the report; no checkpoint other than the chosen
one is ever delivered, and the loop, rollout, trainer, seed fences and the model format stay in the repository either way. The report (`runs/`, untracked) SHALL name the cells, arms, selected
checkpoints, the acceptance table with intervals and the references, the training diagnostics curves (return, win rate, KL, clip fraction, entropy, explained variance), the wall time and the
computed throughput.

#### Scenario: A failed criterion delivers nothing
- **WHEN** PA1 fails for a cell
- **THEN** no registry entry for that cell is added and the change is archived with the verdict named

#### Scenario: A delivered bot is bound to its cell
- **WHEN** a delivered bot is asked whether it supports the other side of its scenario, or another scenario
- **THEN** `supports` answers false
