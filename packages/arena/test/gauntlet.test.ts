import { describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { expandGauntlet, LONG_SCENARIOS, type GauntletOptions } from '../src/gauntlet';
import { taskKey } from '../src/play';
import { ALL_STARTER_KIT } from '../src/tasks';
import { encodeVariant } from '../src/variant';
import fixture from './fixtures/attackers.json';

const attackers = fixture as Record<string, string>;

describe('attackerOfScenario', () => {
  it('[ARN-002] matches the fixture for every playable Starter Kit scenario', () => {
    expect(Object.keys(attackers)).toHaveLength(27);
    expect([...ALL_STARTER_KIT].sort()).toEqual(Object.keys(attackers).sort());
    for (const id of ALL_STARTER_KIT) expect(attackerOfScenario(scenarioById(id)!), id).toBe(attackers[id]);
  });

  it('[ARN-002] falls back to the first side to move when no victory condition names a side', () => {
    const sc = scenarioById('sk-s7')!;
    const noSide = { ...sc, victory: [], firstSide: sc.sides[1]!.side };
    expect(attackerOfScenario(noSide)).toBe(sc.sides[1]!.side);
  });
});

const A = encodeVariant('heuristic2', { wKill: 2 });
const B = encodeVariant('heuristic2', { wKill: 3 });

function options(over: Partial<GauntletOptions> = {}): GauntletOptions {
  return {
    candidates: [A, B],
    opponents: [{ spec: 'pass', role: 'defender' }],
    scenarios: ['sk-s7', 'lma-4', 'sk-s31'],
    seeds: { prefix: 'g', count: 2 },
    mirrored: true,
    seats: 'attacker-only',
    ...over,
  };
}

describe('expandGauntlet', () => {
  it('[ARN-003] 2 candidates x 1 opponent x 3 scenarios x 2 seeds with mirroring give 24 tasks, candidates on the attacker side', () => {
    const tasks = expandGauntlet(options());
    expect(tasks).toHaveLength(24);
    for (const t of tasks) {
      const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
      const defender = scenarioById(t.scenarioId)!.sides.map((s) => s.side).find((s) => s !== attacker)!;
      expect([A, B]).toContain(t.bots[attacker]);
      expect(t.bots[defender]).toBe('pass');
      expect(Object.keys(t.bots).sort()).toEqual([attacker, defender].sort());
    }
    // 4 games per (candidate, opponent, scenario): seeds g-0, g-1, each plain and mirrored.
    const cell = tasks.filter((t) => t.scenarioId === 'sk-s7' && Object.values(t.bots).includes(A));
    expect(cell.map((t) => `${t.seed}${t.mirror ? 'm' : ''}`).sort()).toEqual(['g-0', 'g-0m', 'g-1', 'g-1m']);
  });

  it('[ARN-003] no task pits a candidate against a candidate or an opponent against itself', () => {
    const tasks = expandGauntlet(options({ opponents: [{ spec: 'pass', role: 'defender' }, { spec: 'random', role: 'defender' }] }));
    expect(tasks).toHaveLength(48);
    for (const t of tasks) {
      const specs = Object.values(t.bots);
      expect(specs).toHaveLength(2);
      const candidates = specs.filter((s) => s === A || s === B);
      const opponents = specs.filter((s) => s === 'pass' || s === 'random');
      expect(candidates).toHaveLength(1);
      expect(opponents).toHaveLength(1);
    }
  });

  it('[ARN-003] a candidate plays the defender side against an attacker opponent', () => {
    const tasks = expandGauntlet(options({ candidates: [A], opponents: [{ spec: 'heuristic2', role: 'attacker' }], scenarios: ['sk-s7', 'sk-s17'] }));
    expect(tasks).toHaveLength(8);
    for (const t of tasks) {
      const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
      expect(t.bots[attacker]).toBe('heuristic2');
      expect(Object.entries(t.bots).find(([, spec]) => spec === A)![0]).not.toBe(attacker);
    }
  });

  it('[ARN-003] without mirroring there are `count` games per cell', () => {
    expect(expandGauntlet(options({ mirrored: false }))).toHaveLength(12);
  });

  it('[ARN-003] task keys are unique and stable', () => {
    const first = expandGauntlet(options());
    const keys = first.map((t) => taskKey(t));
    expect(new Set(keys).size).toBe(keys.length);
    expect(expandGauntlet(options()).map((t) => taskKey(t))).toEqual(keys);
    // The key does not depend on the order of the candidates.
    expect(new Set(expandGauntlet(options({ candidates: [B, A] })).map((t) => taskKey(t)))).toEqual(new Set(keys));
  });

  it('[ARN-003] the longest scenarios are queued first', () => {
    expect(LONG_SCENARIOS).toEqual(['sk-s34', 'sk-s28', 'sk-s36', 'lma-8']);
    const tasks = expandGauntlet(options({ scenarios: ['sk-s7', 'lma-8', 'lma-4', 'sk-s34', 'sk-s31', 'sk-s28', 'sk-s36', 'demo-armor'] }));
    const isLong = tasks.map((t) => LONG_SCENARIOS.includes(t.scenarioId));
    const firstShort = isLong.indexOf(false);
    expect(firstShort).toBe(4 * 2 * 4); // 4 long scenarios x 2 candidates x 4 games
    expect(isLong.slice(0, firstShort).every(Boolean)).toBe(true);
    expect(isLong.slice(firstShort).some(Boolean)).toBe(false);
    expect(tasks[0]!.scenarioId).toBe('sk-s34');
  });

  it('[ARN-003] two encodings of the same overrides are one candidate and give one task key', () => {
    const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
    const canonical = encodeVariant('heuristic2', { wKill: 2, wBreak: 1.5 });
    const hand = `heuristic2+${b64('{ "wKill": 2, "wBreak": 1.5 }')}`; // another key order and spacing
    const other = `heuristic2+${b64('{"wBreak":1.5,"wKill":2}')}`;
    expect(hand).not.toBe(canonical);
    const tasks = expandGauntlet(options({ candidates: [hand, canonical, other], scenarios: ['sk-s7'] }));
    expect(tasks).toHaveLength(4); // one candidate: 2 seeds x plain/mirrored
    expect(new Set(tasks.map((t) => t.candidate))).toEqual(new Set([canonical]));
    expect(new Set(tasks.map((t) => taskKey(t))).size).toBe(4);
    expect(expandGauntlet(options({ candidates: [hand], scenarios: ['sk-s7'] })).map((t) => taskKey(t))).toEqual(tasks.map((t) => taskKey(t)));
  });

  it('[ARN-003] a candidate spec equal to an opponent spec is a candidate-vs-opponent game (default against the frozen default)', () => {
    const tasks = expandGauntlet(options({ candidates: ['heuristic2'], opponents: [{ spec: 'heuristic2', role: 'defender' }], scenarios: ['sk-s7'] }));
    expect(tasks).toHaveLength(4);
    for (const t of tasks) expect(Object.values(t.bots)).toEqual(['heuristic2', 'heuristic2']);
  });

  it('[ARN-003] refuses unknown scenarios, malformed variants and bad counts', () => {
    expect(() => expandGauntlet(options({ scenarios: ['nope'] }))).toThrow(/unknown scenario/);
    expect(() => expandGauntlet(options({ candidates: ['heuristic2+garbage'] }))).toThrow(/variant/);
    expect(() => expandGauntlet(options({ opponents: [{ spec: 'nobody', role: 'defender' }] }))).toThrow(/unknown bot/);
    expect(() => expandGauntlet(options({ seeds: { prefix: 'g', count: 0 } }))).toThrow(/count/);
  });
});
