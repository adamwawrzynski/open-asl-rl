"""`train_ppo`: one PPO update of the policy-value candidate scorer from one rollout directory (R6, PPO-004).

    python -m asl_rl.train_ppo --rollout <dir> --state-in <iter-(k-1).pt | init:model:<model.json> | init:scratch> --iteration <k>
                               --out-model <models/iter-k.json> --out-state <iter-k.pt> --config <ppo-hyper.json> --metrics-out <file.json>
    python -m asl_rl.train_ppo --init <init:model:<model.json> | init:scratch> --config <ppo-hyper.json> --out-model <iter-0.json> --out-state <iter-0.pt>

The second form builds the initial network (iteration 0) and writes it without training: `init:model:<json>` takes the architecture, the policy weights and the
normalisation of the (R5b student) model and adds a freshly initialised value head of widths `network.valueHidden`; `init:scratch` takes the architecture and the
normalisation of `network.normalisationFrom` with freshly seeded weights. The normalisation constants are fixed inputs and are never trained. `init:*` as
`--state-in` is accepted for iteration 1 only (it rebuilds the same initial network, deterministically).

One iteration: read and validate the rollout (`asl_rl.ppo_rollout`; its `modelSha256` must be the sha256 of the state's model file and its `gamma` the
configuration's), GAE over whole episodes (`asl_rl.ppo_gae`), advantages normalised over the non-forced decisions, the importance-ratio check before any step
(the mean absolute log-ratio between the stored behaviour log-probabilities and the model over the NON-FORCED decisions must be at most 1e-3), then `epochs` passes over
shuffled minibatches of ALL decisions: the policy terms (clipped surrogate, entropy bonus) are weighted means over the non-forced decisions of the minibatch, the
value term the mean over all of them (forced decisions are valid states); gradient-norm clipping; Adam (its state is saved in the `.pt`). A non-finite loss,
gradient norm or parameter aborts with `training diverged`.

Every refusal prints `train_ppo: refused: <reason>` and exits with code 2; nothing is written then (the outputs are written to temporary names and renamed at the
end, and an existing output is refused). Determinism: `torch.use_deterministic_algorithms(True)`, `torch.set_num_threads(threads)`, and every random choice from
generators seeded by `(seed, iteration, purpose)`; outputs hold no time or path, so the same inputs give the same bytes.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import math
import os
import re
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch

from asl_rl import ppo_loss, train_bc
from asl_rl.model import MAX_WEIGHTS, STD_FLOOR, CandidateScorer, Config, ConfigError, count_weights
from asl_rl.ppo_gae import gae, normalise_advantages
from asl_rl.ppo_rollout import Refused, Rollout, read_rollout

__all__ = ["HyperConfig", "Refused", "load_policy_value", "main"]

TRAINER = "asl_rl.train_ppo"
STATE_FORMAT = "asl_rl.train_ppo.state/1"
RATIO_TOLERANCE = 1e-3
LISTS = ("featureSchema", "actionTypes", "contextFeatureNames", "candidateFeatureNames")

# ------------------------------------------------------------------------------------------------------------------ configuration

_TOP = ("gamma", "lambda", "epsilon", "entropyCoef", "valueCoef", "lr", "epochs", "minibatch", "gradClip", "seed", "threads", "network")
_NETWORK = ("normalisationFrom", "valueHidden")


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _canonical(x: Any) -> str:
    return json.dumps(x, sort_keys=True, separators=(",", ":"))


@dataclass(frozen=True)
class HyperConfig:
    """The PPO hyperparameters (design D5 defaults). `from_dict` is the only validating constructor; unknown keys are refused."""

    gamma: float = 0.999
    lam: float = 0.95
    epsilon: float = 0.2
    entropy_coef: float = 0.01
    value_coef: float = 0.5
    lr: float = 3e-4
    epochs: int = 4
    minibatch: int = 1024
    grad_clip: float = 0.5
    seed: int = 0
    threads: int = 1
    normalisation_from: str | None = None
    value_hidden: tuple[int, ...] = (32,)

    @staticmethod
    def from_dict(raw: Any) -> HyperConfig:
        if not isinstance(raw, dict):
            raise Refused("the configuration must be a JSON object")
        unknown = sorted(set(raw) - set(_TOP))
        if unknown:
            raise Refused(f"unknown configuration key(s) {', '.join(unknown)} (known: {', '.join(_TOP)})")
        d = HyperConfig()
        v: dict[str, Any] = {}

        def num(key: str, attr: str, ok: Any, what: str) -> None:
            x = raw.get(key, getattr(d, attr))
            if not _is_num(x) or not ok(x):
                raise Refused(f"{key} must be {what}, got {x!r}")
            v[attr] = float(x)

        def integer(key: str, attr: str, low: int) -> None:
            x = raw.get(key, getattr(d, attr))
            if not _is_int(x) or x < low:
                raise Refused(f"{key} must be an integer of at least {low}, got {x!r}")
            v[attr] = x

        num("gamma", "gamma", lambda x: 0 < x <= 1, "in (0, 1]")
        num("lambda", "lam", lambda x: 0 <= x <= 1, "in [0, 1]")
        num("epsilon", "epsilon", lambda x: 0 < x < 1, "in (0, 1)")
        num("entropyCoef", "entropy_coef", lambda x: x >= 0, "a non-negative number")
        num("valueCoef", "value_coef", lambda x: x >= 0, "a non-negative number")
        num("lr", "lr", lambda x: x > 0, "a positive number")
        num("gradClip", "grad_clip", lambda x: x > 0, "a positive number")
        integer("epochs", "epochs", 1)
        integer("minibatch", "minibatch", 1)
        integer("seed", "seed", 0)
        integer("threads", "threads", 1)
        net = raw.get("network", {})
        if not isinstance(net, dict):
            raise Refused(f"network must be an object {{normalisationFrom, valueHidden}}, got {net!r}")
        unknown = sorted(set(net) - set(_NETWORK))
        if unknown:
            raise Refused(f"unknown network key(s) {', '.join(unknown)} (known: {', '.join(_NETWORK)})")
        nf = net.get("normalisationFrom")
        if nf is not None and (not isinstance(nf, str) or not nf):
            raise Refused(f"network.normalisationFrom must be the path of a model.json, got {nf!r}")
        vh = net.get("valueHidden", list(d.value_hidden))
        if not isinstance(vh, list) or not all(_is_int(w) and w >= 1 for w in vh):
            raise Refused(f"network.valueHidden must be a list of positive integers, got {vh!r}")
        return HyperConfig(**v, normalisation_from=nf, value_hidden=tuple(vh))

    def to_dict(self) -> dict[str, Any]:
        return {
            "gamma": self.gamma,
            "lambda": self.lam,
            "epsilon": self.epsilon,
            "entropyCoef": self.entropy_coef,
            "valueCoef": self.value_coef,
            "lr": self.lr,
            "epochs": self.epochs,
            "minibatch": self.minibatch,
            "gradClip": self.grad_clip,
            "seed": self.seed,
            "threads": self.threads,
            "network": {"normalisationFrom": self.normalisation_from, "valueHidden": list(self.value_hidden)},
        }

    def hash(self) -> str:
        """sha256 of the canonical JSON of the RESOLVED configuration (defaults filled in)."""
        return hashlib.sha256(_canonical(self.to_dict()).encode()).hexdigest()


def derive_seed(seed: int, iteration: int, purpose: str) -> int:
    """The seed of one random choice: a function of (configuration seed, iteration, purpose) only."""
    return int.from_bytes(hashlib.sha256(f"{seed}:{iteration}:{purpose}".encode()).digest()[:8], "little") >> 1


@contextlib.contextmanager
def torch_settings(hc: HyperConfig) -> Iterator[None]:
    prev_threads, prev_det = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    torch.set_num_threads(hc.threads)
    torch.use_deterministic_algorithms(True)
    try:
        yield
    finally:
        torch.set_num_threads(prev_threads)
        torch.use_deterministic_algorithms(prev_det)


# ------------------------------------------------------------------------------------------------------------------ the validated loader


def _numbers(x: Any, n: int, what: str) -> np.ndarray:
    """A list of `n` finite, float32-exact JSON numbers (the rule of the TypeScript loader) as float32."""
    if not isinstance(x, list):
        raise Refused(f"{what} must be a list of {n} numbers")
    if len(x) != n:
        raise Refused(f"{what} has {len(x)} values, expected {n}")
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in x):
        raise Refused(f"{what} holds a value that is not a number")
    a = np.asarray(x, dtype=np.float64)
    bad = ~np.isfinite(a)
    if bad.any():
        raise Refused(f"{what}[{int(np.argmax(bad))}] is not a finite float32 number")
    f = a.astype(np.float32)
    inexact = f.astype(np.float64) != a
    if inexact.any():
        raise Refused(f"{what}[{int(np.argmax(inexact))}] is not a finite float32 number (not float32-exact)")
    return f


def _chain(arch: dict[str, Any], key: str, first_in: int) -> list[int]:
    layers = arch.get(key)
    if not isinstance(layers, list) or not layers:
        raise Refused(f"architecture.{key} must be a non-empty list of {{in, out}}")
    outs, prev = [], first_in
    for i, layer in enumerate(layers):
        if not isinstance(layer, dict) or layer.get("in") != prev or not _is_int(layer.get("out")) or layer["out"] < 1:
            raise Refused(f"architecture.{key}[{i}] must be {{in: {prev}, out: <positive integer>}}, got {layer!r}")
        prev = layer["out"]
        outs.append(prev)
    return outs


def load_policy_value(doc: Any, *, require_value: bool = True) -> CandidateScorer:
    """Rebuilds the torch network of a model document (format: `packages/bots/src/imitation/model.ts`), validating it first; raises `Refused` naming the first
    difference. Requires `featureSchema` 2 and, unless `require_value` is false, the value head of PPO-001. The weights are copied exactly (float32)."""
    if not isinstance(doc, dict):
        raise Refused("the model must be a JSON object")
    if doc.get("schema") != 1:
        raise Refused(f"the model has schema {doc.get('schema')!r}, expected 1")
    if doc.get("featureSchema") != 2:
        raise Refused(f"the model has featureSchema {doc.get('featureSchema')!r}, expected 2")
    for key in LISTS[1:]:
        v = doc.get(key)
        if not isinstance(v, list) or not v or not all(isinstance(s, str) for s in v):
            raise Refused(f"{key} must be a non-empty list of strings")
    c, k, t = len(doc["contextFeatureNames"]), len(doc["candidateFeatureNames"]), len(doc["actionTypes"])
    arch = doc.get("architecture")
    if not isinstance(arch, dict) or arch.get("activation") != "relu":
        raise Refused("architecture must be an object with activation relu")
    ctx = _chain(arch, "contextEncoder", c)
    cand = _chain(arch, "candidateEncoder", k)
    emb = arch.get("typeEmbedding")
    if not isinstance(emb, dict) or emb.get("vocab") != t or not _is_int(emb.get("dim")) or emb["dim"] < 1:
        raise Refused(f"architecture.typeEmbedding must be {{vocab: {t}, dim: <positive integer>}}, got {emb!r}")
    head = _chain(arch, "head", ctx[-1] + emb["dim"] + cand[-1])
    if head[-1] != 1:
        raise Refused(f"architecture.head: the last layer must have out 1, got {head[-1]}")
    value = doc.get("value")
    if value is None:
        if require_value:
            raise Refused("the model has no value head (the value section of PPO-001)")
        hidden = None
    else:
        if not isinstance(value, dict):
            raise Refused("value must be an object {hidden, layers}")
        hidden = value.get("hidden")
        if not isinstance(hidden, list) or not all(_is_int(w) and w >= 1 for w in hidden):
            raise Refused(f"value.hidden must be a list of positive integers, got {hidden!r}")
    try:
        config = Config.from_dict({"contextHidden": ctx, "candidateHidden": cand, "embeddingDim": emb["dim"], "headHidden": head[:-1]})
    except ConfigError as e:
        raise Refused(f"architecture: {e}") from e
    n = count_weights(config, c, k, t, value_hidden=hidden)
    if n > MAX_WEIGHTS:
        raise Refused(f"the model has {n} weights, more than the limit of {MAX_WEIGHTS}")
    with torch.random.fork_rng(devices=[]):
        model = CandidateScorer(config, c, k, t, value_hidden=hidden)
    weights = doc.get("weights")
    if not isinstance(weights, dict):
        raise Refused("weights must be an object of tensors")
    expected: dict[str, torch.Tensor] = {}
    for prefix, layers in (("contextEncoder", model.context_encoder), ("candidateEncoder", model.candidate_encoder), ("head", model.head)):
        for i, layer in enumerate(layers):
            expected[f"{prefix}.{i}.weight"], expected[f"{prefix}.{i}.bias"] = layer.weight, layer.bias
    expected["typeEmbedding.weight"] = model.type_embedding.weight
    extra = sorted(set(weights) - set(expected))
    if extra:
        raise Refused(f"weights holds the unknown tensor(s) {', '.join(extra)}")
    with torch.no_grad():
        for name, param in expected.items():
            tensor = weights.get(name)
            if not isinstance(tensor, dict):
                raise Refused(f"weights.{name} is missing")
            shape = list(param.shape)
            if tensor.get("shape") != shape:
                raise Refused(f"weights.{name} has shape {tensor.get('shape')!r}, expected {shape}")
            param.copy_(torch.from_numpy(_numbers(tensor.get("data"), param.numel(), f"weights.{name}.data")).reshape(shape))
        if value is not None:
            layers = value.get("layers")
            assert model.value_head is not None
            if not isinstance(layers, list) or len(layers) != len(model.value_head):
                raise Refused(f"value.layers must be a list of {len(model.value_head)} layers (value.hidden plus the output layer)")
            for i, (raw, lin) in enumerate(zip(layers, model.value_head)):
                if not isinstance(raw, dict) or not isinstance(raw.get("weights"), list):
                    raise Refused(f"value.layers[{i}] must be {{weights, bias}}")
                out, inp = lin.weight.shape
                rows = raw["weights"]
                if len(rows) != out:
                    raise Refused(f"value.layers[{i}].weights has {len(rows)} rows, expected {out}")
                w = np.stack([_numbers(row, inp, f"value.layers[{i}].weights[{j}]") for j, row in enumerate(rows)])
                lin.weight.copy_(torch.from_numpy(w))
                lin.bias.copy_(torch.from_numpy(_numbers(raw.get("bias"), out, f"value.layers[{i}].bias")))
        norm = doc.get("normalization")
        if not isinstance(norm, dict):
            raise Refused("normalization must be an object {context, candidate}")
        parts = []
        for part, dim in (("context", c), ("candidate", k)):
            p = norm.get(part)
            if not isinstance(p, dict):
                raise Refused(f"normalization.{part} must be an object {{mean, std}}")
            mean = _numbers(p.get("mean"), dim, f"normalization.{part}.mean")
            std = _numbers(p.get("std"), dim, f"normalization.{part}.std")
            low = std < STD_FLOOR
            if low.any():
                raise Refused(
                    f"normalization.{part}.std[{int(np.argmax(low))}] is {float(std[low][0])}, below the format floor {STD_FLOOR}"
                )
            parts += [torch.from_numpy(mean), torch.from_numpy(std)]
        model.set_normalization(*parts)
    if not isinstance(doc.get("provenance"), dict):
        raise Refused("provenance must be an object")
    return model


# ------------------------------------------------------------------------------------------------------------------ state


@dataclass
class TrainState:
    """The network, its Adam optimiser and the facts of the model they represent (`meta`: iteration, modelSha256 of its model file, configHash, the name lists)."""

    model: CandidateScorer
    optimizer: torch.optim.Optimizer
    meta: dict[str, Any]


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _dumps(doc: Any) -> bytes:
    try:
        return (json.dumps(doc, allow_nan=False, separators=(",", ":")) + "\n").encode()
    except ValueError as e:
        raise Refused(f"training diverged: a non-finite number in the output ({e})") from e


def _read_json(path: str | Path, what: str) -> tuple[Any, bytes]:
    try:
        b = Path(path).read_bytes()
    except OSError as e:
        raise Refused(f"cannot read {what} {path}: {e.strerror or e}") from e
    try:
        return json.loads(b), b
    except ValueError as e:
        raise Refused(f"{what} {path} is not valid JSON ({e})") from e


def _optimizer(model: CandidateScorer, hc: HyperConfig) -> torch.optim.Optimizer:
    return torch.optim.Adam(model.parameters(), lr=hc.lr)


def _export(model: CandidateScorer, lists: dict[str, Any], provenance: dict[str, Any]) -> bytes:
    try:
        return _dumps(train_bc.export_model(model, lists, provenance))
    except train_bc.Refused as e:
        raise Refused(f"training diverged: {e}") from e


def ppo_trainer_commit() -> str:
    """The git commit of the trainer's checkout, `+dirty` when tracked files OF THE TRAINER PACKAGE (`asl_rl/`) differ from it (edits elsewhere in the
    repository, e.g. docs or the submodule pointer, do not count), `unknown` without git. Recorded once at iteration 0 (see `init_state`)."""
    here = str(Path(__file__).resolve().parent)
    try:
        head = subprocess.run(
            ["git", "-C", here, "rev-parse", "HEAD"], capture_output=True, text=True, check=True, timeout=20
        ).stdout.strip()
        dirty = subprocess.run(
            ["git", "-C", here, "status", "--porcelain", "--untracked-files=no", "--", here],
            capture_output=True,
            text=True,
            check=True,
            timeout=20,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return head + ("+dirty" if dirty else "")


def _provenance(
    hc: HyperConfig, iteration: int, parent: str, engine: str, rollout: Rollout | None, extra: dict[str, Any], trainer_commit: str
) -> dict[str, Any]:
    m = rollout.manifest if rollout is not None else {}
    seeds = m.get("seeds", []) if isinstance(m.get("seeds"), list) else []
    prefixes = list(dict.fromkeys(re.sub(r"-\d+$", "", str(s)) for s in seeds))
    return {
        "datasetHash": rollout.manifest_sha256 if rollout is not None else "",
        "seedPrefix": ",".join(prefixes),
        "games": int(m["counts"]["episodes"]) if rollout is not None else 0,
        "samples": int(m["counts"]["decisions"]) if rollout is not None else 0,
        "configHash": hc.hash(),
        "libraries": train_bc.libraries(),
        "trainerCommit": trainer_commit,
        "engineCommit": engine,
        "trainer": TRAINER,
        "iteration": iteration,
        "rolloutManifestSha256": rollout.manifest_sha256 if rollout is not None else None,
        "parentModelSha256": parent,
        **extra,
        "config": hc.to_dict(),
        "seed": hc.seed,
    }


def init_state(spec: str, hc: HyperConfig) -> tuple[TrainState, bytes]:
    """The initial network (iteration 0) of `init:model:<model.json>` or `init:scratch`, its fresh Adam and its model file bytes."""
    with torch_settings(hc):
        norm_doc = None
        if hc.normalisation_from is not None:
            norm_doc, norm_bytes = _read_json(hc.normalisation_from, "the normalisation model (network.normalisationFrom)")
            load_policy_value(norm_doc, require_value=False)
        if spec.startswith("init:model:"):
            path = spec[len("init:model:") :]
            doc, raw = _read_json(path, "the initial model")
            source = load_policy_value(doc, require_value=False)
            if norm_doc is not None and norm_doc["normalization"] != doc["normalization"]:
                raise Refused(
                    f"the normalisation of network.normalisationFrom ({hc.normalisation_from}) differs from that of the initial model {path}"
                )
            kind = "model"
        elif spec == "init:scratch":
            if norm_doc is None:
                raise Refused("init:scratch needs network.normalisationFrom (the model.json whose architecture and normalisation it takes)")
            doc, raw = norm_doc, norm_bytes
            source = load_policy_value(doc, require_value=False)
            kind = "scratch"
        else:
            raise Refused(f"the initial network must be init:model:<model.json> or init:scratch, got {spec!r}")
        c, k, t = source.context_dim, source.numeric_dim, source.n_types
        n = count_weights(source.config, c, k, t, value_hidden=list(hc.value_hidden))
        if n > MAX_WEIGHTS:
            raise Refused(f"the network with the value head has {n} weights, more than the limit of {MAX_WEIGHTS}")
        with torch.random.fork_rng(devices=[]):
            torch.manual_seed(derive_seed(hc.seed, 0, f"init:{kind}"))
            model = CandidateScorer(source.config, c, k, t, value_hidden=list(hc.value_hidden))
        policy = {name: v for name, v in source.state_dict().items() if not name.startswith("value_head.")}
        if kind == "scratch":  # fresh weights, the file's normalisation only
            policy = {name: v for name, v in policy.items() if name.startswith("norm_")}
        missing, unexpected = model.load_state_dict(policy, strict=False)
        assert not unexpected and (kind == "scratch" or all(name.startswith("value_head.") for name in missing))
        lists = {key: doc[key] for key in LISTS}
        engine = doc["provenance"].get("engineCommit")
        # the trainer commit is recorded ONCE, here, and every later model of the run reuses it: a commit or an edit made during a run (of anything) then
        # never changes the bytes of a model, so a resumed run stays byte-identical to an uninterrupted one
        commit = ppo_trainer_commit()
        prov = _provenance(hc, 0, _sha(raw), engine if isinstance(engine, str) else "unknown", None, {"init": kind}, commit)
        model_bytes = _export(model, lists, prov)
        meta = {"iteration": 0, "modelSha256": _sha(model_bytes), "configHash": hc.hash(), "lists": lists, "trainerCommit": commit}
        return TrainState(model, _optimizer(model, hc), meta), model_bytes


def state_bytes(state: TrainState) -> bytes:
    m = state.model
    blob = {
        "format": STATE_FORMAT,
        "meta": state.meta,
        "network": {
            "config": m.config.to_dict(),
            "valueHidden": list(m.value_hidden or []),
            "contextDim": m.context_dim,
            "numericDim": m.numeric_dim,
            "nTypes": m.n_types,
        },
        "model": m.state_dict(),
        "optimizer": state.optimizer.state_dict(),
    }
    buf = io.BytesIO()
    torch.save(blob, buf)
    return buf.getvalue()


def load_state(path: str | Path, hc: HyperConfig) -> TrainState:
    """The state written by a previous iteration (or by `--init`); refused when it was made with another configuration."""
    try:
        blob = torch.load(path, map_location="cpu", weights_only=True)
    except Exception as e:
        raise Refused(f"cannot read the state {path}: {e}") from e
    if not isinstance(blob, dict) or blob.get("format") != STATE_FORMAT:
        raise Refused(f"{path} is not a state of {TRAINER} ({STATE_FORMAT})")
    meta = blob.get("meta")
    if not isinstance(meta, dict):
        raise Refused(f"the state {path} has no meta object")
    for key in ("iteration", "modelSha256", "configHash", "lists", "trainerCommit"):
        if key not in meta:
            raise Refused(f"the state {path} has no meta.{key}")
    if meta["configHash"] != hc.hash():
        raise Refused(
            f"the state {path} was written with the configuration hash {meta['configHash']}, this configuration has hash {hc.hash()}"
        )
    try:
        net = blob["network"]
        with torch.random.fork_rng(devices=[]):
            model = CandidateScorer(
                Config.from_dict(net["config"]), net["contextDim"], net["numericDim"], net["nTypes"], value_hidden=net["valueHidden"]
            )
        model.load_state_dict(blob["model"])
        opt = _optimizer(model, hc)
        opt.load_state_dict(blob["optimizer"])
    except (KeyError, TypeError, ValueError, RuntimeError) as e:  # ConfigError is a ValueError
        raise Refused(f"the state {path} is malformed: {type(e).__name__}: {e}") from e
    return TrainState(model, opt, meta)


# ------------------------------------------------------------------------------------------------------------------ targets and minibatches


@dataclass
class Targets:
    advantages: np.ndarray  # raw GAE, float64
    normalised: np.ndarray  # over the non-forced decisions; 0 on forced ones
    returns: np.ndarray  # advantages + behaviour values (before the update)


def compute_targets(r: Rollout, hc: HyperConfig) -> Targets:
    adv, ret = gae(r.reward, r.value, r.done, hc.gamma, hc.lam)
    return Targets(adv, normalise_advantages(adv, r.forced), ret)


@dataclass
class Batch:
    context: torch.Tensor  # [B, FC]
    types: torch.Tensor  # [B, M] int64 (0 in the padding)
    numeric: torch.Tensor  # [B, M, FK] (0 in the padding)
    mask: torch.Tensor  # [B, M] bool
    chosen: torch.Tensor  # [B] int64
    old_logp: torch.Tensor  # [B]
    adv: torch.Tensor  # [B] normalised advantages
    ret: torch.Tensor  # [B] return targets
    weight: torch.Tensor  # [B] 1 on non-forced decisions, 0 on forced ones


def gather(r: Rollout, idx: np.ndarray, tg: Targets) -> Batch:
    """The decisions `idx` with their candidates padded to the largest count among them."""
    idx = np.asarray(idx, dtype=np.int64)
    lo = r.offset[idx]
    n = r.offset[idx + 1] - lo
    cols = np.arange(int(n.max()))
    mask = cols[None, :] < n[:, None]
    cand = np.where(mask, lo[:, None] + cols[None, :], 0)
    numeric = r.cand_numeric[cand]
    numeric[~mask] = 0.0
    types = np.where(mask, r.cand_type[cand], 0)
    f32 = lambda a: torch.from_numpy(np.ascontiguousarray(a, dtype=np.float32))
    return Batch(
        context=f32(r.context[idx]),
        types=torch.from_numpy(types.astype(np.int64)),
        numeric=f32(numeric),
        mask=torch.from_numpy(mask),
        chosen=torch.from_numpy(r.chosen[idx]),
        old_logp=f32(r.logp[idx]),
        adv=f32(tg.normalised[idx]),
        ret=f32(tg.returns[idx]),
        weight=f32(~r.forced[idx]),
    )


def minibatch_loss(model: CandidateScorer, b: Batch, hc: HyperConfig) -> tuple[torch.Tensor, dict[str, Any]]:
    """`policy - entropyCoef * entropy + valueCoef * value`: the policy terms over the non-forced decisions (weighted means), the value over all of them."""
    logits, value = model.forward_policy_value(b.context, b.types, b.numeric, b.mask)
    vloss = ppo_loss.value_loss(value, b.ret)
    stats: dict[str, Any] = {"valueLoss": float(vloss.detach())}
    loss = hc.value_coef * vloss
    if float(b.weight.sum()) > 0:
        log_ratio = ppo_loss.chosen_log_prob(logits, b.mask, b.chosen) - b.old_logp
        ratio = torch.exp(log_ratio)
        ploss = ppo_loss.clipped_surrogate(ratio, b.adv, hc.epsilon, b.weight)
        entropy = ppo_loss.weighted_mean(ppo_loss.masked_entropy(logits, b.mask), b.weight)
        loss = loss + ploss - hc.entropy_coef * entropy
        with torch.no_grad():
            stats["policyLoss"] = float(ploss)
            stats["entropy"] = float(entropy)
            stats["approxKl"] = float(ppo_loss.approx_kl(log_ratio, b.weight))
            stats["clipFraction"] = float(ppo_loss.weighted_mean(((ratio - 1).abs() > hc.epsilon).float(), b.weight))
    return loss, stats


def _diverged(what: str, iteration: int, epoch: int, step: int, hc: HyperConfig) -> Refused:
    return Refused(
        f"training diverged: {what} in iteration {iteration}, epoch {epoch}, minibatch {step} (lr {hc.lr}, seed {hc.seed}); the previous model is untouched"
    )


def update(state: TrainState, r: Rollout, tg: Targets, hc: HyperConfig, iteration: int) -> dict[str, Any]:
    """`epochs` passes over shuffled minibatches of all decisions (one permutation per epoch from the generator of (seed, iteration)); returns the means."""
    model, opt = state.model, state.optimizer
    gen = torch.Generator().manual_seed(derive_seed(hc.seed, iteration, "shuffle"))
    acc: dict[str, list[float]] = {k: [] for k in ("policyLoss", "valueLoss", "entropy", "approxKl", "clipFraction", "gradNorm")}
    params = [p for p in model.parameters()]
    model.train()
    for epoch in range(hc.epochs):
        perm = torch.randperm(r.decisions, generator=gen).numpy()
        for step, start in enumerate(range(0, r.decisions, hc.minibatch)):
            loss, stats = minibatch_loss(model, gather(r, perm[start : start + hc.minibatch], tg), hc)
            if not torch.isfinite(loss):
                raise _diverged(f"the loss is {float(loss.detach())}", iteration, epoch, step, hc)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            norm = float(torch.nn.utils.clip_grad_norm_(params, hc.grad_clip))
            if not math.isfinite(norm):
                raise _diverged(f"the gradient norm is {norm}", iteration, epoch, step, hc)
            opt.step()
            if not all(bool(torch.isfinite(p).all()) for p in params):
                raise _diverged("a parameter is not finite", iteration, epoch, step, hc)
            for key, v in stats.items():
                acc[key].append(v)
            acc["gradNorm"].append(norm)
    model.eval()
    mean = lambda xs: float(np.mean(xs)) if xs else 0.0
    return {
        "policyLoss": mean(acc["policyLoss"]),
        "valueLoss": mean(acc["valueLoss"]),
        "entropy": mean(acc["entropy"]),
        "approxKl": {"mean": mean(acc["approxKl"]), "max": max(acc["approxKl"], default=0.0)},
        "clipFraction": mean(acc["clipFraction"]),
        "gradNorm": mean(acc["gradNorm"]),
        "gradNormMax": max(acc["gradNorm"], default=0.0),
        "minibatchSteps": len(acc["gradNorm"]),
    }


def ratio_check(model: CandidateScorer, r: Rollout, tg: Targets, chunk: int = 1024) -> tuple[float, float]:
    """(mean, max) over the NON-FORCED decisions (the domain of the surrogate; a forced decision's log-ratio is 0 by construction and would only dilute the
    mean) of |log pi(chosen) - stored logp| under the model as it is before any step."""
    model.eval()
    free = np.flatnonzero(~r.forced)
    diffs = []
    with torch.no_grad():
        for start in range(0, len(free), chunk):
            b = gather(r, free[start : start + chunk], tg)
            logits = model(b.context, b.types, b.numeric, b.mask)
            diffs.append((ppo_loss.chosen_log_prob(logits, b.mask, b.chosen).double() - b.old_logp.double()).abs())
    d = torch.cat(diffs)
    return float(d.mean()), float(d.max())


def explained_variance(returns: np.ndarray, value: np.ndarray) -> float:
    """`1 - Var(returns - V) / Var(returns)` of the behaviour values (before the update); 0 when the returns are constant."""
    var = float(np.var(returns))
    return 0.0 if var == 0 else float(1.0 - np.var(returns - np.asarray(value, dtype=np.float64)) / var)


# ------------------------------------------------------------------------------------------------------------------ one iteration


@dataclass
class Result:
    state: TrainState
    metrics: dict[str, Any]
    model_bytes: bytes


def run_iteration(state: TrainState, rollout_dir: str | Path, hc: HyperConfig, iteration: int) -> Result:
    """One PPO update of `state` (changed in place) from the rollout of `iteration`; returns the new state, the metrics and the model file bytes."""
    if iteration != state.meta["iteration"] + 1:
        raise Refused(
            f"the state is of iteration {state.meta['iteration']}, so --iteration must be {state.meta['iteration'] + 1}, got {iteration}"
        )
    lists = state.meta["lists"]
    r = read_rollout(rollout_dir, lists)
    m = r.manifest
    if m.get("modelSha256") != state.meta["modelSha256"]:
        raise Refused(
            f"the rollout's modelSha256 {m.get('modelSha256')} is not the sha256 of the state's model ({state.meta['modelSha256']})"
        )
    if m.get("gamma") != hc.gamma:
        raise Refused(
            f"the rollout's reward was shaped with gamma {m.get('gamma')!r}, the configuration has gamma {hc.gamma} (PPO-002 needs the same)"
        )
    free = int((~r.forced).sum())
    if free == 0:
        raise Refused("the rollout has no non-forced decision: there is nothing to train")
    with torch_settings(hc):
        tg = compute_targets(r, hc)
        ev = explained_variance(tg.returns, r.value)
        mean_abs, max_abs = ratio_check(state.model, r, tg)
        if not mean_abs <= RATIO_TOLERANCE:
            raise Refused(
                f"stale behaviour log-probabilities: the mean absolute log-ratio at the first epoch is {mean_abs:.6g} (max {max_abs:.6g}), above the "
                f"tolerance {RATIO_TOLERANCE}; the rollout was not made by this model's policy"
            )
        stats = update(state, r, tg, hc, iteration)
        parent = state.meta["modelSha256"]
        engine = m.get("engineCommit")
        prov = _provenance(hc, iteration, parent, engine if isinstance(engine, str) else "unknown", r, {}, state.meta["trainerCommit"])
        model_bytes = _export(state.model, lists, prov)
    returns = [float(r.reward[r.episode == e].astype(np.float64).sum()) for e in np.unique(r.episode)]
    counts = m["counts"]
    metrics = {
        "schema": 1,
        "iteration": iteration,
        "configHash": hc.hash(),
        "rolloutManifestSha256": r.manifest_sha256,
        "modelSha256In": parent,
        "modelSha256Out": _sha(model_bytes),
        "decisions": r.decisions,
        "nonForcedDecisions": free,
        "episodes": int(counts["episodes"]),
        "meanEpisodeReturn": float(np.mean(returns)),
        "winRate": counts["wins"] / counts["episodes"],
        "explainedVariance": ev,
        "ratioCheck": {"meanAbsLogRatio": mean_abs, "maxAbsLogRatio": max_abs, "tolerance": RATIO_TOLERANCE},
        **stats,
    }
    _dumps(metrics)  # refuses a non-finite diagnostic
    meta = {**state.meta, "iteration": iteration, "modelSha256": _sha(model_bytes)}
    return Result(TrainState(state.model, state.optimizer, meta), metrics, model_bytes)


# ------------------------------------------------------------------------------------------------------------------ the command


def _write_all(outputs: dict[Path, bytes]) -> None:
    """Writes every output under a temporary name, then renames them all; on a failure removes what it wrote (and the directories it created)."""
    temps: list[Path] = []
    made: list[Path] = []
    renamed: list[Path] = []
    try:
        for path, data in outputs.items():
            missing = [p for p in [path.parent, *path.parent.parents] if not p.exists()]
            for p in reversed(missing):
                p.mkdir()
                made.append(p)
            tmp = path.parent / f".{path.name}.tmp-{os.getpid()}"
            temps.append(tmp)
            tmp.write_bytes(data)
        for tmp, path in zip(temps, outputs):
            os.replace(tmp, path)
            renamed.append(path)
    except OSError as e:
        for p in [*temps, *renamed]:  # the outputs are refused as a whole: one renamed before the failure is removed too
            p.unlink(missing_ok=True)
        for p in reversed(made):
            with contextlib.suppress(OSError):
                p.rmdir()
        raise Refused(f"cannot write the outputs: {e.strerror or e}") from e


def _outputs(paths: list[str]) -> list[Path]:
    out = [Path(p) for p in paths]
    if len({p.resolve() for p in out}) != len(out):
        raise Refused("the output paths must be distinct")
    for p in out:
        if p.exists():
            raise Refused(f"{p} exists: the trainer never overwrites an output")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="asl_rl.train_ppo", description="One PPO update of the policy-value candidate scorer (R6, PPO-004)."
    )
    parser.add_argument(
        "--init", help="init:model:<model.json> | init:scratch: build the initial network (iteration 0) and write it, without training"
    )
    parser.add_argument("--rollout", help="rollout directory of this iteration (arena ppo-rollout)")
    parser.add_argument("--state-in", help="state of the previous iteration (.pt), or init:model:<json> | init:scratch for iteration 1")
    parser.add_argument("--iteration", help="the iteration k this update produces (k >= 1)")
    parser.add_argument("--out-model", help="model.json written")
    parser.add_argument("--out-state", help="state (.pt) written: network and Adam state")
    parser.add_argument("--config", required=True, help="PPO hyperparameters (JSON)")
    parser.add_argument("--metrics-out", help="metrics JSON written")
    args = parser.parse_args(argv)
    try:
        raw, _ = _read_json(args.config, "the configuration")
        hc = HyperConfig.from_dict(raw)
        if args.init is not None:
            extra = [f"--{n}" for n in ("rollout", "state_in", "iteration", "metrics_out") if getattr(args, n) is not None]
            if extra:
                raise Refused(f"--init builds the initial network only: {', '.join(e.replace('_', '-') for e in extra)} not allowed")
            if args.out_model is None or args.out_state is None:
                raise Refused("--init needs --out-model and --out-state")
            out_model, out_state = _outputs([args.out_model, args.out_state])
            state, model_bytes = init_state(args.init, hc)
            _write_all({out_model: model_bytes, out_state: state_bytes(state)})
            print(f"train_ppo: initial network ({args.init}) written to {out_model} (sha256 {state.meta['modelSha256']})")
            return 0
        need = [
            f"--{n.replace('_', '-')}"
            for n in ("rollout", "state_in", "iteration", "out_model", "out_state", "metrics_out")
            if getattr(args, n) is None
        ]
        if need:
            raise Refused(f"missing {', '.join(need)}")
        if not re.fullmatch(r"[0-9]+", args.iteration) or int(args.iteration) < 1:
            raise Refused(f"--iteration must be a positive integer, got {args.iteration!r}")
        k = int(args.iteration)
        out_model, out_state, out_metrics = _outputs([args.out_model, args.out_state, args.metrics_out])
        if args.state_in.startswith("init:"):
            if k != 1:
                raise Refused(
                    f"an init: state ({args.state_in}) is the state of iteration 0: it is accepted for --iteration 1 only, got {k}"
                )
            state, _ = init_state(args.state_in, hc)
        else:
            state = load_state(args.state_in, hc)
        res = run_iteration(state, args.rollout, hc, k)
        _write_all({out_model: res.model_bytes, out_state: state_bytes(res.state), out_metrics: _dumps(res.metrics)})
    except Refused as e:
        print(f"train_ppo: refused: {e}", file=sys.stderr)
        return 2
    m = res.metrics
    print(
        f"train_ppo: iteration {k} written to {out_model}: {m['decisions']} decisions ({m['nonForcedDecisions']} non-forced), approx KL {m['approxKl']['mean']:.4g}, "
        f"clip fraction {m['clipFraction']:.3f}, entropy {m['entropy']:.4f}, explained variance {m['explainedVariance']:.3f}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
