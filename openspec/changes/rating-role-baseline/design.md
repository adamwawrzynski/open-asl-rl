## Context

`packages/arena/src/rating.ts` fits a penalised Bradley-Terry model with a side term:
`logit P(A wins) = r_{A,c,sA} - r_{B,c,sB} + h_{c,sA}`, `r_{i,c,s} = r_i + delta_{i,c} + eta_{i,c,s}`. The role of a bot in a game
is already in the model (`eta` is the bot-and-side deviation inside a scenario) and the fit already returns `perScenarioSide`. What is missing is a
baseline that means something in each role and a pooled number per role. The anchor is `random` today (`DEFAULT_OPTIONS`, `--anchor`).

Data that motivate Pass (reports `2026-11-23-matrix-h2-fixes.md`, 250 games per cell): Random attacker vs Random defender 4.0%, vs Pass defender 7.6%;
Pass attacker 0.0% against every defender. Not moving is below random moves in both roles.

## Goals / Non-goals

**Goals:** Pass is Elo 1000 globally and in each (scenario, side) group; one attack leaderboard and one defence leaderboard; deterministic, with intervals.
**Non-goals:** a new rating model, new games, changing `matrix-report`, merging the two roles into one number, rating the scenarios themselves, re-rendering old report files.

## Decisions

### D1 — Keep the model, change the baseline and add pooled views
The role-specific terms already exist, so the role leaderboards are post-processing of the one fit (`r_{i,c,s} - r_{pass,c,s}`), not a second model.
- Alternative: a two-parameter model per bot (attack skill `a_i`, defence skill `d_j`, `logit = a_i - d_j + h_c`) with `a_pass = d_pass = 0`. Rejected: a second fit next to the first gives two rating sets
  that disagree on the same games, it drops the per-scenario deviations that the report already shows, and it needs its own ridge and bootstrap work.
- Alternative: win rates against `pass` per role instead of Elo. Rejected: not on the scale the rest of the report uses, and it loses the games against other bots.
- Alternative: keep `random` as the anchor and only add the role tables. Rejected: the user's point stands, `random` is not the floor, and a bot "weaker than the baseline" would show below 1000 for no real reason.

### D2 — Shift per (scenario, side), pool by an equal-weight mean over scenarios
Subtracting `pass` inside the same (scenario, side) removes the scenario's difficulty and side advantage `h_{c,s}` from the comparison, so scenarios can be averaged.
Equal weight per scenario matches the tables that already weight scenarios equally; weighting by games would let the scenarios with many decided games dominate. The minimum of 3 scenarios keeps a
role number from resting on one scenario.

Only groups where a bot actually played count: the fitted model gives every bot a prior-only rating in scenarios it never played, so a bot "has a role" in a (scenario, side) only when it has games there
(this applies to the bot and to `pass` alike). Implemented as a `played` predicate over (scenario, bot, side).

### D3 — Interval by a statistic hook on the existing bootstrap
`bootstrapBt` refits resamples from the point estimate on the full layout. It gains an optional `statistic(fit) => Record<string, number>` so the per-group differences and the pooled role numbers
are percentile intervals of the SAME resamples, with the same seed and count; no second bootstrap. The ridge range for role numbers reuses the report's refits at the ridge factors (x0.25 to x4) and applies the same statistic.

### D4 — Pass as a zero-win attacker
`pass` never wins as an attacker, so `r_{pass,c,attacker}` is determined by the prior, not by wins. Attack ratings are therefore "better than not moving" with a floor set by the ridge; the report
says so and prints the ridge range, so the reader sees how much the baseline depends on the prior. If this range turns out wide in the real data, the report says that attack Elo is ordinal only.

### D5 — Role definition
Attacker = `attackerOfScenario` of `packages/arena/src/attacker.ts` (first victory condition that names a side, else the first side to move; the same helper `matrix-report` uses and
ARN-002 of the pending change `tune-heuristic2-parameters` specifies). It always returns a side, so no scenario is left out of the role leaderboards for lack of one. Without a `pass` rating the role leaderboards are not built (RBL-003).

## Rulings

- Ruling: the default anchor changes from `random` to `pass` for every arena report — the user's reading of the data and the matrices agree that `pass` is the floor — cost if wrong: new reports are not comparable with older ones unless `--anchor random` is passed; the report prints its anchor.
- Ruling: minimum 3 contributing scenarios per role — a number from one or two scenarios is a scenario effect, not a role effect — cost if wrong: a rare bot shows a dash where a looser rule would give a noisy number.
- Ruling: equal weight per scenario, not per game — consistent with the existing per-scenario tables — cost if wrong: a scenario with few decided games has as much say as one with many (its interval is wider, and the scenario count is shown).

## Risks

- Bootstrap cost: the statistic is computed once per resample, small next to the fit. Mitigation: the existing resample count stays the default; a test pins the runtime order on the fixture.
- The `pass` baseline is prior-bounded for attack (D4). Mitigation: stated in the report, ridge range shown.
- Old runs re-rendered with the new default look different. Mitigation: the anchor line and the not-comparable note (RBL-001).
