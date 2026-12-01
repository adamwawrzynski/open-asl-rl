"""The Python logits of the parity fixture (task 4.5, IMP-003).

    uv run python -m asl_rl.parity --model <model.json> --decisions <decisions.json> --out <logits.json>

The network is rebuilt from the exported model JSON ONLY (the format of `packages/bots/src/imitation/model.ts` of the fork), the way the TypeScript forward pass
does it: float32 weights read as float64, float64 arithmetic, then each logit rounded to float32 and written so that it round-trips exactly. Nothing of
`asl_rl.model` or torch is used here: `tests/test_parity.py` checks these logits against the torch `CandidateScorer` forward of the trained model, which is what
makes them "the Python logits" of IMP-003.

The model names its feature schema (1: the R5 encoding, 2: the R5b one, IMF-002); the generator scores both with the same code, because the input sizes are those of
the model (a model whose `featureSchema` is anything else, or whose feature name lists do not have the sizes of its first layers, is refused). The decisions are
the vectors of that schema; a vector of the other schema's width is refused by its length. The output format is the same for both schemas.

decisions file: `{"schema": 1, "decisions": [{"context": [C numbers], "candidates": [{"type": <index into actionTypes>, "numeric": [K numbers]}, ...]}, ...]}`
(any further keys of a decision, e.g. `scenario`, are ignored). Every number must be a finite float32-exact value. A file that does not fit the model is
refused (`parity: refused: ...`, exit code 2) and nothing is written.

logits file: `{"schema": 1, "count": N, "modelSha256", "decisionsSha256" (of the input files), "logits": [[one float32-exact logit per candidate]...]}`, written
deterministically (same inputs, same bytes).

A model with a value head (R6, PPO-001: the optional top-level `value` section `{"hidden": [...], "layers": [{"weights": [[...]], "bias": [...]}, ...]}`, a relu MLP
over the output of the context encoder, nested rows `[out][in]`, validated as the loader of the fork does) also gets `"values": [one float32-exact value per decision]`
after the logits (the value of a decision does not depend on its candidates, a decision without candidates still has one). A model without the section gets exactly
the file it got before the value head existed (no `values` key).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np

# the feature schemas a model may name (R5: 1, R5b: 2); the sizes of its lists are its own, nothing here knows them
FEATURE_SCHEMAS = (1, 2)
STD_FLOOR = 1e-6  # (x - mean) / max(std, STD_FLOOR), as the loader and the forward pass of the fork


def normalise(x: np.ndarray, mean: np.ndarray, std: np.ndarray) -> np.ndarray:
    """`(x - mean) / max(std, STD_FLOOR)`: the standardisation of the loader and of the forward pass of the fork (the format floor, whatever the trainer stored)."""
    return (x - mean) / np.maximum(std, STD_FLOOR)


class ParityError(Exception):
    """An input that cannot be scored: refused, never repaired."""


def _read_json(path: str | Path, what: str) -> tuple[Any, bytes]:
    try:
        raw = Path(path).read_bytes()
    except OSError as e:
        raise ParityError(f"cannot read the {what} {path}: {e.strerror or e}") from e
    try:
        return json.loads(raw), raw
    except ValueError as e:
        raise ParityError(f"{what} {path} is not valid JSON ({e})") from e


def _is_number(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _check_f32(x: Any, label: str) -> float:
    if not _is_number(x):
        raise ParityError(f"{label} is not a number ({x!r})")
    if not np.isfinite(x):
        raise ParityError(f"{label} is not finite ({x!r})")
    with np.errstate(over="ignore", under="ignore"):
        f = float(np.float32(x))
    if f != x:
        raise ParityError(f"{label} is {x!r}, it must be a float32-exact number (the nearest float32 is {f!r})")
    return float(x)


def _vector(v: Any, length: int, label: str) -> np.ndarray:
    if not isinstance(v, list):
        raise ParityError(f"{label} must be a list of {length} numbers")
    if len(v) != length:
        raise ParityError(f"{label} has length {len(v)}, expected {length}")
    return np.array([_check_f32(x, f"{label}[{i}]") for i, x in enumerate(v)], dtype=np.float64)


class Network:
    """The network of an exported model JSON, evaluated in float64 on its float32 values."""

    def __init__(self, doc: Any) -> None:
        if not isinstance(doc, dict):
            raise ParityError("the model must be a JSON object")
        fs = doc.get("featureSchema")
        if not isinstance(fs, int) or isinstance(fs, bool) or fs not in FEATURE_SCHEMAS:
            raise ParityError(f"featureSchema is {fs!r}, the generator scores feature schemas {' and '.join(map(str, FEATURE_SCHEMAS))}")
        self.feature_schema: int = fs
        try:
            arch = doc["architecture"]
            self.ctx_layers = self._dense(doc, "contextEncoder", arch["contextEncoder"])
            self.cand_layers = self._dense(doc, "candidateEncoder", arch["candidateEncoder"])
            self.head_layers = self._dense(doc, "head", arch["head"])
            self.vocab, dim = int(arch["typeEmbedding"]["vocab"]), int(arch["typeEmbedding"]["dim"])
            self.embedding = self._tensor(doc, "typeEmbedding.weight", [self.vocab, dim])
            norm = doc["normalization"]
            self.ctx_dim, self.cand_dim = self.ctx_layers[0][0].shape[1], self.cand_layers[0][0].shape[1]
            self.norm_ctx = (
                _vector(norm["context"]["mean"], self.ctx_dim, "normalization.context.mean"),
                _vector(norm["context"]["std"], self.ctx_dim, "normalization.context.std"),
            )
            self.norm_cand = (
                _vector(norm["candidate"]["mean"], self.cand_dim, "normalization.candidate.mean"),
                _vector(norm["candidate"]["std"], self.cand_dim, "normalization.candidate.std"),
            )
        except (KeyError, TypeError, IndexError) as e:
            raise ParityError(f"the model document is incomplete or malformed ({type(e).__name__}: {e})") from e
        for key, inputs in (("contextFeatureNames", self.ctx_dim), ("candidateFeatureNames", self.cand_dim)):
            names = doc.get(key)
            if not isinstance(names, list) or len(names) != inputs:
                raise ParityError(
                    f"{key} has {len(names) if isinstance(names, list) else None} names, the model of feature schema {fs} takes {inputs} inputs there"
                )
        want_head_in = self.ctx_layers[-1][0].shape[0] + dim + self.cand_layers[-1][0].shape[0]
        if self.head_layers[0][0].shape[1] != want_head_in:
            raise ParityError(
                f"head.0 takes {self.head_layers[0][0].shape[1]} inputs, expected {want_head_in} (context + embedding + candidate)"
            )
        self.ctx_out = self.ctx_layers[-1][0].shape[0]
        self.emb_dim = dim
        self.value_layers: list[tuple[np.ndarray, np.ndarray]] | None = self._value(doc["value"]) if "value" in doc else None

    def _value(self, raw: Any) -> list[tuple[np.ndarray, np.ndarray]]:
        """The value head of the model JSON (PPO-001), refused with the first difference as the loader of the fork does (`hidden` against `layers`, widths, float32)."""
        if not isinstance(raw, dict):
            raise ParityError(f"value must be an object {{hidden, layers}} (got {raw!r})")
        hidden = raw.get("hidden")
        if not isinstance(hidden, list) or not all(isinstance(h, int) and not isinstance(h, bool) and h >= 1 for h in hidden):
            raise ParityError(f"value.hidden must be a list of positive integers (got {hidden!r})")
        layers = raw.get("layers")
        if not isinstance(layers, list) or not layers:
            raise ParityError(f"value.layers must be a non-empty list of {{weights, bias}} (got {layers!r})")
        if len(layers) != len(hidden) + 1:
            raise ParityError(
                f"value.layers has {len(layers)} layers, expected {len(hidden) + 1} (hidden has {len(hidden)} entries plus the output layer)"
            )
        out_layers: list[tuple[np.ndarray, np.ndarray]] = []
        prev = self.ctx_out
        for k, layer in enumerate(layers):
            out = 1 if k == len(layers) - 1 else hidden[k]
            if not isinstance(layer, dict):
                raise ParityError(f"value.layers[{k}] must be an object {{weights, bias}}")
            rows = layer.get("weights")
            if not isinstance(rows, list):
                raise ParityError(f"value.layers[{k}].weights must be a list of {out} rows")
            if len(rows) != out:
                raise ParityError(f"value.layers[{k}].weights has {len(rows)} rows, expected {out}")
            w = np.array([_vector(row, prev, f"value.layers[{k}].weights[{j}]") for j, row in enumerate(rows)], dtype=np.float64).reshape(
                out, prev
            )
            out_layers.append((w, _vector(layer.get("bias"), out, f"value.layers[{k}].bias")))
            prev = out
        return out_layers

    @staticmethod
    def _tensor(doc: dict[str, Any], name: str, shape: list[int]) -> np.ndarray:
        t = doc["weights"].get(name)
        if not isinstance(t, dict) or t.get("shape") != shape:
            raise ParityError(
                f"tensor {name} is missing or has shape {None if not isinstance(t, dict) else t.get('shape')}, expected {shape}"
            )
        data = t.get("data")
        n = int(np.prod(shape))
        if not isinstance(data, list) or len(data) != n:
            raise ParityError(f"tensor {name} data has length {len(data) if isinstance(data, list) else None}, expected {n}")
        return np.array([_check_f32(x, f"tensor {name} data[{i}]") for i, x in enumerate(data)], dtype=np.float64).reshape(shape)

    def _dense(self, doc: dict[str, Any], prefix: str, specs: list[dict[str, int]]) -> list[tuple[np.ndarray, np.ndarray]]:
        if not specs:
            raise ParityError(f"architecture.{prefix} has no layer")
        return [
            (self._tensor(doc, f"{prefix}.{i}.weight", [s["out"], s["in"]]), self._tensor(doc, f"{prefix}.{i}.bias", [s["out"]]))
            for i, s in enumerate(specs)
        ]

    def forward(self, context: np.ndarray, types: list[int], numeric: np.ndarray) -> tuple[list[float], float | None]:
        """(one logit per candidate, the value or None without a head). The context encoder runs once and feeds the scoring head and the value head."""
        c = normalise(context, *self.norm_ctx)
        for w, b in self.ctx_layers:
            c = np.maximum(c @ w.T + b, 0.0)
        logits: list[float] = []
        if types:
            x = normalise(numeric, *self.norm_cand)
            for w, b in self.cand_layers:
                x = np.maximum(x @ w.T + b, 0.0)
            h = np.concatenate([np.broadcast_to(c, (len(types), c.shape[0])), self.embedding[types], x], axis=1)
            for i, (w, b) in enumerate(self.head_layers):
                h = h @ w.T + b
                if i < len(self.head_layers) - 1:
                    h = np.maximum(h, 0.0)
            logits = [float(np.float32(v)) for v in h[:, 0]]
        value = None
        if self.value_layers is not None:
            v = c
            for i, (w, b) in enumerate(self.value_layers):
                v = v @ w.T + b
                if i < len(self.value_layers) - 1:
                    v = np.maximum(v, 0.0)
            value = float(np.float32(v[0]))
        return logits, value

    def logits(self, context: np.ndarray, types: list[int], numeric: np.ndarray) -> list[float]:
        """One logit per candidate: `head(concat(ctx, embedding[type], candidate encoding))`, ctx the same for every candidate."""
        return self.forward(context, types, numeric)[0]


def score(net: Network, doc: Any) -> tuple[list[list[float]], list[float] | None]:
    """The logits of every decision and, for a model with a value head, the value of every decision (None without one)."""
    if not isinstance(doc, dict) or not isinstance(doc.get("decisions"), list):
        raise ParityError("the decisions file must be an object with a `decisions` list")
    out: list[list[float]] = []
    values: list[float] = []
    for d, dec in enumerate(doc["decisions"]):
        if not isinstance(dec, dict) or not isinstance(dec.get("candidates"), list):
            raise ParityError(f"decision {d}: must be an object with `context` and a `candidates` list")
        context = _vector(dec.get("context"), net.ctx_dim, f"decision {d}: context")
        types: list[int] = []
        rows: list[np.ndarray] = []
        for i, cand in enumerate(dec["candidates"]):
            if not isinstance(cand, dict):
                raise ParityError(f"decision {d} candidate {i}: must be an object {{type, numeric}}")
            t = cand.get("type")
            if not isinstance(t, int) or isinstance(t, bool) or not 0 <= t < net.vocab:
                raise ParityError(f"decision {d} candidate {i}: type {t!r} is not an integer index in [0, {net.vocab})")
            types.append(t)
            rows.append(_vector(cand.get("numeric"), net.cand_dim, f"decision {d} candidate {i}: numeric"))
        numeric = np.array(rows, dtype=np.float64).reshape(len(rows), net.cand_dim)
        logits, value = net.forward(context, types, numeric)
        out.append(logits)
        if value is not None:
            values.append(value)
    return out, (values if net.value_layers is not None else None)


def score_decisions(net: Network, doc: Any) -> list[list[float]]:
    """The logits only (the entry point of the generator before the value head existed)."""
    return score(net, doc)[0]


def generate(model_path: str | Path, decisions_path: str | Path, out_path: str | Path) -> int:
    """Writes the logits file; returns the number of decisions. Nothing is written when anything is refused."""
    model, model_bytes = _read_json(model_path, "model")
    decisions, decisions_bytes = _read_json(decisions_path, "decisions file")
    logits, values = score(Network(model), decisions)
    doc: dict[str, Any] = {
        "schema": 1,
        "count": len(logits),
        "modelSha256": hashlib.sha256(model_bytes).hexdigest(),
        "decisionsSha256": hashlib.sha256(decisions_bytes).hexdigest(),
        "logits": logits,
    }
    if values is not None:
        doc["values"] = values
    Path(out_path).write_text(json.dumps(doc, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return len(logits)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="asl_rl.parity", description="The Python logits of the parity fixture (IMP-003), computed from the exported model JSON only."
    )
    parser.add_argument("--model", required=True, help="exported model.json")
    parser.add_argument("--decisions", required=True, help="decisions JSON (context and candidates of every decision)")
    parser.add_argument("--out", required=True, help="logits JSON to write")
    args = parser.parse_args(argv)
    try:
        n = generate(args.model, args.decisions, args.out)
    except ParityError as e:
        print(f"parity: refused: {e}", file=sys.stderr)
        return 2
    print(f"parity: {n} decisions scored, logits written to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
