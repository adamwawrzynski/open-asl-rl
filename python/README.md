# asl_rl (Python side of the RL repo)

Behaviour cloning for the Open-ASL bots (OpenSpec change `imitation-r5`). The only interface to the TypeScript side is the offline
dataset of IMD-004 (`manifest.json` plus `shard-*.bin`, see `packages/arena/src/imitation/dataset.ts`); `asl_rl.dataset` reads it.

Layout: `asl_rl/` (package, imported from this directory, not installed), `tests/` (pytest), `pyproject.toml`, `uv.lock`.

## Commands (run in `python/`)

```
uv run pytest
uv run python -m asl_rl.train_bc --dataset <dir> --config <json> --out <dir>
```

The second command is NOT implemented yet: `asl_rl.train_bc` comes with the trainer unit (IMP-001). Only the toolchain test and the dataset
reader (`asl_rl.dataset`) exist so far.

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
