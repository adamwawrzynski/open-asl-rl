## Why

The ladder of `experiments/PLAN.md` reaches R6: PPO with action masking and a shaped reward on ONE small scenario, for each side separately, against the
bots of R1 and R3. R5 and R5b showed what imitation can and cannot do: a student that copies `mcts2@16` reaches 0.75 top-1 agreement with richer features
(schema 2), but agreement was never shown to be strength (R5: 3.3% win rate as attacker against 24.7% for default Heuristic 2; R5b stopped at its offline
gate, strength not measured). Imitation is capped by its teacher and by what the teacher's own moves look like; the way to a bot that beats R1 and
perhaps R3 is to optimise the win itself.

What exists to build on: the schema 2 encoder and the candidate-scoring network (a policy over the LEGAL action list, so the "action mask" is the list
itself), the TypeScript forward pass with a parity test against Python (1e-4), the arena with a worker pool, deterministic seeded games, recorded
evaluation games and the Bradley-Terry leaderboard, the potential of the game's own `observeVictory`, and the R3/R4/R5 lessons (pre-register thresholds,
fresh seed families, one attempt, a pilot before the expensive run).

## What Changes

- Model format extended with an optional VALUE head over the context embedding (policy and value in one file). A model without it is unchanged; the `imit`
  bot ignores it. Python and TypeScript forward passes agree on logits and value within 1e-4.
- `arena ppo-rollout`: the "bridge". The TypeScript side plays the learner seat with the policy of a given `model.json` (sampling from the softmax over
  the legal candidates with the schema 2 features) against a fixed opponent bot, and writes the transitions of the learner's decisions
  (features, chosen index, behaviour log-probability, value, shaped reward, episode boundaries) as shards. Deterministic: same model, seeds and opponent give byte-identical shards.
- Reward: potential-based shaping with `victoryFrac` of the learner's side as the potential (it does not change the optimal policy), plus a terminal
  reward (win +1, loss and capped games -1, draw 0).
- `asl_rl.train_ppo`: GAE, clipped surrogate, value loss, entropy bonus, per-iteration diagnostics (approximate KL, clip fraction, entropy, explained
  variance); reads rollout shards, writes the next `model.json`.
- Loop driver: iteration-synchronous (rollout, update, export, repeat), resumable, with a frozen configuration and the provenance of the repo (commits,
  config hash, per-iteration policy hash, seeds). No per-step process boundary (see design D1: the policy is small and runs in TypeScript, so a live
  per-step Python server would cost latency and buy nothing; it stays the plan for R8).
- Evaluation: selection of a checkpoint on its own seed family (`r6sel-`), then ONE acceptance run on fresh seeds (`r6acc-`) of the chosen checkpoint
  against R1 (the criterion), against `mcts2@16` (stretch) and against `pass` (sanity), with default Heuristic 2 on the same seeds as the reference.
- Experiment: `sk-s7`, each side its own training run (attacker `am`, defender `ge`), two arms per side (initialised from the R5b student, and from
  scratch), a pilot before the full run. Delivery as a registry bot only if the criterion passes.

## Capabilities

### New Capabilities
- `ppo-r6`: policy-value model format (PPO-001), environment, reward and episodes (PPO-002), the rollout command (PPO-003), the PPO trainer (PPO-004), the
  loop, configuration, seed families and provenance (PPO-005), the pilot checks (PPO-006), selection and acceptance (PPO-007), delivery (PPO-008).

### Modified Capabilities
- None. `imitation-policy` and `imitation-features-v2` were archived without spec sync (R5, R5b), so there is no canonical spec to modify; the loader and
  the bot of those changes get an additive, backward-compatible extension (the optional value head).

## Impact

- Fork (`packages/bots/src/imitation/`): `model.ts` and `forward.ts` accept and evaluate the optional value head; `bot.ts` unchanged in behaviour.
  A model-only change, tests, fixtures. New fork worktree `feat/rl-r6-ppo` from `feat/rl-training`; the RL submodule pin follows it in its own commits.
- RL (`packages/arena/src/ppo/`, `python/asl_rl/`): rollout command, shard format, seed family guard, loop driver, selection and acceptance reuse of the
  `validate` machinery; `train_ppo.py`, parity for the value head; experiment configs under `experiments/`; reports under `runs/` outside the repos.
- Compute: Mac with ~6 workers (about 4 CPUs are used by the user's own apps), `nice`; one timed job at a time. The pilot projects the wall time of the
  full run before it is started; a projection above the limit of PPO-006 stops the change.
