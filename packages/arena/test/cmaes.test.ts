import { describe, expect, it } from 'vitest';
import { CmaEs, constants, jacobiEigen, type CmaState } from '../src/tune/cmaes';

type Fn = (x: number[]) => number;

/** Minimise `f` (the core maximises, so it is told -f). Returns the best f seen. */
function minimise(f: Fn, es: CmaEs, maxGenerations: number, target: number): { best: number; generations: number } {
  let best = Infinity;
  for (let g = 0; g < maxGenerations; g++) {
    const pop = es.ask();
    const fs = pop.map(f);
    best = Math.min(best, ...fs);
    es.tell(fs.map((v) => -v));
    if (best < target) return { best, generations: g + 1 };
  }
  return { best, generations: maxGenerations };
}

// Optima are interior to the unit cube so the benchmarks do not sit on a bound.
const CENTRE = [0.3, 0.6, 0.45, 0.7, 0.2];
const sphere: Fn = (x) => x.reduce((s, v, i) => s + (v - CENTRE[i]!) ** 2, 0);
const ellipsoid: Fn = (x) => x.reduce((s, v, i) => s + 1e4 ** (i / (x.length - 1)) * (v - CENTRE[i]!) ** 2, 0);
/** Rosenbrock on u = 4x - 2 (so the optimum u = 1 is x = 0.75, inside the cube). */
const rosenbrock: Fn = (x) => {
  const u = x.map((v) => 4 * v - 2);
  let s = 0;
  for (let i = 0; i < u.length - 1; i++) s += 100 * (u[i + 1]! - u[i]! ** 2) ** 2 + (1 - u[i]!) ** 2;
  return s;
};

function expectClose(actual: number[], expected: number[]): void {
  expect(actual.length).toBe(expected.length);
  actual.forEach((v, i) => expect(Math.abs(v - expected[i]!)).toBeLessThan(1e-12));
}

function cholesky(a: number[][]): boolean {
  const n = a.length;
  const l = a.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = a[i]![j]!;
      for (let k = 0; k < j; k++) s -= l[i]![k]! * l[j]![k]!;
      if (i === j) {
        if (!(s > 0)) return false;
        l[i]![j] = Math.sqrt(s);
      } else l[i]![j] = s / l[j]![j]!;
    }
  }
  return true;
}

/** A smooth ellipsoid of condition 1e4 in `n` dimensions with an interior optimum. */
function ellipsoidN(n: number): Fn {
  const c = Array.from({ length: n }, (_, i) => 0.2 + 0.6 * ((i * 0.37) % 1));
  return (x) => x.reduce((s, v, i) => s + 1e4 ** (i / (n - 1)) * (v - c[i]!) ** 2, 0);
}

function hasNegativeZero(v: unknown): boolean {
  if (typeof v === 'number') return Object.is(v, -0);
  if (Array.isArray(v)) return v.some(hasNegativeZero);
  if (v && typeof v === 'object') return Object.values(v).some(hasNegativeZero);
  return false;
}

const roundTrip = (es: CmaEs): CmaEs => CmaEs.fromJSON(JSON.parse(JSON.stringify(es.toJSON())) as CmaState);

describe('CMA-ES core', () => {
  // Measured: the sphere needs 40-58 generations, so 100 still leaves 2x headroom but catches a slowed-down strategy.
  it('[TUN-003] minimises the sphere (dim 5) below 1e-6 within 100 generations and shrinks sigma with it', () => {
    for (const seed of [1, 2, 3]) {
      const es = new CmaEs({ dim: 5, sigma0: 0.3, seed });
      const r = minimise(sphere, es, 100, 1e-6);
      expect(r.best).toBeLessThan(1e-6);
      // Step-size control: sigma must have contracted by two orders of magnitude (measured 2e-3 .. 1e-2 at generation 60).
      for (let g = r.generations; g < 60; g++) es.tell(es.ask().map((x) => -sphere(x)));
      expect(es.sigma()).toBeLessThan(1e-2);
    }
  });

  // Measured: 82-133 generations for dim 5 and 241-288 for dim 10.
  it('[TUN-003] minimises a 1e4-conditioned ellipsoid (dim 5) below 1e-3 within 200 generations', () => {
    for (const seed of [1, 2, 3]) {
      const es = new CmaEs({ dim: 5, sigma0: 0.3, seed });
      expect(minimise(ellipsoid, es, 200, 1e-3).best).toBeLessThan(1e-3);
    }
  });

  it('[TUN-003] minimises a 1e4-conditioned ellipsoid (dim 10) below 1e-3 within 450 generations', () => {
    for (const seed of [1, 2]) {
      const es = new CmaEs({ dim: 10, sigma0: 0.3, seed });
      expect(minimise(ellipsoidN(10), es, 450, 1e-3).best).toBeLessThan(1e-3);
    }
  });

  it('[TUN-003] sigma does not collapse before the ellipsoid optimum is reached (premature convergence)', () => {
    for (const seed of [1, 2, 3, 4]) {
      const es = new CmaEs({ dim: 5, sigma0: 0.3, seed });
      for (let g = 1; g <= 80; g++) {
        es.tell(es.ask().map((x) => -ellipsoid(x)));
        // Measured 1.7e-2 .. 7e-2 at generation 40 and 7e-3 .. 3e-2 at 80; the optimum is only reached at 82-133.
        if (g === 40) expect(es.sigma()).toBeGreaterThan(8e-3);
        if (g === 80) expect(es.sigma()).toBeGreaterThan(3e-3);
      }
      expect(es.sigma()).toBeLessThan(0.5);
    }
  });

  it('[TUN-003] strategy constants match Hansen\'s formulas (dim 5 / lambda 8 and dim 22 / lambda 14)', () => {
    const a = constants(5, 8);
    expect(a.mu).toBe(4);
    expectClose(a.w, [0.5299301844787792, 0.2857142857142857, 0.1428571428571429, 0.041498386949792215]);
    expectClose([a.mueff, a.cs, a.ds, a.cc, a.c1, a.cmu, a.chiN], [
      2.6001788261131797, 0.3650883760934854, 1.3650883760934853, 0.4501995579928079, 0.047292304159400896,
      0.03816916070385783, 2.1285237557247996,
    ]);
    const b = constants(22, 14);
    expect(b.mu).toBe(7);
    expectClose(b.w, [
      0.36114811172448114, 0.23690947946564317, 0.16423453845333727, 0.11267084720680524, 0.07267494101230595,
      0.039995906194499296, 0.012366175942927797,
    ]);
    expectClose([b.mueff, b.cs, b.ds, b.cc, b.c1, b.cmu, b.chiN], [
      4.287135066190703, 0.20094952934775626, 1.2009495293477563, 0.15895836211471714, 0.0036551234907834097,
      0.008686703251721224, 4.637577054146552,
    ]);
  });

  it('[TUN-003] minimises Rosenbrock (dim 4) below 1e-2 within 2000 generations for at least 2 of 3 seeds', () => {
    let solved = 0;
    for (const seed of [1, 2, 3]) {
      const es = new CmaEs({ dim: 4, sigma0: 0.3, seed });
      if (minimise(rosenbrock, es, 2000, 1e-2).best < 1e-2) solved++;
    }
    expect(solved).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('[TUN-003] maximises the fitness it is told (f = -|x - 0.3|^2 converges to 0.3)', () => {
    const es = new CmaEs({ dim: 3, sigma0: 0.25, seed: 7 });
    for (let g = 0; g < 200; g++) {
      const pop = es.ask();
      es.tell(pop.map((x) => -x.reduce((s, v) => s + (v - 0.3) ** 2, 0)));
    }
    for (const v of es.mean()) expect(Math.abs(v - 0.3)).toBeLessThan(1e-3);
  });

  it('[TUN-003] defaults: popSize = 4 + floor(3 ln dim) and the mean starts at 0.5 in every coordinate', () => {
    for (const dim of [1, 2, 5, 12, 41]) {
      const es = new CmaEs({ dim, sigma0: 0.2, seed: 1 });
      expect(es.ask().length).toBe(4 + Math.floor(3 * Math.log(dim)));
      expect(es.mean()).toEqual(new Array(dim).fill(0.5));
      expect(es.sigma()).toBe(0.2);
      expect(es.generation()).toBe(0);
    }
    expect(new CmaEs({ dim: 4, sigma0: 0.2, seed: 1, popSize: 11 }).ask().length).toBe(11);
    expect(new CmaEs({ dim: 2, sigma0: 0.2, seed: 1, x0: [0.1, 0.9] }).mean()).toEqual([0.1, 0.9]);
  });

  it('[TUN-003] same seed gives identical ask() sequences; different seeds differ', () => {
    const run = (seed: number): number[][][] => {
      const es = new CmaEs({ dim: 6, sigma0: 0.3, seed });
      const out: number[][][] = [];
      for (let g = 0; g < 10; g++) {
        const pop = es.ask();
        out.push(pop);
        es.tell(pop.map((x) => -sphere6(x)));
      }
      return out;
    };
    expect(run(42)).toEqual(run(42));
    expect(run(42)).not.toEqual(run(43));
  });

  it('[TUN-003] a state serialised after k generations and restored continues with bit-identical populations', () => {
    const f = (x: number[]) => -rosenbrock(x.slice(0, 4));
    for (const k of [0, 1, 17]) {
      const a = new CmaEs({ dim: 5, sigma0: 0.3, seed: 99 });
      for (let g = 0; g < k; g++) a.tell(a.ask().map(f));
      // Round trip through real JSON text, as the state file will.
      const b = CmaEs.fromJSON(JSON.parse(JSON.stringify(a.toJSON())) as CmaState);
      expect(b.generation()).toBe(k);
      for (let g = 0; g < 30; g++) {
        const pa = a.ask();
        const pb = b.ask();
        expect(pb).toEqual(pa);
        a.tell(pa.map(f));
        b.tell(pb.map(f));
      }
      expect(b.toJSON()).toEqual(a.toJSON());
    }
  });

  it('[TUN-003] a state serialised between ask() and tell() resumes the same pending population', () => {
    const a = new CmaEs({ dim: 4, sigma0: 0.3, seed: 5 });
    a.tell(a.ask().map((x) => -sphere6(x)));
    const pop = a.ask();
    const b = CmaEs.fromJSON(JSON.parse(JSON.stringify(a.toJSON())) as CmaState);
    const fit = pop.map((x) => -sphere6(x));
    a.tell(fit);
    b.tell(fit);
    expect(b.toJSON()).toEqual(a.toJSON());
    expect(b.ask()).toEqual(a.ask());
  });

  it('[TUN-003] resume is bit-identical when the cached Box-Muller deviate is pending (dim 3, popSize 7)', () => {
    const f = (x: number[]) => -sphere6(x);
    const a = new CmaEs({ dim: 3, sigma0: 0.3, seed: 8, popSize: 7 });
    for (let g = 0; g < 5; g++) {
      a.tell(a.ask().map(f));
      // 7 x 3 = 21 normals per generation: odd, so after an odd number of generations the second Box-Muller deviate is cached.
      expect(a.toJSON().rng.spare === null).toBe((g + 1) % 2 === 0);
      expect(roundTrip(a).toJSON().rng).toEqual(a.toJSON().rng);
    }
    const c = roundTrip(a); // restored at a generation boundary with a pending spare
    for (let g = 0; g < 20; g++) {
      const pa = a.ask();
      expect(c.ask()).toEqual(pa);
      a.tell(pa.map(f));
      c.tell(pa.map(f));
    }
  });

  it('[TUN-003] the mean stays in [0,1] and every state round-trips with a sphere optimum in the 0-corner (dim 5)', () => {
    // Regression: the mean used to drift a few ulp below 0 around generation 236-330, and fromJSON then rejected the state.
    const corner = (x: number[]) => x.reduce((s, v) => s + v * v, 0);
    for (const seed of [1, 2, 3, 4, 5]) {
      let es = new CmaEs({ dim: 5, sigma0: 0.3, seed });
      for (let g = 0; g < 340; g++) {
        es.tell(es.ask().map((x) => -corner(x)));
        for (const v of es.mean()) expect(v >= 0 && v <= 1).toBe(true);
        const restored = roundTrip(es);
        expect(restored.toJSON()).toEqual(es.toJSON());
        if (g % 50 === 0) es = restored;
      }
    }
  });

  it('[TUN-003] every sample lies in [0, 1], including with a large sigma0 and near the bounds', () => {
    for (const [sigma0, x0] of [
      [0.3, undefined],
      [5, undefined],
      [50, [0, 1, 0.5, 1]],
    ] as const) {
      const es = new CmaEs({ dim: 4, sigma0, seed: 3, ...(x0 ? { x0: [...x0] } : {}) });
      for (let g = 0; g < 60; g++) {
        const pop = es.ask();
        for (const x of pop) for (const v of x) expect(v >= 0 && v <= 1).toBe(true);
        // A fitness that pulls toward a corner stresses the reflection.
        es.tell(pop.map((x) => x.reduce((s, v) => s + v, 0)));
        for (const v of es.mean()) expect(v >= 0 && v <= 1).toBe(true);
      }
    }
  });

  it('[TUN-003] the covariance stays symmetric positive definite after 100 updates', () => {
    for (const f of [sphere6, ellipsoid6, (x: number[]) => Math.sin(40 * x[0]!) + x[1]!]) {
      const es = new CmaEs({ dim: 6, sigma0: 0.3, seed: 11 });
      for (let g = 0; g < 100; g++) es.tell(es.ask().map((x) => -f(x)));
      const restored = roundTrip(es);
      for (const { C } of [es.toJSON(), restored.toJSON()]) {
        for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) expect(Math.abs(C[i]![j]! - C[j]![i]!)).toBeLessThan(1e-12);
        expect(cholesky(C)).toBe(true);
        for (const lambda of jacobiEigen(C).values) expect(lambda).toBeGreaterThan(0);
      }
    }
  });

  it('[TUN-003] equal fitness is deterministic and ranks in ask() order', () => {
    const run = (): { mean: number[]; pop: number[][]; es: CmaEs } => {
      const es = new CmaEs({ dim: 3, sigma0: 0.2, seed: 1 });
      const pop = es.ask();
      es.tell(pop.map(() => 0));
      return { mean: es.mean(), pop, es };
    };
    const a = run();
    const b = run();
    expect(a.es.toJSON()).toEqual(b.es.toJSON());
    expect(a.es.ask()).toEqual(b.es.ask());
    // With all fitnesses equal the parents are the first mu asked points, weighted by w.
    const { mu, w } = constants(3, a.pop.length);
    const expected = [0, 1, 2].map((j) => a.pop.slice(0, mu).reduce((s, x, i) => s + w[i]! * x[j]!, 0));
    expectClose(a.mean, expected);
  });

  it('[TUN-003] bad input and corrupted states are rejected with a clear error', () => {
    const es = new CmaEs({ dim: 3, sigma0: 0.3, seed: 1 });
    const pop = es.ask();
    expect(() => es.tell(pop.map(() => 0).slice(1))).toThrow();
    expect(() => es.tell(pop.map((_, i) => (i === 0 ? NaN : 0)))).toThrow(/NaN/);
    es.tell(pop.map(() => 0));
    expect(es.generation()).toBe(1);
    expect(() => es.tell([1])).toThrow(/ask/);
    expect(() => new CmaEs({ dim: 0, sigma0: 0.3, seed: 1 })).toThrow();
    expect(() => new CmaEs({ dim: 2, sigma0: 0, seed: 1 })).toThrow();
    expect(() => new CmaEs({ dim: 2, sigma0: 0.3, seed: 1, x0: [0.5] })).toThrow();
    expect(() => new CmaEs({ dim: 2, sigma0: 0.3, seed: 1, x0: [0.5, 1.5] })).toThrow();

    es.ask();
    const good = es.toJSON();
    const corrupt = (mutate: (s: CmaState) => void): void => {
      const s = JSON.parse(JSON.stringify(good)) as CmaState;
      mutate(s);
      expect(() => CmaEs.fromJSON(s)).toThrow(/corrupted state/);
    };
    corrupt((s) => (s.dim = 4));
    corrupt((s) => (s.popSize = 1));
    corrupt((s) => (s.sigma = -1));
    corrupt((s) => (s.sigma = Number.NaN));
    corrupt((s) => s.mean.pop());
    corrupt((s) => (s.mean[0] = 1.5));
    corrupt((s) => s.C.pop());
    corrupt((s) => s.B[0]!.pop());
    corrupt((s) => (s.D[1] = 0));
    corrupt((s) => (s.ps[0] = Number.POSITIVE_INFINITY));
    corrupt((s) => (s.pc = []));
    corrupt((s) => (s.gen = 1.5));
    corrupt((s) => (s.rng.s = Number.NaN));
    corrupt((s) => (s.pending = [[0.1, 0.2, 0.3]]));
    expect(() => CmaEs.fromJSON(null as unknown as CmaState)).toThrow(/corrupted state/);
    // A mean within 1e-12 outside the cube is floating-point noise, not corruption.
    const noisy = JSON.parse(JSON.stringify(good)) as CmaState;
    noisy.mean[0] = -1e-13;
    noisy.mean[1] = 1 + 1e-13;
    expect(CmaEs.fromJSON(noisy).mean().slice(0, 2)).toEqual([0, 1]);
  });

  it('[TUN-003] samples are the triangle-wave fold of the raw sample (reflection, not clamping)', () => {
    // Re-derive the raw samples m + sigma * z from an independent copy of the documented RNG (mulberry32 + Box-Muller);
    // with C = I the first generation is exactly x = 0.5 + sigma * z.
    let s = 5 >>> 0;
    let spare: number | null = null;
    const uniform = (): number => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const normal = (): number => {
      if (spare !== null) {
        const z = spare;
        spare = null;
        return z;
      }
      const r = Math.sqrt(-2 * Math.log(1 - uniform()));
      const u2 = uniform();
      spare = r * Math.sin(2 * Math.PI * u2);
      return r * Math.cos(2 * Math.PI * u2);
    };
    const fold = (v: number): number => Math.abs((((v + 1) % 2) + 2) % 2 - 1);
    const sigma0 = 3;
    const pop = new CmaEs({ dim: 3, sigma0, seed: 5 }).ask();
    let outside = 0;
    let differsFromClamp = 0;
    for (const x of pop)
      for (let r = 0; r < 3; r++) {
        const raw = 0.5 + sigma0 * normal();
        expect(Math.abs(x[r]! - fold(raw))).toBeLessThan(1e-12);
        if (raw < 0 || raw > 1) outside++;
        if (Math.abs(x[r]! - Math.min(1, Math.max(0, raw))) > 1e-9) differsFromClamp++;
      }
    expect(outside).toBeGreaterThan(10);
    expect(differsFromClamp).toBeGreaterThan(10);
  });

  it('[TUN-003] negative zero never appears in samples or in the serialised state', () => {
    const es = new CmaEs({ dim: 5, sigma0: 0.3, seed: 1, x0: [0, 0, 0, 0, 0] });
    for (let g = 0; g < 100; g++) {
      const pop = es.ask();
      expect(hasNegativeZero(pop)).toBe(false);
      es.tell(pop.map((x) => -x.reduce((t, v) => t + v * v, 0)));
      expect(hasNegativeZero(es.toJSON())).toBe(false);
    }
    // A state carrying -0 (e.g. produced by another build) is normalised on the way out.
    const st = es.toJSON();
    st.C[0]![1] = -0;
    st.pc[2] = -0;
    st.mean[0] = -0;
    expect(hasNegativeZero(st)).toBe(true);
    expect(hasNegativeZero(CmaEs.fromJSON(st).toJSON())).toBe(false);
  });

  it('[TUN-003] the h_sigma stall indicator uses the bias-corrected path length (hand-computed pc update)', () => {
    // Craft a state (dim 2, popSize 6, C = I, generation 0) whose p_sigma after the update has a chosen normalised length:
    //   ratio = ||ps'|| / sqrt(1 - (1 - cs)^(2 (gen + 1))) / chiN,  h_sigma = ratio < 1.4 + 2 / (n + 1) ? 1 : 0.
    // Then pc' = (1 - cc) pc + h_sigma sqrt(cc (2 - cc) mueff) yw is checked against the hand-computed value.
    const n = 2;
    const k = constants(n, 6);
    const threshold = 1.4 + 2 / (n + 1);
    for (const [ratio, hs] of [
      [1.8, 1], // correct exponent: h = 1; an exponent of (gen + 1) would inflate the ratio by sqrt(2 - cs) > threshold
      [3.5, 0],
    ] as const) {
      expect(hs).toBe(ratio < threshold ? 1 : 0);
      const base = new CmaEs({ dim: n, sigma0: 0.3, seed: 3, popSize: 6 });
      const pop = base.ask();
      const st = base.toJSON();
      const fit = [5, 4, 3, 2, 1, 0]; // pop order is the ranking
      const yw = [0, 0];
      for (let i = 0; i < k.mu; i++) for (let j = 0; j < n; j++) yw[j]! += (k.w[i]! * (pop[i]![j]! - st.mean[j]!)) / st.sigma;
      const norm1 = (1 - k.cs) ** 2;
      const target = ratio * k.chiN * Math.sqrt(1 - norm1); // wanted ||ps'|| at gen 0
      const csf = Math.sqrt(k.cs * (2 - k.cs) * k.mueff);
      st.ps = [0, 1].map((j) => ((j === 0 ? target : 0) - csf * yw[j]!) / (1 - k.cs));
      st.pc = [0.2, -0.1];
      const es = CmaEs.fromJSON(st);
      es.tell(fit);
      const ccf = Math.sqrt(k.cc * (2 - k.cc) * k.mueff);
      const expected = [0.2, -0.1].map((p, j) => (1 - k.cc) * p + hs * ccf * yw[j]!);
      expectClose(es.toJSON().pc, expected);
      // and ps' really has the intended norm
      expect(Math.abs(Math.hypot(...es.toJSON().ps) - target)).toBeLessThan(1e-9);
    }
  });

  it('[TUN-003] the in-file Jacobi solver reconstructs a symmetric matrix', () => {
    const a = [
      [4, 1, 0.5],
      [1, 3, 0.2],
      [0.5, 0.2, 1e-3],
    ];
    const { values, vectors } = jacobiEigen(a);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += vectors[i]![k]! * values[k]! * vectors[j]![k]!;
        expect(s).toBeCloseTo(a[i]![j]!, 12);
      }
  });
});

function sphere6(x: number[]): number {
  return x.reduce((s, v) => s + (v - 0.4) ** 2, 0);
}
function ellipsoid6(x: number[]): number {
  return x.reduce((s, v, i) => s + 1e4 ** (i / (x.length - 1)) * (v - 0.4) ** 2, 0);
}
