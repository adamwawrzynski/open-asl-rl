"""The policy-value network (R6, PPO-001, Python part): the optional value head of `CandidateScorer`, its export, and the round trip through the real loader of the fork.

The no-head network is the R5/R5b network EXACTLY (parameter names, initial values, logits); the head is a relu MLP over the output of the context encoder.
"""

import copy
import hashlib
import json
import os
import subprocess
from pathlib import Path

import numpy as np
import pytest
import torch
from test_model import C, K, T, make_batch
from test_model import make_model as make_plain

from asl_rl import train_bc
from asl_rl.model import CandidateScorer, Config, count_weights

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FORK = Path(os.environ.get("ASL_FORK_DIR_R6", REPO.parents[3] / "open-asl" / ".superpowers" / "wt" / "r6-ppo"))
TSX = FORK / "node_modules" / ".bin" / "tsx"

BASE = {"contextHidden": [8], "candidateHidden": [8], "embeddingDim": 3, "headHidden": [8], "seed": 0}


def make_model(value_hidden=None, **cfg) -> CandidateScorer:
    torch.manual_seed(1)
    return CandidateScorer(Config.from_dict({**BASE, **cfg}), C, K, T, value_hidden=value_hidden)


# The values below were printed by the unchanged code (before the value head existed): the R5/R5b network of `make_plain` on the batch `make_batch([3, 2], 3, seed=5)`.
NO_HEAD_KEYS = [
    "norm_context_mean",
    "norm_context_std",
    "norm_candidate_mean",
    "norm_candidate_std",
    "context_encoder.0.weight",
    "context_encoder.0.bias",
    "type_embedding.weight",
    "candidate_encoder.0.weight",
    "candidate_encoder.0.bias",
    "head.0.weight",
    "head.0.bias",
    "head.1.weight",
    "head.1.bias",
]
NO_HEAD_STATE_SHA256 = "422c17e27861acb2788c31a18e69ef5e3f2430db91306e3b29065b8b016da805"
NO_HEAD_LOGITS = [
    [-0.294480562210083, -0.14344404637813568, -0.26272404193878174],
    [-0.2846594750881195, -0.3007374107837677, float("-inf")],
]


def state_sha256(m: torch.nn.Module) -> str:
    h = hashlib.sha256()
    for k, v in m.state_dict().items():
        h.update(k.encode())
        h.update(v.detach().numpy().tobytes())
    return h.hexdigest()


def test_PPO001_without_a_head_the_network_is_the_r5_network_exactly_keys_draws_and_logits():
    for m in (make_plain(), make_model()):  # no argument, and value_hidden=None
        assert list(m.state_dict().keys()) == NO_HEAD_KEYS
        assert state_sha256(m) == NO_HEAD_STATE_SHA256
        assert m.value_head is None
        ctx, ty, nu, mask, _ = make_batch([3, 2], 3, seed=5)
        with torch.no_grad():
            out = m(ctx, ty, nu, mask)
        np.testing.assert_allclose(out.numpy(), np.array(NO_HEAD_LOGITS, dtype=np.float32), rtol=0, atol=1e-7)


def test_PPO001_adding_a_head_leaves_the_policy_parameters_and_logits_unchanged():
    plain, headed = make_model(), make_model([6, 4])
    assert [k for k in headed.state_dict() if not k.startswith("value_head")] == NO_HEAD_KEYS
    for k in NO_HEAD_KEYS:
        assert torch.equal(plain.state_dict()[k], headed.state_dict()[k]), (
            k
        )  # the head is created after every policy parameter: same random draws
    ctx, ty, nu, mask, _ = make_batch([3, 2], 3, seed=5)
    with torch.no_grad():
        assert torch.equal(plain(ctx, ty, nu, mask), headed(ctx, ty, nu, mask))
        logits, _ = headed.forward_policy_value(ctx, ty, nu, mask)
        assert torch.equal(logits, plain(ctx, ty, nu, mask))


def test_PPO001_with_a_head_the_shapes_are_logits_b_by_m_and_one_value_per_decision():
    m = make_model([6, 4])
    ctx, ty, nu, mask, _ = make_batch([3, 2, 4], 4, seed=2)
    logits, value = m.forward_policy_value(ctx, ty, nu, mask)
    assert logits.shape == (3, 4) and value.shape == (3,)
    assert torch.isinf(logits[~mask]).all() and torch.isfinite(logits[mask]).all() and torch.isfinite(value).all()
    assert [tuple(layer.weight.shape) for layer in m.value_head] == [(6, 8), (4, 6), (1, 4)]  # on the 8 wide context embedding
    assert m.value_hidden == [6, 4]


def test_PPO001_an_empty_value_hidden_is_a_linear_head_and_without_a_context_encoder_a_head_is_refused():
    m = make_model([])
    assert [tuple(layer.weight.shape) for layer in m.value_head] == [(1, 8)]
    with pytest.raises(ValueError, match="useContext"):
        make_model([4], useContext=False)
    with pytest.raises(ValueError, match="value_hidden"):
        make_model([0])


def test_PPO001_a_model_without_a_head_has_no_policy_value_pass():
    ctx, ty, nu, mask, _ = make_batch([3, 2], 3)
    with pytest.raises(RuntimeError, match="value head"):
        make_model().forward_policy_value(ctx, ty, nu, mask)


def test_PPO001_the_value_depends_on_the_context_only_not_on_the_candidates_or_the_padding():
    m = make_model([6, 4]).eval()
    ctx, ty, nu, mask, _ = make_batch([3, 3], 3, seed=4)
    _, v = m.forward_policy_value(ctx, ty, nu, mask)
    # a different candidate set for the same contexts: other candidates, fewer of them, a wider padding with junk
    ctx2, ty2, nu2, mask2, _ = make_batch([1, 2], 5, seed=9)
    nu2[~mask2] = 1e6
    _, v2 = m.forward_policy_value(ctx, ty2, nu2, mask2)
    assert torch.equal(v, v2)
    _, v3 = m.forward_policy_value(ctx2, ty, nu, mask)  # another context moves it
    assert not torch.allclose(v, v3)
    _, v4 = m.forward_policy_value(ctx[:1], ty[:1], nu[:1], mask[:1])  # one decision alone, as in a batch of one
    assert torch.allclose(v[:1], v4, atol=1e-6)


def test_PPO001_the_context_encoder_is_run_once_for_the_two_heads(monkeypatch):
    m = make_model([6, 4])
    calls = []
    for layer in m.context_encoder:
        layer.register_forward_hook(lambda mod, inp, out: calls.append(1))
    ctx, ty, nu, mask, _ = make_batch([3, 2], 3)
    m.forward_policy_value(ctx, ty, nu, mask)
    assert len(calls) == len(m.context_encoder)  # one pass: not twice


def test_PPO001_the_gradient_of_the_value_reaches_the_context_encoder_and_not_the_candidate_side():
    m = make_model([6, 4])
    ctx, ty, nu, mask, _ = make_batch([3, 2], 3, seed=7)
    _, value = m.forward_policy_value(ctx, ty, nu, mask)
    value.sum().backward()
    grad = lambda mod: [p.grad for p in mod.parameters()]
    assert all(g is not None and g.abs().sum() > 0 for g in grad(m.context_encoder))
    assert all(g is not None and g.abs().sum() > 0 for g in grad(m.value_head))
    for part in (m.candidate_encoder, m.type_embedding, m.head):
        assert all(g is None for g in grad(part)), part  # no path from the value to the candidate side or the policy head


def test_PPO001_the_policy_loss_does_not_touch_the_value_head():
    m = make_model([6, 4])
    ctx, ty, nu, mask, ch = make_batch([3, 2], 3, seed=7)
    m.loss(ctx, ty, nu, mask, ch).backward()
    assert all(p.grad is None for p in m.value_head.parameters())


def test_PPO001_count_weights_includes_the_value_head():
    cfg = Config.from_dict(BASE)
    plain = count_weights(cfg, C, K, T)
    assert count_weights(cfg, C, K, T, value_hidden=[6, 4]) == plain + (6 * 8 + 6) + (4 * 6 + 4) + (1 * 4 + 1)
    assert count_weights(cfg, C, K, T, value_hidden=None) == plain
    assert sum(p.numel() for p in make_model([6, 4]).parameters()) == count_weights(
        cfg, C, K, T, value_hidden=[6, 4]
    )  # every parameter, embedding included


# ---------------------------------------------------------------------------------------------------- export


def manifest_for(m: CandidateScorer) -> dict:
    from test_dataset import MANIFEST

    return {
        "featureSchema": 1,
        "actionTypes": MANIFEST["actionTypes"][:T],
        "contextFeatureNames": [f"c{i}" for i in range(m.context_dim)],
        "candidateFeatureNames": [f"k{i}" for i in range(m.numeric_dim)],
    }


def exported(value_hidden) -> tuple[CandidateScorer, dict]:
    m = make_model(value_hidden)
    g = torch.Generator().manual_seed(3)
    m.set_normalization(
        torch.randn(C, generator=g), torch.rand(C, generator=g) + 0.5, torch.randn(K, generator=g), torch.rand(K, generator=g) + 0.5
    )
    return m, train_bc.export_model(m, manifest_for(m), {"note": "test"})


def test_PPO001_the_export_of_a_model_without_a_head_has_no_value_key_and_is_the_r5_document():
    _, doc = exported(None)
    assert "value" not in doc
    assert list(doc) == [
        "schema",
        "featureSchema",
        "actionTypes",
        "contextFeatureNames",
        "candidateFeatureNames",
        "normalization",
        "architecture",
        "weights",
        "provenance",
    ]
    assert "value" not in doc["architecture"]


def test_PPO001_the_export_with_a_head_writes_the_value_section_in_the_nested_rows_layout_of_the_loader():
    m, doc = exported([6, 4])
    assert list(doc)[-2:] == ["value", "provenance"] and doc["value"]["hidden"] == [6, 4]
    layers = doc["value"]["layers"]
    assert [(len(layer["weights"]), len(layer["weights"][0]), len(layer["bias"])) for layer in layers] == [(6, 8, 6), (4, 6, 4), (1, 4, 1)]
    for layer, lin in zip(layers, m.value_head):
        assert np.array_equal(np.array(layer["weights"], dtype=np.float32), lin.weight.detach().numpy())  # row j = output j: [out][in]
        assert np.array_equal(np.array(layer["bias"], dtype=np.float32), lin.bias.detach().numpy())
        assert all(float(np.float32(x)) == x for row in layer["weights"] for x in row) and all(
            float(np.float32(x)) == x for x in layer["bias"]
        )
    assert not any("value" in k for k in doc["weights"])
    json.dumps(doc, allow_nan=False)


def test_PPO001_the_policy_part_of_the_export_is_the_same_with_and_without_a_head():
    _, plain = exported(None)
    _, headed = exported([6, 4])
    headed = copy.deepcopy(headed)
    del headed["value"]
    assert json.dumps(plain) == json.dumps(headed)


def test_PPO001_a_non_finite_value_parameter_is_not_exported():
    m, _ = exported([4])
    with torch.no_grad():
        m.value_head[1].bias[0] = float("inf")
    with pytest.raises(train_bc.Refused, match="finite"):
        train_bc.export_model(m, manifest_for(m), {})


def test_PPO001_load_exported_rebuilds_the_head_and_scores_like_the_trained_model():
    m, doc = exported([6, 4])
    back = train_bc.load_exported(doc)
    assert back.value_hidden == [6, 4]
    ctx, ty, nu, mask, _ = make_batch([3, 2], 3, seed=5)
    with torch.no_grad():
        (l1, v1), (l2, v2) = m.forward_policy_value(ctx, ty, nu, mask), back.forward_policy_value(ctx, ty, nu, mask)
    assert torch.allclose(l1, l2, atol=1e-6) and torch.allclose(v1, v2, atol=1e-6)
    assert train_bc.load_exported(exported(None)[1]).value_head is None


V2_FIXTURE = FORK / "packages" / "bots" / "test" / "fixtures" / "imitation-parity-v2" / "model.json"


@pytest.mark.skipif(
    not (TSX.is_file() and V2_FIXTURE.is_file()), reason="the fork checkout with tsx is not available (set ASL_FORK_DIR_R6)"
)
@pytest.mark.parametrize("value_hidden", [[6, 4], [], None])
def test_PPO001_the_real_loader_of_the_fork_accepts_the_exported_model_with_and_without_a_head(tmp_path, value_hidden):
    """The loader knows the real vocabulary and the real name lists, so this model has the sizes of schema 2 (taken from the committed schema 2 fixture)."""
    names = json.loads(V2_FIXTURE.read_text())
    c, k, t = len(names["contextFeatureNames"]), len(names["candidateFeatureNames"]), len(names["actionTypes"])
    torch.manual_seed(1)
    m = CandidateScorer(Config.from_dict(BASE), c, k, t, value_hidden=value_hidden)
    g = torch.Generator().manual_seed(3)
    m.set_normalization(
        torch.randn(c, generator=g), torch.rand(c, generator=g) + 0.5, torch.randn(k, generator=g), torch.rand(k, generator=g) + 0.5
    )
    doc = train_bc.export_model(
        m,
        {key: names[key] for key in ("featureSchema", "actionTypes", "contextFeatureNames", "candidateFeatureNames")},
        names["provenance"],
    )
    path = tmp_path / "model.json"
    path.write_text(json.dumps(doc, allow_nan=False) + "\n")
    res = subprocess.run(
        [str(TSX), str(PYDIR / "tests" / "load_model.mts"), str(FORK), str(path)],
        capture_output=True,
        text=True,
        check=False,
        cwd=FORK,
        timeout=120,
    )
    assert res.returncode == 0, res.stderr
    info = json.loads(res.stdout.strip().splitlines()[-1])
    assert info["weightCount"] == count_weights(m.config, c, k, t, value_hidden=value_hidden) and len(info["hash"]) == 64
