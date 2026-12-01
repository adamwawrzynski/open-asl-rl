import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import { loadPpoConfig, PpoTrainRefusal } from '../src/ppo/config';
import { PILOT_LIMIT_HOURS, assertFullRunDir, compareRolloutDirs, pilotVerdict, renderPilotMarkdown, runPilot, type PilotVerdictInput } from '../src/ppo/pilot';
import type { RolloutOptions } from '../src/ppo/rollout';
import { runPpoTrain } from '../src/ppo/train';
import { ENGINE_COMMIT, configObject, fakeDeps, newCalls, readJson, readJsonl, trainOptions, writeJson, type FakeOptions } from './ppoTrainFixtures';

/**
 * [PPO-006] The pilot: the verdict as a pure function of recorded numbers (checks 1 to 5, the 8 hour limit), the byte comparison of check 3, the guard that keeps a pilot out of selection and acceptance
 * (`assertFullRunDir`), and the orchestration `runPilot` / `arena ppo-pilot` with fakes. The one real end-to-end run is in `ppo-pilot-smoke.test.ts`.
 */

let root: string;
let model: string;
let n = 0;
const fresh = (name = 'pilot'): string => join(root, `${name}-${n++}`);
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-pilot-'));
  model = join(root, 'initial.json');
  writeFileSync(model, '{"initial":true}\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const cfgFile = (over: Record<string, unknown> = {}): string => writeJson(join(root, `cfg-${n++}`, 'r6-ppo-a.json'), configObject(model, over));

// ---- synthetic records for the pure verdict
const metricsLine = (k: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 1,
  iteration: k,
  decisions: 100,
  nonForcedDecisions: 70,
  episodes: 4,
  meanEpisodeReturn: 0.1 * k,
  winRate: 0.5,
  explainedVariance: 0.2,
  ratioCheck: { meanAbsLogRatio: 1e-7, maxAbsLogRatio: 1e-6, tolerance: 1e-3 },
  policyLoss: 0.1,
  valueLoss: 0.2,
  entropy: 1.2,
  approxKl: { mean: 0.001, max: 0.002 },
  clipFraction: 0.05,
  gradNorm: 0.3,
  rolloutMs: 600,
  trainMs: 400,
  iterationMs: 1000,
  loadavgStart: [1, 2, 3],
  loadavgEnd: [2, 2, 3],
  pilot: true,
  ...over,
});
const counts = (over: Record<string, unknown> = {}) => ({ episodes: 4, decisions: 100, forced: 30, candidates: 1500, wins: 1, losses: 2, draws: 1, capped: 0, emptyEpisodes: 0, ...over });
const finishedRun = { pilot: true, status: 'finished', configHash: 'h'.repeat(64), params: { workers: 6 } };
const EQUAL = { equal: true, differences: [], files: 12 };

/** A verdict input whose projection is exactly `hours` for iterations 100, selectEvery 100 (one evaluation of `selectionMs`). */
function input(over: Partial<PilotVerdictInput> = {}): PilotVerdictInput {
  return {
    metrics: [1, 2, 3].map((k) => metricsLine(k)),
    runJson: finishedRun,
    rolloutCompare: EQUAL,
    selectionMs: 0,
    loadavg: { before: 1.5, after: 2.5 },
    rolloutCounts: [counts(), counts(), counts()],
    config: { iterations: 100, selectEvery: 100, selectGames: 100, workers: 6 },
    ...over,
  };
}
const withIterationMs = (ms: number, over: Partial<PilotVerdictInput> = {}): PilotVerdictInput => input({ metrics: [1, 2, 3].map((k) => metricsLine(k, { iterationMs: ms })), ...over });
const check = (v: ReturnType<typeof pilotVerdict>, n: number) => v.checks.find((c) => c.n === n)!;

describe('PPO-006 the projection (check 4)', () => {
  it('PPO-006 a projection of 11 hours fails and the message names the 8 hour limit and both numbers', () => {
    const v = pilotVerdict(withIterationMs(396_000)); // 100 iterations * 396 s = 11 h
    expect(v.verdict).toBe('fail');
    expect(v.failed).toEqual([4]);
    const c = check(v, 4);
    expect(c.status).toBe('fail');
    expect(c.detail).toContain('11.00 h');
    expect(c.detail).toContain('8 hour limit');
    expect(c.threshold).toContain('8 h');
    expect((c.values as { projectedHours: number }).projectedHours).toBeCloseTo(11, 9);
  });

  it('PPO-006 7.9 hours pass, and the exact boundary of 8.0 hours passes (the limit is "at most 8 hours")', () => {
    expect(PILOT_LIMIT_HOURS).toBe(8);
    const below = pilotVerdict(withIterationMs(284_400)); // 7.9 h
    expect(check(below, 4).status).toBe('pass');
    expect(below.verdict).toBe('pass');
    const exact = pilotVerdict(withIterationMs(288_000)); // 8.0 h exactly
    expect((check(exact, 4).values as { projectedHours: number }).projectedHours).toBe(8);
    expect(check(exact, 4).status).toBe('pass');
    const over = pilotVerdict(withIterationMs(288_001));
    expect(check(over, 4).status).toBe('fail');
  });

  it('PPO-006 projectedHours = (iterations * meanIterationMs + (iterations / selectEvery) * selectionMs) / 3.6e6: a config with selectEvery 25 and 250 iterations adds 10 evaluations', () => {
    const base = { metrics: [1, 2, 3].map((k, i) => metricsLine(k, { iterationMs: [90_000, 100_000, 110_000][i] })), config: { iterations: 250, selectEvery: 25, selectGames: 100, workers: 6 } };
    const v = pilotVerdict(input({ ...base, selectionMs: 380_000 }));
    const values = check(v, 4).values as { projectedHours: number; meanIterationMs: number; selectionMs: number; evaluations: number; iterations: number };
    expect(values.meanIterationMs).toBe(100_000);
    expect(values.evaluations).toBe(10);
    expect(values.iterations).toBe(250);
    expect(values.projectedHours).toBe((250 * 100_000 + 10 * 380_000) / 3.6e6);
    expect(values.projectedHours).toBe(8);
    expect(check(v, 4).status).toBe('pass');
    // one more millisecond per evaluation tips it over: the selection term is in the sum
    const over = pilotVerdict(input({ ...base, selectionMs: 380_001 }));
    expect(check(over, 4).status).toBe('fail');
  });

  it('PPO-006 records the machine load before the first iteration and after the last, and the workers', () => {
    const v = pilotVerdict(input({ loadavg: { before: 0.75, after: 5.5 } }));
    expect(v.load).toEqual({ before: 0.75, after: 5.5 });
    expect(v.workers).toBe(6);
    expect(check(v, 4).values).toMatchObject({ loadBefore: 0.75, loadAfter: 5.5, workers: 6 });
    // the workers of the invocation (run.json params) win over the configured ones
    expect(pilotVerdict(input({ runJson: { ...finishedRun, params: { workers: 3 } } })).workers).toBe(3);
  });

  it('PPO-006 the projection is for one arm and says so', () => {
    expect(check(pilotVerdict(input()), 4).detail).toContain('one arm');
  });
});

describe('PPO-006 checks 1 and 2: finite losses and the importance ratio', () => {
  it('PPO-006 a non-finite diagnostic fails check 1 naming the iteration and the key (NaN, Infinity, and null: a non-finite number as JSON writes it)', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ policyLoss: Number.NaN }, 'policyLoss'],
      [{ approxKl: { mean: Number.POSITIVE_INFINITY, max: 0.1 } }, 'approxKl.mean'],
      [{ valueLoss: null }, 'valueLoss'],
    ];
    for (const [over, key] of cases) {
      const v = pilotVerdict(input({ metrics: [metricsLine(1), metricsLine(2, over), metricsLine(3)] }));
      const c = check(v, 1);
      expect(c.status).toBe('fail');
      expect(c.detail).toContain('iteration 2');
      expect(c.detail).toContain(key);
      expect(v.verdict).toBe('fail');
      expect(v.failed).toContain(1);
    }
  });

  it('PPO-006 fewer than three finished iterations fails check 1 naming the missing iteration', () => {
    const v = pilotVerdict(input({ metrics: [metricsLine(1), metricsLine(2)] }));
    expect(check(v, 1).status).toBe('fail');
    expect(check(v, 1).detail).toContain('iteration 3');
  });

  it('PPO-006 finite diagnostics in all three iterations pass check 1', () => {
    expect(check(pilotVerdict(input()), 1).status).toBe('pass');
  });

  it('PPO-006 check 2 reads the epoch-0 mean absolute log-ratio of every iteration and fails above the trainer tolerance (1e-3), naming the iteration and both numbers', () => {
    const ok = pilotVerdict(input());
    expect(check(ok, 2).status).toBe('pass');
    expect(check(ok, 2).detail).toContain('ratioCheck.meanAbsLogRatio');
    const bad = pilotVerdict(input({ metrics: [metricsLine(1), metricsLine(2), metricsLine(3, { ratioCheck: { meanAbsLogRatio: 0.002, maxAbsLogRatio: 0.01, tolerance: 1e-3 } })] }));
    expect(check(bad, 2).status).toBe('fail');
    expect(check(bad, 2).detail).toContain('iteration 3');
    expect(check(bad, 2).detail).toContain('0.002');
    expect(check(bad, 2).detail).toContain('0.001');
  });

  it('PPO-006 a metrics line without the ratio check fails check 2 (it is never assumed to hold)', () => {
    const v = pilotVerdict(input({ metrics: [metricsLine(1), metricsLine(2, { ratioCheck: undefined }), metricsLine(3)] }));
    expect(check(v, 2).status).toBe('fail');
    expect(check(v, 2).detail).toContain('iteration 2');
  });

  it('PPO-006 a failed run (the trainer refused or diverged) fails check 1 naming the iteration and the trainer message, and is a failed verdict', () => {
    const message = 'the trainer failed in iteration 2: the trainer exited with code 2: train_ppo: refused: training diverged: non-finite loss';
    const v = pilotVerdict(input({ metrics: [metricsLine(1)], runJson: { ...finishedRun, status: 'failed', error: message, failedIteration: 2 }, rolloutCompare: null, selectionMs: null, rolloutCounts: [counts()] }));
    expect(v.verdict).toBe('fail');
    expect(check(v, 1).status).toBe('fail');
    expect(check(v, 1).detail).toContain('iteration 2');
    expect(check(v, 1).detail).toContain('training diverged');
    // what was never measured is not a pass
    expect(check(v, 3).status).toBe('not-evaluated');
    expect(check(v, 4).status).toBe('not-evaluated');
    expect(v.failed).toContain(1);
  });

  it('PPO-006 a trainer refusal at the ratio check fails check 2 too, naming the iteration and the message', () => {
    const message = 'the trainer failed in iteration 1: the trainer exited with code 2: train_ppo: refused: stale log-probabilities: mean absolute log-ratio 0.5 above the tolerance 0.001';
    const v = pilotVerdict(input({ metrics: [], runJson: { ...finishedRun, status: 'failed', error: message, failedIteration: 1 }, rolloutCompare: null, selectionMs: null, rolloutCounts: [] }));
    expect(check(v, 2).status).toBe('fail');
    expect(check(v, 2).detail).toContain('iteration 1');
    expect(check(v, 2).detail).toContain('mean absolute log-ratio');
    expect(v.failed).toEqual(expect.arrayContaining([1, 2]));
  });
});

describe('PPO-006 check 3 and the report of check 5', () => {
  it('PPO-006 identical rollouts pass check 3; a difference fails it and names the file', () => {
    expect(check(pilotVerdict(input()), 3).status).toBe('pass');
    const v = pilotVerdict(input({ rolloutCompare: { equal: false, differences: ['logp.f32: sha256 differs'], files: 12 } }));
    expect(check(v, 3).status).toBe('fail');
    expect(check(v, 3).detail).toContain('logp.f32');
    expect(v.failed).toEqual([3]);
  });

  it('PPO-006 check 5 reports the forced share, decisions per episode, candidates per decision, the learner results and return per iteration, and the diagnostics of the last iteration, with no threshold', () => {
    const v = pilotVerdict(
      input({
        metrics: [metricsLine(1), metricsLine(2), metricsLine(3, { approxKl: { mean: 0.004, max: 0.01 }, clipFraction: 0.12, entropy: 0.9, explainedVariance: 0.45, meanEpisodeReturn: 0.77 })],
        rolloutCounts: [counts({ wins: 1, losses: 2, draws: 1 }), counts({ wins: 2, losses: 1, draws: 0, capped: 1 }), counts({ wins: 0, losses: 4, draws: 0 })],
      }),
    );
    const c = check(v, 5);
    expect(c.status).toBe('reported');
    expect(c.threshold).toBeNull();
    const r = c.values as {
      forcedShare: number;
      meanDecisionsPerEpisode: number;
      meanCandidatesPerDecision: number;
      learner: { iteration: number; wins: number; losses: number; draws: number; capped: number }[];
      meanEpisodeReturn: number[];
      lastIteration: Record<string, number>;
    };
    expect(r.forcedShare).toBeCloseTo(0.3, 12); // 90 of 300
    expect(r.meanDecisionsPerEpisode).toBe(25); // 300 decisions in 12 episodes
    expect(r.meanCandidatesPerDecision).toBe(15);
    expect(r.learner).toEqual([
      { iteration: 1, wins: 1, losses: 2, draws: 1, capped: 0 },
      { iteration: 2, wins: 2, losses: 1, draws: 0, capped: 1 },
      { iteration: 3, wins: 0, losses: 4, draws: 0, capped: 0 },
    ]);
    expect(r.meanEpisodeReturn).toEqual([0.1, 0.2, 0.77]);
    expect(r.lastIteration).toMatchObject({ approxKl: 0.004, clipFraction: 0.12, entropy: 0.9, explainedVariance: 0.45 });
    // a check 5 with nothing to report never fails the verdict
    expect(pilotVerdict(input({ rolloutCounts: [] })).verdict).toBe('pass');
  });

  it('PPO-006 check 5 reports the mean potential at the first learner decision, the mean per-episode shaping sum and the mean terminal term over the pilot episodes (no threshold)', () => {
    const ep = (phiStart: number | null, shapingSum: number, terminal: number) => ({ phiStart, shapingSum, terminal });
    // 4 episodes (one empty, without a first decision) over two iterations, the third iteration has no manifest
    const v = pilotVerdict(input({ rolloutEpisodes: [[ep(0.5, -0.4, 1), ep(null, 0, 0)], [ep(0.25, -0.2, -1), ep(0.75, 0.3, -1)], null] }));
    const c = check(v, 5);
    const r = c.values as { meanPhiStart: number; meanShapingSum: number; meanTerminal: number };
    expect(r.meanPhiStart).toBeCloseTo((0.5 + 0.25 + 0.75) / 3, 12); // 0.5: the empty episode has no first decision
    expect(r.meanShapingSum).toBeCloseTo((-0.4 + 0 - 0.2 + 0.3) / 4, 12); // -0.075
    expect(r.meanTerminal).toBeCloseTo((1 + 0 - 1 - 1) / 4, 12); // -0.25
    expect(c.detail).toContain('mean potential at the first learner decision 0.500');
    expect(c.detail).toContain('mean shaping sum per episode -0.075');
    expect(c.detail).toContain('mean terminal term per episode -0.250');
    expect(v.verdict).toBe('pass');
    const md = renderPilotMarkdown(v, { configPath: 'c.json', configHash: 'abc', runDir: '/r' });
    expect(md).toContain('mean potential at the first learner decision 0.500');
    // nothing measured: null, and the verdict does not depend on it
    const none = pilotVerdict(input({ rolloutEpisodes: [] }));
    expect(check(none, 5).values).toMatchObject({ meanPhiStart: null, meanShapingSum: null, meanTerminal: null });
    expect(none.verdict).toBe('pass');
  });

  it('PPO-006 every failed check is named with its number in the failed list and in pilot.md, with its threshold; a passing verdict says so', () => {
    const bad = pilotVerdict(withIterationMs(396_000, { rolloutCompare: { equal: false, differences: ['manifest.json: differs'], files: 12 } }));
    expect(bad.failed).toEqual([3, 4]);
    const md = renderPilotMarkdown(bad, { configPath: 'experiments/r6-ppo-x.json', configHash: 'abc', runDir: '/r' });
    expect(md).toContain('check 3');
    expect(md).toContain('check 4');
    expect(md).toMatch(/FAIL/);
    expect(md).toContain('8 hour limit');
    expect(md).toContain('manifest.json');
    for (const row of ['1', '2', '3', '4', '5']) expect(md).toContain(`| ${row} |`);
    const good = renderPilotMarkdown(pilotVerdict(input()), { configPath: 'c.json', configHash: 'abc', runDir: '/r' });
    expect(good).toMatch(/PASS/);
    expect(good).not.toMatch(/FAIL/);
  });
});

describe('PPO-006 check 3: the byte comparison of two rollout directories', () => {
  const FILES = ['context.f32', 'logp.f32', 'manifest.json'];
  function dir(over: Record<string, string> = {}): string {
    const d = fresh('rollout');
    mkdirSync(d, { recursive: true });
    const manifest = { schema: 1, modelSha256: 'm', seeds: ['r6trn-pilot-1-0'], counts: { episodes: 2 }, files: { 'logp.f32': 'x' } };
    const contents: Record<string, string> = { 'context.f32': 'AAAA', 'logp.f32': 'BBBB', 'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`, ...over };
    for (const f of FILES) writeFileSync(join(d, f), contents[f]!);
    return d;
  }

  it('PPO-006 identical directories are equal', () => {
    expect(compareRolloutDirs(dir(), dir())).toEqual({ equal: true, differences: [], files: 3 });
  });

  it('PPO-006 one byte changed in a shard fails naming the file (sha256)', () => {
    const r = compareRolloutDirs(dir(), dir({ 'logp.f32': 'BBBC' }));
    expect(r.equal).toBe(false);
    expect(r.differences).toHaveLength(1);
    expect(r.differences[0]).toContain('logp.f32');
    expect(r.differences[0]).toContain('sha256');
  });

  it('PPO-006 one manifest key changed fails naming the manifest and the key', () => {
    const changed = `${JSON.stringify({ schema: 1, modelSha256: 'm', seeds: ['r6trn-pilot-1-0'], counts: { episodes: 3 }, files: { 'logp.f32': 'x' } }, null, 2)}\n`;
    const r = compareRolloutDirs(dir(), dir({ 'manifest.json': changed }));
    expect(r.equal).toBe(false);
    expect(r.differences.join('\n')).toContain('manifest.json');
    expect(r.differences.join('\n')).toContain('counts');
  });

  it('PPO-006 a file missing on one side, or an extra one, fails naming it', () => {
    const a = dir();
    const b = dir();
    rmSync(join(b, 'context.f32'));
    writeFileSync(join(b, 'extra.bin'), 'x');
    const r = compareRolloutDirs(a, b);
    expect(r.equal).toBe(false);
    expect(r.differences.join('\n')).toContain('context.f32');
    expect(r.differences.join('\n')).toContain('extra.bin');
  });

  it('PPO-006 a directory that does not exist is a difference, not a pass', () => {
    const r = compareRolloutDirs(dir(), join(root, 'nope'));
    expect(r.equal).toBe(false);
  });
});

describe('PPO-006 the pilot is not a candidate: assertFullRunDir', () => {
  const runDir = (run: Record<string, unknown> | null): string => {
    const d = fresh('rd');
    mkdirSync(d, { recursive: true });
    if (run !== null) writeJson(join(d, 'run.json'), run);
    return d;
  };

  it('PPO-006 refuses a run directory with pilot: true, naming the pilot flag', () => {
    expect(() => assertFullRunDir(runDir({ pilot: true, status: 'finished' }))).toThrow(/pilot/);
    expect(() => assertFullRunDir(runDir({ pilot: true, status: 'finished' }))).toThrow(PpoTrainRefusal);
  });

  it('PPO-006 refuses a directory without run.json, an unreadable run.json and a failed run', () => {
    expect(() => assertFullRunDir(runDir(null))).toThrow(/run\.json/);
    const d = runDir(null);
    writeFileSync(join(d, 'run.json'), '{not json');
    expect(() => assertFullRunDir(d)).toThrow(/run\.json/);
    expect(() => assertFullRunDir(runDir({ pilot: false, status: 'failed', error: 'x' }))).toThrow(/failed/);
    expect(() => assertFullRunDir(join(root, 'does-not-exist'))).toThrow(/run\.json/);
  });

  it('PPO-006 refuses a run.json that does not say pilot: false (a missing flag is not a full run)', () => {
    expect(() => assertFullRunDir(runDir({ status: 'finished' }))).toThrow(/pilot/);
  });

  it('PPO-006 refuses the scratch directory of the timing measurement', () => {
    expect(() => assertFullRunDir(runDir({ pilot: false, status: 'finished', timingMeasurement: true }))).toThrow(/timing/);
  });

  it('PPO-006 accepts a finished or running full run and returns its run.json', () => {
    expect(assertFullRunDir(runDir({ pilot: false, status: 'finished', configHash: 'h' }))).toMatchObject({ configHash: 'h' });
    expect(() => assertFullRunDir(runDir({ pilot: false, status: 'running' }))).not.toThrow();
  });

  it('PPO-006 a run directory written by the real driver in pilot mode is refused, one in full mode is accepted', async () => {
    const pilotOut = fresh('driver-pilot');
    const config = cfgFile({ iterations: 4, selectEvery: 2 });
    await runPpoTrain(trainOptions(config, pilotOut, { pilot: true }), fakeDeps(newCalls()));
    expect(readJson(join(pilotOut, 'run.json'))['pilot']).toBe(true);
    expect(() => assertFullRunDir(pilotOut)).toThrow(/pilot/);

    const fullOut = fresh('driver-full');
    await runPpoTrain(trainOptions(config, fullOut), fakeDeps(newCalls()));
    expect(() => assertFullRunDir(fullOut)).not.toThrow();
  });
});

describe('PPO-006 runPilot with fakes', () => {
  function options(configPath: string, outDir: string, over: Record<string, unknown> = {}) {
    const { resume: _r, pilot: _p, stopAfter: _s, ...rest } = trainOptions(configPath, outDir);
    return { ...rest, commandLine: `arena ppo-pilot --config ${configPath} --out ${outDir}`, argv: ['ppo-pilot', '--config', configPath, '--out', outDir], ...over };
  }
  async function pilot(opts: { config?: Record<string, unknown>; fake?: FakeOptions; over?: Record<string, unknown>; deps?: Record<string, unknown>; out?: string } = {}) {
    const calls = newCalls();
    const out = opts.out ?? fresh();
    const configPath = cfgFile({ iterations: 4, selectEvery: 2, ...opts.config });
    const result = await runPilot(options(configPath, out, opts.over), { ...fakeDeps(calls, opts.fake), ...opts.deps });
    return { calls, out, configPath, result };
  }

  it('PPO-006 runs the driver in pilot mode (3 iterations, seeds r6trn-pilot, no in-loop selection), re-runs iteration 1 on ONE worker, times one selection, and writes pilot.json and pilot.md', async () => {
    const { calls, out, result } = await pilot();
    expect(calls.log).toEqual(['init', 'rollout 1', 'train 1', 'rollout 2', 'train 2', 'rollout 3', 'train 3', 'rollout 1', 'evaluate 3']);
    expect(result.passed).toBe(true);
    expect(result.failed).toEqual([]);
    expect(calls.rollouts.slice(0, 3).every((r) => r.seedPrefix === 'r6trn-pilot' && r.workers === 2)).toBe(true);
    expect(readJson(join(out, 'run.json'))).toMatchObject({ pilot: true, status: 'finished', iterationsDone: 3 });
    expect(existsSync(join(out, 'selection.jsonl'))).toBe(false); // no in-loop selection in a pilot
    for (const f of ['pilot.json', 'pilot.md']) expect(existsSync(join(out, f))).toBe(true);
    const pj = readJson(join(out, 'pilot.json'));
    expect(pj).toMatchObject({ pilot: true, verdict: 'pass', failed: [] });
    expect((pj['checks'] as { n: number }[]).map((c) => c.n)).toEqual([1, 2, 3, 4, 5]);
    expect(pj['configHash']).toBe(readJson(join(out, 'run.json'))['configHash']);
    const md = readFileSync(join(out, 'pilot.md'), 'utf8');
    expect(md).toMatch(/PASS/);
  });

  it('PPO-006 check 5 reads phiStart, shapingSum and terminal of every episode from the kept rollout manifests into pilot.json and pilot.md', async () => {
    const inner = fakeDeps(newCalls()).rollout!;
    const rollout = async (o: RolloutOptions) => {
      const r = await inner(o);
      const path = join(o.outDir, 'manifest.json');
      const m = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      m['episodes'] = [
        { ord: 0, seed: 's-0', mirror: false, result: 'win', decisions: 3, capped: false, phiStart: 0.5, shapingSum: -0.4, terminal: 1 },
        { ord: 1, seed: 's-0', mirror: true, result: 'loss', decisions: 2, capped: false, phiStart: 0.25, shapingSum: -0.1, terminal: -1 },
      ];
      writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
      return r;
    };
    const { out } = await pilot({ deps: { rollout } });
    const c5 = (readJson(join(out, 'pilot.json'))['checks'] as { n: number; values: Record<string, unknown> }[]).find((c) => c.n === 5)!;
    expect(c5.values['meanPhiStart'] as number).toBeCloseTo(0.375, 12);
    expect(c5.values['meanShapingSum'] as number).toBeCloseTo(-0.25, 12);
    expect(c5.values['meanTerminal'] as number).toBeCloseTo(0, 12);
    expect(readFileSync(join(out, 'pilot.md'), 'utf8')).toContain('mean potential at the first learner decision 0.375');
  });

  it('PPO-006 the rollouts of the pilot are kept (keepRollouts forced on for the pilot only), and the configuration hash is that of the file as written', async () => {
    const { out, configPath } = await pilot();
    for (const k of [1, 2, 3]) expect(existsSync(join(out, 'rollouts', `iter-${k}`, 'manifest.json'))).toBe(true);
    expect(readJson(join(out, 'run.json'))['configHash']).toBe(loadPpoConfig(configPath).hash);
    // a full run of the same configuration through the driver still deletes them
    const full = fresh('full');
    await runPpoTrain(trainOptions(configPath, full), fakeDeps(newCalls()));
    expect(existsSync(join(full, 'rollouts', 'iter-1'))).toBe(false);
  });

  it('PPO-006 check 3 re-runs iteration 1 with workers 1, the same model iter-0, the same seeds and opponent, into a temporary directory that is removed afterwards', async () => {
    const { calls, out } = await pilot({ over: { workers: 3 } });
    const [first, , , again] = calls.rollouts as [RolloutOptions, RolloutOptions, RolloutOptions, RolloutOptions];
    expect(first.workers).toBe(3);
    expect(again.workers).toBe(1);
    expect(again).toMatchObject({ iteration: 1, modelPath: join(out, 'models', 'iter-0.json'), seedPrefix: first.seedPrefix, opponent: first.opponent, games: first.games, gamma: first.gamma, mirror: true, scenarioId: first.scenarioId, side: first.side });
    expect(again.outDir).not.toBe(first.outDir);
    expect(again.outDir.startsWith(out)).toBe(false);
    expect(existsSync(again.outDir)).toBe(false);
    expect(readJson(join(out, 'pilot.json'))['workers']).toBe(3);
  });

  it('PPO-006 a rollout that is not the same on one worker fails check 3 naming the file, and the exit is a failed verdict', async () => {
    let calls = 0;
    const calls0 = newCalls();
    const out = fresh();
    const base = fakeDeps(calls0);
    const configPath = cfgFile({ iterations: 4, selectEvery: 2 });
    const result = await runPilot(options(configPath, out), {
      ...base,
      rollout: async (o: RolloutOptions) => {
        const r = await base.rollout!(o);
        calls++;
        if (o.workers === 1) writeFileSync(join(o.outDir, 'logp.f32'), 'different');
        else writeFileSync(join(o.outDir, 'logp.f32'), 'original');
        return r;
      },
    });
    expect(calls).toBe(4);
    expect(result.passed).toBe(false);
    expect(result.failed).toEqual([3]);
    expect(readJson(join(out, 'pilot.json'))['verdict']).toBe('fail');
    expect(readFileSync(join(out, 'pilot.md'), 'utf8')).toContain('logp.f32');
  });

  it('PPO-006 the timed selection evaluates the LAST pilot model in a scratch directory marked as a timing measurement, never in the pilot run directory, and never writes selection.jsonl', async () => {
    const { calls, out } = await pilot();
    expect(calls.evaluations).toEqual([{ run: join(out, 'selection-timing'), iteration: 3 }]);
    const scratch = join(out, 'selection-timing');
    expect(readJson(join(scratch, 'run.json'))).toMatchObject({ timingMeasurement: true, pilot: true });
    expect(readFileSync(join(scratch, 'models', 'iter-3.json'))).toEqual(readFileSync(join(out, 'models', 'iter-3.json')));
    expect(existsSync(join(out, 'selection'))).toBe(false);
    expect(existsSync(join(out, 'selection.jsonl'))).toBe(false);
    expect(() => assertFullRunDir(scratch)).toThrow();
    const pj = readJson(join(out, 'pilot.json'));
    expect(pj['selectionTiming']).toMatchObject({ measurement: true, iteration: 3, games: 4 });
    expect(typeof (pj['selectionTiming'] as { ms: number }).ms).toBe('number');
  });

  it('PPO-006 the projection uses the measured iteration times and the timed selection (fake clock: 5 ms per reading)', async () => {
    const { out } = await pilot({ config: { iterations: 4, selectEvery: 2 } });
    const pj = readJson(join(out, 'pilot.json'));
    const c4 = (pj['checks'] as { n: number; values: Record<string, number> }[]).find((c) => c.n === 4)!;
    const metrics = readJsonl(join(out, 'metrics.jsonl'));
    const mean = metrics.reduce((s, m) => s + (m['iterationMs'] as number), 0) / 3;
    expect(c4.values['meanIterationMs']).toBeCloseTo(mean, 9);
    expect(c4.values['evaluations']).toBe(2);
    expect(c4.values['projectedHours']).toBeCloseTo((4 * mean + 2 * c4.values['selectionMs']!) / 3.6e6, 12);
    expect(c4.values['loadBefore']).toBe(1);
    expect(c4.values['loadAfter']).toBe(1);
  });

  it('PPO-006 a projection above the limit is a failed verdict naming check 4 and the 8 hour limit, the full run is not started (pilot.json says fail)', async () => {
    const { result, out } = await pilot({ config: { iterations: 2_000_000_000, selectEvery: 2_000_000_000 } });
    expect(result.passed).toBe(false);
    expect(result.failed).toEqual([4]);
    expect(result.message).toContain('check 4');
    expect(result.message).toContain('8 hour limit');
    expect(readFileSync(join(out, 'pilot.md'), 'utf8')).toContain('8 hour limit');
  });

  it('PPO-006 a trainer failure in iteration 2 is a failed verdict (check 1, with the iteration and the trainer message), pilot.json and pilot.md are written, nothing more is played', async () => {
    const { calls, out, result } = await pilot({ fake: { failTrainAt: { iteration: 2, exitCode: 2, message: 'train_ppo: refused: training diverged: non-finite loss' } } });
    expect(result.passed).toBe(false);
    expect(result.failed).toContain(1);
    expect(result.message).toContain('check 1');
    expect(result.message).toContain('iteration 2');
    expect(result.message).toContain('training diverged');
    expect(calls.log).toEqual(['init', 'rollout 1', 'train 1', 'rollout 2', 'train 2']); // no re-run, no timed selection
    expect(readJson(join(out, 'run.json'))).toMatchObject({ pilot: true, status: 'failed' });
    expect(readJson(join(out, 'pilot.json'))).toMatchObject({ verdict: 'fail', pilot: true });
    expect(readFileSync(join(out, 'pilot.md'), 'utf8')).toContain('training diverged');
  });

  it('PPO-006 a failure to evaluate the timed selection is a failed check 4, not a crash, and the verdict is still written', async () => {
    const { result, out } = await pilot({ fake: { failEvaluateAt: 3 } });
    expect(result.passed).toBe(false);
    expect(result.failed).toEqual([4]);
    expect(readJson(join(out, 'pilot.json'))['verdict']).toBe('fail');
  });

  it('PPO-006 the pilot is NOT repeated: a second pilot into the same --out is refused naming pilot.json, before any game', async () => {
    const first = await pilot();
    const calls = newCalls();
    await expect(runPilot(options(first.configPath, first.out), fakeDeps(calls))).rejects.toThrow(/pilot\.json/);
    await expect(runPilot(options(first.configPath, first.out), fakeDeps(calls))).rejects.toThrow(PpoTrainRefusal);
    expect(calls.log).toEqual([]);
  });

  it('PPO-006 refuses before any game and creates nothing: an unknown config key, a non-frozen config, a non-empty --out', async () => {
    const calls = newCalls();
    const bad = writeJson(join(root, `cfg-${n++}`, 'bad.json'), { ...configObject(model), surprise: 1 });
    const out = fresh();
    await expect(runPilot(options(bad, out), fakeDeps(calls))).rejects.toThrow(/surprise/);
    expect(existsSync(out)).toBe(false);
    const full = fresh();
    mkdirSync(full, { recursive: true });
    writeFileSync(join(full, 'x'), 'x');
    await expect(runPilot(options(cfgFile(), full), fakeDeps(calls))).rejects.toThrow(/not empty/);
    expect(readdirSync(full)).toEqual(['x']);
    expect(calls.log).toEqual([]);
  });

  it('PPO-006 a trainer that dies with exit code 1 (a crash) is also a failed verdict, and pilot.json blocks a retry on the same --out', async () => {
    const { out, configPath, result } = await pilot({ fake: { failTrainAt: { iteration: 1, exitCode: 137, message: 'killed' } } });
    expect(result.passed).toBe(false);
    expect(result.failed).toContain(1);
    await expect(runPilot(options(configPath, out), fakeDeps(newCalls()))).rejects.toThrow(/pilot\.json/);
  });

  it('PPO-006 any failure inside the run (here a trainer that throws a plain error) is a failed verdict: the driver turns it into a failed run, the pilot into check 1', async () => {
    const base = fakeDeps(newCalls());
    const configPath = cfgFile({ iterations: 4, selectEvery: 2 });
    const result = await runPilot(options(configPath, fresh()), {
      ...base,
      train: async (c) => {
        if (c.kind === 'update') throw new Error('boom');
        await base.train!(c);
      },
    });
    expect(result.passed).toBe(false);
    expect(result.failed).toContain(1);
    expect(result.message).toContain('boom');
  });
});

describe('PPO-006 arena ppo-pilot', () => {
  function cli(argv: string[], fake: FakeOptions = {}) {
    const calls = newCalls();
    let out = '';
    let err = '';
    const io: CliIo = {
      stdout: { write: (s) => (out += s) },
      stderr: { write: (s) => (err += s) },
      env: { HOME: '/home/nobody' },
      hooks: { engine: () => ({ commit: ENGINE_COMMIT, dirty: false }), ppo: fakeDeps(calls, fake) },
    };
    return { calls, run: async () => ({ code: await main(argv, io), out, err }) };
  }

  it('PPO-006 exits 0 when all checks pass and prints the verdict line and the files', async () => {
    const out = fresh('cli');
    const { calls, run } = cli(['ppo-pilot', '--config', cfgFile({ iterations: 4, selectEvery: 2 }), '--out', out, '--workers', '3']);
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.out).toContain('PASS');
    expect(r.out).toContain(join(out, 'pilot.json'));
    expect(calls.rollouts[0]!.workers).toBe(3);
    expect(readJson(join(out, 'pilot.json'))['workers']).toBe(3);
  });

  it('PPO-006 exits 2 naming the failed check and its threshold when a check fails', async () => {
    const out = fresh('cli');
    const r = await cli(['ppo-pilot', '--config', cfgFile({ iterations: 2_000_000_000, selectEvery: 2_000_000_000 }), '--out', out]).run();
    expect(r.code).toBe(2);
    expect(r.err).toContain('check 4');
    expect(r.err).toContain('8 hour limit');
    expect(existsSync(join(out, 'pilot.json'))).toBe(true);
  });

  it('PPO-006 a failed trainer exits 2 naming check 1', async () => {
    const r = await cli(['ppo-pilot', '--config', cfgFile({ iterations: 4, selectEvery: 2 }), '--out', fresh('cli')], { failTrainAt: { iteration: 3, exitCode: 2, message: 'train_ppo: refused: training diverged' } }).run();
    expect(r.code).toBe(2);
    expect(r.err).toContain('check 1');
    expect(r.err).toContain('iteration 3');
  });

  it('PPO-006 refusals are exit code 2 before any game: unknown key, existing pilot.json (naming it), missing flags, workers 0', async () => {
    const bad = writeJson(join(root, `cfg-${n++}`, 'bad.json'), { ...configObject(model), surprise: 1 });
    const o1 = cli(['ppo-pilot', '--config', bad, '--out', fresh('cli')]);
    const r1 = await o1.run();
    expect(r1.code).toBe(2);
    expect(r1.err).toContain('surprise');
    expect(o1.calls.log).toEqual([]);

    const out = fresh('cli');
    const config = cfgFile({ iterations: 4, selectEvery: 2 });
    expect((await cli(['ppo-pilot', '--config', config, '--out', out]).run()).code).toBe(0);
    const again = cli(['ppo-pilot', '--config', config, '--out', out]);
    const r2 = await again.run();
    expect(r2.code).toBe(2);
    expect(r2.err).toContain('pilot.json');
    expect(again.calls.log).toEqual([]);

    expect((await cli(['ppo-pilot', '--out', out]).run()).code).toBe(2);
    expect((await cli(['ppo-pilot', '--config', config]).run()).code).toBe(2);
    expect((await cli(['ppo-pilot', '--config', config, '--out', fresh('cli'), '--workers', '0']).run()).code).toBe(2);
  });

  it('PPO-006 the usage text names the command, its flags and the exit codes', () => {
    const text = USAGE.slice(USAGE.indexOf('arena ppo-pilot'));
    expect(USAGE).toContain('arena ppo-pilot --config');
    for (const flag of ['--out', '--workers', '--python-cmd', 'pilot.json', 'pilot.md', 'exit code 2']) expect(text).toContain(flag);
  });

  it('PPO-006 the pilot of an unfrozen selection or acceptance training family is refused like ppo-train (r6acc as the training prefix)', async () => {
    const c = writeJson(join(root, `cfg-${n++}`, 'fence.json'), configObject(model, { seedPrefixes: { train: 'r6acc', select: 'r6sel', accept: 'r6acc' } }));
    const o = cli(['ppo-pilot', '--config', c, '--out', fresh('cli')]);
    const r = await o.run();
    expect(r.code).toBe(2);
    expect(r.err).toContain('r6acc');
    expect(o.calls.log).toEqual([]);
  });
});
