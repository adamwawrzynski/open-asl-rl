import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION_TYPES } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { clusterSplit, writeDataset, type SplitName } from '../src/imitation/dataset';
import { CLUSTERS_FILE } from '../src/imitation/extractRun';
import { runImitationGate } from '../src/imitation/gateRun';
import type { ImitationSample } from '../src/imitation/sample';
import { GATE_SCENARIOS } from '../src/search/gate';
import { makeSample, mulberry32 } from './imitationData';
import { imitationModelJson } from './imitationModelFile';

/**
 * [IMF-004] The gate of IME-002 adds the separability ceiling of the TEST split to its report (gate.json and gate.md), computed in the same single opening of
 * that split: no second read. The world is a synthetic schema 2 model and dataset (the experiment's schema); the test decisions have a duplicated candidate, so
 * their ceiling is known.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imf-gate-ceiling-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const CONFIG = { contextHidden: [16, 8], candidateHidden: [16, 8], headHidden: [16], embeddingDim: 4, useContext: true };
const STEP = (ACTION_TYPES as readonly string[]).indexOf('move.step');

interface World {
  dataset: string;
  model: string;
  baseline: string;
  out: string;
  test: ImitationSample[];
}

/**
 * Clusters of 3 decisions with 20 candidates each: 40 train, 10 validation and 40 test clusters (so 120 test decisions). In every TEST decision the chosen candidate
 * is of type `move.step` and one other candidate is an exact copy of it (ceiling 0.5); train and validation decisions have distinct candidates (ceiling 1).
 */
async function world(featureSchema: 1 | 2, name = 'w'): Promise<World> {
  const root = join(dir, name);
  const rnd = mulberry32(11);
  const want = { train: 40, validation: 10, test: 40 };
  const have = { train: 0, validation: 0, test: 0 };
  const clusters: { scenario: string; baseSeed: string }[] = [];
  for (let k = 0; clusters.length < 90 && k < 5000; k++) {
    const scenario = GATE_SCENARIOS[k % 3]!;
    const baseSeed = `r5trn-${Math.floor(k / 3)}`;
    const split = clusterSplit(scenario, baseSeed);
    if (have[split] >= want[split]) continue;
    have[split]++;
    clusters.push({ scenario, baseSeed });
  }
  const samples: ImitationSample[] = [];
  const runs: [string, string, number][] = [];
  for (const c of clusters) {
    const split: SplitName = clusterSplit(c.scenario, c.baseSeed);
    for (let d = 0; d < 3; d++) {
      const s = makeSample({ ...c, mirror: d === 2, decisionIndex: d, n: 20, rnd, featureSchema });
      s.candidates.forEach((x, i) => {
        x.numeric = x.numeric.map((v, j) => (j === 0 ? Math.fround(v + i * 3) : Math.fround(v)));
      });
      if (split === 'test') {
        const chosen = s.candidates[s.chosen]!;
        chosen.typeIndex = STEP;
        const other = (s.chosen + 1) % 20;
        s.candidates[other] = { typeIndex: chosen.typeIndex, numeric: chosen.numeric.slice() };
        s.meta.actionType = 'move.step';
      }
      samples.push(s);
    }
    runs.push([c.scenario, c.baseSeed, 3]);
  }
  const dataset = join(root, 'dataset');
  await writeDataset(samples, dataset, { shardSamples: 50, teacher: { id: 'mcts2', paramsHash: 'h' }, seedPrefixes: ['r5trn'], engineCommit: 'e'.repeat(40), featureSchema });
  const manifestBytes = readFileSync(join(dataset, 'manifest.json'));
  const datasetHash = sha(manifestBytes);
  writeFileSync(join(dataset, CLUSTERS_FILE), JSON.stringify({ schema: 1, manifestSha256: datasetHash, samples: samples.length, runs }));
  const model = join(root, 'model');
  mkdirSync(model, { recursive: true });
  const base = imitationModelJson({ seed: 3, featureSchema });
  const doc = imitationModelJson({ seed: 3, featureSchema }, { provenance: { ...(base['provenance'] as object), datasetHash, config: CONFIG } });
  writeFileSync(join(model, 'model.json'), JSON.stringify(doc));
  writeFileSync(join(model, 'config.json'), JSON.stringify(CONFIG));
  const test = samples.filter((s) => clusterSplit(s.meta.scenario, s.meta.baseSeed) === 'test');
  const baseline = join(root, 'baseline.json');
  const top3 = test.map((s) => [s.chosen, (s.chosen + 1) % 20, (s.chosen + 2) % 20].sort((a, b) => a - b));
  writeFileSync(
    baseline,
    JSON.stringify({ schema: 1, split: 'test', datasetHash, config: { ...CONFIG, useContext: false }, configHash: 'c', trainerCommit: 'abc', tieBreak: 'lowest candidate index', samples: test.length, n: test.map((s) => s.candidates.length), chosen: test.map((s) => s.chosen), top3 }),
  );
  return { dataset, model, baseline, out: join(root, 'out'), test };
}

const runGate = (w: World, deps: Parameters<typeof runImitationGate>[2] = {}): ReturnType<typeof runImitationGate> =>
  runImitationGate({ dataset: w.dataset, model: w.model, baselinePredictions: w.baseline, out: w.out, resamples: 50, commandLine: 'test' }, { stdout: { write: () => true } }, deps);

describe('[IMF-004] the gate adds the ceiling of the TEST split to its report', () => {
  it('gate.json holds the ceiling of the test split, overall and per action type (types with at least 100 decisions), the thresholds of the checks are not applied to it', async () => {
    const w = await world(2);
    runGate(w);
    const j = JSON.parse(readFileSync(join(w.out, 'gate.json'), 'utf8'));
    expect(j.featureSchema).toBe(2);
    expect(j.ceiling.split).toBe('test');
    expect(j.ceiling.decisions).toBe(120);
    expect(j.ceiling.ceiling).toBe(0.5);
    expect(j.ceiling.perActionType).toEqual([{ actionType: 'move.step', decisions: 120, ceiling: 0.5 }]);
    expect(j.ceiling.unlisted).toEqual({ types: 0, decisions: 0 });
    expect(j.ceiling.minTypeDecisions).toBe(100);
    // the decision of the gate is untouched by the ceiling: it has no threshold on the test split
    expect(['pass', 'fail: not better than baseline', 'fail: top-3 too low']).toContain(j.decision);
  });

  it('gate.md has a section with the ceiling of the test split (overall and per type)', async () => {
    const w = await world(2);
    runGate(w);
    const md = readFileSync(join(w.out, 'gate.md'), 'utf8');
    expect(md).toMatch(/## Separability ceiling of the test split/);
    expect(md).toMatch(/0\.5000/);
    expect(md).toMatch(/move\.step \| 120 \| 0\.5000/);
    expect(md).toMatch(/IMF-004/);
  });

  it('is computed in the same single opening of the test split: every sample is decoded exactly once (the test samples once, no second read)', async () => {
    const w = await world(2);
    const decoded: Record<string, number> = { train: 0, validation: 0, test: 0 };
    runGate(w, { onDecode: (s) => decoded[s]!++ });
    expect(decoded).toEqual({ train: 120, validation: 30, test: 120 });
  });

  it('is also reported for a schema 1 model and dataset (the gate is the single opening of the test split whatever the schema)', async () => {
    const w = await world(1, 'w1');
    runGate(w);
    const j = JSON.parse(readFileSync(join(w.out, 'gate.json'), 'utf8'));
    expect(j.featureSchema).toBe(1);
    expect(j.ceiling.ceiling).toBe(0.5);
  });

  it('the CLI run writes the same ceiling and prints it', async () => {
    const w = await world(2);
    let out = '';
    const code = await main(['imitation-gate', '--dataset', w.dataset, '--model', w.model, '--baseline-predictions', w.baseline, '--out', w.out, '--resamples', '50'], { stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: () => true } });
    expect([0, 1]).toContain(code);
    expect(out).toMatch(/test ceiling 0\.5000/);
    expect(JSON.parse(readFileSync(join(w.out, 'gate.json'), 'utf8')).ceiling.ceiling).toBe(0.5);
  });
});
