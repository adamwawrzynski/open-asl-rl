import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'search-calibrate-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['search-calibrate', ...args], {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { code, out, err };
}

describe('[SEA-003] arena search-calibrate, the command line', () => {
  it('is in the usage text with its options and the budget rule', () => {
    expect(USAGE).toContain('arena search-calibrate --out <dir>');
    for (const option of ['--workers', '--budgets', '--scenarios', '--seeds', '--max-steps', '--timeout-ms', '--measure-sims', '--report', '--config-out']) expect(USAGE).toContain(option);
    expect(USAGE).toContain('search not affordable');
    expect(USAGE).toContain('scal');
  });

  it('refuses a call without --out (exit 2, nothing written)', async () => {
    const { code, err } = await run([]);
    expect(code).toBe(2);
    expect(err).toContain('--out');
  });

  it('refuses a reduced run (not all of the budgets 4, 8, 16, 32, or other scenarios or seeds) that does not name --config-out, so it can never overwrite the committed experiments/r3-search.json', async () => {
    const out = join(dir, 'out');
    for (const extra of [['--budgets', '4,8'], ['--scenarios', 'sk-s7'], ['--seeds', '2']]) {
      const { code, err } = await run(['--out', out, ...extra]);
      expect(code).toBe(2);
      expect(err).toContain('--config-out');
    }
    expect(existsSync(out)).toBe(false);
  });

  it('refuses bad values before anything is played or written', async () => {
    const out = join(dir, 'out');
    const cfg = ['--config-out', join(dir, 'c.json')];
    for (const bad of [['--workers', '0'], ['--budgets', '4,x'], ['--budgets', '1'], ['--budgets', '4,4'], ['--scenarios', 'nope'], ['--seeds', '0'], ['--measure-sims', '1'], ['--timeout-ms', '-5']]) {
      const { code, err } = await run(['--out', out, ...cfg, ...bad]);
      expect(code, bad.join(' ')).toBe(2);
      expect(err.length).toBeGreaterThan(0);
    }
    expect(existsSync(out)).toBe(false);
  });
});
