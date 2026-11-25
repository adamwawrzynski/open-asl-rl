"""The behaviour-cloning trainer `asl_rl.train_bc` (task 4.3, IMP-001, IMP-005): planted rule, determinism, test split untouched, early stopping, size limit, export, report, CLI."""

import copy
import dataclasses
import hashlib
import json
import os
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
    ctx_mean, ctx_std, _, cand_std = train_bc.compute_normalization(dataset.load(d, ("train",)))
    assert (ctx_std >= 1e-6).all() and ctx_std.dtype == np.float32
    const = dataset.load(d, ("train",))
    const = dataclasses.replace(const, context=np.zeros_like(const.context))
    _, std, _, _ = train_bc.compute_normalization(const)
    assert (std == train_bc.STD_FLOOR_F32).all() and float(train_bc.STD_FLOOR_F32) >= 1e-6 > float(
        np.nextafter(train_bc.STD_FLOOR_F32, np.float32(0))
    )
    assert ctx_mean.dtype == np.float32 and cand_std.dtype == np.float32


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
