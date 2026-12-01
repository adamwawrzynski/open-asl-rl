"""The trainer and the dataset reader by feature schema (R5b, IMF-002): the input sizes and the schema come from the dataset manifest, schema 1 is unchanged.

Schema 2 is the richer encoding (52 context numbers, 33 candidate numbers); schema 1 is the R5 encoding (47 and 11). The trainer must hold neither number: a dataset
manifest names its feature schema and its name lists, the model is built with those sizes and carries the schema and the lists.
"""

import hashlib
import json
from pathlib import Path

import pytest
import torch
from model_schema import check_model
from synthetic import write_planted

from asl_rl import baseline_predict, dataset, parity, train_bc
from asl_rl.dataset import DatasetError

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FIXTURE = REPO / "packages" / "arena" / "test" / "fixtures" / "imitation-fixture"

V2_CONTEXT, V2_CANDIDATE = 52, 33  # the sizes of the schema 2 lists of the fork (47 + 5, 11 + 17 + 5); the trainer does not know them
R5_CONFIG = {
    "contextHidden": [16],
    "candidateHidden": [16],
    "embeddingDim": 4,
    "headHidden": [16],
    "lr": 0.01,
    "batchSize": 16,
    "maxEpochs": 3,
    "seed": 0,
}
SMALL = {
    "contextHidden": [8],
    "candidateHidden": [16],
    "embeddingDim": 4,
    "headHidden": [16],
    "lr": 0.01,
    "batchSize": 32,
    "maxEpochs": 12,
    "patience": 12,
    "seed": 0,
}


def with_schema(d: Path, schema: int, context_names: list[str] | None = None, candidate_names: list[str] | None = None) -> dict:
    """Rewrites the manifest of a synthetic dataset to name `schema` (and, optionally, other name lists); the shards are untouched."""
    p = d / "manifest.json"
    m = json.loads(p.read_text())
    m["featureSchema"] = schema
    if context_names is not None:
        m["contextFeatureNames"] = context_names
    if candidate_names is not None:
        m["candidateFeatureNames"] = candidate_names
    p.write_text(json.dumps(m, indent=2) + "\n")
    return m


@pytest.fixture(scope="module")
def v2(tmp_path_factory) -> Path:
    d = tmp_path_factory.mktemp("v2")
    write_planted(d, n_train=300, n_val=100, n_test=40, c=V2_CONTEXT, k=V2_CANDIDATE, n_types=6)
    with_schema(d, 2)
    return d


# ---------------------------------------------------------------------------------------------------- the reader


def test_IMF002_the_reader_reads_a_schema_2_manifest_and_its_wide_samples(v2):
    m = dataset.load_manifest(v2)
    assert m["featureSchema"] == 2 and len(m["contextFeatureNames"]) == V2_CONTEXT and len(m["candidateFeatureNames"]) == V2_CANDIDATE
    ds = dataset.load(v2, ("train", "validation"))
    assert ds.context.shape[1] == V2_CONTEXT and ds.numeric.shape[2] == V2_CANDIDATE


@pytest.mark.parametrize("bad", [0, 3, -1, "2", True, None, 2.5])
def test_IMF002_a_feature_schema_other_than_1_or_2_is_refused(tmp_path, bad):
    write_planted(tmp_path, n_train=20, n_val=8, n_test=4)
    with_schema(tmp_path, bad)  # type: ignore[arg-type]
    with pytest.raises(DatasetError, match="featureSchema"):
        dataset.load_manifest(tmp_path)


# ---------------------------------------------------------------------------------------------------- the trainer


def test_IMF002_a_schema_2_dataset_trains_a_model_whose_input_sizes_and_schema_come_from_the_manifest(v2, tmp_path):
    report = train_bc.train(v2, SMALL, tmp_path / "out")
    doc = json.loads((tmp_path / "out" / "model.json").read_text())
    manifest = dataset.load_manifest(v2)
    assert doc["featureSchema"] == 2
    assert (
        doc["contextFeatureNames"] == manifest["contextFeatureNames"] and doc["candidateFeatureNames"] == manifest["candidateFeatureNames"]
    )
    assert doc["architecture"]["contextEncoder"][0]["in"] == V2_CONTEXT and doc["architecture"]["candidateEncoder"][0]["in"] == V2_CANDIDATE
    assert [len(doc["normalization"][w][s]) for w in ("context", "candidate") for s in ("mean", "std")] == [V2_CONTEXT] * 2 + [
        V2_CANDIDATE
    ] * 2
    assert doc["weights"]["contextEncoder.0.weight"]["shape"] == [8, V2_CONTEXT] and doc["weights"]["candidateEncoder.0.weight"][
        "shape"
    ] == [16, V2_CANDIDATE]
    assert check_model(doc, manifest) == report["weightCount"]
    # the planted rule (the largest value of numeric feature 0) is learned through 33 candidate inputs of noise (chance is about 0.25)
    assert report["validation"]["top1"] > 0.7


@pytest.mark.parametrize("schema,c,k", [(2, 7, 4), (1, 7, 4), (2, 3, 2)])
def test_IMF002_no_input_size_is_a_constant_of_the_trainer(tmp_path, schema, c, k):
    """Sizes that are neither schema's: the model has exactly the sizes of the manifest, whatever the schema number says."""
    write_planted(tmp_path / "ds", n_train=60, n_val=20, n_test=10, c=c, k=k)
    with_schema(tmp_path / "ds", schema)
    train_bc.train(tmp_path / "ds", SMALL, tmp_path / "out")
    doc = json.loads((tmp_path / "out" / "model.json").read_text())
    assert doc["featureSchema"] == schema
    assert (doc["architecture"]["contextEncoder"][0]["in"], doc["architecture"]["candidateEncoder"][0]["in"]) == (c, k)
    assert check_model(doc, dataset.load_manifest(tmp_path / "ds")) > 0


def test_IMF002_the_weight_limit_counts_the_schema_2_sizes(v2):
    """IMP-005 uses the sizes of the manifest: the same configuration is larger on 52 / 33 inputs than on 5 / 3."""
    small_ds = v2.parent / "small-sizes"
    write_planted(small_ds, n_train=20, n_val=8, n_test=4, c=5, k=3, n_types=6)
    cfg = train_bc.Config.from_dict(SMALL)
    assert train_bc.check_size(cfg, dataset.load_manifest(v2)) > train_bc.check_size(cfg, dataset.load_manifest(small_ds))


def test_IMF002_the_exported_schema_2_model_is_scored_by_the_parity_generator_like_torch(v2, tmp_path):
    train_bc.train(v2, SMALL, tmp_path / "out")
    doc = json.loads((tmp_path / "out" / "model.json").read_text())
    net = parity.Network(doc)
    assert (net.ctx_dim, net.cand_dim, net.feature_schema) == (V2_CONTEXT, V2_CANDIDATE, 2)
    ds = dataset.load(v2, ("test",))
    model = train_bc.load_exported(doc).eval()
    with torch.no_grad():
        for i in range(5):
            n = int(ds.mask[i].sum())
            want = model(
                torch.from_numpy(ds.context[i : i + 1]),
                torch.from_numpy(ds.types[i : i + 1, :n]),
                torch.from_numpy(ds.numeric[i : i + 1, :n]),
                torch.ones(1, n, dtype=torch.bool),
            )[0].tolist()
            got = net.logits(ds.context[i].astype("float64"), ds.types[i, :n].tolist(), ds.numeric[i, :n].astype("float64"))
            assert max(abs(a - b) for a, b in zip(got, want)) < 1e-4


def test_IMF002_the_context_free_baseline_trains_and_predicts_on_a_schema_2_dataset(v2, tmp_path):
    train_bc.train(v2, {**SMALL, "useContext": False}, tmp_path / "base")
    doc = baseline_predict.predict(v2, tmp_path / "base", tmp_path / "pred.json")
    assert doc["samples"] == 40 and len(doc["top3"]) == 40


# ---------------------------------------------------------------------------------------------------- schema 1 is unchanged


# measured with the trainer BEFORE this change (HEAD 86b7e45 of the RL repo, torch of the development environment): the model without its provenance and the report
# without trainerCommit and libraries, as canonical JSON (sorted keys, compact separators), on the 60-sample fixture dataset with the configuration of the parity tests
GOLD_MODEL = "90de23cc145cd2afae4fd4f115aed10a34d31bbb883ce9273b1a02a258a5d770"
GOLD_REPORT = "9318fe1aeb04fae60ad485f14d14aa9a2f2f66f800d1a517b1f81eae05d5b006"


def canonical_hash(doc: dict) -> str:
    return hashlib.sha256(json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def test_IMF002_a_schema_1_manifest_gives_the_same_model_and_report_as_before_the_change(tmp_path):
    report = train_bc.train(FIXTURE, R5_CONFIG, tmp_path / "out")
    model = json.loads((tmp_path / "out" / "model.json").read_text())
    assert model["featureSchema"] == 1 and len(model["contextFeatureNames"]) == 47 and len(model["candidateFeatureNames"]) == 11
    model.pop("provenance")
    stored = json.loads((tmp_path / "out" / "report.json").read_text())
    stored.pop("trainerCommit")
    stored.pop("libraries")
    assert report["datasetHash"] == "3a4fc3dd380e60dc70136e2eda40d9b0eb85ecd19998c5358aa6feefaa626f1b"
    assert (canonical_hash(model), canonical_hash(stored)) == (GOLD_MODEL, GOLD_REPORT)
