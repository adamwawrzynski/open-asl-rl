import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, USAGE, type CliIo } from '../src/cli';
import type { SearchValidateDeps, SearchValidateOptions } from '../src/validate/search-run';
import { searchFileOf } from './fixtures/search-file';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sv-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '078a6ff674d93cf7109f9d547703fc45845ba19d';
const GOOD = { primaryBudget: 32, grid: [8, 32, 128], p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 }, maxP90CoreSeconds: 300, enginePin: PIN, seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false };

function config(data: unknown = GOOD): string {
  const p = join(dir, 'r3-search.json');
  writeFileSync(p, JSON.stringify(data));
  return p;
}

interface Spy {
  calls: { opts: SearchValidateOptions; deps: SearchValidateDeps }[];
}

/** An io whose hooks stand in for the pool run and the engine: the CLI cannot start a pool. */
function io(over: { engine?: { commit: string | null; dirty: boolean }; result?: ReturnType<typeof searchFileOf> } = {}): CliIo & { out: string; err: string; spy: Spy } {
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
      runSearchValidation: async (opts: SearchValidateOptions, deps: SearchValidateDeps) => {
        spy.calls.push({ opts, deps });
        return over.result ?? searchFileOf();
      },
    },
  };
  return o;
}

const base = (extra: string[] = []): string[] => ['validate', '--mode', 'search', '--out', join(dir, 'out'), '--config', config(), ...extra];

describe('arena validate --mode search --plan-only', () => {
  it('[SEA-004] prints the games per arm, the totals, the comparison note and the estimate from the calibration p90, plays nothing and starts no run', async () => {
    const c = io();
    expect(await main(base(['--plan-only']), c)).toBe(0);
    for (const id of ['SV1', 'SV2', 'SV3', 'SV4', 'SV5']) expect(c.out).toContain(id);
    expect(c.out).toMatch(/SV1\s+616\s/);
    expect(c.out).toMatch(/SV2\s+392\s/);
    expect(c.out).toMatch(/SV4\s+392\s/);
    expect(c.out).toContain('sval-0');
    expect(c.out).toMatch(/primary: \d+ games/);
    expect(c.out).toMatch(/exploratory: 588 games/);
    expect(c.out).toMatch(/estimated core-seconds[^\n]*\d+/);
    expect(c.out).toMatch(/heuristic2-t1[^\n]*not possible/);
    expect(c.out).toContain('primary budget 32');
    expect(c.spy.calls).toHaveLength(0);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('[SEA-004] --workers changes the hours of the estimate only', async () => {
    const a = io();
    const b = io();
    await main(base(['--plan-only', '--workers', '2']), a);
    await main(base(['--plan-only', '--workers', '10']), b);
    expect(a.out).toMatch(/primary: \d+ games/);
    expect(a.out).not.toBe(b.out);
  });

  it('[SEA-004] needs no engine: a plan is printed whatever the engine is', async () => {
    const c = io({ engine: { commit: 'deadbeef', dirty: true } });
    expect(await main(base(['--plan-only']), c)).toBe(0);
  });
});

describe('arena validate --mode search: bad invocations (exit 2, before any run)', () => {
  const refused = async (argv: string[], pattern: RegExp, c = io()): Promise<void> => {
    expect(await main(argv, c), argv.join(' ')).toBe(2);
    expect(c.err, argv.join(' ')).toMatch(pattern);
    expect(c.spy.calls, argv.join(' ')).toHaveLength(0);
    expect(existsSync(join(dir, 'out')), argv.join(' ')).toBe(false);
  };

  it('[SEA-004] a missing, partial or "not affordable" config, and a primary budget outside 4, 8, 16, 32, are refused with a clear message', async () => {
    await refused(['validate', '--mode', 'search', '--out', join(dir, 'out'), '--config', join(dir, 'nope.json')], /search-calibrate/);
    await refused(base().map((a, i, all) => (all[i - 1] === '--config' ? config({ ...GOOD, partial: true }) : a)), /partial/);
    await refused(base().map((a, i, all) => (all[i - 1] === '--config' ? config({ ...GOOD, primaryBudget: 'search not affordable' }) : a)), /search not affordable/);
    await refused(base().map((a, i, all) => (all[i - 1] === '--config' ? config({ ...GOOD, primaryBudget: 64, grid: [8, 64, 128] }) : a)), /4, 8, 16, 32/);
    await refused(base().map((a, i, all) => (all[i - 1] === '--config' ? config({ ...GOOD, primaryBudget: null, grid: null, partial: true }) : a)), /partial|primary budget/);
  });

  it('[SEA-004] also with --plan-only: the plan needs the primary budget', async () => {
    await refused(['validate', '--mode', 'search', '--plan-only', '--out', join(dir, 'out'), '--config', join(dir, 'nope.json')], /search-calibrate/);
  });

  it('[SEA-004] a seed prefix of another phase is refused (val, valb, fixv, scal, gate, cal, arena, tune-g1, d1, other), also with --plan-only; sval and sval2 are accepted', async () => {
    for (const prefix of ['val', 'valb', 'fixv', 'scal', 'gate', 'cal', 'arena', 'tune-g1', 'd1', 'other']) {
      await refused(base(['--plan-only', '--seed-prefix', prefix]), /prefix/);
    }
    expect(await main(base(['--plan-only', '--seed-prefix', 'sval']), io())).toBe(0);
    const c = io();
    expect(await main(base(['--plan-only', '--seed-prefix', 'sval2']), c)).toBe(0);
    expect(c.out).toContain('sval2-0');
  });

  it('[SEA-004] a watchdog of 300000 ms or less is refused (a slow game is never censored); above it is accepted', async () => {
    await refused(base(['--timeout-ms', '300000']), /300000/);
    await refused(base(['--timeout-ms', '120000']), /300000/);
    const c = io();
    expect(await main(base(['--timeout-ms', '300001']), c)).toBe(0);
    expect(c.spy.calls[0]!.opts.taskTimeoutMs).toBe(300001);
  });

  it('[SEA-004] an engine that is not the calibration\'s pin, a dirty engine and one without a commit are refused, with no override option', async () => {
    await refused(base(), /pin/, io({ engine: { commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', dirty: false } }));
    await refused(base(), /dirty/, io({ engine: { commit: PIN, dirty: true } }));
    await refused(base(), /commit/, io({ engine: { commit: null, dirty: false } }));
    await refused(base(['--engine-pin', PIN]), /--engine-pin/);
  });

  it('[SEA-004] --out is required, an unknown --mode is refused and the options of the other validations are refused', async () => {
    const c = io();
    expect(await main(['validate', '--mode', 'search', '--plan-only', '--config', config()], c)).toBe(2);
    expect(c.err).toMatch(/--out/);
    expect(await main(['validate', '--mode', 'nope', '--out', join(dir, 'o')], io())).toBe(2);
    for (const extra of [['--candidates', 'x'], ['--space', 'x'], ['--canaries', 'lma-2'], ['--top', '2'], ['--canary-from', 'x'], ['--campaign-run', 'x'], ['--plan']]) {
      const d = io();
      expect(await main(base([...extra]), d), extra[0]).toBe(2);
      expect(d.err, extra[0]).toContain(extra[0]!);
      expect(d.spy.calls).toHaveLength(0);
    }
  });

  it('[SEA-004] the options of this mode are refused by the other modes', async () => {
    for (const extra of [['--config', 'x'], ['--plan-only'], ['--exploratory-only']]) {
      for (const mode of ['fixes', 'attacker']) {
        const c = io();
        expect(await main(['validate', '--mode', mode, '--out', join(dir, 'o'), ...extra], c), `${mode} ${extra[0]}`).toBe(2);
        expect(c.err, `${mode} ${extra[0]}`).toContain(extra[0]!);
      }
    }
  });

  it('[SEA-004] sval stays refused by the other modes', async () => {
    const c = io();
    expect(await main(['validate', '--mode', 'fixes', '--plan', '--out', join(dir, 'o'), '--seed-prefix', 'sval'], c)).toBe(2);
    expect(c.err).toMatch(/prefix/);
  });

  it('[SEA-004] a count that is not a positive integer is refused', async () => {
    await refused(base(['--workers', '0']), /--workers/);
    await refused(base(['--resamples', 'x']), /--resamples/);
  });
});

describe('arena validate --mode search: the run is handed over with the options', () => {
  it('[SEA-004] passes the config, the defaults (sval, 3000 steps, a 30-minute watchdog, 5 workers) and the controller\'s report path, and prints the plan first', async () => {
    const c = io();
    expect(await main(base(), c)).toBe(0);
    expect(c.spy.calls).toHaveLength(1);
    const { opts } = c.spy.calls[0]!;
    expect(opts).toMatchObject({ prefix: 'sval', maxSteps: 3000, taskTimeoutMs: 1_800_000, workers: 5, record: 'actions', exploratoryOnly: false });
    expect(opts.config).toMatchObject({ primaryBudget: 32, grid: [8, 32, 128], enginePin: PIN });
    expect(opts.outDir).toBe(join(dir, 'out'));
    expect(opts.reportPath).toBe('/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r3-validation.md');
    expect(c.err).toMatch(/SV1\s+616/);
    expect(c.spy.calls[0]!.deps.engine).toEqual({ commit: PIN, dirty: false });
    expect(c.spy.calls[0]!.deps.manifest.params).toMatchObject({ mode: 'search', seedPrefix: 'sval', primaryBudget: 32 });
  });

  it('[SEA-004] --report, --workers, --max-steps, --timeout-ms, --resamples and --record are passed on', async () => {
    const c = io();
    await main(base(['--report', join(dir, 'r', 'x.md'), '--workers', '3', '--max-steps', '2000', '--timeout-ms', '999999', '--resamples', '77', '--record', 'trajectory']), c);
    expect(c.spy.calls[0]!.opts).toMatchObject({ reportPath: join(dir, 'r', 'x.md'), workers: 3, maxSteps: 2000, taskTimeoutMs: 999999, resamples: 77, record: 'trajectory' });
  });

  it('[SEA-004] --exploratory-only is passed on, and its report does not default to the primary report\'s path', async () => {
    const c = io();
    await main(base(['--exploratory-only']), c);
    expect(c.spy.calls[0]!.opts.exploratoryOnly).toBe(true);
    expect(c.spy.calls[0]!.opts.reportPath).toBe(join(dir, 'out', 'exploratory-curve.md'));
  });

  it('[SEA-004] an accepted result and a "no accepted improvement" are exit code 0, with the summary and the files written; insufficient data is exit code 1', async () => {
    const accepted = io();
    expect(await main(base(), accepted)).toBe(0);
    expect(accepted.out).toMatch(/accepted: mcts2 at 32 simulations/);
    expect(accepted.out).toMatch(/SV1 pass, SV2 pass, SV3 pass, SV4 pass, SV5 pass/);
    expect(accepted.out).toContain('validation.json');
    const rejected = io({ result: searchFileOf({ table: { SV1: { diff: 0.01, lo: -0.02 } } }) });
    expect(await main(base(), rejected)).toBe(0);
    expect(rejected.out).toContain('no accepted improvement');
    const open = io({ result: searchFileOf({ evidence: (await import('./fixtures/search-file')).evidenceOf({ candidateFailed: 1 }) }) });
    expect(await main(base(), open)).toBe(1);
    expect(open.out).toContain('insufficient data (rerun the same --out)');
  });
});

describe('arena validate --mode search --report-only', () => {
  const write = (name: string, data: unknown): void => {
    mkdirSync(join(dir, 'out'), { recursive: true });
    writeFileSync(join(dir, 'out', name), JSON.stringify(data));
  };

  it('[SEA-004] writes the markdown report from validation.json (--report), without a config and without a run', async () => {
    write('validation.json', searchFileOf());
    const target = join(dir, 'elsewhere', 'r.md');
    const c = io();
    expect(await main(['validate', '--mode', 'search', '--report-only', '--out', join(dir, 'out'), '--report', target], c)).toBe(0);
    expect(readFileSync(target, 'utf8')).toContain('SEA-004');
    expect(c.spy.calls).toHaveLength(0);
  });

  it('[SEA-004] without a validation.json, or with one of another mode, it is a usage error', async () => {
    const c = io();
    expect(await main(['validate', '--mode', 'search', '--report-only', '--out', join(dir, 'out')], c)).toBe(2);
    expect(c.err).toMatch(/validation\.json/);
    write('validation.json', { version: 1, mode: 'fixes', candidates: [] });
    const d = io();
    expect(await main(['validate', '--mode', 'search', '--report-only', '--out', join(dir, 'out')], d)).toBe(2);
    expect(d.err).toMatch(/search/);
  });
});

describe('usage', () => {
  it('[SEA-004] the help text describes --mode search: the checks, the prefix, the config, the pin, the watchdog, the resume and the report path', () => {
    expect(USAGE).toContain('--mode search');
    expect(USAGE).toContain('SEA-004');
    expect(USAGE).toContain('sval');
    expect(USAGE).toContain('--config');
    expect(USAGE).toContain('--plan-only');
    expect(USAGE).toContain('--exploratory-only');
    expect(USAGE).toContain('--timeout-ms');
    expect(USAGE).toMatch(/300000 or less is refused/);
    expect(USAGE).toContain('experiments/r3-search.json');
    expect(USAGE).toContain('M1-r3-validation.md');
    expect(USAGE).toMatch(/engine pin/);
    expect(USAGE).toContain('insufficient data (rerun the same --out)');
    expect(USAGE).toMatch(/no accepted improvement/);
  });
});
