import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import { main, USAGE, type CliIo } from '../src/cli';
import { loadConfig } from '../src/tune/config';
import type { HistoryEntry } from '../src/tune/run';
import { vectorHash } from '../src/tune/space';
import { strongAttackerOf } from '../src/validate/plan';
import { RATED_SCENARIOS, loadDefenderCanaries } from '../src/validate/scenarios';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'val-def-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TUNE = new URL('../../../experiments/tune/', import.meta.url).pathname;
const SPACE = join(TUNE, 'stageB.space.json');
const CONFIG = join(TUNE, 'stageB.config.json');
const CANARIES_FILE = join(TUNE, 'stageB.canaries.json');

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

const entry = (generation: number, index: number, objective: number, over: Record<string, number>): HistoryEntry => {
  const params = { ...(DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>), ...over };
  return { generation, index, x: [], params, hash: vectorHash(params), objective, perOpponent: {}, perScenario: {}, failed: 0, diagnostics: { outcomeThrows: 0, dispatchErrors: 0 }, flagged: false };
};
const HISTORY = [entry(0, 0, 0.5, {}), entry(1, 0, 0.6, { pCounterattackRatio: 2 }), entry(1, 1, 0.55, { wPreserve: 2 })];

function history(): string {
  const path = join(dir, 'camp', 'history.jsonl');
  mkdirSync(join(dir, 'camp'), { recursive: true });
  writeFileSync(path, HISTORY.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return path;
}
const defender = (extra: string[] = []): string[] => ['validate', '--mode', 'defender', '--candidates', history(), '--space', SPACE, '--out', join(dir, 'out'), ...extra];

describe('Stage B inputs', () => {
  it('DEF-006: the stronger attacker is the second opponent of the Stage B config; a config without two attacker opponents is refused', () => {
    const config = loadConfig(readFileSync(CONFIG, 'utf8'));
    expect(strongAttackerOf(config)).toBe(config.opponents[1]!.spec);
    expect(strongAttackerOf(config)).toMatch(/^heuristic2\+/);
    expect(() => strongAttackerOf({ ...config, opponents: [config.opponents[0]!] })).toThrow(/second opponent/);
    expect(() => strongAttackerOf({ ...config, opponents: [config.opponents[0]!, { ...config.opponents[1]!, role: 'defender' }] })).toThrow(/attacker/);
  });

  it('DEF-005: the committed canary file lists rated scenarios, records its source and is read by the validation', () => {
    const json = JSON.parse(readFileSync(CANARIES_FILE, 'utf8')) as { canaries: string[]; source: { records: string; pair: string; rule: string } };
    expect(loadDefenderCanaries(json)).toEqual(['demo-gun-line', 'lma-10', 'lma-7', 'sk-s28', 'sk-s31', 'sk-s35']);
    for (const id of json.canaries) expect(RATED_SCENARIOS).toContain(id);
    expect(json.source.records).toMatch(/vspass-h2-21/);
    expect(json.source.pair).toMatch(/f11ce67d/);
    expect(json.source.rule).toMatch(/EVERY/);
    expect(() => loadDefenderCanaries({ canaries: ['lma-5'] })).toThrow(/lma-5/);
    expect(() => loadDefenderCanaries({ canaries: [] })).toThrow(/no canar/);
    expect(() => loadDefenderCanaries({})).toThrow(/canaries/);
  });
});

describe('arena validate --mode defender --plan', () => {
  it('DEF-006: Defender plan: prints W1 to W6 with game counts and the estimated core-seconds and plays nothing', async () => {
    const c = io();
    expect(await main(defender(['--plan']), c)).toBe(0);
    for (const id of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6']) expect(c.out).toContain(id);
    expect(c.out).not.toMatch(/\bV[1-6]\b/);
    expect(c.out).toMatch(/W1\s+1000\s/);
    expect(c.out).toMatch(/W2\s+500\s/);
    expect(c.out).toMatch(/W3\s+120\s/); // the 6 pre-registered canaries x 20 games
    expect(c.out).toMatch(/W4\s+200\s/);
    expect(c.out).toMatch(/W5\s+250\s/);
    expect(c.out).toMatch(/W6\s+500\s/);
    expect(c.out).toContain(`total: ${2040 + 2 * 2290} games`); // the base and the two candidates (the default probe of the history is left out)
    expect(c.out).toContain(String(Math.round(((2040 + 2 * 2290) * 472) / 320)));
    expect(c.out).toMatch(/estimated core-seconds/);
    expect(c.out).toContain('seed prefix valb');
    expect(c.out).toMatch(/stronger attacker.*heuristic2\+/);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('DEF-006: --canaries overrides the canary file; --seed-prefix and --top work as in Stage A', async () => {
    const c = io();
    expect(await main(defender(['--plan', '--canaries', 'sk-s8,lma-2', '--top', '1', '--seed-prefix', 'valc']), c)).toBe(0);
    expect(c.out).toMatch(/W3\s+40\s/);
    expect(c.out).toContain('seed prefix valc');
    expect(c.out).toContain(`total: ${2040 + 2290} games`);
  });

  it('DEF-006: Default mode unchanged: --mode attacker prints the same plan as no --mode', async () => {
    const SPACE_A = join(TUNE, 'stageA.space.json');
    const stageA = join(dir, 'campA', 'history.jsonl');
    mkdirSync(join(dir, 'campA'), { recursive: true });
    writeFileSync(stageA, JSON.stringify(entry(1, 0, 0.6, { wKill: 2 })) + '\n');
    const args = (mode: string[]): string[] => ['validate', ...mode, '--candidates', stageA, '--space', SPACE_A, '--out', join(dir, 'out'), '--plan', '--top', '1', '--canaries', 'sk-s8,lma-2'];
    const a = io();
    const b = io();
    const code = [await main(args([]), a), await main(args(['--mode', 'attacker']), b)];
    expect(code).toEqual([0, 0]);
    expect(a.out).toMatch(/V1/);
    expect(a.out).not.toMatch(/\bW1\b/);
    expect(b.out).toBe(a.out);
    expect(b.err).toBe(a.err);
  });
});

describe('arena validate --mode: bad invocations (exit 2)', () => {
  it('DEF-006: an unknown --mode is refused', async () => {
    const c = io();
    expect(await main(['validate', '--mode', 'both', '--candidates', history(), '--space', SPACE, '--out', join(dir, 'out'), '--plan'], c)).toBe(2);
    expect(c.err).toMatch(/--mode/);
  });

  it('DEF-006: --config and the canary file only belong to the defender mode; --canary-from is for Stage A only', async () => {
    const a = io();
    expect(await main(['validate', '--candidates', history(), '--space', join(TUNE, 'stageA.space.json'), '--out', join(dir, 'out'), '--plan', '--config', CONFIG], a)).toBe(2);
    expect(a.err).toMatch(/--config/);
    const b = io();
    expect(await main(defender(['--plan', '--canary-from', dir]), b)).toBe(2);
    expect(b.err).toMatch(/--canary-from/);
  });

  it('DEF-006: the Stage A seed prefix val is refused in defender mode, as are the reserved ones', async () => {
    const a = io();
    expect(await main(defender(['--plan', '--seed-prefix', 'val']), a)).toBe(2);
    expect(a.err).toMatch(/val/);
    const b = io();
    expect(await main(defender(['--plan', '--seed-prefix', 'tune-d']), b)).toBe(2);
    expect(b.err).toMatch(/reserved/);
  });

  it('DEF-006: a config that does not name a stronger attacker is refused', async () => {
    const bad = join(dir, 'one.config.json');
    const config = JSON.parse(readFileSync(CONFIG, 'utf8')) as { opponents: { weight: number }[] };
    writeFileSync(bad, JSON.stringify({ ...config, opponents: [{ ...config.opponents[0]!, weight: 1 }] }));
    const c = io();
    expect(await main(defender(['--plan', '--config', bad]), c)).toBe(2);
    expect(c.err).toMatch(/second opponent/);
  });

  it('DEF-006: a candidate the Stage B space cannot produce is refused', async () => {
    const bad = join(dir, 'bad.jsonl');
    writeFileSync(bad, JSON.stringify(entry(1, 0, 0.6, { wKill: 3 })) + '\n');
    const c = io();
    expect(await main(['validate', '--mode', 'defender', '--candidates', bad, '--space', SPACE, '--out', join(dir, 'o'), '--plan'], c)).toBe(2);
    expect(c.err).toMatch(/wKill/);
  });
});

describe('usage', () => {
  it('DEF-006: the help text describes --mode defender and its checks', () => {
    expect(USAGE).toContain('--mode attacker|defender');
    expect(USAGE).toContain('W1');
    expect(USAGE).toContain('stageB.config.json');
    expect(USAGE).toContain('stageB.canaries.json');
  });
});
