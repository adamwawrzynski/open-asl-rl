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
