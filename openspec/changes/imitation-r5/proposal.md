## Why

R3 and R4 improve the decision quality by search at decision time: `mcts2` picks an H2 preset per Player Turn from rollouts, which costs
tens to hundreds of core-seconds per game, far too slow for a difficulty ladder in the browser and for large-scale self-play. The next rung of
`experiments/PLAN.md` (R5, "imitation") asks whether a **policy network without search** can come close to the teacher: a small network
that ranks the legal actions of every decision and is trained by behaviour cloning on the teacher's decisions. A cheap policy is
also the starting point of R6 (PPO starts from the imitation policy, `PLAN.md` R6) and a prerequisite for any learned bot that runs in the
app.

The engine makes this non-trivial in two ways that this change deals with explicitly: the action space is an untyped bag of about 100 action
kinds with variable legal sets (tens to low hundreds per decision, produced from the true state), and there is no Python in the repository yet.

## What Changes

- **Action and decision representation (TypeScript, in the bots package):** a canonical `actionKey`, a versioned action-type vocabulary, a
  fixed numeric feature vector per candidate action and a context vector per decision (the R4 position features plus phase and decision kind).
  The policy is a **candidate scorer** (a pointer network): it scores each legal action and takes a softmax over the legal list, so no fixed
  action head and no global mask are needed (the mask is the legal list itself).
- **Dataset pipeline:** a replay extractor turns recorded teacher games into decision samples `(context, candidates, chosen)`, written as flat
  binary shards plus a manifest (the only interface between TypeScript and Python in this change: **no live Node-Python bridge**).
- **A Python trainer** (`python/`, uv, PyTorch): context MLP + candidate MLP with a type embedding + scoring head, cross-entropy to the
  teacher's choice; deterministic seeds; exports the weights as a JSON model artifact. The decision about the Python scaffold, the dataset
  interchange and the deferral of the live bridge to R6 is part of this proposal (see `design.md`).
- **A TypeScript inference bot** (`imit`): a pure forward pass of the small network (no dependency, runs in the browser and in the arena),
  arena spec `imit+<base64url JSON>` with the model path, plays the 14 search scenarios and falls back to plain Heuristic 2 elsewhere,
  with a Python-vs-TypeScript parity test of the forward pass.
- **A pre-registered experiment:** an offline gate (top-1 agreement with the teacher against baselines), an acceptance run on fresh seeds
  (strength next to the teacher and plain Heuristic 2, cost, guards), delivery as a registry bot only if accepted.

Non-goals: a live batched Node-Python environment bridge, PPO and self-play (R6 onwards); ONNX or WASM inference; hidden-information scenarios
(the 13 fall-back scenarios stay plain H2); learning from the opponent's decisions; changing H2, the search bots or the rules.

## Capabilities

### New Capabilities
- `imitation-data`: action key and vocabulary, candidate and context features, the decision extractor and the dataset format.
- `imitation-policy`: the Python trainer, the model artifact and loader, the TypeScript forward pass and parity, the `imit` bot and its arena spec.
- `imitation-experiment`: seeds, teacher rule, the offline gate, the acceptance checks, cost reporting and delivery.

### Modified Capabilities
<!-- none in the canonical specs. The R4 and R3 requirements this change reuses (VAL-001 features, VEX validation scaffolding, SEA-004 canaries) belong to pending changes and are only referenced; the arena spec kind `imit+` is its own requirement (IMP-004), see design.md "Dependencies". -->

## Impact

- Fork `open-asl` (new branch off `feat/rl-r4-value`): `packages/bots/src/imitation/` (action key, features, model, forward pass, bot), `packages/bots/eval/decision-extract*.ts`, tests.
- RL repo `open-asl-rl` (branch `feat/r5-imitation`, off `feat/r4-value`): `python/` (new: pyproject, trainer, tests), `packages/arena/src/imitation/` (dataset writer/reader, gate, validation mode), the `imit+` spec kind in `variant.ts`, the committed model and config under `experiments/`, tests, untracked reports.
- Compute: data play with the teacher and training are the expensive parts. A search teacher (`mcts2`) costs about 100 core-seconds per game at a primary budget of 16, so the dataset is bounded by a stated number of games; training a small MLP is minutes on the GPU machine and acceptable on a CPU. Nothing that measures time or plays games starts before the R3 calibration and validation runs have finished (the machine is shared).
- Depends on: R3 (the teacher `mcts2`, calibration, validation tooling), R4 (the position features `valueFeatures`, the cluster split, the validation scaffolding, optionally the learned value); R3's acceptance decides the teacher (`mcts2` if accepted, else the best Heuristic 2 variant).
- New tooling on the machine: `uv` and PyTorch (documented as available in the offline wheel cache in `experiments/M1-r2b-survey.md`; to be verified in task 1).
- Source documents: `experiments/PLAN.md` §7 R5 and §9, `experiments/M1-r3-recon.md`, the R5 recon notes of this change.
