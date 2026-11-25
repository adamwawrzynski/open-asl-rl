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
