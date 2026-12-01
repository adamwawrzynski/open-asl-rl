"""Toolchain check (task 1.3, IMP-001): pytest collects, torch imports, a seeded op is bitwise reproducible."""

import torch

# Recorded from the first run on the Mac (CPU, torch 2.13.0): torch.manual_seed(0); torch.randn(4).
PINNED = [1.5409960746765137, -0.293428897857666, -2.1787893772125244, 0.5684312582015991]


def _draw() -> torch.Tensor:
    torch.manual_seed(0)
    return torch.randn(4)


def test_torch_imports_and_seeded_op_is_bitwise_reproducible():
    a, b = _draw(), _draw()
    assert a.dtype == torch.float32
    assert a.numpy().tobytes() == b.numpy().tobytes()


def test_seeded_op_equals_the_pinned_vector():
    assert _draw().tolist() == PINNED
