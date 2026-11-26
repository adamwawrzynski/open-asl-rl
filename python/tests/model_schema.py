"""The model JSON rules of `loadImitationModel` (packages/bots/src/imitation/model.ts of the fork), re-implemented in Python for the offline export check.

The real loader is run too when the fork checkout and its node_modules are there (see test_train_bc.py); this is the check that always runs.
"""

import math

import numpy as np

MAX_WEIGHTS = 200000


def _f32(x, label: str) -> None:
    assert isinstance(x, (int, float)) and not isinstance(x, bool), f"{label} is not a number: {x!r}"
    assert math.isfinite(x), f"{label} is not finite"
    assert float(np.float32(x)) == x, f"{label} = {x!r} is not float32-exact"


def check_model(doc: dict, manifest: dict) -> int:
    """Asserts every rule of the loader against `doc` (names against the dataset manifest, which stands for the code's vocabulary). Returns the weight count."""
    assert doc["schema"] == 1 and doc["featureSchema"] == manifest["featureSchema"]
    for key in ("actionTypes", "contextFeatureNames", "candidateFeatureNames"):
        assert doc[key] == manifest[key], key
    c, k, t = len(manifest["contextFeatureNames"]), len(manifest["candidateFeatureNames"]), len(manifest["actionTypes"])
    for which, dim in (("context", c), ("candidate", k)):
        for stat in ("mean", "std"):
            v = doc["normalization"][which][stat]
            assert len(v) == dim
            for i, x in enumerate(v):
                _f32(x, f"normalization.{which}.{stat}[{i}]")
        assert all(s >= 1e-6 for s in doc["normalization"][which]["std"]), "std is clamped at 1e-6"
    arch = doc["architecture"]
    assert arch["activation"] == "relu"

    def chain(key: str, first_in: int) -> int:
        layers = arch[key]
        assert len(layers) >= 1 and layers[0]["in"] == first_in, key
        for i in range(1, len(layers)):
            assert layers[i]["in"] == layers[i - 1]["out"], f"{key}[{i}]"
        assert all(isinstance(x["in"], int) and isinstance(x["out"], int) and x["in"] >= 1 and x["out"] >= 1 for x in layers)
        return layers[-1]["out"]

    ctx_out = chain("contextEncoder", c)
    cand_out = chain("candidateEncoder", k)
    emb = arch["typeEmbedding"]
    assert emb["vocab"] == t and emb["dim"] >= 1
    head_out = chain("head", ctx_out + emb["dim"] + cand_out)
    assert head_out == 1
    expected: dict[str, list[int]] = {}
    count = t * emb["dim"]
    for prefix in ("contextEncoder", "candidateEncoder", "head"):
        for i, layer in enumerate(arch[prefix]):
            expected[f"{prefix}.{i}.weight"] = [layer["out"], layer["in"]]
            expected[f"{prefix}.{i}.bias"] = [layer["out"]]
            count += layer["out"] * layer["in"] + layer["out"]
    expected["typeEmbedding.weight"] = [t, emb["dim"]]
    assert count <= MAX_WEIGHTS
    assert set(doc["weights"]) == set(expected), "tensor names"
    for name, shape in expected.items():
        tensor = doc["weights"][name]
        assert tensor["shape"] == shape, name
        assert len(tensor["data"]) == int(np.prod(shape)), name
        for i, x in enumerate(tensor["data"]):
            _f32(x, f"{name}[{i}]")
    prov = doc["provenance"]
    for key in ("datasetHash", "seedPrefix", "configHash", "trainerCommit", "engineCommit"):
        assert isinstance(prov[key], str), key
    for key in ("games", "samples"):
        assert isinstance(prov[key], int) and not isinstance(prov[key], bool), key
    assert isinstance(prov["libraries"], dict)
    return count
