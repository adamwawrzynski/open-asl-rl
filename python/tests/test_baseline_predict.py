"""`asl_rl.baseline_predict` (task 6.3, IME-002): the context-free baseline's choices on the TEST split, for the TypeScript gate."""

import hashlib
import json
from pathlib import Path

import numpy as np
import pytest
from synthetic import write_planted

from asl_rl import baseline_predict, dataset, train_bc

SMALL = {
    "contextHidden": [8],
    "candidateHidden": [32],
    "embeddingDim": 4,
    "headHidden": [32],
    "lr": 0.01,
    "batchSize": 32,
    "maxEpochs": 12,
    "patience": 4,
    "seed": 0,
}


@pytest.fixture(scope="module")
def planted(tmp_path_factory) -> Path:
    d = tmp_path_factory.mktemp("planted")
    write_planted(d, n_train=300, n_val=100, n_test=80)
    return d


@pytest.fixture(scope="module")
def baseline(planted, tmp_path_factory) -> Path:
    out = tmp_path_factory.mktemp("baseline") / "b"
    train_bc.train(planted, {**SMALL, "useContext": False}, out)
    return out


def test_IME002_writes_the_top3_of_every_test_sample_in_dataset_order_with_the_alignment_fields(planted, baseline, tmp_path):
    out = tmp_path / "p.json"
    doc = baseline_predict.predict(planted, baseline, out)
    ds = dataset.load(planted, ("test",))
    assert doc == json.loads(out.read_text())
    assert doc["schema"] == 1 and doc["split"] == "test" and doc["samples"] == len(ds) == 80
    # the gate checks that the file is about the samples it decodes: candidate count and chosen index per sample, in dataset order
    assert doc["n"] == ds.mask.sum(1).tolist()
    assert doc["chosen"] == ds.chosen.tolist()
    assert all(
        len(t) == min(3, n) and len(set(t)) == len(t) and all(0 <= i < n for i in t) for t, n in zip(doc["top3"], doc["n"], strict=True)
    )
    assert doc["tieBreak"] == train_bc.TIE_BREAK


def test_IME002_binds_the_file_to_the_dataset_manifest_and_to_the_baseline_configuration(planted, baseline, tmp_path):
    doc = baseline_predict.predict(planted, baseline, tmp_path / "p.json")
    assert doc["datasetHash"] == hashlib.sha256((planted / "manifest.json").read_bytes()).hexdigest()
    assert doc["config"]["useContext"] is False
    assert doc["config"] == json.loads((baseline / "config.json").read_text())
    assert doc["configHash"] == hashlib.sha256(json.dumps(doc["config"], sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def test_IME002_the_ranking_is_by_logit_with_ties_to_the_lowest_index(planted, baseline, tmp_path, monkeypatch):
    # a model whose logits are all equal ranks every candidate by index: top3 = [0, 1, 2]
    def flat(self, context, types, numeric, mask):
        import torch

        return torch.zeros(types.shape).masked_fill(~mask, float("-inf"))

    monkeypatch.setattr(train_bc.CandidateScorer, "forward", flat)
    doc = baseline_predict.predict(planted, baseline, tmp_path / "p.json")
    assert all(t == list(range(min(3, n))) for t, n in zip(doc["top3"], doc["n"], strict=True))


def test_IME002_ranks_like_the_trained_baseline(planted, baseline, tmp_path):
    # top-1 of the file must equal the agreement the trainer's own evaluation gives on the same split
    doc = baseline_predict.predict(planted, baseline, tmp_path / "p.json")
    ds = dataset.load(planted, ("test",))
    ev = train_bc.evaluate(baseline_predict.load_baseline(baseline, planted)[0], train_bc.to_data(ds))
    assert np.mean([t[0] == c for t, c in zip(doc["top3"], doc["chosen"], strict=True)]) == pytest.approx(
        float(ev["_top1"].double().mean())
    )
    assert np.mean([c in t for t, c in zip(doc["top3"], doc["chosen"], strict=True)]) == pytest.approx(float(ev["_top3"].double().mean()))


def test_IME002_only_the_test_split_is_decoded(planted, baseline, tmp_path, monkeypatch):
    asked = []
    real = dataset.load
    monkeypatch.setattr(dataset, "load", lambda d, splits: (asked.append(tuple(splits)), real(d, splits))[1])
    baseline_predict.predict(planted, baseline, tmp_path / "p.json")
    assert asked == [("test",)]


def test_IME002_refuses_a_baseline_of_another_dataset(planted, baseline, tmp_path):
    other = tmp_path / "other"
    write_planted(other, n_train=300, n_val=100, n_test=80, seed=7)
    with pytest.raises(baseline_predict.Refused, match="dataset"):
        baseline_predict.predict(other, baseline, tmp_path / "p.json")
    assert not (tmp_path / "p.json").exists()


def test_IME002_refuses_a_directory_that_is_not_a_baseline(planted, tmp_path):
    full = tmp_path / "full"
    train_bc.train(planted, SMALL, full)  # useContext true: model.json, no baseline.pt
    with pytest.raises(baseline_predict.Refused, match="baseline.pt"):
        baseline_predict.predict(planted, full, tmp_path / "p.json")


def test_IME002_refuses_to_overwrite_and_the_cli_exits_2_on_a_refusal(planted, baseline, tmp_path, capsys):
    out = tmp_path / "p.json"
    assert baseline_predict.main(["--dataset", str(planted), "--baseline", str(baseline), "--out", str(out)]) == 0
    assert baseline_predict.main(["--dataset", str(planted), "--baseline", str(baseline), "--out", str(out)]) == 2
    assert "already exists" in capsys.readouterr().err
    assert baseline_predict.main(["--dataset", str(planted), "--baseline", str(tmp_path / "nope"), "--out", str(tmp_path / "q.json")]) == 2
