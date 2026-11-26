import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION_TYPES, loadImitationModel, scoreCandidates } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';
import { clusterSplit, writeDataset } from '../src/imitation/dataset';
import { runImitationGate } from '../src/imitation/gateRun';
import type { ImitationSample } from '../src/imitation/sample';
import { GATE_SCENARIOS } from '../src/search/gate';
import { imitationModelJson } from './imitationModelFile';
import { makeSample, mulberry32 } from './imitationData';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-gate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const CONFIG = { contextHidden: [16, 8], candidateHidden: [16, 8], headHidden: [16], embeddingDim: 4, useContext: true };

interface World {
  dataset: string;
  model: string;
  baseline: string;
  datasetHash: string;
  /** The test samples in dataset order. */
  test: ImitationSample[];
}

/**
 * A synthetic world on disk: a dataset of `clusters` (scenario, baseSeed) clusters of 3 decisions each (n = 20), its `clusters.json` sidecar, a real model
 * (random weights) whose directory holds model.json and config.json, and the predictions file of a context-free baseline. `teacher`: `'student'` makes the
 * teacher choose what the student ranks first (the student agrees 100%), `'random'` makes it choose at random.
 */
async function world(o: { teacher: 'student' | 'random'; name?: string; contextFree?: 'random' | 'teacher'; skewTypes?: boolean; provenanceConfig?: object | null }): Promise<World> {
  const root = join(dir, o.name ?? 'w');
  const modelDoc0 = imitationModelJson({ seed: 3 });
  const model0 = loadImitationModel(modelDoc0);
  const rnd = mulberry32(11);
  // clusters: enough of each split; a cluster is (scenario, baseSeed)
  const clusters: { scenario: string; baseSeed: string }[] = [];
  // the skew world has FEWER train clusters than validation ones, so that counting the validation split would change the most frequent type
  const want = o.skewTypes === true ? { train: 10, validation: 40, test: 40 } : { train: 40, validation: 10, test: 40 };
  const have = { train: 0, validation: 0, test: 0 };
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
    for (let d = 0; d < 3; d++) {
      const s = makeSample({ ...c, mirror: d === 2, decisionIndex: d, n: 20, rnd });
      // the dataset stores float32: score what the gate will read
      const ctx = s.context.map(Math.fround);
      const cands = s.candidates.map((x) => ({ typeIndex: x.typeIndex, numeric: x.numeric.map(Math.fround) }));
      if (o.teacher === 'student') {
        const logits = scoreCandidates(ctx, cands, model0);
        s.chosen = logits.reduce((best, v, i) => (v > logits[best]! ? i : best), 0);
      }
      if (o.skewTypes === true) {
        // every candidate has type 3 except the teacher's choice, whose type depends on the split: 7 in train, 5 in validation and in test
        const type = { train: 7, validation: 5, test: 5 }[clusterSplit(c.scenario, c.baseSeed)];
        s.candidates.forEach((x, i) => (x.typeIndex = i === s.chosen ? type : 3));
      }
      samples.push(s);
    }
    runs.push([c.scenario, c.baseSeed, 3]);
  }
  const dataset = join(root, 'dataset');
  await writeDataset(samples, dataset, { shardSamples: 50, teacher: { id: 'mcts2', paramsHash: 'h' }, seedPrefixes: ['r5trn'], engineCommit: 'e'.repeat(40) });
  const manifestBytes = readFileSync(join(dataset, 'manifest.json'));
  const datasetHash = sha(manifestBytes);
  writeFileSync(join(dataset, 'clusters.json'), JSON.stringify({ schema: 1, manifestSha256: datasetHash, samples: samples.length, runs }));
  const model = join(root, 'model');
  mkdirSync(model, { recursive: true });
  const prov = { ...(modelDoc0['provenance'] as object), datasetHash, ...(o.provenanceConfig === null ? {} : { config: o.provenanceConfig ?? CONFIG }) };
  const doc = imitationModelJson({ seed: 3 }, { provenance: prov });
  writeFileSync(join(model, 'model.json'), JSON.stringify(doc));
  writeFileSync(join(model, 'config.json'), JSON.stringify(CONFIG));
  const test = samples.filter((s) => clusterSplit(s.meta.scenario, s.meta.baseSeed) === 'test');
  const config = { ...CONFIG, useContext: false };
  const baseline = join(root, 'baseline.json');
  writeFileSync(baseline, JSON.stringify(predictions(test, datasetHash, config, o.contextFree ?? 'random')));
  return { dataset, model, baseline, datasetHash, test };
}

/** The file `asl_rl.baseline_predict` writes. */
function predictions(test: ImitationSample[], datasetHash: string, config: object, mode: 'random' | 'teacher'): Record<string, unknown> {
  const rnd = mulberry32(5);
  return {
    schema: 1,
    split: 'test',
    datasetHash,
    config,
    configHash: sha(JSON.stringify(config)),
    trainerCommit: 'abc',
    tieBreak: 'lowest candidate index',
    samples: test.length,
    n: test.map((s) => s.candidates.length),
    chosen: test.map((s) => s.chosen),
    top3: test.map((s) => {
      const n = s.candidates.length;
      const picks = mode === 'teacher' ? [s.chosen] : [];
      while (picks.length < Math.min(3, n)) {
        const i = Math.floor(rnd() * n);
        if (!picks.includes(i)) picks.push(i);
      }
      return picks;
    }),
  };
}

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['imitation-gate', ...args], { stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: (s: string) => ((err += s), true) } });
  return { code, out, err };
}

const outDir = (): string => join(dir, 'out');
const args = (w: World, extra: string[] = []): string[] => ['--dataset', w.dataset, '--model', w.model, '--baseline-predictions', w.baseline, '--out', outDir(), '--resamples', '200', ...extra];

describe('[IME-002] arena imitation-gate: usage', () => {
  it('is documented in the usage text', () => {
    expect(USAGE).toContain('arena imitation-gate --dataset <dir> --model <dir> --baseline-predictions <json> --out <dir> [--resamples 2000] [--seed 1] [--force]');
  });
});

describe('[IME-002] arena imitation-gate: the verdict and the exit codes', () => {
  it('pass: the student agrees with the teacher, exit 0, gate.json and gate.md written with the hashes it evaluated', async () => {
    const w = await world({ teacher: 'student' });
    const r = await run(args(w));
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.decision).toBe('pass');
    expect(j.pass).toBe(true);
    expect(j.dataset.hash).toBe(w.datasetHash);
    expect(j.model.datasetHash).toBe(w.datasetHash);
    expect(j.model.hash).toBe(loadImitationModel(JSON.parse(readFileSync(join(w.model, 'model.json'), 'utf8'))).hash);
    expect(j.model.fileSha256).toBe(sha(readFileSync(join(w.model, 'model.json'))));
    expect(j.samples).toBe(w.test.length);
    expect(j.overall.student).toEqual({ top1: 1, top3: 1 });
    expect(j.thresholds).toEqual({ minLowerBound: 0.05, minTop3: 0.7 });
    expect(j.bootstrap).toMatchObject({ resamples: 200, seed: 1 });
    expect(j.comparisons.map((c: { baseline: string }) => c.baseline)).toEqual(['uniform', 'firstLegal', 'majorityType', 'contextFree']);
    const md = readFileSync(join(outDir(), 'gate.md'), 'utf8');
    expect(md).toContain('**pass**');
    expect(md).toContain(w.datasetHash);
    expect(md).toContain('arena imitation-gate');
    expect(md).toMatch(/load average before/);
    expect(r.out).toContain('pass');
  });

  it('[IMF-002] gate.json carries the featureSchema it ran with (the schema of the model and of the dataset) and gate.md names it', async () => {
    const w = await world({ teacher: 'student' });
    expect((await run(args(w))).code).toBe(0);
    expect(JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8')).featureSchema).toBe(1);
    expect(readFileSync(join(outDir(), 'gate.md'), 'utf8')).toMatch(/- feature schema: 1 /);
  });

  it('only the test split is scored: the samples evaluated are exactly the test samples, never the train or validation ones', async () => {
    const w = await world({ teacher: 'student' });
    const r = await run(args(w));
    expect(r.code).toBe(0);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.samples).toBe(40 * 3);
    expect(j.clusters).toBe(40);
    expect(j.dataset.counts.test).toBe(120);
  });

  it('fail: not better than baseline, exit 1: a student that agrees at chance is not better than uniform, and the baseline is named', async () => {
    const w = await world({ teacher: 'random' });
    const r = await run(args(w));
    expect(r.code).toBe(1);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.decision).toBe('fail: not better than baseline');
    expect(j.pass).toBe(false);
    expect(j.notBeaten).toContain('uniform');
    expect(readFileSync(join(outDir(), 'gate.md'), 'utf8')).toMatch(/no acceptance run/i);
    expect(r.out).toContain('fail: not better than baseline');
  });

  it('the context-free baseline from the predictions file takes part: a baseline that always knows the teacher choice is not beaten', async () => {
    const w = await world({ teacher: 'student', contextFree: 'teacher' });
    const r = await run(args(w));
    expect(r.code).toBe(1);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.notBeaten).toEqual(['contextFree']);
    expect(j.overall.contextFree.top1).toBe(1);
  });

  it('the most frequent type is read from the TRAIN split only, never from the validation or the test split it is judged on', async () => {
    // train: the teacher's choice has type 7 (30 samples); validation and test: type 5 (120 samples each): counting either of them would rank type 5 first
    const w = await world({ teacher: 'random', skewTypes: true });
    await run(args(w));
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    // type 7 is the most frequent in train but never legal in the test samples; the next ranked legal type is 3 (rank order by index among the unseen ones): never the teacher's type 5
    expect(j.overall.majorityType.top1).toBeLessThan(0.2);
  });

  it('non-default bootstrap settings and an overwrite are flagged prominently in gate.md and recorded in gate.json (no verdict shopping)', async () => {
    const w = await world({ teacher: 'random' });
    await run(args(w));
    let j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.settings).toEqual({ resamples: 200, seed: 1, force: false, overwrote: false, nonDefault: true });
    // resamples 200 is not the default 2000
    expect(readFileSync(join(outDir(), 'gate.md'), 'utf8')).toMatch(/NON-DEFAULT/);
    const d = await run(['--dataset', w.dataset, '--model', w.model, '--baseline-predictions', w.baseline, '--out', join(dir, 'out2')]);
    expect(d.code).toBeGreaterThanOrEqual(0);
    j = JSON.parse(readFileSync(join(dir, 'out2', 'gate.json'), 'utf8'));
    expect(j.settings).toEqual({ resamples: 2000, seed: 1, force: false, overwrote: false, nonDefault: false });
    expect(readFileSync(join(dir, 'out2', 'gate.md'), 'utf8')).not.toMatch(/NON-DEFAULT/);
    const seeded = await run(['--dataset', w.dataset, '--model', w.model, '--baseline-predictions', w.baseline, '--out', join(dir, 'out3'), '--seed', '7']);
    expect(seeded.code).toBeGreaterThanOrEqual(0);
    expect(readFileSync(join(dir, 'out3', 'gate.md'), 'utf8')).toMatch(/NON-DEFAULT[^\n]*seed 7/);
  });

  it('--force over an earlier gate keeps the earlier record (gate.json.<sha8>.bak) and says so in the report', async () => {
    const w = await world({ teacher: 'random' });
    await run(args(w));
    const first = readFileSync(join(outDir(), 'gate.json'), 'utf8');
    await run(args(w, ['--seed', '9', '--force']));
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.settings).toMatchObject({ seed: 9, force: true, overwrote: true, nonDefault: true });
    const backups = readdirSync(outDir()).filter((f) => /^gate\.json\.[0-9a-f]{8}\.bak$/.test(f));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(outDir(), backups[0]!), 'utf8')).toBe(first);
    expect(readFileSync(join(outDir(), 'gate.md'), 'utf8')).toMatch(/NON-DEFAULT[^\n]*(overwr|--force)/i);
  });

  it('an overwrite alone (default seed and resamples) is already non-default', async () => {
    const w = await world({ teacher: 'random' });
    const d = ['--dataset', w.dataset, '--model', w.model, '--baseline-predictions', w.baseline, '--out', outDir()];
    await run(d);
    await run([...d, '--force']);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.settings).toEqual({ resamples: 2000, seed: 1, force: true, overwrote: true, nonDefault: true });
    expect(readFileSync(join(outDir(), 'gate.md'), 'utf8')).toMatch(/NON-DEFAULT[^\n]*overwrote/);
  });

  it('the seed and the resamples are recorded and change the interval, never the point estimates', async () => {
    const w = await world({ teacher: 'random' });
    await run(args(w, ['--seed', '7']));
    const a = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(a.bootstrap.seed).toBe(7);
    await run(args(w, ['--seed', '9', '--force']));
    const b = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(b.comparisons.map((c: { diff: number }) => c.diff)).toEqual(a.comparisons.map((c: { diff: number }) => c.diff));
    expect(b.comparisons.map((c: { lo: number }) => c.lo)).not.toEqual(a.comparisons.map((c: { lo: number }) => c.lo));
  });
});

describe('[IME-002] arena imitation-gate: refusals exit 2 before anything is written', () => {
  const refused = async (a: string[], pattern: RegExp): Promise<void> => {
    const r = await run(a);
    expect(r.code, r.err).toBe(2);
    expect(r.err).toMatch(pattern);
    expect(existsSync(outDir())).toBe(false);
  };

  it('requires --dataset, --model, --baseline-predictions and --out', async () => {
    const w = await world({ teacher: 'student' });
    const all = args(w);
    for (const flag of ['--dataset', '--model', '--baseline-predictions', '--out']) {
      const i = all.indexOf(flag);
      await refused([...all.slice(0, i), ...all.slice(i + 2)], new RegExp(`${flag} is required`));
    }
  });

  it('dataset hash mismatch: the model provenance names another dataset than the manifest it is given', async () => {
    const w = await world({ teacher: 'student' });
    const doc = JSON.parse(readFileSync(join(w.model, 'model.json'), 'utf8'));
    doc.provenance.datasetHash = 'f'.repeat(64);
    writeFileSync(join(w.model, 'model.json'), JSON.stringify(doc));
    await refused(args(w), /model was trained on the dataset f{64}.*not on .*manifest/is);
  });

  it('refuses the dataset of another manifest even when its shards are intact (the hash is the sha256 of manifest.json bytes)', async () => {
    const a = await world({ teacher: 'student', name: 'a' });
    const b = await world({ teacher: 'random', name: 'b' });
    await refused(['--dataset', b.dataset, '--model', a.model, '--baseline-predictions', a.baseline, '--out', outDir(), '--resamples', '50'], /not on/);
  });

  it('refuses a baseline predictions file of another dataset', async () => {
    const w = await world({ teacher: 'student' });
    const p = JSON.parse(readFileSync(w.baseline, 'utf8'));
    p.datasetHash = 'a'.repeat(64);
    writeFileSync(w.baseline, JSON.stringify(p));
    await refused(args(w), /baseline predictions.*dataset/i);
  });

  it('refuses a baseline that is not the context-free version of the student: useContext true, or another configuration', async () => {
    const w = await world({ teacher: 'student' });
    const p = JSON.parse(readFileSync(w.baseline, 'utf8'));
    writeFileSync(w.baseline, JSON.stringify({ ...p, config: { ...p.config, useContext: true } }));
    await refused(args(w), /useContext/);
    writeFileSync(w.baseline, JSON.stringify({ ...p, config: { ...p.config, headHidden: [99] } }));
    await refused(args(w), /headHidden/);
  });

  it('refuses predictions that do not line up with the test samples: another count, another candidate count, another chosen index', async () => {
    const w = await world({ teacher: 'student' });
    const p = JSON.parse(readFileSync(w.baseline, 'utf8'));
    writeFileSync(w.baseline, JSON.stringify({ ...p, samples: p.samples - 1, n: p.n.slice(1), chosen: p.chosen.slice(1), top3: p.top3.slice(1) }));
    await refused(args(w), /samples/);
    writeFileSync(w.baseline, JSON.stringify({ ...p, n: p.n.map((n: number, i: number) => (i === 7 ? n + 1 : n)) }));
    await refused(args(w), /test sample 7.*candidate/is);
    writeFileSync(w.baseline, JSON.stringify({ ...p, chosen: p.chosen.map((c: number, i: number) => (i === 9 ? (c + 1) % 20 : c)) }));
    await refused(args(w), /test sample 9.*chosen/is);
  });

  it('refuses a dataset without clusters.json, one that belongs to another manifest, and one that disagrees with the samples', async () => {
    const w = await world({ teacher: 'student' });
    const path = join(w.dataset, 'clusters.json');
    const good = readFileSync(path, 'utf8');
    const c = JSON.parse(good);
    rmSync(path);
    await refused(args(w), /clusters\.json/);
    writeFileSync(path, JSON.stringify({ ...c, manifestSha256: 'b'.repeat(64) }));
    await refused(args(w), /clusters\.json.*manifest/is);
    writeFileSync(path, JSON.stringify({ ...c, runs: c.runs.slice(1), samples: c.samples - 3 }));
    await refused(args(w), /clusters\.json.*samples/is);
    // a cluster of the wrong scenario: the scenario of a sample is in the shards
    const swapped = c.runs.map((r: [string, string, number], i: number) => (i === 0 ? [r[0] === GATE_SCENARIOS[1] ? GATE_SCENARIOS[2] : GATE_SCENARIOS[1], r[1], r[2]] : r));
    writeFileSync(path, JSON.stringify({ ...c, runs: swapped }));
    await refused(args(w), /clusters\.json.*scenario/is);
    // a cluster whose split is not the sample's: the split rule is fnv1a32(scenario|baseSeed)
    const other = (r: [string, string, number]): string => {
      for (let k = 9000; ; k++) if (clusterSplit(r[0], `r5trn-${k}`) !== clusterSplit(r[0], r[1])) return `r5trn-${k}`;
    };
    const moved = c.runs.map((r: [string, string, number], i: number) => (i === 0 ? [r[0], other(r), r[2]] : r));
    writeFileSync(path, JSON.stringify({ ...c, runs: moved }));
    await refused(args(w), /clusters\.json.*split/is);
  });

  it('refuses a corrupt shard (the reader verifies every shard), a missing model file and an invalid model', async () => {
    const w = await world({ teacher: 'student' });
    const shard = join(w.dataset, 'shard-0000.bin');
    const bytes = readFileSync(shard);
    bytes[10] = bytes[10]! ^ 1;
    writeFileSync(shard, bytes);
    await refused(args(w), /sha256|shard/i);
    const w2 = await world({ teacher: 'student', name: 'w2' });
    rmSync(join(w2.model, 'model.json'));
    await refused(args(w2), /model\.json/);
    writeFileSync(join(w2.model, 'model.json'), '{nope');
    await refused(args(w2), /model\.json/);
  });

  it('refuses an existing gate.json or gate.md without --force and overwrites them with --force', async () => {
    const w = await world({ teacher: 'student' });
    expect((await run(args(w))).code).toBe(0);
    const again = await run(args(w));
    expect(again.code).toBe(2);
    expect(again.err).toMatch(/already exists.*--force/);
    expect((await run(args(w, ['--force']))).code).toBe(0);
    expect(readdirSync(outDir()).filter((f) => !f.endsWith('.bak')).sort()).toEqual(['gate.json', 'gate.md']);
  });

  it('refuses a bad --resamples or --seed', async () => {
    const w = await world({ teacher: 'student' });
    await refused(args(w, ['--resamples', '0']), /--resamples/);
    await refused(args(w, ['--seed', '-1']), /--seed/);
    await refused(args(w, ['--seed', 'abc']), /--seed/);
  });

  it('refuses predictions of another schema or split, and a model directory without a usable config.json', async () => {
    const w = await world({ teacher: 'student' });
    const p = JSON.parse(readFileSync(w.baseline, 'utf8'));
    writeFileSync(w.baseline, JSON.stringify({ ...p, schema: 2 }));
    await refused(args(w), /schema/);
    writeFileSync(w.baseline, JSON.stringify({ ...p, split: 'validation' }));
    await refused(args(w), /split/);
    writeFileSync(w.baseline, JSON.stringify(p));
    const cfg = join(w.model, 'config.json');
    const good = readFileSync(cfg, 'utf8');
    rmSync(cfg);
    await refused(args(w), /config\.json/);
    writeFileSync(cfg, '[1]');
    await refused(args(w), /config\.json/);
    writeFileSync(cfg, good);
  });

  it('refuses a config.json that is not the configuration the model was trained with (model provenance config), and a model without one', async () => {
    const w = await world({ teacher: 'student' });
    const cfg = join(w.model, 'config.json');
    writeFileSync(cfg, JSON.stringify({ ...CONFIG, headHidden: [99] }));
    await refused(args(w), /config\.json.*(provenance|model)/is);
    const w2 = await world({ teacher: 'student', name: 'w2', provenanceConfig: null });
    await refused(['--dataset', w2.dataset, '--model', w2.model, '--baseline-predictions', w2.baseline, '--out', outDir(), '--resamples', '50'], /provenance.*config|config.*provenance/is);
  });

  it('refuses a model whose logits are not finite, naming the test sample (the bot would fall back to Heuristic 2 there)', async () => {
    const w = await world({ teacher: 'student' });
    let calls = 0;
    expect(() =>
      runImitationGate(
        { dataset: w.dataset, model: w.model, baselinePredictions: w.baseline, out: outDir(), resamples: 50, commandLine: 'c' },
        { stdout: { write: () => true } },
        {
          score: (ctx, cands, model) => {
            const call = ++calls;
            return scoreCandidates(ctx, cands, model).map((x, i) => (call === 5 && i === 2 ? Number.NaN : x));
          },
        },
      ),
    ).toThrow(/finite.*test sample \d+|test sample \d+.*finite/is);
    expect(existsSync(outDir())).toBe(false);
  });
});

describe('[IME-002] arena imitation-gate: the test split is opened once, the shards are verified', () => {
  it('decodes every test sample exactly once and scores nothing but the test samples', async () => {
    const w = await world({ teacher: 'student' });
    const decoded = { train: 0, validation: 0, test: 0 };
    const scored: number[] = [];
    const result = runImitationGate(
      { dataset: w.dataset, model: w.model, baselinePredictions: w.baseline, out: outDir(), resamples: 50, commandLine: 'arena imitation-gate' },
      { stdout: { write: () => true } },
      { onDecode: (split) => decoded[split]++, onScore: (n) => scored.push(n) },
    );
    expect(result.exitCode).toBe(0);
    expect(decoded.test).toBe(w.test.length);
    expect(scored).toHaveLength(w.test.length);
    expect(result.report.samples).toBe(w.test.length);
  });
});

describe('[IME-002] the action types and the manifest', () => {
  it('the per action type table uses the names of the manifest vocabulary', async () => {
    const w = await world({ teacher: 'student' });
    await run(args(w));
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.perActionType.length).toBeGreaterThan(1);
    for (const row of j.perActionType) expect(ACTION_TYPES).toContain(row.name);
    expect(j.perScenario.map((r: { name: string }) => r.name)).toEqual([...GATE_SCENARIOS].slice(0, 3).sort());
  });
});
