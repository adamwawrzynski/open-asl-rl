# asl_rl (Python side of the RL repo)

Behaviour cloning for the Open-ASL bots (OpenSpec changes `imitation-r5` and `imitation-features-v2`). The only interface to the TypeScript side is the offline
dataset of IMD-004 (`manifest.json` plus `shard-*.bin`, see `packages/arena/src/imitation/dataset.ts`); `asl_rl.dataset` reads it.

Layout: `asl_rl/` (package, imported from this directory, not installed), `tests/` (pytest), `pyproject.toml`, `uv.lock`.

## Commands (run in `python/`)

```
uv run pytest
uv run python -m asl_rl.train_bc --dataset <dir> --config <json> --out <dir>
uv run python -m asl_rl.parity --model <model.json> --decisions <decisions.json> --out <logits.json>
uv run python -m asl_rl.baseline_predict --dataset <dir> --baseline <dir of a useContext:false run> --out <predictions.json>
```

`train_bc` trains `asl_rl.model.CandidateScorer` on the train split, keeps the epoch with the lowest validation loss and writes `model.json` (the model of
IMP-002), `report.json` and `config.json` into `--out` (which must be empty or absent). It never reads the test split. Every refusal (unknown config key, more
than 200000 weights, a non-empty `--out`, a corrupt dataset) prints `train_bc: refused: ...` and exits with code 2. With `"useContext": false` it trains the
context-free baseline of IME-002: no `model.json` (it is never a bot model), the weights go to `baseline.pt` and the report says `"baseline": true`.

Feature schemas (IMF-002): the manifest names its `featureSchema` (1, the R5 encoding with 47 / 11 inputs, or 2, the R5b encoding) and its name lists; the trainer
reads the input sizes and the schema from the manifest only (it holds no size of either schema), builds the model with them and writes the schema and the lists into
`model.json`. A schema 1 manifest gives exactly the output it gave before schema 2 existed (`tests/test_train_schema2.py` pins it with hashes); `asl_rl.parity`
scores a model of either schema (it refuses any other `featureSchema` and name lists whose length is not the width of the first layers).

Configuration keys (all optional; unknown keys are refused): `contextHidden` [64, 32], `candidateHidden` [64, 32], `headHidden` [64] (may be `[]`),
`embeddingDim` 8, `lr` 0.001, `batchSize` 64, `maxEpochs` 50, `patience` 5, `weightDecay` 0.0 (AdamW), `seed` 0, `useContext` true, `stdFloor` 0.01.

`stdFloor` (finite, at least the format floor 1e-6): the std stored for every context and candidate feature is `max(std of the TRAIN split, stdFloor)` (float32, never below
the floor; the means are not floored). The model format floor `max(std, 1e-6)` of the loader and the forward pass stays, but the trainer decides what is stored: a
feature that is constant (or nearly) in the training data would otherwise be divided by 1e-6 when it varies at play time and the bot would decide on garbage. It is echoed
in `config.json`, `report.json` and the model provenance.

Ties: equal logits are ordered by the LOWEST candidate index (the bot breaks ties the same way, the lowest index of the legal list), so a model with constant
logits scores top-1 = the share of decisions whose chosen index is 0. `report.json` states it (`"tieBreak": "lowest candidate index"`); the gate (IME-002, task
6.3) must use the same convention for the model and for every baseline. A run whose train or validation loss becomes non-finite is refused (`training diverged
... in epoch N`, exit 2) and writes nothing. `baseline.pt` holds `config`, `state_dict` and `provenance` (dataset hash, trainer commit, libraries) and loads with
`torch.load(..., weights_only=True)`.

GPU: `torch.use_deterministic_algorithms(True)` on CUDA also needs the environment variable `CUBLAS_WORKSPACE_CONFIG=:4096:8` (or `:16:8`) set before the run;
the trainer does not set it and only the CPU path is tested.

The Node check of the export (`tests/test_train_bc.py`, the real `loadImitationModel` of the fork through its `tsx`) runs when the fork checkout is found
(default: the sibling `open-asl` worktree, or `ASL_FORK_DIR`) and is skipped otherwise; the Python re-implementation of the loader rules always runs.

## Context-free baseline for the gate (IME-002)

`asl_rl.baseline_predict` is the only place the context-free baseline sees the TEST split (the trainer never reads it). It loads `baseline.pt` of a `train_bc` run with
`"useContext": false` (the same configuration as the student's, trained on the same dataset: it refuses a baseline whose provenance dataset hash is not the sha256 of the
dataset's `manifest.json`), scores the test split and writes `{schema, split, datasetHash, config, configHash, trainerCommit, tieBreak, samples, n, chosen, top3}`: per
test sample in dataset order the candidate count `n`, the teacher's `chosen` index and the three best candidate indices (equal logits to the lowest index). `arena
imitation-gate --baseline-predictions` reads it and refuses it when the dataset hash, the configuration (every key but `useContext`) or any `n` / `chosen` does not line up with
what it decodes. Exit code 2 on a refusal; an existing `--out` is never overwritten.

## Parity fixture (IMP-003)

`asl_rl.parity` writes the Python logits of the parity fixture. It rebuilds the network from the exported `model.json` ONLY (numpy, float64 arithmetic on the
float32 values, no torch, the way the TypeScript forward pass does it), scores every decision of a decisions file
(`{"schema": 1, "decisions": [{"context": [C], "candidates": [{"type": <index>, "numeric": [K]}, ...]}, ...]}`) and writes `{schema, count, modelSha256,
decisionsSha256, logits}` with every logit rounded to float32 and printed so that it round-trips; the same inputs give the same bytes. A decisions file whose
widths do not fit the model, with a type index outside `[0, vocab)` or with a number that is not a finite float32-exact value is refused (exit 2, nothing
written). `tests/test_parity.py` checks the generator against the torch `CandidateScorer` forward of the trained model.

IMP-003 says the fixture decisions are stored in a dataset shard; the fork has no IMD-004 reader, so they are a JSON of the featurised decisions (the same inputs; deviation
described in the fixture's own `README.md` and amended in the spec at archive).

The committed fixture lives in the fork, `packages/bots/test/fixtures/imitation-parity/` (`model.json`, `config.json`, `decisions.json`, `logits.json`); the
TypeScript test is `packages/bots/test/imitation-parity.test.ts`. Regeneration, in this order (only when the features, the model format or the trainer change):

```
# 1. the model: a real run of the trainer on the RL fixture dataset (60 samples), with the committed config
uv run python -m asl_rl.train_bc --dataset ../packages/arena/test/fixtures/imitation-fixture --config <fork>/packages/bots/test/fixtures/imitation-parity/config.json --out <empty dir>
cp <empty dir>/model.json <fork>/packages/bots/test/fixtures/imitation-parity/model.json
# 2. the decisions, featurised by the fork's own features on seeded games (in the fork, packages/bots)
UPDATE_PARITY=1 npx vitest run test/imitation-parity.test.ts
# 3. the Python logits
uv run python -m asl_rl.parity --model <fork>/.../model.json --decisions <fork>/.../decisions.json --out <fork>/.../logits.json
```

### Schema 2 (IMF-002)

The schema 2 fixture is `packages/bots/test/fixtures/imitation-parity-v2/` of the fork (`model.json`, `config.json`, `decisions.json`, `logits.json`): 24 decisions of real
positions featurised by `contextFeaturesV2` / `candidateFeaturesV2`, and a small model trained by the real trainer on a dataset built from those decisions
(`tests/parity_v2_fixture.py`: the teacher's choice is the candidate with the largest first number, every fourth decision validation). Regeneration, in this order:

```
# fork, packages/bots: the decisions (the file also carries featureSchema, the name lists and the action types)
UPDATE_PARITY_V2=1 npx vitest run test/imitation-parity.test.ts
# RL repo, python/: the dataset of the decisions, then a real run of the trainer (from a clean checkout so that provenance.trainerCommit is exact)
(cd tests && PYTHONPATH=..:. uv run python parity_v2_fixture.py <fork>/packages/bots/test/fixtures/imitation-parity-v2/decisions.json <empty dir>/ds)
uv run python -m asl_rl.train_bc --dataset <empty dir>/ds --config <fork>/packages/bots/test/fixtures/imitation-parity-v2/config.json --out <empty dir>/out
cp <empty dir>/out/model.json <fork>/packages/bots/test/fixtures/imitation-parity-v2/model.json
# the Python logits of the exported JSON
uv run python -m asl_rl.parity --model <fork>/.../imitation-parity-v2/model.json --decisions <fork>/.../imitation-parity-v2/decisions.json --out <fork>/.../imitation-parity-v2/logits.json
```

`tests/test_parity_schema2.py` finds the fork checkout through `ASL_FORK_DIR_R5B` (default: the sibling `open-asl` worktree `r5b-features`) and skips the committed-fixture
tests without it.

### Policy-value model (R6, PPO-001)

`CandidateScorer(..., value_hidden=[h1, ...])` adds an optional value head, a relu MLP over the output of the context encoder ending in one output
(`forward_policy_value` returns `(logits, value)` from one context-encoder pass; without `value_hidden` the network and its random draws are the R5/R5b ones
exactly). `train_bc.export_model` writes it as the top-level `value` section `{"hidden": [...], "layers": [{"weights": [[...]], "bias": [...]}, ...]}` (nested rows
`[out][in]`, float32-exact; no `value` key without a head, byte-identical to before). `asl_rl.parity` scores a model with that section too and writes `values` (one
per decision, computed from the exported JSON only) after `logits`; without the section the file is what it was.

The fixture is `packages/bots/test/fixtures/imitation-parity-value/` of the fork (`model.json`, `config.json`, `decisions.json` = the schema 2 decisions, copied,
`logits.json` with `values`, `README.md`). Regeneration, in this order:

```
# RL repo, python/tests: the model (schema 2, value head [8, 4], 40 full-batch AdamW steps on the decisions of the schema 2 fixture; see parity_value_fixture.py)
PYTHONPATH=..:. uv run python parity_value_fixture.py <fork>/packages/bots/test/fixtures/imitation-parity-v2/decisions.json <fork>/packages/bots/test/fixtures/imitation-parity-value
cp <fork>/packages/bots/test/fixtures/imitation-parity-v2/decisions.json <fork>/packages/bots/test/fixtures/imitation-parity-value/decisions.json
# the Python logits and values of the exported JSON
uv run python -m asl_rl.parity --model <fork>/.../imitation-parity-value/model.json --decisions <fork>/.../imitation-parity-value/decisions.json --out <fork>/.../imitation-parity-value/logits.json
```

`tests/test_policy_value.py` and `tests/test_parity_value.py` find the fork checkout through `ASL_FORK_DIR_R6` (default: the sibling `open-asl` worktree `r6-ppo`) and
skip the committed-fixture and Node tests without it.

`tests/test_parity.py` (when the fork checkout is found, see above) fails when the committed `logits.json` differs from what step 3 produces from the committed
`model.json` and `decisions.json`. The committed model is trained on 60 samples with `stdFloor` 0.01 (in `config.json`); the tests of both repos check that the fixture is not degenerate (max |normalised
input| and max |logit| below 1e3; measured 262 and 6.4).

## Toolchain notes

- Python >= 3.13, torch 2.13.0 (CPU wheel on the Mac), numpy; dev: pytest, ruff (`uv run ruff check`).
- `uv.lock` is currently Mac (darwin arm64) only: it was resolved offline, and a universal lock needs the CUDA wheel metadata of torch. Refresh it
  online (remove `environments` in `pyproject.toml`, `uv lock`) before using the GPU box.
- Training is meant to be deterministic per machine (seeded generators, `torch.use_deterministic_algorithms(True)`).

## Dataset reader notes

- `asl_rl.dataset.checksums(dir)` reproduces the `expected.json` checksums of the TypeScript side (float64 sum in the same order, compared exactly). The string
  matches JS `toPrecision(17)` except on exact decimal ties (Python rounds half to even, JS half up; magnitudes about 1e12..1e15). It is an integrity aid for the
  cross-language check, not a gate.
- `verify` does not range-check candidate action type indices; `load` / `iter_samples` do, when decoding.
