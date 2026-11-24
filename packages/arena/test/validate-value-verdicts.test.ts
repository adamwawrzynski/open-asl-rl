import { describe, expect, it } from 'vitest';
import { SEARCH_SCENARIOS, searchCanaries } from '../src/validate/search-plan';
import type { SearchGame } from '../src/validate/search-verdicts';
import { mulberry32, pairedBootstrap, pairedClusterBootstrap, seedFrom, type ClusterStats } from '../src/validate/stats';
import {
  VALUE_THRESHOLDS,
  checkVC1,
  checkVC2,
  checkVC3,
  checkVC4,
  checkVC5,
  checkVC6,
  decideValue,
  type ClusterStatsFn,
  type ValueEvidence,
} from '../src/validate/value-verdicts';

type Pair = readonly [number, number];

describe('[VEX-005] the paired cluster bootstrap of a win-rate difference', () => {
  /** 30 clusters of two games (plain and mirrored); the first arm wins more often than the second. */
  const clusters = (): Pair[][] =>
    Array.from({ length: 30 }, (_, k): Pair[] => [
      [k % 3 === 0 ? 0 : 1, k % 2],
      [k % 4 === 0 ? 0 : 1, (k + 1) % 2],
    ]);

  it('[VEX-005] the point estimate is the difference of the pooled win rates over all games', () => {
    const s = pairedClusterBootstrap(clusters(), { seed: 1, resamples: 50 });
    const all = clusters().flat();
    expect(s.n).toBe(60);
    expect(s.clusters).toBe(30);
    expect(s.aRate).toBeCloseTo(all.reduce((t, [a]) => t + a, 0) / 60, 12);
    expect(s.bRate).toBeCloseTo(all.reduce((t, [, b]) => t + b, 0) / 60, 12);
    expect(s.diff).toBeCloseTo(s.aRate - s.bRate, 12);
    expect(s.lo).toBeLessThanOrEqual(s.diff + 0.2);
    expect(s.lo).toBeLessThanOrEqual(s.hi);
  });

  it('[VEX-005] the same clusters and seed give the same interval; another seed gives another one', () => {
    const a = pairedClusterBootstrap(clusters(), { seed: seedFrom('r4acc', 'VC1'), resamples: 200 });
    const b = pairedClusterBootstrap(clusters(), { seed: seedFrom('r4acc', 'VC1'), resamples: 200 });
    const c = pairedClusterBootstrap(clusters(), { seed: seedFrom('r4acc', 'VC3'), resamples: 200 });
    expect(b).toEqual(a);
    expect([c.lo, c.hi]).not.toEqual([a.lo, a.hi]);
  });

  it('[VEX-005] it resamples clusters: the two games of a cluster (plain and mirrored) always move together', () => {
    // Every cluster holds one game twice. Resampling clusters draws the same numbers as resampling single games of one-game
    // clusters, so the intervals are identical; resampling the 2K games one by one would give a narrower interval.
    const pairs: Pair[] = Array.from({ length: 20 }, (_, k): Pair => [k % 3 === 0 ? 0 : 1, k % 2]);
    const doubled = pairs.map((p) => [p, p]);
    const single = pairs.map((p) => [p]);
    const opts = { seed: 7, resamples: 400 };
    const viaDoubled = pairedClusterBootstrap(doubled, opts);
    const viaSingle = pairedClusterBootstrap(single, opts);
    expect([viaDoubled.lo, viaDoubled.hi]).toEqual([viaSingle.lo, viaSingle.hi]);
    const perGame = pairedBootstrap(doubled.flat(), opts);
    expect(viaDoubled.hi - viaDoubled.lo).toBeGreaterThan(1.1 * (perGame.hi - perGame.lo));
  });

  it('[VEX-005] both arms are resampled with the same cluster draw: identical arms give a difference of exactly 0 in every resample', () => {
    const same: Pair[][] = clusters().map((c) => c.map(([a]) => [a, a] as const));
    const s = pairedClusterBootstrap(same, { seed: 3, resamples: 200 });
    expect(s.diff).toBe(0);
    expect(s.lo).toBe(0);
    expect(s.hi).toBe(0);
  });

  it('[VEX-005] a cluster-size-weighted statistic: unequal clusters are pooled over their games', () => {
    // one cluster of 3 games the first arm wins, one cluster of 1 game it loses: pooled point estimate 3/4
    const s = pairedClusterBootstrap([[[1, 0], [1, 0], [1, 0]], [[0, 0]]], { seed: 1, resamples: 20 });
    expect(s.diff).toBeCloseTo(0.75, 12);
  });

  it('[VEX-005] it refuses no clusters, an empty cluster and a bad number of resamples', () => {
    expect(() => pairedClusterBootstrap([], { seed: 1 })).toThrow(/no clusters/);
    expect(() => pairedClusterBootstrap([[[1, 0]], []], { seed: 1 })).toThrow(/empty cluster/);
    expect(() => pairedClusterBootstrap([[[1, 0]]], { seed: 1, resamples: 0 })).toThrow(/resamples/);
  });
});

// ---- fixtures

/** Games of an arm: `scenarios` x `seeds` x plain/mirrored; `win(scenario, seedIndex, mirror)` decides each one. */
function games(
  seeds: number,
  win: (scenario: string, k: number, mirror: boolean) => boolean,
  cost: (scenario: string, k: number, mirror: boolean) => number | null = () => 1,
  scenarios: readonly string[] = SEARCH_SCENARIOS,
): SearchGame[] {
  const out: SearchGame[] = [];
  for (const scenario of scenarios) {
    for (let k = 0; k < seeds; k++) {
      for (const mirror of [false, true]) out.push({ scenario, seed: `r4acc-${k}`, mirror, win: win(scenario, k, mirror), capped: false, failed: false, coreSeconds: cost(scenario, k, mirror) });
    }
  }
  return out;
}

const CANARIES = searchCanaries();
const half = (_: string, k: number): boolean => k % 2 === 0;

interface Costs {
  candidate: number;
  a0: number;
  h2: number;
}
/** An evidence in which every arm wins half of its games in the same ones, nothing failed or capped; core-seconds per arm as given. */
function evidence(over: Partial<ValueEvidence> = {}, costs: Costs = { candidate: 4, a0: 10, h2: 1 }): ValueEvidence {
  const sv1 = (): { candidate: SearchGame[]; a0: SearchGame[]; h2: SearchGame[] } => ({
    candidate: games(3, half, () => costs.candidate),
    a0: games(3, half, () => costs.a0),
    h2: games(3, half, () => costs.h2),
  });
  return {
    sv1: sv1(),
    pass: { candidate: games(11, half, () => costs.candidate), h2: games(11, half, () => costs.h2) },
    defender: { candidate: games(3, half, () => costs.candidate), h2: games(3, half, () => costs.h2) },
    canaries: CANARIES,
    swallowedErrors: 0,
    ...over,
  };
}

const stat = (diff: number, lo: number, hi = lo + 0.1, n = 10, clusters = 5): ClusterStats => ({ n, clusters, aRate: 0.5 + diff, bRate: 0.5, diff, lo, hi, resamples: 1, level: 0.95 });
/** A stand-in for the bootstrap: the numbers of each check by name (the games and clusters are those of the data). */
function stub(table: Record<string, { diff: number; lo: number; hi?: number }>): ClusterStatsFn {
  return (clusters, name) => {
    const row = table[name] ?? { diff: 0.5, lo: 0.4 };
    return stat(row.diff, row.lo, row.hi, clusters.flat().length, clusters.length);
  };
}
const GOOD = { VC1: { diff: -0.005, lo: -0.01 }, VC3: { diff: 0, lo: -0.01 }, VC5: { diff: 0, lo: -0.02 }, gain: { diff: 0.07, lo: 0.02, hi: 0.12 } };
const judge = (e: ValueEvidence, table: Record<string, { diff: number; lo: number; hi?: number }> = GOOD) => decideValue(e, { seed: 'r4acc|mcts2v', stats: stub(table) });

describe('[VEX-005] thresholds', () => {
  it('[VEX-005] are the ones of the requirement', () => {
    expect(VALUE_THRESHOLDS.vc1.minLower).toBe(-0.03);
    expect(VALUE_THRESHOLDS.vc2.maxRatio).toBe(0.5);
    expect(VALUE_THRESHOLDS.vc3.minLower).toBe(-0.02);
    expect(VALUE_THRESHOLDS.vc4).toEqual({ games: 20, maxLoss: 2 });
    expect(VALUE_THRESHOLDS.vc5.minLower).toBe(-0.03);
    expect(VALUE_THRESHOLDS.gain.minGain).toBe(0.05);
  });
});

describe('[VEX-005] the boundaries of VC1, VC2, VC3 and VC5 (prepared intervals, no bootstrap luck)', () => {
  it('[VEX-005] VC1: a lower bound of exactly -0.03 fails, just above passes', () => {
    expect(checkVC1(stat(-0.01, -0.03)).verdict).toBe('fail');
    expect(checkVC1(stat(-0.01, -0.0299)).verdict).toBe('pass');
    expect(checkVC1(stat(-0.01, -0.1)).verdict).toBe('fail');
    expect(checkVC1(stat(0.02, 0.0)).verdict).toBe('pass');
  });

  it('[VEX-005] VC1 carries the point estimate, the interval, the games and the clusters', () => {
    const r = checkVC1(stat(-0.01, -0.02, 0.01, 616, 308));
    expect(r).toMatchObject({ id: 'VC1', diff: -0.01, ciLo: -0.02, ciHi: 0.01, games: 616, clusters: 308 });
    expect(r.reason).toMatch(/-0\.02/);
  });

  it('[VEX-005] VC2: a candidate median of exactly half of A0 passes, above half fails', () => {
    expect(checkVC2(5, 10).verdict).toBe('pass');
    expect(checkVC2(5.001, 10).verdict).toBe('fail');
    expect(checkVC2(4, 10).verdict).toBe('pass');
    expect(checkVC2(7, 10).verdict).toBe('fail');
  });

  it('[VEX-005] VC2 reports the two medians and their ratio, and fails when a median is unknown', () => {
    expect(checkVC2(4, 10)).toMatchObject({ id: 'VC2', candMedian: 4, a0Median: 10, ratio: 0.4 });
    expect(checkVC2(Number.NaN, 10).verdict).toBe('fail');
    expect(checkVC2(4, Number.NaN).verdict).toBe('fail');
    expect(checkVC2(0, 0).verdict).toBe('pass');
  });

  it('[VEX-005] VC3: a lower bound of exactly -0.02 fails, just above passes', () => {
    expect(checkVC3(stat(0, -0.02)).verdict).toBe('fail');
    expect(checkVC3(stat(0, -0.0199)).verdict).toBe('pass');
    expect(checkVC3(stat(0, -0.0299)).verdict).toBe('fail');
  });

  it('[VEX-005] VC5: a lower bound of exactly -0.03 fails, just above passes', () => {
    expect(checkVC5(stat(0, -0.03)).verdict).toBe('fail');
    expect(checkVC5(stat(0, -0.0299)).verdict).toBe('pass');
    expect(checkVC5(stat(0, -0.0299)).id).toBe('VC5');
  });
});

describe('[VEX-005] VC4: canaries', () => {
  const canary = CANARIES[0]!;
  /** The pass games of the canaries: the default wins the games `defWins` says, the candidate those of `candWins`. */
  const arm = (seeds: number, wins: (k: number, mirror: boolean) => boolean): SearchGame[] => games(seeds, (_s, k, m) => wins(k, m), () => 1, CANARIES);

  it('[VEX-005] 2 wins fewer than the default in the first 20 games passes, 3 fewer fails', () => {
    const h2 = arm(10, () => true);
    const lose = (n: number) => arm(10, (k, m) => !(k < n && !m)); // n plain games lost (seeds 0..n-1)
    expect(checkVC4(lose(2), h2, CANARIES).verdict).toBe('pass');
    const three = checkVC4(lose(3), h2, CANARIES);
    expect(three.verdict).toBe('fail');
    expect(three.failedScenarios).toEqual(CANARIES);
  });

  it('[VEX-005] 4 of 20 wins fewer on one canary fails and names that scenario only', () => {
    const h2 = arm(10, () => true);
    const cand = games(10, (s, k, m) => !(s === canary && k < 4 && !m), () => 1, CANARIES);
    const r = checkVC4(cand, h2, CANARIES);
    expect(r.verdict).toBe('fail');
    expect(r.failedScenarios).toEqual([canary]);
    expect(r.rows.find((x) => x.scenario === canary)).toMatchObject({ games: 20, candWins: 16, defWins: 20, loss: 4 });
    expect(r.reason).toContain(canary);
  });

  it('[VEX-005] only the first 20 games count: seeds in order, plain before mirrored, whatever the order of the input', () => {
    const h2 = arm(11, () => true);
    // 11 seeds = 22 games per canary; the candidate loses seed 10 (games 21 and 22): not among the first 20
    const late = arm(11, (k) => k !== 10);
    expect(checkVC4(late, h2, CANARIES).verdict).toBe('pass');
    expect(checkVC4([...late].reverse(), [...h2].reverse(), CANARIES).rows[0]).toMatchObject({ games: 20, loss: 0 });
    // seed 9 mirrored is the 20th game, it counts; three lost games at seeds 7, 8, 9 (mirrored) fail
    const edge = arm(11, (k, m) => !(m && k >= 7 && k <= 9));
    expect(checkVC4(edge, h2, CANARIES).verdict).toBe('fail');
  });

  it('[VEX-005] a canary with fewer than 20 games fails (the check never passes on less than it names)', () => {
    const r = checkVC4(arm(5, () => true), arm(5, () => true), CANARIES);
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(/fewer than 20/);
  });

  it('[VEX-005] no canary scenario: the check holds vacuously and says so', () => {
    const r = checkVC4([], [], []);
    expect(r.verdict).toBe('pass');
    expect(r.reason).toMatch(/no canary/);
  });

  it('[VEX-005] games that do not match one by one are an error', () => {
    const h2 = arm(10, () => true);
    expect(() => checkVC4(h2.slice(1), h2, CANARIES)).toThrow(/differ/);
    expect(() => checkVC4(h2.map((g, i) => (i === 0 ? { ...g, seed: 'other-0' } : g)), h2, CANARIES)).toThrow(/unmatched game/);
  });
});

describe('[VEX-005] VC6: integrity', () => {
  it('[VEX-005] passes with no failed, capped game and no swallowed error', () => {
    expect(checkVC6(evidence()).verdict).toBe('pass');
  });

  it('[VEX-005] a failed game of any arm fails it, a swallowed error fails it, a capped game fails it', () => {
    const e = evidence();
    const failed = (g: SearchGame[]): SearchGame[] => [{ ...g[0]!, win: false, failed: true, coreSeconds: null }, ...g.slice(1)];
    const capped = (g: SearchGame[]): SearchGame[] => [{ ...g[0]!, win: false, capped: true }, ...g.slice(1)];
    expect(checkVC6({ ...e, sv1: { ...e.sv1, a0: failed(e.sv1.a0) } })).toMatchObject({ verdict: 'fail', failedGames: 1 });
    expect(checkVC6({ ...e, defender: { ...e.defender, h2: failed(e.defender.h2) } })).toMatchObject({ verdict: 'fail', failedGames: 1 });
    expect(checkVC6({ ...e, swallowedErrors: 2 })).toMatchObject({ verdict: 'fail', swallowedErrors: 2 });
    expect(checkVC6({ ...e, pass: { ...e.pass, candidate: capped(e.pass.candidate) } })).toMatchObject({ verdict: 'fail', cappedGames: 1 });
  });
});

// ---- the decision

const failedGame = (g: SearchGame): SearchGame => ({ ...g, win: false, failed: true, capped: false, coreSeconds: null });
const cappedGame = (g: SearchGame): SearchGame => ({ ...g, win: false, capped: true });
const first = (list: SearchGame[], make: (g: SearchGame) => SearchGame): SearchGame[] => [make(list[0]!), ...list.slice(1)];

describe('[VEX-005] the decision: Accept, Reject on cost, Reject on a canary', () => {
  it('[VEX-005] Accept: VC1 lower bound -0.01, candidate cost 40% of A0, VC3 to VC6 hold: accepted, all six checks pass', () => {
    const v = judge(evidence());
    expect(v.vc1).toMatchObject({ verdict: 'pass', ciLo: -0.01 });
    expect(v.vc2).toMatchObject({ verdict: 'pass', ratio: 0.4 });
    expect([v.vc3, v.vc4, v.vc5, v.vc6].map((c) => c.verdict)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(v).toMatchObject({ verdict: 'accepted', accepted: true, message: 'accepted', summary: 'accepted' });
    expect(v.completeness.complete).toBe(true);
  });

  it('[VEX-005] Reject on cost: VC1 holds but the median core-seconds are 70% of A0: rejected, with the numbers', () => {
    const v = judge(evidence({}, { candidate: 7, a0: 10, h2: 1 }));
    expect(v.vc1.verdict).toBe('pass');
    expect(v.vc2.verdict).toBe('fail');
    expect(v.vc2.reason).toMatch(/0\.7000/);
    expect(v).toMatchObject({ verdict: 'rejected', accepted: false, message: 'rejected', summary: 'no accepted improvement' });
  });

  it('[VEX-005] Reject on a canary: VC1 and VC2 hold, 4 of 20 wins fewer on a canary: rejected, the scenario is named', () => {
    const canary = CANARIES[0]!;
    const e = evidence();
    const h2 = games(11, () => true);
    const cand = games(11, (s, k, m) => !(s === canary && k < 4 && !m));
    const v = judge({ ...e, pass: { candidate: cand, h2 } });
    expect(v.vc1.verdict).toBe('pass');
    expect(v.vc2.verdict).toBe('pass');
    expect(v.vc4.verdict).toBe('fail');
    expect(v.vc4.failedScenarios).toEqual([canary]);
    expect(v.verdict).toBe('rejected');
  });

  it('[VEX-005] any failed check rejects: VC1, VC3 and VC5 each on their own', () => {
    expect(judge(evidence(), { ...GOOD, VC1: { diff: -0.05, lo: -0.08 } }).verdict).toBe('rejected');
    expect(judge(evidence(), { ...GOOD, VC3: { diff: -0.05, lo: -0.08 } }).verdict).toBe('rejected');
    expect(judge(evidence(), { ...GOOD, VC5: { diff: -0.05, lo: -0.08 } }).verdict).toBe('rejected');
  });

  it('[VEX-005] each check is fed the right games: VC1 candidate vs A0, VC3 candidate vs H2 on pass, VC5 on the defender games, the gain candidate vs H2 on SV1', () => {
    const seen: Record<string, number[]> = {};
    const spy: ClusterStatsFn = (clusters, name) => {
      seen[name] = clusters.flat().map(([a, b]) => 10 * a + b);
      return stat(0, 0.1, 0.2, clusters.flat().length, clusters.length);
    };
    const e = evidence({
      sv1: { candidate: games(1, () => true), a0: games(1, () => false), h2: games(1, (_s, _k, m) => m) },
      pass: { candidate: games(1, () => true), h2: games(1, () => false) },
      defender: { candidate: games(1, () => false), h2: games(1, () => true) },
    });
    decideValue(e, { stats: spy });
    expect(new Set(seen['VC1'])).toEqual(new Set([10])); // candidate 1, A0 0
    expect(new Set(seen['gain'])).toEqual(new Set([10, 11])); // candidate 1, H2 0 plain / 1 mirrored
    expect(new Set(seen['VC3'])).toEqual(new Set([10]));
    expect(new Set(seen['VC5'])).toEqual(new Set([1]));
    expect(seen['VC1']).toHaveLength(2 * SEARCH_SCENARIOS.length);
  });

  it('[VEX-005] the clusters are (scenario, seed) with both mirrors: 14 scenarios x 3 seeds = 42 clusters of 2 games', () => {
    let clusters = 0;
    let size = 0;
    decideValue(evidence(), {
      stats: (c, name) => {
        if (name === 'VC1') {
          clusters = c.length;
          size = c[0]!.length;
        }
        return stat(0, 0.1);
      },
    });
    expect(clusters).toBe(SEARCH_SCENARIOS.length * 3);
    expect(size).toBe(2);
  });

  it('[VEX-005] VC2 pools the core-seconds of the games of an arm: the median of the SV1 games, a failed game has no cost', () => {
    const e = evidence();
    const cand = e.sv1.candidate.map((g, i) => ({ ...g, coreSeconds: i < 10 ? 1 : 100 })); // 84 games: 10 cheap, 74 dear -> median 100
    const v = judge({ ...e, sv1: { ...e.sv1, candidate: cand } });
    expect(v.vc2).toMatchObject({ candMedian: 100, a0Median: 10, verdict: 'fail' });
  });
});

describe('[VEX-005] verdict precedence', () => {
  it('[VEX-005] Insufficient data: a timed-out game of the default H2 in any arm, no capped candidate game: insufficient data and VC6 fails', () => {
    const e = evidence();
    const v = judge({ ...e, pass: { ...e.pass, h2: first(e.pass.h2, failedGame) } });
    expect(v.verdict).toBe('insufficient data');
    expect(v.message).toBe('insufficient data (rerun the same --out)');
    expect(v.summary).toBe('insufficient data (rerun the same --out)');
    expect(v.vc6.verdict).toBe('fail');
    expect(v.accepted).toBe(false);
    expect(v.completeness).toMatchObject({ complete: false, failedGames: 1, candidateFailed: 0 });
  });

  it('[VEX-005] a failed game of A0, of the candidate or of the defender arm each give insufficient data (all checks otherwise pass)', () => {
    const e = evidence();
    expect(judge({ ...e, sv1: { ...e.sv1, a0: first(e.sv1.a0, failedGame) } }).verdict).toBe('insufficient data');
    expect(judge({ ...e, sv1: { ...e.sv1, candidate: first(e.sv1.candidate, failedGame) } }).verdict).toBe('insufficient data');
    expect(judge({ ...e, defender: { ...e.defender, candidate: first(e.defender.candidate, failedGame) } }).verdict).toBe('insufficient data');
  });

  it('[VEX-005] a capped game of a comparator arm (A0 or the default H2) is insufficient data, not a win for the candidate', () => {
    const e = evidence();
    expect(judge({ ...e, sv1: { ...e.sv1, a0: first(e.sv1.a0, cappedGame) } })).toMatchObject({ verdict: 'insufficient data', completeness: { comparatorCapped: 1 } });
    expect(judge({ ...e, defender: { ...e.defender, h2: first(e.defender.h2, cappedGame) } }).verdict).toBe('insufficient data');
  });

  it('[VEX-005] a capped candidate game is rejected, even when another game of another arm failed', () => {
    const e = evidence();
    expect(judge({ ...e, pass: { ...e.pass, candidate: first(e.pass.candidate, cappedGame) } }).verdict).toBe('rejected');
    const both = judge({ ...e, sv1: { ...e.sv1, candidate: first(e.sv1.candidate, cappedGame), a0: first(e.sv1.a0, failedGame) } });
    expect(both).toMatchObject({ verdict: 'rejected', message: 'rejected', summary: 'no accepted improvement' });
    expect(both.vc6.verdict).toBe('fail');
  });

  it('[VEX-005] a failed and a capped candidate game together are rejected (the cap wins)', () => {
    const e = evidence();
    const cand = [cappedGame(e.sv1.candidate[0]!), failedGame(e.sv1.candidate[1]!), ...e.sv1.candidate.slice(2)];
    expect(judge({ ...e, sv1: { ...e.sv1, candidate: cand } }).verdict).toBe('rejected');
  });

  it('[VEX-005] swallowed errors reject (VC6 fails) even when every other check passes', () => {
    const v = judge({ ...evidence(), swallowedErrors: 3 });
    expect(v).toMatchObject({ verdict: 'rejected', accepted: false });
    expect(v.vc6).toMatchObject({ verdict: 'fail', swallowedErrors: 3 });
    expect([v.vc1, v.vc2, v.vc3, v.vc4, v.vc5].every((c) => c.verdict === 'pass')).toBe(true);
  });

  it('[VEX-005] insufficient data outranks a swallowed error and a failed check', () => {
    const e = evidence();
    const v = judge({ ...e, swallowedErrors: 1, pass: { ...e.pass, h2: first(e.pass.h2, failedGame) } }, { ...GOOD, VC1: { diff: -0.1, lo: -0.2 } });
    expect(v.verdict).toBe('insufficient data');
  });

  it('[VEX-005] a failed game is never accepted whatever the numbers say', () => {
    const e = evidence();
    for (const arm of ['candidate', 'a0', 'h2'] as const) {
      expect(judge({ ...e, sv1: { ...e.sv1, [arm]: first(e.sv1[arm], failedGame) } }).accepted).toBe(false);
    }
  });
});

describe('[VEX-005] gain over plain H2 and [VEX-006] the delivery eligibility', () => {
  it('[VEX-006] accepted with a gain of 0.07 and an interval above 0 is eligible', () => {
    const v = judge(evidence());
    expect(v.gainOverH2).toMatchObject({ gain: 0.07, ciLo: 0.02, ciHi: 0.12 });
    expect(v.deliveryEligible).toBe(true);
    expect(v.deliveryNote).toMatch(/gain 0\.07 \[0\.02, 0\.12\]/);
  });

  it('[VEX-006] accepted with a gain of 0.02 and an interval including 0 is not eligible: it says it is not better than plain Heuristic 2', () => {
    const v = judge(evidence(), { ...GOOD, gain: { diff: 0.02, lo: -0.01, hi: 0.05 } });
    expect(v.verdict).toBe('accepted');
    expect(v.deliveryEligible).toBe(false);
    expect(v.deliveryNote).toBe('accepted but not better than plain Heuristic 2: gain 0.02 [-0.01, 0.05]');
  });

  it('[VEX-006] a gain of exactly 0.05 with the lower bound above 0 is eligible; below 0.05 or a lower bound of 0 is not', () => {
    expect(judge(evidence(), { ...GOOD, gain: { diff: 0.05, lo: 0.0001, hi: 0.1 } }).deliveryEligible).toBe(true);
    expect(judge(evidence(), { ...GOOD, gain: { diff: 0.0499, lo: 0.01, hi: 0.1 } }).deliveryEligible).toBe(false);
    expect(judge(evidence(), { ...GOOD, gain: { diff: 0.08, lo: 0, hi: 0.15 } }).deliveryEligible).toBe(false);
  });

  it('[VEX-006] a rejected or insufficient verdict is never eligible, whatever the gain; the gain is still reported', () => {
    const rejected = judge(evidence({}, { candidate: 9, a0: 10, h2: 1 }));
    expect(rejected.verdict).toBe('rejected');
    expect(rejected.gainOverH2.gain).toBe(0.07);
    expect(rejected).toMatchObject({ deliveryEligible: false, deliveryNote: 'not accepted' });
    const e = evidence();
    const insufficient = judge({ ...e, sv1: { ...e.sv1, h2: first(e.sv1.h2, failedGame) } });
    expect(insufficient.verdict).toBe('insufficient data');
    expect(insufficient).toMatchObject({ deliveryEligible: false, deliveryNote: 'not accepted' });
    expect(insufficient.gainOverH2.gain).toBe(0.07);
  });

  it('[VEX-005] the gain is the candidate against the default H2 attacker over the SV1 games, with its clusters', () => {
    const v = judge(evidence());
    expect(v.gainOverH2).toMatchObject({ games: SEARCH_SCENARIOS.length * 3 * 2, clusters: SEARCH_SCENARIOS.length * 3 });
  });

  it('[VEX-005] the report data holds win rate and median and p90 core-seconds of every arm', () => {
    const v = judge(evidence());
    expect(Object.keys(v.arms).sort()).toEqual(['defender.candidate', 'defender.h2', 'pass.candidate', 'pass.h2', 'sv1.a0', 'sv1.candidate', 'sv1.h2']);
    expect(v.arms['sv1.candidate']).toMatchObject({ games: 84, wins: 56, median: 4, p90: 4 });
    expect(v.arms['sv1.candidate']!.winRate).toBeCloseTo(2 / 3, 12);
    expect(v.arms['sv1.a0']).toMatchObject({ median: 10 });
  });
});

describe('[VEX-005] the real bootstrap: seeded and deterministic', () => {
  /** SV1 where every arm wins every game but the default H2, which loses all: a gain of 1 and no variance, so the intervals are exact. */
  const sure = (): ValueEvidence => {
    const e = evidence();
    return {
      ...e,
      sv1: { candidate: games(3, () => true, () => 4), a0: games(3, () => true, () => 10), h2: games(3, () => false, () => 1) },
      pass: { candidate: games(11, () => true), h2: games(11, () => true) },
      defender: { candidate: games(3, () => true), h2: games(3, () => true) },
    };
  };
  /** A win in a share `p` of the games, decided by the game itself (the same on every call). */
  const chance = (p: number, tag: string) => (s: string, k: number, m: boolean): boolean => mulberry32(seedFrom(tag, s, String(k), String(m)))() < p;

  it('[VEX-005] without a stand-in the arms that agree everywhere are accepted, and the gain is 1 with a degenerate interval', () => {
    const v = decideValue(sure(), { resamples: 100 });
    expect(v.verdict).toBe('accepted');
    expect(v.vc1).toMatchObject({ diff: 0, ciLo: 0, ciHi: 0 });
    expect(v.gainOverH2).toMatchObject({ gain: 1, ciLo: 1, ciHi: 1 });
    expect(v.deliveryEligible).toBe(true);
  });

  it('[VEX-005] the same evidence and seed give the same decision; the seed and the check name give the generators', () => {
    const e = evidence({ sv1: { candidate: games(3, chance(0.5, 'c')), a0: games(3, chance(0.5, 'a')), h2: games(3, chance(0.3, 'h')) } });
    const a = decideValue(e, { seed: 'r4acc|x', resamples: 200 });
    const b = decideValue(e, { seed: 'r4acc|x', resamples: 200 });
    const c = decideValue(e, { seed: 'r4acc|y', resamples: 200 });
    expect(b).toEqual(a);
    expect([c.vc1.ciLo, c.vc1.ciHi]).not.toEqual([a.vc1.ciLo, a.vc1.ciHi]);
    expect(a.vc1.diff).toBe(c.vc1.diff);
  });

  it('[VEX-005] games that do not pair up are an error naming the check', () => {
    const e = evidence();
    expect(() => decideValue({ ...e, sv1: { ...e.sv1, a0: e.sv1.a0.slice(1) } }, { resamples: 10 })).toThrow(/VC1.*differ/);
  });
});
