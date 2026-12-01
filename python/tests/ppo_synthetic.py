"""Tiny synthetic inputs of the PPO trainer (R6, PPO-004): a student `model.json` and rollout directories in the layout of `.superpowers/sdd/tasks/interfaces.md`.

The rollout writer is independent of the trainer's reader: it writes the documented files with numpy (little-endian dtypes), the manifest with the sha256 of every
file, and it takes `logp` / `value` from a given policy-value network on the stored (float32) features, as the TypeScript rollout does.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
import torch

from asl_rl import train_bc
from asl_rl.model import CandidateScorer, Config

C, K, T = 6, 4, 5
BASE = {"contextHidden": [8], "candidateHidden": [8], "embeddingDim": 3, "headHidden": [8], "seed": 0}
PROVENANCE = {
    "datasetHash": "d" * 64,
    "seedPrefix": "r5btrn",
    "games": 1,
    "samples": 1,
    "configHash": "c" * 64,
    "libraries": {},
    "trainerCommit": "t" * 40,
    "engineCommit": "e" * 40,
}
FILES = (
    "context.f32",
    "cand_numeric.f32",
    "cand_type.i32",
    "cand_offset.i32",
    "chosen.i32",
    "logp.f32",
    "value.f32",
    "reward.f32",
    "forced.u8",
    "episode.i32",
    "done.u8",
)


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def names(c: int = C, k: int = K, t: int = T) -> dict[str, Any]:
    return {
        "featureSchema": 2,
        "actionTypes": [f"t{i}" for i in range(t)],
        "contextFeatureNames": [f"c{i}" for i in range(c)],
        "candidateFeatureNames": [f"k{i}" for i in range(k)],
    }


def write_student(path: Path, seed: int = 1, lists: dict[str, Any] | None = None, norm_seed: int = 3) -> CandidateScorer:
    """A schema 2 student model WITHOUT a value head (the R5b format), written to `path`; returns the network."""
    lists = lists or names()
    c, k, t = len(lists["contextFeatureNames"]), len(lists["candidateFeatureNames"]), len(lists["actionTypes"])
    torch.manual_seed(seed)
    m = CandidateScorer(Config.from_dict(BASE), c, k, t)
    g = torch.Generator().manual_seed(norm_seed)
    m.set_normalization(
        torch.randn(c, generator=g), torch.rand(c, generator=g) + 0.5, torch.randn(k, generator=g), torch.rand(k, generator=g) + 0.5
    )
    path.write_text(json.dumps(train_bc.export_model(m, lists, PROVENANCE), allow_nan=False) + "\n")
    return m


def write_rollout(
    out: Path,
    net: CandidateScorer,
    model_bytes: bytes,
    lists: dict[str, Any],
    episodes: list[list[int]],
    seed: int = 0,
    gamma: float = 0.9,
    rewards: list[float] | None = None,
    results: list[str] | None = None,
    chosen_override: list[int] | None = None,
) -> dict[str, Any]:
    """A rollout directory: `episodes[e]` lists the candidate counts of the decisions of episode e (a count of 1 is a forced decision). Returns the manifest."""
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)
    fc, fk, nt = len(lists["contextFeatureNames"]), len(lists["candidateFeatureNames"]), len(lists["actionTypes"])
    counts = [n for ep in episodes for n in ep]
    d, c = len(counts), sum(counts)
    context = rng.normal(size=(d, fc)).astype("<f4")
    numeric = rng.normal(size=(c, fk)).astype("<f4")
    ctype = rng.integers(0, nt, size=c).astype("<i4")
    offset = np.concatenate([[0], np.cumsum(counts)]).astype("<i4")
    chosen = np.zeros(d, "<i4")
    logp = np.zeros(d, "<f4")
    value = np.zeros(d, "<f4")
    forced = np.array([n == 1 for n in counts], "u1")
    episode = np.array([e for e, ep in enumerate(episodes) for _ in ep], "<i4")
    done = np.zeros(d, "u1")
    i = 0
    for ep in episodes:
        i += len(ep)
        if ep:
            done[i - 1] = 1
    net.eval()
    with torch.no_grad():
        for i, n in enumerate(counts):
            lo = offset[i]
            logits, v = net.forward_policy_value(
                torch.from_numpy(context[i : i + 1].astype(np.float32)),
                torch.from_numpy(ctype[lo : lo + n].astype(np.int64))[None],
                torch.from_numpy(numeric[lo : lo + n].astype(np.float32))[None],
                torch.ones(1, n, dtype=torch.bool),
            )
            value[i] = float(v[0])
            if n > 1:
                lp = torch.log_softmax(logits[0], dim=-1)
                p = np.exp(lp.double().numpy())
                chosen[i] = int(rng.choice(n, p=p / p.sum())) if chosen_override is None else chosen_override[i]
                logp[i] = float(lp[chosen[i]])
    reward = np.array(rewards if rewards is not None else rng.normal(scale=0.3, size=d), "<f4")
    results = results or ["win" if e % 2 == 0 else "loss" for e in range(len(episodes))]
    arrays = {
        "context.f32": context,
        "cand_numeric.f32": numeric,
        "cand_type.i32": ctype,
        "cand_offset.i32": offset,
        "chosen.i32": chosen,
        "logp.f32": logp,
        "value.f32": value,
        "reward.f32": reward,
        "forced.u8": forced,
        "episode.i32": episode,
        "done.u8": done,
    }
    files = {}
    for name in FILES:
        b = arrays[name].tobytes()
        (out / name).write_bytes(b)
        files[name] = sha256(b)
    seeds = [f"r6trn-t-1-{e}" for e in range(len(episodes))]
    manifest = {
        "schema": 1,
        "featureSchema": 2,
        "modelSha256": sha256(model_bytes),
        "scenarioId": "sk-s7",
        "side": "am",
        "opponent": "pass",
        "opponentFingerprint": "f" * 16,
        "seeds": seeds,
        "mirror": False,
        "gamma": gamma,
        "engineCommit": "e" * 40,
        "maxSteps": 6000,
        "counts": {
            "episodes": len(episodes),
            "decisions": d,
            "forced": int(forced.sum()),
            "candidates": c,
            "wins": results.count("win"),
            "losses": results.count("loss"),
            "draws": results.count("draw"),
            "capped": results.count("capped"),
            "emptyEpisodes": sum(1 for ep in episodes if not ep),
        },
        "files": files,
        "contextNames": list(lists["contextFeatureNames"]),
        "candidateNames": list(lists["candidateFeatureNames"]),
        "episodes": [
            {"ord": e, "seed": seeds[e], "mirror": False, "result": results[e], "decisions": len(ep), "capped": results[e] == "capped"}
            for e, ep in enumerate(episodes)
        ],
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest


def rewrite(out: Path, name: str, array: np.ndarray) -> None:
    """Replaces one array file and updates its sha256 in the manifest (so only the content is wrong, not the checksum)."""
    b = array.tobytes()
    (out / name).write_bytes(b)
    m = json.loads((out / "manifest.json").read_text())
    m["files"][name] = sha256(b)
    (out / "manifest.json").write_text(json.dumps(m, indent=2) + "\n")
