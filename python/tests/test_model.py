"""The candidate-scoring network and its configuration (task 4.3, IMP-001, IMP-005)."""

import numpy as np
import pytest
import torch

from asl_rl.model import MAX_WEIGHTS, CandidateScorer, Config, ConfigError, count_weights

C, K, T = 6, 4, 5


def make_model(**cfg) -> CandidateScorer:
    base = {"contextHidden": [8], "candidateHidden": [8], "embeddingDim": 3, "headHidden": [8], "seed": 0}
    base.update(cfg)
    torch.manual_seed(1)
    return CandidateScorer(Config.from_dict(base), C, K, T)


def make_batch(ns: list[int], m: int, seed: int = 0):
    """Decisions with `ns[i]` real candidates padded to `m`; the padding is filled with ZERO (the dataset's padding)."""
    g = np.random.default_rng(seed)
    b = len(ns)
    context = g.normal(size=(b, C)).astype(np.float32)
    types = np.zeros((b, m), np.int64)
    numeric = np.zeros((b, m, K), np.float32)
    mask = np.zeros((b, m), np.bool_)
    chosen = np.zeros(b, np.int64)
    for i, n in enumerate(ns):
        types[i, :n] = g.integers(0, T, size=n)
        numeric[i, :n] = g.normal(size=(n, K))
        mask[i, :n] = True
        chosen[i] = g.integers(0, n)
    return [torch.from_numpy(x) for x in (context, types, numeric, mask, chosen)]


# ---------------------------------------------------------------------------------------------------- configuration


def test_IMP001_config_defaults_and_roundtrip():
    c = Config.from_dict({})
    assert c.use_context is True and c.seed == 0 and c.patience >= 1 and c.batch_size >= 1 and c.lr > 0 and c.weight_decay >= 0
    assert Config.from_dict(c.to_dict()) == c
    assert set(c.to_dict()) == {
        "contextHidden",
        "candidateHidden",
        "headHidden",
        "embeddingDim",
        "lr",
        "batchSize",
        "maxEpochs",
        "patience",
        "weightDecay",
        "seed",
        "useContext",
        "stdFloor",
    }
    assert c.std_floor == 1e-2


def test_IMP001_unknown_config_keys_are_rejected_naming_them():
    with pytest.raises(ConfigError) as e:
        Config.from_dict({"lr": 0.01, "hiddenSize": 4, "dropout": 0.1})
    assert "hiddenSize" in str(e.value) and "dropout" in str(e.value)


@pytest.mark.parametrize(
    "bad",
    [
        {"contextHidden": []},
        {"candidateHidden": []},
        {"contextHidden": [0]},
        {"headHidden": [8, -1]},
        {"embeddingDim": 0},
        {"lr": 0},
        {"lr": "0.1"},
        {"batchSize": 0},
        {"batchSize": 1.5},
        {"patience": 0},
        {"maxEpochs": 0},
        {"weightDecay": -0.1},
        {"seed": True},
        {"seed": -1},
        {"useContext": 1},
        {"stdFloor": 1e-7},
        {"stdFloor": 0},
        {"stdFloor": -1.0},
        {"stdFloor": float("nan")},
        {"stdFloor": float("inf")},
        {"stdFloor": 1e39},
        {"stdFloor": "0.01"},
        {"stdFloor": True},
    ],
)
def test_IMP001_invalid_config_values_are_refused_naming_the_key(bad):
    with pytest.raises(ConfigError) as e:
        Config.from_dict(bad)
    assert next(iter(bad)) in str(e.value)


def test_IMP001_an_empty_head_hidden_list_is_a_single_linear_head():
    m = make_model(headHidden=[])
    assert len(m.head) == 1 and m.head[0].out_features == 1


# ---------------------------------------------------------------------------------------------------- architecture


def test_IMP001_architecture_is_context_encoder_embedding_candidate_encoder_and_head_over_their_concatenation():
    m = make_model(contextHidden=[8, 7], candidateHidden=[6, 5], embeddingDim=3, headHidden=[9, 4])
    arch = m.architecture()
    assert arch["activation"] == "relu"
    assert arch["contextEncoder"] == [{"in": C, "out": 8}, {"in": 8, "out": 7}]
    assert arch["typeEmbedding"] == {"vocab": T, "dim": 3}
    assert arch["candidateEncoder"] == [{"in": K, "out": 6}, {"in": 6, "out": 5}]
    # the head input is [ctx, embedding, candidate encoding] = 7 + 3 + 5, one logit out
    assert arch["head"] == [{"in": 15, "out": 9}, {"in": 9, "out": 4}, {"in": 4, "out": 1}]


def test_IMP001_logits_have_one_value_per_candidate_and_padding_is_minus_infinity():
    m = make_model()
    context, types, numeric, mask, _ = make_batch([3, 5, 1], 7)
    logits = m(context, types, numeric, mask)
    assert logits.shape == (3, 7)
    assert torch.isfinite(logits[mask]).all()
    assert (logits[~mask] == float("-inf")).all()


def test_IMP001_the_context_reaches_every_candidate_and_changes_its_logit():
    m = make_model()
    context, types, numeric, mask, _ = make_batch([4, 4], 4)
    base = m(context, types, numeric, mask)
    other = m(context + 1.0, types, numeric, mask)
    assert not torch.allclose(base, other)
    # the same context for two decisions with identical candidates gives identical logits (the context is broadcast to the candidates)
    same = m(context[:1].repeat(2, 1), types[:1].repeat(2, 1), numeric[:1].repeat(2, 1, 1), mask[:1].repeat(2, 1))
    assert torch.equal(same[0], same[1])


def test_IMP001_use_context_false_omits_the_context_encoder_and_ignores_the_context():
    m = make_model(useContext=False)
    assert m.context_encoder is None
    assert m.architecture()["contextEncoder"] == []
    context, types, numeric, mask, _ = make_batch([4, 3], 4)
    assert m.architecture()["head"][0]["in"] == 3 + 8
    assert torch.equal(m(context, types, numeric, mask), m(context * 7 + 3, types, numeric, mask))


@pytest.mark.parametrize("use_context", [True, False])
def test_IMP005_count_weights_is_the_number_of_parameters(use_context):
    cfg = Config.from_dict(
        {"contextHidden": [8, 7], "candidateHidden": [6], "embeddingDim": 3, "headHidden": [9], "useContext": use_context}
    )
    m = CandidateScorer(cfg, C, K, T)
    assert count_weights(cfg, C, K, T) == sum(p.numel() for p in m.parameters())


def test_IMP005_count_weights_by_hand_for_a_small_configuration():
    cfg = Config.from_dict({"contextHidden": [2], "candidateHidden": [3], "embeddingDim": 2, "headHidden": [4]})
    # context 6*2+2 = 14; embedding 5*2 = 10; candidate 4*3+3 = 15; head (2+2+3)*4+4 = 32 and 4*1+1 = 5
    assert count_weights(cfg, C, K, T) == 14 + 10 + 15 + 32 + 5
    off = Config.from_dict({"contextHidden": [2], "candidateHidden": [3], "embeddingDim": 2, "headHidden": [4], "useContext": False})
    # no context encoder (14 less) and the head sees 2+3 inputs instead of 2+2+3 (2*4 less)
    assert count_weights(off, C, K, T) == 10 + 15 + (5 * 4 + 4) + 5


def test_IMP005_the_limit_is_two_hundred_thousand():
    assert MAX_WEIGHTS == 200000


# ---------------------------------------------------------------------------------------------------- equivariance and masking


@torch.no_grad()
def test_IMP001_permutation_equivariance_logits_and_loss():
    m = make_model()
    ns = [1, 2, 5, 9, 4, 7]
    mmax = max(ns)
    context, types, numeric, mask, chosen = make_batch(ns, mmax, seed=3)
    # make the weights random enough that the logits are not all alike
    for p in m.parameters():
        torch.nn.init.normal_(p, std=0.7)
    logits = m(context, types, numeric, mask)
    loss = m.loss(context, types, numeric, mask, chosen)
    rng = np.random.default_rng(5)
    for trial in range(5):
        types2, numeric2, chosen2 = types.clone(), numeric.clone(), chosen.clone()
        perms = []
        for i, n in enumerate(ns):
            p = rng.permutation(n)
            perms.append(p)
            types2[i, :n] = types[i, p]
            numeric2[i, :n] = numeric[i, p]
            chosen2[i] = int(np.nonzero(p == int(chosen[i]))[0][0])  # where the teacher's candidate went
        logits2 = m(context, types2, numeric2, mask)
        for i, n in enumerate(ns):
            assert torch.allclose(logits2[i, :n], logits[i, :n][torch.from_numpy(perms[i])], atol=1e-6, rtol=0), (trial, i)
        assert abs(float(m.loss(context, types2, numeric2, mask, chosen2)) - float(loss)) < 1e-6
    # the check is not vacuous: a wrong chosen index after the shuffle changes the loss
    assert abs(float(m.loss(context, types2, numeric2, mask, chosen)) - float(loss)) > 1e-4


@torch.no_grad()
def test_IMP001_padding_never_influences_logits_or_loss():
    m = make_model()
    for p in m.parameters():
        torch.nn.init.normal_(p, std=0.7)
    ns = [2, 4, 3]
    c4, t4, x4, k4, ch = make_batch(ns, 4, seed=8)
    base_logits = m(c4, t4, x4, k4)
    base_loss = float(m.loss(c4, t4, x4, k4, ch))
    for pad in (4, 5, 9, 30):
        _, t, x, k, _ = make_batch(ns, pad, seed=8)
        # the real candidates are identical (same seed draws the same first n rows per decision only when the shapes agree), so copy them explicitly
        t[:, :4], x[:, :4], k[:, :4] = t4, x4, k4
        t[:, 4:], x[:, 4:] = 0, 0
        assert abs(float(m.loss(c4, t, x, k, ch)) - base_loss) < 1e-6
        assert torch.allclose(m(c4, t, x, k)[:, :4], base_logits, atol=1e-6, rtol=0, equal_nan=False)
    # garbage in the padded slots (a type index and large numeric values) changes nothing either
    t, x = t4.clone(), x4.clone()
    t[~k4] = T - 1
    x[~k4] = 1e6
    assert abs(float(m.loss(c4, t, x, k4, ch)) - base_loss) < 1e-6
    assert torch.equal(m(c4, t, x, k4)[k4], base_logits[k4])


def test_IMP001_loss_is_the_masked_softmax_cross_entropy_of_the_chosen_index_and_trains_without_nan():
    m = make_model()
    context, types, numeric, mask, chosen = make_batch([1, 3, 6], 6, seed=2)
    logits = m(context, types, numeric, mask)
    want = 0.0
    for i, n in enumerate([1, 3, 6]):
        want += float(-torch.log_softmax(logits[i, :n].detach().double(), 0)[chosen[i]])
    loss = m.loss(context, types, numeric, mask, chosen)
    assert abs(float(loss.detach()) - want / 3) < 1e-5  # the mean over the decisions
    loss.backward()
    assert all(p.grad is not None and torch.isfinite(p.grad).all() for p in m.parameters())


def test_IMP001_a_forced_decision_with_one_candidate_has_zero_loss():
    m = make_model()
    context, types, numeric, mask, chosen = make_batch([1], 3)
    assert abs(float(m.loss(context, types, numeric, mask, chosen).detach())) < 1e-7


def test_IMP001_normalization_is_applied_to_the_raw_inputs():
    m = make_model()
    context, types, numeric, mask, _ = make_batch([3, 3], 3)
    base = m(context, types, numeric, mask)
    mean_c, std_c = context.mean(0), context.std(0) + 0.5
    mean_k, std_k = torch.ones(K) * 0.3, torch.ones(K) * 2.0
    m.set_normalization(mean_c, std_c, mean_k, std_k)
    shifted = m(context, types, numeric, mask)
    assert not torch.allclose(base, shifted)
    # a model with identity normalization on pre-normalised inputs gives the same logits as the normalising model on the raw inputs
    m2 = make_model()
    m2.load_state_dict({k: v for k, v in m.state_dict().items() if "norm" not in k}, strict=False)
    assert torch.allclose(m2(((context - mean_c) / std_c), types, ((numeric - mean_k) / std_k), mask)[mask], shifted[mask], atol=1e-6)


def test_IMP001_the_dataclass_defaults_equal_the_defaults_of_from_dict():
    assert Config() == Config.from_dict({})


def test_IMP002_the_std_floor_key_accepts_the_format_floor_and_anything_above_it():
    assert Config.from_dict({"stdFloor": 1e-6}).std_floor == 1e-6
    assert Config.from_dict({"stdFloor": 1}).std_floor == 1.0 and isinstance(Config.from_dict({"stdFloor": 1}).std_floor, float)
    assert Config.from_dict({}).std_floor == 0.01
