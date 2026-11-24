import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, USAGE, type CliIo } from '../src/cli';
import { runValueValidation } from '../src/validate/value-run';
import { stubPool } from './fixtures/search-world';
import type { ValueValidateDeps, ValueValidateOptions, ValueValidationFile } from '../src/validate/value-run';
import { writeModel } from './fixtures/value-validate';

// the accept plan has 3024 games to expand: a loaded machine needs more than the default 5 s
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vv-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '35a3629d0f1e4c8a9b7d6e5f4a3b2c1d0e9f8a7b';
const R3 = { primaryBudget: 32, grid: [8, 32, 128], p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 }, maxP90CoreSeconds: 300, enginePin: PIN, seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false };

/** The two configs: R3's and R4's (the model by absolute path, as the loader allows). `extra` replaces fields of R4's (`undefined` removes). */
function configs(extra: Record<string, unknown> = {}, r3: unknown = R3): { r3: string; r4: string; hash: string } {
  const model = writeModel(dir);
  const r3Path = join(dir, 'r3-search.json');
  writeFileSync(r3Path, JSON.stringify(r3));
  const doc: Record<string, unknown> = { schema: 1, lambdas: [0.1, 1, 10], validationModulo: 5, modelPath: model.path, modelHash: model.hash, enginePin: PIN, ...extra };
  for (const [k, v] of Object.entries(doc)) if (v === undefined) delete doc[k];
  const r4Path = join(dir, 'r4-value.json');
  writeFileSync(r4Path, JSON.stringify(doc));
  return { r3: r3Path, r4: r4Path, hash: model.hash };
}

interface Spy {
  calls: { opts: ValueValidateOptions; deps: ValueValidateDeps }[];
}

const fileOf = (over: Partial<ValueValidationFile> = {}): ValueValidationFile =>
  ({ version: 1, mode: 'value', phase: 'select', outcome: 'chosen', summary: 'chosen: sims 16, opponentTurns 1 (win rate 0.5000, median 20 core-seconds)', chosen: { sims: 16, opponentTurns: 1, spec: 'mcts2+x', decidedAt: 'now' }, arms: [], ...over }) as unknown as ValueValidationFile;

/** An io whose hooks stand in for the pool run and the engine: the CLI cannot start a pool. */
function io(over: { engine?: { commit: string | null; dirty: boolean }; result?: ValueValidationFile } = {}): CliIo & { out: string; err: string; spy: Spy } {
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
      runValueValidation: async (opts: ValueValidateOptions, deps: ValueValidateDeps) => {
        spy.calls.push({ opts, deps });
        return over.result ?? fileOf();
      },
    },
  };
  return o;
}

const OUT = (): string => join(dir, 'out');
const base = (phase: 'select' | 'accept', c: { r3: string; r4: string }, extra: string[] = []): string[] => ['validate', '--mode', 'value', '--phase', phase, '--out', OUT(), '--config', c.r4, '--r3-config', c.r3, ...extra];

describe('arena validate --mode value --plan-only', () => {
  it('[VEX-004] select: prints the plan (phase, arms with their specs and games, totals, canaries, the estimate with "not calibrated" for opponentTurns 0), plays nothing and writes nothing', async () => {
    const c = configs();
    const d = io();
    expect(await main(base('select', c, ['--plan-only']), d)).toBe(0);
    expect(d.out).toContain('select phase');
    expect(d.out).toContain('r4sel-0');
    expect(d.out).toMatch(/SELECT\s+224/);
    expect(d.out).toMatch(/total: 1568 games/);
    expect(d.out).toMatch(/not calibrated/);
    expect(d.out).toMatch(/estimated core-seconds[^\n]*\d+/);
    expect(d.out).toContain('mcts2+');
    expect(d.out).toContain('demo-armor');
    expect(d.spy.calls).toHaveLength(0);
    expect(existsSync(OUT())).toBe(false);
  });

  it('[VEX-005] accept: prints SV1 616, PASS 392, DEF 392 and 3024 games; needs no engine', async () => {
    const c = configs({ chosen: { sims: 16, opponentTurns: 1 } });
    const d = io({ engine: { commit: 'deadbeef', dirty: true } });
    expect(await main(base('accept', c, ['--plan-only']), d)).toBe(0);
    expect(d.out).toMatch(/SV1\s+616/);
    expect(d.out).toMatch(/PASS\s+392/);
    expect(d.out).toMatch(/DEF\s+392/);
    expect(d.out).toMatch(/total: 3024 games/);
    expect(d.out).toContain('r4acc-0');
    expect(existsSync(OUT())).toBe(false);
  });

  it('[VEX-004] --workers changes the hours of the estimate only', async () => {
    const c = configs();
    const a = io();
    const b = io();
    await main(base('select', c, ['--plan-only', '--workers', '2']), a);
    await main(base('select', c, ['--plan-only', '--workers', '10']), b);
    expect(a.out).toMatch(/total: 1568 games/);
    expect(a.out).not.toBe(b.out);
  });

  it('[VEX-004] the configs are still checked: a plan is only printed for a valid experiment', async () => {
    const c = configs();
    const d = io();
    expect(await main(['validate', '--mode', 'value', '--phase', 'select', '--plan-only', '--out', OUT(), '--config', join(dir, 'none.json'), '--r3-config', c.r3], d)).toBe(2);
    expect(d.err).toMatch(/none\.json/);
  });
});

describe('arena validate --mode value: bad invocations (exit 2, before any run, nothing written)', () => {
  const refused = async (argv: string[], pattern: RegExp, c = io()): Promise<void> => {
    const before = readdirSync(dir).sort();
    expect(await main(argv, c), argv.join(' ')).toBe(2);
    expect(c.err, argv.join(' ')).toMatch(pattern);
    expect(c.spy.calls, argv.join(' ')).toHaveLength(0);
    expect(existsSync(OUT()), argv.join(' ')).toBe(false);
    expect(readdirSync(dir).sort(), argv.join(' ')).toEqual(before);
  };

  it('[VEX-001] --phase is required and must be select or accept; --out is required', async () => {
    const c = configs();
    await refused(['validate', '--mode', 'value', '--out', OUT(), '--config', c.r4, '--r3-config', c.r3], /--phase/);
    await refused(['validate', '--mode', 'value', '--phase', 'both', '--out', OUT(), '--config', c.r4, '--r3-config', c.r3], /--phase/);
    await refused(['validate', '--mode', 'value', '--phase', 'select', '--config', c.r4, '--r3-config', c.r3], /--out/);
  });

  it('[VEX-001] a missing, partial or "not affordable" R3 config, and a primary budget outside 4, 8, 16, 32, are refused with a clear message', async () => {
    const c = configs();
    await refused(base('select', { ...c, r3: join(dir, 'nope.json') }), /search-calibrate/);
    for (const [r3, pattern] of [[{ ...R3, partial: true }, /partial/], [{ ...R3, primaryBudget: 'search not affordable' }, /search not affordable/], [{ ...R3, primaryBudget: 64, grid: [8, 64, 128] }, /4, 8, 16, 32/]] as const) {
      await refused(base('select', configs({}, r3)), pattern);
    }
  });

  it('[VEX-001] a missing or invalid R4 config, a model that is missing or not the config\'s hash (both named), a pin that is not R3\'s are refused', async () => {
    await refused(base('select', { ...configs(), r4: join(dir, 'nope.json') }), /nope\.json/);
    await refused(base('select', configs({ modelPath: join(dir, 'models', 'none.json') })), /none\.json/);
    const c = configs({ modelHash: 'f'.repeat(12) });
    await refused(base('select', c), new RegExp(`${'f'.repeat(12)}`));
    await refused(base('select', configs({ modelHash: undefined })), /modelHash/);
    await refused(base('select', configs({ enginePin: 'a'.repeat(40) })), /pin/);
    await refused(base('select', configs({ enginePin: undefined })), /enginePin/);
  });

  it('[VEX-001] a seed prefix of the other phase or of an earlier phase is refused, also with --plan-only; r4sel2 and r4acc2 are accepted by their phases', async () => {
    const c = configs({ chosen: { sims: 16, opponentTurns: 1 } });
    for (const [phase, prefixes] of [['select', ['r4acc', 'r4trn', 'sval', 'val', 'valb', 'fixv', 'scal', 'gate', 'cal', 'arena', 'd1', 'other']], ['accept', ['r4sel', 'r4trn', 'sval', 'val', 'arena', 'other']]] as const) {
      for (const prefix of prefixes) {
        await refused(base(phase, c, ['--plan-only', '--seed-prefix', prefix]), /prefix/);
        await refused(base(phase, c, ['--seed-prefix', prefix, '--force']), /prefix/);
      }
    }
    const d = io();
    expect(await main(base('select', c, ['--plan-only', '--seed-prefix', 'r4sel2']), d)).toBe(0);
    expect(d.out).toContain('r4sel2-0');
    const e = io();
    expect(await main(base('accept', c, ['--plan-only', '--seed-prefix', 'r4acc2']), e)).toBe(0);
    expect(e.out).toContain('r4acc2-0');
  });

  it('[VEX-001] a watchdog of 300000 ms or less is refused (a slow game is never censored); above it is accepted', async () => {
    const c = configs();
    await refused(base('select', c, ['--timeout-ms', '300000']), /300000/);
    await refused(base('select', c, ['--timeout-ms', '120000']), /300000/);
    const d = io();
    expect(await main(base('select', c, ['--timeout-ms', '300001']), d)).toBe(0);
    expect(d.spy.calls[0]!.opts.taskTimeoutMs).toBe(300001);
  });

  it('[VEX-001] an engine that is not the recorded pin, a dirty engine and one without a commit are refused, with no override option', async () => {
    const c = configs();
    await refused(base('select', c), /pin/, io({ engine: { commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', dirty: false } }));
    await refused(base('select', c), /dirty/, io({ engine: { commit: PIN, dirty: true } }));
    await refused(base('select', c), /commit/, io({ engine: { commit: null, dirty: false } }));
    await refused(base('select', c, ['--engine-pin', PIN]), /--engine-pin/);
  });

  it('[VEX-004] the accept phase without a chosen configuration says to run the select phase first; one outside the grid of P is refused', async () => {
    await refused(base('accept', configs()), /select phase first/);
    await refused(base('accept', configs({ chosen: { sims: 7, opponentTurns: 1 } })), /grid/);
    await refused(base('accept', configs({ chosen: { sims: 16 } })), /chosen/);
  });

  it('[VEX-004] the select phase refuses to overwrite an existing chosen without --force (before any game); with --force it runs', async () => {
    const c = configs({ chosen: { sims: 8, opponentTurns: 0 } });
    await refused(base('select', c), /--force/);
    const d = io();
    expect(await main(base('select', c, ['--force']), d)).toBe(0);
    expect(d.spy.calls).toHaveLength(1);
    expect(d.spy.calls[0]!.opts.force).toBe(true);
  });

  it('[VEX-001] an --out that holds the result or the games of the other phase is refused, and nothing in it is touched', async () => {
    const c = configs({ chosen: { sims: 16, opponentTurns: 1 } });
    mkdirSync(OUT(), { recursive: true });
    writeFileSync(join(OUT(), 'validation.json'), JSON.stringify({ version: 1, mode: 'value', phase: 'accept' }));
    const d = io();
    expect(await main(base('select', c, ['--force']), d)).toBe(2);
    expect(d.err).toMatch(/accept phase/);
    expect(d.spy.calls).toHaveLength(0);
    expect(readdirSync(OUT())).toEqual(['validation.json']);
    rmSync(join(OUT(), 'validation.json'));
    writeFileSync(join(OUT(), 'run.json'), JSON.stringify({ params: { phase: 'select' }, engineGit: { commit: PIN } }));
    const e = io();
    expect(await main(base('accept', c), e)).toBe(2);
    expect(e.err).toMatch(/select phase/);
    expect(e.spy.calls).toHaveLength(0);
    expect(readdirSync(OUT())).toEqual(['run.json']);
  });

  it('[VEX-001] unknown flags and the options of the other validations are refused', async () => {
    const c = configs({ chosen: { sims: 16, opponentTurns: 1 } });
    await refused(base('select', c, ['--bogus']), /bogus/);
    for (const extra of [['--candidates', 'x'], ['--space', 'x'], ['--canaries', 'lma-2'], ['--top', '2'], ['--canary-from', 'x'], ['--campaign-run', 'x'], ['--plan'], ['--record', 'actions'], ['--max-steps', '3000'], ['--resamples', '100'], ['--exploratory-only'], ['--report-only']]) {
      const d = io();
      expect(await main(base('select', c, extra), d), extra[0]).toBe(2);
      expect(d.err, extra[0]).toContain(extra[0]!);
      expect(d.spy.calls).toHaveLength(0);
    }
  });

  it('[VEX-001] the options of this mode are refused by the other modes', async () => {
    for (const extra of [['--phase', 'select'], ['--r3-config', 'x'], ['--force']]) {
      for (const mode of ['fixes', 'attacker', 'search']) {
        const d = io();
        expect(await main(['validate', '--mode', mode, '--out', join(dir, 'o'), ...extra], d), `${mode} ${extra[0]}`).toBe(2);
        expect(d.err, `${mode} ${extra[0]}`).toContain(extra[0]!);
      }
    }
  });

  it('[VEX-001] r4sel and r4acc stay refused by the other modes', async () => {
    for (const prefix of ['r4sel', 'r4acc']) {
      const d = io();
      expect(await main(['validate', '--mode', 'fixes', '--plan', '--out', join(dir, 'o'), '--seed-prefix', prefix], d)).toBe(2);
      expect(d.err).toMatch(/prefix/);
    }
  });

  it('[VEX-001] a count that is not a positive integer is refused', async () => {
    const c = configs();
    await refused(base('select', c, ['--workers', '0']), /--workers/);
    await refused(base('select', c, ['--timeout-ms', 'x']), /--timeout-ms/);
  });
});

describe('arena validate --mode value: the run is handed over with the options', () => {
  it('[VEX-004] select: passes the config, the defaults (r4sel, 3000 steps, a 30-minute watchdog, grid LOS, actions records) and the controller\'s selection report path, and prints the plan first', async () => {
    const c = configs();
    const d = io();
    expect(await main(base('select', c), d)).toBe(0);
    expect(d.spy.calls).toHaveLength(1);
    const { opts, deps } = d.spy.calls[0]!;
    expect(opts).toMatchObject({ phase: 'select', prefix: 'r4sel', maxSteps: 3000, taskTimeoutMs: 1_800_000, workers: 5, record: 'actions', outDir: OUT() });
    expect(opts.config).toMatchObject({ file: c.r4, modelHash: c.hash, enginePin: PIN });
    expect(opts.r3).toMatchObject({ primaryBudget: 32, enginePin: PIN });
    expect(opts.reportPath).toBe('/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r4-selection.md');
    expect(d.err).toMatch(/SELECT\s+224/);
    expect(deps.engine).toEqual({ commit: PIN, dirty: false });
    expect(deps.manifest.params).toMatchObject({ mode: 'value', phase: 'select', seedPrefix: 'r4sel' });
    expect(deps.manifest.command).toContain('--mode value');
  });

  it('[VEX-005] accept: r4acc, the validation report path, --report, --workers and --timeout-ms passed on', async () => {
    const c = configs({ chosen: { sims: 16, opponentTurns: 1 } });
    const d = io({ result: fileOf({ phase: 'accept', outcome: 'accepted', summary: 'accepted' }) });
    expect(await main(base('accept', c), d)).toBe(0);
    expect(d.spy.calls[0]!.opts).toMatchObject({ phase: 'accept', prefix: 'r4acc', reportPath: '/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r4-validation.md' });
    expect(d.spy.calls[0]!.opts.config.chosen).toEqual({ sims: 16, opponentTurns: 1 });
    const e = io();
    await main(base('select', configs(), ['--report', join(dir, 'r', 'x.md'), '--workers', '3', '--timeout-ms', '999999']), e);
    expect(e.spy.calls[0]!.opts).toMatchObject({ reportPath: join(dir, 'r', 'x.md'), workers: 3, taskTimeoutMs: 999999 });
  });

  it('[VEX-004] select outcomes: a choice prints it and exits 0; "no configuration chosen" and insufficient data print their message and exit 1', async () => {
    const c = configs();
    const chosen = io();
    expect(await main(base('select', c), chosen)).toBe(0);
    expect(chosen.out).toContain('chosen: sims 16, opponentTurns 1');
    expect(chosen.out).toContain('validation.json');
    const none = io({ result: fileOf({ outcome: 'none', summary: 'no configuration chosen', chosen: undefined }) });
    expect(await main(base('select', c), none)).toBe(1);
    expect(none.out).toContain('no configuration chosen');
    const open = io({ result: fileOf({ outcome: 'insufficient data', summary: 'insufficient data (rerun the same --out)', chosen: undefined }) });
    expect(await main(base('select', c), open)).toBe(1);
    expect(open.out).toContain('insufficient data (rerun the same --out)');
  });

  it('[VEX-005] accept outcomes: accepted exits 0; rejected and insufficient data exit 1 with "no accepted improvement" and the rerun message', async () => {
    const c = configs({ chosen: { sims: 16, opponentTurns: 1 } });
    const accepted = io({ result: fileOf({ phase: 'accept', outcome: 'accepted', summary: 'accepted' }) });
    expect(await main(base('accept', c), accepted)).toBe(0);
    expect(accepted.out).toContain('accepted');
    const rejected = io({ result: fileOf({ phase: 'accept', outcome: 'rejected', summary: 'no accepted improvement' }) });
    expect(await main(base('accept', c), rejected)).toBe(1);
    expect(rejected.out).toContain('no accepted improvement');
    const open = io({ result: fileOf({ phase: 'accept', outcome: 'insufficient data', summary: 'insufficient data (rerun the same --out)' }) });
    expect(await main(base('accept', c), open)).toBe(1);
    expect(open.out).toContain('insufficient data (rerun the same --out)');
  });

  it('[VEX-005] a refusal that only the run can see (a thrown error) is reported and is not an exit 0', async () => {
    const c = configs();
    const d = io();
    d.hooks!.runValueValidation = async () => {
      throw new Error('boom');
    };
    expect(await main(base('select', c), d)).toBe(1);
    expect(d.err).toContain('boom');
  });
});

describe('arena validate --mode value: a refusal raised inside the run is exit 2 too', () => {
  it('[VEX-001] a candidate whose spec resolves like A0, or like the default heuristic2, exits 2 before any pool (the real run function with a stub pool)', async () => {
    const c = configs();
    for (const [name, fp, pattern] of [
      ['like A0', (s: string) => (s.startsWith('mcts2+') ? 'mcts2@1#same' : s), /A0/],
      ['like the default', (s: string) => (s === 'heuristic2' ? 'heuristic2@2.1#default' : s === 'mcts2+eyJzaW1zIjozMn0' ? 'mcts2@1#a0' : s.startsWith('mcts2+') ? 'heuristic2@2.1#default' : s), /default/],
    ] as const) {
      const pool = stubPool(() => ({ winner: 'attacker' }));
      const d = io();
      d.hooks!.runValueValidation = (opts, deps) => runValueValidation(opts, { ...deps, runTasks: pool, fingerprint: fp });
      expect(await main(base('select', c), d), name).toBe(2);
      expect(d.err, name).toMatch(pattern);
      expect(pool.log.calls, name).toHaveLength(0);
      expect(existsSync(OUT()), name).toBe(false);
    }
  });
});

describe('usage', () => {
  it('[VEX-001] the help text describes --mode value: the phases, the prefixes, the configs, the pin, the watchdog, the resume, the report paths and the exit codes', () => {
    expect(USAGE).toContain('--mode value');
    expect(USAGE).toContain('--phase select|accept');
    expect(USAGE).toContain('r4sel');
    expect(USAGE).toContain('r4acc');
    expect(USAGE).toContain('--r3-config');
    expect(USAGE).toContain('experiments/r4-value.json');
    expect(USAGE).toContain('M1-r4-selection.md');
    expect(USAGE).toContain('M1-r4-validation.md');
    expect(USAGE).toContain('--plan-only');
    expect(USAGE).toContain('--force');
    expect(USAGE).toMatch(/300000 or less is refused/);
    expect(USAGE).toMatch(/engine pin/);
    expect(USAGE).toContain('no configuration chosen');
    expect(USAGE).toContain('insufficient data (rerun the same --out)');
    expect(USAGE).toMatch(/no accepted improvement/);
  });
});
