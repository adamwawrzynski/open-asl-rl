import { describe, expect, it } from 'vitest';
import { pairedBootstrap, pairedClusterBootstrap, seedFrom } from '../src/validate/stats';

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
