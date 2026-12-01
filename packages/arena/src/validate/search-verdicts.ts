import { median, percentileNearestRank } from '../search/calibration';
import { DEFAULT_RESAMPLES, pairedBootstrap, seedFrom, type PairedStats } from './stats';
import { EPS, type Overall, type Verdict } from './verdicts';

/**
 * The checks SV1-SV5 of SEA-004 and the decision. Pure: they take the per-game outcomes of the search bot (and of the default
 * Heuristic 2, and of `heuristic2-t1` when it exists) on the same games; nothing here plays a game or reads a file. A check is
 * "pass", "fail" or "insufficient data": a verdict on fewer games than the requirement names is never a pass. Every comparison
 * is paired by (scenario, seed, mirror) and its interval is the pooled paired percentile bootstrap of `stats.ts` (it resamples
 * the matched game pairs; `stats.ts` has no resampling over (scenario, seed) clusters, and the cluster bootstrap of the gate
 * is private to its AUC).
 */

/** The thresholds of SEA-004. */
export const SEARCH_THRESHOLDS = {
  /** SV1: attacker vs the default H2 defender, at least 600 games per arm: a gain of at least `minGain` over the default with a paired 95% interval above 0, and (with `heuristic2-t1`) an interval above 0 over it. */
  sv1: { minGames: 600, minGain: 0.05 },
  /** SV2: attacker vs pass, at least 392 games: the lower bound of the paired interval of (search - default) above `minLower`. */
  sv2: { minGames: 392, minLower: -0.02 },
  /** SV3: on every canary scenario, the first 20 games of SV2: at most `maxLoss` wins fewer than the default. */
  sv3: { games: 20, maxLoss: 2 },
  /** SV4: defender vs the default H2 attacker, at least 392 games: the lower bound above `minLower`. */
  sv4: { minGames: 392, minLower: -0.03 },
} as const;

/** What one game gave. A failed game (no record) has `win: false`, `failed: true` and no cost; a capped one `win: false`, `capped: true`. */
export interface SearchGame {
  scenario: string;
  seed: string;
  mirror: boolean;
  win: boolean;
  capped: boolean;
  failed: boolean;
  /** The game's wall time in its worker, in seconds; `null` when it has no record. */
  coreSeconds: number | null;
}

/** The same games of an arm played by the search bot and by the default. */
export interface SearchArmPair {
  cand: SearchGame[];
  def: SearchGame[];
}

export interface SearchEvidence {
  /** The search bot as attacker vs the default H2 defender (SV1). */
  sv1: SearchArmPair;
  /** The games of `heuristic2-t1` as attacker on the same games as SV1; null: it does not exist. */
  t1: SearchGame[] | null;
  /** The search bot as attacker vs pass (SV2, SV3). */
  sv2: SearchArmPair;
  /** The search bot as defender vs the default H2 attacker (SV4). */
  sv4: SearchArmPair;
  /** The canary scenarios among the 14 (SV3). */
  canaries: readonly string[];
  /** Errors swallowed in the games of the search bot (its own `searchStats` and the Heuristic 2 diagnostics), all of SV1-SV4. */
  swallowedErrors: number;
  /** Games of the search bot that hit the step cap. */
  candidateCapped: number;
  /** Games of the default without a record (failed, crashed, watchdog-killed). */
  defaultFailed: number;
  /** Games of the default that hit the step cap. */
  defaultCapped: number;
  /** Games of the search bot without a record. */
  candidateFailed: number;
  comparatorFailed: number;
  comparatorCapped: number;
}

export interface Stats {
  n: number;
  diff: number;
  lo: number;
  hi: number;
}

/** The paired interval of `pairs` ([first, second]: the difference is first - second), named so that each check has its own generator. A stand-in for tests. */
export type StatsFn = (pairs: readonly (readonly [number, number])[], name: string, o: { seed: string; resamples: number }) => Stats;

const defaultStats: StatsFn = (pairs, name, o): Stats => {
  const s: PairedStats = pairedBootstrap(pairs, { seed: seedFrom(o.seed, name), resamples: o.resamples });
  return { n: s.n, diff: s.diff, lo: s.lo, hi: s.hi };
};

const f = (x: number, digits = 4): string => x.toFixed(digits);
const tooFew = (games: number, min: number): string => `${games} games, fewer than the ${min} required`;
const bit = (b: boolean): number => (b ? 1 : 0);
const idOf = (g: SearchGame): string => `${g.scenario}|${g.seed}|${g.mirror ? 'mirror' : 'plain'}`;

type Matched = { cand: SearchGame; def: SearchGame };

/** The matched games of an arm: for each candidate game the default's game of the same (scenario, seed, mirror). */
function match(cand: readonly SearchGame[], def: readonly SearchGame[], name: string): Matched[] {
  const defById = new Map(def.map((g) => [idOf(g), g]));
  if (defById.size !== def.length || new Set(cand.map(idOf)).size !== cand.length) throw new Error(`${name}: a (scenario, seed, mirror) appears twice in an arm`);
  if (cand.length !== def.length) throw new Error(`${name}: the two arms' games differ (${cand.length} against ${def.length}); every game needs its pair`);
  return cand.map((c) => {
    const d = defById.get(idOf(c));
    if (d === undefined) throw new Error(`${name}: unmatched game ${idOf(c)}: the other arm has no game on it`);
    return { cand: c, def: d };
  });
}

interface Options {
  seed: string;
  resamples: number;
  stats: StatsFn;
}

const pairsOf = (m: readonly Matched[]): (readonly [number, number])[] => m.map((x) => [bit(x.cand.win), bit(x.def.win)] as const);

interface Base {
  verdict: Verdict;
  /** One line that says why, with the numbers. */
  reason: string;
}

// ---- SV1

export interface Sv1T1 {
  /** False: `heuristic2-t1` does not exist, so the comparison was not possible. */
  available: boolean;
  /** What the result says about the comparison with tuned Heuristic 2. */
  note: string;
  games: number;
  /** The search bot's win rate minus `heuristic2-t1`'s, with its paired interval; null when there is no such arm. */
  gain: number | null;
  ciLo: number | null;
  ciHi: number | null;
  verdict: Verdict | null;
}

export interface Sv1Result extends Base {
  id: 'SV1';
  games: number;
  /** The search bot's win rate minus the default Heuristic 2 attacker's, with the paired 95% interval. */
  gain: number;
  ciLo: number;
  ciHi: number;
  candRate: number;
  defRate: number;
  t1: Sv1T1;
}

export const T1_NOT_POSSIBLE = 'the comparison with tuned Heuristic 2 was not possible: heuristic2-t1 does not exist at this engine pin';

/**
 * SV1: the attacker seat against the default H2 defender, at least 600 games per arm: the win rate exceeds the default
 * attacker's by at least 0.05 with the paired 95% interval above 0; when `heuristic2-t1` exists it also has to be exceeded with
 * the paired interval above 0 (no minimum gain), otherwise the result says that the comparison was not possible.
 */
function checkSv1(cand: readonly SearchGame[], def: readonly SearchGame[], t1: readonly SearchGame[] | null, o: Options): Sv1Result {
  const t = SEARCH_THRESHOLDS.sv1;
  const s = o.stats(pairsOf(match(cand, def, 'SV1')), 'SV1', o);
  let t1Result: Sv1T1;
  if (t1 === null) t1Result = { available: false, note: T1_NOT_POSSIBLE, games: 0, gain: null, ciLo: null, ciHi: null, verdict: null };
  else {
    const p = o.stats(match(cand, t1, 'SV1 against heuristic2-t1').map((x) => [bit(x.cand.win), bit(x.def.win)] as const), 'SV1-t1', o);
    const verdict: Verdict = p.n < t.minGames ? 'insufficient data' : p.lo > 0 ? 'pass' : 'fail';
    t1Result = {
      available: true,
      note: verdict === 'pass' ? `the search bot exceeds heuristic2-t1: gain ${f(p.diff)}, paired 95% interval [${f(p.lo)}, ${f(p.hi)}] above 0` : `heuristic2-t1: ${p.n < t.minGames ? tooFew(p.n, t.minGames) : `the paired 95% interval [${f(p.lo)}, ${f(p.hi)}] of the gain ${f(p.diff)} over heuristic2-t1 does not lie above 0`}`,
      games: p.n,
      gain: p.diff,
      ciLo: p.lo,
      ciHi: p.hi,
      verdict,
    };
  }
  const candRate = cand.length === 0 ? Number.NaN : cand.filter((g) => g.win).length / cand.length;
  const defRate = def.length === 0 ? Number.NaN : def.filter((g) => g.win).length / def.length;
  const out = { id: 'SV1' as const, games: s.n, gain: s.diff, ciLo: s.lo, ciHi: s.hi, candRate, defRate, t1: t1Result };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  const problems: string[] = [];
  if (s.diff < t.minGain - EPS) problems.push(`gain ${f(s.diff)} is below ${t.minGain}`);
  if (!(s.lo > 0)) problems.push(`the paired 95% interval [${f(s.lo)}, ${f(s.hi)}] does not lie above 0`);
  if (t1Result.verdict === 'fail') problems.push(t1Result.note);
  if (problems.length > 0) return { ...out, verdict: 'fail', reason: problems.join('; ') };
  if (t1Result.verdict === 'insufficient data') return { ...out, verdict: 'insufficient data', reason: t1Result.note };
  return { ...out, verdict: 'pass', reason: `gain ${f(s.diff)}, paired 95% interval [${f(s.lo)}, ${f(s.hi)}] above 0${t1Result.available ? `; ${t1Result.note}` : `; ${T1_NOT_POSSIBLE}`}` };
}

// ---- SV2 and SV4

export interface NonInferiority extends Base {
  games: number;
  /** The search bot's win rate minus the default's. */
  diff: number;
  ciLo: number;
  ciHi: number;
}
export type Sv2Result = NonInferiority & { id: 'SV2' };
export type Sv4Result = NonInferiority & { id: 'SV4' };

function nonInferiority<I extends 'SV2' | 'SV4'>(id: I, arm: SearchArmPair, t: { minGames: number; minLower: number }, o: Options): NonInferiority & { id: I } {
  const s = o.stats(pairsOf(match(arm.cand, arm.def, id)), id, o);
  const out = { id, games: s.n, diff: s.diff, ciLo: s.lo, ciHi: s.hi };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  return s.lo > t.minLower + EPS
    ? { ...out, verdict: 'pass', reason: `difference ${f(s.diff)}, lower bound ${f(s.lo)} above ${t.minLower}` }
    : { ...out, verdict: 'fail', reason: `the lower bound ${f(s.lo)} of the paired 95% interval [${f(s.lo)}, ${f(s.hi)}] (difference ${f(s.diff)}) is not above ${t.minLower}` };
}

// ---- SV3

export interface Sv3Row {
  scenario: string;
  games: number;
  candWins: number;
  defWins: number;
  /** Wins the search bot has fewer than the default (negative: more). */
  loss: number;
  verdict: Verdict;
}

export interface Sv3Result extends Base {
  id: 'SV3';
  rows: Sv3Row[];
  /** The canary scenarios in which the search bot has more than 2 wins fewer than the default. */
  failedScenarios: string[];
}

const seedNumber = (seed: string): number => {
  const m = /-(\d+)$/.exec(seed);
  return m === null ? Number.POSITIVE_INFINITY : Number(m[1]);
};

/**
 * SV3: on every canary scenario among the 14 the search bot's wins in the first 20 games of SV2 (the games are ordered by seed
 * number, plain before mirrored: ten seeds, each plain and mirrored) are at most 2 fewer than the default's on the same games. A
 * canary with fewer than 20 games, or without any, is insufficient data; a failing canary outweighs it and is named. An empty
 * list of canaries is a pass that says so.
 */
function checkSv3(arm: SearchArmPair, canaries: readonly string[]): Sv3Result {
  const t = SEARCH_THRESHOLDS.sv3;
  const matched = match(arm.cand, arm.def, 'SV3');
  const rows: Sv3Row[] = [];
  for (const scenario of canaries) {
    const own = matched
      .filter((m) => m.cand.scenario === scenario)
      .sort((a, b) => seedNumber(a.cand.seed) - seedNumber(b.cand.seed) || bit(a.cand.mirror) - bit(b.cand.mirror))
      .slice(0, t.games);
    const candWins = own.filter((m) => m.cand.win).length;
    const defWins = own.filter((m) => m.def.win).length;
    const loss = defWins - candWins;
    rows.push({ scenario, games: own.length, candWins, defWins, loss, verdict: own.length < t.games ? 'insufficient data' : loss > t.maxLoss ? 'fail' : 'pass' });
  }
  const failed = rows.filter((r) => r.verdict === 'fail');
  const short = rows.filter((r) => r.verdict === 'insufficient data');
  const base = { id: 'SV3' as const, rows, failedScenarios: failed.map((r) => r.scenario) };
  if (failed.length > 0) {
    return { ...base, verdict: 'fail', reason: failed.map((r) => `${r.scenario}: ${r.candWins} wins of ${r.games} against ${r.defWins} of the default (${r.loss} fewer, at most ${t.maxLoss} allowed)`).join('; ') };
  }
  if (short.length > 0) return { ...base, verdict: 'insufficient data', reason: `fewer than ${t.games} games for ${short.map((r) => r.scenario).join(', ')}` };
  if (rows.length === 0) return { ...base, verdict: 'pass', reason: 'no canary scenario among the 14 (the check holds vacuously)' };
  return { ...base, verdict: 'pass', reason: `${rows.length} canary scenarios, none with more than ${t.maxLoss} wins fewer than the default in its first ${t.games} games` };
}

// ---- SV5

export interface Sv5Result extends Base {
  id: 'SV5';
  /** Games of SV1-SV4 without a record (failed, crashed or timed out), of every arm. */
  failedGames: number;
  swallowedErrors: number;
  cappedGames: number;
}

function checkSv5(e: SearchEvidence): Sv5Result {
  const failedGames = e.candidateFailed + e.defaultFailed + e.comparatorFailed;
  const problems: string[] = [];
  if (failedGames > 0) problems.push(`${failedGames} failed, crashed or timed-out game(s)`);
  if (e.swallowedErrors > 0) problems.push(`${e.swallowedErrors} swallowed error(s)`);
  if (e.candidateCapped > 0) problems.push(`${e.candidateCapped} capped game(s) of the search bot`);
  const base = { id: 'SV5' as const, failedGames, swallowedErrors: e.swallowedErrors, cappedGames: e.candidateCapped };
  return problems.length > 0 ? { ...base, verdict: 'fail', reason: problems.join('; ') } : { ...base, verdict: 'pass', reason: 'no failed, crashed or timed-out game, no swallowed error, no capped game of the search bot' };
}

// ---- the candidate

/** Whether every game of every arm ended with a record and no cap of a comparator arm; acceptance needs it. */
export interface SearchCompleteness {
  complete: boolean;
  candidateFailed: number;
  defaultFailed: number;
  defaultCapped: number;
  comparatorFailed: number;
  comparatorCapped: number;
  reason: string;
}

export const INSUFFICIENT_MESSAGE = 'insufficient data (rerun the same --out)';

export interface SearchVerdict {
  sv1: Sv1Result;
  sv2: Sv2Result;
  sv3: Sv3Result;
  sv4: Sv4Result;
  sv5: Sv5Result;
  completeness: SearchCompleteness;
  verdict: Overall;
  accepted: boolean;
  /** `accepted`, `rejected` or `insufficient data (rerun the same --out)`. */
  message: string;
}

export interface SearchEvaluateOptions {
  /** Text the bootstrap seeds are derived from (with the check's name). */
  seed: string;
  resamples?: number;
  /** Test hook: replaces the bootstrap. */
  stats?: StatsFn;
}

/**
 * All five checks of the search bot from per-game outcomes. Failed and capped games are in the arms as non-wins, so they stay in
 * the denominators. Precedence of the verdict (as FIX-008): (1) a capped game of the search bot is "rejected" (it fails SV5);
 * (2) otherwise any failed, crashed or timed-out game of any arm, or any capped game of a comparator arm (the default,
 * `heuristic2-t1`), is "insufficient data (rerun the same --out)" whatever the checks say (SV5 fails too: it is never accepted);
 * (3) otherwise the checks decide: any failed check rejects (a swallowed error of the search bot fails SV5), all five passing
 * accepts, fewer games than the requirement names is insufficient data.
 */
export function evaluateSearchCandidate(e: SearchEvidence, opts: SearchEvaluateOptions): SearchVerdict {
  const o: Options = { seed: opts.seed, resamples: opts.resamples ?? DEFAULT_RESAMPLES, stats: opts.stats ?? defaultStats };
  const sv1 = checkSv1(e.sv1.cand, e.sv1.def, e.t1, o);
  const sv2 = nonInferiority('SV2', e.sv2, SEARCH_THRESHOLDS.sv2, o);
  const sv3 = checkSv3(e.sv2, e.canaries);
  const sv4 = nonInferiority('SV4', e.sv4, SEARCH_THRESHOLDS.sv4, o);
  const sv5 = checkSv5(e);
  const incomplete = e.candidateFailed + e.defaultFailed + e.defaultCapped + e.comparatorFailed + e.comparatorCapped;
  const completeness: SearchCompleteness = {
    complete: incomplete === 0,
    candidateFailed: e.candidateFailed,
    defaultFailed: e.defaultFailed,
    defaultCapped: e.defaultCapped,
    comparatorFailed: e.comparatorFailed,
    comparatorCapped: e.comparatorCapped,
    reason:
      incomplete === 0
        ? 'every game of every arm ended with a record, and no game of a comparator arm hit the step cap'
        : `${INSUFFICIENT_MESSAGE}: ${e.candidateFailed} failed game(s) of the search bot, ${e.defaultFailed} failed and ${e.defaultCapped} capped game(s) of the default, ${e.comparatorFailed} failed and ${e.comparatorCapped} capped game(s) of heuristic2-t1; a failed or capped game of a comparator is a non-win on the baseline side and would favour acceptance`,
  };
  const verdicts = [sv1, sv2, sv3, sv4, sv5].map((c) => c.verdict);
  const checked: Overall = verdicts.includes('fail') ? 'rejected' : verdicts.every((v) => v === 'pass') ? 'accepted' : 'insufficient data';
  const verdict: Overall = e.candidateCapped > 0 ? 'rejected' : !completeness.complete ? 'insufficient data' : checked;
  return { sv1, sv2, sv3, sv4, sv5, completeness, verdict, accepted: verdict === 'accepted', message: verdict === 'insufficient data' ? INSUFFICIENT_MESSAGE : verdict };
}

// ---- the decision

export type SearchOutcome = 'accepted' | 'no accepted improvement' | 'insufficient data';

export interface SearchDecision {
  outcome: SearchOutcome;
  accepted: boolean;
  /** One line: what the validation concluded. */
  summary: string;
}

/** The configuration that was validated, for the line that accepts it. */
export interface SearchCandidateName {
  spec: string;
  paramsHash: string;
  budget: number;
}

/** The result: accepted (naming the configuration and its parameter hash), "no accepted improvement", or "insufficient data (rerun the same --out)". */
export function decideSearch(v: SearchVerdict, c: SearchCandidateName): SearchDecision {
  if (v.verdict === 'accepted') return { outcome: 'accepted', accepted: true, summary: `accepted: mcts2 at ${c.budget} simulations, configuration ${c.spec}, parameter hash ${c.paramsHash}` };
  if (v.verdict === 'insufficient data') return { outcome: 'insufficient data', accepted: false, summary: INSUFFICIENT_MESSAGE };
  return { outcome: 'no accepted improvement', accepted: false, summary: 'no accepted improvement' };
}

// ---- the cost table

export interface ArmRow {
  games: number;
  wins: number;
  /** `wins / games`: a failed or capped game is a non-win that stays in the denominator; NaN for no games. */
  winRate: number;
  failed: number;
  capped: number;
  /** Games with a cost (a record). */
  withCost: number;
  /** Median and p90 core-seconds per game, nearest-rank over the games with a record (NaN for none). */
  median: number;
  p90: number;
  totalCoreSeconds: number;
}

/** The win rate and the core-seconds per game of one bot in one arm (the games the plan has, with or without a record). */
export function armRow(games: readonly SearchGame[]): ArmRow {
  const costs = games.filter((g) => g.coreSeconds !== null && !g.failed).map((g) => g.coreSeconds!);
  const wins = games.filter((g) => g.win).length;
  return {
    games: games.length,
    wins,
    winRate: games.length === 0 ? Number.NaN : wins / games.length,
    failed: games.filter((g) => g.failed).length,
    capped: games.filter((g) => g.capped).length,
    withCost: costs.length,
    median: median(costs),
    p90: percentileNearestRank(costs, 0.9),
    totalCoreSeconds: costs.reduce((a, b) => a + b, 0),
  };
}
