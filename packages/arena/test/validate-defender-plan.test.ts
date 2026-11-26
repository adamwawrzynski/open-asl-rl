import { describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { HELD_OUT_SCENARIOS } from '../src/tune/config';
import { vectorHash } from '../src/tune/space';
import { encodeVariant } from '../src/variant';
import { DEFAULT_ARM_SEEDS, DEFENDER_ARM_SEEDS, armDefs, assertSeedPrefix, buildPlan, defenderArmDefs, estimateCoreSeconds, formatPlan } from '../src/validate/plan';
import { RATED_SCENARIOS } from '../src/validate/scenarios';

const CANARIES = ['demo-gun-line', 'lma-10', 'lma-7', 'sk-s28', 'sk-s31', 'sk-s35']; // the pre-registered Stage B list (6 scenarios, two of them held-out)
const STRONG = encodeVariant('heuristic2', { wKill: 2.3 }); // stands for the t0 vector of the Stage B config
const A = { pCounterattackRatio: 2 };
const B = { wPreserve: 2 };
const cand = (o: Record<string, number>) => ({ hash: vectorHash(o), spec: encodeVariant('heuristic2', o) });
const defenderPlan = (candidates = [cand(A), cand(B)]) => buildPlan({ prefix: 'valb', candidates, canaries: CANARIES, mode: 'defender', strongAttacker: STRONG });
const keyOf = (t: { scenarioId: string; seed: string; mirror: boolean }) => `${t.scenarioId}|${t.seed}|${t.mirror}`;

describe('defender arms', () => {
  it('DEF-006: W1 to W6 have the game counts of DEF-005', () => {
    const arms = defenderArmDefs(CANARIES, STRONG);
    const games = Object.fromEntries(arms.map((a) => [a.id, a.scenarios.length * a.seeds * (a.mirrored ? 2 : 1)]));
    expect(games).toEqual({ v1: 1000, v2: 500, v3: CANARIES.length * 20, v4: 200, v5: 250, v6: 500 });
    expect(arms.map((a) => a.name)).toEqual(['W1', 'W2', 'W3', 'W4', 'W5', 'W6']);
  });

  it('DEF-006: opponents and roles: W1, W3, W4 the default H2 attacker, W2 the stronger attacker, W5 the default H2 defender (candidate attacks), W6 random', () => {
    const by = Object.fromEntries(defenderArmDefs(CANARIES, STRONG).map((a) => [a.name, a]));
    expect([by.W1!.opponent, by.W1!.role]).toEqual(['heuristic2', 'attacker']);
    expect([by.W2!.opponent, by.W2!.role]).toEqual([STRONG, 'attacker']);
    expect([by.W3!.opponent, by.W3!.role]).toEqual(['heuristic2', 'attacker']);
    expect([by.W4!.opponent, by.W4!.role]).toEqual(['heuristic2', 'attacker']);
    expect([by.W5!.opponent, by.W5!.role]).toEqual(['heuristic2', 'defender']);
    expect([by.W6!.opponent, by.W6!.role]).toEqual(['random', 'attacker']);
    expect(by.W1!.scenarios).toEqual([...RATED_SCENARIOS]);
    expect(by.W3!.scenarios).toEqual(CANARIES);
    expect(by.W4!.scenarios).toEqual([...HELD_OUT_SCENARIOS]);
    expect(by.W5!.mirrored).toBe(false); // 10 plain seeds
    expect([by.W1!, by.W2!, by.W3!, by.W4!, by.W6!].every((a) => a.mirrored)).toBe(true);
  });

  it('DEF-006: a canary outside the 25 rated scenarios is refused', () => {
    expect(() => defenderArmDefs(['lma-5'], STRONG)).toThrow(/lma-5/);
  });

  it('DEF-006: a stronger attacker spec is required in defender mode', () => {
    expect(() => buildPlan({ prefix: 'valb', candidates: [cand(A)], canaries: CANARIES, mode: 'defender' })).toThrow(/stronger attacker/);
  });
});

describe('defender plan', () => {
  const plan = defenderPlan();

  it('DEF-006: seeds are valb-0, valb-1, ...; W1 holds 20 seeds, both plain and mirrored, W5 10 plain seeds', () => {
    const w1 = plan.armTasks('default', 'v1');
    expect(new Set(w1.map((t) => t.seed))).toEqual(new Set(Array.from({ length: 20 }, (_, k) => `valb-${k}`)));
    expect(w1.filter((t) => t.mirror)).toHaveLength(500);
    const w5 = plan.armTasks(cand(A).hash, 'v5');
    expect(w5).toHaveLength(250);
    expect(w5.every((t) => !t.mirror)).toBe(true);
    expect(new Set(w5.map((t) => t.seed))).toEqual(new Set(Array.from({ length: 10 }, (_, k) => `valb-${k}`)));
  });

  it('DEF-006: the base is the default heuristic2 vector and a candidate is its variant spec; both play the same (scenario, seed, mirror) games', () => {
    expect(plan.armTasks('default', 'v1')[0]!.candidate).toBe('heuristic2');
    expect(plan.armTasks(cand(A).hash, 'v1')[0]!.candidate).toBe(cand(A).spec);
    for (const arm of plan.arms) {
      const base = plan.armTasks('default', arm.id).map(keyOf).sort();
      for (const c of [cand(A), cand(B)]) expect(plan.armTasks(c.hash, arm.id).map(keyOf).sort()).toEqual(base);
    }
  });

  it('DEF-006: the candidate is seated as the defender in W1-W4 and W6 and as the attacker in W5; the stronger attacker opposes it in W2', () => {
    for (const id of ['v1', 'v2', 'v3', 'v4', 'v6'] as const) {
      for (const t of plan.armTasks(cand(A).hash, id)) expect(t.candidateSide, id).not.toBe(attackerOfScenario(scenarioById(t.scenarioId)!));
    }
    for (const t of plan.armTasks(cand(A).hash, 'v5')) {
      expect(t.candidateSide).toBe(attackerOfScenario(scenarioById(t.scenarioId)!));
      expect(t.bots[Object.keys(t.bots).find((s) => s !== t.candidateSide)!]).toBe('heuristic2');
    }
    for (const t of plan.armTasks(cand(A).hash, 'v2')) expect(t.bots[Object.keys(t.bots).find((s) => s !== t.candidateSide)!]).toBe(STRONG);
  });

  it('DEF-006: shared games are played once: W3 and the first 20 seeds of W4 are inside W1, and the base\'s W5 games are its W1 games', () => {
    // a candidate: W1 1000 + W2 500 + W4's extra 5 seeds on 4 held-out scenarios (40) + W5 250 + W6 500
    expect(plan.uniquePerBot[cand(A).hash]).toBe(1000 + 500 + 40 + 250 + 500);
    // the base attacking the default defender (plain, seeds 0-9) is the base defending against the default attacker: the same games
    expect(plan.uniquePerBot['default']).toBe(1000 + 500 + 40 + 500);
    expect(plan.totalGames).toBe(2040 + 2 * 2290);
    expect(plan.games).toHaveLength(plan.totalGames);
    const seen = new Set(plan.games.map((g) => `${JSON.stringify(Object.entries(g.bots).sort())}|${keyOf(g)}`));
    expect(seen.size).toBe(plan.games.length);
  });

  it('DEF-006: the per-arm table counts the games of one bot', () => {
    expect(plan.perArm).toEqual({ v1: 1000, v2: 500, v3: CANARIES.length * 20, v4: 200, v5: 250, v6: 500 });
  });

  it('DEF-006: defender mode refuses the Stage A seed prefix val (its val-<k> games are not fresh) and the reserved ones', () => {
    expect(() => buildPlan({ prefix: 'val', candidates: [cand(A)], canaries: CANARIES, mode: 'defender', strongAttacker: STRONG })).toThrow(/val/);
    expect(() => assertSeedPrefix('valb')).not.toThrow();
    expect(() => buildPlan({ prefix: 'tune-d', candidates: [cand(A)], canaries: CANARIES, mode: 'defender', strongAttacker: STRONG })).toThrow(/reserved/);
  });
});

describe('defender plan text', () => {
  it('DEF-006: Defender plan: --plan prints W1 to W6 with game counts and the estimated core-seconds', () => {
    const plan = defenderPlan();
    const text = formatPlan(plan, 5);
    for (const w of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6']) expect(text).toContain(w);
    expect(text).not.toMatch(/\bV[1-6]\b/);
    expect(text).toContain(String(plan.totalGames));
    expect(text).toContain('defender');
    expect(text).toMatch(/core-seconds/);
    expect(text).toContain(String(Math.round(estimateCoreSeconds(plan.totalGames))));
    expect(text).toContain(cand(A).hash.slice(0, 12));
    expect(text).toMatch(/shared games are played once/);
    expect(plan.estCoreSeconds).toBeCloseTo(estimateCoreSeconds(plan.totalGames), 9);
  });
});

describe('default mode unchanged', () => {
  const o = { prefix: 'val', candidates: [cand(A), cand(B)], canaries: ['demo-armor', 'lma-2', 'sk-s34', 'sk-s36'] };

  it('DEF-006: Default mode unchanged: without a mode the plan is the Stage A plan (arms, counts, games, text)', () => {
    const implicit = buildPlan(o);
    const explicit = buildPlan({ ...o, mode: 'attacker' });
    expect(implicit.arms).toEqual(armDefs(o.canaries));
    expect(implicit.arms.map((a) => a.name)).toEqual(['V1', 'V2', 'V3', 'V4', 'V5', 'V6']);
    expect(implicit.perArm).toEqual({ v1: 1000, v2: 500, v3: 80, v4: 200, v5: 500, v6: 500 });
    expect(implicit.uniquePerBot).toEqual({ default: 2040, [cand(A).hash]: 2540, [cand(B).hash]: 2540 });
    expect(implicit.totalGames).toBe(2040 + 2 * 2540);
    expect(explicit.games).toEqual(implicit.games);
    expect(explicit.perArm).toEqual(implicit.perArm);
    expect(formatPlan(explicit, 6)).toBe(formatPlan(implicit, 6));
    expect(formatPlan(implicit, 6)).toContain('V1 ');
    expect(DEFAULT_ARM_SEEDS).toEqual({ v1: 20, v2: 10, v3: 10, v4: 25, v5: 10, v6: 10 });
    expect(DEFENDER_ARM_SEEDS).toEqual({ v1: 20, v2: 10, v3: 10, v4: 25, v5: 10, v6: 10 });
  });
});
