"""Generalised advantage estimation over whole episodes (R6, PPO-004), in float64.

    delta_t = r_t + gamma * V_{t+1} * (1 - done_t) - V_t          (the value after the last transition of an episode is 0)
    A_t     = delta_t + gamma * lambda * (1 - done_t) * A_{t+1}    (an episode boundary resets the recursion)
    return_t = A_t + V_t                                           (the value target, computed before the update)

Forced decisions are ordinary steps of the recursion (their reward and value count); they are excluded only from the advantage statistics and the policy terms.
"""

from __future__ import annotations

import numpy as np

ADV_EPS = 1e-8


def gae(reward: np.ndarray, value: np.ndarray, done: np.ndarray, gamma: float, lam: float) -> tuple[np.ndarray, np.ndarray]:
    """(advantages, returns) as float64 for decisions ordered by episode and time; `done[t]` marks the last decision of an episode (the last one must be done)."""
    r = np.asarray(reward, dtype=np.float64)
    v = np.asarray(value, dtype=np.float64)
    d = np.asarray(done, dtype=bool)
    n = len(r)
    if not (len(v) == n and len(d) == n):
        raise ValueError(f"reward, value and done have the lengths {len(r)}, {len(v)}, {len(d)}")
    if n and not d[-1]:
        raise ValueError("the last decision does not end an episode: an iteration consists of whole episodes")
    adv = np.zeros(n, dtype=np.float64)
    next_adv = 0.0
    for t in range(n - 1, -1, -1):
        if d[t]:
            next_value, next_adv = 0.0, 0.0
        else:
            next_value = v[t + 1]
        delta = r[t] + gamma * next_value - v[t]
        next_adv = delta + gamma * lam * next_adv
        adv[t] = next_adv
    return adv, adv + v


def normalise_advantages(adv: np.ndarray, forced: np.ndarray) -> np.ndarray:
    """`(A - mean) / (std + 1e-8)` with the mean and the population std over the NON-FORCED decisions; forced decisions get 0 (they have no policy term)."""
    a = np.asarray(adv, dtype=np.float64)
    free = ~np.asarray(forced, dtype=bool)
    out = np.zeros_like(a)
    if free.any():
        sel = a[free]
        out[free] = (sel - sel.mean()) / (sel.std() + ADV_EPS)
    return out
