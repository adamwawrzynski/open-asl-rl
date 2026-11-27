"""The candidate-scoring network of the behaviour-cloned bots (R5, IMP-001) and its configuration.

For every decision the network scores each legal candidate and the softmax runs over the candidates (design D1, a pointer-style scorer)::

    ctx    = relu-MLP_ctx(norm_ctx(context))                       (omitted when `useContext` is false)
    cand   = concat(typeEmbedding[type_c], relu-MLP_cand(norm_cand(numeric_c)))
    logit_c = head(concat(ctx, cand))                              (ctx is broadcast to every candidate; relu after every head layer but the last)

The layer layout, the concatenation order and the normalisation are the model JSON format of `packages/bots/src/imitation/model.ts` of the fork (the single
source of truth); `architecture()` describes this network in exactly that format. Every candidate is scored independently of the others, so the logits are
permutation-equivariant by construction, and padded slots are removed (logit -inf) before the softmax.

R6 (PPO-001) adds an OPTIONAL value head: a relu MLP over the output of the context encoder (the vector the scoring head consumes), ending in one output, so the
value of a decision depends on its context only (never on the candidates). Without it (`value_hidden=None`) the network is the R5/R5b network exactly.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, fields
from typing import Any

import torch
from torch import nn

MAX_WEIGHTS = 200000  # IMP-005; the same limit as MAX_IMITATION_WEIGHTS of the loader
STD_FLOOR = 1e-6  # (x - mean) / max(std, STD_FLOOR), as the loader and the forward pass of the bots package: the FORMAT floor; the trainer stores max(std, stdFloor)
MAX_STD_FLOOR = 3.0e38  # a stdFloor must be a finite float32


class ConfigError(ValueError):
    """A training configuration that is not understood or not valid."""


# JSON key, attribute, default
_KEYS: tuple[tuple[str, str, Any], ...] = (
    ("contextHidden", "context_hidden", (64, 32)),
    ("candidateHidden", "candidate_hidden", (64, 32)),
    ("embeddingDim", "embedding_dim", 8),
    ("headHidden", "head_hidden", (64,)),
    ("lr", "lr", 1e-3),
    ("batchSize", "batch_size", 64),
    ("maxEpochs", "max_epochs", 50),
    ("patience", "patience", 5),
    ("weightDecay", "weight_decay", 0.0),
    ("seed", "seed", 0),
    ("useContext", "use_context", True),
    ("stdFloor", "std_floor", 1e-2),
)


@dataclass(frozen=True)
class Config:
    """The training configuration (a JSON file, committed with the model). `from_dict` is the only validating constructor.

    - `contextHidden`, `candidateHidden`: layer widths of the two encoders (at least one layer each, relu after every layer)
    - `embeddingDim`: size of the action type embedding
    - `headHidden`: widths of the hidden layers of the scoring head (may be empty: one linear layer), followed by the 1-logit layer
    - `lr`, `weightDecay` (AdamW), `batchSize`, `maxEpochs`, `patience` (epochs without a strictly lower validation loss before stopping), `seed`
    - `useContext` (default true): false omits the context encoder (the context-free baseline of IME-002, never exported)
    - `stdFloor` (default 0.01, at least the format floor 1e-6, finite): the trainer stores `max(std, stdFloor)` as the std of every feature (context and candidate), so a
      feature that is (nearly) constant in the training data is not divided by ~1e-6 when it varies at play time; the means are never floored
    """

    context_hidden: tuple[int, ...] = (64, 32)
    candidate_hidden: tuple[int, ...] = (64, 32)
    embedding_dim: int = 8
    head_hidden: tuple[int, ...] = (64,)
    lr: float = 1e-3
    batch_size: int = 64
    max_epochs: int = 50
    patience: int = 5
    weight_decay: float = 0.0
    seed: int = 0
    use_context: bool = True
    std_floor: float = 1e-2

    @staticmethod
    def from_dict(raw: dict[str, Any]) -> Config:
        if not isinstance(raw, dict):
            raise ConfigError("the configuration must be a JSON object")
        known = {k for k, _, _ in _KEYS}
        unknown = sorted(set(raw) - known)
        if unknown:
            raise ConfigError(f"unknown configuration key(s) {', '.join(unknown)} (known: {', '.join(sorted(known))})")
        values: dict[str, Any] = {}
        for key, attr, default in _KEYS:
            v = raw.get(key, default)
            if key in ("contextHidden", "candidateHidden", "headHidden"):
                ok = isinstance(v, (list, tuple)) and all(_is_int(x) and x >= 1 for x in v) and (key == "headHidden" or len(v) >= 1)
                if not ok:
                    need = "a list of positive integers" + ("" if key == "headHidden" else " with at least one layer")
                    raise ConfigError(f"{key} must be {need}, got {v!r}")
                v = tuple(v)
            elif key in ("embeddingDim", "batchSize", "maxEpochs", "patience"):
                if not _is_int(v) or v < 1:
                    raise ConfigError(f"{key} must be a positive integer, got {v!r}")
            elif key == "seed":
                if not _is_int(v) or v < 0:
                    raise ConfigError(f"seed must be a non-negative integer, got {v!r}")
            elif key == "lr":
                if not _is_num(v) or not v > 0:
                    raise ConfigError(f"lr must be a positive number, got {v!r}")
                v = float(v)
            elif key == "weightDecay":
                if not _is_num(v) or v < 0:
                    raise ConfigError(f"weightDecay must be a non-negative number, got {v!r}")
                v = float(v)
            elif key == "stdFloor":
                if not _is_num(v) or not STD_FLOOR <= v <= MAX_STD_FLOOR:
                    raise ConfigError(f"stdFloor must be a finite number from {STD_FLOOR} (the format floor) to {MAX_STD_FLOOR}, got {v!r}")
                v = float(v)
            elif key == "useContext" and not isinstance(v, bool):
                raise ConfigError(f"useContext must be true or false, got {v!r}")
            values[attr] = v
        return Config(**values)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, attr, _ in _KEYS:
            v = getattr(self, attr)
            out[key] = list(v) if isinstance(v, tuple) else v
        return out


assert {f.name for f in fields(Config)} == {a for _, a, _ in _KEYS}


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _dense_specs(first_in: int, widths: tuple[int, ...]) -> list[tuple[int, int]]:
    out = []
    prev = first_in
    for w in widths:
        out.append((prev, w))
        prev = w
    return out


def _layout(config: Config, context_dim: int, numeric_dim: int) -> dict[str, list[tuple[int, int]]]:
    """(in, out) of every dense layer, by part."""
    ctx = _dense_specs(context_dim, config.context_hidden) if config.use_context else []
    cand = _dense_specs(numeric_dim, config.candidate_hidden)
    head_in = (ctx[-1][1] if ctx else 0) + config.embedding_dim + cand[-1][1]
    head = _dense_specs(head_in, (*config.head_hidden, 1))
    return {"contextEncoder": ctx, "candidateEncoder": cand, "head": head}


def _value_specs(config: Config, value_hidden: list[int]) -> list[tuple[int, int]]:
    """(in, out) of the layers of the value head: context encoder output -> value_hidden... -> 1."""
    return _dense_specs(config.context_hidden[-1], (*value_hidden, 1))


def count_weights(config: Config, context_dim: int, numeric_dim: int, n_types: int, value_hidden: list[int] | None = None) -> int:
    """Number of weights, biases and embedding values of the network this configuration builds (the quantity IMP-005 limits), the value head included."""
    layers = _layout(config, context_dim, numeric_dim)
    n = n_types * config.embedding_dim + sum(o * i + o for specs in layers.values() for i, o in specs)
    if value_hidden is not None and config.use_context:
        n += sum(o * i + o for i, o in _value_specs(config, value_hidden))
    return n


def _mlp(specs: list[tuple[int, int]]) -> nn.ModuleList:
    return nn.ModuleList(nn.Linear(i, o) for i, o in specs)


class CandidateScorer(nn.Module):
    """Context encoder, type embedding plus candidate encoder, and a scoring head giving one logit per candidate (module doc)."""

    def __init__(self, config: Config, context_dim: int, numeric_dim: int, n_types: int, value_hidden: list[int] | None = None) -> None:
        """`value_hidden` (default None: no head) are the widths of the hidden layers of the value head (may be empty: one linear layer)."""
        super().__init__()
        if value_hidden is not None:
            if not config.use_context:
                raise ValueError("a value head needs the context encoder (useContext is false)")
            if not isinstance(value_hidden, (list, tuple)) or not all(_is_int(w) and w >= 1 for w in value_hidden):
                raise ValueError(f"value_hidden must be a list of positive integers, got {value_hidden!r}")
        self.config = config
        self.value_hidden: list[int] | None = None if value_hidden is None else list(value_hidden)
        self.context_dim, self.numeric_dim, self.n_types = context_dim, numeric_dim, n_types
        layers = _layout(config, context_dim, numeric_dim)
        self.context_encoder = _mlp(layers["contextEncoder"]) if config.use_context else None
        self.type_embedding = nn.Embedding(n_types, config.embedding_dim)
        self.candidate_encoder = _mlp(layers["candidateEncoder"])
        self.head = _mlp(layers["head"])
        # created after every policy parameter: the draws of the policy parameters are the same with and without the head
        self.value_head = None if value_hidden is None else _mlp(_value_specs(config, self.value_hidden))
        self.register_buffer("norm_context_mean", torch.zeros(context_dim))
        self.register_buffer("norm_context_std", torch.ones(context_dim))
        self.register_buffer("norm_candidate_mean", torch.zeros(numeric_dim))
        self.register_buffer("norm_candidate_std", torch.ones(numeric_dim))

    def set_normalization(
        self, context_mean: torch.Tensor, context_std: torch.Tensor, candidate_mean: torch.Tensor, candidate_std: torch.Tensor
    ) -> None:
        """The standardisation `(x - mean) / std` applied to the raw inputs inside the model (the stds must already be clamped by the caller)."""
        for name, v in (
            ("norm_context_mean", context_mean),
            ("norm_context_std", context_std),
            ("norm_candidate_mean", candidate_mean),
            ("norm_candidate_std", candidate_std),
        ):
            getattr(self, name).copy_(v)

    def architecture(self) -> dict[str, Any]:
        """The `architecture` object of the model JSON (IMP-002 / model.ts)."""
        layers = _layout(self.config, self.context_dim, self.numeric_dim)
        spec = lambda pairs: [{"in": i, "out": o} for i, o in pairs]
        return {
            "activation": "relu",
            "contextEncoder": spec(layers["contextEncoder"]),
            "typeEmbedding": {"vocab": self.n_types, "dim": self.config.embedding_dim},
            "candidateEncoder": spec(layers["candidateEncoder"]),
            "head": spec(layers["head"]),
        }

    def _run(
        self, context: torch.Tensor, types: torch.Tensor, numeric: torch.Tensor, mask: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor | None]:
        """(logits [B, M], the context encoder output [B, E] or None without a context encoder). The context encoder runs once."""
        b, m = types.shape
        x = numeric
        x = (x - self.norm_candidate_mean) / self.norm_candidate_std
        for layer in self.candidate_encoder:
            x = torch.relu(layer(x))
        parts = [self.type_embedding(types), x]
        c = None
        if self.context_encoder is not None:
            c = (context - self.norm_context_mean) / self.norm_context_std
            for layer in self.context_encoder:
                c = torch.relu(layer(c))
            parts.insert(0, c.unsqueeze(1).expand(b, m, c.shape[-1]))
        h = torch.cat(parts, dim=-1)
        for i, layer in enumerate(self.head):
            h = layer(h)
            if i < len(self.head) - 1:
                h = torch.relu(h)
        return h.squeeze(-1).masked_fill(~mask, float("-inf")), c

    def forward(self, context: torch.Tensor, types: torch.Tensor, numeric: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        """context [B, C], types [B, M] int64, numeric [B, M, K], mask [B, M] bool -> logits [B, M]; masked (padded) slots are -inf."""
        return self._run(context, types, numeric, mask)[0]

    def forward_policy_value(
        self, context: torch.Tensor, types: torch.Tensor, numeric: torch.Tensor, mask: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor]:
        """(logits [B, M] exactly as `forward`, value [B]): the value head reads the context encoder output that the same pass computed for the logits."""
        if self.value_head is None:
            raise RuntimeError("this network has no value head (construct it with value_hidden)")
        logits, c = self._run(context, types, numeric, mask)
        assert c is not None
        v = c
        for i, layer in enumerate(self.value_head):
            v = layer(v)
            if i < len(self.value_head) - 1:
                v = torch.relu(v)
        return logits, v.squeeze(-1)

    def loss(
        self, context: torch.Tensor, types: torch.Tensor, numeric: torch.Tensor, mask: torch.Tensor, chosen: torch.Tensor
    ) -> torch.Tensor:
        """Mean over the decisions of the cross-entropy of the softmax over the legal candidates against the teacher's chosen index."""
        return masked_cross_entropy(self(context, types, numeric, mask), chosen)


def masked_cross_entropy(logits: torch.Tensor, chosen: torch.Tensor) -> torch.Tensor:
    """`logits` has -inf in the padding, so the softmax is over the real candidates only. Every row has at least one candidate."""
    return torch.nn.functional.cross_entropy(logits, chosen)
