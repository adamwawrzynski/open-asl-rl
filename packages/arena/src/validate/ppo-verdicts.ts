import type { PpoCellId } from './ppo-plan';
import type { SearchGame } from './search-verdicts';
import { DEFAULT_LEVEL, clusterBootstrap, pairedClusterBootstrap, seedFrom, type RateStats } from './stats';
import { EPS } from './verdicts';
import { bit, clustersOf, match } from './value-verdicts';

/**
 * The verdict of the acceptance of a PPO checkpoint (PPO-007). Pure: per-game outcomes in, numbers and statuses out. The learner's win rate of a cell has a 95% interval by the cluster bootstrap over
 * seed clusters (a seed and its mirror are one cluster; 10000 resamples by default; a fixed generator seed derived from the prefix and the cell); a draw or a capped game is not a win and stays in the
 * denominator. The gain over the default Heuristic 2 (against R1 and against `mcts2@16`) is the PAIRED cluster bootstrap of the difference of win rates on the same clusters.
 *
 * Thresholds (pre-registered, never revised): PA1 (the criterion) the lower bound of the learner's win rate against R1 is above 0.5; PA2 (stretch) the same against `mcts2@16`; PA3 the win rate against
 * `pass` with its interval, no threshold; the gains, no threshold.
 *
 * `insufficient` (the earlier validations' rule, `imitation-verdicts.ts` / `search-verdicts.ts`: a game without a record is a non-win that could turn a check either way, so the verdict is never
 * reached on it): a criterion whose cell has a game without a record is `insufficient`. The outcome is PA1's status: `insufficient` while cell A has a game without a record, else `pass` or `fail`, DECIDED and final, also
 * when another cell is still incomplete (`completeness.complete` false: a rerun of the same output directory plays the missing games and must not change PA1). The only remedy of a missing record is that
 * rerun (same seeds); no cluster is ever added.
 * The statistical result is never `insufficient`: a lower bound at or under the threshold is a `fail` whatever the point estimate and whatever the interval's upper bound.
 *
 * Integrity (as PC6 / VC6 of the earlier validations, `imitation-verdicts.ts` / `value-verdicts.ts`): the `imit` bot of the learner does not fail on an error of its scorer, it lets Heuristic 2 play that
 * decision (a swallowed error) or plays Heuristic 2 out of its scope (a fall-back). A complete cell whose learner games hold any of them is not the model's result: its criterion is a `fail` whatever the
 * win rate (PA3 says so in its reason).
 */

export const PPO_THRESHOLDS = {
  /** PA1: the lower bound of the learner's win rate against R1 `heuristic` is above `minLower`. */
  pa1: { minLower: 0.5 },
  /** PA2 (stretch): the same against `mcts2@16`. */
  pa2: { minLower: 0.5 },
} as const;

export const PPO_RESAMPLES = 10000;

export type PpoEvidence = Record<PpoCellId, SearchGame[]>;
export type CriterionStatus = 'pass' | 'fail' | 'insufficient';

export interface CellStats extends RateStats {
  /** = n. */
  games: number;
  /** Games without a record (counted as non-wins in `rate`). */
  failed: number;
  capped: number;
}

export interface CriterionResult {
  id: 'PA1' | 'PA2';
  status: CriterionStatus;
  threshold: number;
  rate: number;
  lo: number;
  hi: number;
  games: number;
  clusters: number;
  reason: string;
}

export interface Pa3Result {
  id: 'PA3';
  status: 'reported' | 'insufficient';
  rate: number;
  lo: number;
  hi: number;
  games: number;
  clusters: number;
  reason: string;
}

export interface GainResult {
  /** The learner's pooled win rate minus the default Heuristic 2's on the same games. */
  gain: number;
  lo: number;
  hi: number;
  learnerRate: number;
  referenceRate: number;
  games: number;
  clusters: number;
  /** Games without a record in either arm. */
  failed: number;
}

export interface PpoDecision {
  cells: Record<PpoCellId, CellStats>;
  pa1: CriterionResult;
  pa2: CriterionResult;
  pa3: Pa3Result;
  gains: { r1: GainResult; mcts2: GainResult };
  completeness: { complete: boolean; failedGames: number; reason: string };
  outcome: CriterionStatus;
  summary: string;
}

export interface PpoDecideOptions {
  /** Text the bootstrap seeds are derived from, with the name of the cell or gain. */
  seed: string;
  resamples?: number;
  /** Per learner cell: the swallowed errors plus the fall-backs of the learner's seat over the cell's games (`searchStats` of the records). Default 0. */
  learnerSilentFallbacks?: Partial<Record<PpoCellId, number>>;
}

const f = (x: number): string => (Number.isFinite(x) ? x.toFixed(4) : 'n/a');
const CELL_IDS: readonly PpoCellId[] = ['A', 'B', 'C', 'D1', 'D2'];

/** The rate of one cell: clusters by (scenario, seed). */
function cellStats(games: readonly SearchGame[], name: string, o: Required<Pick<PpoDecideOptions, 'seed' | 'resamples'>>): CellStats {
  const by = new Map<string, number[]>();
  for (const g of games) {
    const key = `${g.scenario}\u0000${g.seed}`;
    const list = by.get(key);
    if (list) list.push(bit(g.win));
    else by.set(key, [bit(g.win)]);
  }
  // a cell that was not played at all (only the test hook of the plan skips cells) has no interval and is never complete
  if (games.length === 0) return { n: 0, games: 0, clusters: 0, wins: 0, rate: Number.NaN, lo: Number.NaN, hi: Number.NaN, resamples: o.resamples, level: DEFAULT_LEVEL, failed: 0, capped: 0 };
  const s = clusterBootstrap([...by.values()], { seed: seedFrom(o.seed, name), resamples: o.resamples, level: DEFAULT_LEVEL });
  return { ...s, games: s.n, failed: games.filter((g) => g.failed).length, capped: games.filter((g) => g.capped).length };
}

/** PA1 or PA2 from the cell's interval: `pass` when the lower bound is above the threshold, `fail` otherwise (whatever the point estimate), `insufficient` when the cell is incomplete. */
export function checkPpoCriterion(id: 'PA1' | 'PA2', s: Pick<RateStats, 'n' | 'clusters' | 'rate' | 'lo' | 'hi'>, complete: boolean, silentFallbacks = 0): CriterionResult {
  const threshold = id === 'PA1' ? PPO_THRESHOLDS.pa1.minLower : PPO_THRESHOLDS.pa2.minLower;
  const what = id === 'PA1' ? 'the learner vs R1 heuristic' : 'the learner vs mcts2@16';
  const base = { id, threshold, rate: s.rate, lo: s.lo, hi: s.hi, games: s.n, clusters: s.clusters };
  if (!complete) return { ...base, status: 'insufficient', reason: `${what}: a game of the cell has no record (insufficient data: rerun the same --out)` };
  if (silentFallbacks > 0) {
    return { ...base, status: 'fail', reason: `${what}: ${silentFallbacks} swallowed error(s) or fall-back(s) of the learner (Heuristic 2 played those decisions, not the model): the games are not the model's result, whatever the win rate ${f(s.rate)}` };
  }
  const pass = s.lo > threshold + EPS;
  return {
    ...base,
    status: pass ? 'pass' : 'fail',
    reason: pass
      ? `${what}: win rate ${f(s.rate)}, the lower bound ${f(s.lo)} of the cluster 95% interval [${f(s.lo)}, ${f(s.hi)}] is above ${threshold}`
      : `${what}: the lower bound ${f(s.lo)} of the cluster 95% interval [${f(s.lo)}, ${f(s.hi)}] (win rate ${f(s.rate)}) is not above ${threshold}`,
  };
}

function gainOf(learner: readonly SearchGame[], reference: readonly SearchGame[], name: string, o: Required<Pick<PpoDecideOptions, 'seed' | 'resamples'>>): GainResult {
  if (learner.length === 0 || reference.length === 0) return { gain: Number.NaN, lo: Number.NaN, hi: Number.NaN, learnerRate: Number.NaN, referenceRate: Number.NaN, games: 0, clusters: 0, failed: 0 };
  const s = pairedClusterBootstrap(clustersOf(match(learner, reference, name)), { seed: seedFrom(o.seed, name), resamples: o.resamples, level: DEFAULT_LEVEL });
  return { gain: s.diff, lo: s.lo, hi: s.hi, learnerRate: s.aRate, referenceRate: s.bRate, games: s.n, clusters: s.clusters, failed: [...learner, ...reference].filter((g) => g.failed).length };
}

/** All criteria, the gains and the outcome (see the module comment). */
export function decidePpo(e: PpoEvidence, opts: PpoDecideOptions): PpoDecision {
  const o = { seed: opts.seed, resamples: opts.resamples ?? PPO_RESAMPLES };
  const silent = (id: PpoCellId): number => opts.learnerSilentFallbacks?.[id] ?? 0;
  const cells = Object.fromEntries(CELL_IDS.map((id) => [id, cellStats(e[id], id, o)])) as Record<PpoCellId, CellStats>;
  const done = (id: PpoCellId): boolean => cells[id].failed === 0 && cells[id].n > 0;
  const pa1 = checkPpoCriterion('PA1', cells.A, done('A'), silent('A'));
  const pa2 = checkPpoCriterion('PA2', cells.B, done('B'), silent('B'));
  const c = cells.C;
  const pa3: Pa3Result = {
    id: 'PA3',
    status: done('C') ? 'reported' : 'insufficient',
    rate: c.rate,
    lo: c.lo,
    hi: c.hi,
    games: c.n,
    clusters: c.clusters,
    reason: `the learner vs pass: win rate ${f(c.rate)}, cluster 95% interval [${f(c.lo)}, ${f(c.hi)}] (no threshold)${c.failed === 0 ? '' : `; ${c.failed} game(s) without a record`}${silent('C') === 0 ? '' : `; ${silent('C')} swallowed error(s) or fall-back(s) of the learner (Heuristic 2 played those decisions)`}`,
  };
  const gains = { r1: gainOf(e.A, e.D1, 'gain-r1', o), mcts2: gainOf(e.B, e.D2, 'gain-mcts2', o) };
  const failedGames = CELL_IDS.reduce((s, id) => s + cells[id].failed, 0);
  const unplayed = CELL_IDS.filter((id) => cells[id].n === 0);
  const complete = failedGames === 0 && unplayed.length === 0;
  const completeness = {
    complete,
    failedGames,
    reason: complete
      ? 'every game of every cell ended with a record'
      : unplayed.length > 0
        ? `the cell(s) ${unplayed.join(', ')} were not played (a test-only plan): the verdict is insufficient data`
        : `${failedGames} game(s) without a record (failed, crashed or timed out): the verdict is insufficient data; rerun the same --out to play them (same seeds)`,
  };
  // PA1 decides alone: once cell A is complete it is final, whatever the other cells
  const outcome: CriterionStatus = pa1.status;
  const summary =
    outcome === 'insufficient'
      ? `PPO acceptance: insufficient data (${unplayed.length > 0 ? `cells not played: ${unplayed.join(', ')}` : `${failedGames} game(s) without a record`}): rerun the same --out`
      : `${complete ? '' : `[incomplete: ${failedGames} game(s) of other cells without a record${unplayed.length > 0 ? `, cells not played: ${unplayed.join(', ')}` : ''}; rerun the same --out to complete them, PA1 is decided] `}PPO acceptance: PA1 ${pa1.status.toUpperCase()} (lower bound ${f(pa1.lo)} against the 0.5 threshold, win rate ${f(pa1.rate)} vs R1); PA2 ${pa2.status} (lower bound ${f(pa2.lo)} vs mcts2@16); PA3 win rate vs pass ${f(pa3.rate)}`;
  return { cells, pa1, pa2, pa3, gains, completeness, outcome, summary };
}
