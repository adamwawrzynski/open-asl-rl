import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';
import { clusterSplit } from '../src/imitation/dataset';
import {
  FEATCOST_DECISIONS,
  FEATCOST_MAX_CORE_SECONDS,
  FEATCOST_SEED,
  FeatcostSamplesError,
  parseFeatcostSamples,
  projectCost,
  summarizeFeatcost,
} from '../src/imitation/featcost';
import { runImitationFeatcost } from '../src/imitation/featcostRun';
import { RecordWriter } from '../src/record';
import { clusterSplit as forkClusterSplit, fnv1a32 as forkFnv } from '../../../vendor/open-asl/packages/bots/eval/featcost';
import { fnv1a32 } from '../src/value/split';

/**
 * [IMF-004] `arena imitation-featcost`: the projected cost of one game = the MEAN per-decision featurisation time of 2000 decisions drawn from the train
 * split (the samples file of the fork sampler) x the median number of decisions per game of the R5 student arm (read from the R5 acceptance record), against
 * the 3.0 core-second threshold. It reads no sample of the dataset (the samples file only; the dataset manifest only when given).
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imf-featcost-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

describe('[IMF-004] cost projection arithmetic', () => {
  it('the mean featurisation time 4 ms per decision and 600 decisions per game project 2.4 core-seconds; 6 ms project 3.6', () => {
    expect(projectCost(4, 600)).toBeCloseTo(2.4, 12);
    expect(projectCost(6, 600)).toBeCloseTo(3.6, 12);
  });

  it('the threshold is 3.0 core-seconds and the draw is 2000 decisions by a fixed seed', () => {
    expect(FEATCOST_MAX_CORE_SECONDS).toBe(3.0);
    expect(FEATCOST_DECISIONS).toBe(2000);
    expect(FEATCOST_SEED).toBe('imf004-featcost');
  });
});

// ------------------------------------------------------------------------------------------------------------------ fixtures

interface SampleOptions {
  /** The mean of the schema 2 times in ms: 1900 decisions of 1 ms and 100 of the time that makes the mean (the median stays 1 ms). */
  meanMs?: number;
  decisions?: number;
  pilot?: boolean;
  seed?: string;
  split?: string;
  manifestSha?: string;
  enginePin?: string;
}

/** A samples file of the fork sampler: schema 2 times with a skewed distribution (few large decisions dominate), schema 1 times a tenth of them. */
function samplesDoc(o: SampleOptions = {}): Record<string, any> {
  const n = o.decisions ?? 2000;
  const mean = o.meanMs ?? 4;
  const big = n === 2000 ? (mean * n - 1900) / 100 : 50;
  const ms2 = Array.from({ length: n }, (_, i) => (n === 2000 ? (i % 20 === 0 ? big : 1) : 1 + (i % 3)));
  const scenarios = ['sk-s7', 'lma-6', 'sk-s28'];
  return {
    schema: 1,
    kind: 'imit-featcost-samples',
    enginePin: o.enginePin ?? 'a'.repeat(40),
    loadavgBefore: [1.5, 1.2, 1.1],
    loadavgAfter: [1.6, 1.3, 1.1],
    config: { split: o.split ?? 'train', decisions: n, seed: o.seed ?? FEATCOST_SEED, calls: 1, warmup: 30 },
    source: {
      dir: '/records',
      files: ['games-0001.jsonl.gz'],
      gamesSeen: 560,
      gamesUsed: 440,
      trainDecisions: 75330,
      seedPrefixes: ['r5trn'],
      manifest: { path: '/m/manifest.json', sha256: o.manifestSha ?? 'f'.repeat(64), trainSamples: 75330, teacher: { id: 'mcts2', paramsHash: 'h' } },
      pilot: o.pilot ?? false,
    },
    decisions: {
      scenario: ms2.map((_, i) => scenarios[i % 3]),
      game: ms2.map((_, i) => `g${i % 40}`),
      candidates: ms2.map((_, i) => 2 + (i % 17)),
      ms2,
      ms1: ms2.map((x) => x / 10),
    },
  };
}

function writeSamples(o: SampleOptions = {}, name = 'featcost-samples.json'): string {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(samplesDoc(o)));
  return p;
}

interface R5Options {
  /** The decisions of the student seat of each student game. */
  student?: number[];
  /** Override the aggregates of validation.json. */
  validation?: Record<string, unknown> | null;
}

/** An R5 acceptance directory: the games of three arms (only the `imit` seat is the student arm) and the validation.json aggregates. */
function r5Dir(o: R5Options = {}, name = 'r5-accept'): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  const student = o.student ?? [500, 600, 700, 600, 900];
  const w = new RecordWriter(join(d, 'games-0001.jsonl.gz'));
  const rec = (key: string, bots: Record<string, { id: string }>, stats: Record<string, { decisions: number }> | undefined): string =>
    `${JSON.stringify({ v: 1, key, run: { id: 'r' }, rulesVersion: 'x', los: 'grid', scenarioId: 'sk-s7', balance: [], seed: 'r5acc-0', mirror: false, bots, ...(stats ? { searchStats: stats } : {}), actions: [], checkpoints: [], result: { winner: 'ru' }, capped: false, steps: 1, ms: 1, progress: {} })}\n`;
  student.forEach((n, i) => w.appendLine(rec(`s${i}`, { ru: { id: i % 2 ? 'imit' : 'heuristic2' }, ge: { id: i % 2 ? 'heuristic2' : 'imit' } }, i % 2 ? { ru: { decisions: n } } : { ge: { decisions: n } })));
  // the other arms: the teacher (a search bot with statistics) and default Heuristic 2 (none); they are not the student arm
  for (let i = 0; i < 3; i++) w.appendLine(rec(`t${i}`, { ru: { id: 'mcts2' }, ge: { id: 'heuristic2' } }, { ru: { decisions: 40 + i } }));
  for (let i = 0; i < 3; i++) w.appendLine(rec(`h${i}`, { ru: { id: 'heuristic2' }, ge: { id: 'heuristic2' } }, undefined));
  w.close();
  if (o.validation !== null) {
    writeFileSync(join(d, 'validation.json'), JSON.stringify({ version: 1, mode: 'imitation', student: { searchStats: { games: student.length, decisions: student.reduce((a, b) => a + b, 0) } }, ...(o.validation ?? {}) }));
  }
  return d;
}

async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['imitation-featcost', ...args], { stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: (s: string) => ((err += s), true) } });
  return { code, out, err };
}
const readJson = (p: string): Record<string, any> => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;
const R5_MEDIAN_600 = [500, 600, 700, 600, 900];

describe('[IMF-004] arena imitation-featcost: usage', () => {
  it('is documented in the usage text', () => {
    expect(USAGE).toContain('arena imitation-featcost --samples <featcost-samples.json> --r5-accept <dir> [--dataset <dir>] [--engine-pin <commit>] [--out <dir>] [--pilot]');
  });
});

describe('[IMF-004] arena imitation-featcost: the projection and the verdict', () => {
  it('mean 4 ms x median 600 decisions = 2.4 core-seconds: passes (exit 0); the record holds the numbers, the median and p90 next to the mean, the load and the schema 1 timings', async () => {
    const out = join(dir, 'out');
    const r = await cli(['--samples', writeSamples({ meanMs: 4 }), '--r5-accept', r5Dir({ student: R5_MEDIAN_600 }), '--out', out]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const rec = readJson(join(out, 'imitation-featcost.json'));
    expect(rec.verdict).toBe('pass');
    expect(rec.pass).toBe(true);
    expect(rec.pilot).toBe(false);
    expect(rec.threshold).toEqual({ maxCoreSeconds: 3.0 });
    expect(rec.r5.decisionsPerGame.median).toBe(600);
    expect(rec.r5.games).toBe(5);
    expect(rec.schema2.mean).toBeCloseTo(4, 10);
    expect(rec.schema2.median).toBe(1);
    expect(rec.schema2.p90).toBe(1);
    expect(rec.schema2.n).toBe(2000);
    expect(rec.schema1.mean).toBeCloseTo(0.4, 10);
    expect(rec.projection.coreSeconds).toBeCloseTo(2.4, 10);
    expect(rec.projection.coreSecondsSchema1).toBeCloseTo(0.24, 10);
    expect(rec.load).toEqual({ before: [1.5, 1.2, 1.1], after: [1.6, 1.3, 1.1] });
    const md = readFileSync(join(out, 'imitation-featcost.md'), 'utf8');
    expect(md).toMatch(/2\.400/);
    expect(md).toMatch(/mean/);
    expect(md).toMatch(/median/);
    expect(md).toMatch(/p90/);
    expect(md).toMatch(/schema 1/);
    expect(md).toMatch(/1\.50, 1\.20, 1\.10/);
    expect(md).toMatch(/1\.60, 1\.30, 1\.10/);
    expect(r.out).toMatch(/2\.400/);
    expect(r.out).toMatch(/pass/);
  });

  it('mean 6 ms x 600 = 3.6 core-seconds: fails with the refusal code 2 naming the 3.0 threshold, the projection and the mean; the record is written', async () => {
    const out = join(dir, 'out');
    const r = await cli(['--samples', writeSamples({ meanMs: 6 }), '--r5-accept', r5Dir({ student: R5_MEDIAN_600 }), '--out', out]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/3\.600/);
    expect(r.err).toMatch(/3\.0/);
    const rec = readJson(join(out, 'imitation-featcost.json'));
    expect(rec.verdict).toBe('fail');
    expect(rec.pass).toBe(false);
    expect(rec.projection.coreSeconds).toBeCloseTo(3.6, 10);
  });

  it('the projection uses the MEAN: with the median (1 ms) the same samples would project 0.6 and pass, with the mean (6 ms) they fail', async () => {
    const r = await cli(['--samples', writeSamples({ meanMs: 6 }), '--r5-accept', r5Dir({ student: R5_MEDIAN_600 })]);
    expect(r.code).toBe(2);
    expect(summarizeFeatcost(parseFeatcostSamples(samplesDoc({ meanMs: 6 }))).schema2).toMatchObject({ median: 1, p90: 1 });
  });

  it('a projection exactly at 3.0 passes (the check fails when the projection is above the threshold)', async () => {
    const r = await cli(['--samples', writeSamples({ meanMs: 5 }), '--r5-accept', r5Dir({ student: R5_MEDIAN_600 })]);
    expect(r.code).toBe(0);
  });

  it('the median decisions per game is that of the student arm only: the games of the teacher and of the default Heuristic 2 are not in it, and a student seated as defender counts', async () => {
    const out = join(dir, 'out');
    await cli(['--samples', writeSamples(), '--r5-accept', r5Dir({ student: [100, 200, 300, 400, 5000, 6000] }), '--out', out]);
    const rec = readJson(join(out, 'imitation-featcost.json'));
    expect(rec.r5.games).toBe(6);
    // nearest-rank median of an even sample is its lower middle value, as in the cost pass
    expect(rec.r5.decisionsPerGame.median).toBe(300);
    expect(rec.r5.decisionsPerGame.mean).toBeCloseTo(2000, 6);
  });

  it('a per-scenario table of the schema 2 times is in the report', async () => {
    const out = join(dir, 'out');
    await cli(['--samples', writeSamples(), '--r5-accept', r5Dir(), '--out', out]);
    const md = readFileSync(join(out, 'imitation-featcost.md'), 'utf8');
    for (const s of ['sk-s7', 'lma-6', 'sk-s28']) expect(md).toContain(s);
    expect(Object.keys(readJson(join(out, 'imitation-featcost.json')).perScenario).sort()).toEqual(['lma-6', 'sk-s28', 'sk-s7']);
  });

  it('the threshold is a code constant: no flag for it, the hook of the runner is the only override', async () => {
    const s = writeSamples({ meanMs: 6 });
    const r5 = r5Dir({ student: R5_MEDIAN_600 });
    for (const flag of ['--max-core-seconds', '--threshold']) expect((await cli(['--samples', s, '--r5-accept', r5, flag, '9'])).code).toBe(2);
    const run = await runImitationFeatcost({ samples: s, r5Accept: r5, commandLine: 'x' }, { stdout: { write: () => true } }, { maxCoreSeconds: 4 });
    expect(run.exitCode).toBe(0);
    expect(run.record.threshold).toEqual({ maxCoreSeconds: 4 });
  });
});

describe('[IMF-004] arena imitation-featcost: what the input must be', () => {
  it('reads only the samples file and the R5 record: the dataset manifest is read only when --dataset is given and its hash must be the one the sampler recorded', async () => {
    const man = join(dir, 'ds');
    mkdirSync(man);
    writeFileSync(join(man, 'manifest.json'), '{"x":1}\n');
    const good = writeSamples({ manifestSha: sha('{"x":1}\n') }, 'good.json');
    const bad = writeSamples({ manifestSha: 'e'.repeat(64) }, 'bad.json');
    const r5 = r5Dir({ student: R5_MEDIAN_600 });
    expect((await cli(['--samples', good, '--r5-accept', r5, '--dataset', man])).code).toBe(0);
    const r = await cli(['--samples', bad, '--r5-accept', r5, '--dataset', man]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/dataset/);
  });

  it('a samples file that is not the IMF-004 draw is refused (2000 decisions, the fixed seed, the train split, not a pilot) before anything is written', async () => {
    const r5 = r5Dir({ student: R5_MEDIAN_600 });
    const out = join(dir, 'out');
    for (const [o, re] of [
      [{ decisions: 30 }, /2000/],
      [{ seed: 'other' }, /seed/],
      [{ split: 'validation' }, /train/],
      [{ pilot: true }, /pilot/],
    ] as [SampleOptions, RegExp][]) {
      const r = await cli(['--samples', writeSamples(o), '--r5-accept', r5, '--out', out]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(re);
      expect(existsSync(out)).toBe(false);
    }
  });

  it('--pilot accepts a pilot file (any size), stamps the report as NOT the IMF-004 measurement and exits 0 whatever the projection; --pilot with a real draw is refused', async () => {
    const r5 = r5Dir({ student: R5_MEDIAN_600 });
    const out = join(dir, 'out');
    const r = await cli(['--samples', writeSamples({ pilot: true, decisions: 30 }), '--r5-accept', r5, '--pilot', '--out', out]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/NOT the IMF-004 measurement/);
    const rec = readJson(join(out, 'imitation-featcost.json'));
    expect(rec.pilot).toBe(true);
    expect(rec.verdict).toBe('pilot');
    expect(readFileSync(join(out, 'imitation-featcost.md'), 'utf8')).toMatch(/NOT the IMF-004 measurement/);
    const real = await cli(['--samples', writeSamples(), '--r5-accept', r5, '--pilot']);
    expect(real.code).toBe(2);
  });

  it('--engine-pin must match the engine the sampler ran at (the full commit or a prefix of 7 or more)', async () => {
    const r5 = r5Dir({ student: R5_MEDIAN_600 });
    const s = writeSamples({ enginePin: 'abcdef0123456789abcdef0123456789abcdef01' });
    expect((await cli(['--samples', s, '--r5-accept', r5, '--engine-pin', 'abcdef0'])).code).toBe(0);
    const r = await cli(['--samples', s, '--r5-accept', r5, '--engine-pin', '1234567']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/engine/);
  });

  it('the R5 record must agree with its validation.json: the games and the decisions of the student arm are checked, a missing validation.json or another mode is refused', async () => {
    const s = writeSamples();
    const wrongDecisions = r5Dir({ student: R5_MEDIAN_600, validation: { student: { searchStats: { games: 5, decisions: 1 } } } }, 'a');
    const wrongGames = r5Dir({ student: R5_MEDIAN_600, validation: { student: { searchStats: { games: 4, decisions: 3300 } } } }, 'b');
    const noValidation = r5Dir({ student: R5_MEDIAN_600, validation: null }, 'c');
    const wrongMode = r5Dir({ student: R5_MEDIAN_600, validation: { mode: 'search' } }, 'd');
    for (const d of [wrongDecisions, wrongGames, noValidation, wrongMode]) {
      const r = await cli(['--samples', s, '--r5-accept', d]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/r5-accept|validation\.json/);
    }
  });

  it('a student game without the search statistics of its seat is refused (the decisions of that game are unknown)', async () => {
    const d = r5Dir({ student: R5_MEDIAN_600 }, 'x');
    const w = new RecordWriter(join(d, 'games-0002.jsonl.gz'));
    w.appendLine(`${JSON.stringify({ v: 1, key: 'bad', run: { id: 'r' }, rulesVersion: 'x', los: 'grid', scenarioId: 'sk-s7', balance: [], seed: 'r5acc-0', mirror: false, bots: { ru: { id: 'imit' }, ge: { id: 'heuristic2' } }, actions: [], checkpoints: [], result: { winner: 'ru' }, capped: false, steps: 1, ms: 1, progress: {} })}\n`);
    w.close();
    const r = await cli(['--samples', writeSamples(), '--r5-accept', d]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/searchStats|decisions/);
  });

  it('a samples file of the wrong kind or shape is refused naming the problem', () => {
    const doc = samplesDoc();
    expect(() => parseFeatcostSamples({ ...doc, kind: 'imit-decision-cost' })).toThrow(FeatcostSamplesError);
    expect(() => parseFeatcostSamples({ ...doc, schema: 2 })).toThrow(/schema/);
    expect(() => parseFeatcostSamples({ ...doc, decisions: { ...doc['decisions'], ms2: doc['decisions'].ms2.slice(1) } })).toThrow(/ms2/);
    expect(() => parseFeatcostSamples({ ...doc, decisions: { ...doc['decisions'], ms1: doc['decisions'].ms1.map((x: number, i: number) => (i === 3 ? -1 : x)) } })).toThrow(/ms1\[3\]/);
    expect(() => parseFeatcostSamples({ ...doc, loadavgBefore: [1, 2] })).toThrow(/loadavgBefore/);
    expect(() => parseFeatcostSamples(null)).toThrow(FeatcostSamplesError);
  });

  it('requires --samples and --r5-accept', async () => {
    expect((await cli(['--r5-accept', r5Dir()])).code).toBe(2);
    expect((await cli(['--samples', writeSamples()])).code).toBe(2);
  });
});

describe('[IMF-004] the sampler and the dataset use the same split rule', () => {
  it('the fork sampler cluster split equals the dataset writer split on 600 (scenario, seed) pairs', () => {
    const scenarios = ['sk-s7', 'sk-s8', 'sk-s19', 'sk-s28', 'lma-6', 'lma-7', 'lma-8', 'demo-crossroads'];
    for (let k = 0; k < 600; k++) {
      const scenario = scenarios[k % scenarios.length]!;
      const seed = `r5trn-${k}`;
      expect(forkFnv(`${scenario}|${seed}`)).toBe(fnv1a32(`${scenario}|${seed}`));
      expect(forkClusterSplit(scenario, seed)).toBe(clusterSplit(scenario, seed));
    }
  });
});
