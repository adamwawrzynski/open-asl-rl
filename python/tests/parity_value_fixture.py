"""Builds the model of the policy-value parity fixture (R6, PPO-001) from the decisions of the schema 2 parity fixture.

    cd python/tests && PYTHONPATH=..:. uv run --no-sync python parity_value_fixture.py <fork>/packages/bots/test/fixtures/imitation-parity-v2/decisions.json <empty out dir>

writes `<out>/model.json` (a schema 2 model with a value head, the format of `packages/bots/src/imitation/model.ts` of the fork) and `<out>/config.json` (the
configuration it was built with). The network is the real `CandidateScorer` with a value head, its normalisation is that of the decisions (`compute_normalization`,
`stdFloor` 0.01: the scale of the real schema 2 features), initialised from a seed and moved by a few full-batch AdamW steps on the policy cross-entropy (the teacher's
choice of `parity_v2_fixture`) plus `valueCoef` times the squared error of the value to a synthetic target, `tanh(mean of the normalised context)`, so that the policy and
the value weights are not the initial draws. The weights are not a strong policy or value function; they only need to be non-trivial. Deterministic (CPU, one thread).
"""

import sys
import tempfile
from pathlib import Path

import torch
from parity_v2_fixture import build

from asl_rl import dataset, train_bc
from asl_rl.model import CandidateScorer, Config, masked_cross_entropy

CONFIG = {
    "contextHidden": [12],
    "candidateHidden": [12],
    "embeddingDim": 4,
    "headHidden": [12],
    "lr": 0.01,
    "stdFloor": 0.01,
    "seed": 0,
}
VALUE_HIDDEN = [8, 4]
STEPS = 40
VALUE_COEF = 0.5


def _initial(decisions_file: str | Path, ds_dir: Path) -> tuple[CandidateScorer, train_bc.Data, dict, Config]:
    manifest = build(decisions_file, ds_dir)
    config = Config.from_dict(CONFIG)
    train_ds = dataset.load(ds_dir, ("train",))
    torch.manual_seed(config.seed)
    model = CandidateScorer(
        config,
        len(manifest["contextFeatureNames"]),
        len(manifest["candidateFeatureNames"]),
        len(manifest["actionTypes"]),
        value_hidden=VALUE_HIDDEN,
    )
    model.set_normalization(*(torch.from_numpy(a) for a in train_bc.compute_normalization(train_ds, config.std_floor)))
    return model, train_bc.to_data(train_ds), manifest, config


def untrained(decisions_file: str | Path) -> CandidateScorer:
    """The model before any step (a seeded initialisation with the normalisation of the decisions)."""
    with tempfile.TemporaryDirectory() as d:
        return _initial(decisions_file, Path(d) / "ds")[0]


def build_model(decisions_file: str | Path, ds_dir: Path) -> tuple[CandidateScorer, dict, Config]:
    prev_threads, prev_det = torch.get_num_threads(), torch.are_deterministic_algorithms_enabled()
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    try:
        model, data, manifest, config = _initial(decisions_file, ds_dir)
        opt = torch.optim.AdamW(model.parameters(), lr=config.lr)
        context, types, numeric, mask, chosen = data.batch(torch.arange(len(data)))
        target = torch.tanh(((context - model.norm_context_mean) / model.norm_context_std).mean(dim=1))
        model.train()
        for _ in range(STEPS):
            logits, value = model.forward_policy_value(context, types, numeric, mask)
            loss = masked_cross_entropy(logits, chosen) + VALUE_COEF * torch.mean((value - target) ** 2)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        model.eval()
        return model, manifest, config
    finally:
        torch.set_num_threads(prev_threads)
        torch.use_deterministic_algorithms(prev_det)


def build_fixture(decisions_file: str | Path, out: Path) -> dict:
    """Writes model.json and config.json into `out` (created); returns the model document."""
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as d:
        ds = Path(d) / "ds"
        model, manifest, config = build_model(decisions_file, ds)
        provenance = train_bc.build_provenance(manifest, (ds / "manifest.json").read_bytes(), config)
    doc = train_bc.export_model(model, manifest, provenance)
    train_bc._dump(out / "model.json", doc)
    fixture_config = {
        "config": config.to_dict(),
        "valueHidden": VALUE_HIDDEN,
        "steps": STEPS,
        "valueCoef": VALUE_COEF,
        "valueTarget": "tanh(mean(normalised context))",
    }
    train_bc._dump(out / "config.json", fixture_config, indent=2)
    return doc


def main(argv: list[str]) -> None:
    doc = build_fixture(argv[1], Path(argv[2]))
    print(f"policy-value model written to {argv[2]} ({len(doc['value']['layers'])} value layers)")


if __name__ == "__main__":
    main(sys.argv)
