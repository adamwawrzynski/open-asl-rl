import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { VALUE_FEATURE_NAMES, loadValueModel } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';
import { R3_BASELINE_AUC } from '../src/value/gate';
import { buildModelDoc, serialiseModel } from '../src/value/modelFile';
import type { Row } from '../src/value/rows';
import { N_FEATURES, rng, rowsFile, syntheticRows } from './valueFixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'value-gate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, content: unknown): string => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};
const idx = (name: string): number => VALUE_FEATURE_NAMES.indexOf(name);

/**
 * 250 games (125 won by the attacker, 125 lost), 4 Player Turn rows each, in 125 clusters of a game and its mirror. The
 * hand-weighted score `0.4 P` is the rank of the game, laid out so that the pooled AUC of `evaluate` is exactly 0.656
 * (82 losses below every win, 43 above: 125 * 82 / 125^2 = 0.656), as on the real gate rows. The feature `pAtt`, which `evaluate`
 * does not read, carries the label with noise, so a model that uses it has a clearly higher AUC.
 */
function gateRowsOf(): Row[] {
  const next = rng(5);
  const labels: boolean[] = [...Array<boolean>(82).fill(false), ...Array<boolean>(125).fill(true), ...Array<boolean>(43).fill(false)];
  const order = labels.map((_, i) => i).sort(() => next() - 0.5); // a shuffle: which rank falls in which cluster
  const rows: Row[] = [];
  order.forEach((rank, pos) => {
    const cluster = Math.floor(pos / 2);
    const scenario = ['sk-s7', 'lma-6', 'demo-armor'][cluster % 3]!;
    const baseSeed = `gate-${cluster}`;
    const mirror = pos % 2 === 1;
    const seed = mirror ? `${baseSeed}-MIRROR` : baseSeed;
    const attackerWon = labels[rank]!;
    const features = Array.from({ length: N_FEATURES }, () => 0);
    features[idx('P')] = (rank - 125) / 125;
    features[idx('pAtt')] = (attackerWon ? 0.8 : -0.8) + (next() - 0.5) * 1.6;
    features[idx(`scn:${scenario}`)] = 1;
    for (let turn = 1; turn <= 4; turn++) rows.push({ scenario, game: `${scenario}|${seed}|a-vs-b`, seed, baseSeed, mirror, turn, attackerWon, features: [...features] });
  });
  return rows;
}

/** A model whose probability rises with `pAtt` (the learned value of the fixture) or is constant (`useless`). */
function modelPath(name: string, kind: 'good' | 'useless'): string {
  const weights = Array.from({ length: N_FEATURES }, () => 0);
  if (kind === 'good') weights[idx('pAtt')] = 3;
  const doc = buildModelDoc(
    { mean: Array.from({ length: N_FEATURES }, () => 0), scale: Array.from({ length: N_FEATURES }, () => 1), weights, bias: 0 },
    { dataHash: 'd'.repeat(64), seedPrefix: 'r4trn', games: 10, rows: 30, lambda: 1, trainerCommit: 'c'.repeat(40), enginePin: 'e'.repeat(40) },
  );
  return write(name, serialiseModel(doc));
}

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['value-gate', ...args], {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { code, out, err };
}

const outDir = (): string => join(dir, 'out');
const small = ['--resamples', '100'];

describe('[VEX-002] the fixture reproduces the baseline of R3', () => {
  it('[VEX-002] its evaluate AUC on the turn 2 and 4 rows rounds to 0.656', async () => {
    const rows = write('rows.json', rowsFile(gateRowsOf()));
    const r = await run(['--model', modelPath('m.json', 'good'), '--rows', rows, '--out', outDir(), ...small]);
    expect(r.err).toBe('');
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.baselineCheck.observed).toBeCloseTo(0.656, 12);
    expect(j.baselineCheck.expected).toBe(R3_BASELINE_AUC);
  });
});

describe('[VEX-002] arena value-gate: usage', () => {
  it('[VEX-002] is documented in the usage text', () => {
    expect(USAGE).toContain('arena value-gate --model <model.json> --rows <rows.json> --out <dir> [--resamples 2000] [--seed 1] [--force]');
  });
});

describe('[VEX-002] arena value-gate: refusals exit 2 before anything is written', () => {
  const good = (): { model: string; rows: string } => ({ model: modelPath('m.json', 'good'), rows: write('rows.json', rowsFile(gateRowsOf())) });

  it('requires --model, --rows and --out', async () => {
    const { model, rows } = good();
    for (const [args, missing] of [[['--rows', rows, '--out', outDir()], 'model'], [['--model', model, '--out', outDir()], 'rows'], [['--model', model, '--rows', rows], 'out']] as [string[], string][]) {
      const r = await run(args);
      expect(r.code, missing).toBe(2);
      expect(r.err).toContain(`--${missing} is required`);
    }
    expect(existsSync(outDir())).toBe(false);
  });

  it('refuses a missing, unparsable or invalid model', async () => {
    const { rows } = good();
    const bad = [join(dir, 'nope.json'), write('broken.json', '{nope'), write('empty.json', {}), write('wrong.json', { ...JSON.parse(readFileSync(modelPath('m0.json', 'good'), 'utf8')), featureNames: ['x'] })];
    for (const model of bad) {
      const r = await run(['--model', model, '--rows', rows, '--out', outDir()]);
      expect(r.code, model).toBe(2);
      expect(r.err).toContain(model.split('/').pop()!);
    }
    expect(existsSync(outDir())).toBe(false);
  });

  it('refuses rows whose seeds are not gate (the training rows), naming the seed', async () => {
    const train = write('train.json', rowsFile(syntheticRows({ clusters: 8, prefix: 'r4trn' })));
    const r = await run(['--model', modelPath('m.json', 'good'), '--rows', train, '--out', outDir()]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('r4trn-0');
    expect(existsSync(outDir())).toBe(false);
  });

  it('refuses rows whose featureNames differ from VALUE_FEATURE_NAMES, a missing rows file and a rows file with no rows', async () => {
    const model = modelPath('m.json', 'good');
    const names = [...VALUE_FEATURE_NAMES];
    names[0] = 'Q';
    const wrongNames = write('names.json', rowsFile(syntheticRows({ clusters: 2, prefix: 'gate' }), names));
    const r = await run(['--model', model, '--rows', wrongNames, '--out', outDir()]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('featureNames');
    expect((await run(['--model', model, '--rows', join(dir, 'nope.json'), '--out', outDir()])).code).toBe(2);
    expect((await run(['--model', model, '--rows', write('none.json', rowsFile([])), '--out', outDir()])).code).toBe(2);
    expect(existsSync(outDir())).toBe(false);
  });

  it('refuses a bad --resamples, a bad --seed and an unknown option', async () => {
    const { model, rows } = good();
    for (const bad of [['--resamples', '0'], ['--resamples', 'abc'], ['--resamples', '1.5'], ['--seed', '-1'], ['--seed', 'x'], ['--bogus', 'x']]) {
      const r = await run(['--model', model, '--rows', rows, '--out', outDir(), ...bad]);
      expect(r.code, bad.join(' ')).toBe(2);
      expect(r.err, bad.join(' ')).toMatch(/--resamples|--seed|bogus/);
    }
    expect(existsSync(outDir())).toBe(false);
  });

  it('refuses an existing gate.json without --force, leaving it as it was; --force overwrites', async () => {
    const { model, rows } = good();
    mkdirSync(outDir());
    const existing = write('out/gate.json', 'precious');
    const r = await run(['--model', model, '--rows', rows, '--out', outDir(), ...small]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--force');
    expect(readFileSync(existing, 'utf8')).toBe('precious');
    expect(readdirSync(outDir())).toEqual(['gate.json']);
    expect((await run(['--model', model, '--rows', rows, '--out', outDir(), ...small, '--force'])).code).toBe(0);
    expect(JSON.parse(readFileSync(existing, 'utf8')).verdict).toBe('pass');
  });

  it('refuses an --out that is a file', async () => {
    const { model, rows } = good();
    const file = write('afile', 'x');
    const r = await run(['--model', model, '--rows', rows, '--out', file]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('not a directory');
    expect(readFileSync(file, 'utf8')).toBe('x');
  });
});

describe('[VEX-002] arena value-gate: a run on tiny synthetic rows (no game is played)', () => {
  it('pass: writes gate.json and gate.md, prints the verdict, exits 0', async () => {
    const rowsPath = write('rows.json', rowsFile(gateRowsOf()));
    const model = modelPath('m.json', 'good');
    const r = await run(['--model', model, '--rows', rowsPath, '--out', outDir(), ...small]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(readdirSync(outDir()).sort()).toEqual(['gate.json', 'gate.md']);
    expect(r.out).toContain('verdict: pass');
    expect(r.out).not.toContain('R4 stops');
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.verdict).toBe('pass');
    expect(j.model).toEqual(expect.objectContaining({ path: model, hash: loadValueModel(JSON.parse(readFileSync(model, 'utf8'))).hash }));
    expect(j.rows).toEqual(expect.objectContaining({ path: rowsPath, sha256: createHash('sha256').update(readFileSync(rowsPath)).digest('hex'), rows: 1000, games: 250, clusters: 125 }));
    expect(j.bootstrap).toEqual(expect.objectContaining({ resamples: 100, seed: 1, resamplesUsed: 100, clusters: 125 }));
    expect(j.baselineCheck).toEqual({ expected: 0.656, observed: expect.any(Number), reproduced: true });
    expect(j.gate.rows).toBe(500);
    expect(j.gate.games).toBe(250);
    expect(j.gate.aucBaseline).toBeCloseTo(0.656, 12);
    expect(j.gate.aucLearned).toBeGreaterThan(0.75);
    expect(j.gate.diff).toBeCloseTo(j.gate.aucLearned - j.gate.aucBaseline, 12);
    expect(j.gate.ci[0]).toBeGreaterThan(0);
    expect(j.gate.ci[0]).toBeLessThan(j.gate.diff);
    expect(j.gate.ci[1]).toBeGreaterThan(j.gate.diff);
  });

  it('reports the extras: all rows, per turn, per scenario, log-loss, calibration (ten bins) and the counts of the test file', async () => {
    const rowsPath = write('rows.json', rowsFile(gateRowsOf()));
    await run(['--model', modelPath('m.json', 'good'), '--rows', rowsPath, '--out', outDir(), ...small]);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.all.rows).toBe(1000);
    expect(j.all.aucBaseline).toBeCloseTo(0.656, 12);
    expect(j.all.ci).toHaveLength(2);
    expect(j.perTurn.map((t: { turn: number }) => t.turn)).toEqual([1, 2, 3, 4]);
    for (const t of j.perTurn) expect(t).toEqual(expect.objectContaining({ n: 250, aucLearned: expect.any(Number), aucBaseline: expect.any(Number) }));
    expect(j.perScenario.map((s: { scenario: string }) => s.scenario)).toEqual(['demo-armor', 'lma-6', 'sk-s7']);
    for (const s of j.perScenario) expect(s).toEqual(expect.objectContaining({ n: expect.any(Number), aucLearned: expect.any(Number), aucBaseline: expect.any(Number) }));
    expect(j.perScenario.reduce((a: number, s: { n: number }) => a + s.n, 0)).toBe(500);
    expect(j.logLoss.gate.learned).toBeGreaterThan(0);
    expect(j.logLoss.gate.baseline).toBeGreaterThan(0);
    expect(j.logLoss.all.learned).toBeGreaterThan(0);
    expect(j.calibration).toHaveLength(10);
    expect(j.calibration.reduce((a: number, b: { n: number }) => a + b.n, 0)).toBe(500);
    expect(j.counts.games).toBe(250);
    expect(j.counts.rows).toBe(1000);
    expect(j.counts.clusters).toBe(125);
    expect(Object.keys(j.counts.perScenario).sort()).toEqual(['demo-armor', 'lma-6', 'sk-s7']);
    const per = Object.values(j.counts.perScenario) as { games: number; rows: number; clusters: number }[];
    expect([per.reduce((a, s) => a + s.games, 0), per.reduce((a, s) => a + s.rows, 0), per.reduce((a, s) => a + s.clusters, 0)]).toEqual([250, 1000, 125]);
  });

  it('writes an English markdown report with the tables the experiment notes need', async () => {
    await run(['--model', modelPath('m.json', 'good'), '--rows', write('rows.json', rowsFile(gateRowsOf())), '--out', outDir(), ...small]);
    const md = readFileSync(join(outDir(), 'gate.md'), 'utf8');
    for (const h of ['# Learned value: predictive gate', '## Verdict', '## Gate rows', '## Baseline check', '## All Player Turns', '## Per Player Turn', '## Per scenario', '## Log-loss', '## Calibration', '## Test rows']) {
      expect(md, h).toContain(h);
    }
    expect(md).toContain('| scenario | rows | learned AUC | evaluate AUC |');
    expect(md).toContain('| bin | n | mean predicted | observed attacker win rate |');
    expect(md).toContain('pass');
    expect(md.endsWith('\n')).toBe(true);
  });

  it('is deterministic: two runs give the same gate.json and gate.md bytes', async () => {
    const args = ['--model', modelPath('m.json', 'good'), '--rows', write('rows.json', rowsFile(gateRowsOf())), ...small];
    await run([...args, '--out', join(dir, 'a')]);
    await run([...args, '--out', join(dir, 'b')]);
    for (const f of ['gate.json', 'gate.md']) expect(readFileSync(join(dir, 'b', f), 'utf8')).toBe(readFileSync(join(dir, 'a', f), 'utf8'));
  });

  it('uses the default of 2000 resamples and seed 1 when not given', async () => {
    const rows = write('rows.json', rowsFile(gateRowsOf().filter((r) => r.turn === 2 || r.turn === 4)));
    await run(['--model', modelPath('m.json', 'good'), '--rows', rows, '--out', outDir()]);
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.bootstrap).toEqual(expect.objectContaining({ resamples: 2000, seed: 1 }));
  }, 60_000);

  it('learned value not better: a model without signal exits 1 with the stop message, the files are written', async () => {
    const r = await run(['--model', modelPath('m.json', 'useless'), '--rows', write('rows.json', rowsFile(gateRowsOf())), '--out', outDir(), ...small]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('verdict: learned value not better');
    expect(r.out).toContain('R4 stops: learned value not better');
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.verdict).toBe('learned value not better');
    expect(j.gate.aucLearned).toBeLessThan(j.gate.aucBaseline);
    expect(existsSync(join(outDir(), 'gate.md'))).toBe(true);
  });

  it('baseline not reproduced: rows that are not the R3 gate positions exit 1 as a data problem, with no gate verdict', async () => {
    const rows = write('rows.json', rowsFile(syntheticRows({ clusters: 40, prefix: 'gate', turns: 4, rngSeed: 4 })));
    const r = await run(['--model', modelPath('m.json', 'good'), '--rows', rows, '--out', outDir(), ...small]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('verdict: baseline not reproduced');
    expect(r.out).toContain('0.656');
    expect(r.out).not.toContain('R4 stops: learned value not better');
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.verdict).toBe('baseline not reproduced');
    expect(j.baselineCheck.reproduced).toBe(false);
  });

  it('insufficient data: gate rows of one class only exit 1', async () => {
    const rows = write('rows.json', rowsFile(gateRowsOf().map((r) => ({ ...r, attackerWon: true }))));
    const r = await run(['--model', modelPath('m.json', 'good'), '--rows', rows, '--out', outDir(), ...small]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('verdict: insufficient data');
    const j = JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8'));
    expect(j.verdict).toBe('insufficient data');
    expect(j.gate.aucLearned).toBeNull(); // JSON has no NaN
    expect(j.gate.ci).toBeNull();
    expect(readFileSync(join(outDir(), 'gate.md'), 'utf8')).toContain('n/a');
  });

  it('a rows file without Player Turn 2 and 4 rows has no gate rows: insufficient data', async () => {
    const rows = write('rows.json', rowsFile(gateRowsOf().filter((r) => r.turn === 1 || r.turn === 3)));
    const r = await run(['--model', modelPath('m.json', 'good'), '--rows', rows, '--out', outDir(), ...small]);
    expect(r.code).toBe(1);
    expect(JSON.parse(readFileSync(join(outDir(), 'gate.json'), 'utf8')).verdict).toBe('insufficient data');
  });

  it('plays no game and starts no pool: the driver imports neither the pool nor the game player', async () => {
    const src = readFileSync(new URL('../src/value/gateRun.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/(pool|play|worker|tasks)'/);
  });
});
