import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertSeedPrefix } from '../src/validate/plan';
import type { RunManifest } from '../src/provenance';
import type { PoolOptions, PoolResult } from '../src/pool';
import { RotatingWriter } from '../src/pool';
import { taskKey, type GameTask } from '../src/play';
import type { GameRecord } from '../src/record';
import { CALIBRATION_SCENARIOS, summarizeCosts, type GameCost } from '../src/search/calibration';
import { buildConfig, renderCalibrationReport, type ReportInput } from '../src/search/calibrationReport';
import { planCalibrationGames, runSearchCalibration, type CalibrationDeps, type CalibrationOptions } from '../src/search/calibrateRun';
import type { Measured, RolloutSample } from '../src/search/measure';
import { summarizeMeasurements } from '../src/search/measure';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'search-calibration-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('[SEA-003] the calibration plan', () => {
  it('plays mcts2 at each budget as the attacker against the default heuristic2, grid LOS, plain and mirrored: 10 games per scenario x budget, 250 in all', () => {
    const plan = planCalibrationGames({ budgets: [4, 8, 16, 32, 128], scenarios: [...CALIBRATION_SCENARIOS], seeds: 5 });
    expect(plan).toHaveLength(250);
    for (const budget of [4, 8, 16, 32, 128]) {
      for (const scenario of CALIBRATION_SCENARIOS) {
        const cell = plan.filter((g) => g.budget === budget && g.task.scenarioId === scenario);
        expect(cell).toHaveLength(10);
        expect(cell.filter((g) => g.task.mirror)).toHaveLength(5);
        expect(new Set(cell.map((g) => g.task.seed))).toEqual(new Set(['scal-0', 'scal-1', 'scal-2', 'scal-3', 'scal-4']));
      }
    }
    const first = plan[0]!.task;
    expect(first.los).toBe('grid');
    const decoded = (spec: string): unknown => JSON.parse(Buffer.from(spec.slice('mcts2+'.length), 'base64url').toString('utf8'));
    for (const g of plan) {
      const specs = Object.values(g.task.bots);
      expect(specs).toContain('heuristic2');
      const mcts = specs.find((s) => s !== 'heuristic2')!;
      expect(decoded(mcts)).toEqual({ sims: g.budget });
      expect(g.task.candidateSide === Object.keys(g.task.bots).find((side) => g.task.bots[side as keyof GameTask['bots']] === mcts)).toBe(true);
    }
  });

  it('queues the largest budget first, so the long games do not make the tail of the run', () => {
    const plan = planCalibrationGames({ budgets: [4, 8, 128], scenarios: ['sk-s7', 'lma-8'], seeds: 1 });
    expect(plan.map((g) => g.budget)).toEqual([128, 128, 128, 128, 8, 8, 8, 8, 4, 4, 4, 4]);
  });

  it('uses the seed prefix scal, which the validation and the other phases refuse (the seeds are disjoint from theirs)', () => {
    expect(() => assertSeedPrefix('scal')).toThrow(/reserved/);
    const plan = planCalibrationGames({ budgets: [4], scenarios: ['sk-s7'], seeds: 3 });
    expect(plan.every((g) => g.task.seed.startsWith('scal-'))).toBe(true);
    for (const other of ['tune-g', 'cal', 'val', 'valb', 'fixv', 'arena-', 'gate', 'sval']) {
      expect(plan.some((g) => g.task.seed.startsWith(other))).toBe(false);
    }
    expect(plan.some((g) => /^d\d/.test(g.task.seed))).toBe(false);
  });

  it('refuses a budget that is not a positive whole number and an unknown scenario', () => {
    expect(() => planCalibrationGames({ budgets: [3.5], scenarios: ['sk-s7'], seeds: 1 })).toThrow(/budget/);
    expect(() => planCalibrationGames({ budgets: [4], scenarios: ['nope'], seeds: 1 })).toThrow(/nope/);
  });
});

function costs(per: Record<number, number>): GameCost[] {
  const games: GameCost[] = [];
  for (const [budget, base] of Object.entries(per)) {
    // 10 games per scenario, 50 pooled: the nearest-rank p90 is the 45th value, i = 9, which is exactly `base`
    for (const scenario of CALIBRATION_SCENARIOS) for (let i = 1; i <= 10; i++) games.push({ scenario, budget: Number(budget), coreSeconds: (base * i) / 9, status: 'ok' });
  }
  return games;
}

function sample(over: Partial<RolloutSample> = {}): RolloutSample {
  return { rolloutMs: 5, evaluateMs: 0.5, value: 0.1, defaultPreset: true, searchIndex: 0, truncated: null, ...over };
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  const summary = summarizeCosts(costs({ 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 }));
  return {
    summary,
    verdict: { primary: 32 },
    note: null,
    grid: [8, 32, 128],
    measurement: { summary: summarizeMeasurements({ 'sk-s7': [sample({ value: 0 }), sample({ value: 0.2 })] }), sims: 32, seed: 'scal-m0' },
    searchStats: [{ budget: 32, games: 50, searches: 400, rollouts: 12800, searchMs: 64000, meanMsPerRollout: 5, fallbacks: 0, swallowedErrors: 0, truncatedRollouts: 0 }],
    failures: [],
    meta: {
      command: 'pnpm arena search-calibrate --out runs/scal',
      startedAt: '2026-11-24T08:00:00.000Z',
      endedAt: '2026-11-24T09:00:00.000Z',
      wallSeconds: 3600,
      workers: 5,
      budgets: [4, 8, 16, 32, 128],
      scenarios: [...CALIBRATION_SCENARIOS],
      seeds: 5,
      maxSteps: 3000,
      timeoutMs: 600000,
      enginePin: '078a6ff674d93cf7109f9d547703fc45845ba19d',
      engineDirty: false,
      gitCommit: 'cd8f1a7',
      loadBefore: [0.5, 0.7, 0.9],
      loadAfter: [4.9, 3.2, 1.1],
      cpus: 10,
      measuredGames: 5,
    },
    ...over,
  };
}

describe('[SEA-003] the committed experiment config', () => {
  it('holds the primary budget, the grid, the pooled p90 per budget, the engine pin, the seed prefix, the games per cell and the scenarios', () => {
    const summary = summarizeCosts(costs({ 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 }));
    const config = buildConfig({ verdict: { primary: 32 }, summary, enginePin: 'abc', gamesPerCell: 10, scenarios: [...CALIBRATION_SCENARIOS], partial: false });
    expect(config).toMatchObject({
      primaryBudget: 32,
      grid: [8, 32, 128],
      p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 },
      enginePin: 'abc',
      seedPrefix: 'scal',
      gamesPerCell: 10,
      scenarios: ['sk-s7', 'sk-s28', 'lma-6', 'lma-8', 'demo-crossroads'],
    });
    expect(config!.partial).toBe(false);
  });

  it('reduces the grid with the primary budget (budget reduced: p90@32 = 420, p90@16 = 250 -> 16, grid 8, 16, 128)', () => {
    const summary = summarizeCosts(costs({ 4: 60, 8: 120, 16: 250, 32: 420, 128: 1500 }));
    const config = buildConfig({ verdict: { primary: 16 }, summary, enginePin: 'abc', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false });
    expect(config).toMatchObject({ primaryBudget: 16, grid: [8, 16, 128] });
  });

  it('has no config when the verdict is "search not affordable" (no primary budget is written)', () => {
    const summary = summarizeCosts(costs({ 4: 400, 8: 800, 16: 1600, 32: 3200, 128: 9000 }));
    expect(buildConfig({ verdict: { stop: 'search not affordable' }, summary, enginePin: 'abc', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false })).toBeNull();
  });

  it('marks a config without a verdict (a reduced run that did not measure 4, 8, 16 and 32) as partial, with no primary budget and no grid', () => {
    const summary = summarizeCosts(costs({ 4: 40, 8: 80 }));
    const config = buildConfig({ verdict: null, summary, enginePin: 'abc', gamesPerCell: 2, scenarios: ['sk-s7'], partial: true });
    expect(config).toMatchObject({ primaryBudget: null, grid: null, partial: true, p90CoreSecondsPerGame: { 4: 40, 8: 80 } });
  });
});

describe('[SEA-003] the calibration report', () => {
  it('shows the cost tables per scenario and budget, the pooled p90 per budget with the rule, the primary budget and the grid', () => {
    const md = renderCalibrationReport(input());
    for (const scenario of CALIBRATION_SCENARIOS) expect(md).toContain(scenario);
    expect(md).toMatch(/pooled p90/i);
    expect(md).toMatch(/nearest-rank/i);
    expect(md).toMatch(/\| 32 \| 50 \|[^\n]*210\.0/);
    expect(md).toMatch(/Primary budget: \*\*32\*\*/);
    expect(md).toContain('Exploratory grid: 8, 32, 128');
    expect(md).toMatch(/at most 300/);
  });

  it('states "search not affordable" and no primary budget when even 4 simulations do not fit', () => {
    const summary = summarizeCosts(costs({ 4: 400, 8: 800, 16: 1600, 32: 3200, 128: 9000 }));
    const md = renderCalibrationReport(input({ summary, verdict: { stop: 'search not affordable' }, grid: null }));
    expect(md).toContain('search not affordable');
    expect(md).not.toMatch(/Primary budget: \*\*\d/);
    expect(md).not.toMatch(/Exploratory grid: \d/);
  });

  it('records the machine load before and after, the engine pin, the command and the parameters', () => {
    const md = renderCalibrationReport(input());
    expect(md).toMatch(/load average before[^\n]*0\.50, 0\.70, 0\.90/i);
    expect(md).toMatch(/load average after[^\n]*4\.90, 3\.20, 1\.10/i);
    expect(md).toContain('078a6ff674d93cf7109f9d547703fc45845ba19d');
    expect(md).toContain('pnpm arena search-calibrate --out runs/scal');
    expect(md).toMatch(/workers: 5/);
    expect(md).toMatch(/seed prefix: scal/i);
    expect(md).toMatch(/max steps: 3000/i);
  });

  it('reports the measurement pass: median and p90 ms per rollout and per evaluate, the SD of the default preset value and how many rollouts were sampled', () => {
    const md = renderCalibrationReport(input());
    expect(md).toMatch(/single worker/i);
    expect(md).toMatch(/2 rollouts/);
    expect(md).toMatch(/sk-s7[^\n]*\| 5\.00 \| 5\.00 \|/);
    expect(md).toMatch(/SD of the rollout value/i);
    expect(md).toMatch(/0\.141/); // sd of [0, 0.2]
  });

  it('lists every failed, crashed and timed-out game and says that the p90 of an incomplete budget cannot choose a budget', () => {
    const failures = [
      { budget: 32, scenario: 'lma-8', seed: 'scal-3', mirror: true, reason: 'timeout' as const, error: 'no result within 600000 ms' },
      { budget: 128, scenario: 'sk-s7', seed: 'scal-0', mirror: false, reason: 'error' as const, error: 'boom' },
    ];
    const summary = summarizeCosts([
      ...costs({ 4: 40, 8: 80, 16: 160, 32: 210 }),
      { scenario: 'sk-s7', budget: 128, coreSeconds: null, status: 'error' },
    ]);
    const md = renderCalibrationReport(input({ summary, failures, verdict: null, grid: null, note: 'incomplete: budget 128 has 1 game without a cost (error 1); rerun the same --out' }));
    expect(md).toMatch(/lma-8[^\n]*scal-3[^\n]*timeout/);
    expect(md).toMatch(/sk-s7[^\n]*scal-0[^\n]*error[^\n]*boom/);
    expect(md).toContain('incomplete: budget 128 has 1 game without a cost');
    expect(md).not.toMatch(/Primary budget: \*\*\d/);
  });
});

// ---- the runner, with the pool and the measurement pass stubbed

const MANIFEST: RunManifest = {
  id: 'run-test',
  command: 'pnpm arena search-calibrate',
  argv: ['search-calibrate'],
  cwd: '/tmp',
  params: {},
  startedAt: '2026-11-24T08:00:00.000Z',
  env: { hostname: 'h', platform: 'p', arch: 'a', cpus: 8, node: 'v', gpu: null },
  git: { commit: 'abc', branch: 'b', dirty: false, diffHash: null },
  engineGit: { commit: '078a6ff674d93cf7109f9d547703fc45845ba19d', branch: 'e', dirty: false, diffHash: null },
  diffFile: null,
};

/** A pool stub: writes one fake record per task, costing `ms(budget)`, except the tasks `fail` names (reported as failed). */
function stubPool(
  ms: (budget: number, task: GameTask) => number,
  fail: (budget: number, task: GameTask) => 'error' | 'crash' | 'timeout' | null = () => null,
  stats: (budget: number, task: GameTask) => Partial<Record<'fallbacks' | 'swallowedErrors' | 'truncatedRollouts', number>> = () => ({}),
) {
  const calls: { tasks: GameTask[]; opts: PoolOptions }[] = [];
  const runTasks = async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    calls.push({ tasks, opts });
    const writer = new RotatingWriter(opts.outDir, 2000);
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    for (const task of tasks) {
      const key = taskKey(task, opts.fingerprints);
      if (opts.done?.has(key)) {
        result.skipped++;
        continue;
      }
      const sims = JSON.parse(Buffer.from(Object.values(task.bots).find((s) => s !== 'heuristic2')!.slice('mcts2+'.length), 'base64url').toString('utf8')).sims as number;
      const reason = fail(sims, task);
      if (reason !== null) {
        result.failed.push({ key, error: `stub ${reason}`, reason });
        continue;
      }
      const side = Object.keys(task.bots).find((s) => task.bots[s as keyof GameTask['bots']] !== 'heuristic2')!;
      const rec = {
        v: 1,
        key,
        scenarioId: task.scenarioId,
        seed: task.seed,
        mirror: task.mirror,
        ms: ms(sims, task),
        capped: false,
        searchStats: { [side]: { decisions: 10, searches: 4, rollouts: 4 * sims, truncatedRollouts: 0, wallMs: 4 * sims * 5, presetCounts: {}, fallbacks: 0, swallowedErrors: 0, unequalDecisions: 0, lastError: null, ...stats(sims, task) } },
      } as unknown as GameRecord;
      writer.append(rec);
      result.written++;
    }
    writer.close();
    return result;
  };
  return { runTasks, calls };
}

const measureStub = (calls?: { scenarioId: string; sims: number; seed: string }[]) => async (o: { scenarioId: string; sims: number; seed: string }): Promise<Measured> => {
  calls?.push({ scenarioId: o.scenarioId, sims: o.sims, seed: o.seed });
  return { record: { steps: 1 } as unknown as GameRecord, samples: [sample({ value: 0 }), sample({ value: 0.2 }), sample({ value: 0.4, searchIndex: 0 })] };
};

function options(over: Partial<CalibrationOptions> = {}): CalibrationOptions {
  return {
    outDir: join(dir, 'out'),
    workers: 2,
    budgets: [4, 8, 16, 32, 128],
    scenarios: ['sk-s7', 'lma-6'],
    seeds: 2,
    maxSteps: 3000,
    taskTimeoutMs: 600_000,
    measureSims: 32,
    reportPath: join(dir, 'report.md'),
    configPath: join(dir, 'r3-search.json'),
    ...over,
  };
}

function deps(over: Partial<CalibrationDeps> = {}): CalibrationDeps {
  return {
    manifest: MANIFEST,
    engine: { commit: MANIFEST.engineGit.commit, dirty: false },
    runTasks: stubPool((budget) => budget * 1000).runTasks,
    measure: measureStub(),
    loadavg: () => [1, 2, 3],
    ...over,
  };
}

describe('[SEA-003] arena search-calibrate, the run', () => {
  it('budget fits: chooses 32, writes the report and the config with the grid 8, 32, 128, and exits 0', async () => {
    const out = await runSearchCalibration(options(), deps({ runTasks: stubPool((budget) => (budget === 128 ? 700_000 : budget * 6_562.5)).runTasks }));
    expect(out.exitCode).toBe(0);
    expect(out.verdict).toEqual({ primary: 32 });
    const config = JSON.parse(readFileSync(join(dir, 'r3-search.json'), 'utf8'));
    expect(config).toMatchObject({ primaryBudget: 32, grid: [8, 32, 128], seedPrefix: 'scal', gamesPerCell: 4, scenarios: ['sk-s7', 'lma-6'], enginePin: MANIFEST.engineGit.commit });
    expect(config.p90CoreSecondsPerGame['32']).toBeCloseTo(210, 6);
    expect(Object.keys(config.p90CoreSecondsPerGame)).toEqual(['4', '8', '16', '32', '128']);
    const report = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(report).toMatch(/Primary budget: \*\*32\*\*/);
  });

  it('budget reduced: p90@32 = 420 and p90@16 = 250 give 16 with the grid 8, 16, 128', async () => {
    const out = await runSearchCalibration(options(), deps({ runTasks: stubPool((budget) => ({ 4: 60, 8: 120, 16: 250, 32: 420, 128: 1500 })[budget]! * 1000).runTasks }));
    expect(out.verdict).toEqual({ primary: 16 });
    expect(JSON.parse(readFileSync(join(dir, 'r3-search.json'), 'utf8'))).toMatchObject({ primaryBudget: 16, grid: [8, 16, 128] });
  });

  it('not affordable: prints the stop, exits 1, writes the report but no config', async () => {
    const out = await runSearchCalibration(options(), deps({ runTasks: stubPool((budget) => budget * 100_000).runTasks }));
    expect(out.exitCode).toBe(1);
    expect(out.verdict).toEqual({ stop: 'search not affordable' });
    expect(out.message).toContain('search not affordable');
    expect(existsSync(join(dir, 'r3-search.json'))).toBe(false);
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toContain('search not affordable');
  });

  it('takes the core-seconds of a game from the record ms / 1000 and pools all games of a budget for the p90', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: stubPool((budget, task) => (task.scenarioId === 'sk-s7' ? 10_000 : 20_000) * (budget / 4)).runTasks }));
    // 8 games per budget, half 10 s and half 20 s times budget/4: nearest-rank p90 of 8 values is the 8th = the larger
    expect(out.summary.p90ByBudget).toEqual({ 4: 20, 8: 40, 16: 80, 32: 160 });
  });

  it('treats a timed-out game as censored: it counts at the watchdog limit (a lower bound), is reported, and the budget is not decidable (exit 1, no config)', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32], taskTimeoutMs: 900_000 }), deps({ runTasks: stubPool(() => 1000, (budget, task) => (budget === 32 && task.scenarioId === 'lma-6' && task.seed === 'scal-1' && task.mirror ? 'timeout' : null)).runTasks }));
    const cell = out.summary.cells.find((c) => c.budget === 32 && c.scenario === 'lma-6')!;
    expect(cell).toMatchObject({ games: 4, failed: 1, timedOut: 1, withCost: 4, max: 900 });
    expect(out.summary.incomplete).toEqual([{ budget: 32, games: 1, reason: 'timeout 1' }]);
    expect(out.verdict).toBeNull();
    expect(out.exitCode).toBe(1);
    expect(out.message).toMatch(/incomplete[\s\S]*timeout/);
    expect(existsSync(join(dir, 'r3-search.json'))).toBe(false);
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/lma-6[^\n]*scal-1[^\n]*timeout/);
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/censored/i);
  });

  it('refuses a watchdog of 300 seconds or less (it would censor a slow game and could make a budget look affordable), before anything is played', async () => {
    const pool = stubPool(() => 1000);
    for (const taskTimeoutMs of [120_000, 300_000]) {
      await expect(runSearchCalibration(options({ taskTimeoutMs }), deps({ runTasks: pool.runTasks }))).rejects.toThrow(/300/);
    }
    expect(pool.calls).toHaveLength(0);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('is incomplete when a search of a budget swallowed an error: a degraded game looks cheap, so no budget is chosen and no config is written', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: stubPool(() => 1000, () => null, (budget, task) => (budget === 16 && task.scenarioId === 'sk-s7' && task.seed === 'scal-0' && !task.mirror ? { swallowedErrors: 2 } : {})).runTasks }));
    expect(out.exitCode).toBe(1);
    expect(out.verdict).toBeNull();
    expect(out.message).toMatch(/budget 16[^;]*2 swallowed errors/);
    expect(existsSync(join(dir, 'r3-search.json'))).toBe(false);
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/\| 16 \|[^\n]*\| 2 \|/);
  });

  it('is incomplete when mcts2 played a decision as plain Heuristic 2 (a fallback) in a calibration scenario: they are all search scenarios, so none is expected', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: stubPool(() => 1000, () => null, (budget) => (budget === 4 ? { fallbacks: 3 } : {})).runTasks }));
    expect(out.exitCode).toBe(1);
    expect(out.verdict).toBeNull();
    expect(out.message).toMatch(/budget 4[^;]*fallback/);
    expect(existsSync(join(dir, 'r3-search.json'))).toBe(false);
  });

  it('reports truncated rollouts loudly (count and share) but does not block the verdict', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: stubPool(() => 1000, () => null, (budget) => (budget === 8 ? { truncatedRollouts: 8 } : {})).runTasks }));
    expect(out.exitCode).toBe(0);
    expect(out.verdict).toEqual({ primary: 32 });
    const report = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(report).toMatch(/TRUNCATED ROLLOUTS/);
    expect(report).toMatch(/budget 8[^\n]*\b64\b[^\n]*rollouts/i);
  });

  it('is incomplete after a crashed or failed game: no budget is chosen, no config is written, exit 1, the game is listed', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: stubPool(() => 1000, (budget, task) => (budget === 8 && task.scenarioId === 'sk-s7' && task.seed === 'scal-0' && !task.mirror ? 'crash' : null)).runTasks }));
    expect(out.exitCode).toBe(1);
    expect(out.verdict).toBeNull();
    expect(out.message).toMatch(/incomplete/);
    expect(existsSync(join(dir, 'r3-search.json'))).toBe(false);
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/sk-s7[^\n]*scal-0[^\n]*crash/);
  });

  it('is partial when 4, 8, 16 and 32 are not all measured: no budget rule, a config marked partial, exit 0', async () => {
    const out = await runSearchCalibration(options({ budgets: [4, 8], scenarios: ['sk-s7'], seeds: 1 }), deps());
    expect(out.exitCode).toBe(0);
    expect(out.verdict).toBeNull();
    expect(JSON.parse(readFileSync(join(dir, 'r3-search.json'), 'utf8'))).toMatchObject({ primaryBudget: null, grid: null, partial: true, gamesPerCell: 2 });
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/partial/i);
  });

  it('runs the measurement pass once per scenario at the measurement budget, after the games, and puts it in the report', async () => {
    const calls: { scenarioId: string; sims: number; seed: string }[] = [];
    await runSearchCalibration(options({ measureSims: 32 }), deps({ measure: measureStub(calls) }));
    expect(calls).toEqual([
      { scenarioId: 'sk-s7', sims: 32, seed: 'scal-m0' },
      { scenarioId: 'lma-6', sims: 32, seed: 'scal-m0' },
    ]);
    const report = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(report).toMatch(/6 rollouts/);
  });

  it('keeps the cost tables and the verdict when the measurement pass fails, and says so in the report', async () => {
    const out = await runSearchCalibration(options(), deps({ measure: async () => Promise.reject(new Error('engine blew up')) }));
    expect(out.verdict).not.toBeNull();
    expect(out.exitCode).toBe(0);
    const report = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(report).toMatch(/Measurement pass[\s\S]*Not available: the measurement pass failed after 0 of 2 games: engine blew up/);
    expect(report).toContain('Core-seconds per game');
  });

  it('reads the load average before the games and after the measurement pass', async () => {
    const readings = [[0.1, 0.2, 0.3], [9, 8, 7]];
    let i = 0;
    await runSearchCalibration(options(), deps({ loadavg: () => readings[Math.min(i++, 1)]! }));
    const report = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(report).toMatch(/load average before[^\n]*0\.10, 0\.20, 0\.30/i);
    expect(report).toMatch(/load average after[^\n]*9\.00, 8\.00, 7\.00/i);
  });

  it('resumes: a second run on the same --out plays only the games without a record', async () => {
    const first = stubPool(() => 1000);
    await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: first.runTasks }));
    const second = stubPool(() => 1000);
    const out = await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ runTasks: second.runTasks }));
    expect(out.summary.pooled.every((p) => p.games === 8)).toBe(true);
    expect(second.calls[0]!.opts.done?.size).toBe(32);
  });

  it('refuses an --out that was played with another engine commit or another --max-steps', async () => {
    await runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps());
    await expect(runSearchCalibration(options({ budgets: [4, 8, 16, 32] }), deps({ engine: { commit: 'ffffffff', dirty: false } }))).rejects.toThrow(/another engine commit/);
    await expect(runSearchCalibration(options({ budgets: [4, 8, 16, 32], maxSteps: 100 }), deps())).rejects.toThrow(/--max-steps 3000/);
  });

  it('records a dirty engine in the report instead of hiding it', async () => {
    await runSearchCalibration(options(), deps({ engine: { commit: MANIFEST.engineGit.commit, dirty: true } }));
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/engine working tree: dirty/i);
  });
});
