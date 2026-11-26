import { describe, expect, it } from 'vitest';
import { resolveSpec, fingerprintOf, botFingerprint } from '../src/play';
import { expandTasks } from '../src/tasks';
import { decodeVariant, encodeVariant, isVariantSpec, resolveVariant, validateOverrides } from '../src/variant';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');

describe('variant specs', () => {
  it('[ARN-001] round trip: encoded overrides decode to the originals and the resolved bot reports them', async () => {
    const spec = encodeVariant('heuristic2', { wKill: 2 });
    expect(spec.startsWith('heuristic2+')).toBe(true);
    expect(isVariantSpec(spec)).toBe(true);
    expect(decodeVariant(spec)).toEqual({ base: 'heuristic2', overrides: { wKill: 2 } });
    const bot = await resolveSpec(spec);
    expect(bot.id).toBe('heuristic2');
    expect(bot.describe().params.wKill).toBe(2);
    // The other 40 parameters keep their defaults.
    expect(bot.describe().params.wBreak).toBe((await resolveSpec('heuristic2')).describe().params.wBreak);
  });

  it('[ARN-001] plain bot ids are not variant specs', () => {
    expect(isVariantSpec('heuristic2')).toBe(false);
    expect(isVariantSpec('random')).toBe(false);
    expect(decodeVariant('heuristic2')).toBeNull();
  });

  it('[ARN-001] the spec and the fingerprint do not depend on the key order of the overrides', async () => {
    const a = encodeVariant('heuristic2', { wKill: 2, wBreak: 1.5, pSpareTargets: 2 });
    const b = encodeVariant('heuristic2', { pSpareTargets: 2, wBreak: 1.5, wKill: 2 });
    expect(a).toBe(b);
    // A hand-made spec with another key order resolves to the same fingerprint.
    const hand = `heuristic2+${b64('{"wKill":2,"pSpareTargets":2,"wBreak":1.5}')}`;
    expect(fingerprintOf(hand, undefined)).toBe(fingerprintOf(a, undefined));
  });

  it('[ARN-001] invalid overrides are rejected with an error that names the offending keys', () => {
    expect(validateOverrides('heuristic2', { wKill: 2 })).toEqual([]);
    expect(validateOverrides('heuristic2', { wKil: 2 }).join(' ')).toContain('wKil');
    expect(validateOverrides('heuristic2', { wKill: Infinity }).join(' ')).toContain('wKill');
    expect(validateOverrides('heuristic2', { wKill: NaN }).join(' ')).toContain('wKill');
    expect(validateOverrides('heuristic2', { wKill: '2' as unknown as number }).join(' ')).toContain('wKill');
    // A number for a boolean parameter, and a boolean for a numeric one.
    expect(validateOverrides('heuristic2', { useCcAdvance: 1 as unknown as boolean }).join(' ')).toContain('useCcAdvance');
    expect(validateOverrides('heuristic2', { wKill: true as unknown as number }).join(' ')).toContain('wKill');
    // Several offenders are all named.
    const all = validateOverrides('heuristic2', { nope: 1, alsoNope: 2, wKill: Infinity }).join(' ');
    for (const k of ['nope', 'alsoNope', 'wKill']) expect(all).toContain(k);
    expect(() => encodeVariant('heuristic2', { wKil: 2 })).toThrow(/wKil/);
    expect(validateOverrides('heuristic3', {}).length).toBeGreaterThan(0);
  });

  it('[ARN-001] a spec carrying an invalid value is refused by the resolver and by the pool task expansion', async () => {
    const infinite = `heuristic2+${b64('{"wKill":1e999}')}`; // JSON.parse yields Infinity
    const nulled = `heuristic2+${b64('{"wKill":null}')}`; // what NaN becomes in JSON
    const text = `heuristic2+${b64('{"wKill":"2"}')}`;
    const unknown = `heuristic2+${b64('{"wKil":2}')}`;
    for (const [spec, key] of [[infinite, 'wKill'], [nulled, 'wKill'], [text, 'wKill'], [unknown, 'wKil']] as const) {
      await expect(resolveSpec(spec)).rejects.toThrow(key);
      expect(() => resolveVariant(spec)).toThrow(key);
      expect(() => expandTasks({ scenarios: ['sk-s7'], bots: ['pass', spec], games: 2, los: 'grid', seedPrefix: 'v' })).toThrow(key);
    }
  });

  it('[ARN-001] empty overrides have the parameter hash of plain heuristic2', async () => {
    const plain = (await resolveSpec('heuristic2')).describe().paramsHash;
    expect((await resolveSpec(encodeVariant('heuristic2', {}))).describe().paramsHash).toBe(plain);
    expect((await resolveSpec(encodeVariant('heuristic2', { wKill: 2 }))).describe().paramsHash).not.toBe(plain);
    expect(fingerprintOf(encodeVariant('heuristic2', {}), undefined)).toBe(botFingerprint(await resolveSpec('heuristic2')));
  });

  it('[ARN-001] a malformed variant never falls back to a random bot', async () => {
    for (const spec of ['heuristic2+garbage', 'heuristic2+', `heuristic2+${b64('[1]')}`, `heuristic2+${b64('not json')}`, `heuristic2+${b64('null')}`]) {
      expect(isVariantSpec(spec)).toBe(true);
      expect(decodeVariant(spec)).toBeNull();
      await expect(resolveSpec(spec)).rejects.toThrow(/variant/i);
      expect(() => fingerprintOf(spec, undefined)).toThrow(/variant/i);
      expect(() => expandTasks({ scenarios: ['sk-s7'], bots: ['pass', spec], games: 2, los: 'grid', seedPrefix: 'v' })).toThrow(/variant/i);
    }
    // A variant of another base is not silently resolved either.
    await expect(resolveSpec(`random+${b64('{}')}`)).resolves.toBeDefined(); // plain registry lookup: 'random+...' is not a variant spec
    expect(isVariantSpec(`random+${b64('{}')}`)).toBe(false);
  });

  it('[ARN-001] a valid variant is accepted anywhere a bot id is and keys tasks by its own fingerprint', () => {
    const spec = encodeVariant('heuristic2', { wKill: 2 });
    const tasks = expandTasks({ scenarios: ['sk-s7'], bots: ['pass', spec], games: 2, los: 'grid', seedPrefix: 'v' });
    expect(tasks.length).toBeGreaterThan(0);
    const random = botFingerprint(resolveVariant(encodeVariant('heuristic2', { wKill: 2 })));
    expect(fingerprintOf(spec, undefined)).toBe(random);
    expect(fingerprintOf(spec, undefined)).not.toMatch(/^random@/);
  });
});
