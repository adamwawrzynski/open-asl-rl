"""Reader of the imitation dataset (R5, IMD-004), the Python side of `packages/arena/src/imitation/dataset.ts`.

The dataset is `manifest.json` plus `shard-NNNN.bin` files of flat little-endian binary samples (the layout is the comment at the top of
`dataset.ts`; C = number of context features, K = number of candidate numeric features, n = candidate count, offsets from the start of a sample)::

    0                       n        uint32
    4                       context  float32 x C
    4 + 4C + i * (2 + 4K)   candidate i: typeIndex uint16, then numeric float32 x K at +2
    chosenAt = 4 + 4C + n * (2 + 4K): chosen uint32, meta uint32 (bit layout `META_LAYOUT`), split uint8 (0 train, 1 validation, 2 test)

The format is the TypeScript side's contract: this module only reads it. Float values are NOT aligned (the uint16 type index breaks 4-byte alignment), so
they are decoded from byte offsets (`np.frombuffer` on a slice, then copied to an aligned array), never through a typed view of the whole shard.

Public API (everything raises `DatasetError` naming the dataset directory and, when it is about a shard, the shard file):

- `load_manifest(dir)`: the manifest as a dict, checked (schema, featureSchema 1 or 2, layout, shard list, `counts.samples` against the shards). The feature name lists
  of the manifest give the sizes C and K: nothing here (nor in the trainer) knows the size of a schema's lists.
- `verify(dir)`: integrity only, nothing is decoded: every shard present, byte length, sha256, structure (sample boundaries, split byte, reserved meta bits,
  scenario index, `chosen < n`), shard sample counts, and every count of the manifest (`counts.samples/candidates/perSplit/perScenario/perSplitScenario`) against
  the data. Returns a summary dict. The action type index of a candidate is NOT range-checked here (that needs the candidate bytes): an out-of-vocabulary
  type index is refused when the sample is decoded (`iter_samples`, `load`), with the shard and sample named.
- `iter_samples(dir, splits)`: lazily yields `Sample` objects of the given splits in file order.
- `load(dir, splits)`: the same samples as one `Dataset` of numpy arrays, padded to the largest candidate count with a mask (see `Dataset`; this is the
  layout the trainer batches from).
- `checksums(dir)`: the cross-language checksums of `expected.json` (decodes ALL splits, including test; a verification tool, not for training).

`splits` is a required argument on purpose: the test split is decoded only when it is named (IMP-005 / IME rely on that). Shards mix the splits, so a shard
file is still read and hashed as a whole (the manifest has one sha256 per shard) and the split byte and metadata word of every sample are looked at to
find sample boundaries and to check the counts; the floats of a sample of a split that was not asked for are never decoded (`_decode_sample` is not called).
"""

from __future__ import annotations

import hashlib
import json
import struct
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

SPLIT_NAMES: tuple[str, ...] = ("train", "validation", "test")
DATASET_SCHEMA = 1
# the feature schemas a manifest may name (R5: 1, R5b: 2); the name lists, and so the input sizes, are the manifest's own
FEATURE_SCHEMAS = (1, 2)

# The metadata word and the sample layout this reader implements; a manifest that says otherwise is refused.
META_LAYOUT_FIELDS = {
    "scenario": {"shift": 0, "bits": 8},
    "seat": {"shift": 8, "bits": 1},
    "mirror": {"shift": 9, "bits": 1},
    "turn": {"shift": 16, "bits": 8},
}
SAMPLE_BYTES_FORMULA = "13 + 4 * contextFeatureNames.length + n * (2 + 4 * candidateFeatureNames.length)"
SPLIT_BYTES = {"train": 0, "validation": 1, "test": 2}
_RESERVED_META_MASK = 0xFC00 | 0xFF000000  # bits 10..15 and 24..31


class DatasetError(Exception):
    """A dataset that cannot be read: refused, never repaired."""


@dataclass(frozen=True)
class Sample:
    """One decision. `types` is [n] int64, `numeric` [n, K] float32 (candidates in the order of the legal list), `context` [C] float32."""

    context: np.ndarray
    types: np.ndarray
    numeric: np.ndarray
    chosen: int
    scenario_index: int
    scenario: str
    seat: bool  # True when the acting side is the scenario attacker
    mirror: bool
    turn: int
    split: str


@dataclass(frozen=True)
class Dataset:
    """Samples of the requested splits as numpy arrays, N samples padded to M = `max_candidates` candidates.

    - `context`  [N, C] float32
    - `types`    [N, M] int64, the action type index of every candidate (0 in the padding)
    - `numeric`  [N, M, K] float32, the candidate numeric features (0 in the padding)
    - `mask`     [N, M] bool, True for a real candidate (always a prefix: candidate i of a sample is column i); the padding must be masked out of the
                 softmax (logit -inf) and of anything else summed over candidates
    - `chosen`   [N] int64, index of the teacher's candidate (< the sample's candidate count)
    - `scenario` [N] int64 index into `manifest["scenarios"]`; `seat`, `mirror` [N] bool; `turn` [N] int64
    - `split`    [N] int64, index into `SPLIT_NAMES`
    Samples are in file order. A batch is a slice of rows; trim columns to `mask[rows].sum(1).max()` to save work.
    """

    manifest: dict[str, Any]
    context: np.ndarray
    types: np.ndarray
    numeric: np.ndarray
    mask: np.ndarray
    chosen: np.ndarray
    scenario: np.ndarray
    seat: np.ndarray
    mirror: np.ndarray
    turn: np.ndarray
    split: np.ndarray

    def __len__(self) -> int:
        return int(self.context.shape[0])

    @property
    def max_candidates(self) -> int:
        return int(self.mask.shape[1])


@dataclass(frozen=True)
class _Layout:
    c: int
    k: int
    n_types: int
    scenarios: tuple[str, ...]

    def size(self, n: int) -> int:
        return 13 + 4 * self.c + n * (2 + 4 * self.k)


# ------------------------------------------------------------------------------------------------------------------ manifest


def load_manifest(dir: str | Path) -> dict[str, Any]:
    """Reads `manifest.json` and refuses what this reader does not read (it does not look at the shards)."""
    path = Path(dir) / "manifest.json"
    if not path.is_file():
        raise DatasetError(f"{dir}: no manifest.json")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as e:
        raise DatasetError(f"{path}: not valid JSON ({e})") from e

    def bad(msg: str) -> DatasetError:
        return DatasetError(f"{path}: {msg}")

    if not isinstance(raw, dict):
        raise bad("not a JSON object")
    if raw.get("schema") != DATASET_SCHEMA or isinstance(raw.get("schema"), bool):
        raise bad(f"schema is {raw.get('schema')!r}, this reader reads schema {DATASET_SCHEMA}")
    fs = raw.get("featureSchema")
    if not isinstance(fs, int) or isinstance(fs, bool) or fs not in FEATURE_SCHEMAS:
        raise bad(f"featureSchema is {fs!r}, this reader reads featureSchema {' and '.join(map(str, FEATURE_SCHEMAS))}")
    for key in ("actionTypes", "contextFeatureNames", "candidateFeatureNames", "scenarios"):
        v = raw.get(key)
        if not isinstance(v, list) or not v or not all(isinstance(x, str) for x in v):
            raise bad(f"{key} is not a non-empty list of names")
    if len(raw["scenarios"]) > 256:
        raise bad("more than 256 scenarios do not fit the metadata word")
    if raw.get("metaLayout", {}).get("type") != "uint32le" or raw.get("metaLayout", {}).get("fields") != META_LAYOUT_FIELDS:
        raise bad("metaLayout differs from the layout this reader implements")
    layout = raw.get("sampleLayout", {})
    if layout.get("byteOrder") != "little-endian" or layout.get("sampleBytes") != SAMPLE_BYTES_FORMULA:
        raise bad("sampleLayout differs from the layout this reader implements")
    if raw.get("splitRule", {}).get("splitByte") != SPLIT_BYTES:
        raise bad("splitRule.splitByte differs from {train: 0, validation: 1, test: 2}")
    shards = raw.get("shards")
    if not isinstance(shards, list) or not shards:
        raise bad("shards is not a non-empty list")
    for i, s in enumerate(shards):
        if (
            not isinstance(s, dict)
            or not isinstance(s.get("file"), str)
            or "/" in s["file"]
            or "\\" in s["file"]
            or not s["file"].endswith(".bin")
        ):
            raise bad(f"shards[{i}].file is not a shard file name")
        for f in ("samples", "bytes"):
            if not isinstance(s.get(f), int) or isinstance(s.get(f), bool) or s[f] < 1:
                raise bad(f"shards[{i}].{f} is not a positive whole number")
        sha = s.get("sha256")
        if not isinstance(sha, str) or len(sha) != 64 or any(ch not in "0123456789abcdef" for ch in sha):
            raise bad(f"shards[{i}].sha256 is not a sha256")
    counts = raw.get("counts")
    if not isinstance(counts, dict):
        raise bad("counts is missing")
    total = sum(s["samples"] for s in shards)
    if counts.get("samples") != total:
        raise bad(f"counts.samples is {counts.get('samples')!r}, the shards hold {total}")
    return raw


def _layout_of(manifest: dict[str, Any]) -> _Layout:
    return _Layout(
        c=len(manifest["contextFeatureNames"]),
        k=len(manifest["candidateFeatureNames"]),
        n_types=len(manifest["actionTypes"]),
        scenarios=tuple(manifest["scenarios"]),
    )


# ------------------------------------------------------------------------------------------------------------------ shards


def _read_shard(dir: Path, info: dict[str, Any]) -> bytes:
    """Reads one shard and checks it is present, has the manifest's byte length and sha256 (the refusal names the shard)."""
    p = dir / info["file"]
    if not p.is_file():
        raise DatasetError(f"{dir}: shard {info['file']} is missing")
    b = p.read_bytes()
    if len(b) != info["bytes"]:
        raise DatasetError(f"{dir}: shard {info['file']} has {len(b)} bytes, the manifest says {info['bytes']} (truncated or changed)")
    h = hashlib.sha256(b).hexdigest()
    if h != info["sha256"]:
        raise DatasetError(f"{dir}: shard {info['file']} sha256 mismatch (manifest {info['sha256']}, file {h})")
    return b


@dataclass(frozen=True)
class _Entry:
    pos: int
    size: int
    n: int
    split: int
    scenario: int


def _scan_shard(buf: bytes, info: dict[str, Any], lay: _Layout) -> list[_Entry]:
    """Finds the samples of a shard from their lengths, reading only n, chosen, the metadata word and the split byte (no float is decoded)."""

    def bad(k: int, msg: str) -> DatasetError:
        return DatasetError(f"shard {info['file']}: sample {k}: {msg}")

    out: list[_Entry] = []
    pos = 0
    while pos < len(buf):
        k = len(out)
        if pos + 4 > len(buf):
            raise bad(k, "cut off before its candidate count")
        (n,) = struct.unpack_from("<I", buf, pos)
        size = lay.size(n)
        if n < 1 or pos + size > len(buf):
            raise bad(k, f"candidate count {n} does not fit the shard")
        chosen, word, split = struct.unpack_from("<IIB", buf, pos + size - 9)
        if split >= len(SPLIT_NAMES):
            raise bad(k, f"split byte {split} is not 0, 1 or 2")
        if chosen >= n:
            raise bad(k, f"chosen {chosen} is not an index of the {n} candidates")
        if word & _RESERVED_META_MASK:
            raise bad(k, "reserved bits of the metadata word are set")
        scenario = word & 0xFF
        if scenario >= len(lay.scenarios):
            raise bad(k, f"scenario index {scenario} is not one of the {len(lay.scenarios)} scenarios")
        out.append(_Entry(pos, size, n, split, scenario))
        pos += size
    if len(out) != info["samples"]:
        raise DatasetError(f"shard {info['file']}: holds {len(out)} samples, the manifest says {info['samples']}")
    return out


def _check_counts(manifest: dict[str, Any], entries: Sequence[_Entry]) -> None:
    """Compares every count of the manifest with the data."""
    scen = manifest["scenarios"]
    zero = lambda: {"samples": 0, "candidates": 0}
    got: dict[str, Any] = {
        "samples": 0,
        "candidates": 0,
        "perSplit": {s: zero() for s in SPLIT_NAMES},
        "perScenario": {s: zero() for s in scen},
        "perSplitScenario": {sp: {s: zero() for s in scen} for sp in SPLIT_NAMES},
    }
    for e in entries:
        got["samples"] += 1
        got["candidates"] += e.n
        for c in (
            got["perSplit"][SPLIT_NAMES[e.split]],
            got["perScenario"][scen[e.scenario]],
            got["perSplitScenario"][SPLIT_NAMES[e.split]][scen[e.scenario]],
        ):
            c["samples"] += 1
            c["candidates"] += e.n

    def compare(path: str, want: Any, have: Any) -> None:
        if isinstance(have, dict):
            if not isinstance(want, dict) or set(want) != set(have):
                raise DatasetError(f"manifest {path}: keys {sorted(want) if isinstance(want, dict) else want!r} differ from {sorted(have)}")
            for k in have:
                compare(f"{path}.{k}", want[k], have[k])
        elif want != have or isinstance(want, bool):
            raise DatasetError(f"manifest {path} is {want!r}, the data holds {have}")

    counts = manifest["counts"]
    for key in ("samples", "candidates", "perSplit", "perScenario", "perSplitScenario"):
        compare(f"counts.{key}", counts.get(key), got[key])


def _open(dir: str | Path) -> tuple[dict[str, Any], _Layout, list[list[_Entry]]]:
    """Manifest, then EVERY shard verified (bytes, sha256, structure, counts) before anything is decoded."""
    d = Path(dir)
    manifest = load_manifest(d)
    lay = _layout_of(manifest)
    index = [_scan_shard(_read_shard(d, info), info, lay) for info in manifest["shards"]]
    _check_counts(manifest, [e for shard in index for e in shard])
    return manifest, lay, index


def verify(dir: str | Path) -> dict[str, Any]:
    """Integrity of the whole dataset without decoding a float (see the module doc); returns the totals and the shards (file, samples, bytes, sha256)."""
    manifest, _, _ = _open(dir)
    counts = manifest["counts"]
    return {
        "samples": counts["samples"],
        "candidates": counts["candidates"],
        "perSplit": {s: counts["perSplit"][s]["samples"] for s in SPLIT_NAMES},
        "shards": [{k: s[k] for k in ("file", "samples", "bytes", "sha256")} for s in manifest["shards"]],
    }


# ------------------------------------------------------------------------------------------------------------------ decoding


def _decode_sample(buf: bytes, e: _Entry, lay: _Layout, shard: str, index: int) -> Sample:
    """Decodes one sample from byte offsets: a slice of the shard is wrapped with `np.frombuffer` and copied to an aligned array."""
    context = np.frombuffer(buf[e.pos + 4 : e.pos + 4 + 4 * lay.c], dtype="<f4").astype(np.float32)
    start = e.pos + 4 + 4 * lay.c
    record = np.dtype([("type", "<u2"), ("numeric", "<f4", (lay.k,))])  # packed: 2 + 4K bytes, not aligned
    cands = np.frombuffer(buf[start : start + e.n * record.itemsize], dtype=record)
    types = cands["type"].astype(np.int64)
    if int(types.max()) >= lay.n_types:
        raise DatasetError(f"shard {shard}: sample {index}: type index {int(types.max())} is not one of the {lay.n_types} action types")
    numeric = cands["numeric"].astype(np.float32)
    chosen, word, split = struct.unpack_from("<IIB", buf, e.pos + e.size - 9)
    return Sample(
        context=context,
        types=types,
        numeric=numeric,
        chosen=chosen,
        scenario_index=word & 0xFF,
        scenario=lay.scenarios[word & 0xFF],
        seat=bool((word >> 8) & 1),
        mirror=bool((word >> 9) & 1),
        turn=(word >> 16) & 0xFF,
        split=SPLIT_NAMES[split],
    )


def _wanted(splits: Sequence[str]) -> set[int]:
    if isinstance(splits, str):
        raise DatasetError(f"splits must be a list of split names, not the string {splits!r}")
    if len(splits) == 0:
        raise DatasetError("no splits asked for")
    for s in splits:
        if s not in SPLIT_NAMES:
            raise DatasetError(f"unknown split {s!r}, expected {', '.join(SPLIT_NAMES)}")
    return {SPLIT_NAMES.index(s) for s in splits}


def _samples(dir: Path, manifest: dict[str, Any], lay: _Layout, index: list[list[_Entry]], wanted: set[int]) -> Iterator[Sample]:
    for info, entries in zip(manifest["shards"], index, strict=True):
        buf = _read_shard(dir, info)  # read and hashed again: the file may have changed since it was verified
        for i, e in enumerate(entries):
            if e.split in wanted:
                yield _decode_sample(buf, e, lay, info["file"], i)


def iter_samples(dir: str | Path, splits: Sequence[str]) -> Iterator[Sample]:
    """Lazily decodes the samples of `splits` in file order. The dataset is verified in full when this is called, before the first sample."""
    wanted = _wanted(splits)
    manifest, lay, index = _open(dir)
    return _samples(Path(dir), manifest, lay, index, wanted)


def load(dir: str | Path, splits: Sequence[str]) -> Dataset:
    """All samples of `splits` as one padded `Dataset` (see its doc for the layout). Verified in full first; other splits are not decoded."""
    wanted = _wanted(splits)
    manifest, lay, index = _open(dir)
    chosen_entries = [e for shard in index for e in shard if e.split in wanted]
    n_samples = len(chosen_entries)
    m = max((e.n for e in chosen_entries), default=0)
    context = np.zeros((n_samples, lay.c), np.float32)
    types = np.zeros((n_samples, m), np.int64)
    numeric = np.zeros((n_samples, m, lay.k), np.float32)
    mask = np.zeros((n_samples, m), np.bool_)
    chosen = np.zeros(n_samples, np.int64)
    scenario = np.zeros(n_samples, np.int64)
    seat = np.zeros(n_samples, np.bool_)
    mirror = np.zeros(n_samples, np.bool_)
    turn = np.zeros(n_samples, np.int64)
    split = np.zeros(n_samples, np.int64)
    for r, s in enumerate(_samples(Path(dir), manifest, lay, index, wanted)):
        n = s.types.shape[0]
        context[r] = s.context
        types[r, :n] = s.types
        numeric[r, :n] = s.numeric
        mask[r, :n] = True
        chosen[r] = s.chosen
        scenario[r] = s.scenario_index
        seat[r] = s.seat
        mirror[r] = s.mirror
        turn[r] = s.turn
        split[r] = SPLIT_NAMES.index(s.split)
    return Dataset(manifest, context, types, numeric, mask, chosen, scenario, seat, mirror, turn, split)


# ------------------------------------------------------------------------------------------------------------------ checksums


def _to_precision_17(x: float) -> str:
    """JavaScript's `x.toPrecision(17)` (17 significant digits, exponent form outside 1e-7 < |x| < 1e17).

    Identical for zero, negatives, exponent forms and integers. The one known difference: on an exact decimal tie (the 18th digit is exactly 5 in the binary
    expansion, only possible for magnitudes about 1e12..1e15) Python rounds half to even and JavaScript rounds half up. The checksum is an integrity aid for the
    cross-language check, not a gate (nothing refuses a dataset on it), so the case is accepted, not handled.
    """
    if x == 0:
        return "0." + "0" * 16
    mantissa, exp = f"{x:.16e}".split("e")
    e = int(exp)
    if e < -6 or e >= 17:
        return f"{mantissa}e{e:+d}"
    return f"{x:.{16 - e}f}"


def checksums(dir: str | Path) -> dict[str, Any]:
    """The cross-language checksums of `expected.json` (`datasetChecksums` of dataset.ts), over ALL splits in file order.

    `valueChecksum` is one float64 accumulator added to strictly one value at a time, left to right: per sample the C context values, then per candidate its
    K numeric values; the integer sum of every candidate's type index is added at the end. `np.cumsum` is a sequential left-to-right float64 sum (unlike
    `np.sum`, which is pairwise) and float32 -> float64 is exact, so the result is bit-identical to TypeScript and is compared for EXACT equality; the 17
    significant digits of the printed string round-trip a double. `chosenChecksum` is the sum of `(sampleIndex + 1) * chosen`.
    """
    acc = np.float64(0.0)
    type_sum = 0
    chosen_checksum = 0
    samples = 0
    candidates = 0
    per_split = {s: 0 for s in SPLIT_NAMES}
    for s in iter_samples(dir, SPLIT_NAMES):
        values = np.concatenate(
            ([acc], s.context.astype(np.float64), s.numeric.astype(np.float64).ravel())
        )  # context first, then candidate by candidate
        acc = np.cumsum(values)[-1]
        type_sum += int(s.types.sum())
        chosen_checksum += (samples + 1) * s.chosen
        candidates += int(s.types.shape[0])
        per_split[s.split] += 1
        samples += 1
    return {
        "samples": samples,
        "candidates": candidates,
        "perSplit": per_split,
        "valueChecksum": _to_precision_17(float(acc + np.float64(type_sum))),
        "chosenChecksum": chosen_checksum,
    }
