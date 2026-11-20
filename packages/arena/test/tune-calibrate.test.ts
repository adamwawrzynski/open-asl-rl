import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import type { RunRef } from '../src/provenance';
import { aggregateCalibration, GATE_SD, type CalibrationEval } from '../src/tune/calibrate';
import { runCalibration } from '../src/tune/calibrateRun';
import { defaultEvalConfig } from '../src/tune/config';
import type { CandidateResult } from '../src/tune/evaluate';
import { ALL_IN_PROBE } from '../src/tune/run';
import { loadSpace, vectorHash } from '../src/tune/space';

const OPPONENTS = [
  { spec: 'heuristic2', weight: 0.6, gamesPerScenario: 6 },
  { spec: 'pass', weight: 0.4, gamesPerScenario: 4 },
];

/** One evaluation with the given objective and timings; `rates` is the win rate of scenario `a` (10 games), `b` is always 5 of 10. */
function evalOf(objective: number, o: Partial<CalibrationEval> & { rateA?: number } = {}): CalibrationEval {
  const { rateA = 0.5, ...rest } = o;
  return {
    label: 'default',
    seedPrefix: 'cal0-g0',
    objective,
    perOpponent: { heuristic2: { wins: 6, games: 12 }, pass: { wins: 4, games: 8 } },
    perScenario: { a: { wins: Math.round(rateA * 10), games: 10 }, b: { wins: 5, games: 10 } },
    failed: 0,
    flagged: false,
    diagnostics: { outcomeThrows: 0, dispatchErrors: 0 },
    games: 20,
    wallSeconds: 100,
    coreSeconds: 480,
    efficiency: 0.8,
    ...rest,
  };
}

describe('[TUN-005] aggregateCalibration', () => {
  it('computes mean, sample SD (n-1) and SE of the default objective against hand-computed numbers', () => {
    // mean 0.5; squared deviations 0, .0016, .0016, .0004, .0004 = .004; / 4 = .001; SD = sqrt(.001); SE = SD / sqrt(5)
    const repeats = [0.5, 0.54, 0.46, 0.52, 0.48].map((o) => evalOf(o));
    const a = aggregateCalibration({ repeats, probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.n).toBe(5);
    expect(a.objective.mean).toBeCloseTo(0.5, 12);
    expect(a.objective.sd).toBeCloseTo(Math.sqrt(0.001), 12);
    expect(a.objective.se).toBeCloseTo(Math.sqrt(0.001) / Math.sqrt(5), 12);
  });

  it('fails the gate at SD 0.04 and passes it at SD 0.02 (the threshold is 0.03, SD > 0.03 fails)', () => {
    const at = (d: number) => aggregateCalibration({ repeats: [0.5 - d, 0.5, 0.5 + d].map((o) => evalOf(o)), probe: null, workers: 6, opponents: OPPONENTS }).gate;
    const bad = at(0.04);
    expect(bad.sd).toBeCloseTo(0.04, 12);
    expect(bad.threshold).toBe(0.03);
    expect(bad.pass).toBe(false);
    const good = at(0.02);
    expect(good.sd).toBeCloseTo(0.02, 12);
    expect(good.pass).toBe(true);
    expect(GATE_SD).toBe(0.03);
  });

  it('cannot judge the gate from a single repeat: SD is null and the gate does not pass', () => {
    const a = aggregateCalibration({ repeats: [evalOf(0.5)], probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.objective.sd).toBeNull();
    expect(a.objective.se).toBeNull();
    expect(a.gate).toEqual({ sd: null, threshold: 0.03, pass: false });
  });

  it('averages wall time, core-seconds and the parallel efficiency per candidate and sums failed and flagged', () => {
    const repeats = [
      evalOf(0.5, { wallSeconds: 100, coreSeconds: 480, efficiency: 0.8, failed: 1, flagged: false }),
      evalOf(0.5, { wallSeconds: 120, coreSeconds: 540, efficiency: 0.75, failed: 2, flagged: true }),
    ];
    const a = aggregateCalibration({ repeats, probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.wallSeconds.mean).toBe(110);
    expect(a.coreSeconds.mean).toBe(510);
    expect(a.efficiency.mean).toBeCloseTo(0.775, 12);
    expect(a.failed).toBe(3);
    expect(a.flagged).toBe(1);
  });

  it('per-scenario win-rate mean and SD across the repeats', () => {
    const repeats = [0.3, 0.5, 0.7].map((r) => evalOf(0.5, { rateA: r }));
    const a = aggregateCalibration({ repeats, probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.perScenario['a']!.mean).toBeCloseTo(0.5, 12);
    expect(a.perScenario['a']!.sd).toBeCloseTo(0.2, 12);
    expect(a.perScenario['b']!.mean).toBeCloseTo(0.5, 12);
    expect(a.perScenario['b']!.sd).toBeCloseTo(0, 12);
  });

  it('estimates the campaign wall time from the mean wall per candidate and from core-seconds over measured workers x efficiency', () => {
    const repeats = [evalOf(0.5, { wallSeconds: 100, coreSeconds: 480, efficiency: 0.8 }), evalOf(0.5, { wallSeconds: 100, coreSeconds: 480, efficiency: 0.8 })];
    const a = aggregateCalibration({ repeats, probe: null, workers: 6, opponents: OPPONENTS, campaigns: [{ popSize: 16, generations: 30 }] });
    const c = a.campaigns[0]!;
    expect(c).toMatchObject({ popSize: 16, generations: 30 });
    expect(c.wallSecondsFromWall).toBe(30 * 16 * 100);
    // 480 core-seconds / (6 workers x 0.8) = 100 s per candidate
    expect(c.wallSecondsFromCore).toBeCloseTo(30 * 16 * 100, 9);
    expect(c.wallHoursFromWall).toBeCloseTo((30 * 16 * 100) / 3600, 9);
  });

  it('parallel efficiency estimate for a record is core-seconds / (workers x wall)', () => {
    const a = aggregateCalibration({ repeats: [evalOf(0.5, { wallSeconds: 100, coreSeconds: 480, efficiency: 0.8 })], probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.efficiency.mean).toBeCloseTo(480 / (6 * 100), 12);
  });

  it('projects how the SD shrinks with more games (SD ~ 1/sqrt(n), an estimate) and the games that reach the target SD', () => {
    const repeats = [0.46, 0.5, 0.54].map((o) => evalOf(o, { games: 20 })); // SD 0.04
    const a = aggregateCalibration({ repeats, probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.projection.formula).toMatch(/1\/sqrt/);
    const at = (k: number) => a.projection.byMultiplier.find((p) => p.multiplier === k)!;
    expect(at(1).sd).toBeCloseTo(0.04, 12);
    expect(at(4).sd).toBeCloseTo(0.02, 12);
    expect(at(4).gamesPerCandidate).toBe(80);
    expect(a.projection.targetSd).toBe(0.02);
    // (0.04 / 0.02)^2 = 4 times the games
    expect(a.projection.multiplierForTarget).toBeCloseTo(4, 9);
    expect(a.projection.gamesForTarget).toBe(80);
  });

  it('binomial model SD from the recorded per-scenario wins: Var = 1/S^2 x sum_s p_s(1-p_s) x sum_o w_o^2 / g_o', () => {
    // scenario a: p = 0.5 -> 0.25 x (0.36/6 + 0.16/4) = 0.025; scenario b: p = 1 -> 0; objective var = (0.025 + 0) / 4
    const mk = (): CalibrationEval => evalOf(0.5, { perScenario: { a: { wins: 5, games: 10 }, b: { wins: 10, games: 10 } } });
    const a = aggregateCalibration({ repeats: [mk(), mk()], probe: null, workers: 6, opponents: OPPONENTS });
    expect(a.projection.modelSd).toBeCloseTo(Math.sqrt(0.00625), 12);
    expect(a.projection.modelSdByMultiplier.find((p) => p.multiplier === 4)!.sd).toBeCloseTo(Math.sqrt(0.00625) / 2, 12);
  });

  it('carries the ALL_IN probe row unchanged and null when there is none', () => {
    const probe = evalOf(0.1, { label: 'all-in', seedPrefix: 'calP-g0' });
    expect(aggregateCalibration({ repeats: [evalOf(0.5)], probe, workers: 6, opponents: OPPONENTS }).probe).toEqual(probe);
    expect(aggregateCalibration({ repeats: [evalOf(0.5)], probe: null, workers: 6, opponents: OPPONENTS }).probe).toBeNull();
  });
});

describe('[TUN-005] runCalibration', () => {
  let out: string;
  beforeEach(() => {
    out = mkdtempSync(join(tmpdir(), 'tune-cal-'));
  });
  afterEach(() => rmSync(out, { recursive: true, force: true }));

  const space = loadSpace({
    genes: [
      { name: 'wPathExposure', lo: 0, hi: 2, scale: 'linear' },
      { name: 'pStopThreat', lo: 0.5, hi: 16, scale: 'log' },
    ],
    fixed: {},
  });
  const RUN: RunRef = { id: 'run-1', command: 'pnpm arena tune-calibrate', startedAt: '2026-01-01T00:00:00.000Z', git: { commit: 'abc', branch: 'b', dirty: false, diffHash: null }, engineCommit: 'def' };

  /** A stub evaluator: the objective is scripted per call, no games are played. */
  function stub(objectives: number[]) {
    const calls: { overrides: Record<string, unknown>; gen: number; seedPrefix: string; outDir: string; train: string[]; games: number[] }[] = [];
    const evaluate = async (overrides: Record<string, number | boolean>, gen: number, cfg: ReturnType<typeof defaultEvalConfig>, outDir: string): Promise<CandidateResult> => {
      const i = calls.length;
      calls.push({ overrides, gen, seedPrefix: cfg.seedPrefix(gen), outDir, train: cfg.train, games: cfg.opponents.map((o) => o.gamesPerScenario) });
      return {
        hash: vectorHash(overrides),
        objective: objectives[i]!,
        perOpponent: { heuristic2: { wins: 3, games: 6 }, pass: { wins: 2, games: 4 } },
        perScenario: Object.fromEntries(cfg.train.map((s) => [s, { wins: 5, games: 10 }])),
        failed: 0,
        diagnostics: { outcomeThrows: 0, dispatchErrors: 0 },
        flagged: false,
      };
    };
    return { calls, evaluate };
  }

  it('evaluates the default five times under distinct seed prefixes, then the ALL_IN probe once, and writes calibration.json', async () => {
    const s = stub([0.5, 0.54, 0.46, 0.52, 0.48, 0.1]);
    let t = 0;
    const result = await runCalibration(
      { space, config: { ...defaultEvalConfig(), train: ['sk-s7', 'lma-4'] }, outDir: out, repeats: 5, seedTag: 'cal', campaigns: [{ popSize: 16, generations: 30 }] },
      { evaluate: s.evaluate, coreSeconds: () => 480, now: () => (t += 100_000), run: RUN },
    );
    expect(s.calls.map((c) => c.seedPrefix)).toEqual(['cal0-g0', 'cal1-g0', 'cal2-g0', 'cal3-g0', 'cal4-g0', 'calP-g0']);
    expect(new Set(s.calls.map((c) => c.seedPrefix)).size).toBe(6);
    expect(s.calls.some((c) => c.seedPrefix.startsWith('tune-g'))).toBe(false);
    // five default evaluations, then the probe, each in its own subdirectory
    expect(new Set(s.calls.map((c) => c.outDir)).size).toBe(6);
    for (const c of s.calls) expect(c.outDir.startsWith(out)).toBe(true);
    for (const c of s.calls.slice(0, 5)) expect(vectorHash(c.overrides as Record<string, number | boolean>)).toBe(vectorHash({}));
    expect(s.calls[5]!.overrides).toMatchObject({ wPathExposure: 0 });
    expect(vectorHash(s.calls[5]!.overrides as Record<string, number | boolean>)).not.toBe(vectorHash({}));
    expect(Object.keys(ALL_IN_PROBE).length).toBeGreaterThan(0);

    const file = JSON.parse(readFileSync(join(out, 'calibration.json'), 'utf8'));
    expect(existsSync(join(out, 'calibration.json'))).toBe(true);
    expect(file.run).toEqual(RUN);
    expect(file.workers).toBe(6);
    expect(file.repeats).toHaveLength(5);
    expect(file.repeats.map((r: CalibrationEval) => r.seedPrefix)).toEqual(['cal0-g0', 'cal1-g0', 'cal2-g0', 'cal3-g0', 'cal4-g0']);
    expect(file.probe).toMatchObject({ label: 'all-in', seedPrefix: 'calP-g0', objective: 0.1 });
    expect(file.aggregate.objective.mean).toBeCloseTo(0.5, 12);
    expect(file.aggregate.gate).toMatchObject({ threshold: 0.03, pass: false });
    expect(file.aggregate.gate.sd).toBeCloseTo(Math.sqrt(0.001), 12);
    // the clock ticks 100 s between the two reads around each call; 480 core-seconds / (6 x 100 s)
    expect(file.repeats[0]).toMatchObject({ wallSeconds: 100, coreSeconds: 480, games: 20 });
    expect(file.repeats[0].efficiency).toBeCloseTo(0.8, 12);
    expect(file.aggregate.campaigns[0]).toMatchObject({ popSize: 16, generations: 30 });
    expect(result.aggregate.n).toBe(5);
  });

  it('applies --games and --scenarios to a copy of the config, in the order of the opponents', async () => {
    const s = stub([0.5, 0.1]);
    await runCalibration(
      { space, config: { ...defaultEvalConfig(), train: ['sk-s7', 'lma-4'] }, outDir: out, repeats: 1, seedTag: 'cal', games: [2, 2], scenarios: ['sk-s7'] },
      { evaluate: s.evaluate, coreSeconds: () => 1, now: () => 0, run: RUN },
    );
    expect(s.calls.every((c) => c.train.join() === 'sk-s7' && c.games.join() === '2,2')).toBe(true);
    expect(s.calls).toHaveLength(2); // one default repeat and the probe
  });

  it('refuses a games list that does not match the opponents and a scenario outside the config', async () => {
    const deps = { evaluate: stub([]).evaluate, coreSeconds: () => 1, now: () => 0, run: RUN };
    const base = { space, config: { ...defaultEvalConfig(), train: ['sk-s7'] }, outDir: out, repeats: 1, seedTag: 'cal' };
    await expect(runCalibration({ ...base, games: [2] }, deps)).rejects.toThrow(/games/);
    await expect(runCalibration({ ...base, scenarios: ['lma-4'] }, deps)).rejects.toThrow(/lma-4/);
    await expect(runCalibration({ ...base, repeats: 0 }, deps)).rejects.toThrow(/repeats/);
  });
});

describe('[TUN-005] arena tune-calibrate arguments', () => {
  const run = async (args: string[]): Promise<{ code: number; err: string }> => {
    let err = '';
    const code = await main(['tune-calibrate', ...args], { stdout: { write: () => true }, stderr: { write: (m: string) => ((err += m), true) } });
    return { code, err };
  };
  const base = ['--space', '../../experiments/tune/stageA.space.json', '--config', '../../experiments/tune/stageA.config.json', '--out', join(tmpdir(), 'never-written-cal')];

  it('needs --space, --config and --out', async () => {
    expect((await run(['--space', 'x'])).code).toBe(2);
  });

  it('refuses an odd --games entry, a malformed --campaign and a non-numeric --repeats before any game is played', async () => {
    expect((await run([...base, '--games', '5,4'])).err).toMatch(/--games/);
    expect((await run([...base, '--campaign', '16-30'])).err).toMatch(/--campaign/);
    expect((await run([...base, '--repeats', 'x'])).code).toBe(2);
    expect(existsSync(join(tmpdir(), 'never-written-cal'))).toBe(false);
  });
});
