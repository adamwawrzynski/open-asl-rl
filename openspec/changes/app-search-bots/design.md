## Context

The app resolves a bot id through `resolveBot` (registry) and runs it in `useComputerOpponent` (`apps/web/src/ai/index.ts`): one `BotSession`
per game and side, `decide(...)` called on the page's main thread for every action, with an `AbortController` (aborted on state change, pause, unmount)
and a `thinking` flag. `computerBotChoice()` returns the stored choice or `DEFAULT_COMPUTER_BOT`; the default is never stored. `ModelPicker`
lists `BOT_CHOICES` (built-in registry entries) and remote bots, greying out bots whose `supports(scenario, side)` is false.
`mcts2` (R3) searches once per own Player Turn: a block of rollouts (0.2-0.3 s each in the Node measurements, so seconds at 32 simulations),
then plays H2 actions with the chosen preset until the turn ends. Strength is the simulation count.

## Goals / Non-Goals

**Goals:** levels the player can pick, honestly labelled by measured strength; no frozen page; the level is part of the recorded bot identity;
no duplicated bot code; the work can proceed before R3 delivers.
**Non-goals:** see the proposal (no `greedy2`, no default change, no Worker unless measured necessary).

## Decisions

1. **Levels are an app-side table keyed by bot id**, `{id, label, sims, rating}` per level, built into a bot through the factory exported
   by `@asl/bots` (`makeMcts2Bot({sims})`, SRC-009). Levels are app-side configurations of the one delivered bot, each rated by a SEA-005 row;
   they are not registrations and grant no acceptance (SEA-006 sentence added for this). The default level is the one whose `sims` equals the
   registered default (the validated primary budget) and the table must contain it. If the bound of APP-005 fails for the default budget, the
   bot is withheld from the picker (an app-side list of withheld ids, reason recorded) instead of being offered with an unbounded search. Owner exception (2026-11-26): after task 6.2 measured every level of `mcts2` above the bound (up to ~2.8 s per decision in slow scenarios), the owner decided to offer it anyway; the app keeps a list of known-slow bots (id, measured maximum ms, reason), the picker shows a note for them, and the withheld list stays as the mechanism for bots the owner chooses to withhold. Known limitation: the page can freeze for up to a few seconds on a move. Alternatives: (a) register one registry entry per level (clutters the picker, contradicts SEA-006,
   multiplies identities); (b) levels declared by the bot in `describe()` (couples the bot package to UI wording; kept as a later option).
   Cost: the table must be refreshed from the SEA-005 report by hand; ratings are data, not logic. The level module takes the factory and the predicate as injected dependencies (phase A injects the stub; phase B wires the exports of SRC-009), which is the seam that lets the mechanism be built first.
2. **Level choice is separate from bot choice**, stored as `asl.computerBotLevel` (JSON map bot id -> level id), read with try/catch like
   the other keys; absent means the bot's default level; the default is never written to storage (same rule as `DEFAULT_COMPUTER_BOT`).
3. **Identity includes the level when it differs from the registry**: the version string used by the app (`id@version`) gains the simulation
   count (`mcts2@<version>+sims=<n>`) only when `sims` differs from the registered default; the default level keeps the registry identity
   (the registry identity of the registered bot). This is a display/record identity of the app; it is separate from the arena spec (SEA-001) and from the parameter hash (SRC-007),
   which already differ with `sims`.
4. **Responsiveness by cooperative yielding first:** a rollout takes 0.2-0.3 s, so yielding only between rollouts cannot meet the bound; the
   simulator yields between engine actions (SRC-009): it awaits a macrotask turn (`setTimeout 0` / `scheduler.yield` when available) whenever
   30 ms of work have passed, and checks `signal` each time; decisions do not change. Measured bound: no single block over 100 ms at the
   highest tabled level on the slowest scenario of the search set (measured on the real bot in task 6.2; a preliminary check runs on the stub in 5.1). Alternative (Web Worker for the whole
   bot session) is heavier (the engine state and `legal` must cross the boundary, the session needs a worker-side engine) and is adopted only
   if the yielding bound cannot be met. A stub bot with a busy loop proves the test harness can detect a violation.
5. **Where the note and the greying come from:** `supports()` stays the arbiter (a search bot supports whatever H2 supports); a separate
   predicate `searchesIn(scenario)` exported from `@asl/bots` drives the note "plays as Heuristic 2 in this scenario". No hard-coded scenario list in the app.
6. **Dormancy:** the level selector renders only for a bot that has a level table entry AND is present in the registry; with no `mcts2` in the
   registry the picker is byte-for-byte the current one (tested).
7. **Two phases in one change:** phase A (tasks 1-5) needs only the stub bot; phase B (task 6) is gated on `search-bots-r3` 9.1/9.2 and can
   be skipped without invalidating phase A.

## Risks / Trade-offs

- **R3 delivers nothing:** phase A is then a generic, unused mechanism (small); phase B is not run. Accepted; stated in the proposal.
- **Yielding is not enough on slow devices:** a 128-simulation level may exceed the bound on a phone; the table can omit that level or the
  change can adopt a Worker (decision 4). The measured bound decides, not a guess.
- **Ratings go stale** when the leaderboard is re-run: the table records the report it came from (path, pin) in a comment and a test pins its shape.
- **Interface from R3** (factory, `searchesIn`, cooperative yielding) does not exist yet: it is requirement SRC-009 of `search-bots-r3`; phase A uses a stub with the same interface, registered in tests only (never in the shipped registry).

## Migration Plan

Additive. No stored data changes (new key `asl.computerBotLevel`); rollback = remove the selector and the table; the registry is untouched.

## Open Questions

- Level labels and count (names such as Easy / Normal / Hard vs. "8 / 32 / 128 simulations"): decided at phase B from the leaderboard spread; default proposal below in the spec uses names plus the measured rating.
- Whether the default opponent should become `mcts2` after delivery: separate, explicit user decision, not part of this change.
