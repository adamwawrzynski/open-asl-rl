import { describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { decodeVariant, encodeVariant, resolveVariant } from '../src/variant';
import { assertSeedPrefix, buildPlan } from '../src/validate/plan';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import {
  FIXES_SEED_PREFIX,
  FIX_FLAGS,
  assertFixesSeedPrefix,
  buildFixesPlan,
  fixArmDefs,
  formatFixesPlan,
  fullCandidate,
  singleFlagCandidates,
  variantSpecOf,
} from '../src/validate/fixes-plan';

const SIX = ['fixVehicleInTarget', 'fixLosFp', 'fixOwnMeleeFire', 'fixSmallArmsVsVehicles', 'fixCcAttack', 'fixClearPosture'];

describe('the six flags and the candidate specs', () => {
  it('[FIX-008] the flags are the six of the change, in order', () => {
    expect([...FIX_FLAGS]).toEqual(SIX);
  });

  it('[FIX-008] the candidate is defaults + the six flags at 1 as one canonical variant spec, and nothing else', () => {
    const full = fullCandidate();
    expect(full.label).toBe('full');
    expect(decodeVariant(full.spec)).toEqual({ base: 'heuristic2', overrides: Object.fromEntries(SIX.map((f) => [f, 1])) });
    expect(full.overrides).toEqual(Object.fromEntries(SIX.map((f) => [f, 1])));
  });

  it('[FIX-008] the spec encoding is the arena variant encoding (sorted keys, base64url JSON), without asking the engine whether it knows the keys', () => {
    expect(variantSpecOf({ wKill: 2, wFire: 3 })).toBe(encodeVariant('heuristic2', { wFire: 3, wKill: 2 }));
    expect(variantSpecOf({ fixLosFp: 1, fixClearPosture: 1 })).toBe(variantSpecOf({ fixClearPosture: 1, fixLosFp: 1 }));
  });

  it('[FIX-008] the spec is the arena\'s canonical encoding of the same variant, which the engine accepts (it knows the flags)', () => {
    const overrides = Object.fromEntries(SIX.map((f) => [f, 1]));
    expect(variantSpecOf(overrides)).toBe(encodeVariant('heuristic2', overrides));
    expect(fullCandidate().spec).toBe(encodeVariant('heuristic2', overrides));
    expect(() => resolveVariant(fullCandidate().spec)).not.toThrow();
    for (const c of singleFlagCandidates()) {
      expect(c.spec).toBe(encodeVariant('heuristic2', c.overrides));
      expect(() => resolveVariant(c.spec)).not.toThrow();
    }
  });

  it('[FIX-008] the single-flag variants are six, one flag each at 1, labelled by the flag, with distinct specs', () => {
    const singles = singleFlagCandidates();
    expect(singles.map((c) => c.label)).toEqual(SIX);
    for (const c of singles) expect(decodeVariant(c.spec)!.overrides).toEqual({ [c.label]: 1 });
    expect(new Set(singles.map((c) => c.spec)).size).toBe(6);
  });
});

describe('arms and game counts', () => {
  it('[FIX-008] the arms have the game counts of the requirement: 1000, 1000, 500 + 500, 500 + 500 (25 rated scenarios, plain and mirrored)', () => {
    const plan = buildFixesPlan({ prefix: FIXES_SEED_PREFIX, stage: 'full' });
    expect(plan.perArm).toEqual({ f1: 1000, f2: 1000, f3h2: 500, f3r1: 500, f4att: 500, f4def: 500 });
    for (const arm of fixArmDefs()) {
      expect(arm.scenarios).toEqual([...RATED_SCENARIOS]);
      expect(arm.scenarios).toHaveLength(25);
    }
    expect(fixArmDefs().find((a) => a.id === 'f1')!.seeds * 2).toBe(40); // 40 games per scenario against pass (F1, F5)
  });

  it('[FIX-008] F1 and F5 are the candidate as attacker vs pass: 40 games in each of the 25 scenarios, F2 the H2 defender, F3 the defender seat vs the H2 attacker and vs R1, F4 vs random on both seats', () => {
    const by = Object.fromEntries(fixArmDefs().map((a) => [a.id, a]));
    expect([by.f1!.opponent, by.f1!.role]).toEqual(['pass', 'defender']);
    expect([by.f2!.opponent, by.f2!.role]).toEqual(['heuristic2', 'defender']);
    expect([by.f3h2!.opponent, by.f3h2!.role]).toEqual(['heuristic2', 'attacker']);
    expect([by.f3r1!.opponent, by.f3r1!.role]).toEqual(['heuristic', 'attacker']);
    expect([by.f4att!.opponent, by.f4att!.role]).toEqual(['random', 'defender']);
    expect([by.f4def!.opponent, by.f4def!.role]).toEqual(['random', 'attacker']);
    const plan = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    const f1 = plan.armTasks('full', 'f1');
    for (const id of RATED_SCENARIOS) expect(f1.filter((t) => t.scenarioId === id), id).toHaveLength(40);
    expect(f1.every((t) => Object.values(t.bots).includes('pass'))).toBe(true);
  });

  it('[FIX-008] seeds are fixv-<k>, plain and mirrored: 20 per scenario in F1 and F2, 10 in F3 and F4', () => {
    const plan = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    const seeds = (arm: 'f1' | 'f3h2') => new Set(plan.armTasks('full', arm).map((t) => t.seed));
    expect(seeds('f1')).toEqual(new Set(Array.from({ length: 20 }, (_, k) => `fixv-${k}`)));
    expect(seeds('f3h2')).toEqual(new Set(Array.from({ length: 10 }, (_, k) => `fixv-${k}`)));
    const f1 = plan.armTasks('full', 'f1').filter((t) => t.scenarioId === 'sk-s31');
    expect(f1.filter((t) => t.mirror)).toHaveLength(20);
    expect(f1.filter((t) => !t.mirror)).toHaveLength(20);
    expect(plan.games.every((t) => /^fixv-\d+$/.test(t.seed))).toBe(true);
  });

  it('[FIX-008] the candidate sits in the right seat: the attacker of the scenario in F1, F2, F4 attacker seat, the other side in F3 and F4 defender seat', () => {
    const plan = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    const candidate = fullCandidate().spec;
    for (const [arm, attackerSeat] of [['f1', true], ['f2', true], ['f3h2', false], ['f3r1', false], ['f4att', true], ['f4def', false]] as const) {
      for (const t of plan.armTasks('full', arm)) {
        const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
        expect(t.candidate).toBe(candidate);
        expect(t.bots[t.candidateSide]).toBe(candidate);
        expect(t.candidateSide === attacker, `${arm} ${t.scenarioId}`).toBe(attackerSeat);
      }
    }
  });

  it('[FIX-008] the default and the candidate play the same games of every arm (paired by scenario, seed, mirror)', () => {
    const plan = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    for (const arm of ['f1', 'f2', 'f3h2', 'f3r1', 'f4att', 'f4def'] as const) {
      const ids = (bot: string) => plan.armTasks(bot, arm).map((t) => `${t.scenarioId}|${t.seed}|${t.mirror}`).sort();
      expect(ids('full'), arm).toEqual(ids('default'));
    }
    expect(plan.bots.map((b) => [b.label, b.spec])).toEqual([['default', 'heuristic2'], ['full', fullCandidate().spec]]);
  });

  it('[FIX-008] shared games are played once: the default defender-vs-H2-attacker games of F3 are its F2 games, so the default has 3500 unique games and the candidate 4000', () => {
    const plan = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    expect(plan.uniquePerBot).toEqual({ default: 3500, full: 4000 });
    expect(plan.totalGames).toBe(7500);
    expect(plan.games).toHaveLength(7500);
  });
});

describe('the flag-by-flag stage', () => {
  it('[FIX-008] plans the default and the six single-flag variants only: 6 x 4000 + 3500 games, one flag each', () => {
    const plan = buildFixesPlan({ prefix: 'fixv', stage: 'flags' });
    expect(plan.bots.map((b) => b.label)).toEqual(['default', ...SIX]);
    expect(plan.uniquePerBot).toEqual({ default: 3500, ...Object.fromEntries(SIX.map((f) => [f, 4000])) });
    expect(plan.totalGames).toBe(3500 + 6 * 4000);
    expect(plan.bots.some((b) => b.label === 'full')).toBe(false);
  });

  it('[FIX-008] the default games of the flag stage are exactly those of the first stage (a rerun in the same --out plays none of them again)', () => {
    const one = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    const two = buildFixesPlan({ prefix: 'fixv', stage: 'flags' });
    const key = (t: { bots: object; scenarioId: string; seed: string; mirror: boolean }) => `${JSON.stringify(Object.entries(t.bots).sort())}|${t.scenarioId}|${t.seed}|${t.mirror}`;
    const defaults = (p: typeof one) => new Set(['f1', 'f2', 'f3h2', 'f3r1', 'f4att', 'f4def'].flatMap((a) => p.armTasks('default', a as 'f1').map(key)));
    expect(defaults(two)).toEqual(defaults(one));
  });
});

describe('the seed prefix', () => {
  it('[FIX-008] the general check used by the other validate modes refuses fixv* (its seeds belong to this phase) like every reserved prefix, while val stays allowed', () => {
    for (const p of ['fixv', 'fixv-0', 'fixv2', 'tune-g', 'tune-d', 'cal', 'scal', 'gate', 'sval', 'arena', 'arena-0', 'd1', 'd12x']) expect(() => assertSeedPrefix(p), p).toThrow(/reserved/);
    expect(() => assertSeedPrefix('val')).not.toThrow();
    expect(() => assertSeedPrefix('valb')).not.toThrow();
  });

  it('[FIX-008] the Stage A plan refuses fixv, the fixes plan requires it', () => {
    expect(() => buildPlan({ prefix: 'fixv', candidates: [], canaries: [] })).toThrow(/reserved/);
    expect(() => buildFixesPlan({ prefix: 'fixv', stage: 'full' })).not.toThrow();
  });

  it('[FIX-008] mode fixes accepts fixv and refuses the prefixes of the other phases, including val and valb, and anything that is not fixv', () => {
    expect(() => assertFixesSeedPrefix('fixv')).not.toThrow();
    expect(() => assertFixesSeedPrefix('fixv2')).not.toThrow();
    for (const p of ['val', 'valb', 'tune-g', 'tune-d', 'cal', 'scal', 'gate', 'sval', 'arena', 'd1', 'other', '']) expect(() => assertFixesSeedPrefix(p), p).toThrow();
  });

  it('[FIX-008] the plan refuses another phase\'s prefix before building anything', () => {
    for (const prefix of ['val', 'valb', 'arena', 'tune-g1']) expect(() => buildFixesPlan({ prefix, stage: 'full' }), prefix).toThrow(/prefix/);
  });
});

describe('the plan text', () => {
  it('[FIX-008] prints the games per arm, the totals, the flag-by-flag fallback and the 20-game timing probe', () => {
    const full = buildFixesPlan({ prefix: 'fixv', stage: 'full' });
    const flags = buildFixesPlan({ prefix: 'fixv', stage: 'flags' });
    const text = formatFixesPlan(full, 5, flags);
    for (const id of ['F1', 'F2', 'F3', 'F4', 'F5']) expect(text).toContain(id);
    expect(text).toMatch(/F1\s+1000\s/);
    expect(text).toMatch(/F2\s+1000\s/);
    expect(text).toMatch(/500/);
    expect(text).toContain('total: 7500 games');
    expect(text).toContain('fixv-0');
    expect(text).toMatch(/flag by flag.*27500/s);
    expect(text).toMatch(/20-game/);
    expect(text).toMatch(/estimated core-seconds/);
  });
});
