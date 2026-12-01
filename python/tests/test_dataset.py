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


@pytest.mark.parametrize("key,value", [("schema", 2), ("featureSchema", 3), ("schema", None), ("featureSchema", "1")])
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


# ---------------------------------------------------------------------------------------------------- every sample, not only the first


def independent_decode(shard: bytes, c: int, k: int) -> list[dict]:
    """The sample layout of dataset.ts decoded with plain struct reads, the oracle for the reader (no code shared with it)."""
    out, pos = [], 0
    while pos < len(shard):
        (n,) = struct.unpack_from("<I", shard, pos)
        ctx = struct.unpack_from(f"<{c}f", shard, pos + 4)
        p = pos + 4 + 4 * c
        types, numeric = [], []
        for _ in range(n):
            types.append(struct.unpack_from("<H", shard, p)[0])
            numeric.append(list(struct.unpack_from(f"<{k}f", shard, p + 2)))
            p += 2 + 4 * k
        chosen, meta, split = struct.unpack_from("<IIB", shard, p)
        out.append(
            {
                "context": list(ctx),
                "types": types,
                "numeric": numeric,
                "chosen": chosen,
                "scenario": meta & 0xFF,
                "seat": (meta >> 8) & 1,
                "mirror": (meta >> 9) & 1,
                "turn": (meta >> 16) & 0xFF,
                "split": split,
            }
        )
        pos = p + 9
    return out


def assert_dataset_equals_oracle(ds_dir: Path, shard_files: list[str], manifest: dict) -> list[dict]:
    c, k = len(manifest["contextFeatureNames"]), len(manifest["candidateFeatureNames"])
    want = [s for f in shard_files for s in independent_decode((ds_dir / f).read_bytes(), c, k)]
    ds = dataset.load(ds_dir, SPLIT_NAMES)
    samples = list(dataset.iter_samples(ds_dir, SPLIT_NAMES))
    assert len(ds) == len(samples) == len(want)
    assert ds.scenario.tolist() == [w["scenario"] for w in want]
    assert ds.seat.astype(int).tolist() == [w["seat"] for w in want]
    assert ds.mirror.astype(int).tolist() == [w["mirror"] for w in want]
    assert ds.turn.tolist() == [w["turn"] for w in want]
    assert ds.split.tolist() == [w["split"] for w in want]
    assert ds.chosen.tolist() == [w["chosen"] for w in want]
    for i, (s, w) in enumerate(zip(samples, want, strict=True)):
        assert s.scenario_index == w["scenario"] and s.scenario == manifest["scenarios"][w["scenario"]]
        assert (s.seat, s.mirror, s.turn) == (bool(w["seat"]), bool(w["mirror"]), w["turn"])
        assert s.split == SPLIT_NAMES[w["split"]] and s.chosen == w["chosen"]
        assert s.context.tolist() == w["context"] and s.types.tolist() == w["types"] and s.numeric.tolist() == w["numeric"]
        n = len(w["types"])
        assert (
            ds.context[i].tolist() == w["context"] and ds.types[i, :n].tolist() == w["types"] and ds.numeric[i, :n].tolist() == w["numeric"]
        )
    return want


def test_IMD004_every_fixture_sample_equals_an_independent_decode_including_meta_fields():
    want = assert_dataset_equals_oracle(FIXTURE, [s["file"] for s in MANIFEST["shards"]], MANIFEST)
    # the fixture varies in the fields under test (a constant field would pin nothing)
    assert len({w["turn"] for w in want}) > 1 and len({w["seat"] for w in want}) == 2 and len({w["scenario"] for w in want}) == 3


def craft(d: Path, samples: list[dict], c: int = 47, k: int = 11, n_types: int | None = None, n_scenarios: int = 14) -> dict:
    """Writes a one-shard dataset with a valid manifest (counts, sha256) from `samples`, the way the TypeScript writer would lay it out.

    A sample is `{context, cands: [(type, [numeric])], chosen, scenario, seat, mirror, turn, split}` (split is the byte 0/1/2); every key but
    `context` and `cands` is optional (0).
    """
    m = json.loads(json.dumps(MANIFEST))
    m["contextFeatureNames"] = [f"c{i}" for i in range(c)]
    m["candidateFeatureNames"] = [f"k{i}" for i in range(k)]
    m["actionTypes"] = m["actionTypes"][:n_types]
    m["scenarios"] = m["scenarios"][:n_scenarios]
    shard = b""
    zero = lambda: {"samples": 0, "candidates": 0}
    counts = {
        "samples": 0,
        "candidates": 0,
        "perSplit": {s: zero() for s in SPLIT_NAMES},
        "perScenario": {s: zero() for s in m["scenarios"]},
        "perSplitScenario": {sp: {s: zero() for s in m["scenarios"]} for sp in SPLIT_NAMES},
    }
    for s in samples:
        meta = s.get("scenario", 0) | (int(s.get("seat", 0)) << 8) | (int(s.get("mirror", 0)) << 9) | (s.get("turn", 0) << 16)
        shard += struct.pack("<I", len(s["cands"])) + struct.pack(f"<{c}f", *s["context"])
        for t, numeric in s["cands"]:
            shard += struct.pack("<H", t) + struct.pack(f"<{k}f", *numeric)
        split = s.get("split", 0)
        shard += struct.pack("<IIB", s.get("chosen", 0), meta, split)
        n = len(s["cands"])
        for cnt in (counts, counts["perSplit"][SPLIT_NAMES[split]], counts["perScenario"][m["scenarios"][s.get("scenario", 0)]]):
            cnt["samples"] += 1
            cnt["candidates"] += n
        cnt = counts["perSplitScenario"][SPLIT_NAMES[split]][m["scenarios"][s.get("scenario", 0)]]
        cnt["samples"] += 1
        cnt["candidates"] += n
    (d / "shard-0000.bin").write_bytes(shard)
    m["shards"] = [{"file": "shard-0000.bin", "samples": len(samples), "bytes": len(shard), "sha256": hashlib.sha256(shard).hexdigest()}]
    m["counts"] = counts
    write_manifest(d, m)
    return m


def test_IMD004_crafted_shard_pins_turn_seat_mirror_scenario_and_split_bits(tmp_path):
    ctx = [0.5] * 47
    cand = [(0, [1.0] * 11), (60, [2.0] * 11)]
    samples = [
        {"context": ctx, "cands": cand, "scenario": 5, "seat": 1, "mirror": 1, "turn": 200, "split": 2, "chosen": 1},
        {"context": ctx, "cands": cand, "scenario": 13, "seat": 0, "mirror": 1, "turn": 255, "split": 1, "chosen": 0},
        {"context": ctx, "cands": cand, "scenario": 1, "seat": 1, "mirror": 0, "turn": 3, "split": 0, "chosen": 1},
        {"context": ctx, "cands": cand, "scenario": 255 % 14, "seat": 0, "mirror": 0, "turn": 128, "split": 0, "chosen": 0},
    ]
    m = craft(tmp_path, samples)
    ds = dataset.load(tmp_path, SPLIT_NAMES)
    assert ds.turn.tolist() == [200, 255, 3, 128]
    assert ds.seat.tolist() == [True, False, True, False] and ds.mirror.tolist() == [True, True, False, False]
    assert ds.scenario.tolist() == [5, 13, 1, 255 % 14]
    assert [s.scenario for s in dataset.iter_samples(tmp_path, SPLIT_NAMES)] == [m["scenarios"][i] for i in (5, 13, 1, 255 % 14)]
    assert ds.split.tolist() == [2, 1, 0, 0] and ds.chosen.tolist() == [1, 0, 1, 0]
    assert_dataset_equals_oracle(tmp_path, ["shard-0000.bin"], m)


# ---------------------------------------------------------------------------------------------------- the checksum is a sequential sum


@pytest.mark.parametrize(
    "ctx",
    [
        [1e30, -1e30, 1.0] + [0.0] * 13,
        [1e30, 1.0, -1e30, 1.0] + [0.0] * 12,
    ],
)
def test_IMD004_value_checksum_is_a_sequential_left_to_right_float64_sum(tmp_path, ctx):
    # The requirement: ONE float64 accumulator added to one value at a time, left to right, exactly as TypeScript does (acc += v), starting from 0 and
    # ending with the integer type-index sum. Sequentially both contexts give 1.0 (1e30 + 1.0 absorbs the 1.0 in the second one, then -1e30 cancels, then
    # +1.0). Any pairwise or regrouped sum differs: `np.sum(values)` gives 0.0 for the first context, `values[0] + np.sum(values[1:])` for the second.
    craft(tmp_path, [{"context": ctx, "cands": [(0, [0.0])]}], c=16, k=1, n_types=1, n_scenarios=1)
    got = dataset.checksums(tmp_path)
    assert got["valueChecksum"] == "1.0000000000000000"


# ---------------------------------------------------------------------------------------------------- refusals without a test so far


def test_IMD004_a_chosen_index_outside_the_candidates_is_refused_naming_the_shard(tmp_path):
    craft(tmp_path, [{"context": [0.0] * 47, "cands": [(0, [0.0] * 11), (1, [0.0] * 11)], "chosen": 2}])
    with pytest.raises(DatasetError, match=r"shard-0000\.bin: sample 0.*chosen 2"):
        dataset.verify(tmp_path)


def test_IMD004_an_out_of_vocabulary_action_type_is_refused_when_decoded(tmp_path):
    # NOTE: the type index is range-checked at decode time (iter_samples / load), not by verify (see the module doc)
    n_types = len(MANIFEST["actionTypes"])
    craft(tmp_path, [{"context": [0.0] * 47, "cands": [(0, [0.0] * 11), (n_types, [0.0] * 11)]}])
    with pytest.raises(DatasetError, match=rf"shard-0000\.bin: sample 0: type index {n_types} is not"):
        dataset.load(tmp_path, ("train",))
    with pytest.raises(DatasetError, match=rf"type index {n_types}"):
        list(dataset.iter_samples(tmp_path, ("train",)))


def test_IMD004_a_shard_changed_after_verification_is_refused_at_decode_time(copy):
    it = dataset.iter_samples(copy, ("train",))  # verified here, decoded lazily
    p = copy / "shard-0000.bin"
    b = bytearray(p.read_bytes())
    b[50] ^= 0x01
    p.write_bytes(bytes(b))
    with pytest.raises(DatasetError, match=r"shard-0000\.bin.*sha256"):
        next(it)


# ---------------------------------------------------------------------------------------------------- the checksum string


@pytest.mark.parametrize(
    "x,want",
    [  # the right-hand sides are node's `x.toPrecision(17)`
        (1e21, "1.0000000000000000e+21"),
        (-1e21, "-1.0000000000000000e+21"),
        (1e30, "1.0000000000000000e+30"),
        (1e17, "1.0000000000000000e+17"),
        (1e16, "10000000000000000"),
        (9007199254740994.0, "9007199254740994.0"),
        (1e-6, "9.9999999999999995e-7"),
        (1.5e-6, "0.0000015000000000000000"),
        (1e-7, "9.9999999999999995e-8"),
        (-1e-7, "-9.9999999999999995e-8"),
        (-3e-9, "-3.0000000000000000e-9"),
        (1e-300, "1.0000000000000000e-300"),
        (5e-324, "4.9406564584124654e-324"),
        (1.7976931348623157e308, "1.7976931348623157e+308"),
        (0.0, "0.0000000000000000"),
        (-0.0, "0.0000000000000000"),
        (-1.5, "-1.5000000000000000"),
        (0.1, "0.10000000000000001"),
        (123456.789, "123456.78900000000"),
    ],
)
def test_IMD004_checksum_formatter_matches_javascript_to_precision_17(x, want):
    assert dataset._to_precision_17(x) == want
