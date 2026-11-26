import { BOTS, REMOTE_PREFIX, resolveBot, type BotRuntime } from '@asl/bots';
import { PLAYABLE_SCENARIOS, scenarioById } from '@asl/content';
import { scenarioRuleset } from '@asl/rules';
import type { SideId } from '@asl/engine';
import { taskKey, type GameTask } from './play';
import type { LosMode } from './record';
import { isVariantSpec, resolveVariant } from './variant';

/** A matchup request: every pair of the bots plays every scenario, `games` times per pair and side assignment. */
export interface MatchupSpec {
  scenarios: string[];
  bots: string[];
  /** Games per pair and side assignment; even, because each seed is played plain and mirrored. */
  games: number;
  los: LosMode;
  seedPrefix: string;
  balance?: string[];
  /**
   * The bots behind remote specs (`remote:<URL>`), resolved by the caller: only a pair whose bots support their side is
   * played. A remote spec without an entry is assumed to support every side (the game then fails if it does not).
   */
  runtimes?: Record<string, BotRuntime>;
}

/** Ids of the playable scenarios that use the starter-kit ruleset. */
export const ALL_STARTER_KIT: string[] = PLAYABLE_SCENARIOS.filter((s) => scenarioRuleset(s) === 'starter-kit').map((s) => s.id);

/** The scenarios of the first evaluation round. */
export const R1_SCENARIOS: string[] = ['sk-s7', 'sk-s8', 'sk-s18', 'sk-s19', 'sk-s29', 'sk-s31', 'lma-6', 'lma-7', 'lma-9', 'demo-crossroads'];

/** `resolveBot` falls back to the random bot for unknown ids, which would silently mislabel a result: refuse them here. */
export function assertKnownBot(id: string): void {
  if (id.startsWith(REMOTE_PREFIX)) return;
  if (isVariantSpec(id)) {
    resolveVariant(id); // throws on a malformed variant or invalid overrides
    return;
  }
  if (!Object.hasOwn(BOTS, id)) throw new Error(`unknown bot "${id}"`);
}

/**
 * Expands a matchup into the games to play, in a stable order: scenario, then bot pair (own pairs `(i, i)` with one
 * side assignment, mixed pairs `i < j` with both), then seed `k < games / 2` played plain and mirrored. Pairs whose
 * bots do not support their side are left out.
 */
export function expandTasks(spec: MatchupSpec): GameTask[] {
  if (!Number.isInteger(spec.games) || spec.games <= 0 || spec.games % 2 !== 0) {
    throw new Error(`games must be a positive even number, got ${spec.games}`);
  }
  for (const id of spec.bots) assertKnownBot(id);

  const balance = spec.balance ?? [];
  const tasks: GameTask[] = [];
  for (const scenarioId of spec.scenarios) {
    const scenario = scenarioById(scenarioId);
    if (!scenario) throw new Error(`unknown scenario "${scenarioId}"`);
    const [first, second] = scenario.sides;
    if (!first || !second) throw new Error(`scenario "${scenarioId}" does not have two sides`);
    const sides: [SideId, SideId] = [first.side, second.side];

    const supported = (botId: string, side: SideId): boolean => {
      if (isVariantSpec(botId)) return resolveVariant(botId).supports(scenario, side);
      if (!botId.startsWith(REMOTE_PREFIX)) return resolveBot(botId).supports(scenario, side);
      const runtime = spec.runtimes?.[botId];
      return runtime === undefined || runtime.supports(scenario, side);
    };

    for (let i = 0; i < spec.bots.length; i++) {
      for (let j = i; j < spec.bots.length; j++) {
        const a = spec.bots[i]!;
        const b = spec.bots[j]!;
        const assignments: [string, string][] = i === j ? [[a, a]] : [[a, b], [b, a]];
        for (const [onFirst, onSecond] of assignments) {
          if (!supported(onFirst, sides[0]) || !supported(onSecond, sides[1])) continue;
          for (let k = 0; k < spec.games / 2; k++) {
            for (const mirror of [false, true]) {
              tasks.push({
                scenarioId,
                balance: [...balance],
                los: spec.los,
                bots: { [sides[0]]: onFirst, [sides[1]]: onSecond } as GameTask['bots'],
                seed: `${spec.seedPrefix}-${k}`,
                mirror,
              });
            }
          }
        }
      }
    }
  }
  return tasks;
}

/** The tasks whose key (built with `fingerprints`, see `taskKey`) is not in `done`, so a resumed run plays only what is left. */
export function pending(tasks: GameTask[], done: Set<string>, fingerprints?: Record<string, string>): GameTask[] {
  return tasks.filter((t) => !done.has(taskKey(t, fingerprints)));
}
