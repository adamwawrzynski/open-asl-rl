"""The loss terms of the PPO update (R6, PPO-004). Padded candidate slots carry logit -inf (the `CandidateScorer` masks them) and a False mask.

- `clipped_surrogate`: `-(sum_i w_i * min(r_i A_i, clip(r_i, 1-eps, 1+eps) A_i)) / sum_i w_i` (w = 1 on the non-forced decisions, 0 on the forced ones)
- `value_loss`: the unclipped mean squared error against the return targets
- `masked_entropy`: the entropy of the softmax over the real candidates (padding contributes exactly 0 and receives no gradient)
"""

from __future__ import annotations

import torch


def masked_log_softmax(logits: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    """log-probabilities over the real candidates; the padded slots are set to 0 (not -inf) so that no NaN reaches a product or a gradient."""
    return torch.log_softmax(logits, dim=-1).masked_fill(~mask, 0.0)


def chosen_log_prob(logits: torch.Tensor, mask: torch.Tensor, chosen: torch.Tensor) -> torch.Tensor:
    return masked_log_softmax(logits, mask).gather(1, chosen[:, None]).squeeze(1)


def masked_entropy(logits: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    """Entropy per decision [B] of the softmax over its real candidates."""
    lp = masked_log_softmax(logits, mask)
    p = lp.exp() * mask
    return -(p * lp).sum(dim=-1)


def weighted_mean(x: torch.Tensor, weight: torch.Tensor) -> torch.Tensor:
    return (x * weight).sum() / weight.sum()


def clipped_surrogate(ratio: torch.Tensor, adv: torch.Tensor, epsilon: float, weight: torch.Tensor) -> torch.Tensor:
    """The negated clipped surrogate objective, a weighted mean (the weight must have a positive sum)."""
    unclipped = ratio * adv
    clipped = torch.clamp(ratio, 1.0 - epsilon, 1.0 + epsilon) * adv
    return -weighted_mean(torch.minimum(unclipped, clipped), weight)


def value_loss(pred: torch.Tensor, ret: torch.Tensor) -> torch.Tensor:
    """Mean squared error, unclipped (no clip of the prediction around the behaviour value)."""
    return ((pred - ret) ** 2).mean()


def approx_kl(log_ratio: torch.Tensor, weight: torch.Tensor) -> torch.Tensor:
    """The `(r - 1) - log r` estimator of KL(behaviour || current), a weighted mean (non-negative for every sample)."""
    return weighted_mean(torch.expm1(log_ratio) - log_ratio, weight)
