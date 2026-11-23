import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, USAGE, type CliIo } from '../src/cli';
import { fixesFileOf, reportOf } from './fixtures/fixes-file';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fix-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function io(): CliIo & { out: string; err: string } {
  const o = {
    out: '',
    err: '',
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
  };
  return o;
}

const base = (extra: string[] = []): string[] => ['validate', '--mode', 'fixes', '--out', join(dir, 'out'), ...extra];

describe('arena validate --mode fixes --plan', () => {
  it('[FIX-008] prints the games per arm, the totals, the flag-by-flag fallback and the timing probe, plays nothing, and needs no campaign files', async () => {
    const c = io();
    expect(await main(base(['--plan']), c)).toBe(0);
    for (const id of ['F1', 'F2', 'F3', 'F4', 'F5']) expect(c.out).toContain(id);
    expect(c.out).toMatch(/F1\s+1000\s/);
    expect(c.out).toMatch(/F2\s+1000\s/);
    expect(c.out).toMatch(/F3a\s+500\s/);
    expect(c.out).toMatch(/F4b\s+500\s/);
    expect(c.out).toContain('total: 7500 games');
    expect(c.out).toContain('fixv-0');
    expect(c.out).toMatch(/flag by flag.*27500/s);
    expect(c.out).toMatch(/20-game probe/);
    expect(c.out).toMatch(/estimated core-seconds/);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('[FIX-008] --workers changes the hours of the estimate only', async () => {
    const a = io();
    const b = io();
    await main(base(['--plan', '--workers', '2']), a);
    await main(base(['--plan', '--workers', '10']), b);
    expect(a.out).toContain('total: 7500 games');
    expect(a.out).not.toBe(b.out);
  });
});

describe('arena validate --mode fixes: bad invocations (exit 2)', () => {
  it('[FIX-008] a seed prefix of another phase is refused, also with --plan; fixv and fixv2 are accepted', async () => {
    for (const prefix of ['val', 'valb', 'arena', 'tune-g1', 'cal', 'gate', 'sval', 'scal', 'd1', 'other']) {
      const c = io();
      expect(await main(base(['--plan', '--seed-prefix', prefix]), c), prefix).toBe(2);
      expect(c.err, prefix).toMatch(/prefix/);
    }
    expect(await main(base(['--plan', '--seed-prefix', 'fixv']), io())).toBe(0);
    const c = io();
    expect(await main(base(['--plan', '--seed-prefix', 'fixv2']), c)).toBe(0);
    expect(c.out).toContain('fixv2-0');
  });

  it('[FIX-008] --out is required, an unknown --mode is refused, and the options of the Stage A validation are refused', async () => {
    const c = io();
    expect(await main(['validate', '--mode', 'fixes', '--plan'], c)).toBe(2);
    expect(c.err).toMatch(/--out/);
    expect(await main(['validate', '--mode', 'nope', '--out', join(dir, 'o')], io())).toBe(2);
    for (const extra of [['--candidates', 'x'], ['--space', 'x'], ['--canaries', 'lma-2'], ['--top', '2'], ['--canary-from', 'x'], ['--campaign-run', 'x']]) {
      const d = io();
      expect(await main(base(['--plan', ...extra]), d), extra[0]).toBe(2);
      expect(d.err, extra[0]).toContain(extra[0]!);
    }
  });

  it('[FIX-008] --engine-pin belongs to --mode fixes: the Stage A validation refuses it', async () => {
    const c = io();
    expect(await main(['validate', '--candidates', 'x', '--space', 'y', '--out', join(dir, 'o'), '--engine-pin', 'abc'], c)).toBe(2);
    expect(c.err).toMatch(/--engine-pin/);
  });

  it('[FIX-008] a count that is not a positive integer is refused', async () => {
    expect(await main(base(['--plan', '--workers', '0']), io())).toBe(2);
    expect(await main(base(['--resamples', 'x']), io())).toBe(2);
  });
});

describe('arena validate --mode fixes: the run is refused before any game (exit 1)', () => {
  it('[FIX-008] an engine that is not the --engine-pin (and a dirty one) is refused, and nothing is written', async () => {
    const c = io();
    const code = await main(base(['--engine-pin', 'deadbeefdeadbeef']), c);
    expect(code).toBe(1);
    expect(c.err).toMatch(/pinned|dirty|commit/);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  }, 60_000);
});

describe('arena validate --mode fixes --report-only', () => {
  const write = (data: unknown): void => {
    mkdirSync(join(dir, 'out'), { recursive: true });
    writeFileSync(join(dir, 'out', 'validation.json'), JSON.stringify(data));
  };

  it('[FIX-008] writes the markdown report from validation.json (default <out>/M1-h2-fixes-validation.md, or --report)', async () => {
    write(fixesFileOf([reportOf('full')]));
    const c = io();
    expect(await main(base(['--report-only']), c)).toBe(0);
    const md = readFileSync(join(dir, 'out', 'M1-h2-fixes-validation.md'), 'utf8');
    expect(md).toContain('FIX-008');
    expect(md).toContain('heuristic2-f1');
    const target = join(dir, 'elsewhere', 'r.md');
    expect(await main(base(['--report-only', '--report', target]), io())).toBe(0);
    expect(existsSync(target)).toBe(true);
  });

  it('[FIX-008] without a validation.json, or with one of another mode, it is a usage error', async () => {
    const c = io();
    expect(await main(base(['--report-only']), c)).toBe(2);
    expect(c.err).toMatch(/validation\.json/);
    write({ version: 1, candidates: [] });
    const d = io();
    expect(await main(base(['--report-only']), d)).toBe(2);
    expect(d.err).toMatch(/fixes/);
  });
});

describe('usage', () => {
  it('[FIX-008] the help text describes --mode fixes: the checks, the prefix, the fallback and the pin', () => {
    expect(USAGE).toContain('--mode fixes');
    expect(USAGE).toContain('FIX-008');
    expect(USAGE).toContain('fixv');
    expect(USAGE).toMatch(/flag by flag/);
    expect(USAGE).toContain('--engine-pin');
    expect(USAGE).toContain('M1-h2-fixes-validation.md');
    expect(USAGE).toContain('insufficient data (rerun the same --out)');
    expect(USAGE).toMatch(/whatever the checks say/);
  });
});
