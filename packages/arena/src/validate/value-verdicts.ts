import { DEFAULT_RESAMPLES, pairedClusterBootstrap, seedFrom, type ClusterStats } from './stats';
import { INSUFFICIENT_MESSAGE, armRow, type ArmRow, type SearchGame } from './search-verdicts';
import { EPS, type Overall } from './verdicts';

/**
 * The checks VC1-VC6 of VEX-005, the verdict with its precedence and the delivery eligibility of VEX-006. Pure: they take the
 * per-game outcomes of the candidate (`mcts2` with the learned value), of A0 (R3's `mcts2`) and of the default Heuristic 2 on the
 * same games; nothing here plays a game or reads a file. Every comparison is paired by (scenario, seed, mirror) and its interval is
 * the paired CLUSTER bootstrap of `stats.ts` (a cluster is one (scenario, seed): the plain and the mirrored game together).
 */

/** The thresholds of VEX-005 and the gain of VEX-006. */
export const VALUE_THRESHOLDS = {
  /** VC1: attacker vs the default H2 defender: the lower bound of (candidate - A0) is above `minLower`. */
  vc1: { minLower: -0.03 },
  /** VC2: the candidate's median core-seconds per game is at most `maxRatio` of A0's. */
  vc2: { maxRatio: 0.5 },
  /** VC3: attacker vs `pass`: the lower bound of (candidate - default H2 attacker) is above `minLower`. */
  vc3: { minLower: -0.02 },
  /** VC4: on every canary, the first `games` games of VC3: at most `maxLoss` wins fewer than the default H2 attacker. */
  vc4: { games: 20, maxLoss: 2 },
  /** VC5: defender vs the default H2 attacker: the lower bound of (candidate - default H2 defender) is above `minLower`. */
  vc5: { minLower: -0.03 },
  /** VEX-006: delivery needs a gain over the default H2 attacker of at least `minGain` with the lower bound above 0. */
  gain: { minGain: 0.05 },
} as const;

type Pair = readonly [number, number];

/** The paired cluster interval of the clusters `[first, second]` (the difference is first - second), named so that each check has its own generator. A stand-in for tests. */
export type ClusterStatsFn = (clusters: readonly (readonly Pair[])[], name: string, o: { seed: string; resamples: number }) => ClusterStats;

const defaultStats: ClusterStatsFn = (clusters, name, o) => pairedClusterBootstrap(clusters, { seed: seedFrom(o.seed, name), resamples: o.resamples });

/** The games of the SV1-type arm: the attacker seat against the default H2 defender. */
export interface ValueSv1Games {
  candidate: SearchGame[];
  a0: SearchGame[];
  h2: SearchGame[];
}
/** The same games played by the candidate and by the default Heuristic 2 (of the same seat). */
export interface ValueArmPair {
  candidate: SearchGame[];
  h2: SearchGame[];
}

/**
 * What the acceptance run gives, per game (a failed game is `win: false, failed: true`; a capped game `win: false, capped: true`;
 * the core-seconds are `record.ms / 1000`). The games of an arm are keyed by (scenario, seed, mirror) and match across arms.
 */
export interface ValueEvidence {
  /** Attacker vs the default H2 defender (VC1, VC2, the gain over plain H2): candidate, A0 and the default H2 attacker. */
  sv1: ValueSv1Games;
  /** Attacker vs `pass` (VC3, VC4): candidate and the default H2 attacker. */
  pass: ValueArmPair;
  /** The arm as defender vs the default H2 attacker (VC5): candidate and the default H2 defender. */
  defender: ValueArmPair;
  /** The canary scenarios among the 14 (VC4). */
  canaries: readonly string[];
  /** Errors swallowed in the games of the candidate and of A0 (their `searchStats`), over all games. */
  swallowedErrors: number;
}

// ---- helpers

const f = (x: number, digits = 4): string => x.toFixed(digits);
/** Two decimals without a negative zero. */
const f2 = (x: number): string => {
  const v = Number(x.toFixed(2));
  return (v === 0 ? 0 : v).toFixed(2);
};
export const bit = (b: boolean): number => (b ? 1 : 0);
export const idOf = (g: SearchGame): string => `${g.scenario}|${g.seed}|${g.mirror ? 'mirror' : 'plain'}`;
export const seedNumber = (seed: string): number => {
  const m = /-(\d+)$/.exec(seed);
  return m === null ? Number.POSITIVE_INFINITY : Number(m[1]);
};

export type Matched = { first: SearchGame; second: SearchGame };

/** The matched games of two arms: for each game of the first the game of the second with the same (scenario, seed, mirror). */
export function match(first: readonly SearchGame[], second: readonly SearchGame[], name: string): Matched[] {
  const byId = new Map(second.map((g) => [idOf(g), g]));
  if (byId.size !== second.length || new Set(first.map(idOf)).size !== first.length) throw new Error(`${name}: a (scenario, seed, mirror) appears twice in an arm`);
  if (first.length !== second.length) throw new Error(`${name}: the two arms' games differ (${first.length} against ${second.length}); every game needs its pair`);
  return first.map((a) => {
    const b = byId.get(idOf(a));
    if (b === undefined) throw new Error(`${name}: unmatched game ${idOf(a)}: the other arm has no game on it`);
    return { first: a, second: b };
  });
}

/** The `[first, second]` results of the matched games grouped by cluster (scenario, seed): both mirrors of a seed are one cluster. */
export function clustersOf(matched: readonly Matched[]): Pair[][] {
  const by = new Map<string, Pair[]>();
  for (const m of matched) {
    const key = `${m.first.scenario}\u0000${m.first.seed}`;
    const list = by.get(key);
    const pair: Pair = [bit(m.first.win), bit(m.second.win)];
    if (list) list.push(pair);
    else by.set(key, [pair]);
  }
  return [...by.values()];
}

interface Base {
  verdict: 'pass' | 'fail';
  /** One line that says why, with the numbers. */
  reason: string;
}

// ---- VC1, VC3, VC5: lower bound of a paired cluster interval

export interface IntervalCheck extends Base {
  /** Games over all clusters (each arm plays them all). */
  games: number;
  clusters: number;
  /** The first arm's pooled win rate minus the second's. */
  diff: number;
  ciLo: number;
  ciHi: number;
}
export type Vc1Result = IntervalCheck & { id: 'VC1' };
export type Vc3Result = IntervalCheck & { id: 'VC3' };
export type Vc5Result = IntervalCheck & { id: 'VC5' };

function lowerBound<I extends 'VC1' | 'VC3' | 'VC5'>(id: I, s: ClusterStats, minLower: number, what: string): IntervalCheck & { id: I } {
  const out = { id, games: s.n, clusters: s.clusters, diff: s.diff, ciLo: s.lo, ciHi: s.hi };
  const pass = s.lo > minLower + EPS;
  return {
    ...out,
    verdict: pass ? 'pass' : 'fail',
    reason: pass
      ? `${what}: difference ${f(s.diff)}, lower bound ${f(s.lo)} above ${minLower}`
      : `${what}: the lower bound ${f(s.lo)} of the paired cluster 95% interval [${f(s.lo)}, ${f(s.hi)}] (difference ${f(s.diff)}) is not above ${minLower}`,
  };
}

/** VC1 (strength): the lower bound of (candidate - A0) over the SV1 games, paired cluster interval, is above -0.03 (exactly -0.03 fails). */
export const checkVC1 = (s: ClusterStats): Vc1Result => lowerBound('VC1', s, VALUE_THRESHOLDS.vc1.minLower, 'candidate - A0, attacker vs the default H2 defender');
/** VC3 (`pass`): the lower bound of (candidate - default H2 attacker) over the pass games is above -0.02. */
export const checkVC3 = (s: ClusterStats): Vc3Result => lowerBound('VC3', s, VALUE_THRESHOLDS.vc3.minLower, 'candidate - default H2 attacker, attacker vs pass');
/** VC5 (defender): the lower bound of (candidate - default H2 defender) over the defender games is above -0.03. */
export const checkVC5 = (s: ClusterStats): Vc5Result => lowerBound('VC5', s, VALUE_THRESHOLDS.vc5.minLower, 'candidate - default H2 defender, defender vs the default H2 attacker');

// ---- VC2

export interface Vc2Result extends Base {
  id: 'VC2';
  /** The candidate's pooled median core-seconds per game over its SV1 games (NaN: none). */
  candMedian: number;
  a0Median: number;
  /** `candMedian / a0Median`. */
  ratio: number;
}

/** VC2 (cost): the candidate's median core-seconds per game is at most half of A0's (exactly half passes); an unknown median fails. */
export function checkVC2(candMedian: number, a0Median: number): Vc2Result {
  const max = VALUE_THRESHOLDS.vc2.maxRatio;
  const ratio = a0Median === 0 ? (candMedian === 0 ? 0 : Number.POSITIVE_INFINITY) : candMedian / a0Median;
  const out = { id: 'VC2' as const, candMedian, a0Median, ratio };
  if (Number.isNaN(candMedian) || Number.isNaN(a0Median)) return { ...out, ratio: Number.NaN, verdict: 'fail', reason: `a median of core-seconds per game is unknown (candidate ${f(candMedian)}, A0 ${f(a0Median)}): no game of an arm has a cost` };
  return candMedian <= max * a0Median + EPS
    ? { ...out, verdict: 'pass', reason: `median core-seconds ${f(candMedian)} against A0's ${f(a0Median)}: ${f(ratio)} of A0's, at most ${max}` }
    : { ...out, verdict: 'fail', reason: `median core-seconds ${f(candMedian)} against A0's ${f(a0Median)}: ${f(ratio)} of A0's, more than ${max}` };
}

// ---- VC4

export interface Vc4Row {
  scenario: string;
  games: number;
  candWins: number;
  defWins: number;
  /** Wins the candidate has fewer than the default H2 attacker (negative: more). */
  loss: number;
  verdict: 'pass' | 'fail';
}
export interface Vc4Result extends Base {
  id: 'VC4';
  rows: Vc4Row[];
  /** The canary scenarios that fail (too many wins fewer, or fewer than 20 games). */
  failedScenarios: string[];
}

/**
 * VC4 (canaries): on every canary scenario the candidate's wins in the first 20 games of the pass games (ordered by seed number,
 * plain before mirrored: as R3's SV3 takes them from SV2) are at most 2 fewer than the default H2 attacker's on the same games
 * (2 fewer passes, 3 fewer fails). A canary with fewer than 20 games fails (a verdict never passes on less than it names). An
 * empty list of canaries is a pass that says so.
 */
export function checkVC4(candidate: readonly SearchGame[], h2: readonly SearchGame[], canaries: readonly string[]): Vc4Result {
  const t = VALUE_THRESHOLDS.vc4;
  const matched = match(candidate, h2, 'VC4');
  const rows: Vc4Row[] = [];
  for (const scenario of canaries) {
    const own = matched
      .filter((m) => m.first.scenario === scenario)
      .sort((a, b) => seedNumber(a.first.seed) - seedNumber(b.first.seed) || bit(a.first.mirror) - bit(b.first.mirror))
      .slice(0, t.games);
    const candWins = own.filter((m) => m.first.win).length;
    const defWins = own.filter((m) => m.second.win).length;
    const loss = defWins - candWins;
    rows.push({ scenario, games: own.length, candWins, defWins, loss, verdict: own.length < t.games || loss > t.maxLoss ? 'fail' : 'pass' });
  }
  const failed = rows.filter((r) => r.verdict === 'fail');
  const base = { id: 'VC4' as const, rows, failedScenarios: failed.map((r) => r.scenario) };
  if (failed.length > 0) {
    return {
      ...base,
      verdict: 'fail',
      reason: failed
        .map((r) => (r.games < t.games ? `${r.scenario}: ${r.games} games, fewer than ${t.games}` : `${r.scenario}: ${r.candWins} wins of ${r.games} against ${r.defWins} of the default (${r.loss} fewer, at most ${t.maxLoss} allowed)`))
        .join('; '),
    };
  }
  if (rows.length === 0) return { ...base, verdict: 'pass', reason: 'no canary scenario among the 14 (the check holds vacuously)' };
  return { ...base, verdict: 'pass', reason: `${rows.length} canary scenarios, none with more than ${t.maxLoss} wins fewer than the default in its first ${t.games} games` };
}

// ---- VC6

export interface Vc6Result extends Base {
  id: 'VC6';
  /** Games without a record (failed, crashed or timed out) of every arm. */
  failedGames: number;
  /** Games that hit the step cap, of every arm (a capped game of a comparator is treated as a failed one; of the candidate it rejects). */
  cappedGames: number;
  swallowedErrors: number;
}

const allGames = (e: ValueEvidence): SearchGame[] => [...e.sv1.candidate, ...e.sv1.a0, ...e.sv1.h2, ...e.pass.candidate, ...e.pass.h2, ...e.defender.candidate, ...e.defender.h2];
const candidateGames = (e: ValueEvidence): SearchGame[] => [...e.sv1.candidate, ...e.pass.candidate, ...e.defender.candidate];
const comparatorGames = (e: ValueEvidence): SearchGame[] => [...e.sv1.a0, ...e.sv1.h2, ...e.pass.h2, ...e.defender.h2];

/** VC6 (integrity): zero failed, crashed or timed-out games, no capped game and zero swallowed errors over all games of all arms. */
export function checkVC6(e: ValueEvidence): Vc6Result {
  const all = allGames(e);
  const failedGames = all.filter((g) => g.failed).length;
  const cappedGames = all.filter((g) => g.capped).length;
  const problems: string[] = [];
  if (failedGames > 0) problems.push(`${failedGames} failed, crashed or timed-out game(s)`);
  if (cappedGames > 0) problems.push(`${cappedGames} capped game(s)`);
  if (e.swallowedErrors > 0) problems.push(`${e.swallowedErrors} swallowed error(s)`);
  const base = { id: 'VC6' as const, failedGames, cappedGames, swallowedErrors: e.swallowedErrors };
  return problems.length > 0
    ? { ...base, verdict: 'fail', reason: problems.join('; ') }
    : { ...base, verdict: 'pass', reason: `${all.length} games over all arms: no failed, crashed, timed-out or capped game, no swallowed error` };
}

// ---- the decision

export interface ValueCompleteness {
  complete: boolean;
  /** Games without a record in any arm. */
  failedGames: number;
  candidateFailed: number;
  candidateCapped: number;
  /** Capped games of A0 and of the default H2 (a comparator's capped game is treated as a failed one). */
  comparatorCapped: number;
  reason: string;
}

export interface GainOverH2 {
  games: number;
  clusters: number;
  /** The candidate's win rate minus the default H2 attacker's over the SV1 games. */
  gain: number;
  ciLo: number;
  ciHi: number;
  candRate: number;
  h2Rate: number;
}

export interface ValueDecision {
  vc1: Vc1Result;
  vc2: Vc2Result;
  vc3: Vc3Result;
  vc4: Vc4Result;
  vc5: Vc5Result;
  vc6: Vc6Result;
  completeness: ValueCompleteness;
  verdict: Overall;
  accepted: boolean;
  /** `accepted`, `rejected` or `insufficient data (rerun the same --out)`. */
  message: string;
  /** `accepted`, `no accepted improvement` or `insufficient data (rerun the same --out)`: the line of the report; the full spec of the accepted configuration is added by the caller. */
  summary: string;
  /** Always computed: the candidate's win-rate gain over the default H2 attacker in the SV1 games (VEX-005, VEX-006). */
  gainOverH2: GainOverH2;
  /** VEX-006: accepted, gain at least 0.05 and the interval's lower bound above 0. */
  deliveryEligible: boolean;
  /** Why the candidate is or is not eligible for delivery. */
  deliveryNote: string;
  /** Win rate, median and p90 core-seconds per game of every arm, keyed `<arm>.<bot>`. */
  arms: Record<string, ArmRow>;
}

export interface ValueDecideOptions {
  /** Text the bootstrap seeds are derived from (with the check's name). */
  seed?: string;
  /** Default 2000. */
  resamples?: number;
  /** Test hook: replaces the bootstrap. */
  stats?: ClusterStatsFn;
}

export const DEFAULT_VALUE_SEED = 'r4acc|value';

/**
 * All six checks from per-game outcomes. Failed and capped games are in the arms as non-wins, so they stay in the denominators.
 * Precedence of the verdict: (1) a capped game of the candidate is "rejected"; (2) otherwise any failed, crashed or timed-out game
 * of any arm, or a capped game of a comparator arm (A0, the default H2), is "insufficient data (rerun the same --out)" whatever the
 * checks say (VC6 fails too: it is never accepted); (3) otherwise a swallowed error is "rejected"; (4) otherwise any failed check
 * is "rejected" and all six passing is "accepted". The gain over the default H2 attacker and the delivery eligibility (VEX-006)
 * are computed whatever the verdict.
 */
export function decideValue(e: ValueEvidence, opts: ValueDecideOptions = {}): ValueDecision {
  const o = { seed: opts.seed ?? DEFAULT_VALUE_SEED, resamples: opts.resamples ?? DEFAULT_RESAMPLES };
  const stats = opts.stats ?? defaultStats;
  const vc1 = checkVC1(stats(clustersOf(match(e.sv1.candidate, e.sv1.a0, 'VC1')), 'VC1', o));
  const vc2 = checkVC2(armRow(e.sv1.candidate).median, armRow(e.sv1.a0).median);
  const vc3 = checkVC3(stats(clustersOf(match(e.pass.candidate, e.pass.h2, 'VC3')), 'VC3', o));
  const vc4 = checkVC4(e.pass.candidate, e.pass.h2, e.canaries);
  const vc5 = checkVC5(stats(clustersOf(match(e.defender.candidate, e.defender.h2, 'VC5')), 'VC5', o));
  const vc6 = checkVC6(e);
  const g = stats(clustersOf(match(e.sv1.candidate, e.sv1.h2, 'gain over H2')), 'gain', o);
  const gainOverH2: GainOverH2 = { games: g.n, clusters: g.clusters, gain: g.diff, ciLo: g.lo, ciHi: g.hi, candRate: g.aRate, h2Rate: g.bRate };

  const candidateFailed = candidateGames(e).filter((x) => x.failed).length;
  const candidateCapped = candidateGames(e).filter((x) => x.capped).length;
  const comparatorCapped = comparatorGames(e).filter((x) => x.capped).length;
  const incomplete = vc6.failedGames + comparatorCapped;
  const completeness: ValueCompleteness = {
    complete: incomplete === 0,
    failedGames: vc6.failedGames,
    candidateFailed,
    candidateCapped,
    comparatorCapped,
    reason:
      incomplete === 0
        ? 'every game of every arm ended with a record, and no game of a comparator arm hit the step cap'
        : `${INSUFFICIENT_MESSAGE}: ${vc6.failedGames} failed, crashed or timed-out game(s) over all arms (${candidateFailed} of the candidate), ${comparatorCapped} capped game(s) of a comparator arm; a failed or capped game of a comparator is a non-win on the baseline side and would favour acceptance`,
  };

  const checks = [vc1, vc2, vc3, vc4, vc5, vc6];
  const checked: Overall = checks.some((c) => c.verdict === 'fail') ? 'rejected' : 'accepted';
  const verdict: Overall = candidateCapped > 0 ? 'rejected' : !completeness.complete ? 'insufficient data' : e.swallowedErrors > 0 ? 'rejected' : checked;

  const accepted = verdict === 'accepted';
  const gainText = `gain ${f2(gainOverH2.gain)} [${f2(gainOverH2.ciLo)}, ${f2(gainOverH2.ciHi)}]`;
  const better = gainOverH2.gain >= VALUE_THRESHOLDS.gain.minGain - EPS && gainOverH2.ciLo > 0;
  const deliveryEligible = accepted && better;
  const deliveryNote = !accepted ? 'not accepted' : better ? `accepted and better than plain Heuristic 2: ${gainText}` : `accepted but not better than plain Heuristic 2: ${gainText}`;

  const arms: Record<string, ArmRow> = {
    'sv1.candidate': armRow(e.sv1.candidate),
    'sv1.a0': armRow(e.sv1.a0),
    'sv1.h2': armRow(e.sv1.h2),
    'pass.candidate': armRow(e.pass.candidate),
    'pass.h2': armRow(e.pass.h2),
    'defender.candidate': armRow(e.defender.candidate),
    'defender.h2': armRow(e.defender.h2),
  };
  return {
    vc1,
    vc2,
    vc3,
    vc4,
    vc5,
    vc6,
    completeness,
    verdict,
    accepted,
    message: verdict === 'insufficient data' ? INSUFFICIENT_MESSAGE : verdict,
    summary: verdict === 'accepted' ? 'accepted' : verdict === 'insufficient data' ? INSUFFICIENT_MESSAGE : 'no accepted improvement',
    gainOverH2,
    deliveryEligible,
    deliveryNote,
    arms,
  };
}
