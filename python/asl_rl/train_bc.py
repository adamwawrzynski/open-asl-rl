"""`train_bc`: behaviour cloning of the candidate scorer (R5, IMP-001, IMP-005).

    uv run python -m asl_rl.train_bc --dataset <dir> --config <json> --out <dir>

Reads the train and validation splits of a dataset of IMD-004 (`asl_rl.dataset`), trains `asl_rl.model.CandidateScorer`, keeps the epoch with the lowest
validation loss (early stopping, `patience` epochs without a strict improvement) and writes into `--out` (which must be empty or absent):

- `model.json`: the model of IMP-002 (format: the header of `packages/bots/src/imitation/model.ts` of the fork), not written for `useContext: false`;
- `report.json`: loss curves per epoch, top-1 and top-3 agreement on train and validation, per scenario and per action type, dataset hash, configuration,
  library versions (and nothing that varies between runs: no times, no paths, so two runs of the same seed write the same bytes);
- `config.json`: the resolved configuration (every key with its value), committed with the model.

The TEST split is never read by the trainer (the gate of IME-002 is a separate command), so it is unopened when the model file is written and after.

Determinism: `torch.use_deterministic_algorithms(True)`, `torch.set_num_threads(1)`, every generator seeded from `seed` (torch, numpy, random, and a dedicated
`torch.Generator` for the data order); the previous torch settings are restored afterwards. A configuration above `MAX_WEIGHTS` (IMP-005) is refused before the
dataset is read; every refusal of the command exits with code 2.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import platform
import random
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch

from asl_rl import dataset
from asl_rl.dataset import Dataset, DatasetError
from asl_rl.model import MAX_WEIGHTS, STD_FLOOR, CandidateScorer, Config, ConfigError, count_weights

# the smallest float32 that is >= STD_FLOOR: stored as the std it is its own max(std, 1e-6) in the float64 of the TypeScript forward pass, so both sides divide by the same number
STD_FLOOR_F32: np.float32 = np.float32(STD_FLOOR)
if float(STD_FLOOR_F32) < STD_FLOOR:
    STD_FLOOR_F32 = np.nextafter(STD_FLOOR_F32, np.float32(np.inf))


# Equal logits are ordered by candidate index (`stable` argsort), as the bot breaks ties (the lowest index of the legal list): the gate of IME-002 must use the same convention
TIE_BREAK = "lowest candidate index"


class Refused(Exception):
    """A run (or an export) the trainer refuses; the command prints the message and exits with code 2."""


@dataclass(frozen=True)
class Data:
    """A split as torch tensors (the arrays of `dataset.Dataset` without copies of the meta fields the loop does not use)."""

    context: torch.Tensor
    types: torch.Tensor
    numeric: torch.Tensor
    mask: torch.Tensor
    chosen: torch.Tensor
    scenario: torch.Tensor

    def __len__(self) -> int:
        return int(self.context.shape[0])

    def batch(self, idx: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        """Rows `idx`, columns trimmed to the largest candidate count among them (the padded columns are all masked)."""
        mask = self.mask[idx]
        m = int(mask.sum(1).max())
        return self.context[idx], self.types[idx, :m], self.numeric[idx, :m], mask[:, :m], self.chosen[idx]


def to_data(ds: Dataset) -> Data:
    return Data(
        torch.from_numpy(ds.context),
        torch.from_numpy(ds.types),
        torch.from_numpy(ds.numeric),
        torch.from_numpy(ds.mask),
        torch.from_numpy(ds.chosen),
        torch.from_numpy(ds.scenario),
    )


# ------------------------------------------------------------------------------------------------------------------ model


def check_size(config: Config, manifest: dict[str, Any]) -> int:
    """IMP-005: refuses a configuration above `MAX_WEIGHTS` weights, naming the count. Returns the count."""
    n = count_weights(config, len(manifest["contextFeatureNames"]), len(manifest["candidateFeatureNames"]), len(manifest["actionTypes"]))
    if n > MAX_WEIGHTS:
        raise Refused(f"the configuration has {n} weights, more than the limit of {MAX_WEIGHTS} (IMP-005)")
    return n


def build_model(config: Config, manifest: dict[str, Any]) -> CandidateScorer:
    return CandidateScorer(
        config, len(manifest["contextFeatureNames"]), len(manifest["candidateFeatureNames"]), len(manifest["actionTypes"])
    )


def floor_f32(floor: float) -> np.float32:
    """The smallest float32 that is >= `floor` (so the stored std is never below the configured floor, and never below the format floor 1e-6)."""
    f = np.float32(floor)
    return f if float(f) >= floor else np.nextafter(f, np.float32(np.inf))


def compute_normalization(train: Dataset, std_floor: float) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """(context mean, context std, candidate mean, candidate std) as float32, over the given (TRAIN) split only.

    The context statistics are over the decisions, the candidate statistics over the real candidates (padding excluded); the std is the population std,
    floored at `std_floor` (the `stdFloor` of the configuration, itself at least the format floor 1e-6; see `floor_f32`) for context and candidates alike. The
    means are not floored. The format floor `max(std, 1e-6)` of the loader stays as a second line of defence; this floor decides what the model STORES.
    """
    floor = floor_f32(max(std_floor, STD_FLOOR))
    ctx = train.context.astype(np.float64)
    cand = train.numeric[train.mask].astype(np.float64)

    def stats(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        std = np.maximum(x.std(axis=0).astype(np.float32), floor)
        return x.mean(axis=0).astype(np.float32), std

    cm, cs = stats(ctx)
    km, ks = stats(cand)
    return cm, cs, km, ks


# ------------------------------------------------------------------------------------------------------------------ training


def validation_loss(model: CandidateScorer, data: Data) -> float:
    """Mean cross-entropy of `model` over `data`, per decision (a seam: the early-stopping tests script it)."""
    return evaluate(model, data)["loss"]


def evaluate(model: CandidateScorer, data: Data, batch_size: int = 512) -> dict[str, Any]:
    """Loss and top-1 / top-3 agreement of `model` over `data`; per decision arrays are returned for the grouped report."""
    model.eval()
    losses, top1, top3 = [], [], []
    with torch.no_grad():
        for start in range(0, len(data), batch_size):
            idx = torch.arange(start, min(start + batch_size, len(data)))
            context, types, numeric, mask, chosen = data.batch(idx)
            logits = model(context, types, numeric, mask)
            losses.append(torch.nn.functional.cross_entropy(logits, chosen, reduction="none"))
            order = logits.argsort(dim=1, descending=True, stable=True)
            top1.append(order[:, 0] == chosen)
            top3.append((order[:, :3] == chosen[:, None]).any(dim=1))
    loss = torch.cat(losses).double()
    return {"loss": float(loss.mean()), "_loss": loss, "_top1": torch.cat(top1), "_top3": torch.cat(top3)}


def _group(ev: dict[str, Any], keys: np.ndarray, names: list[str]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    t1, t3 = ev["_top1"].numpy(), ev["_top3"].numpy()
    for k in sorted(set(keys.tolist())):
        sel = keys == k
        out[names[k]] = {"samples": int(sel.sum()), "top1": float(t1[sel].mean()), "top3": float(t3[sel].mean())}
    return out


def metrics(model: CandidateScorer, data: Data, manifest: dict[str, Any]) -> dict[str, Any]:
    """The report block of one split: loss, top-1, top-3, and the same per scenario and per action type of the TEACHER's chosen candidate."""
    ev = evaluate(model, data)
    chosen_type = data.types[torch.arange(len(data)), data.chosen].numpy()
    return {
        "samples": len(data),
        "loss": ev["loss"],
        "top1": float(ev["_top1"].double().mean()),
        "top3": float(ev["_top3"].double().mean()),
        "perScenario": _group(ev, data.scenario.numpy(), manifest["scenarios"]),
        "perActionType": _group(ev, chosen_type, manifest["actionTypes"]),
    }


def _seed_everything(seed: int) -> torch.Generator:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    return torch.Generator().manual_seed(seed)


def fit(model: CandidateScorer, train: Data, val: Data, config: Config) -> dict[str, Any]:
    """Trains `model` in place on `train`, then loads the weights of the epoch with the lowest validation loss. Returns the curves and the best epoch."""
    gen = torch.Generator().manual_seed(config.seed)
    opt = torch.optim.AdamW(model.parameters(), lr=config.lr, weight_decay=config.weight_decay)
    train_curve: list[float] = []
    val_curve: list[float] = []
    best_loss, best_epoch, best_state = float("inf"), 0, None
    stopped_early = False
    for epoch in range(1, config.max_epochs + 1):
        model.train()
        order = torch.randperm(len(train), generator=gen)
        total = 0.0
        for start in range(0, len(train), config.batch_size):
            context, types, numeric, mask, chosen = train.batch(order[start : start + config.batch_size])
            loss = model.loss(context, types, numeric, mask, chosen)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            total += float(loss.detach()) * chosen.shape[0]
        train_curve.append(total / len(train))
        if not math.isfinite(train_curve[-1]):
            raise Refused(
                f"training diverged: the train loss is {train_curve[-1]} in epoch {epoch} (lr {config.lr}, seed {config.seed}); lower the learning rate"
            )
        v = float(validation_loss(model, val))
        if not math.isfinite(v):
            raise Refused(
                f"training diverged: the validation loss is {v} in epoch {epoch} (lr {config.lr}, seed {config.seed}); lower the learning rate"
            )
        val_curve.append(v)
        if v < best_loss:
            best_loss, best_epoch = v, epoch
            best_state = {k: t.detach().clone() for k, t in model.state_dict().items()}
        elif epoch - best_epoch >= config.patience:
            stopped_early = True
            break
    assert best_state is not None
    model.load_state_dict(best_state)
    return {
        "train": train_curve,
        "validation": val_curve,
        "bestEpoch": best_epoch,
        "epochsRun": len(val_curve),
        "stoppedEarly": stopped_early,
    }


# ------------------------------------------------------------------------------------------------------------------ export


def _f32_list(t: torch.Tensor) -> list[float]:
    """Row-major values of a tensor as Python floats that are exactly float32 (`float(np.float32(x))`)."""
    a = t.detach().cpu().numpy().astype(np.float32).ravel()
    if not np.isfinite(a).all():
        raise Refused("the model has non-finite values: it is not exported (the loader requires finite float32 numbers)")
    return [float(x) for x in a]


def _tensor(t: torch.Tensor) -> dict[str, Any]:
    return {"shape": list(t.shape), "data": _f32_list(t)}


def export_model(model: CandidateScorer, manifest: dict[str, Any], provenance: dict[str, Any]) -> dict[str, Any]:
    """The model document of IMP-002 (format: the header of model.ts). Refuses a `useContext: false` model (IMP-001: the baseline is never a bot model)."""
    if not model.config.use_context:
        raise Refused(
            "a model trained with useContext false is the context-free baseline of IME-002: it is never exported as a bot model (IMP-001)"
        )
    weights: dict[str, Any] = {}

    def dense(prefix: str, layers: Any) -> None:
        for i, layer in enumerate(layers):
            weights[f"{prefix}.{i}.weight"] = _tensor(layer.weight)
            weights[f"{prefix}.{i}.bias"] = _tensor(layer.bias)

    # the order of the header comment of model.ts
    dense("contextEncoder", model.context_encoder)
    weights["typeEmbedding.weight"] = _tensor(model.type_embedding.weight)
    dense("candidateEncoder", model.candidate_encoder)
    dense("head", model.head)
    doc: dict[str, Any] = {
        "schema": 1,
        "featureSchema": manifest["featureSchema"],
        "actionTypes": list(manifest["actionTypes"]),
        "contextFeatureNames": list(manifest["contextFeatureNames"]),
        "candidateFeatureNames": list(manifest["candidateFeatureNames"]),
        "normalization": {
            "context": {"mean": _f32_list(model.norm_context_mean), "std": _f32_list(model.norm_context_std)},
            "candidate": {"mean": _f32_list(model.norm_candidate_mean), "std": _f32_list(model.norm_candidate_std)},
        },
        "architecture": model.architecture(),
        "weights": weights,
    }
    if (
        model.value_head is not None
    ):  # PPO-001: the optional value head, nested rows [out][in] as the loader reads it; absent without a head
        doc["value"] = {
            "hidden": list(model.value_hidden or []),
            "layers": [{"weights": [_f32_list(row) for row in layer.weight], "bias": _f32_list(layer.bias)} for layer in model.value_head],
        }
    doc["provenance"] = provenance
    return doc


def load_exported(doc: dict[str, Any]) -> CandidateScorer:
    """Rebuilds a torch model from an exported document (the inverse of `export_model`; used by the tests to check that the JSON scores like the trained model)."""
    arch = doc["architecture"]
    config = Config.from_dict(
        {
            "contextHidden": [layer["out"] for layer in arch["contextEncoder"]],
            "candidateHidden": [layer["out"] for layer in arch["candidateEncoder"]],
            "embeddingDim": arch["typeEmbedding"]["dim"],
            "headHidden": [layer["out"] for layer in arch["head"][:-1]],
        }
    )
    value = doc.get("value")
    model = CandidateScorer(
        config,
        len(doc["contextFeatureNames"]),
        len(doc["candidateFeatureNames"]),
        arch["typeEmbedding"]["vocab"],
        value_hidden=None if value is None else list(value["hidden"]),
    )

    def put(param: torch.Tensor, name: str) -> None:
        t = doc["weights"][name]
        param.data.copy_(torch.tensor(t["data"], dtype=torch.float32).reshape(t["shape"]))

    for prefix, layers in (("contextEncoder", model.context_encoder), ("candidateEncoder", model.candidate_encoder), ("head", model.head)):
        for i, layer in enumerate(layers):
            put(layer.weight, f"{prefix}.{i}.weight")
            put(layer.bias, f"{prefix}.{i}.bias")
    put(model.type_embedding.weight, "typeEmbedding.weight")
    if value is not None:
        for layer, raw in zip(model.value_head, value["layers"]):
            layer.weight.data.copy_(torch.tensor(raw["weights"], dtype=torch.float32))
            layer.bias.data.copy_(torch.tensor(raw["bias"], dtype=torch.float32))
    n = doc["normalization"]
    model.set_normalization(*(torch.tensor(n[w][s], dtype=torch.float32) for w in ("context", "candidate") for s in ("mean", "std")))
    return model


def trainer_commit() -> str:
    """The git commit of the trainer's checkout, `+dirty` when tracked files differ from it, `unknown` without git."""
    here = str(Path(__file__).resolve().parent)
    try:
        head = subprocess.run(
            ["git", "-C", here, "rev-parse", "HEAD"], capture_output=True, text=True, check=True, timeout=20
        ).stdout.strip()
        dirty = subprocess.run(
            ["git", "-C", here, "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True, check=True, timeout=20
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return head + ("+dirty" if dirty else "")


def libraries() -> dict[str, str]:
    return {"python": platform.python_version(), "torch": str(torch.__version__), "numpy": np.__version__}


def _canonical(x: Any) -> str:
    return json.dumps(x, sort_keys=True, separators=(",", ":"))


def build_provenance(manifest: dict[str, Any], manifest_bytes: bytes, config: Config) -> dict[str, Any]:
    resolved = config.to_dict()
    return {
        "datasetHash": hashlib.sha256(
            manifest_bytes
        ).hexdigest(),  # the manifest holds the sha256 of every shard, so its hash identifies the dataset
        "seedPrefix": ",".join(manifest.get("seedPrefixes", [])),
        "games": int(manifest.get("source", {}).get("used", 0)),
        "samples": int(manifest["counts"]["samples"]),
        "configHash": hashlib.sha256(_canonical(resolved).encode()).hexdigest(),
        "libraries": libraries(),
        "trainerCommit": trainer_commit(),
        "engineCommit": str(manifest.get("engineCommit", "unknown")),
        "config": resolved,
        "seed": config.seed,
    }


def _dump(path: Path, doc: Any, indent: int | None = None) -> None:
    path.write_text(
        json.dumps(doc, indent=indent, allow_nan=False, separators=(",", ":") if indent is None else None) + "\n", encoding="utf-8"
    )


# ------------------------------------------------------------------------------------------------------------------ the run


def train(dataset_dir: str | Path, raw_config: dict[str, Any], out_dir: str | Path) -> dict[str, Any]:
    """The whole command: validates, refuses, trains on the train split, writes the files, returns the report. Raises `Refused`, `ConfigError`, `DatasetError`."""
    config = Config.from_dict(raw_config)
    out = Path(out_dir)
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        raise Refused(f"{out} exists and is not an empty directory")
    manifest = dataset.load_manifest(dataset_dir)
    weight_count = check_size(config, manifest)
    manifest_bytes = (Path(dataset_dir) / "manifest.json").read_bytes()
    provenance = build_provenance(manifest, manifest_bytes, config)

    prev_threads, prev_det = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    try:
        _seed_everything(config.seed)
        train_ds = dataset.load(dataset_dir, ("train",))
        val_ds = dataset.load(dataset_dir, ("validation",))
        if len(train_ds) == 0 or len(val_ds) == 0:
            raise Refused(f"the dataset has {len(train_ds)} train and {len(val_ds)} validation samples: both splits are needed")
        model = build_model(config, manifest)
        model.set_normalization(*(torch.from_numpy(a) for a in compute_normalization(train_ds, config.std_floor)))
        train_data, val_data = to_data(train_ds), to_data(val_ds)
        curves = fit(model, train_data, val_data, config)
        report = {
            "schema": 1,
            "baseline": not config.use_context,
            "modelFile": "model.json" if config.use_context else None,
            "config": provenance["config"],
            "configHash": provenance["configHash"],
            "datasetHash": provenance["datasetHash"],
            "libraries": provenance["libraries"],
            "trainerCommit": provenance["trainerCommit"],
            "weightCount": weight_count,
            "testSplitRead": False,
            "tieBreak": TIE_BREAK,
            "bestEpoch": curves["bestEpoch"],
            "epochsRun": curves["epochsRun"],
            "stoppedEarly": curves["stoppedEarly"],
            "epochs": {"train": curves["train"], "validation": curves["validation"]},
            "train": metrics(model, train_data, manifest),
            "validation": metrics(model, val_data, manifest),
        }
        out.mkdir(parents=True, exist_ok=True)
        if config.use_context:
            _dump(out / "model.json", export_model(model, manifest, provenance))
        else:
            torch.save({"config": provenance["config"], "state_dict": model.state_dict(), "provenance": provenance}, out / "baseline.pt")
        _dump(out / "report.json", report)
        _dump(out / "config.json", provenance["config"], indent=2)
        return report
    finally:
        torch.set_num_threads(prev_threads)
        torch.use_deterministic_algorithms(prev_det)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="asl_rl.train_bc", description="Behaviour cloning of the candidate scorer (IMP-001) from a dataset of IMD-004."
    )
    parser.add_argument("--dataset", required=True, help="dataset directory (manifest.json and shards)")
    parser.add_argument("--config", required=True, help="training configuration JSON")
    parser.add_argument("--out", required=True, help="output directory (must be empty or absent): model.json, report.json, config.json")
    args = parser.parse_args(argv)
    try:
        try:
            raw = json.loads(Path(args.config).read_text(encoding="utf-8"))
        except OSError as e:
            raise Refused(f"cannot read the configuration {args.config}: {e.strerror or e}") from e
        except ValueError as e:
            raise Refused(f"{args.config} is not valid JSON ({e})") from e
        report = train(args.dataset, raw, args.out)
    except (Refused, ConfigError, DatasetError) as e:
        print(f"train_bc: refused: {e}", file=sys.stderr)
        return 2
    v = report["validation"]
    kind = "baseline (no model file)" if report["baseline"] else "model.json"
    print(
        f"train_bc: {kind} written to {args.out}: best epoch {report['bestEpoch']} of {report['epochsRun']}, "
        f"validation loss {v['loss']:.4f}, top-1 {v['top1']:.4f}, top-3 {v['top3']:.4f}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
