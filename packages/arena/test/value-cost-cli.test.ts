import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main } from '../src/cli';
import { CALIBRATION_SCENARIOS } from '../src/search/calibration';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'value-cost-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sample = (f: number) => ({
  evaluate: [1, 2, 3, 4, 5].map((x) => x * f),
  learned: [10, 20, 30, 40, 50].map((x) => x * f),
  features: [1, 1, 1, 1, 1].map((x) => x * f),
  rollout: [100].map((x) => x * f),
});
function samplesDoc(): Record<string, unknown> {
  return {
    schema: 1,
    enginePin: 'f'.repeat(40),
    modelHash: 'm'.repeat(64),
    loadavgBefore: [1.5, 1.25, 1],
    loadavgAfter: [2.5, 2, 1.5],
    config: { perScenario: 40, calls: 5, warmup: 5 },
    source: { dir: '/data/r4trn', files: ['games-0001.jsonl.gz'], games: 3, seedPrefixes: ['r4trn'] },
    positions: Object.fromEntries(CALIBRATION_SCENARIOS.map((s) => [s, 1])),
    samples: Object.fromEntries(CALIBRATION_SCENARIOS.map((s, i) => [s, sample(i + 1)])),
  };
}
const write = (name: string, content: unknown): string => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(['value-cost-report', ...args], {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { code, out, err };
}
const report = (): string => join(dir, 'cost.md');

describe('[VEX-003] arena value-cost-report: usage', () => {
  it('[VEX-003] is documented in the usage text', () => {
    expect(USAGE).toContain('arena value-cost-report --samples <json> --report <md> [--out <json>] [--force]');
  });
});

describe('[VEX-003] arena value-cost-report: a good samples file', () => {
  it('[VEX-003] exits 0, writes the report and the summary, in-process, with the command line in the report', async () => {
    const samples = write('samples.json', samplesDoc());
    const out = join(dir, 'cost.json');
    const r = await run(['--samples', samples, '--report', report(), '--out', out]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const md = readFileSync(report(), 'utf8');
    expect(md).toContain('Both values are called on the same set of positions');
    expect(md).toMatch(/load average before.*1\.50, 1\.25, 1\.00/);
    expect(md).toContain(`arena value-cost-report --samples ${samples} --report ${report()} --out ${out}`);
    const j = JSON.parse(readFileSync(out, 'utf8'));
    expect(Object.keys(j)).toEqual(['schema', 'modelHash', 'enginePin', 'loadavgBefore', 'loadavgAfter', 'config', 'source', 'perScenario', 'pooled']);
    expect(j.schema).toBe(1);
    expect(j.perScenario['sk-s7'].evaluate).toEqual({ median: 3, p90: 5 });
    expect(j.perScenario['sk-s7'].ratioLearnedOverEvaluate).toBe(10);
    expect(j.pooled.positions).toBe(5);
    expect(r.out).toContain(report());
  });

  it('[VEX-003] --out is optional: only the report is written', async () => {
    const r = await run(['--samples', write('samples.json', samplesDoc()), '--report', report()]);
    expect(r.code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(['cost.md', 'samples.json']);
  });

  it('[VEX-003] the report is created in a directory that does not exist yet', async () => {
    const nested = join(dir, 'a', 'b', 'cost.md');
    const r = await run(['--samples', write('samples.json', samplesDoc()), '--report', nested]);
    expect(r.code).toBe(0);
    expect(existsSync(nested)).toBe(true);
  });
});

describe('[VEX-003] arena value-cost-report: refusals exit 2 before anything is written', () => {
  it('requires --samples and --report, and refuses an unknown option', async () => {
    const samples = write('samples.json', samplesDoc());
    expect(await run(['--report', report()])).toMatchObject({ code: 2 });
    const noReport = await run(['--samples', samples]);
    expect(noReport.code).toBe(2);
    expect(noReport.err).toContain('--report is required');
    expect((await run(['--samples', samples, '--report', report(), '--nope', 'x'])).code).toBe(2);
    expect(existsSync(report())).toBe(false);
  });

  it('refuses a missing, unparsable or invalid samples file, naming it', async () => {
    const broken = write('broken.json', '{nope');
    const doc = samplesDoc();
    (doc['samples'] as any)['lma-8'].rollout = [];
    const empty = write('empty.json', doc);
    for (const samples of [join(dir, 'nope.json'), broken, empty, write('w.json', { schema: 2 })]) {
      const r = await run(['--samples', samples, '--report', report(), '--out', join(dir, 'cost.json')]);
      expect(r.code, samples).toBe(2);
      expect(r.err).toContain(samples.split('/').pop()!);
    }
    expect(existsSync(report())).toBe(false);
    expect(existsSync(join(dir, 'cost.json'))).toBe(false);
  });

  it('refuses an existing --report without --force, leaves it untouched, and overwrites it with --force', async () => {
    const samples = write('samples.json', samplesDoc());
    writeFileSync(report(), 'old');
    const r = await run(['--samples', samples, '--report', report(), '--out', join(dir, 'cost.json')]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--force');
    expect(readFileSync(report(), 'utf8')).toBe('old');
    expect(existsSync(join(dir, 'cost.json'))).toBe(false);
    const forced = await run(['--samples', samples, '--report', report(), '--force']);
    expect(forced.code).toBe(0);
    expect(readFileSync(report(), 'utf8')).toContain('Learned value: cost of the value');
  });

  it('refuses an existing --out without --force, before writing the report', async () => {
    const out = write('cost.json', 'old');
    const r = await run(['--samples', write('samples.json', samplesDoc()), '--report', report(), '--out', out]);
    expect(r.code).toBe(2);
    expect(existsSync(report())).toBe(false);
    expect(readFileSync(out, 'utf8')).toBe('old');
  });
});
