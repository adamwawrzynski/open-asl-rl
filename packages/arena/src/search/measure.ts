/**
 * The measurement pass of the cost calibration (SEA-003): per-rollout and per-`evaluate` wall times and the rollout values of
 * `mcts2`, which the per-game `searchStats` (counters and a total) cannot give as a median, a p90 or a standard deviation.
 *
 * It needs no change in the engine: `mcts2` takes its rollout function as a runtime hook (`Mcts2Runtime.rollout`, a test hook
 * of SRC-007's family), and this module hands it a wrapper that runs the engine's own `simulateRollout`, reads the clock
 * around it, and returns the same value. The wrapper (not the bot) reads the clock, so no clock is read in a decision path
 * (SRC-002), and it returns exactly what the plain rollout returns, so play is identical with the hook on and off (a test
 * plays both). `evaluate` is called inside `simulateRollout`; its time is taken from ONE MORE call of the pure function on
 * the rollout's final position (same arguments, same value, asserted), timed on its own, and not counted in the rollout time.
 * That second call runs on warm code, so the evaluate times are, if anything, a little optimistic.
 *
 * The pass plays one game per scenario, one after the other in this thread (never in parallel with other games), so the
 * timings are not distorted by other workers.
 */
import { makeMcts2Bot } from '@asl/bots';
import type { BotRuntime } from '@asl/bots';
import { evaluate } from '../../../../vendor/open-asl/packages/bots/src/search/eval';
import { simEngineFor, simulateRollout } from '../../../../vendor/open-asl/packages/bots/src/search/sim';
import type { RolloutSpec, RolloutTruncation, RunOptions } from '../../../../vendor/open-asl/packages/bots/src/search/sim';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../attacker';
import { playGame, resolveSpec, type GameTask } from '../play';
import type { RunRef } from '../provenance';
import type { GameRecord } from '../record';
import { encodeVariant } from '../variant';
import { mean, median, percentileNearestRank, sampleSd } from './calibration';

/** One timed rollout. */
export interface RolloutSample {
  /** Wall milliseconds of the whole rollout (play to the boundary, plus its closing `evaluate`). */
  rolloutMs: number;
  /** Wall milliseconds of one `evaluate` of the rollout's final position, timed on its own. */
  evaluateMs: number;
  value: number;
  /** True when the rollout played the `default` preset (no overrides in any segment). */
  defaultPreset: boolean;
  /** The search (of the game, in order) the rollout belonged to: rollouts of one search are of one position. */
  searchIndex: number;
  /** Why the rollout stopped before its Player Turn boundary without the game being over, else null. */
  truncated: RolloutTruncation | null;
}

/**
 * A rollout function for `Mcts2Runtime.rollout` that records a sample per rollout into `sink` and returns the value of the
 * plain rollout. `now` is the clock (default `performance.now`); it is read four times per rollout, in this order: before
 * and after the rollout, before and after the separate `evaluate`.
 */
export function timedRollout(sink: RolloutSample[], now: () => number = () => performance.now()): (spec: RolloutSpec, run: RunOptions) => Promise<number> {
  return async (spec, run) => {
    const t0 = now();
    const result = await simulateRollout(spec, run);
    const t1 = now();
    const e0 = now();
    const again = evaluate(result.final, spec.init.side, simEngineFor(spec.init.engine));
    const e1 = now();
    if (again !== result.value) throw new Error(`calibration: evaluate of the final position gave ${again}, the rollout valued it ${result.value}`);
    sink.push({
      rolloutMs: t1 - t0,
      evaluateMs: e1 - e0,
      value: result.value,
      defaultPreset: Object.keys(spec.preset).length === 0 && (spec.preset2 === undefined || Object.keys(spec.preset2).length === 0),
      searchIndex: spec.searchIndex,
      truncated: result.truncated,
    });
    return result.value;
  };
}

export interface MeasureOptions {
  scenarioId: string;
  /** Simulations per search of the `mcts2` attacker. */
  sims: number;
  seed: string;
  maxSteps: number;
  run: RunRef;
  now?: () => number;
}

export interface Measured {
  record: GameRecord;
  samples: RolloutSample[];
}

/** Plays one game of the timed `mcts2` (the scenario's attacker, default configuration but `sims`) against the default Heuristic 2, grid LOS, in this thread. */
export async function measureScenario(o: MeasureOptions): Promise<Measured> {
  const scenario = scenarioById(o.scenarioId);
  if (!scenario) throw new Error(`unknown scenario ${o.scenarioId}`);
  const attacker = attackerOfScenario(scenario);
  const defender = scenario.sides.map((s) => s.side).find((s) => s !== attacker);
  if (defender === undefined) throw new Error(`scenario "${o.scenarioId}" does not have two sides`);
  const samples: RolloutSample[] = [];
  const spec = encodeVariant('mcts2', { sims: o.sims });
  const timed = makeMcts2Bot({ sims: o.sims }, { sliceMs: 0, rollout: timedRollout(samples, o.now) });
  const task: GameTask = { scenarioId: o.scenarioId, balance: [], los: 'grid', bots: { [attacker]: spec, [defender]: 'heuristic2' } as GameTask['bots'], seed: o.seed, mirror: false };
  const record = await playGame(task, {
    run: o.run,
    record: 'actions',
    maxSteps: o.maxSteps,
    resolveBot: (s: string): Promise<BotRuntime> => (s === spec ? Promise.resolve(timed) : resolveSpec(s)),
  });
  return { record, samples };
}

/** Median and p90 (nearest-rank) of a time sample, in milliseconds. */
export interface TimeStats {
  median: number;
  p90: number;
}

/** The rollout value of the default preset: the SD pooled over all its rollouts, and the mean of the SDs within one search. */
export interface DefaultValueStats {
  n: number;
  mean: number;
  /** Sample SD (n - 1) over all default-preset rollouts of the group: the spread across rollouts AND positions. */
  sd: number;
  /** Searches with at least two default-preset rollouts. */
  searches: number;
  /** Mean over those searches of the sample SD of their default-preset rollout values: the noise at one position. NaN without such a search. */
  withinSearchSd: number;
}

export interface MeasurementGroup {
  rollouts: number;
  evaluates: number;
  truncated: number;
  rolloutMs: TimeStats;
  evaluateMs: TimeStats;
  defaultValue: DefaultValueStats;
}

export interface MeasurementSummary {
  perScenario: ({ scenario: string } & MeasurementGroup)[];
  pooled: MeasurementGroup;
}

const timeStats = (xs: number[]): TimeStats => ({ median: median(xs), p90: percentileNearestRank(xs, 0.9) });

/** The sample SDs of the default-preset values of each search (searches of one scenario only: a game has one search counter). */
function withinSearchSds(samples: readonly RolloutSample[]): number[] {
  const bySearch = new Map<number, number[]>();
  for (const s of samples) {
    if (!s.defaultPreset) continue;
    const values = bySearch.get(s.searchIndex);
    if (values) values.push(s.value);
    else bySearch.set(s.searchIndex, [s.value]);
  }
  return [...bySearch.values()].filter((v) => v.length >= 2).map(sampleSd);
}

function groupOf(samples: readonly RolloutSample[], withinSds: readonly number[]): MeasurementGroup {
  const values = samples.filter((s) => s.defaultPreset).map((s) => s.value);
  return {
    rollouts: samples.length,
    evaluates: samples.length,
    truncated: samples.filter((s) => s.truncated !== null).length,
    rolloutMs: timeStats(samples.map((s) => s.rolloutMs)),
    evaluateMs: timeStats(samples.map((s) => s.evaluateMs)),
    defaultValue: { n: values.length, mean: mean(values), sd: sampleSd(values), searches: withinSds.length, withinSearchSd: mean(withinSds) },
  };
}

/** Median, p90 and SD figures of the samples of each scenario and of all of them together (pooled over the scenarios). */
export function summarizeMeasurements(byScenario: Readonly<Record<string, readonly RolloutSample[]>>): MeasurementSummary {
  const perScenarioSds = Object.entries(byScenario).map(([scenario, samples]) => ({ scenario, samples, sds: withinSearchSds(samples) }));
  return {
    perScenario: perScenarioSds.map(({ scenario, samples, sds }) => ({ scenario, ...groupOf(samples, sds) })),
    pooled: groupOf(
      perScenarioSds.flatMap((x) => x.samples),
      perScenarioSds.flatMap((x) => x.sds),
    ),
  };
}
