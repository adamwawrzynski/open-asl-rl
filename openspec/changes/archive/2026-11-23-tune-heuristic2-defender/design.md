## Context

Stage A built the tuner (CMA-ES, resumable run, MLflow, gauntlet) and `arena validate`, both parameterised by an attacker objective. The
gauntlet already seats a candidate as defender when an opponent has the role `attacker` (`gauntlet.ts`, `OpponentRole`), and the Stage A
validation already plays the tuned bot as defender in V5, so no new engine or search code is needed; the evaluator comment and the
validation verdicts are attacker-centred and need generalising and tests. H2 reads three parameters only for a side with a defender
posture (a side with no offensive victory conditions): `pCounterattackRatio` (`hold`: counterattack a lost goal hex when the local
force ratio allows it), `wPreserve` (`clear`: extra veto penalty, i.e. a lower stop threshold) and `pDefFireEndBelow` (fire end
threshold of such a side). Defaults: 1.5, 1.0, 0.15. Matrix of 2026-11-20 (250 games per cell): the default defender holds 62-70% of
games against H2 attackers; the tuned attackers (t0, gen 10) win 30-35% against the 2.1 defender, so a better defender has room.

## Goals / Non-Goals

**Goals:** a defender vector that raises the defender win rate against H2 attackers, fresh-seed validated, delivered only if accepted,
with a proof that the attacker seat is untouched.
**Non-goals:** shared genes (Stage B2), per-side hashes/overrides, new bot logic, a Python tuner, changing Stage A's outcome.

## Experiment protocol (pre-registered)

- **Hypothesis H1:** a vector of the 3-gene space exists whose defender win rate against the default H2 attacker is at least 0.03 higher
  (paired, fresh seeds, 1000+ games) than the base vector's, without breaking W2-W6. **H0:** none within the budget; "no accepted improvement".
- **Independent variable:** the 3-dimensional vector; start at the base values of the genes.
- **Controls:** the base vector as the generation 0 probe (instead of Stage A's default and `ALL_IN` probes) and 5 calibration repeats; common random numbers inside a generation; pinned
  engine `53dda1f`; `grid` LOS; `--max-steps` 3000; watchdog.
- **Dependent measures:** J (DEF-002), validation W1-W6 (DEF-005), flat-cell count, failed games, per-scenario wins.
- **Data split:** train = the same 20 scenarios as Stage A, seed prefix `tune-d<g>`; validation prefix `valb` (disjoint from Stage A's `val`, so no Stage A game is reused as a Stage B game; its own `--out`); held-out scenarios never seen in training; `tune-g*`, `cal*`,
  `arena-*`, `d*`, `gate*`, `sval*` reserved elsewhere.
- **Analysis plan:** paired bootstrap 95% CI for W1 per scenario x seed; Wilson intervals for rates; top 3 of the campaign re-evaluated on fresh seeds
  (winner's-curse control); all numbers reported, negative results included.
- **Budget (estimate, calibration decides):** a candidate = 20 scenarios x 20 games = 400 games at about 1.4 s (live attacker) = 560 core-seconds; population 8 x 12
  generations = 96 candidates = 54 k core-seconds = about 3 h at 5 workers perfect parallelism, 4 h with overhead.

## Decisions

1. **Three defender-only genes, not the full vector.** Alternatives: (a) all 22 Stage A genes + 3: the shared fire/path genes move the attacker too
   (guard needed on both seats) and the search cost grows; kept as Stage B2 if this stage gains too little; (b) only `pCounterattackRatio`:
   `wPreserve` and `pDefFireEndBelow` act in postures it does not touch. Cost: only scenarios with a defender posture can move; the report counts flat cells.
2. **Attacker seat unchanged by construction, verified by a replay check (DEF-004)** instead of a statistical guard. A statistical guard (Stage A's V5
   mirror) would need 500+ games to detect 0.03; equality of winner and action count on 250 games detects any leak exactly and costs 250 short games.
3. **Two frozen attackers (default 2.1 and a stronger tuned one), weights 0.5/0.5; no `pass` term.** A `pass` attacker never attacks, so the defender
   wins almost everywhere: a flat term. Alternative: the default attacker only (a defender tuned against it alone may exploit its habits).
4. **Base vector = the accepted Stage A vector, else default.** The delivered bot is the composite, so the search and the validation run on it.
   Cost: Stage B cannot start before the Stage A validation finishes. The stronger frozen attacker is the base vector (or the `heuristic2-t0` vector as a `heuristic2+…` variant spec: the pinned engine has no such registry id).
5. **Gain threshold 0.03, not Stage A's 0.05.** The defender's headroom is smaller and three genes are few; 0.03 is about 2.5 SE of the paired
   difference at 1000 games (SE about 0.012). Cost: a smaller effect passes; W2-W6 and the canaries guard against a lucky draw.
6. **Reuse everything of Stage A; `--mode defender` for validation.** Alternative: a second CLI command (duplicates plan/stats/report code).

## Risks / Trade-offs

- Posture of the attacker seat: ARN-002 picks the attacker as the side of the first victory condition that names a side; if a rated scenario's attacker seat had a defender posture, the neutrality check (DEF-004) would fail and name it, so the assumption is tested, not trusted.

- Small effect: the three genes matter only in defender postures; the experiment may end with "no accepted improvement" (valid H0).
- Overfit to two attackers: W3/W4 and the fresh seeds guard; the stronger attacker is fixed before the run.
- Base vector instability: if the Stage A validation accepts nothing, the base is the default and the second attacker is `heuristic2-t0`.
- Shared machine: the campaign and validation are background jobs, nothing starts while another is running.
- Identity drift: a submodule bump changes task keys; the pin stays `53dda1f`.

## Migration Plan

New config files and a validation mode; no data migration. Delivery is a registry entry; rollback = remove it. The user pushes.

## Open Questions

- Is Stage B2 (shared genes with a two-sided guard) wanted if the three genes gain less than 0.03?
