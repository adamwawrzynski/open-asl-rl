import { INSUFFICIENT_MESSAGE } from './search-verdicts';

/**
 * The grid and the choice rule of the value validation (VEX-004). Pure: the arms' numbers go in, the chosen configuration or a
 * stop result comes out; nothing here plays a game or reads a file.
 */

/** One candidate of the grid: `mcts2` with the learned value at `sims` simulations, with or without the opponent's turns in the rollout. */
export interface ValueCandidate {
  sims: number;
  opponentTurns: 0 | 1;
}

/** The primary budgets of `experiments/r3-search.json`. */
export const PRIMARY_BUDGETS: readonly number[] = [4, 8, 16, 32];
/** Budgets below this are dropped from the grid. */
export const MIN_SIMS = 4;
/** A candidate qualifies when its win rate is not below A0's by more than this. */
export const MAX_WIN_RATE_DROP = 0.03;
const EPS = 1e-9;

/** The candidate grid for the primary budget P: sims in [P, P/2, P/4] (floored, no duplicates, none below 4) crossed with opponentTurns [1, 0]; sims descending, 1 before 0. */
export function valueGrid(P: number): ValueCandidate[] {
  if (!PRIMARY_BUDGETS.includes(P)) throw new Error(`valueGrid: the primary budget P must be one of ${PRIMARY_BUDGETS.join(', ')}, got ${P}`);
  const sims = [...new Set([P, Math.floor(P / 2), Math.floor(P / 4)])].filter((s) => s >= MIN_SIMS).sort((a, b) => b - a);
  return sims.flatMap((s) => ([1, 0] as const).map((opponentTurns) => ({ sims: s, opponentTurns })));
}

/** What the choice needs of an arm of the selection games (A0 has no `config`). A failed game is a non-win and stays in `games`. */
export interface ArmSummary {
  config?: ValueCandidate;
  games: number;
  wins: number;
  failedGames: number;
  cappedGames: number;
  /** Median core-seconds per game; null when no game has a cost. */
  medianCoreSeconds: number | null;
}

export interface ChoiceRow {
  /** `A0` or `sims <n>, opponentTurns <0|1>`. */
  arm: string;
  config: ValueCandidate | null;
  /** `wins / games` (NaN for no games). */
  winRate: number;
  medianCoreSeconds: number | null;
  failedGames: number;
  cappedGames: number;
  /** null for A0 (the comparator). */
  qualifies: boolean | null;
  reason: string;
}

export const NO_CONFIGURATION_MESSAGE = 'no configuration chosen';

interface Base {
  table: ChoiceRow[];
}
export type ChoiceResult =
  | (Base & { kind: 'chosen'; chosen: ValueCandidate; winRate: number; medianCoreSeconds: number })
  | (Base & { kind: 'none'; message: typeof NO_CONFIGURATION_MESSAGE })
  | (Base & { kind: 'insufficient data'; message: typeof INSUFFICIENT_MESSAGE });

const f2 = (x: number): string => x.toFixed(2);
const f4 = (x: number): string => x.toFixed(4);
const rate = (a: ArmSummary): number => (a.games === 0 ? Number.NaN : a.wins / a.games);
export const candidateLabel = (c: ValueCandidate): string => `sims ${c.sims}, opponentTurns ${c.opponentTurns}`;

/** The incomplete-games part of a reason: failed and capped counts, or null when both are zero. */
function incomplete(a: ArmSummary): string | null {
  const parts: string[] = [];
  if (a.failedGames > 0) parts.push(`${a.failedGames} failed game(s)`);
  if (a.cappedGames > 0) parts.push(`${a.cappedGames} capped game(s)`);
  return parts.length === 0 ? null : parts.join(' and ');
}

/**
 * The choice of VEX-004. A candidate qualifies when its win rate is at least A0's minus 0.03 (exactly 0.03 below qualifies) and it
 * has no failed and no capped game; among the qualifiers the lowest median core-seconds wins, ties to the smaller `sims`, then to
 * `opponentTurns` 0. A0 with a failed or capped game is `insufficient data` (a comparator that did not complete cannot be compared
 * with); no qualifier is `none`. The table lists A0 and every candidate in the given order, with why each does or does not qualify.
 */
export function chooseConfiguration(a0: ArmSummary, candidates: readonly ArmSummary[]): ChoiceResult {
  const a0Rate = rate(a0);
  const a0Problem = incomplete(a0) ?? (a0.games === 0 ? 'no games' : null);
  const table: ChoiceRow[] = [
    {
      arm: 'A0',
      config: null,
      winRate: a0Rate,
      medianCoreSeconds: a0.medianCoreSeconds,
      failedGames: a0.failedGames,
      cappedGames: a0.cappedGames,
      qualifies: null,
      reason: a0Problem === null ? 'the comparator' : `the comparator is incomplete: ${a0Problem}`,
    },
  ];
  const qualifiers: { config: ValueCandidate; winRate: number; cost: number }[] = [];
  for (const c of candidates) {
    if (c.config === undefined) throw new Error('chooseConfiguration: a candidate arm without a config (only A0 has none)');
    const winRate = rate(c);
    let reason: string;
    let qualifies = false;
    const bad = incomplete(c);
    if (a0Problem !== null) reason = 'not compared: A0 is incomplete';
    else if (bad !== null) reason = `excluded: ${bad}`;
    else if (c.games === 0) reason = 'excluded: no games';
    else if (!(winRate >= a0Rate - MAX_WIN_RATE_DROP - EPS)) reason = `win rate ${f4(winRate)} is ${f2(a0Rate - winRate)} below A0's ${f4(a0Rate)} (more than ${MAX_WIN_RATE_DROP} allowed)`;
    else if (c.medianCoreSeconds === null || Number.isNaN(c.medianCoreSeconds)) reason = 'excluded: no core-seconds were measured';
    else {
      qualifies = true;
      reason = `qualifies: win rate ${f4(winRate)} against A0's ${f4(a0Rate)}, median ${c.medianCoreSeconds} core-seconds`;
      qualifiers.push({ config: c.config, winRate, cost: c.medianCoreSeconds });
    }
    table.push({ arm: candidateLabel(c.config), config: c.config, winRate, medianCoreSeconds: c.medianCoreSeconds, failedGames: c.failedGames, cappedGames: c.cappedGames, qualifies, reason });
  }
  if (a0Problem !== null) return { kind: 'insufficient data', message: INSUFFICIENT_MESSAGE, table };
  if (qualifiers.length === 0) return { kind: 'none', message: NO_CONFIGURATION_MESSAGE, table };
  const best = [...qualifiers].sort((x, y) => x.cost - y.cost || x.config.sims - y.config.sims || x.config.opponentTurns - y.config.opponentTurns)[0]!;
  return { kind: 'chosen', chosen: best.config, winRate: best.winRate, medianCoreSeconds: best.cost, table };
}
