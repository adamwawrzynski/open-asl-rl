/**
 * Arithmetic of the acceptance validation (TUN-007): a seeded generator and the paired bootstrap of a win-rate
 * difference. Pure: no games, no files, no `Math.random`.
 */

/** mulberry32: a small seeded generator with a 32-bit state; returns a function that yields numbers in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit seed (FNV-1a) of the given parts; the parts are separated, so ('ab', 'c') and ('a', 'bc') differ. */
export function seedFrom(...parts: string[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join('\u0000')) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface BootstrapOptions {
  /** Seed of the generator (see `seedFrom`). */
  seed: number;
  /** Resamples. Default 2000. */
  resamples?: number;
  /** Coverage of the percentile interval. Default 0.95. */
  level?: number;
}

export interface PairedStats {
  /** Matched game pairs. */
  n: number;
  candRate: number;
  defRate: number;
  /** `candRate - defRate`: the mean paired difference. */
  diff: number;
  /** Percentile interval of the paired difference. */
  lo: number;
  hi: number;
  resamples: number;
  level: number;
}

export const DEFAULT_RESAMPLES = 2000;
export const DEFAULT_LEVEL = 0.95;

/** The `p` quantile of an ascending array, linear between neighbours. */
function quantile(sorted: readonly number[], p: number): number {
  const pos = p * (sorted.length - 1);
  const i = Math.floor(pos);
  const frac = pos - i;
  return i + 1 < sorted.length ? sorted[i]! * (1 - frac) + sorted[i + 1]! * frac : sorted[i]!;
}

/**
 * Paired bootstrap of the win-rate difference between a candidate and the default over matched games: `pairs[i]` is
 * `[candidate result, default result]` (1 win, 0 otherwise) of the same (scenario, seed, mirror). Resamples the pairs
 * with replacement `resamples` times (a seeded generator) and takes the percentile interval of the resampled mean
 * differences. The point estimate is the plain mean difference.
 */
export function pairedBootstrap(pairs: readonly (readonly [number, number])[], opts: BootstrapOptions): PairedStats {
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const level = opts.level ?? DEFAULT_LEVEL;
  if (pairs.length === 0) throw new Error('no pairs to bootstrap');
  if (!Number.isInteger(resamples) || resamples < 1) throw new Error(`resamples must be a positive integer, got ${resamples}`);
  if (!(level > 0 && level < 1)) throw new Error(`level must be in (0, 1), got ${level}`);
  const n = pairs.length;
  const diffs = pairs.map(([c, d]) => c - d);
  const cand = pairs.reduce((s, [c]) => s + c, 0) / n;
  const def = pairs.reduce((s, [, d]) => s + d, 0) / n;
  const rand = mulberry32(opts.seed);
  const means: number[] = new Array<number>(resamples);
  for (let k = 0; k < resamples; k++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += diffs[Math.floor(rand() * n)]!;
    means[k] = sum / n;
  }
  means.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  return { n, candRate: cand, defRate: def, diff: cand - def, lo: quantile(means, tail), hi: quantile(means, 1 - tail), resamples, level };
}

export interface ClusterStats {
  /** Games over all clusters. */
  n: number;
  /** Clusters, e.g. (scenario, seed) with the plain and the mirrored game. */
  clusters: number;
  /** Pooled win rate of the first arm. */
  aRate: number;
  /** Pooled win rate of the second arm. */
  bRate: number;
  /** `aRate - bRate`. */
  diff: number;
  lo: number;
  hi: number;
  resamples: number;
  level: number;
}

/**
 * Paired cluster bootstrap of a win-rate difference: `pairsByCluster[c]` holds the games of one cluster as `[first arm's result,
 * second arm's result]` (1 win, 0 otherwise), e.g. both mirrors of one (scenario, seed). Each resample draws as many clusters as
 * there are, with replacement and with ONE draw for both arms, and takes the difference of the two arms' pooled win rates over the
 * drawn clusters' games; the interval is the percentile interval of these. The point estimate is the pooled difference on the
 * clusters as given. Seeded (mulberry32): the same clusters and seed give the same interval.
 */
export function pairedClusterBootstrap(pairsByCluster: readonly (readonly (readonly [number, number])[])[], opts: BootstrapOptions): ClusterStats {
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const level = opts.level ?? DEFAULT_LEVEL;
  if (pairsByCluster.length === 0) throw new Error('no clusters to bootstrap');
  if (pairsByCluster.some((c) => c.length === 0)) throw new Error('an empty cluster has no games to bootstrap');
  if (!Number.isInteger(resamples) || resamples < 1) throw new Error(`resamples must be a positive integer, got ${resamples}`);
  if (!(level > 0 && level < 1)) throw new Error(`level must be in (0, 1), got ${level}`);
  const k = pairsByCluster.length;
  const games = pairsByCluster.map((c) => c.length);
  const aWins = pairsByCluster.map((c) => c.reduce((s, [a]) => s + a, 0));
  const bWins = pairsByCluster.map((c) => c.reduce((s, [, b]) => s + b, 0));
  const n = games.reduce((s, g) => s + g, 0);
  const aRate = aWins.reduce((s, w) => s + w, 0) / n;
  const bRate = bWins.reduce((s, w) => s + w, 0) / n;
  const rand = mulberry32(opts.seed);
  const diffs: number[] = new Array<number>(resamples);
  for (let r = 0; r < resamples; r++) {
    let a = 0;
    let b = 0;
    let g = 0;
    for (let i = 0; i < k; i++) {
      const c = Math.floor(rand() * k);
      a += aWins[c]!;
      b += bWins[c]!;
      g += games[c]!;
    }
    diffs[r] = (a - b) / g;
  }
  diffs.sort((x, y) => x - y);
  const tail = (1 - level) / 2;
  return { n, clusters: k, aRate, bRate, diff: aRate - bRate, lo: quantile(diffs, tail), hi: quantile(diffs, 1 - tail), resamples, level };
}

export interface RateStats {
  /** Games over all clusters. */
  n: number;
  clusters: number;
  wins: number;
  /** Pooled win rate. */
  rate: number;
  lo: number;
  hi: number;
  resamples: number;
  level: number;
}

/**
 * Cluster bootstrap of ONE arm's win rate (PPO-007): `winsByCluster[c]` holds the results (1 win, 0 otherwise) of the games of one cluster, e.g. a seed and its mirror. It is the paired cluster
 * bootstrap above with a second arm that never wins, so the resampling (one draw per cluster, pooled rate over the drawn clusters' games, percentile interval) and the generator are the same code.
 */
export function clusterBootstrap(winsByCluster: readonly (readonly number[])[], opts: BootstrapOptions): RateStats {
  const s = pairedClusterBootstrap(
    winsByCluster.map((c) => c.map((w) => [w, 0] as const)),
    opts,
  );
  const wins = winsByCluster.reduce((sum, c) => sum + c.reduce((a, w) => a + w, 0), 0);
  return { n: s.n, clusters: s.clusters, wins, rate: s.aRate, lo: s.lo, hi: s.hi, resamples: s.resamples, level: s.level };
}
