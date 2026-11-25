"""The behaviour-cloning trainer `asl_rl.train_bc` (task 4.3, IMP-001, IMP-005): planted rule, determinism, test split untouched, early stopping, size limit, export, report, CLI."""

import copy
import dataclasses
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import torch
from model_schema import check_model
from synthetic import write_planted

from asl_rl import dataset, train_bc
from asl_rl.model import CandidateScorer, Config

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FIXTURE = REPO / "packages" / "arena" / "test" / "fixtures" / "imitation-fixture"
# the fork checkout that holds the real loader; the Node check is skipped when it (or its tsx) is not there
FORK = Path(os.environ.get("ASL_FORK_DIR", REPO.parents[3] / "open-asl" / ".superpowers" / "wt" / "r5-imitation"))
TSX = FORK / "node_modules" / ".bin" / "tsx"

SMALL = {
    "contextHidden": [8],
    "candidateHidden": [32],
    "embeddingDim": 4,
    "headHidden": [32],
    "lr": 0.01,
    "batchSize": 32,
    "maxEpochs": 40,
    "patience": 4,
    "seed": 0,
}


@pytest.fixture(scope="module")
def planted(tmp_path_factory) -> Path:
    d = tmp_path_factory.mktemp("planted")
    write_planted(d, n_train=600, n_val=200, n_test=60)
    return d


def cfg(**over) -> dict:
    return {**SMALL, **over}


def run(ds: Path, out: Path, **over) -> dict:
    return train_bc.train(ds, cfg(**over), out)


# ---------------------------------------------------------------------------------------------------- planted rule


def test_IMP001_learns_a_planted_rule_above_95_percent_validation_top1(planted, tmp_path):
    report = run(planted, tmp_path / "out")
    assert report["validation"]["top1"] > 0.95
    assert report["train"]["top1"] > 0.95
    assert report["validation"]["top3"] >= report["validation"]["top1"]
    assert report["validation"]["samples"] == 200 and report["train"]["samples"] == 600


@pytest.mark.parametrize("seed", [1, 2, 3, 4, 5])
def test_IMP001_planted_rule_holds_for_other_seeds(planted, tmp_path, seed):
    assert run(planted, tmp_path / "out", seed=seed)["validation"]["top1"] > 0.95


def test_IMP001_the_planted_rule_is_not_solved_by_a_positional_guess(tmp_path):
    d = tmp_path / "ds"
    write_planted(d)
    ds = dataset.load(d, ("validation",))
    assert (
        float((ds.chosen == 0).mean()) < 0.6
    )  # always taking the first candidate is far from 0.95, so the planted result needs the feature


# ---------------------------------------------------------------------------------------------------- determinism


def test_IMP001_two_runs_with_the_same_seed_write_byte_identical_models_and_reports(planted, tmp_path):
    run(planted, tmp_path / "a", maxEpochs=6)
    run(planted, tmp_path / "b", maxEpochs=6)
    for name in ("model.json", "report.json", "config.json"):
        assert (tmp_path / "a" / name).read_bytes() == (tmp_path / "b" / name).read_bytes(), name
    run(planted, tmp_path / "c", maxEpochs=6, seed=1)
    assert (tmp_path / "c" / "model.json").read_bytes() != (tmp_path / "a" / "model.json").read_bytes()


def test_IMP001_training_restores_the_global_torch_settings(planted, tmp_path):
    before = torch.get_num_threads()
    torch.set_num_threads(2)  # not the 1 that training uses, so a missing restore shows
    torch.use_deterministic_algorithms(False)
    try:
        run(planted, tmp_path / "out", maxEpochs=1)
        assert torch.get_num_threads() == 2 and not torch.are_deterministic_algorithms_enabled()
    finally:
        torch.set_num_threads(before)


def test_IMP001_training_runs_with_deterministic_algorithms_enabled_and_one_thread(planted, tmp_path, monkeypatch):
    seen = {}
    real = train_bc.validation_loss

    def spy(model, data):
        seen["det"], seen["threads"] = torch.are_deterministic_algorithms_enabled(), torch.get_num_threads()
        return real(model, data)

    monkeypatch.setattr(train_bc, "validation_loss", spy)
    run(planted, tmp_path / "out", maxEpochs=1)
    assert seen == {"det": True, "threads": 1}


# ---------------------------------------------------------------------------------------------------- the test split is never read


def test_IMP001_the_trainer_never_asks_the_reader_for_the_test_split(planted, tmp_path, monkeypatch):
    asked, decoded = [], []
    real_load, real_iter, real_decode = dataset.load, dataset.iter_samples, dataset._decode_sample

    def load(d, splits):
        asked.append(("load", tuple(splits)))
        return real_load(d, splits)

    def iter_samples(d, splits):
        asked.append(("iter_samples", tuple(splits)))
        return real_iter(d, splits)

    def decode(*a, **k):
        s = real_decode(*a, **k)
        decoded.append(s.split)
        return s

    monkeypatch.setattr(dataset, "load", load)
    monkeypatch.setattr(dataset, "iter_samples", iter_samples)
    monkeypatch.setattr(dataset, "_decode_sample", decode)
    out = tmp_path / "out"
    run(planted, out, maxEpochs=2)
    assert asked and all("test" not in splits for _, splits in asked)
    assert decoded and set(decoded) == {
        "train",
        "validation",
    }  # the test samples are never decoded, so none is open when (or after) the model file is written
    assert (out / "model.json").is_file()
    assert json.loads((out / "report.json").read_text())["testSplitRead"] is False


# ---------------------------------------------------------------------------------------------------- early stopping


class Scripted:
    """Replaces `train_bc.validation_loss`: returns scripted losses and keeps a copy of the weights after every epoch."""

    def __init__(self, losses):
        self.losses, self.snapshots = list(losses), []

    def __call__(self, model, data):
        self.snapshots.append(copy.deepcopy(model.state_dict()))
        return self.losses[len(self.snapshots) - 1]


def exported_tensors(out: Path) -> dict:
    return json.loads((out / "model.json").read_text())["weights"]


def snapshot_tensors(model_state: dict) -> dict:
    return {k: np.float32(v.numpy()).ravel().tolist() for k, v in model_state.items() if "norm" not in k}


def test_IMP001_the_exported_model_is_the_epoch_with_the_lowest_validation_loss(planted, tmp_path, monkeypatch):
    script = Scripted([5.0, 4.0, 3.0, 3.5, 3.2, 3.3, 2.0, 1.0])  # best is epoch 3; patience 3 stops after epoch 6 (the 2.0 is never seen)
    monkeypatch.setattr(train_bc, "validation_loss", script)
    out = tmp_path / "out"
    report = run(planted, out, patience=3, maxEpochs=20)
    assert len(script.snapshots) == 6 and report["epochsRun"] == 6 and report["bestEpoch"] == 3 and report["stoppedEarly"] is True
    assert report["epochs"]["validation"] == [5.0, 4.0, 3.0, 3.5, 3.2, 3.3]
    assert len(report["epochs"]["train"]) == 6
    best = snapshot_tensors(script.snapshots[2])
    last = snapshot_tensors(script.snapshots[5])
    assert best != last  # the weights moved after the best epoch, so the check is not vacuous
    got = {k: v["data"] for k, v in exported_tensors(out).items()}
    assert len(got) == len(best)
    for name, data in got.items():
        key = {"typeEmbedding.weight": "type_embedding.weight"}.get(name)
        if key is None:
            part, i, kind = name.split(".")
            key = {"contextEncoder": "context_encoder", "candidateEncoder": "candidate_encoder", "head": "head"}[part] + f".{i}.{kind}"
        assert data == best[key], name


def test_IMP001_training_stops_at_max_epochs_when_the_loss_keeps_improving(planted, tmp_path, monkeypatch):
    script = Scripted([5.0, 4.0, 3.0, 2.0, 1.0])
    monkeypatch.setattr(train_bc, "validation_loss", script)
    report = run(planted, tmp_path / "out", patience=3, maxEpochs=4)
    assert report["epochsRun"] == 4 and report["bestEpoch"] == 4 and report["stoppedEarly"] is False


def test_IMP001_an_equal_validation_loss_is_not_an_improvement(planted, tmp_path, monkeypatch):
    script = Scripted([3.0, 3.0, 3.0, 3.0, 1.0])
    monkeypatch.setattr(train_bc, "validation_loss", script)
    report = run(planted, tmp_path / "out", patience=2, maxEpochs=10)
    assert report["bestEpoch"] == 1 and report["epochsRun"] == 3


# ---------------------------------------------------------------------------------------------------- size limit


def count_for(ds: Path, **over) -> int:
    from asl_rl.model import count_weights

    m = dataset.load_manifest(ds)
    return count_weights(
        Config.from_dict(cfg(**over)), len(m["contextFeatureNames"]), len(m["candidateFeatureNames"]), len(m["actionTypes"])
    )


def test_IMP005_a_configuration_above_200000_weights_is_refused_before_training_naming_the_count(planted, tmp_path, monkeypatch):
    big = {"contextHidden": [450, 450]}
    n = count_for(planted, **big)
    assert n > 200000
    monkeypatch.setattr(dataset, "load", lambda *a, **k: pytest.fail("the dataset was read: training must be refused before it starts"))
    out = tmp_path / "out"
    with pytest.raises(train_bc.Refused) as e:
        run(planted, out, **big)
    assert str(n) in str(e.value) and "200000" in str(e.value)
    assert not out.exists() or not any(out.iterdir())


def test_IMP005_use_context_false_counts_only_the_weights_it_has(planted, tmp_path):
    big = {"contextHidden": [450, 450], "maxEpochs": 1}
    assert count_for(planted, **big) > 200000 >= count_for(planted, useContext=False, **big)
    report = run(planted, tmp_path / "out", useContext=False, **big)
    assert report["weightCount"] == count_for(planted, useContext=False, **big)


def test_IMP005_the_limit_itself_is_accepted_and_one_width_more_is_refused(tmp_path):
    d = tmp_path / "ds"
    write_planted(d, n_train=20, n_val=8, n_test=4, n_types=4)
    # find a head width that lands on the limit: count = base + 24 * w (a 1-layer head of width w adds (in)*w + w + w + 1 with in = ctx+emb+cand)
    base = count_for(d, headHidden=[1])
    step = count_for(d, headHidden=[2]) - base
    w = 1 + (200000 - base) // step
    n = count_for(d, headHidden=[w])
    assert n <= 200000 < count_for(d, headHidden=[w + 1])
    train_bc.check_size(Config.from_dict(cfg(headHidden=[w])), dataset.load_manifest(d))  # does not raise
    with pytest.raises(train_bc.Refused):
        train_bc.check_size(Config.from_dict(cfg(headHidden=[w + 1])), dataset.load_manifest(d))


# ---------------------------------------------------------------------------------------------------- export


@pytest.fixture(scope="module")
def trained(planted, tmp_path_factory):
    out = tmp_path_factory.mktemp("trained") / "out"
    report = run(planted, out, maxEpochs=8)
    return out, report, json.loads((out / "model.json").read_text()), dataset.load_manifest(planted)


def test_IMP002_the_exported_model_satisfies_every_rule_of_the_loader(trained):
    _, report, doc, manifest = trained
    count = check_model(doc, manifest)
    assert count == report["weightCount"]
    assert list(doc)[:7] == [
        "schema",
        "featureSchema",
        "actionTypes",
        "contextFeatureNames",
        "candidateFeatureNames",
        "normalization",
        "architecture",
    ]


def test_IMP002_every_number_is_float32_exact_and_non_finite_values_are_refused(trained):
    _, _, doc, manifest = trained
    nums = [x for t in doc["weights"].values() for x in t["data"]]
    assert nums and all(float(np.float32(x)) == x for x in nums)
    bad = copy.deepcopy(doc)
    bad["weights"]["head.0.bias"]["data"][0] = 0.1  # a float64 that is not a float32
    with pytest.raises(AssertionError):
        check_model(bad, manifest)
    bad = copy.deepcopy(doc)
    bad["weights"]["head.0.bias"]["shape"] = [1]
    with pytest.raises(AssertionError):
        check_model(bad, manifest)


def test_IMP002_non_finite_weights_are_not_exported(planted):
    m = train_bc.build_model(Config.from_dict(cfg()), dataset.load_manifest(planted))
    with torch.no_grad():
        m.head[0].bias[0] = float("nan")
    with pytest.raises(train_bc.Refused) as e:
        train_bc.export_model(m, dataset.load_manifest(planted), {})
    assert "finite" in str(e.value)


def test_IMP002_normalization_comes_from_the_train_split_only(trained, planted):
    _, _, doc, _ = trained
    tr = dataset.load(planted, ("train",))
    va = dataset.load(planted, ("validation",))
    cand = tr.numeric[tr.mask].astype(np.float64)
    assert np.allclose(doc["normalization"]["context"]["mean"], tr.context.astype(np.float64).mean(0), atol=1e-6)
    assert np.allclose(doc["normalization"]["context"]["std"], tr.context.astype(np.float64).std(0), atol=1e-6)
    assert np.allclose(doc["normalization"]["candidate"]["mean"], cand.mean(0), atol=1e-6)
    assert np.allclose(doc["normalization"]["candidate"]["std"], cand.std(0), atol=1e-6)
    both = np.concatenate([tr.numeric[tr.mask], va.numeric[va.mask]]).astype(np.float64)
    assert not np.allclose(doc["normalization"]["candidate"]["mean"], both.mean(0), atol=1e-9)  # not train + validation


def test_IMP002_constant_features_get_the_std_floor_in_float32(tmp_path):
    d = tmp_path / "ds"
    write_planted(d, n_train=30, n_val=10, n_test=5, c=2, k=3)
    # a constant context feature: rewrite is not needed, the planted context is noise, so check the clamp on the function directly
    ctx_mean, ctx_std, _, cand_std = train_bc.compute_normalization(dataset.load(d, ("train",)), 1e-6)
    assert (ctx_std >= 1e-6).all() and ctx_std.dtype == np.float32
    const = dataset.load(d, ("train",))
    const = dataclasses.replace(const, context=np.zeros_like(const.context))
    _, std, _, _ = train_bc.compute_normalization(const, 1e-6)
    assert (std == train_bc.STD_FLOOR_F32).all() and float(train_bc.STD_FLOOR_F32) >= 1e-6 > float(
        np.nextafter(train_bc.STD_FLOOR_F32, np.float32(0))
    )
    assert ctx_mean.dtype == np.float32 and cand_std.dtype == np.float32


# ---------------------------------------------------------------------------------------------------- fix round 1 of F2: the stored std floor `stdFloor`


def constant_train(tmp_path, ctx_value: float, cand_value: float):
    """A train split whose context features are all `ctx_value` and whose candidate numeric features are all `cand_value`."""
    d = tmp_path / "ds"
    write_planted(d, n_train=30, n_val=10, n_test=5, c=2, k=3)
    ds = dataset.load(d, ("train",))
    return dataclasses.replace(
        ds,
        context=np.full_like(ds.context, ctx_value),
        numeric=np.where(ds.mask[..., None], np.float32(cand_value), ds.numeric).astype(np.float32),
    )


@pytest.mark.parametrize("floor", [0.5, 1e-6, 0.01, 1.0])
def test_IMP002_a_feature_that_is_constant_in_train_is_stored_with_the_std_floor_for_context_and_candidates(tmp_path, floor):
    ds = constant_train(tmp_path, -3.0, 2.0)
    cm, cs, km, ks = train_bc.compute_normalization(ds, floor)
    want = np.float32(floor)
    if float(want) < floor:
        want = np.nextafter(want, np.float32(np.inf))  # the stored std is never below the floor
    assert (cs == want).all() and (ks == want).all() and cs.dtype == ks.dtype == np.float32
    assert float(want) >= floor and (cs.shape, ks.shape) == ((2,), (3,))
    assert (cm == np.float32(-3.0)).all() and (km == np.float32(2.0)).all()  # the floor is for the std, never for the mean


def test_IMP002_a_feature_with_a_std_above_the_floor_is_stored_unchanged(tmp_path):
    d = tmp_path / "ds"
    write_planted(d, n_train=60, n_val=10, n_test=5, c=2, k=3)
    ds = dataset.load(d, ("train",))
    cand = ds.numeric[ds.mask].astype(np.float64)
    true_c, true_k = ds.context.astype(np.float64).std(0).astype(np.float32), cand.std(0).astype(np.float32)
    assert (true_c > 0.5).all() and (true_k > 0.5).all()
    for floor in (1e-6, 0.01, 0.25):
        _, cs, _, ks = train_bc.compute_normalization(ds, floor)
        assert (cs == true_c).all() and (ks == true_k).all()
    _, cs, _, ks = train_bc.compute_normalization(ds, float(true_c.max()) * 2)  # a floor above the std wins
    assert (cs == np.float32(float(true_c.max()) * 2)).all() and (ks == np.float32(float(true_c.max()) * 2)).all()


def test_IMP002_the_floor_applies_per_feature_and_the_std_of_the_other_features_is_kept(tmp_path):
    d = tmp_path / "ds"
    write_planted(d, n_train=60, n_val=10, n_test=5, c=3, k=3)
    ds = dataset.load(d, ("train",))
    ctx = ds.context.copy()
    ctx[:, 1] = 7.0
    num = ds.numeric.copy()
    num[..., 2] = np.where(ds.mask, np.float32(-1.0), num[..., 2])
    ds = dataclasses.replace(ds, context=ctx, numeric=num)
    _, cs, _, ks = train_bc.compute_normalization(ds, 0.25)
    assert cs[1] == np.float32(0.25) and cs[0] > 0.5 and cs[2] > 0.5
    assert ks[2] == np.float32(0.25) and ks[0] > 0.5 and ks[1] > 0.5


def test_IMP002_the_exported_json_carries_the_stored_std_and_a_held_out_value_of_a_constant_feature_is_divided_by_the_floor(tmp_path):
    out = tmp_path / "out"
    floor = 0.5
    run(FIXTURE, out, maxEpochs=2, batchSize=16, stdFloor=floor)
    doc = json.loads((out / "model.json").read_text())
    tr = dataset.load(FIXTURE, ("train",))
    cm, cs, km, ks = train_bc.compute_normalization(tr, floor)
    nc, nk = doc["normalization"]["context"], doc["normalization"]["candidate"]
    assert np.array_equal(np.array(nc["std"], np.float32), cs) and np.array_equal(np.array(nk["std"], np.float32), ks)
    assert np.array_equal(np.array(nc["mean"], np.float32), cm) and np.array_equal(np.array(nk["mean"], np.float32), km)
    assert min(nc["std"]) >= floor and min(nk["std"]) >= floor
    const = np.flatnonzero(tr.context.astype(np.float64).std(0) < 1e-6)
    assert len(const) > 0, "the fixture has context features that are constant in train"
    for i in const:
        held = float(nc["mean"][i]) + 1.0  # a value the training data never showed
        z = (held - nc["mean"][i]) / max(nc["std"][i], 1e-6)  # the normalisation of the loader and of the forward pass of the fork
        assert z == pytest.approx(1.0 / floor) and abs(z) < 3
    assert json.loads((out / "config.json").read_text())["stdFloor"] == floor
    assert json.loads((out / "report.json").read_text())["config"]["stdFloor"] == floor
    assert doc["provenance"]["config"]["stdFloor"] == floor


def test_IMP002_the_default_floor_is_one_hundredth_and_is_echoed_in_the_config_and_the_report(trained):
    out, report, doc, _ = trained
    assert report["config"]["stdFloor"] == 0.01 and doc["provenance"]["config"]["stdFloor"] == 0.01
    assert json.loads((out / "config.json").read_text())["stdFloor"] == 0.01
    assert min(doc["normalization"]["context"]["std"]) >= 0.01 and min(doc["normalization"]["candidate"]["std"]) >= 0.01


@pytest.mark.parametrize("bad", [1e-7, 0, float("nan"), float("inf"), "0.1"])
def test_IMP002_an_invalid_std_floor_refuses_the_run_naming_the_key_and_writes_nothing(planted, tmp_path, bad):
    with pytest.raises(Exception) as e:
        run(planted, tmp_path / "out", stdFloor=bad)
    assert "stdFloor" in str(e.value) and not (tmp_path / "out").exists()


def test_IMP002_provenance_holds_dataset_hash_config_seed_libraries_and_trainer_commit(trained, planted):
    out, _, doc, manifest = trained
    prov = doc["provenance"]
    assert prov["datasetHash"] == hashlib.sha256((planted / "manifest.json").read_bytes()).hexdigest()
    assert prov["seedPrefix"] == ",".join(manifest["seedPrefixes"])
    assert prov["games"] == manifest["source"]["used"] and prov["samples"] == manifest["counts"]["samples"]
    assert prov["engineCommit"] == manifest["engineCommit"]
    resolved = Config.from_dict(SMALL | {"maxEpochs": 8}).to_dict()
    assert prov["config"] == resolved and prov["seed"] == 0
    assert prov["configHash"] == hashlib.sha256(json.dumps(resolved, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    assert (
        prov["libraries"]["torch"] == torch.__version__ and prov["libraries"]["numpy"] == np.__version__ and "python" in prov["libraries"]
    )
    head = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True, check=False).stdout.strip()
    assert prov["trainerCommit"].startswith(head)
    assert json.loads((out / "config.json").read_text()) == resolved


def test_IMP001_a_context_free_model_is_trained_but_never_exported_as_a_bot_model(planted, tmp_path):
    out = tmp_path / "out"
    report = run(planted, out, useContext=False, maxEpochs=3)
    assert report["baseline"] is True and report["modelFile"] is None
    assert not (out / "model.json").exists() and (out / "report.json").is_file()
    assert report["validation"]["top1"] > 0.0
    m = train_bc.build_model(Config.from_dict(cfg(useContext=False)), dataset.load_manifest(planted))
    with pytest.raises(train_bc.Refused) as e:
        train_bc.export_model(m, dataset.load_manifest(planted), {})
    assert "IMP-001" in str(e.value) and "useContext" in str(e.value)


def test_IMP001_the_baseline_report_says_it_is_a_baseline_and_the_model_report_says_it_is_not(trained):
    assert trained[1]["baseline"] is False and trained[1]["modelFile"] == "model.json"


@pytest.mark.skipif(not TSX.is_file(), reason="the fork checkout with tsx is not available (set ASL_FORK_DIR)")
def test_IMP002_the_real_loader_of_the_fork_loads_a_model_trained_on_the_fixture_dataset(tmp_path):
    out = tmp_path / "out"
    run(FIXTURE, out, maxEpochs=2, batchSize=16)
    res = subprocess.run(
        [str(TSX), str(PYDIR / "tests" / "load_model.mts"), str(FORK), str(out / "model.json")],
        capture_output=True,
        text=True,
        check=False,
        cwd=FORK,
        timeout=120,
    )
    assert res.returncode == 0, res.stderr
    info = json.loads(res.stdout.strip().splitlines()[-1])
    assert info["weightCount"] == json.loads((out / "report.json").read_text())["weightCount"] and len(info["hash"]) == 64


# ---------------------------------------------------------------------------------------------------- report


def test_IMP001_the_report_has_the_curves_agreements_breakdowns_hash_config_and_libraries(trained, planted):
    out, report, doc, manifest = trained
    on_disk = json.loads((out / "report.json").read_text())
    assert on_disk == report
    n = report["epochsRun"]
    assert len(report["epochs"]["train"]) == len(report["epochs"]["validation"]) == n and 1 <= report["bestEpoch"] <= n
    assert report["datasetHash"] == doc["provenance"]["datasetHash"] and report["config"] == doc["provenance"]["config"]
    assert report["libraries"] == doc["provenance"]["libraries"]
    for split, count in (("train", 600), ("validation", 200)):
        m = report[split]
        assert m["samples"] == count and 0 <= m["top1"] <= m["top3"] <= 1 and m["loss"] > 0
        assert sum(v["samples"] for v in m["perScenario"].values()) == count
        assert set(m["perScenario"]) <= set(manifest["scenarios"][:3])
        assert sum(v["samples"] for v in m["perActionType"].values()) == count
        assert set(m["perActionType"]) <= set(manifest["actionTypes"][:4])
        for v in [*m["perScenario"].values(), *m["perActionType"].values()]:
            assert 0 <= v["top1"] <= v["top3"] <= 1
    assert "test" not in report
    assert report["epochs"]["validation"][report["bestEpoch"] - 1] == min(report["epochs"]["validation"])


def test_IMP001_agreement_numbers_are_computed_from_the_logits(planted, tmp_path):
    out = tmp_path / "out"
    report = run(planted, out, maxEpochs=2)
    # recompute top-1 / top-3 independently from the exported JSON weights with plain numpy (the order of the first sample's candidates is the data's)
    doc = json.loads((out / "model.json").read_text())
    ds = dataset.load(planted, ("validation",))
    t1 = t3 = 0
    for i in range(len(ds)):
        n = int(ds.mask[i].sum())
        logits = numpy_scores(doc, ds.context[i], ds.types[i, :n], ds.numeric[i, :n])
        order = np.argsort(-logits, kind="stable")
        t1 += int(order[0] == ds.chosen[i])
        t3 += int(ds.chosen[i] in order[:3])
    assert abs(report["validation"]["top1"] - t1 / len(ds)) < 2 / len(ds)  # float32 vs float64 may flip an exact tie
    assert abs(report["validation"]["top3"] - t3 / len(ds)) < 2 / len(ds)


def numpy_scores(doc: dict, context: np.ndarray, types: np.ndarray, numeric: np.ndarray) -> np.ndarray:
    """The forward pass of model.ts in float64 from the exported JSON (the layout of the header of model.ts)."""

    def mlp(x, prefix, n_layers, relu_last):
        for i in range(n_layers):
            w = np.array(doc["weights"][f"{prefix}.{i}.weight"]["data"], np.float64).reshape(
                doc["weights"][f"{prefix}.{i}.weight"]["shape"]
            )
            b = np.array(doc["weights"][f"{prefix}.{i}.bias"]["data"], np.float64)
            x = x @ w.T + b
            if relu_last or i < n_layers - 1:
                x = np.maximum(x, 0)
        return x

    nc, nk = doc["normalization"]["context"], doc["normalization"]["candidate"]
    arch = doc["architecture"]
    ctx = (context.astype(np.float64) - nc["mean"]) / np.maximum(nc["std"], 1e-6)
    ctx = mlp(ctx, "contextEncoder", len(arch["contextEncoder"]), True)
    cand = mlp(
        (numeric.astype(np.float64) - nk["mean"]) / np.maximum(nk["std"], 1e-6), "candidateEncoder", len(arch["candidateEncoder"]), True
    )
    emb = np.array(doc["weights"]["typeEmbedding.weight"]["data"], np.float64).reshape(doc["weights"]["typeEmbedding.weight"]["shape"])[
        types
    ]
    h = np.concatenate([np.broadcast_to(ctx, (len(types), ctx.shape[0])), emb, cand], axis=1)
    return mlp(h, "head", len(arch["head"]), False)[:, 0]


def test_IMP001_the_exported_json_scores_like_the_torch_model(planted, tmp_path):
    out = tmp_path / "out"
    run(planted, out, maxEpochs=2)
    doc = json.loads((out / "model.json").read_text())
    model = train_bc.load_exported(doc)
    ds = dataset.load(planted, ("validation",))
    with torch.no_grad():
        logits = model(
            torch.from_numpy(ds.context[:10]),
            torch.from_numpy(ds.types[:10]),
            torch.from_numpy(ds.numeric[:10]),
            torch.from_numpy(ds.mask[:10]),
        )
    for i in range(10):
        n = int(ds.mask[i].sum())
        want = numpy_scores(doc, ds.context[i], ds.types[i, :n], ds.numeric[i, :n])
        assert np.allclose(logits[i, :n].numpy(), want, atol=1e-4)


# ---------------------------------------------------------------------------------------------------- the command


def test_IMP001_cli_trains_and_writes_model_report_and_config(planted, tmp_path, capsys):
    conf = tmp_path / "c.json"
    conf.write_text(json.dumps(cfg(maxEpochs=2)))
    out = tmp_path / "out"
    assert train_bc.main(["--dataset", str(planted), "--config", str(conf), "--out", str(out)]) == 0
    assert {p.name for p in out.iterdir()} == {"model.json", "report.json", "config.json"}


def test_IMP001_cli_refuses_with_exit_code_2_and_a_message(planted, tmp_path, capsys):
    conf = tmp_path / "c.json"
    out = tmp_path / "out"

    def call(**kw):
        args = {"dataset": planted, "config": conf, "out": out, **kw}
        return train_bc.main([f"--{k}={v}" for k, v in args.items()])

    conf.write_text(json.dumps(cfg(dropout=0.1)))
    assert call() == 2 and "dropout" in capsys.readouterr().err
    conf.write_text("{not json")
    assert call() == 2 and "c.json" in capsys.readouterr().err
    conf.write_text(json.dumps(cfg(contextHidden=[450, 450])))
    assert call() == 2 and "200000" in capsys.readouterr().err
    conf.write_text(json.dumps(cfg()))
    assert call(config=tmp_path / "missing.json") == 2 and "missing.json" in capsys.readouterr().err
    assert call(dataset=tmp_path / "nowhere") == 2 and "nowhere" in capsys.readouterr().err
    out.mkdir()
    (out / "old.txt").write_text("x")
    assert call() == 2 and str(out) in capsys.readouterr().err
    assert [p.name for p in out.iterdir()] == ["old.txt"]  # nothing was written into a non-empty directory


def test_IMP001_cli_accepts_an_existing_empty_out_directory(planted, tmp_path):
    conf = tmp_path / "c.json"
    conf.write_text(json.dumps(cfg(maxEpochs=1)))
    out = tmp_path / "empty"
    out.mkdir()
    assert train_bc.main(["--dataset", str(planted), "--config", str(conf), "--out", str(out)]) == 0
    assert (out / "model.json").is_file()


def test_IMP001_python_m_asl_rl_train_bc_exits_2_on_a_refusal(planted, tmp_path):
    conf = tmp_path / "c.json"
    conf.write_text(json.dumps(cfg(nope=1)))
    res = subprocess.run(
        [sys.executable, "-m", "asl_rl.train_bc", "--dataset", str(planted), "--config", str(conf), "--out", str(tmp_path / "o")],
        capture_output=True,
        text=True,
        check=False,
        cwd=PYDIR,
    )
    assert res.returncode == 2 and "nope" in res.stderr


def test_IMP001_a_corrupt_dataset_is_refused_with_exit_code_2(planted, tmp_path, capsys):
    bad = tmp_path / "bad"
    shutil.copytree(planted, bad)
    shard = bad / "shard-0000.bin"
    b = bytearray(shard.read_bytes())
    b[10] ^= 0xFF
    shard.write_bytes(bytes(b))
    conf = tmp_path / "c.json"
    conf.write_text(json.dumps(cfg(maxEpochs=1)))
    assert train_bc.main(["--dataset", str(bad), "--config", str(conf), "--out", str(tmp_path / "o")]) == 2
    assert "shard-0000.bin" in capsys.readouterr().err


def test_IMP001_candidate_scorer_is_what_the_trainer_builds(planted):
    m = train_bc.build_model(Config.from_dict(cfg()), dataset.load_manifest(planted))
    assert isinstance(m, CandidateScorer) and m.n_types == 4 and m.context_dim == 5 and m.numeric_dim == 3


@pytest.mark.parametrize(("count", "refused"), [(199999, False), (200000, False), (200001, True)])
def test_IMP005_the_boundary_is_at_exactly_200000_weights(planted, monkeypatch, count, refused):
    monkeypatch.setattr(train_bc, "count_weights", lambda *a: count)
    manifest = dataset.load_manifest(planted)
    if refused:
        with pytest.raises(train_bc.Refused) as e:
            train_bc.check_size(Config.from_dict(cfg()), manifest)
        assert "200001" in str(e.value)
    else:
        assert train_bc.check_size(Config.from_dict(cfg()), manifest) == count


# ---------------------------------------------------------------------------------------------------- fix round 1: wiring of the training loop


def fresh_model(config: Config, ds_dir: Path, seed: int = 0):
    """A model with the initial weights `train` would start from (seed, then build, then the TRAIN normalisation) and the TRAIN / VALIDATION `Data`."""
    manifest = dataset.load_manifest(ds_dir)
    train_ds, val_ds = dataset.load(ds_dir, ("train",)), dataset.load(ds_dir, ("validation",))
    train_bc._seed_everything(seed)
    model = train_bc.build_model(config, manifest)
    model.set_normalization(*(torch.from_numpy(a) for a in train_bc.compute_normalization(train_ds, config.std_floor)))
    return model, train_ds, val_ds


def with_padding(ds: dataset.Dataset, width: int, junk: bool) -> dataset.Dataset:
    """The same decisions padded to `width` candidates; the padded slots hold zero or, with `junk`, a random type and numeric values of the scale of real ones."""
    n, m = ds.types.shape
    types = np.zeros((n, width), np.int64)
    numeric = np.zeros((n, width, ds.numeric.shape[2]), np.float32)
    mask = np.zeros((n, width), np.bool_)
    types[:, :m], numeric[:, :m], mask[:, :m] = ds.types, ds.numeric, ds.mask
    if junk:
        g = np.random.default_rng(123)  # candidates of the same scale as real ones: a leak into the softmax is visible, not underflowed
        types[~mask] = g.integers(0, 4, size=int((~mask).sum()))
        numeric[~mask] = g.normal(scale=2.0, size=(int((~mask).sum()), numeric.shape[2]))
    return dataclasses.replace(ds, types=types, numeric=numeric, mask=mask)


def state_bytes(model) -> bytes:
    return b"".join(v.numpy().tobytes() for v in model.state_dict().values())


@pytest.mark.parametrize("width", [9, 14])
def test_IMP001_training_ignores_padded_slots_whatever_they_hold_and_however_wide_the_padding(planted, width):
    config = Config.from_dict(cfg(maxEpochs=3, patience=10, batchSize=64))
    results = []
    for pad_width, junk in ((None, False), (width, True)):
        model, tr, va = fresh_model(config, planted)
        if pad_width is not None:
            tr, va = with_padding(tr, pad_width, junk), with_padding(va, pad_width, junk)
        curves = train_bc.fit(model, train_bc.to_data(tr), train_bc.to_data(va), config)
        results.append((curves, state_bytes(model)))
    (c0, w0), (c1, w1) = results
    assert c0["train"] == c1["train"] and c0["validation"] == c1["validation"]  # bit-identical loss curves
    assert w0 == w1  # and bit-identical final weights


def test_IMP001_the_junk_padding_does_matter_when_it_is_not_masked(planted):
    """Control of the test above: with the all-true mask the junk reaches the softmax, so the two runs differ (the comparison can fail)."""
    config = Config.from_dict(cfg(maxEpochs=1))
    plain, tr, _ = fresh_model(config, planted)
    junky, _, _ = fresh_model(config, planted)
    junk_tr = with_padding(tr, 9, True)
    for model, d in ((plain, tr), (junky, junk_tr)):
        data = train_bc.to_data(d)
        ctx, ty, nu, mk, ch = data.batch(torch.arange(64))
        assert torch.isfinite(model.loss(ctx, ty, nu, mk, ch))
    ctx, ty, nu, mk, ch = train_bc.to_data(junk_tr).batch(torch.arange(64))
    assert abs(float(junky.loss(ctx, ty, nu, torch.ones_like(mk), ch).detach()) - float(junky.loss(ctx, ty, nu, mk, ch).detach())) > 1e-3


def test_IMP001_epochs_are_selected_on_the_validation_split(planted, tmp_path, monkeypatch):
    seen = []
    val = dataset.load(planted, ("validation",))

    def scripted(model, data):
        seen.append(
            (len(data), torch.equal(data.chosen, torch.from_numpy(val.chosen)), torch.equal(data.context, torch.from_numpy(val.context)))
        )
        return [3.0, 2.0, 2.5, 2.6, 2.7, 2.8][len(seen) - 1]

    monkeypatch.setattr(train_bc, "validation_loss", scripted)
    report = run(planted, tmp_path / "out", patience=3, maxEpochs=10)
    assert seen == [(200, True, True)] * 5  # always the 200 validation decisions, never the 600 train ones
    assert report["bestEpoch"] == 2
    # the train loss keeps falling while the (scripted) validation loss rises, so selecting by the train loss would pick the last epoch
    assert report["epochs"]["train"][-1] < report["epochs"]["train"][1]


class BatchSpy:
    """Records the row indices of every TRAIN batch (`Data.batch` called on the given object)."""

    def __init__(self, monkeypatch, train):
        self.batches: list[list[int]] = []
        real = train_bc.Data.batch

        def spy(data, idx):
            if data is train:
                self.batches.append(idx.tolist())
            return real(data, idx)

        monkeypatch.setattr(train_bc.Data, "batch", spy)

    def epoch_orders(self, per_epoch: int) -> list[list[int]]:
        flat = [i for b in self.batches for i in b]
        n = len(flat) // per_epoch
        return [flat[e * n : (e + 1) * n] for e in range(per_epoch)]


def run_fit_recording(planted, monkeypatch, epochs=2, **over):
    config = Config.from_dict(cfg(maxEpochs=epochs, patience=50, **over))
    model, tr, va = fresh_model(config, planted, seed=config.seed)
    train = train_bc.to_data(tr)
    spy = BatchSpy(monkeypatch, train)
    train_bc.fit(model, train, train_bc.to_data(va), config)
    return spy


def test_IMP001_the_data_order_is_shuffled_per_epoch_and_depends_on_the_seed(planted, monkeypatch):
    a = run_fit_recording(planted, monkeypatch, seed=0)
    a2 = run_fit_recording(planted, monkeypatch, seed=0)
    b = run_fit_recording(planted, monkeypatch, seed=1)
    (a_e1, a_e2), (a2_e1, a2_e2), (b_e1, b_e2) = (s.epoch_orders(2) for s in (a, a2, b))
    n = 600
    assert sorted(a_e1) == sorted(a_e2) == list(range(n))  # every decision once per epoch (the last partial batch included)
    assert a_e1 != list(range(n)) and a_e2 != list(range(n))  # shuffled, not file order
    assert a_e1 != a_e2  # a new order every epoch
    assert (a_e1, a_e2) == (a2_e1, a2_e2)  # the same seed gives the same order
    assert b_e1 != a_e1 and b_e2 != a_e2  # another seed another order


# ---------------------------------------------------------------------------------------------------- fix round 1: hyperparameters


def exported_weights_after(planted, tmp_path, name, losses=None, monkeypatch=None, **over):
    out = tmp_path / name
    if losses is not None:
        monkeypatch.setattr(train_bc, "validation_loss", Scripted(losses))
    run(planted, out, **over)
    return {k: np.array(v["data"], np.float32) for k, v in json.loads((out / "model.json").read_text())["weights"].items()}


def initial_weights(planted, **over) -> dict:
    config = Config.from_dict(cfg(**over))
    model, _, _ = fresh_model(config, planted, seed=config.seed)
    doc = train_bc.export_model(model, dataset.load_manifest(planted), {})
    return {k: np.array(v["data"], np.float32) for k, v in doc["weights"].items()}


def distance(a: dict, b: dict) -> float:
    return max(float(np.abs(a[k] - b[k]).max()) for k in a)


def test_IMP001_the_learning_rate_sets_how_far_the_weights_move(planted, tmp_path, monkeypatch):
    init = initial_weights(planted)
    tiny = exported_weights_after(planted, tmp_path, "tiny", [3, 2, 1], monkeypatch, lr=1e-9, maxEpochs=3)
    assert distance(init, tiny) < 1e-6  # a vanishing step size leaves the initial model (and the seed gives the same initial weights)
    big = exported_weights_after(planted, tmp_path, "big", [3, 2, 1], monkeypatch, lr=0.01, maxEpochs=3)
    assert distance(init, big) > 1e-2


def test_IMP001_weight_decay_shrinks_the_weights(planted, tmp_path, monkeypatch):
    losses = [9, 8, 7, 6, 5, 4]  # decreasing: the last epoch is exported in both runs
    plain = exported_weights_after(planted, tmp_path, "wd0", losses, monkeypatch, maxEpochs=6, weightDecay=0.0)
    decayed = exported_weights_after(planted, tmp_path, "wd5", losses, monkeypatch, maxEpochs=6, weightDecay=5.0)
    norm = lambda w: float(np.sqrt(sum((x.astype(np.float64) ** 2).sum() for x in w.values())))
    assert norm(decayed) < 0.8 * norm(plain)


def test_IMP001_the_batch_size_sets_the_number_of_steps_per_epoch(planted, monkeypatch):
    for size, steps in ((32, 19), (100, 6), (600, 1)):  # ceil(600 / size)
        spy = run_fit_recording(planted, monkeypatch, epochs=1, batchSize=size)
        assert len(spy.batches) == steps
        assert all(len(b) <= size for b in spy.batches) and sum(len(b) for b in spy.batches) == 600


# ---------------------------------------------------------------------------------------------------- fix round 1: a diverged run


def test_IMP001_a_diverged_run_is_refused_naming_the_epoch_and_writes_nothing(planted, tmp_path):
    out = tmp_path / "out"
    with pytest.raises(train_bc.Refused) as e:
        run(planted, out, lr=1e30, maxEpochs=3)
    assert "diverged" in str(e.value) and re.search(r"\bepoch 1\b", str(e.value))
    assert not out.exists()


def test_IMP001_cli_exits_2_for_a_diverged_run(planted, tmp_path, capsys):
    conf = tmp_path / "c.json"
    conf.write_text(json.dumps(cfg(lr=1e30)))
    assert train_bc.main(["--dataset", str(planted), "--config", str(conf), "--out", str(tmp_path / "o")]) == 2
    assert "diverged" in capsys.readouterr().err


def test_IMP001_a_run_that_diverges_in_a_later_epoch_names_that_epoch(planted, tmp_path, monkeypatch):
    monkeypatch.setattr(train_bc, "validation_loss", Scripted([3.0, 2.0, float("nan")]))
    with pytest.raises(train_bc.Refused) as e:
        run(planted, tmp_path / "out", maxEpochs=5)
    assert re.search(r"\bepoch 3\b", str(e.value))


# ---------------------------------------------------------------------------------------------------- fix round 1: per scenario and per action type


def test_IMP001_per_scenario_and_per_action_type_agreement_group_by_the_teachers_candidate(tmp_path):
    from synthetic import craft

    d = tmp_path / "ds"
    d.mkdir()
    # (types, feature 0, chosen, scenario): the scorer below gives logit = feature 0, so the top-1 is the largest feature 0
    rows = [
        ([0, 1, 2], [3, 1, 2], 0, 0),  # predicts candidate 0 (type 0) = chosen
        ([1, 2, 3], [1, 3, 2], 0, 0),  # predicts candidate 1 (type 2), chosen type 1 is the 3rd best
        ([2, 0], [5, 4], 0, 0),  # predicts the chosen type 2
        ([3, 1, 0], [1, 2, 3], 1, 1),  # predicts candidate 2 (type 0); chosen type 1 is 2nd best
        ([1, 3], [2, 1], 0, 1),  # predicts the chosen type 1
        ([1, 1, 1, 1], [1, 4, 3, 2], 0, 2),  # chosen type 1 is the 4th best: not even top-3
    ]
    samples = [
        {
            "context": [0.0] * 5,
            "cands": [(t, [f, 0.0, 0.0]) for t, f in zip(types, feats, strict=True)],
            "chosen": chosen,
            "scenario": scenario,
            "split": 0,
        }
        for types, feats, chosen, scenario in rows
    ]
    manifest = craft(d, samples, c=5, k=3, n_types=4, n_scenarios=3)
    config = Config.from_dict({"contextHidden": [1], "candidateHidden": [1], "embeddingDim": 1, "headHidden": []})
    model = train_bc.build_model(config, manifest)
    with torch.no_grad():
        for p in model.parameters():
            p.zero_()
        model.candidate_encoder[0].weight[0, 0] = 1.0  # relu(feature 0), all features are positive
        model.head[0].weight[0, 2] = 1.0  # the head reads [ctx, embedding, candidate encoding]: only the last
    got = train_bc.metrics(model, train_bc.to_data(dataset.load(d, ("train",))), manifest)
    types, scen = manifest["actionTypes"], manifest["scenarios"]
    assert got["samples"] == 6 and got["top1"] == pytest.approx(3 / 6) and got["top3"] == pytest.approx(5 / 6)
    # grouped by the type of the TEACHER's chosen candidate: rows 0..5 choose types 0, 1, 2, 1, 1, 1 (so type 1 has 4 samples, type 3 none)
    assert got["perActionType"] == {
        types[0]: {"samples": 1, "top1": 1.0, "top3": 1.0},
        types[1]: {"samples": 4, "top1": 0.25, "top3": 0.75},
        types[2]: {"samples": 1, "top1": 1.0, "top3": 1.0},
    }
    assert got["perScenario"] == {
        scen[0]: {"samples": 3, "top1": pytest.approx(2 / 3), "top3": 1.0},
        scen[1]: {"samples": 2, "top1": 0.5, "top3": 1.0},
        scen[2]: {"samples": 1, "top1": 0.0, "top3": 0.0},
    }


# ---------------------------------------------------------------------------------------------------- fix round 1: limit, baseline, ties


def find_config(manifest: dict, target: int, use_context: bool) -> dict:
    """A real configuration with exactly `target` weights (contextHidden [a], candidateHidden [b], embeddingDim 4, headHidden [h])."""
    from asl_rl.model import count_weights

    for a in range(1, 120):
        for b in range(1, 300):
            base = {"contextHidden": [a], "candidateHidden": [b], "embeddingDim": 4, "useContext": use_context}
            c1 = count_weights(Config.from_dict({**base, "headHidden": [1]}), 5, 3, 4)
            c2 = count_weights(Config.from_dict({**base, "headHidden": [2]}), 5, 3, 4)
            step = c2 - c1
            if step > 0 and (target - c1) % step == 0 and (target - c1) // step >= 0:
                h = 1 + (target - c1) // step
                cfgd = {**base, "headHidden": [h]}
                if count_weights(Config.from_dict(cfgd), 5, 3, 4) == target:
                    return cfgd
    raise AssertionError(f"no configuration with {target} weights")


@pytest.mark.parametrize("use_context", [True, False])
def test_IMP005_real_configurations_at_exactly_200000_are_accepted_and_at_200001_refused(planted, use_context):
    manifest = dataset.load_manifest(planted)
    ok = Config.from_dict(find_config(manifest, 200000, use_context))
    assert train_bc.check_size(ok, manifest) == 200000
    over = Config.from_dict(find_config(manifest, 200001, use_context))
    with pytest.raises(train_bc.Refused) as e:
        train_bc.check_size(over, manifest)
    assert "200001" in str(e.value)
    # the count is the number of parameters of the model that is built, so the limit and the formula are tested together
    assert sum(p.numel() for p in train_bc.build_model(ok, manifest).parameters()) == 200000


def test_IMP001_baseline_pt_is_written_for_use_context_false_and_loads_with_weights_only(planted, tmp_path):
    out = tmp_path / "out"
    report = run(planted, out, useContext=False, maxEpochs=2)
    saved = torch.load(out / "baseline.pt", weights_only=True)
    assert set(saved) == {"config", "state_dict", "provenance"}
    assert saved["config"]["useContext"] is False and saved["config"] == report["config"]
    assert (
        saved["provenance"]["datasetHash"] == report["datasetHash"] == hashlib.sha256((planted / "manifest.json").read_bytes()).hexdigest()
    )
    assert saved["provenance"]["trainerCommit"] == report["trainerCommit"] and "torch" in saved["provenance"]["libraries"]
    assert any(k.endswith("weight") for k in saved["state_dict"]) and not any(k.startswith("context_encoder") for k in saved["state_dict"])


def test_IMP001_the_report_states_the_tie_convention_and_the_agreement_follows_it(trained, planted):
    assert trained[1]["tieBreak"] == "lowest candidate index"
    # a model with constant logits ties every candidate: top-1 is then the share of decisions whose chosen index is 0
    manifest = dataset.load_manifest(planted)
    model = train_bc.build_model(Config.from_dict(cfg()), manifest)
    with torch.no_grad():
        for p in model.parameters():
            p.zero_()
    data = train_bc.to_data(dataset.load(planted, ("validation",)))
    got = train_bc.metrics(model, data, manifest)
    assert got["top1"] == pytest.approx(float((data.chosen == 0).double().mean()))
    assert got["top3"] == pytest.approx(float((data.chosen < 3).double().mean()))


def test_IMP001_a_non_finite_train_loss_is_refused_even_when_the_validation_loss_looks_fine(planted, tmp_path, monkeypatch):
    monkeypatch.setattr(train_bc, "validation_loss", Scripted([3.0, 2.0, 1.0]))
    with pytest.raises(train_bc.Refused) as e:
        run(planted, tmp_path / "out", lr=1e30, maxEpochs=3)
    assert "train loss" in str(e.value) and re.search(r"\bepoch 1\b", str(e.value))


# ---------------------------------------------------------------------------------------------------- fix round 2: the mask is exactly the candidate count


def test_IMP001_every_pass_of_training_and_evaluation_gets_the_true_mask_of_its_rows(planted, tmp_path, monkeypatch):
    """The mask handed to the network is True on exactly the first n slots of every row, n the decision's real candidate count (a mask that drops a real
    candidate, belongs to another row or is inverted fails here directly, not through the planted rule)."""
    true_n = {}
    for split in ("train", "validation"):
        ds = dataset.load(planted, (split,))
        for i in range(len(ds)):
            true_n[ds.context[i].tobytes()] = int(ds.mask[i].sum())
    assert len(true_n) == 800  # contexts are distinct, so a row is identified by its context
    seen = {"train": 0, "eval": 0, "rows": 0}
    real = train_bc.CandidateScorer.forward

    def spy(self, context, types, numeric, mask):
        assert mask.dtype == torch.bool and mask.shape == types.shape
        for i in range(context.shape[0]):
            n = true_n[context[i].numpy().tobytes()]
            assert int(mask[i].sum()) == n, f"row {i}: the mask has {int(mask[i].sum())} candidates, the decision has {n}"
            assert bool(mask[i, :n].all()) and not bool(mask[i, n:].any())
            seen["rows"] += 1
        seen["train" if self.training else "eval"] += 1
        return real(self, context, types, numeric, mask)

    monkeypatch.setattr(train_bc.CandidateScorer, "forward", spy)
    run(planted, tmp_path / "out", maxEpochs=2)
    assert (
        seen["train"] >= 2 * 19 and seen["eval"] >= 2 and seen["rows"] >= 2 * (600 + 200)
    )  # training batches, the validation passes and the final report passes


# ---------------------------------------------------------------------------------------------------- fix round 2: the train-loss curve is the sample-weighted mean


def test_IMP001_the_epoch_train_loss_is_the_sample_weighted_mean_of_the_per_decision_losses(planted, monkeypatch):
    config = Config.from_dict(
        cfg(maxEpochs=1, batchSize=599, lr=1e-9)
    )  # two batches of 599 and 1 decisions; the weights hardly move in the two steps
    model, tr, va = fresh_model(config, planted)
    train = train_bc.to_data(tr)
    spy = BatchSpy(monkeypatch, train)
    # the per-decision losses of the initial model, one decision at a time in float64 (independent of the batching and of `evaluate`)
    per_decision = []
    with torch.no_grad():
        for i in range(len(tr)):
            n = int(tr.mask[i].sum())
            logits = model(
                torch.from_numpy(tr.context[i : i + 1]),
                torch.from_numpy(tr.types[i : i + 1, :n]),
                torch.from_numpy(tr.numeric[i : i + 1, :n]),
                torch.ones(1, n, dtype=torch.bool),
            )
            per_decision.append(float(-torch.log_softmax(logits[0].double(), 0)[int(tr.chosen[i])]))
    curves = train_bc.fit(model, train, train_bc.to_data(va), config)
    assert [len(b) for b in spy.batches] == [599, 1]
    weighted = float(np.mean(per_decision))
    unweighted = float(np.mean([np.mean([per_decision[i] for i in b]) for b in spy.batches]))
    assert abs(weighted - unweighted) > 1e-3  # the two conventions differ here, so the check can fail
    assert curves["train"][0] == pytest.approx(weighted, abs=1e-5)
