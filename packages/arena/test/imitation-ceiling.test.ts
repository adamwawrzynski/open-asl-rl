import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION_TYPES } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';
import {
  CEILING_MIN_MOVE_STEP,
  CEILING_MIN_OVERALL,
  CEILING_MIN_TYPE_DECISIONS,
  CeilingAccumulator,
  decisionCeiling,
} from '../src/imitation/ceiling';
import { ImitationCeilingRefusal, runImitationCeiling } from '../src/imitation/ceilingRun';
import { clusterSplit, writeDataset, type SplitName } from '../src/imitation/dataset';
import type { ImitationSample } from '../src/imitation/sample';
import { GATE_SCENARIOS } from '../src/search/gate';
import { makeSample, mulberry32 } from './imitationData';

/**
 * [IMF-004] `arena imitation-ceiling`: the separability ceiling of a split (the expected top-1 of an oracle that picks uniformly among the candidates whose
 * (type index, numeric vector) is identical to the recorded one), the stop conditions on the VALIDATION split, and the test split refused always.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imf-ceiling-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TYPE = (name: string): number => {
  const i = (ACTION_TYPES as readonly string[]).indexOf(name);
  if (i < 0) throw new Error(`no action type ${name}`);
  return i;
};
const STEP = TYPE('move.step');

/** A candidate list of `n` entries of which the first `identical` are the same vector (and the chosen one is index 0); the others are all distinct from it and each other. */
function candidates(n: number, identical: number, type: number): { typeIndex: number; numeric: number[] }[] {
  return Array.from({ length: n }, (_, i) => ({ typeIndex: type, numeric: [i < identical ? 0.25 : 10 + i, 0.5, -1.5] }));
}

describe('[IMF-004] ceiling arithmetic: one decision', () => {
  it('2 identical-vector candidates, one chosen: 0.5', () => {
    expect(decisionCeiling(candidates(2, 2, STEP), 0)).toBe(0.5);
  });

  it('all vectors distinct: 1.0', () => {
    expect(decisionCeiling(candidates(5, 1, STEP), 0)).toBe(1);
  });

  it('4 identical, one chosen: 0.25 (whichever of the identical ones is the recorded one)', () => {
    expect(decisionCeiling(candidates(6, 4, STEP), 0)).toBe(0.25);
    expect(decisionCeiling(candidates(6, 4, STEP), 3)).toBe(0.25);
  });

  it('identity needs the equal type index AND the equal numeric vector: a same vector of another type, or a vector that differs in one entry, is distinct', () => {
    const c = candidates(3, 3, STEP);
    c[1]!.typeIndex = TYPE('advance');
    expect(decisionCeiling(c, 0)).toBe(0.5);
    const d = candidates(3, 3, STEP);
    d[2]!.numeric[2] = -1.5000001;
    expect(decisionCeiling(d, 0)).toBe(0.5);
  });

  it('the float32 values are compared exactly as they are: the smallest float32 step is a difference', () => {
    const a = Math.fround(0.1);
    const b = Math.fround(0.1 + 1e-8); // the next float32 above 0.1
    expect(a).not.toBe(b);
    expect(decisionCeiling([{ typeIndex: 1, numeric: [a] }, { typeIndex: 1, numeric: [b] }], 0)).toBe(1);
    expect(decisionCeiling([{ typeIndex: 1, numeric: [a] }, { typeIndex: 1, numeric: [a] }], 1)).toBe(0.5);
  });

  it('refuses a chosen index that is not a candidate', () => {
    expect(() => decisionCeiling(candidates(2, 1, STEP), 2)).toThrow(/chosen/);
  });
});

describe('[IMF-004] ceiling arithmetic: the weighted mean and the types', () => {
  const add = (acc: CeilingAccumulator, type: string, n: number, identical: number, times: number): void => {
    for (let i = 0; i < times; i++) acc.add(candidates(n, identical, TYPE(type)), 0, type);
  };

  it('the overall ceiling is the decision-weighted mean of the decisions (150 at 0.5, 150 at 1.0, 100 at 0.25 -> 0.625)', () => {
    const acc = new CeilingAccumulator();
    add(acc, 'move.step', 4, 2, 150);
    add(acc, 'move.step', 3, 1, 150);
    add(acc, 'move.step', 5, 4, 100);
    const r = acc.result(CEILING_MIN_TYPE_DECISIONS);
    expect(r.decisions).toBe(400);
    expect(r.ceiling).toBeCloseTo(0.625, 12);
  });

  it('per action type (of the recorded action) only for types with at least 100 decisions: a type with 99 is not listed, and still counts in the overall ceiling', () => {
    const acc = new CeilingAccumulator();
    add(acc, 'move.step', 4, 2, 100); // listed, 0.5
    add(acc, 'advance', 3, 1, 100); // listed, 1.0
    add(acc, 'defFire', 4, 2, 99); // not listed
    const r = acc.result(CEILING_MIN_TYPE_DECISIONS);
    expect(r.perActionType.map((t) => t.actionType)).toEqual(['advance', 'move.step']);
    expect(r.perActionType.find((t) => t.actionType === 'move.step')).toEqual({ actionType: 'move.step', decisions: 100, ceiling: 0.5 });
    expect(r.perActionType.find((t) => t.actionType === 'advance')).toEqual({ actionType: 'advance', decisions: 100, ceiling: 1 });
    expect(r.unlisted).toEqual({ types: 1, decisions: 99 });
    expect(r.decisions).toBe(299);
    expect(r.ceiling).toBeCloseTo((50 + 100 + 49.5) / 299, 12);
  });

  it('an empty accumulator has no ceiling (null), not 0 or NaN', () => {
    const r = new CeilingAccumulator().result(CEILING_MIN_TYPE_DECISIONS);
    expect(r).toMatchObject({ decisions: 0, ceiling: null, perActionType: [] });
  });

  it('the thresholds are the spec values', () => {
    expect([CEILING_MIN_OVERALL, CEILING_MIN_MOVE_STEP, CEILING_MIN_TYPE_DECISIONS]).toEqual([0.9, 0.85, 100]);
  });
});

// ------------------------------------------------------------------------------------------------------------------ synthetic datasets

/** `count` clusters (scenario, baseSeed) of the split, in a fixed order. */
function clustersOf(split: SplitName, count: number): { scenario: string; baseSeed: string }[] {
  const out: { scenario: string; baseSeed: string }[] = [];
  for (let k = 0; out.length < count && k < 100000; k++) {
    const scenario = GATE_SCENARIOS[k % GATE_SCENARIOS.length]!;
    const baseSeed = `r5trn-${Math.floor(k / GATE_SCENARIOS.length)}`;
    if (clusterSplit(scenario, baseSeed) === split) out.push({ scenario, baseSeed });
  }
  return out;
}

interface Group {
  split: SplitName;
  type: string;
  /** Candidates per decision and how many of them are identical to the chosen (the chosen included). */
  n: number;
  identical: number;
  count: number;
}

/** A dataset on disk made of the groups of decisions (5 decisions per cluster of the group's split); schema 2 vectors, as in the R5b experiment. */
async function datasetOf(groups: Group[], name = 'dataset'): Promise<{ dir: string; samples: ImitationSample[] }> {
  const rnd = mulberry32(7);
  const samples: ImitationSample[] = [];
  const used: Record<SplitName, number> = { train: 0, validation: 0, test: 0 };
  for (const g of groups) {
    const need = Math.ceil(g.count / 5);
    const clusters = clustersOf(g.split, used[g.split] + need).slice(used[g.split]);
    used[g.split] += need;
    let made = 0;
    for (const c of clusters) {
      for (let d = 0; d < 5 && made < g.count; d++, made++) {
        const s = makeSample({ ...c, decisionIndex: made, n: g.n, rnd, featureSchema: 2 });
        const vec = s.candidates[0]!.numeric.slice();
        s.candidates.forEach((cand, i) => {
          cand.typeIndex = TYPE(g.type);
          cand.numeric = i < g.identical ? vec.slice() : cand.numeric.map((x, j) => x + (j === 0 ? 100 + i : 0));
        });
        s.chosen = 0;
        s.meta.actionType = g.type;
        samples.push(s);
      }
    }
  }
  const out = join(dir, name);
  await writeDataset(samples, out, { shardSamples: 400, teacher: { id: 'mcts2', paramsHash: 'h' }, seedPrefixes: ['r5trn'], engineCommit: 'e'.repeat(40), featureSchema: 2 });
  return { dir: out, samples };
}

async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['imitation-ceiling', ...args], { stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: (s: string) => ((err += s), true) } });
  return { code, out, err };
}

const readJson = (p: string): Record<string, any> => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;

describe('[IMF-004] arena imitation-ceiling: the dataset and the split', () => {
  it('is documented in the usage text', () => {
    expect(USAGE).toContain('arena imitation-ceiling --dataset <dir> --split train|validation [--out <dir>]');
  });

  it('ceiling arithmetic on a synthetic dataset: the ceilings of the groups (0.5, 1.0, 0.25) and their decision-weighted mean, per type for types of at least 100 decisions', async () => {
    const ds = await datasetOf([
      { split: 'validation', type: 'move.step', n: 4, identical: 2, count: 150 }, // 0.5
      { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 150 }, // 1.0
      { split: 'validation', type: 'move.step', n: 5, identical: 4, count: 100 }, // 0.25
      { split: 'validation', type: 'defFire', n: 3, identical: 1, count: 99 }, // not listed
      { split: 'train', type: 'advance', n: 3, identical: 3, count: 50 },
    ]);
    const out = join(dir, 'out');
    const r = await cli(['--dataset', ds.dir, '--split', 'validation', '--out', out]);
    const rec = readJson(join(out, 'imitation-ceiling.json'));
    expect(rec.split).toBe('validation');
    expect(rec.overall.decisions).toBe(499);
    expect(rec.overall.ceiling).toBeCloseTo((75 + 150 + 25 + 99) / 499, 10);
    expect(rec.perActionType).toEqual([{ actionType: 'move.step', decisions: 400, ceiling: 0.625 }]);
    expect(rec.unlisted).toEqual({ types: 1, decisions: 99 });
    // overall 0.70 is below 0.90: the stop; the numbers are in the record anyway
    expect(r.code).toBe(2);
  });

  it('reads the requested split only: no sample of another split is decoded', async () => {
    const ds = await datasetOf([
      { split: 'train', type: 'move.step', n: 3, identical: 1, count: 40 },
      { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 30 },
      { split: 'test', type: 'move.step', n: 3, identical: 1, count: 20 },
    ]);
    const decoded: SplitName[] = [];
    const r = await runImitationCeiling({ dataset: ds.dir, split: 'validation', commandLine: 'x' }, { stdout: { write: () => true } }, { onDecode: (s) => decoded.push(s) });
    expect(r.record.overall.decisions).toBe(30);
    expect(decoded).toHaveLength(30);
    expect(new Set(decoded)).toEqual(new Set(['validation']));
    const t: SplitName[] = [];
    await runImitationCeiling({ dataset: ds.dir, split: 'train', commandLine: 'x' }, { stdout: { write: () => true } }, { onDecode: (s) => t.push(s) });
    expect(t).toHaveLength(40);
    expect(new Set(t)).toEqual(new Set(['train']));
  });

  it('a train split is reported but decides nothing (the conditions of IMF-004 are on the validation split): exit 0 and no verdict', async () => {
    const ds = await datasetOf([{ split: 'train', type: 'move.step', n: 4, identical: 4, count: 120 }]);
    const r = await cli(['--dataset', ds.dir, '--split', 'train', '--out', join(dir, 'out')]);
    expect(r.code).toBe(0);
    const rec = readJson(join(dir, 'out', 'imitation-ceiling.json'));
    expect(rec.verdict).toBe('informational');
    expect(rec.overall.ceiling).toBe(0.25);
  });
});

describe('[IMF-004] arena imitation-ceiling: the stop on a failed threshold', () => {
  /** 1000 decisions of another type at 1.0 keep the overall ceiling high; move.step has `stepGroups`. */
  const withStep = (stepGroups: Group[]): Group[] => [{ split: 'validation', type: 'advance', n: 3, identical: 1, count: 1000 }, ...stepGroups];

  it('move.step ceiling 0.80 on the validation split (overall above 0.90): exit 2, names the failed condition and the threshold 0.85, the record holds the numbers and the thresholds', async () => {
    const ds = await datasetOf(
      withStep([
        { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 60 }, // 1.0
        { split: 'validation', type: 'move.step', n: 4, identical: 2, count: 40 }, // 0.5
      ]),
    );
    const out = join(dir, 'out');
    const r = await cli(['--dataset', ds.dir, '--split', 'validation', '--out', out]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/move\.step/);
    expect(r.err).toMatch(/0\.80/);
    expect(r.err).toMatch(/0\.85/);
    expect(r.err).not.toMatch(/over all decisions/);
    const rec = readJson(join(out, 'imitation-ceiling.json'));
    expect(rec.verdict).toBe('fail');
    expect(rec.pass).toBe(false);
    expect(rec.thresholds).toEqual({ overall: 0.9, moveStep: 0.85, minTypeDecisions: 100 });
    expect(rec.overall.ceiling).toBeGreaterThan(0.9);
    expect(rec.perActionType.find((t: { actionType: string }) => t.actionType === 'move.step').ceiling).toBeCloseTo(0.8, 12);
    expect(rec.conditions.map((c: { id: string; pass: boolean }) => [c.id, c.pass])).toEqual([
      ['overall', true],
      ['move.step', false],
    ]);
    expect(readFileSync(join(out, 'imitation-ceiling.md'), 'utf8')).toMatch(/fail/i);
  });

  it('overall ceiling below 0.90 (move.step at 1.0): exit 2, names the overall condition and the threshold 0.90', async () => {
    const ds = await datasetOf([
      { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 100 }, // 1.0
      { split: 'validation', type: 'advance', n: 4, identical: 2, count: 100 }, // 0.5
    ]);
    const r = await cli(['--dataset', ds.dir, '--split', 'validation', '--out', join(dir, 'out')]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/over all decisions/);
    expect(r.err).toMatch(/0\.75/);
    expect(r.err).toMatch(/0\.90/);
    expect(r.err).not.toMatch(/move\.step.*below/);
  });

  it('both conditions failing are both named', async () => {
    const ds = await datasetOf([{ split: 'validation', type: 'move.step', n: 4, identical: 2, count: 120 }]);
    const r = await cli(['--dataset', ds.dir, '--split', 'validation']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/over all decisions/);
    expect(r.err).toMatch(/move\.step/);
  });

  it('both conditions passing: exit 0, the record says pass and holds the numbers; nothing is written without --out', async () => {
    const ds = await datasetOf(
      withStep([
        { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 80 }, // 1.0
        { split: 'validation', type: 'move.step', n: 4, identical: 2, count: 20 }, // 0.5 -> 0.90
      ]),
    );
    const out = join(dir, 'out');
    const r = await cli(['--dataset', ds.dir, '--split', 'validation', '--out', out]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const rec = readJson(join(out, 'imitation-ceiling.json'));
    expect(rec.verdict).toBe('pass');
    expect(rec.pass).toBe(true);
    expect(rec.overall.ceiling).toBeCloseTo(0.9909, 3);
    expect(rec.dataset.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.featureSchema).toBe(2);
    expect(r.out).toMatch(/pass/);
    const none = await cli(['--dataset', ds.dir, '--split', 'validation']);
    expect(none.code).toBe(0);
    expect(existsSync(join(dir, 'imitation-ceiling.json'))).toBe(false);
  });

  it('a ceiling exactly at a threshold passes (the stop is "below")', async () => {
    const ds = await datasetOf([
      { split: 'validation', type: 'advance', n: 3, identical: 1, count: 900 }, // 1.0
      { split: 'validation', type: 'move.step', n: 4, identical: 2, count: 100 }, // 0.5 -> overall 0.95; move.step 0.5 fails
    ]);
    const hooks = { thresholds: { moveStep: 0.5 } };
    const r = await runImitationCeiling({ dataset: ds.dir, split: 'validation', commandLine: 'x' }, { stdout: { write: () => true } }, hooks);
    expect(r.exitCode).toBe(0);
    expect(r.record.overall.ceiling).toBeCloseTo(0.95, 12);
  });

  it('the overall ceiling exactly at its threshold passes too', async () => {
    const ds = await datasetOf([
      { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 100 }, // 1.0
      { split: 'validation', type: 'advance', n: 4, identical: 2, count: 100 }, // 0.5 -> overall exactly 0.75
    ]);
    const at = await runImitationCeiling({ dataset: ds.dir, split: 'validation', commandLine: 'x' }, { stdout: { write: () => true } }, { thresholds: { overall: 0.75 } });
    expect(at.record.overall.ceiling).toBe(0.75);
    expect(at.exitCode).toBe(0);
    const above = await runImitationCeiling({ dataset: ds.dir, split: 'validation', commandLine: 'x' }, { stdout: { write: () => true } }, { thresholds: { overall: 0.7501 } });
    expect(above.exitCode).toBe(2);
  });

  it('move.step with fewer than 100 decisions cannot be evaluated: that is a failed condition, not a pass', async () => {
    const ds = await datasetOf([
      { split: 'validation', type: 'advance', n: 3, identical: 1, count: 500 },
      { split: 'validation', type: 'move.step', n: 3, identical: 1, count: 60 },
    ]);
    const r = await cli(['--dataset', ds.dir, '--split', 'validation']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/move\.step/);
    expect(r.err).toMatch(/fewer than 100|60/);
  });

  it('the thresholds are code constants: there is no flag for them (a flag is a usage error, exit 2) and the hooks of the runner are the only override', async () => {
    const ds = await datasetOf([{ split: 'validation', type: 'move.step', n: 4, identical: 2, count: 120 }]);
    for (const flag of ['--min-overall', '--min-move-step', '--threshold', '--min-type-decisions']) {
      const r = await cli(['--dataset', ds.dir, '--split', 'validation', flag, '0.1']);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/Unknown option|unknown option/i);
    }
    const hooked = await runImitationCeiling({ dataset: ds.dir, split: 'validation', commandLine: 'x' }, { stdout: { write: () => true } }, { thresholds: { overall: 0.4, moveStep: 0.4 } });
    expect(hooked.exitCode).toBe(0);
    expect(hooked.record.thresholds).toEqual({ overall: 0.4, moveStep: 0.4, minTypeDecisions: 100 });
  });
});

describe('[IMF-004] arena imitation-ceiling: the test split is refused always', () => {
  it('--split test: exit 2 with the refusal naming the test split, before the dataset is even looked at (a dataset that does not exist gives the same refusal)', async () => {
    const r = await cli(['--dataset', join(dir, 'does-not-exist'), '--split', 'test', '--out', join(dir, 'out')]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/test split/);
    expect(r.err).toMatch(/gate/);
    expect(r.err).not.toMatch(/manifest/);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('reads no test-split sample, on a real dataset that has one: the reader spy is never called', async () => {
    const ds = await datasetOf([
      { split: 'train', type: 'move.step', n: 3, identical: 1, count: 20 },
      { split: 'test', type: 'move.step', n: 3, identical: 1, count: 20 },
    ]);
    const decoded: SplitName[] = [];
    await expect(runImitationCeiling({ dataset: ds.dir, split: 'test', commandLine: 'x' }, { stdout: { write: () => true } }, { onDecode: (s) => decoded.push(s) })).rejects.toBeInstanceOf(ImitationCeilingRefusal);
    expect(decoded).toEqual([]);
    const r = await cli(['--dataset', ds.dir, '--split', 'test']);
    expect(r.code).toBe(2);
  });

  it('a split that is not train or validation is a usage error (exit 2); a missing --split too', async () => {
    const ds = await datasetOf([{ split: 'validation', type: 'move.step', n: 3, identical: 1, count: 20 }]);
    expect((await cli(['--dataset', ds.dir, '--split', 'all'])).code).toBe(2);
    expect((await cli(['--dataset', ds.dir])).code).toBe(2);
  });
});
