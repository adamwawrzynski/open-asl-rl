## Why

The arena's Bradley-Terry leaderboard anchors the scale on `random` (Elo 1000) and shows one global rating plus one rating per
(scenario, side). The data say that `random` is not the floor: a Random attacker wins 7.6% against a `pass` defender but only 4.0%
against a Random defender (so passing defends WORSE than moving at random), and a `pass` attacker wins 0% against everything
(so it attacks worse than random). Not moving is the true baseline of both roles. The leaderboard also has no single place that
answers "how good is this bot at attacking" and "how good is it at defending": the per-(scenario, side) table has hundreds of rows
and the global rating mixes both roles. The R3 search bots (`mcts2`) and the later R4-R6 bots need exactly this reading.

## What Changes

- The default rating anchor becomes `pass` (Elo 1000) when `pass` is among the rated bots; `--anchor <bot>` still overrides and the existing
  fall-back (the anchor plays only in scenarios that are left out of the rating) stays.
- Every (scenario, side) rating is also shown relative to `pass` in that scenario and side (`pass` = 1000 in every group).
- Two new pooled leaderboards, **attack** and **defence**: per bot, the mean over the rated scenarios of its rating relative to `pass` in that role, with a bootstrap
  interval, the number of scenarios, and the ridge-sensitivity range the global table already has.
- The report states the anchor, the role definition and what a `pass` baseline means (a zero-win attacker is bounded only by the prior).
- Not changed: the rating model, the games, the records, `matrix-report`, the global table's columns, and every existing report file (old reports keep their anchor).

## Capabilities

### New Capabilities
- `rating-roles`: the `pass` anchor and the attack and defence leaderboards of the arena report.

### Modified Capabilities
- none (no canonical spec of the arena rating exists in this repository; the behaviour so far is described only by code and by `SEA-005` of the pending R3 change, which asks for "per scenario and side and overall" and is satisfied by this change).

## Impact

- Code: `packages/arena/src/rating.ts` (a statistic hook on the bootstrap), `report.ts` (tables, default anchor), `cli.ts` (help text, default), tests.
- Reports: `arena run`, `arena report` and `arena manifest` use the new default; a run's Elo numbers are not comparable to earlier reports unless `--anchor random` is passed (the report prints its anchor).
- No engine change, no pin bump, no new dependency. The R3 leaderboard run (task 9.2) can be re-rendered with this change because it only reads game records.
