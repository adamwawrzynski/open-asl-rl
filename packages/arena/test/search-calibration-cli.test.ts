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

  it('writes the committed config only for the full spec run: any other budgets (also 4,8,16,32 without 128), scenarios, seeds, --max-steps or --measure-sims needs --config-out, and the message names the option', async () => {
    const out = join(dir, 'out');
    const cases: [string[], string][] = [
      [['--budgets', '4,8'], '--budgets'],
      [['--budgets', '4,8,16,32'], '--budgets'],
      [['--budgets', '4,8,16,32,128,256'], '--budgets'],
      [['--scenarios', 'sk-s7'], '--scenarios'],
      [['--seeds', '2'], '--seeds'],
      [['--seeds', '6'], '--seeds'],
      [['--max-steps', '1000'], '--max-steps'],
      [['--measure-sims', '16'], '--measure-sims'],
    ];
    for (const [extra, option] of cases) {
      const { code, err } = await run(['--out', out, ...extra]);
      expect(code, extra.join(' ')).toBe(2);
      expect(err).toContain('--config-out');
      expect(err).toContain(option);
    }
    expect(existsSync(out)).toBe(false);
  });

  it('refuses a --timeout-ms of 300 seconds or less, with or without --config-out (a watchdog at or under the 300 s line censors slow games)', async () => {
    const out = join(dir, 'out');
    for (const extra of [[], ['--config-out', join(dir, 'c.json')]]) {
      for (const ms of ['120000', '300000']) {
        const { code, err } = await run(['--out', out, '--timeout-ms', ms, ...extra]);
        expect(code, ms).toBe(2);
        expect(err).toContain('--timeout-ms');
        expect(err).toContain('300');
      }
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
