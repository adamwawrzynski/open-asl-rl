"""The parity generator `asl_rl.parity` for a policy-value model (R6, PPO-001) and the committed policy-value parity fixture of the fork.

The generator computes the logits AND the value from the exported JSON only (numpy float64), and writes a `values` array next to the logits only when the model has
a value head: the output for a model without one is byte-identical to what it was before. The committed fixture
(`packages/bots/test/fixtures/imitation-parity-value/` of the fork) is scored by the TypeScript combined forward in the fork; here it must be what the generator writes
from its model and decisions.
"""

import copy
import hashlib
import json
import os
from pathlib import Path

import numpy as np
import pytest
import torch
from test_policy_value import C, K, T, exported

from asl_rl import parity, train_bc

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FORK = Path(os.environ.get("ASL_FORK_DIR_R6", REPO.parents[3] / "open-asl" / ".superpowers" / "wt" / "r6-ppo"))
FIXTURES = FORK / "packages" / "bots" / "test" / "fixtures"
COMMITTED = FIXTURES / "imitation-parity-value"
V2 = FIXTURES / "imitation-parity-v2"

needs_fixture = pytest.mark.skipif(
    not (COMMITTED / "logits.json").is_file(),
    reason="the fork checkout with the policy-value parity fixture is not available (set ASL_FORK_DIR_R6)",
)


def decisions_doc(n_decisions: int = 4, seed: int = 3) -> dict:
    rng = np.random.default_rng(seed)
    f = lambda n: [float(np.float32(x)) for x in rng.normal(size=n)]
    return {
        "decisions": [
            {"context": f(C), "candidates": [{"type": int(rng.integers(0, T)), "numeric": f(K)} for _ in range(int(rng.integers(1, 5)))]}
            for _ in range(n_decisions)
        ]
    }


def run_cli(tmp_path: Path, model: dict, dec: dict) -> dict:
    (tmp_path / "m.json").write_text(json.dumps(model))
    (tmp_path / "d.json").write_text(json.dumps(dec))
    out = tmp_path / "l.json"
    assert parity.main(["--model", str(tmp_path / "m.json"), "--decisions", str(tmp_path / "d.json"), "--out", str(out)]) == 0
    return json.loads(out.read_text())


def test_PPO001_a_model_with_a_value_head_gets_one_value_per_decision_matching_the_torch_forward_within_1e6(tmp_path):
    _, doc = exported([6, 4])
    dec = decisions_doc()
    out = run_cli(tmp_path, doc, dec)
    assert out["count"] == 4 and len(out["values"]) == 4
    assert all(float(np.float32(v)) == v for v in out["values"])  # float32-exact, round-trips
    model = train_bc.load_exported(doc).double().eval()
    with torch.no_grad():
        for g, v, d in zip(out["logits"], out["values"], dec["decisions"]):
            n = len(d["candidates"])
            logits, value = model.forward_policy_value(
                torch.tensor([d["context"]], dtype=torch.float64),
                torch.tensor([[c["type"] for c in d["candidates"]]]),
                torch.tensor([[c["numeric"] for c in d["candidates"]]], dtype=torch.float64),
                torch.ones(1, n, dtype=torch.bool),
            )
            assert max(abs(a - b) for a, b in zip(g, logits[0].tolist())) < 1e-6
            assert abs(v - value.item()) < 1e-6
    assert len({round(v, 6) for v in out["values"]}) > 1  # not degenerate


def test_PPO001_the_value_is_computed_from_the_json_only_and_depends_on_the_context_not_on_the_candidates():
    _, doc = exported([6, 4])
    net = parity.Network(doc)
    dec = decisions_doc()
    base = parity.score(net, dec)
    assert base[1] is not None and len(base[1]) == 4
    other = copy.deepcopy(dec)
    for d in other["decisions"]:
        d["candidates"] = d["candidates"][:1]  # another candidate set for the same contexts
    assert parity.score(net, other)[1] == base[1]
    bumped = copy.deepcopy(doc)
    bumped["value"]["layers"][-1]["bias"][0] = float(np.float32(bumped["value"]["layers"][-1]["bias"][0] + 1.0))
    moved = parity.score(parity.Network(bumped), dec)
    assert moved[0] == base[0]  # the logits do not read the value head
    assert all(abs(a - b - 1.0) < 1e-5 for a, b in zip(moved[1], base[1]))


def test_PPO001_a_decision_without_candidates_still_has_a_value():
    _, doc = exported([4])
    dec = {"decisions": [{"context": decisions_doc()["decisions"][0]["context"], "candidates": []}]}
    logits, values = parity.score(parity.Network(doc), dec)
    assert logits == [[]] and values is not None and np.isfinite(values[0])


def test_PPO001_a_model_without_a_head_writes_no_values_key_and_the_same_bytes_as_before(tmp_path):
    _, doc = exported(None)
    dec = decisions_doc()
    out = run_cli(tmp_path, doc, dec)
    assert list(out) == ["schema", "count", "modelSha256", "decisionsSha256", "logits"]
    assert parity.score(parity.Network(doc), dec)[1] is None
    # and the logits are those the generator wrote for this model before the value head existed (score_decisions is the old entry point)
    assert out["logits"] == parity.score_decisions(parity.Network(doc), dec)


def test_PPO001_the_value_head_does_not_change_the_logits_of_the_generator(tmp_path):
    _, plain = exported(None)
    _, headed = exported([6, 4])
    dec = decisions_doc()
    assert run_cli(tmp_path, plain, dec)["logits"] == run_cli(tmp_path, headed, dec)["logits"]


def test_PPO001_the_output_names_the_model_and_decisions_hashes_and_is_deterministic(tmp_path):
    _, doc = exported([6, 4])
    dec = decisions_doc()
    out = run_cli(tmp_path, doc, dec)
    assert out["modelSha256"] == hashlib.sha256((tmp_path / "m.json").read_bytes()).hexdigest()
    first = (tmp_path / "l.json").read_bytes()
    run_cli(tmp_path, doc, dec)
    assert (tmp_path / "l.json").read_bytes() == first
    assert list(out) == ["schema", "count", "modelSha256", "decisionsSha256", "logits", "values"]


@pytest.mark.parametrize(
    "mutate, match",
    [
        (lambda v: v.update(hidden="3"), r"value\.hidden"),
        (lambda v: v.update(hidden=[6, 0]), r"value\.hidden"),
        (lambda v: v.update(hidden=[6]), r"value\.layers has 3 layers, expected 2"),
        (lambda v: v.update(layers=[]), r"value\.layers"),
        (lambda v: v["layers"][0]["weights"].pop(), r"value\.layers\[0\]\.weights has 5 rows, expected 6"),
        (lambda v: v["layers"][0]["weights"][2].pop(), r"value\.layers\[0\]\.weights\[2\] has length 7, expected 8"),
        (lambda v: v["layers"][1]["bias"].pop(), r"value\.layers\[1\]\.bias has length 3, expected 4"),
        (lambda v: v["layers"][2]["weights"].append([0.0] * 4), r"value\.layers\[2\]\.weights has 2 rows, expected 1"),
        (lambda v: v["layers"][0]["weights"][1].__setitem__(0, 0.1), r"value\.layers\[0\]\.weights\[1\]\[0\].*float32"),
        (lambda v: v["layers"][0]["bias"].__setitem__(0, None), r"value\.layers\[0\]\.bias\[0\] is not a number"),
        (lambda v: v["layers"].__setitem__(0, 5), r"value\.layers\[0\] must be an object"),
    ],
)
def test_PPO001_a_malformed_value_section_is_refused_naming_the_path(mutate, match):
    _, doc = exported([6, 4])
    bad = copy.deepcopy(doc)
    mutate(bad["value"])
    with pytest.raises(parity.ParityError, match=match):
        parity.Network(bad)


@pytest.mark.parametrize("bad", [None, 3, [1], "x"])
def test_PPO001_a_value_that_is_not_an_object_is_refused(bad):
    _, doc = exported([6, 4])
    doc = copy.deepcopy(doc)
    doc["value"] = bad
    with pytest.raises(parity.ParityError, match="value must be an object"):
        parity.Network(doc)


def test_PPO001_a_refused_model_writes_nothing(tmp_path):
    _, doc = exported([6, 4])
    doc["value"]["layers"][0]["bias"].pop()
    (tmp_path / "m.json").write_text(json.dumps(doc))
    (tmp_path / "d.json").write_text(json.dumps(decisions_doc()))
    assert (
        parity.main(["--model", str(tmp_path / "m.json"), "--decisions", str(tmp_path / "d.json"), "--out", str(tmp_path / "l.json")]) == 2
    )
    assert not (tmp_path / "l.json").exists()


# ---------------------------------------------------------------------------------------------------- the committed fixture


@pytest.mark.skipif(not (V2 / "logits.json").is_file(), reason="the fork checkout is not available (set ASL_FORK_DIR_R6)")
def test_PPO001_the_schema_2_fixture_without_a_head_is_still_reproduced_byte_for_byte(tmp_path):
    out = tmp_path / "logits.json"
    assert parity.main(["--model", str(V2 / "model.json"), "--decisions", str(V2 / "decisions.json"), "--out", str(out)]) == 0
    assert out.read_bytes() == (V2 / "logits.json").read_bytes()


@needs_fixture
def test_PPO001_the_committed_values_and_logits_equal_what_the_generator_produces_from_the_committed_model_and_decisions(tmp_path):
    out = tmp_path / "logits.json"
    assert parity.main(["--model", str(COMMITTED / "model.json"), "--decisions", str(COMMITTED / "decisions.json"), "--out", str(out)]) == 0
    assert out.read_bytes() == (COMMITTED / "logits.json").read_bytes(), "regenerate it (python/README.md, policy-value parity fixture)"


@needs_fixture
def test_PPO001_the_committed_fixture_is_a_schema_2_policy_value_model_with_the_decisions_of_the_schema_2_fixture():
    doc = json.loads((COMMITTED / "model.json").read_text())
    decisions = json.loads((COMMITTED / "decisions.json").read_text())
    assert doc["featureSchema"] == 2 and doc["value"]["hidden"] and len(doc["value"]["layers"]) == len(doc["value"]["hidden"]) + 1
    assert decisions == json.loads((V2 / "decisions.json").read_text())  # the same decisions, byte for byte after parsing
    got = json.loads((COMMITTED / "logits.json").read_text())
    assert got["count"] == len(decisions["decisions"]) == len(got["values"])
    assert len({round(v, 6) for v in got["values"]}) > len(got["values"]) // 2  # not degenerate
    assert len({round(x, 6) for r in got["logits"] for x in r}) > 20


@needs_fixture
def test_PPO001_the_committed_values_and_logits_are_those_of_the_torch_forward_of_the_committed_model():
    doc = json.loads((COMMITTED / "model.json").read_text())
    decisions = json.loads((COMMITTED / "decisions.json").read_text())["decisions"]
    got = json.loads((COMMITTED / "logits.json").read_text())
    model = train_bc.load_exported(doc).eval()
    worst = 0.0
    with torch.no_grad():
        for g, v, d in zip(got["logits"], got["values"], decisions):
            n = len(d["candidates"])
            logits, value = model.forward_policy_value(
                torch.tensor([d["context"]]),
                torch.tensor([[c["type"] for c in d["candidates"]]]),
                torch.tensor([[c["numeric"] for c in d["candidates"]]]),
                torch.ones(1, n, dtype=torch.bool),
            )
            worst = max(worst, abs(v - value.item()), max(abs(a - b) for a, b in zip(g, logits[0].tolist())))
    print(f"torch float32 vs committed policy-value logits and values: max abs diff {worst:.3e}")
    assert worst < 1e-5, worst


# ---------------------------------------------------------------------------------------------------- the generator of the fixture model


@pytest.mark.skipif(not (V2 / "decisions.json").is_file(), reason="the fork checkout is not available (set ASL_FORK_DIR_R6)")
def test_PPO001_the_fixture_generator_builds_a_deterministic_policy_value_model_the_real_loader_accepts(tmp_path):
    import subprocess

    from parity_value_fixture import build_fixture, untrained

    a, b = tmp_path / "a", tmp_path / "b"
    build_fixture(V2 / "decisions.json", a)
    build_fixture(V2 / "decisions.json", b)
    assert (a / "model.json").read_bytes() == (b / "model.json").read_bytes()
    doc = json.loads((a / "model.json").read_text())
    cfg = json.loads((a / "config.json").read_text())
    assert doc["featureSchema"] == 2 and doc["value"]["hidden"] == cfg["valueHidden"] and doc["provenance"]["config"] == cfg["config"]
    assert len(doc["contextFeatureNames"]) == 52 and len(doc["candidateFeatureNames"]) == 33
    # the value layers were trained: not the initial draws, not all zero
    init = train_bc.export_model(untrained(V2 / "decisions.json"), json.loads((V2 / "model.json").read_text()), {})
    assert init["value"] != doc["value"] and any(x != 0 for row in doc["value"]["layers"][0]["weights"] for x in row)
    tsx = FORK / "node_modules" / ".bin" / "tsx"
    if tsx.is_file():
        res = subprocess.run(
            [str(tsx), str(PYDIR / "tests" / "load_model.mts"), str(FORK), str(a / "model.json")],
            capture_output=True,
            text=True,
            check=False,
            cwd=FORK,
            timeout=120,
        )
        assert res.returncode == 0, res.stderr
