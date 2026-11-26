# Leaderboard report: Heuristic 2 vs Heuristic R1, Random and Pass

Date: 2026-11-20. Run: `20261120-092200-83f0`. Raw data (not in this repository, `experiments/runs/` is git-ignored):
`/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/runs/leaderboard-h2-all` (`leaderboard.md`, `leaderboard.html`, 10 `games-*.jsonl.gz` files,
`run.json`).

## 1. Setup

| item | value |
|---|---|
| command | `pnpm arena run --bots random,pass,heuristic,heuristic2 --scenarios all --games 10 --los grid --workers 8 --out runs/leaderboard-h2-all` |
| bots | `random` (v1), `pass` (v1), `heuristic` (Heuristic R1, v1.0), `heuristic2` (Heuristic 2, labelled v2.0 in this run's records) |
| scenarios | all 27 playable Starter Kit scenarios (demo-*, lma-*, sk-s*) |
| games | 4320, all decided, 0 capped, 0 failed (10 games per pair, per side assignment, per scenario; every bot also plays itself) |
| line of sight | grid |
| engine (submodule `vendor/open-asl`) | commit `046ac0f` of the fork (`feat/rl-training`): rules fix for the sk-s36 entry rule (`mpSpent: 'half'`), Heuristic 2 with the defender fix |
| arena repository | `feat/m1-arena` @ `d31a9a4` (the working tree was dirty only through the submodule bump) |
| MLflow | not used for this run (`--mlflow` was not passed) |

`heuristic2` here is the fixed version (Heuristic 2.1 in the app picker). Its `paramsHash` in these records predates the
`pDefKeepAchieved` parameter that was added afterwards, so appending games to this run directory with a newer submodule would
split the bot into two identities (`id@version#paramsHash`). The pre-fix variant `heuristic2-v20` (picker name "Heuristic 2.0
(before the defender fix)") was **not** part of this run.

## 2. Global rating (Bradley-Terry, shown as Elo, anchor `random` = 1000)

| bot | Elo | 95% bootstrap CI | Elo range for prior x0.25 to x4 | logit r |
|---|---|---|---|---|
| Heuristic 2 | 1691 | 1678 to 1766 | 1589 to 1816 | 3.980 |
| Heuristic R1 | 1207 | 1176 to 1254 | 1162 to 1247 | 1.190 |
| Random | 1000 | anchor | anchor | 0.000 |
| Pass | 834 | 791 to 879 | 790 to 875 | -0.957 |

Rating is based on 25 of 27 scenarios. `lma-5` and `sk-s32` are left out because one side wins 160 of 160 games regardless
of the bots ("side-determined"). The arena itself warns that the global Elo of the two heuristics moves by more than its
bootstrap interval when the prior strength changes: the games separate the bots so clearly that the ridge prior drives the
exact value. Use the ordering and the order of magnitude of the gaps, not the exact numbers.

### Head to head (all scenarios, both side assignments)

| bot A | bot B | games | A wins | A win rate (Wilson 95%) |
|---|---|---|---|---|
| Heuristic R1 | Heuristic 2 | 540 | 175 | 32.4% (28.6 to 36.5) |
| Heuristic R1 | Pass | 540 | 302 | 55.9% (51.7 to 60.1) |
| Heuristic R1 | Random | 540 | 290 | 53.7% (49.5 to 57.9) |
| Heuristic 2 | Pass | 540 | 472 | 87.4% (84.3 to 89.9) |
| Heuristic 2 | Random | 540 | 430 | 79.6% (76.0 to 82.8) |
| Pass | Random | 540 | 251 | 46.5% (42.3 to 50.7) |

## 3. Attacker and defender view against every bot

Method (derived from the stored game records, no extra games): in each scenario the *attacker* is the side whose victory
conditions drive the scenario (`attackerOf`: the first victory condition's side, otherwise the first side to move; see
`packages/bots/test/harness.ts` in the fork); the other side is the *defender*. For every game the attacker bot is paired
with the defender bot and the attacker's result is counted. Excluded: `lma-5`, `sk-s32`. Each cell has 250 games (25
scenarios x 10 games). Values are win rates with Wilson 95% intervals; there are no draws, so the defender table is the mirror
image (100% minus the attacker value). The "average vs others" column leaves out the bot playing itself.

### Attacker perspective (% won by the attacker; row = attacker, column = defender)

| attacker \ defender | Random | Pass | R1 | H2 | average vs others |
|---|---|---|---|---|---|
| Random | 4% (2-7) | 8% (5-12) | 0% (0-2) | 0% (0-2) | 3% (2-4) |
| Pass | 0% | 0% | 0% | 0% | 0% (0-1) |
| R1 | 8% (5-12) | 13% (9-18) | 0% (0-2) | 0% (0-2) | 7% (5-9) |
| H2 | 64% (58-70) | 81% (75-85) | 38% (32-44) | 32% (27-38) | 61% (57-64) |

### Defender perspective (% won by the defender; row = defender, column = attacker)

| defender \ attacker | Random | Pass | R1 | H2 | average vs others |
|---|---|---|---|---|---|
| Random | 96% (93-98) | 100% (98-100) | 92% (88-95) | 36% (30-42) | 76% (73-79) |
| Pass | 92% (88-95) | 100% (98-100) | 87% (82-91) | 19% (15-25) | 66% (63-70) |
| R1 | 100% (98-100) | 100% (98-100) | 100% (98-100) | 62% (56-68) | 87% (85-90) |
| H2 | 100% (98-100) | 100% (98-100) | 100% (98-100) | 68% (62-73) | 100% (99-100) |

### Reading the tables

- Attack: Heuristic 2 is the only bot that attacks effectively. It wins 81% of games against Pass (R1: 13%, which matches the
  13% from the original diagnosis) and 64% against Random, but only 38% against a live R1 defender and 32% against a live H2
  defender. Attack against a reacting opponent is the main weakness left (target of the later tuning step).
- Defence: R1 and H2 both win 100% against Random, Pass and R1 attackers; against the H2 attacker H2 wins 68% and R1 62%
  (intervals overlap, so no significant difference). Win rate saturates for defenders, so it cannot show the differences in
  quality (fire volume, casualties) that the defender diagnosis found; only the H2-attacker column separates defenders.
- The "win rate of the attacker against Pass" measure (first row of the Pass column) is an absolute, prior-free score of how
  well a bot achieves scenario objectives against a passive defender.

## 4. Attacker wins per scenario (10 games per cell)

`att` is the attacker side. Columns: R1 against Pass; H2 against Pass, Random, R1 and H2 defenders.

| scenario | att | R1 vs Pass | H2 vs Pass | H2 vs Random | H2 vs R1 | H2 vs H2 |
|---|---|---|---|---|---|---|
| demo-armor | am | 9/10 | 10/10 | 6/10 | 9/10 | 1/10 |
| demo-crossroads | am | 3/10 | 10/10 | 8/10 | 5/10 | 6/10 |
| demo-gun-line | am | 1/10 | 9/10 | 5/10 | 1/10 | 0/10 |
| demo-jungle | am | 0/10 | 9/10 | 8/10 | 7/10 | 7/10 |
| demo-pacific | am | 0/10 | 10/10 | 6/10 | 4/10 | 2/10 |
| lma-2 | am | 0/10 | 10/10 | 7/10 | 2/10 | 1/10 |
| lma-4 | am | 0/10 | 3/10 | 6/10 | 6/10 | 7/10 |
| lma-5 | am | *excluded: one side wins 160/160 regardless of the bots* | | | | |
| lma-6 | br | 0/10 | 10/10 | 2/10 | 2/10 | 5/10 |
| lma-7 | br | 7/10 | 10/10 | 2/10 | 0/10 | 0/10 |
| lma-8 | br | 0/10 | 8/10 | 9/10 | 0/10 | 1/10 |
| lma-9 | ge | 0/10 | 10/10 | 10/10 | 2/10 | 5/10 |
| lma-10 | br | 0/10 | 4/10 | 6/10 | 0/10 | 0/10 |
| sk-s17 | br | 0/10 | 10/10 | 8/10 | 4/10 | 7/10 |
| sk-s18 | ge | 0/10 | 10/10 | 9/10 | 4/10 | 3/10 |
| sk-s19 | am | 1/10 | 10/10 | 9/10 | 6/10 | 5/10 |
| sk-s28 | ge | 0/10 | 8/10 | 2/10 | 2/10 | 0/10 |
| sk-s29 | am | 0/10 | 10/10 | 10/10 | 4/10 | 7/10 |
| sk-s30 | am | 0/10 | 6/10 | 5/10 | 3/10 | 4/10 |
| sk-s31 | it | 1/10 | 0/10 | 0/10 | 0/10 | 0/10 |
| sk-s32 | ge | *excluded: one side wins 160/160 regardless of the bots* | | | | |
| sk-s33 | ge | 0/10 | 0/10 | 4/10 | 4/10 | 3/10 |
| sk-s34 | ge | 0/10 | 10/10 | 7/10 | 7/10 | 5/10 |
| sk-s35 | ge | 0/10 | 6/10 | 5/10 | 3/10 | 0/10 |
| sk-s36 | ru | 0/10 | 10/10 | 10/10 | 10/10 | 5/10 |
| sk-s7 | am | 0/10 | 9/10 | 6/10 | 6/10 | 3/10 |
| sk-s8 | am | 10/10 | 10/10 | 10/10 | 4/10 | 3/10 |

H2 does not yet win as the attacker against Pass in `sk-s31` and `sk-s33` (0/10 each); weak in `lma-4`, `lma-10`,
`sk-s30` and `sk-s35`. `sk-s36` (attacker `ru`) is 10/10 after the entry-rule fix (before the fix every H2 game there hit the
150 actions-per-phase cap and ended in sudden death because entering infantry had unlimited movement).

## 5. Scenario flags

Dominant-side flags from the arena report: only `lma-5` (dominant side `ge`) and `sk-s32` (dominant side `ru`) are
`side-determined` (160/160 games won by that side). Many other scenarios have a clearly dominant side (for example
`lma-10` 93.8%, `sk-s31` 95.0%, `sk-s33` 93.1%, `sk-s28` 92.5%), so per-scenario Elo there mostly reflects the side, not the
bot. See `leaderboard.md`, section "Scenario flags", for all 27 rows. The "R1 verdict: FAIL" in the arena report is the old R1
criterion (R1 against Random) and says nothing about Heuristic 2.

## 6. Caveats

- Heuristic 2's Elo is dominated by the prior (see section 2); the attacker/defender tables are the more trustworthy view.
- 10 games per scenario cell is coarse; rely on aggregates over the 25 scenarios, not on single cells.
- The run is a single set of seeds (`arena-0` ...) on one engine commit; all games were played with grid line of sight.
- The attacker/defender tables and the per-scenario table in sections 3 and 4 were computed ad hoc from the run's
  `games-*.jsonl.gz` records; the arena's own `leaderboard.md` does not contain them yet.

## 7. Follow-ups

- Add the attacker-wins-against-Pass score and the attacker/defender matrices to the arena report as a standing section.
- Play the pre-fix variant (`heuristic2-v20`) and compare it with the fixed Heuristic 2.
- Tune Heuristic 2's attacker against live defenders (parameter search, "R2b"), then re-run this leaderboard.
- Derive the difficulty levels of the game's computer opponent from this ranking (see the attacker/defender tables and Elo).
