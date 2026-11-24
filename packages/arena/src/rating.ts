/**
 * Bradley-Terry rating with a per-scenario side term, plus Wilson and bootstrap intervals.
 *
 * Model (logit scale):
 *   logit P(A wins) = r_{A,c,sA} - r_{B,c,sB} + h_{c,sA}
 *   r_{i,c,s}       = r_i + delta_{i,c} + eta_{i,c,s}
 *   h_{c,s}         = +h_c for the alphabetically first side of the pairing, -h_c for the second.
 *
 * Ridge penalty on delta, eta and (more lightly) h; the anchor bot has r = 0 and no penalty.
 * Sides are per scenario: each scenario has its own sorted side list, and h_c is +h_c for the first
 * side and -h_c for the second of THAT scenario. For identification, eta is constrained to sum to
 * zero over the bots present in each (scenario, side) group, so the common side effect lives only
 * in h and eta holds bot-specific deviations (h then does not depend on how many bots there are).
 * The negative log-likelihood is fitted on aggregated (scenario, A, sideA, B, sideB) cells with
 * L-BFGS, which needs only gradients (no dense Hessian), so the cost is O(cells) per iteration.
 */

export interface RatedGame {
  scenarioId: string;
  botA: string;
  sideA: string;
  botB: string;
  sideB: string;
  scoreA: 0 | 1;
}

export interface BtOptions {
  ridge: number;
  anchor: string;
}

export interface BtFit {
  /** Global strength r_i per bot (anchor is exactly 0). */
  global: Record<string, number>;
  /** r_i + delta_{i,c} per scenario and bot. */
  perScenario: Record<string, Record<string, number>>;
  /** r_{i,c,s} per scenario, bot and side; only the sides that occur in that scenario. */
  perScenarioSide: Record<string, Record<string, Record<string, number>>>;
  /** h_{c,s} per scenario and side of that scenario (+h_c for its first side alphabetically, -h_c for the second). */
  sideAdvantage: Record<string, Record<string, number>>;
  /** Optimiser outcome; a non-converged fit is still returned, so callers should check it. */
  diagnostics: BtDiagnostics;
}

export interface BtDiagnostics {
  /** True when the final gradient infinity norm is below 1e-4. */
  converged: boolean;
  iterations: number;
  gradNorm: number;
}

export interface BtCi {
  global: Record<string, [number, number]>;
  perScenarioSide: Record<string, Record<string, Record<string, [number, number]>>>;
  /** Intervals of the caller's statistic, from the same resamples; present only when a statistic was passed. */
  statistic?: Record<string, [number, number]>;
}

/** The default strength of the ridge prior (logit scale). */
export const DEFAULT_RIDGE = 0.5;

const DEFAULT_OPTIONS: BtOptions = { ridge: DEFAULT_RIDGE, anchor: 'random' };

/**
 * Non-anchor global strengths get a very weak ridge (this fraction of `ridge`) purely so that a
 * bot winning every game against its opponents has a finite rating. It is negligible against any
 * realistic amount of data.
 */
const WEAK_RIDGE_FACTOR = 1e-2;

/** The side term h is penalised more lightly than delta and eta (fraction of `ridge`). */
const H_RIDGE_FACTOR = 0.2;

/** Wilson score interval for a binomial proportion. For n <= 0 it returns the vacuous `{ p: 0, lo: 0, hi: 1 }`. */
export function wilson(wins: number, n: number, z = 1.96): { p: number; lo: number; hi: number } {
  if (n <= 0) return { p: 0, lo: 0, hi: 1 };
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  const lo = wins <= 0 ? 0 : Math.max(0, center - margin);
  const hi = wins >= n ? 1 : Math.min(1, center + margin);
  return { p, lo, hi };
}

/** Converts a logit-scale rating to the Elo scale (0 -> 1000). */
export function toElo(r: number): number {
  return 1000 + (400 / Math.LN10) * r;
}

/** Aggregated games of one (scenario, A, sideA, B, sideB) cell, as parameter indices. */
interface Cell {
  /** Parameter indices contributing +1 (A side) and -1 (B side) to the logit. */
  plus: number[];
  minus: number[];
  /** Index of h_c and its sign (+1, -1 or 0). */
  hIdx: number;
  hSign: number;
  n: number;
  wins: number;
}

/** Index layout shared by the full fit and every bootstrap refit. */
interface Layout {
  bots: string[];
  scenarios: string[];
  /** Sorted side names per scenario (same order as `scenarios`). */
  scenarioSides: string[][];
  /** Parameter indices of the eta values summing to zero: one group per (scenario, side). */
  etaGroups: number[][];
  anchorIdx: number;
  nParams: number;
  rIdx: (bot: number) => number;
  deltaIdx: (bot: number, scenario: number) => number;
  etaIdx: (bot: number, scenario: number, side: number) => number;
  hIdx: (scenario: number) => number;
  /** Ridge weight per parameter (0 for the anchor). */
  penalty: Float64Array;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function buildLayout(games: RatedGame[], opts: BtOptions): Layout {
  const bots = sortedUnique(games.flatMap((g) => [g.botA, g.botB]));
  const scenarios = sortedUnique(games.map((g) => g.scenarioId));
  const botIdx = new Map(bots.map((b, i) => [b, i]));
  const scIdx = new Map(scenarios.map((c, i) => [c, i]));
  const sideSets: Set<string>[] = scenarios.map(() => new Set<string>());
  for (const g of games) {
    const set = sideSets[scIdx.get(g.scenarioId) ?? -1];
    set?.add(g.sideA);
    set?.add(g.sideB);
  }
  const scenarioSides = sideSets.map((set) => sortedUnique(set));
  const anchorIdx = bots.indexOf(opts.anchor);
  if (anchorIdx < 0) throw new Error(`anchor bot "${opts.anchor}" does not appear in the games`);
  const nb = bots.length;
  const nc = scenarios.length;
  const rBase = 0;
  const deltaBase = rBase + nb;
  const etaBase = deltaBase + nb * nc;
  const etaOffset: number[] = [];
  let etaCount = 0;
  for (const sides of scenarioSides) {
    etaOffset.push(etaBase + etaCount);
    etaCount += nb * sides.length;
  }
  const hBase = etaBase + etaCount;
  const nParams = hBase + nc;
  const etaIdx = (b: number, c: number, s: number): number =>
    (etaOffset[c] ?? 0) + b * (scenarioSides[c]?.length ?? 0) + s;

  // Zero-sum groups of eta: the bots that actually play side s in scenario c.
  const present = new Map<string, Set<number>>();
  for (const g of games) {
    const c = scIdx.get(g.scenarioId) ?? 0;
    for (const [bot, side] of [
      [g.botA, g.sideA],
      [g.botB, g.sideB],
    ] as const) {
      const s = scenarioSides[c]?.indexOf(side) ?? 0;
      const key = `${c}|${s}`;
      let set = present.get(key);
      if (!set) present.set(key, (set = new Set<number>()));
      set.add(botIdx.get(bot) ?? 0);
    }
  }
  const etaGroups: number[][] = [];
  for (const key of [...present.keys()].sort()) {
    const [c, s] = key.split('|').map(Number) as [number, number];
    const members = [...(present.get(key) ?? [])].sort((a, b) => a - b);
    etaGroups.push(members.map((b) => etaIdx(b, c, s)));
  }

  const penalty = new Float64Array(nParams);
  for (let i = 0; i < nb; i++) penalty[rBase + i] = i === anchorIdx ? 0 : opts.ridge * WEAK_RIDGE_FACTOR;
  for (let j = deltaBase; j < hBase; j++) penalty[j] = opts.ridge;
  for (let j = hBase; j < nParams; j++) penalty[j] = opts.ridge * H_RIDGE_FACTOR;
  return {
    bots,
    scenarios,
    scenarioSides,
    etaGroups,
    anchorIdx,
    nParams,
    rIdx: (b) => rBase + b,
    deltaIdx: (b, c) => deltaBase + b * nc + c,
    etaIdx,
    hIdx: (c) => hBase + c,
    penalty,
  };
}

function buildCells(games: RatedGame[], layout: Layout): Cell[] {
  const botIdx = new Map(layout.bots.map((b, i) => [b, i]));
  const scIdx = new Map(layout.scenarios.map((c, i) => [c, i]));
  const byKey = new Map<string, Cell>();
  for (const g of games) {
    const a = botIdx.get(g.botA);
    const b = botIdx.get(g.botB);
    const c = scIdx.get(g.scenarioId);
    const sides = c === undefined ? undefined : layout.scenarioSides[c];
    const sa = sides?.indexOf(g.sideA) ?? -1;
    const sb = sides?.indexOf(g.sideB) ?? -1;
    if (a === undefined || b === undefined || c === undefined || sa < 0 || sb < 0) {
      throw new Error('game refers to a bot, scenario or side outside the fitted layout');
    }
    const key = `${c}|${a}|${sa}|${b}|${sb}`;
    let cell = byKey.get(key);
    if (!cell) {
      const hSign = g.sideA < g.sideB ? 1 : g.sideA > g.sideB ? -1 : 0;
      cell = {
        plus: [layout.rIdx(a), layout.deltaIdx(a, c), layout.etaIdx(a, c, sa)],
        minus: [layout.rIdx(b), layout.deltaIdx(b, c), layout.etaIdx(b, c, sb)],
        hIdx: layout.hIdx(c),
        hSign,
        n: 0,
        wins: 0,
      };
      byKey.set(key, cell);
    }
    cell.n += 1;
    cell.wins += g.scoreA;
  }
  return [...byKey.values()];
}

/** Penalised negative log-likelihood and gradient; writes the gradient into `grad`. */
function objective(theta: Float64Array, grad: Float64Array, cells: Cell[], layout: Layout): number {
  grad.fill(0);
  let f = 0;
  for (const cell of cells) {
    let z = cell.hSign * (theta[cell.hIdx] ?? 0);
    for (const j of cell.plus) z += theta[j] ?? 0;
    for (const j of cell.minus) z -= theta[j] ?? 0;
    // n*log(1+e^z) - wins*z, evaluated stably.
    f += cell.n * (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))) - cell.wins * z;
    const p = 1 / (1 + Math.exp(-z));
    const g = cell.n * p - cell.wins;
    for (const j of cell.plus) grad[j] = (grad[j] ?? 0) + g;
    for (const j of cell.minus) grad[j] = (grad[j] ?? 0) - g;
    if (cell.hSign !== 0) grad[cell.hIdx] = (grad[cell.hIdx] ?? 0) + cell.hSign * g;
  }
  const { penalty } = layout;
  for (let j = 0; j < theta.length; j++) {
    const w = penalty[j] ?? 0;
    const t = theta[j] ?? 0;
    f += 0.5 * w * t * t;
    grad[j] = (grad[j] ?? 0) + w * t;
  }
  grad[layout.rIdx(layout.anchorIdx)] = 0;
  projectEta(grad, layout);
  return f;
}

/** Projects `vec` onto the zero-sum constraint of every eta group (centres each group in place). */
function projectEta(vec: Float64Array, layout: Layout): void {
  for (const group of layout.etaGroups) {
    let sum = 0;
    for (const j of group) sum += vec[j] ?? 0;
    const mean = sum / group.length;
    for (const j of group) vec[j] = (vec[j] ?? 0) - mean;
  }
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
  return s;
}

function infNorm(a: Float64Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] ?? 0));
  return m;
}

const LBFGS_MEMORY = 12;
const MAX_ITERATIONS = 3000;
const GRADIENT_TOLERANCE = 1e-7;
/** A fit whose final gradient norm is below this counts as converged (flag only). */
const CONVERGED_GRADIENT = 1e-4;

/** Deterministic L-BFGS with an Armijo backtracking line search; minimises in place from `theta`. */
function minimise(theta: Float64Array, cells: Cell[], layout: Layout): BtDiagnostics {
  const n = theta.length;
  const grad = new Float64Array(n);
  const trialGrad = new Float64Array(n);
  const trial = new Float64Array(n);
  const dir = new Float64Array(n);
  const sHist: Float64Array[] = [];
  const yHist: Float64Array[] = [];
  const rhoHist: number[] = [];
  let f = objective(theta, grad, cells, layout);
  const finish = (iterations: number): BtDiagnostics => {
    const gradNorm = infNorm(grad);
    return { converged: gradNorm < CONVERGED_GRADIENT, iterations, gradNorm };
  };

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    if (infNorm(grad) < GRADIENT_TOLERANCE) return finish(iter);

    // Two-loop recursion for the search direction d = -H g.
    dir.set(grad);
    const alphas = new Array<number>(sHist.length).fill(0);
    for (let k = sHist.length - 1; k >= 0; k--) {
      const s = sHist[k]!;
      const y = yHist[k]!;
      const a = (rhoHist[k] ?? 0) * dot(s, dir);
      alphas[k] = a;
      for (let i = 0; i < n; i++) dir[i] = (dir[i] ?? 0) - a * (y[i] ?? 0);
    }
    if (sHist.length > 0) {
      const last = sHist.length - 1;
      const gamma = dot(sHist[last]!, yHist[last]!) / dot(yHist[last]!, yHist[last]!);
      for (let i = 0; i < n; i++) dir[i] = (dir[i] ?? 0) * gamma;
    }
    for (let k = 0; k < sHist.length; k++) {
      const s = sHist[k]!;
      const y = yHist[k]!;
      const b = (rhoHist[k] ?? 0) * dot(y, dir);
      const a = alphas[k] ?? 0;
      for (let i = 0; i < n; i++) dir[i] = (dir[i] ?? 0) + (a - b) * (s[i] ?? 0);
    }
    for (let i = 0; i < n; i++) dir[i] = -(dir[i] ?? 0);

    let slope = dot(grad, dir);
    if (!(slope < 0)) {
      // Not a descent direction (numerical trouble): reset to steepest descent.
      sHist.length = 0;
      yHist.length = 0;
      rhoHist.length = 0;
      for (let i = 0; i < n; i++) dir[i] = -(grad[i] ?? 0);
      slope = -dot(grad, grad);
    }

    // First step (no curvature info yet) is scaled to a unit-length move.
    let step = sHist.length === 0 ? Math.min(1, 1 / Math.sqrt(dot(grad, grad))) : 1;
    let fTrial = f;
    let accepted = false;
    for (let ls = 0; ls < 60; ls++) {
      for (let i = 0; i < n; i++) trial[i] = (theta[i] ?? 0) + step * (dir[i] ?? 0);
      fTrial = objective(trial, trialGrad, cells, layout);
      if (fTrial <= f + 1e-4 * step * slope) {
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted) return finish(iter);

    const s = new Float64Array(n);
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      s[i] = (trial[i] ?? 0) - (theta[i] ?? 0);
      y[i] = (trialGrad[i] ?? 0) - (grad[i] ?? 0);
    }
    const sy = dot(s, y);
    if (sy > 1e-12) {
      sHist.push(s);
      yHist.push(y);
      rhoHist.push(1 / sy);
      if (sHist.length > LBFGS_MEMORY) {
        sHist.shift();
        yHist.shift();
        rhoHist.shift();
      }
    }
    theta.set(trial);
    grad.set(trialGrad);
    const improvement = f - fTrial;
    f = fTrial;
    if (improvement >= 0 && improvement < 1e-14 * Math.max(1, Math.abs(f)) && infNorm(grad) < CONVERGED_GRADIENT) {
      return finish(iter + 1);
    }
  }
  return finish(MAX_ITERATIONS);
}

function toFit(theta: Float64Array, layout: Layout, diagnostics: BtDiagnostics): BtFit {
  const { bots, scenarios, scenarioSides } = layout;
  const global: Record<string, number> = {};
  const perScenario: Record<string, Record<string, number>> = {};
  const perScenarioSide: Record<string, Record<string, Record<string, number>>> = {};
  const sideAdvantage: Record<string, Record<string, number>> = {};
  bots.forEach((bot, b) => {
    global[bot] = b === layout.anchorIdx ? 0 : (theta[layout.rIdx(b)] ?? 0);
  });
  scenarios.forEach((scenario, c) => {
    const sides = scenarioSides[c] ?? [];
    const ps: Record<string, number> = {};
    const pss: Record<string, Record<string, number>> = {};
    bots.forEach((bot, b) => {
      const base = (global[bot] ?? 0) + (theta[layout.deltaIdx(b, c)] ?? 0);
      ps[bot] = base;
      const bySide: Record<string, number> = {};
      sides.forEach((side, s) => {
        bySide[side] = base + (theta[layout.etaIdx(b, c, s)] ?? 0);
      });
      pss[bot] = bySide;
    });
    perScenario[scenario] = ps;
    perScenarioSide[scenario] = pss;
    const h = theta[layout.hIdx(c)] ?? 0;
    const adv: Record<string, number> = {};
    sides.forEach((side, s) => {
      adv[side] = s === 0 ? h : s === 1 ? -h : 0;
    });
    sideAdvantage[scenario] = adv;
  });
  return { global, perScenario, perScenarioSide, sideAdvantage, diagnostics };
}

function resolveOptions(opts?: Partial<BtOptions>): BtOptions {
  return { ...DEFAULT_OPTIONS, ...opts };
}

/**
 * Fits the penalised Bradley-Terry model with a side term. Deterministic.
 *
 * Throws if `opts.anchor` (default 'random') does not appear in the games, so callers must filter
 * or catch. A non-converged fit is not an error: check `diagnostics.converged` on the result.
 */
export function fitBradleyTerry(games: RatedGame[], opts?: Partial<BtOptions>): BtFit {
  const options = resolveOptions(opts);
  const layout = buildLayout(games, options);
  const cells = buildCells(games, layout);
  const theta = new Float64Array(layout.nParams);
  const diagnostics = minimise(theta, cells, layout);
  return toFit(theta, layout, diagnostics);
}

/** The seed of the bootstrap when the caller names none. */
export const DEFAULT_BOOTSTRAP_SEED = 1;

/** mulberry32: small seeded RNG so the bootstrap is reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Linear-interpolated percentile of an ascending-sorted array, q in [0, 1]. */
function percentile(sorted: number[], q: number): number {
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

/** The 2.5 / 97.5 percentile interval of resampled values, widened to contain the point estimate. */
function percentileInterval(samples: number[], pointValue: number): [number, number] {
  const values = [...samples].sort((a, b) => a - b);
  if (values.length === 0) return [pointValue, pointValue];
  return [Math.min(percentile(values, 0.025), pointValue), Math.max(percentile(values, 0.975), pointValue)];
}

/**
 * Percentile bootstrap (2.5 / 97.5) over games. Each resample is refitted from the point
 * estimate (warm start) on the layout of the full data set, so a resample that misses a bot
 * still yields a rating for it (shrunk to the prior). Intervals are widened, if needed, to
 * contain the point estimate, so shrinkage-bias or exclusion signals (a point estimate outside the
 * raw percentile interval) are hidden by design. An optional `statistic` of the fit gets intervals from the
 * same resamples (key `statistic` of the result), by the same rule.
 */
export function bootstrapBt(
  games: RatedGame[],
  opts?: Partial<BtOptions>,
  resamples = 100,
  seed = DEFAULT_BOOTSTRAP_SEED,
  statistic?: (fit: BtFit) => Record<string, number>,
): BtCi {
  const options = resolveOptions(opts);
  const layout = buildLayout(games, options);
  const warm = fitTheta(games, layout);
  const point = toFit(warm.theta, layout, warm.diagnostics);
  const rand = mulberry32(seed);
  const samples: BtFit[] = [];
  for (let k = 0; k < resamples; k++) {
    const resample: RatedGame[] = new Array<RatedGame>(games.length);
    for (let i = 0; i < games.length; i++) resample[i] = games[Math.floor(rand() * games.length)]!;
    const theta = Float64Array.from(warm.theta);
    const diagnostics = minimise(theta, buildCells(resample, layout), layout);
    samples.push(toFit(theta, layout, diagnostics));
  }

  const interval = (pick: (fit: BtFit) => number, pointValue: number): [number, number] =>
    percentileInterval(samples.map(pick), pointValue);

  const global: Record<string, [number, number]> = {};
  for (const bot of layout.bots) {
    global[bot] = interval((f) => f.global[bot] ?? 0, point.global[bot] ?? 0);
  }
  const perScenarioSide: Record<string, Record<string, Record<string, [number, number]>>> = {};
  for (const c of layout.scenarios) {
    const byBot: Record<string, Record<string, [number, number]>> = {};
    for (const bot of layout.bots) {
      const bySide: Record<string, [number, number]> = {};
      for (const side of layout.scenarioSides[layout.scenarios.indexOf(c)] ?? []) {
        bySide[side] = interval(
          (f) => f.perScenarioSide[c]?.[bot]?.[side] ?? 0,
          point.perScenarioSide[c]?.[bot]?.[side] ?? 0,
        );
      }
      byBot[bot] = bySide;
    }
    perScenarioSide[c] = byBot;
  }
  if (statistic === undefined) return { global, perScenarioSide };
  // The hook only reads the fits already made: the random stream and the refits are the same with or without it.
  const pointStat = statistic(point);
  const sampleStats = samples.map((f) => statistic(f));
  const stat: Record<string, [number, number]> = {};
  for (const name of Object.keys(pointStat)) {
    stat[name] = percentileInterval(sampleStats.map((s) => s[name] ?? 0), pointStat[name] ?? 0);
  }
  return { global, perScenarioSide, statistic: stat };
}

function fitTheta(games: RatedGame[], layout: Layout): { theta: Float64Array; diagnostics: BtDiagnostics } {
  const theta = new Float64Array(layout.nParams);
  const diagnostics = minimise(theta, buildCells(games, layout), layout);
  return { theta, diagnostics };
}

/**
 * Test helper: maximum relative error between the analytic gradient and central finite differences
 * along random directions (inside the zero-sum eta subspace) at a random feasible point.
 */
export function checkBtGradient(games: RatedGame[], opts?: Partial<BtOptions>, seed = 1): number {
  const layout = buildLayout(games, resolveOptions(opts));
  const cells = buildCells(games, layout);
  const rand = mulberry32(seed);
  const randomVec = (scale: number): Float64Array => {
    const v = new Float64Array(layout.nParams);
    for (let j = 0; j < v.length; j++) v[j] = (rand() - 0.5) * scale;
    v[layout.rIdx(layout.anchorIdx)] = 0;
    projectEta(v, layout);
    return v;
  };
  const theta = randomVec(1);
  const grad = new Float64Array(layout.nParams);
  const scratch = new Float64Array(layout.nParams);
  objective(theta, grad, cells, layout);
  let worst = 0;
  const eps = 1e-5;
  for (let k = 0; k < 5; k++) {
    const d = randomVec(2);
    const plus = Float64Array.from(theta, (t, j) => t + eps * (d[j] ?? 0));
    const minus = Float64Array.from(theta, (t, j) => t - eps * (d[j] ?? 0));
    const numeric = (objective(plus, scratch, cells, layout) - objective(minus, scratch, cells, layout)) / (2 * eps);
    const analytic = dot(grad, d);
    worst = Math.max(worst, Math.abs(numeric - analytic) / Math.max(1, Math.abs(analytic)));
  }
  return worst;
}
