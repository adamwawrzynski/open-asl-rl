import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANDIDATE_FEATURE_NAMES_V2, CONTEXT_FEATURE_NAMES_V2, loadImitationModel } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { ImitationGateInputError, runImitationGate } from '../src/imitation/gateRun';
import { FIXTURE_DIR } from './imitationData';
import { imitationModelJson } from './imitationModelFile';

/**
 * [IMF-002] `arena imitation-gate` refuses a model of one feature schema with a dataset of the other (R5b): both schemas and both hashes are named, the refusal comes
 * before the reader is opened (so no sample of any split is decoded, the test split included) and before anything is written. The datasets here are the committed
 * 60-sample fixture dataset (feature schema 1) and a copy of it whose manifest names feature schema 2 with the schema 2 lists: for a refusal only the manifest matters.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imf-gate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const CONFIG = { contextHidden: [16, 8], candidateHidden: [16, 8], headHidden: [16], embeddingDim: 4, useContext: true };

interface Inputs {
  dataset: string;
  datasetHash: string;
  model: string;
  modelHash: string;
  baseline: string;
  out: string;
}

/** A dataset of schema `datasetSchema` (the fixture, its manifest rewritten for 2) and a model of schema `modelSchema` trained "on" it (provenance dataset hash). */
/** `datasetSchema` null: the manifest names none. */
function inputs(modelSchema: 1 | 2, datasetSchema: number | null, name = 'w'): Inputs {
  const root = join(dir, name);
  const dataset = join(root, 'dataset');
  cpSync(FIXTURE_DIR, dataset, { recursive: true });
  if (datasetSchema !== 1) {
    const m = JSON.parse(readFileSync(join(dataset, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    if (datasetSchema === null) delete m['featureSchema'];
    else m['featureSchema'] = datasetSchema;
    if (datasetSchema === 2) {
      m['contextFeatureNames'] = [...CONTEXT_FEATURE_NAMES_V2];
      m['candidateFeatureNames'] = [...CANDIDATE_FEATURE_NAMES_V2];
    }
    writeFileSync(join(dataset, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`);
  }
  const datasetHash = sha(readFileSync(join(dataset, 'manifest.json')));
  const model = join(root, 'model');
  mkdirSync(model, { recursive: true });
  const base = imitationModelJson({ seed: 3, featureSchema: modelSchema });
  const doc = imitationModelJson({ seed: 3, featureSchema: modelSchema }, { provenance: { ...(base['provenance'] as object), datasetHash, config: CONFIG } });
  writeFileSync(join(model, 'model.json'), JSON.stringify(doc));
  writeFileSync(join(model, 'config.json'), JSON.stringify(CONFIG));
  const baseline = join(root, 'baseline.json');
  writeFileSync(baseline, '{}');
  return { dataset, datasetHash, model, modelHash: loadImitationModel(doc).hash, baseline, out: join(root, 'out') };
}

const gate = (i: Inputs, deps: Parameters<typeof runImitationGate>[2] = {}): ReturnType<typeof runImitationGate> =>
  runImitationGate({ dataset: i.dataset, model: i.model, baselinePredictions: i.baseline, out: i.out, resamples: 50, commandLine: 'test' }, { stdout: { write: () => true } }, deps);

async function cli(i: Inputs): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['imitation-gate', '--dataset', i.dataset, '--model', i.model, '--baseline-predictions', i.baseline, '--out', i.out, '--resamples', '50'], {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { code, out, err };
}

describe('[IMF-002] arena imitation-gate: a model and a dataset of different feature schemas are refused', () => {
  for (const [modelSchema, datasetSchema] of [
    [1, 2],
    [2, 1],
  ] as const) {
    it(`[IMF-002] a schema ${modelSchema} model with a schema ${datasetSchema} dataset: exit 2, both schemas and both hashes named, no sample decoded, nothing written`, async () => {
      const i = inputs(modelSchema, datasetSchema);
      const decoded: string[] = [];
      let scored = 0;
      let thrown: unknown;
      try {
        gate(i, { onDecode: (s) => decoded.push(s), onScore: () => scored++ });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(ImitationGateInputError);
      const message = (thrown as Error).message;
      expect(message).toContain(`feature schema ${modelSchema}`);
      expect(message).toContain(`feature schema ${datasetSchema}`);
      expect(message).toContain(i.modelHash);
      expect(message).toContain(i.datasetHash);
      expect(decoded).toEqual([]);
      expect(scored).toBe(0);
      expect(existsSync(i.out)).toBe(false);

      const r = await cli(i);
      expect(r.code).toBe(2);
      expect(r.err).toContain(`feature schema ${modelSchema}`);
      expect(r.err).toContain(`feature schema ${datasetSchema}`);
      expect(r.err).toContain(i.modelHash);
      expect(r.err).toContain(i.datasetHash);
      expect(r.out).toBe('');
      expect(existsSync(i.out)).toBe(false);
    });
  }

  it('[IMF-002] a dataset manifest that names a feature schema other than 1 or 2 is refused the same way (the schema is named as written)', () => {
    const i = inputs(1, 3);
    expect(() => gate(i)).toThrow(/feature schema 1.*feature schema 3/s);
  });

  it('[IMF-002] a manifest without a feature schema is refused naming the model schema and the hashes', () => {
    const i = inputs(1, null);
    expect(() => gate(i)).toThrow(/feature schema 1.*feature schema \(none\)/s);
  });

  it('[IMF-002] a model and a dataset of the same schema pass the schema check: schema 1 reaches the clusters file, schema 2 reaches the dataset reader', () => {
    const one = inputs(1, 1, 'one');
    expect(() => gate(one)).toThrow(/clusters\.json does not exist/); // the fixture dataset has no clusters.json: the dataset was opened, so the schema check let it through
    const two = inputs(2, 2, 'two');
    let message = '';
    try {
      gate(two);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toMatch(/the model has feature schema|feature schema 2.*feature schema 1/);
    expect(message).not.toBe(''); // the reader of the schema 2 dataset is the extraction unit's (IMF-003); until then it is the dataset reader that refuses it
  });
});
