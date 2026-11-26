import { describe, expect, it } from 'vitest';
import { bootstrapBt, checkBtGradient, fitBradleyTerry, toElo, wilson } from '../src/rating.js';
import type { RatedGame } from '../src/rating.js';

/** Small deterministic RNG (mulberry32) so every test is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

interface SynthOptions {
  bots: Record<string, number>;
  /** Advantage (logit) of the alphabetically first side, per scenario. */
  sideAdv: Record<string, number>;
  gamesPerScenario: number;
  seed: number;
}

function synth(o: SynthOptions): RatedGame[] {
  const rand = rng(o.seed);
  const names = Object.keys(o.bots);
  const games: RatedGame[] = [];
  for (const [scenarioId, adv] of Object.entries(o.sideAdv)) {
    for (let g = 0; g < o.gamesPerScenario; g++) {
      const botA = names[Math.floor(rand() * names.length)]!;
      const botB = names[Math.floor(rand() * names.length)]!;
      const aFirst = rand() < 0.5;
      const sideA = aFirst ? 'allies' : 'axis';
      const sideB = aFirst ? 'axis' : 'allies';
      const h = aFirst ? adv : -adv;
      const p = sigmoid(o.bots[botA]! - o.bots[botB]! + h);
      games.push({ scenarioId, botA, sideA, botB, sideB, scoreA: rand() < p ? 1 : 0 });
    }
  }
  return games;
}

describe('wilson', () => {
  it('matches the known interval for 50/100', () => {
    const w = wilson(50, 100);
    expect(w.p).toBeCloseTo(0.5, 10);
    expect(Math.abs(w.lo - 0.404)).toBeLessThan(0.005);
    expect(Math.abs(w.hi - 0.596)).toBeLessThan(0.005);
  });

  it('clamps the lower bound to exactly 0 for 0 wins', () => {
    expect(wilson(0, 10).lo).toBe(0);
  });

  it('clamps the upper bound to exactly 1 for all wins', () => {
    expect(wilson(10, 10).hi).toBe(1);
  });

  it('returns the vacuous interval for n = 0', () => {
    expect(wilson(0, 0)).toEqual({ p: 0, lo: 0, hi: 1 });
  });
});

describe('toElo', () => {
  it('maps 0 to 1000 and scales by 400/ln(10)', () => {
    expect(toElo(0)).toBe(1000);
    expect(toElo(Math.LN10)).toBeCloseTo(1400, 9);
  });
});

describe('fitBradleyTerry', () => {
  const games = synth({
    bots: { random: 0, mid: 1, top: 2 },
    sideAdv: { s1: 0.8, s2: 0 },
    gamesPerScenario: 2000,
    seed: 42,
  });

  it('recovers the bot ordering and sets the anchor to exactly 0', () => {
    const fit = fitBradleyTerry(games);
    expect(fit.global['random']).toBe(0);
    expect(fit.global['mid']!).toBeGreaterThan(fit.global['random']!);
    expect(fit.global['top']!).toBeGreaterThan(fit.global['mid']!);
    expect(Math.abs(fit.global['mid']! - 1)).toBeLessThan(0.3);
    expect(Math.abs(fit.global['top']! - 2)).toBeLessThan(0.4);
  });

  it('estimates the side advantage with the correct sign and size', () => {
    const fit = fitBradleyTerry(games);
    // eta is zero-sum over bots, so h alone carries the common side effect (true 0.8 in s1).
    const h = fit.sideAdvantage['s1']!['allies']!;
    expect(Math.abs(h - 0.8)).toBeLessThan(0.15);
    expect(fit.sideAdvantage['s1']!['axis']!).toBeCloseTo(-h, 10);
    expect(Math.abs(fit.sideAdvantage['s2']!['allies']!)).toBeLessThan(0.15);
  });

  it('recovers the side advantage independently of the number of bots (20 bots)', () => {
    const bots: Record<string, number> = { random: 0 };
    for (let i = 1; i < 20; i++) bots[`bot${i}`] = (i / 19) * 3;
    const many = synth({ bots, sideAdv: { s1: 0.8, s2: 0 }, gamesPerScenario: 8000, seed: 11 });
    const fit = fitBradleyTerry(many);
    expect(Math.abs(fit.sideAdvantage['s1']!['allies']! - 0.8)).toBeLessThan(0.15);
    expect(Math.abs(fit.sideAdvantage['s2']!['allies']!)).toBeLessThan(0.15);
    expect(fit.diagnostics.converged).toBe(true);
  });

  it('reports convergence diagnostics for a normal fit', () => {
    const { diagnostics } = fitBradleyTerry(games);
    expect(diagnostics.converged).toBe(true);
    expect(diagnostics.iterations).toBeGreaterThan(0);
    expect(diagnostics.gradNorm).toBeLessThan(1e-4);
  });

  it('has an analytic gradient matching finite differences', () => {
    const small = synth({
      bots: { random: 0, mid: 1, top: 2 },
      sideAdv: { s1: 0.8, s2: 0 },
      gamesPerScenario: 60,
      seed: 9,
    });
    expect(checkBtGradient(small, {}, 1)).toBeLessThan(1e-6);
  });

  it('handles scenarios with different side sets (per-scenario sides)', () => {
    const rand = rng(21);
    const strength: Record<string, number> = { random: 0, mid: 1, top: 2 };
    const names = Object.keys(strength);
    const defs: Array<{ id: string; sides: [string, string]; adv: number }> = [
      { id: 'c1', sides: ['ge', 'ru'], adv: 1.0 }, // first side (ge) favoured
      { id: 'c2', sides: ['am', 'ge'], adv: -1.0 }, // first side (am) disfavoured
    ];
    const mixed: RatedGame[] = [];
    for (const d of defs) {
      for (let g = 0; g < 2000; g++) {
        const botA = names[Math.floor(rand() * names.length)]!;
        const botB = names[Math.floor(rand() * names.length)]!;
        const aFirst = rand() < 0.5;
        const h = aFirst ? d.adv : -d.adv;
        const p = sigmoid(strength[botA]! - strength[botB]! + h);
        mixed.push({
          scenarioId: d.id,
          botA,
          sideA: aFirst ? d.sides[0] : d.sides[1],
          botB,
          sideB: aFirst ? d.sides[1] : d.sides[0],
          scoreA: rand() < p ? 1 : 0,
        });
      }
    }
    const fit = fitBradleyTerry(mixed);
    expect(Object.keys(fit.sideAdvantage['c1']!).sort()).toEqual(['ge', 'ru']);
    expect(Object.keys(fit.sideAdvantage['c2']!).sort()).toEqual(['am', 'ge']);
    expect(Math.abs(fit.sideAdvantage['c1']!['ge']! - 1.0)).toBeLessThan(0.2);
    expect(fit.sideAdvantage['c1']!['ru']!).toBeCloseTo(-fit.sideAdvantage['c1']!['ge']!, 10);
    expect(Math.abs(fit.sideAdvantage['c2']!['am']! + 1.0)).toBeLessThan(0.2);
    expect(fit.sideAdvantage['c2']!['ge']!).toBeCloseTo(-fit.sideAdvantage['c2']!['am']!, 10);
    for (const bot of names) {
      expect(Object.keys(fit.perScenarioSide['c1']![bot]!).sort()).toEqual(['ge', 'ru']);
      expect(Object.keys(fit.perScenarioSide['c2']![bot]!).sort()).toEqual(['am', 'ge']);
    }
    // Bootstrap intervals follow the same per-scenario side sets.
    const ci = bootstrapBt(mixed, {}, 5, 2);
    expect(Object.keys(ci.perScenarioSide['c1']!['top']!).sort()).toEqual(['ge', 'ru']);
    expect(Object.keys(ci.perScenarioSide['c2']!['top']!).sort()).toEqual(['am', 'ge']);
  });

  it('reports a per-scenario-side rating for every bot, scenario and side', () => {
    const fit = fitBradleyTerry(games);
    for (const c of ['s1', 's2']) {
      for (const bot of ['random', 'mid', 'top']) {
        expect(fit.perScenario[c]![bot]).toBeTypeOf('number');
        for (const side of ['allies', 'axis']) {
          expect(Number.isFinite(fit.perScenarioSide[c]![bot]![side]!)).toBe(true);
        }
      }
    }
  });

  it('stays finite under perfect separation (12:0 in random vs random)', () => {
    const sep: RatedGame[] = [];
    for (let i = 0; i < 12; i++) {
      sep.push({
        scenarioId: 's1',
        botA: 'random',
        sideA: 'allies',
        botB: 'random',
        sideB: 'axis',
        scoreA: 1,
      });
    }
    const fit = fitBradleyTerry(sep);
    const values: number[] = [];
    for (const v of Object.values(fit.global)) values.push(v);
    for (const per of Object.values(fit.perScenario)) for (const v of Object.values(per)) values.push(v);
    for (const per of Object.values(fit.perScenarioSide)) {
      for (const bySide of Object.values(per)) for (const v of Object.values(bySide)) values.push(v);
    }
    for (const bySide of Object.values(fit.sideAdvantage)) for (const v of Object.values(bySide)) values.push(v);
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((v) => Number.isFinite(v))).toBe(true);
    expect(fit.sideAdvantage['s1']!['allies']!).toBeGreaterThan(0);
  });

  it('stays finite when a non-anchor bot wins every game against the anchor', () => {
    const sep: RatedGame[] = [];
    for (let i = 0; i < 12; i++) {
      sep.push({ scenarioId: 's1', botA: 'top', sideA: 'allies', botB: 'random', sideB: 'axis', scoreA: 1 });
    }
    const fit = fitBradleyTerry(sep);
    expect(Number.isFinite(fit.global['top']!)).toBe(true);
    expect(fit.global['top']!).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    expect(fitBradleyTerry(games)).toEqual(fitBradleyTerry(games));
  });

  it('honours a custom anchor', () => {
    const fit = fitBradleyTerry(games, { anchor: 'mid' });
    expect(fit.global['mid']).toBe(0);
    expect(fit.global['top']!).toBeGreaterThan(0);
    expect(fit.global['random']!).toBeLessThan(0);
  });

  it('throws when the anchor bot is absent', () => {
    expect(() => fitBradleyTerry(games, { anchor: 'nobody' })).toThrow(/anchor/);
  });

  it('scales to 20 bots x 30 scenarios x 2 sides within 5 s', () => {
    const rand = rng(7);
    const bots = Array.from({ length: 20 }, (_, i) => (i === 0 ? 'random' : `bot${i}`));
    const strength = bots.map((_, i) => (i / 19) * 3);
    const big: RatedGame[] = [];
    for (let c = 0; c < 30; c++) {
      const adv = (rand() - 0.5) * 1.2;
      for (let i = 0; i < bots.length; i++) {
        for (let j = i; j < bots.length; j++) {
          for (let rep = 0; rep < 4; rep++) {
            const aFirst = rep % 2 === 0;
            const h = aFirst ? adv : -adv;
            const p = sigmoid(strength[i]! - strength[j]! + h);
            big.push({
              scenarioId: `sc${c}`,
              botA: bots[i]!,
              sideA: aFirst ? 'allies' : 'axis',
              botB: bots[j]!,
              sideB: aFirst ? 'axis' : 'allies',
              scoreA: rand() < p ? 1 : 0,
            });
          }
        }
      }
    }
    const t0 = performance.now();
    const fit = fitBradleyTerry(big);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(5000);
    expect(Object.keys(fit.global)).toHaveLength(20);
    expect(fit.global['bot19']!).toBeGreaterThan(fit.global['bot10']!);
  });
});

describe('bootstrapBt', () => {
  const games = synth({
    bots: { random: 0, mid: 1, top: 2 },
    sideAdv: { s1: 0.8, s2: 0 },
    gamesPerScenario: 300,
    seed: 5,
  });

  it('brackets the point estimate for every global rating', () => {
    const fit = fitBradleyTerry(games);
    const ci = bootstrapBt(games, {}, 30, 1);
    for (const bot of Object.keys(fit.global)) {
      const [lo, hi] = ci.global[bot]!;
      expect(lo).toBeLessThanOrEqual(fit.global[bot]!);
      expect(fit.global[bot]!).toBeLessThanOrEqual(hi);
    }
    expect(ci.global['random']).toEqual([0, 0]);
    const [tLo, tHi] = ci.global['top']!;
    expect(tHi).toBeGreaterThan(tLo);
  });

  it('provides intervals for every bot, scenario and side', () => {
    const ci = bootstrapBt(games, {}, 20, 1);
    for (const c of ['s1', 's2']) {
      for (const bot of ['random', 'mid', 'top']) {
        for (const side of ['allies', 'axis']) {
          const [lo, hi] = ci.perScenarioSide[c]![bot]![side]!;
          expect(lo).toBeLessThanOrEqual(hi);
        }
      }
    }
  });

  it('is deterministic for a fixed seed and differs across seeds', () => {
    const a = bootstrapBt(games, {}, 15, 3);
    const b = bootstrapBt(games, {}, 15, 3);
    const c = bootstrapBt(games, {}, 15, 4);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });
});

describe('bootstrapBt statistic hook', () => {
  const games = synth({
    bots: { random: 0, mid: 1, top: 2 },
    sideAdv: { s1: 0.8, s2: 0 },
    gamesPerScenario: 300,
    seed: 5,
  });

  it('RBL-004 returns intervals of a statistic from the same resamples as the global ones', () => {
    const ci = bootstrapBt(games, {}, 25, 7, (fit) => ({ gTop: fit.global['top'] ?? 0, gMid: fit.global['mid'] ?? 0, diff: (fit.global['top'] ?? 0) - (fit.global['mid'] ?? 0) }));
    expect(ci.statistic).toBeDefined();
    expect(Object.keys(ci.statistic!).sort()).toEqual(['diff', 'gMid', 'gTop']);
    expect(ci.statistic!['gTop']).toEqual(ci.global['top']);
    expect(ci.statistic!['gMid']).toEqual(ci.global['mid']);
    const [lo, hi] = ci.statistic!['diff']!;
    const point = fitBradleyTerry(games);
    const d = point.global['top']! - point.global['mid']!;
    expect(lo).toBeLessThanOrEqual(d);
    expect(d).toBeLessThanOrEqual(hi);
    expect(hi).toBeGreaterThan(lo);
  });

  it('RBL-004 leaves the global and per-side intervals identical with and without the hook', () => {
    const plain = bootstrapBt(games, {}, 20, 3);
    const hooked = bootstrapBt(games, {}, 20, 3, (fit) => ({ g: fit.global['top'] ?? 0 }));
    expect(plain.statistic).toBeUndefined();
    expect(hooked.global).toEqual(plain.global);
    expect(hooked.perScenarioSide).toEqual(plain.perScenarioSide);
  });

  it('RBL-004 widens a statistic interval to contain its point estimate', () => {
    // The point estimate (a constant 5 only at the point fit) lies outside every resample value.
    let calls = 0;
    const ci = bootstrapBt(games, {}, 10, 1, () => ({ s: calls++ === 0 ? 5 : 0 }));
    expect(ci.statistic!['s']).toEqual([0, 5]);
  });
});
