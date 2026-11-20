import { describe, expect, it } from 'vitest';
import { CmaEs, jacobiEigen, type CmaState } from '../src/tune/cmaes';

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

describe('CMA-ES core', () => {
  it('[TUN-003] minimises the sphere (dim 5) below 1e-6 within 300 generations', () => {
    const es = new CmaEs({ dim: 5, sigma0: 0.3, seed: 1 });
    const r = minimise(sphere, es, 300, 1e-6);
    expect(r.best).toBeLessThan(1e-6);
  });

  it('[TUN-003] minimises a 1e4-conditioned ellipsoid (dim 5) below 1e-3 within 500 generations', () => {
    const es = new CmaEs({ dim: 5, sigma0: 0.3, seed: 2 });
    const r = minimise(ellipsoid, es, 500, 1e-3);
    expect(r.best).toBeLessThan(1e-3);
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
      const { C } = es.toJSON();
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) expect(C[i]![j]).toBe(C[j]![i]);
      expect(cholesky(C)).toBe(true);
    }
  });

  it('[TUN-003] ties, equal fitness and bad input are handled', () => {
    const es = new CmaEs({ dim: 3, sigma0: 0.3, seed: 1 });
    const pop = es.ask();
    expect(() => es.tell(pop.map(() => 0).slice(1))).toThrow();
    es.tell(pop.map(() => 0));
    expect(es.generation()).toBe(1);
    expect(() => es.tell([1])).toThrow(/ask/);
    expect(() => new CmaEs({ dim: 0, sigma0: 0.3, seed: 1 })).toThrow();
    expect(() => new CmaEs({ dim: 2, sigma0: 0, seed: 1 })).toThrow();
    expect(() => new CmaEs({ dim: 2, sigma0: 0.3, seed: 1, x0: [0.5] })).toThrow();
    expect(() => new CmaEs({ dim: 2, sigma0: 0.3, seed: 1, x0: [0.5, 1.5] })).toThrow();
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
