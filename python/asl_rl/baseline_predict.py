"""`baseline_predict`: the context-free baseline's choices on the TEST split (R5, IME-002), the input of `arena imitation-gate`.

    uv run python -m asl_rl.baseline_predict --dataset <dir> --baseline <dir of a useContext:false run> --out <predictions.json>

The gate (TypeScript) compares the student with four baselines on the same test samples; the context-free scorer (the same candidate network without the
context input, trained with the same configuration) lives in `baseline.pt`, which only torch reads, so this command scores the test split with it and writes, for
every test sample in dataset (file) order, the ranking of the first three candidates. It is the only place the baseline sees the test split (the trainer never
reads it). The ranking is by logit, ties to the LOWEST candidate index (`train_bc.TIE_BREAK`), as the gate ranks the student.

The file carries what the gate needs to refuse a mismatch: the sha256 of the dataset's `manifest.json` (the same `datasetHash` the trainer stores), the baseline
configuration (the gate checks that it differs from the student's only by `useContext`), and per sample the candidate count `n` and the teacher's `chosen` index
(the gate checks both against the samples it decodes, so a misaligned file cannot be used). Refusals print `baseline_predict: refused: ...` and exit with code 2.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

import torch

from asl_rl import dataset
from asl_rl.dataset import DatasetError
from asl_rl.model import CandidateScorer, Config, ConfigError
from asl_rl.train_bc import TIE_BREAK, Refused, build_model, to_data, trainer_commit


def load_baseline(baseline_dir: str | Path, dataset_dir: str | Path) -> tuple[CandidateScorer, dict[str, Any]]:
    """The context-free model of a `useContext: false` run of the trainer, checked against the dataset it is about to score; returns it with its saved provenance."""
    path = Path(baseline_dir) / "baseline.pt"
    if not path.is_file():
        raise Refused(f'{baseline_dir} has no baseline.pt: it is not the output of a train_bc run with "useContext": false')
    saved = torch.load(path, map_location="cpu", weights_only=True)
    config = Config.from_dict(saved["config"])
    if config.use_context:
        raise Refused(f"{path} was trained with the context input: it is not the context-free baseline")
    manifest = dataset.load_manifest(dataset_dir)
    dataset_hash = hashlib.sha256((Path(dataset_dir) / "manifest.json").read_bytes()).hexdigest()
    if saved["provenance"]["datasetHash"] != dataset_hash:
        raise Refused(
            f"the baseline was trained on the dataset {saved['provenance']['datasetHash']}, not on {dataset_hash} (the manifest.json of {dataset_dir}): the gate compares models of one dataset"
        )
    model = build_model(config, manifest)
    model.load_state_dict(saved["state_dict"])
    model.eval()
    return model, saved


def _canonical(x: Any) -> str:
    return json.dumps(x, sort_keys=True, separators=(",", ":"))


def predict(dataset_dir: str | Path, baseline_dir: str | Path, out: str | Path) -> dict[str, Any]:
    """Scores the test split with the baseline and writes the predictions file (refused when `out` exists); returns the document."""
    out = Path(out)
    if out.exists():
        raise Refused(f"{out} already exists")
    model, saved = load_baseline(baseline_dir, dataset_dir)
    ds = dataset.load(dataset_dir, ("test",))
    data = to_data(ds)
    top3: list[list[int]] = []
    with torch.no_grad():
        for start in range(0, len(data), 512):
            idx = torch.arange(start, min(start + 512, len(data)))
            context, types, numeric, mask, _ = data.batch(idx)
            logits = model(context, types, numeric, mask)
            order = logits.argsort(dim=1, descending=True, stable=True)
            counts = mask.sum(1).tolist()
            top3.extend(order[i, : min(3, n)].tolist() for i, n in enumerate(counts))
    config = saved["provenance"]["config"]
    doc = {
        "schema": 1,
        "split": "test",
        "datasetHash": saved["provenance"]["datasetHash"],
        "config": config,
        "configHash": hashlib.sha256(_canonical(config).encode()).hexdigest(),
        "trainerCommit": trainer_commit(),
        "tieBreak": TIE_BREAK,
        "samples": len(ds),
        "n": ds.mask.sum(1).tolist(),
        "chosen": ds.chosen.tolist(),
        "top3": top3,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return doc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="asl_rl.baseline_predict", description="Scores the test split with the context-free baseline (IME-002)."
    )
    parser.add_argument("--dataset", required=True, help="dataset directory (manifest.json and shards)")
    parser.add_argument("--baseline", required=True, help="output directory of a train_bc run with useContext false (baseline.pt)")
    parser.add_argument("--out", required=True, help="the predictions JSON to write (must not exist)")
    args = parser.parse_args(argv)
    try:
        doc = predict(args.dataset, args.baseline, args.out)
    except (Refused, ConfigError, DatasetError) as e:
        print(f"baseline_predict: refused: {e}", file=sys.stderr)
        return 2
    print(f"baseline_predict: {doc['samples']} test samples scored, written to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
