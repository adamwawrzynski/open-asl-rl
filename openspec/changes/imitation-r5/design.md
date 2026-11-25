## Context

`experiments/PLAN.md` R5 asks whether a policy network WITHOUT search can approach the strength of a search teacher. R3 gives the teacher
(`mcts2`, accepted or not by SEA-004), R4 gives the position features (`valueFeatures`) and the validation scaffolding (cluster
bootstrap, seed guards, `validate --mode ...`). The engine imposes the shape of the problem: an `Action` is an untyped bag
`{type, side, decisionId, ...}` with about 100 `type` strings, the legal set comes from the TRUE state while bots see a redacted view,
and one decision is one action (there is no per-action key and no fixed action head in the engine). The repositories contain no Python today.

Machine constraint: the R3 calibration and validation measure time on the shared machine. This change is specification and design until they have
finished; the controller tasks (data play, training, cost, acceptance) start afterwards.

## Goals / Non-goals

**Goals:** a measured answer to "does behaviour cloning of the teacher give a cheap bot of comparable strength on the 14 search scenarios";
a Python toolchain that R6 can reuse; an inference bot that runs in the browser and the arena with no dependency.

**Non-goals:** a live Node-Python bridge, PPO or self-play (R6), ONNX or WASM, hidden-information scenarios (they stay plain Heuristic 2),
dataset aggregation (DAgger), a convolutional board encoder, changing the rules, Heuristic 2 or the search bots.

## Decisions

### D1 — The policy is a candidate scorer (pointer network), not a fixed head with a mask
For each decision the network scores every legal candidate and the softmax runs over the legal list. The mask is the legal list itself.
- Alternative: a fixed head over a global action vocabulary with a boolean mask. Rejected: the actions carry unit lists, hexes and targets
  (a combinatorial space, not a vocabulary of about 100 types); a head would need a factorised pointer decoder anyway.
- Alternative: autoregressive factorised actions (type, then unit, then target). Rejected for R5: it multiplies the decisions and needs the
  engine to expose partial legality that it does not have.
- Cost of the choice: candidates need hand-made features (IMD-002); the network cannot see the unit identity beyond those features. Accepted: it is the smallest
  model that can be falsified by the gate, and R6 can swap the encoder without touching the interface.

### D2 — The interface between TypeScript and Python is an offline dataset; the live bridge is deferred to R6
PLAN lists a Node-Python bridge for R5. Behaviour cloning does not need one: the samples exist before training, so shards of flat binary
float32 plus a manifest (IMD-004) are the whole interface, reproducible (sha256), cacheable and readable from both languages.
- Alternative: a live batched bridge (stdio length-prefixed frames, a local socket or HTTP) used by the trainer to query the engine. Rejected for R5:
  it adds a process protocol, error handling and throughput work with no use before R6 (PPO needs environment stepping); building it now means
  building it without its real requirements.
- Alternative: running the engine inside Python (a port) — contradicts the standing rule that the engine stays TypeScript.
- Cost of the choice: R6 must build the bridge anyway (recorded as an R6 prerequisite). Mitigation: the feature code and the model format
  of R5 are what the bridge will carry, so nothing here is thrown away.

### D3 — The Python scaffold: `python/` at the root of the RL repo
`python/pyproject.toml` (uv, Python 3.13 as installed, `requires-python >=3.12`), package `asl_rl`, dependencies torch, numpy; dev dependencies pytest and ruff;
a committed `uv.lock`. Commands: `uv run pytest`, `uv run python -m asl_rl.train_bc --dataset <dir> --config <json> --out <dir>`. Training is seeded and
deterministic (`torch.use_deterministic_algorithms(True)`, fixed seeds, single-thread data order). Torch is CPU on the Mac and CUDA on the GPU box through the same
lock (the machine chooses its wheel; the byte-identical determinism check applies per machine, the TS parity test applies across machines within 1e-4).
`experiments/M1-r2b-survey.md` says `uv 0.7.12`, Python 3.13.7 and cached torch wheels exist offline: task 1.3 verifies it and, if not available offline, the
controller reports it instead of downloading silently.
- Alternative: no Python at all, a trainer written in TypeScript (as the R4 logistic regression was). Possible for a small MLP, and would drop one toolchain.
  Rejected: R6 (PPO) needs autograd, optimisers, GPU and a mature ecosystem, and PLAN names PyTorch; two trainers would diverge. This is the
  decision most open to the user (checkpoint 1): choosing a TS trainer shrinks R5 but moves the Python scaffold to R6 unchanged.
- Alternative: Python in a separate repository. Rejected: the dataset hash, the model provenance and the pinned engine commit belong with the experiments.
- Where the hook says `ruff` is missing: the repository hooks run `uv run ruff` in the working directory; the scaffold adds ruff as a dev dependency so the hook has something to run
  once `python/` exists (the hook is run from the repo root, so a root `pyproject.toml` is NOT added; the scaffold keeps its own and the hook failure at the root is a known harmless message).

### D4 — Inference is a pure TypeScript forward pass over a JSON model
The model is an MLP (context encoder, candidate encoder with a type embedding, scoring head). TS reads the weights from JSON and multiplies matrices
in a few dozen lines, with no dependency, so the same code runs in the browser, in arena workers and later in a server. Parity with Python is a tested
contract (IMP-003: a committed fixture, 1e-4).
- Alternative: ONNX Runtime Web or WASM. Rejected for R5: a heavy dependency for a network of at most 200000 weights; reconsidered if R6 needs larger ones.
- Alternative: call Python from the arena at play time. Rejected: it is the live bridge of D2, and cost would be dominated by IPC.

### D5 — Teacher and data
The teacher is frozen before data play (IME-001): `mcts2` if accepted by SEA-004, else the best registered Heuristic 2 variant. It plays both seats against default
Heuristic 2, with mirrors, on the 14 scenarios; every teacher decision with more than one legal action is a sample. Opponent decisions are not learned from.
A search teacher costs about 100 core-seconds per game at P=16, so the number of games is bounded by a stated core-second budget (the config), not by a
wish. When the teacher is a Heuristic 2 variant the data are cheap and the question changes: the student then imitates a heuristic, and PC2 is
`not applicable` when that heuristic's gain over default Heuristic 2 is below 0.05 (the experiment still answers "does cloning lose strength and what does it cost").
- Known weakness (stated in the report, IME-006): behaviour cloning sees only teacher states, so the student's own mistakes lead to states the data never covered
  (compounding error). DAgger (querying the teacher on the student's states) is the standard remedy and is left to a follow-up because it needs the teacher
  online, i.e. the live bridge or a TS-side teacher loop.
- Intra-turn memory of Heuristic 2 means a teacher that is Heuristic 2 chooses partly by remembered state that the sample does not contain. The extractor
  records the action actually played, so the label is right, but part of the label may be unpredictable from the features; the gate (IME-002) measures how far this goes.

### D6 — Features
Context features reuse the R4 `valueFeatures` UNCHANGED (attacker-fixed, as VAL-001 requires) plus a `sideIsScenarioAttacker` flag, the phase and the decision kind (the turn fraction is already in `valueFeatures`); candidate features are the action
type embedding plus the hand-made numeric vector of IMD-002 (counts, distance to objectives, progress, firepower, range). Unknowns (a piece hidden from the redacted
view) are 0 with a flag. No raw board tensors in R5.
- Alternative: raw board encoding with a convolutional or graph network. Rejected for R5: it needs far more data than a search teacher can produce, and a
  failure would not say whether representation or data was the problem. The hand-made features give a falsifiable first rung.

### D7 — Split, gate, acceptance
Cluster split by `(scenario, baseSeed)` (IMD-004) so both mirrors and every turn of one game stay together; the gate (IME-002) compares top-1 agreement
against four baselines with a paired cluster bootstrap; acceptance (IME-004) plays real games against fresh seeds and mirrors R3/R4 (an attacker group like SV1 of R3, `pass`
guard, defender guard, integrity). The step from agreement to strength is not assumed: high agreement can still lose games, and low agreement
can win them, which is why the gate only stops the run and acceptance decides.

### D8 — Fall-back
Outside the 14 scenarios, and whenever featurising or scoring fails, the bot plays Heuristic 2 (IMP-004). Fall-backs inside the 14 scenarios count against
integrity (PC6): a student that silently hands decisions to Heuristic 2 must not look like a good student.

## Rulings

- Ruling: no live bridge in R5 — an offline dataset is enough for behaviour cloning and the bridge is unspecifiable without R6's stepping needs — cost if wrong: R6 starts with one extra protocol task.
- Ruling: Python is introduced as `python/` with uv and torch — PLAN names PyTorch and R6 needs it — cost if wrong: a toolchain that a TS trainer would have avoided for R5 alone (the user may overrule at checkpoint 1).
- Ruling: candidate scorer instead of a masked fixed head — the action space is not a vocabulary — cost if wrong: hand-made candidate features may under-represent actions.
- Ruling: gate thresholds (lower bound above 0.05 over the best baseline, top-3 above 0.70) and acceptance thresholds (PC1 -0.05, PC2 0.5 of the teacher's gain, PC3 0.25x a search teacher or 2x Heuristic 2, PC4 -0.02, PC5 -0.05, delivery gain 0.05) are proposals set before any data exist, mirroring R3 and R4 where they exist — cost if wrong: a rejected student that a looser rule would have accepted, or the reverse; the checkpoint is where the user changes them.
- Ruling: the teacher's gain estimate comes from a teacher arm inside the acceptance run (paired, same seeds) rather than from R3's validation — pairing is worth the extra games — cost if wrong: about 616 teacher games (roughly 17 core-hours for a search teacher).
- Ruling: model size is capped at 200000 weights — keeps the cost claim of PC3 honest and the JSON small — cost if wrong: a bigger network is refused until the spec changes.

- Ruling: the guard thresholds of IME-004 differ from R3 SEA-004 and R4 VEX-005 (defender -0.05 as a paired lower bound against -0.03; strength -0.05 against default Heuristic 2 instead of a +0.05 gain or -0.03 against `mcts2`) — the student is expected to be cheaper, not stronger, so the question is "how much strength is lost", and the delivery rule (IME-005) keeps the +0.05 gain bar for registering — cost if wrong: a student that loses up to 0.05 of attacker win rate is accepted as a cheap bot but not delivered as stronger.

## Dependencies on pending changes

R3 (`search-bots-r3`) and R4 (`learned-value-r4`) are not archived. This change references their requirements (SEA-003 calibration scenarios, SEA-004 verdict, VAL-001 features, the
VEX validation scaffolding, `validate/stats.ts`) without modifying them; the canonical specs hold none of them yet, so there is no MODIFIED requirement here. The teacher
decision needs the SEA-004 verdict: until the R3 validation has finished the config cannot be frozen. If R3 is rejected the Heuristic 2 variant rule applies and nothing else changes.

`imit+` is a third arena spec kind next to `greedy2+` and `mcts2+` of SEA-001 (additive, no amendment of SEA-001's behaviour; its sentence "adds two kinds" describes R3's own change).

## Risks

- A small teacher gain (R3 or R4 may deliver little) makes PC2 not applicable and the experiment mostly a cost study. Mitigation: the report says so plainly.
- Action key collisions or a recorded action not in the regenerated legal list (a replay defect) would silently bias the dataset. Mitigation: both are counted and excluded (IMD-001, IMD-003), and any non-zero `chosen not legal` count stops the data step for investigation.
- Python determinism across machines is not byte-exact. Mitigation: byte-identity is required per machine only, cross-machine agreement is by the parity tolerance.
- The data play is the dominant cost and the machine is shared. Mitigation: `--plan-only` estimate against a stated budget (IME-001) and no timed work until R3/R4 jobs end.
