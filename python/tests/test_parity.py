"""The parity generator `asl_rl.parity` (task 4.5, IMP-003): the Python logits of the parity fixture, computed from the exported model JSON ONLY.

The fixture itself (model.json, decisions.json, logits.json) lives in the fork (`packages/bots/test/fixtures/imitation-parity/`), where the TypeScript
forward pass is compared to it. Here: the generator reproduces the torch forward of the trained model (so "the Python logits" are those of the trained
network and not of a third implementation), is deterministic, refuses inputs that do not fit the model, and reproduces the committed `logits.json`.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import torch

from asl_rl import dataset, parity, train_bc

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FIXTURE = REPO / "packages" / "arena" / "test" / "fixtures" / "imitation-fixture"
FORK = Path(os.environ.get("ASL_FORK_DIR", REPO.parents[3] / "open-asl" / ".superpowers" / "wt" / "r5-imitation"))
COMMITTED = FORK / "packages" / "bots" / "test" / "fixtures" / "imitation-parity"
CONFIG = {
    "contextHidden": [16],
    "candidateHidden": [16],
    "embeddingDim": 4,
    "headHidden": [16],
    "lr": 0.01,
    "batchSize": 16,
    "maxEpochs": 3,
    "seed": 0,
}


def f32(x: float) -> float:
    return float(np.float32(x))


def decisions_doc(ds_dir: Path) -> dict:
    """The decisions of the fixture dataset (real featurised positions, float32-exact) in the decisions-file format."""
    out = []
    for s in dataset.iter_samples(ds_dir, ("train", "validation", "test")):
        out.append(
            {
                "scenario": s.scenario,
                "context": [float(x) for x in s.context],
                "candidates": [{"type": int(t), "numeric": [float(x) for x in row]} for t, row in zip(s.types, s.numeric)],
            }
        )
    return {"schema": 1, "decisions": out}


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    d = tmp_path_factory.mktemp("parity")
    train_bc.train(FIXTURE, CONFIG, d / "out")
    doc = json.loads((d / "out" / "model.json").read_text())
    (d / "decisions.json").write_text(json.dumps(decisions_doc(FIXTURE)))
    return d, doc


def generate(d: Path, name: str = "logits.json", model: str | None = None, decisions: str | None = None) -> int:
    return parity.main(
        ["--model", str(model or d / "out" / "model.json"), "--decisions", str(decisions or d / "decisions.json"), "--out", str(d / name)]
    )


def torch_logits(doc: dict, decisions: list[dict], dtype: torch.dtype = torch.float32) -> list[list[float]]:
    """The logits of the torch CandidateScorer rebuilt from the exported JSON, one decision at a time (eval mode, no padding)."""
    model = train_bc.load_exported(doc).to(dtype).eval()
    out = []
    with torch.no_grad():
        for dec in decisions:
            n = len(dec["candidates"])
            ctx = torch.tensor([dec["context"]], dtype=dtype)
            types = torch.tensor([[c["type"] for c in dec["candidates"]]], dtype=torch.int64)
            num = torch.tensor([[c["numeric"] for c in dec["candidates"]]], dtype=dtype)
            out.append(model(ctx, types, num, torch.ones(1, n, dtype=torch.bool))[0].tolist())
    return out


# ---------------------------------------------------------------------------------------------------- parity with the torch forward


def test_IMP003_the_generator_reproduces_the_torch_forward_of_the_trained_model_within_1e6(trained):
    d, doc = trained
    assert generate(d) == 0
    got = json.loads((d / "logits.json").read_text())["logits"]
    decisions = json.loads((d / "decisions.json").read_text())["decisions"]
    want = torch_logits(doc, decisions)
    assert len(got) == len(want) == 60
    assert [len(g) for g in got] == [len(w) for w in want] and max(len(g) for g in got) > 2  # several candidate counts
    worst = max(abs(g - w) for gs, ws in zip(got, want) for g, w in zip(gs, ws))
    assert worst < 1e-6, worst
    # the network is not degenerate: the logits differ from candidate to candidate and from decision to decision
    assert sum(1 for gs in got if max(gs) - min(gs) > 1e-3) > 30
    assert len({round(x, 6) for gs in got for x in gs}) > 100


def test_IMP003_the_logits_file_carries_float32_exact_numbers_and_the_hashes_of_its_inputs(trained):
    import hashlib

    d, _ = trained
    assert generate(d) == 0
    doc = json.loads((d / "logits.json").read_text())
    assert doc["schema"] == 1 and doc["count"] == 60 and len(doc["logits"]) == 60
    assert doc["modelSha256"] == hashlib.sha256((d / "out" / "model.json").read_bytes()).hexdigest()
    assert doc["decisionsSha256"] == hashlib.sha256((d / "decisions.json").read_bytes()).hexdigest()
    assert all(f32(x) == x for gs in doc["logits"] for x in gs)


def test_IMP003_the_output_is_deterministic_byte_for_byte(trained):
    d, _ = trained
    assert generate(d, "a.json") == 0 and generate(d, "b.json") == 0
    assert (d / "a.json").read_bytes() == (d / "b.json").read_bytes()


def test_IMP003_the_generator_needs_only_numpy_the_network_is_rebuilt_from_the_json(trained):
    d, _ = trained
    code = (
        "import sys, asl_rl.parity as p;"
        f"rc = p.main(['--model', {str(d / 'out' / 'model.json')!r}, '--decisions', {str(d / 'decisions.json')!r}, '--out', {str(d / 'cli.json')!r}]);"
        "assert rc == 0 and 'torch' not in sys.modules and 'asl_rl.model' not in sys.modules and 'asl_rl.train_bc' not in sys.modules"
    )
    res = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=PYDIR, check=False, timeout=120)
    assert res.returncode == 0, res.stderr
    assert generate(d, "same.json") == 0 and (d / "cli.json").read_bytes() == (d / "same.json").read_bytes()


def test_IMP003_the_command_line_entry_point_works(trained):
    d, _ = trained
    res = subprocess.run(
        [
            sys.executable,
            "-m",
            "asl_rl.parity",
            "--model",
            str(d / "out" / "model.json"),
            "--decisions",
            str(d / "decisions.json"),
            "--out",
            str(d / "m.json"),
        ],
        capture_output=True,
        text=True,
        cwd=PYDIR,
        check=False,
        timeout=120,
    )
    assert res.returncode == 0, res.stderr
    assert generate(d, "same.json") == 0 and (d / "m.json").read_bytes() == (d / "same.json").read_bytes()


# ---------------------------------------------------------------------------------------------------- refusals


def refused(trained, tmp_path, mutate, capsys, expect: str) -> None:
    d, _ = trained
    (d / "never.json").unlink(missing_ok=True)
    doc = json.loads((d / "decisions.json").read_text())
    mutate(doc)
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps(doc))
    assert generate(d, "never.json", decisions=str(bad)) == 2
    err = capsys.readouterr().err
    assert err.startswith("parity: refused: ") and expect in err, err
    assert not (d / "never.json").exists()


def test_IMP003_a_context_of_the_wrong_width_is_refused(trained, tmp_path, capsys):
    refused(trained, tmp_path, lambda doc: doc["decisions"][3]["context"].pop(), capsys, "decision 3")
    refused(trained, tmp_path, lambda doc: doc["decisions"][4]["context"].append(0.0), capsys, "context")


def test_IMP003_a_candidate_vector_of_the_wrong_width_is_refused(trained, tmp_path, capsys):
    refused(trained, tmp_path, lambda doc: doc["decisions"][5]["candidates"][1]["numeric"].pop(), capsys, "decision 5")
    refused(trained, tmp_path, lambda doc: doc["decisions"][6]["candidates"][0]["numeric"].append(1.0), capsys, "candidate 0")


@pytest.mark.parametrize("bad", [65, 1000, -1, 1.5, "3", True, None])  # the vocabulary has 65 types
def test_IMP003_an_unknown_action_type_index_is_refused(trained, tmp_path, capsys, bad):
    def mutate(doc):
        doc["decisions"][2]["candidates"][1]["type"] = bad

    refused(trained, tmp_path, mutate, capsys, "type")


@pytest.mark.parametrize("bad", [0.1, 1e-50, 3.4e39, 1.0000001])
def test_IMP003_a_number_that_is_not_float32_exact_is_refused(trained, tmp_path, capsys, bad):
    def mutate(doc):
        doc["decisions"][7]["candidates"][0]["numeric"][2] = bad

    refused(trained, tmp_path, mutate, capsys, "float32")
    refused(trained, tmp_path, lambda doc: doc["decisions"][7]["context"].__setitem__(1, bad), capsys, "float32")


def test_IMP003_a_non_finite_or_non_numeric_value_is_refused(trained, tmp_path, capsys):
    d, _ = trained
    text = (d / "decisions.json").read_text()
    bad = tmp_path / "nan.json"
    bad.write_text(text.replace('"context": [', '"context": [NaN, ', 1))
    assert generate(d, "never.json", decisions=str(bad)) == 2
    assert "parity: refused: " in capsys.readouterr().err
    refused(trained, tmp_path, lambda doc: doc["decisions"][1]["context"].__setitem__(0, "0"), capsys, "context")
    refused(trained, tmp_path, lambda doc: doc["decisions"][1]["context"].__setitem__(0, True), capsys, "context")


def test_IMP003_an_unreadable_or_malformed_input_is_refused_with_a_message(trained, tmp_path, capsys):
    d, _ = trained
    assert generate(d, "never.json", decisions=str(tmp_path / "missing.json")) == 2
    assert "parity: refused: " in capsys.readouterr().err
    junk = tmp_path / "junk.json"
    junk.write_text("{")
    assert generate(d, "never.json", decisions=str(junk)) == 2
    assert "not valid JSON" in capsys.readouterr().err
    assert generate(d, "never.json", model=str(junk)) == 2
    assert "not valid JSON" in capsys.readouterr().err
    refused(trained, tmp_path, lambda doc: doc.pop("decisions"), capsys, "decisions")


def test_IMP003_a_model_whose_tensor_does_not_fit_its_architecture_is_refused(trained, tmp_path, capsys):
    d, _ = trained
    (d / "never.json").unlink(missing_ok=True)
    doc = json.loads((d / "out" / "model.json").read_text())
    doc["weights"]["head.0.weight"]["data"].pop()
    bad = tmp_path / "model.json"
    bad.write_text(json.dumps(doc))
    assert generate(d, "never.json", model=str(bad)) == 2
    assert "head.0.weight" in capsys.readouterr().err and not (d / "never.json").exists()


# ---------------------------------------------------------------------------------------------------- the committed fixture


needs_fork = pytest.mark.skipif(
    not (COMMITTED / "logits.json").is_file(), reason="the fork checkout with the parity fixture is not available (set ASL_FORK_DIR)"
)


@needs_fork
def test_IMP003_the_committed_logits_equal_what_the_generator_produces_from_the_committed_model_and_decisions(tmp_path):
    out = tmp_path / "logits.json"
    rc = parity.main(["--model", str(COMMITTED / "model.json"), "--decisions", str(COMMITTED / "decisions.json"), "--out", str(out)])
    assert rc == 0
    assert out.read_bytes() == (COMMITTED / "logits.json").read_bytes(), "regenerate it (python/README.md, parity fixture)"


@needs_fork
def test_IMP003_the_committed_fixture_is_not_degenerate_every_normalised_input_and_every_logit_is_below_1e3():
    """Guards the fixture itself: a model whose training data left features at the floored std divides play-time values by ~1e-6 (inputs ~1e6, logits ~1e3), where float32 cannot resolve a 1e-4 parity."""
    doc = json.loads((COMMITTED / "model.json").read_text())
    decisions = json.loads((COMMITTED / "decisions.json").read_text())["decisions"]
    logits = json.loads((COMMITTED / "logits.json").read_text())["logits"]
    n = doc["normalization"]

    def z(rows, which):
        mean, std = np.array(n[which]["mean"]), np.maximum(np.array(n[which]["std"]), 1e-6)
        return float(np.abs((np.array(rows) - mean) / std).max())

    max_z = max(z([d["context"] for d in decisions], "context"), z([c["numeric"] for d in decisions for c in d["candidates"]], "candidate"))
    max_logit = max(abs(x) for row in logits for x in row)
    print(f"fixture scale: max |normalised input| = {max_z:.2f}, max |logit| = {max_logit:.3f}")
    assert max_z < 1e3, max_z
    assert max_logit < 1e3, max_logit
    assert min(n["context"]["std"]) >= 0.01 and min(n["candidate"]["std"]) >= 0.01  # the trainer's stdFloor


# torch float32 forward vs the committed logits: measured 1.43e-6 on the development machine (float32 accumulation over inputs of up to ~260 sigma); 1e-5 leaves
# a margin of about 7x for another CPU / BLAS build and is still 1e4 times below the smallest effect of any forward-pass mutation seen (>= 0.05)
F32_TOL = 1e-5


def assert_logits_close(got: list[list[float]], want: list[list[float]], atol: float) -> float:
    """Asserts every logit of `want` is within `atol` (absolute) of `got`; returns the largest difference."""
    assert [len(g) for g in got] == [len(w) for w in want]
    worst = 0.0
    for gs, ws in zip(got, want):
        for g, w in zip(gs, ws):
            assert abs(g - w) <= atol, (g, w)
            worst = max(worst, abs(g - w))
    return worst


def test_IMP003_the_float32_tolerance_is_pinned_one_perturbed_logit_of_2e5_fails_it():
    got = [[0.5, -1.25, 3.0], [2.0, 2.5]]
    assert assert_logits_close(got, got, F32_TOL) == 0.0
    assert assert_logits_close(got, [[0.5 + 4e-6, -1.25, 3.0], [2.0, 2.5]], F32_TOL) == pytest.approx(4e-6)  # float32-scale noise passes
    for r, c in ((0, 1), (1, 0)):
        bad = [list(row) for row in got]
        bad[r][c] += 2e-5
        with pytest.raises(AssertionError):
            assert_logits_close(got, bad, F32_TOL)


@needs_fork
def test_IMP003_the_committed_logits_are_those_of_the_torch_forward_of_the_committed_model():
    """torch float32 forward (the trained model as it runs) within `F32_TOL` of the committed logits, and the float64 forward of the same module within one float32
    ulp (the committed logits are float64 arithmetic rounded to float32)."""
    doc = json.loads((COMMITTED / "model.json").read_text())
    decisions = json.loads((COMMITTED / "decisions.json").read_text())["decisions"]
    got = json.loads((COMMITTED / "logits.json").read_text())["logits"]
    assert len(got) == len(decisions) >= 200
    f64 = torch_logits(doc, decisions, torch.float64)
    for gs, a in zip(got, f64):
        for g, x in zip(gs, a):
            assert abs(x - g) <= abs(float(np.spacing(np.float32(g)))), (g, x)
    worst32 = assert_logits_close(got, torch_logits(doc, decisions, torch.float32), F32_TOL)
    print(f"torch float32 vs committed logits: max abs diff {worst32:.3e}")


@needs_fork
def test_IMP003_config_json_is_the_configuration_the_model_was_trained_with():
    doc = json.loads((COMMITTED / "model.json").read_text())
    assert json.loads((COMMITTED / "config.json").read_text()) == doc["provenance"]["config"]


# ---------------------------------------------------------------------------------------------------- the format floor of the normalisation


def test_IMP003_the_normalisation_divides_by_max_std_and_the_format_floor_1e6():
    x, mean = np.array([1.0, 1.0, 1.0, 5.0]), np.array([0.0, 0.0, 0.0, 2.0])
    z = parity.normalise(x, mean, np.array([0.0, 1e-9, 1e-6, 0.5]))
    assert z[0] == pytest.approx(1e6, rel=1e-12) and z[1] == pytest.approx(1e6, rel=1e-12)  # a std below the format floor is floored
    assert z[2] == pytest.approx(1e6, rel=1e-12) and z[3] == pytest.approx(6.0)  # at the floor, and above it, unchanged
    assert parity.STD_FLOOR == 1e-6


def test_IMP003_a_stored_std_below_the_format_floor_scores_as_the_floor_end_to_end(trained):
    """A hand-built model (only float32-exactness is checked here) with std 0 / 1e-9 gives the logits of std 1e-6."""
    d, doc = trained
    dec = json.loads((d / "decisions.json").read_text())["decisions"][:5]

    def logits(std_ctx: float, std_cand: float):
        m = json.loads(json.dumps(doc))
        m["normalization"]["context"]["std"][0] = std_ctx
        m["normalization"]["candidate"]["std"][0] = std_cand
        return parity.score_decisions(parity.Network(m), {"decisions": dec})

    assert logits(0.0, f32(1e-9)) == logits(f32(1e-6), f32(1e-6)) and logits(0.0, 0.0) == logits(f32(1e-6), f32(1e-6))
