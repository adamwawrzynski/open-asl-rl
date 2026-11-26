## Why

The interactive app plays "The computer" with a bot the player picks (`ModelPicker`, `asl.computerBot`, default `heuristic2-t0`). Change
`search-bots-r3` builds a search bot, `mcts2`, whose strength is a knob: the number of simulations per decision. The same bot at
8, 32 or 128 simulations is the natural source of **difficulty levels**, rated on the leaderboard (SEA-005). Without app support the
bot would appear in the picker as one more name, with no way to choose its strength, no hint that it plays as Heuristic 2 in the
scenarios where it does not search (13 of SRC-001), and a search that can freeze the page for seconds (the app runs bots on the page's main thread).

## What Changes

- **Strength levels** for any built-in bot that declares them: a "Strength" selector next to the bot picker, a per-browser choice
  (`asl.computerBotLevel`), levels defined in one table (label, simulations, measured rating from the SEA-005 leaderboard report).
- **`mcts2` in the picker** once `search-bots-r3` delivers it (SEA-006), with a note in the scenarios where it plays as plain
  Heuristic 2 (every scenario where `searchesIn` is false), and the chosen level recorded in the bot identity shown and stored with
  the game (so a game against "mcts2, 128 simulations" is not confused with one at 8).
- **A responsive search:** a decision never blocks the page for more than a bounded slice; the search yields between engine actions (also inside a
  rollout, SRC-009), honours the abort signal (leave, undo, pause) and the existing "thinking" indicator stays on; a bot that cannot meet the bound is withheld from the picker.
- **Two-phase delivery:** the generic mechanism (levels, selector, identity, yielding) is built and tested now with a stub search bot;
  enabling the real `mcts2` entry is a gated step after `search-bots-r3` delivers it. If R3 delivers nothing (the evaluation gate fails
  or validation is not accepted), the mechanism stays dormant and the picker is unchanged.

Non-goals: `greedy2` in the app (SEA-006 does not register it); any UI for the state evaluation; changing the default opponent
(`heuristic2-t0` stays until the user decides otherwise); hidden-information search; server-side bots; changing bot code (the app imports
`@asl/bots`, it does not copy it); Web Workers unless the yielding approach fails its measured bound (design).

## Capabilities

### New Capabilities
- `app-bot-levels`: strength levels for built-in bots in the app, the picker and note for `mcts2`, bot identity with level, bounded
  main-thread time of a search decision, dormancy without a delivered search bot.

### Modified Capabilities
<!-- none: no canonical specs exist yet; requirements of search-bots-r3 (SRC-007, SRC-008, SEA-005, SEA-006) are depended on, not changed -->

## Impact

- Fork `open-asl`, `apps/web`: `src/match/ModelPicker.tsx`, `src/ai/remoteBots.ts` (level storage next to `computerBotChoice`), `src/ai/index.ts`
  (bot identity with level, thinking state), `src/lobby-v2/DeployPanel.tsx` and `src/match/MatchRoute.tsx` (pass the level), a new level
  table module, tests. Work in a fork worktree off `feat/rl-training` (phase A needs only a stub with the SRC-009 interface); for phase B the branch is brought up to the one that carries the delivered search bot.
- Needs from `search-bots-r3`, now stated there as requirement SRC-009 (and in its tasks 4.2, 5.3, 5.4) and SEA-006: `@asl/bots` exports
  `makeMcts2Bot(config)` and `searchesIn(scenario)`; the search yields cooperatively (also inside a rollout) and honours `signal` without changing
  its decisions; application levels are configurations of the delivered bot, not registrations.
- Depends on: `search-bots-r3` SRC-009 and groups 4-5 for the real bot (not for the mechanism), group 9.1 (registration) and 9.2 (leaderboard ratings
  for the level table).
- No change to rules, engine, H2 or the leaderboard tooling.
