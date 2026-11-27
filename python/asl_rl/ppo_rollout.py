"""The reader of a rollout directory written by `arena ppo-rollout` (R6, PPO-003 -> PPO-004).

Layout (`.superpowers/sdd/tasks/interfaces.md`, "Rollout directory"): flat little-endian arrays, one record per learner decision, ordered by episode and time:
`context.f32` D x FC, `cand_numeric.f32` C x FK, `cand_type.i32` C, `cand_offset.i32` D + 1, `chosen.i32`, `logp.f32`, `value.f32`, `reward.f32` D, `forced.u8`,
`episode.i32`, `done.u8` D, and `manifest.json`. FC and FK come from the MODEL's name lists, never from constants.

Everything is validated before a number is used: the manifest (`schema` 1, `featureSchema` 2, the name lists equal the model's, the counts), the sha256 of every
array file against the manifest, every file size, the offsets (0, non-decreasing, at least one candidate per decision, ending at C), the chosen index inside the
decision's candidates, the type indices inside the vocabulary, a forced decision has one candidate, the episode ordinals (non-decreasing, the decision count of
every ordinal equals the manifest's `episodes[].decisions`) and `done` exactly on the last decision of each episode.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

FILES: dict[str, str] = {
    "context.f32": "<f4",
    "cand_numeric.f32": "<f4",
    "cand_type.i32": "<i4",
    "cand_offset.i32": "<i4",
    "chosen.i32": "<i4",
    "logp.f32": "<f4",
    "value.f32": "<f4",
    "reward.f32": "<f4",
    "forced.u8": "u1",
    "episode.i32": "<i4",
    "done.u8": "u1",
}


class Refused(Exception):
    """An input or a run the trainer refuses; the command prints `train_ppo: refused: <message>` and exits with code 2, writing nothing."""


@dataclass(frozen=True)
class Rollout:
    context: np.ndarray  # [D, FC] float32
    cand_numeric: np.ndarray  # [C, FK] float32
    cand_type: np.ndarray  # [C] int64
    offset: np.ndarray  # [D + 1] int64
    chosen: np.ndarray  # [D] int64
    logp: np.ndarray  # [D] float32
    value: np.ndarray  # [D] float32
    reward: np.ndarray  # [D] float32
    forced: np.ndarray  # [D] bool
    episode: np.ndarray  # [D] int64
    done: np.ndarray  # [D] bool
    manifest: dict[str, Any]
    manifest_sha256: str

    @property
    def decisions(self) -> int:
        return int(self.chosen.shape[0])


def _int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def read_rollout(directory: str | Path, lists: dict[str, Any]) -> Rollout:
    """Reads and validates a rollout against the model's `featureSchema`, `actionTypes`, `contextFeatureNames`, `candidateFeatureNames`. Raises `Refused`."""
    d = Path(directory)
    try:
        manifest_bytes = (d / "manifest.json").read_bytes()
    except OSError as e:
        raise Refused(f"cannot read the rollout manifest {d / 'manifest.json'}: {e.strerror or e}") from e
    try:
        m = json.loads(manifest_bytes)
    except ValueError as e:
        raise Refused(f"the rollout manifest {d / 'manifest.json'} is not valid JSON ({e})") from e
    if not isinstance(m, dict):
        raise Refused("the rollout manifest must be a JSON object")
    if m.get("schema") != 1:
        raise Refused(f"the rollout manifest has schema {m.get('schema')!r}, expected 1")
    if m.get("featureSchema") != 2 or lists.get("featureSchema") != 2:
        raise Refused(
            f"the rollout has featureSchema {m.get('featureSchema')!r} and the model {lists.get('featureSchema')!r}: both must be 2"
        )
    for key, model_key in (("contextNames", "contextFeatureNames"), ("candidateNames", "candidateFeatureNames")):
        if m.get(key) != list(lists[model_key]):
            raise Refused(f"the rollout's {key} differ from the model's {model_key}")
    counts = m.get("counts")
    if not isinstance(counts, dict) or not all(
        _int(counts.get(k)) and counts[k] >= 0 for k in ("episodes", "decisions", "candidates", "wins")
    ):
        raise Refused("the rollout manifest has no valid counts {episodes, decisions, candidates, wins, ...}")
    files = m.get("files")
    if not isinstance(files, dict):
        raise Refused("the rollout manifest has no files {name: sha256}")
    n_dec, n_cand = counts["decisions"], counts["candidates"]
    fc, fk, n_types = len(lists["contextFeatureNames"]), len(lists["candidateFeatureNames"]), len(lists["actionTypes"])
    sizes = {
        "context.f32": n_dec * fc,
        "cand_numeric.f32": n_cand * fk,
        "cand_type.i32": n_cand,
        "cand_offset.i32": n_dec + 1,
    }
    arrays: dict[str, np.ndarray] = {}
    for name, dtype in FILES.items():
        try:
            raw = (d / name).read_bytes()
        except OSError as e:
            raise Refused(f"cannot read the rollout file {name}: {e.strerror or e}") from e
        if files.get(name) != hashlib.sha256(raw).hexdigest():
            raise Refused(f"the sha256 of the rollout file {name} differs from the manifest")
        a = np.frombuffer(raw, dtype=np.dtype(dtype)) if len(raw) % np.dtype(dtype).itemsize == 0 else None
        expected = sizes.get(name, n_dec)
        if a is None or a.size != expected:
            raise Refused(
                f"the rollout file {name} has {len(raw)} bytes, expected {expected} values of {dtype} ({expected * np.dtype(dtype).itemsize} bytes)"
            )
        arrays[name] = a
    off = arrays["cand_offset.i32"].astype(np.int64)
    n = np.diff(off)
    if off[0] != 0 or off[-1] != n_cand or (n < 1).any():
        raise Refused(
            "cand_offset is inconsistent: it must start at 0, give every decision at least one candidate and end at the candidate count"
        )
    chosen = arrays["chosen.i32"].astype(np.int64)
    if ((chosen < 0) | (chosen >= n)).any():
        raise Refused("chosen holds an index outside its decision's candidates")
    ctype = arrays["cand_type.i32"].astype(np.int64)
    if ((ctype < 0) | (ctype >= n_types)).any():
        raise Refused(f"cand_type holds an index outside the {n_types} action types")
    forced_u8, done_u8 = arrays["forced.u8"], arrays["done.u8"]
    if (forced_u8 > 1).any() or (done_u8 > 1).any():
        raise Refused("forced and done must hold 0 or 1")
    forced, done = forced_u8 == 1, done_u8 == 1
    if (n[forced] != 1).any():
        raise Refused("a forced decision has more than one candidate")
    if counts.get("forced") is not None and counts["forced"] != int(forced.sum()):
        raise Refused(f"the manifest counts {counts['forced']} forced decisions, the arrays {int(forced.sum())}")
    episode = arrays["episode.i32"].astype(np.int64)
    _check_episodes(m, episode, done, n_dec)
    return Rollout(
        context=arrays["context.f32"].reshape(n_dec, fc),
        cand_numeric=arrays["cand_numeric.f32"].reshape(n_cand, fk),
        cand_type=ctype,
        offset=off,
        chosen=chosen,
        logp=arrays["logp.f32"],
        value=arrays["value.f32"],
        reward=arrays["reward.f32"],
        forced=forced,
        episode=episode,
        done=done,
        manifest=m,
        manifest_sha256=hashlib.sha256(manifest_bytes).hexdigest(),
    )


def _check_episodes(m: dict[str, Any], episode: np.ndarray, done: np.ndarray, n_dec: int) -> None:
    eps = m.get("episodes")
    if not isinstance(eps, list) or len(eps) != m["counts"]["episodes"]:
        raise Refused("the manifest's episodes list does not have counts.episodes entries")
    if n_dec and ((np.diff(episode) < 0).any() or episode[0] < 0 or episode[-1] >= len(eps)):
        raise Refused("episode ordinals must be non-decreasing and inside the manifest's episodes")
    per = np.bincount(episode, minlength=len(eps)) if n_dec else np.zeros(len(eps), np.int64)
    for i, e in enumerate(eps):
        if not isinstance(e, dict) or e.get("ord") != i or e.get("decisions") != int(per[i]):
            raise Refused(f"episode {i}: the manifest's decisions differ from the arrays ({int(per[i])})")
    last = np.ones(n_dec, dtype=bool)
    if n_dec:
        last[:-1] = episode[1:] != episode[:-1]
    if not np.array_equal(last, done):
        raise Refused("done is not set exactly on the last decision of every episode")
