import type { Row } from './rows';

/** FNV-1a, 32 bit, over the UTF-8 bytes of `text`. */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(text, 'utf8')) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Default modulus of the split: about 1 cluster in 5 goes to validation. */
export const VALIDATION_MODULO = 5;

export interface SplitCounts {
  /** Distinct game ids. */
  games: number;
  rows: number;
  /** Distinct (scenario, baseSeed) clusters. */
  clusters: number;
}

export interface Split {
  train: Row[];
  validation: Row[];
  clusters: { train: number; validation: number };
  /** Per scenario (keys sorted), the numbers of each split (VAL-004: per split and per scenario). */
  perScenario: Record<string, { train: SplitCounts; validation: SplitCounts }>;
}

/**
 * The split of the training rows into train and validation (VAL-004). A (scenario, baseSeed) cluster (the plain and the
 * mirrored game of a seed, and all turns of a game) goes to validation when `fnv1a32(scenario + '|' + baseSeed) % modulo === 0`
 * (about 1/modulo of the clusters), else to train. Pure and deterministic: the order of the rows does not matter and the
 * rows of each split keep their input order. Every row is in exactly one split.
 */
export function splitRows(rows: readonly Row[], modulo: number = VALIDATION_MODULO): Split {
  if (!Number.isInteger(modulo) || modulo < 2) throw new Error(`split modulo must be a whole number of at least 2, got ${modulo}`);
  const train: Row[] = [];
  const validation: Row[] = [];
  const acc = new Map<string, { games: [Set<string>, Set<string>]; rows: [number, number]; clusters: [Set<string>, Set<string>] }>();
  for (const r of rows) {
    const cluster = `${r.scenario}|${r.baseSeed}`;
    const v = fnv1a32(cluster) % modulo === 0 ? 1 : 0;
    (v === 1 ? validation : train).push(r);
    let a = acc.get(r.scenario);
    if (a === undefined) {
      a = { games: [new Set(), new Set()], rows: [0, 0], clusters: [new Set(), new Set()] };
      acc.set(r.scenario, a);
    }
    a.games[v].add(r.game);
    a.rows[v]++;
    a.clusters[v].add(cluster);
  }
  const perScenario: Split['perScenario'] = {};
  const total = { train: 0, validation: 0 };
  for (const id of [...acc.keys()].sort()) {
    const a = acc.get(id)!;
    perScenario[id] = {
      train: { games: a.games[0].size, rows: a.rows[0], clusters: a.clusters[0].size },
      validation: { games: a.games[1].size, rows: a.rows[1], clusters: a.clusters[1].size },
    };
    total.train += a.clusters[0].size;
    total.validation += a.clusters[1].size;
  }
  return { train, validation, clusters: total, perScenario };
}
