import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import type { GauntletTask } from '../src/gauntlet';
import type { RunManifest } from '../src/provenance';
import { FIX_FLAGS, fullCandidate, singleFlagCandidates, type FixArmId } from '../src/validate/fixes-plan';
import { checkEngineKnowsFlags, checkFixesEngine, runFixesValidation, type FixesValidateDeps, type FixesValidateOptions, type FixesValidationFile } from '../src/validate/fixes-run';
import { FLAG_KEYS, isVariant, stubPool, world, type Script } from './fixtures/fixes-world';

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'fix-run-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

// thousands of stub games per test: a loaded machine needs more than the default 5 s
const TIMEOUT = 300_000;
vi.setConfig({ testTimeout: TIMEOUT });
const ENGINE = '0123456789abcdef0123456789abcdef01234567';

const manifest: RunManifest = {
  id: 'run-fix-1',
  command: 'pnpm arena validate --mode fixes --out out',
  argv: ['validate', '--mode', 'fixes', '--out', 'out'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-24T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/h2-fixes', dirty: true, diffHash: 'dddd' },
  engineGit: { commit: ENGINE, branch: null, dirty: false, diffHash: null },
  diffFile: 'diffs/dddd.patch',
};

/** One seed per scenario in every arm: 50 games per arm and bot, far fewer than the requirement names. */
const SMALL: Record<FixArmId, number> = { f1: 1, f2: 1, f3h2: 1, f3r1: 1, f4att: 1, f4def: 1 };

function optionsOf(over: Partial<FixesValidateOptions> = {}): FixesValidateOptions {
  return { outDir, prefix: 'fixv', workers: 2, maxSteps: 3000, taskTimeoutMs: 120_000, record: 'actions', resamples: 200, ...over };
}

/** The engine of the test knows the flags and gives every spec its own fingerprint, so no real bot is resolved. */
function depsOf(pool: ReturnType<typeof stubPool>, over: Partial<FixesValidateDeps> = {}): FixesValidateDeps {
  return {
    runTasks: pool,
    manifest,
    diff: 'diff --git a/x b/x\n',
    engine: { commit: ENGINE, dirty: false },
    fingerprint: (spec) => (spec.startsWith('heuristic2+') ? `heuristic2@2.1#${spec.slice(-16)}` : `${spec}@1#hash`),
    paramKeys: () => [...Object.keys(DEFAULT_PARAMS2), ...FLAG_KEYS],
    ...over,
  };
}

const FULL = fullCandidate().spec;
const gains = world({ gainFlags: ['fixLosFp'] });

describe('refusals before any game', () => {
  it('[FIX-008] a dirty engine, an engine that is not the pin and an engine without a commit are refused', () => {
    expect(() => checkFixesEngine({ commit: ENGINE, dirty: false }, undefined)).not.toThrow();
    expect(() => checkFixesEngine({ commit: ENGINE, dirty: false }, ENGINE.slice(0, 7))).not.toThrow();
    expect(() => checkFixesEngine({ commit: ENGINE, dirty: false }, 'deadbee')).toThrow(/pinned/);
    expect(() => checkFixesEngine({ commit: ENGINE, dirty: true }, undefined)).toThrow(/dirty/);
    expect(() => checkFixesEngine({ commit: null, dirty: false }, undefined)).toThrow(/commit/);
  });

  it('[FIX-008] an engine that does not know the six flags is refused with their names and a hint to bump the pin', () => {
    expect(() => checkEngineKnowsFlags([...Object.keys(DEFAULT_PARAMS2), ...FLAG_KEYS], ENGINE)).not.toThrow();
    const without = Object.keys(DEFAULT_PARAMS2).filter((k) => !FLAG_KEYS.includes(k));
    expect(() => checkEngineKnowsFlags(without, ENGINE)).toThrow(/fixVehicleInTarget.*fixClearPosture/s);
    expect(() => checkEngineKnowsFlags(without, ENGINE)).toThrow(/pin/);
    expect(() => checkEngineKnowsFlags([...without, 'fixLosFp'], ENGINE)).toThrow(/fixVehicleInTarget/);
  });

  it('[FIX-008] runFixesValidation refuses a dirty engine, a wrong pin, missing flags and another phase\'s seed prefix, playing nothing and writing nothing', async () => {
    const attempts: [string, Partial<FixesValidateOptions>, Partial<FixesValidateDeps>][] = [
      ['dirty', {}, { engine: { commit: ENGINE, dirty: true } }],
      ['pin', { enginePin: 'deadbee' }, {}],
      ['flags', {}, { paramKeys: () => Object.keys(DEFAULT_PARAMS2).filter((k) => !FLAG_KEYS.includes(k)) }],
      ['val', { prefix: 'val' }, {}],
      ['valb', { prefix: 'valb' }, {}],
      ['arena', { prefix: 'arena' }, {}],
      ['tune', { prefix: 'tune-g1' }, {}],
    ];
    for (const [name, o, d] of attempts) {
      const pool = stubPool(gains);
      await expect(runFixesValidation(optionsOf({ seeds: SMALL, ...o }), depsOf(pool, d)), name).rejects.toThrow();
      expect(pool.log.calls, name).toHaveLength(0);
    }
    expect(existsSync(join(outDir, 'validation.json'))).toBe(false);
    expect(existsSync(join(outDir, 'run.json'))).toBe(false);
  });

  it('[FIX-008] a variant that resolves to the default parameters (the engine ignores the flags) is refused', async () => {
    const pool = stubPool(gains);
    await expect(runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool, { fingerprint: (spec) => (spec.startsWith('heuristic2') ? 'heuristic2@2.1#same' : `${spec}@1#hash`) }))).rejects.toThrow(/default parameters/);
    expect(pool.log.calls).toHaveLength(0);
  });

  it('[FIX-008] a reused output directory whose earlier run used another engine commit is refused', async () => {
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, engineGit: { ...manifest.engineGit, commit: 'old' } }));
    const pool = stubPool(gains);
    await expect(runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool))).rejects.toThrow(/another engine/);
    expect(pool.log.calls).toHaveLength(0);
  });
});

describe('few games', () => {
  it('[FIX-008] with a few seeds the verdict is "insufficient data (rerun the same --out)", never accepted, and no flag-by-flag stage is planned', async () => {
    const pool = stubPool(gains);
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool));
    expect(pool.log.calls).toHaveLength(1);
    expect(v.candidates.map((c) => c.label)).toEqual(['full']);
    expect(v.candidates[0]!.verdict).toBe('insufficient data');
    expect(v.candidates[0]!.accepted).toBe(false);
    expect(v.fallback).toBe(false);
    expect(v.accepted).toEqual([]);
    expect(v.summary).toBe('insufficient data (rerun the same --out)');
    expect(v.plan.flags).toBeUndefined();
  });

  it('[FIX-008] a game that failed is a non-win that stays in the denominator, "insufficient data", and only it is played again on a resume', async () => {
    let failOnce = true;
    const base = gains;
    const flaky: Script = (g) => (failOnce && g.scenario === 'sk-s7' && g.attacker === FULL && g.defender === 'pass' ? { fail: true } : base(g));
    const pool = stubPool(flaky);
    const first = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool));
    expect(first.candidates[0]!.games.failed).toBe(2); // sk-s7, 1 seed, plain and mirrored
    expect(first.candidates[0]!.verdicts.completeness).toMatchObject({ complete: false, candidateFailed: 2 });
    expect(first.candidates[0]!.verdicts.f1.games).toBe(50); // 25 scenarios x 1 seed x 2: the denominator is not reduced
    failOnce = false;
    const pool2 = stubPool(flaky);
    const again = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool2, { manifest: { ...manifest, id: 'run-fix-2' } }));
    expect(pool2.log.played).toHaveLength(2);
    expect(again.candidates[0]!.games.failed).toBe(0);
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest & { previousRuns?: { id: string }[] };
    expect(run.id).toBe('run-fix-2');
    expect(run.previousRuns?.map((r) => r.id)).toEqual(['run-fix-1']);
  });

  it('[FIX-008] a capped game of the default is counted and is "insufficient data"; the games of the default and of the candidate are counted apart', async () => {
    const capped: Script = (g) => (g.attacker === 'heuristic2' && g.defender === 'pass' && g.scenario === 'sk-s7' && g.seed === 'fixv-0' && !g.mirror ? { capped: true } : gains(g));
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(stubPool(capped)));
    expect(v.default.games.capped).toBe(1);
    expect(v.candidates[0]!.games.capped).toBe(0);
    expect(v.candidates[0]!.verdicts.completeness).toMatchObject({ complete: false, defaultCapped: 1 });
    expect(v.candidates[0]!.verdicts.message).toBe('insufficient data (rerun the same --out)');
    expect(v.fallback).toBe(false);
  });
});

describe('the flag-by-flag fallback', () => {
  /** Every game of a variant ends with a swallowed error: F4 fails whatever the number of games, so the variant is rejected. */
  const erroring: Script = (g) => ({ ...gains(g), ...(isVariant(g.attacker) || isVariant(g.defender) ? { diag: { dispatchErrors: 1 } } : {}) });

  it('[FIX-008] a rejected full candidate starts the flag stage: only the six single-flag variants are played, the default\'s games are not played again', async () => {
    const pool = stubPool(erroring);
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool));
    expect(v.candidates[0]).toMatchObject({ label: 'full', verdict: 'rejected', message: 'rejected' });
    expect(v.fallback).toBe(true);
    expect(pool.log.calls).toHaveLength(2);
    const [stage1, stage2] = pool.log.calls as [GauntletTask[], GauntletTask[]];
    const specsOf = (tasks: GauntletTask[]) => new Set(tasks.flatMap((t) => Object.values(t.bots)).filter(isVariant));
    expect(specsOf(stage1)).toEqual(new Set([FULL]));
    expect(specsOf(stage2)).toEqual(new Set(singleFlagCandidates().map((c) => c.spec)));
    // stage 1: default 250 + full 300 unique games; stage 2: 6 x 300 unique games, the default's 250 are skipped
    expect(pool.log.played).toHaveLength(250 + 300 + 6 * 300);
    expect(pool.log.opts[1]!.done!.size).toBeGreaterThanOrEqual(250);
    expect(v.candidates.map((c) => c.label)).toEqual(['full', ...FIX_FLAGS]);
    expect(v.plan.flags!.totalGames).toBe(250 + 6 * 300);
  });

  it('[FIX-008] when no flag alone is accepted the result is "no accepted improvement"', async () => {
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(stubPool(erroring)));
    for (const c of v.candidates) expect(c.verdict, c.label).toBe('rejected');
    expect(v.decision.outcome).toBe('no accepted improvement');
    expect(v.accepted).toEqual([]);
    expect(v.summary).toBe('no accepted improvement');
  });

  it('[FIX-008] a capped game of the candidate itself is "rejected", not insufficient data (and then the flags are validated alone)', async () => {
    const capped: Script = (g) => (g.attacker === FULL && g.defender === 'random' && g.scenario === 'sk-s7' && !g.mirror ? { capped: true } : gains(g));
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(stubPool(capped)));
    expect(v.candidates[0]!.games.capped).toBe(1);
    expect(v.candidates[0]!.verdict).toBe('rejected');
    expect(v.candidates[0]!.verdicts.f4.verdict).toBe('fail');
    expect(v.fallback).toBe(true);
  });

  it('[FIX-008] a failed game of the full candidate beats a failed check: "insufficient data (rerun the same --out)", and the flag stage is NOT started', async () => {
    const failing: Script = (g) => (g.attacker === FULL && g.defender === 'pass' && g.scenario === 'sk-s7' ? { fail: true } : erroring(g));
    const pool = stubPool(failing);
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool));
    expect(v.candidates[0]!.verdicts.f4.verdict).toBe('fail');
    expect(v.candidates[0]!.verdict).toBe('insufficient data');
    expect(v.fallback).toBe(false);
    expect(pool.log.calls).toHaveLength(1);
    expect(v.summary).toBe('insufficient data (rerun the same --out)');
  });

  it('[FIX-008] in the flag stage a single flag with a failed game is insufficient data, not rejected, and the result stays open', async () => {
    const single = singleFlagCandidates().find((c) => c.label === 'fixLosFp')!.spec;
    const failing: Script = (g) => (g.attacker === single && g.defender === 'pass' && g.scenario === 'sk-s7' ? { fail: true } : erroring(g));
    const v = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(stubPool(failing)));
    expect(v.fallback).toBe(true);
    const by = Object.fromEntries(v.candidates.map((c) => [c.label, c]));
    expect(by['fixLosFp']!.verdict).toBe('insufficient data');
    expect(by['fixCcAttack']!.verdict).toBe('rejected');
    expect(v.decision.outcome).toBe('insufficient data');
    expect(v.summary).toMatch(/rerun the same --out.*fixLosFp/);
  });

  it('[FIX-008] a rerun of the same --out after the flag stage plays nothing and gives the same result', async () => {
    const pool = stubPool(erroring);
    const first = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool));
    const pool2 = stubPool(erroring);
    const again = await runFixesValidation(optionsOf({ seeds: SMALL }), depsOf(pool2, { manifest: { ...manifest, id: 'run-fix-2' } }));
    expect(pool2.log.played).toHaveLength(0);
    expect(again.summary).toBe(first.summary);
    expect(again.candidates.map((c) => c.verdict)).toEqual(first.candidates.map((c) => c.verdict));
  });
});

describe('the full run', () => {
  it('[FIX-008] accepts a candidate that passes F1-F5 on the full game counts, writes validation.json and the report, and a rerun plays nothing', async () => {
    const pool = stubPool(gains);
    const reportPath = join(outDir, 'report.md');
    const v = await runFixesValidation(optionsOf({ reportPath, resamples: 400 }), depsOf(pool));
    expect(pool.log.calls).toHaveLength(1);
    const tasks = pool.log.calls[0] as GauntletTask[];
    expect(new Set(tasks.map((t) => t.seed.split('-')[0]))).toEqual(new Set(['fixv']));
    expect(pool.log.opts[0]!.outDir).toBe(outDir);
    expect(pool.log.opts[0]!.maxSteps).toBe(3000);
    expect(pool.log.played).toHaveLength(3500 + 4000);

    const full = v.candidates[0]!;
    expect(full.verdicts.f1.games).toBe(1000);
    expect(full.verdicts.f2.games).toBe(1000);
    expect(full.verdicts.f3.arms.map((a) => a.games)).toEqual([500, 500]);
    expect(full.verdicts.f4.seats.map((a) => a.games)).toEqual([500, 500]);
    expect(full.verdicts.f5.rows).toHaveLength(25);
    expect(full.verdicts.f1.trio.gain).toBeGreaterThan(0);
    expect([full.verdicts.f1.verdict, full.verdicts.f2.verdict, full.verdicts.f3.verdict, full.verdicts.f4.verdict, full.verdicts.f5.verdict]).toEqual(['pass', 'pass', 'pass', 'pass', 'pass']);
    expect(full.verdict).toBe('accepted');
    expect(v.fallback).toBe(false);
    expect(v.accepted).toEqual([...FIX_FLAGS]);
    expect(v.summary).toMatch(/heuristic2-f1/);
    expect(v.default.games).toMatchObject({ planned: 3500, failed: 0, capped: 0 });
    expect(full.games).toMatchObject({ planned: 4000, failed: 0, capped: 0, swallowedErrors: 0 });

    const onDisk = JSON.parse(readFileSync(join(outDir, 'validation.json'), 'utf8')) as FixesValidationFile;
    expect(onDisk.mode).toBe('fixes');
    expect(onDisk.config.seedPrefix).toBe('fixv');
    expect(onDisk.candidates[0]!.spec).toBe(FULL);
    expect(onDisk.candidates[0]!.provenance).toMatchObject({ engineCommit: ENGINE, gitCommit: 'cafe123', gitDiffHash: 'dddd', diffFile: 'diffs/dddd.patch', command: manifest.command });
    expect(onDisk.engine.commit).toBe(ENGINE);
    expect(readFileSync(join(outDir, 'diffs', 'dddd.patch'), 'utf8')).toContain('diff --git');
    const report = readFileSync(reportPath, 'utf8');
    expect(report).toContain('FIX-008');
    expect(report).toContain(manifest.command);

    // resume: the same --out plays only the games that are missing: here none
    const pool2 = stubPool(gains);
    const again = await runFixesValidation(optionsOf({ resamples: 400 }), depsOf(pool2, { manifest: { ...manifest, id: 'run-fix-2' } }));
    expect(pool2.log.played).toHaveLength(0);
    expect(again.candidates[0]!.verdicts.f1.trio.gain).toBe(full.verdicts.f1.trio.gain);
    expect(again.summary).toBe(v.summary);
  }, TIMEOUT);

  it('[FIX-008] a regression of 4 of 40 wins in one scenario against pass rejects the candidate and the report names the scenario; the flags are then validated alone and the flags that pass alone with their target clauses are the accepted subset', async () => {
    // every variant with fixCcAttack loses 12 games of lma-2 against pass (about 10 that the default wins: more than 3 of 40)
    const lose = world({ gainFlags: ['fixLosFp', 'fixClearPosture'], lose: { scenario: 'lma-2', games: 12, flags: ['fixCcAttack'] } });
    const pool = stubPool(lose);
    const reportPath = join(outDir, 'report.md');
    const v = await runFixesValidation(optionsOf({ reportPath, resamples: 400 }), depsOf(pool));
    const full = v.candidates[0]!;
    expect(full.verdicts.f5.verdict).toBe('fail');
    expect(full.verdicts.f5.failedScenarios).toEqual(['lma-2']);
    expect(full.verdict).toBe('rejected');
    expect(v.fallback).toBe(true);
    expect(pool.log.played).toHaveLength(3500 + 4000 + 6 * 4000);
    const by = Object.fromEntries(v.candidates.map((c) => [c.label, c]));
    // each flag alone is judged with its own target clauses: fixLosFp gains in sk-s31 (F1 clause on sk-s31 only, no lma-6 clause), fixClearPosture
    // concedes less in lma-6 (F3 clause, no F1 clause), fixOwnMeleeFire and fixSmallArmsVsVehicles have no target clause and equal the default
    expect(by['fixLosFp']!.verdict).toBe('accepted');
    expect(by['fixLosFp']!.verdicts.f1.trio.scenarios).toEqual(['sk-s31']);
    expect(by['fixLosFp']!.verdicts.f3.lma6.applicable).toBe(false);
    expect(by['fixClearPosture']!.verdict).toBe('accepted');
    expect(by['fixClearPosture']!.verdicts.f1.trio.applicable).toBe(false);
    expect(by['fixOwnMeleeFire']!.verdict).toBe('accepted');
    expect(by['fixSmallArmsVsVehicles']!.verdict).toBe('accepted');
    expect(by['fixCcAttack']!.verdict).toBe('rejected'); // loses lma-2 games
    expect(by['fixCcAttack']!.verdicts.f5.failedScenarios).toEqual(['lma-2']);
    expect(by['fixVehicleInTarget']!.verdict).toBe('rejected'); // no gain in lma-4 and sk-s33
    expect(by['fixVehicleInTarget']!.verdicts.f1.trio.scenarios).toEqual(['lma-4', 'sk-s33']);
    expect(full.verdicts.f1.trio.scenarios).toEqual(['sk-s31', 'lma-4', 'sk-s33']); // the full candidate keeps the three
    expect(v.accepted).toEqual(['fixLosFp', 'fixOwnMeleeFire', 'fixSmallArmsVsVehicles', 'fixClearPosture']);
    expect(v.decision.outcome).toBe('accepted subset');
    const report = readFileSync(reportPath, 'utf8');
    expect(report).toContain('lma-2');
    expect(report).toMatch(/accepted subset/);
  }, TIMEOUT);
});
