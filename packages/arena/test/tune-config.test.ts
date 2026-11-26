import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALL_STARTER_KIT } from '../src/tasks';
import { EXCLUDED_SCENARIOS, HELD_OUT_SCENARIOS, TRAIN_SCENARIOS, defaultEvalConfig, loadConfig } from '../src/tune/config';

const CONFIG_FILE = new URL('../../../experiments/tune/stageA.config.json', import.meta.url);

const TWENTY = [
  'demo-armor', 'demo-crossroads', 'demo-gun-line', 'demo-jungle', 'demo-pacific', 'lma-2', 'lma-4', 'lma-6', 'lma-7', 'lma-8', 'lma-9',
  'sk-s7', 'sk-s8', 'sk-s17', 'sk-s18', 'sk-s19', 'sk-s29', 'sk-s30', 'sk-s31', 'sk-s33',
];

describe('evaluation config defaults', () => {
  it('[TUN-002] the training scenarios are exactly the 20 listed ones', () => {
    expect([...TRAIN_SCENARIOS].sort()).toEqual([...TWENTY].sort());
    expect(defaultEvalConfig().train).toEqual(TWENTY);
    expect(new Set(TRAIN_SCENARIOS).size).toBe(20);
  });

  it('[TUN-002] the 20 contain no held-out and no excluded scenario, and with them and the long canary sk-s28 they are the 27 playable ones', () => {
    expect([...HELD_OUT_SCENARIOS].sort()).toEqual(['lma-10', 'sk-s34', 'sk-s35', 'sk-s36']);
    expect([...EXCLUDED_SCENARIOS].sort()).toEqual(['lma-5', 'sk-s32']);
    for (const id of [...HELD_OUT_SCENARIOS, ...EXCLUDED_SCENARIOS, 'sk-s28']) expect(TRAIN_SCENARIOS, id).not.toContain(id);
    const all = [...TRAIN_SCENARIOS, ...HELD_OUT_SCENARIOS, ...EXCLUDED_SCENARIOS, 'sk-s28'];
    expect(all.sort()).toEqual([...ALL_STARTER_KIT].sort());
  });

  it('[TUN-002] the defaults are the frozen defender at 0.6 with 6 games and pass at 0.4 with 4 games, seeds tune-g<generation>', () => {
    const cfg = defaultEvalConfig();
    expect(cfg.opponents).toEqual([
      { spec: 'heuristic2', role: 'defender', weight: 0.6, gamesPerScenario: 6 },
      { spec: 'pass', role: 'defender', weight: 0.4, gamesPerScenario: 4 },
    ]);
    expect(cfg.seedPrefix(0)).toBe('tune-g0');
    expect(cfg.seedPrefix(17)).toBe('tune-g17');
    expect(cfg).toMatchObject({ maxSteps: 3000, taskTimeoutMs: 120000, workers: 6 });
  });

  it('[TUN-002] the committed Stage A config file is the defaults with the calibrated game counts (10 vs the defender, 6 vs pass; TUN-005 calibration 2026-11-20)', () => {
    const fromFile = loadConfig(readFileSync(CONFIG_FILE, 'utf8'));
    const plain = (c: ReturnType<typeof defaultEvalConfig>) => ({ ...c, seedPrefix: [c.seedPrefix(0), c.seedPrefix(9)] });
    const expected = defaultEvalConfig();
    expected.opponents = [
      { spec: 'heuristic2', role: 'defender', weight: 0.6, gamesPerScenario: 10 },
      { spec: 'pass', role: 'defender', weight: 0.4, gamesPerScenario: 6 },
    ];
    expect(plain(fromFile)).toEqual(plain(expected));
    expect(JSON.parse(readFileSync(CONFIG_FILE, 'utf8')).train).toEqual(TWENTY);
  });

  it('[TUN-002] an empty config is the defaults, and the result of one load is not shared with the next', () => {
    const a = loadConfig({});
    expect(a.train).toEqual(TWENTY);
    a.train.pop();
    expect(loadConfig({}).train).toHaveLength(20);
  });
});

describe('loadConfig', () => {
  it('[TUN-002] rejects each held-out scenario in the training list, naming it', () => {
    for (const id of ['sk-s34', 'sk-s36', 'lma-10', 'sk-s35']) {
      expect(() => loadConfig({ train: ['sk-s7', id] }), id).toThrow(new RegExp(`${id}.*held-out`));
    }
  });

  it('[TUN-002] rejects each excluded scenario, the long canary and anything outside the 20', () => {
    for (const id of ['lma-5', 'sk-s32']) expect(() => loadConfig({ train: [id] }), id).toThrow(new RegExp(`${id}.*excluded`));
    expect(() => loadConfig({ train: ['sk-s28'] })).toThrow(/sk-s28/);
    expect(() => loadConfig({ train: ['sk-s7', 'no-such-scenario'] })).toThrow(/no-such-scenario/);
  });

  it('[TUN-002] allows a subset of the 20 (the calibration may shrink the list) but not an empty or repeating list', () => {
    expect(loadConfig({ train: ['sk-s7', 'lma-4'] }).train).toEqual(['sk-s7', 'lma-4']);
    expect(() => loadConfig({ train: [] })).toThrow(/train/);
    expect(() => loadConfig({ train: ['sk-s7', 'sk-s7'] })).toThrow(/sk-s7/);
  });

  it('[TUN-002] rejects weights that do not sum to 1 and a negative or non-finite weight', () => {
    const opp = (a: number, b: number) => [
      { spec: 'heuristic2', role: 'defender', weight: a, gamesPerScenario: 6 },
      { spec: 'pass', role: 'defender', weight: b, gamesPerScenario: 4 },
    ];
    expect(() => loadConfig({ opponents: opp(0.6, 0.3) })).toThrow(/sum/);
    expect(() => loadConfig({ opponents: opp(0.7, 0.4) })).toThrow(/sum/);
    expect(() => loadConfig({ opponents: opp(1.5, -0.5) })).toThrow(/weight/);
    expect(() => loadConfig({ opponents: opp(NaN, 1) })).toThrow(/weight/);
    expect(loadConfig({ opponents: opp(0.5, 0.5) }).opponents.map((o) => o.weight)).toEqual([0.5, 0.5]);
    expect(loadConfig({ opponents: opp(0.7, 0.3) }).opponents).toHaveLength(2); // 0.7 + 0.3 is not exactly 1 in floating point
  });

  it('[TUN-002] game counts must be positive even integers (plain and mirrored seeds), other fields positive integers, specs unique', () => {
    const one = (over: Record<string, unknown>) => ({ opponents: [{ spec: 'pass', role: 'defender', weight: 1, gamesPerScenario: 4, ...over }] });
    expect(() => loadConfig(one({ gamesPerScenario: 0 }))).toThrow(/gamesPerScenario/);
    expect(() => loadConfig(one({ gamesPerScenario: 5 }))).toThrow(/even/);
    expect(() => loadConfig(one({ gamesPerScenario: 2.5 }))).toThrow(/gamesPerScenario/);
    expect(() => loadConfig(one({ role: 'umpire' }))).toThrow(/role/);
    expect(() => loadConfig(one({ spec: '' }))).toThrow(/spec/);
    expect(() => loadConfig({ opponents: [] })).toThrow(/opponents/);
    expect(() => loadConfig({ opponents: [one({}).opponents[0], one({}).opponents[0]] })).toThrow(/pass/);
    for (const field of ['workers', 'maxSteps', 'taskTimeoutMs']) {
      expect(() => loadConfig({ [field]: 0 }), field).toThrow(new RegExp(field));
      expect(() => loadConfig({ [field]: 1.5 }), field).toThrow(new RegExp(field));
    }
    expect(() => loadConfig({ seedPrefix: '' })).toThrow(/seedPrefix/);
  });

  it('[TUN-002] rejects an unknown field (a typo must not fall back to a default) and a config that is not an object', () => {
    expect(() => loadConfig({ taskTimeout: 5 })).toThrow(/taskTimeout/);
    expect(() => loadConfig('[]')).toThrow(/object/);
  });

  it('[TUN-002] the seed prefix of a loaded config is the string followed by the generation', () => {
    expect(loadConfig({ seedPrefix: 'cal-a-' }).seedPrefix(4)).toBe('cal-a-4');
  });
});
