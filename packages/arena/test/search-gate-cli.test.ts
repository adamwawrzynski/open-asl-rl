import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import type { GateRow } from '../src/search/gate';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'search-gate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** 60 games over ten scenarios; winners carry the higher value, so the pooled AUC is 1. */
function rows(): GateRow[] {
  const out: GateRow[] = [];
  for (let i = 0; i < 30; i++) {
    const scenario = `s${i % 10}`;
    for (const turn of [2, 4] as const) {
      out.push({ scenario, game: `w${i}`, attackerWon: true, turn, value: 0.5 });
      out.push({ scenario, game: `l${i}`, attackerWon: false, turn, value: -0.5 });
    }
  }
  return out;
}

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['search-gate', ...args], {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { code, out, err };
}

describe('[EVL-003] arena search-gate', () => {
  it('prints the markdown verdict and writes gate.json and gate.md into --out', async () => {
    const rowsFile = join(dir, 'rows.json');
    writeFileSync(rowsFile, JSON.stringify(rows()));
    const outDir = join(dir, 'out');
    const { code, out } = await run(['--rows', rowsFile, '--out', outDir]);
    expect(code).toBe(0);
    expect(out).toContain('PASS');
    const json = JSON.parse(readFileSync(join(outDir, 'gate.json'), 'utf8')) as { pass: boolean; pooledAuc: number };
    expect(json.pass).toBe(true);
    expect(json.pooledAuc).toBe(1);
    expect(readFileSync(join(outDir, 'gate.md'), 'utf8')).toContain('PASS');
  });

  it('exits 0 on a failed gate (the verdict is in the output) and writes nothing without --out', async () => {
    const rowsFile = join(dir, 'rows.json');
    writeFileSync(rowsFile, JSON.stringify(rows().map((r) => ({ ...r, value: 0 }))));
    const { code, out } = await run(['--rows', rowsFile]);
    expect(code).toBe(0);
    expect(out).toContain('FAIL');
    expect(out).toContain('evaluation not predictive');
    expect(existsSync(join(dir, 'gate.json'))).toBe(false);
  });

  it('lists search-gate after the whole tune-calibrate entry in the usage text', async () => {
    let out = '';
    expect(await main(['--help'], { stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: () => true } })).toBe(0);
    const gateAt = out.indexOf('arena search-gate');
    expect(gateAt).toBeGreaterThan(out.indexOf('--reaggregate recomputes'));
    expect(gateAt).toBeGreaterThan(out.indexOf('current code, rewrites it and prints the table.'));
  });

  it('refuses a missing --rows, a missing file and malformed rows with exit code 2', async () => {
    expect((await run([])).code).toBe(2);
    const missing = await run(['--rows', join(dir, 'nope.json')]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('does not exist');
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify([{ scenario: 's' }]));
    const result = await run(['--rows', bad]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('row 0');
  });
});
