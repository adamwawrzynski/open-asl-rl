/**
 * The outputs of the cost calibration (SEA-003): the committed experiment config (`experiments/r3-search.json`) and the
 * markdown report. Pure: both are built from the numbers `calibrateRun.ts` collected.
 */
import { MAX_P90_CORE_SECONDS, NOT_AFFORDABLE, gridFor, type BudgetVerdict, type CostSummary } from './calibration';
import type { MeasurementGroup, MeasurementSummary } from './measure';

/** The seed prefix of the calibration games (`scal-<k>`); disjoint from every other phase (`assertSeedPrefix` refuses it for them). */
export const CALIBRATION_SEED_PREFIX = 'scal';

/** The file the validation reads its budgets from. */
export interface CalibrationConfigFile {
  /** The chosen simulations per search; `null` in a partial run (the rule needs 4, 8, 16 and 32). */
  primaryBudget: number | null;
  /** The exploratory budgets, always containing the primary; `null` in a partial run. */
  grid: number[] | null;
  /** The pooled p90 core-seconds per game of each budget measured. */
  p90CoreSecondsPerGame: Record<number, number>;
  maxP90CoreSeconds: number;
  enginePin: string | null;
  seedPrefix: typeof CALIBRATION_SEED_PREFIX;
  gamesPerCell: number;
  scenarios: string[];
  /** True when not every one of the budgets 4, 8, 16 and 32 was measured: such a file is a smoke test, never the experiment's config. */
  partial: boolean;
}

export interface ConfigInput {
  /** `null` when no rule was applied (a partial run). */
  verdict: BudgetVerdict | null;
  summary: CostSummary;
  enginePin: string | null;
  gamesPerCell: number;
  scenarios: readonly string[];
  partial: boolean;
}

/** The config to commit: `null` when the verdict is "search not affordable" (no primary budget is ever written for it). */
export function buildConfig(i: ConfigInput): CalibrationConfigFile | null {
  if (i.verdict !== null && 'stop' in i.verdict) return null;
  const primary = i.verdict === null ? null : i.verdict.primary;
  return {
    primaryBudget: primary,
    grid: primary === null ? null : gridFor(primary),
    p90CoreSecondsPerGame: { ...i.summary.p90ByBudget },
    maxP90CoreSeconds: MAX_P90_CORE_SECONDS,
    enginePin: i.enginePin,
    seedPrefix: CALIBRATION_SEED_PREFIX,
    gamesPerCell: i.gamesPerCell,
    scenarios: [...i.scenarios],
    partial: i.partial,
  };
}

/** A game with no record: why, and which game. */
export interface FailedGame {
  budget: number;
  scenario: string;
  seed: string;
  mirror: boolean;
  reason: 'error' | 'crash' | 'timeout';
  error: string;
}

/** The statistics the records of one budget carry (`searchStats` of the `mcts2` seat), summed over its games. */
export interface SearchStatsRow {
  budget: number;
  /** Games that carry statistics. */
  games: number;
  searches: number;
  rollouts: number;
  searchMs: number;
  /** Decisions played as plain Heuristic 2 (expected only in non-search scenarios; none of the calibration scenarios is one). */
  fallbacks: number;
  /** Errors thrown inside a search and swallowed: the decision fell back to Heuristic 2's own choice. */
  swallowedErrors: number;
  /** Rollouts that stopped before their Player Turn boundary without the game being over (their value is degraded). */
  truncatedRollouts: number;
  /** `searchMs / rollouts`, the MEAN milliseconds per rollout (yields are off, so search time is rollout time plus the UCB bookkeeping). */
  meanMsPerRollout: number;
}

export interface ReportMeta {
  command: string;
  startedAt: string;
  endedAt: string;
  wallSeconds: number;
  workers: number;
  budgets: number[];
  scenarios: string[];
  seeds: number;
  maxSteps: number;
  timeoutMs: number;
  enginePin: string | null;
  engineDirty: boolean;
  gitCommit: string | null;
  loadBefore: number[];
  loadAfter: number[];
  cpus: number;
  /** Games of the measurement pass. */
  measuredGames: number;
}

export interface ReportInput {
  summary: CostSummary;
  /** `null`: no rule applied (a partial run, or an incomplete one: see `note`). */
  verdict: BudgetVerdict | null;
  /** Why there is no verdict, when there is none. */
  note: string | null;
  grid: number[] | null;
  measurement: { summary: MeasurementSummary; sims: number; seed: string } | null;
  /** Why the measurement pass is missing, when it failed (the cost tables stand on their own). */
  measurementError?: string | null;
  searchStats: SearchStatsRow[];
  failures: FailedGame[];
  meta: ReportMeta;
}

const f1 = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : 'n/a');
const f2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');
const f3 = (x: number): string => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const load = (l: readonly number[]): string => `${l.map((x) => x.toFixed(2)).join(', ')} (1, 5, 15 minutes)`;

function costSection(summary: CostSummary, budgets: readonly number[], scenarios: readonly string[]): string[] {
  const lines = [
    '## Core-seconds per game',
    '',
    'Core-seconds of a game = the game\'s wall milliseconds in its worker thread (`ms` of its record) / 1000; games run single-threaded and `mcts2` never yields in the arena. Percentiles are nearest-rank (the value at rank ceil(q n) of the sorted sample; the median of an even sample is its lower middle value). A game that timed out counts at the watchdog limit (a lower bound), a game that failed or crashed has no cost and is counted as failed.',
    '',
    '### Per scenario and budget (median / p90, games with a cost; failed games in brackets)',
    '',
    `| Scenario | ${budgets.join(' | ')} |`,
    `| --- | ${budgets.map(() => '---').join(' | ')} |`,
  ];
  for (const scenario of scenarios) {
    const cells = budgets.map((b) => {
      const c = summary.cells.find((x) => x.scenario === scenario && x.budget === b);
      if (!c) return 'n/a';
      return `${f1(c.median)} / ${f1(c.p90)} (n ${c.withCost}${c.failed > 0 ? `, ${c.failed} failed` : ''})`;
    });
    lines.push(`| ${scenario} | ${cells.join(' | ')} |`);
  }
  lines.push(
    '',
    '### Pooled over the scenarios',
    '',
    `The pooled p90 is the p90 over ALL games of a budget, pooled over the scenarios (not a mean or maximum of per-scenario p90s). It is the number of the budget rule: a budget fits when it is at most ${MAX_P90_CORE_SECONDS} core-seconds.`,
    '',
    '| Budget | Games | With cost | Failed | Timed out | Capped | Median | p90 | Mean | Max | p90 at most 300 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const p of summary.pooled) {
    lines.push(`| ${p.budget} | ${p.games} | ${p.withCost} | ${p.failed} | ${p.timedOut} | ${p.capped} | ${f1(p.median)} | ${f1(p.p90)} | ${f1(p.mean)} | ${f1(p.max)} | ${Number.isFinite(p.p90) ? (p.p90 <= MAX_P90_CORE_SECONDS ? 'fits' : 'exceeds') : 'n/a'} |`);
  }
  return lines;
}

function groupRow(name: string, g: MeasurementGroup): string {
  return `| ${name} | ${g.rollouts} | ${f2(g.rolloutMs.median)} | ${f2(g.rolloutMs.p90)} | ${f2(g.evaluateMs.median)} | ${f2(g.evaluateMs.p90)} | ${g.truncated} | ${g.defaultValue.n} | ${f3(g.defaultValue.mean)} | ${f3(g.defaultValue.sd)} | ${f3(g.defaultValue.withinSearchSd)} |`;
}

function measurementSection(m: NonNullable<ReportInput['measurement']>, games: number, scenarios: readonly string[]): string[] {
  const { pooled } = m.summary;
  return [
    '## Measurement pass: milliseconds per rollout and per evaluate, spread of the rollout value',
    '',
    `A separate pass, in a single worker (this process, one game after the other, nothing else of this run in parallel), so the timings are not distorted by other workers: one game per scenario (${scenarios.join(', ')}) at ${m.sims} simulations, seed ${m.seed}, \`mcts2\` as attacker against the default Heuristic 2, ${games} games. It sampled ${pooled.rollouts} rollouts and ${pooled.evaluates} evaluate calls (${pooled.truncated} rollouts truncated).`,
    '',
    'Each rollout is timed around the engine\'s own `simulateRollout` (it includes the closing `evaluate` of its final position) through the bot\'s rollout hook; the value it returns is the plain one, so play is unchanged. The time of `evaluate` is that of one more call on the same final position (same value, asserted), timed on its own on warm code: if anything a little optimistic. Times are in milliseconds, percentiles nearest-rank. The SD of the rollout value is for the DEFAULT preset only: `SD` is the sample SD over all its rollouts (across rollouts and positions), `within-search SD` the mean over searches of the SD of its default-preset rollouts (the noise at one position, between the dice the rollouts share across presets).',
    '',
    '| Scenario | Rollouts | Rollout median | Rollout p90 | Evaluate median | Evaluate p90 | Truncated | Default rollouts | Default mean value | SD of the rollout value | Within-search SD |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...m.summary.perScenario.map((s) => groupRow(s.scenario, s)),
    groupRow('all (pooled)', pooled),
    '',
    `SD of the rollout value, default preset, pooled over the scenarios: ${f3(pooled.defaultValue.sd)} (n ${pooled.defaultValue.n}); mean within-search SD ${f3(pooled.defaultValue.withinSearchSd)} over ${pooled.defaultValue.searches} searches.`,
  ];
}

/** The calibration report, in English. */
export function renderCalibrationReport(r: ReportInput): string {
  const { meta } = r;
  const lines: string[] = ['# M1 R3 calibration: cost of `mcts2` search (SEA-003)', ''];

  lines.push('## Verdict', '');
  if (r.verdict === null) {
    lines.push(`No budget was chosen: ${r.note ?? 'the rule was not applied'}.`);
  } else if ('stop' in r.verdict) {
    lines.push(`**${NOT_AFFORDABLE}**: the pooled p90 core-seconds per game exceeds ${MAX_P90_CORE_SECONDS} even at 4 simulations. The change stops; no primary budget and no config are written.`);
  } else {
    lines.push(`Primary budget: **${r.verdict.primary}** simulations per search (the pooled p90 core-seconds per game at ${r.verdict.primary} is ${f1(r.summary.p90ByBudget[r.verdict.primary] ?? Number.NaN)}, at most ${MAX_P90_CORE_SECONDS}).`);
    if (r.grid !== null) lines.push('', `Exploratory grid: ${r.grid.join(', ')}.`);
    lines.push('', `Rule: 32 simulations if the pooled p90 at 32 is at most ${MAX_P90_CORE_SECONDS}; otherwise the largest of 16, 8 and 4 that fits; if even 4 does not fit, "${NOT_AFFORDABLE}". A reduced grid always contains the primary budget.`);
  }
  const truncated = r.searchStats.filter((x) => x.truncatedRollouts > 0);
  if (truncated.length > 0) {
    lines.push('', `**TRUNCATED ROLLOUTS** (their value is degraded; not blocking): ${truncated.map((x) => `budget ${x.budget} ${x.truncatedRollouts} of ${x.rollouts} rollouts (${(100 * x.truncatedRollouts / x.rollouts).toFixed(1)}%)`).join('; ')}.`);
  }
  if (r.failures.length > 0 || r.summary.incomplete.length > 0) {
    lines.push('', `**Failed games: ${r.failures.length}** (listed below). They are counted, never dropped.`);
  }

  lines.push('', ...costSection(r.summary, meta.budgets, meta.scenarios));

  if (r.searchStats.length > 0) {
    lines.push(
      '',
      '### Search statistics of the games (from the records)',
      '',
      'Summed over the games that carry `searchStats` (the `mcts2` seat). The mean milliseconds per rollout is search wall time / rollouts; for the median and p90 see the measurement pass.',
      '',
      '| Budget | Games | Searches | Rollouts | Search ms | Mean ms per rollout | Fallback decisions | Swallowed errors | Truncated rollouts | Truncated share |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...r.searchStats.map((s) => `| ${s.budget} | ${s.games} | ${s.searches} | ${s.rollouts} | ${f1(s.searchMs)} | ${f2(s.meanMsPerRollout)} | ${s.fallbacks} | ${s.swallowedErrors} | ${s.truncatedRollouts} | ${s.rollouts === 0 ? 'n/a' : `${(100 * s.truncatedRollouts / s.rollouts).toFixed(1)}%`} |`),
      '',
      'Fallback decisions and swallowed errors make a game cheap-looking (the bot played plain Heuristic 2): a budget with any makes the run incomplete. None of the five calibration scenarios is a fallback scenario, so no fallback is expected.',
    );
  }

  if (r.measurement !== null) lines.push('', ...measurementSection(r.measurement, meta.measuredGames, meta.scenarios));
  else if (r.measurementError) lines.push('', '## Measurement pass', '', `Not available: ${r.measurementError}.`);

  if (r.failures.length > 0) {
    lines.push('', '## Failed games', '', 'A timed-out game is CENSORED: it ran at least the watchdog limit (counted at the limit, which is above the 300 core-second line), its true cost is unknown, and its budget is not decidable until it is replayed with a longer limit.', '', '| Budget | Scenario | Seed | Mirrored | Reason | Error |', '| --- | --- | --- | --- | --- | --- |');
    for (const f of r.failures) lines.push(`| ${f.budget} | ${f.scenario} | ${f.seed} | ${f.mirror ? 'yes' : 'no'} | ${f.reason} | ${f.error} |`);
  }

  lines.push(
    '',
    '## Setup',
    '',
    `- command: \`${meta.command}\``,
    `- engine pin: ${meta.enginePin ?? 'unknown'}; engine working tree: ${meta.engineDirty ? 'dirty (NOT the recorded commit alone)' : 'clean'}; RL commit: ${meta.gitCommit ?? 'unknown'}`,
    `- games: \`mcts2\` (default configuration but \`sims\`) as the attacker against the default \`heuristic2\` defender, LOS grid, plain and mirrored, ${meta.seeds} seeds x 2 = ${meta.seeds * 2} games per scenario and budget; budgets ${meta.budgets.join(', ')}; scenarios ${meta.scenarios.join(', ')}`,
    `- seed prefix: ${CALIBRATION_SEED_PREFIX} (seeds scal-0 to scal-${meta.seeds - 1}; the measurement pass uses scal-m0)`,
    `- workers: ${meta.workers}; max steps: ${meta.maxSteps}; per-game watchdog: ${meta.timeoutMs} ms`,
    `- started ${meta.startedAt}, ended ${meta.endedAt}, wall ${f1(meta.wallSeconds)} s on ${meta.cpus} CPUs`,
    `- machine load average before the games: ${load(meta.loadBefore)}`,
    `- machine load average after the measurement pass: ${load(meta.loadAfter)}`,
    '',
  );
  return lines.join('\n');
}
