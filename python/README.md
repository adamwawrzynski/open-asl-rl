# asl_rl (Python side of the RL repo)

Behaviour cloning for the Open-ASL bots (OpenSpec change `imitation-r5`). The only interface to the TypeScript side is the offline
dataset of IMD-004 (`manifest.json` plus `shard-*.bin`, see `packages/arena/src/imitation/dataset.ts`); `asl_rl.dataset` reads it.

Layout: `asl_rl/` (package, imported from this directory, not installed), `tests/` (pytest), `pyproject.toml`, `uv.lock`.

## Commands (run in `python/`)

```
uv run pytest
uv run python -m asl_rl.train_bc --dataset <dir> --config <json> --out <dir>
```

`train_bc` trains `asl_rl.model.CandidateScorer` on the train split, keeps the epoch with the lowest validation loss and writes `model.json` (the model of
IMP-002), `report.json` and `config.json` into `--out` (which must be empty or absent). It never reads the test split. Every refusal (unknown config key, more
than 200000 weights, a non-empty `--out`, a corrupt dataset) prints `train_bc: refused: ...` and exits with code 2. With `"useContext": false` it trains the
context-free baseline of IME-002: no `model.json` (it is never a bot model), the weights go to `baseline.pt` and the report says `"baseline": true`.

Configuration keys (all optional; unknown keys are refused): `contextHidden` [64, 32], `candidateHidden` [64, 32], `headHidden` [64] (may be `[]`),
`embeddingDim` 8, `lr` 0.001, `batchSize` 64, `maxEpochs` 50, `patience` 5, `weightDecay` 0.0 (AdamW), `seed` 0, `useContext` true.

The Node check of the export (`tests/test_train_bc.py`, the real `loadImitationModel` of the fork through its `tsx`) runs when the fork checkout is found
(default: the sibling `open-asl` worktree, or `ASL_FORK_DIR`) and is skipped otherwise; the Python re-implementation of the loader rules always runs.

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
