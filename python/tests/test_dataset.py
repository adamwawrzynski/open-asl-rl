"""The Python reader of the imitation dataset (task 3.5, IMD-004) against the TypeScript-written fixture dataset."""

import hashlib
import json
import shutil
import struct
from collections import Counter
from pathlib import Path

import numpy as np
import pytest

from asl_rl import dataset
from asl_rl.dataset import SPLIT_NAMES, DatasetError

REPO = Path(__file__).resolve().parents[2]
FIXTURE = REPO / "packages" / "arena" / "test" / "fixtures" / "imitation-fixture"
EXPECTED = json.loads((FIXTURE / "expected.json").read_text())
MANIFEST = json.loads((FIXTURE / "manifest.json").read_text())


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    """A writable copy of the fixture dataset."""
    out = tmp_path / "ds"
    shutil.copytree(FIXTURE, out)
    return out


def write_manifest(d: Path, manifest: dict) -> None:
    (d / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


def edited_manifest(d: Path, edit) -> None:
    m = json.loads((d / "manifest.json").read_text())
    edit(m)
    write_manifest(d, m)


# ---------------------------------------------------------------------------------------------------- same numbers as TypeScript


def test_IMD004_python_reader_reproduces_expected_json_counts_and_checksums():
    got = dataset.checksums(FIXTURE)
    assert set(got) == set(EXPECTED)
    assert got["samples"] == EXPECTED["samples"] == 60
    assert got["candidates"] == EXPECTED["candidates"] == 775
    assert got["perSplit"] == EXPECTED["perSplit"]
    assert got["chosenChecksum"] == EXPECTED["chosenChecksum"]


def test_IMD004_value_checksum_is_exactly_the_typescript_float64_sum():
    got = dataset.checksums(FIXTURE)
    # the same sequential float64 sum in the same order: equal to the last bit, so no tolerance is needed (the string has 17 digits, which round-trips a double)
    assert got["valueChecksum"] == EXPECTED["valueChecksum"]
    assert float(got["valueChecksum"]) == float(EXPECTED["valueChecksum"])


def test_IMD004_counts_total_per_split_and_per_scenario_match_the_manifest():
    ds = dataset.load(FIXTURE, SPLIT_NAMES)
    counts = MANIFEST["counts"]
    assert len(ds) == counts["samples"] == 60
    assert int(ds.mask.sum()) == counts["candidates"]
    for i, name in enumerate(SPLIT_NAMES):
        sel = ds.split == i
        assert int(sel.sum()) == counts["perSplit"][name]["samples"]
        assert int(ds.mask[sel].sum()) == counts["perSplit"][name]["candidates"]
    by_scenario = Counter(MANIFEST["scenarios"][i] for i in ds.scenario)
    assert {k: v for k, v in by_scenario.items()} == {k: c["samples"] for k, c in counts["perScenario"].items() if c["samples"]}
    for i, name in enumerate(SPLIT_NAMES):
        got = Counter(MANIFEST["scenarios"][s] for s in ds.scenario[ds.split == i])
        want = {k: c["samples"] for k, c in counts["perSplitScenario"][name].items() if c["samples"]}
        assert dict(got) == want


def test_IMD004_verify_checks_the_manifest_shard_sha256_values():
    for s in MANIFEST["shards"]:
        assert hashlib.sha256((FIXTURE / s["file"]).read_bytes()).hexdigest() == s["sha256"]
    summary = dataset.verify(FIXTURE)
    assert [s["file"] for s in summary["shards"]] == [s["file"] for s in MANIFEST["shards"]]
    assert [s["sha256"] for s in summary["shards"]] == [s["sha256"] for s in MANIFEST["shards"]]
    assert summary["samples"] == 60


def test_IMD004_decoded_arrays_have_the_documented_layout_and_padding():
    ds = dataset.load(FIXTURE, SPLIT_NAMES)
    c, k = len(MANIFEST["contextFeatureNames"]), len(MANIFEST["candidateFeatureNames"])
    n = ds.mask.sum(axis=1)
    assert n.min() == 2 and n.max() == 40 == ds.max_candidates
    assert ds.context.shape == (60, c) and ds.context.dtype == np.float32
    assert ds.types.shape == (60, 40) and ds.types.dtype == np.int64
    assert ds.numeric.shape == (60, 40, k) and ds.numeric.dtype == np.float32
    assert ds.mask.dtype == np.bool_ and ds.chosen.dtype == np.int64
    assert (ds.chosen < n).all() and (ds.chosen >= 0).all()
    # padding is zero and the mask is a prefix of ones (the candidate order of the sample is kept)
    for i in range(len(ds)):
        assert ds.mask[i, : n[i]].all() and not ds.mask[i, n[i] :].any()
        assert not ds.types[i, n[i] :].any() and not ds.numeric[i, n[i] :].any()


def test_IMD004_first_sample_equals_an_independent_struct_decode_of_the_shard_bytes():
    c, k = len(MANIFEST["contextFeatureNames"]), len(MANIFEST["candidateFeatureNames"])
    raw = (FIXTURE / "shard-0000.bin").read_bytes()
    (n,) = struct.unpack_from("<I", raw, 0)
    ctx = struct.unpack_from(f"<{c}f", raw, 4)
    pos = 4 + 4 * c
    types, numeric = [], []
    for _ in range(n):
        types.append(struct.unpack_from("<H", raw, pos)[0])
        numeric.append(struct.unpack_from(f"<{k}f", raw, pos + 2))
        pos += 2 + 4 * k
    chosen, meta, split = struct.unpack_from("<IIB", raw, pos)
    first = next(dataset.iter_samples(FIXTURE, SPLIT_NAMES))
    assert first.context.tolist() == list(ctx)
    assert first.types.tolist() == types
    assert first.numeric.tolist() == [list(r) for r in numeric]
    assert first.chosen == chosen
    assert first.scenario_index == meta & 0xFF and first.scenario == MANIFEST["scenarios"][meta & 0xFF]
    assert first.seat == bool((meta >> 8) & 1) and first.mirror == bool((meta >> 9) & 1) and first.turn == (meta >> 16) & 0xFF
    assert first.split == SPLIT_NAMES[split]
    assert first.numeric.shape == (n, k)


# ---------------------------------------------------------------------------------------------------- the test split stays unread


def test_IMD004_an_omitted_test_split_is_not_decoded_and_not_returned(monkeypatch):
    decoded = []
    real = dataset._decode_sample

    def spy(*args, **kwargs):
        sample = real(*args, **kwargs)
        decoded.append(sample.split)
        return sample

    monkeypatch.setattr(dataset, "_decode_sample", spy)
    ds = dataset.load(FIXTURE, ("train", "validation"))
    assert Counter(decoded) == {"train": 30, "validation": 15}
    assert len(ds) == 45 and set(ds.split.tolist()) == {0, 1}
    decoded.clear()
    assert [s.split for s in dataset.iter_samples(FIXTURE, ("train",))] == ["train"] * 30
    assert Counter(decoded) == {"train": 30}


def test_IMD004_the_test_split_is_returned_only_when_asked_for():
    ds = dataset.load(FIXTURE, ("test",))
    assert len(ds) == 15 and set(ds.split.tolist()) == {2}


def test_IMD004_splits_are_required_and_must_be_known(copy):
    with pytest.raises(TypeError):
        dataset.load(FIXTURE)  # type: ignore[call-arg]
    with pytest.raises(DatasetError, match="unknown split"):
        dataset.load(FIXTURE, ("train", "dev"))
    with pytest.raises(DatasetError, match="no splits"):
        dataset.load(FIXTURE, ())


# ---------------------------------------------------------------------------------------------------- refusals


def test_IMD004_a_flipped_byte_in_a_shard_is_refused_naming_the_shard(copy):
    p = copy / "shard-0001.bin"
    b = bytearray(p.read_bytes())
    b[100] ^= 0x01
    p.write_bytes(bytes(b))
    for call in (
        lambda: dataset.verify(copy),
        lambda: dataset.load(copy, ("train",)),
        lambda: list(dataset.iter_samples(copy, ("train",))),
    ):
        with pytest.raises(DatasetError, match=r"shard-0001\.bin.*sha256"):
            call()


def test_IMD004_a_truncated_shard_is_refused_naming_the_shard(copy):
    p = copy / "shard-0002.bin"
    p.write_bytes(p.read_bytes()[:-5])
    with pytest.raises(DatasetError, match=r"shard-0002\.bin.*(truncated|bytes)"):
        dataset.verify(copy)
    with pytest.raises(DatasetError, match=r"shard-0002\.bin"):
        dataset.load(copy, ("train", "validation"))


def test_IMD004_a_missing_shard_is_refused_naming_the_shard(copy):
    (copy / "shard-0001.bin").unlink()
    with pytest.raises(DatasetError, match=r"shard-0001\.bin.*missing"):
        dataset.verify(copy)


def test_IMD004_a_shard_cut_inside_a_sample_is_refused_even_when_the_manifest_agrees(copy):
    p = copy / "shard-0002.bin"
    b = p.read_bytes()[:-5]
    p.write_bytes(b)

    def fix(m):
        m["shards"][2]["bytes"] = len(b)
        m["shards"][2]["sha256"] = hashlib.sha256(b).hexdigest()

    edited_manifest(copy, fix)
    with pytest.raises(DatasetError, match=r"shard-0002\.bin: sample \d+"):
        dataset.verify(copy)


def test_IMD004_a_shard_sample_count_different_from_the_manifest_is_refused(copy):
    edited_manifest(copy, lambda m: m["shards"][0].__setitem__("samples", 24))
    # the totals no longer agree either way: the shard list sums to 59 but counts.samples says 60
    with pytest.raises(DatasetError, match="counts.samples"):
        dataset.load_manifest(copy)
    edited_manifest(copy, lambda m: (m["shards"][0].__setitem__("samples", 24), m["shards"][1].__setitem__("samples", 26)))
    with pytest.raises(DatasetError, match=r"shard-0000\.bin.*(holds|samples)"):
        dataset.verify(copy)


def test_IMD004_a_manifest_total_that_differs_from_the_shards_is_refused(copy):
    edited_manifest(copy, lambda m: m["counts"].__setitem__("samples", 61))
    with pytest.raises(DatasetError, match="counts.samples"):
        dataset.load_manifest(copy)
    with pytest.raises(DatasetError, match="counts.samples"):
        dataset.load(copy, ("train",))


def test_IMD004_a_manifest_per_split_or_per_scenario_count_that_differs_from_the_data_is_refused(copy):
    edited_manifest(copy, lambda m: m["counts"]["perSplit"]["train"].__setitem__("samples", 31))
    with pytest.raises(DatasetError, match=r"perSplit.*train"):
        dataset.verify(copy)
    with pytest.raises(DatasetError, match=r"perSplit.*train"):
        dataset.load(copy, ("validation",))


def test_IMD004_a_manifest_candidate_count_that_differs_from_the_data_is_refused(copy):
    edited_manifest(copy, lambda m: m["counts"]["perScenario"]["sk-s7"].__setitem__("candidates", 1))
    with pytest.raises(DatasetError, match=r"perScenario.*sk-s7"):
        dataset.verify(copy)


@pytest.mark.parametrize("key,value", [("schema", 2), ("featureSchema", 2), ("schema", None), ("featureSchema", "1")])
def test_IMD004_a_wrong_sample_schema_or_feature_schema_version_is_refused(copy, key, value):
    edited_manifest(copy, lambda m: m.__setitem__(key, value))
    with pytest.raises(DatasetError, match=key):
        dataset.load_manifest(copy)
    with pytest.raises(DatasetError, match=key):
        dataset.load(copy, ("train",))


def test_IMD004_a_changed_layout_or_missing_manifest_is_refused(copy):
    edited_manifest(copy, lambda m: m["metaLayout"]["fields"]["turn"].__setitem__("shift", 8))
    with pytest.raises(DatasetError, match="metaLayout"):
        dataset.load_manifest(copy)
    (copy / "manifest.json").unlink()
    with pytest.raises(DatasetError, match="no manifest.json"):
        dataset.load_manifest(copy)
    (copy / "manifest.json").write_text("{not json")
    with pytest.raises(DatasetError, match="not valid JSON"):
        dataset.load_manifest(copy)


def test_IMD004_reserved_meta_bits_and_a_bad_split_byte_are_refused(copy):
    c, k = len(MANIFEST["contextFeatureNames"]), len(MANIFEST["candidateFeatureNames"])
    p = copy / "shard-0000.bin"
    b = bytearray(p.read_bytes())
    (n,) = struct.unpack_from("<I", b, 0)
    meta_at = 4 + 4 * c + n * (2 + 4 * k) + 4
    b[meta_at + 3] = 0x01  # a reserved bit of the metadata word (bits 24..31)
    p.write_bytes(bytes(b))

    def fix(m):
        m["shards"][0]["sha256"] = hashlib.sha256(bytes(b)).hexdigest()

    edited_manifest(copy, fix)
    with pytest.raises(DatasetError, match=r"shard-0000\.bin: sample 0.*reserved"):
        dataset.verify(copy)
    b[meta_at + 3] = 0
    b[meta_at + 4] = 7  # the split byte
    p.write_bytes(bytes(b))
    edited_manifest(copy, fix)
    with pytest.raises(DatasetError, match=r"shard-0000\.bin: sample 0.*split byte"):
        dataset.verify(copy)
