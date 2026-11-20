/**
 * (mu/mu_w, lambda)-CMA-ES with an ask/tell interface (TUN-003), after Hansen, "The CMA Evolution Strategy: A Tutorial".
 *
 * Conventions:
 * - The search space is the unit cube [0,1]^dim.
 * - The core MAXIMISES the fitness passed to `tell` (higher is better). A caller minimising f tells it -f.
 * - Boundary handling: every sample is REFLECTED into [0,1] (a triangle-wave fold, so the result is always in the cube).
 *   The reflected point is the one `ask()` returns and therefore the one evaluated. The update is Lamarckian: it uses the
 *   evaluated point, i.e. y_i = (x_i - m) / sigma with x_i the reflected sample. Consequences: the mean (a convex
 *   combination of evaluated points) always stays in the cube, the step-size path is consistent with the real mean shift
 *   even for a huge sigma0, and sigma shrinks by itself when the distribution overhangs a bound.
 * - Randomness: own mulberry32 generator and Box-Muller normals; never Math.random. The generator state (including the
 *   cached second Box-Muller deviate) is part of the serialised state, so `fromJSON` continues bit-identically
 *   (JSON number text round-trips IEEE doubles exactly).
 * - The eigen-decomposition C = B diag(D^2) B^T is done by the in-file cyclic Jacobi solver, once per generation.
 */

export interface CmaState {
  version: 1;
  dim: number;
  popSize: number;
  seed: number;
  mean: number[];
  sigma: number;
  /** Covariance matrix (symmetric, row-major). */
  C: number[][];
  /** Eigenvectors of C (columns) and the square roots of its eigenvalues, kept so a restore does not recompute them. */
  B: number[][];
  D: number[];
  /** Evolution paths for step-size control (ps) and for the rank-one update (pc). */
  ps: number[];
  pc: number[];
  gen: number;
  rng: { s: number; spare: number | null };
  /** Evaluated population handed out by `ask()` and not yet told; null between `tell` and `ask`. */
  pending: number[][] | null;
}

/** mulberry32 plus Box-Muller; the whole state is two JSON-safe values. */
class Rng {
  constructor(
    public s: number,
    public spare: number | null = null,
  ) {}

  uniform(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  normal(): number {
    if (this.spare !== null) {
      const z = this.spare;
      this.spare = null;
      return z;
    }
    const u1 = 1 - this.uniform(); // (0, 1]
    const u2 = this.uniform();
    const r = Math.sqrt(-2 * Math.log(u1));
    this.spare = r * Math.sin(2 * Math.PI * u2);
    return r * Math.cos(2 * Math.PI * u2);
  }
}

/** Cyclic Jacobi eigenvalue algorithm for a symmetric matrix. Eigenvectors are the columns of `vectors`. */
export function jacobiEigen(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length;
  const a = matrix.map((r) => r.slice());
  const v: number[][] = a.map((_, i) => a.map((__, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 64; sweep++) {
    let off = 0;
    let diag = 0;
    for (let i = 0; i < n; i++) {
      diag += a[i]![i]! ** 2;
      for (let j = i + 1; j < n; j++) off += a[i]![j]! ** 2;
    }
    if (off <= 1e-30 * diag || off === 0) break;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p]![q]!;
        if (apq === 0) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = c * akp - s * akq;
          a[k]![q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = c * apk - s * aqk;
          a[q]![k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((r, i) => r[i]!), vectors: v };
}

/** Fold any real onto [0,1] by reflection at both bounds (triangle wave of period 2). */
function reflect(x: number): number {
  let r = x % 2;
  if (r < 0) r += 2;
  if (r > 1) r = 2 - r;
  return (r < 0 ? 0 : r > 1 ? 1 : r) + 0; // + 0 turns -0 into 0
}

const norm = (v: number[]): number => Math.sqrt(v.reduce((s, e) => s + e * e, 0));

/** Strategy constants derived from (dim, popSize); recomputed on restore, they are pure functions of those two. */
export function constants(n: number, lambda: number) {
  const mu = Math.floor(lambda / 2);
  const raw = Array.from({ length: mu }, (_, i) => Math.log(mu + 0.5) - Math.log(i + 1));
  const sum = raw.reduce((s, w) => s + w, 0);
  const w = raw.map((x) => x / sum);
  const mueff = 1 / w.reduce((s, x) => s + x * x, 0);
  const cs = (mueff + 2) / (n + mueff + 5);
  const ds = 1 + 2 * Math.max(0, Math.sqrt((mueff - 1) / (n + 1)) - 1) + cs;
  const cc = (4 + mueff / n) / (n + 4 + (2 * mueff) / n);
  const c1 = 2 / ((n + 1.3) ** 2 + mueff);
  const cmu = Math.min(1 - c1, (2 * (mueff - 2 + 1 / mueff)) / ((n + 2) ** 2 + mueff));
  // E||N(0,I)||
  const chiN = Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n));
  return { mu, w, mueff, cs, ds, cc, c1, cmu, chiN };
}

/** Normalise -0 to 0 so serialised and restored states compare equal. */
const nz = (v: number): number => v + 0;

function validateState(s: CmaState): void {
  const bad = (what: string): never => {
    throw new Error(`CmaEs.fromJSON: corrupted state (${what})`);
  };
  if (!s || typeof s !== 'object') return bad('not an object');
  if (s.version !== 1) throw new Error(`CmaEs: unsupported state version ${String(s.version)}`);
  const fin = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  const vec = (v: unknown, len: number): boolean => Array.isArray(v) && v.length === len && v.every(fin);
  const mat = (v: unknown, r: number, c: number): boolean => Array.isArray(v) && v.length === r && v.every((row) => vec(row, c));
  if (!Number.isInteger(s.dim) || s.dim < 1) return bad('dim');
  if (!Number.isInteger(s.popSize) || s.popSize < 2) return bad('popSize');
  if (!fin(s.seed)) return bad('seed');
  if (!fin(s.sigma) || !(s.sigma > 0)) return bad('sigma');
  if (!Number.isInteger(s.gen) || s.gen < 0) return bad('gen');
  if (!vec(s.mean, s.dim) || s.mean.some((v) => v < -1e-12 || v > 1 + 1e-12)) return bad('mean');
  if (!mat(s.C, s.dim, s.dim)) return bad('C');
  if (!mat(s.B, s.dim, s.dim)) return bad('B');
  if (!vec(s.D, s.dim) || s.D.some((v) => !(v > 0))) return bad('D');
  if (!vec(s.ps, s.dim)) return bad('ps');
  if (!vec(s.pc, s.dim)) return bad('pc');
  if (!s.rng || !fin(s.rng.s) || !(s.rng.spare === null || fin(s.rng.spare))) return bad('rng');
  if (s.pending !== null && !mat(s.pending, s.popSize, s.dim)) return bad('pending');
}

const zeros = (n: number): number[] => new Array<number>(n).fill(0);
const identity = (n: number): number[][] => Array.from({ length: n }, (_, i) => zeros(n).map((_, j) => (i === j ? 1 : 0)));

export class CmaEs {
  private readonly n: number;
  private readonly lambda: number;
  private readonly seed: number;
  private readonly k: ReturnType<typeof constants>;
  private m: number[];
  private sig: number;
  private C: number[][];
  private B: number[][];
  private D: number[];
  private ps: number[];
  private pc: number[];
  private gen: number;
  private rng: Rng;
  private pending: number[][] | null;

  constructor(o: { dim: number; sigma0: number; popSize?: number; seed: number; x0?: number[] }) {
    if (!Number.isInteger(o.dim) || o.dim < 1) throw new Error('CmaEs: dim must be a positive integer');
    if (!(o.sigma0 > 0) || !Number.isFinite(o.sigma0)) throw new Error('CmaEs: sigma0 must be positive and finite');
    const lambda = o.popSize ?? 4 + Math.floor(3 * Math.log(o.dim));
    if (!Number.isInteger(lambda) || lambda < 2) throw new Error('CmaEs: popSize must be an integer >= 2');
    const x0 = o.x0 ?? new Array<number>(o.dim).fill(0.5);
    if (x0.length !== o.dim) throw new Error('CmaEs: x0 must have dim entries');
    if (x0.some((v) => !(v >= 0 && v <= 1))) throw new Error('CmaEs: x0 must lie in [0, 1]');
    this.n = o.dim;
    this.lambda = lambda;
    this.seed = o.seed;
    this.k = constants(o.dim, lambda);
    this.m = x0.slice();
    this.sig = o.sigma0;
    this.C = identity(o.dim);
    this.B = identity(o.dim);
    this.D = new Array<number>(o.dim).fill(1);
    this.ps = zeros(o.dim);
    this.pc = zeros(o.dim);
    this.gen = 0;
    this.rng = new Rng(o.seed >>> 0);
    this.pending = null;
  }

  /** Samples lambda points, reflected into [0,1]. Calling it again before `tell` discards the previous population. */
  ask(): number[][] {
    const { n, B, D } = this;
    const pop: number[][] = [];
    for (let i = 0; i < this.lambda; i++) {
      const dz = Array.from({ length: n }, (_, j) => D[j]! * this.rng.normal());
      const x = new Array<number>(n);
      for (let r = 0; r < n; r++) {
        let y = 0;
        for (let j = 0; j < n; j++) y += B[r]![j]! * dz[j]!;
        x[r] = reflect(this.m[r]! + this.sig * y);
      }
      pop.push(x);
    }
    this.pending = pop;
    return pop.map((x) => x.slice());
  }

  /** `fitness[i]` belongs to the i-th point of the last `ask()`; HIGHER IS BETTER. */
  tell(fitness: number[]): void {
    const pop = this.pending;
    if (!pop) throw new Error('CmaEs: tell() called without a preceding ask()');
    if (fitness.length !== pop.length) throw new Error(`CmaEs: expected ${pop.length} fitness values, got ${fitness.length}`);
    if (fitness.some((f) => Number.isNaN(f))) throw new Error('CmaEs: NaN fitness');
    const { n, k, B, D } = this;
    // Descending fitness; stable, so ties keep ask() order (deterministic).
    const order = fitness.map((_, i) => i).sort((a, b) => fitness[b]! - fitness[a]! || a - b);
    const y: number[][] = order.slice(0, k.mu).map((i) => pop[i]!.map((v, j) => (v - this.m[j]!) / this.sig));
    const yw = zeros(n);
    y.forEach((yi, i) => yi.forEach((v, j) => (yw[j]! += k.w[i]! * v)));

    // C^{-1/2} yw = B diag(1/D) B^T yw
    const bty = zeros(n);
    for (let j = 0; j < n; j++) for (let r = 0; r < n; r++) bty[j]! += B[r]![j]! * yw[r]!;
    const invSqrt = zeros(n);
    for (let r = 0; r < n; r++) for (let j = 0; j < n; j++) invSqrt[r]! += (B[r]![j]! * bty[j]!) / D[j]!;

    // The mean is a convex combination of in-cube points, but rounding can push it a few ulp outside; clamp it.
    for (let j = 0; j < n; j++) this.m[j] = nz(Math.min(1, Math.max(0, this.m[j]! + this.sig * yw[j]!)));
    const csf = Math.sqrt(k.cs * (2 - k.cs) * k.mueff);
    this.ps = this.ps.map((p, j) => (1 - k.cs) * p + csf * invSqrt[j]!);
    const psn = norm(this.ps);
    const hs = psn / Math.sqrt(1 - (1 - k.cs) ** (2 * (this.gen + 1))) / k.chiN < 1.4 + 2 / (n + 1) ? 1 : 0;
    const ccf = Math.sqrt(k.cc * (2 - k.cc) * k.mueff);
    this.pc = this.pc.map((p, j) => (1 - k.cc) * p + hs * ccf * yw[j]!);

    const keep = 1 - k.c1 - k.cmu;
    const stall = (1 - hs) * k.cc * (2 - k.cc);
    const C = this.C;
    for (let r = 0; r < n; r++) {
      for (let c = r; c < n; c++) {
        let rankMu = 0;
        for (let i = 0; i < y.length; i++) rankMu += k.w[i]! * y[i]![r]! * y[i]![c]!;
        const v = keep * C[r]![c]! + k.c1 * (this.pc[r]! * this.pc[c]! + stall * C[r]![c]!) + k.cmu * rankMu;
        C[r]![c] = v;
        C[c]![r] = v; // exact symmetry by construction
      }
    }
    this.sig *= Math.exp((k.cs / k.ds) * (psn / k.chiN - 1));
    this.gen++;
    this.pending = null;
    this.decompose();
  }

  mean(): number[] {
    return this.m.slice();
  }

  sigma(): number {
    return this.sig;
  }

  generation(): number {
    return this.gen;
  }

  toJSON(): CmaState {
    const copy = (a: number[][]): number[][] => a.map((r) => r.map(nz));
    const vec = (a: number[]): number[] => a.map(nz);
    return {
      version: 1,
      dim: this.n,
      popSize: this.lambda,
      seed: this.seed,
      mean: vec(this.m),
      sigma: this.sig,
      C: copy(this.C),
      B: copy(this.B),
      D: vec(this.D),
      ps: vec(this.ps),
      pc: vec(this.pc),
      gen: this.gen,
      rng: { s: this.rng.s, spare: this.rng.spare },
      pending: this.pending ? copy(this.pending) : null,
    };
  }

  static fromJSON(s: CmaState): CmaEs {
    validateState(s);
    const es = new CmaEs({ dim: s.dim, sigma0: s.sigma, popSize: s.popSize, seed: s.seed });
    const copy = (a: number[][]): number[][] => a.map((r) => r.slice());
    // A mean a few ulp outside the cube (floating point) is accepted and clamped, like `tell` does.
    es.m = s.mean.map((v) => Math.min(1, Math.max(0, v)));
    es.sig = s.sigma;
    es.C = copy(s.C);
    es.B = copy(s.B);
    es.D = s.D.slice();
    es.ps = s.ps.slice();
    es.pc = s.pc.slice();
    es.gen = s.gen;
    es.rng = new Rng(s.rng.s, s.rng.spare);
    es.pending = s.pending ? copy(s.pending) : null;
    return es;
  }

  private decompose(): void {
    const { values, vectors } = jacobiEigen(this.C);
    // Floor tiny / negative eigenvalues (rounding) so the sampling transform stays finite: condition capped at 1e14.
    const floor = Math.max(...values) * 1e-14;
    this.B = vectors;
    this.D = values.map((l) => Math.sqrt(Math.max(l, floor, 1e-300)));
  }
}
