import { REMOTE_PREFIX, resolveBot, type BotRuntime, type SearchStats } from '@asl/bots';
import { scenarioById } from '@asl/content';
import type { SideId } from '@asl/engine';
import { attackerOfScenario } from './attacker';
import { taskKey, type GameTask } from './play';
import type { LosMode, SeatSearchStats } from './record';
import { assertKnownBot } from './tasks';
import { canonicalSpec, isSearchSpec, isVariantSpec, resolveVariant } from './variant';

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
  const candidates = [...new Set(o.candidates.map(canonicalSpec))];
  const normalised = o.opponents.map((op) => ({ ...op, spec: canonicalSpec(op.spec) }));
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
  /** The search statistics of the candidate's seat, or null when the candidate is not a search bot (SEA-002). */
  searchStats: CandidateSearchStats | null;
}

/**
 * The search statistics of a search candidate over its games: summed over the games that have them (`available`), with
 * the games that have none (the game failed, crashed, timed out, was not played, or its record predates the statistics)
 * counted apart as `unavailable`; they are never replaced by zeros, so `available + unavailable` is `games`.
 */
export interface CandidateSearchStats {
  available: number;
  unavailable: number;
  /** Counters added up; `lastError` is that of the last game that had one. */
  total: SearchStats;
}

function emptySearchStats(): SearchStats {
  return { decisions: 0, searches: 0, rollouts: 0, truncatedRollouts: 0, wallMs: 0, presetCounts: {}, fallbacks: 0, swallowedErrors: 0, unequalDecisions: 0, lastError: null };
}

function addSearchStats(total: SearchStats, game: SearchStats): void {
  for (const key of ['decisions', 'searches', 'rollouts', 'truncatedRollouts', 'wallMs', 'fallbacks', 'swallowedErrors', 'unequalDecisions'] as const) total[key] += game[key];
  for (const [preset, n] of Object.entries(game.presetCounts)) total.presetCounts[preset] = (total.presetCounts[preset] ?? 0) + n;
  if (game.lastError !== null) total.lastError = game.lastError;
}

/**
 * Scores a gauntlet per candidate. `outcomes` holds the result of each game that was recorded, by task key (as the
 * record hook sees them, with the record's `searchStats` when it has them); a task without one counts as a game the
 * candidate did not win. A win is the candidate's own side winning, so the rate is `wins / games` with `games` fixed by
 * the expansion. For a search candidate the statistics of its own seat are summed too (`searchStats`).
 *
 * Tasks that `runTasks` skipped because their key was already `done` produce no `onRecord` call: a consumer that
 * resumes a run must first load the existing records by key (`readSummaries`) into `outcomes`.
 */
export function tallyGauntlet(
  tasks: GauntletTask[],
  outcomes: ReadonlyMap<string, { winner: SideId | null; searchStats?: SeatSearchStats }>,
  fingerprints?: Record<string, string>,
): Map<string, CandidateTally> {
  const tallies = new Map<string, CandidateTally>();
  for (const task of tasks) {
    const tally = tallies.get(task.candidate) ?? {
      games: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      failed: 0,
      searchStats: isSearchSpec(task.candidate) ? { available: 0, unavailable: 0, total: emptySearchStats() } : null,
    };
    tallies.set(task.candidate, tally);
    tally.games++;
    const outcome = outcomes.get(taskKey(task, fingerprints));
    const seat = outcome?.searchStats?.[task.candidateSide];
    if (tally.searchStats !== null) {
      if (seat === undefined) tally.searchStats.unavailable++;
      else {
        tally.searchStats.available++;
        addSearchStats(tally.searchStats.total, seat);
      }
    }
    if (outcome === undefined) tally.failed++;
    else if (outcome.winner === null) tally.draws++;
    else if (outcome.winner === task.candidateSide) tally.wins++;
    else tally.losses++;
  }
  return tallies;
}
