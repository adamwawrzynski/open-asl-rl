import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VALUE_FEATURE_NAMES, loadValueModel, predictAttackerWin } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildModelDoc, serialiseModel, writeModelFile, type ModelProvenance } from '../src/value/modelFile';
import { predictFit, trainLogistic } from '../src/value/train';
import { N_FEATURES, syntheticRows } from './valueFixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'value-model-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rows = syntheticRows({ clusters: 60, rngSeed: 5 });
const fit = trainLogistic(rows, 10);
const provenance: ModelProvenance = {
  dataHash: 'ab'.repeat(32),
  seedPrefix: 'r4trn',
  games: 120,
  rows: 360,
  lambda: 10,
  trainerCommit: '0123456789abcdef0123456789abcdef01234567-dirty',
  enginePin: 'd46d57e0000000000000000000000000000000aa',
};

describe('[VAL-003] model document', () => {
  it('is accepted by loadValueModel of the bots package, and predictAttackerWin equals an independent sigmoid to 1e-12', () => {
    const text = serialiseModel(buildModelDoc(fit, provenance));
    const model = loadValueModel(JSON.parse(text));
    expect(model.featureNames).toEqual([...VALUE_FEATURE_NAMES]);
    expect(model.provenance).toEqual(provenance);
    for (const r of rows.slice(0, 50)) {
      let z = fit.bias;
      for (let i = 0; i < N_FEATURES; i++) z += fit.weights[i]! * ((r.features[i]! - fit.mean[i]!) / fit.scale[i]!);
      const p = 1 / (1 + Math.exp(-z));
      expect(Math.abs(predictAttackerWin(r.features, model) - p)).toBeLessThan(1e-12);
      expect(Math.abs(predictFit(fit, r.features) - predictAttackerWin(r.features, model))).toBeLessThan(1e-15);
    }
  });

  it('has exactly the keys of VAL-003 in a stable order, 2-space indent and a trailing newline', () => {
    const text = serialiseModel(buildModelDoc(fit, provenance));
    const doc = JSON.parse(text);
    expect(Object.keys(doc)).toEqual(['schema', 'featureNames', 'mean', 'scale', 'weights', 'bias', 'provenance']);
    expect(Object.keys(doc.provenance)).toEqual(['dataHash', 'seedPrefix', 'games', 'rows', 'lambda', 'trainerCommit', 'enginePin']);
    expect(doc.schema).toBe(1);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.startsWith('{\n  "schema": 1,\n  "featureNames": [\n    "P",')).toBe(true);
    expect(serialiseModel(buildModelDoc(fit, provenance))).toBe(text);
    // numbers round-trip exactly
    expect(doc.weights).toEqual(fit.weights);
    expect(doc.mean).toEqual(fit.mean);
    expect(doc.scale).toEqual(fit.scale);
    expect(doc.bias).toBe(fit.bias);
    // the training diagnostics are not part of the model
    expect(Object.keys(doc)).not.toContain('iterations');
  });

  it('has the same hash when the provenance keys are given in another order', () => {
    const shuffled = Object.fromEntries(Object.entries(provenance).reverse()) as unknown as ModelProvenance;
    const a = loadValueModel(JSON.parse(serialiseModel(buildModelDoc(fit, provenance))));
    const b = loadValueModel(JSON.parse(serialiseModel(buildModelDoc(fit, shuffled))));
    expect(b.hash).toBe(a.hash);
  });

  it('refuses a fit whose length is not the number of features', () => {
    expect(() => buildModelDoc({ ...fit, weights: fit.weights.slice(1) }, provenance)).toThrow(/weights/);
    expect(() => buildModelDoc({ ...fit, scale: fit.scale.map(() => 0) }, provenance)).toThrow(/scale/);
    expect(() => buildModelDoc({ ...fit, bias: Number.NaN }, provenance)).toThrow(/bias/);
  });
});

describe('[VAL-003] writeModelFile', () => {
  it('writes the model (creating the folder) and refuses to overwrite an existing file unless force is given', () => {
    const path = join(dir, 'sub', 'model.json');
    const doc = buildModelDoc(fit, provenance);
    writeModelFile(path, doc, { force: false });
    expect(readFileSync(path, 'utf8')).toBe(serialiseModel(doc));
    writeFileSync(path, 'precious');
    expect(() => writeModelFile(path, doc, { force: false })).toThrow(/already exists.*--force/);
    expect(readFileSync(path, 'utf8')).toBe('precious');
    writeModelFile(path, doc, { force: true });
    expect(readFileSync(path, 'utf8')).toBe(serialiseModel(doc));
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });
});
