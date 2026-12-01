/**
 * The runner of the cost calibration of `mcts2` (SEA-003, `arena search-calibrate`): plays `mcts2` at each budget as the
 * attacker against the default Heuristic 2 on the five calibration scenarios, reads the cost of every game from its record,
 * applies the budget rule, runs the single-worker measurement pass (`measure.ts`) and writes the report and the experiment
 * config.
 *
 * Everything lives in one output directory (`games-NNNN.jsonl.gz`, `run.json`, `diffs/`); running again with the same
 * directory plays only the games without a record. The pool and the measurement pass are injectable for tests.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg as osLoadavg } from 'node:os';
import { dirname, join } from 'node:path';
import type { SideId } from '@asl/engine';
import { expandGauntlet, type GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles } from '../record';
import { writeAtomic } from '../tune/run';
import { encodeVariant } from '../variant';
import { BUDGETS, CALIBRATION_SCENARIOS, MAX_P90_CORE_SECONDS, NOT_AFFORDABLE, RULE_BUDGETS, gridFor, selectBudget, summarizeCosts, type BudgetVerdict, type CostSummary, type GameCost } from './calibration';
import { CALIBRATION_SEED_PREFIX, buildConfig, renderCalibrationReport, type CalibrationConfigFile, type FailedGame, type SearchStatsRow } from './calibrationReport';
import { measureScenario, summarizeMeasurements, type Measured, type MeasureOptions, type RolloutSample } from './measure';

/** Seed of the games of the measurement pass (`scal-m0`; the plan's seeds are `scal-<k>`). */
const MEASURE_SEED = `${CALIBRATION_SEED_PREFIX}-m0`;

export interface PlannedGame {
  task: GauntletTask;
  /** Simulations per search of the `mcts2` seat. */
  budget: number;
}

export interface PlanOptions {
  budgets: readonly number[];
  scenarios: readonly string[];
  /** Seeds per scenario `scal-0 ..`; each is played plain and mirrored. */
  seeds: number;
}

/**
 * The games of the calibration: for each budget, `mcts2+{"sims":N}` as the attacker against the default `heuristic2`
 * defender, LOS grid, seeds `scal-0 .. scal-(seeds-1)`, each plain and mirrored. The largest budget is queued first, so the
 * longest games do not make the tail of the run. Throws on a budget that is not a positive whole number and on an unknown scenario.
 */
export function planCalibrationGames(o: PlanOptions): PlannedGame[] {
  for (const b of o.budgets) if (!Number.isInteger(b) || b < 1) throw new Error(`a budget must be a positive whole number of simulations, got ${b}`);
  if (o.scenarios.length === 0) throw new Error('at least one scenario is needed');
  if (!Number.isInteger(o.seeds) || o.seeds < 1) throw new Error(`seeds must be a positive whole number, got ${o.seeds}`);
  const budgets = [...new Set(o.budgets)].sort((a, b) => b - a);
  const plan: PlannedGame[] = [];
  for (const budget of budgets) {
    const tasks = expandGauntlet({
      candidates: [encodeVariant('mcts2', { sims: budget })],
      opponents: [{ spec: 'heuristic2', role: 'defender' }],
      scenarios: [...o.scenarios],
      seeds: { prefix: CALIBRATION_SEED_PREFIX, count: o.seeds },
      mirrored: true,
      seats: 'attacker-only',
      los: 'grid',
    });
    for (const task of tasks) plan.push({ task, budget });
  }
  return plan;
}

/** The watchdog must exceed the 300 core-second line of the rule, else a censored slow game could make a budget look affordable. */
export const MIN_TIMEOUT_MS = MAX_P90_CORE_SECONDS * 1000;
/** The spec values of the committed experiment: `--max-steps`, `--measure-sims`, seeds per scenario. */
const SPEC_MAX_STEPS = 3000;
const SPEC_MEASURE_SIMS = 32;
const SPEC_SEEDS = 5;

/** The options that deviate from the full spec run (SEA-003), by name; empty: the run may write the committed config. */
export function fullRunDeviations(o: { budgets: readonly number[]; scenarios: readonly string[]; seeds: number; maxSteps: number; taskTimeoutMs: number; measureSims: number }): string[] {
  const sameSet = (a: readonly (string | number)[], b: readonly (string | number)[]): boolean => a.length === b.length && b.every((x) => a.includes(x));
  const out: string[] = [];
  if (!sameSet(o.budgets, BUDGETS)) out.push(`--budgets ${o.budgets.join(',')} (the experiment is exactly ${BUDGETS.join(',')})`);
  if (!sameSet(o.scenarios, CALIBRATION_SCENARIOS)) out.push(`--scenarios ${o.scenarios.join(',')} (the experiment is exactly ${CALIBRATION_SCENARIOS.join(',')})`);
  if (o.seeds !== SPEC_SEEDS) out.push(`--seeds ${o.seeds} (the experiment is ${SPEC_SEEDS}, 10 games per cell)`);
  if (o.maxSteps !== SPEC_MAX_STEPS) out.push(`--max-steps ${o.maxSteps} (the experiment is ${SPEC_MAX_STEPS})`);
  if (o.taskTimeoutMs <= MIN_TIMEOUT_MS) out.push(`--timeout-ms ${o.taskTimeoutMs} (must be above ${MIN_TIMEOUT_MS})`);
  if (o.measureSims !== SPEC_MEASURE_SIMS) out.push(`--measure-sims ${o.measureSims} (the experiment is ${SPEC_MEASURE_SIMS})`);
  return out;
}

export interface CalibrationOptions {
  outDir: string;
  workers: number;
  budgets: number[];
  scenarios: string[];
  /** Seeds per scenario (games per cell: 2 x this). */
  seeds: number;
  maxSteps: number;
  /** Wall-clock limit per game; a game that hits it is censored and counts at this cost. Must be above `MIN_TIMEOUT_MS` (the 300 core-seconds of the rule). */
  taskTimeoutMs: number;
  /** Simulations of the measurement pass. */
  measureSims: number;
  reportPath: string;
  /** Where to write the experiment config; `null`: none. */
  configPath: string | null;
}

export interface CalibrationDeps {
  manifest: RunManifest;
  diff?: string | null;
  /** The engine as it is now. */
  engine: { commit: string | null; dirty: boolean };
  /** The pool entry; tests inject a stub. */
  runTasks?: typeof poolRunTasks;
  /** One game of the timed pass; tests inject a stub. */
  measure?: (o: MeasureOptions) => Promise<Measured>;
  /** `os.loadavg`; read before the games and after the measurement pass. */
  loadavg?: () => number[];
  log?(message: string): void;
}

export interface CalibrationOutcome {
  /** 1 for "search not affordable" and for an incomplete run, else 0. */
  exitCode: 0 | 1;
  /** `null`: no rule was applied (a partial or incomplete run). */
  verdict: BudgetVerdict | null;
  summary: CostSummary;
  report: string;
  config: CalibrationConfigFile | null;
  /** One line for the console: the stop string, the incomplete notice or the primary budget. */
  message: string;
  failures: FailedGame[];
}

interface Played {
  ms: number;
  capped: boolean;
  stats: { searches: number; rollouts: number; wallMs: number; fallbacks: number; swallowedErrors: number; truncatedRollouts: number } | null;
}

function readJsonIfExists(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The records of `dir` that belong to `plan` (by key): what each game cost. `candidateSide` of the key's task picks the seat's statistics. */
function readPlayed(dir: string, sideOf: ReadonlyMap<string, SideId>): Map<string, Played> {
  const played = new Map<string, Played>();
  for (const file of gameFiles(dir)) {
    forEachRecord(join(dir, file), (rec) => {
      const side = sideOf.get(rec.key);
      if (side === undefined || played.has(rec.key)) return;
      const s = rec.searchStats?.[side];
      played.set(rec.key, { ms: rec.ms, capped: rec.capped, stats: s ? { searches: s.searches, rollouts: s.rollouts, wallMs: s.wallMs, fallbacks: s.fallbacks, swallowedErrors: s.swallowedErrors, truncatedRollouts: s.truncatedRollouts } : null });
    });
  }
  return played;
}

/** Plays the calibration games that have no record yet, the measurement pass, and writes the report (and the config). */
export async function runSearchCalibration(opts: CalibrationOptions, deps: CalibrationDeps): Promise<CalibrationOutcome> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const measure = deps.measure ?? measureScenario;
  const loadavg = deps.loadavg ?? osLoadavg;
  const started = performance.now();
  if (opts.taskTimeoutMs <= MIN_TIMEOUT_MS) {
    throw new Error(`--timeout-ms ${opts.taskTimeoutMs} is not above ${MIN_TIMEOUT_MS} ms (the 300 core-second line of the budget rule): a watchdog at or below it would censor a slow game and could make a budget look affordable`);
  }

  // ---- a reused directory must hold comparable games
  const runPath = join(opts.outDir, 'run.json');
  const previous = readJsonIfExists(runPath) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  const earlierEngine = previous?.engineGit?.commit ?? null;
  if (earlierEngine !== null && earlierEngine !== deps.engine.commit) {
    throw new Error(`${opts.outDir} holds games played with another engine commit (${earlierEngine}, now ${String(deps.engine.commit)}): use a new --out`);
  }
  const earlierSteps = (previous?.params ?? {})['maxSteps'];
  if (earlierSteps !== undefined && earlierSteps !== opts.maxSteps) {
    throw new Error(`${opts.outDir} was played with --max-steps ${String(earlierSteps)}, not ${opts.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  }

  const plan = planCalibrationGames({ budgets: opts.budgets, scenarios: opts.scenarios, seeds: opts.seeds });
  const fingerprints: Record<string, string> = {};
  for (const g of plan) for (const spec of Object.values(g.task.bots)) fingerprints[spec] ??= fingerprintOf(spec, undefined);
  const keyOf = new Map<PlannedGame, string>(plan.map((g) => [g, taskKey(g.task, fingerprints)]));
  const sideOf = new Map<string, SideId>(plan.map((g) => [keyOf.get(g)!, g.task.candidateSide]));

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: { ...deps.manifest.params, maxSteps: opts.maxSteps, budgets: opts.budgets, scenarios: opts.scenarios, seeds: opts.seeds, seedPrefix: CALIBRATION_SEED_PREFIX, workers: opts.workers, taskTimeoutMs: opts.taskTimeoutMs, measureSims: opts.measureSims },
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  writeManifest(opts.outDir, manifest, deps.diff ?? null);

  // ---- the games
  const loadBefore = loadavg();
  const before = readPlayed(opts.outDir, sideOf);
  log(`${plan.length} games planned (${opts.budgets.length} budgets x ${opts.scenarios.length} scenarios x ${opts.seeds * 2}); ${before.size} already played; load average ${loadBefore.map((x) => x.toFixed(2)).join(', ')}`);
  const result = await run(
    plan.map((g) => g.task),
    {
      workers: opts.workers,
      outDir: opts.outDir,
      run: toRunRef(deps.manifest),
      record: 'actions',
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      fingerprints,
      done: new Set(before.keys()),
      onProgress: (done, total) => {
        if (done === total || done % 10 === 0) log(`${done} of ${total} games settled`);
      },
    },
  );
  const failedByKey = new Map(result.failed.map((f) => [f.key, f]));
  const played = readPlayed(opts.outDir, sideOf);

  // ---- the cost of every planned game, and the failures (never dropped)
  const games: GameCost[] = [];
  const failures: FailedGame[] = [];
  const statsByBudget = new Map<number, { games: number; searches: number; rollouts: number; wallMs: number; fallbacks: number; swallowedErrors: number; truncatedRollouts: number }>();
  for (const g of plan) {
    const key = keyOf.get(g)!;
    const rec = played.get(key);
    const base = { scenario: g.task.scenarioId, budget: g.budget };
    if (rec !== undefined) {
      games.push({ ...base, coreSeconds: rec.ms / 1000, status: rec.capped ? 'capped' : 'ok' });
      if (rec.stats !== null) {
        const row = statsByBudget.get(g.budget) ?? { games: 0, searches: 0, rollouts: 0, wallMs: 0, fallbacks: 0, swallowedErrors: 0, truncatedRollouts: 0 };
        row.games++;
        row.searches += rec.stats.searches;
        row.rollouts += rec.stats.rollouts;
        row.wallMs += rec.stats.wallMs;
        row.fallbacks += rec.stats.fallbacks;
        row.swallowedErrors += rec.stats.swallowedErrors;
        row.truncatedRollouts += rec.stats.truncatedRollouts;
        statsByBudget.set(g.budget, row);
      }
      continue;
    }
    const failed = failedByKey.get(key);
    const reason = failed?.reason ?? 'error';
    const failure: FailedGame = { ...base, seed: g.task.seed, mirror: g.task.mirror, reason, error: failed?.error ?? 'no record and no failure was reported' };
    failures.push(failure);
    // a game that hit the watchdog cost at least the limit; one that errored or crashed has no known cost
    games.push({ ...base, coreSeconds: reason === 'timeout' ? opts.taskTimeoutMs / 1000 : null, status: reason });
  }
  const summary = summarizeCosts(games);
  const searchStats: SearchStatsRow[] = [...statsByBudget.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([budget, s]) => ({ budget, games: s.games, searches: s.searches, rollouts: s.rollouts, searchMs: s.wallMs, fallbacks: s.fallbacks, swallowedErrors: s.swallowedErrors, truncatedRollouts: s.truncatedRollouts, meanMsPerRollout: s.rollouts === 0 ? Number.NaN : s.wallMs / s.rollouts }));

  // ---- the rule
  const partial = !RULE_BUDGETS.every((b) => opts.budgets.includes(b));
  let verdict: BudgetVerdict | null = null;
  const notes: string[] = [];
  if (partial) notes.push(`partial run: the budgets ${opts.budgets.join(', ')} do not include all of 4, 8, 16 and 32 that the budget rule needs, so no budget is chosen and this is not the calibration`);
  if (summary.incomplete.length > 0) {
    notes.push(`incomplete: ${summary.incomplete.map((i) => `budget ${i.budget} has ${i.games} game${i.games === 1 ? '' : 's'} without a usable cost (${i.reason}; a timeout is censored at the limit)`).join('; ')}; rerun the same --out to play them again (a timeout again needs a longer --timeout-ms)`);
  }
  // a game in which the search degraded to plain Heuristic 2 looks cheap: it must not enter the p90 of a budget unflagged
  const degraded = searchStats.filter((r) => r.swallowedErrors > 0 || r.fallbacks > 0);
  if (degraded.length > 0) {
    notes.push(`incomplete: degraded search, ${degraded.map((r) => `budget ${r.budget} has ${r.swallowedErrors} swallowed error${r.swallowedErrors === 1 ? '' : 's'} and ${r.fallbacks} fallback decision${r.fallbacks === 1 ? '' : 's'} (the games played plain Heuristic 2 where the search failed; none of the calibration scenarios is a fallback scenario)`).join('; ')}`);
  }
  if (notes.length === 0) {
    verdict = selectBudget({ 4: summary.p90ByBudget[4]!, 8: summary.p90ByBudget[8]!, 16: summary.p90ByBudget[16]!, 32: summary.p90ByBudget[32]! });
  }

  // ---- the measurement pass: after the games, one game at a time in this thread
  const samples: Record<string, RolloutSample[]> = {};
  let measurementError: string | null = null;
  let measured = 0;
  try {
    for (const scenarioId of opts.scenarios) {
      log(`measurement pass: ${scenarioId} at ${opts.measureSims} simulations`);
      samples[scenarioId] = (await measure({ scenarioId, sims: opts.measureSims, seed: MEASURE_SEED, maxSteps: opts.maxSteps, run: toRunRef(deps.manifest) })).samples;
      measured++;
    }
  } catch (e) {
    measurementError = `the measurement pass failed after ${measured} of ${opts.scenarios.length} games: ${e instanceof Error ? e.message : String(e)}`;
    log(measurementError);
  }
  const loadAfter = loadavg();
  const endedAt = new Date().toISOString();

  // ---- outputs
  const grid = verdict !== null && 'primary' in verdict ? gridFor(verdict.primary) : null;
  const config = buildConfig({ verdict, summary, enginePin: deps.engine.commit, gamesPerCell: opts.seeds * 2, scenarios: opts.scenarios, partial });
  const report = renderCalibrationReport({
    summary,
    verdict,
    note: notes.length > 0 ? notes.join('; ') : null,
    grid,
    measurement: measurementError === null ? { summary: summarizeMeasurements(samples), sims: opts.measureSims, seed: MEASURE_SEED } : null,
    measurementError,
    searchStats,
    failures,
    meta: {
      command: deps.manifest.command,
      startedAt: deps.manifest.startedAt,
      endedAt,
      wallSeconds: (performance.now() - started) / 1000,
      workers: opts.workers,
      budgets: [...opts.budgets].sort((a, b) => a - b),
      scenarios: opts.scenarios,
      seeds: opts.seeds,
      maxSteps: opts.maxSteps,
      timeoutMs: opts.taskTimeoutMs,
      enginePin: deps.engine.commit,
      engineDirty: deps.engine.dirty,
      gitCommit: deps.manifest.git.commit,
      loadBefore,
      loadAfter,
      cpus: Math.max(1, cpus().length),
      measuredGames: measured,
    },
  });
  mkdirSync(dirname(opts.reportPath), { recursive: true });
  writeAtomic(opts.reportPath, report);
  // the config is written for a verdict with a primary budget, and for a partial run (marked so) when a path was given; never for "not affordable" or an incomplete run
  const writeConfig = config !== null && opts.configPath !== null && (partial || (verdict !== null && 'primary' in verdict));
  if (writeConfig) {
    mkdirSync(dirname(opts.configPath!), { recursive: true });
    writeAtomic(opts.configPath!, `${JSON.stringify(config, null, 2)}\n`);
  }
  writeManifest(opts.outDir, { ...manifest, endedAt }, null);

  const stopped = verdict !== null && 'stop' in verdict;
  const incomplete = summary.incomplete.length > 0 || degraded.length > 0;
  const message = stopped
    ? NOT_AFFORDABLE
    : incomplete
      ? notes.join('; ')
      : verdict !== null && 'primary' in verdict
        ? `primary budget ${verdict.primary} (pooled p90 ${summary.p90ByBudget[verdict.primary]!.toFixed(1)} core-seconds per game); exploratory grid ${(grid ?? []).join(', ')}`
        : notes.join('; ');
  return { exitCode: stopped || incomplete ? 1 : 0, verdict, summary, report, config: writeConfig ? config : null, message, failures };
}
