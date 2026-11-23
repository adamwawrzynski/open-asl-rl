import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GauntletTask } from '../src/gauntlet';
import type { RunManifest } from '../src/provenance';
import { SEARCH_SCENARIOS, searchCanaries, type SearchArmId } from '../src/validate/search-plan';
import { checkSearchEngine, loadSearchConfig, runSearchValidation, type SearchConfig, type SearchValidateDeps, type SearchValidateOptions, type SearchValidationFile } from '../src/validate/search-run';
import { simsOf, stubPool, world, type Script } from './fixtures/search-world';

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'search-run-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

// thousands of stub games in the full-size tests: a loaded machine needs more than the default 5 s
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });
const ENGINE = '078a6ff674d93cf7109f9d547703fc45845ba19d';

const manifest: RunManifest = {
  id: 'run-sv-1',
  command: 'pnpm arena validate --mode search --out out',
  argv: ['validate', '--mode', 'search', '--out', 'out'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-25T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/r3-search', dirty: true, diffHash: 'dddd' },
  engineGit: { commit: ENGINE, branch: null, dirty: false, diffHash: null },
  diffFile: 'diffs/dddd.patch',
};

const CONFIG: SearchConfig = { file: '/work/experiments/r3-search.json', primaryBudget: 32, grid: [8, 32, 128], enginePin: ENGINE, p90CoreSecondsPerGame: { 8: 30, 32: 120, 128: 500 } };

/** One seed per scenario in every arm and on the curve: 28 games per arm and bot, far fewer than the requirement names. */
const SMALL: Record<SearchArmId, number> = { sv1: 1, sv2: 1, sv4: 1 };

function optionsOf(over: Partial<SearchValidateOptions> = {}): SearchValidateOptions {
  return { outDir, prefix: 'sval', workers: 2, maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', resamples: 200, config: CONFIG, ...over };
}

/** No real bot is resolved: every spec gets a fingerprint of its own. */
const fingerprint = (spec: string): string => (spec.startsWith('mcts2+') ? `mcts2@1#${spec.slice(-12)}` : spec.startsWith('greedy2+') ? `greedy2@1#${spec.slice(-8)}` : spec === 'heuristic2' ? 'heuristic2@2.1#default' : `${spec}@1#hash`);

function depsOf(pool: ReturnType<typeof stubPool>, over: Partial<SearchValidateDeps> = {}): SearchValidateDeps {
  return { runTasks: pool, manifest, diff: 'diff --git a/x b/x\n', engine: { commit: ENGINE, dirty: false }, fingerprint, hasT1: () => false, ...over };
}

const gains = world({ gain: 0.15 });

describe('[SEA-004] the experiment config of the calibration', () => {
  const write = (data: unknown): string => {
    const p = join(outDir, 'r3-search.json');
    writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
    return p;
  };
  const good = { primaryBudget: 16, grid: [8, 16, 128], p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 420, 128: 1500 }, maxP90CoreSeconds: 300, enginePin: ENGINE, seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false };

  it('[SEA-004] reads the primary budget, the grid, the engine pin and the calibration p90', () => {
    const c = loadSearchConfig(write(good));
    expect(c).toMatchObject({ primaryBudget: 16, grid: [8, 16, 128], enginePin: ENGINE });
    expect(c.p90CoreSecondsPerGame?.[16]).toBe(160);
  });

  it('[SEA-004] a missing file is refused with a hint to run the calibration', () => {
    expect(() => loadSearchConfig(join(outDir, 'nope.json'))).toThrow(/search-calibrate/);
    expect(() => loadSearchConfig(join(outDir, 'nope.json'))).toThrow(/nope\.json/);
  });

  it('[SEA-004] a partial file (a smoke run), one without a primary budget and "search not affordable" are refused', () => {
    expect(() => loadSearchConfig(write({ ...good, partial: true }))).toThrow(/partial/);
    expect(() => loadSearchConfig(write({ ...good, primaryBudget: null, grid: null, partial: true }))).toThrow(/partial|primary budget/);
    expect(() => loadSearchConfig(write({ ...good, primaryBudget: null, grid: null }))).toThrow(/primary budget/);
    expect(() => loadSearchConfig(write({ ...good, primaryBudget: 'search not affordable' }))).toThrow(/search not affordable/);
    expect(() => loadSearchConfig(write({ stop: 'search not affordable' }))).toThrow(/search not affordable/);
  });

  it('[SEA-004] a primary budget outside 4, 8, 16, 32 is refused', () => {
    for (const budget of [5, 64, 128, 0, 32.5]) expect(() => loadSearchConfig(write({ ...good, primaryBudget: budget, grid: [8, 128] })), String(budget)).toThrow(/4, 8, 16/);
  });

  it('[SEA-004] a file without an engine pin, with bad JSON, or with a grid that lacks the primary budget is refused', () => {
    expect(() => loadSearchConfig(write({ ...good, enginePin: null }))).toThrow(/engine pin/);
    expect(() => loadSearchConfig(write('{ nope'))).toThrow(/JSON/);
    expect(() => loadSearchConfig(write({ ...good, grid: [8, 128] }))).toThrow(/grid/);
  });

  it('[SEA-004] without a grid it is the grid of the budget rule (8, primary, 128)', () => {
    const { grid: _grid, ...rest } = good;
    expect(loadSearchConfig(write(rest)).grid).toEqual([8, 16, 128]);
  });
});

describe('[SEA-004] refusals before any game', () => {
  it('[SEA-004] an engine that is not the calibration\'s pin (no override), a dirty engine and one without a commit are refused', () => {
    expect(() => checkSearchEngine({ commit: ENGINE, dirty: false }, ENGINE)).not.toThrow();
    expect(() => checkSearchEngine({ commit: ENGINE, dirty: false }, ENGINE.slice(0, 7))).not.toThrow();
    expect(() => checkSearchEngine({ commit: ENGINE, dirty: false }, 'deadbeefdeadbeef')).toThrow(/pinned|pin/);
    expect(() => checkSearchEngine({ commit: ENGINE, dirty: false }, 'deadbeefdeadbeef')).toThrow(/calibration/);
    expect(() => checkSearchEngine({ commit: ENGINE, dirty: true }, ENGINE)).toThrow(/dirty/);
    expect(() => checkSearchEngine({ commit: null, dirty: false }, ENGINE)).toThrow(/commit/);
  });

  it('[SEA-004] runSearchValidation refuses a dirty engine, another pin, another phase\'s seed prefix and a watchdog at or under 300 s, playing and writing nothing', async () => {
    const attempts: [string, Partial<SearchValidateOptions>, Partial<SearchValidateDeps>][] = [
      ['dirty', {}, { engine: { commit: ENGINE, dirty: true } }],
      ['pin', { config: { ...CONFIG, enginePin: 'deadbeef' } }, {}],
      ['val', { prefix: 'val' }, {}],
      ['fixv', { prefix: 'fixv' }, {}],
      ['scal', { prefix: 'scal' }, {}],
      ['arena', { prefix: 'arena' }, {}],
      ['timeout 300000', { taskTimeoutMs: 300_000 }, {}],
      ['timeout 120000', { taskTimeoutMs: 120_000 }, {}],
    ];
    for (const [name, o, d] of attempts) {
      const pool = stubPool(gains);
      await expect(runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1, ...o }), depsOf(pool, d)), name).rejects.toThrow();
      expect(pool.log.calls, name).toHaveLength(0);
    }
    expect(existsSync(join(outDir, 'validation.json'))).toBe(false);
    expect(existsSync(join(outDir, 'run.json'))).toBe(false);
  });

  it('[SEA-004] a spec that resolves to the default parameters (the search bot is not what it says) is refused', async () => {
    const pool = stubPool(gains);
    await expect(runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(pool, { fingerprint: (spec) => (spec.startsWith('mcts2+') ? 'heuristic2@2.1#default' : fingerprint(spec)) }))).rejects.toThrow(/default/);
    expect(pool.log.calls).toHaveLength(0);
  });

  it('[SEA-004] a reused output directory whose earlier run used another engine commit, another --max-steps or another --record is refused', async () => {
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, engineGit: { ...manifest.engineGit, commit: 'old' } }));
    await expect(runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(gains)))).rejects.toThrow(/another engine/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, params: { maxSteps: 6000, record: 'actions' } }));
    await expect(runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(gains)))).rejects.toThrow(/--max-steps/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, params: { maxSteps: 3000, record: 'trajectory' } }));
    await expect(runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(gains)))).rejects.toThrow(/--record/);
  });
});

describe('[SEA-004] few games', () => {
  it('[SEA-004] with a few seeds the verdict is "insufficient data (rerun the same --out)", never accepted; the plan, the fingerprint and the canaries are recorded', async () => {
    const pool = stubPool(gains);
    const v = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(pool));
    expect(v.candidate!.verdict).toBe('insufficient data');
    expect(v.candidate!.accepted).toBe(false);
    expect(v.decision!.summary).toBe('insufficient data (rerun the same --out)');
    expect(v.summary).toBe('insufficient data (rerun the same --out)');
    expect(v.mode).toBe('search');
    expect(v.exploratoryOnly).toBe(false);
    expect(v.canaries.scenarios).toEqual(searchCanaries());
    expect(v.canaries.source).toMatch(/survey/);
    expect(v.candidate!.spec.startsWith('mcts2+')).toBe(true);
    expect(v.candidate!.fingerprint).toMatch(/^mcts2@1#/);
    expect(v.candidate!.paramsHash).toBe(v.candidate!.spec.slice(-12));
    expect(v.config).toMatchObject({ seedPrefix: 'sval', los: 'grid', maxSteps: 3000, taskTimeoutMs: 1_800_000 });
    expect(v.config.experimentConfig).toMatchObject({ primaryBudget: 32, enginePin: ENGINE });
    expect(v.engine).toEqual({ commit: ENGINE, pin: ENGINE });
  });

  it('[SEA-004] the primary stage is played first and the exploratory stage after it, each once (the curve\'s default and primary games are SV1\'s own)', async () => {
    const pool = stubPool(gains);
    await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(pool));
    expect(pool.log.calls).toHaveLength(2);
    expect(pool.log.calls[0]!.length).toBe(140); // mcts2 3 x 28; the default 2 x 28 (its SV4 games are its SV1 games)
    for (const t of pool.log.calls[0] as GauntletTask[]) expect(t.bots[t.candidateSide]).not.toMatch(/^greedy2/);
    expect(pool.log.played).toHaveLength(new Set(pool.log.played).size);
    expect(pool.log.opts[0]!).toMatchObject({ maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', workers: 2 });
  });

  it('[SEA-004] a game that failed is a non-win that stays in the denominator, "insufficient data", and only it is played again on a resume', async () => {
    let failOnce = true;
    const flaky: Script = (g) => (failOnce && g.scenario === 'sk-s7' && g.attacker.startsWith('mcts2+') && g.defender === 'pass' ? { fail: 'timeout' } : gains(g));
    const first = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(flaky)));
    expect(first.candidate!.games.failed).toBe(2); // sk-s7, 1 seed, plain and mirrored
    expect(first.candidate!.verdicts.completeness).toMatchObject({ complete: false, candidateFailed: 2 });
    expect(first.candidate!.verdicts.sv2.games).toBe(28); // the denominator is not reduced
    expect(first.candidate!.verdicts.sv5.verdict).toBe('fail');
    expect(first.failures.map((x) => x.reason)).toEqual(['timeout', 'timeout']);
    expect(first.failures[0]).toMatchObject({ scenario: 'sk-s7', bot: 'mcts2' });
    failOnce = false;
    const pool2 = stubPool(flaky);
    const again = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(pool2, { manifest: { ...manifest, id: 'run-sv-2' } }));
    expect(pool2.log.played).toHaveLength(2);
    expect(again.candidate!.games.failed).toBe(0);
    expect(again.failures).toEqual([]);
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest & { previousRuns?: { id: string }[] };
    expect(run.id).toBe('run-sv-2');
    expect(run.previousRuns?.map((r) => r.id)).toEqual(['run-sv-1']);
  });

  it('[SEA-004] a capped game of the search bot is "rejected"; a capped game of the default is "insufficient data"', async () => {
    const cappedCand: Script = (g) => (g.scenario === 'sk-s7' && g.attacker.startsWith('mcts2+') && g.defender === 'pass' ? { capped: true } : gains(g));
    const a = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(cappedCand)));
    expect(a.candidate!.games.capped).toBe(2);
    expect(a.candidate!.verdict).toBe('rejected');
    expect(a.summary).toBe('no accepted improvement');
    rmSync(outDir, { recursive: true, force: true });
    outDir = mkdtempSync(join(tmpdir(), 'search-run-'));
    const cappedDef: Script = (g) => (g.scenario === 'sk-s7' && g.attacker === 'heuristic2' && g.defender === 'pass' ? { capped: true } : gains(g));
    const b = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(cappedDef)));
    expect(b.candidate!.verdict).toBe('insufficient data');
    expect(b.candidate!.verdicts.completeness.defaultCapped).toBe(2);
  });

  it('[SEA-004] swallowed errors of the search bot (from its searchStats) and of Heuristic 2 (diagnostics) are counted and fail SV5', async () => {
    const swallowing: Script = (g) => (g.scenario === 'sk-s7' && g.attacker.startsWith('mcts2+') && g.defender === 'heuristic2' && !g.mirror ? { ...gains(g), stats: { swallowedErrors: 3 } } : gains(g));
    const a = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(swallowing)));
    expect(a.candidate!.verdicts.sv5.swallowedErrors).toBe(3);
    expect(a.candidate!.verdicts.sv5.verdict).toBe('fail');
    expect(a.candidate!.verdict).toBe('rejected');
    expect(a.candidate!.games.swallowedErrors).toBe(3);
    rmSync(outDir, { recursive: true, force: true });
    outDir = mkdtempSync(join(tmpdir(), 'search-run-'));
    const diag: Script = (g) => (g.scenario === 'sk-s8' && g.attacker === 'heuristic2' && g.defender === 'pass' && !g.mirror ? { ...gains(g), diag: { dispatchErrors: 1, outcomeThrows: 1 } } : gains(g));
    const b = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(diag)));
    expect(b.candidate!.verdicts.sv5.swallowedErrors).toBe(2);
    expect(b.candidate!.verdict).toBe('rejected');
  });

  it('[SEA-004] with heuristic2-t1 in the registry it plays SV1 only, afresh, and its games are in the evidence; without it the note says not possible', async () => {
    const pool = stubPool(gains);
    const v = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(pool, { hasT1: () => true }));
    const t1Games = (pool.log.calls.flat() as GauntletTask[]).filter((t) => t.bots[t.candidateSide] === 'heuristic2-t1');
    expect(t1Games).toHaveLength(28);
    expect(v.candidate!.verdicts.sv1.t1.available).toBe(true);
    expect(v.arms.filter((a) => a.bot === 't1').map((a) => a.arm)).toEqual(['SV1']);
    const none = await (async () => {
      rmSync(outDir, { recursive: true, force: true });
      outDir = mkdtempSync(join(tmpdir(), 'search-run-'));
      return runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(gains)));
    })();
    expect(none.candidate!.verdicts.sv1.t1.available).toBe(false);
    expect(none.candidate!.verdicts.sv1.t1.note).toMatch(/not possible/);
  });

  it('[SEA-004] the failed games of the curve are listed and never change the verdict', async () => {
    const flaky: Script = (g) => (g.attacker.startsWith('greedy2+') ? { fail: 'error' } : gains(g));
    const v = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1 }), depsOf(stubPool(flaky)));
    expect(v.candidate!.verdicts.completeness.complete).toBe(true);
    expect(v.candidate!.verdicts.sv5.failedGames).toBe(0);
    expect(v.curve!.rows.find((r) => r.label === 'greedy2')).toMatchObject({ games: 28, failed: 28, winRate: 0 });
    expect(v.failures.every((f) => f.stage === 'exploratory')).toBe(true);
  });
});

describe('[SEA-004] the exploratory-only run', () => {
  it('[SEA-004] plays the curve only (with the default and the primary bot on the same seeds), judges nothing and does not touch validation.json', async () => {
    const pool = stubPool(gains);
    const v = await runSearchValidation(optionsOf({ seeds: SMALL, curveSeeds: 1, exploratoryOnly: true }), depsOf(pool));
    expect(pool.log.calls).toHaveLength(1);
    expect(v.exploratoryOnly).toBe(true);
    expect(v.candidate).toBeNull();
    expect(v.decision).toBeNull();
    expect(v.curve!.rows.map((r) => r.label)).toEqual(['default', 'greedy2', 'mcts2@8', 'mcts2', 'mcts2@128']);
    expect(v.curve!.rows.every((r) => r.games === 28)).toBe(true);
    expect(v.arms).toEqual([]);
    expect(existsSync(join(outDir, 'validation.json'))).toBe(false);
    expect(existsSync(join(outDir, 'validation-exploratory.json'))).toBe(true);
    expect(v.summary).toMatch(/exploratory/);
  });
});

describe('[SEA-004] the full run', () => {
  let dir: string;
  let file: SearchValidationFile;
  let first: ReturnType<typeof stubPool>;
  let report: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'search-run-full-'));
    const costs = (spec: string, g: { seed: string }): number => {
      const sims = simsOf(spec);
      const k = Number(g.seed.split('-')[1]);
      return (sims === null ? (spec.startsWith('greedy2') ? 4000 : 3000) : sims === 32 ? 40_000 : sims * 500) + 100 * k;
    };
    first = stubPool(world({ gain: 0.15, ms: costs }));
    report = join(dir, 'report', 'M1-r3-validation.md');
    file = await runSearchValidation(optionsOf({ outDir: dir, reportPath: report }), depsOf(first));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('[SEA-004] plays 616 + 392 + 392 games per bot (the default 1008: its SV4 games are SV1\'s), then the curve\'s 3 x 196', () => {
    expect(file.plan).toMatchObject({ perArm: { sv1: 616, sv2: 392, sv4: 392 }, primaryGames: 2408, exploratoryGames: 588, totalGames: 2996 });
    expect(file.plan.uniquePerBot).toMatchObject({ default: 1008, mcts2: 1400 });
    expect(first.log.played).toHaveLength(2996);
    expect(first.log.calls).toHaveLength(2);
  });

  it('[SEA-004] accepts a bot that gains 0.15 and loses nothing: all five checks pass, and the result names the configuration and its parameter hash', () => {
    const v = file.candidate!;
    expect(v.verdicts.sv1.verdict).toBe('pass');
    expect(v.verdicts.sv2.verdict).toBe('pass');
    expect(v.verdicts.sv3.verdict).toBe('pass');
    expect(v.verdicts.sv4.verdict).toBe('pass');
    expect(v.verdicts.sv5.verdict).toBe('pass');
    expect(v.verdict).toBe('accepted');
    expect(v.accepted).toBe(true);
    expect(v.verdicts.sv1.gain).toBeGreaterThan(0.05);
    expect(file.decision!.outcome).toBe('accepted');
    expect(file.decision!.summary).toContain(v.spec);
    expect(file.decision!.summary).toContain(v.paramsHash);
    expect(v.verdicts.sv1.t1.note).toMatch(/not possible/);
    expect(v.verdicts.sv3.rows.map((r) => r.scenario)).toEqual(searchCanaries());
    expect(v.games).toMatchObject({ planned: 1400, failed: 0, capped: 0, swallowedErrors: 0 });
  });

  it('[SEA-004] reports the win rate and the median and p90 core-seconds per game of every bot in every arm, with the total of the check', () => {
    const rows = file.arms.filter((a) => a.arm === 'SV1');
    expect(rows.map((r) => r.bot)).toEqual(['default', 'mcts2']);
    const m = rows.find((r) => r.bot === 'mcts2')!;
    expect(m.games).toBe(616);
    expect(m.median).toBeGreaterThan(40);
    expect(m.p90).toBeGreaterThan(m.median);
    expect(m.p90).toBeLessThan(43);
    expect(m.totalCoreSeconds).toBeGreaterThan(616 * 40);
    const d = rows.find((r) => r.bot === 'default')!;
    expect(d.median).toBeCloseTo(4.0, 0); // 3 s + 0.1 s per seed index: the median seed is about 10
    expect(m.winRate).toBeGreaterThan(d.winRate);
    expect(file.arms.map((a) => `${a.arm}/${a.bot}`)).toEqual(['SV1/default', 'SV1/mcts2', 'SV2/default', 'SV2/mcts2', 'SV4/default', 'SV4/mcts2']);
    for (const a of file.arms) {
      expect(Number.isFinite(a.median)).toBe(true);
      expect(Number.isFinite(a.p90)).toBe(true);
    }
  });

  it('[SEA-004] has the SV1 table per scenario: 44 games per scenario of each bot', () => {
    expect(file.sv1Scenarios.map((r) => r.scenario).sort()).toEqual([...SEARCH_SCENARIOS].sort());
    for (const r of file.sv1Scenarios) expect(r).toMatchObject({ games: 44, t1Wins: null });
    expect(file.sv1Scenarios.reduce((s, r) => s + r.candWins, 0)).toBe(file.arms.find((a) => a.arm === 'SV1' && a.bot === 'mcts2')!.wins);
  });

  it('[SEA-004] has the exploratory curve: greedy2, mcts2 at 8, the primary budget and 128, each 196 games, win rate against core-seconds, with the default first', () => {
    const rows = file.curve!.rows;
    expect(rows.map((r) => r.label)).toEqual(['default', 'greedy2', 'mcts2@8', 'mcts2', 'mcts2@128']);
    for (const r of rows) expect(r.games, r.label).toBe(196);
    expect(rows.find((r) => r.label === 'mcts2@128')!.median).toBeGreaterThan(64);
    expect(rows.find((r) => r.label === 'mcts2@8')!.median).toBeCloseTo(4.0, 0);
    expect(rows.find((r) => r.label === 'greedy2')!.median).toBeCloseTo(4.0, 0);
    expect(file.curve!.seeds).toBe(7);
    expect(rows[0]).toMatchObject({ gain: 0 });
    expect(rows.find((r) => r.label === 'mcts2')!.gain).toBeGreaterThan(0);
  });

  it('[SEA-004] writes validation.json and the report (also to a new directory), and a rerun of the same --out plays nothing and gives the same verdict', async () => {
    expect(existsSync(join(dir, 'validation.json'))).toBe(true);
    const written = JSON.parse(readFileSync(join(dir, 'validation.json'), 'utf8')) as SearchValidationFile;
    expect(written.candidate!.verdict).toBe('accepted');
    expect(written.curve!.rows).toHaveLength(5);
    expect(readFileSync(report, 'utf8')).toContain('accepted');
    const pool = stubPool(world({ gain: 0.15 }));
    const again = await runSearchValidation(optionsOf({ outDir: dir, reportPath: report }), depsOf(pool, { manifest: { ...manifest, id: 'run-sv-2' } }));
    expect(pool.log.played).toHaveLength(0);
    expect(again.candidate!.verdict).toBe('accepted');
    expect(again.candidate!.verdicts.sv1).toEqual(file.candidate!.verdicts.sv1);
    expect(again.arms).toEqual(file.arms); // the costs come from the records on disk, not from this invocation
  });
});

describe('[SEA-004] Reject on a canary, end to end', () => {
  it('[SEA-004] a bot that gains on SV1 but loses wins on a canary scenario is "no accepted improvement"', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'search-run-canary-'));
    try {
      const canary = searchCanaries()[0]!;
      // the search bot loses every game against pass in the first 5 seeds (10 games) of one canary: 10 wins fewer on 20 games
      const script = world({ gain: 0.15, play: (g) => (g.scenario === canary && g.attacker.startsWith('mcts2+') && g.defender === 'pass' && Number(g.seed.split('-')[1]) < 5 ? { winner: 'defender' } : {}) });
      const v = await runSearchValidation(optionsOf({ outDir: dir }), depsOf(stubPool(script)));
      expect(v.candidate!.verdicts.sv1.verdict).toBe('pass');
      expect(v.candidate!.verdicts.sv3.verdict).toBe('fail');
      expect(v.candidate!.verdicts.sv3.failedScenarios).toEqual([canary]);
      expect(v.candidate!.verdict).toBe('rejected');
      expect(v.decision!.outcome).toBe('no accepted improvement');
      expect(v.summary).toBe('no accepted improvement');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
