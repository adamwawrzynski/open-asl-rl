import { describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { encodeVariant } from '../src/variant';
import { vectorHash } from '../src/tune/space';
import { HELD_OUT_SCENARIOS } from '../src/tune/config';
import {
  CALIBRATION_CORE_SECONDS,
  CALIBRATION_GAMES,
  DEFAULT_ARM_SEEDS,
  armDefs,
  assertSeedPrefix,
  buildPlan,
  estimateCoreSeconds,
  estimateSurveyCoreSeconds,
  SURVEY_CORE_SECONDS,
  SURVEY_GAMES,
  formatPlan,
} from '../src/validate/plan';
import { RATED_SCENARIOS, SURVEY_CANARIES } from '../src/validate/scenarios';

const CANARIES = ['demo-armor', 'lma-2', 'sk-s34', 'sk-s36']; // two of them held-out, as in the survey's list of 16
const A = { wKill: 2 };
const B = { wKill: 3 };
const cand = (o: Record<string, number>) => ({ hash: vectorHash(o), spec: encodeVariant('heuristic2', o) });

describe('rated scenarios', () => {
  it('[TUN-007] are 25 distinct playable scenarios without lma-5 and sk-s32, holding the 4 held-out ones', () => {
    expect(RATED_SCENARIOS).toHaveLength(25);
    expect(new Set(RATED_SCENARIOS).size).toBe(25);
    for (const id of RATED_SCENARIOS) expect(scenarioById(id), id).toBeDefined();
    expect(RATED_SCENARIOS).not.toContain('lma-5');
    expect(RATED_SCENARIOS).not.toContain('sk-s32');
    for (const id of HELD_OUT_SCENARIOS) expect(RATED_SCENARIOS).toContain(id);
  });
});

describe('the pre-registered canaries', () => {
  it('[TUN-007] are the 16 scenarios of the survey (default 10/10 vs pass), all rated', () => {
    expect([...SURVEY_CANARIES]).toEqual(['demo-armor', 'demo-gun-line', 'demo-jungle', 'demo-pacific', 'lma-2', 'lma-6', 'lma-7', 'lma-8', 'lma-9', 'sk-s8', 'sk-s17', 'sk-s18', 'sk-s19', 'sk-s29', 'sk-s34', 'sk-s36']);
    for (const id of SURVEY_CANARIES) expect(RATED_SCENARIOS).toContain(id);
  });
});

describe('arms and game counts', () => {
  it('[TUN-007] the six arms have the game counts of the requirement', () => {
    const arms = armDefs(CANARIES);
    const games = Object.fromEntries(arms.map((a) => [a.id, a.scenarios.length * a.seeds * 2]));
    expect(games.v1).toBe(1000); // >= 1000
    expect(games.v2).toBe(500); // >= 500
    expect(games.v3).toBe(CANARIES.length * 20); // 10 plain + 10 mirrored seeds per canary
    expect(games.v4).toBe(200); // >= 200 over the 4 held-out scenarios
    expect(games.v5).toBe(500); // >= 500
    expect(games.v6).toBe(500);
  });

  it('[TUN-007] the opponents and roles: V1 and V4 face the H2 defender, V2, V3 and V6 pass or random, V5 the H2 attacker', () => {
    const by = Object.fromEntries(armDefs(CANARIES).map((a) => [a.id, a]));
    expect([by.v1!.opponent, by.v1!.role]).toEqual(['heuristic2', 'defender']);
    expect([by.v2!.opponent, by.v2!.role]).toEqual(['pass', 'defender']);
    expect([by.v3!.opponent, by.v3!.role]).toEqual(['pass', 'defender']);
    expect([by.v4!.opponent, by.v4!.role]).toEqual(['heuristic2', 'defender']);
    expect([by.v5!.opponent, by.v5!.role]).toEqual(['heuristic2', 'attacker']);
    expect([by.v6!.opponent, by.v6!.role]).toEqual(['random', 'defender']);
    expect(by.v4!.scenarios).toEqual([...HELD_OUT_SCENARIOS]);
    expect(by.v3!.scenarios).toEqual(CANARIES);
  });

  it('[TUN-007] a canary outside the 25 rated scenarios is refused', () => {
    expect(() => armDefs(['lma-5'])).toThrow(/lma-5/);
  });
});

describe('the plan', () => {
  const plan = buildPlan({ prefix: 'val', candidates: [cand(A), cand(B)], canaries: CANARIES });

  it('[TUN-007] the default and every candidate play the same (scenario, seed, mirror) games in every arm', () => {
    const keyOf = (t: { scenarioId: string; seed: string; mirror: boolean }) => `${t.scenarioId}|${t.seed}|${t.mirror}`;
    for (const arm of armDefs(CANARIES)) {
      const def = plan.armTasks('default', arm.id).map(keyOf).sort();
      expect(def).toHaveLength(arm.scenarios.length * arm.seeds * 2);
      for (const c of [cand(A), cand(B)]) expect(plan.armTasks(c.hash, arm.id).map(keyOf).sort()).toEqual(def);
    }
  });

  it('[TUN-007] seeds are val-0, val-1, ... and both plain and mirrored are played', () => {
    const v2 = plan.armTasks('default', 'v2');
    expect(new Set(v2.map((t) => t.seed))).toEqual(new Set(Array.from({ length: DEFAULT_ARM_SEEDS.v2 }, (_, k) => `val-${k}`)));
    expect(v2.filter((t) => t.mirror)).toHaveLength(v2.length / 2);
  });

  it('[TUN-007] the default is the registry bot heuristic2 and a candidate is its variant spec', () => {
    const t = plan.armTasks('default', 'v1')[0]!;
    expect(t.candidate).toBe('heuristic2');
    expect(plan.armTasks(cand(A).hash, 'v1')[0]!.candidate).toBe(cand(A).spec);
  });

  it('[TUN-007] V1-V4 and V6 seat the candidate as attacker, V5 as defender, against the right opponent', () => {
    for (const id of ['v1', 'v2', 'v3', 'v4', 'v6'] as const) {
      for (const t of plan.armTasks(cand(A).hash, id)) expect(t.candidateSide).toBe(attackerOfScenario(scenarioById(t.scenarioId)!));
    }
    for (const t of plan.armTasks(cand(A).hash, 'v5')) {
      expect(t.candidateSide).not.toBe(attackerOfScenario(scenarioById(t.scenarioId)!));
      expect(t.bots[Object.keys(t.bots).find((s) => s !== t.candidateSide)!]).toBe('heuristic2');
    }
  });

  it('[TUN-007] shared games are played once: V3 inside V2, V4 partly V1, and the default\'s V5 games are its V1 games', () => {
    // a candidate: V1 1000 + V4's extra seeds on 4 held-out scenarios (5 seeds x 2 x 4 = 40) + V2 500 (V3 inside it) + V5 500 + V6 500
    expect(plan.uniquePerBot[cand(A).hash]).toBe(1000 + 40 + 500 + 500 + 500);
    // the default as defender against the default attacker is the default as attacker against the default defender (V1, seeds 0-9)
    expect(plan.uniquePerBot['default']).toBe(1000 + 40 + 500 + 500);
    expect(plan.totalGames).toBe(2040 + 2 * 2540);
    expect(plan.games).toHaveLength(plan.totalGames);
  });

  it('[TUN-007] the per-arm table counts the games of one bot', () => {
    expect(plan.perArm).toEqual({ v1: 1000, v2: 500, v3: CANARIES.length * 20, v4: 200, v5: 500, v6: 500 });
  });

  it('[TUN-007] the unique games carry no repeated task', () => {
    const seen = new Set(plan.games.map((g) => `${JSON.stringify(Object.entries(g.bots).sort())}|${g.scenarioId}|${g.seed}|${g.mirror}`));
    expect(seen.size).toBe(plan.games.length);
  });

  it('[TUN-007] equal candidates (equal hash) are one candidate', () => {
    const twice = buildPlan({ prefix: 'val', candidates: [cand(A), cand(A)], canaries: CANARIES });
    expect(twice.bots.map((b) => b.label)).toEqual(['default', cand(A).hash]);
  });
});

describe('estimate', () => {
  it('[TUN-007] core-seconds follow the calibration of 472 core-seconds per 320 games', () => {
    expect(CALIBRATION_CORE_SECONDS).toBe(472);
    expect(CALIBRATION_GAMES).toBe(320);
    expect(estimateCoreSeconds(320)).toBeCloseTo(472, 9);
    expect(estimateCoreSeconds(3200)).toBeCloseTo(4720, 9);
    expect(estimateCoreSeconds(0)).toBe(0);
  });

  it('[TUN-007] the plan estimates the core-seconds of its unique games and prints counts per arm and bot', () => {
    const plan = buildPlan({ prefix: 'val', candidates: [cand(A), cand(B), cand({ wKill: 4 })], canaries: CANARIES });
    expect(plan.estCoreSeconds).toBeCloseTo(estimateCoreSeconds(plan.totalGames), 9);
    const text = formatPlan(plan, 6);
    expect(text).toContain('V1');
    expect(text).toContain('V6');
    expect(text).toContain(String(plan.totalGames));
    expect(text).toMatch(/core-seconds/);
    expect(text).toMatch(/default/);
    expect(text).toContain(cand(A).hash.slice(0, 12));
    expect(text).toMatch(/floor/i); // the calibration estimate does not cover the long scenarios
    expect(text).toMatch(/survey/i);
    expect(text).toContain(String(Math.round((plan.totalGames * SURVEY_CORE_SECONDS) / SURVEY_GAMES)));
    expect(text).toMatch(/20-game probe/);
  });

  it('[TUN-007] the survey estimate scales 31k core-seconds for 3 candidates (9660 games) by the games of the plan', () => {
    expect(SURVEY_CORE_SECONDS).toBe(31000);
    expect(SURVEY_GAMES).toBe(9660);
    expect(estimateSurveyCoreSeconds(9660)).toBeCloseTo(31000, 9);
    expect(estimateSurveyCoreSeconds(4830)).toBeCloseTo(15500, 9);
    const plan = buildPlan({ prefix: 'val', candidates: [cand(A)], canaries: CANARIES });
    expect(plan.surveyCoreSeconds).toBeCloseTo(estimateSurveyCoreSeconds(plan.totalGames), 9);
    expect(plan.surveyCoreSeconds).toBeGreaterThan(plan.estCoreSeconds);
  });

  it('[TUN-007] with 3 candidates and 16 canaries the default plays 2040 unique games and each candidate 2540', () => {
    const sixteen = [...RATED_SCENARIOS].slice(0, 16);
    const plan = buildPlan({ prefix: 'val', candidates: [cand(A), cand(B), cand({ wKill: 4 })], canaries: sixteen });
    expect(plan.perArm.v3).toBe(320);
    expect(plan.uniquePerBot['default']).toBe(2040);
    expect(plan.uniquePerBot[cand(A).hash]).toBe(2540);
    expect(plan.totalGames).toBe(2040 + 3 * 2540);
  });
});

describe('seed prefix', () => {
  it('[TUN-007] val is accepted; the prefixes of the campaign, the calibration, the gate and the baselines are refused', () => {
    expect(() => assertSeedPrefix('val')).not.toThrow();
    expect(() => assertSeedPrefix('val2')).not.toThrow();
    for (const p of ['tune-g', 'tune-g3', 'cal', 'cal0', 'calP', 'gate', 'gate-x', 'scal', 'scal1', 'sval', 'sval2', 'arena-', 'arena', 'd0', 'd12', 'r4trn', 'r4trn2', 'r4sel', 'r4acc']) {
      expect(() => assertSeedPrefix(p), p).toThrow(/reserved|disjoint/);
    }
    expect(() => assertSeedPrefix('')).toThrow(/empty/);
  });
});
