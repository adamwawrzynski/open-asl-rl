import { describe, expect, it, vi } from 'vitest';
import { makeGreedy2Bot, makeMcts2Bot, type Mcts2Config, type Mcts2Preset } from '@asl/bots';
import { expandGauntlet } from '../src/gauntlet';
import { botFingerprint, fingerprintOf, resolveSpec } from '../src/play';
import { runTasks } from '../src/pool';
import { expandTasks } from '../src/tasks';
import { canonicalSpec, decodeVariant, encodeVariant, isVariantSpec, resolveVariant } from '../src/variant';

// The mcts2 factory is wrapped, not replaced: the real bot is built, and the test can see what the arena asked for.
vi.mock('@asl/bots', async (importOriginal) => {
  const real = await importOriginal<typeof import('@asl/bots')>();
  return { ...real, makeMcts2Bot: vi.fn(real.makeMcts2Bot) };
});

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const spec = (kind: 'greedy2' | 'mcts2', json: string): string => `${kind}+${b64(json)}`;
const matchup = (bot: string): void => void expandTasks({ scenarios: ['sk-s7'], bots: ['pass', bot], games: 2, los: 'grid', seedPrefix: 'sv' });

describe('search bot specs: resolution', () => {
  it('[SEA-001] round trip: the configuration {sims: 32} encodes, decodes to itself and the resolved bot reports it', async () => {
    const encoded = encodeVariant('mcts2', { sims: 32 });
    expect(encoded.startsWith('mcts2+')).toBe(true);
    expect(isVariantSpec(encoded)).toBe(true);
    expect(decodeVariant(encoded)).toEqual({ base: 'mcts2', overrides: { sims: 32 } });
    const bot = await resolveSpec(encoded);
    expect(bot.id).toBe('mcts2');
    expect(bot.describe().params.sims).toBe(32);
    expect(bot.describe().paramsHash).toBe(makeMcts2Bot({ sims: 32 }).describe().paramsHash);

    const greedy = await resolveSpec(encodeVariant('greedy2', { k: 5 }));
    expect(greedy.id).toBe('greedy2');
    expect(greedy.describe().params.k).toBe(5);
    expect(greedy.describe().paramsHash).toBe(makeGreedy2Bot({ k: 5 }).describe().paramsHash);
  });

  it('[SEA-001] a configuration other than the default reaches the bot: sims, presets (names and vectors), depth, base', async () => {
    const config: Partial<Mcts2Config> = { sims: 8, presets: ['allin', { wKill: 2.5 }] as Mcts2Preset[], depthTurns: 2 as const, opponentTurns: 2, exploration: 1, base: { wBreak: 1.5 } };
    const bot = await resolveSpec(encodeVariant('mcts2', config));
    expect(bot.describe().paramsHash).toBe(makeMcts2Bot(config).describe().paramsHash);
    expect(bot.describe().paramsHash).not.toBe(makeMcts2Bot().describe().paramsHash);
    const params = bot.describe().params as { sims: number; presets: { name: string }[]; depthTurns: number; base: { wBreak: number } };
    expect(params).toMatchObject({ sims: 8, depthTurns: 2, base: { wBreak: 1.5 } });
    expect(params.presets.map((p) => p.name)).toEqual(['allin', 'custom1']);
  });

  it('[SEA-001] the arena builds mcts2 with yielding disabled (sliceMs 0), which is no part of the configuration', async () => {
    const factory = vi.mocked(makeMcts2Bot);
    const encoded = encodeVariant('mcts2', { sims: 4 }); // encoding builds the bot once, to validate it
    factory.mockClear();
    await resolveSpec(encoded);
    resolveVariant('mcts2');
    expect(factory).toHaveBeenCalledTimes(2);
    for (const call of factory.mock.calls) expect(call[1]).toEqual({ sliceMs: 0 });
    // sliceMs is a runtime option and no part of the configuration: it neither changes the hash nor can be put in a spec.
    expect(fingerprintOf(encodeVariant('mcts2', { sims: 4 }), undefined)).toBe(botFingerprint(makeMcts2Bot({ sims: 4 })));
    expect(() => encodeVariant('mcts2', { sliceMs: 30 })).toThrow('sliceMs');
    await expect(resolveSpec(spec('mcts2', '{"sliceMs":30}'))).rejects.toThrow('sliceMs');
  });

  it('[SEA-001] the fingerprint and the spec do not depend on the key order of the configuration, nested keys included', () => {
    const a = encodeVariant('mcts2', { sims: 8, depthTurns: 2, presets: ['default', { wKill: 2, wBreak: 1.5 }], base: { pSpareTargets: 2, wBreak: 1.5 } });
    const b = encodeVariant('mcts2', { base: { wBreak: 1.5, pSpareTargets: 2 }, presets: ['default', { wBreak: 1.5, wKill: 2 }], depthTurns: 2, sims: 8 });
    expect(a).toBe(b);
    const hand = spec('mcts2', '{"presets":["default",{"wKill":2,"wBreak":1.5}],"sims":8,"base":{"wBreak":1.5,"pSpareTargets":2},"depthTurns":2}');
    expect(hand).not.toBe(a);
    expect(fingerprintOf(hand, undefined)).toBe(fingerprintOf(a, undefined));
    // The order of the presets is part of the configuration (the search indexes them), so it is kept.
    expect(encodeVariant('mcts2', { presets: ['allin', 'default'] })).not.toBe(encodeVariant('mcts2', { presets: ['default', 'allin'] }));
    expect(encodeVariant('greedy2', { k: 2, base: { wKill: 2, wBreak: 1 } })).toBe(encodeVariant('greedy2', { base: { wBreak: 1, wKill: 2 }, k: 2 }));
  });
});

describe('search bot specs: validation', () => {
  const invalid: [string, string, string][] = [
    ['an unknown key', spec('mcts2', '{"simz":8}'), 'simz'],
    ['sims as a string', spec('mcts2', '{"sims":"8"}'), 'sims'],
    ['sims NaN (null in JSON)', spec('mcts2', '{"sims":null}'), 'sims'],
    ['sims Infinity', spec('mcts2', '{"sims":1e999}'), 'sims'],
    ['exploration Infinity', spec('mcts2', '{"exploration":1e999}'), 'exploration'],
    ['an unknown preset name', spec('mcts2', '{"presets":["default","aggressive"]}'), 'aggressive'],
    ['an unknown key inside base', spec('mcts2', '{"base":{"wKil":2}}'), 'wKil'],
    ['a wrong type inside base', spec('mcts2', '{"base":{"wKill":"2"}}'), 'wKill'],
    ['an unknown key inside an override vector', spec('mcts2', '{"presets":["default",{"wBreakk":1}]}'), 'wBreakk'],
    ['a non-finite value inside an override vector', spec('mcts2', '{"presets":[{"wKill":1e999}]}'), 'wKill'],
    ['k as a string', spec('greedy2', '{"k":"3"}'), 'k'],
    ['k that is not a whole number', spec('greedy2', '{"k":1.5}'), 'k'],
    ['an unknown key', spec('greedy2', '{"sims":8}'), 'sims'],
    ['an unknown key inside base', spec('greedy2', '{"base":{"wKil":2}}'), 'wKil'],
    ['a boolean parameter given a number inside base', spec('greedy2', '{"base":{"useCcAdvance":1}}'), 'useCcAdvance'],
  ];

  it.each(invalid)('[SEA-001] %s is rejected naming the key, by the resolver, the task expansion and the pool, and no game is started: %s', async (_what, bad, key) => {
    await expect(resolveSpec(bad)).rejects.toThrow(key);
    expect(() => resolveVariant(bad)).toThrow(key);
    expect(() => fingerprintOf(bad, undefined)).toThrow(key);
    expect(() => matchup(bad)).toThrow(key);
    const counts = { started: 0, exited: 0 };
    const task = { scenarioId: 'sk-s7', balance: [], los: 'grid' as const, bots: { am: bad, ge: 'pass' }, seed: 'x', mirror: false };
    await expect(runTasks([task], { workers: 1, outDir: '/nonexistent/never-created', run: {} as never, record: 'actions', workerCounts: counts })).rejects.toThrow(key);
    expect(counts).toEqual({ started: 0, exited: 0 });
  });

  it('[SEA-001] a malformed spec fails with an error and never plays the random bot', async () => {
    const good = encodeVariant('mcts2', { sims: 8 });
    const malformed = [
      'mcts2+garbage',
      'mcts2+',
      'greedy2+garbage',
      'greedy2+',
      good.slice(0, -4), // truncated base64: the JSON is cut
      good.slice(0, good.length - 1) + '*', // not base64url
      spec('mcts2', '[1]'),
      spec('mcts2', 'not json'),
      spec('mcts2', 'null'),
      spec('greedy2', '"text"'),
    ];
    for (const bad of malformed) {
      expect(isVariantSpec(bad)).toBe(true);
      expect(decodeVariant(bad)).toBeNull();
      await expect(resolveSpec(bad)).rejects.toThrow(/variant/i);
      expect(() => fingerprintOf(bad, undefined)).toThrow(/variant/i);
      expect(() => matchup(bad)).toThrow(/variant/i);
    }
  });

  it('[SEA-001] errors name every offending key, not only the first', async () => {
    const message = await resolveSpec(spec('mcts2', '{"simz":1,"base":{"wKil":2,"wKill":"2"},"presets":["default",{"wBreakk":1}]}')).then(
      () => '',
      (e: Error) => e.message,
    );
    for (const key of ['simz', 'wKil', 'wKill', 'wBreakk']) expect(message).toContain(key);
  });
});

describe('search bot specs: the default configuration', () => {
  it('[SEA-001] a spec without payload resolves to the default configuration with the parameter hash of a bot built from it', async () => {
    for (const [id, direct] of [['mcts2', makeMcts2Bot()], ['greedy2', makeGreedy2Bot()]] as const) {
      expect(isVariantSpec(id)).toBe(true);
      const bot = await resolveSpec(id);
      expect(bot.id).toBe(id);
      expect(bot.describe()).toEqual(direct.describe());
      expect(bot.describe().paramsHash).toBe(direct.describe().paramsHash);
      expect(fingerprintOf(id, undefined)).toBe(botFingerprint(direct));
      // An empty configuration is the same bot, and so is one that spells out defaults.
      expect(fingerprintOf(encodeVariant(id, {}), undefined)).toBe(botFingerprint(direct));
      expect(() => matchup(id)).not.toThrow();
    }
    // The default is the validated primary budget, 16 simulations (SEA-006).
    expect(fingerprintOf(encodeVariant('mcts2', { sims: 16 }), undefined)).toBe(fingerprintOf('mcts2', undefined));
    expect(fingerprintOf(encodeVariant('mcts2', { sims: 32 }), undefined)).not.toBe(fingerprintOf('mcts2', undefined));
    expect(fingerprintOf('mcts2', undefined)).not.toBe(fingerprintOf('heuristic2', undefined));
    expect(fingerprintOf('greedy2', undefined)).not.toBe(fingerprintOf('heuristic2', undefined));
  });
});

describe('search bot specs: Heuristic 2 variants are unchanged', () => {
  it('[SEA-001] heuristic2+ keeps its own grammar, validation and hash, and other prefixes are not variants', async () => {
    const plain = (await resolveSpec('heuristic2')).describe().paramsHash;
    expect((await resolveSpec(encodeVariant('heuristic2', {}))).describe().paramsHash).toBe(plain);
    expect(decodeVariant(encodeVariant('heuristic2', { wKill: 2 }))).toEqual({ base: 'heuristic2', overrides: { wKill: 2 } });
    // heuristic2 is a registry id when bare (it has no variant without a payload); the search kinds are not registered, so they are variants when bare.
    expect(isVariantSpec('heuristic2')).toBe(false);
    expect(isVariantSpec('heuristic2+')).toBe(true);
    await expect(resolveSpec('heuristic2+')).rejects.toThrow(/variant/i);
    // A search key is not a Heuristic 2 parameter, and the other way round.
    await expect(resolveSpec(spec('mcts2', '{"wKill":2}'))).rejects.toThrow('wKill');
    await expect(resolveSpec(`heuristic2+${b64('{"sims":8}')}`)).rejects.toThrow('sims');
    for (const other of ['mcts', 'mcts2x', 'mcts2x+e30', 'greedy', 'random+e30', 'MCTS2']) expect(isVariantSpec(other)).toBe(false);
  });
});

describe('search bot specs: canonical form', () => {
  it('[SEA-001] re-encoding a decoded spec is byte-identical, whatever key order or spacing the spec came in', () => {
    const configs: [string, Record<string, unknown>][] = [
      ['mcts2', {}],
      ['mcts2', { sims: 8 }],
      ['mcts2', { presets: ['default', { wKill: 2, wBreak: 1.5 }], base: { wKill: 1.5, wBreak: 2 }, exploration: 1.25 }],
      ['greedy2', { k: 2, base: { pSpareTargets: 1, wKill: 2 } }],
      ['heuristic2', { wKill: 2, wBreak: 1.5 }],
    ];
    for (const [kind, config] of configs) {
      const canonical = encodeVariant(kind as 'mcts2', config);
      const decoded = decodeVariant(canonical)!;
      expect(decoded.base).toBe(kind);
      expect(encodeVariant(decoded.base as 'mcts2', decoded.overrides)).toBe(canonical);
      expect(canonicalSpec(canonical)).toBe(canonical);
    }
    const hand = spec('mcts2', '{ "sims": 8,\n "base": {"wKill": 2, "wBreak": 1.5} }');
    expect(canonicalSpec(hand)).toBe(encodeVariant('mcts2', { base: { wBreak: 1.5, wKill: 2 }, sims: 8 }));
    // Anything that is not a well-formed variant spec is left as it is: a bare id, a remote bot, a malformed payload.
    for (const other of ['pass', 'heuristic2', 'mcts2', 'greedy2', 'remote:http://x', 'mcts2+garbage']) expect(canonicalSpec(other)).toBe(other);
  });

  it('[SEA-001] the gauntlet groups two encodings of one search configuration into one candidate and one task key', () => {
    const canonical = encodeVariant('mcts2', { sims: 8, base: { wBreak: 1.5, wKill: 2 } });
    const hand = spec('mcts2', '{"base":{"wKill":2,"wBreak":1.5},"sims":8}');
    expect(hand).not.toBe(canonical);
    const tasks = expandGauntlet({
      candidates: [hand, canonical],
      opponents: [{ spec: 'heuristic2', role: 'defender' }],
      scenarios: ['sk-s7'],
      seeds: { prefix: 'c', count: 1 },
      mirrored: false,
      seats: 'attacker-only',
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.candidate).toBe(canonical);
    expect(Object.values(tasks[0]!.bots)).toContain(canonical);
  });
});
