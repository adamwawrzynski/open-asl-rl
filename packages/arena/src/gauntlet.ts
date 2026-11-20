import { REMOTE_PREFIX, resolveBot, type BotRuntime } from '@asl/bots';
import { scenarioById } from '@asl/content';
import type { SideId } from '@asl/engine';
import { attackerOfScenario } from './attacker';
import { taskKey, type GameTask } from './play';
import type { LosMode } from './record';
import { assertKnownBot } from './tasks';
import { decodeVariant, encodeVariant, isVariantSpec, resolveVariant } from './variant';

/** The scenarios whose games take longest (survey: 5-25 s); a generation queues them first so the tail is not one long game. */
export const LONG_SCENARIOS: readonly string[] = ['sk-s34', 'sk-s28', 'sk-s36', 'lma-8'];

/** The side an opponent plays: `defender` faces the candidate as attacker, `attacker` is attacked by the candidate. */
export type OpponentRole = 'defender' | 'attacker';

export interface GauntletOptions {
  /** Bot specs under test (registry ids or variant specs). */
  candidates: string[];
  opponents: { spec: string; role: OpponentRole }[];
  scenarios: string[];
  /** Seeds `<prefix>-0 .. <prefix>-(count-1)`, each played plain and, when `mirrored`, mirrored. */
  seeds: { prefix: string; count: number };
  mirrored: boolean;
  /** The candidate plays one side only: the attacker (or the defender against an `attacker` opponent). */
  seats: 'attacker-only';
  los?: LosMode;
  balance?: string[];
}

/** A game task that knows which bot is the candidate and which side it plays (the specs alone can be equal on both sides). */
export interface GauntletTask extends GameTask {
  candidate: string;
  candidateSide: SideId;
}

/** A variant spec in its canonical encoding (two encodings of the same overrides give one task key); other specs unchanged. */
function canonical(spec: string): string {
  const decoded = isVariantSpec(spec) ? decodeVariant(spec) : null;
  return decoded === null ? spec : encodeVariant('heuristic2', decoded.overrides);
}

function runtimeOf(spec: string): BotRuntime | undefined {
  if (spec.startsWith(REMOTE_PREFIX)) return undefined;
  return isVariantSpec(spec) ? resolveVariant(spec) : resolveBot(spec);
}

/**
 * Expands candidates, opponents, scenarios and seeds into game tasks. Every task seats one candidate against one
 * opponent, so there is no candidate-vs-candidate and no opponent-vs-opponent game; a candidate spec equal to an
 * opponent spec is still a candidate-vs-opponent game (the default vector against the frozen default defender).
 * Variant specs are normalised to their canonical encoding first, so equal overrides are one candidate (and one task key)
 * whatever the key order or encoding they came in. Order: the `LONG_SCENARIOS` first, then the rest in the given order; within a scenario candidate, opponent, seed,
 * plain before mirrored. Specs listed twice count once. Bots that do not support their side leave the pair out.
 */
export function expandGauntlet(o: GauntletOptions): GauntletTask[] {
  if (o.seats !== 'attacker-only') throw new Error(`unsupported seats "${String(o.seats)}"`);
  if (!Number.isInteger(o.seeds.count) || o.seeds.count <= 0) throw new Error(`seeds count must be a positive integer, got ${o.seeds.count}`);
  if (o.seeds.prefix.length === 0) throw new Error('seed prefix must not be empty');
  for (const spec of [...o.candidates, ...o.opponents.map((op) => op.spec)]) assertKnownBot(spec); // before normalising: a malformed variant must throw
  const candidates = [...new Set(o.candidates.map(canonical))];
  const normalised = o.opponents.map((op) => ({ ...op, spec: canonical(op.spec) }));
  const opponents = normalised.filter((op, i) => normalised.findIndex((x) => x.spec === op.spec && x.role === op.role) === i);
  const scenarios = [...new Set(o.scenarios)];
  for (const id of scenarios) if (!scenarioById(id)) throw new Error(`unknown scenario "${id}"`);

  const runtimes = new Map<string, BotRuntime | undefined>();
  const supports = (spec: string, scenarioId: string, side: SideId): boolean => {
    if (!runtimes.has(spec)) runtimes.set(spec, runtimeOf(spec));
    return runtimes.get(spec)?.supports(scenarioById(scenarioId)!, side) ?? true;
  };

  const longFirst = [...scenarios.filter((id) => LONG_SCENARIOS.includes(id)).sort((a, b) => LONG_SCENARIOS.indexOf(a) - LONG_SCENARIOS.indexOf(b)), ...scenarios.filter((id) => !LONG_SCENARIOS.includes(id))];
  const balance = o.balance ?? [];
  const tasks: GauntletTask[] = [];
  for (const scenarioId of longFirst) {
    const scenario = scenarioById(scenarioId)!;
    const attacker = attackerOfScenario(scenario);
    const defender = scenario.sides.map((s) => s.side).find((s) => s !== attacker);
    if (defender === undefined) throw new Error(`scenario "${scenarioId}" does not have two sides`);
    for (const candidate of candidates) {
      for (const opponent of opponents) {
        const [candidateSide, opponentSide] = opponent.role === 'defender' ? [attacker, defender] : [defender, attacker];
        if (!supports(candidate, scenarioId, candidateSide) || !supports(opponent.spec, scenarioId, opponentSide)) continue;
        for (let k = 0; k < o.seeds.count; k++) {
          for (const mirror of o.mirrored ? [false, true] : [false]) {
            tasks.push({
              scenarioId,
              balance: [...balance],
              los: o.los ?? 'grid',
              bots: { [candidateSide]: candidate, [opponentSide]: opponent.spec } as GameTask['bots'],
              seed: `${o.seeds.prefix}-${k}`,
              mirror,
              candidate,
              candidateSide,
            });
          }
        }
      }
    }
  }
  return tasks;
}

/** One candidate's games: every task of the gauntlet counts, whether or not it produced a record. */
export interface CandidateTally {
  /** The number of tasks of the candidate: the denominator of its win rate, never reduced by a failed game. */
  games: number;
  wins: number;
  /** Finished or capped games without a winner. */
  draws: number;
  losses: number;
  /** Tasks with no outcome: the game failed, crashed, timed out or was not played. A non-win. */
  failed: number;
}

/**
 * Scores a gauntlet per candidate. `outcomes` holds the result of each game that was recorded, by task key (as the
 * record hook sees them); a task without one counts as a game the candidate did not win. A win is the candidate's own
 * side winning, so the rate is `wins / games` with `games` fixed by the expansion.
 *
 * Tasks that `runTasks` skipped because their key was already `done` produce no `onRecord` call: a consumer that
 * resumes a run must first load the existing records by key (`readSummaries`) into `outcomes`.
 */
export function tallyGauntlet(
  tasks: GauntletTask[],
  outcomes: ReadonlyMap<string, { winner: SideId | null }>,
  fingerprints?: Record<string, string>,
): Map<string, CandidateTally> {
  const tallies = new Map<string, CandidateTally>();
  for (const task of tasks) {
    const tally = tallies.get(task.candidate) ?? { games: 0, wins: 0, draws: 0, losses: 0, failed: 0 };
    tallies.set(task.candidate, tally);
    tally.games++;
    const outcome = outcomes.get(taskKey(task, fingerprints));
    if (outcome === undefined) tally.failed++;
    else if (outcome.winner === null) tally.draws++;
    else if (outcome.winner === task.candidateSide) tally.wins++;
    else tally.losses++;
  }
  return tallies;
}
