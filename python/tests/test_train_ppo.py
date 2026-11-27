"""The PPO trainer `asl_rl.train_ppo` (R6, PPO-004): GAE, the clipped surrogate, the value loss, the entropy bonus, the ratio check, the refusals, determinism,
the diagnostics and the exported model.

The expected numbers of the maths are computed BY HAND in the tests (the arithmetic is written out); the rollout directories are tiny and synthetic
(`ppo_synthetic`), and one test reads a real rollout written by the TypeScript command `arena ppo-rollout` (skipped without Node/tsx).
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
from pathlib import Path

import numpy as np
import pytest
import torch
from ppo_synthetic import BASE, C, K, T, names, rewrite, sha256, write_rollout, write_student

from asl_rl import ppo_gae, ppo_loss, train_ppo
from asl_rl.ppo_rollout import read_rollout
from asl_rl.train_ppo import HyperConfig, Refused, load_policy_value

PYDIR = Path(__file__).resolve().parents[1]
REPO = PYDIR.parent
FORK = Path(os.environ.get("ASL_FORK_DIR_R6", REPO.parents[3] / "open-asl" / ".superpowers" / "wt" / "r6-ppo"))
FORK_TSX = FORK / "node_modules" / ".bin" / "tsx"
ARENA_TSX = REPO / "node_modules" / ".bin" / "tsx"
VALUE_FIXTURE = REPO / "vendor" / "open-asl" / "packages" / "bots" / "test" / "fixtures" / "imitation-parity-value" / "model.json"

EPISODES = [[3, 1, 4, 2], [2, 5, 1], [4, 3, 3, 2, 1]]  # candidate counts per decision; 1 = forced


# ---------------------------------------------------------------------------------------------------- fixtures


class Env:
    """A tiny run: a student model, a configuration, the initial state (iteration 0) and the rollout of iteration 1 made with the initial model."""

    def __init__(self, root: Path, lists=None, episodes=EPISODES, extra_cfg=None, rewards=None):
        self.root = root
        self.lists = lists or names()
        self.student = root / "student.json"
        write_student(self.student, lists=self.lists)
        cfg = {
            "gamma": 0.9,
            "lambda": 0.8,
            "epochs": 2,
            "minibatch": 4,
            "lr": 1e-3,
            "network": {"normalisationFrom": str(self.student), "valueHidden": [6]},
            **(extra_cfg or {}),
        }
        self.config = root / "ppo.json"
        self.config.write_text(json.dumps(cfg))
        self.iter0, self.state0 = root / "models" / "iter-0.json", root / "iter-0.pt"
        assert train_ppo.main(self.init_args(f"init:model:{self.student}", self.iter0, self.state0)) == 0
        self.rollout1 = root / "rollouts" / "iter-1"
        self.manifest1 = write_rollout(
            self.rollout1, self.net(self.iter0), self.iter0.read_bytes(), self.lists, episodes, seed=11, rewards=rewards
        )

    def init_args(self, spec, out_model, out_state):
        return ["--init", spec, "--config", str(self.config), "--out-model", str(out_model), "--out-state", str(out_state)]

    @staticmethod
    def net(model_path: Path):
        return load_policy_value(json.loads(model_path.read_text()))

    def train_args(self, k=1, rollout=None, state_in=None, tag="a"):
        out = self.root / tag
        return [
            "--rollout",
            str(rollout or self.rollout1),
            "--state-in",
            str(state_in or self.state0),
            "--iteration",
            str(k),
            "--out-model",
            str(out / "models" / f"iter-{k}.json"),
            "--out-state",
            str(out / f"iter-{k}.pt"),
            "--config",
            str(self.config),
            "--metrics-out",
            str(out / f"metrics-{k}.json"),
        ]

    def outputs(self, k=1, tag="a"):
        out = self.root / tag
        return out / "models" / f"iter-{k}.json", out / f"iter-{k}.pt", out / f"metrics-{k}.json"


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path)


def hc(**over) -> HyperConfig:
    return HyperConfig.from_dict({"network": {"valueHidden": [6]}, **over})


def files_under(root: Path) -> set[Path]:
    return {p for p in root.rglob("*") if p.is_file()}


# ---------------------------------------------------------------------------------------------------- GAE


def test_PPO004_gae_matches_a_hand_computation_on_a_three_step_episode():
    r = np.array([1.0, -0.5, 2.0])
    v = np.array([0.5, 0.2, -0.3])
    done = np.array([False, False, True])
    # gamma 0.9, lambda 0.8, gamma*lambda = 0.72; the value after the last step is 0:
    # delta_2 = 2.0 + 0.9*0 - (-0.3)        = 2.3
    # delta_1 = -0.5 + 0.9*(-0.3) - 0.2      = -0.97
    # delta_0 = 1.0 + 0.9*0.2 - 0.5          = 0.68
    # A_2 = 2.3
    # A_1 = -0.97 + 0.72*2.3 = -0.97 + 1.656 = 0.686
    # A_0 = 0.68 + 0.72*0.686 = 0.68 + 0.49392 = 1.17392
    # returns = A + V: 1.67392, 0.886, 2.0
    adv, ret = ppo_gae.gae(r, v, done, gamma=0.9, lam=0.8)
    np.testing.assert_allclose(adv, [1.17392, 0.686, 2.3], rtol=0, atol=1e-12)
    np.testing.assert_allclose(ret, [1.67392, 0.886, 2.0], rtol=0, atol=1e-12)


def test_PPO004_gae_an_episode_boundary_resets_the_recursion():
    # episode 1 as above; episode 2: r = [0.0, 1.0], V = [0.4, 0.1]
    # delta_1 = 1.0 + 0 - 0.1 = 0.9 -> A = 0.9; delta_0 = 0.0 + 0.9*0.1 - 0.4 = -0.31 -> A = -0.31 + 0.72*0.9 = 0.338
    r = np.array([1.0, -0.5, 2.0, 0.0, 1.0])
    v = np.array([0.5, 0.2, -0.3, 0.4, 0.1])
    done = np.array([False, False, True, False, True])
    adv, ret = ppo_gae.gae(r, v, done, gamma=0.9, lam=0.8)
    np.testing.assert_allclose(adv, [1.17392, 0.686, 2.3, 0.338, 0.9], rtol=0, atol=1e-12)
    np.testing.assert_allclose(ret, [1.67392, 0.886, 2.0, 0.738, 1.0], rtol=0, atol=1e-12)


def test_PPO004_gae_refuses_a_rollout_that_does_not_end_an_episode():
    with pytest.raises(ValueError, match="episode"):
        ppo_gae.gae(np.array([1.0, 2.0]), np.array([0.0, 0.0]), np.array([True, False]), gamma=0.9, lam=0.8)


def test_PPO004_advantages_are_normalised_over_the_non_forced_decisions_only():
    # the episode of the hand computation with the middle decision forced: it takes part in the recursion (A_0 uses its reward and value) but not in the statistics
    adv = np.array([1.17392, 0.686, 2.3])
    forced = np.array([False, True, False])
    # non-forced: 1.17392 and 2.3; mean 1.73696, population std 0.56304 -> (-1, +1); the forced one gets 0 (it has no policy term)
    norm = ppo_gae.normalise_advantages(adv, forced)
    np.testing.assert_allclose(norm, [-1.0, 0.0, 1.0], rtol=0, atol=1e-7)


def test_PPO004_forced_decisions_count_in_gae_and_targets_but_not_in_the_policy_loss(tmp_path):
    e = Env(tmp_path, episodes=[[3, 1, 2]], rewards=[1.0, -0.5, 2.0])
    r = read_rollout(e.rollout1, e.lists)
    tg = train_ppo.compute_targets(r, hc(gamma=0.9, **{"lambda": 0.8}))
    v = r.value.astype(np.float64)
    d2 = 2.0 - v[2]
    d1 = -0.5 + 0.9 * v[2] - v[1]
    d0 = 1.0 + 0.9 * v[1] - v[0]  # the forced decision's value V_1 is in delta_0
    a2 = d2
    a1 = d1 + 0.72 * a2
    a0 = d0 + 0.72 * a1
    np.testing.assert_allclose(tg.advantages, [a0, a1, a2], rtol=0, atol=1e-6)
    np.testing.assert_allclose(tg.returns, [a0 + v[0], a1 + v[1], a2 + v[2]], rtol=0, atol=1e-6)
    m, s = (a0 + a2) / 2, abs(a2 - a0) / 2
    np.testing.assert_allclose(tg.normalised, [(a0 - m) / s, 0.0, (a2 - m) / s], rtol=0, atol=1e-5)
    # the policy loss does not see the forced decision: changing its advantage changes nothing; the value loss does see its return
    net = e.net(e.iter0)
    idx = np.arange(3)
    b1 = train_ppo.gather(r, idx, tg)
    tg2 = train_ppo.Targets(tg.advantages, tg.normalised.copy(), tg.returns.copy())
    tg2.normalised[1] = 1000.0
    tg2.returns[1] += 3.0
    b2 = train_ppo.gather(r, idx, tg2)
    _, s1 = train_ppo.minibatch_loss(net, b1, hc())
    _, s2 = train_ppo.minibatch_loss(net, b2, hc())
    assert s1["policyLoss"] == s2["policyLoss"] and s1["entropy"] == s2["entropy"]
    assert s1["valueLoss"] != s2["valueLoss"]


# ---------------------------------------------------------------------------------------------------- losses


def test_PPO004_the_clip_removes_the_policy_gradient_of_a_sample_already_outside_the_range():
    eps = 0.2
    ratio = torch.tensor([1.5, 0.5, 1.5, 0.9], requires_grad=True)
    adv = torch.tensor([1.0, -1.0, -1.0, 2.0])
    # r*A                     = [1.5, -0.5, -1.5, 1.8]
    # clip(r, 0.8, 1.2)*A     = [1.2, -0.8, -1.2, 1.8]
    # min                     = [1.2 (clipped), -0.8 (clipped), -1.5 (unclipped), 1.8]  sum 0.7 -> loss -0.7/4 = -0.175
    # d loss / d r = -(1/4) * [0, 0, A_2, A_3] = [0, 0, 0.25, -0.5]
    loss = ppo_loss.clipped_surrogate(ratio, adv, eps, torch.ones(4))
    assert float(loss.detach()) == pytest.approx(-0.175, abs=1e-7)
    loss.backward()
    np.testing.assert_allclose(ratio.grad.numpy(), [0.0, 0.0, 0.25, -0.5], rtol=0, atol=1e-7)


def test_PPO004_the_clipped_surrogate_is_a_weighted_mean_over_the_non_forced_weight():
    ratio = torch.tensor([1.0, 1.1, 3.0], requires_grad=True)
    adv = torch.tensor([2.0, -1.0, 100.0])
    # weight 0 on the third: loss = -(2.0 + (-1.1)) / 2 = -0.45; gradient of the third is 0
    loss = ppo_loss.clipped_surrogate(ratio, adv, 0.2, torch.tensor([1.0, 1.0, 0.0]))
    assert float(loss.detach()) == pytest.approx(-0.45, abs=1e-7)
    loss.backward()
    np.testing.assert_allclose(ratio.grad.numpy(), [-1.0, 0.5, 0.0], rtol=0, atol=1e-7)


def test_PPO004_the_value_loss_is_the_unclipped_mean_squared_error():
    pred = torch.tensor([5.0, 0.0])
    ret = torch.tensor([0.0, 1.0])
    # (5-0)^2 + (0-1)^2 = 26, mean 13 (no clip of the prediction to the old value)
    assert float(ppo_loss.value_loss(pred, ret)) == 13.0


def test_PPO004_the_value_loss_of_a_minibatch_uses_the_returns_computed_before_the_update(env):
    r = read_rollout(env.rollout1, env.lists)
    tg = train_ppo.compute_targets(r, hc(gamma=0.9, **{"lambda": 0.8}))
    np.testing.assert_array_equal(tg.returns, tg.advantages + r.value.astype(np.float64))
    net = env.net(env.iter0)
    idx = np.arange(len(r.chosen))
    b = train_ppo.gather(r, idx, tg)
    _, stats = train_ppo.minibatch_loss(net, b, hc())
    with torch.no_grad():
        _, v = net.forward_policy_value(b.context, b.types, b.numeric, b.mask)
    expected = float(((v.double() - torch.from_numpy(tg.returns)) ** 2).mean())
    assert stats["valueLoss"] == pytest.approx(expected, rel=1e-5)


def test_PPO004_the_entropy_is_masked_over_padding_and_has_a_finite_gradient():
    logits = torch.tensor([[0.3, -1.0, 2.0], [0.5, 0.1, 0.0]], requires_grad=True)
    mask = torch.tensor([[True, True, True], [True, True, False]])
    masked = logits.masked_fill(~mask, float("-inf"))
    h = ppo_loss.masked_entropy(masked, mask)
    p = torch.softmax(torch.tensor([0.5, 0.1]), -1)
    assert float(h[1].detach()) == pytest.approx(float(-(p * p.log()).sum()), abs=1e-6)
    h.sum().backward()
    assert torch.isfinite(logits.grad).all() and logits.grad[1, 2] == 0
    one = ppo_loss.masked_entropy(torch.tensor([[1.0, float("-inf")]]), torch.tensor([[True, False]]))
    assert float(one[0]) == 0.0


def _two_decision_rollout(tmp_path):
    e = Env(
        tmp_path,
        episodes=[[4], [2]],
        rewards=[1.0, -1.0],
        extra_cfg={"entropyCoef": 0.0, "valueCoef": 0.0, "lr": 1e-2, "epochs": 1, "minibatch": 2},
    )
    # rewrite with the chosen candidates of the scenario: candidate 2 of the first decision, candidate 0 of the second
    write_rollout(
        e.rollout1, e.net(e.iter0), e.iter0.read_bytes(), e.lists, [[4], [2]], seed=11, rewards=[1.0, -1.0], chosen_override=[2, 0]
    )
    return e


def _probs(net, b):
    with torch.no_grad():
        return torch.softmax(net(b.context, b.types, b.numeric, b.mask), -1)


def test_PPO004_a_positive_advantage_raises_the_probability_of_the_chosen_candidate_and_padding_stays_at_zero(tmp_path):
    e = _two_decision_rollout(tmp_path)
    r = read_rollout(e.rollout1, e.lists)
    h = HyperConfig.from_dict(json.loads(e.config.read_text()))
    state = train_ppo.load_state(e.state0, h)
    tg = train_ppo.Targets(np.array([1.0, -1.0]), np.array([1.0, -1.0]), np.array([0.0, 0.0]))
    b = train_ppo.gather(r, np.arange(2), tg)
    assert b.mask.tolist() == [[True] * 4, [True, True, False, False]]  # the second decision is padded
    before = _probs(state.model, b)
    # padded candidates receive no gradient: the gradient of the loss with respect to their inputs is exactly 0
    numeric = b.numeric.clone().requires_grad_(True)
    loss, _ = train_ppo.minibatch_loss(state.model, train_ppo.Batch(**{**b.__dict__, "numeric": numeric}), h)
    loss.backward()
    assert torch.all(numeric.grad[~b.mask] == 0) and numeric.grad[b.mask].abs().sum() > 0
    state.optimizer.zero_grad(set_to_none=True)
    train_ppo.update(state, r, tg, h, iteration=1)
    after = _probs(state.model, b)
    assert after[0, 2] > before[0, 2]
    assert after[1, 0] < before[1, 0]
    assert after[1, 2] == 0 and after[1, 3] == 0 and before[1, 2] == 0


def test_PPO004_the_entropy_bonus_raises_the_entropy_on_a_flat_reward_batch(tmp_path):
    e = Env(
        tmp_path, episodes=[[4, 3, 2], [5, 2]], rewards=[0.0] * 5, extra_cfg={"entropyCoef": 1.0, "valueCoef": 0.0, "lr": 1e-2, "epochs": 4}
    )
    r = read_rollout(e.rollout1, e.lists)
    h = HyperConfig.from_dict(json.loads(e.config.read_text()))
    state = train_ppo.load_state(e.state0, h)
    with torch.no_grad():  # a peaked policy (a fresh one is nearly uniform: its entropy is already close to the maximum)
        state.model.head[-1].weight.mul_(30.0)
    zero = np.zeros(5)
    tg = train_ppo.Targets(zero, zero, zero)  # flat reward: no advantage at all
    b = train_ppo.gather(r, np.arange(5), tg)

    def entropy():
        with torch.no_grad():
            logits = state.model(b.context, b.types, b.numeric, b.mask)
            return float(ppo_loss.masked_entropy(logits, b.mask).mean())

    h0 = entropy()
    train_ppo.update(state, r, tg, h, iteration=1)
    assert entropy() > h0 + 1e-3


# ---------------------------------------------------------------------------------------------------- the command


def test_PPO004_the_importance_ratio_at_the_first_epoch_is_one_on_a_consistent_rollout(env):
    assert train_ppo.main(env.train_args()) == 0
    m = json.loads(env.outputs()[2].read_text())
    assert m["ratioCheck"]["meanAbsLogRatio"] < 1e-3 and m["ratioCheck"]["maxAbsLogRatio"] < 1e-3


def test_PPO004_stale_log_probabilities_abort_and_write_nothing(env, capsys):
    logp = np.fromfile(env.rollout1 / "logp.f32", dtype="<f4")
    rewrite(env.rollout1, "logp.f32", (logp + 0.5).astype("<f4"))
    before = files_under(env.root)
    assert train_ppo.main(env.train_args()) == 2
    err = capsys.readouterr().err
    assert "train_ppo: refused:" in err and "mean absolute log-ratio" in err
    assert files_under(env.root) == before


def test_PPO004_a_non_finite_loss_aborts_with_training_diverged_and_leaves_the_state_untouched(env, capsys):
    reward = np.fromfile(env.rollout1 / "reward.f32", dtype="<f4")
    reward[1] = np.nan
    rewrite(env.rollout1, "reward.f32", reward)
    state_bytes = env.state0.read_bytes()
    before = files_under(env.root)
    assert train_ppo.main(env.train_args()) == 2
    assert "training diverged" in capsys.readouterr().err
    assert env.state0.read_bytes() == state_bytes and files_under(env.root) == before


def test_PPO004_the_same_input_twice_gives_byte_identical_outputs(env):
    assert train_ppo.main(env.train_args(tag="a")) == 0
    assert train_ppo.main(env.train_args(tag="b")) == 0
    for x, y in zip(env.outputs(tag="a"), env.outputs(tag="b")):
        assert x.read_bytes() == y.read_bytes(), x.name


def test_PPO004_a_resumed_run_equals_an_uninterrupted_one(env):
    # resumed: two invocations of the command through the saved .pt state
    assert train_ppo.main(env.train_args(k=1, tag="r")) == 0
    m1, s1, _ = env.outputs(k=1, tag="r")
    rollout2 = env.root / "rollouts" / "iter-2"
    write_rollout(rollout2, env.net(m1), m1.read_bytes(), env.lists, [[2, 3, 1, 4], [3, 3]], seed=12)
    assert train_ppo.main(env.train_args(k=2, rollout=rollout2, state_in=s1, tag="r")) == 0
    resumed = env.outputs(k=2, tag="r")[0].read_bytes()
    # uninterrupted: one process, the network and the optimiser kept in memory between the iterations
    h = HyperConfig.from_dict(json.loads(env.config.read_text()))
    state = train_ppo.load_state(env.state0, h)
    res1 = train_ppo.run_iteration(state, env.rollout1, h, 1)
    assert res1.model_bytes == m1.read_bytes()
    res2 = train_ppo.run_iteration(res1.state, rollout2, h, 2)
    assert sha256(res2.model_bytes) == sha256(resumed)


def test_PPO004_the_metrics_hold_every_diagnostic_and_they_are_finite(env):
    assert train_ppo.main(env.train_args()) == 0
    model, _, metrics = env.outputs()
    m = json.loads(metrics.read_text())
    for key in (
        "meanEpisodeReturn",
        "winRate",
        "clipFraction",
        "entropy",
        "explainedVariance",
        "policyLoss",
        "valueLoss",
        "gradNorm",
    ):
        assert isinstance(m[key], float) and np.isfinite(m[key]), key
    assert np.isfinite(m["approxKl"]["mean"]) and np.isfinite(m["approxKl"]["max"]) and m["approxKl"]["max"] >= m["approxKl"]["mean"]
    assert m["approxKl"]["mean"] >= 0
    d = sum(len(ep) for ep in EPISODES)
    assert m["decisions"] == d and m["nonForcedDecisions"] == d - sum(n == 1 for ep in EPISODES for n in ep) and m["episodes"] == 3
    assert m["winRate"] == pytest.approx(2 / 3)  # results win, loss, win in the manifest
    reward = np.fromfile(env.rollout1 / "reward.f32", dtype="<f4").astype(np.float64)
    ep = np.fromfile(env.rollout1 / "episode.i32", dtype="<i4")
    assert m["meanEpisodeReturn"] == pytest.approx(np.mean([reward[ep == e].sum() for e in range(3)]), rel=1e-9)
    assert m["modelSha256In"] == sha256(env.iter0.read_bytes()) and m["modelSha256Out"] == sha256(model.read_bytes())
    assert m["iteration"] == 1 and 0.0 <= m["clipFraction"] <= 1.0


def test_PPO004_explained_variance_is_measured_before_the_update(env):
    r = read_rollout(env.rollout1, env.lists)
    tg = train_ppo.compute_targets(r, hc(gamma=0.9, **{"lambda": 0.8}))
    v = r.value.astype(np.float64)
    expected = 1.0 - np.var(tg.returns - v) / np.var(tg.returns)
    assert train_ppo.main(env.train_args()) == 0
    assert json.loads(env.outputs()[2].read_text())["explainedVariance"] == pytest.approx(expected, rel=1e-9)


def test_PPO004_the_exported_model_has_the_value_head_and_the_provenance_and_round_trips(env):
    h = HyperConfig.from_dict(json.loads(env.config.read_text()))
    res = train_ppo.run_iteration(train_ppo.load_state(env.state0, h), env.rollout1, h, 1)
    doc = json.loads(res.model_bytes)
    assert doc["featureSchema"] == 2 and doc["value"]["hidden"] == [6]
    p = doc["provenance"]
    assert p["trainer"] == "asl_rl.train_ppo" and p["iteration"] == 1
    assert p["configHash"] == h.hash()
    assert p["rolloutManifestSha256"] == sha256((env.rollout1 / "manifest.json").read_bytes())
    assert p["parentModelSha256"] == sha256(env.iter0.read_bytes())
    back = load_policy_value(doc)
    r = read_rollout(env.rollout1, env.lists)
    b = train_ppo.gather(r, np.arange(len(r.chosen)), train_ppo.compute_targets(r, h))
    with torch.no_grad():
        l1, v1 = res.state.model.forward_policy_value(b.context, b.types, b.numeric, b.mask)
        l2, v2 = back.forward_policy_value(b.context, b.types, b.numeric, b.mask)
    assert torch.equal(torch.isinf(l1), torch.isinf(l2))
    assert torch.allclose(l1[b.mask], l2[b.mask], atol=1e-6, rtol=0) and torch.allclose(v1, v2, atol=1e-6, rtol=0)


@pytest.mark.skipif(
    not (FORK_TSX.is_file() and VALUE_FIXTURE.is_file()), reason="the fork checkout with tsx is not available (set ASL_FORK_DIR_R6)"
)
def test_PPO004_the_exported_model_loads_in_the_real_typescript_loader(tmp_path):
    fixture = json.loads(VALUE_FIXTURE.read_text())
    lists = {k: fixture[k] for k in ("featureSchema", "actionTypes", "contextFeatureNames", "candidateFeatureNames")}
    e = Env(tmp_path, lists=lists, episodes=[[3, 1, 2], [2, 2]])
    assert train_ppo.main(e.train_args()) == 0
    for path in (e.iter0, e.outputs()[0]):
        res = subprocess.run(
            [str(FORK_TSX), str(PYDIR / "tests" / "load_model.mts"), str(FORK), str(path)],
            check=False,
            capture_output=True,
            text=True,
            cwd=FORK,
            timeout=120,
        )
        assert res.returncode == 0, res.stderr
        assert len(json.loads(res.stdout.strip().splitlines()[-1])["hash"]) == 64


@pytest.mark.skipif(not (ARENA_TSX.is_file() and VALUE_FIXTURE.is_file()), reason="the arena's tsx (pnpm install) is not available")
def test_PPO004_a_real_rollout_of_the_typescript_command_trains_with_the_ratio_at_one(tmp_path):
    cfg = tmp_path / "ppo.json"
    cfg.write_text(json.dumps({"gamma": 0.99, "epochs": 1, "minibatch": 64, "network": {"valueHidden": [8]}}))
    iter0, state0 = tmp_path / "iter-0.json", tmp_path / "iter-0.pt"
    init = ["--init", f"init:model:{VALUE_FIXTURE}", "--config", str(cfg), "--out-model", str(iter0), "--out-state", str(state0)]
    assert train_ppo.main(init) == 0
    rollout = tmp_path / "rollout"
    cmd = [str(ARENA_TSX), "packages/arena/src/cli.ts", "ppo-rollout", "--model", str(iter0), "--scenario", "sk-s7", "--side", "am"]
    cmd += ["--opponent", "pass", "--seeds", "r6trn-t", "--games", "2", "--mirror", "--out", str(rollout), "--iteration", "1"]
    cmd += ["--gamma", "0.99", "--workers", "1", "--max-steps", "150"]
    res = subprocess.run(cmd, check=False, capture_output=True, text=True, cwd=REPO, timeout=300)
    assert res.returncode == 0, res.stderr
    out = tmp_path / "iter-1.json"
    args = ["--rollout", str(rollout), "--state-in", str(state0), "--iteration", "1", "--out-model", str(out)]
    args += ["--out-state", str(tmp_path / "iter-1.pt"), "--config", str(cfg), "--metrics-out", str(tmp_path / "m.json")]
    assert train_ppo.main(args) == 0
    m = json.loads((tmp_path / "m.json").read_text())
    assert m["ratioCheck"]["meanAbsLogRatio"] < 1e-3 and m["decisions"] > 0
    assert load_policy_value(json.loads(out.read_text())).value_head is not None


# ---------------------------------------------------------------------------------------------------- the initial network


def test_PPO004_init_model_keeps_the_student_policy_and_normalisation_and_adds_a_fresh_value_head(env):
    student = json.loads(env.student.read_text())
    doc = json.loads(env.iter0.read_text())
    assert doc["weights"] == student["weights"] and doc["normalization"] == student["normalization"]
    assert doc["architecture"] == student["architecture"] and doc["value"]["hidden"] == [6]
    assert doc["provenance"]["iteration"] == 0 and doc["provenance"]["parentModelSha256"] == sha256(env.student.read_bytes())
    again = env.root / "again"
    assert train_ppo.main(env.init_args(f"init:model:{env.student}", again / "m.json", again / "s.pt")) == 0
    assert (again / "m.json").read_bytes() == env.iter0.read_bytes() and (again / "s.pt").read_bytes() == env.state0.read_bytes()


def test_PPO004_init_scratch_has_the_files_architecture_and_normalisation_with_seeded_fresh_weights(env, tmp_path):
    student = json.loads(env.student.read_text())
    a, b = tmp_path / "s1", tmp_path / "s2"
    assert train_ppo.main(env.init_args("init:scratch", a / "m.json", a / "s.pt")) == 0
    assert train_ppo.main(env.init_args("init:scratch", b / "m.json", b / "s.pt")) == 0
    doc = json.loads((a / "m.json").read_text())
    assert (a / "m.json").read_bytes() == (b / "m.json").read_bytes()
    assert doc["architecture"] == student["architecture"] and doc["normalization"] == student["normalization"]
    assert doc["weights"]["head.0.weight"] != student["weights"]["head.0.weight"]
    cfg = json.loads(env.config.read_text())
    env.config.write_text(json.dumps({**cfg, "seed": 1}))
    assert train_ppo.main(env.init_args("init:scratch", tmp_path / "s3" / "m.json", tmp_path / "s3" / "s.pt")) == 0
    assert json.loads((tmp_path / "s3" / "m.json").read_text())["weights"] != doc["weights"]


def test_PPO004_iteration_one_from_an_init_spec_equals_iteration_one_from_the_written_initial_state(env):
    assert train_ppo.main(env.train_args(tag="a")) == 0
    args = env.train_args(tag="b")
    args[args.index("--state-in") + 1] = f"init:model:{env.student}"
    assert train_ppo.main(args) == 0
    assert env.outputs(tag="a")[0].read_bytes() == env.outputs(tag="b")[0].read_bytes()


# ---------------------------------------------------------------------------------------------------- refusals


def _refused(env, args, capsys, needle):
    before = files_under(env.root)
    assert train_ppo.main(args) == 2
    err = capsys.readouterr().err
    assert err.startswith("train_ppo: refused:") and needle in err, err
    assert files_under(env.root) == before


def test_PPO004_a_file_whose_sha256_differs_from_the_manifest_is_refused(env, capsys):
    chosen = np.fromfile(env.rollout1 / "chosen.i32", dtype="<i4")
    (env.rollout1 / "chosen.i32").write_bytes(chosen[::-1].astype("<i4").tobytes())
    _refused(env, env.train_args(), capsys, "sha256")


def test_PPO004_a_rollout_of_another_feature_schema_or_other_names_is_refused(env, capsys):
    path = env.rollout1 / "manifest.json"
    m = json.loads(path.read_text())
    path.write_text(json.dumps({**m, "featureSchema": 1}))
    _refused(env, env.train_args(), capsys, "featureSchema")
    path.write_text(json.dumps({**m, "candidateNames": m["candidateNames"][::-1]}))
    _refused(env, env.train_args(), capsys, "candidateNames")


def test_PPO004_a_rollout_of_another_model_or_gamma_is_refused(env, capsys):
    path = env.rollout1 / "manifest.json"
    m = json.loads(path.read_text())
    path.write_text(json.dumps({**m, "modelSha256": "0" * 64}))
    _refused(env, env.train_args(), capsys, "modelSha256")
    path.write_text(json.dumps({**m, "gamma": 0.999}))
    _refused(env, env.train_args(), capsys, "gamma")


def test_PPO004_a_file_of_the_wrong_size_and_inconsistent_offsets_are_refused(env, capsys):
    ctx = np.fromfile(env.rollout1 / "context.f32", dtype="<f4")
    rewrite(env.rollout1, "context.f32", ctx[:-1])
    _refused(env, env.train_args(), capsys, "context.f32")
    rewrite(env.rollout1, "context.f32", ctx)
    done = np.fromfile(env.rollout1 / "done.u8", dtype="u1")
    done[0] = 1
    rewrite(env.rollout1, "done.u8", done)
    _refused(env, env.train_args(), capsys, "done")


def test_PPO004_unknown_configuration_keys_and_bad_values_are_refused(env, capsys):
    cfg = json.loads(env.config.read_text())
    env.config.write_text(json.dumps({**cfg, "clip": 0.1}))
    _refused(env, env.train_args(), capsys, "clip")
    env.config.write_text(json.dumps({**cfg, "epsilon": -1}))
    _refused(env, env.train_args(), capsys, "epsilon")
    env.config.write_text(json.dumps({**cfg, "network": {"valueHidden": [6], "dropout": 1}}))
    _refused(env, env.train_args(), capsys, "dropout")


def test_PPO004_a_state_of_another_iteration_or_configuration_is_refused(env, capsys):
    _refused(env, env.train_args(k=2), capsys, "iteration")
    args = env.train_args(k=2)
    args[args.index("--state-in") + 1] = f"init:model:{env.student}"
    _refused(env, args, capsys, "init")
    cfg = json.loads(env.config.read_text())
    env.config.write_text(json.dumps({**cfg, "lr": 0.5}))
    _refused(env, env.train_args(), capsys, "configuration hash")


def test_PPO004_existing_outputs_are_refused(env, capsys):
    model, _, _ = env.outputs()
    model.parent.mkdir(parents=True)
    model.write_text("old")
    _refused(env, env.train_args(), capsys, "exists")
    assert model.read_text() == "old"


def test_PPO004_scratch_without_normalisation_and_init_with_other_normalisation_are_refused(env, tmp_path, capsys):
    cfg = json.loads(env.config.read_text())
    env.config.write_text(json.dumps({**cfg, "network": {"valueHidden": [6]}}))
    _refused(env, env.init_args("init:scratch", tmp_path / "x.json", tmp_path / "x.pt"), capsys, "normalisationFrom")
    other = tmp_path / "other.json"
    write_student(other, norm_seed=9)
    env.config.write_text(json.dumps({**cfg, "network": {"valueHidden": [6], "normalisationFrom": str(other)}}))
    _refused(env, env.init_args(f"init:model:{env.student}", tmp_path / "x.json", tmp_path / "x.pt"), capsys, "normali")


# ---------------------------------------------------------------------------------------------------- the validated loader


def _doc(env):
    return json.loads(env.iter0.read_text())


@pytest.mark.parametrize(
    "breaks, needle",
    [
        (lambda d: d.pop("value"), "value"),
        (lambda d: d.update(featureSchema=1), "featureSchema"),
        (lambda d: d["weights"]["head.0.bias"]["data"].pop(), "head.0.bias"),
        (lambda d: d["weights"].update({"extra.weight": {"shape": [1], "data": [0.0]}}), "extra.weight"),
        (lambda d: d["value"]["layers"][0]["bias"].__setitem__(0, float("nan")), "finite"),
        (lambda d: d["architecture"]["head"][-1].update(out=2), "head"),
        (lambda d: d["normalization"]["context"]["std"].__setitem__(0, 0.0), "std"),
        (lambda d: d["value"]["layers"][0]["weights"].pop(), "value"),
    ],
)
def test_PPO004_load_policy_value_validates_the_document(env, breaks, needle):
    d = _doc(env)
    breaks(d)
    with pytest.raises(Refused, match=needle):
        load_policy_value(d)


def test_PPO004_load_policy_value_rebuilds_the_network_exactly(env):
    d = _doc(env)
    net = load_policy_value(d)
    assert net.value_hidden == [6] and (net.context_dim, net.numeric_dim, net.n_types) == (C, K, T)
    assert net.config.context_hidden == tuple(BASE["contextHidden"])
    w = d["weights"]["candidateEncoder.0.weight"]
    assert np.array_equal(net.candidate_encoder[0].weight.detach().numpy().ravel(), np.array(w["data"], np.float32))
    assert load_policy_value(json.loads(env.student.read_text()), require_value=False).value_head is None


def test_PPO004_hyperparameter_defaults_are_those_of_design_d5():
    h = HyperConfig.from_dict({})
    assert (h.gamma, h.lam, h.epsilon, h.epochs, h.minibatch, h.lr) == (0.999, 0.95, 0.2, 4, 1024, 3e-4)
    assert (h.entropy_coef, h.value_coef, h.grad_clip, h.seed, h.threads, h.value_hidden) == (0.01, 0.5, 0.5, 0, 1, (32,))
    assert h.hash() == hashlib.sha256(json.dumps(h.to_dict(), sort_keys=True, separators=(",", ":")).encode()).hexdigest()


# ---------------------------------------------------------------------------------------------------- review follow-up (U5 minors 1-4)


def test_PPO004_the_dirty_check_of_the_trainer_commit_is_scoped_to_the_trainer_package(monkeypatch):
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        out = "abc123\n" if "rev-parse" in cmd else ""
        return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr="")

    monkeypatch.setattr(train_ppo.subprocess, "run", fake_run)
    assert train_ppo.ppo_trainer_commit() == "abc123"
    status = [c for c in calls if "status" in c]
    assert len(status) == 1 and status[0][-2:] == ["--", str(Path(train_ppo.__file__).resolve().parent)]


def test_PPO004_the_trainer_commit_is_recorded_at_iteration_0_and_reused_so_a_resume_is_byte_identical(tmp_path, monkeypatch):
    # the trainer commit seen by the process changes between the iterations (an unrelated commit, a dirty tree): the models must not change
    monkeypatch.setattr(train_ppo, "ppo_trainer_commit", lambda: "a" * 40)
    env = Env(tmp_path)
    assert train_ppo.main(env.train_args(k=1, tag="r")) == 0
    m1, s1, _ = env.outputs(k=1, tag="r")
    rollout2 = env.root / "rollouts" / "iter-2"
    write_rollout(rollout2, env.net(m1), m1.read_bytes(), env.lists, [[2, 3, 1, 4], [3, 3]], seed=12)
    monkeypatch.setattr(train_ppo, "ppo_trainer_commit", lambda: "b" * 40 + "+dirty")
    assert train_ppo.main(env.train_args(k=2, rollout=rollout2, state_in=s1, tag="r")) == 0
    resumed = env.outputs(k=2, tag="r")[0].read_bytes()
    monkeypatch.setattr(train_ppo, "ppo_trainer_commit", lambda: "c" * 40)
    h = HyperConfig.from_dict(json.loads(env.config.read_text()))
    res1 = train_ppo.run_iteration(train_ppo.load_state(env.state0, h), env.rollout1, h, 1)
    res2 = train_ppo.run_iteration(res1.state, rollout2, h, 2)
    assert sha256(res2.model_bytes) == sha256(resumed)
    for b in (env.iter0.read_bytes(), m1.read_bytes(), resumed):
        assert json.loads(b)["provenance"]["trainerCommit"] == "a" * 40


def test_PPO004_the_ratio_check_is_over_the_non_forced_decisions_only(tmp_path, capsys):
    e = Env(tmp_path, episodes=[[3, 1, 2, 1], [1, 4, 1, 2]])  # half of the decisions are forced
    forced = np.fromfile(e.rollout1 / "forced.u8", dtype="u1") == 1
    assert forced.mean() == 0.5
    logp = np.fromfile(e.rollout1 / "logp.f32", dtype="<f4")
    # +0.0015 on every non-forced decision: 0.0015 over them (caught), but only 0.00075 over all decisions (the forced zeros would dilute it)
    rewrite(e.rollout1, "logp.f32", np.where(forced, logp, logp + np.float32(0.0015)).astype("<f4"))
    _refused(e, e.train_args(), capsys, "mean absolute log-ratio")


def test_PPO004_a_failed_rename_removes_the_outputs_already_renamed(env, capsys, monkeypatch):
    real = os.replace
    n = []

    def flaky(src, dst):
        n.append(dst)
        if len(n) == 2:
            raise OSError(28, "No space left on device")
        real(src, dst)

    monkeypatch.setattr(train_ppo.os, "replace", flaky)
    _refused(env, env.train_args(), capsys, "cannot write the outputs")
    assert len(n) == 2


@pytest.mark.parametrize("breaks", ["no meta", "no network", "bad config", "no trainer commit"])
def test_PPO004_a_malformed_state_is_refused_not_a_traceback(env, capsys, breaks):
    blob = torch.load(env.state0, weights_only=True)
    if breaks == "no meta":
        del blob["meta"]
    elif breaks == "no network":
        del blob["network"]
    elif breaks == "bad config":
        blob["network"]["config"]["contextHidden"] = "x"
    else:
        del blob["meta"]["trainerCommit"]
    bad = env.root / "bad.pt"
    torch.save(blob, bad)
    _refused(env, env.train_args(state_in=bad), capsys, "state")
