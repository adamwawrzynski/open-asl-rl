import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadValueModel } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';
import { readValueConfig, runValueTrain } from '../src/value/trainRun';
import { rowsFile, syntheticRows } from './valueFixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'value-train-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, content: unknown): string => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};
const CONFIG = { schema: 1, lambdas: [0.1, 1, 10, 100], validationModulo: 5 };
const rowsPath = (): string => write('rows.json', rowsFile(syntheticRows({ clusters: 100, rngSeed: 21 })));
const GIT = { trainerCommit: '1234567890abcdef1234567890abcdef12345678', enginePin: 'd46d57e0000000000000000000000000000000bb' };

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['value-train', ...args], {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { code, out, err };
}

describe('[VAL-005] arena value-train: refusals exit 2 before anything is written', () => {
  const out = (): string => join(dir, 'out');

  it('is documented in the usage text', () => {
    expect(USAGE).toContain('arena value-train --rows <a.json[,b.json,...]> --out <dir> [--config experiments/r4-value.json] [--model-out <path>]');
  });

  it('requires --rows and --out', async () => {
    const config = write('c.json', CONFIG);
    expect((await run(['--out', out(), '--config', config])).code).toBe(2);
    expect((await run(['--rows', rowsPath(), '--config', config])).code).toBe(2);
    expect(existsSync(out())).toBe(false);
  });

  it('refuses a missing rows file', async () => {
    const r = await run(['--rows', join(dir, 'nope.json'), '--out', out(), '--config', write('c.json', CONFIG)]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('nope.json');
    expect(existsSync(out())).toBe(false);
  });

  it('refuses rows whose seeds are not r4trn, naming the seed (the test split is never read)', async () => {
    const gate = write('gate.json', rowsFile(syntheticRows({ clusters: 10, prefix: 'gate' })));
    const r = await run(['--rows', gate, '--out', out(), '--config', write('c.json', CONFIG)]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('gate-0');
    expect(existsSync(out())).toBe(false);
  });

  it('refuses a config with bad lambdas, a bad schema or no file', async () => {
    const rows = rowsPath();
    for (const bad of [{ ...CONFIG, lambdas: [] }, { ...CONFIG, lambdas: [1, -2] }, { ...CONFIG, lambdas: [0] }, { ...CONFIG, lambdas: [1, 'x'] }, { ...CONFIG, lambdas: [1, 1] }, { ...CONFIG, lambdas: 5 }, { schema: 1 }, { ...CONFIG, schema: 2 }, { ...CONFIG, validationModulo: 1 }]) {
      const r = await run(['--rows', rows, '--out', out(), '--config', write('bad.json', bad)]);
      expect(r.code, JSON.stringify(bad)).toBe(2);
      expect(r.err).toMatch(/lambdas|schema|validationModulo/);
    }
    expect((await run(['--rows', rows, '--out', out(), '--config', join(dir, 'missing.json')])).code).toBe(2);
    expect((await run(['--rows', rows, '--out', out(), '--config', write('broken.json', '{nope')])).code).toBe(2);
    expect(existsSync(out())).toBe(false);
  });

  it('refuses an existing --model-out without --force, before writing anything', async () => {
    const model = write('model.json', 'precious');
    const r = await run(['--rows', rowsPath(), '--out', out(), '--config', write('c.json', CONFIG), '--model-out', model]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--force');
    expect(readFileSync(model, 'utf8')).toBe('precious');
    expect(existsSync(out())).toBe(false);
  });

  it('refuses an unknown option and a validation split without rows', async () => {
    expect((await run(['--rows', rowsPath(), '--out', out(), '--bogus', 'x'])).code).toBe(2);
    // one cluster: it is either all train or all validation, never both
    const tiny = write('tiny.json', rowsFile(syntheticRows({ clusters: 1 })));
    const r = await run(['--rows', tiny, '--out', out(), '--config', write('c.json', CONFIG)]);
    expect(r.code).toBe(2);
    expect(existsSync(out())).toBe(false);
  });
});

describe('[VAL-005] arena value-train: a run on a tiny synthetic rows file (no game is played)', () => {
  it('writes the model and both reports, and the model loads', async () => {
    const o = join(dir, 'out');
    const rows = rowsPath();
    const r = await run(['--rows', rows, '--out', o, '--config', write('c.json', CONFIG)]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(readdirSync(o).sort()).toEqual(['model.json', 'train-report.json', 'train-report.md']);
    const model = loadValueModel(JSON.parse(readFileSync(join(o, 'model.json'), 'utf8')));
    expect(model.provenance.seedPrefix).toBe('r4trn');
    expect(model.provenance.rows).toBe(600);
    expect(model.provenance.games).toBe(200);
    expect(model.provenance.trainerCommit).toMatch(/^[0-9a-f]{40}(-dirty)?$/);
    expect(model.provenance.enginePin).toMatch(/^[0-9a-f]{40}$/);
    expect(r.out).toContain(join(o, 'model.json'));
  });

  it('records the data hash, split, lambda table, chosen lambda, convergence and the metrics in train-report.json', () => {
    const o = join(dir, 'out');
    const rows = rowsPath();
    const res = runValueTrain({ rows: [rows], out: o, config: write('c.json', CONFIG) }, { stdout: { write: () => true } }, { provenance: () => GIT });
    const rep = JSON.parse(readFileSync(join(o, 'train-report.json'), 'utf8'));
    expect(rep).toEqual(JSON.parse(JSON.stringify(res.report)));
    expect(rep.config).toEqual({ path: join(dir, 'c.json'), schema: 1, lambdas: CONFIG.lambdas, validationModulo: 5 });
    expect(rep.dataHash).toBe(loadValueModel(JSON.parse(readFileSync(join(o, 'model.json'), 'utf8'))).provenance.dataHash);
    expect(rep.rowsFiles).toEqual([expect.objectContaining({ path: rows, rows: 600, games: 200 })]);
    expect(rep.provenance).toEqual(GIT);
    expect(rep.split.train.rows + rep.split.validation.rows).toBe(600);
    expect(rep.split.train.clusters + rep.split.validation.clusters).toBe(100);
    expect(Object.keys(rep.split.perScenario).sort()).toEqual(['demo-armor', 'lma-6', 'sk-s7']);
    expect(rep.lambdaTable.map((t: { lambda: number }) => t.lambda)).toEqual(CONFIG.lambdas);
    const best = Math.min(...rep.lambdaTable.map((t: { validationLogLoss: number }) => t.validationLogLoss));
    expect(rep.lambdaTable.find((t: { lambda: number }) => t.lambda === rep.chosenLambda).validationLogLoss).toBe(best);
    expect(rep.convergence).toEqual({ iterations: expect.any(Number), converged: true });
    for (const part of ['train', 'validation']) {
      const m = rep.metrics[part];
      expect(m.n).toBe(rep.split[part].rows);
      expect(m.auc).toBeGreaterThan(0.5);
      expect(m.accuracy).toBeGreaterThan(0.5);
      expect(Object.keys(m.perScenario).sort()).toEqual(Object.keys(rep.split.perScenario).filter((s) => rep.split.perScenario[s][part].rows > 0).sort());
    }
    const mags = rep.weights.map((w: { weight: number }) => Math.abs(w.weight));
    expect(mags).toEqual([...mags].sort((a: number, b: number) => b - a));
    expect(rep.weights.length).toBe(25);
    expect(['P', 'M']).toContain(rep.weights[0].feature);
    expect(rep.modelPath).toBe(join(o, 'model.json'));
  });

  it('writes an English markdown report with the tables the experiment notes need', () => {
    const o = join(dir, 'out');
    runValueTrain({ rows: [rowsPath()], out: o, config: write('c.json', CONFIG) }, { stdout: { write: () => true } }, { provenance: () => GIT });
    const md = readFileSync(join(o, 'train-report.md'), 'utf8');
    for (const h of ['# Learned value', '## Data', '## Split', '## Regularisation', '## Final model', '## Weights']) expect(md).toContain(h);
    expect(md).toContain('| lambda | train log-loss | validation log-loss |');
    expect(md).toContain('| scenario | split | games | rows | clusters |');
    expect(md).toContain('| feature | weight |');
    expect(md).toMatch(/chosen lambda: \*\*\d/i);
    expect(md).toContain(GIT.trainerCommit);
    expect(md.endsWith('\n')).toBe(true);
  });

  it('is deterministic: two runs give the same bytes (model and reports)', () => {
    const rows = rowsPath();
    const config = write('c.json', CONFIG);
    for (const o of ['a', 'b']) runValueTrain({ rows: [rows], out: join(dir, o), config }, { stdout: { write: () => true } }, { provenance: () => GIT });
    const read = (o: string, f: string): string => readFileSync(join(dir, o, f), 'utf8').replaceAll(join(dir, o), 'OUT'); // the reports name the folder
    for (const f of ['model.json', 'train-report.json', 'train-report.md']) expect(read('b', f)).toBe(read('a', f));
  });

  it('writes the model to --model-out instead of <out>/model.json, and --force overwrites', async () => {
    const o = join(dir, 'out');
    const model = join(dir, 'elsewhere', 'm.json');
    const args = ['--rows', rowsPath(), '--out', o, '--config', write('c.json', CONFIG), '--model-out', model];
    expect((await run(args)).code).toBe(0);
    expect(existsSync(model)).toBe(true);
    expect(existsSync(join(o, 'model.json'))).toBe(false);
    expect((await run(args)).code).toBe(2);
    expect((await run([...args, '--force'])).code).toBe(0);
  });

  it('reads several rows files in the order given', () => {
    const a = write('a.json', rowsFile(syntheticRows({ clusters: 60, rngSeed: 1 })));
    const b = write('b.json', rowsFile(syntheticRows({ clusters: 60, rngSeed: 2 }).map((r) => ({ ...r, game: `b-${r.game}`, baseSeed: `${r.baseSeed}b`, seed: `${r.seed}b` }))));
    const res = runValueTrain({ rows: [a, b], out: join(dir, 'ab'), config: write('c.json', CONFIG) }, { stdout: { write: () => true } }, { provenance: () => GIT });
    expect(res.report.rowsFiles.map((f) => f.path)).toEqual([a, b]);
    expect(res.report.split.train.rows + res.report.split.validation.rows).toBe(720);
  });

  it('reads the committed config of the experiment', () => {
    const cfg = readValueConfig(fileURLToPath(new URL('../../../experiments/r4-value.json', import.meta.url)));
    expect(cfg.lambdas).toEqual([0.1, 1, 10, 100, 1000, 10000]);
    expect(cfg.validationModulo).toBe(5);
  });
});
