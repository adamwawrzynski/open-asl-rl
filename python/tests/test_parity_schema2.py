"""The parity generator `asl_rl.parity` for a schema 2 model (R5b, IMF-002) and the committed schema 2 parity fixture of the fork.

The fixture (`packages/bots/test/fixtures/imitation-parity-v2/` of the fork: `model.json`, `decisions.json`, `logits.json`, `config.json`) is scored by the TypeScript
forward pass in the fork; here the generator is checked against the torch forward of the trained model, it refuses what does not fit the schema the model names, and it
reproduces the committed `logits.json` byte for byte (the Python logits are computed from the exported JSON ONLY).
"""

import copy
import json
import os
import subprocess
from pathlib import Path

import numpy as np
import pytest
import torch
from synthetic import write_planted

from asl_rl import parity, train_bc

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FORK = Path(os.environ.get("ASL_FORK_DIR_R5B", REPO.parents[3] / "open-asl" / ".superpowers" / "wt" / "r5b-features"))
COMMITTED = FORK / "packages" / "bots" / "test" / "fixtures" / "imitation-parity-v2"
TSX = FORK / "node_modules" / ".bin" / "tsx"
V2_CONTEXT, V2_CANDIDATE = 52, 33
CONFIG = {
    "contextHidden": [8],
    "candidateHidden": [8],
    "embeddingDim": 4,
    "headHidden": [8],
    "lr": 0.01,
    "batchSize": 16,
    "maxEpochs": 3,
    "seed": 0,
}

needs_fork = pytest.mark.skipif(
    not (COMMITTED / "logits.json").is_file(),
    reason="the fork checkout with the schema 2 parity fixture is not available (set ASL_FORK_DIR_R5B)",
)


@pytest.fixture(scope="module")
def v2_model(tmp_path_factory) -> dict:
    d = tmp_path_factory.mktemp("p2")
    write_planted(d / "ds", n_train=60, n_val=20, n_test=10, c=V2_CONTEXT, k=V2_CANDIDATE, n_types=6)
    m = json.loads((d / "ds" / "manifest.json").read_text())
    m["featureSchema"] = 2
    (d / "ds" / "manifest.json").write_text(json.dumps(m, indent=2) + "\n")
    train_bc.train(d / "ds", CONFIG, d / "out")
    return json.loads((d / "out" / "model.json").read_text())


def decisions_for(doc: dict) -> dict:
    rng = np.random.default_rng(3)
    c, k = len(doc["contextFeatureNames"]), len(doc["candidateFeatureNames"])
    f = lambda n: [float(np.float32(x)) for x in rng.normal(size=n)]
    return {
        "decisions": [
            {"context": f(c), "candidates": [{"type": int(rng.integers(0, 6)), "numeric": f(k)} for _ in range(3)]} for _ in range(4)
        ]
    }


def test_IMF002_a_schema_2_model_is_accepted_and_scores_schema_2_sized_vectors(v2_model):
    net = parity.Network(v2_model)
    assert net.feature_schema == 2 and (net.ctx_dim, net.cand_dim) == (V2_CONTEXT, V2_CANDIDATE)
    out = parity.score_decisions(net, decisions_for(v2_model))
    assert [len(r) for r in out] == [3] * 4 and all(np.isfinite(x) for r in out for x in r)


def test_IMF002_schema_1_sized_vectors_are_refused_by_a_schema_2_model(v2_model):
    doc = decisions_for(v2_model)
    doc["decisions"][1]["context"] = doc["decisions"][1]["context"][:47]
    with pytest.raises(parity.ParityError, match="decision 1.*context has length 47, expected 52"):
        parity.score_decisions(parity.Network(v2_model), doc)
    doc = decisions_for(v2_model)
    doc["decisions"][2]["candidates"][0]["numeric"] = doc["decisions"][2]["candidates"][0]["numeric"][:11]
    with pytest.raises(parity.ParityError, match="decision 2 candidate 0.*has length 11, expected 33"):
        parity.score_decisions(parity.Network(v2_model), doc)


@pytest.mark.parametrize("bad", [0, 3, "2", None, True, 2.5])
def test_IMF002_a_model_naming_another_feature_schema_is_refused(v2_model, bad):
    doc = copy.deepcopy(v2_model)
    doc["featureSchema"] = bad
    with pytest.raises(parity.ParityError, match="featureSchema"):
        parity.Network(doc)
    doc = copy.deepcopy(v2_model)
    del doc["featureSchema"]
    with pytest.raises(parity.ParityError, match="featureSchema"):
        parity.Network(doc)


def test_IMF002_name_lists_that_do_not_fit_the_input_sizes_are_refused(v2_model):
    doc = copy.deepcopy(v2_model)
    doc["contextFeatureNames"] = doc["contextFeatureNames"][:47]  # the sizes of schema 1 under the name of schema 2
    with pytest.raises(parity.ParityError, match="contextFeatureNames.*47.*52"):
        parity.Network(doc)
    doc = copy.deepcopy(v2_model)
    doc["candidateFeatureNames"] = doc["candidateFeatureNames"][:11]
    with pytest.raises(parity.ParityError, match="candidateFeatureNames.*11.*33"):
        parity.Network(doc)


def test_IMF002_the_generator_matches_the_torch_forward_of_a_schema_2_model_within_1e6(v2_model, tmp_path):
    (tmp_path / "m.json").write_text(json.dumps(v2_model))
    dec = decisions_for(v2_model)
    (tmp_path / "d.json").write_text(json.dumps(dec))
    assert (
        parity.main(["--model", str(tmp_path / "m.json"), "--decisions", str(tmp_path / "d.json"), "--out", str(tmp_path / "l.json")]) == 0
    )
    got = json.loads((tmp_path / "l.json").read_text())["logits"]
    model = train_bc.load_exported(v2_model).double().eval()
    with torch.no_grad():
        for g, d in zip(got, dec["decisions"]):
            n = len(d["candidates"])
            want = model(
                torch.tensor([d["context"]], dtype=torch.float64),
                torch.tensor([[c["type"] for c in d["candidates"]]]),
                torch.tensor([[c["numeric"] for c in d["candidates"]]], dtype=torch.float64),
                torch.ones(1, n, dtype=torch.bool),
            )[0].tolist()
            assert max(abs(a - b) for a, b in zip(g, want)) < 1e-6


# ---------------------------------------------------------------------------------------------------- the committed fixture


@needs_fork
def test_IMF002_the_dataset_of_the_fixture_decisions_is_a_valid_schema_2_dataset_of_the_decisions(tmp_path):
    from parity_v2_fixture import build

    from asl_rl import dataset

    manifest = build(COMMITTED / "decisions.json", tmp_path / "ds")
    n = len(json.loads((COMMITTED / "decisions.json").read_text())["decisions"])
    assert manifest["featureSchema"] == 2 and manifest["counts"]["samples"] == n
    ds = dataset.load(tmp_path / "ds", ("train", "validation"))
    assert (ds.context.shape[1], ds.numeric.shape[2]) == (V2_CONTEXT, V2_CANDIDATE) and len(ds) == n
    assert int((ds.split == 1).sum()) == n // 4  # every fourth decision is validation


@needs_fork
def test_IMF002_the_committed_schema_2_logits_equal_what_the_generator_produces_from_the_committed_model_and_decisions(tmp_path):
    out = tmp_path / "logits.json"
    assert parity.main(["--model", str(COMMITTED / "model.json"), "--decisions", str(COMMITTED / "decisions.json"), "--out", str(out)]) == 0
    assert out.read_bytes() == (COMMITTED / "logits.json").read_bytes(), "regenerate it (python/README.md, parity fixture)"


@needs_fork
def test_IMF002_the_committed_schema_2_fixture_is_a_schema_2_model_with_schema_2_sized_decisions_and_the_trained_configuration():
    doc = json.loads((COMMITTED / "model.json").read_text())
    decisions = json.loads((COMMITTED / "decisions.json").read_text())
    assert doc["featureSchema"] == 2 and len(doc["contextFeatureNames"]) == V2_CONTEXT and len(doc["candidateFeatureNames"]) == V2_CANDIDATE
    assert decisions["featureSchema"] == 2 and decisions["contextFeatureNames"] == doc["contextFeatureNames"]
    assert decisions["candidateFeatureNames"] == doc["candidateFeatureNames"] and decisions["actionTypes"] == doc["actionTypes"]
    ds = decisions["decisions"]
    assert 8 <= len(ds) <= 60 and all(len(d["context"]) == V2_CONTEXT for d in ds)
    assert all(len(c["numeric"]) == V2_CANDIDATE for d in ds for c in d["candidates"])
    assert json.loads((COMMITTED / "config.json").read_text()) == doc["provenance"]["config"]
    n = doc["normalization"]  # the scale guard of the schema 1 fixture: float32 cannot resolve a 1e-4 parity at ~1e6 sigma
    assert min(n["context"]["std"]) >= 0.01 and min(n["candidate"]["std"]) >= 0.01


@needs_fork
def test_IMF002_the_committed_schema_2_logits_are_those_of_the_torch_forward_of_the_committed_model():
    doc = json.loads((COMMITTED / "model.json").read_text())
    decisions = json.loads((COMMITTED / "decisions.json").read_text())["decisions"]
    got = json.loads((COMMITTED / "logits.json").read_text())["logits"]
    model = train_bc.load_exported(doc).eval()
    worst = 0.0
    with torch.no_grad():
        for g, d in zip(got, decisions):
            n = len(d["candidates"])
            want = model(
                torch.tensor([d["context"]]),
                torch.tensor([[c["type"] for c in d["candidates"]]]),
                torch.tensor([[c["numeric"] for c in d["candidates"]]]),
                torch.ones(1, n, dtype=torch.bool),
            )[0].tolist()
            assert len(g) == n
            worst = max(worst, max(abs(a - b) for a, b in zip(g, want)))
    print(f"torch float32 vs committed schema 2 logits: max abs diff {worst:.3e}")
    assert worst < 1e-5, worst
    assert len({round(x, 6) for r in got for x in r}) > 20  # not degenerate


@needs_fork
@pytest.mark.skipif(not TSX.exists(), reason="tsx of the fork is not installed")
def test_IMF002_the_real_loader_of_the_fork_loads_the_committed_schema_2_model():
    res = subprocess.run(
        [str(TSX), str(PYDIR / "tests" / "load_model.mts"), str(FORK), str(COMMITTED / "model.json")],
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    assert res.returncode == 0, res.stderr
    assert json.loads(res.stdout)["weightCount"] > 0
