import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTION_TYPES, CANDIDATE_FEATURE_NAMES, CANDIDATE_FEATURE_NAMES_V2, CONTEXT_FEATURE_NAMES, CONTEXT_FEATURE_NAMES_V2 } from '@asl/bots';

/**
 * Model documents of the imitation format (the header of the engine's `imitation/model.ts`) for the arena tests. A small copy of the
 * engine's own test builder (its test files are not importable from here): the real feature dimensions, small hidden sizes and a seeded
 * deterministic generator, every value float32-exact (the loader refuses anything else).
 */
export interface ModelOptions {
  /** Seed of the weight generator (default 1). */
  seed?: number;
  /** All weights, biases and the embedding exactly 0, means 0 and stds 1. */
  zero?: boolean;
  /** The feature schema of the model: its name lists and input sizes are those of the schema (default 1, the R5 encoding). */
  featureSchema?: 1 | 2;
}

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

interface Tensor {
  shape: number[];
  data: number[];
}

/** A valid model document; a fresh object on every call, so a test may change it in place. `overrides` replaces top-level keys. */
export function imitationModelJson(opts: ModelOptions = {}, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const rand = mulberry32(opts.seed ?? 1);
  const zero = opts.zero === true;
  const featureSchema = opts.featureSchema ?? 1;
  const contextNames = featureSchema === 2 ? CONTEXT_FEATURE_NAMES_V2 : CONTEXT_FEATURE_NAMES;
  const candidateNames = featureSchema === 2 ? CANDIDATE_FEATURE_NAMES_V2 : CANDIDATE_FEATURE_NAMES;
  const ctxDim = contextNames.length;
  const candDim = candidateNames.length;
  const E = 4;
  const ctxOuts = [16, 8];
  const candOuts = [16, 8];
  const headOuts = [16, 1];
  const chain = (first: number, outs: number[]): { in: number; out: number }[] => {
    const layers: { in: number; out: number }[] = [];
    let prev = first;
    for (const out of outs) {
      layers.push({ in: prev, out });
      prev = out;
    }
    return layers;
  };
  const contextEncoder = chain(ctxDim, ctxOuts);
  const candidateEncoder = chain(candDim, candOuts);
  const head = chain(ctxOuts[ctxOuts.length - 1]! + E + candOuts[candOuts.length - 1]!, headOuts);
  const tensor = (shape: number[], scale: number): Tensor => {
    const n = shape.reduce((a, b) => a * b, 1);
    const data: number[] = [];
    for (let i = 0; i < n; i++) data.push(zero ? 0 : Math.fround((rand() * 2 - 1) * scale));
    return { shape, data };
  };
  const weights: Record<string, Tensor> = {};
  const dense = (prefix: string, layers: { in: number; out: number }[]): void => {
    layers.forEach((l, i) => {
      weights[`${prefix}.${i}.weight`] = tensor([l.out, l.in], 1 / Math.sqrt(l.in));
      weights[`${prefix}.${i}.bias`] = tensor([l.out], 0.1);
    });
  };
  dense('contextEncoder', contextEncoder);
  weights['typeEmbedding.weight'] = tensor([ACTION_TYPES.length, E], 0.5);
  dense('candidateEncoder', candidateEncoder);
  dense('head', head);
  const norm = (n: number): { mean: number[]; std: number[] } => ({
    mean: Array.from({ length: n }, () => (zero ? 0 : Math.fround(rand() - 0.5))),
    std: Array.from({ length: n }, () => (zero ? 1 : Math.fround(0.5 + rand()))),
  });
  return {
    schema: 1,
    featureSchema,
    actionTypes: [...ACTION_TYPES],
    contextFeatureNames: [...contextNames],
    candidateFeatureNames: [...candidateNames],
    normalization: { context: norm(ctxDim), candidate: norm(candDim) },
    architecture: { activation: 'relu', contextEncoder, typeEmbedding: { vocab: ACTION_TYPES.length, dim: E }, candidateEncoder, head },
    weights,
    provenance: {
      datasetHash: 'd'.repeat(64),
      seedPrefix: 'r5',
      games: 10,
      samples: 400,
      configHash: 'c'.repeat(64),
      libraries: { torch: '2.0.0', numpy: '1.26.0' },
      trainerCommit: 'abc1234',
      engineCommit: 'e'.repeat(40),
    },
    ...overrides,
  };
}

/** Writes `doc` (or the text itself) to `dir/name` and returns the path. */
export function writeModelFile(dir: string, name: string, doc: unknown = imitationModelJson()): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, typeof doc === 'string' ? doc : JSON.stringify(doc));
  return path;
}
