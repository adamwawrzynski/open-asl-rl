"""Builds the training dataset of the schema 2 parity fixture from its `decisions.json` (R5b, IMF-002).

    cd python/tests && uv run python parity_v2_fixture.py <fork>/packages/bots/test/fixtures/imitation-parity-v2/decisions.json <empty dataset dir>

The fixture model of the fork is a small one trained by the REAL trainer (`asl_rl.train_bc`) on the decisions of the fixture themselves, so its normalisation has the
scale of the real schema 2 features (a path cost capped at 99, board coordinates ...) and the parity check meets that scale. The "teacher's" choice of a decision is
the candidate with the largest first numeric feature (deterministic; the fixture needs weights that are not trivial, not a strong policy); every fourth decision is
validation, the rest train. The dataset manifest names feature schema 2 and the lists of the decisions file (which the fork's generator writes from its own
`CONTEXT_FEATURE_NAMES_V2` / `CANDIDATE_FEATURE_NAMES_V2` / `ACTION_TYPES`).
"""

import json
import sys
from pathlib import Path

from test_dataset import MANIFEST, craft, write_manifest


def build(decisions_file: str | Path, out: Path) -> dict:
    doc = json.loads(Path(decisions_file).read_text())
    assert doc["featureSchema"] == 2 and doc["actionTypes"] == MANIFEST["actionTypes"], (
        "the vocabulary of the fixture dataset is the R5 one"
    )
    c, k = len(doc["contextFeatureNames"]), len(doc["candidateFeatureNames"])
    scenarios = MANIFEST["scenarios"]
    samples = []
    for i, d in enumerate(doc["decisions"]):
        cands = [(cand["type"], cand["numeric"]) for cand in d["candidates"]]
        firsts = [numeric[0] for _, numeric in cands]
        samples.append(
            {
                "context": d["context"],
                "cands": cands,
                "chosen": firsts.index(max(firsts)),
                "scenario": scenarios.index(d["scenario"]),
                "seat": int(d["attacker"]),
                "turn": min(int(d["turn"]), 255),
                "split": 1 if i % 4 == 3 else 0,
            }
        )
    out.mkdir(parents=True, exist_ok=True)
    manifest = craft(out, samples, c=c, k=k, n_types=len(doc["actionTypes"]), n_scenarios=len(scenarios))
    manifest["featureSchema"] = 2
    manifest["contextFeatureNames"] = doc["contextFeatureNames"]
    manifest["candidateFeatureNames"] = doc["candidateFeatureNames"]
    write_manifest(out, manifest)
    return manifest


if __name__ == "__main__":
    build(sys.argv[1], Path(sys.argv[2]))
    print(f"dataset written to {sys.argv[2]}")
