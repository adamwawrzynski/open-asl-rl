import { auc } from '../search/gate';
import type { Row } from './rows';
import { ValueTrainInputError } from './rows';

/** Fixed maximum of Newton iterations. */
export const MAX_ITERATIONS = 50;
/** Converged when the largest absolute change of a weight or of the bias in an iteration is below this. */
export const CONVERGENCE = 1e-9;
/** Log-loss clips the probabilities to [PROB_CLIP, 1 - PROB_CLIP]. */
export const PROB_CLIP = 1e-12;
/** Floor of the IRLS weight p(1 - p), so that a saturated row never zeroes the bias row of the Hessian. */
const MIN_IRLS_WEIGHT = 1e-12;
const MAX_HALVINGS = 30;

/** A fitted model: the standardisation of the train rows and the logistic weights in the standardised space. */
export interface Fit {
  mean: number[];
  /** Population standard deviation of the train rows; a scale of 0 is stored as 1. */
  scale: number[];
  weights: number[];
  bias: number;
  iterations: number;
  converged: boolean;
}

const finite = (xs: ArrayLike<number>): boolean => {
  for (let i = 0; i < xs.length; i++) if (!Number.isFinite(xs[i]!)) return false;
  return true;
};

/** log(1 + exp(z)) without overflow. */
const softplus = (z: number): number => (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)));
/** The logistic function without overflow (the one of the bots' `predictAttackerWin`). */
const sigmoid = (z: number): number => {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
};

/** Solves `H x = g` for a symmetric positive definite `H` (d x d, row-major, only the lower triangle is read) by Cholesky; null when it is not. */
function solveCholesky(H: Float64Array, g: Float64Array, d: number): Float64Array | null {
  const L = new Float64Array(d * d);
  for (let i = 0; i < d; i++) {
    for (let j = 0; j <= i; j++) {
      let s = H[i * d + j]!;
      for (let k = 0; k < j; k++) s -= L[i * d + k]! * L[j * d + k]!;
      if (i === j) {
        if (!(s > 1e-300) || !Number.isFinite(s)) return null;
        L[i * d + i] = Math.sqrt(s);
      } else {
        L[i * d + j] = s / L[j * d + j]!;
      }
    }
  }
  const y = new Float64Array(d);
  for (let i = 0; i < d; i++) {
    let s = g[i]!;
    for (let k = 0; k < i; k++) s -= L[i * d + k]! * y[k]!;
    y[i] = s / L[i * d + i]!;
  }
  const x = new Float64Array(d);
  for (let i = d - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < d; k++) s -= L[k * d + i]! * x[k]!;
    x[i] = s / L[i * d + i]!;
  }
  return finite(x) ? x : null;
}

/**
 * Fits an L2-regularised logistic regression (VAL-005): minimises `sum_i logloss_i + (lambda / 2) * ||w||^2` over the weights
 * `w` of the standardised features and the bias (the bias is not penalised) by Newton-Raphson (IRLS) from all zeros, at most
 * `MAX_ITERATIONS` iterations, converged when the largest absolute change of a weight or the bias is below `CONVERGENCE`. The
 * features are standardised on `train` itself (mean, population standard deviation; a constant column gets scale 1). The
 * Newton step is halved (at most 30 times, deterministic) while it does not decrease the objective, which keeps separable
 * data from overshooting. No randomness, no shuffling, no clock, a fixed summation order (row order): the same rows and lambda
 * give the same numbers bit for bit. `lambda` must be positive, so the Hessian is positive definite even for separable data
 * or constant columns; if the system cannot be solved the fit stops with `converged: false` and the last finite iterate (never
 * NaN).
 */
export function trainLogistic(train: readonly Row[], lambda: number): Fit {
  if (!(lambda > 0) || !Number.isFinite(lambda)) throw new ValueTrainInputError(`lambda must be positive and finite, got ${lambda}`);
  const m = train.length;
  if (m === 0) throw new ValueTrainInputError('no rows to train on');
  const n = train[0]!.features.length;
  for (const r of train) if (r.features.length !== n) throw new ValueTrainInputError(`rows have different numbers of features (${n} and ${r.features.length})`);

  const mean = new Array<number>(n).fill(0);
  const scale = new Array<number>(n).fill(1);
  for (let j = 0; j < n; j++) {
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    for (const r of train) {
      const x = r.features[j]!;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
      sum += x;
    }
    if (lo === hi) {
      mean[j] = lo; // constant column: exactly its value (not a rounded mean), scale 1, standardised to exactly 0
      continue;
    }
    const mu = sum / m;
    let ss = 0;
    for (const r of train) ss += (r.features[j]! - mu) ** 2;
    const sd = Math.sqrt(ss / m);
    mean[j] = mu;
    scale[j] = sd > 0 ? sd : 1;
  }

  const X = new Float64Array(m * n);
  const y = new Float64Array(m);
  train.forEach((r, i) => {
    for (let j = 0; j < n; j++) X[i * n + j] = (r.features[j]! - mean[j]!) / scale[j]!;
    y[i] = r.attackerWon ? 1 : 0;
  });

  const d = n + 1; // weights then the bias
  const z = new Float64Array(m);
  const logits = (theta: Float64Array): void => {
    for (let i = 0; i < m; i++) {
      let s = theta[n]!;
      for (let j = 0; j < n; j++) s += theta[j]! * X[i * n + j]!;
      z[i] = s;
    }
  };
  const objective = (theta: Float64Array): number => {
    logits(theta);
    let loss = 0;
    for (let i = 0; i < m; i++) loss += softplus(z[i]!) - y[i]! * z[i]!;
    let pen = 0;
    for (let j = 0; j < n; j++) pen += theta[j]! * theta[j]!;
    return loss + (lambda / 2) * pen;
  };

  let theta: Float64Array = new Float64Array(d);
  let iterations = 0;
  let converged = false;
  for (let it = 1; it <= MAX_ITERATIONS; it++) {
    const current = objective(theta); // also fills z
    const g = new Float64Array(d);
    const H = new Float64Array(d * d);
    for (let i = 0; i < m; i++) {
      const p = sigmoid(z[i]!);
      const diff = p - y[i]!;
      const s = Math.max(p * (1 - p), MIN_IRLS_WEIGHT);
      for (let j = 0; j < n; j++) {
        const xj = X[i * n + j]!;
        g[j] = g[j]! + diff * xj;
        const sxj = s * xj;
        for (let k = 0; k <= j; k++) H[j * d + k] = H[j * d + k]! + sxj * X[i * n + k]!;
        H[n * d + j] = H[n * d + j]! + sxj;
      }
      g[n] = g[n]! + diff;
      H[n * d + n] = H[n * d + n]! + s;
    }
    for (let j = 0; j < n; j++) {
      g[j] = g[j]! + lambda * theta[j]!;
      H[j * d + j] = H[j * d + j]! + lambda;
    }
    const step = solveCholesky(H, g, d);
    iterations = it;
    if (step === null) break;
    let stepMax = 0;
    for (let j = 0; j < d; j++) stepMax = Math.max(stepMax, Math.abs(step[j]!));
    let next: Float64Array | null = null;
    let taken = 0;
    for (let t = 1, h = 0; h <= MAX_HALVINGS; t /= 2, h++) {
      const cand = new Float64Array(d);
      for (let j = 0; j < d; j++) cand[j] = theta[j]! - t * step[j]!;
      // a step that is already below the tolerance is accepted as is: the objective cannot resolve it any more
      if (stepMax * t < CONVERGENCE || objective(cand) <= current) {
        next = cand;
        taken = stepMax * t;
        break;
      }
    }
    if (next === null || !finite(next)) break;
    theta = next;
    if (taken < CONVERGENCE) {
      converged = true;
      break;
    }
  }
  return { mean, scale, weights: Array.from(theta.subarray(0, n)), bias: theta[n]!, iterations, converged };
}

/** The probability that the attacker wins, for a fitted model: the operations (and their order) of the bots' `predictAttackerWin`. */
export function predictFit(fit: Pick<Fit, 'mean' | 'scale' | 'weights' | 'bias'>, features: readonly number[]): number {
  let z = fit.bias;
  for (let i = 0; i < fit.weights.length; i++) z += (fit.weights[i]! * (features[i]! - fit.mean[i]!)) / fit.scale[i]!;
  return sigmoid(z);
}

const clip = (p: number): number => Math.min(Math.max(p, PROB_CLIP), 1 - PROB_CLIP);
const rowLoss = (p: number, won: boolean): number => -Math.log(won ? clip(p) : 1 - clip(p));

/** Mean log-loss of the fit on `rows`, probabilities clipped to [1e-12, 1 - 1e-12]. */
export function logLoss(rows: readonly Row[], fit: Pick<Fit, 'mean' | 'scale' | 'weights' | 'bias'>): number {
  if (rows.length === 0) throw new ValueTrainInputError('log-loss of no rows');
  let sum = 0;
  for (const r of rows) sum += rowLoss(predictFit(fit, r.features), r.attackerWon);
  return sum / rows.length;
}

export interface LambdaResult {
  lambda: number;
  trainLogLoss: number;
  validationLogLoss: number;
  iterations: number;
  converged: boolean;
}

export interface Selection {
  /** The chosen lambda. */
  lambda: number;
  /** The fit on the train split with the chosen lambda (no refit on train + validation). */
  fit: Fit;
  /** One entry per lambda, in the order of the list. */
  table: LambdaResult[];
}

/**
 * Chooses the regularisation (VAL-005): fits the train split with every lambda of the list and takes the lowest mean
 * log-loss on the VALIDATION split (a tie goes to the larger lambda). Nothing else is read.
 */
export function selectLambda(train: readonly Row[], validation: readonly Row[], lambdas: readonly number[]): Selection {
  if (lambdas.length === 0) throw new ValueTrainInputError('the list of lambdas is empty');
  for (const l of lambdas) if (!(l > 0) || !Number.isFinite(l)) throw new ValueTrainInputError(`lambda must be positive and finite, got ${l}`);
  if (validation.length === 0) throw new ValueTrainInputError('the validation split has no rows: the regularisation cannot be chosen');
  const table: LambdaResult[] = [];
  let best: { lambda: number; loss: number; fit: Fit } | null = null;
  for (const lambda of lambdas) {
    const fit = trainLogistic(train, lambda);
    const validationLogLoss = logLoss(validation, fit);
    table.push({ lambda, trainLogLoss: logLoss(train, fit), validationLogLoss, iterations: fit.iterations, converged: fit.converged });
    if (best === null || validationLogLoss < best.loss || (validationLogLoss === best.loss && lambda > best.lambda)) {
      best = { lambda, loss: validationLogLoss, fit };
    }
  }
  return { lambda: best!.lambda, fit: best!.fit, table };
}

export interface Metrics {
  n: number;
  logLoss: number;
  /** Share of rows with `p >= 0.5` equal to the label. */
  accuracy: number;
  /** null (n/a) when the rows have a single class. */
  auc: number | null;
}

export interface FitMetrics extends Metrics {
  perScenario: Record<string, Metrics>;
}

function metricsOf(rows: readonly Row[], fit: Fit): Metrics {
  const p = rows.map((r) => predictFit(fit, r.features));
  const won = rows.map((r) => r.attackerWon);
  let right = 0;
  let loss = 0;
  rows.forEach((r, i) => {
    if (p[i]! >= 0.5 === r.attackerWon) right++;
    loss += rowLoss(p[i]!, r.attackerWon);
  });
  const a = auc(p, won);
  return { n: rows.length, logLoss: loss / rows.length, accuracy: right / rows.length, auc: Number.isNaN(a) ? null : a };
}

/** Pooled and per-scenario (keys sorted) log-loss, accuracy and AUC of `fit` on `rows`; the model's score is the probability. */
export function evaluateFit(rows: readonly Row[], fit: Fit): FitMetrics {
  if (rows.length === 0) throw new ValueTrainInputError('metrics of no rows');
  const byScenario = new Map<string, Row[]>();
  for (const r of rows) byScenario.set(r.scenario, [...(byScenario.get(r.scenario) ?? []), r]);
  const perScenario: Record<string, Metrics> = {};
  for (const id of [...byScenario.keys()].sort()) perScenario[id] = metricsOf(byScenario.get(id)!, fit);
  return { ...metricsOf(rows, fit), perScenario };
}
