import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VALUE_FEATURE_NAMES, loadValueModel } from '@asl/bots';

/** A valid model document for the current feature list (zero weights, unit scales); `overrides` replace fields. */
export function modelJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const n = VALUE_FEATURE_NAMES.length;
  return {
    schema: 1,
    featureNames: [...VALUE_FEATURE_NAMES],
    mean: new Array<number>(n).fill(0),
    scale: new Array<number>(n).fill(1),
    weights: new Array<number>(n).fill(0),
    bias: 0,
    provenance: { dataHash: 'd'.repeat(64), seedPrefix: 'r4trn', games: 10, rows: 40, lambda: 1, trainerCommit: 'abc1234', enginePin: 'e'.repeat(40) },
    ...overrides,
  };
}

/** Writes a model file under `<root>/models/model.json` and returns its absolute path, its relative path and the hash the engine computes. */
export function writeModel(root: string, overrides: Record<string, unknown> = {}): { path: string; relative: string; hash: string } {
  mkdirSync(join(root, 'models'), { recursive: true });
  const doc = modelJson(overrides);
  const path = join(root, 'models', 'model.json');
  writeFileSync(path, JSON.stringify(doc));
  return { path, relative: 'models/model.json', hash: loadValueModel(doc).hash };
}
