import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import type { ImitationValidateDeps, ImitationValidateOptions, ImitationValidationFile } from '../src/validate/imitation-run';
import { stubPool } from './fixtures/search-world';
import { DATASET_HASH, PIN, SAME, acceptWorld, script, studentSpec, type AcceptWorld, type AcceptWorldOptions } from './fixtures/imitation-validate';

// the plan has 3024 games to expand: a loaded machine needs more than the default 5 s
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-accept-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OUT = (): string => join(dir, 'out');
const REPORT = (): string => join(dir, 'reports', 'validation.md');

interface Spy {
  calls: { opts: ImitationValidateOptions; deps: ImitationValidateDeps }[];
}
const fileOf = (over: Partial<ImitationValidationFile> = {}): ImitationValidationFile =>
  ({ version: 1, mode: 'imitation', outcome: 'accepted', summary: 'accepted', arms: [{ group: 'att', arm: 'student', games: 616, winRate: 0.4, median: 0.5, p90: 0.9 }], ...over }) as unknown as ImitationValidationFile;

/** An io whose hooks stand in for the pool run and the engine: the CLI cannot start a pool. */
function io(over: { engine?: { commit: string | null; dirty: boolean }; result?: ImitationValidationFile } = {}): CliIo & { out: string; err: string; spy: Spy } {
  const spy: Spy = { calls: [] };
  const o = {
    out: '',
    err: '',
    spy,
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: {
      engine: () => over.engine ?? { commit: PIN, dirty: false },
      runImitationValidation: async (opts: ImitationValidateOptions, deps: ImitationValidateDeps) => {
        spy.calls.push({ opts, deps });
        return over.result ?? fileOf();
      },
    },
  };
  return o;
}

const make = (o: AcceptWorldOptions = {}): AcceptWorld => acceptWorld(dir, { absolute: true, ...o });
const argv = (w: AcceptWorld, extra: string[] = [], over: { config?: string; r3?: string; r4?: string } = {}): string[] => [
  'validate',
  '--mode',
  'imitation',
  '--out',
  OUT(),
  '--config',
  over.config ?? w.configPath,
  '--r3-config',
  over.r3 ?? w.r3Path,
  '--r4-config',
  over.r4 ?? w.r4Path,
  '--report',
  REPORT(),
  ...extra,
];

describe('IME-004 arena validate --mode imitation: usage and --plan-only', () => {
  it('[IME-004] is documented in the usage text', () => {
    expect(USAGE).toContain('arena validate --mode imitation --out <dir>');
    expect(USAGE).toContain('arena validate --mode imitation --plan-only');
    expect(USAGE).toContain('r5acc');
    expect(USAGE).toContain('PC7');
  });

  it('[IME-004] --plan-only prints the arms with their specs, 616 / 392 / 392 games per arm, the total and the estimate, plays nothing and writes nothing', async () => {
    const w = make();
    const d = io();
    expect(await main(argv(w, ['--plan-only']), d)).toBe(0);
    expect(d.out).toMatch(/ATT\s+616/);
    expect(d.out).toMatch(/PASS\s+392/);
    expect(d.out).toMatch(/DEF\s+392/);
    expect(d.out).toMatch(/total: 3024 games/);
    expect(d.out).toContain('r5acc-0');
    expect(d.out).toContain(studentSpec(w.modelFile));
    expect(d.out).toContain('mcts2+');
    expect(d.out).toContain('heuristic2');
    expect(d.out).toMatch(/not calibrated/);
    expect(d.out).toMatch(/estimated core-seconds[^\n]*\d+/);
    expect(d.spy.calls).toHaveLength(0);
    expect(existsSync(OUT())).toBe(false);
    expect(existsSync(REPORT())).toBe(false);
  });

  it('[IME-004] --plan-only needs no engine (a dirty or other checkout still prints the plan) and --workers changes the hours of the estimate only', async () => {
    const w = make();
    const a = io({ engine: { commit: 'deadbeef', dirty: true } });
    const b = io();
    expect(await main(argv(w, ['--plan-only', '--workers', '2']), a)).toBe(0);
    await main(argv(w, ['--plan-only', '--workers', '10']), b);
    expect(a.out).toMatch(/total: 3024 games/);
    expect(a.out).not.toBe(b.out);
  });

  it('[IME-004] the config is still checked for a plan: a plan is only printed for a valid frozen experiment (a failing gate refuses it)', async () => {
    const w = make({ gate: { pass: false, decision: 'fail: top-3 too low' } });
    const d = io();
    expect(await main(argv(w, ['--plan-only']), d)).toBe(2);
    expect(d.err).toMatch(/fail: top-3 too low/);
    expect(d.out).toBe('');
  });
});

describe('IME-004 arena validate --mode imitation: bad invocations (exit 2, before any pool, nothing written)', () => {
  const refused = async (w: AcceptWorld, extra: string[], pattern: RegExp, c = io(), over: { config?: string; r3?: string; r4?: string } = {}): Promise<void> => {
    const before = readdirSync(dir).sort();
    const args = argv(w, extra, over);
    expect(await main(args, c), args.join(' ')).toBe(2);
    expect(c.err, args.join(' ')).toMatch(pattern);
    expect(c.spy.calls, args.join(' ')).toHaveLength(0);
    expect(existsSync(OUT()), args.join(' ')).toBe(false);
    expect(existsSync(REPORT()), args.join(' ')).toBe(false);
    expect(readdirSync(dir).sort(), args.join(' ')).toEqual(before);
  };

  it('[IME-004] --out is required; flags that belong to the other validations are refused', async () => {
    const w = make();
    const c = io();
    expect(await main(['validate', '--mode', 'imitation', '--config', w.configPath, '--r3-config', w.r3Path], c)).toBe(2);
    expect(c.err).toMatch(/--out/);
    for (const flag of [['--phase', 'accept'], ['--force'], ['--max-steps', '100'], ['--record', 'events'], ['--resamples', '10'], ['--candidates', 'x']]) await refused(w, flag, /does not apply|--/);
  });

  it('[IME-004] a seed prefix of another family (r5trn, r5cost, sval, r4acc, r4sel, tuning ones) is refused; r5acc and a longer r5acc* are accepted', async () => {
    const w = make();
    for (const p of ['r5trn', 'r5cost', 'sval', 'r4acc', 'r4sel', 'val', 'tune-g1', 'arena', 'x']) await refused(w, ['--seed-prefix', p], /r5acc/);
    for (const p of ['r5acc', 'r5acc2']) {
      const c = io();
      expect(await main(argv(w, ['--seed-prefix', p]), c), p).toBe(0);
      expect(c.spy.calls[0]!.opts.prefix).toBe(p);
      rmSync(OUT(), { recursive: true, force: true });
      rmSync(join(dir, 'reports'), { recursive: true, force: true });
    }
  });

  it('[IME-004] every other command refuses r5acc (the prefix has one owner)', async () => {
    const w = make();
    for (const args of [
      ['validate', '--mode', 'value', '--phase', 'select', '--seed-prefix', 'r5acc', '--out', OUT(), '--config', w.configPath, '--r3-config', w.r3Path],
      ['validate', '--mode', 'search', '--seed-prefix', 'r5acc', '--out', OUT(), '--config', w.r3Path],
      ['imitation-cost', '--config', w.configPath, '--model', w.modelFile, '--out', OUT(), '--seed-prefix', 'r5acc', '--no-decision-samples'],
      ['imitation-play', '--config', w.configPath, '--out', OUT(), '--seed-prefix', 'r5acc', '--r3-config', w.r3Path],
    ]) {
      const c = io();
      expect(await main(args, c), args.join(' ')).toBe(2);
      expect(c.spy.calls).toHaveLength(0);
    }
    expect(existsSync(OUT())).toBe(false);
  });

  it('[IME-004] a missing or invalid R3 config, and a missing, invalid or unfrozen r5 config (no teacher, no student, a student field missing) are refused naming the file or field', async () => {
    const w = make();
    await refused(w, [], /search-calibrate|nope\.json/, io(), { r3: join(dir, 'nope.json') });
    await refused(w, [], /nope\.json/, io(), { config: join(dir, 'nope.json') });
    await refused(make({ config: { teacher: undefined } }), [], /teacher/);
    await refused(make({ config: { student: undefined } }), [], /student/);
    for (const field of ['modelPath', 'modelHash', 'datasetHash', 'gateRecord']) await refused(make({ student: { [field]: undefined } }), [], new RegExp(`student\\.${field}`));
  });

  it('[IME-004] a model that is not at the declared path, not a model, or has another hash (both named) is refused', async () => {
    await refused(make({ noModel: true }), [], /models\/model\.json/);
    const w = make({ student: { modelHash: 'f'.repeat(64) } });
    await refused(w, [], new RegExp(`${'f'.repeat(64)}`));
    await refused(make({ student: { modelPath: join(dir, 'models', 'none.json') } }), [], /none\.json/);
  });

  it('[IME-004] a dataset hash that differs from the model\'s provenance, or from the gate record\'s, is refused with both named', async () => {
    await refused(make({ student: { datasetHash: 'a'.repeat(64) } }), [], new RegExp(`${'a'.repeat(64)}.*${DATASET_HASH}|${DATASET_HASH}.*${'a'.repeat(64)}`));
    await refused(make({ gate: { dataset: { path: 'x', hash: 'e'.repeat(64) } } }), [], new RegExp('e'.repeat(64)));
  });

  it('[IME-004] a missing gate record, one that says fail (the decision named) and one made for another model are refused', async () => {
    await refused(make({ gate: null }), [], /gate record/);
    await refused(make({ gate: { decision: 'fail: not better than baseline', pass: false } }), [], /fail: not better than baseline/);
    await refused(make({ gate: { model: { path: 'x', hash: 'c'.repeat(64), fileSha256: 'x', datasetHash: DATASET_HASH } } }), [], /not the gate of this model/);
  });

  it('[IME-004] an engine pin that is not the pin of R3\'s config or of R4\'s config (when that file exists) is refused with both pins named', async () => {
    await refused(make({ config: { enginePin: 'a'.repeat(40) } }), [], new RegExp('a'.repeat(40)));
    await refused(make({ r4: { enginePin: 'b'.repeat(40) } }), [], new RegExp('b'.repeat(40)));
    const ok = make({ r4: { enginePin: PIN } });
    const c = io();
    expect(await main(argv(ok), c)).toBe(0);
  });

  it('[IME-004] an engine checkout that is not the pin, dirty or unreadable is refused (no override)', async () => {
    const w = make();
    await refused(w, [], /pin/, io({ engine: { commit: 'b'.repeat(40), dirty: false } }));
    await refused(w, [], /dirty/, io({ engine: { commit: PIN, dirty: true } }));
    await refused(w, [], /commit/, io({ engine: { commit: null, dirty: false } }));
  });

  it('[IME-004] a watchdog of 300000 ms or less is refused; --workers must be a positive integer', async () => {
    const w = make();
    await refused(w, ['--timeout-ms', '300000'], /300000/);
    await refused(w, ['--timeout-ms', '120000'], /300000/);
    await refused(w, ['--workers', '0'], /workers/);
  });

  it('[IME-004] an --out that holds the run of another kind, or the result of another validation, is refused', async () => {
    const w = make();
    mkdirSync(OUT(), { recursive: true });
    writeFileSync(join(OUT(), 'run.json'), JSON.stringify({ params: { mode: 'value', phase: 'accept' }, engineGit: { commit: PIN } }));
    const c = io();
    expect(await main(argv(w), c)).toBe(2);
    expect(c.err).toMatch(/another kind|mode/);
    expect(c.spy.calls).toHaveLength(0);
    writeFileSync(join(OUT(), 'run.json'), JSON.stringify({ params: { mode: 'imitation', maxSteps: 2000 }, engineGit: { commit: PIN } }));
    const d = io();
    expect(await main(argv(w), d)).toBe(2);
    expect(d.err).toMatch(/max-steps/);
    writeFileSync(join(OUT(), 'run.json'), JSON.stringify({ params: { mode: 'imitation' }, engineGit: { commit: 'a'.repeat(40) } }));
    const e = io();
    expect(await main(argv(w), e), e.err).toBe(2);
    expect(e.err).toMatch(/another engine commit/);
    rmSync(join(OUT(), 'run.json'));
    writeFileSync(join(OUT(), 'validation.json'), JSON.stringify({ mode: 'value' }));
    const f = io();
    expect(await main(argv(w), f)).toBe(2);
    expect(f.err).toMatch(/another validation/);
  });
});

describe('IME-004 arena validate --mode imitation: the run is handed over with the settings of the requirement', () => {
  it('[IME-004] hands over the prefix r5acc, --max-steps 3000, the actions records, 2000 resamples, 5 workers, the watchdog, the configs, a manifest with the command and the commits, and prints the verdict and the files', async () => {
    const w = make();
    const c = io();
    expect(await main(argv(w), c)).toBe(0);
    expect(c.spy.calls).toHaveLength(1);
    const { opts, deps } = c.spy.calls[0]!;
    expect(opts).toMatchObject({ prefix: 'r5acc', workers: 5, maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', resamples: 2000, reportPath: REPORT() });
    expect(opts.config).toMatchObject({ enginePin: PIN, teacher: { id: 'mcts2' }, student: { modelHash: w.modelHash, datasetHash: DATASET_HASH, modelFile: w.modelFile } });
    expect(opts.config.gate).toMatchObject({ decision: 'pass' });
    expect(opts.r3).toMatchObject({ primaryBudget: 16, enginePin: PIN });
    expect(opts.outDir).toBe(OUT());
    expect(deps.engine).toEqual({ commit: PIN, dirty: false });
    expect(deps.manifest.command).toContain('validate --mode imitation');
    expect(deps.manifest.params).toMatchObject({ mode: 'imitation', seedPrefix: 'r5acc', maxSteps: 3000, record: 'actions', taskTimeoutMs: 1_800_000, workers: 5, primaryBudget: 16 });
    expect(deps.manifest.git).toBeDefined();
    expect(deps.manifest.engineGit).toMatchObject({ commit: PIN });
    expect(c.out).toContain('accepted');
    expect(c.out).toContain(join(OUT(), 'validation.json'));
    expect(c.err).toMatch(/total: 3024 games/);
  });

  it('[IME-004] --workers, --timeout-ms and --report are passed on', async () => {
    const w = make();
    const c = io();
    await main(argv(w, ['--workers', '3', '--timeout-ms', '400000']), c);
    expect(c.spy.calls[0]!.opts).toMatchObject({ workers: 3, taskTimeoutMs: 400_000 });
  });

  it('[IME-004] exit codes: accepted is 0; "no accepted improvement" and "insufficient data (rerun the same --out)" are 1', async () => {
    const w = make();
    expect(await main(argv(w), io({ result: fileOf({ outcome: 'accepted' }) }))).toBe(0);
    for (const [outcome, summary] of [['rejected', 'no accepted improvement'], ['insufficient data', 'insufficient data (rerun the same --out)']] as const) {
      const c = io({ result: fileOf({ outcome, summary }) });
      expect(await main(argv(w), c), outcome).toBe(1);
      expect(c.out).toContain(summary);
      rmSync(join(dir, 'reports'), { recursive: true, force: true });
    }
  });

  it('[IME-004] a refusal raised by the run itself (a student whose spec resolves like the default Heuristic 2) is exit 2', async () => {
    const w = make();
    const c = io();
    c.hooks!.runImitationValidation = async () => {
      const { ImitationValidationRefusal } = await import('../src/validate/imitation-run');
      throw new ImitationValidationRefusal('the student spec resolves to the default parameters of heuristic2');
    };
    expect(await main(argv(w), c)).toBe(2);
    expect(c.err).toMatch(/default parameters of heuristic2/);
  });

  it('[IME-004][IME-006] end to end with a stub pool and no hook for the run: plays the plan through the pool, writes validation.json and the report with the leaderboard and the limits, and is resumable', async () => {
    const w = make();
    const pool = stubPool(script(SAME));
    const c: CliIo & { out: string; err: string } = {
      out: '',
      err: '',
      stdout: { write: (s: string) => ((c.out += s), true) },
      stderr: { write: (s: string) => ((c.err += s), true) },
      env: {},
      hooks: { engine: () => ({ commit: PIN, dirty: false }), runTasks: pool, loadavg: () => [1, 2, 3] },
    };
    // the real fingerprint resolves the real variants (the model is loaded): no game is played by it, the pool is the stub
    expect(await main(argv(w, ['--workers', '2']), c), c.err).toBe(0);
    expect(pool.log.played).toHaveLength(3024);
    const file = JSON.parse(readFileSync(join(OUT(), 'validation.json'), 'utf8')) as ImitationValidationFile;
    expect(file).toMatchObject({ mode: 'imitation', outcome: 'accepted', student: { modelHash: w.modelHash }, loadAverage: { before: [1, 2, 3] } });
    expect(file.student.spec).toBe(studentSpec(w.modelFile));
    const text = readFileSync(REPORT(), 'utf8');
    expect(text).toContain('Leaderboard');
    expect(text).toMatch(/teacher states only/);
    const pool2 = stubPool(script(SAME));
    const c2: CliIo & { out: string; err: string } = { ...c, out: '', err: '', hooks: { ...c.hooks!, runTasks: pool2 } };
    c2.stdout = { write: (s: string) => ((c2.out += s), true) };
    c2.stderr = { write: (s: string) => ((c2.err += s), true) };
    expect(await main(argv(w, ['--workers', '2']), c2), c2.err).toBe(0);
    expect(pool2.log.played).toHaveLength(0);
  });
});
