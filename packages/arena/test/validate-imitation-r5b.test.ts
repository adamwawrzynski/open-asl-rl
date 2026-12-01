import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import type { RunManifest } from '../src/provenance';
import { IMITATION_ACCEPT_PREFIX, buildImitationAcceptPlan, formatImitationAcceptPlan } from '../src/validate/imitation-plan';
import { ImitationValidationRefusal, loadImitationAcceptConfig, runImitationValidation, type ImitationValidateDeps, type ImitationValidateOptions, type ImitationValidationFile } from '../src/validate/imitation-run';
import type { SearchConfig } from '../src/validate/search-run';
import { PIN, SAME, TEACHER, acceptWorld, script, type AcceptWorld, type AcceptWorldOptions } from './fixtures/imitation-validate';
import { stubPool } from './fixtures/search-world';
import { writeModelFile } from './imitationModelFile';
import { encodeVariant } from '../src/variant';

/**
 * [IMF-005] The acceptance prefix of the experiment configuration: `r5bacc` (a fourth seed family) when the configuration names it, `r5acc` by default so that the R5
 * configuration keeps working unchanged; the same protocol as R5 (arms, 616 / 392 / 392 games per arm, PC1-PC7), and a refusal before any game for every other prefix.
 */

// the plan has 3024 games to expand: a loaded machine needs more than the default 5 s
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imf-accept-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const R3: SearchConfig = { file: '/work/experiments/r3-search.json', primaryBudget: 16, grid: [8, 16, 32], enginePin: PIN, p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210 } };
const R5B = { acceptSeedPrefix: 'r5bacc' };
const make = (o: AcceptWorldOptions = {}): AcceptWorld => acceptWorld(dir, { absolute: true, ...o });
const load = (w: AcceptWorld) => loadImitationAcceptConfig(w.configPath, { r3: R3, repoRoot: w.root, r4Path: w.r4Path });
const planDir = mkdtempSync(join(tmpdir(), 'imf-accept-plan-'));
afterAll(() => rmSync(planDir, { recursive: true, force: true }));
const STUDENT = encodeVariant('imit', { model: writeModelFile(planDir, 'model.json') });
const planOf = (prefix: string, acceptPrefix?: string, seeds?: { att: number; pass: number; def: number }) =>
  buildImitationAcceptPlan({ prefix, studentSpec: STUDENT, teacher: { id: TEACHER.id, spec: TEACHER.spec }, ...(acceptPrefix !== undefined ? { acceptPrefix } : {}), ...(seeds !== undefined ? { seeds } : {}) });

describe('[IMF-005] the acceptance prefix of the experiment configuration', () => {
  it('[IMF-005] the R5 configuration (no key) names r5acc, the default', () => {
    expect(IMITATION_ACCEPT_PREFIX).toBe('r5acc');
    expect(load(make()).acceptSeedPrefix).toBe('r5acc');
  });

  it('[IMF-005] a configuration whose acceptSeedPrefix is r5bacc names r5bacc', () => {
    expect(load(make({ config: R5B })).acceptSeedPrefix).toBe('r5bacc');
    expect(load(make({ config: { acceptSeedPrefix: 'r5acc' } })).acceptSeedPrefix).toBe('r5acc');
  });

  it('[IMF-005] any other value is refused naming the file and the field', () => {
    for (const bad of ['r5trn', 'r5cost', 'r5bacc2', 'sval', '', 7, null, true]) {
      const w = make({ config: { acceptSeedPrefix: bad } });
      expect(() => load(w), String(bad)).toThrow(new RegExp(`${w.configPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*acceptSeedPrefix`));
    }
  });
});

describe('[IMF-005] Same protocol as R5: the plan with the r5bacc prefix', () => {
  it('[IMF-005] has the arms, the group sizes 616 / 392 / 392 and the games of the R5 plan, on the seeds r5bacc-0 ..', () => {
    const r5 = planOf('r5acc');
    const r5b = planOf('r5bacc', 'r5bacc');
    expect(r5b.perGroup).toEqual({ att: 616, pass: 392, def: 392 });
    expect(r5b.perGroup).toEqual(r5.perGroup);
    expect(r5b.games).toHaveLength(r5.games.length);
    expect(r5b.arms.map((a) => [a.id, a.spec])).toEqual(r5.arms.map((a) => [a.id, a.spec]));
    expect(r5b.groups.map((g) => [g.id, g.seeds, g.armIds, g.scenarios.length, g.opponent, g.role])).toEqual(r5.groups.map((g) => [g.id, g.seeds, g.armIds, g.scenarios.length, g.opponent, g.role]));
    expect(r5b.teacherKind).toBe(r5.teacherKind);
    const seeds = (p: ReturnType<typeof planOf>, g: 'att' | 'pass' | 'def'): Set<string> => new Set(p.armTasks('student', g).map((t) => t.seed.replace(/!mirror$/, '')));
    expect(seeds(r5b, 'att')).toEqual(new Set(Array.from({ length: 22 }, (_, k) => `r5bacc-${k}`)));
    expect(seeds(r5b, 'pass')).toEqual(new Set(Array.from({ length: 14 }, (_, k) => `r5bacc-${k}`)));
    // the same games as R5 but for the seed family: replacing the prefix gives the R5 tasks (scenario, seat, mirror, bots) one by one
    const renamed = r5b.armTasks('student', 'att').map((t) => ({ ...t, seed: t.seed.replace('r5bacc', 'r5acc') }));
    expect(renamed.map((t) => [t.scenarioId, t.seed, t.mirror, t.candidateSide])).toEqual(r5.armTasks('student', 'att').map((t) => [t.scenarioId, t.seed, t.mirror, t.candidateSide]));
  });

  it('[IMF-005] the printed plan names the prefix and has the 616 / 392 / 392 lines and the PC7 line of R5', () => {
    const text = formatImitationAcceptPlan(planOf('r5bacc', 'r5bacc'), 5, R3.p90CoreSecondsPerGame);
    expect(text).toContain('seed prefix r5bacc (seeds r5bacc-0 ...)');
    expect(text).toMatch(/ATT\s+616/);
    expect(text).toMatch(/PASS\s+392/);
    expect(text).toMatch(/DEF\s+392/);
    expect(text).toMatch(/total: 3024 games/);
    expect(text).toContain('PC7 (canaries)');
    expect(text.replace(/r5bacc/g, 'r5acc')).toBe(formatImitationAcceptPlan(planOf('r5acc'), 5, R3.p90CoreSecondsPerGame));
  });

  it('[IMF-005] Fresh seeds: the planner refuses r5acc when the configuration names r5bacc, r5bacc when it names r5acc (the default), and every other family', () => {
    expect(() => planOf('r5acc', 'r5bacc')).toThrow(/r5acc.*takes r5bacc\*/);
    expect(() => planOf('r5bacc')).toThrow(/r5bacc.*takes r5acc\*/);
    expect(() => planOf('r5bacc', 'r5acc')).toThrow(/takes r5acc\*/);
    for (const p of ['r5trn', 'r5cost', 'sval', 'r4acc', 'r4sel', 'val', 'tune-g1', 'arena', 'x', '']) expect(() => planOf(p, 'r5bacc'), p).toThrow(/r5bacc/);
  });
});

const manifest: RunManifest = {
  id: 'run-imf-1',
  command: 'pnpm arena validate --mode imitation --out out',
  argv: ['validate', '--mode', 'imitation', '--out', 'out'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-26T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/r5b-features', dirty: true, diffHash: 'dddd' },
  engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
  diffFile: 'diffs/dddd.patch',
};
const fingerprint = (spec: string): string =>
  spec === 'heuristic2' ? 'heuristic2@2.1#default' : spec === 'pass' ? 'pass@1#pass' : `${spec.slice(0, spec.indexOf('+') === -1 ? spec.length : spec.indexOf('+'))}@1#${createHash('sha1').update(spec).digest('hex').slice(0, 12)}`;

function runOpts(w: AcceptWorld, over: Partial<ImitationValidateOptions> = {}): ImitationValidateOptions {
  return { outDir: join(dir, 'run-out'), prefix: 'r5bacc', workers: 2, maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', resamples: 50, r3: R3, config: load(w), seeds: { att: 1, pass: 1, def: 1 }, reportPath: join(dir, 'reports', 'validation.md'), ...over };
}
const runDeps = (pool: ReturnType<typeof stubPool>): ImitationValidateDeps => ({ runTasks: pool, manifest, diff: null, engine: { commit: PIN, dirty: false }, fingerprint, loadavg: () => [1, 1, 1], now: () => new Date('2026-11-26T10:00:00.000Z') });

describe('[IMF-005] the run of the acceptance with an r5bacc configuration', () => {
  it('[IMF-005] Fresh seeds: r5acc is refused before any game or file when the configuration names r5bacc, and r5bacc when it does not', async () => {
    const w = make({ config: R5B });
    const pool = stubPool(script(SAME));
    for (const prefix of ['r5acc', 'r5acc-1', 'r5trn', 'r5cost', 'sval']) {
      const promise = runImitationValidation(runOpts(w, { prefix }), runDeps(pool));
      await expect(promise, prefix).rejects.toBeInstanceOf(ImitationValidationRefusal);
      await expect(promise, prefix).rejects.toThrow(/r5bacc/);
    }
    const r5 = make({ config: {} });
    const refused = runImitationValidation(runOpts(r5, { prefix: 'r5bacc' }), runDeps(pool));
    await expect(refused).rejects.toBeInstanceOf(ImitationValidationRefusal);
    await expect(refused).rejects.toThrow(/r5acc/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(join(dir, 'run-out'))).toBe(false);
    expect(existsSync(join(dir, 'reports'))).toBe(false);
  });

  it('[IMF-005] plays the r5bacc seeds when the configuration names them, and records the prefix', async () => {
    const w = make({ config: R5B });
    const pool = stubPool(script(SAME));
    const file = await runImitationValidation(runOpts(w), runDeps(pool));
    expect(file.config).toMatchObject({ seedPrefix: 'r5bacc' });
    expect(pool.log.played.length).toBeGreaterThan(0);
    expect(new Set(pool.log.calls[0]!.map((t) => t.seed.split('-')[0]))).toEqual(new Set(['r5bacc']));
    expect(JSON.parse(readFileSync(join(dir, 'run-out', 'run.json'), 'utf8')).params).toMatchObject({ seedPrefix: 'r5bacc' });
  });
});

// ---- the command line

interface Spy {
  calls: { opts: ImitationValidateOptions; deps: ImitationValidateDeps }[];
}
function io(): CliIo & { out: string; err: string; spy: Spy } {
  const spy: Spy = { calls: [] };
  const o = {
    out: '',
    err: '',
    spy,
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: {
      engine: () => ({ commit: PIN, dirty: false }),
      runImitationValidation: async (opts: ImitationValidateOptions, deps: ImitationValidateDeps) => {
        spy.calls.push({ opts, deps });
        return { version: 1, mode: 'imitation', outcome: 'accepted', summary: 'accepted', arms: [] } as unknown as ImitationValidationFile;
      },
    },
  };
  return o;
}
const OUT = (): string => join(dir, 'out');
const REPORT = (): string => join(dir, 'reports', 'validation.md');
const argv = (w: AcceptWorld, extra: string[] = []): string[] => ['validate', '--mode', 'imitation', '--out', OUT(), '--config', w.configPath, '--r3-config', w.r3Path, '--r4-config', w.r4Path, '--report', REPORT(), ...extra];

describe('[IMF-005] arena validate --mode imitation with the acceptance prefix of the configuration', () => {
  it('[IMF-005] is documented in the usage text: r5bacc, the configuration key and the other commands refusing it', () => {
    expect(USAGE).toContain('r5bacc');
    expect(USAGE).toContain('acceptSeedPrefix');
    expect(USAGE).toContain('every other command refuses r5acc and r5bacc');
  });

  it('[IMF-005] Same protocol as R5: --plan-only of an r5bacc configuration prints the r5bacc seeds and 616 / 392 / 392 games per arm; plays nothing, writes nothing', async () => {
    const w = make({ config: R5B });
    const d = io();
    expect(await main(argv(w, ['--plan-only']), d)).toBe(0);
    expect(d.out).toContain('r5bacc-0');
    expect(d.out).not.toContain('r5acc');
    expect(d.out).toMatch(/ATT\s+616/);
    expect(d.out).toMatch(/PASS\s+392/);
    expect(d.out).toMatch(/DEF\s+392/);
    expect(d.out).toMatch(/total: 3024 games/);
    expect(d.spy.calls).toHaveLength(0);
    expect(existsSync(OUT())).toBe(false);
  });

  it('[IMF-005] without --seed-prefix the run is handed the prefix of the configuration; --seed-prefix r5bacc2 is accepted, a longer prefix of the family', async () => {
    const w = make({ config: R5B });
    for (const [extra, want] of [
      [[], 'r5bacc'],
      [['--seed-prefix', 'r5bacc'], 'r5bacc'],
      [['--seed-prefix', 'r5bacc2'], 'r5bacc2'],
    ] as const) {
      const d = io();
      expect(await main(argv(w, [...extra]), d), extra.join(' ')).toBe(0);
      expect(d.spy.calls[0]!.opts.prefix).toBe(want);
      expect(d.spy.calls[0]!.deps.manifest.params).toMatchObject({ seedPrefix: want });
      rmSync(OUT(), { recursive: true, force: true });
      rmSync(join(dir, 'reports'), { recursive: true, force: true });
    }
  });

  it('[IMF-005] Fresh seeds: with an r5bacc configuration r5acc, r5trn, r5cost, sval and the earlier families are refused, exit 2, before any game, nothing written', async () => {
    const w = make({ config: R5B });
    const before = readdirSync(dir).sort();
    for (const p of ['r5acc', 'r5acc-1', 'r5trn', 'r5cost', 'sval', 'r4acc', 'r4sel', 'val', 'tune-g1', 'arena', 'x']) {
      const d = io();
      expect(await main(argv(w, ['--seed-prefix', p]), d), p).toBe(2);
      expect(d.err, p).toMatch(/r5bacc/);
      expect(d.spy.calls, p).toHaveLength(0);
      expect(existsSync(OUT()), p).toBe(false);
      expect(readdirSync(dir).sort(), p).toEqual(before);
    }
  });

  it('[IMF-005] the R5 configuration keeps working unchanged: r5acc is the default and r5bacc is refused', async () => {
    const w = make();
    const d = io();
    expect(await main(argv(w), d)).toBe(0);
    expect(d.spy.calls[0]!.opts.prefix).toBe('r5acc');
    rmSync(OUT(), { recursive: true, force: true });
    rmSync(join(dir, 'reports'), { recursive: true, force: true });
    const e = io();
    expect(await main(argv(w, ['--seed-prefix', 'r5bacc']), e)).toBe(2);
    expect(e.err).toMatch(/r5acc/);
    expect(e.spy.calls).toHaveLength(0);
    expect(existsSync(OUT())).toBe(false);
  });

  it('[IMF-005] a configuration that names another family as the acceptance prefix is refused (exit 2) naming the field', async () => {
    const w = make({ config: { acceptSeedPrefix: 'r5trn' } });
    const d = io();
    expect(await main(argv(w), d)).toBe(2);
    expect(d.err).toMatch(/acceptSeedPrefix/);
    expect(d.spy.calls).toHaveLength(0);
  });

  // the value and search validations are covered by the guard tests (seed-prefix-r5b.test.ts: assertValuePhasePrefix, assertSeedPrefix): their command lines refuse earlier, for their own configs
  it('[IMF-005] every other command refuses r5bacc (exit 2, nothing played or written), the configuration naming it included', async () => {
    const w = make({ config: R5B });
    for (const args of [
      ['imitation-cost', '--config', w.configPath, '--model', w.modelFile, '--out', OUT(), '--seed-prefix', 'r5bacc', '--no-decision-samples'],
      ['imitation-play', '--config', w.configPath, '--out', OUT(), '--seed-prefix', 'r5bacc', '--r3-config', w.r3Path],
      ['run', '--out', OUT(), '--seed-prefix', 'r5bacc'],
    ]) {
      const d = io();
      expect(await main(args, d), args.join(' ')).toBe(2);
      expect(d.err, args.join(' ')).toMatch(/r5bacc/);
      expect(d.spy.calls, args.join(' ')).toHaveLength(0);
    }
    expect(existsSync(OUT())).toBe(false);
  });
});
