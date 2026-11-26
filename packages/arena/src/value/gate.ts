/**
 * The predictive gate of the learned state value (VEX-002): pure statistics, no engine, no file. The learned value and the
 * hand-weighted `evaluate` are scored on the same test rows and compared by the pooled ROC AUC of "the scenario attacker
 * wins"; the difference gets a paired cluster bootstrap over (scenario, baseSeed) clusters.
 */
import { VALUE_FEATURE_NAMES } from '@asl/bots';
import { auc } from '../search/gate';
import { mulberry32 } from '../validate/stats';

/** The pooled AUC of `evaluate` over the Player Turn 2 and 4 rows of the second R3 gate (M1-r3-eval-gate.md): what the test rows must reproduce. */
export const R3_BASELINE_AUC = 0.656;
/** The Player Turns of the gate rows (as EVL-003). */
export const GATE_TURNS: readonly number[] = [2, 4];
/** The bootstrap of the gate: resamples and generator seed (as R3's gate). */
export const DEFAULT_RESAMPLES = 2000;
export const DEFAULT_SEED = 1;
/** The verdict is `insufficient data` when fewer than this share of the resamples has both classes. */
export const MIN_USABLE_SHARE = 0.9;
const LOG_LOSS_EPS = 1e-12;
const BINS = 10;

/** What the statistics need of a test row. */
export interface ScoredRow {
  scenario: string;
  /** The seed without a mirror suffix: with the scenario it names the bootstrap cluster. */
  baseSeed: string;
  attackerWon: boolean;
}

const W_PROGRESS = 0.4;
const W_MATERIAL = 0.3;
const W_APPROACH = 0.3;
const P = VALUE_FEATURE_NAMES.indexOf('P');
const M = VALUE_FEATURE_NAMES.indexOf('M');
const A = VALUE_FEATURE_NAMES.indexOf('A');

/**
 * The hand-weighted `evaluate` of R3 for the scenario attacker, from a feature vector: `clip(0.4 P + 0.3 M + 0.3 A, -1, 1)`, with
 * P, M and A taken by name. It equals the fork's `evaluate(view, attacker, engine)` for a non-terminal view (test rows never
 * come from finished positions).
 */
export function evaluateFromFeatures(features: readonly number[]): number {
  if (features.length !== VALUE_FEATURE_NAMES.length) throw new Error(`evaluateFromFeatures: ${features.length} features given, expected ${VALUE_FEATURE_NAMES.length}`);
  return Math.min(1, Math.max(-1, W_PROGRESS * features[P]! + W_MATERIAL * features[M]! + W_APPROACH * features[A]!));
}

/** Linear-interpolated percentile of an ascending-sorted array, q in [0, 1] (the interpolation of R3's gate bootstrap). */
function percentile(sorted: readonly number[], q: number): number {
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo]!;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

/** True when the pooled AUC of `evaluate` on the test rows, rounded to 3 decimals, is the 0.656 of the second R3 gate. */
export function baselineReproduced(baselineAuc: number): boolean {
  return Math.round(baselineAuc * 1000) === Math.round(R3_BASELINE_AUC * 1000);
}

function checkLengths(rows: readonly unknown[], ...scores: (readonly unknown[])[]): void {
  for (const s of scores) if (s.length !== rows.length) throw new Error(`score length ${s.length} does not match ${rows.length} rows`);
}

/** Pooled ROC AUC of `scores` for "the attacker won"; NaN when a class is empty. */
export function pooledAuc(rows: readonly ScoredRow[], scores: readonly number[]): number {
  checkLengths(rows, scores);
  return auc([...scores], rows.map((r) => r.attackerWon));
}

export interface GroupAuc {
  group: string;
  n: number;
  wins: number;
  /** NaN (reported `n/a`) when the group has one class only. */
  auc: number;
}

/** The AUC within each group of rows (a scenario, a Player Turn), groups sorted by name; the group of a row is `groupOf(row)`. */
export function aucByGroup<R extends ScoredRow>(rows: readonly R[], scores: readonly number[], groupOf: (r: R) => string): GroupAuc[] {
  checkLengths(rows, scores);
  const groups = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const k = groupOf(r);
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  });
  return [...groups.keys()]
    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
    .map((group) => {
      const at = groups.get(group)!;
      return {
        group,
        n: at.length,
        wins: at.filter((i) => rows[i]!.attackerWon).length,
        auc: auc(at.map((i) => scores[i]!), at.map((i) => rows[i]!.attackerWon)),
      };
    });
}

export interface PairedOptions {
  /** Default 2000. */
  resamples?: number;
  /** Seed of the generator, default 1. */
  seed?: number;
}

export interface PairedAuc {
  aucA: number;
  aucB: number;
  /** `aucA - aucB` on the rows as given. */
  diff: number;
  /** 95% percentile interval (2.5% and 97.5% quantiles, linear interpolation) of the difference; null when no resample was usable. */
  ci: [number, number] | null;
  resamples: number;
  /** Resamples in which both classes occur (an AUC is undefined otherwise: the resample is dropped). */
  resamplesUsed: number;
  /** Number of (scenario, baseSeed) clusters resampled. */
  clusters: number;
}

/**
 * Paired cluster bootstrap of the AUC difference of two scores of the same rows: each resample draws as many clusters as there
 * are (a cluster is one (scenario, baseSeed): a game, its mirror and all their Player Turns move together), with replacement,
 * recomputes both AUCs on that one resample and takes the difference. Seeded (mulberry32, as R3's gate, drawing in the same order).
 */
export function pairedAucDifference(
  rows: readonly ScoredRow[],
  scoresA: readonly number[],
  scoresB: readonly number[],
  opts: PairedOptions = {},
): PairedAuc {
  checkLengths(rows, scoresA, scoresB);
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const aucA = pooledAuc(rows, scoresA);
  const aucB = pooledAuc(rows, scoresB);
  const byCluster = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const key = `${r.scenario}\u0000${r.baseSeed}`;
    const g = byCluster.get(key);
    if (g) g.push(i);
    else byCluster.set(key, [i]);
  });
  const clusters = [...byCluster.values()];
  const diffs: number[] = [];
  if (clusters.length > 0) {
    const rand = mulberry32(opts.seed ?? DEFAULT_SEED);
    for (let b = 0; b < resamples; b++) {
      const sa: number[] = [];
      const sb: number[] = [];
      const won: boolean[] = [];
      for (let c = 0; c < clusters.length; c++) {
        for (const i of clusters[Math.floor(rand() * clusters.length)]!) {
          sa.push(scoresA[i]!);
          sb.push(scoresB[i]!);
          won.push(rows[i]!.attackerWon);
        }
      }
      const a = auc(sa, won);
      const d = auc(sb, won);
      if (!Number.isNaN(a) && !Number.isNaN(d)) diffs.push(a - d);
    }
  }
  diffs.sort((x, y) => x - y);
  return {
    aucA,
    aucB,
    diff: aucA - aucB,
    ci: diffs.length === 0 ? null : [percentile(diffs, 0.025), percentile(diffs, 0.975)],
    resamples,
    resamplesUsed: diffs.length,
    clusters: clusters.length,
  };
}

export type ValueGateVerdict = 'pass' | 'learned value not better' | 'insufficient data' | 'baseline not reproduced';

export interface ValueGateInput {
  aucLearned: number;
  aucBaseline: number;
  ci: [number, number] | null;
  resamples: number;
  resamplesUsed: number;
}

export interface ValueGateDecision {
  verdict: ValueGateVerdict;
  baselineReproduced: boolean;
  reason: string;
}

const f3 = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(3));

/**
 * The verdict of VEX-002 on the gate rows, checked in this order: (1) an undefined AUC (one class only) is `insufficient data`;
 * (2) a baseline AUC that does not round to the 0.656 of R3 is `baseline not reproduced` (a data problem: the rows are not the
 * R3 gate positions; there is no gate verdict); (3) an interval that cannot be formed from at least 90% of the resamples is
 * `insufficient data`; (4) `pass` iff the learned AUC is higher than the baseline's AND the lower bound of the interval is above 0,
 * otherwise `learned value not better` (a lower AUC whatever the interval, an interval touching 0).
 */
export function decideValueGate(i: ValueGateInput): ValueGateDecision {
  const reproduced = baselineReproduced(i.aucBaseline);
  if (Number.isNaN(i.aucLearned) || Number.isNaN(i.aucBaseline)) {
    return { verdict: 'insufficient data', baselineReproduced: reproduced, reason: 'insufficient data: an AUC is undefined (one class only among the gate rows)' };
  }
  if (!reproduced) {
    return {
      verdict: 'baseline not reproduced',
      baselineReproduced: false,
      reason: `baseline not reproduced: the pooled AUC of evaluate on the gate rows is ${f3(i.aucBaseline)}, the second R3 gate had ${R3_BASELINE_AUC}; the rows are not the R3 gate positions`,
    };
  }
  if (i.ci === null || i.resamplesUsed < MIN_USABLE_SHARE * i.resamples) {
    return {
      verdict: 'insufficient data',
      baselineReproduced: true,
      reason: `insufficient data: ${i.resamplesUsed} of ${i.resamples} bootstrap resamples hold both classes (at least ${MIN_USABLE_SHARE * 100}% are needed)`,
    };
  }
  const [lo, hi] = i.ci;
  if (i.aucLearned > i.aucBaseline && lo > 0) {
    return {
      verdict: 'pass',
      baselineReproduced: true,
      reason: `pass: learned AUC ${f3(i.aucLearned)} > evaluate ${f3(i.aucBaseline)}, difference interval ${f3(lo)} to ${f3(hi)} lies above 0`,
    };
  }
  return {
    verdict: 'learned value not better',
    baselineReproduced: true,
    reason:
      i.aucLearned <= i.aucBaseline
        ? `learned value not better: learned AUC ${f3(i.aucLearned)} is not above evaluate ${f3(i.aucBaseline)}`
        : `learned value not better: learned AUC ${f3(i.aucLearned)} > evaluate ${f3(i.aucBaseline)} but the difference interval ${f3(lo)} to ${f3(hi)} does not lie above 0`,
  };
}

/** Mean negative log-likelihood of the labels under probabilities clipped to [1e-12, 1 - 1e-12]; NaN for no rows. */
export function logLoss(probs: readonly number[], labels: readonly boolean[]): number {
  if (probs.length !== labels.length) throw new Error(`length of probabilities ${probs.length} does not match ${labels.length} labels`);
  if (probs.length === 0) return Number.NaN;
  let sum = 0;
  probs.forEach((p, i) => {
    const q = Math.min(1 - LOG_LOSS_EPS, Math.max(LOG_LOSS_EPS, p));
    sum -= labels[i]! ? Math.log(q) : Math.log(1 - q);
  });
  return sum / probs.length;
}

export interface CalibrationBin {
  bin: number;
  /** The bin is [lo, hi), the last one [0.9, 1]. */
  lo: number;
  hi: number;
  n: number;
  /** Mean predicted probability; null for an empty bin. */
  meanPredicted: number | null;
  /** Share of rows where the attacker won; null for an empty bin. */
  observedRate: number | null;
}

/** Ten equal-width bins of the predicted probability with the mean prediction and the observed attacker win rate in each. */
export function calibrationTable(probs: readonly number[], labels: readonly boolean[]): CalibrationBin[] {
  if (probs.length !== labels.length) throw new Error(`length of probabilities ${probs.length} does not match ${labels.length} labels`);
  const n = new Array<number>(BINS).fill(0);
  const sumP = new Array<number>(BINS).fill(0);
  const wins = new Array<number>(BINS).fill(0);
  probs.forEach((p, i) => {
    const b = Math.min(BINS - 1, Math.max(0, Math.floor(p * BINS)));
    n[b]!++;
    sumP[b]! += p;
    if (labels[i]) wins[b]!++;
  });
  return n.map((count, b) => ({
    bin: b,
    lo: b / BINS,
    hi: (b + 1) / BINS,
    n: count,
    meanPredicted: count === 0 ? null : sumP[b]! / count,
    observedRate: count === 0 ? null : wins[b]! / count,
  }));
}
