"""Synthetic imitation datasets for the trainer tests: valid datasets (manifest, shard, sha256) written with the crafted-shard helper of test_dataset."""

from pathlib import Path

import numpy as np
from test_dataset import craft


def write_planted(
    d: Path,
    n_train: int = 400,
    n_val: int = 120,
    n_test: int = 60,
    seed: int = 0,
    c: int = 5,
    k: int = 3,
    n_types: int = 4,
    n_scenarios: int = 3,
    max_n: int = 9,
    rule_feature: int = 0,
) -> dict:
    """A dataset where the teacher always picks the candidate with the LARGEST value of numeric feature `rule_feature`.

    Candidate counts vary from 2 to `max_n`, the other features, the types and the context are noise, the scenario is random. The split bytes are set here (0 train,
    1 validation, 2 test), samples interleaved in a seeded random order. Returns the manifest.
    """
    g = np.random.default_rng(seed)
    d.mkdir(parents=True, exist_ok=True)
    splits = [0] * n_train + [1] * n_val + [2] * n_test
    g.shuffle(splits)
    samples = []
    for split in splits:
        n = int(g.integers(2, max_n + 1))
        numeric = g.normal(size=(n, k)).astype(np.float32)
        samples.append(
            {
                "context": g.normal(size=c).astype(np.float32).tolist(),
                "cands": [(int(g.integers(0, n_types)), numeric[i].tolist()) for i in range(n)],
                "chosen": int(np.argmax(numeric[:, rule_feature])),
                "scenario": int(g.integers(0, n_scenarios)),
                "split": split,
            }
        )
    return craft(d, samples, c=c, k=k, n_types=n_types, n_scenarios=n_scenarios)
