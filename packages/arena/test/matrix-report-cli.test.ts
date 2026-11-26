import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import { RecordWriter, type GameRecord } from '../src/record';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import { bot, gameRecord, type Outcome } from './fixtures/matrix-records';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'matrix-cli-'));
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

const PASS = bot('pass');
const H2 = bot('heuristic2', 'f11ce67d0000');
const GEN10 = bot('heuristic2', 'af08e8e90000');
const H2_NEW = bot('heuristic2', 'a234c8190000'); // the same bot under the hash of the 47-key vector

/** A run directory with one record per (attacker, defender, scenario, outcome, seed). */
function runDir(name: string, games: [typeof PASS, typeof PASS, string, Outcome, string, Record<string, unknown>?][]): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  const w = new RecordWriter(join(d, 'games-0001.jsonl.gz'));
  for (const [a, def, scenario, outcome, seed, extra] of games) {
    const rec: GameRecord = { ...gameRecord(a, def, scenario, outcome, { seed }), ...extra };
    w.append(rec);
  }
  w.close();
  return d;
}

const common = (): string[] => ['--label', 'pass=Pass,f11ce67d=H2 2.1,af08e8e9=H2 gen 10'];

describe('arena matrix-report', () => {
  it('[FIX-010] writes the markdown report of the played, carried-over and previous records, with the labels, the marks and the comparison', async () => {
    const played = runDir('new', [
      [GEN10, PASS, 'sk-s7', 'win', 'a'],
      [GEN10, PASS, 'sk-s8', 'loss', 'b'],
      [H2, GEN10, 'sk-s7', 'win', 'c'],
    ]);
    const carried = runDir('old', [
      [H2, PASS, 'sk-s7', 'win', 'd'],
      [H2, PASS, 'sk-s8', 'win', 'e'],
    ]);
    const baseline = runDir('prev', [
      [H2, PASS, 'sk-s7', 'win', 'f'],
      [H2, PASS, 'sk-s8', 'loss', 'g'],
    ]);
    const out = join(dir, 'reports', 'matrix.md');
    const c = io();
    const code = await main(['matrix-report', '--in', played, '--carried', carried, '--baseline', baseline, '--out', out, '--scenarios', 'sk-s7,sk-s8', '--games-per-scenario', '1', ...common()], c);
    expect(c.err).not.toMatch(/^error/m);
    expect(code).toBe(0);
    const md = readFileSync(out, 'utf8');
    expect(md).toContain('| attacker \\ defender | Pass | H2 2.1 | H2 gen 10 |');
    expect(md).toMatch(/\| \*\*H2 2\.1\*\* \| 100\.0% \(34\.2-100\.0\) n=2 † \|/); // carried over from `old`
    expect(md).toMatch(/\| \*\*H2 gen 10\*\* \| 50\.0% \(9\.5-90\.5\) n=2 \|/);
    expect(md).toContain('## Change against the previous matrix');
    expect(md).toMatch(/\| H2 2\.1 \| Pass \| 50\.0% \(9\.5-90\.5\) n=2 \| 100\.0% \(34\.2-100\.0\) n=2 \| \+50\.0 \| yes \|/);
    expect(md).toContain('| sk-s7 | ');
    expect(c.out).toContain(out);
    expect(c.out).toMatch(/5 games/);
  });

  it('[FIX-010] the label syntax ref|ref=name makes the old and the new hash one bot: one row, matched comparison, replay check printed, mismatch warned about on stderr', async () => {
    const played = runDir('new', [
      [H2_NEW, PASS, 'sk-s7', 'win', 'a'],
      [H2_NEW, PASS, 'sk-s8', 'loss', 'b'],
    ]);
    const old = runDir('old', [
      [H2, PASS, 'sk-s7', 'win', 'a'],
      [H2, PASS, 'sk-s8', 'win', 'b'],
    ]);
    const out = join(dir, 'alias.md');
    const c = io();
    const code = await main(['matrix-report', '--in', played, '--carried', old, '--baseline', old, '--out', out, '--scenarios', 'sk-s7,sk-s8', '--games-per-scenario', '1', '--label', 'pass=Pass,f11ce67d|a234c819=H2 2.1'], c);
    expect(code).toBe(0);
    const md = readFileSync(out, 'utf8');
    expect(md.split('\n').filter((l) => /^\| \*\*/.test(l))).toHaveLength(2);
    expect(md).toMatch(/\| H2 2\.1 \| Pass \| 100\.0% \(34\.2-100\.0\) n=2 \| 50\.0% \(9\.5-90\.5\) n=2 \| -50\.0 \| no \|/);
    expect(md).toMatch(/Games replayed: 2; identical: 1; different: 1\./);
    expect(c.err).toMatch(/warning: REPLAY MISMATCH: 1 of 2/);
  });

  it('[FIX-010] a carried-over bot that is neither played nor labelled is refused with exit code 1 and nothing is written', async () => {
    const played = runDir('new', [[H2_NEW, PASS, 'sk-s7', 'win', 'a']]);
    const old = runDir('old', [[H2, PASS, 'sk-s7', 'win', 'a']]);
    const out = join(dir, 'no.md');
    const c = io();
    expect(await main(['matrix-report', '--in', played, '--carried', old, '--out', out, '--scenarios', 'sk-s7', '--label', 'pass=Pass,a234c819=H2 2.1'], c)).toBe(1);
    expect(c.err).toMatch(/neither played nor labelled/);
    expect(existsSync(out)).toBe(false);
  });

  it('[FIX-010] two different labels of equal specificity for one bot are refused with exit code 1', async () => {
    const played = runDir('new', [[H2_NEW, PASS, 'sk-s7', 'win', 'a']]);
    const out = join(dir, 'tie.md');
    const c = io();
    expect(await main(['matrix-report', '--in', played, '--out', out, '--scenarios', 'sk-s7', '--label', 'pass=Pass,a234=A,a2=B'], c)).toBe(1);
    expect(c.err).toMatch(/ambiguous labels "A" and "B" for heuristic2@a234c8190000: a bot has one name/);
    expect(existsSync(out)).toBe(false);
  });

  it('[FIX-010] defaults to the 25 rated scenarios, ignores the others (lma-5) and takes the attacker side from the scenario', async () => {
    const played = runDir('new', [
      [H2, PASS, 'sk-s7', 'win', 'a'],
      [H2, PASS, 'lma-5', 'win', 'b'],
    ]);
    const out = join(dir, 'm.md');
    expect(await main(['matrix-report', '--in', played, '--out', out, ...common()], io())).toBe(0);
    const md = readFileSync(out, 'utf8');
    expect(RATED_SCENARIOS).toHaveLength(25);
    for (const s of RATED_SCENARIOS) expect(md).toContain(`| ${s} |`);
    expect(md).not.toContain('| lma-5 |');
    expect(md).toMatch(/1 records of other scenarios ignored/);
    expect(md).toMatch(/250 expected per cell/);
  });

  it('[FIX-010] the same input gives the same file', async () => {
    const played = runDir('new', [
      [H2, PASS, 'sk-s7', 'win', 'a'],
      [PASS, H2, 'sk-s8', 'loss', 'b'],
    ]);
    const a = join(dir, 'a.md');
    const b = join(dir, 'b.md');
    await main(['matrix-report', '--in', played, '--out', a, ...common()], io());
    await main(['matrix-report', '--in', played, '--out', b, ...common()], io());
    expect(readFileSync(a, 'utf8')).toBe(readFileSync(b, 'utf8'));
  });

  it('[FIX-010] refuses records of two LOS modes with exit code 1 and writes no report', async () => {
    const played = runDir('new', [
      [H2, PASS, 'sk-s7', 'win', 'a'],
      [H2, PASS, 'sk-s8', 'win', 'b', { los: 'pixel' }],
    ]);
    const out = join(dir, 'm.md');
    const c = io();
    expect(await main(['matrix-report', '--in', played, '--out', out, ...common()], c)).toBe(1);
    expect(c.err).toMatch(/mixed modes/);
    expect(existsSync(out)).toBe(false);
  });

  it('[FIX-010] a bad invocation is exit code 2: no --in, no --out, a malformed label, a non-numeric --games-per-scenario; a missing directory is exit code 1', async () => {
    const played = runDir('new', [[H2, PASS, 'sk-s7', 'win', 'a']]);
    const out = join(dir, 'm.md');
    expect(await main(['matrix-report', '--out', out], io())).toBe(2);
    expect(await main(['matrix-report', '--in', played], io())).toBe(2);
    expect(await main(['matrix-report', '--in', played, '--out', out, '--label', 'oops'], io())).toBe(2);
    expect(await main(['matrix-report', '--in', played, '--out', out, '--games-per-scenario', 'ten'], io())).toBe(2);
    expect(await main(['matrix-report', '--in', join(dir, 'nowhere'), '--out', out], io())).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it('[FIX-010] the usage names the command and its options', () => {
    expect(USAGE).toContain('arena matrix-report');
    for (const f of ['--in', '--carried', '--baseline', '--label', '--scenarios', '--games-per-scenario', '--attackers', 'ref[|ref]=name', 'Replay check', 'version']) expect(USAGE).toContain(f);
  });
});
