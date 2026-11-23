/**
 * The pure part of the cost calibration of `mcts2` (SEA-003): the budget rule, the exploratory grid and the statistics of
 * the cost samples. No engine, no clock, no file; the runner that plays the games is `calibrateRun.ts`.
 *
 * Percentiles are NEAREST-RANK: the value at (1-based) rank ceil(q n) of the sorted sample, so the p90 of 10 games is the 9th
 * smallest and the median of an even sample is its lower middle value. Standard deviations are sample SDs (n - 1).
 *
 * The p90 the budget rule uses is the p90 over ALL games of a budget, pooled over the five scenarios (not a mean or a
 * maximum of per-scenario p90s): a budget is affordable when 9 of 10 games of the typical mix cost at most 300 core-seconds.
 */

/** The simulation budgets calibrated: the four candidates for the primary budget and the exploratory top of the grid. */
export const BUDGETS = [4, 8, 16, 32, 128] as const;
export type Budget = (typeof BUDGETS)[number];
/** The budgets a primary budget can be (SEA-003): 32, else the largest of 16, 8 and 4 that fits. */
export type PrimaryBudget = 4 | 8 | 16 | 32;
/** The budgets the rule needs measured. */
export const RULE_BUDGETS: readonly PrimaryBudget[] = [4, 8, 16, 32];

/** The five scenarios of the calibration (SEA-003). */
export const CALIBRATION_SCENARIOS: readonly string[] = ['sk-s7', 'sk-s28', 'lma-6', 'lma-8', 'demo-crossroads'];

/** A budget is affordable when the pooled p90 core-seconds per game is at most this (SEA-003). */
export const MAX_P90_CORE_SECONDS = 300;
/** The stop string of the spec when even 4 simulations do not fit. */
export const NOT_AFFORDABLE = 'search not affordable';

export type BudgetVerdict = { primary: PrimaryBudget } | { stop: typeof NOT_AFFORDABLE };

/**
 * The primary budget from the pooled p90 core-seconds per game of each budget: 32 when its p90 is at most 300, else the
 * largest of 16, 8 and 4 that fits, else the stop string. The map must hold 4, 8, 16 and 32 as finite numbers (a missing or
 * non-finite one is an error naming it: a rule that quietly skipped a budget would pick a wrong one).
 */
export function selectBudget(p90CoreSecondsByBudget: Readonly<Record<PrimaryBudget, number>>): BudgetVerdict {
  const order: PrimaryBudget[] = [32, 16, 8, 4];
  const missing = order.filter((b) => !Object.hasOwn(p90CoreSecondsByBudget, b)).sort((a, b) => a - b);
  if (missing.length > 0) throw new Error(`the p90 core-seconds of budget ${missing.join(', ')} is missing (the rule needs 4, 8, 16 and 32)`);
  const bad = order.filter((b) => !Number.isFinite(p90CoreSecondsByBudget[b])).sort((a, b) => a - b);
  if (bad.length > 0) throw new Error(`the p90 core-seconds of budget ${bad.join(', ')} is not a finite number`);
  for (const primary of order) if (p90CoreSecondsByBudget[primary] <= MAX_P90_CORE_SECONDS) return { primary };
  return { stop: NOT_AFFORDABLE };
}

/** The default exploratory grid of SEA-003. */
const DEFAULT_GRID: readonly number[] = [8, 32, 128];

/**
 * The exploratory grid for a primary budget: 8, 32, 128 when the primary is 32, else 8, <primary>, 128 (de-duplicated,
 * ascending), so a reduced grid always contains the primary.
 */
export function gridFor(primary: PrimaryBudget): number[] {
  if (primary !== 4 && primary !== 8 && primary !== 16 && primary !== 32) throw new Error(`the primary budget must be 4, 8, 16 or 32, got ${String(primary)}`);
  if (primary === 32) return [...DEFAULT_GRID];
  return [...new Set([8, primary, 128])].sort((a, b) => a - b);
}

/** Nearest-rank percentile (see the file comment): `q` in [0, 1]; NaN for an empty sample. The input is not reordered. */
export function percentileNearestRank(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(q * sorted.length)));
  return sorted[rank - 1]!;
}

/** The median as the nearest-rank 50th percentile. */
export function median(values: readonly number[]): number {
  return percentileNearestRank(values, 0.5);
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? Number.NaN : values.reduce((a, b) => a + b, 0) / values.length;
}

/** The sample standard deviation (n - 1); NaN below two values. */
export function sampleSd(values: readonly number[]): number {
  if (values.length < 2) return Number.NaN;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / (values.length - 1));
}

/** How a calibration game ended: `ok` and `capped` have a record, `timeout` counts at the watchdog limit, `error` and `crash` have no cost. */
export type GameStatus = 'ok' | 'capped' | 'timeout' | 'error' | 'crash';

/** One calibration game: the cost in core-seconds (the game's wall time in its worker thread; `null` when unknown). */
export interface GameCost {
  scenario: string;
  budget: number;
  coreSeconds: number | null;
  status: GameStatus;
}

export interface CostCell {
  games: number;
  /** Games with a cost (`ok`, `capped` and `timeout`): the sample of the statistics. */
  withCost: number;
  /** Games that did not finish normally: `timeout`, `error` and `crash` (a `capped` game is a complete record, counted apart). */
  failed: number;
  timedOut: number;
  capped: number;
  median: number;
  p90: number;
  mean: number;
  max: number;
}

export interface ScenarioCostCell extends CostCell {
  scenario: string;
  budget: number;
}

export interface PooledCostCell extends CostCell {
  budget: number;
}

export interface CostSummary {
  /** Per scenario and budget that has games, scenarios in first-seen order, budgets ascending. */
  cells: ScenarioCostCell[];
  /** Per budget, over all games of all scenarios, budgets ascending. */
  pooled: PooledCostCell[];
  /** The pooled p90 core-seconds of each budget: the number of the budget rule. */
  p90ByBudget: Record<number, number>;
  /** Budgets with games that have no usable cost (`timeout`: censored at the limit; `error`, `crash`: none): the p90 of such a budget is not the budget's, so no budget may be chosen from it. */
  incomplete: { budget: number; games: number; reason: string }[];
}

function cellOf(games: readonly GameCost[]): CostCell {
  const costs = games.filter((g) => g.coreSeconds !== null).map((g) => g.coreSeconds!);
  return {
    games: games.length,
    withCost: costs.length,
    failed: games.filter((g) => g.status === 'timeout' || g.status === 'error' || g.status === 'crash').length,
    timedOut: games.filter((g) => g.status === 'timeout').length,
    capped: games.filter((g) => g.status === 'capped').length,
    median: median(costs),
    p90: percentileNearestRank(costs, 0.9),
    mean: mean(costs),
    max: costs.length === 0 ? Number.NaN : Math.max(...costs),
  };
}

/** The cost tables of a calibration: per scenario x budget, pooled per budget, and the pooled p90 of each budget. */
export function summarizeCosts(games: readonly GameCost[]): CostSummary {
  const scenarios = [...new Set(games.map((g) => g.scenario))];
  const budgets = [...new Set(games.map((g) => g.budget))].sort((a, b) => a - b);
  const cells: ScenarioCostCell[] = [];
  for (const scenario of scenarios) {
    for (const budget of budgets) {
      const own = games.filter((g) => g.scenario === scenario && g.budget === budget);
      if (own.length > 0) cells.push({ scenario, budget, ...cellOf(own) });
    }
  }
  const pooled: PooledCostCell[] = budgets.map((budget) => ({ budget, ...cellOf(games.filter((g) => g.budget === budget)) }));
  const p90ByBudget: Record<number, number> = {};
  for (const p of pooled) p90ByBudget[p.budget] = p.p90;
  const incomplete: CostSummary['incomplete'] = [];
  for (const budget of budgets) {
    // a timed-out game is censored (only its limit is known) and an error or crash has no cost: none can decide the budget
    const lost = games.filter((g) => g.budget === budget && (g.coreSeconds === null || g.status === 'timeout'));
    if (lost.length === 0) continue;
    const reasons = (['timeout', 'error', 'crash'] as const).flatMap((s) => {
      const n = lost.filter((g) => g.status === s).length;
      return n > 0 ? [`${s} ${n}`] : [];
    });
    incomplete.push({ budget, games: lost.length, reason: reasons.join(', ') });
  }
  return { cells, pooled, p90ByBudget, incomplete };
}
