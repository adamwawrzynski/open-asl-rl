import { describe, expect, it } from 'vitest';
import { mulberry32, pairedBootstrap, seedFrom } from '../src/validate/stats';

/** `n` pairs: `up` where only the candidate wins, `down` where only the default wins, the rest ties (both win or both lose). */
function pairsOf(n: number, up: number, down: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) out.push(i < up ? [1, 0] : i < up + down ? [0, 1] : i % 2 === 0 ? [1, 1] : [0, 0]);
  return out;
}

describe('paired bootstrap', () => {
  it('[TUN-007] the point estimate is the mean paired difference of the win rates', () => {
    const r = pairedBootstrap(pairsOf(1000, 80, 20), { seed: 7 });
    expect(r.n).toBe(1000);
    expect(r.diff).toBeCloseTo(0.06, 12);
    expect(r.candRate - r.defRate).toBeCloseTo(0.06, 12);
  });

  it('[TUN-007] a seeded run is reproducible and another seed gives another interval', () => {
    const pairs = pairsOf(500, 60, 30);
    const a = pairedBootstrap(pairs, { seed: 3 });
    const b = pairedBootstrap(pairs, { seed: 3 });
    expect([a.lo, a.hi]).toEqual([b.lo, b.hi]);
    // the interval ends are multiples of 1/500, so two seeds can coincide: several seeds must not all agree
    const others = [4, 5, 6, 7, 8].map((seed) => pairedBootstrap(pairs, { seed }));
    expect(others.some((o) => o.lo !== a.lo || o.hi !== a.hi)).toBe(true);
  });

  it('[TUN-007] defaults to 2000 resamples and a 95% interval', () => {
    const r = pairedBootstrap(pairsOf(100, 10, 5), { seed: 1 });
    expect(r.resamples).toBe(2000);
    expect(r.level).toBe(0.95);
  });

  it('[TUN-007] the interval is the 2.5% to 97.5% percentile and has the width of the normal approximation', () => {
    // 80 up, 20 down of 1000: SD of a difference is sqrt(0.1 - 0.06^2) = 0.3, SE = 0.3 / sqrt(1000)
    const r = pairedBootstrap(pairsOf(1000, 80, 20), { seed: 11 });
    const se = Math.sqrt(0.1 - 0.06 ** 2) / Math.sqrt(1000);
    expect(r.lo).toBeLessThan(0.06);
    expect(r.hi).toBeGreaterThan(0.06);
    expect((r.hi - r.lo) / (2 * 1.96 * se)).toBeGreaterThan(0.85);
    expect((r.hi - r.lo) / (2 * 1.96 * se)).toBeLessThan(1.15);
  });

  it('[TUN-007] pairs that always agree give the interval [0, 0]; constant differences give a point interval', () => {
    const tie = pairedBootstrap(pairsOf(50, 0, 0), { seed: 1 });
    expect([tie.lo, tie.hi]).toEqual([0, 0]);
    const always = pairedBootstrap(pairsOf(50, 50, 0), { seed: 1 });
    expect([always.lo, always.hi]).toEqual([1, 1]);
  });

  it('[TUN-007] it refuses an empty set of pairs and a non-positive resample count', () => {
    expect(() => pairedBootstrap([], { seed: 1 })).toThrow(/no pairs/);
    expect(() => pairedBootstrap(pairsOf(10, 1, 0), { seed: 1, resamples: 0 })).toThrow(/resamples/);
  });

  it('[TUN-007] the interval of a lopsided gain with enough games is above 0', () => {
    expect(pairedBootstrap(pairsOf(1000, 80, 20), { seed: 5 }).lo).toBeGreaterThan(0);
    expect(pairedBootstrap(pairsOf(1000, 25, 20), { seed: 5 }).lo).toBeLessThan(0);
  });
});

describe('seeded generator', () => {
  it('[TUN-007] mulberry32 is deterministic and in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('[TUN-007] seedFrom maps equal parts to one seed and different parts to different seeds', () => {
    expect(seedFrom('val', 'abc', 'V1')).toBe(seedFrom('val', 'abc', 'V1'));
    expect(seedFrom('val', 'abc', 'V1')).not.toBe(seedFrom('val', 'abc', 'V2'));
    expect(seedFrom('ab', 'c')).not.toBe(seedFrom('a', 'bc'));
  });
});
