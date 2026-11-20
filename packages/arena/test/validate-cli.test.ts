import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, USAGE, type CliIo } from '../src/cli';
import { RotatingWriter } from '../src/pool';
import { vectorHash } from '../src/tune/space';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import { DEFAULT_VALIDATE_RESAMPLES } from '../src/validate/run';
import { fakeRecord } from './fixtures';
import { entry } from './fixtures/validation-history';
import { fileOf, report } from './fixtures/validation-file';
import { evaluateCandidate } from '../src/validate/verdicts';
import { evidence } from './fixtures/validation-evidence';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'val-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SPACE = new URL('../../../experiments/tune/stageA.space.json', import.meta.url).pathname;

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

const HISTORY = [
  entry(0, 0, 0.48, {}, { probe: 'default' }),
  entry(1, 0, 0.55, { wKill: 2 }),
  entry(1, 1, 0.6, { wKill: 3 }),
  entry(2, 0, 0.58, { wKill: 2.5 }),
  entry(2, 1, 0.57, { wKill: 3.5 }),
];

function history(): string {
  const path = join(dir, 'camp', 'history.jsonl');
  mkdirSync(join(dir, 'camp'), { recursive: true });
  writeFileSync(path, HISTORY.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return path;
}

const base = (extra: string[] = []): string[] => ['validate', '--candidates', history(), '--space', SPACE, '--out', join(dir, 'out'), ...extra];
const SIXTEEN = RATED_SCENARIOS.slice(0, 16).join(',');

describe('arena validate --plan', () => {
  it('[TUN-007] prints the games per arm and bot and the estimated core-seconds, and plays nothing', async () => {
    const c = io();
    const code = await main(base(['--plan', '--top', '3', '--canaries', SIXTEEN]), c);
    expect(code).toBe(0);
    for (const id of ['V1', 'V2', 'V3', 'V4', 'V5', 'V6']) expect(c.out).toContain(id);
    expect(c.out).toContain('total: 9660 games'); // the default 2040 + 3 x 2540
    expect(c.out).toContain(String(Math.round((9660 * 472) / 320)));
    expect(c.out).toMatch(/estimated core-seconds/);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('[TUN-007] the top is the --top best of the history, ties and the default probe handled', async () => {
    const c = io();
    await main(base(['--plan', '--top', '2', '--canaries', SIXTEEN]), c);
    expect(c.out).toContain('total: 7120 games'); // the default + 2 candidates
    expect(c.err).toContain(vectorHash(HISTORY[2]!.params).slice(0, 12)); // objective 0.6 is rank 1
  });

  it('[TUN-007] without --canaries the pre-registered 16 survey canaries are used: V3 is 16 x 20 games', async () => {
    const c = io();
    expect(await main(base(['--plan']), c)).toBe(0);
    expect(c.out).toMatch(/V3\s+320\s/);
    expect(c.out).not.toMatch(/canary list was not given/);
  });

  it('[TUN-007] --canary-from is advisory: its list is printed and compared, the pre-registered list still decides', async () => {
    const runs = join(dir, 'vspass');
    mkdirSync(runs, { recursive: true });
    const w = new RotatingWriter(runs, 100);
    const specs = { am: { paramsHash: vectorHash({}) } };
    for (let i = 0; i < 10; i++) w.append(fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, winner: 'am', specs, seed: `arena-${i}` }));
    for (let i = 0; i < 10; i++) w.append(fakeRecord({ scenarioId: 'sk-s8', bots: { am: 'heuristic2', ge: 'pass' }, winner: i < 9 ? 'am' : 'ge', specs, seed: `arena-${i}` }));
    w.close();
    const c = io();
    expect(await main(base(['--plan', '--canary-from', runs]), c)).toBe(0);
    expect(c.err).toMatch(/advisory/);
    expect(c.err).toContain('sk-s7'); // only in the derived list
    expect(c.out).toMatch(/V3\s+320\s/); // still the 16 survey canaries
  });

  it('[TUN-007] --canaries overrides the pre-registered list', async () => {
    const c = io();
    expect(await main(base(['--plan', '--canaries', 'sk-s8,lma-2']), c)).toBe(0);
    expect(c.out).toMatch(/V3\s+40\s/);
  });
});

describe('arena validate: bad invocations (exit 2)', () => {
  const run = async (extra: string[], argv = base()): Promise<{ code: number; err: string }> => {
    const c = io();
    const code = await main([...argv, ...extra], c);
    return { code, err: c.err };
  };

  it('[TUN-007] --out and --candidates are required', async () => {
    expect((await main(['validate', '--candidates', 'x', '--space', SPACE], io()))).toBe(2);
    expect((await main(['validate', '--out', join(dir, 'o'), '--space', SPACE], io()))).toBe(2);
  });

  it('[TUN-007] a seed prefix of another phase is refused', async () => {
    const r = await run(['--canaries', SIXTEEN, '--seed-prefix', 'tune-g']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/reserved/);
  });

  it('[TUN-007] a canary that is not a rated scenario is refused', async () => {
    const r = await run(['--canaries', 'lma-5']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/lma-5/);
  });

  it('[TUN-007] a --canary-from directory without game files is a usage error, one without a canary only an advisory', async () => {
    expect((await run(['--plan', '--canary-from', join(dir, 'nothing')])).code).toBe(2);
    const runs = join(dir, 'vspass');
    mkdirSync(runs, { recursive: true });
    const w = new RotatingWriter(runs, 100);
    for (let i = 0; i < 5; i++) w.append(fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, winner: 'am', specs: { am: { paramsHash: vectorHash({}) } }, seed: `arena-${i}` }));
    w.close();
    expect((await run(['--plan', '--canary-from', runs])).code).toBe(0);
  });

  it('[TUN-007] a candidate the search space cannot produce is refused', async () => {
    const bad = join(dir, 'bad.jsonl');
    writeFileSync(bad, JSON.stringify(entry(1, 0, 0.6, { wPathExposure: 99 })) + '\n');
    const c = io();
    expect(await main(['validate', '--candidates', bad, '--space', SPACE, '--out', join(dir, 'o'), '--canaries', SIXTEEN, '--plan'], c)).toBe(2);
    expect(c.err).toMatch(/wPathExposure/);
  });

  it('[TUN-007] --top must be a positive integer', async () => {
    expect((await run(['--canaries', SIXTEEN, '--top', '0'])).code).toBe(2);
  });
});

describe('arena validate: the engine pin', () => {
  it('[TUN-008] is refused (exit 1) before any game when the engine differs from the campaign run.json, and writes nothing', async () => {
    const hist = history();
    writeFileSync(join(dir, 'camp', 'run.json'), JSON.stringify({ engineCommit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', engineGit: { commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' } }));
    const c = io();
    const code = await main(['validate', '--candidates', hist, '--space', SPACE, '--out', join(dir, 'out'), '--canaries', SIXTEEN], c);
    expect(code).toBe(1);
    expect(c.err).toMatch(/pin/);
    expect(existsSync(join(dir, 'out', 'validation.json'))).toBe(false);
    expect(existsSync(join(dir, 'out', 'games-0001.jsonl.gz'))).toBe(false);
  });

  it('[TUN-008] a campaign without a run.json cannot be checked: exit 2', async () => {
    const c = io();
    expect(await main(base(['--canaries', SIXTEEN]), c)).toBe(2);
    expect(c.err).toMatch(/run\.json/);
  });
});

describe('arena validate --report-only', () => {
  it('[TUN-007] writes the markdown report from validation.json', async () => {
    const out = join(dir, 'out');
    mkdirSync(out, { recursive: true });
    const v = evaluateCandidate(evidence(), { seed: 'a', resamples: 200 });
    writeFileSync(join(out, 'validation.json'), JSON.stringify(fileOf([report(1, 'aaaa1111bbbb2222', v)])));
    const target = join(dir, 'M1-r2b-validation.md');
    const c = io();
    expect(await main(['validate', '--report-only', '--out', out, '--report', target], c)).toBe(0);
    expect(readFileSync(target, 'utf8')).toContain('aaaa1111bbbb2222');
  });

  it('[TUN-007] without a validation.json it is a usage error', async () => {
    expect(await main(['validate', '--report-only', '--out', join(dir, 'none')], io())).toBe(2);
  });
});

describe('usage', () => {
  it('[TUN-007] the help text states the default of 10000 resamples', () => {
    expect(DEFAULT_VALIDATE_RESAMPLES).toBe(10000);
    expect(USAGE).toMatch(/--resamples 10000/);
  });

  it('[TUN-007] the help text describes arena validate and its --plan', () => {
    expect(USAGE).toContain('arena validate');
    expect(USAGE).toContain('--plan');
    expect(USAGE).toContain('--seed-prefix');
  });
});
